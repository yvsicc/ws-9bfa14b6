import path from "node:path";
import { checkWritePath, isInside } from "./pathJail";

export type PermissionLevel = "read" | "workspace" | "full";
export type ToolKind = "read" | "write" | "exec" | "net" | "mcp" | "safe" | "other";
export type Decision =
  | { action: "allow" }
  | { action: "ask"; reason: string }
  | { action: "deny"; reason: string };

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface PolicyContext {
  workspace: string;
  level: PermissionLevel;
  /** Folders nothing may ever write to (app config etc.). */
  denied?: string[];
  /** Extra folders Claude may write to outside the workspace, e.g. Claude Code's own plan files in plan mode. */
  extraWritable?: string[];
}

const WRITE_TOOLS: Record<string, string> = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};
const READ_TOOLS: Record<string, string> = {
  Read: "file_path",
  Glob: "path",
  Grep: "path",
  LS: "path",
};
const EXEC_TOOLS = new Set(["Bash", "BashOutput", "KillShell", "KillBash", "PowerShell"]);
const NET_TOOLS = new Set(["WebFetch"]);
/** Tools that only touch Claude's own state, never your files. */
const SAFE_TOOLS = new Set([
  "TodoWrite", "Task", "Agent", "WebSearch", "ExitPlanMode", "EnterPlanMode",
  "AskUserQuestion", "ListMcpResources", "ReadMcpResource", "Skill", "ToolSearch", "StructuredOutput",
]);

export function kindOf(name: string): ToolKind {
  if (name in WRITE_TOOLS) return "write";
  if (name in READ_TOOLS) return "read";
  if (EXEC_TOOLS.has(name)) return "exec";
  if (NET_TOOLS.has(name)) return "net";
  if (name.startsWith("mcp__")) return "mcp";
  if (SAFE_TOOLS.has(name)) return "safe";
  return "other";
}

export function pathOf(call: ToolCall): string | undefined {
  const key = WRITE_TOOLS[call.name] ?? READ_TOOLS[call.name];
  const v = key ? call.input[key] : undefined;
  return typeof v === "string" && v.length ? v : undefined;
}

/**
 * The single source of truth for what Claude may do. Pure function, so it is tested on its own.
 * Hard rules (deny) hold at every level; "full" only removes the questions.
 */
export function decide(call: ToolCall, ctx: PolicyContext): Decision {
  const kind = kindOf(call.name);
  const p = pathOf(call);

  switch (kind) {
    case "write": {
      for (const dir of ctx.extraWritable ?? []) {
        // Relative paths mean the workspace, so resolve them there before checking.
        if (p && checkWritePath(dir, path.resolve(ctx.workspace, p), ctx.denied).ok) return { action: "allow" };
      }
      if (ctx.level === "read") return { action: "deny", reason: "Read only mode: Claude can't change files. Switch to Workspace write to allow edits." };
      const jail = checkWritePath(ctx.workspace, p ?? "", ctx.denied);
      if (!jail.ok) return { action: "deny", reason: jail.reason };
      return { action: "allow" };
    }
    case "read": {
      if (!p || isInside(ctx.workspace, p)) return { action: "allow" };
      if (ctx.level === "full") return { action: "allow" };
      return { action: "ask", reason: `Read outside the workspace: ${path.resolve(ctx.workspace, p)}` };
    }
    case "exec": {
      if (ctx.level === "read") return { action: "deny", reason: "Read only mode: Claude can't run commands." };
      if (ctx.level === "full") return { action: "allow" };
      return { action: "ask", reason: "Run a command" };
    }
    case "net":
      return ctx.level === "full" ? { action: "allow" } : { action: "ask", reason: "Fetch a web page" };
    case "mcp":
      return ctx.level === "full" ? { action: "allow" } : { action: "ask", reason: `Use tool ${call.name}` };
    case "safe":
      return { action: "allow" };
    default:
      return ctx.level === "full" ? { action: "allow" } : { action: "ask", reason: `Use tool ${call.name}` };
  }
}
