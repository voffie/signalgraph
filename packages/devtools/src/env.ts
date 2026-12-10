import { defineEnvVars } from "@sveltejs/kit/env";

export const variables = defineEnvVars({
  DATABASE_PATH: {
    description: "Absolute path to the devtools SQLite file, set by the launcher",
    schema: (value) => value || (import.meta.env.DEV ? ".signalgraph/devtools.db" : undefined)
  }
});
