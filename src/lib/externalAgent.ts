import { NextResponse } from 'next/server';
import { redis } from './redis';
import { isAdmin } from './security';
import { withExternalBrain, NeedAnswer } from './claude';

// Agents exécutés depuis le PC de l'administrateur (« cerveau extérieur »).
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
    if (res.ok) await redis([['SET', ranKey(name), Date.now()]]);
    return res;
  } catch (e) {
    if (e instanceof NeedAnswer) return NextResponse.json({ need: e.question }, { status: 409 });
    throw e;
  }
}
