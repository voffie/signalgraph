import { afterEach, assert, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Option, Result } from "effect";
import { TestClock } from "effect/testing";

import { buildGraph } from "#lib/domain/graph.js";
import { CloudflareCollector } from "#lib/telemetry/traces/cloudflare/CloudflareCollector.js";

const accountId = "00000000000000000000000000000000";
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/observability/telemetry/query`;

const fetchMock = vi.fn<typeof fetch>();
const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ CLOUDFLARE_API_TOKEN: "test-token" }));

const span = (
  traceId: string,
  spanId: string,
  spanName: string,
  consumerName: Option.Option<string>,
  parentSpanId: Option.Option<string> = Option.none(),
  messageId = "message-1"
) => ({
  source: {
    signalgraph: {
      message: { id: messageId, name: "order.created" },
      correlation: { id: "message-1" },
      ...(Option.isSome(consumerName) && { consumer: { name: consumerName.value } })
    }
  },
  dataset: "otel",
  $metadata: {
    id: spanId,
    spanId,
    traceId,
    spanName,
    ...(Option.isSome(parentSpanId) && { parentSpanId: parentSpanId.value }),
    service: "orders",
    startTime: 1_796_830_420_182,
    endTime: 1_796_830_420_182
  }
});

describe("CloudflareCollector", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it.effect("finds the publisher and both handlers when opening one queue trace", () =>
    Effect.gen(function* () {
      const analytics = Option.some("analytics");
      const billing = Option.some("billing");
      const analyticsConsume = span("analytics-trace", "analytics-consume", "signalgraph.consume", analytics);

      const analyticsHandler = span(
        "analytics-trace",
        "analytics-handler",
        "signalgraph.handler",
        analytics,
        Option.some("analytics-consume")
      );

      const billingConsume = span("billing-trace", "billing-consume", "signalgraph.consume", billing);

      const billingHandler = span(
        "billing-trace",
        "billing-handler",
        "signalgraph.handler",
        billing,
        Option.some("billing-consume")
      );

      fetchMock
        .mockResolvedValueOnce(
          Response.json({
            success: true,
            result: {
              events: {
                events: [
                  {
                    $metadata: { id: "log-1", traceId: "analytics-trace", spanId: "analytics-handler" },
                    source: { message: "log" }
                  },
                  analyticsHandler,
                  analyticsConsume
                ]
              }
            }
          })
        )
        .mockResolvedValueOnce(
          Response.json({
            success: true,
            result: {
              events: {
                events: [
                  span("publish-trace", "publish", "signalgraph.publish", Option.none()),
                  analyticsHandler,
                  analyticsConsume,
                  billingConsume,
                  billingHandler
                ]
              }
            }
          })
        );

      const trace = Option.getOrThrow(
        yield* new CloudflareCollector(accountId).getTrace("analytics-trace").pipe(Effect.provide(config))
      );

      expect(trace.traceId).toBe("analytics-trace");
      expect(trace.spans).toHaveLength(5);
      expect(trace.spans.find(({ spanId }) => spanId === "analytics-handler")?.parentSpanId).toBe("analytics-consume");
      expect(buildGraph(trace).edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: "message-1", target: "analytics" }),
          expect.objectContaining({ source: "message-1", target: "billing" })
        ])
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [traceCall, relatedCall] = fetchMock.mock.calls;
      assert(traceCall && relatedCall);
      const traceRequest = new Request(...traceCall);
      const relatedRequest = new Request(...relatedCall);

      expect(traceRequest.url).toBe(endpoint);
      expect(traceRequest.method).toBe("POST");
      expect(traceRequest.headers.get("authorization")).toBe("Bearer test-token");
      const traceBody: unknown = yield* Effect.promise(() => traceRequest.json());
      const relatedBody: unknown = yield* Effect.promise(() => relatedRequest.json());

      expect(traceBody).toMatchObject({
        view: "events",
        parameters: { filters: [{ key: "$metadata.traceId", operation: "=", value: "analytics-trace" }] }
      });
      expect(relatedBody).toMatchObject({
        parameters: { filters: [{ key: "signalgraph.message.id", operation: "=", value: "message-1" }] }
      });
    })
  );

  it.effect("lists one entry per message and prefers the publish trace", () =>
    Effect.gen(function* () {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          result: {
            events: {
              events: [
                span("queue-trace", "handler", "signalgraph.handler", Option.some("analytics"), Option.some("consume")),
                span("queue-trace", "consume", "signalgraph.consume", Option.some("analytics")),
                span("publish-trace", "publish", "signalgraph.publish", Option.none()),
                span("billing-trace", "billing", "signalgraph.consume", Option.some("billing")),
                span("publish-trace", "publish-2", "signalgraph.publish", Option.none(), Option.none(), "message-2")
              ]
            }
          }
        })
      );

      const traces = yield* new CloudflareCollector(accountId)
        .listTraces({ start: 1_796_830_413, end: 1_796_830_421 })
        .pipe(Effect.provide(config));

      expect(traces.map(({ messageId, traceId }) => ({ messageId, traceId }))).toEqual([
        { messageId: "message-1", traceId: "publish-trace" },
        { messageId: "message-2", traceId: "publish-trace" }
      ]);
      expect(traces[0]?.startTime).toBe(1_796_830_420_182);
      expect(traces[0]?.rootOperation).toBe("signalgraph.publish");
    })
  );

  it.effect("opens a message directly with a window based on its publish time", () =>
    Effect.gen(function* () {
      const publishedAt = 1_796_830_420_182;
      const now = publishedAt + 60_000;

      yield* TestClock.setTime(now);

      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          result: {
            events: {
              events: [
                span("queue-trace", "consume", "signalgraph.consume", Option.some("analytics")),
                span("publish-trace", "publish", "signalgraph.publish", Option.none())
              ]
            }
          }
        })
      );

      const trace = yield* new CloudflareCollector(accountId)
        .getMessageTrace("message-1", Option.some(publishedAt))
        .pipe(Effect.provide(config));

      expect(Option.getOrThrow(trace).traceId).toBe("publish-trace");
      expect(Option.getOrThrow(trace).spans.map(({ traceId }) => traceId)).toEqual(["queue-trace", "publish-trace"]);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [call] = fetchMock.mock.calls;
      assert(call);

      const body: unknown = yield* Effect.promise(() => new Request(...call).json());

      expect(body).toMatchObject({
        timeframe: { from: publishedAt - 1, to: now },
        parameters: { filters: [{ key: "signalgraph.message.id", operation: "=", value: "message-1" }] }
      });
    })
  );

  it.effect("returns None for a successful trace query with no event rows", () =>
    Effect.gen(function* () {
      for (const result of [{}, { events: {} }, { events: { events: [] } }]) {
        fetchMock.mockResolvedValueOnce(Response.json({ success: true, result }));

        const trace = yield* new CloudflareCollector(accountId).getTrace("unknown-trace").pipe(Effect.provide(config));

        expect(trace).toEqual(Option.none());
      }
    })
  );

  it.effect("sends the last event ID to read the next page", () =>
    Effect.gen(function* () {
      const events = Array.from({ length: 1000 }, (_, index) => ({ $metadata: { id: String(index) } }));
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, result: { events: { events } } }));
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          result: { events: { events: [span("publish-trace", "publish", "signalgraph.publish", Option.none())] } }
        })
      );

      const traces = yield* new CloudflareCollector(accountId)
        .listTraces({ start: 1_796_830_413, end: 1_796_830_421 })
        .pipe(Effect.provide(config));

      expect(traces.map(({ traceId }) => traceId)).toEqual(["publish-trace"]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [first, second] = fetchMock.mock.calls;
      assert(first && second);

      const firstBody: unknown = yield* Effect.promise(() => new Request(...first).json());
      const secondBody: unknown = yield* Effect.promise(() => new Request(...second).json());

      expect(firstBody).not.toHaveProperty("offset");
      expect(secondBody).toMatchObject({ offset: "999" });
    })
  );

  for (const { status, reason, message } of [
    {
      status: 400,
      reason: "RejectedRequest",
      message: "open an issue at https://github.com/voffie/signalgraph/issues"
    },
    { status: 401, reason: "RejectedRequest", message: "check CLOUDFLARE_API_TOKEN" },
    { status: 403, reason: "RejectedRequest", message: "Workers Observability Read" },
    { status: 429, reason: "Unavailable", message: "Wait a moment" },
    { status: 500, reason: "Unavailable", message: "Cloudflare's service status" },
    { status: 504, reason: "Unavailable", message: "timed out" }
  ]) {
    it.effect(`classifies HTTP ${status} with specific guidance`, () =>
      Effect.gen(function* () {
        fetchMock.mockResolvedValueOnce(
          Response.json(
            {
              success: false,
              errors: [{ message: "Vendor details", detail: "For diagnostics only" }],
              messages: []
            },
            { status }
          )
        );

        const result = yield* new CloudflareCollector(accountId)
          .getLatestTrace(60)
          .pipe(Effect.provide(config), Effect.result);

        const error = Result.getOrThrow(Result.flip(result));

        expect(error).toMatchObject({ reason, cause: { status }, message: expect.stringContaining(message) });
        expect(error.message).not.toContain("Vendor details");
      })
    );
  }

  it.effect("rejects an unexpected HTTP error status even when the body looks successful", () =>
    Effect.gen(function* () {
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, result: {} }, { status: 502 }));

      const result = yield* new CloudflareCollector(accountId)
        .getLatestTrace(60)
        .pipe(Effect.provide(config), Effect.result);

      expect(Result.getOrThrow(Result.flip(result))).toMatchObject({
        reason: "RejectedRequest",
        cause: { status: 502 }
      });
    })
  );

  it.effect("handles a rejected query envelope on HTTP 200", () =>
    Effect.gen(function* () {
      fetchMock.mockResolvedValueOnce(Response.json({ success: false, errors: [], messages: [] }));

      const result = yield* new CloudflareCollector(accountId)
        .getLatestTrace(60)
        .pipe(Effect.provide(config), Effect.result);

      expect(Result.getOrThrow(Result.flip(result)).reason).toBe("RejectedRequest");
    })
  );
});
