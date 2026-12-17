import { describe, expect, inject, it } from "vitest";
import {
  aadFor, decryptJson, encryptJson, generateDeviceKeys, randomKey, seal, unseal, unwrapWithSecret, wrapWithSecret,
  type AuthResult, type Entry, type ServerMsg, type TeamDetail,
} from "@adapt/protocol";

const server = () => inject("server");

async function api<T>(method: string, path: string, token: string | null, body?: unknown): Promise<{ status: number; data: T }> {
  const r = await fetch(server() + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: (await r.json().catch(() => null)) as T };
}

async function signIn(login: string) {
  const keys = generateDeviceKeys();
  const r = await api<AuthResult>("POST", "/auth/dev", null, { login, device: { publicKey: keys.publicKey, name: "Test Mac" } });
  expect(r.status).toBe(200);
  return { ...r.data, keys };
}

class Sock {
  ws: WebSocket;
  inbox: ServerMsg[] = [];
  waiters: { pred: (m: ServerMsg) => boolean; res: (m: ServerMsg) => void }[] = [];
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMsg;
      const w = this.waiters.find((x) => x.pred(m));
      if (w) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.res(m);
      } else this.inbox.push(m);
    };
  }
  opened() {
    return new Promise<void>((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = () => rej(new Error("ws error"));
    });
  }
  next<T extends ServerMsg["t"]>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, ms = 5000): Promise<Extract<ServerMsg, { t: T }>> {
    const i = this.inbox.findIndex((m) => m.t === t && pred(m as never));
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0] as never);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`timeout waiting for ${t}`)), ms);
      this.waiters.push({ pred: (m) => m.t === t && pred(m as never), res: (m) => { clearTimeout(timer); res(m as never); } });
    });
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  closed() {
    return new Promise<CloseEvent>((res) => (this.ws.onclose = (e) => res(e)));
  }
}

async function connect(token: string, teamId: string) {
  const t = await api<{ ticket: string }>("POST", `/teams/${teamId}/ws-ticket`, token);
  expect(t.status).toBe(200);
  const s = new Sock(server().replace("http", "ws") + `/ws/${teamId}?ticket=${t.data.ticket}`);
  await s.opened();
  return s;
}

describe("team server", () => {
  it("serves config with dev sign-in on", async () => {
    const r = await api<{ devAuth: boolean; protocol: number }>("GET", "/config", null);
    expect(r.data.devAuth).toBe(true);
    expect(r.data.protocol).toBe(1);
  });

  it("refuses requests without a valid token", async () => {
    expect((await api("GET", "/me", null)).status).toBe(401);
    expect((await api("GET", "/me", "nope")).status).toBe(401);
  });

  it("runs the whole team flow: create, invite, join, chat, presence, catch-up, removal", async () => {
    const alice = await signIn("alice");
    const bob = await signIn("bob");
    const carol = await signIn("carol");

    // Alice creates a team with a key only her device can open.
    const teamKey = randomKey();
    const created = await api<TeamDetail>("POST", "/teams", alice.token, { name: "Rockets", keys: [{ deviceId: alice.deviceId, sealed: seal(teamKey, alice.keys.publicKey) }] });
    expect(created.status).toBe(201);
    const team = created.data;
    expect(unseal(team.myKeys[0].sealed, alice.keys)).toBe(teamKey);

    // Strangers can't see it.
    expect((await api("GET", `/teams/${team.id}`, bob.token)).status).toBe(404);
    expect((await api("POST", `/teams/${team.id}/ws-ticket`, bob.token)).status).toBe(404);

    // Alice invites Bob by name, with the key wrapped in the link secret.
    const secret = randomKey();
    const inv = await api<{ code: string; url: string }>("POST", `/teams/${team.id}/invites`, alice.token, {
      lockedLogin: "bob", wrappedKey: wrapWithSecret(teamKey, secret, team.id), keyVersion: 1,
    });
    expect(inv.status).toBe(201);
    expect(inv.data.url).toContain(`/i/${inv.data.code}`);

    // The invite page renders and never contains the secret.
    const page = await fetch(inv.data.url).then((r) => r.text());
    expect(page).toContain("Rockets");
    expect(page).not.toContain(secret);

    // Carol can't use Bob's invite.
    const wrong = await api<{ code: string }>("POST", `/invites/${inv.data.code}/accept`, carol.token);
    expect(wrong.status).toBe(403);

    const info = await api<{ wrappedKey: string; teamId: string }>("GET", `/invites/${inv.data.code}`, null);
    const joined = await api<TeamDetail>("POST", `/invites/${inv.data.code}/accept`, bob.token);
    expect(joined.status).toBe(200);
    const bobKey = unwrapWithSecret(info.data.wrappedKey, secret, info.data.teamId);
    expect(bobKey).toBe(teamKey);
    // Used once only.
    expect((await api("POST", `/invites/${inv.data.code}/accept`, carol.token)).status).toBe(410);

    // Bob's device lacks a sealed key, so it's listed as missing until someone shares it.
    let detail = (await api<TeamDetail>("GET", `/teams/${team.id}`, alice.token)).data;
    expect(detail.missingKeys).toContain(bob.deviceId);
    expect((await api("PUT", `/teams/${team.id}/keys`, alice.token, { version: 1, keys: [{ deviceId: bob.deviceId, sealed: seal(teamKey, bob.keys.publicKey) }] })).status).toBe(200);
    detail = (await api<TeamDetail>("GET", `/teams/${team.id}`, bob.token)).data;
    expect(detail.missingKeys).toEqual([]);
    expect(unseal(detail.myKeys[0].sealed, bob.keys)).toBe(teamKey);
    // Keys can't be given to outsiders.
    expect((await api("PUT", `/teams/${team.id}/keys`, alice.token, { version: 1, keys: [{ deviceId: carol.deviceId, sealed: seal(teamKey, carol.keys.publicKey) }] })).status).toBe(400);

    // Live chat.
    const a = await connect(alice.token, team.id);
    a.send({ t: "hello", since: 0, v: 1 });
    expect((await a.next("backlog")).entries).toEqual([]);
    const b = await connect(bob.token, team.id);
    b.send({ t: "hello", since: 0, v: 1 });
    await b.next("backlog");
    const pres = await a.next("presence", (m) => m.online.length === 2);
    expect(pres.online.map((p) => p.userId).sort()).toEqual([alice.user.id, bob.user.id].sort());

    const aad = aadFor(team.id, "s1", alice.user.id, 1, "entry");
    const enc = encryptJson(teamKey, { k: "human", text: "hello bob", mentions: ["bob"], to: "team" }, aad);
    a.send({ t: "post", clientId: "client-0001", sessionId: "s1", keyVersion: 1, ...enc });
    const gotB = await b.next("entry");
    const gotA = await a.next("entry");
    expect(gotA.entry.seq).toBe(gotB.entry.seq);
    expect(gotB.entry.sender).toBe(alice.user.id);
    expect(decryptJson(bobKey, gotB.entry.nonce, gotB.entry.ct, aadFor(team.id, gotB.entry.sessionId, gotB.entry.sender, 1, "entry"))).toMatchObject({ text: "hello bob" });

    // Retrying the same message doesn't duplicate it.
    a.send({ t: "post", clientId: "client-0001", sessionId: "s1", keyVersion: 1, ...enc });
    expect((await a.next("dup")).seq).toBe(gotA.entry.seq);

    // Malformed posts are refused.
    a.send({ t: "post", clientId: "client-0002", sessionId: "s1", keyVersion: 1, nonce: "short", ct: "x" });
    expect((await a.next("error")).code).toBe("bad_post");

    // Ephemeral messages go to others only.
    const e = encryptJson(teamKey, { k: "typing" }, aadFor(team.id, "s1", alice.user.id, 1, "eph"));
    a.send({ t: "eph", sessionId: "s1", keyVersion: 1, ...e });
    expect((await b.next("eph")).from).toBe(alice.user.id);

    // Catch-up after reconnecting.
    for (let i = 0; i < 5; i++) {
      const x = encryptJson(teamKey, { k: "human", text: `m${i}`, mentions: [], to: "team" }, aad);
      a.send({ t: "post", clientId: `client-1${i}xxxx`, sessionId: "s1", keyVersion: 1, ...x });
      await a.next("entry");
    }
    const b2 = await connect(bob.token, team.id);
    b2.send({ t: "hello", since: gotB.entry.seq, v: 1 });
    const back = await b2.next("backlog");
    expect(back.entries.map((x: Entry) => x.seq)).toEqual([2, 3, 4, 5, 6].map((n) => n + gotB.entry.seq - 1));
    expect(back.more).toBe(false);

    // Old apps are told to update.
    b2.send({ t: "hello", since: 0, v: 999 });
    expect((await b2.next("error")).code).toBe("old_protocol");

    // Only the owner removes people; removal kicks their sockets.
    expect((await api("DELETE", `/teams/${team.id}/members/${encodeURIComponent(alice.user.id)}`, bob.token)).status).toBe(403);
    const bClosed = b.closed();
    expect((await api("DELETE", `/teams/${team.id}/members/${encodeURIComponent(bob.user.id)}`, alice.token)).status).toBe(200);
    const kicked = await bClosed;
    expect(kicked.code).toBe(4003);
    expect((await api("GET", `/teams/${team.id}`, bob.token)).status).toBe(404);

    // Owner rotates the key for the people left.
    const k2 = randomKey();
    const rot = await api<TeamDetail>("POST", `/teams/${team.id}/rotate`, alice.token, { version: 2, keys: [{ deviceId: alice.deviceId, sealed: seal(k2, alice.keys.publicKey) }] });
    expect(rot.status).toBe(200);
    expect(rot.data.keyVersion).toBe(2);
    expect((await api("POST", `/teams/${team.id}/rotate`, alice.token, { version: 2, keys: [] })).status).toBe(409);

    // Deleting the team closes everything.
    const aClosed = a.closed();
    expect((await api("DELETE", `/teams/${team.id}`, alice.token)).status).toBe(200);
    expect((await aClosed).code).toBe(4004);
    expect((await api("GET", `/teams/${team.id}`, alice.token)).status).toBe(404);
    b2.ws.close();
  });

  it("signing out removes the device and its keys", async () => {
    const dana = await signIn("dana");
    const k = randomKey();
    const t = (await api<TeamDetail>("POST", "/teams", dana.token, { name: "Solo", keys: [{ deviceId: dana.deviceId, sealed: seal(k, dana.keys.publicKey) }] })).data;
    expect((await api("POST", "/auth/logout", dana.token)).status).toBe(200);
    expect((await api("GET", "/me", dana.token)).status).toBe(401);
    const again = await signIn("dana");
    const d = (await api<TeamDetail>("GET", `/teams/${t.id}`, again.token)).data;
    expect(d.myKeys).toEqual([]);
    expect(d.missingKeys).toContain(again.deviceId);
  });
});
