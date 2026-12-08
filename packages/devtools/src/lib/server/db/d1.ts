import { env } from "cloudflare:workers";
import { Effect, Option } from "effect";

import type { SettingsDatabase } from "./index.js";

/** Uses the Worker's D1 binding for Devtools settings. */
export const settingsDatabase: SettingsDatabase = {
  initialize() {
    // The deployment applies D1 migrations before the Worker serves requests.
  },
  readOne(sql, ...params) {
    return Effect.promise(() =>
      env.DEVTOOLS_DB.prepare(sql)
        .bind(...params)
        .first()
    ).pipe(Effect.map(Option.fromNullOr));
  },
  readAll(sql, ...params) {
    return Effect.promise(() =>
      env.DEVTOOLS_DB.prepare(sql)
        .bind(...params)
        .all()
    ).pipe(Effect.map((result) => result.results));
  },
  execute(sql, ...params) {
    return Effect.promise(() =>
      env.DEVTOOLS_DB.prepare(sql)
        .bind(...params)
        .run()
    ).pipe(Effect.map((result) => result.meta.changes));
  }
};
