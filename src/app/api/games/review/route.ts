import { NextResponse } from 'next/server';
import { hasRedis } from '../../../../lib/redis';
import { isAdmin } from '../../../../lib/security';
import { nextReview, saveReview } from '../../../../lib/games/review';
import { mailAdmin, SITE_URL } from '../../../../lib/notify';

// Relecture de sécurité des jeux déposés, faite par l'agent du PC de l'administrateur.
// GET  → prochain jeu à relire, avec sa question (consigne, code, schéma) ; { pending: null } s'il n'y en a pas.
// POST → { id, review } : avis rendu par l'agent ; il s'affiche dans /pilotage → Jeux. Un signataire décide toujours.

export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!hasRedis()) return NextResponse.json({ pending: null });
  return NextResponse.json({ pending: await nextReview() });
}

export async function POST(req: Request) {
  if (!isAdmin(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => null);
  const id = String(body?.id || '');
  if (!hasRedis() || !id) return NextResponse.json({ error: 'Demande invalide.' }, { status: 400 });
  if (!(await saveReview(id, body?.review))) return NextResponse.json({ error: 'Avis invalide ou jeu introuvable.' }, { status: 400 });
  await mailAdmin('[BeamUp] Avis de l\'agent vérificateur disponible', `Verdict : ${body.review.verdict}\n${String(body.review.summary).slice(0, 1500)}\n\nÀ valider sur ${SITE_URL}/pilotage (onglet Jeux).`).catch(() => {});
  return NextResponse.json({ ok: true });
}
