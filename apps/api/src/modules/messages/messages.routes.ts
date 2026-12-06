import { Router } from "express";
import { requireSession } from "../auth/require-session.js";
import { summarizeMessagesForUser } from "./messages.repository.js";

export const messagesRouter: Router = Router();

messagesRouter.get("/summary", requireSession, async (_request, response) => {
  const summary = await summarizeMessagesForUser(response.locals.user.id);
  response.json({ summary });
});
