import { useCallback, useEffect, useState, type ReactElement } from "react";
import { api } from "./api";
import { useAppState } from "./state";
import { Sidebar, type View } from "./components/Sidebar";
import { Home } from "./components/Home";
import { SessionView } from "./components/SessionView";
import { TeamSessionView } from "./components/TeamSessionView";
import { TeamPage } from "./components/TeamPage";
import { InboxView } from "./components/InboxView";
import { Settings } from "./components/Settings";
import { Setup } from "./components/Setup";
import { Toasts } from "./components/Toasts";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { CreateTeamModal, JoinModal, SignInModal } from "./components/TeamModals";
import type { ModelChoice, PermissionLevel, Session } from "../../shared/types";

export interface Defaults {
  permission: PermissionLevel;
  model: ModelChoice;
}

type ModalState = null | { kind: "signin"; server?: string | null; then?: "join" } | { kind: "newteam" } | { kind: "join"; link?: string | null };

export function App() {
  const app = useAppState();
  const { state } = app;
  const [view, setView] = useState<View>({ kind: "home" });
  const [showSettings, setShowSettings] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [skipSetup, setSkipSetup] = useState(false);
  const [defaults, setDefaults] = useState<Defaults>({ permission: "workspace", model: "default" });
  const [modal, setModal] = useState<ModalState>(null);
  const [joinLink, setJoinLink] = useState<string | null>(null);

  useEffect(() => {
    api.getSetting<Defaults>("defaults", { permission: "workspace", model: "default" }).then(setDefaults);
  }, []);

  useEffect(() => {
    if (view.kind === "session") app.loadEvents(view.id);
  }, [view, app.loadEvents]);

  // Invite links opened from the browser.
  useEffect(() => {
    if (!app.deepLink) return;
    setJoinLink(app.deepLink);
    setModal({ kind: "join", link: app.deepLink });
    app.clearDeepLink();
  }, [app.deepLink]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clicking a notification opens its session.
  const openSessionById = useCallback(
    (id: string) => {
      const local = state.sessions.find((s) => s.id === id);
      if (local?.teamId) return setView({ kind: "team-session", teamId: local.teamId, sessionId: id });
      if (local) return setView({ kind: "session", id });
      for (const [teamId, list] of Object.entries(state.teamSessions)) if (list.some((s) => s.id === id)) return setView({ kind: "team-session", teamId, sessionId: id });
    },
    [state.sessions, state.teamSessions],
  );
  useEffect(() => {
    if (app.openSession) openSessionById(app.openSession.id);
  }, [app.openSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // Menu and keyboard shortcuts.
  const [searchSignal, setSearchSignal] = useState(0);
  useEffect(() => {
    if (!app.menu) return;
    switch (app.menu.action) {
      case "new-session":
        setView({ kind: "home", teamId: view.kind === "team" || view.kind === "team-session" ? view.teamId : null });
        break;
      case "settings":
        setShowSettings(true);
        break;
      case "toggle-sidebar":
        setSidebarOpen((o) => !o);
        break;
      case "inbox":
        setView({ kind: "inbox" });
        break;
      case "search":
        setSidebarOpen(true);
        setSearchSignal((n) => n + 1);
        break;
      case "join-team":
        setModal({ kind: "join" });
        break;
    }
  }, [app.menu]); // eslint-disable-line react-hooks/exhaustive-deps

  // If a team or session disappears (left, deleted), go home.
  useEffect(() => {
    if ((view.kind === "team" || view.kind === "team-session") && state.accountLoaded && !state.teams.some((t) => t.id === view.teamId)) setView({ kind: "home" });
  }, [state.teams, view, state.accountLoaded]);

  const saveDefaults = (d: Defaults) => {
    setDefaults(d);
    void api.setSetting("defaults", d);
  };

  const c = state.claude;
  const needsSetup = !skipSetup && c && (!c.found || !c.versionOk || !c.loggedIn);
  const me = state.account?.user.id ?? null;

  const onCreated = (s: Session) => {
    app.addSession(s);
    if (s.teamId) setView({ kind: "team-session", teamId: s.teamId, sessionId: s.id });
    else setView({ kind: "session", id: s.id });
  };

  let main: ReactElement;
  if (needsSetup) {
    main = <Setup status={c!} onRefresh={() => app.refreshClaude(true)} onSkip={() => setSkipSetup(true)} sidebarOpen={sidebarOpen} onOpenSidebar={() => setSidebarOpen(true)} />;
  } else if (view.kind === "session" && state.sessions.some((s) => s.id === view.id)) {
    const session = state.sessions.find((s) => s.id === view.id)!;
    main = (
      <SessionView
        key={session.id}
        session={session}
        state={state}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
        onDeleted={() => {
          app.removeSession(session.id);
          setView({ kind: "home" });
        }}
      />
    );
  } else if (view.kind === "team-session" && state.account) {
    const team = state.teams.find((t) => t.id === view.teamId);
    const info = state.teamSessions[view.teamId]?.find((s) => s.id === view.sessionId);
    const local = state.sessions.find((s) => s.id === view.sessionId) ?? null;
    main =
      team && info ? (
        <TeamSessionView
          key={info.id}
          team={team}
          info={info}
          local={local}
          state={state}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          loadEntries={() => app.loadTeamEntries(team.id, info.id)}
          loadEvents={app.loadEvents}
          toast={app.toast}
        />
      ) : (
        <div className="flex h-full items-center justify-center text-[13px] text-dim">Loading…</div>
      );
  } else if (view.kind === "team" && state.account) {
    const team = state.teams.find((t) => t.id === view.teamId);
    main = team ? (
      <TeamPage
        key={team.id}
        team={team}
        me={state.account.user.id}
        sessions={state.teamSessions[team.id] ?? []}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
        onOpenSession={(id) => setView({ kind: "team-session", teamId: team.id, sessionId: id })}
        onNewSession={() => setView({ kind: "home", teamId: team.id })}
        onGone={() => setView({ kind: "home" })}
        toast={app.toast}
      />
    ) : (
      <div />
    );
  } else if (view.kind === "inbox") {
    main = (
      <InboxView
        items={state.inbox}
        approvals={state.approvals}
        sessions={state.sessions}
        teams={state.teams}
        me={me}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
        onOpen={(teamId, sessionId) => (teamId ? setView({ kind: "team-session", teamId, sessionId }) : setView({ kind: "session", id: sessionId }))}
        toast={app.toast}
      />
    );
  } else {
    main = (
      <Home
        defaults={defaults}
        teams={state.teams}
        teamId={view.kind === "home" ? view.teamId ?? null : null}
        sidebarOpen={sidebarOpen}
        onOpenSidebar={() => setSidebarOpen(true)}
        onCreated={onCreated}
      />
    );
  }

  return (
    <div className="flex h-full">
      {sidebarOpen && (
        <Sidebar
          state={state}
          view={view}
          onView={setView}
          onSettings={() => setShowSettings(true)}
          onCollapse={() => setSidebarOpen(false)}
          onSignIn={() => setModal({ kind: "signin" })}
          onNewTeam={() => setModal({ kind: "newteam" })}
          onJoin={() => setModal({ kind: "join" })}
          searchSignal={searchSignal}
        />
      )}
      <main className="flex min-w-0 flex-1 flex-col bg-bg">
        <ErrorBoundary resetKey={JSON.stringify(view)}>{main}</ErrorBoundary>
      </main>
      {showSettings && (
        <Settings
          status={state.claude}
          defaults={defaults}
          account={state.account}
          update={state.update}
          onDefaults={saveDefaults}
          onRefresh={() => app.refreshClaude(true)}
          onSignIn={() => {
            setShowSettings(false);
            setModal({ kind: "signin" });
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
      {modal?.kind === "signin" && (
        <SignInModal
          serverHint={modal.server}
          onClose={() => setModal(null)}
          onDone={() => {
            app.toast("Signed in.", "success");
            setModal(modal.then === "join" ? { kind: "join", link: joinLink } : null);
          }}
        />
      )}
      {modal?.kind === "newteam" && (
        <CreateTeamModal
          onClose={() => setModal(null)}
          onCreated={(t) => {
            setModal(null);
            app.toast(`Made ${t.name}. Invite people from the team page.`, "success");
            setView({ kind: "team", teamId: t.id });
          }}
        />
      )}
      {modal?.kind === "join" && (
        <JoinModal
          initial={modal.link ?? joinLink}
          signedIn={!!state.account}
          onClose={() => setModal(null)}
          onNeedSignIn={(server) => setModal({ kind: "signin", server, then: "join" })}
          onJoined={(t) => {
            setModal(null);
            setJoinLink(null);
            app.toast(`You're in ${t.name}.`, "success");
            setView({ kind: "team", teamId: t.id });
          }}
        />
      )}
      <Toasts toasts={state.toasts} />
    </div>
  );
}
