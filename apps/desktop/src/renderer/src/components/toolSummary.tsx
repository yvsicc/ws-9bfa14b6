import { FileText, FilePen, FilePlus, Terminal, Search, Globe, ListTodo, Bot, Wrench, FolderSearch, ClipboardCheck, GitPullRequest, Send, History } from "lucide-react";
import type { ReactNode } from "react";
import { toolText } from "../../../shared/toolText";

const ICONS: Record<string, ReactNode> = {
  Read: <FileText size={14} />,
  Edit: <FilePen size={14} />,
  MultiEdit: <FilePen size={14} />,
  NotebookEdit: <FilePen size={14} />,
  Write: <FilePlus size={14} />,
  Bash: <Terminal size={14} />,
  Grep: <Search size={14} />,
  Glob: <FolderSearch size={14} />,
  WebFetch: <Globe size={14} />,
  WebSearch: <Globe size={14} />,
  TodoWrite: <ListTodo size={14} />,
  Task: <Bot size={14} />,
  Agent: <Bot size={14} />,
  ExitPlanMode: <ClipboardCheck size={14} />,
  mcp__adapt__room_history: <History size={14} />,
  mcp__adapt__send_change_request: <Send size={14} />,
  mcp__adapt__open_pull_request: <GitPullRequest size={14} />,
};

export function toolIcon(name: string): ReactNode {
  return ICONS[name] ?? <Wrench size={14} />;
}

export function toolInfo(name: string, input: Record<string, unknown>, cwd: string): { icon: ReactNode; verb: string; target: string } {
  const t = toolText(name, input, cwd);
  return { icon: toolIcon(name), verb: t.verb, target: t.target };
}
