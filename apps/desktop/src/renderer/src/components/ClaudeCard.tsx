import { CheckCircle2, XCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { ClaudeStatus } from "../../../shared/types";
import { api } from "../api";

function Row({ ok, label, detail }: { ok: boolean; label: string; detail?: string | null }) {
  return (
    <div className="flex items-start gap-2.5 py-1.5">
      {ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-accent" /> : <XCircle size={16} className="mt-0.5 shrink-0 text-danger" />}
      <div className="min-w-0">
        <div className="text-[13.5px]">{label}</div>
        {detail && <div className="selectable break-all text-[12px] text-dim">{detail}</div>}
      </div>
    </div>
  );
}

export function ClaudeCard({ status, onRefresh }: { status: ClaudeStatus | null; onRefresh: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await onRefresh();
    setBusy(false);
  };
  if (!status) return <p className="text-[13px] text-dim">Checking Claude Code…</p>;
  return (
    <div className="rounded-xl border border-line bg-bg/60 p-3.5">
      <Row ok={status.found} label={status.found ? "Claude Code is installed" : "Claude Code isn't installed"} detail={status.path} />
      {status.found && (
        <Row ok={status.versionOk} label={status.versionOk ? `Version ${status.version}` : `Version ${status.version ?? "?"} is too old. Run: claude update`} />
      )}
      {status.found && (
        <Row
          ok={status.loggedIn}
          label={status.loggedIn ? `Logged in${status.authMethod === "claude.ai" ? " with your Claude plan" : status.authMethod ? ` (${status.authMethod})` : ""}` : "Not logged in"}
          detail={status.email}
        />
      )}
      {status.error && !status.found && <p className="mt-1 text-[12.5px] text-dim">{status.error}</p>}
      <div className="mt-2.5 flex gap-2">
        <button onClick={refresh} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[12.5px] hover:bg-panel2">
          <RefreshCw size={13} className={busy ? "animate-spin" : ""} /> Check again
        </button>
        {status.found && !status.loggedIn && (
          <button onClick={() => api.openLoginTerminal()} className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-[#06281d] hover:brightness-110">
            Open Terminal to log in
          </button>
        )}
      </div>
    </div>
  );
}
