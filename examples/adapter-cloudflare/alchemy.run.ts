/// <reference types="@cloudflare/workers-types" />

import { providers, Worker } from "@alchemy.run/cloudflare";
import type { InferEnv } from "@alchemy.run/cloudflare";
import { declareCloudflareQueues } from "@signalgraph/adapter-cloudflare/alchemy";
import type { DeclaredCloudflareQueues } from "@signalgraph/adapter-cloudflare/alchemy";
import { localState, Stack } from "alchemy";
import { Effect } from "effect";

import { messageGraph } from "./generated/index.ts";

const ordersWorker = (queues: DeclaredCloudflareQueues) =>
  Worker("Orders", {
    main: "./src/worker.ts",
    env: { ...queues.workerBindings }
  });

/** Runtime binding types inferred from the application's own Worker declaration. */
export type WorkerEnv = InferEnv<ReturnType<typeof ordersWorker>>;

/** Deploys the example application's Worker and its SignalGraph queues. */
export default Stack(
  "SignalGraphCloudflareExample",
  { providers: providers(), state: localState() },
  Effect.gen(function* () {
    // Alchemy reserves the stack's typed failure channel for configuration errors.
    const queues = yield* declareCloudflareQueues(messageGraph).pipe(Effect.orDie);

    const worker = yield* ordersWorker(queues);

    yield* queues.attachConsumers(worker);

    return { url: worker.url };
  })
);
