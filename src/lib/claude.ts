import Anthropic from '@anthropic-ai/sdk';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'crypto';

// Appel à Claude qui renvoie un JSON conforme à un schéma (sorties structurées).
// Clé : ANTHROPIC_API_KEY (variable d'environnement Vercel, jamais côté navigateur).
//
// Modèle : Haiku 5.5 par défaut, le moins cher. CLAUDE_MODEL (variable d'environnement) permet d'en changer
// sans toucher au code, par exemple « claude-opus-5-5 ». Le repli serveur n'existe que pour Opus.
//
// Cerveau extérieur : les agents hebdomadaires (tournois, promotion) peuvent être exécutés depuis le PC de
// l'administrateur, par un abonnement, sans aucun appel payant depuis le site. Voir lib/externalAgent.ts.
// Dans ce mode, askJSON et research ne contactent pas l'API : ils prennent leur réponse dans celles fournies
// par l'appelant, ou lèvent NeedAnswer pour lui dire quelle question traiter.

export const OPUS = 'claude-opus-5-5';
export const FAST_MODEL = 'claude-haiku-5-5';
const MODEL = process.env.CLAUDE_MODEL || FAST_MODEL;

export interface ExternalQuestion {
  key: string;
  kind: 'json' | 'research';
  system: string;
  prompt: string;
  schema?: Record<string, unknown>;
  effort?: string;
  maxSearches?: number;
}

export class NeedAnswer extends Error {
  constructor(public question: ExternalQuestion) { super('Réponse du cerveau extérieur attendue'); }
}

const brain = new AsyncLocalStorage<{ answers: Record<string, unknown>; n: number }>();

/** Exécute fn avec des réponses fournies de l'extérieur à la place des appels à l'API. */
export const withExternalBrain = <T>(answers: Record<string, unknown>, fn: () => Promise<T>) => brain.run({ answers, n: 0 }, fn);

/**
 * En mode extérieur : rend la réponse fournie pour cette question, ou lève NeedAnswer.
 * La clé = rang de l'appel dans la requête + empreinte de la consigne et du schéma : elle reste stable
 * d'un passage à l'autre même si les données (date, indicateurs) ont bougé entre-temps.
 */
function external<T>(q: Omit<ExternalQuestion, 'key'>, valid: (v: unknown) => boolean, byContent = false): T | undefined {
  const store = brain.getStore();
  if (!store) return undefined;
  const print = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  const base = `${q.kind}\n${q.system}\n${JSON.stringify(q.schema ?? null)}`;
  // byContent : la question est identifiée par son contenu exact (lots de commentaires). Indispensable quand la
  // route agit entre deux questions : au passage suivant, la première question n'est plus posée, et une clé
  // fondée sur le rang ferait appliquer l'ancienne réponse à un autre lot.
  const key = byContent ? `c:${print(`${base}\n${q.prompt}`)}` : `${store.n++}:${print(base)}`;
  const answer = store.answers[key];
  if (answer !== undefined && valid(answer)) return answer as T;
  throw new NeedAnswer({ key, ...q });
}

const hasRequired = (schema: Record<string, unknown>) => (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  ((schema.required as string[] | undefined) || []).every((k) => k in (v as Record<string, unknown>));

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

export const hasClaude = () => Boolean(brain.getStore()) || Boolean(process.env.ANTHROPIC_API_KEY);

export class ClaudeRefusal extends Error {}

export async function askJSON<T>(opts: {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  effort: 'low' | 'medium' | 'high';
  maxTokens?: number;
  model?: string;
  /** Cerveau extérieur : identifier la question par son contenu (voir external). */
  keyByContent?: boolean;
}): Promise<T> {
  const fromOutside = external<T>({ kind: 'json', system: opts.system, prompt: opts.prompt, schema: opts.schema, effort: opts.effort }, hasRequired(opts.schema), opts.keyByContent);
  if (fromOutside !== undefined) return fromOutside;

  const model = opts.model ?? MODEL;
  const response = await getClient().beta.messages.create({
    model,
    max_tokens: opts.maxTokens ?? 16000,
    ...(model === OPUS ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    output_config: { effort: opts.effort, format: { type: 'json_schema', schema: opts.schema } },
    system: opts.system,
    messages: [{ role: 'user', content: opts.prompt }],
  });

  if (response.stop_reason === 'refusal') throw new ClaudeRefusal(response.stop_details?.explanation || 'Demande déclinée');
  if (response.stop_reason === 'max_tokens') throw new Error('Réponse tronquée (max_tokens)');

  const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  return JSON.parse(text) as T;
}

/**
 * Recherche sur le web (outil serveur web_search) et renvoie la synthèse rédigée par Claude, sources comprises.
 * Les tours mis en pause par le serveur (pause_turn) sont repris automatiquement, 4 fois au plus.
 */
export async function research(opts: { system: string; prompt: string; maxSearches: number }): Promise<string> {
  const fromOutside = external<string>({ kind: 'research', system: opts.system, prompt: opts.prompt, maxSearches: opts.maxSearches }, (v) => typeof v === 'string' && v.trim().length > 0);
  if (fromOutside !== undefined) return fromOutside;

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: opts.prompt }];
  let text = '';
  for (let turn = 0; turn < 5; turn++) {
    const response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      ...(MODEL === OPUS ? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const } : {}),
      output_config: { effort: 'medium' },
      system: opts.system,
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxSearches }],
      messages,
    });
    if (response.stop_reason === 'refusal') throw new ClaudeRefusal(response.stop_details?.explanation || 'Demande déclinée');
    text += response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    if (response.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: response.content });
  }
  return text;
}

/** Message lisible pour une erreur de l'API (page de pilotage), au lieu d'une erreur 500 muette. */
export function describeClaudeError(e: unknown): string {
  const status = (e as { status?: number })?.status;
  if (status === 401) return 'La clé ANTHROPIC_API_KEY est refusée par Anthropic (clé invalide ou révoquée) : remplacez-la dans Vercel, ou lancez l\'agent depuis le PC.';
  if (status === 400 && /credit|balance/i.test(String((e as Error)?.message))) return 'Le compte d\'API Anthropic n\'a plus de crédits.';
  if (status === 429 || status === 529) return 'L\'API Anthropic est saturée ou limitée pour l\'instant : réessayez plus tard.';
  return `Erreur de l'agent : ${(e as Error)?.message?.slice(0, 300) || 'inconnue'}`;
}
