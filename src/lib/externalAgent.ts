import { NextResponse } from 'next/server';
import { redis } from './redis';
import { isAdmin } from './security';
import { withExternalBrain, NeedAnswer } from './claude';
import { REVIEW_PENDING_KEY } from './games/store';

// Agents exécutés depuis le PC de l'administrateur, par son abonnement. C'est le SEUL mode : le site n'appelle
// aucune API d'IA.
//
// Le PC appelle  POST /api/agents/<nom>  avec l'en-tête x-admin-secret et le corps { answers }.
// La route déroule son travail normal ; à chaque question destinée à l'IA :
//   - si la réponse est dans answers, elle s'en sert ;
//   - sinon elle s'arrête et répond 409 { need: { key, kind, system, prompt, schema } }.
// Le PC fait répondre son agent, ajoute la réponse à answers et rappelle la route, jusqu'à obtenir 200.
// Tous les garde-fous du code (validation, bornes, circuit de pilotage) s'appliquent.
//
// PC éteint : rien ne tourne, rien n'est dépensé. Les demandes « Lancer maintenant » attendent une heure.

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

/** Réponse des anciennes entrées (tâche planifiée de Vercel, appel direct) : le travail se fait sur le PC. */
export const PC_ONLY = 'Cet agent est exécuté depuis le PC de l\'administrateur (bouton « Lancer maintenant » ou tâche planifiée du PC).';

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

/** Nombre de jeux déposés qui attendent la relecture de sécurité par le PC. */
export async function gamesToReview(): Promise<number> {
  const [n] = await redis([['SCARD', REVIEW_PENDING_KEY]]);
  return Number(n) || 0;
}
