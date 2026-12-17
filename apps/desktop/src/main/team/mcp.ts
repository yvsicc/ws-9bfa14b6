import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export interface RoomToolHandlers {
  history(o: { beforeSeq?: number; limit: number; query?: string }): string;
  listChangeRequests(o: { all: boolean }): string;
  showChangeRequest(crId: string): string;
  /** Left out when a teammate or another Claude started the turn, so nobody can make your Claude send your code. */
  sendChangeRequest?(o: { title: string; summary: string; to?: string; files?: string[] }): Promise<string>;
  openPullRequest?(o: { title: string; body: string }): Promise<string>;
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });

async function safe(fn: () => Promise<string> | string) {
  try {
    return text(await fn());
  } catch (e) {
    return text((e as Error).message || String(e), true);
  }
}

/** The tools a Claude gets inside a team session. They run in this app, never on a teammate's machine. */
export function roomTools(h: RoomToolHandlers) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: SdkMcpToolDefinition<any>[] = [
    tool(
      "room_history",
      "Read older messages from this team session (people, their Claudes, change requests). Newest last.",
      {
        before_seq: z.number().int().positive().optional().describe("Only messages before this sequence number."),
        limit: z.number().int().min(1).max(80).optional().describe("How many messages, default 30."),
        query: z.string().max(200).optional().describe("Only messages containing this text."),
      },
      async (a) => safe(() => h.history({ beforeSeq: a.before_seq, limit: a.limit ?? 30, query: a.query })),
      { annotations: { readOnlyHint: true } },
    ),
    tool(
      "list_change_requests",
      "List change requests in this session: who sent them, to whom, and their status.",
      { all: z.boolean().optional().describe("Include finished ones too.") },
      async (a) => safe(() => h.listChangeRequests({ all: !!a.all })),
      { annotations: { readOnlyHint: true } },
    ),
    tool(
      "show_change_request",
      "Show one change request in full, including its patch.",
      { id: z.string().min(4).max(64) },
      async (a) => safe(() => h.showChangeRequest(a.id)),
      { annotations: { readOnlyHint: true } },
    ),
  ];
  if (h.sendChangeRequest) {
    const send = h.sendChangeRequest;
    tools.push(
      tool(
        "send_change_request",
        "Send code changes you already made in this folder (compared with the last commit) to a teammate, as a git patch their Claude reviews before applying it on their computer. Only for code changes: never use it to send a message or answer a question, because your reply text is posted to the chat automatically. The folder must be a git repository. Your person may be asked to approve first.",
        {
          title: z.string().min(3).max(120).describe("Short title, like a commit message."),
          summary: z.string().min(3).max(4000).describe("What changed and why, for the reviewer."),
          to: z.string().max(60).optional().describe("Teammate's name (without @). Leave out to send to everyone in the session."),
          files: z.array(z.string().max(400)).max(200).optional().describe("Only these files. Leave out to include every change."),
        },
        async (a) => safe(() => send(a)),
      ),
    );
  }
  if (h.openPullRequest) {
    const open = h.openPullRequest;
    tools.push(
      tool(
        "open_pull_request",
        "Commit everything on this session's branch, push it, and open a pull request. Only for sharing finished code, never for messages. Your person may be asked to approve first.",
        { title: z.string().min(3).max(120), body: z.string().max(6000) },
        async (a) => safe(() => open(a)),
      ),
    );
  }
  return createSdkMcpServer({
    name: "adapt",
    version: "1.0.0",
    instructions: "Tools for this Adapt team session. They read the shared chat and send reviewed change requests to teammates.",
    tools,
    alwaysLoad: true,
  });
}
