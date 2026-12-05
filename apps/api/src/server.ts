import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const server = createApp().listen(port, () => {
  const address = server.address();
  if (address && typeof address !== "string") {
    console.log(`API listening on port ${address.port}`);
  }
});
