import { Shield, ShieldCheck, ShieldAlert, Sparkles, ListChecks, Cpu } from "lucide-react";
import type { ModelChoice, PermissionLevel, SessionMode } from "../../../shared/types";
import type { Option } from "./Dropdown";

export const permissionOptions: Option<PermissionLevel>[] = [
  { value: "read", label: "Read only", hint: "Claude can look, not touch. No edits, no commands.", icon: <Shield size={14} /> },
  { value: "workspace", label: "Workspace write", hint: "Edits files in this folder. Asks before running commands.", icon: <ShieldCheck size={14} /> },
  { value: "full", label: "Full access", hint: "Runs commands without asking. Still can't write outside this folder or into .git.", icon: <ShieldAlert size={14} /> },
];

export const modeOptions: Option<SessionMode>[] = [
  { value: "standard", label: "Standard mode", hint: "Claude does the work.", icon: <Sparkles size={14} /> },
  { value: "plan", label: "Plan mode", hint: "Claude plans first and waits for your OK.", icon: <ListChecks size={14} /> },
];

export const modelOptions: Option<ModelChoice>[] = [
  { value: "default", label: "Default model", hint: "Whatever your Claude Code uses.", icon: <Cpu size={14} /> },
  { value: "opus", label: "Opus", hint: "Strongest. Uses your limits fastest." },
  { value: "sonnet", label: "Sonnet", hint: "Fast and capable. Good default for coding." },
  { value: "haiku", label: "Haiku", hint: "Quickest and lightest." },
];
