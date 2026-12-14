import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'crypto';

// « Cerveau » des agents de BeamUp.
//
// Le site n'appelle AUCUNE API d'IA payante. Toute réflexion est faite sur le PC de l'administrateur, par son
// abonnement : le PC appelle une route d'agent (voir lib/externalAgent.ts), la route déroule son travail, et
// chaque question destinée à l'IA est renvoyée au PC, qui fournit la réponse au passage suivant.
//
// askJSON et research ne fonctionnent donc que pendant une exécution lancée par le PC. En dehors, ils lèvent
// BrainUnavailable : le code appelant doit s'en passer (valeur par défaut, traitement différé…).

export interface ExternalQuestion {
  key: string;
  kind: 'json' | 'research';
  system: string;
  prompt: string;
  schema?: Record<string, unknown>;
  effort?: string;
  maxSearches?: number;
}

/** La route a besoin d'une réponse que le PC n'a pas encore fournie. */
export class NeedAnswer extends Error {
  constructor(public question: ExternalQuestion) { super('Réponse du PC attendue'); }
}

/** Appel à l'IA en dehors d'une exécution par le PC. */
export class BrainUnavailable extends Error {
  constructor() { super('L\'IA de BeamUp ne fonctionne que pendant une exécution par le PC de l\'administrateur.'); }
}

const brain = new AsyncLocalStorage<{ answers: Record<string, unknown>; n: number }>();

/** Exécute fn avec les réponses fournies par le PC. */
export const withExternalBrain = <T>(answers: Record<string, unknown>, fn: () => Promise<T>) => brain.run({ answers, n: 0 }, fn);

/** Vrai seulement pendant une exécution par le PC. */
export const hasBrain = () => Boolean(brain.getStore());

/**
 * Rend la réponse fournie pour cette question, ou lève NeedAnswer.
 * Clé par défaut = rang de l'appel dans la requête + empreinte de la consigne et du schéma : stable d'un passage
 * à l'autre même si les données (date, indicateurs) ont bougé.
 * byContent : la question est identifiée par son contenu exact (lots de commentaires). Indispensable quand la
 * route agit entre deux questions : au passage suivant, la première question n'est plus posée, et une clé fondée
 * sur le rang ferait appliquer l'ancienne réponse à un autre lot.
 */
function ask<T>(q: Omit<ExternalQuestion, 'key'>, valid: (v: unknown) => boolean, byContent = false): T {
  const store = brain.getStore();
  if (!store) throw new BrainUnavailable();
  const print = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
  const base = `${q.kind}\n${q.system}\n${JSON.stringify(q.schema ?? null)}`;
  const key = byContent ? `c:${print(`${base}\n${q.prompt}`)}` : `${store.n++}:${print(base)}`;
  const answer = store.answers[key];
  if (answer !== undefined && valid(answer)) return answer as T;
  throw new NeedAnswer({ key, ...q });
}

const hasRequired = (schema: Record<string, unknown>) => (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  ((schema.required as string[] | undefined) || []).every((k) => k in (v as Record<string, unknown>));

/** Question dont la réponse est un JSON conforme à un schéma. */
export async function askJSON<T>(opts: {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  effort: 'low' | 'medium' | 'high';
  keyByContent?: boolean;
}): Promise<T> {
  return ask<T>({ kind: 'json', system: opts.system, prompt: opts.prompt, schema: opts.schema, effort: opts.effort }, hasRequired(opts.schema), opts.keyByContent);
}

/** Recherche sur le web, faite par l'agent du PC ; renvoie sa synthèse, sources comprises. */
export async function research(opts: { system: string; prompt: string; maxSearches: number }): Promise<string> {
  return ask<string>({ kind: 'research', system: opts.system, prompt: opts.prompt, maxSearches: opts.maxSearches }, (v) => typeof v === 'string' && v.trim().length > 0);
}
