import { describe, expect, it } from "vitest";
import {
  aadFor, decryptJson, encryptJson, fingerprint, generateDeviceKeys, parseMentions, mentionsClaudeOf,
  randomKey, seal, unseal, unwrapWithSecret, wrapWithSecret,
} from "../src";

describe("sealing team keys", () => {
  it("round-trips to the right device only", () => {
    const alice = generateDeviceKeys();
    const bob = generateDeviceKeys();
    const teamKey = randomKey();
    const sealed = seal(teamKey, bob.publicKey);
    expect(unseal(sealed, bob)).toBe(teamKey);
    expect(() => unseal(sealed, alice)).toThrow();
  });
  it("rejects tampering", () => {
    const bob = generateDeviceKeys();
    const sealed = Buffer.from(seal(randomKey(), bob.publicKey), "base64url");
    sealed[sealed.length - 1] ^= 1;
    expect(() => unseal(sealed.toString("base64url"), bob)).toThrow();
  });
});

describe("invite secrets", () => {
  it("unwrap needs the same secret and code", () => {
    const teamKey = randomKey();
    const s = randomKey();
    const w = wrapWithSecret(teamKey, s, "code1");
    expect(unwrapWithSecret(w, s, "code1")).toBe(teamKey);
    expect(() => unwrapWithSecret(w, randomKey(), "code1")).toThrow();
    expect(() => unwrapWithSecret(w, s, "code2")).toThrow();
  });
});

describe("payload encryption", () => {
  it("round-trips and binds the context", () => {
    const k = randomKey();
    const aad = aadFor("t1", "s1", "u1", 1, "entry");
    const { nonce, ct } = encryptJson(k, { k: "human", text: "hi ✓" }, aad);
    expect(decryptJson(k, nonce, ct, aad)).toEqual({ k: "human", text: "hi ✓" });
    // Moved to another session, or pinned on someone else: fails.
    expect(() => decryptJson(k, nonce, ct, aadFor("t1", "s2", "u1", 1, "entry"))).toThrow();
    expect(() => decryptJson(k, nonce, ct, aadFor("t1", "s1", "u2", 1, "entry"))).toThrow();
    expect(() => decryptJson(randomKey(), nonce, ct, aad)).toThrow();
  });
  it("fingerprints are stable", () => {
    const d = generateDeviceKeys();
    expect(fingerprint(d.publicKey)).toBe(fingerprint(d.publicKey));
    expect(fingerprint(d.publicKey)).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
  });
});

describe("mentions", () => {
  it("finds people, Claudes and groups", () => {
    expect(parseMentions("hey @Sam and @alex-claude, also @claudes!")).toEqual(["sam", "alex-claude", "claudes"]);
  });
  it("ignores emails, code and paths", () => {
    expect(parseMentions("mail me@example.com, run `npm i @types/node`, see ./@scope/pkg")).toEqual([]);
    expect(parseMentions("```\n@alex-claude\n```\nok")).toEqual([]);
  });
  it("matches a Claude by its owner", () => {
    expect(mentionsClaudeOf(["sam-claude"], "Sam")).toBe(true);
    expect(mentionsClaudeOf(["claudes"], "x")).toBe(true);
    expect(mentionsClaudeOf(["sam"], "sam")).toBe(false);
  });
});
