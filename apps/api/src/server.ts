import { createServer } from "node:http";
import { loadEnv } from "@clarion/shared";
import { createApp } from "./app.js";
import { chatRedirectUri } from "./modules/chat/chat-connect.js";

let env;
try {
  env = loadEnv();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const app = createApp({ env });
const server = app.listen(env.PORT, () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    app.locals.logger.info({ port: address.port }, `API listening on port ${address.port}`);
  }
});

if (env.NODE_ENV === "development" && env.CHAT_SPACE_NAMES.length) {
  const callbackUrl = new URL(chatRedirectUri);
  const listener = createServer((request, response) => {
    const url = new URL(request.url ?? "/", callbackUrl);
    if (request.method !== "GET" || request.headers.host !== callbackUrl.host || url.pathname !== callbackUrl.pathname) {
      response.writeHead(404).end();
      return;
    }
    request.url = `/api/v1/chat/callback${url.search}`;
    app(request, response);
  });
  listener.on("error", () => app.locals.logger.error("Google Chat callback listener could not start"));
  listener.listen(Number(callbackUrl.port), "127.0.0.1");
}
