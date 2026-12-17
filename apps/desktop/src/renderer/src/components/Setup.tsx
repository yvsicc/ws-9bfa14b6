import type { ClaudeStatus } from "../../../shared/types";
import { api } from "../api";
import { ClaudeCard } from "./ClaudeCard";
import { LogoMark } from "./Logo";
import { TopBar } from "./TopBar";

export function Setup(props: { status: ClaudeStatus; onRefresh: () => Promise<void>; onSkip: () => void; sidebarOpen: boolean; onOpenSidebar: () => void }) {
  const win = api.platform === "win32";
  const install = win ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";
  return (
    <div className="flex h-full flex-col">
      <TopBar sidebarOpen={props.sidebarOpen} onOpenSidebar={props.onOpenSidebar} />
      <div className="flex flex-1 items-center justify-center px-8 pb-16">
        <div className="w-full max-w-[520px]">
          <div className="mb-6 flex items-center gap-3">
            <LogoMark size={30} />
            <h1 className="text-[24px] font-semibold tracking-tight">One quick setup step</h1>
          </div>
          <p className="mb-5 text-[14px] leading-relaxed text-muted">
            Adapt runs on your own Claude Code, logged in with your own Claude plan. Here's what it found:
          </p>
          <ClaudeCard status={props.status} onRefresh={props.onRefresh} />
          {!props.status.found && (
            <div className="mt-5">
              <p className="mb-2 text-[13px] text-muted">Install it by pasting this into {win ? "PowerShell" : "Terminal"}, then run <code className="font-mono text-fg">claude</code> once to log in:</p>
              <pre className="selectable overflow-x-auto rounded-lg border border-line bg-[#121214] px-3 py-2.5 font-mono text-[12.5px]">{install}</pre>
            </div>
          )}
          <button onClick={props.onSkip} className="mt-6 text-[12.5px] text-dim underline-offset-2 hover:text-fg hover:underline">Continue anyway</button>
        </div>
      </div>
    </div>
  );
}
