import { NextResponse } from 'next/server';
import { rateLimited, hasRedis } from '../../../../lib/redis';
import { clientIp, adminIdentity } from '../../../../lib/security';
import { readSession, sessionToken, sessionCookie } from '../../../../lib/adminAuth';
import { getCredential, passkeyOptions, registerPasskey, verifyPasskey, resetCredential } from '../../../../lib/adminPasskey';

// Seconde étape de la connexion à la page de pilotage : Windows Hello (voir lib/adminPasskey.ts).
// Accessible avec une session wallet en attente ; elle seule peut la transformer en session vérifiée.

const denied = (error: string, status = 403) => NextResponse.json({ error }, { status });

/** État : faut-il enregistrer l'appareil, confirmer son identité, ou est-ce déjà fait ? */
export async function GET(req: Request) {
  const session = readSession(req);
  if (!session) return NextResponse.json({ step: 'wallet' });
  if (session.verified) return NextResponse.json({ step: 'done', address: session.address });
  if (!hasRedis()) return denied('Redis manquant : la vérification Windows Hello est indisponible.', 500);
  return NextResponse.json({ step: (await getCredential(session.address)) ? 'verify' : 'register', address: session.address });
}

export async function POST(req: Request) {
  const session = readSession(req);
  if (!session) return denied('Connectez d\'abord votre wallet.', 401);
  if (!hasRedis()) return denied('Redis manquant : la vérification Windows Hello est indisponible.', 500);
  if (await rateLimited(`admin-passkey:${clientIp(req)}`, 20)) return denied('Trop de tentatives, réessayez dans une minute.', 429);

  const body = await req.json().catch(() => null);
  const addr = session.address;
  try {
    if (body?.action === 'options') return NextResponse.json(await passkeyOptions(req, addr));

    const ok = body?.action === 'register' ? await registerPasskey(req, addr, body.response)
      : body?.action === 'verify' ? await verifyPasskey(req, addr, body.response)
      : false;
    if (!ok) return denied('Vérification refusée. Recommencez la connexion.');
  } catch (e: any) {
    return denied(`Vérification impossible : ${e?.message || 'erreur'}`, 400);
  }
  // La session garde son échéance d'origine : Windows Hello ne la prolonge pas.
  const res = NextResponse.json({ ok: true, address: addr });
  res.headers.set('Set-Cookie', sessionCookie(sessionToken(addr, true, session.expires)));
  return res;
}

/** Remise à zéro de l'appareil d'un signataire (appareil perdu ou remplacé) : script muni de ADMIN_SECRET uniquement. */
export async function DELETE(req: Request) {
  if (adminIdentity(req) !== 'script') return denied('Réservé au script d\'administration.', 401);
  const body = await req.json().catch(() => null);
  const addr = String(body?.address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) return denied('Adresse invalide.', 400);
  await resetCredential(addr);
  return NextResponse.json({ ok: true });
}
