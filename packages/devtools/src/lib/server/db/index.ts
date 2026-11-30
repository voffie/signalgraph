import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DATABASE_PATH } from "$app/env/private";

let instance: DatabaseSync | undefined;

/** Opens the configured SQLite database on first use and initializes its tables. */
export function getDb(): DatabaseSync {
  if (instance) {
    return instance;
  }

  mkdirSync(dirname(DATABASE_PATH), { recursive: true });

  const db = new DatabaseSync(DATABASE_PATH);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL");

  db.exec(`CREATE TABLE IF NOT EXISTS data_source (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    vendor TEXT NOT NULL,
    config TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0
  )`);

  db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`);

  instance = db;

  return db;
}
