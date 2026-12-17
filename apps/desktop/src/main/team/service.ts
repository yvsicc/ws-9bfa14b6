import crypto from "node:crypto";
import {
  aadFor, decryptJson, encryptJson, fingerprint, generateDeviceKeys, randomKey, seal, unseal, unwrapWithSecret, wrapWithSecret,
  type DeviceKeys,
} from "@adapt/protocol";
import type { Entry, EphemeralPayload, InviteInfo, Payload, Presence, ServerConfig, TeamDetail } from "@adapt/protocol/types";
import type { Account, ConnState, GithubSignIn, LiveEvent, TeamEntryView, TeamView } from "../../shared/types";
import { Cloud, CloudError, normalizeServerUrl } from "../cloud/http";
import { TeamConnection } from "../cloud/connection";
import { startDeviceFlow, waitForDeviceFlow, type DeviceCode } from "../cloud/github";
import type { Vault } from "../cloud/vault";
import type { Store } from "../store";

interface StoredAccount extends Account {
  token: string;
}

interface TeamState {
  detail: TeamDetail;
  conn: TeamConnection;
  online: Set<string>;
}

export interface EntryHook {
  (teamId: string, entry: TeamEntryView, live: boolean): void;
}

/** Parse the different shapes an invite can arrive in. */
export function parseInvite(link: string): { serverUrl: string | null; code: string; secret: string | null } {
  const s = link.trim();
  try {
    const u = new URL(s);
    if (u.protocol === "adapt:") {
      const code = u.searchParams.get("code") ?? "";
      const server = u.searchParams.get("server");
      if (!code) throw new Error();
      return { serverUrl: server ? normalizeServerUrl(server) : null, code, secret: u.searchParams.get("k") };
    }
    const m = u.pathname.match(/\/i\/([A-Za-z0-9_-]+)\/?$/);
    if (m) {
      const k = u.hash.match(/k=([A-Za-z0-9_-]+)/);
      return { serverUrl: u.origin, code: m[1], secret: k ? k[1] : null };
    }
  } catch {
    /* not a URL */
  }
  if (/^[A-Za-z0-9_-]{8,64}$/.test(s)) return { serverUrl: null, code: s, secret: null };
  throw new CloudError(0, "That isn't an Adapt invite link.", "bad_invite");
}

/**
 * Everything about being signed in to a team server: the account, teams, team keys,
 * live connections and the encrypted log.
 */
export class TeamService {
  private account: StoredAccount | null = null;
  private cloud: Cloud | null = null;
  private teams = new Map<string, TeamState>();
  private keys = new Map<string, Map<number, string>>();
  private gh: { abort: AbortController; code: DeviceCode; serverUrl: string; clientId: string } | null = null;
  private refreshing: Promise<TeamView[]> | null = null;
  private sessionsTimer = new Map<string, NodeJS.Timeout>();
  onEntry: EntryHook = () => {};
  onTeamGone: (teamId: string) => void = () => {};

  constructor(
    private store: Store,
    private vault: Vault,
    private emit: (e: LiveEvent) => void,
  ) {}

  /* ---------------- Account ---------------- */

  me(): Account | null {
    return this.account ? { serverUrl: this.account.serverUrl, user: this.account.user, deviceId: this.account.deviceId } : null;
  }

  myId(): string | null {
    return this.account?.user.id ?? null;
  }

  myLogin(): string | null {
    return this.account?.user.login ?? null;
  }

  private deviceKeys(): DeviceKeys {
    let k = this.vault.get<DeviceKeys>("device");
    if (!k) {
      k = generateDeviceKeys();
      this.vault.set("device", k);
    }
    return k;
  }

  /** A short, friendly device name: the kind of computer plus its key fingerprint, so teammates can tell devices apart. */
  private deviceInfo() {
    const pub = this.deviceKeys().publicKey;
    const kind = process.platform === "darwin" ? "Mac" : process.platform === "win32" ? "Windows PC" : "Linux PC";
    return { publicKey: pub, name: `${kind} · ${fingerprint(pub).slice(0, 4)}` };
  }

  async init() {
    const a = this.vault.get<StoredAccount>("account");
    if (!a) return;
    this.account = a;
    this.cloud = new Cloud(a.serverUrl, a.token);
    // Show cached teams right away, then refresh from the server.
    for (const id of this.store.getSetting<string[]>("teams:list", [])) {
      const detail = this.store.getSetting<TeamDetail | null>(`team:${id}:detail`, null);
      if (detail) this.addTeam(detail);
    }
    this.loadKeys();
    this.emitTeams();
    this.refreshTeams().catch(() => {
      /* offline: cached teams stay, connections keep retrying */
    });
  }

  private loadKeys() {
    for (const id of this.teams.keys()) {
      const saved = this.vault.get<Record<string, string>>(`teamkeys:${id}`) ?? {};
      this.keys.set(id, new Map(Object.entries(saved).map(([v, k]) => [Number(v), k])));
    }
  }

  private saveKey(teamId: string, version: number, key: string) {
    const m = this.keys.get(teamId) ?? new Map<number, string>();
    if (m.get(version) === key) return false;
    m.set(version, key);
    this.keys.set(teamId, m);
    this.vault.set(`teamkeys:${teamId}`, Object.fromEntries(m));
    return true;
  }

  async serverConfig(url: string): Promise<ServerConfig> {
    return new Cloud(normalizeServerUrl(url)).config();
  }

  private async finishSignIn(serverUrl: string, res: { token: string; user: Account["user"]; deviceId: string }) {
    if (this.account) await this.signOut(true);
    this.account = { serverUrl, token: res.token, user: res.user, deviceId: res.deviceId };
    this.vault.set("account", this.account);
    this.store.setSetting("serverUrl", serverUrl);
    this.cloud = new Cloud(serverUrl, res.token);
    this.emit({ type: "account", account: this.me() });
    await this.refreshTeams().catch(() => {});
    return this.me()!;
  }

  async signInDev(url: string, login: string) {
    const serverUrl = normalizeServerUrl(url);
    const res = await new Cloud(serverUrl).authDev(login, this.deviceInfo());
    return this.finishSignIn(serverUrl, res);
  }

  async signInGithubStart(url: string): Promise<GithubSignIn> {
    const serverUrl = normalizeServerUrl(url);
    const cfg = await new Cloud(serverUrl).config();
    if (!cfg.githubClientId) throw new CloudError(0, "This team server isn't set up for GitHub sign-in yet. See the README: Deploy the team server.", "no_github");
    this.gh?.abort.abort();
    const code = await startDeviceFlow(cfg.githubClientId);
    this.gh = { abort: new AbortController(), code, serverUrl, clientId: cfg.githubClientId };
    return { userCode: code.userCode, verificationUri: code.verificationUri, expiresAt: code.expiresAt };
  }

  async signInGithubWait(): Promise<Account> {
    const g = this.gh;
    if (!g) throw new CloudError(0, "Start the GitHub sign-in first.", "no_flow");
    try {
      const token = await waitForDeviceFlow(g.clientId, g.code, g.abort.signal);
      const res = await new Cloud(g.serverUrl).authGithub(token, this.deviceInfo());
      return await this.finishSignIn(g.serverUrl, res);
    } finally {
      if (this.gh === g) this.gh = null;
    }
  }

  signInGithubCancel() {
    this.gh?.abort.abort();
    this.gh = null;
  }

  async signOut(quiet = false) {
    const cloud = this.cloud;
    for (const [id, t] of this.teams) {
      t.conn.stop();
      this.store.deleteTeamData(id, true);
      this.vault.delete(`teamkeys:${id}`);
    }
    this.teams.clear();
    this.keys.clear();
    this.store.setSetting("teams:list", []);
    this.account = null;
    this.cloud = null;
    this.vault.delete("account");
    try {
      await cloud?.logout();
    } catch {
      /* best effort */
    }
    if (!quiet) {
      this.emit({ type: "account", account: null });
      this.emitTeams();
    }
  }

  private requireCloud(): Cloud {
    if (!this.cloud || !this.account) throw new CloudError(401, "Sign in to a team server first.", "signed_out");
    return this.cloud;
  }

  /** The server says our token is no good any more. */
  private async handleAuthLost() {
    await this.signOut();
    this.emit({ type: "toast", kind: "error", message: "You were signed out of the team server. Sign in again." });
  }

  /* ---------------- Teams ---------------- */

  private addTeam(detail: TeamDetail): TeamState {
    let t = this.teams.get(detail.id);
    if (t) {
      t.detail = detail;
      return t;
    }
    const teamId = detail.id;
    const conn = new TeamConnection(
      teamId,
      () => this.cloud,
      () => this.store.lastSeq(teamId),
      {
        onEntries: (entries, live) => this.ingest(teamId, entries, live),
        onSynced: () => this.flushOutbox(teamId),
        onDup: (clientId) => {
          this.store.unqueue(clientId);
        },
        onEph: (m) => this.ingestEph(teamId, m),
        onPresence: (online) => this.setPresence(teamId, online),
        onTeamChanged: () => void this.loadTeam(teamId).catch(() => {}),
        onKicked: (reason) => void this.dropTeam(teamId, reason),
        onState: () => this.emitTeams(),
        onServerError: (code, message) => {
          if (code === "old_protocol") this.emit({ type: "toast", kind: "error", message });
        },
      },
    );
    t = { detail, conn, online: new Set() };
    this.teams.set(teamId, t);
    if (!this.keys.has(teamId)) {
      const saved = this.vault.get<Record<string, string>>(`teamkeys:${teamId}`) ?? {};
      this.keys.set(teamId, new Map(Object.entries(saved).map(([v, k]) => [Number(v), k])));
    }
    if (this.cloud) conn.start();
    return t;
  }

  private saveTeamList() {
    this.store.setSetting("teams:list", [...this.teams.keys()]);
  }

  refreshTeams(): Promise<TeamView[]> {
    this.refreshing ??= (async () => {
      try {
        const cloud = this.requireCloud();
        let me;
        try {
          me = await cloud.me();
        } catch (e) {
          if (e instanceof CloudError && e.status === 401) await this.handleAuthLost();
          throw e;
        }
        if (this.account && (me.user.login !== this.account.user.login || me.user.avatarUrl !== this.account.user.avatarUrl)) {
          this.account.user = me.user;
          this.vault.set("account", this.account);
          this.emit({ type: "account", account: this.me() });
        }
        const ids = new Set(me.teams.map((t) => t.id));
        for (const id of [...this.teams.keys()]) if (!ids.has(id)) await this.dropTeam(id, "You're no longer in this team.");
        await Promise.all(me.teams.map((t) => this.loadTeam(t.id).catch((e) => console.error("loadTeam", e))));
        this.saveTeamList();
        this.emitTeams();
        return this.views();
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async loadTeam(teamId: string): Promise<TeamView> {
    const cloud = this.requireCloud();
    let detail: TeamDetail;
    try {
      detail = await cloud.team(teamId);
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) {
        await this.dropTeam(teamId, "You're no longer in this team.");
      }
      throw e;
    }
    this.store.setSetting(`team:${teamId}:detail`, detail);
    const t = this.addTeam(detail);
    t.detail = detail;
    let gotNew = false;
    for (const k of detail.myKeys) {
      try {
        if (this.saveKey(teamId, k.version, unseal(k.sealed, this.deviceKeys()))) gotNew = true;
      } catch (e) {
        console.error("Couldn't open a team key", e);
      }
    }
    if (gotNew) this.decryptPending(teamId);
    await this.shareKeys(detail).catch((e) => console.error("shareKeys", e));
    this.saveTeamList();
    this.emitTeams();
    return this.view(t);
  }

  /** Give our team keys to member devices that don't have them yet (new members, new computers). */
  private async shareKeys(detail: TeamDetail) {
    if (!detail.missingKeys.length || !this.cloud) return;
    const mine = this.keys.get(detail.id);
    if (!mine?.size) return;
    const devices = detail.devices.filter((d) => detail.missingKeys.includes(d.id));
    if (!devices.length) return;
    for (const [version, key] of mine) {
      if (version > detail.keyVersion) continue;
      const keys = devices.map((d) => ({ deviceId: d.id, sealed: seal(key, d.publicKey) }));
      await this.cloud.putKeys(detail.id, version, keys);
    }
  }

  private async dropTeam(teamId: string, reason: string | null) {
    const t = this.teams.get(teamId);
    if (!t) return;
    t.conn.stop();
    this.teams.delete(teamId);
    this.keys.delete(teamId);
    this.vault.delete(`teamkeys:${teamId}`);
    this.store.deleteTeamData(teamId);
    this.saveTeamList();
    this.onTeamGone(teamId);
    this.emitTeams();
    if (reason) this.emit({ type: "toast", kind: "info", message: `${t.detail.name}: ${reason}` });
  }

  private view(t: TeamState): TeamView {
    const me = this.account?.user.id;
    const d = t.detail;
    return {
      id: d.id,
      name: d.name,
      role: d.members.find((m) => m.id === me)?.role ?? "member",
      ownerId: d.ownerId,
      keyVersion: d.keyVersion,
      createdAt: d.createdAt,
      members: d.members,
      devices: d.devices,
      online: [...t.online],
      conn: t.conn.state as ConnState,
      connError: t.conn.error,
      hasKey: !!this.keys.get(d.id)?.get(d.keyVersion),
    };
  }

  views(): TeamView[] {
    return [...this.teams.values()].sort((a, b) => a.detail.createdAt - b.detail.createdAt).map((t) => this.view(t));
  }

  team(teamId: string): TeamView | null {
    const t = this.teams.get(teamId);
    return t ? this.view(t) : null;
  }

  detail(teamId: string): TeamDetail | null {
    return this.teams.get(teamId)?.detail ?? null;
  }

  member(teamId: string, userId: string) {
    return this.teams.get(teamId)?.detail.members.find((m) => m.id === userId) ?? null;
  }

  memberByLogin(teamId: string, login: string) {
    return this.teams.get(teamId)?.detail.members.find((m) => m.login.toLowerCase() === login.toLowerCase()) ?? null;
  }

  loginOf(teamId: string, userId: string) {
    return this.member(teamId, userId)?.login ?? "someone";
  }

  isOnline(teamId: string, userId: string) {
    return this.teams.get(teamId)?.online.has(userId) ?? false;
  }

  private emitTeams() {
    this.emit({ type: "teams", teams: this.views() });
  }

  async createTeam(name: string): Promise<TeamView> {
    const cloud = this.requireCloud();
    const key = randomKey();
    const detail = await cloud.createTeam(name.trim(), [{ deviceId: this.account!.deviceId, sealed: seal(key, this.deviceKeys().publicKey) }]);
    this.saveKey(detail.id, 1, key);
    this.store.setSetting(`team:${detail.id}:detail`, detail);
    const t = this.addTeam(detail);
    this.saveTeamList();
    this.emitTeams();
    return this.view(t);
  }

  async renameTeam(teamId: string, name: string) {
    await this.requireCloud().renameTeam(teamId, name.trim());
    await this.loadTeam(teamId);
  }

  async deleteTeam(teamId: string) {
    await this.requireCloud().deleteTeam(teamId);
    await this.dropTeam(teamId, null);
  }

  async leaveTeam(teamId: string) {
    await this.requireCloud().removeMember(teamId, this.account!.user.id);
    await this.dropTeam(teamId, null);
  }

  /** Remove someone, then rotate the team key so they can't read anything new. */
  async removeMember(teamId: string, userId: string) {
    const cloud = this.requireCloud();
    await cloud.removeMember(teamId, userId);
    const detail = await cloud.team(teamId);
    const key = randomKey();
    const version = detail.keyVersion + 1;
    const keys = detail.devices.map((d) => ({ deviceId: d.id, sealed: seal(key, d.publicKey) }));
    const next = await cloud.rotate(teamId, version, keys);
    this.saveKey(teamId, version, key);
    this.store.setSetting(`team:${teamId}:detail`, next);
    this.addTeam(next).detail = next;
    this.emitTeams();
  }

  async createInvite(teamId: string, lockedLogin: string | null): Promise<{ link: string; expiresAt: number }> {
    const cloud = this.requireCloud();
    const t = this.teams.get(teamId);
    if (!t) throw new CloudError(404, "Team not found.", "not_found");
    const key = this.keys.get(teamId)?.get(t.detail.keyVersion);
    if (!key) throw new CloudError(0, "This computer doesn't have the team key yet, so it can't invite people.", "no_key");
    const secret = randomKey();
    const login = lockedLogin?.trim().replace(/^@/, "") || null;
    const r = await cloud.createInvite(teamId, login, wrapWithSecret(key, secret, teamId), t.detail.keyVersion);
    return { link: `${r.url}#k=${secret}`, expiresAt: r.expiresAt };
  }

  listInvites(teamId: string) {
    return this.requireCloud().invites(teamId);
  }

  cancelInvite(teamId: string, code: string) {
    return this.requireCloud().deleteInvite(teamId, code);
  }

  async inviteInfo(link: string): Promise<InviteInfo & { serverUrl: string }> {
    const p = parseInvite(link);
    const serverUrl = p.serverUrl ?? this.account?.serverUrl;
    if (!serverUrl) throw new CloudError(0, "Paste the full invite link, not just the code.", "bad_invite");
    const info = await new Cloud(serverUrl).invite(p.code);
    return { ...info, serverUrl };
  }

  async joinTeam(link: string): Promise<TeamView> {
    const p = parseInvite(link);
    const cloud = this.requireCloud();
    if (p.serverUrl && p.serverUrl !== this.account!.serverUrl) {
      throw new CloudError(0, `This invite is for another team server (${p.serverUrl}). Sign out and sign in there to join.`, "other_server");
    }
    const info = await cloud.invite(p.code);
    const detail = await cloud.acceptInvite(p.code);
    if (p.secret && info.wrappedKey) {
      try {
        const key = unwrapWithSecret(info.wrappedKey, p.secret, info.teamId);
        this.saveKey(detail.id, info.keyVersion, key);
        // Seal it for this device too, so it isn't listed as missing a key.
        await cloud.putKeys(detail.id, info.keyVersion, [{ deviceId: this.account!.deviceId, sealed: seal(key, this.deviceKeys().publicKey) }]);
      } catch (e) {
        console.error("Invite key didn't open", e);
      }
    }
    this.addTeam(detail);
    return this.loadTeam(detail.id);
  }

  /* ---------------- The log ---------------- */

  private keyFor(teamId: string, version: number) {
    return this.keys.get(teamId)?.get(version) ?? null;
  }

  private decrypt(teamId: string, e: Entry): Payload | null {
    const key = this.keyFor(teamId, e.keyVersion);
    if (!key) return null;
    try {
      return decryptJson<Payload>(key, e.nonce, e.ct, aadFor(teamId, e.sessionId, e.sender, e.keyVersion, "entry"));
    } catch {
      return null;
    }
  }

  private ingest(teamId: string, entries: Entry[], live: boolean) {
    const touched = new Set<string>();
    for (const e of entries) {
      const payload = this.decrypt(teamId, e);
      const isNew = this.store.putEntry(teamId, e, payload);
      if (e.sender === this.account?.user.id) this.store.unqueue(e.clientId);
      if (!isNew) continue;
      if (payload) this.fold(teamId, e, payload);
      if (e.sessionId) {
        this.store.touchTeamSession(teamId, e.sessionId, e.createdAt);
        touched.add(e.sessionId);
      }
      const view: TeamEntryView = { seq: e.seq, clientId: e.clientId, teamId, sessionId: e.sessionId, sender: e.sender, createdAt: e.createdAt, payload, pending: false };
      this.emit({ type: "team_entry", entry: view });
      if (payload) {
        try {
          this.onEntry(teamId, view, live);
        } catch (err) {
          console.error("onEntry", err);
        }
      }
    }
    if (touched.size || entries.some((e) => !e.sessionId)) this.emitSessions(teamId);
  }

  private fold(teamId: string, e: Entry, p: Payload) {
    if (p.k === "session.create" && e.sessionId === p.id) {
      this.store.upsertTeamSession(teamId, { id: p.id, title: p.title.slice(0, 200), mode: p.mode, repo: p.repo, createdBy: e.sender, createdAt: e.createdAt });
    } else if (p.k === "session.update" && e.sessionId === p.id) {
      this.store.updateTeamSession(teamId, p.id, { title: p.title?.slice(0, 200), archived: p.archived });
      // Keep the local session's title in step.
      if (p.title) {
        const local = this.store.getSession(p.id);
        if (local) this.emit({ type: "session", session: this.store.updateSession(p.id, { title: p.title.slice(0, 200) }) });
      }
    }
  }

  private decryptPending(teamId: string) {
    const pending = this.store.undecrypted(teamId);
    if (!pending.length) return;
    let any = false;
    for (const e of pending) {
      const payload = this.decrypt(teamId, e);
      if (!payload) continue;
      any = true;
      this.store.setEntryPayload(teamId, e.seq, payload);
      this.fold(teamId, e, payload);
      const view: TeamEntryView = { seq: e.seq, clientId: e.clientId, teamId, sessionId: e.sessionId, sender: e.sender, createdAt: e.createdAt, payload, pending: false };
      this.emit({ type: "team_entry", entry: view });
      this.onEntry(teamId, view, false);
    }
    if (any) this.emitSessions(teamId);
  }

  emitSessions(teamId: string) {
    const prev = this.sessionsTimer.get(teamId);
    if (prev) clearTimeout(prev);
    this.sessionsTimer.set(
      teamId,
      setTimeout(() => {
        this.sessionsTimer.delete(teamId);
        this.emit({ type: "team_sessions", teamId, sessions: this.store.teamSessions(teamId, this.myId()) });
      }, 60),
    );
  }

  /** Queue a message for the room. It's saved first, so nothing is lost while offline. */
  post(teamId: string, sessionId: string | null, payload: Payload): TeamEntryView {
    if (!this.account) throw new CloudError(401, "Sign in first.", "signed_out");
    const clientId = crypto.randomUUID();
    this.store.queue(clientId, teamId, sessionId, payload);
    const view: TeamEntryView = { seq: null, clientId, teamId, sessionId, sender: this.account.user.id, createdAt: Date.now(), payload, pending: true };
    this.emit({ type: "team_entry", entry: view });
    this.trySend(teamId, clientId, sessionId, payload);
    return view;
  }

  private trySend(teamId: string, clientId: string, sessionId: string | null, payload: Payload): boolean {
    const t = this.teams.get(teamId);
    if (!t?.conn.ready || !this.account) return false;
    const version = t.detail.keyVersion;
    const key = this.keyFor(teamId, version);
    if (!key) return false;
    const enc = encryptJson(key, payload, aadFor(teamId, sessionId, this.account.user.id, version, "entry"));
    return t.conn.send({ t: "post", clientId, sessionId, keyVersion: version, nonce: enc.nonce, ct: enc.ct });
  }

  private flushOutbox(teamId: string) {
    for (const m of this.store.outbox(teamId)) {
      if (!this.trySend(teamId, m.clientId, m.sessionId, m.payload)) break;
    }
    this.emitTeams();
  }

  pendingFor(teamId: string, sessionId: string): TeamEntryView[] {
    const me = this.account?.user.id ?? "";
    return this.store
      .outbox(teamId)
      .filter((m) => m.sessionId === sessionId)
      .map((m) => ({ seq: null, clientId: m.clientId, teamId, sessionId, sender: me, createdAt: m.createdAt, payload: m.payload, pending: true }));
  }

  eph(teamId: string, sessionId: string | null, payload: EphemeralPayload) {
    const t = this.teams.get(teamId);
    if (!t?.conn.ready || !this.account) return;
    const version = t.detail.keyVersion;
    const key = this.keyFor(teamId, version);
    if (!key) return;
    const enc = encryptJson(key, payload, aadFor(teamId, sessionId, this.account.user.id, version, "eph"));
    t.conn.send({ t: "eph", sessionId, keyVersion: version, nonce: enc.nonce, ct: enc.ct });
  }

  private ingestEph(teamId: string, m: { from: string; sessionId: string | null; keyVersion: number; nonce: string; ct: string }) {
    const key = this.keyFor(teamId, m.keyVersion);
    if (!key) return;
    try {
      const payload = decryptJson<EphemeralPayload>(key, m.nonce, m.ct, aadFor(teamId, m.sessionId, m.from, m.keyVersion, "eph"));
      this.emit({ type: "eph", eph: { teamId, sessionId: m.sessionId, userId: m.from, payload, at: Date.now() } });
    } catch {
      /* ignore */
    }
  }

  private setPresence(teamId: string, online: Presence[]) {
    const t = this.teams.get(teamId);
    if (!t) return;
    t.online = new Set(online.map((p) => p.userId));
    this.emitTeams();
  }

  presence(): Record<string, string[]> {
    return Object.fromEntries([...this.teams.entries()].map(([id, t]) => [id, [...t.online]]));
  }

  /** Network came back or the machine woke up. */
  reconnectAll() {
    for (const t of this.teams.values()) t.conn.kick();
  }

  stopAll() {
    for (const t of this.teams.values()) t.conn.stop();
  }
}
