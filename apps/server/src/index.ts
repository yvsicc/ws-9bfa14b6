import type { AuthResult, DeviceInfo, InviteInfo, PublicUser, Role, ServerConfig, TeamDetail, TeamSummary } from "@adapt/protocol/types";
import { PROTOCOL_VERSION } from "@adapt/protocol/types";
import { SCHEMA } from "./schema";
import { HttpError, B64URL, json, randomToken, readJson, sha256, str } from "./util";
import { invitePage } from "./landing";
import { TeamRoom } from "./room";

export { TeamRoom };

export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace<TeamRoom>;
  GITHUB_CLIENT_ID?: string;
  DEV_AUTH?: string;
  APP_DOWNLOAD_URL?: string;
  SERVER_NAME?: string;
}

const DAY = 86_400_000;
const INVITE_TTL = 7 * DAY;
const MAX_TEAMS_PER_USER = 50;
const MAX_MEMBERS = 50;

let migrated: Promise<unknown> | null = null;
function migrate(env: Env) {
  migrated ??= env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => {
    migrated = null;
    throw e;
  });
  return migrated;
}

interface Auth {
  user: PublicUser;
  deviceId: string;
}

type Row = Record<string, unknown>;

const toUser = (r: Row): PublicUser => ({
  id: r.id as string,
  login: r.login as string,
  name: (r.name as string) ?? null,
  avatarUrl: (r.avatar_url as string) ?? null,
});

async function authenticate(req: Request, env: Env): Promise<Auth> {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token || !B64URL.test(token)) throw new HttpError(401, "Please sign in again.", "auth");
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT u.*, t.device_id FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?",
  ).bind(hash).first<Row>();
  if (!row) throw new HttpError(401, "Please sign in again.", "auth");
  // Touch at most once an hour to keep writes low.
  await env.DB.prepare("UPDATE tokens SET last_used = ? WHERE token_hash = ? AND last_used < ?").bind(Date.now(), hash, Date.now() - 3_600_000).run();
  return { user: toUser(row), deviceId: row.device_id as string };
}

async function membership(env: Env, teamId: string, userId: string): Promise<Role> {
  const r = await env.DB.prepare("SELECT role FROM members WHERE team_id = ? AND user_id = ?").bind(teamId, userId).first<Row>();
  if (!r) throw new HttpError(404, "Team not found, or you're not in it.", "not_member");
  return r.role as Role;
}

function room(env: Env, teamId: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(teamId));
}

async function notifyRoom(env: Env, teamId: string, path: string) {
  try {
    await room(env, teamId).fetch(`https://room${path}`, { method: "POST" });
  } catch (e) {
    console.error("notify failed", e);
  }
}

async function signIn(env: Env, u: PublicUser, device: { publicKey?: unknown; name?: unknown }): Promise<AuthResult> {
  const publicKey = str(device?.publicKey, "Device key", 64, 40);
  if (!B64URL.test(publicKey)) throw new HttpError(400, "Device key isn't valid.");
  const deviceName = str(device?.name ?? "Computer", "Device name", 80);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO users (id, login, name, avatar_url, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET login = excluded.login, name = excluded.name, avatar_url = excluded.avatar_url",
  ).bind(u.id, u.login, u.name, u.avatarUrl, now).run();
  let dev = await env.DB.prepare("SELECT id FROM devices WHERE user_id = ? AND public_key = ?").bind(u.id, publicKey).first<Row>();
  const deviceId = (dev?.id as string) ?? crypto.randomUUID();
  if (!dev) {
    await env.DB.prepare("INSERT INTO devices (id, user_id, public_key, name, created_at) VALUES (?, ?, ?, ?, ?)").bind(deviceId, u.id, publicKey, deviceName, now).run();
  }
  const token = randomToken();
  await env.DB.prepare("INSERT INTO tokens (token_hash, user_id, device_id, created_at, last_used) VALUES (?, ?, ?, ?, ?)").bind(await sha256(token), u.id, deviceId, now, now).run();
  if (!dev) {
    // New device: teammates' apps will seal the team keys for it.
    const teams = await env.DB.prepare("SELECT team_id FROM members WHERE user_id = ?").bind(u.id).all<Row>();
    await Promise.all(teams.results.map((t) => notifyRoom(env, t.team_id as string, "/notify")));
  }
  return { token, user: u, deviceId };
}

async function teamSummaries(env: Env, userId: string): Promise<TeamSummary[]> {
  const r = await env.DB.prepare(
    `SELECT t.*, m.role, (SELECT COUNT(*) FROM members x WHERE x.team_id = t.id) AS member_count
     FROM teams t JOIN members m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.created_at`,
  ).bind(userId).all<Row>();
  return r.results.map((t) => ({
    id: t.id as string,
    name: t.name as string,
    role: t.role as Role,
    keyVersion: Number(t.key_version),
    createdAt: Number(t.created_at),
    memberCount: Number(t.member_count),
  }));
}

async function teamDetail(env: Env, teamId: string, auth: Auth): Promise<TeamDetail> {
  await membership(env, teamId, auth.user.id);
  const t = await env.DB.prepare("SELECT * FROM teams WHERE id = ?").bind(teamId).first<Row>();
  if (!t) throw new HttpError(404, "Team not found.");
  const [members, devices, keys, missing] = await env.DB.batch<Row>([
    env.DB.prepare("SELECT u.*, m.role, m.joined_at FROM members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ? ORDER BY m.joined_at").bind(teamId),
    env.DB.prepare("SELECT d.* FROM devices d JOIN members m ON m.user_id = d.user_id WHERE m.team_id = ? ORDER BY d.created_at").bind(teamId),
    env.DB.prepare("SELECT * FROM team_keys WHERE team_id = ? AND device_id = ? ORDER BY version").bind(teamId, auth.deviceId),
    // Devices missing any key version (so new members can read older history too).
    env.DB.prepare(
      `SELECT d.id FROM devices d JOIN members m ON m.user_id = d.user_id AND m.team_id = ?
       WHERE (SELECT COUNT(*) FROM team_keys k WHERE k.team_id = ? AND k.device_id = d.id) < ?`,
    ).bind(teamId, teamId, Number(t.key_version)),
  ]);
  return {
    id: teamId,
    name: t.name as string,
    ownerId: t.owner_id as string,
    keyVersion: Number(t.key_version),
    createdAt: Number(t.created_at),
    members: members.results.map((m) => ({ ...toUser(m), role: m.role as Role, joinedAt: Number(m.joined_at) })),
    devices: devices.results.map(
      (d): DeviceInfo => ({ id: d.id as string, userId: d.user_id as string, publicKey: d.public_key as string, name: d.name as string, createdAt: Number(d.created_at) }),
    ),
    myKeys: keys.results.map((k) => ({ version: Number(k.version), deviceId: k.device_id as string, sealed: k.sealed as string, sealedBy: k.sealed_by as string })),
    missingKeys: missing.results.map((m) => m.id as string),
  };
}

interface KeyUpload {
  deviceId: string;
  sealed: string;
}

async function storeKeys(env: Env, teamId: string, version: number, keys: unknown, sealedBy: string) {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 500) throw new HttpError(400, "No keys given.");
  const devices = await env.DB.prepare("SELECT d.id FROM devices d JOIN members m ON m.user_id = d.user_id WHERE m.team_id = ?").bind(teamId).all<Row>();
  const allowed = new Set(devices.results.map((d) => d.id as string));
  const stmts = [];
  for (const k of keys as KeyUpload[]) {
    if (!allowed.has(k?.deviceId)) throw new HttpError(400, "That device isn't in this team.");
    if (typeof k.sealed !== "string" || k.sealed.length > 400 || !B64URL.test(k.sealed)) throw new HttpError(400, "Bad sealed key.");
    stmts.push(
      env.DB.prepare("INSERT INTO team_keys (team_id, version, device_id, sealed, sealed_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(teamId, version, k.deviceId, k.sealed, sealedBy),
    );
  }
  await env.DB.batch(stmts);
}

async function inviteInfo(env: Env, code: string): Promise<InviteInfo> {
  if (!B64URL.test(code) || code.length > 64) throw new HttpError(404, "That invite doesn't exist.");
  const r = await env.DB.prepare(
    `SELECT i.*, t.name AS team_name, u.id AS uid, u.login, u.name, u.avatar_url
     FROM invites i JOIN teams t ON t.id = i.team_id JOIN users u ON u.id = i.created_by WHERE i.code = ?`,
  ).bind(code).first<Row>();
  if (!r) throw new HttpError(404, "That invite doesn't exist, or the team was deleted.");
  return {
    code,
    teamId: r.team_id as string,
    teamName: r.team_name as string,
    invitedBy: toUser({ id: r.uid, login: r.login, name: r.name, avatar_url: r.avatar_url }),
    lockedLogin: (r.locked_login as string) ?? null,
    expiresAt: Number(r.expires_at),
    used: !!r.used_by,
    expired: Number(r.expires_at) < Date.now(),
    wrappedKey: (r.wrapped_key as string) ?? null,
    keyVersion: Number(r.key_version),
  };
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const m = req.method;
  const seg = p.split("/").filter(Boolean);
  await migrate(env);

  if (m === "GET" && (p === "/" || p === "/config")) {
    const cfg: ServerConfig = {
      name: env.SERVER_NAME || "Adapt team server",
      protocol: PROTOCOL_VERSION,
      githubClientId: env.GITHUB_CLIENT_ID || null,
      devAuth: env.DEV_AUTH === "1",
      downloadUrl: env.APP_DOWNLOAD_URL || null,
    };
    return json(cfg);
  }

  // Invite page for people clicking the link in a browser.
  if (m === "GET" && seg[0] === "i" && seg.length === 2) {
    let info: InviteInfo | null = null;
    try {
      info = await inviteInfo(env, seg[1]);
    } catch {
      info = null;
    }
    return new Response(invitePage(info, url.origin, env.APP_DOWNLOAD_URL || null), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY" },
    });
  }

  if (m === "POST" && p === "/auth/github") {
    const body = await readJson<{ githubToken?: string; device?: { publicKey?: string; name?: string } }>(req);
    const gh = str(body.githubToken, "GitHub token", 400);
    const r = await fetch("https://api.github.com/user", {
      headers: { authorization: `Bearer ${gh}`, "user-agent": "adapt-team-server", accept: "application/vnd.github+json" },
    });
    if (!r.ok) throw new HttpError(401, "GitHub didn't accept that sign-in. Try again.", "github");
    const u = (await r.json()) as { id: number; login: string; name: string | null; avatar_url: string | null };
    return json(await signIn(env, { id: `gh:${u.id}`, login: u.login, name: u.name, avatarUrl: u.avatar_url }, body.device ?? {}));
  }

  if (m === "POST" && p === "/auth/dev") {
    if (env.DEV_AUTH !== "1") throw new HttpError(404, "Not found.");
    const body = await readJson<{ login?: string; device?: { publicKey?: string; name?: string } }>(req);
    const login = str(body.login, "Name", 39);
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(login)) throw new HttpError(400, "Use letters, numbers and dashes.");
    return json(await signIn(env, { id: `dev:${login.toLowerCase()}`, login, name: null, avatarUrl: null }, body.device ?? {}));
  }

  // Anyone with the link can see who invited them where. The key inside needs the secret from the link.
  if (m === "GET" && seg[0] === "invites" && seg.length === 2) return json(await inviteInfo(env, seg[1]));

  const auth = await authenticate(req, env);

  if (m === "POST" && p === "/auth/logout") {
    const token = (req.headers.get("authorization") ?? "").slice(7);
    const teams = await env.DB.prepare("SELECT team_id FROM members WHERE user_id = ?").bind(auth.user.id).all<Row>();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM tokens WHERE token_hash = ?").bind(await sha256(token)),
      // A signed-out device gets no more team keys.
      env.DB.prepare("DELETE FROM team_keys WHERE device_id = ?").bind(auth.deviceId),
      env.DB.prepare("DELETE FROM devices WHERE id = ? AND NOT EXISTS (SELECT 1 FROM tokens WHERE device_id = ?)").bind(auth.deviceId, auth.deviceId),
    ]);
    await Promise.all(teams.results.map((t) => notifyRoom(env, t.team_id as string, "/notify")));
    return json({ ok: true });
  }

  if (m === "GET" && p === "/me") {
    return json({ user: auth.user, deviceId: auth.deviceId, teams: await teamSummaries(env, auth.user.id) });
  }

  if (m === "POST" && p === "/teams") {
    const body = await readJson<{ name?: string; keys?: KeyUpload[] }>(req);
    const name = str(body.name, "Team name", 60);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE user_id = ?").bind(auth.user.id).first<Row>();
    if (Number(count?.n) >= MAX_TEAMS_PER_USER) throw new HttpError(400, "You're in too many teams already.");
    const id = crypto.randomUUID();
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO teams (id, name, owner_id, key_version, created_at) VALUES (?, ?, ?, 1, ?)").bind(id, name, auth.user.id, now),
      env.DB.prepare("INSERT INTO members (team_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, auth.user.id, now),
    ]);
    await storeKeys(env, id, 1, body.keys, auth.deviceId);
    return json(await teamDetail(env, id, auth), 201);
  }

  if (seg[0] === "teams" && seg[1]) {
    const teamId = seg[1];
    const role = await membership(env, teamId, auth.user.id);
    const rest = seg.slice(2).join("/");

    if (m === "GET" && rest === "") return json(await teamDetail(env, teamId, auth));

    if (m === "PATCH" && rest === "") {
      if (role !== "owner") throw new HttpError(403, "Only the owner can rename the team.");
      const body = await readJson<{ name?: string }>(req);
      await env.DB.prepare("UPDATE teams SET name = ? WHERE id = ?").bind(str(body.name, "Team name", 60), teamId).run();
      await notifyRoom(env, teamId, "/notify");
      return json(await teamDetail(env, teamId, auth));
    }

    if (m === "DELETE" && rest === "") {
      if (role !== "owner") throw new HttpError(403, "Only the owner can delete the team.");
      await env.DB.batch([
        env.DB.prepare("DELETE FROM teams WHERE id = ?").bind(teamId),
        env.DB.prepare("DELETE FROM members WHERE team_id = ?").bind(teamId),
        env.DB.prepare("DELETE FROM team_keys WHERE team_id = ?").bind(teamId),
        env.DB.prepare("DELETE FROM invites WHERE team_id = ?").bind(teamId),
        env.DB.prepare("DELETE FROM ws_tickets WHERE team_id = ?").bind(teamId),
      ]);
      await notifyRoom(env, teamId, "/destroy");
      return json({ ok: true });
    }

    if (m === "PUT" && rest === "keys") {
      const body = await readJson<{ version?: number; keys?: KeyUpload[] }>(req, 300_000);
      const t = await env.DB.prepare("SELECT key_version FROM teams WHERE id = ?").bind(teamId).first<Row>();
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 1 || version > Number(t?.key_version)) throw new HttpError(400, "Unknown key version.");
      await storeKeys(env, teamId, version, body.keys, auth.deviceId);
      await notifyRoom(env, teamId, "/notify");
      return json({ ok: true });
    }

    if (m === "POST" && rest === "rotate") {
      if (role !== "owner") throw new HttpError(403, "Only the owner can rotate the team key.");
      const body = await readJson<{ version?: number; keys?: KeyUpload[] }>(req, 300_000);
      const t = await env.DB.prepare("SELECT key_version FROM teams WHERE id = ?").bind(teamId).first<Row>();
      const next = Number(t?.key_version) + 1;
      if (Number(body.version) !== next) throw new HttpError(409, "Someone rotated the key already. Refresh and try again.", "conflict");
      await storeKeys(env, teamId, next, body.keys, auth.deviceId);
      await env.DB.prepare("UPDATE teams SET key_version = ? WHERE id = ?").bind(next, teamId).run();
      await notifyRoom(env, teamId, "/notify");
      return json(await teamDetail(env, teamId, auth));
    }

    if (seg[2] === "members" && seg[3] && m === "DELETE") {
      const target = decodeURIComponent(seg[3]);
      const self = target === auth.user.id;
      if (!self && role !== "owner") throw new HttpError(403, "Only the owner can remove people.");
      const targetRole = await membership(env, teamId, target);
      if (targetRole === "owner") throw new HttpError(400, self ? "The owner can't leave. Delete the team instead." : "You can't remove the owner.");
      await env.DB.batch([
        env.DB.prepare("DELETE FROM members WHERE team_id = ? AND user_id = ?").bind(teamId, target),
        env.DB.prepare("DELETE FROM team_keys WHERE team_id = ? AND device_id IN (SELECT id FROM devices WHERE user_id = ?)").bind(teamId, target),
      ]);
      await notifyRoom(env, teamId, `/kick?user=${encodeURIComponent(target)}`);
      return json({ ok: true });
    }

    if (rest === "invites" && m === "POST") {
      const body = await readJson<{ lockedLogin?: string | null; wrappedKey?: string | null; keyVersion?: number }>(req);
      const members = await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE team_id = ?").bind(teamId).first<Row>();
      if (Number(members?.n) >= MAX_MEMBERS) throw new HttpError(400, "This team is full.");
      const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE team_id = ? AND used_by IS NULL AND expires_at > ?").bind(teamId, Date.now()).first<Row>();
      if (Number(active?.n) >= 20) throw new HttpError(400, "Too many open invites. Cancel some first.");
      const locked = body.lockedLogin ? str(body.lockedLogin, "GitHub username", 39) : null;
      const wrapped = body.wrappedKey ?? null;
      if (wrapped !== null && (typeof wrapped !== "string" || wrapped.length > 200 || !B64URL.test(wrapped))) throw new HttpError(400, "Bad invite key.");
      const code = randomToken(12);
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO invites (code, team_id, created_by, locked_login, wrapped_key, key_version, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(code, teamId, auth.user.id, locked, wrapped, Number(body.keyVersion) || 1, now, now + INVITE_TTL).run();
      return json({ code, url: `${url.origin}/i/${code}`, expiresAt: now + INVITE_TTL }, 201);
    }

    if (rest === "invites" && m === "GET") {
      const r = await env.DB.prepare(
        "SELECT code, locked_login, created_at, expires_at, created_by FROM invites WHERE team_id = ? AND used_by IS NULL AND expires_at > ? ORDER BY created_at DESC",
      ).bind(teamId, Date.now()).all<Row>();
      return json(r.results.map((i) => ({ code: i.code, lockedLogin: i.locked_login ?? null, createdAt: Number(i.created_at), expiresAt: Number(i.expires_at), createdBy: i.created_by })));
    }

    if (seg[2] === "invites" && seg[3] && m === "DELETE") {
      await env.DB.prepare("DELETE FROM invites WHERE team_id = ? AND code = ?").bind(teamId, seg[3]).run();
      return json({ ok: true });
    }

    if (rest === "ws-ticket" && m === "POST") {
      const ticket = randomToken(24);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(Date.now()),
        env.DB.prepare("INSERT INTO ws_tickets (ticket_hash, user_id, device_id, team_id, expires_at) VALUES (?, ?, ?, ?, ?)").bind(
          await sha256(ticket), auth.user.id, auth.deviceId, teamId, Date.now() + 60_000,
        ),
      ]);
      return json({ ticket });
    }
  }

  if (seg[0] === "invites" && seg[1]) {
    const code = seg[1];
    if (m === "POST" && seg[2] === "accept") {
      const info = await inviteInfo(env, code);
      if (info.used) throw new HttpError(410, "That invite was already used. Ask for a new one.", "used");
      if (info.expired) throw new HttpError(410, "That invite expired. Ask for a new one.", "expired");
      if (info.lockedLogin && info.lockedLogin.toLowerCase() !== auth.user.login.toLowerCase())
        throw new HttpError(403, `That invite is for @${info.lockedLogin}. You're signed in as @${auth.user.login}.`, "wrong_user");
      const already = await env.DB.prepare("SELECT 1 FROM members WHERE team_id = ? AND user_id = ?").bind(info.teamId, auth.user.id).first();
      const now = Date.now();
      // Claim the invite atomically so two people can't both use it.
      const claim = await env.DB.prepare("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL").bind(auth.user.id, now, code).run();
      if (!claim.meta.changes) throw new HttpError(410, "That invite was already used. Ask for a new one.", "used");
      if (!already) {
        await env.DB.prepare("INSERT INTO members (team_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(info.teamId, auth.user.id, now).run();
        await notifyRoom(env, info.teamId, "/notify");
      }
      return json(await teamDetail(env, info.teamId, auth));
    }
  }

  throw new HttpError(404, "Not found.");
}

async function connect(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const teamId = url.pathname.split("/")[2];
  const ticket = url.searchParams.get("ticket") ?? "";
  if (!teamId || !ticket || !B64URL.test(ticket)) return json({ error: "Missing ticket." }, 401);
  await migrate(env);
  const hash = await sha256(ticket);
  const row = await env.DB.prepare("SELECT * FROM ws_tickets WHERE ticket_hash = ? AND team_id = ?").bind(hash, teamId).first<Row>();
  await env.DB.prepare("DELETE FROM ws_tickets WHERE ticket_hash = ?").bind(hash).run();
  if (!row || Number(row.expires_at) < Date.now()) return json({ error: "Ticket expired. Reconnect." }, 401);
  await membership(env, teamId, row.user_id as string);
  const headers = new Headers(req.headers);
  headers.set("x-user", row.user_id as string);
  headers.set("x-device", row.device_id as string);
  return room(env, teamId).fetch(new Request("https://room/connect", { headers }));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/ws/") && req.headers.get("upgrade")?.toLowerCase() === "websocket") return await connect(req, env);
      return await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      console.error(e);
      return json({ error: "Something went wrong on the server.", code: "server" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
