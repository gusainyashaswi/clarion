import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Env } from "@clarion/shared";
import type { Express } from "express";

export function registerDevPage(app: Express, env: Pick<Env, "NODE_ENV">): void {
  if (env.NODE_ENV !== "development") {
    return;
  }

  const html = readFileSync(resolve(__dirname, "../../public/dev.html"), "utf8");
  app.get("/dev", (_request, response) => {
    response.type("html").send(html);
  });
}
