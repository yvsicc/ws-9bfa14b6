import { DurableObject } from "cloudflare:workers";
import type { ClientMsg, Entry, Presence, ServerMsg } from "@adapt/protocol/types";
import { MAX_CT_CHARS, PROTOCOL_VERSION } from "@adapt/protocol/types";

interface Attachment {
  userId: string;
  deviceId: string;
}

const PAGE = 400;
const MAX_EPH_CHARS = 12_000;
const B64URL = /^[A-Za-z0-9_-]*$/;

type Row = Record<string, SqlStorageValue>;

/**
 * One per team. Holds the team's encrypted message log and the live WebSocket connections.
 * Uses the hibernation API, so an idle room costs nothing.
 */
export class TeamRoom extends DurableObject {
  private sql: SqlStorage;
  /** Simple flood guard per connection (in memory; resets if the room hibernates). */
  private buckets = new WeakMap<WebSocket, { tokens: number; at: number }>();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      sender TEXT NOT NULL,
      device TEXT NOT NULL,
      key_version INTEGER NOT NULL,
      nonce TEXT NOT NULL,
      ct TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      client_id TEXT NOT NULL UNIQUE
    )`);
    // Pings get answered without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    switch (url.pathname) {
      case "/connect": {
        const userId = req.headers.get("x-user");
        const deviceId = req.headers.get("x-device");
        if (!userId || !deviceId) return new Response("missing identity", { status: 400 });
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        this.ctx.acceptWebSocket(server, [`u:${userId}`]);
        server.serializeAttachment({ userId, deviceId } satisfies Attachment);
        this.broadcastPresence();
        return new Response(null, { status: 101, webSocket: client });
      }
      case "/notify":
        this.broadcast({ t: "team_changed" });
        return new Response("ok");
      case "/kick": {
        const user = url.searchParams.get("user") ?? "";
        for (const ws of this.ctx.getWebSockets(`u:${user}`)) {
          this.send(ws, { t: "kicked", reason: "You were removed from this team." });
          try {
            ws.close(4003, "removed");
          } catch {
            /* already closed */
          }
        }
        this.broadcast({ t: "team_changed" });
        this.broadcastPresence();
        return new Response("ok");
      }
      case "/destroy": {
        for (const ws of this.ctx.getWebSockets()) {
          this.send(ws, { t: "kicked", reason: "This team was deleted." });
          try {
            ws.close(4004, "deleted");
          } catch {
            /* already closed */
          }
        }
        await this.ctx.storage.deleteAll();
        return new Response("ok");
      }
    }
    return new Response("not found", { status: 404 });
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket gone */
    }
  }

  private broadcast(msg: ServerMsg, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(data);
      } catch {
        /* socket gone */
      }
    }
  }

  private broadcastPresence(closing?: WebSocket) {
    const seen = new Set<string>();
    const online: Presence[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === closing) continue;
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a) continue;
      const key = `${a.userId}/${a.deviceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      online.push({ userId: a.userId, deviceId: a.deviceId });
    }
    this.broadcast({ t: "presence", online }, closing);
  }

  private allow(ws: WebSocket): boolean {
    const now = Date.now();
    const b = this.buckets.get(ws) ?? { tokens: 40, at: now };
    b.tokens = Math.min(40, b.tokens + ((now - b.at) / 1000) * 10);
    b.at = now;
    if (b.tokens < 1) {
      this.buckets.set(ws, b);
      return false;
    }
    b.tokens -= 1;
    this.buckets.set(ws, b);
    return true;
  }

  private toEntry(r: Row): Entry {
    return {
      seq: Number(r.seq),
      sessionId: (r.session_id as string | null) ?? null,
      sender: r.sender as string,
      device: r.device as string,
      keyVersion: Number(r.key_version),
      nonce: r.nonce as string,
      ct: r.ct as string,
      createdAt: Number(r.created_at),
      clientId: r.client_id as string,
    };
  }

  private backlog(ws: WebSocket, since: number) {
    const rows = this.sql.exec("SELECT * FROM entries WHERE seq > ? ORDER BY seq LIMIT ?", since, PAGE + 1).toArray() as Row[];
    const more = rows.length > PAGE;
    const head = Number((this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS h FROM entries").one() as Row).h);
    this.send(ws, { t: "backlog", entries: rows.slice(0, PAGE).map((r) => this.toEntry(r)), more, head });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const who = ws.deserializeAttachment() as Attachment | null;
    if (!who || typeof raw !== "string") return;
    if (raw.length > MAX_CT_CHARS + 2000) return this.send(ws, { t: "error", code: "too_big", message: "That message is too big to send." });
    if (!this.allow(ws)) return this.send(ws, { t: "error", code: "slow_down", message: "Too many messages at once. Slow down a little." });
    let msg: ClientMsg;
    try {
      msg = JSON.parse(raw) as ClientMsg;
    } catch {
      return this.send(ws, { t: "error", code: "bad_json", message: "Couldn't read that message." });
    }
    switch (msg.t) {
      case "hello":
        if (msg.v !== PROTOCOL_VERSION) {
          this.send(ws, { t: "error", code: "old_protocol", message: "Your app is out of date for this server. Update Adapt." });
          return;
        }
        this.backlog(ws, Math.max(0, Number(msg.since) || 0));
        return;
      case "more":
        this.backlog(ws, Math.max(0, Number(msg.since) || 0));
        return;
      case "post": {
        if (!valid(msg)) return this.send(ws, { t: "error", code: "bad_post", message: "That message was malformed." });
        if (typeof msg.clientId !== "string" || msg.clientId.length < 8 || msg.clientId.length > 64)
          return this.send(ws, { t: "error", code: "bad_post", message: "That message was malformed." });
        const existing = this.sql.exec("SELECT seq FROM entries WHERE client_id = ?", msg.clientId).toArray() as Row[];
        if (existing.length) return this.send(ws, { t: "dup", clientId: msg.clientId, seq: Number(existing[0].seq) });
        const now = Date.now();
        this.sql.exec(
          "INSERT INTO entries (session_id, sender, device, key_version, nonce, ct, created_at, client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          msg.sessionId, who.userId, who.deviceId, msg.keyVersion, msg.nonce, msg.ct, now, msg.clientId,
        );
        const row = this.sql.exec("SELECT * FROM entries WHERE client_id = ?", msg.clientId).one() as Row;
        this.broadcast({ t: "entry", entry: this.toEntry(row) });
        return;
      }
      case "eph": {
        if (!valid(msg) || msg.ct.length > MAX_EPH_CHARS) return;
        this.broadcast(
          { t: "eph", from: who.userId, device: who.deviceId, sessionId: msg.sessionId, keyVersion: msg.keyVersion, nonce: msg.nonce, ct: msg.ct },
          ws,
        );
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {
      /* already closed */
    }
    this.broadcastPresence(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.broadcastPresence(ws);
  }
}

function valid(m: { sessionId: unknown; keyVersion: unknown; nonce: unknown; ct: unknown }) {
  return (
    (m.sessionId === null || (typeof m.sessionId === "string" && m.sessionId.length <= 64)) &&
    Number.isInteger(m.keyVersion) && (m.keyVersion as number) >= 1 &&
    typeof m.nonce === "string" && m.nonce.length === 16 && B64URL.test(m.nonce) &&
    typeof m.ct === "string" && m.ct.length > 0 && m.ct.length <= MAX_CT_CHARS && B64URL.test(m.ct)
  );
}
