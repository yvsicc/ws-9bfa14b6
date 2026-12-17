import type {
  DeviceInfo, InviteInfo, Payload, PublicUser, Role, ServerConfig, SyncMode, TeamMember, Verdict, EphemeralPayload,
} from "@adapt/protocol/types";

export type { DeviceInfo, InviteInfo, Payload, PublicUser, Role, ServerConfig, SyncMode, TeamMember, Verdict, EphemeralPayload };

export type PermissionLevel = "read" | "workspace" | "full";
export type SessionMode = "standard" | "plan";
export type ModelChoice = "default" | "opus" | "sonnet" | "haiku";

export interface Session {
  id: string;
  title: string;
  cwd: string;
  model: ModelChoice;
  mode: SessionMode;
  permission: PermissionLevel;
  claudeSessionId: string | null;
  /** Set for team sessions. The session id is the same on every member's machine. */
  teamId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Stored events: this machine's full history of its own Claude, used by Chat (solo), Trajectory and Changes. */
export type EventData =
  | { kind: "user"; text: string; from?: string | null }
  | { kind: "assistant"; text: string; parent?: string | null }
  | { kind: "tool_use"; id: string; name: string; input: Record<string, unknown>; parent?: string | null }
  | { kind: "tool_result"; toolUseId: string; content: string; isError: boolean; parent?: string | null }
  | {
      kind: "permission";
      toolUseId?: string;
      name: string;
      input: Record<string, unknown>;
      reason: string;
      decision: "allowed" | "denied";
      by: "you" | "rules";
    }
  | {
      kind: "result";
      ok: boolean;
      durationMs: number;
      numTurns: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      costUsd: number;
      error?: string;
    }
  | { kind: "error"; message: string }
  | { kind: "system"; text: string };

export interface StoredEvent {
  id: number;
  sessionId: string;
  createdAt: number;
  data: EventData;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  name: string;
  input: Record<string, unknown>;
  reason: string;
  /** "plan" approvals show Claude's plan instead of a tool call. */
  type: "tool" | "plan";
  /** Set when a teammate or their Claude caused this turn. */
  requestedBy?: string | null;
}

export interface RateLimit {
  type: string;
  utilization?: number;
  resetsAt?: number;
  status: string;
}

/* ---------------- Teams ---------------- */

export interface Account {
  serverUrl: string;
  user: PublicUser;
  deviceId: string;
}

export type ConnState = "connecting" | "online" | "offline" | "error";

export interface TeamView {
  id: string;
  name: string;
  role: Role;
  ownerId: string;
  keyVersion: number;
  createdAt: number;
  members: TeamMember[];
  devices: DeviceInfo[];
  /** User ids online right now. */
  online: string[];
  conn: ConnState;
  connError: string | null;
  /** False until a teammate (or the invite link) has shared the team key with this device. */
  hasKey: boolean;
}

export interface TeamSessionInfo {
  id: string;
  teamId: string;
  title: string;
  mode: SyncMode;
  repo: { url: string; base: string } | null;
  createdBy: string;
  createdAt: number;
  lastActivity: number;
  archived: boolean;
  unread: number;
  /** This person has picked a folder, so their Claude can work in this session. */
  localReady: boolean;
}

export interface TeamEntryView {
  /** Null while the message is still waiting to be sent. */
  seq: number | null;
  clientId: string;
  teamId: string;
  sessionId: string | null;
  sender: string;
  createdAt: number;
  /** Null if this device can't decrypt it (yet). */
  payload: Payload | null;
  pending: boolean;
}

export type CrStatus = "open" | "reviewing" | "applied" | "merged" | "rejected" | "failed" | "sent";

export interface Finding {
  file: string | null;
  kind: string;
  detail: string;
}

export interface CrState {
  crId: string;
  teamId: string;
  sessionId: string;
  from: string;
  to: string | null;
  mine: boolean;
  status: CrStatus;
  blocked: Finding[];
  flags: Finding[];
  verdict: { verdict: Verdict; reasons: string[] } | null;
  branch: string | null;
  detail: string | null;
  updatedAt: number;
}

export type InboxKind = "cr" | "wake" | "mention" | "pr" | "missed";

export interface InboxItem {
  id: string;
  kind: InboxKind;
  teamId: string;
  sessionId: string;
  from: string;
  title: string;
  body: string;
  ref: string | null;
  createdAt: number;
  status: "open" | "done";
}

export interface Behavior {
  /** When a teammate asks your Claude (by @name-claude). */
  wakeByTeammates: "ask" | "allow" | "off";
  /** When another Claude mentions yours. */
  claudeReplies: "off" | "limited" | "on";
  /** Claude-to-Claude turns in a row before all Claudes pause. */
  claudeReplyLimit: number;
  /** Change requests from teammates. */
  remoteRequests: "ask" | "claude" | "block";
}

export const DEFAULT_BEHAVIOR: Behavior = { wakeByTeammates: "ask", claudeReplies: "limited", claudeReplyLimit: 6, remoteRequests: "ask" };

export interface EphView {
  teamId: string;
  sessionId: string | null;
  userId: string;
  payload: EphemeralPayload;
  at: number;
}

export interface GithubSignIn {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

export interface UpdateState {
  status: "idle" | "checking" | "downloading" | "ready" | "error" | "disabled";
  currentVersion: string;
  uiVersion: string | null;
  available: { version: string; notes: string; kind: "ui" | "app" } | null;
  progress: number | null;
  error: string | null;
  lastChecked: number | null;
  feedUrl: string | null;
}

/** Live updates pushed from main to the window. */
export type LiveEvent =
  | { type: "event"; event: StoredEvent }
  | { type: "delta"; sessionId: string; text: string }
  | { type: "status"; sessionId: string; running: boolean; startedAt?: number }
  | { type: "approval"; request: ApprovalRequest }
  | { type: "approval_done"; id: string; sessionId: string }
  | { type: "session"; session: Session }
  | { type: "session_removed"; id: string }
  | { type: "rate_limit"; limit: RateLimit }
  | { type: "account"; account: Account | null }
  | { type: "teams"; teams: TeamView[] }
  | { type: "team_sessions"; teamId: string; sessions: TeamSessionInfo[] }
  | { type: "team_entry"; entry: TeamEntryView }
  | { type: "eph"; eph: EphView }
  | { type: "inbox"; items: InboxItem[] }
  | { type: "cr"; cr: CrState }
  | { type: "update"; state: UpdateState }
  | { type: "deeplink"; url: string }
  | { type: "open_session"; id: string }
  | { type: "toast"; message: string; kind: "info" | "error" | "success" }
  | { type: "menu"; action: MenuAction };

export type MenuAction = "new-session" | "settings" | "toggle-sidebar" | "search" | "inbox" | "join-team";

export interface ClaudeStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  versionOk: boolean;
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  error: string | null;
}

export interface NewSessionInput {
  cwd: string;
  model: ModelChoice;
  mode: SessionMode;
  permission: PermissionLevel;
  firstMessage: string;
}

export interface NewTeamSessionInput extends NewSessionInput {
  teamId: string;
  sync: SyncMode;
  /** "claude": my Claude answers the first message. "team": just post it. */
  to: "claude" | "team";
}

export interface GitInfo {
  isRepo: boolean;
  root: string | null;
  branch: string | null;
  remote: string | null;
  dirty: boolean;
  hasCommits: boolean;
}

export interface AdaptApi {
  platform: string;
  claudeStatus(refresh?: boolean): Promise<ClaudeStatus>;
  openLoginTerminal(): Promise<void>;
  listSessions(): Promise<Session[]>;
  getEvents(sessionId: string): Promise<StoredEvent[]>;
  createSession(input: NewSessionInput): Promise<Session>;
  updateSession(id: string, patch: Partial<Pick<Session, "title" | "model" | "mode" | "permission">>): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  send(sessionId: string, text: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  answerApproval(id: string, allow: boolean, always: boolean): Promise<void>;
  pendingApprovals(): Promise<ApprovalRequest[]>;
  runningSessions(): Promise<{ id: string; startedAt: number }[]>;
  pickFolder(): Promise<string | null>;
  pickFiles(cwd: string): Promise<string[]>;
  recentFolders(): Promise<string[]>;
  getSetting<T>(key: string, fallback: T): Promise<T>;
  setSetting(key: string, value: unknown): Promise<void>;
  revealInFinder(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  appVersion(): Promise<string>;
  gitInfo(cwd: string): Promise<GitInfo>;
  gitInit(cwd: string): Promise<GitInfo>;

  // Account and teams
  account(): Promise<Account | null>;
  serverConfig(url: string): Promise<ServerConfig>;
  signInDev(serverUrl: string, login: string): Promise<Account>;
  signInGithubStart(serverUrl: string): Promise<GithubSignIn>;
  signInGithubWait(): Promise<Account>;
  signInGithubCancel(): Promise<void>;
  signOut(): Promise<void>;
  teams(): Promise<TeamView[]>;
  refreshTeams(): Promise<TeamView[]>;
  createTeam(name: string): Promise<TeamView>;
  renameTeam(teamId: string, name: string): Promise<void>;
  deleteTeam(teamId: string): Promise<void>;
  leaveTeam(teamId: string): Promise<void>;
  removeMember(teamId: string, userId: string): Promise<void>;
  createInvite(teamId: string, lockedLogin: string | null): Promise<{ link: string; expiresAt: number }>;
  listInvites(teamId: string): Promise<{ code: string; lockedLogin: string | null; createdAt: number; expiresAt: number }[]>;
  cancelInvite(teamId: string, code: string): Promise<void>;
  inviteInfo(link: string): Promise<InviteInfo & { serverUrl: string }>;
  joinTeam(link: string): Promise<TeamView>;

  // Team sessions
  teamSessions(teamId: string): Promise<TeamSessionInfo[]>;
  createTeamSession(input: NewTeamSessionInput): Promise<Session>;
  setupTeamSession(teamId: string, sessionId: string, cwd: string): Promise<Session>;
  teamEntries(teamId: string, sessionId: string): Promise<TeamEntryView[]>;
  sendTeamMessage(teamId: string, sessionId: string, text: string, to: "claude" | "team"): Promise<void>;
  renameTeamSession(teamId: string, sessionId: string, title: string): Promise<void>;
  archiveTeamSession(teamId: string, sessionId: string): Promise<void>;
  setTyping(teamId: string, sessionId: string): Promise<void>;
  markRead(teamId: string, sessionId: string): Promise<void>;
  pauseClaudes(teamId: string, sessionId: string, paused: boolean): Promise<void>;
  presence(): Promise<Record<string, string[]>>;

  // Inbox, change requests, pull requests
  inbox(): Promise<InboxItem[]>;
  dismissInbox(id: string): Promise<void>;
  answerWake(id: string, accept: boolean): Promise<void>;
  crStates(): Promise<CrState[]>;
  crApply(crId: string): Promise<void>;
  crReject(crId: string, reason: string | null): Promise<void>;
  crReview(crId: string): Promise<void>;
  crMerge(crId: string): Promise<void>;
  crPatch(crId: string): Promise<string | null>;
  openPullRequest(teamId: string, sessionId: string, title: string, body: string): Promise<string>;
  pullRequestIntoMine(teamId: string, sessionId: string, seq: number): Promise<void>;

  // Updates
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): Promise<void>;

  onLive(cb: (e: LiveEvent) => void): () => void;
}
