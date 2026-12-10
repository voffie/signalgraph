import { Array, Effect, Option, Schema } from "effect";

import { getGraphLookbackSeconds } from "#lib/server/db/appSettings.js";
import { listDataSources } from "#lib/server/db/dataSource.js";
import { createCollector } from "#lib/telemetry/traces/index.js";

import type { PageServerLoad } from "./$types";

const decodeStartTime = Schema.decodeUnknownOption(
  Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
);

/** Loads the requested trace or the most recent trace from the active connection. */
export const load: PageServerLoad = ({ url }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const dataSources = yield* listDataSources();
      const hasAnyDataSource = dataSources.length > 0;
      const activeDataSource = Array.findFirst(dataSources, (source) => source.isActive);
      const hasActiveDataSource = Option.isSome(activeDataSource);
      const graphLookbackSeconds = yield* getGraphLookbackSeconds();

      if (Option.isNone(activeDataSource)) {
        return {
          trace: null,
          error: null,
          hasAnyDataSource,
          hasActiveDataSource,
          dataSources,
          graphLookbackSeconds
        };
      }

      const connection = activeDataSource.value;
      const collector = createCollector(connection);
      const traceId = url.searchParams.get("trace");
      const messageId = url.searchParams.get("message");
      const startTime = decodeStartTime(url.searchParams.get("start"));

      const readTrace =
        messageId && "getMessageTrace" in collector
          ? collector.getMessageTrace(messageId, startTime)
          : traceId
            ? collector.getTrace(traceId)
            : collector.getLatestTrace(graphLookbackSeconds);

      const result = yield* readTrace.pipe(
        Effect.map((trace) => ({ trace: Option.getOrNull(trace), error: null })),
        Effect.catchTag("TraceSourceError", (error) => Effect.succeed({ trace: null, error: error.message }))
      );

      return { ...result, hasAnyDataSource, hasActiveDataSource, dataSources, graphLookbackSeconds };
    })
  );
