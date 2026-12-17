/**
 * Everything the app and the team server say to each other.
 * The server only ever sees the envelope (who, when, which session). Payloads are encrypted on the device.
 */

export const PROTOCOL_VERSION = 1;
/** Biggest encrypted payload the server accepts (base64 characters). About 256 KB of data. */
export const MAX_CT_CHARS = 360_000;

export type Role = "owner" | "member";

export interface PublicUser {
  id: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface DeviceInfo {
  id: string;
  userId: string;
  publicKey: string;
  name: string;
  createdAt: number;
}

export interface TeamSummary {
  id: string;
  name: string;
  role: Role;
  keyVersion: number;
  createdAt: number;
  memberCount: number;
}

export interface TeamMember extends PublicUser {
  role: Role;
  joinedAt: number;
}

export interface SealedKey {
  version: number;
  deviceId: string;
  sealed: string;
  sealedBy: string;
}

export interface TeamDetail {
  id: string;
  name: string;
  ownerId: string;
  keyVersion: number;
  createdAt: number;
  members: TeamMember[];
  devices: DeviceInfo[];
  /** Team keys sealed to the calling device. */
  myKeys: SealedKey[];
  /** Devices of members that don't have the current key yet. Any member's app can seal it for them. */
  missingKeys: string[];
}

export interface InviteInfo {
  code: string;
  teamId: string;
  teamName: string;
  invitedBy: PublicUser;
  lockedLogin: string | null;
  expiresAt: number;
  used: boolean;
  expired: boolean;
  wrappedKey: string | null;
  keyVersion: number;
}

export interface ServerConfig {
  name: string;
  protocol: number;
  githubClientId: string | null;
  devAuth: boolean;
  downloadUrl: string | null;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
  deviceId: string;
}

/** One stored, encrypted log entry. */
export interface Entry {
  seq: number;
  sessionId: string | null;
  sender: string;
  device: string;
  keyVersion: number;
  nonce: string;
  ct: string;
  createdAt: number;
  clientId: string;
}

export interface Presence {
  userId: string;
  deviceId: string;
}

export type ClientMsg =
  | { t: "hello"; since: number; v: number }
  | { t: "post"; clientId: string; sessionId: string | null; keyVersion: number; nonce: string; ct: string }
  | { t: "eph"; sessionId: string | null; keyVersion: number; nonce: string; ct: string }
  | { t: "more"; since: number };

export type ServerMsg =
  | { t: "backlog"; entries: Entry[]; more: boolean; head: number }
  | { t: "entry"; entry: Entry }
  | { t: "dup"; clientId: string; seq: number }
  | { t: "eph"; from: string; device: string; sessionId: string | null; keyVersion: number; nonce: string; ct: string }
  | { t: "presence"; online: Presence[] }
  | { t: "team_changed" }
  | { t: "error"; code: string; message: string }
  | { t: "kicked"; reason: string };

/* ---------------- Encrypted payloads (what's inside an entry) ---------------- */

export type SyncMode = "private" | "github";
export type Verdict = "safe" | "needs_look" | "unsafe";

export interface StepSummary {
  id: string;
  tool: string;
  verb: string;
  target: string;
  status: "ok" | "error" | "denied";
}

export interface PatchFile {
  path: string;
  oldPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  binary: boolean;
}

export type Payload =
  | { k: "session.create"; id: string; title: string; mode: SyncMode; repo: { url: string; base: string } | null }
  | { k: "session.update"; id: string; title?: string; archived?: boolean }
  /** A person's message. `to: "claude"` means the sender's own Claude answers it. */
  | { k: "human"; text: string; mentions: string[]; to: "claude" | "team" }
  | { k: "claude.text"; turnId: string; text: string; mentions: string[] }
  | { k: "claude.steps"; turnId: string; steps: StepSummary[] }
  | {
      k: "claude.turn";
      turnId: string;
      phase: "start" | "end";
      trigger: "self" | "human" | "claude";
      triggeredBy: string | null;
      ok?: boolean;
      stopped?: boolean;
      durationMs?: number;
      tokens?: number;
      error?: string;
    }
  | {
      k: "cr";
      crId: string;
      title: string;
      summary: string;
      baseCommit: string | null;
      patch: string;
      files: PatchFile[];
      additions: number;
      deletions: number;
      /** Who it's for: a user id, or null for everyone in the session. */
      to: string | null;
      source: "patch" | "pr";
      prUrl?: string | null;
      branch?: string | null;
    }
  | { k: "cr.review"; crId: string; verdict: Verdict; reasons: string[]; blocked: number; flagged: number }
  | { k: "cr.status"; crId: string; status: "applied" | "merged" | "rejected" | "failed"; detail?: string; branch?: string | null }
  | { k: "pr"; url: string; branch: string; base: string; title: string }
  | { k: "room.pause"; paused: boolean };

export type EphemeralPayload =
  | { k: "typing" }
  | { k: "claude.status"; state: "working" | "waiting" | "idle"; text: string };

export type PayloadKind = Payload["k"];
