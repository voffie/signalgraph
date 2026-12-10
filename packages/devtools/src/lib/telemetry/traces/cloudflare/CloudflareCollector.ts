import { Array, Clock, Config, Effect, Match, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type { Trace, TraceListFilters, TraceSummary } from "#lib/domain/types.js";

import type { TraceCollector } from "../index.js";
import { TraceSourceError } from "../TraceSourceError.js";
import { parseCloudflareAccountId } from "./accountId.js";
import { normalizeSpan } from "./normalize.js";
import { QueryFailure, QueryResponse } from "./types.js";
import type { CloudflareSpanEvent } from "./types.js";

type Timeframe = { from: number; to: number };

type Filter = {
  key: string;
  type: "string";
} & ({ operation: "="; value: string } | { operation: "exists" });

// Cloudflare accepts at most seven days per query. Opening a trace by ID has no narrower time range.
const maxQueryWindowMs = 7 * 24 * 60 * 60 * 1000;
const pageSize = 1000;

const issues = "https://github.com/voffie/signalgraph/issues";
const readQueryResponse = HttpClientResponse.schemaBodyJson(QueryResponse);
const readQueryFailure = HttpClientResponse.schemaBodyJson(QueryFailure);

const hasMessageId: Filter = { key: "signalgraph.message.id", type: "string", operation: "exists" };

function summarizeMessages(spans: ReadonlyArray<CloudflareSpanEvent>) {
  const messages = new Map<string, { anchor: CloudflareSpanEvent["$metadata"]; start: number; end: number }>();

  for (const { $metadata: span, source } of spans) {
    if (Option.isNone(source.signalgraph)) {
      continue;
    }

    const { id } = source.signalgraph.value.message;
    const message = messages.get(id);

    if (!message) {
      messages.set(id, { anchor: span, start: span.startTime, end: span.endTime });
      continue;
    }

    if (message.anchor.spanName !== "signalgraph.publish" && span.spanName === "signalgraph.publish") {
      message.anchor = span;
    }

    message.start = Math.min(message.start, span.startTime);
    message.end = Math.max(message.end, span.endTime);
  }

  return [...messages.entries()]
    .map(([messageId, { anchor, start, end }]) => ({
      messageId,
      traceId: anchor.traceId,
      rootService: anchor.service,
      rootOperation: anchor.spanName,
      durationMs: end - start,
      startTime: start
    }))
    .sort((left, right) => right.startTime - left.startTime);
}

/** Queries Cloudflare Workers Observability for native traces and related SignalGraph spans. */
export class CloudflareCollector implements TraceCollector {
  readonly #accountId: string;

  constructor(accountId: string) {
    this.#accountId = accountId;
  }

  /** Opens a retained trace and finds spans for its SignalGraph messages across invocations. */
  getTrace(traceId: string): Effect.Effect<Option.Option<Trace>, TraceSourceError> {
    return Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => this.#readTrace(traceId, { from: now - maxQueryWindowMs, to: now }, "getTrace"))
    );
  }

  /** Reads the message's spans directly, using the observed publish time when available. */
  getMessageTrace(
    messageId: string,
    startTime: Option.Option<number>
  ): Effect.Effect<Option.Option<Trace>, TraceSourceError> {
    return Effect.gen({ self: this }, function* () {
      const now = yield* Clock.currentTimeMillis;
      const oldest = now - maxQueryWindowMs;

      const from = Option.match(startTime, {
        onNone: () => oldest,
        onSome: (time) => Math.max(oldest, Math.min(time - 1, now - 1))
      });

      return yield* this.#readMessageTrace(messageId, { from, to: now }, "getTrace");
    });
  }

  /** Opens the most recent SignalGraph message in the requested window. */
  getLatestTrace(lookbackSeconds: number): Effect.Effect<Option.Option<Trace>, TraceSourceError> {
    return Effect.gen({ self: this }, function* () {
      const now = yield* Clock.currentTimeMillis;
      const timeframe = { from: now - Math.min(lookbackSeconds * 1000, maxQueryWindowMs), to: now };
      const recent = yield* this.#query(timeframe, [hasMessageId], "getLatestTrace");
      const latest = Array.head(summarizeMessages(recent));

      if (Option.isNone(latest)) {
        return Option.none<Trace>();
      }

      return yield* this.#readMessageTrace(latest.value.messageId, timeframe, "getLatestTrace");
    });
  }

  /** Lists one entry per SignalGraph message in the requested window. */
  listTraces(filters: TraceListFilters): Effect.Effect<Array<TraceSummary>, TraceSourceError> {
    const timeframe = {
      from: Math.max(filters.start * 1000, filters.end * 1000 - maxQueryWindowMs),
      to: filters.end * 1000
    };

    return this.#query(timeframe, [hasMessageId], "listTraces").pipe(Effect.map(summarizeMessages));
  }

  #readMessageTrace(messageId: string, timeframe: Timeframe, operation: "getTrace" | "getLatestTrace") {
    return this.#query(
      timeframe,
      [{ key: "signalgraph.message.id", type: "string", operation: "=", value: messageId }],
      operation
    ).pipe(
      Effect.map((events) => {
        const publish = Array.findFirst(events, ({ $metadata }) => $metadata.spanName === "signalgraph.publish");
        const anchor = Option.orElse(publish, () => Array.head(events));

        return Option.map(anchor, ({ $metadata }) => ({
          traceId: $metadata.traceId,
          spans: events.map(normalizeSpan).sort((left, right) => left.startTime - right.startTime),
          resourceAttributes: [{ key: "service.name", value: $metadata.service }]
        }));
      })
    );
  }

  #readTrace(traceId: string, timeframe: Timeframe, operation: TraceSourceError["operation"]) {
    return Effect.gen({ self: this }, function* () {
      const traceSpans = yield* this.#query(
        timeframe,
        [{ key: "$metadata.traceId", type: "string", operation: "=", value: traceId }],
        operation
      );

      const firstSpan = Array.head(traceSpans);

      if (Option.isNone(firstSpan)) {
        return Option.none<Trace>();
      }

      const messageIds = new Set(
        traceSpans.flatMap(({ source }) =>
          Option.isSome(source.signalgraph) ? [source.signalgraph.value.message.id] : []
        )
      );

      const related = yield* Effect.forEach(messageIds, (id) =>
        this.#query(
          timeframe,
          [{ key: "signalgraph.message.id", type: "string", operation: "=", value: id }],
          operation
        )
      );

      const spans = new Map(
        [...traceSpans, ...related.flat()].map((event) => {
          const span = normalizeSpan(event);

          return [`${span.traceId}:${span.spanId}`, span] as const;
        })
      );

      return Option.some<Trace>({
        traceId,
        spans: [...spans.values()].sort((left, right) => left.startTime - right.startTime),
        resourceAttributes: [{ key: "service.name", value: firstSpan.value.$metadata.service }]
      });
    });
  }

  #query(timeframe: Timeframe, filters: ReadonlyArray<Filter>, operation: TraceSourceError["operation"]) {
    return Effect.gen({ self: this }, function* () {
      const accountId = parseCloudflareAccountId(this.#accountId);

      if (Option.isNone(accountId)) {
        return yield* new TraceSourceError({
          operation,
          reason: "RejectedRequest",
          cause: "InvalidCloudflareAccountId",
          message:
            "The Cloudflare account ID is not provided or incorrect. Make sure it is your 32-character Cloudflare account ID"
        });
      }

      const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(
        Effect.mapError(
          () =>
            new TraceSourceError({
              operation,
              reason: "RejectedRequest",
              cause: "MissingCloudflareApiToken",
              message:
                "The Cloudflare API token is missing. Set the environment variable CLOUDFLARE_API_TOKEN to a token with Workers Observability Read access."
            })
        )
      );

      const client = yield* HttpClient.HttpClient;
      const spans: Array<CloudflareSpanEvent> = [];
      let cursor = Option.none<string>();

      do {
        const request = HttpClientRequest.post(
          `https://api.cloudflare.com/client/v4/accounts/${accountId.value}/workers/observability/telemetry/query`
        ).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyJsonUnsafe({
            queryId: "signalgraph-devtools",
            dry: true,
            timeframe,
            view: "events",
            limit: pageSize,
            parameters: { filters },
            ...(Option.isSome(cursor) && { offset: cursor.value })
          })
        );

        const response = yield* client.execute(request).pipe(
          Effect.catchTag("HttpClientError", (error) =>
            Effect.fail(
              Match.value(error.reason).pipe(
                Match.tag(
                  "TransportError",
                  () =>
                    new TraceSourceError({
                      operation,
                      reason: "Unavailable",
                      cause: error,
                      message:
                        "Devtools could not connect to Cloudflare Workers Observability. Try loading the trace again shortly."
                    })
                ),
                Match.orElse(
                  () =>
                    new TraceSourceError({
                      operation,
                      reason: "RejectedRequest",
                      cause: error,
                      message: `Devtools could not send the Cloudflare trace query. If the issue persists, open an issue at ${issues}.`
                    })
                )
              )
            )
          )
        );

        if (response.status < 200 || response.status >= 300) {
          const details = yield* Effect.option(readQueryFailure(response));
          const cause = { status: response.status, details };

          switch (response.status) {
            case 400:
              return yield* new TraceSourceError({
                operation,
                reason: "RejectedRequest",
                cause,
                message: `Cloudflare rejected the trace query Devtools sent. If the issue persists, open an issue at ${issues}.`
              });
            case 401:
              return yield* new TraceSourceError({
                operation,
                reason: "RejectedRequest",
                cause,
                message:
                  "Cloudflare did not accept the API token. Ask the Devtools administrator to check CLOUDFLARE_API_TOKEN."
              });
            case 403:
              return yield* new TraceSourceError({
                operation,
                reason: "RejectedRequest",
                cause,
                message:
                  "Cloudflare denied access to this account's traces. Check the Cloudflare account ID and ask the Devtools administrator to verify the token has Workers Observability Read access to that account."
              });
            case 429:
              return yield* new TraceSourceError({
                operation,
                reason: "Unavailable",
                cause,
                message: "Cloudflare is receiving too many trace queries. Wait a moment and try again."
              });
            case 500:
              return yield* new TraceSourceError({
                operation,
                reason: "Unavailable",
                cause,
                message:
                  "Cloudflare reported an internal error while running the trace query. Try again shortly. If it persists, check Cloudflare's service status."
              });
            case 504:
              return yield* new TraceSourceError({
                operation,
                reason: "Unavailable",
                cause,
                message: "Cloudflare timed out while running the trace query. Try loading the trace again shortly."
              });
            default:
              return yield* new TraceSourceError({
                operation,
                reason: "RejectedRequest",
                cause,
                message: `Cloudflare returned HTTP status code ${response.status} for the trace query. If the error persists, open an issue at ${issues}.`
              });
          }
        }

        const query = yield* readQueryResponse(response).pipe(
          Effect.mapError(
            (cause) =>
              new TraceSourceError({
                operation,
                reason: "InvalidResponse",
                cause,
                message: `Devtools could not read the trace data Cloudflare returned. If the issue persists, open an issue at ${issues}.`
              })
          )
        );

        if (!query.success) {
          return yield* new TraceSourceError({
            operation,
            reason: "RejectedRequest",
            cause: { errors: query.errors, messages: query.messages },
            message: `Cloudflare rejected the trace query Devtools sent. If the issue persists, open an issue at ${issues}.`
          });
        }

        const { events } = query.result.events;

        // The cursor uses all event rows, including logs. The graph only uses spans.
        cursor = events.length === pageSize ? Option.map(Array.last(events), (row) => row.$metadata.id) : Option.none();
        spans.push(...events.filter((row) => "source" in row));
      } while (Option.isSome(cursor));

      return spans;
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
    );
  }
}
