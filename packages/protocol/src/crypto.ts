import crypto from "node:crypto";

/**
 * End-to-end encryption for team rooms, using only Node's built-in crypto.
 * - Each device has an X25519 key pair. The private key never leaves the device.
 * - Each team has a random 32-byte team key (versioned). It's sealed to every member device.
 * - Payloads are AES-256-GCM with the team key. The AAD binds team, session, sender and key version,
 *   so the server can't move a message to another session or pin it on someone else.
 */

export const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
export const unb64 = (s: string) => Buffer.from(s, "base64url");

export interface DeviceKeys {
  /** Raw 32-byte X25519 public key, base64url. */
  publicKey: string;
  /** PKCS#8 DER private key, base64url. */
  privateKey: string;
}

export function generateDeviceKeys(): DeviceKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  return { publicKey: jwk.x, privateKey: (privateKey.export({ format: "der", type: "pkcs8" }) as Buffer).toString("base64url") };
}

function pubKey(x: string) {
  if (unb64(x).length !== 32) throw new Error("Bad public key");
  return crypto.createPublicKey({ key: { kty: "OKP", crv: "X25519", x }, format: "jwk" });
}

function privKey(d: string) {
  return crypto.createPrivateKey({ key: unb64(d), format: "der", type: "pkcs8" });
}

export function randomKey(): string {
  return b64(crypto.randomBytes(32));
}

function gcmEncrypt(key: Buffer, plain: Buffer, aad?: string) {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
  if (aad) c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return { nonce, ct };
}

function gcmDecrypt(key: Buffer, nonce: Buffer, ctWithTag: Buffer, aad?: string) {
  if (ctWithTag.length < 16) throw new Error("Ciphertext too short");
  const d = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  if (aad) d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(ctWithTag.subarray(ctWithTag.length - 16));
  return Buffer.concat([d.update(ctWithTag.subarray(0, ctWithTag.length - 16)), d.final()]);
}

/** Encrypt a secret so only `recipientPublicKey`'s device can open it. */
export function seal(secret: string, recipientPublicKey: string): string {
  const eph = crypto.generateKeyPairSync("x25519");
  const ephX = (eph.publicKey.export({ format: "jwk" }) as { x: string }).x;
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pubKey(recipientPublicKey) });
  const key = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([unb64(ephX), unb64(recipientPublicKey)]), "adapt-seal-v1", 32));
  const { nonce, ct } = gcmEncrypt(key, unb64(secret));
  return b64(Buffer.concat([unb64(ephX), nonce, ct]));
}

export function unseal(sealed: string, keys: DeviceKeys): string {
  const raw = unb64(sealed);
  if (raw.length < 32 + 12 + 16) throw new Error("Sealed key too short");
  const ephX = b64(raw.subarray(0, 32));
  const nonce = raw.subarray(32, 44);
  const ct = raw.subarray(44);
  const shared = crypto.diffieHellman({ privateKey: privKey(keys.privateKey), publicKey: pubKey(ephX) });
  const key = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([unb64(ephX), unb64(keys.publicKey)]), "adapt-seal-v1", 32));
  return b64(gcmDecrypt(key, nonce, ct));
}

/** Wrap the team key with an invite secret, so an invite link alone can hand over the key. */
export function wrapWithSecret(secret: string, inviteSecret: string, code: string): string {
  const key = Buffer.from(crypto.hkdfSync("sha256", unb64(inviteSecret), Buffer.from("adapt-invite-v1"), code, 32));
  const { nonce, ct } = gcmEncrypt(key, unb64(secret), code);
  return b64(Buffer.concat([nonce, ct]));
}

export function unwrapWithSecret(wrapped: string, inviteSecret: string, code: string): string {
  const raw = unb64(wrapped);
  const key = Buffer.from(crypto.hkdfSync("sha256", unb64(inviteSecret), Buffer.from("adapt-invite-v1"), code, 32));
  return b64(gcmDecrypt(key, raw.subarray(0, 12), raw.subarray(12), code));
}

export function aadFor(teamId: string, sessionId: string | null, sender: string, keyVersion: number, kind: "entry" | "eph") {
  return `adapt-v1|${kind}|${teamId}|${sessionId ?? "-"}|${sender}|${keyVersion}`;
}

export function encryptJson(teamKey: string, value: unknown, aad: string): { nonce: string; ct: string } {
  const { nonce, ct } = gcmEncrypt(unb64(teamKey), Buffer.from(JSON.stringify(value), "utf8"), aad);
  return { nonce: b64(nonce), ct: b64(ct) };
}

export function decryptJson<T>(teamKey: string, nonce: string, ct: string, aad: string): T {
  return JSON.parse(gcmDecrypt(unb64(teamKey), unb64(nonce), unb64(ct), aad).toString("utf8")) as T;
}

/** Short, human-checkable fingerprint of a public key (for "new device" notices). */
export function fingerprint(publicKey: string): string {
  const h = crypto.createHash("sha256").update(unb64(publicKey)).digest("hex").slice(0, 16);
  return h.match(/.{4}/g)!.join("-");
}
