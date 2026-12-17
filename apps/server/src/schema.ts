/** D1 tables: who's who, which teams exist, who's in them, and the sealed team keys. No messages live here. */
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     login TEXT NOT NULL,
     name TEXT,
     avatar_url TEXT,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS devices (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     public_key TEXT NOT NULL,
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id)`,
  `CREATE TABLE IF NOT EXISTS tokens (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     device_id TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_used INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS teams (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     owner_id TEXT NOT NULL,
     key_version INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS members (
     team_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     role TEXT NOT NULL,
     joined_at INTEGER NOT NULL,
     PRIMARY KEY (team_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS members_user ON members(user_id)`,
  `CREATE TABLE IF NOT EXISTS team_keys (
     team_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     device_id TEXT NOT NULL,
     sealed TEXT NOT NULL,
     sealed_by TEXT NOT NULL,
     PRIMARY KEY (team_id, version, device_id)
   )`,
  `CREATE TABLE IF NOT EXISTS invites (
     code TEXT PRIMARY KEY,
     team_id TEXT NOT NULL,
     created_by TEXT NOT NULL,
     locked_login TEXT,
     wrapped_key TEXT,
     key_version INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_by TEXT,
     used_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS invites_team ON invites(team_id)`,
  `CREATE TABLE IF NOT EXISTS ws_tickets (
     ticket_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     device_id TEXT NOT NULL,
     team_id TEXT NOT NULL,
     expires_at INTEGER NOT NULL
   )`,
];
