import type { Effect, Option } from "effect";

import type { Trace, TraceListFilters, TraceSummary } from "#lib/domain/types.js";

import { CloudflareCollector } from "./cloudflare/CloudflareCollector.js";
import { TempoCollector } from "./tempo/TempoCollector.js";
import type { TraceSourceError } from "./TraceSourceError.js";

/** Supported trace vendors shown in connection settings. */
export const TRACE_VENDORS = [
  { value: "tempo", label: "Tempo" },
  { value: "cloudflare", label: "Cloudflare" }
] as const;

/** A supported trace source identifier. */
export type TraceVendor = (typeof TRACE_VENDORS)[number]["value"];

/** Connection settings for each trace vendor. */
export type TraceConnection =
  | { vendor: "tempo"; config: { url: string } }
  | { vendor: "cloudflare"; config: { accountId: string } };

/** Reads normalized traces without exposing vendor response types. */
export interface TraceCollector {
  getTrace(traceId: string): Effect.Effect<Option.Option<Trace>, TraceSourceError>;
  getLatestTrace(lookbackSeconds: number): Effect.Effect<Option.Option<Trace>, TraceSourceError>;
  listTraces(filters: TraceListFilters): Effect.Effect<Array<TraceSummary>, TraceSourceError>;
}

/** Selects the collector implementation for the configured vendor. */
export function createCollector({ vendor, config }: TraceConnection): CloudflareCollector | TempoCollector {
  switch (vendor) {
    case "tempo":
      return new TempoCollector(config.url);
    case "cloudflare":
      return new CloudflareCollector(config.accountId);
  }
}

/** Checks whether a connection names a supported vendor. */
export function isTraceVendor(value: string): value is TraceVendor {
  return TRACE_VENDORS.some((v) => v.value === value);
}
