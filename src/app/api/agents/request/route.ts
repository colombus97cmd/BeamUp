import { NextResponse } from 'next/server';
import { hasRedis } from '../../../../lib/redis';
import { isAdmin } from '../../../../lib/security';
import { externalMode, externalStatus, isExternalAgent, requestRun, cancelRun } from '../../../../lib/externalAgent';

// « Lancer maintenant » pour les agents exécutés depuis le PC de l'administrateur.
// POST (signataire connecté) : dépose la demande. GET (signataire ou script du PC) : demandes en attente.
// Le PC consulte GET régulièrement, exécute l'agent demandé (POST /api/agents/<nom>), ce qui efface la demande.

export async function GET(req: Request) {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!hasRedis()) return NextResponse.json({ external: false, agents: {} });
  return NextResponse.json({ external: externalMode(), agents: await externalStatus() });
}

export async function POST(req: Request) {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!hasRedis() || !externalMode()) return NextResponse.json({ error: 'Les agents exécutés depuis le PC ne sont pas activés (AGENTS_EXTERNES).' }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!isExternalAgent(body?.agent)) return NextResponse.json({ error: 'Agent inconnu.' }, { status: 400 });
  await requestRun(body.agent);
  return NextResponse.json({ requested: body.agent });
}

/** Annule une demande pas encore prise en charge. */
export async function DELETE(req: Request) {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!hasRedis() || !isExternalAgent(body?.agent)) return NextResponse.json({ error: 'Agent inconnu.' }, { status: 400 });
  await cancelRun(body.agent);
  return NextResponse.json({ cancelled: body.agent });
}

