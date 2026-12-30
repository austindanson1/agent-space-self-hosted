import sodium from 'libsodium-wrappers-sumo';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  invitation,
  packet,
  validateRelay,
  type Packet,
  type Invite,
  type LaneSpec,
  type Person,
} from './protocol.ts';

export const ready = sodium.ready;
export const encode = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');
export const decode = (s: string) => Buffer.from(s, 'base64url');
export const token = (n = 32) => randomBytes(n).toString('base64url');
export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  assert(st.isDirectory() && !st.isSymbolicLink(), 'Choose a private directory for this profile.');
  if (process.getuid) assert(st.uid === process.getuid(), 'Wrong owner for this profile.');
  assert(!(st.mode & 0o077), 'Choose a dedicated profile folder with owner-only access (mode 0700).');
}
export function newKey() {
  return sodium.crypto_sign_keypair();
}
export type Keys = ReturnType<typeof newKey>;
export function identity(dir: string) {
  const path = join(dir, 'identity.key');
  try {
    const st = lstatSync(path);
    assert(st.isFile() && !(st.mode & 0o077) && st.nlink === 1, 'Device key requires mode 0600.');
    const seed = readFileSync(path);
    assert(seed.length === 32, 'Check the device key.');
    return sodium.crypto_sign_seed_keypair(seed);
  } catch (e: any) {
    if (e.code !== 'ENOENT') throw e;
    const seed = randomBytes(32);
    writeFileSync(path, seed, { flag: 'wx', mode: 0o600 });
    return sodium.crypto_sign_seed_keypair(seed);
  }
}
export const pub = (k: Keys) => encode(k.publicKey);
export function sign(k: Keys, s: string) {
  return encode(sodium.crypto_sign_detached(Buffer.from(s), k.privateKey));
}
function verify(key: string, s: string, sig: string) {
  const pk = decode(key);
  return encode(pk) === key && sodium.crypto_sign_verify_detached(decode(sig), Buffer.from(s), pk);
}
const laneBody = (l: Omit<LaneSpec, 'signature'>) =>
  'friends/lane/v1:' + JSON.stringify([l.id, l.title, l.members.map((m) => [m.key, m.name])]);
export function newLane(k: Keys, id: string, title: string, members: Person[]): LaneSpec {
  const body = { id, title, members };
  return { ...body, signature: sign(k, laneBody(body)) };
}
export function checkLane(l: LaneSpec) {
  assert(new Set(l.members.map((m) => m.key)).size === l.members.length, 'Duplicate participant.');
  // Verify that all members can actually receive a sealed response before accepting this audience.
  for (const { key } of l.members) {
    const pk = decode(key);
    assert(
      encode(pk) === key && sodium.crypto_sign_ed25519_pk_to_curve25519(pk).length === 32,
      'Invalid member key.',
    );
  }
  assert(verify(l.members[0].key, laneBody(l), l.signature), 'Invalid conversation signature.');
}
export function seal(k: Keys, to: string, p: Packet) {
  const content = JSON.stringify(packet.parse(p));
  assert(encode(decode(to)) === to, 'Invalid recipient.');
  const signature = sign(k, 'friends/message/v1:' + to + ':' + content);
  const pk = sodium.crypto_sign_ed25519_pk_to_curve25519(decode(to));
  return encode(sodium.crypto_box_seal(Buffer.from(JSON.stringify([content, signature])), pk));
}
export function unseal(k: Keys, from: string, id: string, box: string): Packet {
  const plain = sodium.crypto_box_seal_open(
    decode(box),
    sodium.crypto_sign_ed25519_pk_to_curve25519(k.publicKey),
    sodium.crypto_sign_ed25519_sk_to_curve25519(k.privateKey),
  );
  const [content, signature] = JSON.parse(Buffer.from(plain).toString());
  assert(
    typeof content === 'string' &&
      typeof signature === 'string' &&
      verify(from, 'friends/message/v1:' + pub(k) + ':' + content, signature),
    'Invalid signature.',
  );
  const p = packet.parse(JSON.parse(content));
  assert(p.id === id && p.from === from, 'Mismatched envelope.');
  return p;
}
export function inviteURL(i: Invite) {
  return 'agentspace://invite#' + encode(JSON.stringify(i));
}
export function parseInvite(s: string): Invite {
  const match = s.trim().match(/^agentspace:\/\/invite#([A-Za-z0-9_-]{32,1500})$/);
  assert(match, 'Paste the entire invitation link.');
  const i = invitation.parse(JSON.parse(decode(match[1]).toString()));
  assert(i.relay === validateRelay(i.relay), 'Invalid relay.');
  return i;
}
export function pairingCode(a: string, b: string, nonce: string) {
  const hex = hash(JSON.stringify(['friends/pairing/v1', ...[a, b].sort(), nonce]))
    .slice(0, 12)
    .toUpperCase();
  return hex.slice(0, 4) + ' ' + hex.slice(4, 8) + ' ' + hex.slice(8);
}
