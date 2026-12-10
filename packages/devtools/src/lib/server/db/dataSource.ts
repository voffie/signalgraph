import { Effect, Option, Schema } from "effect";

import { settingsDatabase } from "#lib/server/db/index.js";
import type { TraceConnection } from "#lib/telemetry/traces/index.js";

/** A saved trace connection and whether it is selected. */
export type DataSourceProfile = TraceConnection & {
  id: number;
  name: string;
  isActive: boolean;
};

const TraceVendorSchema = Schema.Literals(["tempo", "cloudflare"]);
const TempoConfig = Schema.Struct({ url: Schema.String });
const CloudflareConfig = Schema.Struct({ accountId: Schema.String });

const DataSourceRowSchema = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  vendor: TraceVendorSchema,
  config: Schema.String,
  is_active: Schema.Literals([0, 1])
});

const decodeRow = Schema.decodeUnknownSync(DataSourceRowSchema);
const decodeTempoConfig = Schema.decodeSync(Schema.fromJsonString(TempoConfig));
const decodeCloudflareConfig = Schema.decodeSync(Schema.fromJsonString(CloudflareConfig));

function rowToProfile(row: typeof DataSourceRowSchema.Type): DataSourceProfile {
  const profile = { id: row.id, name: row.name, isActive: row.is_active === 1 };

  switch (row.vendor) {
    case "tempo":
      return { ...profile, vendor: row.vendor, config: decodeTempoConfig(row.config) };
    case "cloudflare":
      return { ...profile, vendor: row.vendor, config: decodeCloudflareConfig(row.config) };
  }
}

/** Lists saved connections in name order. */
export function listDataSources(): Effect.Effect<Array<DataSourceProfile>> {
  return settingsDatabase
    .readAll("SELECT id, name, vendor, config, is_active FROM data_source ORDER BY name")
    .pipe(Effect.map((rows) => rows.map((row) => rowToProfile(decodeRow(row)))));
}

/** Looks up a saved connection by its unique name. */
export function getDataSourceByName(name: string): Effect.Effect<Option.Option<DataSourceProfile>> {
  return settingsDatabase
    .readOne("SELECT id, name, vendor, config, is_active FROM data_source WHERE name = ?", name)
    .pipe(Effect.map(Option.map((value) => rowToProfile(decodeRow(value)))));
}

/** Looks up the currently selected connection, if one exists. */
export function getActiveDataSource(): Effect.Effect<Option.Option<DataSourceProfile>> {
  return settingsDatabase
    .readOne("SELECT id, name, vendor, config, is_active FROM data_source WHERE is_active = 1")
    .pipe(Effect.map(Option.map((value) => rowToProfile(decodeRow(value)))));
}

/** Saves a connection and selects it if no connection is active. */
export function createDataSource(profile: TraceConnection & { name: string }): Effect.Effect<void> {
  return settingsDatabase
    .execute(
      `INSERT INTO data_source (name, vendor, config, is_active)
     VALUES (?, ?, ?, NOT EXISTS (SELECT 1 FROM data_source WHERE is_active = 1))`,
      profile.name,
      profile.vendor,
      JSON.stringify(profile.config)
    )
    .pipe(Effect.asVoid);
}

/** Updates a connection by its existing name, preserving the active selection. */
export function updateDataSource(
  currentName: string,
  updates: TraceConnection & { name: string }
): Effect.Effect<void> {
  return settingsDatabase
    .execute(
      "UPDATE data_source SET name = ?, vendor = ?, config = ? WHERE name = ?",
      updates.name,
      updates.vendor,
      JSON.stringify(updates.config),
      currentName
    )
    .pipe(Effect.asVoid);
}

/** Removes the named connection, clearing the selection if it was active. */
export function deleteDataSource(name: string): Effect.Effect<void> {
  return settingsDatabase.execute("DELETE FROM data_source WHERE name = ?", name).pipe(Effect.asVoid);
}

/** Selects a connection atomically. Returns false and preserves the selection if the name is unknown. */
export function setActiveDataSource(name: string): Effect.Effect<boolean> {
  return settingsDatabase
    .execute(
      `UPDATE data_source
     SET is_active = CASE WHEN name = ? THEN 1 ELSE 0 END
     WHERE (is_active = 1 OR name = ?)
       AND EXISTS (SELECT 1 FROM data_source WHERE name = ?)`,
      name,
      name,
      name
    )
    .pipe(Effect.map((changes) => changes > 0));
}
