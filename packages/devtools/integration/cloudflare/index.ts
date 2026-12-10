import { fileURLToPath } from "node:url";

import { D1, Worker } from "@alchemy.run/cloudflare";
import { Effect } from "effect";

const workerEntry = fileURLToPath(new URL("./worker/index.js", import.meta.url));
const assetsDirectory = fileURLToPath(new URL("./client/", import.meta.url));
const migrations = fileURLToPath(new URL("../../migrations/", import.meta.url));

/** Declares a Devtools Worker and its D1 settings database in the caller's Alchemy stack. */
export function devtoolsWorker() {
  return Effect.gen(function* () {
    const db = yield* D1.Database("SignalGraphDevtoolsSettings", { migrations });

    return yield* Worker("SignalGraphDevtools", {
      main: workerEntry,
      bundle: false,
      compatibility: { flags: ["nodejs_compat"] },
      assets: assetsDirectory,
      env: { DEVTOOLS_DB: db }
    });
  });
}
