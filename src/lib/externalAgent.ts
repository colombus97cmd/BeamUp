import { NextResponse } from 'next/server';
import { redis } from './redis';
import { isAdmin } from './security';
import { withExternalBrain, NeedAnswer } from './claude';

// Agents exécutés depuis le PC de l'administrateur (« cerveau extérieur »).
//
// Agents concernés : tournois, promotion et balayage du modérateur. Le conseil du modérateur avant l'envoi d'un
// commentaire reste sur l'API : il doit répondre à l'instant, le PC ne peut pas le faire.
//
// Le PC appelle  POST /api/agents/<nom>  avec l'en-tête x-admin-secret et le corps { answers }.
// La route déroule son travail normal ; à chaque question destinée à Claude :
//   - si la réponse est dans answers, elle s'en sert ;
//   - sinon elle s'arrête et répond 409 { need: { key, kind, system, prompt, schema } }.
// Le PC fait répondre son propre agent, ajoute la réponse à answers et rappelle la route,
// jusqu'à obtenir 200. Tous les garde-fous du code (validation, bornes, circuit de pilotage) s'appliquent
// exactement comme pour l'API.
//
// AGENTS_EXTERNES=1 : la tâche planifiée de Vercel laisse la main au PC s'il a fait le travail dans les
// dernières 24 h ; sinon elle l'exécute elle-même avec l'API (secours quand le PC est éteint).

const ranKey = (name: string) => `beam:v1:agents:external:${name}`;
const requestKey = (name: string) => `beam:v1:agents:request:${name}`;

/** Agents que le PC de l'administrateur sait exécuter. */
export const EXTERNAL_AGENTS = ['promotion', 'tournament', 'moderation'] as const;
export type ExternalAgent = (typeof EXTERNAL_AGENTS)[number];
export const isExternalAgent = (name: unknown): name is ExternalAgent => (EXTERNAL_AGENTS as readonly string[]).includes(String(name));

/** « Lancer maintenant » depuis la page de pilotage : la demande attend que le PC vienne la chercher (1 h au plus). */
export const requestRun = (name: ExternalAgent) => redis([['SET', requestKey(name), Date.now(), 'EX', 3600]]);

export const cancelRun = (name: ExternalAgent) => redis([['DEL', requestKey(name)]]);

/** Demandes en attente et dernier passage du PC, pour la page de pilotage et pour la veille du PC. */
export async function externalStatus(): Promise<Record<ExternalAgent, { requestedAt: number | null; lastRunAt: number | null }>> {
  const rows = await redis(EXTERNAL_AGENTS.flatMap((n) => [['GET', requestKey(n)], ['GET', ranKey(n)]]));
  return Object.fromEntries(EXTERNAL_AGENTS.map((n, i) => [n, { requestedAt: Number(rows[2 * i]) || null, lastRunAt: Number(rows[2 * i + 1]) || null }])) as Record<ExternalAgent, { requestedAt: number | null; lastRunAt: number | null }>;
}

export const externalMode = () => process.env.AGENTS_EXTERNES === '1';

export async function externalRanRecently(name: string, hours = 24): Promise<boolean> {
  const [at] = await redis([['GET', ranKey(name)]]);
  return Boolean(at) && Date.now() - Number(at) < hours * 3600 * 1000;
}

export async function handleExternal(req: Request, name: string, run: () => Promise<NextResponse>): Promise<NextResponse> {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => null);
  const answers = body && typeof body.answers === 'object' && body.answers !== null ? (body.answers as Record<string, unknown>) : {};
  try {
    const res = await withExternalBrain(answers, run);
    if (res.ok) await redis([['SET', ranKey(name), Date.now()], ['DEL', requestKey(name)]]);
    return res;
  } catch (e) {
    if (e instanceof NeedAnswer) return NextResponse.json({ need: e.question }, { status: 409 });
    throw e;
  }
}
