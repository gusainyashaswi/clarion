import { fileURLToPath } from "node:url";

export default {
  test: {
    setupFiles: [fileURLToPath(new URL("../../tests/load-local-env.mts", import.meta.url))],
  },
};
