import { contextBridge, ipcRenderer } from "electron";
import type { AdaptApi, LiveEvent } from "../shared/types";

/** Calls main; errors come back with just the plain message. */
const call = async (ch: string, ...args: unknown[]) => {
  try {
    return await ipcRenderer.invoke(ch, ...args);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
    throw new Error(msg);
  }
};

const api: AdaptApi = {
  platform: process.platform,
  claudeStatus: (refresh) => call("claudeStatus", refresh),
  openLoginTerminal: () => call("openLoginTerminal"),
  listSessions: () => call("listSessions"),
  getEvents: (id) => call("getEvents", id),
  createSession: (input) => call("createSession", input),
  updateSession: (id, patch) => call("updateSession", id, patch),
  deleteSession: (id) => call("deleteSession", id),
  send: (id, text) => call("send", id, text),
  stop: (id) => call("stop", id),
  answerApproval: (id, allow, always) => call("answerApproval", id, allow, always),
  pendingApprovals: () => call("pendingApprovals"),
  runningSessions: () => call("runningSessions"),
  pickFolder: () => call("pickFolder"),
  pickFiles: (cwd) => call("pickFiles", cwd),
  recentFolders: () => call("recentFolders"),
  getSetting: (key, fallback) => call("getSetting", key, fallback),
  setSetting: (key, value) => call("setSetting", key, value),
  revealInFinder: (p) => call("revealInFinder", p),
  openExternal: (url) => call("openExternal", url),
  copyText: (text) => call("copyText", text),
  appVersion: () => call("appVersion"),
  gitInfo: (cwd) => call("gitInfo", cwd),
  gitInit: (cwd) => call("gitInit", cwd),

  account: () => call("account"),
  serverConfig: (url) => call("serverConfig", url),
  signInDev: (url, login) => call("signInDev", url, login),
  signInGithubStart: (url) => call("signInGithubStart", url),
  signInGithubWait: () => call("signInGithubWait"),
  signInGithubCancel: () => call("signInGithubCancel"),
  signOut: () => call("signOut"),
  teams: () => call("teams"),
  refreshTeams: () => call("refreshTeams"),
  createTeam: (name) => call("createTeam", name),
  renameTeam: (id, name) => call("renameTeam", id, name),
  deleteTeam: (id) => call("deleteTeam", id),
  leaveTeam: (id) => call("leaveTeam", id),
  removeMember: (id, userId) => call("removeMember", id, userId),
  createInvite: (id, locked) => call("createInvite", id, locked),
  listInvites: (id) => call("listInvites", id),
  cancelInvite: (id, code) => call("cancelInvite", id, code),
  inviteInfo: (link) => call("inviteInfo", link),
  joinTeam: (link) => call("joinTeam", link),

  teamSessions: (teamId) => call("teamSessions", teamId),
  createTeamSession: (input) => call("createTeamSession", input),
  setupTeamSession: (teamId, sessionId, cwd) => call("setupTeamSession", teamId, sessionId, cwd),
  teamEntries: (teamId, sessionId) => call("teamEntries", teamId, sessionId),
  sendTeamMessage: (teamId, sessionId, text, to) => call("sendTeamMessage", teamId, sessionId, text, to),
  renameTeamSession: (teamId, sessionId, title) => call("renameTeamSession", teamId, sessionId, title),
  archiveTeamSession: (teamId, sessionId) => call("archiveTeamSession", teamId, sessionId),
  setTyping: (teamId, sessionId) => call("setTyping", teamId, sessionId),
  markRead: (teamId, sessionId) => call("markRead", teamId, sessionId),
  pauseClaudes: (teamId, sessionId, paused) => call("pauseClaudes", teamId, sessionId, paused),
  presence: () => call("presence"),

  inbox: () => call("inbox"),
  dismissInbox: (id) => call("dismissInbox", id),
  answerWake: (id, accept) => call("answerWake", id, accept),
  crStates: () => call("crStates"),
  crApply: (id) => call("crApply", id),
  crReject: (id, reason) => call("crReject", id, reason),
  crReview: (id) => call("crReview", id),
  crMerge: (id) => call("crMerge", id),
  crPatch: (id) => call("crPatch", id),
  openPullRequest: (teamId, sessionId, title, body) => call("openPullRequest", teamId, sessionId, title, body),
  pullRequestIntoMine: (teamId, sessionId, seq) => call("pullRequestIntoMine", teamId, sessionId, seq),

  updateState: () => call("updateState"),
  checkForUpdates: () => call("checkForUpdates"),
  installUpdate: () => call("installUpdate"),

  onLive: (cb) => {
    const fn = (_e: unknown, ev: LiveEvent) => cb(ev);
    ipcRenderer.on("adapt:live", fn);
    return () => ipcRenderer.removeListener("adapt:live", fn);
  },
};

contextBridge.exposeInMainWorld("adapt", api);
