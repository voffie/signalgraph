import type { Effect, Option } from "effect";

export { settingsDatabase } from "#settings-database";

/** Runs the settings store's SQL on the driver selected by the build. */
export interface SettingsDatabase {
  initialize(): void;
  readOne(sql: string, ...params: Array<string>): Effect.Effect<Option.Option<unknown>>;
  readAll(sql: string, ...params: Array<string>): Effect.Effect<ReadonlyArray<unknown>>;
  execute(sql: string, ...params: Array<string>): Effect.Effect<number | bigint>;
}
