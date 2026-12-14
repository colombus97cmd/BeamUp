import { NextResponse } from 'next/server';
import { hasRedis, rateLimited } from '../../../../lib/redis';
import { clientIp } from '../../../../lib/security';
import { moderateText } from '../../../../lib/moderation';
import { requestRun } from '../../../../lib/externalAgent';

// Vérification d'un commentaire AVANT sa signature : conseil immédiat, qui ne bloque jamais.
// 1. Filtre instantané des formules évidentes, sans IA (lib/moderation.ts).
// 2. L'agent modérateur est prévenu qu'un commentaire arrive : le PC de l'administrateur balaie les nouveaux
//    commentaires dans les minutes qui suivent et masque ceux qui enfreignent la charte (vrai jugement).

export async function POST(req: Request) {
  if (hasRedis() && (await rateLimited(`modcheck:${clientIp(req)}`, 20))) {
    return NextResponse.json({ decision: 'ok', reason: '', suggestion: '' });
  }
  const body = await req.json().catch(() => null);
  const text = String(body?.text || '').slice(0, 500);
  if (hasRedis() && text.trim()) await requestRun('moderation').catch(() => {});
  return NextResponse.json(await moderateText(text));
}
