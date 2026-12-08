import { Effect, Option } from "effect";

import { createCollector } from "#lib/telemetry/traces/index.js";
import type { TraceCollector } from "#lib/telemetry/traces/index.js";

import { getActiveDataSource } from "../db/dataSource.js";

/** Creates a collector for the selected connection, if one exists. */
export function getActiveTraceCollector(): Effect.Effect<Option.Option<TraceCollector>> {
  return getActiveDataSource().pipe(Effect.map(Option.map(({ vendor, config }) => createCollector(vendor, config))));
}
