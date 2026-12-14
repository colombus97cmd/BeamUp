import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';
import { redis } from './redis';

// Second contrôle d'accès à la page de pilotage : confirmation d'identité sur l'appareil du signataire.
// Standard WebAuthn, limité à l'authentificateur intégré à l'appareil (Windows Hello sur un PC Windows :
// visage, empreinte ou code PIN de la session Windows) avec vérification de l'utilisateur obligatoire.
//
// - La clé privée ne quitte jamais l'appareil ; le site ne garde que la clé publique (Redis).
// - Première connexion d'un signataire : il enregistre son appareil juste après la signature du wallet.
// - Connexions suivantes : wallet, puis Windows Hello. Sans les deux, aucune route d'administration ne répond.
// - Un seul appareil par signataire. Pour en changer (appareil perdu ou remplacé), l'enregistrement se remet
//   à zéro par un script muni de ADMIN_SECRET : DELETE /api/admin/passkey { address }.

interface StoredCredential { id: string; publicKey: string; counter: number; transports?: string[]; createdAt: string }

const credKey = (addr: string) => `beam:v1:admin:passkey:${addr}`;
const challengeKey = (addr: string) => `beam:v1:admin:passkey-challenge:${addr}`;
const CHALLENGE_SECONDS = 300;

/** Domaine et origine attendus, tirés de la requête (le site en production, ou localhost en développement). */
function relyingParty(req: Request) {
  const url = new URL(req.url);
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;
  const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
  return { rpID: host.split(':')[0], origin: `${proto}://${host}` };
}

export async function getCredential(addr: string): Promise<StoredCredential | null> {
  const [raw] = await redis([['GET', credKey(addr)]]);
  return raw ? (JSON.parse(raw) as StoredCredential) : null;
}

export async function resetCredential(addr: string) {
  await redis([['DEL', credKey(addr)], ['DEL', challengeKey(addr)]]);
}

const saveChallenge = (addr: string, challenge: string) => redis([['SET', challengeKey(addr), challenge, 'EX', CHALLENGE_SECONDS]]);
async function takeChallenge(addr: string): Promise<string | null> {
  const [challenge] = await redis([['GETDEL', challengeKey(addr)]]);
  return challenge || null;
}

/** Options pour enregistrer l'appareil (aucun appareil encore connu) ou pour confirmer l'identité. */
export async function passkeyOptions(req: Request, addr: string) {
  const { rpID } = relyingParty(req);
  const cred = await getCredential(addr);
  if (!cred) {
    const options = await generateRegistrationOptions({
      rpName: 'BeamUp — pilotage',
      rpID,
      userName: addr,
      userDisplayName: `Signataire ${addr.slice(0, 6)}…${addr.slice(-4)}`,
      userID: new TextEncoder().encode(addr),
      attestationType: 'none',
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
    });
    await saveChallenge(addr, options.challenge);
    return { mode: 'register' as const, options };
  }
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: [{ id: cred.id, transports: cred.transports }],
    userVerification: 'required',
  });
  await saveChallenge(addr, options.challenge);
  return { mode: 'verify' as const, options };
}

/** Enregistre l'appareil du signataire. Refusé s'il en a déjà un. */
export async function registerPasskey(req: Request, addr: string, response: RegistrationResponseJSON): Promise<boolean> {
  if (await getCredential(addr)) return false;
  const expectedChallenge = await takeChallenge(addr);
  if (!expectedChallenge) return false;
  const { rpID, origin } = relyingParty(req);
  const result = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  if (!result.verified) return false;
  const { credential } = result.registrationInfo;
  const stored: StoredCredential = {
    id: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports,
    createdAt: new Date().toISOString(),
  };
  // NX : si deux enregistrements se croisent, seul le premier est gardé.
  const [set] = await redis([['SET', credKey(addr), JSON.stringify(stored), 'NX']]);
  return set === 'OK';
}

/** Vérifie la confirmation d'identité faite sur l'appareil enregistré. */
export async function verifyPasskey(req: Request, addr: string, response: AuthenticationResponseJSON): Promise<boolean> {
  const cred = await getCredential(addr);
  const expectedChallenge = await takeChallenge(addr);
  if (!cred || !expectedChallenge || response.id !== cred.id) return false;
  const { rpID, origin } = relyingParty(req);
  const result = await verifyAuthenticationResponse({
    response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: cred.id, publicKey: new Uint8Array(Buffer.from(cred.publicKey, 'base64url')), counter: cred.counter, transports: cred.transports },
  });
  if (!result.verified) return false;
  await redis([['SET', credKey(addr), JSON.stringify({ ...cred, counter: result.authenticationInfo.newCounter })]]);
  return true;
}
