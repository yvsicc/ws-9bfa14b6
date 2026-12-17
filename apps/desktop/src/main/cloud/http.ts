import type { AuthResult, InviteInfo, PublicUser, ServerConfig, TeamDetail, TeamSummary } from "@adapt/protocol/types";

export class CloudError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export function normalizeServerUrl(input: string): string {
  let s = input.trim();
  if (!s) throw new CloudError(0, "Enter your team server address.", "bad_url");
  if (!/^https?:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\])/.test(s) ? "http://" : "https://") + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new CloudError(0, "That doesn't look like a web address.", "bad_url");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !local) throw new CloudError(0, "The team server must use https.", "bad_url");
  return u.origin;
}

/** Talks to the team server's REST API. */
export class Cloud {
  constructor(public serverUrl: string, private token: string | null = null) {}

  setToken(t: string | null) {
    this.token = t;
  }

  async req<T>(method: string, path: string, body?: unknown, timeoutMs = 15000): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(this.serverUrl + path, {
        method,
        headers: {
          "content-type": "application/json",
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new CloudError(0, ctl.signal.aborted ? "The team server took too long to answer." : "Can't reach the team server. Check the address and your connection.", "network");
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const d = (data ?? {}) as { error?: string; code?: string };
      throw new CloudError(res.status, d.error ?? `The team server said ${res.status}.`, d.code ?? "http");
    }
    return data as T;
  }

  config() {
    return this.req<ServerConfig>("GET", "/config");
  }
  authGithub(githubToken: string, device: { publicKey: string; name: string }) {
    return this.req<AuthResult>("POST", "/auth/github", { githubToken, device });
  }
  authDev(login: string, device: { publicKey: string; name: string }) {
    return this.req<AuthResult>("POST", "/auth/dev", { login, device });
  }
  logout() {
    return this.req<{ ok: true }>("POST", "/auth/logout");
  }
  me() {
    return this.req<{ user: PublicUser; deviceId: string; teams: TeamSummary[] }>("GET", "/me");
  }
  createTeam(name: string, keys: { deviceId: string; sealed: string }[]) {
    return this.req<TeamDetail>("POST", "/teams", { name, keys });
  }
  team(id: string) {
    return this.req<TeamDetail>("GET", `/teams/${id}`);
  }
  renameTeam(id: string, name: string) {
    return this.req<TeamDetail>("PATCH", `/teams/${id}`, { name });
  }
  deleteTeam(id: string) {
    return this.req<{ ok: true }>("DELETE", `/teams/${id}`);
  }
  putKeys(id: string, version: number, keys: { deviceId: string; sealed: string }[]) {
    return this.req<{ ok: true }>("PUT", `/teams/${id}/keys`, { version, keys });
  }
  rotate(id: string, version: number, keys: { deviceId: string; sealed: string }[]) {
    return this.req<TeamDetail>("POST", `/teams/${id}/rotate`, { version, keys });
  }
  removeMember(id: string, userId: string) {
    return this.req<{ ok: true }>("DELETE", `/teams/${id}/members/${encodeURIComponent(userId)}`);
  }
  createInvite(id: string, lockedLogin: string | null, wrappedKey: string | null, keyVersion: number) {
    return this.req<{ code: string; url: string; expiresAt: number }>("POST", `/teams/${id}/invites`, { lockedLogin, wrappedKey, keyVersion });
  }
  invites(id: string) {
    return this.req<{ code: string; lockedLogin: string | null; createdAt: number; expiresAt: number }[]>("GET", `/teams/${id}/invites`);
  }
  deleteInvite(id: string, code: string) {
    return this.req<{ ok: true }>("DELETE", `/teams/${id}/invites/${code}`);
  }
  invite(code: string) {
    return this.req<InviteInfo>("GET", `/invites/${code}`);
  }
  acceptInvite(code: string) {
    return this.req<TeamDetail>("POST", `/invites/${code}/accept`);
  }
  wsTicket(id: string) {
    return this.req<{ ticket: string }>("POST", `/teams/${id}/ws-ticket`);
  }
  wsUrl(teamId: string, ticket: string) {
    return this.serverUrl.replace(/^http/, "ws") + `/ws/${teamId}?ticket=${encodeURIComponent(ticket)}`;
  }
}
