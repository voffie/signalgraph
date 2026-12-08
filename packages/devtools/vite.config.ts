import { cpSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import cfAdapter from "@sveltejs/adapter-cloudflare";
import nodeAdapter from "@sveltejs/adapter-node";
import type { Builder } from "@sveltejs/kit";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { Config, Effect } from "effect";
import { defineConfig } from "vite";

const buildEnv = Config.Literals(["node", "cloudflare"], "BUILD_ENVIRONMENT").pipe(
  Config.withDefault("node"),
  Effect.runSync
);

function selectAdapter() {
  switch (buildEnv) {
    case "node":
      return nodeAdapter({
        precompress: false
      });
    case "cloudflare": {
      const adapter = cfAdapter();

      return {
        ...adapter,
        async adapt(builder: Builder) {
          await adapter.adapt(builder);
          const adapterOutput = builder.getBuildDirectory("cloudflare");
          const packageOutput = fileURLToPath(new URL("./dist/cloudflare/", import.meta.url));

          for (const directory of ["worker", "client"]) {
            const destination = join(packageOutput, directory);

            rmSync(destination, { recursive: true, force: true });
            cpSync(join(adapterOutput, directory), destination, {
              recursive: true,
              filter: (source) => basename(source) !== ".dev.vars"
            });
          }
        }
      };
    }
  }
}

export default defineConfig({
  resolve: {
    alias:
      buildEnv === "cloudflare"
        ? {
            "#settings-database": fileURLToPath(new URL("./src/lib/server/db/d1.ts", import.meta.url))
          }
        : {}
  },
  plugins: [
    tailwindcss(),
    sveltekit({
      compilerOptions: {
        // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
        runes: ({ filename }) => (filename.split(/[/\\]/).includes("node_modules") ? undefined : true),
        experimental: {
          async: true
        }
      },

      adapter: selectAdapter()
    })
  ],
  ssr: {
    noExternal: ["bits-ui", "svelte-sonner"]
  }
});
