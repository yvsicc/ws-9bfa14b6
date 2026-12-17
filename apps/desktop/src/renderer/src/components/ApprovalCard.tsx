import { ShieldQuestion, ClipboardCheck } from "lucide-react";
import type { ApprovalRequest } from "../../../shared/types";
import { api } from "../api";
import { Markdown } from "./Markdown";
import { toolIcon } from "./toolSummary";
import { toolText } from "../../../shared/toolText";

export function ApprovalCard({ req, cwd }: { req: ApprovalRequest; cwd: string }) {
  const answer = (allow: boolean, always = false) => api.answerApproval(req.id, allow, always);

  if (req.type === "plan") {
    const plan = typeof req.input.plan === "string" ? req.input.plan : "";
    return (
      <div className="rounded-2xl border border-accent/40 bg-accent/[0.05]">
        <div className="flex items-center gap-2 border-b border-accent/20 px-4 py-2.5 text-[13px] font-medium text-accent">
          <ClipboardCheck size={15} /> Claude's plan. Start building?
        </div>
        <div className="max-h-[420px] overflow-y-auto px-4 py-3 text-[14px]">{plan ? <Markdown text={plan} /> : <span className="text-muted">Claude is ready to start.</span>}</div>
        <div className="flex gap-2 border-t border-accent/20 px-4 py-2.5">
          <button onClick={() => answer(true)} className="rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-[#06281d] hover:brightness-110">Approve and start</button>
          <button onClick={() => answer(false)} className="rounded-lg border border-line px-3.5 py-1.5 text-[13px] text-fg hover:bg-panel2">Keep planning</button>
        </div>
      </div>
    );
  }

  const info = { ...toolText(req.name, req.input, cwd), icon: toolIcon(req.name) };
  const command = typeof req.input.command === "string" ? req.input.command : null;
  return (
    <div className="rounded-2xl border border-warn/40 bg-warn/[0.05]">
      <div className="flex items-center gap-2 px-4 pt-3 text-[13px] font-medium text-warn">
        <ShieldQuestion size={15} /> {req.reason}
        {req.requestedBy && <span className="ml-auto rounded-md bg-warn/10 px-1.5 py-0.5 text-[11px] font-normal">asked by {req.requestedBy}</span>}
      </div>
      <div className="px-4 py-2.5">
        {command ? (
          <pre className="selectable max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-[#121214] px-3 py-2 font-mono text-[12.5px] text-fg">{command}</pre>
        ) : (
          <div className="flex items-center gap-2 text-[13.5px] text-fg">
            {info.icon} {info.ask} {info.target && <span className="truncate font-mono text-[12.5px] text-muted">{info.target}</span>}
          </div>
        )}
        {command && typeof req.input.description === "string" && <p className="mt-1.5 text-[12.5px] text-muted">{req.input.description}</p>}
      </div>
      <div className="flex flex-wrap gap-2 border-t border-warn/20 px-4 py-2.5">
        <button onClick={() => answer(true)} className="rounded-lg bg-fg px-3.5 py-1.5 text-[13px] font-medium text-bg hover:opacity-90">Allow once</button>
        {!req.requestedBy && <button onClick={() => answer(true, true)} className="rounded-lg border border-line px-3.5 py-1.5 text-[13px] text-fg hover:bg-panel2">
          Allow all {req.name.replace(/^mcp__adapt__/, "")} this session
        </button>}
        <button onClick={() => answer(false)} className="rounded-lg px-3.5 py-1.5 text-[13px] text-danger hover:bg-danger/10">Deny</button>
      </div>
    </div>
  );
}
