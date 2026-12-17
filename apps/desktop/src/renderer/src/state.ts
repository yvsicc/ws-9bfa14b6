import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MenuAction, Account, ApprovalRequest, ClaudeStatus, CrState, EphView, InboxItem, RateLimit, Session, StoredEvent, TeamEntryView, TeamSessionInfo,
  TeamView, UpdateState,
} from "../../shared/types";
import { api } from "./api";

export interface Toast {
  id: number;
  message: string;
  kind: "info" | "error" | "success";
}

export interface AppState {
  sessions: Session[];
  events: Record<string, StoredEvent[]>;
  deltas: Record<string, string>;
  running: Record<string, number>;
  approvals: ApprovalRequest[];
  limits: Record<string, RateLimit>;
  claude: ClaudeStatus | null;
  account: Account | null;
  accountLoaded: boolean;
  teams: TeamView[];
  teamSessions: Record<string, TeamSessionInfo[]>;
  teamEntries: Record<string, TeamEntryView[]>;
  ephs: Record<string, Record<string, EphView>>;
  inbox: InboxItem[];
  crs: Record<string, CrState>;
  update: UpdateState | null;
  toasts: Toast[];
}

function mergeEntry(list: TeamEntryView[], e: TeamEntryView): TeamEntryView[] {
  // A confirmed entry replaces its pending copy (same clientId).
  const i = list.findIndex((x) => x.clientId === e.clientId);
  if (i >= 0) {
    if (!e.pending || list[i].pending) {
      const next = list.slice();
      next[i] = e;
      return sortEntries(next);
    }
    return list;
  }
  return sortEntries([...list, e]);
}

function sortEntries(list: TeamEntryView[]) {
  return list.sort((a, b) => {
    if (a.seq !== null && b.seq !== null) return a.seq - b.seq;
    if (a.seq === null && b.seq === null) return a.createdAt - b.createdAt;
    return a.seq === null ? 1 : -1;
  });
}

let toastId = 1;

export function useAppState() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [events, setEvents] = useState<Record<string, StoredEvent[]>>({});
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<Record<string, number>>({});
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [limits, setLimits] = useState<Record<string, RateLimit>>({});
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [teams, setTeams] = useState<TeamView[]>([]);
  const [teamSessions, setTeamSessions] = useState<Record<string, TeamSessionInfo[]>>({});
  const [teamEntries, setTeamEntries] = useState<Record<string, TeamEntryView[]>>({});
  const [ephs, setEphs] = useState<Record<string, Record<string, EphView>>>({});
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [crs, setCrs] = useState<Record<string, CrState>>({});
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [openSession, setOpenSession] = useState<{ id: string; n: number } | null>(null);
  const [menu, setMenu] = useState<{ action: MenuAction; n: number } | null>(null);
  const loaded = useRef(new Set<string>());
  const loadedTeam = useRef(new Set<string>());

  const toast = useCallback((message: string, kind: Toast["kind"] = "info") => {
    const id = toastId++;
    setToasts((t) => [...t.slice(-3), { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);

  const refreshClaude = useCallback(async (refresh = false) => setClaude(await api.claudeStatus(refresh)), []);

  const loadTeamSessions = useCallback(async (teamId: string) => {
    const list = await api.teamSessions(teamId);
    setTeamSessions((m) => ({ ...m, [teamId]: list }));
  }, []);

  useEffect(() => {
    api.listSessions().then(setSessions);
    api.pendingApprovals().then(setApprovals);
    api.runningSessions().then((r) => setRunning(Object.fromEntries(r.map((x) => [x.id, x.startedAt]))));
    api.account().then((a) => {
      setAccount(a);
      setAccountLoaded(true);
    });
    api.teams().then((t) => {
      setTeams(t);
      for (const team of t) void loadTeamSessions(team.id);
    });
    api.inbox().then(setInbox);
    api.crStates().then((list) => setCrs(Object.fromEntries(list.map((c) => [c.crId, c]))));
    api.updateState().then(setUpdate);
    refreshClaude();
    const unsub = api.onLive((e) => {
      switch (e.type) {
        case "event":
          setEvents((m) => (m[e.event.sessionId] ? { ...m, [e.event.sessionId]: [...m[e.event.sessionId], e.event] } : m));
          if (e.event.data.kind === "assistant" && !e.event.data.parent) setDeltas((d) => ({ ...d, [e.event.sessionId]: "" }));
          setSessions((list) => {
            const i = list.findIndex((s) => s.id === e.event.sessionId);
            if (i < 0) return list;
            const s = { ...list[i], updatedAt: e.event.createdAt };
            return [s, ...list.slice(0, i), ...list.slice(i + 1)];
          });
          break;
        case "delta":
          setDeltas((d) => ({ ...d, [e.sessionId]: (d[e.sessionId] ?? "") + e.text }));
          break;
        case "status":
          setRunning((r) => {
            const n = { ...r };
            if (e.running) n[e.sessionId] = e.startedAt ?? Date.now();
            else delete n[e.sessionId];
            return n;
          });
          if (!e.running) setDeltas((d) => ({ ...d, [e.sessionId]: "" }));
          break;
        case "approval":
          setApprovals((a) => [...a.filter((x) => x.id !== e.request.id), e.request]);
          break;
        case "approval_done":
          setApprovals((a) => a.filter((x) => x.id !== e.id));
          break;
        case "session":
          setSessions((list) => {
            const exists = list.some((s) => s.id === e.session.id);
            return exists ? list.map((s) => (s.id === e.session.id ? e.session : s)) : [e.session, ...list];
          });
          break;
        case "session_removed":
          setSessions((list) => list.filter((s) => s.id !== e.id));
          break;
        case "rate_limit":
          setLimits((l) => ({ ...l, [e.limit.type]: e.limit }));
          break;
        case "account":
          setAccount(e.account);
          if (!e.account) {
            setTeams([]);
            setTeamSessions({});
            setTeamEntries({});
            loadedTeam.current.clear();
          }
          break;
        case "teams":
          setTeams((prev) => {
            for (const t of e.teams) if (!prev.some((p) => p.id === t.id)) void loadTeamSessions(t.id);
            return e.teams;
          });
          break;
        case "team_sessions":
          setTeamSessions((m) => ({ ...m, [e.teamId]: e.sessions }));
          break;
        case "team_entry": {
          const sid = e.entry.sessionId;
          if (!sid) break;
          setTeamEntries((m) => (m[sid] ? { ...m, [sid]: mergeEntry(m[sid], e.entry) } : m));
          // Someone who just sent a message is done typing.
          if (e.entry.payload?.k === "human") {
            const key = `${e.entry.sender}:typing`;
            setEphs((m) => {
              const s = m[sid];
              if (!s?.[key]) return m;
              const n = { ...s };
              delete n[key];
              return { ...m, [sid]: n };
            });
          }
          break;
        }
        case "eph": {
          const sid = e.eph.sessionId;
          if (!sid) break;
          const key = `${e.eph.userId}:${e.eph.payload.k}`;
          setEphs((m) => {
            const s = { ...(m[sid] ?? {}) };
            if (e.eph.payload.k === "claude.status" && e.eph.payload.state === "idle") delete s[key];
            else s[key] = e.eph;
            return { ...m, [sid]: s };
          });
          break;
        }
        case "inbox":
          setInbox(e.items);
          break;
        case "cr":
          setCrs((m) => ({ ...m, [e.cr.crId]: e.cr }));
          break;
        case "update":
          setUpdate(e.state);
          break;
        case "deeplink":
          setDeepLink(e.url);
          break;
        case "open_session":
          setOpenSession((o) => ({ id: e.id, n: (o?.n ?? 0) + 1 }));
          break;
        case "toast":
          toast(e.message, e.kind);
          break;
        case "menu":
          setMenu((m) => ({ action: e.action, n: (m?.n ?? 0) + 1 }));
          break;
      }
    });
    // Drop stale typing and status lines.
    const sweep = setInterval(() => {
      const now = Date.now();
      setEphs((m) => {
        let changed = false;
        const next: typeof m = {};
        for (const [sid, s] of Object.entries(m)) {
          const keep: Record<string, EphView> = {};
          for (const [k, v] of Object.entries(s)) {
            const ttl = v.payload.k === "typing" ? 4000 : 45_000;
            if (now - v.at < ttl) keep[k] = v;
            else changed = true;
          }
          next[sid] = keep;
        }
        return changed ? next : m;
      });
    }, 1500);
    return () => {
      unsub();
      clearInterval(sweep);
    };
  }, [refreshClaude, loadTeamSessions, toast]);

  const loadEvents = useCallback(async (id: string) => {
    if (loaded.current.has(id)) return;
    loaded.current.add(id);
    // Start collecting live events first, then merge in what's stored, so nothing falls in the gap.
    setEvents((m) => (m[id] ? m : { ...m, [id]: [] }));
    const list = await api.getEvents(id);
    setEvents((m) => {
      const byId = new Map<number, StoredEvent>();
      for (const e of list) byId.set(e.id, e);
      for (const e of m[id] ?? []) byId.set(e.id, e);
      return { ...m, [id]: [...byId.values()].sort((a, b) => a.id - b.id) };
    });
  }, []);

  const loadTeamEntries = useCallback(async (teamId: string, sessionId: string) => {
    if (loadedTeam.current.has(sessionId)) return;
    loadedTeam.current.add(sessionId);
    setTeamEntries((m) => (m[sessionId] ? m : { ...m, [sessionId]: [] }));
    const list = await api.teamEntries(teamId, sessionId);
    setTeamEntries((m) => {
      let merged = m[sessionId] ?? [];
      for (const e of list) merged = mergeEntry(merged, e);
      return { ...m, [sessionId]: merged };
    });
  }, []);

  const addSession = useCallback(
    (s: Session) => {
      setSessions((list) => [s, ...list.filter((x) => x.id !== s.id)]);
      loadEvents(s.id);
    },
    [loadEvents],
  );

  const removeSession = useCallback((id: string) => {
    setSessions((list) => list.filter((s) => s.id !== id));
  }, []);

  return {
    state: { sessions, events, deltas, running, approvals, limits, claude, account, accountLoaded, teams, teamSessions, teamEntries, ephs, inbox, crs, update, toasts } as AppState,
    loadEvents, loadTeamEntries, loadTeamSessions, addSession, removeSession, refreshClaude, setSessions, toast,
    deepLink, clearDeepLink: () => setDeepLink(null), openSession, menu,
  };
}
