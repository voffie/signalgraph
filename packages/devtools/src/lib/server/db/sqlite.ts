import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DATABASE_PATH } from "$app/env/private";
import { Effect, Option } from "effect";

import initialSchema from "../../../../migrations/0001_settings.sql?raw";
import type { SettingsDatabase } from "./index.js";

let instance: DatabaseSync | undefined;

function getDb(): DatabaseSync {
  if (instance) {
    return instance;
  }

  if (!DATABASE_PATH) {
    throw new Error("DATABASE_PATH must be set");
  }

  mkdirSync(dirname(DATABASE_PATH), { recursive: true });

  const db = new DatabaseSync(DATABASE_PATH);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL");

  db.exec(initialSchema);

  instance = db;

  return db;
}

/** Uses the locally configured SQLite file for Devtools settings. */
export const settingsDatabase: SettingsDatabase = {
  initialize() {
    getDb();
  },
  readOne(sql, ...params) {
    return Effect.sync(() =>
      Option.fromUndefinedOr(
        getDb()
          .prepare(sql)
          .get(...params)
      )
    );
  },
  readAll(sql, ...params) {
    return Effect.sync(() =>
      getDb()
        .prepare(sql)
        .all(...params)
    );
  },
  execute(sql, ...params) {
    return Effect.sync(
      () =>
        getDb()
          .prepare(sql)
          .run(...params).changes
    );
  }
};
