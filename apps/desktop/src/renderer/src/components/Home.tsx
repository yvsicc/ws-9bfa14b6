import { useEffect, useState } from "react";
import { Folder, User, Users, GitBranch, Lock, Bot, MessagesSquare } from "lucide-react";
import type { GitInfo, ModelChoice, PermissionLevel, Session, SessionMode, SyncMode, TeamView } from "../../../shared/types";
import type { Defaults } from "../App";
import { api } from "../api";
import { basename } from "../util";
import { Composer } from "./Composer";
import { Dropdown } from "./Dropdown";
import { LogoMark } from "./Logo";
import { modeOptions, modelOptions, permissionOptions } from "./options";
import { TopBar } from "./TopBar";

const PICK = "__pick__";
const SOLO = "__solo__";

export function Home(props: {
  defaults: Defaults;
  teams: TeamView[];
  teamId: string | null;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onCreated: (s: Session) => void;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [mode, setMode] = useState<SessionMode>("standard");
  const [permission, setPermission] = useState<PermissionLevel>(props.defaults.permission);
  const [model, setModel] = useState<ModelChoice>(props.defaults.model);
  const [where, setWhere] = useState<string>(props.teamId ?? SOLO);
  const [sync, setSync] = useState<SyncMode>("private");
  const [to, setTo] = useState<"claude" | "team">("claude");
  const [git, setGit] = useState<GitInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.recentFolders().then(setRecent);
    api.getSetting<string | null>("lastFolder", null).then((f) => f && setFolder(f));
  }, []);
  useEffect(() => {
    setPermission(props.defaults.permission);
    setModel(props.defaults.model);
  }, [props.defaults]);
  useEffect(() => {
    setWhere(props.teamId ?? SOLO);
  }, [props.teamId]);
  useEffect(() => {
    setGit(null);
    if (folder) api.gitInfo(folder).then(setGit).catch(() => setGit(null));
  }, [folder]);

  const usable = props.teams.filter((t) => t.hasKey);
  const team = usable.find((t) => t.id === where) ?? null;

  const pick = async () => {
    const f = await api.pickFolder();
    if (f) setFolder(f);
    return f;
  };

  const folders = [...new Set([...(folder ? [folder] : []), ...recent])];

  const start = async (text: string) => {
    setError(null);
    const cwd = folder ?? (await pick());
    if (!cwd) {
      setError("Pick a folder for Claude to work in first.");
      return;
    }
    setBusy(true);
    try {
      if (team) {
        const s = await api.createTeamSession({ teamId: team.id, cwd, model, mode, permission, firstMessage: text, sync, to });
        props.onCreated(s);
      } else {
        const s = await api.createSession({ cwd, model, mode, permission, firstMessage: text });
        props.onCreated(s);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const githubProblem = team && sync === "github" && git && (!git.isRepo || !git.remote) ? "Shared GitHub mode needs a git repository with a remote (origin). Pick your clone of the project." : null;

  return (
    <div className="flex h-full flex-col">
      <TopBar sidebarOpen={props.sidebarOpen} onOpenSidebar={props.onOpenSidebar} />
      <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-8 pb-24">
        <div className="w-full max-w-[740px]">
          <div className="mb-8 flex items-center justify-center gap-3">
            <LogoMark size={34} />
            <h1 className="text-[30px] font-semibold tracking-tight">{team ? `What's ${team.name} building?` : "What are we building?"}</h1>
          </div>
          <div className="mb-2.5 flex flex-wrap items-center gap-1 px-1">
            {props.teams.length > 0 && (
              <Dropdown
                value={where}
                title="Who's in this session"
                icon={team ? <Users size={15} /> : <User size={15} />}
                options={[
                  { value: SOLO, label: "Just me", hint: "A private session with your Claude." },
                  ...usable.map((t) => ({ value: t.id, label: t.name, hint: `Shared with ${t.members.length} ${t.members.length === 1 ? "person" : "people"} and their Claudes.` })),
                ]}
                onChange={setWhere}
              />
            )}
            <Dropdown
              value={folder ?? PICK}
              title={folder ?? "Choose a folder"}
              icon={<Folder size={15} />}
              options={[
                ...folders.map((f) => ({ value: f, label: basename(f), hint: f })),
                { value: PICK, label: folder ? "Choose another folder…" : "Choose a folder…" },
              ]}
              onChange={(v) => (v === PICK ? void pick() : setFolder(v))}
            />
            <Dropdown value={mode} options={modeOptions} onChange={setMode} />
            {team && (
              <Dropdown
                value={sync}
                icon={sync === "github" ? <GitBranch size={14} /> : <Lock size={14} />}
                options={[
                  { value: "private", label: "Private", hint: "Code stays on each computer. Changes travel as reviewed change requests.", icon: <Lock size={14} /> },
                  { value: "github", label: "Shared GitHub", hint: "Each Claude works on its own branch and opens pull requests.", icon: <GitBranch size={14} /> },
                ]}
                onChange={setSync}
              />
            )}
          </div>
          <Composer
            autoFocus
            cwd={folder}
            disabled={busy || !!githubProblem}
            placeholder={team ? "Start the conversation. Mention @teammates or their Claudes." : "Describe what you want to build or fix. Enter to send, Shift+Enter for a new line."}
            onSubmit={start}
            mentionables={
              team
                ? [
                    ...team.members.map((m) => ({ handle: m.login, label: "person", kind: "person" as const })),
                    ...team.members.map((m) => ({ handle: `${m.login.toLowerCase()}-claude`, label: `${m.login}'s Claude`, kind: "claude" as const })),
                    { handle: "claudes", label: "every Claude", kind: "group" as const },
                  ]
                : undefined
            }
            left={
              <>
                <Dropdown up compact value={permission} options={permissionOptions} onChange={setPermission} />
                {team && (
                  <Dropdown
                    up
                    compact
                    value={to}
                    icon={to === "claude" ? <Bot size={14} /> : <MessagesSquare size={14} />}
                    options={[
                      { value: "claude", label: "To my Claude", hint: "Your Claude answers. Everyone sees it." },
                      { value: "team", label: "Team only", hint: "Just a message. No Claude answers unless you @mention one." },
                    ]}
                    onChange={setTo}
                  />
                )}
              </>
            }
            right={<Dropdown up compact align="right" value={model} options={modelOptions} onChange={setModel} />}
          />
          {(error || githubProblem) && <p className="mt-3 text-center text-[13px] text-warn">{error ?? githubProblem}</p>}
          <p className="mt-4 text-center text-[12px] text-dim">
            {team
              ? "Your Claude runs on this computer with your plan. Teammates see the chat, never your files, unless you send a change."
              : "Runs on your own Claude Code and your own plan. Nothing leaves this machine except Claude's normal traffic."}
          </p>
        </div>
      </div>
    </div>
  );
}
