import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";
import {
  completeGoogleConnect, disconnectAccount, invalidOAuthState, listConnectedAccounts, startGoogleConnect,
} from "./accounts.service.js";
import { listAccountTokenTimestamps } from "./accounts.repository.js";
import { clearOAuthCookie, readOAuthCookie, setOAuthCookie } from "./oauth-state.js";
import { tokenExpiryStatus } from "./token-expiry.js";

export const accountsRouter: Router = Router();

accountsRouter.get("/google/connect", requireSession, (_request, response) => {
  const { authorizationUrl, cookieValue } = startGoogleConnect(response.locals.user.id);
  setOAuthCookie(response, cookieValue);
  response.redirect(302, authorizationUrl);
});

accountsRouter.get("/google/callback", (request, response, next) => {
  clearOAuthCookie(response);
  const { code, state, error } = request.query;
  if (error !== undefined) {
    throw new AppError("Google authorization denied", 400, "OAUTH_DENIED", true);
  }
  if (typeof code !== "string" || !code || typeof state !== "string" || !state) {
    throw invalidOAuthState();
  }
  next();
}, requireSession, async (request, response) => {
  const { code, state } = request.query;
  const account = await completeGoogleConnect({
    userId: response.locals.user.id,
    code: String(code),
    state: String(state),
    cookieValue: readOAuthCookie(request),
  });
  request.app.locals.logger.info({ accountId: account.id }, "Google account connected");
  response.json({ account });
});

accountsRouter.get("/", requireSession, async (_request, response) => {
  const accounts = await listConnectedAccounts(response.locals.user.id);
  response.json({ accounts });
});

accountsRouter.get("/token-status", requireSession, async (_request, response) => {
  const now = new Date();
  try {
    const accounts = await listAccountTokenTimestamps(response.locals.user.id);
    response.set("Cache-Control", "no-store").json({
      accounts: accounts.map(({ provider, status, credential }) => ({
        provider, status,
        ...(credential
          ? tokenExpiryStatus({ credentialCreatedAt: credential.createdAt, now })
          : { daysIssued: null, daysRemaining: null, state: "unknown" }),
      })),
    });
  } catch {
    throw new AppError("Could not load token expiry status", 500, "INTERNAL_ERROR", false);
  }
});

accountsRouter.delete("/:id", requireSession, async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  await disconnectAccount(response.locals.user.id, id, new Date());
  response.status(204).end();
});
