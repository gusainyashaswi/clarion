import { Router } from "express";
import { z } from "zod";
import { requireSession } from "../auth/require-session.js";
import { runSync } from "./sync.service.js";

export const syncRouter: Router = Router();

syncRouter.post("/:accountId", requireSession, async (request, response) => {
  const accountId = z.uuid().parse(request.params.accountId);
  const { run, path } = await runSync({ userId: response.locals.user.id, accountId, now: new Date() });
  request.app.locals.logger.info({
    runId: run.id, path, messagesFetched: run.messagesFetched, messagesStored: run.messagesStored,
  }, "Gmail sync succeeded");
  response.json({ run });
});
