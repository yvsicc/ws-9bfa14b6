import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkWritePath, decide, isInside } from "../src";

let ws: string;
let outside: string;
beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adapt-guard-"));
  ws = path.join(root, "project");
  outside = path.join(root, "secret");
  fs.mkdirSync(path.join(ws, "src"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".git", "hooks"), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "id_rsa"), "x");
  fs.symlinkSync(outside, path.join(ws, "escape")); // symlink pointing out of the workspace
});
afterAll(() => fs.rmSync(path.dirname(ws), { recursive: true, force: true }));

describe("path jail", () => {
  it("allows files inside the workspace, new or existing", () => {
    expect(checkWritePath(ws, "src/app.ts").ok).toBe(true);
    expect(checkWritePath(ws, path.join(ws, "new/dir/file.txt")).ok).toBe(true);
  });
  it("blocks ../ escapes", () => {
    expect(checkWritePath(ws, "../../.ssh/authorized_keys").ok).toBe(false);
    expect(checkWritePath(ws, "src/../../secret/id_rsa").ok).toBe(false);
  });
  it("blocks absolute paths elsewhere", () => {
    expect(checkWritePath(ws, path.join(os.homedir(), ".zshrc")).ok).toBe(false);
  });
  it("blocks symlink escapes", () => {
    expect(checkWritePath(ws, "escape/id_rsa").ok).toBe(false);
    expect(checkWritePath(ws, "escape/new-file").ok).toBe(false);
    expect(isInside(ws, "escape/id_rsa")).toBe(false);
  });
  it("blocks .git, any case", () => {
    expect(checkWritePath(ws, ".git/hooks/pre-commit").ok).toBe(false);
    expect(checkWritePath(ws, ".GIT/config").ok).toBe(false);
  });
  it("blocks denied folders inside the workspace", () => {
    expect(checkWritePath(ws, "src/x.ts", [path.join(ws, "src")]).ok).toBe(false);
  });
  it("blocks a sibling folder that shares a name prefix", () => {
    expect(checkWritePath(ws, ws + "-evil/x").ok).toBe(false);
  });
});

describe("policy", () => {
  const ctx = (level: "read" | "workspace" | "full") => ({ workspace: ws, level });
  it("read only never writes or runs", () => {
    expect(decide({ name: "Write", input: { file_path: "a.txt" } }, ctx("read")).action).toBe("deny");
    expect(decide({ name: "Bash", input: { command: "ls" } }, ctx("read")).action).toBe("deny");
    expect(decide({ name: "Read", input: { file_path: "a.txt" } }, ctx("read")).action).toBe("allow");
  });
  it("workspace write edits inside, asks for commands", () => {
    expect(decide({ name: "Edit", input: { file_path: "src/a.ts" } }, ctx("workspace")).action).toBe("allow");
    expect(decide({ name: "Bash", input: { command: "rm -rf /" } }, ctx("workspace")).action).toBe("ask");
    expect(decide({ name: "Read", input: { file_path: "../secret/id_rsa" } }, ctx("workspace")).action).toBe("ask");
  });
  it("full access still can't write outside the workspace or into .git", () => {
    expect(decide({ name: "Write", input: { file_path: "../secret/x" } }, ctx("full")).action).toBe("deny");
    expect(decide({ name: "Write", input: { file_path: ".git/hooks/post-checkout" } }, ctx("full")).action).toBe("deny");
    expect(decide({ name: "Bash", input: { command: "ls" } }, ctx("full")).action).toBe("allow");
  });
  it("extra writable folders allow writes there and nowhere else", () => {
    const plans = path.join(path.dirname(ws), "plans");
    const c = { workspace: ws, level: "read" as const, extraWritable: [plans] };
    expect(decide({ name: "Write", input: { file_path: path.join(plans, "p.md") } }, c).action).toBe("allow");
    expect(decide({ name: "Write", input: { file_path: path.join(plans, "../secret/x") } }, c).action).toBe("deny");
    expect(decide({ name: "Write", input: { file_path: "src/a.ts" } }, c).action).toBe("deny");
  });
  it("unknown and MCP tools ask unless full", () => {
    expect(decide({ name: "mcp__x__y", input: {} }, ctx("workspace")).action).toBe("ask");
    expect(decide({ name: "SomethingNew", input: {} }, ctx("workspace")).action).toBe("ask");
    expect(decide({ name: "TodoWrite", input: {} }, ctx("read")).action).toBe("allow");
  });
});
