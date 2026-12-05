import { Router } from "express";
import { z } from "zod";
import { requireSession } from "../auth/require-session.js";
import { runInitialSync } from "./sync.service.js";

export const syncRouter: Router = Router();

syncRouter.post("/:accountId", requireSession, async (request, response) => {
  const accountId = z.uuid().parse(request.params.accountId);
  const run = await runInitialSync({ userId: response.locals.user.id, accountId, now: new Date() });
  request.app.locals.logger.info({
    runId: run.id, messagesFetched: run.messagesFetched, messagesStored: run.messagesStored,
  }, "Initial sync succeeded");
  response.json({ run });
});
