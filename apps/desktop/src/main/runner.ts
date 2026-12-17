import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { query, type CanUseTool, type HookCallback, type McpSdkServerConfigWithInstance, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { decide, kindOf, type Decision } from "@adapt/guard";
import type { StepSummary, Verdict } from "@adapt/protocol/types";
import type { ApprovalRequest, EventData, LiveEvent } from "../shared/types";
import { toolText } from "../shared/toolText";
import type { Store } from "./store";
import { childEnv, claudeStatus } from "./claudeEnv";

interface Pending {
  request: ApprovalRequest;
  resolve: (r: { allow: boolean; always: boolean }) => void;
}

interface Running {
  abort: AbortController;
  startedAt: number;
  /** Tool names the person allowed "for this session". Lives only while the app is open. */
  alwaysAllow: Set<string>;
}

export interface TurnEnd {
  ok: boolean;
  stopped: boolean;
  durationMs: number;
  tokens: number;
  error?: string;
}

export interface TurnOptions {
  /** What this machine's own history shows as the message that started the turn. Null shows nothing. */
  display: { text: string; from: string | null } | null;
  /** What Claude actually receives. */
  prompt: string;
  /** A teammate or another Claude started this turn: every write, command or web call needs the person's OK. */
  restricted: boolean;
  requestedBy: string | null;
  systemAppend?: string;
  mcpServers?: Record<string, McpSdkServerConfigWithInstance>;
  hooks?: {
    onStart?(): void;
    onText?(text: string): void;
    onStep?(step: StepSummary): void;
    onStatus?(text: string): void;
    onEnd?(r: TurnEnd): void;
  };
}

const MAX_RESULT_CHARS = 20_000;

/** Our own team tools that only read the room. Always allowed. */
const ROOM_READ_TOOLS = new Set(["mcp__adapt__room_history", "mcp__adapt__list_change_requests", "mcp__adapt__show_change_request"]);
/** Our own team tools that share things with teammates. */
const ROOM_SHARE_TOOLS = new Set(["mcp__adapt__send_change_request", "mcp__adapt__open_pull_request"]);

/** Where Claude Code keeps plan files. Plan mode needs to write there. */
function plansDir() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "plans");
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : c && typeof c === "object" && (c as { type?: string }).type === "image" ? "[image]" : ""))
      .join("\n");
  }
  return content == null ? "" : JSON.stringify(content);
}

export class Runner {
  private running = new Map<string, Running>();
  private pending = new Map<string, Pending>();
  private sessionAllow = new Map<string, Set<string>>();

  constructor(
    private store: Store,
    private emit: (e: LiveEvent) => void,
    private protectedDirs: string[],
  ) {}

  isRunning(id: string) {
    return this.running.has(id);
  }

  runningList() {
    return [...this.running.entries()].map(([id, r]) => ({ id, startedAt: r.startedAt }));
  }

  pendingList() {
    return [...this.pending.values()].map((p) => p.request);
  }

  private add(sessionId: string, data: EventData) {
    this.emit({ type: "event", event: this.store.addEvent(sessionId, data) });
  }

  answer(id: string, allow: boolean, always: boolean) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.resolve({ allow, always });
    this.emit({ type: "approval_done", id, sessionId: p.request.sessionId });
  }

  private ask(request: ApprovalRequest, signal: AbortSignal): Promise<{ allow: boolean; always: boolean }> {
    return new Promise((resolve) => {
      const onAbort = () => this.answer(request.id, false, false);
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(request.id, {
        request,
        resolve: (r) => {
          signal.removeEventListener("abort", onAbort);
          resolve(r);
        },
      });
      this.emit({ type: "approval", request });
    });
  }

  /** Re-read each time so a permission change applies to the very next tool call. */
  private policy(sessionId: string, name: string, input: Record<string, unknown>, opts: TurnOptions): Decision {
    const s = this.store.getSession(sessionId)!;
    if (ROOM_READ_TOOLS.has(name)) return { action: "allow" };
    if (ROOM_SHARE_TOOLS.has(name)) {
      if (s.permission === "full" && !opts.restricted) return { action: "allow" };
      return { action: "ask", reason: name.endsWith("open_pull_request") ? "Push your branch and open a pull request" : "Send your changes to a teammate" };
    }
    const d = decide(
      { name, input },
      { workspace: s.cwd, level: s.permission, denied: this.protectedDirs, extraWritable: s.mode === "plan" ? [plansDir()] : [] },
    );
    if (opts.restricted && d.action === "allow") {
      const kind = kindOf(name);
      if (kind === "write" || kind === "exec" || kind === "net" || kind === "mcp" || kind === "other") {
        const what = kind === "write" ? "Change a file" : kind === "exec" ? "Run a command" : kind === "net" ? "Fetch a web page" : `Use ${name}`;
        return { action: "ask", reason: what };
      }
    }
    return d;
  }

  stop(sessionId: string) {
    this.running.get(sessionId)?.abort.abort();
  }

  /** A normal turn started by the person at this machine. */
  send(sessionId: string, text: string) {
    return this.run(sessionId, { display: { text, from: null }, prompt: text, restricted: false, requestedBy: null });
  }

  async run(sessionId: string, opts: TurnOptions) {
    if (this.running.has(sessionId)) throw new Error("Claude is still working on this session.");
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("Session not found.");
    if (!session.cwd) throw new Error("Pick a folder for this session first.");

    if (opts.display) this.add(sessionId, { kind: "user", text: opts.display.text, from: opts.display.from });

    const status = await claudeStatus();
    if (!status.found || !status.path) {
      this.add(sessionId, { kind: "error", message: status.error ?? "Claude Code wasn't found." });
      opts.hooks?.onEnd?.({ ok: false, stopped: false, durationMs: 0, tokens: 0, error: "Claude Code wasn't found." });
      return;
    }

    const abort = new AbortController();
    const allow = this.sessionAllow.get(sessionId) ?? new Set<string>();
    this.sessionAllow.set(sessionId, allow);
    const run: Running = { abort, startedAt: Date.now(), alwaysAllow: allow };
    this.running.set(sessionId, run);
    this.emit({ type: "status", sessionId, running: true, startedAt: run.startedAt });
    opts.hooks?.onStart?.();

    const tools = new Map<string, { name: string; input: Record<string, unknown> }>();
    const deniedIds = new Set<string>();
    const reported = new Set<string>();
    const step = (id: string, status: StepSummary["status"]) => {
      const t = tools.get(id);
      if (!t || reported.has(id)) return;
      reported.add(id);
      const s = this.store.getSession(sessionId);
      const txt = toolText(t.name, t.input, s?.cwd ?? "");
      opts.hooks?.onStep?.({ id, tool: t.name, verb: txt.verb, target: txt.target.slice(0, 240), status });
    };

    // Hard rules: runs before every tool call, whatever the person's own Claude Code settings allow.
    let planFile: string | null = null;
    const preToolUse: HookCallback = async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
      const fp = typeof toolInput.file_path === "string" ? toolInput.file_path : "";
      if ((input.tool_name === "Write" || input.tool_name === "Edit") && fp.startsWith(plansDir() + path.sep)) planFile = fp;
      const d = this.policy(sessionId, input.tool_name, toolInput, opts);
      if (d.action === "deny") {
        this.add(sessionId, { kind: "permission", toolUseId: input.tool_use_id, name: input.tool_name, input: toolInput, reason: d.reason, decision: "denied", by: "rules" });
        if (input.tool_use_id) deniedIds.add(input.tool_use_id);
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason } };
      }
      if (d.action === "ask" || input.tool_name === "ExitPlanMode") {
        // Force the question through canUseTool, even if a settings file allow-lists the tool.
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: d.action === "ask" ? d.reason : "Approve plan" } };
      }
      return {};
    };

    const canUseTool: CanUseTool = async (name, input, o) => {
      if (name === "ExitPlanMode") {
        let plan = typeof input.plan === "string" ? input.plan : "";
        const file = typeof input.planFilePath === "string" ? input.planFilePath : planFile;
        if (!plan && file) {
          try {
            plan = fs.readFileSync(file, "utf8");
          } catch {
            /* no plan file */
          }
        }
        opts.hooks?.onStatus?.("Waiting for plan approval");
        const r = await this.ask(
          { id: crypto.randomUUID(), sessionId, name, input: { ...input, plan }, reason: "Claude has a plan and wants to start.", type: "plan", requestedBy: opts.requestedBy },
          o.signal,
        );
        this.add(sessionId, { kind: "permission", name, input, reason: "Plan approval", decision: r.allow ? "allowed" : "denied", by: "you" });
        if (r.allow) {
          const s = this.store.updateSession(sessionId, { mode: "standard" });
          this.emit({ type: "session", session: s });
          return { behavior: "allow", updatedInput: input };
        }
        return { behavior: "deny", message: "The user wants changes to the plan before you start. Ask what to change." };
      }
      const d = this.policy(sessionId, name, input, opts);
      if (d.action === "deny") return { behavior: "deny", message: d.reason };
      if (d.action === "allow") return { behavior: "allow", updatedInput: input };
      if (run.alwaysAllow.has(name) && !opts.restricted) {
        this.add(sessionId, { kind: "permission", name, input, reason: d.reason, decision: "allowed", by: "you" });
        return { behavior: "allow", updatedInput: input };
      }
      opts.hooks?.onStatus?.("Waiting for an OK");
      const r = await this.ask({ id: crypto.randomUUID(), sessionId, name, input, reason: d.reason, type: "tool", requestedBy: opts.requestedBy }, o.signal);
      if (r.allow && r.always && !opts.restricted) run.alwaysAllow.add(name);
      this.add(sessionId, { kind: "permission", name, input, reason: d.reason, decision: r.allow ? "allowed" : "denied", by: "you" });
      return r.allow
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: opts.restricted ? "Your person said no. Don't retry it; tell the teammate what they'd need to do instead." : "The user said no to this. Ask them what they'd like instead." };
    };

    let tokens = 0;
    let result: TurnEnd | null = null;
    try {
      const q = query({
        prompt: opts.prompt,
        options: {
          cwd: session.cwd,
          model: session.model === "default" ? undefined : session.model,
          permissionMode: session.mode === "plan" ? "plan" : "default",
          resume: session.claudeSessionId ?? undefined,
          pathToClaudeCodeExecutable: status.path,
          includePartialMessages: true,
          abortController: abort,
          canUseTool,
          hooks: { PreToolUse: [{ hooks: [preToolUse], onFailure: "block" }] },
          disallowedTools: ["AskUserQuestion"],
          settingSources: ["user", "project", "local"],
          env: await childEnv(),
          ...(opts.systemAppend ? { systemPrompt: { type: "preset" as const, preset: "claude_code" as const, append: opts.systemAppend } } : {}),
          ...(opts.mcpServers ? { mcpServers: opts.mcpServers } : {}),
        },
      });

      for await (const msg of q as AsyncIterable<SDKMessage>) {
        const r = this.handle(sessionId, msg, opts, tools, deniedIds, step);
        if (r) {
          tokens = r.tokens;
          result = r;
        }
      }
    } catch (e) {
      if (abort.signal.aborted) {
        this.add(sessionId, { kind: "system", text: "Stopped." });
        result = { ok: false, stopped: true, durationMs: Date.now() - run.startedAt, tokens };
      } else {
        const message = (e as Error).message || String(e);
        this.add(sessionId, { kind: "error", message });
        result = { ok: false, stopped: false, durationMs: Date.now() - run.startedAt, tokens, error: message };
      }
    } finally {
      for (const p of [...this.pending.values()]) if (p.request.sessionId === sessionId) this.answer(p.request.id, false, false);
      for (const id of tools.keys()) step(id, deniedIds.has(id) ? "denied" : "error");
      this.running.delete(sessionId);
      this.emit({ type: "status", sessionId, running: false });
      opts.hooks?.onEnd?.(result ?? { ok: true, stopped: false, durationMs: Date.now() - run.startedAt, tokens });
    }
  }

  private handle(
    sessionId: string,
    msg: SDKMessage,
    opts: TurnOptions,
    tools: Map<string, { name: string; input: Record<string, unknown> }>,
    deniedIds: Set<string>,
    step: (id: string, status: StepSummary["status"]) => void,
  ): TurnEnd | null {
    switch (msg.type) {
      case "system": {
        if (msg.subtype === "init") {
          const s = this.store.getSession(sessionId)!;
          if (s.claudeSessionId !== msg.session_id) {
            const updated = this.store.updateSession(sessionId, { claudeSessionId: msg.session_id });
            this.emit({ type: "session", session: updated });
          }
        }
        return null;
      }
      case "stream_event": {
        if (msg.parent_tool_use_id) return null;
        const ev = msg.event as { type: string; delta?: { type: string; text?: string } };
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) this.emit({ type: "delta", sessionId, text: ev.delta.text });
        return null;
      }
      case "assistant": {
        const parent = msg.parent_tool_use_id;
        for (const block of msg.message.content as unknown as Array<Record<string, unknown>>) {
          if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
            this.add(sessionId, { kind: "assistant", text: block.text, parent });
            if (!parent) opts.hooks?.onText?.(block.text);
          } else if (block.type === "tool_use") {
            const input = (block.input ?? {}) as Record<string, unknown>;
            this.add(sessionId, { kind: "tool_use", id: String(block.id), name: String(block.name), input, parent });
            if (!parent) {
              tools.set(String(block.id), { name: String(block.name), input });
              const s = this.store.getSession(sessionId);
              opts.hooks?.onStatus?.(toolText(String(block.name), input, s?.cwd ?? "").status);
            }
          }
        }
        if (msg.error) this.add(sessionId, { kind: "error", message: `Claude error: ${msg.error}` });
        return null;
      }
      case "user": {
        const content = (msg.message as { content?: unknown }).content;
        if (!Array.isArray(content)) return null;
        for (const block of content as Array<Record<string, unknown>>) {
          if (block.type === "tool_result") {
            let text = resultText(block.content);
            if (text.length > MAX_RESULT_CHARS) text = text.slice(0, MAX_RESULT_CHARS) + "\n… (cut)";
            const id = String(block.tool_use_id);
            this.add(sessionId, { kind: "tool_result", toolUseId: id, content: text, isError: !!block.is_error, parent: msg.parent_tool_use_id });
            if (!msg.parent_tool_use_id) step(id, deniedIds.has(id) ? "denied" : block.is_error ? "error" : "ok");
          }
        }
        opts.hooks?.onStatus?.("Thinking");
        return null;
      }
      case "result": {
        const u = msg.usage as unknown as Record<string, number>;
        const inputTokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        const data: EventData = {
          kind: "result",
          ok: !msg.is_error && msg.subtype === "success",
          durationMs: msg.duration_ms,
          numTurns: msg.num_turns,
          inputTokens,
          outputTokens: u.output_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
          costUsd: msg.total_cost_usd ?? 0,
          error: msg.subtype !== "success" ? msg.subtype : msg.is_error ? (msg as { result?: string }).result : undefined,
        };
        this.add(sessionId, data);
        return {
          ok: data.ok,
          stopped: false,
          durationMs: data.durationMs,
          tokens: inputTokens + data.outputTokens + data.cacheReadTokens,
          error: data.error,
        };
      }
      case "rate_limit_event": {
        const i = msg.rate_limit_info;
        this.emit({ type: "rate_limit", limit: { type: i.rateLimitType ?? "unknown", utilization: i.utilization, resetsAt: i.resetsAt, status: i.status } });
        return null;
      }
      default:
        return null;
    }
  }

  /**
   * A separate, read-only Claude run that reviews a teammate's change request and answers with a verdict.
   * It can only read files in the session's folder. It never edits, runs commands or uses the web.
   */
  async review(sessionId: string, prompt: string, signal?: AbortSignal): Promise<{ verdict: Verdict; reasons: string[] }> {
    const session = this.store.getSession(sessionId);
    if (!session?.cwd) throw new Error("Pick a folder for this session first.");
    const status = await claudeStatus();
    if (!status.found || !status.path) throw new Error(status.error ?? "Claude Code wasn't found.");
    const readOnly = (name: string, input: Record<string, unknown>): Decision => {
      // The tool Claude Code uses to hand back the verdict.
      if (name === "StructuredOutput") return { action: "allow" };
      if (kindOf(name) !== "read") return { action: "deny", reason: "Reviews are read-only." };
      const d = decide({ name, input }, { workspace: session.cwd, level: "read", denied: this.protectedDirs });
      return d.action === "allow" ? d : { action: "deny", reason: "Reviews can only read files in this folder." };
    };
    const abort = new AbortController();
    signal?.addEventListener("abort", () => abort.abort(), { once: true });
    const timer = setTimeout(() => abort.abort(), 5 * 60_000);
    try {
      const q = query({
        prompt,
        options: {
          cwd: session.cwd,
          model: session.model === "default" ? undefined : session.model,
          permissionMode: "default",
          pathToClaudeCodeExecutable: status.path,
          abortController: abort,
          maxTurns: 12,
          settingSources: [],
          disallowedTools: ["AskUserQuestion", "Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Task", "Agent"],
          canUseTool: async (name, input) => {
            const d = readOnly(name, input);
            return d.action === "allow" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: d.action === "deny" ? d.reason : "Not allowed." };
          },
          hooks: {
            PreToolUse: [
              {
                onFailure: "block",
                hooks: [
                  async (input) => {
                    if (input.hook_event_name !== "PreToolUse") return {};
                    const d = readOnly(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>);
                    return d.action === "allow" ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.action === "deny" ? d.reason : "" } };
                  },
                ],
              },
            ],
          },
          outputFormat: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: {
                verdict: { type: "string", enum: ["safe", "needs_look", "unsafe"] },
                reasons: { type: "array", items: { type: "string" }, maxItems: 6 },
              },
              required: ["verdict", "reasons"],
              additionalProperties: false,
            },
          },
          env: await childEnv(),
        },
      });
      let out: { verdict: Verdict; reasons: string[] } | null = null;
      let lastText = "";
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        if (msg.type === "assistant") {
          for (const b of msg.message.content as unknown as Array<Record<string, unknown>>) if (b.type === "text" && typeof b.text === "string") lastText = b.text;
        }
        if (msg.type === "result" && msg.subtype === "success") {
          const so = (msg as { structured_output?: unknown }).structured_output as { verdict?: string; reasons?: unknown } | undefined;
          if (so && (so.verdict === "safe" || so.verdict === "needs_look" || so.verdict === "unsafe")) {
            out = { verdict: so.verdict, reasons: Array.isArray(so.reasons) ? so.reasons.map(String).slice(0, 6) : [] };
          }
        }
      }
      if (!out) {
        const v = /\bunsafe\b/i.test(lastText) ? "unsafe" : /\bsafe\b/i.test(lastText) && !/needs[_ ]look/i.test(lastText) ? "safe" : "needs_look";
        out = { verdict: v, reasons: lastText ? [lastText.slice(0, 400)] : ["The review didn't give a clear answer."] };
      }
      return out;
    } finally {
      clearTimeout(timer);
    }
  }
}
