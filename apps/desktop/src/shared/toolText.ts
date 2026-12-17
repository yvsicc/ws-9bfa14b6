/** Plain-words description of a tool call, shared by the window and by the step summaries sent to teammates. */

const s = (v: unknown) => (typeof v === "string" ? v : "");

export function relPath(p: string, cwd: string) {
  if (!p || !cwd) return p;
  // macOS reports /tmp and /var as /private/tmp and /private/var, so try both spellings.
  const bases = [cwd, cwd.startsWith("/private/") ? cwd.slice(8) : "/private" + cwd];
  for (const b of bases) if (p.startsWith(b + "/") || p.startsWith(b + "\\")) return p.slice(b.length + 1);
  return p;
}

export interface ToolText {
  /** Past tense, for finished steps: "Edited a.ts". */
  verb: string;
  target: string;
  /** Present tense, for live status: "Editing a.ts". */
  status: string;
  /** What's being asked, for approval cards: "Edit". */
  ask: string;
}

export function toolText(name: string, input: Record<string, unknown>, cwd: string): ToolText {
  const p = (k: string) => relPath(s(input[k]), cwd);
  switch (name) {
    case "Read": return { verb: "Read", target: p("file_path"), status: `Reading ${p("file_path")}`, ask: "Read" };
    case "Edit": case "MultiEdit": return { verb: "Edited", target: p("file_path"), status: `Editing ${p("file_path")}`, ask: "Edit" };
    case "Write": return { verb: "Wrote", target: p("file_path"), status: `Writing ${p("file_path")}`, ask: "Write" };
    case "NotebookEdit": return { verb: "Edited notebook", target: p("notebook_path"), status: `Editing ${p("notebook_path")}`, ask: "Edit notebook" };
    case "Bash": {
      const t = s(input.description) || s(input.command);
      return { verb: "Ran", target: t, status: `Running ${t}`, ask: "Run" };
    }
    case "Grep": return { verb: "Searched for", target: s(input.pattern), status: `Searching for ${s(input.pattern)}`, ask: "Search for" };
    case "Glob": return { verb: "Found files", target: s(input.pattern), status: "Looking for files", ask: "Look for files" };
    case "WebFetch": return { verb: "Fetched", target: s(input.url), status: `Fetching ${s(input.url)}`, ask: "Open" };
    case "WebSearch": return { verb: "Searched the web for", target: s(input.query), status: "Searching the web", ask: "Search the web for" };
    case "TodoWrite": return { verb: "Updated the to-do list", target: "", status: "Planning", ask: "Update the to-do list" };
    case "Task": case "Agent": return { verb: "Sent a helper agent", target: s(input.description), status: "Working with a helper agent", ask: "Start a helper agent" };
    case "ExitPlanMode": return { verb: "Proposed a plan", target: "", status: "Waiting for plan approval", ask: "Start building" };
    case "mcp__adapt__room_history": return { verb: "Read older messages", target: "", status: "Reading the chat history", ask: "Read older messages" };
    case "mcp__adapt__send_change_request": return { verb: "Sent a change request", target: s(input.title), status: "Sending a change request", ask: "Send a change request" };
    case "mcp__adapt__list_change_requests": return { verb: "Checked change requests", target: "", status: "Checking change requests", ask: "Check change requests" };
    case "mcp__adapt__show_change_request": return { verb: "Opened a change request", target: "", status: "Reading a change request", ask: "Open a change request" };
    case "mcp__adapt__open_pull_request": return { verb: "Opened a pull request", target: s(input.title), status: "Opening a pull request", ask: "Push and open a pull request" };
    default: {
      const v = name.replace(/^mcp__/, "").replace(/__/g, " · ");
      return { verb: v, target: "", status: `Using ${v}`, ask: `Use ${v}` };
    }
  }
}
