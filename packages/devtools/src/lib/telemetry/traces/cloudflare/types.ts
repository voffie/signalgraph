import { Effect, Schema } from "effect";

const SignalGraphAttributes = Schema.Struct({
  message: Schema.Struct({ id: Schema.String, name: Schema.String }),
  correlation: Schema.Struct({ id: Schema.String }),
  consumer: Schema.OptionFromOptionalKey(Schema.Struct({ name: Schema.String })),
  retry: Schema.OptionFromOptionalKey(Schema.Struct({ attempt: Schema.Finite }))
});

const SpanEvent = Schema.Struct({
  $metadata: Schema.Struct({
    id: Schema.String,
    traceId: Schema.NonEmptyString,
    spanId: Schema.NonEmptyString,
    parentSpanId: Schema.OptionFromOptionalKey(Schema.String),
    spanName: Schema.NonEmptyString,
    service: Schema.String,
    startTime: Schema.Finite,
    endTime: Schema.Finite
  }),
  source: Schema.Struct({ signalgraph: Schema.OptionFromOptionalKey(SignalGraphAttributes) })
});

const OtherEvent = Schema.Struct({
  $metadata: Schema.Struct({
    id: Schema.String,
    spanName: Schema.optionalKey(Schema.Never)
  })
});

/** Error envelope returned by the Cloudflare API. Details remain internal. */
export const QueryFailure = Schema.Struct({
  success: Schema.Literal(false),
  errors: Schema.Array(
    Schema.Struct({
      message: Schema.String,
      detail: Schema.OptionFromOptionalKey(Schema.String)
    })
  ),
  messages: Schema.Array(Schema.Struct({ message: Schema.String }))
});

/** Decodes a successful events query, including results with no event rows. */
const QuerySuccess = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({
    events: Schema.Struct({
      events: Schema.Array(Schema.Union([SpanEvent, OtherEvent])).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed([]))
      )
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({ events: [] })))
  })
});

/** Decodes the Workers Observability query envelope. */
export const QueryResponse = Schema.Union([QuerySuccess, QueryFailure]);

/** A span row from the Workers Observability events view. */
export type CloudflareSpanEvent = typeof SpanEvent.Type;
