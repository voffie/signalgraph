import { providers } from "@alchemy.run/cloudflare";
import { declareCloudflareQueues } from "@signalgraph/adapter-cloudflare/alchemy";
import { devtoolsWorker } from "@signalgraph/devtools/cloudflare";
import { localState, Stack } from "alchemy";
import { Effect } from "effect";

import { messageGraph } from "./generated/index.ts";
import { ordersWorker } from "./src/worker.ts";

/** Deploys the orders Worker, its SignalGraph queues, and Devtools. */
export default Stack(
  "SignalGraphCloudflareExample",
  { providers: providers(), state: localState() },
  Effect.gen(function* () {
    // Alchemy reserves the stack's typed failure channel for configuration errors.
    const queues = yield* declareCloudflareQueues(messageGraph).pipe(Effect.orDie);

    const worker = yield* ordersWorker(queues.workerBindings);

    yield* queues.attachConsumers(worker);

    const devtools = yield* devtoolsWorker();

    return { url: worker.url, devtoolsUrl: devtools.url };
  })
);
