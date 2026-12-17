import { useEffect, useState, type ReactNode } from "react";
import { X, RefreshCw, LogOut, LogIn } from "lucide-react";
import { DEFAULT_BEHAVIOR, type Account, type Behavior, type ClaudeStatus, type UpdateState } from "../../../shared/types";
import type { Defaults } from "../App";
import { api } from "../api";
import { ClaudeCard } from "./ClaudeCard";
import { Dropdown } from "./Dropdown";
import { modelOptions, permissionOptions } from "./options";
import { Avatar } from "./People";
import { Button } from "./Modal";
import { cx } from "../util";

function Row(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-3.5 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] text-fg">{props.label}</div>
        {props.hint && <div className="text-[12px] leading-snug text-dim">{props.hint}</div>}
      </div>
      <div className="shrink-0">{props.children}</div>
    </div>
  );
}

const TABS = ["General", "Teams", "Updates"] as const;
type Tab = (typeof TABS)[number];

export function Settings(props: {
  status: ClaudeStatus | null;
  defaults: Defaults;
  account: Account | null;
  update: UpdateState | null;
  onDefaults: (d: Defaults) => void;
  onRefresh: () => Promise<void>;
  onSignIn: () => void;
  onClose: () => void;
}) {
  const [version, setVersion] = useState("");
  const [tab, setTab] = useState<Tab>("General");
  const [behavior, setBehavior] = useState<Behavior>(DEFAULT_BEHAVIOR);
  const [checking, setChecking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const { onClose } = props;

  useEffect(() => {
    api.appVersion().then(setVersion);
    api.getSetting<Partial<Behavior>>("behavior", {}).then((b) => setBehavior({ ...DEFAULT_BEHAVIOR, ...b }));
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const saveBehavior = (b: Behavior) => {
    setBehavior(b);
    void api.setSetting("behavior", b);
  };

  const u = props.update;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 backdrop-blur-[2px]" onMouseDown={props.onClose}>
      <div className="flex max-h-[86vh] w-[620px] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="flex items-center justify-between border-b border-line px-5 pt-3.5">
          <div>
            <h2 className="text-[16px] font-medium">Settings</h2>
            <div className="mt-2 flex gap-5">
              {TABS.map((t) => (
                <button key={t} onClick={() => setTab(t)} className={cx("-mb-px border-b-2 pb-2 text-[13px]", tab === t ? "border-accent text-fg" : "border-transparent text-dim hover:text-muted")}>
                  {t}
                </button>
              ))}
            </div>
          </div>
          <button onClick={props.onClose} className="self-start rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg" aria-label="Close">
            <X size={17} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {tab === "General" && (
            <>
              <section>
                <h3 className="mb-1 text-[13.5px] font-medium">Claude Code</h3>
                <p className="mb-3 text-[12.5px] text-dim">Adapt drives your own Claude Code, so all usage comes out of your own Claude plan. It never sees your Claude login.</p>
                <ClaudeCard status={props.status} onRefresh={props.onRefresh} />
              </section>
              <section className="space-y-2">
                <h3 className="mb-1 text-[13.5px] font-medium">New sessions start with</h3>
                <Row label="Permissions">
                  <Dropdown align="right" value={props.defaults.permission} options={permissionOptions} onChange={(v) => props.onDefaults({ ...props.defaults, permission: v })} />
                </Row>
                <Row label="Model">
                  <Dropdown align="right" value={props.defaults.model} options={modelOptions} onChange={(v) => props.onDefaults({ ...props.defaults, model: v })} />
                </Row>
              </section>
              <section>
                <h3 className="mb-1 text-[13.5px] font-medium">Safety rules</h3>
                <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-muted">
                  <li>Claude can never write outside the session's folder, into <code className="font-mono">.git</code>, or into Adapt's own data, at any permission level.</li>
                  <li>These rules run on every tool call, even if your Claude Code settings allow-list a tool.</li>
                  <li>When a teammate or their Claude starts a turn, every edit, command and web call waits for your OK.</li>
                  <li>Commands are the one thing a folder can't fence in: a command can touch anything your user account can. That's why Workspace write asks before each one.</li>
                </ul>
              </section>
            </>
          )}

          {tab === "Teams" && (
            <>
              <section>
                <h3 className="mb-2 text-[13.5px] font-medium">Account</h3>
                {props.account ? (
                  <div className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3">
                    <Avatar user={props.account.user} size={34} me={props.account.user.id} />
                    <div className="min-w-0">
                      <div className="text-[13.5px]">@{props.account.user.login}</div>
                      <div className="truncate text-[12px] text-dim">{props.account.serverUrl.replace(/^https?:\/\//, "")}</div>
                    </div>
                    <Button
                      kind="ghost"
                      className="ml-auto"
                      busy={signingOut}
                      onClick={async () => {
                        setSigningOut(true);
                        try {
                          await api.signOut();
                        } finally {
                          setSigningOut(false);
                        }
                      }}
                    >
                      <LogOut size={14} /> Sign out
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3">
                    <span className="text-[13px] text-muted">Not signed in to a team server.</span>
                    <Button kind="primary" className="ml-auto" onClick={props.onSignIn}>
                      <LogIn size={14} /> Sign in
                    </Button>
                  </div>
                )}
                {props.account && <p className="mt-2 text-[12px] text-dim">Signing out removes team chats and keys from this computer. Your teams keep them; sign in again to get them back.</p>}
              </section>
              <section className="space-y-2">
                <h3 className="mb-1 text-[13.5px] font-medium">Your Claude in team sessions</h3>
                <Row label="When a teammate asks your Claude" hint="They write @yourname-claude. Their questions use your Claude plan.">
                  <Dropdown
                    align="right"
                    value={behavior.wakeByTeammates}
                    options={[
                      { value: "ask", label: "Ask me first", hint: "You get a card in the Inbox and a notification." },
                      { value: "allow", label: "Let it answer", hint: "Edits and commands still need your OK." },
                      { value: "off", label: "Don't answer", hint: "Teammates can still message you." },
                    ]}
                    onChange={(v) => saveBehavior({ ...behavior, wakeByTeammates: v })}
                  />
                </Row>
                <Row label="When another Claude mentions yours" hint="Claude-to-Claude back-and-forth uses everyone's plans, so it's capped.">
                  <Dropdown
                    align="right"
                    value={behavior.claudeReplies}
                    options={[
                      { value: "limited", label: `Reply, up to ${behavior.claudeReplyLimit} in a row`, hint: "Then all Claudes pause until a person speaks." },
                      { value: "on", label: "Reply (up to 20 in a row)", hint: "A hard safety cap still applies." },
                      { value: "off", label: "Don't reply", hint: "Only people can wake your Claude." },
                    ]}
                    onChange={(v) => saveBehavior({ ...behavior, claudeReplies: v })}
                  />
                </Row>
                {behavior.claudeReplies === "limited" && (
                  <Row label="Claude-to-Claude turns before pausing">
                    <Dropdown
                      align="right"
                      value={String(behavior.claudeReplyLimit)}
                      options={["2", "4", "6", "10"].map((n) => ({ value: n, label: `${n} turns` }))}
                      onChange={(v) => saveBehavior({ ...behavior, claudeReplyLimit: Number(v) })}
                    />
                  </Row>
                )}
                <Row label="Change requests from teammates" hint="Changes their Claudes want to make on this computer.">
                  <Dropdown
                    align="right"
                    value={behavior.remoteRequests}
                    options={[
                      { value: "ask", label: "Ask me", hint: "You decide. Your Claude can review first." },
                      { value: "claude", label: "Let my Claude decide", hint: "It reviews each one. Only clean, safe ones are applied, on a separate branch. Merging stays with you." },
                      { value: "block", label: "Block", hint: "Every change request is turned down." },
                    ]}
                    onChange={(v) => saveBehavior({ ...behavior, remoteRequests: v })}
                  />
                </Row>
              </section>
            </>
          )}

          {tab === "Updates" && (
            <section className="space-y-3">
              <Row label={`Adapt ${version}`} hint={u?.uiVersion ? `Interface ${u.uiVersion}` : undefined}>
                {u && u.status !== "disabled" ? (
                  <Button
                    small
                    busy={checking || u.status === "checking"}
                    onClick={async () => {
                      setChecking(true);
                      try {
                        await api.checkForUpdates();
                      } finally {
                        setChecking(false);
                      }
                    }}
                  >
                    <RefreshCw size={13} /> Check now
                  </Button>
                ) : null}
              </Row>
              {u?.status === "disabled" && (
                <p className="text-[12.5px] leading-relaxed text-dim">
                  Automatic updates are off in this build: it has no update address and signing key yet. The README explains how to turn them on (an update site on Netlify and a signing key).
                </p>
              )}
              {u && u.status !== "disabled" && (
                <div className="rounded-xl border border-line px-3.5 py-3 text-[12.5px] text-muted">
                  {u.status === "ready" ? (
                    <div className="flex items-center gap-3">
                      <span className="text-accent">Version {u.available?.version} is ready.</span>
                      <Button small kind="primary" className="ml-auto" onClick={() => api.installUpdate()}>
                        {u.available?.kind === "app" ? "Restart now" : "Reload now"}
                      </Button>
                    </div>
                  ) : u.status === "downloading" ? (
                    <span>Downloading {u.available?.version}… {u.progress != null ? `${Math.round(u.progress * 100)}%` : ""}</span>
                  ) : u.status === "error" ? (
                    <span className="text-warn">{u.error}</span>
                  ) : (
                    <span>
                      You're up to date.{u.lastChecked ? ` Checked ${new Date(u.lastChecked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : ""}
                      {u.error ? ` ${u.error}` : ""}
                    </span>
                  )}
                  {u.available?.notes && u.status !== "idle" && <p className="mt-2 whitespace-pre-wrap text-dim">{u.available.notes}</p>}
                  <p className="mt-2 text-[11.5px] text-dim">From {u.feedUrl}. Every update is checked against Adapt's signing key before it's installed.</p>
                </div>
              )}
            </section>
          )}
          <p className="text-[12px] text-dim">Adapt {version} · preview</p>
        </div>
      </div>
    </div>
  );
}
