import { setTimeout } from "node:timers/promises";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";
import { RabbitMQBroker } from "@signalgraph/adapter-rabbitmq";
import { RabbitMQContainer } from "@testcontainers/rabbitmq";
import type { StartedRabbitMQContainer } from "@testcontainers/rabbitmq";
import { connect as connectAmqp } from "amqplib";
import type { ConsumeMessage } from "amqplib";
import { Effect, Deferred, Option, Schema, Exit } from "effect";
import { Broker } from "signalgraph/broker";
import { createClient } from "signalgraph/runtime";
import type { MessageMetadata } from "signalgraph/runtime";

import type { OrderCreatedPayload } from "./fixtures/generated.ts";
import { Analytics, Billing, OrderCreated } from "./fixtures/schema.ts";
import { makeClient } from "./helpers.ts";

const RETRY_ATTEMPT_HEADER = "signalgraph-retry-attempt";

class TestError extends Schema.TaggedError<TestError>()("TestError", {
  reason: Schema.String
}) {}

async function getExistingQueues(container: StartedRabbitMQContainer): Promise<Array<string>> {
  // oxlint-disable-next-line unicorn/numeric-separators-style -- Keep the RabbitMQ management port in its conventional form.
  const port = container.getMappedPort(15672);

  const response = await fetch(`http://${container.getHost()}:${port}/api/queues/`, {
    headers: {
      Authorization: `Basic ${Buffer.from("guest:guest").toString("base64")}`
    }
  });

  if (!response.ok) {
    throw new Error(`Failed to list RabbitMQ queues: ${response.status} ${response.statusText}`);
  }

  const queues = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(await response.json());

  return queues.map(({ name }) => name);
}

async function getQueueMessageCount(container: StartedRabbitMQContainer, queue: string): Promise<number> {
  const connection = await connectAmqp(container.getAmqpUrl());

  try {
    const channel = await connection.createChannel();

    try {
      return (await channel.checkQueue(queue)).messageCount;
    } finally {
      await channel.close();
    }
  } finally {
    await connection.close();
  }
}

const managementApi = (container: StartedRabbitMQContainer) => ({
  // oxlint-disable-next-line unicorn/numeric-separators-style -- Keep the RabbitMQ management port in its conventional form.
  base: `http://${container.getHost()}:${container.getMappedPort(15672)}/api`,
  headers: { Authorization: `Basic ${Buffer.from("guest:guest").toString("base64")}` }
});

async function closeAllConnections(container: StartedRabbitMQContainer): Promise<void> {
  const { base, headers } = managementApi(container);

  // The management API can take a few seconds to report a new connection.
  for (let attempt = 0; attempt < 30; attempt++) {
    const connections = await (await fetch(`${base}/connections`, { headers })).json();

    if (Array.isArray(connections) && connections.length > 0) {
      await Promise.all(
        connections.map((connection) =>
          fetch(`${base}/connections/${encodeURIComponent(String(connection.name))}`, { method: "DELETE", headers })
        )
      );

      return;
    }

    await setTimeout(500);
  }

  throw new Error("No RabbitMQ connection showed up in the management API");
}

async function deleteQueue(container: StartedRabbitMQContainer, queue: string): Promise<void> {
  const { base, headers } = managementApi(container);
  const response = await fetch(`${base}/queues/%2F/${encodeURIComponent(queue)}`, { method: "DELETE", headers });

  if (!response.ok) {
    throw new Error(`Failed to delete queue ${queue}: ${response.status} ${response.statusText}`);
  }
}

async function getConnectionNames(container: StartedRabbitMQContainer): Promise<Array<string>> {
  const { base, headers } = managementApi(container);

  for (let attempt = 0; attempt < 30; attempt++) {
    const connections = await (await fetch(`${base}/connections`, { headers })).json();

    if (Array.isArray(connections) && connections.length > 0) {
      return connections.map((connection) => String(connection.name)).sort();
    }

    await setTimeout(500);
  }

  throw new Error("No RabbitMQ connection showed up in the management API");
}

describe("RabbitMQBroker", () => {
  let rabbitmq: StartedRabbitMQContainer;

  beforeAll(async () => {
    // oxlint-disable-next-line unicorn/numeric-separators-style -- Keep the RabbitMQ management port in its conventional form.
    rabbitmq = await new RabbitMQContainer("rabbitmq:4.1-management").withExposedPorts(15672).start();
  }, 120_000);

  afterEach(async () => {
    const queues = await getExistingQueues(rabbitmq);
    const connection = await connectAmqp(rabbitmq.getAmqpUrl());

    try {
      await Promise.all(
        queues.map(async (queue) => {
          const channel = await connection.createChannel();

          try {
            await channel.purgeQueue(queue);
          } finally {
            await channel.close();
          }
        })
      );
    } finally {
      await connection.close();
    }
  });

  afterAll(async () => {
    await rabbitmq?.stop();
  });

  describe("publish", () => {
    it.live("delivers messages from external publishers without SignalGraph metadata", () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const received = yield* Deferred.make<MessageMetadata>();

        yield* client.analytics.handle(({ metadata }) => Deferred.succeed(received, metadata));
        yield* client.start();

        yield* Effect.promise(async () => {
          const connection = await connectAmqp(rabbitmq.getAmqpUrl());

          try {
            const channel = await connection.createConfirmChannel();
            channel.publish("order.created", "", Buffer.from(JSON.stringify({ orderId: 1 })), {
              headers: { [RETRY_ATTEMPT_HEADER]: "invalid", traceContext: { traceId: "invalid" } }
            });
            await channel.waitForConfirms();
          } finally {
            await connection.close();
          }
        });

        const metadata = yield* Deferred.await(received);

        expect(metadata.retryAttempt).toBe(1);
        expect(Option.isNone(metadata.traceContext)).toBe(true);
      }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() })))
    );

    it.effect(
      "delivers a published message",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const received = yield* Deferred.make<OrderCreatedPayload>();

          yield* client.analytics.handle(({ payload }) => Deferred.succeed(received, payload));

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          const payload = yield* Deferred.await(received);
          expect(payload).toEqual({
            orderId: 123
          });
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("fanout", () => {
    it.effect(
      "delivers to every consumer",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;

          const analytics = yield* Deferred.make<boolean>();
          const billing = yield* Deferred.make<boolean>();

          yield* client.analytics.handle(() => Deferred.succeed(analytics, true));

          yield* client.billing.handle(() => Deferred.succeed(billing, true));

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          const analyticsPayload = yield* Deferred.await(analytics);
          const billingPayload = yield* Deferred.await(billing);

          expect(analyticsPayload).toBe(true);
          expect(billingPayload).toBe(true);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("ordering", () => {
    it.effect(
      "preserves message order",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;

          const received: Array<number> = [];

          const finished = yield* Deferred.make<void>();

          yield* client.analytics.handle(({ payload }) =>
            Effect.gen(function* () {
              received.push(payload.orderId);

              if (received.length === 5) {
                yield* Deferred.succeed(finished, undefined);
              }
            })
          );

          yield* client.start();

          for (const id of [1, 2, 3, 4, 5]) {
            yield* client.orderCreated.publish({
              orderId: id
            });
          }

          yield* Deferred.await(finished);

          expect(received).toEqual([1, 2, 3, 4, 5]);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("handler scope", () => {
    it.effect(
      "each queue gets one non-competing consumer for multiple clients",
      () =>
        Effect.gen(function* () {
          const clientA = yield* createClient(
            {
              "order.created": { definition: OrderCreated, consumers: [Analytics] }
            },
            ({ message, consumer }) => ({
              orderCreated: message("order.created", OrderCreated),
              analytics: consumer(Analytics)
            })
          );

          const clientB = yield* createClient(
            {
              "order.created": { definition: OrderCreated, consumers: [Billing] }
            },
            ({ message, consumer }) => ({
              orderCreated: message("order.created", OrderCreated),
              billing: consumer(Billing)
            })
          );

          const receivedA: Array<number> = [];
          const receivedB: Array<number> = [];

          const doneA = yield* Deferred.make<void>();
          const doneB = yield* Deferred.make<void>();

          yield* clientA.analytics.handle(({ payload }) =>
            Effect.gen(function* () {
              receivedA.push(payload.orderId);

              if (receivedA.length === 10) {
                yield* Deferred.succeed(doneA, undefined);
              }
            })
          );

          yield* clientB.billing.handle(({ payload }) =>
            Effect.gen(function* () {
              receivedB.push(payload.orderId);

              if (receivedB.length === 10) {
                yield* Deferred.succeed(doneB, undefined);
              }
            })
          );

          yield* clientA.start();
          yield* clientB.start();

          for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
            yield* clientA.orderCreated.publish({
              orderId: id
            });
          }

          yield* Deferred.await(doneA);
          yield* Deferred.await(doneB);

          expect(receivedA).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
          expect(receivedB).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("graceful shutdown", () => {
    it.live(
      "stops new deliveries",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;
          const received = yield* Deferred.make<void>();

          yield* client.analytics.handle(() => Deferred.succeed(received, undefined));

          yield* client.start();
          yield* broker.stop;

          yield* client.orderCreated.publish({ orderId: 1 });

          const delivery = yield* Deferred.await(received).pipe(Effect.timeoutOption("250 millis"));

          expect(Option.isNone(delivery)).toBe(true);

          yield* broker.close;

          expect(yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "analytics"))).toBe(1);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.effect(
      "acknowledges a handler that finishes within the grace period",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();

          yield* client.analytics.handle(() =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            })
          );

          yield* client.start();

          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(started);

          yield* broker.stop;
          yield* Deferred.succeed(release, undefined);
          yield* broker.awaitIdle;
          yield* broker.close;

          expect(yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "analytics"))).toBe(0);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.effect(
      "requeues an unacknowledged message when the consumer channel closes",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const redelivered = yield* Deferred.make<ConsumeMessage>();

          yield* client.analytics.handle(() =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            })
          );

          yield* client.start();

          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(started);

          yield* broker.stop;
          yield* broker.close;

          const connection = yield* Effect.acquireRelease(
            Effect.promise(() => connectAmqp(rabbitmq.getAmqpUrl())),
            (connection) => Effect.promise(() => connection.close())
          );

          const channel = yield* Effect.acquireRelease(
            Effect.promise(() => connection.createChannel()),
            (channel) => Effect.promise(() => channel.close())
          );

          yield* Effect.promise(() =>
            channel.consume("analytics", (message) => {
              if (message) {
                channel.ack(message);

                Deferred.doneUnsafe(redelivered, Effect.succeed(message));
              }
            })
          );

          const message = yield* Deferred.await(redelivered);

          expect(message.fields.redelivered).toBe(true);

          yield* Deferred.succeed(release, undefined);
          yield* broker.awaitIdle;
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.effect(
      "returns messages that were never started when stopping",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();

          yield* client.analytics.handle(() =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            })
          );

          yield* client.start();

          for (const orderId of [1, 2, 3]) {
            yield* client.orderCreated.publish({ orderId });
          }

          yield* Deferred.await(started);

          yield* broker.stop;
          yield* Deferred.succeed(release, undefined);
          yield* broker.awaitIdle;
          yield* broker.close;

          // Message 1 was acked; 2 and 3 were never handled and must still be queued.
          expect(yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "analytics"))).toBe(2);
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );

    it.effect(
      "close interrupts a running handler and returns its message",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const never = yield* Deferred.make<void>();
          let finished = false;

          yield* client.analytics.handle(() =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(never);
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  finished = true;
                })
              )
            )
          );

          yield* client.start();
          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(started);

          yield* broker.stop;
          yield* broker.close;
          yield* broker.awaitIdle; // must not hang after a forced close

          expect(finished).toBe(true);
          expect(yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "analytics"))).toBe(1);
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );

    it.effect(
      "stop and close can be called repeatedly, in any order",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          yield* client.analytics.handle(() => Effect.void);
          yield* client.start();

          yield* broker.close;
          yield* broker.stop;
          yield* broker.stop;
          yield* broker.close;
          yield* broker.awaitIdle;
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );

    it.effect(
      "deliver still works after stop, including from a draining handler",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();

          yield* client.analytics.handle(({ payload }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              yield* client.orderCreated.publish({ orderId: payload.orderId + 1 });
            })
          );

          yield* client.start();
          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(started);

          yield* broker.stop;
          yield* Deferred.succeed(release, undefined);
          yield* broker.awaitIdle;
          yield* broker.close;

          // The adapter acknowledged message 1. RabbitMQ accepted message 2 and kept it queued.
          expect(yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "analytics"))).toBe(1);
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );
  });

  describe("retry", () => {
    it.effect(
      "retries a failed message and succeeds on a latter attempt",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;

          const attempts: Array<number> = [];
          const finished = yield* Deferred.make<void>();

          yield* client.retryingAnalytics.handle(({ metadata }) =>
            Effect.gen(function* () {
              attempts.push(metadata.retryAttempt);

              if (metadata.retryAttempt === 2) {
                yield* Deferred.succeed(finished, undefined);

                return;
              }

              return yield* new TestError({ reason: "temporary failure" });
            })
          );

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          yield* Deferred.await(finished);

          expect(attempts).toEqual([1, 2]);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.effect(
      "handles the initial attempt when maxAttempts is one",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const attempt = yield* Deferred.make<number>();

          yield* client.noRetryAnalytics.handle(({ metadata }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(attempt, metadata.retryAttempt);

              return yield* new TestError({ reason: "permanent failure" });
            })
          );

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          expect(yield* Deferred.await(attempt)).toBe(1);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.live(
      "keeps consuming after a handler throws",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const second = yield* Deferred.make<number>();
          let firstAttempts = 0;

          yield* client.dlqAnalytics.handle(({ payload }) =>
            Effect.suspend(() => {
              if (payload.orderId === 1) {
                firstAttempts += 1;
                throw new Error("handler defect"); // a defect, not a typed failure
              }

              return Deferred.succeed(second, payload.orderId);
            })
          );

          yield* client.start();
          yield* client.orderCompleted.publish({ orderId: 1 });
          yield* client.orderCompleted.publish({ orderId: 2 });

          expect(yield* Deferred.await(second)).toBe(2);

          // Message 1 needs its retry (about 100ms) before it reaches the DLQ, so poll.
          let dlqCount = 0;

          for (let i = 0; i < 50 && dlqCount !== 1; i++) {
            dlqCount = yield* Effect.promise(() => getQueueMessageCount(rabbitmq, "dlqAnalytics.dlq"));

            if (dlqCount !== 1) {
              yield* Effect.sleep("100 millis");
            }
          }

          expect(dlqCount).toBe(1);
          expect(firstAttempts).toBe(2);
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );
  });

  describe("consumer isolation", () => {
    it.effect(
      "retries only the consumer that failed",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;

          let retryingAttempts = 0;
          const billingReceived = yield* Deferred.make<void>();
          const retryingFinished = yield* Deferred.make<void>();

          yield* client.retryingAnalytics.handle(() =>
            Effect.gen(function* () {
              retryingAttempts += 1;

              if (retryingAttempts === 2) {
                yield* Deferred.succeed(retryingFinished, undefined);

                return;
              }

              return yield* new TestError({ reason: "temporary failure" });
            })
          );

          yield* client.billing.handle(() => {
            return Deferred.succeed(billingReceived, undefined);
          });

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          yield* Deferred.await(billingReceived);
          yield* Deferred.await(retryingFinished);

          expect(retryingAttempts).toEqual(2);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );

    it.effect(
      "does not redeliver a successful consumer when another consumer retries",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;

          let billingAttempts = 0;
          let retryingAttempts = 0;

          const billingReceived = yield* Deferred.make<void>();
          const retryingFinished = yield* Deferred.make<void>();

          yield* client.retryingAnalytics.handle(() =>
            Effect.gen(function* () {
              retryingAttempts += 1;

              if (retryingAttempts === 2) {
                yield* Deferred.succeed(retryingFinished, undefined);

                return;
              }

              return yield* new TestError({ reason: "temporary failure" });
            })
          );

          yield* client.billing.handle(() =>
            Effect.gen(function* () {
              billingAttempts += 1;
              yield* Deferred.succeed(billingReceived, undefined);
            })
          );

          yield* client.start();

          yield* client.orderCreated.publish({
            orderId: 123
          });

          yield* Deferred.await(billingReceived);
          yield* Deferred.await(retryingFinished);

          expect(billingAttempts).toBe(1);
          expect(retryingAttempts).toBe(2);
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("DLQ", () => {
    it.effect(
      "moves an exhausted message to the DLQ",
      () =>
        Effect.gen(function* () {
          const connection = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () => connectAmqp(rabbitmq.getAmqpUrl()),
              catch: (cause) => cause
            }),
            (conn) => Effect.promise(() => conn.close())
          );

          const channel = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () => connection.createChannel(),
              catch: (cause) => cause
            }),
            (chan) => Effect.promise(() => chan.close())
          );

          const client = yield* makeClient;
          const attempts: Array<number> = [];
          const dlqMessage = yield* Deferred.make<ConsumeMessage>();

          yield* client.dlqAnalytics.handle(({ metadata }) =>
            Effect.gen(function* () {
              attempts.push(metadata.retryAttempt);

              return yield* new TestError({ reason: "permanent failure" });
            })
          );

          yield* client.start();

          yield* Effect.tryPromise(() =>
            channel.consume("dlqAnalytics.dlq", (msg) => {
              if (msg) {
                channel.ack(msg);
                Deferred.doneUnsafe(dlqMessage, Effect.succeed(msg));
              }
            })
          );

          yield* client.orderCompleted.publish({
            orderId: 123
          });

          const msg = yield* Deferred.await(dlqMessage);

          const payload = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                orderId: Schema.Number
              })
            )
          )(msg.content.toString("utf-8"));

          expect(attempts).toStrictEqual([1, 2]);
          expect(msg.properties.headers?.[RETRY_ATTEMPT_HEADER]).toBe(2);
          expect(payload).toEqual({
            orderId: 123
          });
        }).pipe(
          Effect.provide(
            RabbitMQBroker({
              url: rabbitmq.getAmqpUrl()
            })
          )
        ),
      60_000
    );
  });

  describe("topology", () => {
    it.effect(
      "fails a publish that no queue received",
      () =>
        Effect.gen(function* () {
          const client = yield* createClient(
            {
              "orphan.created": { definition: OrderCreated, consumers: [] }
            },
            ({ message }) => ({ orphanCreated: message("orphan.created", OrderCreated) })
          );

          yield* client.start();

          const exit = yield* Effect.exit(client.orphanCreated.publish({ orderId: 1 }));
          expect(Exit.isFailure(exit)).toBe(true);
        }).pipe(Effect.provide(RabbitMQBroker({ url: rabbitmq.getAmqpUrl() }))),
      60_000
    );
  });

  describe("reliability", () => {
    const fastReconnect = () =>
      RabbitMQBroker({ url: rabbitmq.getAmqpUrl(), reconnect: { initialDelay: "100 millis", maxDelay: "1 second" } });

    it.live(
      "reconnects and rebuilds its consumers after the broker closes the connection",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const received: Array<number> = [];
          const first = yield* Deferred.make<void>();
          const second = yield* Deferred.make<void>();

          yield* client.analytics.handle(({ payload }) =>
            Effect.gen(function* () {
              received.push(payload.orderId);
              yield* Deferred.succeed(payload.orderId === 1 ? first : second, undefined);
            })
          );

          yield* client.start();
          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(first);

          yield* Effect.promise(() => closeAllConnections(rabbitmq));
          yield* Effect.sleep("300 millis");

          yield* client.orderCreated.publish({ orderId: 2 });
          yield* Deferred.await(second);

          expect(received).toEqual([1, 2]);
        }).pipe(Effect.provide(fastReconnect())),
      60_000
    );

    it.live(
      "interrupts a running handler when the connection is lost and redelivers its message",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const broker = yield* Broker;

          const started = yield* Deferred.make<void>();
          const redelivered = yield* Deferred.make<void>();
          let invocations = 0;
          let interrupted = false;

          yield* client.analytics.handle(() =>
            Effect.suspend(() => {
              invocations += 1;

              if (invocations === 1) {
                return Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.ensuring(
                    Effect.sync(() => {
                      interrupted = true;
                    })
                  )
                );
              }

              return Deferred.succeed(redelivered, undefined);
            })
          );

          yield* client.start();
          yield* client.orderCreated.publish({ orderId: 1 });
          yield* Deferred.await(started);

          yield* Effect.promise(() => closeAllConnections(rabbitmq));
          yield* Deferred.await(redelivered);

          expect(interrupted).toBe(true);
          expect(invocations).toBe(2);

          yield* broker.awaitIdle; // would hang if the dead session's in-flight entry had leaked
        }).pipe(Effect.provide(fastReconnect())),
      60_000
    );

    it.effect("fails immediately on a malformed URL instead of retrying", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          Effect.gen(function* () {
            yield* Broker;
          }).pipe(Effect.provide(RabbitMQBroker({ url: "not a url" })))
        );

        expect(Exit.isFailure(exit)).toBe(true);
      })
    );

    it.live(
      "restarts only the consumer whose queue was deleted",
      () =>
        Effect.gen(function* () {
          const client = yield* makeClient;
          const analytics: Array<number> = [];
          const billing: Array<number> = [];
          const done = yield* Deferred.make<void>();

          yield* client.analytics.handle(({ payload }) =>
            Effect.gen(function* () {
              analytics.push(payload.orderId);
              yield* Deferred.succeed(done, undefined);
            })
          );
          yield* client.billing.handle(({ payload }) =>
            Effect.sync(() => {
              billing.push(payload.orderId);
            })
          );

          yield* client.start();
          const before = yield* Effect.promise(() => getConnectionNames(rabbitmq));

          yield* Effect.promise(() => deleteQueue(rabbitmq, "analytics"));
          // Time for RabbitMQ to cancel the consumer and for it to be rebuilt. Messages published
          // before then would miss the analytics queue, which does not exist for a moment.
          yield* Effect.sleep("1500 millis");

          yield* client.orderCreated.publish({ orderId: 2 });
          yield* Deferred.await(done);

          const after = yield* Effect.promise(() => getConnectionNames(rabbitmq));

          expect(after).toEqual(before); // same connection, so no whole-session rebuild
          expect(analytics).toEqual([2]);
          expect(billing).toEqual([2]); // billing was untouched and got the message exactly once
        }).pipe(Effect.provide(fastReconnect())),
      60_000
    );
  });
});
