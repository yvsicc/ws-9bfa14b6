import { useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, Link2, LogIn, Server, Users } from "lucide-react";
import type { InviteInfo, ServerConfig, TeamView } from "../../../shared/types";
import { api } from "../api";
import { Avatar } from "./People";
import { Button, ErrorText, Field, Modal, inputClass } from "./Modal";

/* ---------------- Sign in ---------------- */

export function SignInModal(props: { onClose: () => void; onDone: () => void; serverHint?: string | null }) {
  const [url, setUrl] = useState(props.serverHint ?? "");
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [gh, setGh] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (props.serverHint) return;
    api.getSetting<string>("serverUrl", "").then((u) => u && setUrl(u));
  }, [props.serverHint]);

  const check = async () => {
    setError(null);
    setChecking(true);
    try {
      setConfig(await api.serverConfig(url));
    } catch (e) {
      setConfig(null);
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const devSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.signInDev(url, login.trim());
      props.onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const githubSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const code = await api.signInGithubStart(url);
      setGh(code);
      await api.copyText(code.userCode);
      setCopied(true);
      await api.openExternal(code.verificationUri);
      await api.signInGithubWait();
      props.onDone();
    } catch (e) {
      setError((e as Error).message);
      setGh(null);
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (gh) void api.signInGithubCancel();
    props.onClose();
  };

  return (
    <Modal title="Work with a team" onClose={close} icon={<Users size={17} className="text-accent" />} width={500}>
      <p className="mb-4 text-[13px] leading-relaxed text-muted">
        Teams meet on a small team server that your team runs for free on Cloudflare. Messages are end-to-end encrypted, so the server can't read them. Each person still uses their own Claude.
      </p>
      <Field
        label="Team server address"
        hint={
          <>
            Whoever set up your team has this address. Setting one up takes a few minutes: see <b>Deploy the team server</b> in the README.
          </>
        }
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Server size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
            <input
              autoFocus
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setConfig(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && void check()}
              placeholder="adapt-team-server.you.workers.dev"
              className={inputClass + " pl-8"}
              spellCheck={false}
            />
          </div>
          <Button onClick={check} busy={checking} disabled={!url.trim()}>
            Connect
          </Button>
        </div>
      </Field>

      {config && (
        <div className="mt-4 space-y-3 rounded-xl border border-line bg-bg/40 p-4">
          <div className="flex items-center gap-2 text-[13px] text-accent">
            <Check size={15} /> Connected to {config.name}
          </div>
          {config.githubClientId ? (
            gh ? (
              <div className="rounded-lg border border-line bg-panel p-3.5 text-[13px]">
                <p className="text-muted">Enter this code on GitHub. It's copied already.</p>
                <div className="mt-2 flex items-center gap-3">
                  <span className="selectable font-mono text-[22px] tracking-[0.2em]">{gh.userCode}</span>
                  <button
                    onClick={() => {
                      void api.copyText(gh.userCode);
                      setCopied(true);
                    }}
                    className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg"
                    title="Copy code"
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                  </button>
                </div>
                <button onClick={() => api.openExternal(gh.verificationUri)} className="mt-2 inline-flex items-center gap-1 text-[12.5px] text-accent hover:underline">
                  Open {gh.verificationUri.replace(/^https?:\/\//, "")} <ExternalLink size={12} />
                </button>
                <p className="mt-2 flex items-center gap-2 text-[12px] text-dim">
                  <span className="h-3 w-3 animate-spin rounded-full border-2 border-dim border-t-transparent" /> Waiting for GitHub…
                </p>
              </div>
            ) : (
              <Button kind="primary" onClick={githubSignIn} busy={busy} className="w-full">
                <LogIn size={15} /> Sign in with GitHub
              </Button>
            )
          ) : (
            !config.devAuth && <p className="text-[12.5px] text-warn">This server isn't set up for GitHub sign-in yet. The person who runs it needs to add a GitHub client ID (see the README).</p>
          )}
          {config.devAuth && (
            <div>
              <p className="mb-2 text-[12px] text-warn">Test server: anyone can pick any name here. Fine for trying Adapt locally, never for real work.</p>
              <div className="flex gap-2">
                <input
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && login.trim() && void devSignIn()}
                  placeholder="Pick a name, like sam"
                  className={inputClass}
                  spellCheck={false}
                />
                <Button kind="primary" onClick={devSignIn} busy={busy} disabled={!login.trim()}>
                  Sign in
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}

/* ---------------- Create a team ---------------- */

export function CreateTeamModal(props: { onClose: () => void; onCreated: (t: TeamView) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onCreated(await api.createTeam(name.trim()));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New team"
      onClose={props.onClose}
      icon={<Users size={17} className="text-accent" />}
      footer={
        <>
          <Button kind="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" onClick={create} busy={busy} disabled={!name.trim()}>
            Create team
          </Button>
        </>
      }
    >
      <Field label="Team name" hint="You can rename it later. Everyone you invite sees this name.">
        <input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void create()} placeholder="Rocket club" className={inputClass} />
      </Field>
      <p className="mt-4 flex gap-2 text-[12.5px] leading-relaxed text-dim">
        <KeyRound size={14} className="mt-0.5 shrink-0" />
        Adapt makes a secret team key on this computer. Only team members' devices get it, so the server only ever stores scrambled messages.
      </p>
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}

/* ---------------- Invite ---------------- */

export function InviteModal(props: { team: TeamView; onClose: () => void }) {
  const [login, setLogin] = useState("");
  const [link, setLink] = useState<{ link: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const make = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const r = await api.createInvite(props.team.id, login.trim() || null);
      setLink(r);
      await api.copyText(r.link);
      setCopied(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Invite to ${props.team.name}`} onClose={props.onClose} icon={<Link2 size={17} className="text-accent" />} width={520}>
      {!link ? (
        <>
          <Field label="Their GitHub username (optional)" hint="If you add it, only that person can use the link. Leave it empty for a link anyone can use once.">
            <input autoFocus value={login} onChange={(e) => setLogin(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void make()} placeholder="@username" className={inputClass} spellCheck={false} />
          </Field>
          <div className="mt-4 flex justify-end">
            <Button kind="primary" onClick={make} busy={busy}>
              Make invite link
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mb-2 text-[13px] text-muted">{copied ? "Copied. Send it to them however you like." : "Send this link to them."}</p>
          <div className="flex gap-2">
            <input readOnly value={link.link} onFocus={(e) => e.currentTarget.select()} className={inputClass + " selectable font-mono text-[12px]"} />
            <Button
              onClick={() => {
                void api.copyText(link.link);
                setCopied(true);
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <ul className="mt-4 space-y-1.5 text-[12.5px] leading-relaxed text-dim">
            <li>• Works once{login.trim() ? `, and only for @${login.trim().replace(/^@/, "")}` : ""}. Expires {new Date(link.expiresAt).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })}.</li>
            <li>• The part after # unlocks the team's history. It never goes to the server, so share the whole link privately.</li>
            <li>• They open it, or paste it into Adapt with <b>Join a team</b>.</li>
          </ul>
          <div className="mt-4 flex justify-end">
            <Button kind="ghost" onClick={() => setLink(null)}>
              Make another
            </Button>
          </div>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}

/* ---------------- Join ---------------- */

export function JoinModal(props: { initial?: string | null; signedIn: boolean; onClose: () => void; onNeedSignIn: (serverUrl: string) => void; onJoined: (t: TeamView) => void }) {
  const [link, setLink] = useState(props.initial ?? "");
  const [info, setInfo] = useState<(InviteInfo & { serverUrl: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const looked = useRef("");

  useEffect(() => {
    const l = link.trim();
    if (!l || l === looked.current) return;
    const t = setTimeout(async () => {
      looked.current = l;
      setError(null);
      try {
        setInfo(await api.inviteInfo(l));
      } catch (e) {
        setInfo(null);
        setError((e as Error).message);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [link]);

  const join = async () => {
    if (!props.signedIn && info) {
      props.onNeedSignIn(info.serverUrl);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      props.onJoined(await api.joinTeam(link.trim()));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const bad = info && (info.used || info.expired);
  return (
    <Modal
      title="Join a team"
      onClose={props.onClose}
      icon={<Users size={17} className="text-accent" />}
      width={500}
      footer={
        <>
          <Button kind="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button kind="primary" onClick={join} busy={busy} disabled={!info || !!bad}>
            {props.signedIn ? "Join team" : "Sign in to join"}
          </Button>
        </>
      }
    >
      <Field label="Invite link">
        <input autoFocus value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/i/…#k=…" className={inputClass + " font-mono text-[12px]"} spellCheck={false} />
      </Field>
      {info && (
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-line bg-bg/40 p-3.5">
          <Avatar user={info.invitedBy} size={34} />
          <div className="min-w-0 text-[13px]">
            <div>
              <b>@{info.invitedBy.login}</b> invited you to <b>{info.teamName}</b>
            </div>
            <div className="text-[12px] text-dim">
              {info.used ? "This invite was already used." : info.expired ? "This invite expired." : `Expires ${new Date(info.expiresAt).toLocaleDateString()}`}
              {info.lockedLogin && !bad ? ` · only for @${info.lockedLogin}` : ""}
            </div>
          </div>
        </div>
      )}
      {info && !link.includes("k=") && !link.startsWith("adapt://") && (
        <p className="mt-3 text-[12px] text-warn">This link has no key part (#k=…), so you'll see the team's messages once a teammate's Adapt is online to share the key.</p>
      )}
      <ErrorText>{error}</ErrorText>
    </Modal>
  );
}
