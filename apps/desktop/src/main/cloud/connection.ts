import { PROTOCOL_VERSION, type ClientMsg, type Entry, type Presence, type ServerMsg } from "@adapt/protocol/types";
import type { ConnState } from "../../shared/types";
import { Cloud, CloudError } from "./http";

export interface ConnectionEvents {
  onEntries(entries: Entry[], live: boolean): void;
  onSynced(): void;
  onDup(clientId: string, seq: number): void;
  onEph(msg: Extract<ServerMsg, { t: "eph" }>): void;
  onPresence(online: Presence[]): void;
  onTeamChanged(): void;
  onKicked(reason: string): void;
  onState(state: ConnState, error: string | null): void;
  onServerError(code: string, message: string): void;
}

const BACKOFF = [1000, 2000, 4000, 8000, 15000, 30000];

/** One live connection to a team room, with catch-up after reconnects. */
export class TeamConnection {
  private ws: WebSocket | null = null;
  private stopped = true;
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastMessageAt = 0;
  private synced = false;
  state: ConnState = "offline";
  error: string | null = null;

  constructor(
    private teamId: string,
    private cloud: () => Cloud | null,
    private lastSeq: () => number,
    private events: ConnectionEvents,
  ) {}

  get ready() {
    return this.synced && this.ws?.readyState === WebSocket.OPEN;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    void this.open();
  }

  stop() {
    this.stopped = true;
    this.clearTimers();
    const ws = this.ws;
    this.ws = null;
    this.synced = false;
    try {
      ws?.close(1000, "bye");
    } catch {
      /* already closed */
    }
    this.setState("offline", null);
  }

  /** Reconnect now (for example after the network comes back). */
  kick() {
    if (this.stopped || this.ready) return;
    this.clearTimers();
    this.attempt = 0;
    void this.open();
  }

  private clearTimers() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.retryTimer = null;
    this.pingTimer = null;
  }

  private setState(s: ConnState, error: string | null) {
    if (this.state === s && this.error === error) return;
    this.state = s;
    this.error = error;
    this.events.onState(s, error);
  }

  private retry(error: string | null) {
    if (this.stopped) return;
    this.clearTimers();
    const delay = BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)] * (0.8 + Math.random() * 0.4);
    this.attempt++;
    this.setState(this.attempt > 2 ? "offline" : "connecting", error);
    this.retryTimer = setTimeout(() => void this.open(), delay);
  }

  private async open() {
    if (this.stopped) return;
    const cloud = this.cloud();
    if (!cloud) return;
    this.setState("connecting", null);
    let ticket: string;
    try {
      ticket = (await cloud.wsTicket(this.teamId)).ticket;
    } catch (e) {
      if (e instanceof CloudError && (e.status === 401 || e.status === 403 || e.status === 404)) {
        this.stopped = true;
        this.setState("error", e.message);
        if (e.status === 404) this.events.onKicked(e.message);
        return;
      }
      this.retry(e instanceof Error ? e.message : String(e));
      return;
    }
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(cloud.wsUrl(this.teamId, ticket));
    } catch (e) {
      this.retry((e as Error).message);
      return;
    }
    this.ws = ws;
    this.synced = false;
    ws.onopen = () => {
      this.lastMessageAt = Date.now();
      this.send({ t: "hello", since: this.lastSeq(), v: PROTOCOL_VERSION });
      this.pingTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        // No answer for a long time: the connection is dead even if the socket doesn't know yet.
        if (Date.now() - this.lastMessageAt > 70_000) {
          try {
            ws.close(4000, "timeout");
          } catch {
            /* ignore */
          }
          return;
        }
        ws.send('{"t":"ping"}');
      }, 25_000);
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      let msg: ServerMsg | { t: "pong" };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.handle(msg);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      this.clearTimers();
      if (ev.code === 4003 || ev.code === 4004) {
        this.stopped = true;
        this.setState("error", ev.code === 4004 ? "This team was deleted." : "You were removed from this team.");
        return;
      }
      this.retry(null);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private handle(msg: ServerMsg | { t: "pong" }) {
    switch (msg.t) {
      case "pong":
        return;
      case "backlog": {
        if (msg.entries.length) this.events.onEntries(msg.entries, false);
        if (msg.more) {
          this.send({ t: "more", since: msg.entries.length ? msg.entries[msg.entries.length - 1].seq : this.lastSeq() });
        } else {
          this.synced = true;
          this.attempt = 0;
          this.setState("online", null);
          this.events.onSynced();
        }
        return;
      }
      case "entry":
        this.events.onEntries([msg.entry], this.synced);
        return;
      case "dup":
        this.events.onDup(msg.clientId, msg.seq);
        return;
      case "eph":
        this.events.onEph(msg);
        return;
      case "presence":
        this.events.onPresence(msg.online);
        return;
      case "team_changed":
        this.events.onTeamChanged();
        return;
      case "kicked":
        this.stopped = true;
        this.events.onKicked(msg.reason);
        return;
      case "error":
        this.events.onServerError(msg.code, msg.message);
        return;
    }
  }

  send(msg: ClientMsg): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if ((msg.t === "post" || msg.t === "eph") && !this.synced) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }
}
