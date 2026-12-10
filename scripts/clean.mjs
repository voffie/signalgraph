import { globSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

const directories = [
  root,
  ...globSync(["packages/*/", "packages/adapter/*/", "apps/*/", "examples/*/"], { cwd: root }).map((dir) =>
    join(root, dir)
  )
];

const buildDirectories = ["build", "dist", "coverage", ".astro", ".svelte-kit", ".wrangler"];

for (const directory of directories) {
  const buildInfoFiles = globSync("*.tsbuildinfo", { cwd: directory });

  for (const artifact of [...buildDirectories, ".tsbuildinfo", ...buildInfoFiles]) {
    rmSync(join(directory, artifact), { recursive: true, force: true });
  }
}
