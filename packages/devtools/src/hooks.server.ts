import { building } from "$app/env";

import { settingsDatabase } from "#lib/server/db/index.js";

export const init = () => {
  if (!building) {
    settingsDatabase.initialize();
  }
};
