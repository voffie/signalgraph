declare module "cloudflare:workers" {
  import type { D1Database } from "@cloudflare/workers-types";

  export const env: { DEVTOOLS_DB: D1Database };
}
