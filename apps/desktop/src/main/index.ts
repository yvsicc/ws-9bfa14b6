import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, powerMonitor, shell, type MenuItemConstructorOptions } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { DEFAULT_BEHAVIOR, type Behavior, type LiveEvent, type MenuAction, type NewSessionInput, type NewTeamSessionInput, type Session } from "../shared/types";
import { Store } from "./store";
import { Runner } from "./runner";
import { claudeStatus } from "./claudeEnv";
import { Vault } from "./cloud/vault";
import { CloudError } from "./cloud/http";
import { TeamService } from "./team/service";
import { Coordinator } from "./team/coordinator";
import { Updater } from "./updater";
import * as git from "./git";

const here = path.dirname(fileURLToPath(import.meta.url));

app.setName("Adapt");

// Separate profiles (ADAPT_PROFILE=b) let two copies run side by side, for testing teams on one machine.
if (process.env.ADAPT_PROFILE) app.setPath("userData", path.join(app.getPath("appData"), `Adapt-${process.env.ADAPT_PROFILE}`));
else app.setPath("userData", path.join(app.getPath("appData"), "Adapt"));

// One window per profile. A second launch (for example from an invite link) hands its arguments to the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win: BrowserWindow | null = null;
let pendingDeepLink: string | null = null;
const store = new Store(app.getPath("userData"));
const vault = new Vault(store);
const send = (e: LiveEvent) => {
  if (win && !win.isDestroyed()) win.webContents.send("adapt:live", e);
};

function notify(title: string, body: string, where?: { sessionId: string }) {
  if (!win || win.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on("click", () => {
    win?.show();
    win?.focus();
    if (where) send({ type: "open_session", id: where.sessionId });
  });
  n.show();
}

function updateBadge() {
  const count = store.inbox().length + runner.pendingList().length;
  if (process.platform === "darwin" || process.platform === "linux") app.setBadgeCount(count);
}

const runner = new Runner(
  store,
  (e) => {
    send(e);
    if (e.type === "approval") {
      notify(e.request.requestedBy ? `${e.request.requestedBy} needs your OK` : "Claude needs your OK", e.request.reason, { sessionId: e.request.sessionId });
      updateBadge();
    }
    if (e.type === "approval_done") updateBadge();
    if (e.type === "status" && !e.running) {
      const s = store.getSession(e.sessionId);
      notify("Claude finished", s?.title ?? "", { sessionId: e.sessionId });
    }
  },
  [app.getPath("userData")],
);

const behavior = (): Behavior => ({ ...DEFAULT_BEHAVIOR, ...store.getSetting<Partial<Behavior>>("behavior", {}) });

const teams = new TeamService(store, vault, (e) => {
  send(e);
  if (e.type === "inbox") updateBadge();
});
const coordinator = new Coordinator({
  store,
  runner,
  teams,
  emit: (e) => {
    send(e);
    if (e.type === "inbox") updateBadge();
  },
  notify: (title, body, where) => notify(title, body, where),
  behavior,
});
teams.onEntry = (teamId, entry, live) => coordinator.handleEntry(teamId, entry, live);
teams.onTeamGone = () => send({ type: "inbox", items: store.inbox() });

const updater = new Updater(app.getPath("userData"), (state) => send({ type: "update", state }));

function loadUi(w: BrowserWindow) {
  if (process.env.ELECTRON_RENDERER_URL) return w.loadURL(process.env.ELECTRON_RENDERER_URL);
  const downloaded = updater.uiIndex();
  return w.loadFile(downloaded ?? path.join(here, "../renderer/index.html"));
}

function createWindow() {
  const isMac = process.platform === "darwin";
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 580,
    backgroundColor: "#0e0e10",
    title: "Adapt",
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    trafficLightPosition: { x: 16, y: 16 },
    titleBarOverlay: isMac ? undefined : { color: "#141416", symbolColor: "#a1a1aa", height: 40 },
    show: false,
    webPreferences: {
      preload: path.join(here, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win?.show());
  // Links open in the real browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault();
  });
  win.webContents.on("did-finish-load", () => {
    if (pendingDeepLink) {
      send({ type: "deeplink", url: pendingDeepLink });
      pendingDeepLink = null;
    }
  });
  void loadUi(win);
  win.on("closed", () => (win = null));
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const act = (action: MenuAction) => () => {
    if (!win) createWindow();
    send({ type: "menu", action });
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: "Adapt",
            submenu: [
              { role: "about" },
              { type: "separator" },
              { label: "Settings…", accelerator: "Cmd+,", click: act("settings") },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Session", accelerator: "CmdOrCtrl+N", click: act("new-session") },
        { label: "Join a Team…", accelerator: "CmdOrCtrl+Shift+J", click: act("join-team") },
        { type: "separator" },
        ...(isMac ? [{ role: "close" } as MenuItemConstructorOptions] : [{ label: "Settings", accelerator: "Ctrl+,", click: act("settings") }, { role: "quit" } as MenuItemConstructorOptions]),
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Inbox", accelerator: "CmdOrCtrl+Shift+I", click: act("inbox") },
        { label: "Search Sessions", accelerator: "CmdOrCtrl+K", click: act("search") },
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+\\", click: act("toggle-sidebar") },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ type: "separator" } as MenuItemConstructorOptions, { role: "reload" } as MenuItemConstructorOptions, { role: "toggleDevTools" } as MenuItemConstructorOptions]),
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function handleDeepLink(url: string) {
  if (!url.startsWith("adapt://")) return;
  if (win && !win.webContents.isLoading()) {
    send({ type: "deeplink", url });
    if (win.isMinimized()) win.restore();
    win.focus();
  } else pendingDeepLink = url;
}

app.on("open-url", (e, url) => {
  e.preventDefault();
  handleDeepLink(url);
});
app.on("second-instance", (_e, argv) => {
  const link = argv.find((a) => a.startsWith("adapt://"));
  if (link) handleDeepLink(link);
  else if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

function titleFrom(text: string) {
  const line = text.trim().split("\n")[0].replace(/\s+/g, " ");
  return line.length > 60 ? line.slice(0, 57) + "…" : line || "New session";
}

/** Errors that reach the window carry a plain message, not a stack. */
function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await fn(...(args as A));
    } catch (err) {
      const message = err instanceof CloudError || err instanceof git.GitError || err instanceof Error ? err.message : String(err);
      throw new Error(message);
    }
  });
}

handle("claudeStatus", (refresh?: boolean) => claudeStatus(!!refresh));
handle("openLoginTerminal", async () => {
  if (process.platform === "darwin") execFile("osascript", ["-e", 'tell application "Terminal" to do script "claude"', "-e", 'tell application "Terminal" to activate']);
  else if (process.platform === "win32") execFile("cmd.exe", ["/c", "start", "cmd", "/k", "claude"]);
  else execFile("x-terminal-emulator", ["-e", "claude"]);
});
handle("listSessions", () => store.listSessions());
handle("getEvents", (id: string) => store.getEvents(id));
handle("createSession", (input: NewSessionInput): Session => {
  const s = store.createSession({ title: titleFrom(input.firstMessage), cwd: input.cwd, model: input.model, mode: input.mode, permission: input.permission });
  store.setSetting("lastFolder", input.cwd);
  runner.send(s.id, input.firstMessage).catch((err) => console.error(err));
  return s;
});
handle("updateSession", (id: string, patch: Partial<Session>) => {
  const s = store.updateSession(id, patch);
  send({ type: "session", session: s });
  return s;
});
handle("deleteSession", (id: string) => {
  runner.stop(id);
  store.deleteSession(id);
});
handle("send", (id: string, text: string) => {
  runner.send(id, text).catch((err) => send({ type: "toast", kind: "error", message: (err as Error).message }));
});
handle("stop", (id: string) => runner.stop(id));
handle("answerApproval", (id: string, allow: boolean, always: boolean) => runner.answer(id, allow, always));
handle("pendingApprovals", () => runner.pendingList());
handle("runningSessions", () => runner.runningList());
handle("pickFolder", async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
handle("pickFiles", async (cwd: string) => {
  const r = await dialog.showOpenDialog(win!, { defaultPath: cwd, properties: ["openFile", "multiSelections"] });
  return r.canceled ? [] : r.filePaths;
});
handle("recentFolders", () => store.recentFolders());
handle("getSetting", (key: string, fallback: unknown) => store.getSetting(key, fallback));
handle("setSetting", (key: string, value: unknown) => {
  if (key.startsWith("vault:")) throw new Error("Not allowed.");
  store.setSetting(key, value);
});
handle("revealInFinder", async (p: string) => {
  // Folders only: opening a file could run it.
  if (typeof p !== "string" || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error("That folder doesn't exist any more.");
  return shell.openPath(p);
});
handle("openExternal", (url: string) => {
  if (!/^https?:\/\//.test(url)) throw new Error("Only web links can be opened.");
  return shell.openExternal(url);
});
handle("copyText", (text: string) => clipboard.writeText(text));
handle("appVersion", () => app.getVersion());
handle("gitInfo", (cwd: string) => git.gitInfo(cwd));
handle("gitInit", (cwd: string) => git.gitInit(cwd));

// Account and teams
handle("account", () => teams.me());
handle("serverConfig", (url: string) => teams.serverConfig(url));
handle("signInDev", (url: string, login: string) => teams.signInDev(url, login));
handle("signInGithubStart", (url: string) => teams.signInGithubStart(url));
handle("signInGithubWait", () => teams.signInGithubWait());
handle("signInGithubCancel", () => teams.signInGithubCancel());
handle("signOut", () => teams.signOut());
handle("teams", () => teams.views());
handle("refreshTeams", () => teams.refreshTeams());
handle("createTeam", (name: string) => teams.createTeam(name));
handle("renameTeam", (id: string, name: string) => teams.renameTeam(id, name));
handle("deleteTeam", (id: string) => teams.deleteTeam(id));
handle("leaveTeam", (id: string) => teams.leaveTeam(id));
handle("removeMember", (id: string, userId: string) => teams.removeMember(id, userId));
handle("createInvite", (id: string, locked: string | null) => teams.createInvite(id, locked));
handle("listInvites", (id: string) => teams.listInvites(id));
handle("cancelInvite", (id: string, code: string) => teams.cancelInvite(id, code));
handle("inviteInfo", (link: string) => teams.inviteInfo(link));
handle("joinTeam", (link: string) => teams.joinTeam(link));

// Team sessions
handle("teamSessions", (teamId: string) => store.teamSessions(teamId, teams.myId()));
handle("createTeamSession", (input: NewTeamSessionInput) => coordinator.createSession(input));
handle("setupTeamSession", (teamId: string, sessionId: string, cwd: string) => coordinator.setupSession(teamId, sessionId, cwd));
handle("teamEntries", (teamId: string, sessionId: string) => [...store.sessionEntries(teamId, sessionId), ...teams.pendingFor(teamId, sessionId)]);
handle("sendTeamMessage", (teamId: string, sessionId: string, text: string, to: "claude" | "team") => coordinator.sendMessage(teamId, sessionId, text, to));
handle("renameTeamSession", (teamId: string, sessionId: string, title: string) => coordinator.renameSession(teamId, sessionId, title));
handle("archiveTeamSession", (teamId: string, sessionId: string) => coordinator.archiveSession(teamId, sessionId));
handle("setTyping", (teamId: string, sessionId: string) => teams.eph(teamId, sessionId, { k: "typing" }));
handle("markRead", (teamId: string, sessionId: string) => {
  store.markRead(teamId, sessionId);
  teams.emitSessions(teamId);
  if (store.resolveMentions(teamId, sessionId)) coordinator.inboxChanged();
});
handle("pauseClaudes", (teamId: string, sessionId: string, paused: boolean) => coordinator.pause(teamId, sessionId, paused));
handle("presence", () => teams.presence());

// Inbox, change requests, pull requests
handle("inbox", () => store.inbox());
handle("dismissInbox", (id: string) => {
  store.resolveInbox(id);
  coordinator.inboxChanged();
});
handle("answerWake", (id: string, accept: boolean) => coordinator.answerWake(id, accept));
handle("crStates", () => store.crs());
handle("crApply", (id: string) => coordinator.changes.apply(id));
handle("crReject", (id: string, reason: string | null) => coordinator.changes.reject(id, reason));
handle("crReview", (id: string) => coordinator.changes.review(id));
handle("crMerge", (id: string) => coordinator.changes.merge(id));
handle("crPatch", (id: string) => coordinator.changes.patch(id));
handle("openPullRequest", (teamId: string, sessionId: string, title: string, body: string) => coordinator.openPullRequest(teamId, sessionId, { title, body }));
handle("pullRequestIntoMine", (teamId: string, sessionId: string, seq: number) => coordinator.pullRequestIntoMine(teamId, sessionId, seq));

// Updates
handle("updateState", () => updater.state);
handle("checkForUpdates", () => updater.check());
handle("installUpdate", () => {
  updater.install(() => {
    if (win) void loadUi(win);
  });
});

app.whenReady().then(async () => {
  if (process.defaultApp) {
    if (process.argv.length >= 2) app.setAsDefaultProtocolClient("adapt", process.execPath, [path.resolve(process.argv[1])]);
  } else app.setAsDefaultProtocolClient("adapt");
  const link = process.argv.find((a) => a.startsWith("adapt://"));
  if (link) pendingDeepLink = link;

  // Load the saved account first so the window doesn't flash a signed-out state.
  await teams.init().catch((e) => console.error("teams init", e));
  buildMenu();
  createWindow();
  claudeStatus().catch(() => {});
  updater.start();
  updateBadge();
  powerMonitor.on("resume", () => teams.reconnectAll());
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  teams.stopAll();
  updater.stop();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
