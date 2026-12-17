/**
 * Mentions in team sessions:
 *   @alex          the person
 *   @alex-claude   Alex's Claude
 *   @claudes       every Claude in the session
 *   @team          every person
 */
export interface Mentionable {
  login: string;
}

export function claudeHandle(login: string) {
  return `${login.toLowerCase()}-claude`;
}

const MENTION = /(^|[^\w@./-])@([a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?)(?![\w-])/gi;

/** Returns the lower-cased handles mentioned in `text`, skipping code blocks and inline code. */
export function parseMentions(text: string): string[] {
  const clean = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  const out = new Set<string>();
  for (const m of clean.matchAll(MENTION)) out.add(m[2].toLowerCase());
  return [...out];
}

export function mentionsClaudeOf(mentions: string[], login: string) {
  const l = login.toLowerCase();
  return mentions.includes(claudeHandle(l)) || mentions.includes("claudes");
}

export function mentionsPerson(mentions: string[], login: string) {
  const l = login.toLowerCase();
  return mentions.includes(l) || mentions.includes("team");
}
