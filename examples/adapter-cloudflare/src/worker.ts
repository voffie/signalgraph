import { isWorkerEvent, Request, Telemetry, Worker, WorkerEnvironment } from "@alchemy.run/cloudflare";
import type { WorkerBindingProps } from "@alchemy.run/cloudflare";
import { cloudflareBatchBrokerLayer, cloudflareBrokerLayer } from "@signalgraph/adapter-cloudflare";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import { Client, messageGraph } from "../generated/index.ts";

/** Declares the orders Worker with the queue bindings supplied by the stack. */
export function ordersWorker(bindings: WorkerBindingProps) {
  return Worker(
    "Orders",
    { main: import.meta.url, compatibility: { date: "2026-08-25" }, env: bindings },
    Effect.gen(function* () {
      const worker = yield* Worker;
      const env = yield* WorkerEnvironment;

      // SignalGraph needs the native batch to acknowledge and retry each delivery.
      yield* worker.listen((event) => {
        if (!isWorkerEvent(event) || event.type !== "queue") {
          return undefined;
        }

        const batch = event.input;

        return Effect.gen(function* () {
          const client = yield* Client;
          yield* client.analytics.handle(({ payload }) =>
            Effect.logInfo("Analytics received an order", payload.orderId)
          );
          yield* client.billing.handle(({ payload }) => Effect.logInfo("Billing received an order", payload.orderId));
          yield* client.start();
        }).pipe(Effect.provide(cloudflareBatchBrokerLayer(messageGraph, env, batch)), Effect.orDie);
      });

      return {
        fetch: Effect.gen(function* () {
          const request = yield* Request;

          if (request.method !== "POST" || new URL(request.url).pathname !== "/orders") {
            return HttpServerResponse.text("Send POST /orders to publish an example order.", { status: 404 });
          }

          const client = yield* Client;
          yield* client.orderCreated.publish({ orderId: 1 });

          return HttpServerResponse.text("Order queued.", { status: 202 });
        }).pipe(Effect.provide(cloudflareBrokerLayer(messageGraph, env)), Effect.orDie)
      };
    }).pipe(Effect.provide(Telemetry()))
  );
}

/** Alchemy loads the Worker Effect at runtime with the deployed WorkerEnvironment. */
export default ordersWorker({});
