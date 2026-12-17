import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import type { Entry, Payload, SyncMode } from "@adapt/protocol/types";
import type { CrState, EventData, InboxItem, Session, StoredEvent, TeamEntryView, TeamSessionInfo } from "../shared/types";

type Row = Record<string, unknown>;

/** Local history: every session and event, plus a decrypted copy of each team's log. One SQLite file per profile. */
export class Store {
  private db: DatabaseSync;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, "adapt.db"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        model TEXT NOT NULL,
        mode TEXT NOT NULL,
        permission TEXT NOT NULL,
        claude_session_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id, id);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE IF NOT EXISTS team_entries (
        team_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        session_id TEXT,
        sender TEXT NOT NULL,
        device TEXT NOT NULL,
        key_version INTEGER NOT NULL,
        nonce TEXT NOT NULL,
        ct TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        client_id TEXT NOT NULL,
        payload TEXT,
        PRIMARY KEY (team_id, seq)
      );
      CREATE INDEX IF NOT EXISTS team_entries_session ON team_entries(team_id, session_id, seq);
      CREATE TABLE IF NOT EXISTS outbox (
        client_id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        session_id TEXT,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS team_sessions (
        team_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        repo TEXT,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_activity INTEGER NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (team_id, id)
      );
      CREATE TABLE IF NOT EXISTS inbox (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        team_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        from_user TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        ref TEXT,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS change_requests (
        cr_id TEXT PRIMARY KEY,
        state TEXT NOT NULL
      );
    `);
    this.addColumn("sessions", "team_id", "TEXT");
    this.addColumn("sessions", "context_seq", "INTEGER NOT NULL DEFAULT 0");
  }

  private addColumn(table: string, col: string, type: string) {
    const cols = (this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((r) => r.name);
    if (!cols.includes(col)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /* ---------------- Local sessions ---------------- */

  private toSession(r: Row): Session {
    return {
      id: r.id as string,
      title: r.title as string,
      cwd: r.cwd as string,
      model: r.model as Session["model"],
      mode: r.mode as Session["mode"],
      permission: r.permission as Session["permission"],
      claudeSessionId: (r.claude_session_id as string) ?? null,
      teamId: (r.team_id as string) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listSessions(): Session[] {
    return (this.db.prepare("SELECT * FROM sessions ORDER BY updated_at DESC").all() as Row[]).map((r) => this.toSession(r));
  }

  getSession(id: string): Session | null {
    const r = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
    return r ? this.toSession(r) : null;
  }

  createSession(s: Omit<Session, "id" | "createdAt" | "updatedAt" | "claudeSessionId" | "teamId"> & { id?: string; teamId?: string | null }): Session {
    const now = Date.now();
    const id = s.id ?? crypto.randomUUID();
    this.db
      .prepare("INSERT INTO sessions (id, title, cwd, model, mode, permission, claude_session_id, team_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)")
      .run(id, s.title, s.cwd, s.model, s.mode, s.permission, s.teamId ?? null, now, now);
    return this.getSession(id)!;
  }

  updateSession(id: string, patch: Partial<Session>): Session {
    const cols: Record<string, string> = {
      title: "title", model: "model", mode: "mode", permission: "permission", claudeSessionId: "claude_session_id", cwd: "cwd",
    };
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    for (const [k, col] of Object.entries(cols)) {
      if (k in patch) {
        sets.push(`${col} = ?`);
        vals.push((patch as Record<string, string | null>)[k] ?? null);
      }
    }
    sets.push("updated_at = ?");
    vals.push(Date.now());
    this.db.prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    return this.getSession(id)!;
  }

  deleteSession(id: string) {
    this.db.prepare("DELETE FROM events WHERE session_id = ?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }

  contextSeq(id: string): number {
    const r = this.db.prepare("SELECT context_seq FROM sessions WHERE id = ?").get(id) as Row | undefined;
    return Number(r?.context_seq ?? 0);
  }

  setContextSeq(id: string, seq: number) {
    this.db.prepare("UPDATE sessions SET context_seq = MAX(context_seq, ?) WHERE id = ?").run(seq, id);
  }

  addEvent(sessionId: string, data: EventData): StoredEvent {
    const now = Date.now();
    const info = this.db.prepare("INSERT INTO events (session_id, created_at, data) VALUES (?, ?, ?)").run(sessionId, now, JSON.stringify(data));
    this.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, sessionId);
    return { id: Number(info.lastInsertRowid), sessionId, createdAt: now, data };
  }

  getEvents(sessionId: string): StoredEvent[] {
    return (this.db.prepare("SELECT * FROM events WHERE session_id = ? ORDER BY id").all(sessionId) as Row[]).map((r) => ({
      id: Number(r.id),
      sessionId: r.session_id as string,
      createdAt: Number(r.created_at),
      data: JSON.parse(r.data as string) as EventData,
    }));
  }

  recentFolders(): string[] {
    return (this.db.prepare("SELECT cwd, MAX(updated_at) AS u FROM sessions WHERE cwd != '' GROUP BY cwd ORDER BY u DESC LIMIT 8").all() as Row[]).map((r) => r.cwd as string);
  }

  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return r ? (JSON.parse(r.value as string) as T) : fallback;
  }

  setSetting(key: string, value: unknown) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  deleteSettingsWithPrefix(prefix: string) {
    this.db.prepare("DELETE FROM settings WHERE key LIKE ?").run(prefix.replace(/[%_]/g, "") + "%");
  }

  /* ---------------- Team log ---------------- */

  lastSeq(teamId: string): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM team_entries WHERE team_id = ?").get(teamId) as Row;
    return Number(r.s);
  }

  /** Returns true if this entry was new. */
  putEntry(teamId: string, e: Entry, payload: Payload | null): boolean {
    const info = this.db
      .prepare(
        `INSERT INTO team_entries (team_id, seq, session_id, sender, device, key_version, nonce, ct, created_at, client_id, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(team_id, seq) DO NOTHING`,
      )
      .run(teamId, e.seq, e.sessionId, e.sender, e.device, e.keyVersion, e.nonce, e.ct, e.createdAt, e.clientId, payload ? JSON.stringify(payload) : null);
    return Number(info.changes) > 0;
  }

  setEntryPayload(teamId: string, seq: number, payload: Payload) {
    this.db.prepare("UPDATE team_entries SET payload = ? WHERE team_id = ? AND seq = ?").run(JSON.stringify(payload), teamId, seq);
  }

  undecrypted(teamId: string): Entry[] {
    return (this.db.prepare("SELECT * FROM team_entries WHERE team_id = ? AND payload IS NULL ORDER BY seq").all(teamId) as Row[]).map((r) => this.rawEntry(r));
  }

  private rawEntry(r: Row): Entry {
    return {
      seq: Number(r.seq),
      sessionId: (r.session_id as string) ?? null,
      sender: r.sender as string,
      device: r.device as string,
      keyVersion: Number(r.key_version),
      nonce: r.nonce as string,
      ct: r.ct as string,
      createdAt: Number(r.created_at),
      clientId: r.client_id as string,
    };
  }

  private entryView(r: Row, teamId: string): TeamEntryView {
    return {
      seq: Number(r.seq),
      clientId: r.client_id as string,
      teamId,
      sessionId: (r.session_id as string) ?? null,
      sender: r.sender as string,
      createdAt: Number(r.created_at),
      payload: r.payload ? (JSON.parse(r.payload as string) as Payload) : null,
      pending: false,
    };
  }

  sessionEntries(teamId: string, sessionId: string, limit = 2000): TeamEntryView[] {
    const rows = this.db
      .prepare("SELECT * FROM (SELECT * FROM team_entries WHERE team_id = ? AND session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq")
      .all(teamId, sessionId, limit) as Row[];
    return rows.map((r) => this.entryView(r, teamId));
  }

  /** Entries after `afterSeq`, oldest first (for building Claude's room context). */
  entriesAfter(teamId: string, sessionId: string, afterSeq: number, limit = 200): TeamEntryView[] {
    const rows = this.db
      .prepare("SELECT * FROM (SELECT * FROM team_entries WHERE team_id = ? AND session_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?) ORDER BY seq")
      .all(teamId, sessionId, afterSeq, limit) as Row[];
    return rows.map((r) => this.entryView(r, teamId));
  }

  entriesBefore(teamId: string, sessionId: string, beforeSeq: number, limit = 40): TeamEntryView[] {
    const rows = this.db
      .prepare("SELECT * FROM (SELECT * FROM team_entries WHERE team_id = ? AND session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq")
      .all(teamId, sessionId, beforeSeq, limit) as Row[];
    return rows.map((r) => this.entryView(r, teamId));
  }

  entry(teamId: string, seq: number): TeamEntryView | null {
    const r = this.db.prepare("SELECT * FROM team_entries WHERE team_id = ? AND seq = ?").get(teamId, seq) as Row | undefined;
    return r ? this.entryView(r, teamId) : null;
  }

  /** Find the entry that carries a change request. */
  crEntry(crId: string): TeamEntryView | null {
    const r = this.db
      .prepare("SELECT * FROM team_entries WHERE payload LIKE ? ORDER BY seq LIMIT 50")
      .all(`%"crId":"${crId.replace(/[^a-zA-Z0-9-]/g, "")}"%`) as Row[];
    for (const row of r) {
      const v = this.entryView(row, row.team_id as string);
      if (v.payload?.k === "cr" && v.payload.crId === crId) return v;
    }
    return null;
  }

  /**
   * Remove a team's shared data from this computer. When the person left or the team is gone, their own
   * Claude sessions for it become solo sessions. When they only signed out, the sessions wait for them to come back.
   */
  deleteTeamData(teamId: string, keepLocalSessions = false) {
    this.tx(() => {
      this.db.prepare("DELETE FROM team_entries WHERE team_id = ?").run(teamId);
      this.db.prepare("DELETE FROM outbox WHERE team_id = ?").run(teamId);
      this.db.prepare("DELETE FROM team_sessions WHERE team_id = ?").run(teamId);
      this.db.prepare("DELETE FROM inbox WHERE team_id = ?").run(teamId);
      if (!keepLocalSessions) this.db.prepare("UPDATE sessions SET team_id = NULL WHERE team_id = ?").run(teamId);
    });
    this.deleteSettingsWithPrefix(`team:${teamId}`);
  }

  /* ---------------- Outbox (messages waiting to be sent) ---------------- */

  queue(clientId: string, teamId: string, sessionId: string | null, payload: Payload) {
    this.db.prepare("INSERT OR IGNORE INTO outbox (client_id, team_id, session_id, payload, created_at) VALUES (?, ?, ?, ?, ?)").run(
      clientId, teamId, sessionId, JSON.stringify(payload), Date.now(),
    );
  }

  unqueue(clientId: string) {
    this.db.prepare("DELETE FROM outbox WHERE client_id = ?").run(clientId);
  }

  outbox(teamId: string): { clientId: string; sessionId: string | null; payload: Payload; createdAt: number }[] {
    return (this.db.prepare("SELECT * FROM outbox WHERE team_id = ? ORDER BY created_at").all(teamId) as Row[]).map((r) => ({
      clientId: r.client_id as string,
      sessionId: (r.session_id as string) ?? null,
      payload: JSON.parse(r.payload as string) as Payload,
      createdAt: Number(r.created_at),
    }));
  }

  /* ---------------- Team sessions (folded from the log) ---------------- */

  upsertTeamSession(teamId: string, s: { id: string; title: string; mode: SyncMode; repo: { url: string; base: string } | null; createdBy: string; createdAt: number }) {
    this.db
      .prepare(
        `INSERT INTO team_sessions (team_id, id, title, mode, repo, created_by, created_at, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(team_id, id) DO NOTHING`,
      )
      .run(teamId, s.id, s.title, s.mode, s.repo ? JSON.stringify(s.repo) : null, s.createdBy, s.createdAt, s.createdAt);
  }

  updateTeamSession(teamId: string, id: string, patch: { title?: string; archived?: boolean }) {
    if (patch.title !== undefined) this.db.prepare("UPDATE team_sessions SET title = ? WHERE team_id = ? AND id = ?").run(patch.title, teamId, id);
    if (patch.archived !== undefined) this.db.prepare("UPDATE team_sessions SET archived = ? WHERE team_id = ? AND id = ?").run(patch.archived ? 1 : 0, teamId, id);
  }

  touchTeamSession(teamId: string, id: string, at: number) {
    this.db.prepare("UPDATE team_sessions SET last_activity = MAX(last_activity, ?) WHERE team_id = ? AND id = ?").run(at, teamId, id);
  }

  markRead(teamId: string, id: string) {
    this.db.prepare("UPDATE team_sessions SET last_read_seq = (SELECT COALESCE(MAX(seq), 0) FROM team_entries WHERE team_id = ? AND session_id = ?) WHERE team_id = ? AND id = ?").run(teamId, id, teamId, id);
  }

  teamSessions(teamId: string, me: string | null): TeamSessionInfo[] {
    const rows = this.db
      .prepare(
        `SELECT ts.*, (SELECT COUNT(*) FROM team_entries e WHERE e.team_id = ts.team_id AND e.session_id = ts.id AND e.seq > ts.last_read_seq AND e.sender != ?) AS unread,
                (SELECT cwd FROM sessions s WHERE s.id = ts.id) AS cwd
         FROM team_sessions ts WHERE ts.team_id = ? ORDER BY ts.last_activity DESC`,
      )
      .all(me ?? "", teamId) as Row[];
    return rows.map((r) => ({
      id: r.id as string,
      teamId,
      title: r.title as string,
      mode: r.mode as SyncMode,
      repo: r.repo ? JSON.parse(r.repo as string) : null,
      createdBy: r.created_by as string,
      createdAt: Number(r.created_at),
      lastActivity: Number(r.last_activity),
      archived: !!r.archived,
      unread: Number(r.unread),
      localReady: typeof r.cwd === "string" && r.cwd.length > 0,
    }));
  }

  teamSession(teamId: string, id: string): TeamSessionInfo | null {
    return this.teamSessions(teamId, null).find((s) => s.id === id) ?? null;
  }

  /* ---------------- Inbox ---------------- */

  addInbox(item: Omit<InboxItem, "id" | "createdAt" | "status"> & { id?: string }): InboxItem {
    const id = item.id ?? crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO inbox (id, kind, team_id, session_id, from_user, title, body, ref, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')",
      )
      .run(id, item.kind, item.teamId, item.sessionId, item.from, item.title, item.body, item.ref, now);
    return { ...item, id, createdAt: now, status: "open" };
  }

  inbox(): InboxItem[] {
    return (this.db.prepare("SELECT * FROM inbox WHERE status = 'open' ORDER BY created_at DESC LIMIT 200").all() as Row[]).map((r) => ({
      id: r.id as string,
      kind: r.kind as InboxItem["kind"],
      teamId: r.team_id as string,
      sessionId: r.session_id as string,
      from: r.from_user as string,
      title: r.title as string,
      body: r.body as string,
      ref: (r.ref as string) ?? null,
      createdAt: Number(r.created_at),
      status: r.status as InboxItem["status"],
    }));
  }

  getInbox(id: string): InboxItem | null {
    return this.inbox().find((i) => i.id === id) ?? null;
  }

  resolveInbox(id: string) {
    this.db.prepare("UPDATE inbox SET status = 'done' WHERE id = ?").run(id);
  }

  /** Opening a session counts as reading its mentions. */
  resolveMentions(teamId: string, sessionId: string): number {
    const info = this.db.prepare("UPDATE inbox SET status = 'done' WHERE team_id = ? AND session_id = ? AND kind = 'mention' AND status = 'open'").run(teamId, sessionId);
    return Number(info.changes);
  }

  resolveInboxByRef(ref: string) {
    this.db.prepare("UPDATE inbox SET status = 'done' WHERE ref = ?").run(ref);
  }

  /* ---------------- Change requests (this machine's view) ---------------- */

  putCr(cr: CrState) {
    this.db.prepare("INSERT INTO change_requests (cr_id, state) VALUES (?, ?) ON CONFLICT(cr_id) DO UPDATE SET state = excluded.state").run(cr.crId, JSON.stringify(cr));
  }

  getCr(crId: string): CrState | null {
    const r = this.db.prepare("SELECT state FROM change_requests WHERE cr_id = ?").get(crId) as Row | undefined;
    return r ? (JSON.parse(r.state as string) as CrState) : null;
  }

  crs(): CrState[] {
    return (this.db.prepare("SELECT state FROM change_requests").all() as Row[]).map((r) => JSON.parse(r.state as string) as CrState);
  }
}
