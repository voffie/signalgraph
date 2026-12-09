import { Option } from "effect";

import type { Attribute, TraceSpan } from "#lib/domain/types.js";

import type { CloudflareSpanEvent } from "./types.js";

/** Preserves Cloudflare span IDs and maps SignalGraph attributes to the graph's keys. */
export function normalizeSpan(event: CloudflareSpanEvent): TraceSpan {
  const { spanId, traceId, parentSpanId, spanName, startTime, endTime } = event.$metadata;
  const attributes: Array<Attribute> = [];

  if (Option.isSome(event.source.signalgraph)) {
    const { message, correlation, consumer, retry } = event.source.signalgraph.value;

    attributes.push(
      { key: "signalgraph.message.id", value: message.id },
      { key: "signalgraph.message.name", value: message.name },
      { key: "signalgraph.correlation.id", value: correlation.id }
    );

    if (Option.isSome(consumer)) {
      attributes.push({ key: "signalgraph.consumer.name", value: consumer.value.name });
    }

    if (Option.isSome(retry)) {
      attributes.push({ key: "signalgraph.retry.attempt", value: String(retry.value.attempt) });
    }
  }

  return {
    spanId,
    traceId,
    ...(Option.isSome(parentSpanId) && { parentSpanId: parentSpanId.value }),
    name: spanName,
    startTime,
    endTime,
    attributes
  };
}
