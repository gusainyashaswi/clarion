import { loadEnv, type createLogger } from "@clarion/shared";
import { Router } from "express";
import { AppError } from "../../errors/app-error.js";
import { invalidOAuthState, startGoogleConnect, validateGoogleConnectState } from "../accounts/accounts.service.js";
import { exchangeCodeForTokens, fetchGoogleProfile } from "../accounts/google-oauth.js";
import { clearOAuthCookie, readOAuthCookie, setOAuthCookie } from "../accounts/oauth-state.js";
import { encryptToken } from "../accounts/token-crypto.js";
import { requireSession } from "../auth/require-session.js";
import { resolveSelectedSpaces } from "./chat-spaces.js";
import { runChatSync } from "./chat-sync.js";

export const chatReadScopes = [
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly",
] as const;

async function saveChatConnection({
  userId, externalAccountId, email, grantedScopes, encryptedRefreshToken, accessToken, names, logger,
}: {
  userId: string;
  externalAccountId: string;
  email: string;
  grantedScopes: string[];
  encryptedRefreshToken: string;
  accessToken: string;
  names: readonly string[];
  logger: ReturnType<typeof createLogger>;
}) {
  const selections = await resolveSelectedSpaces({ accessToken, names });
  const matched = selections.filter((selection) => selection.status === "MATCHED");
  const counts = {
    configured: selections.length,
    matched: matched.length,
    notFound: selections.filter((selection) => selection.status === "NOT_FOUND").length,
    ambiguous: selections.filter((selection) => selection.status === "AMBIGUOUS").length,
  };

  try {
    const { prisma } = await import("@clarion/database");
    const identity = { userId, provider: "chat" as const, externalAccountId };
    const profile = { email, grantedScopes, status: "active" as const };
    await prisma.$transaction(async (transaction) => {
      const account = await transaction.connectedAccount.upsert({
        where: { userId_provider_externalAccountId: identity },
        create: { ...identity, ...profile },
        update: profile,
        select: { id: true },
      });
      const connectedAccountId = account.id;
      await transaction.oAuthCredential.upsert({
        where: { connectedAccountId },
        create: { connectedAccountId, encryptedRefreshToken },
        update: { encryptedRefreshToken, keyVersion: 1 },
      });
      await transaction.syncCheckpoint.upsert({
        where: { connectedAccountId },
        create: { connectedAccountId },
        update: {},
      });
      await transaction.chatSpaceSelection.updateMany({
        where: { connectedAccountId, externalSpaceId: { notIn: matched.map((space) => space.externalSpaceId) } },
        data: { enabled: false },
      });
      for (const { externalSpaceId, displayName } of matched) {
        await transaction.chatSpaceSelection.upsert({
          where: { connectedAccountId_externalSpaceId: { connectedAccountId, externalSpaceId } },
          create: { connectedAccountId, externalSpaceId, displayName, enabled: true },
          update: { displayName, enabled: true },
        });
      }
    });
  } catch {
    throw new AppError("Could not save Google Chat connection", 500, "OAUTH_STORAGE_FAILED", false);
  }

  logger.info(counts, "Google Chat space selection resolved");
  return { grantedScopeCount: grantedScopes.length, ...counts };
}

export const chatRedirectUri = "http://localhost:8787/callback";
const chatCookie = { name: "clarion_chat_oauth", path: "/" };

export const chatRouter: Router = Router();

chatRouter.get("/connect", requireSession, (_request, response) => {
  const { authorizationUrl, cookieValue } = startGoogleConnect(response.locals.user.id, {
    scopes: chatReadScopes, redirectUri: chatRedirectUri,
  });
  setOAuthCookie(response, cookieValue, chatCookie);
  response.redirect(302, authorizationUrl);
});

chatRouter.get("/callback", requireSession, async (request, response) => {
  clearOAuthCookie(response, chatCookie);
  response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const { code, state, error } = request.query;
  if (error !== undefined) {
    throw new AppError("Google authorization denied", 400, "OAUTH_DENIED", true);
  }
  if (typeof code !== "string" || !code || typeof state !== "string" || !state) {
    throw invalidOAuthState();
  }

  const userId = response.locals.user.id;
  const { key, codeVerifier } = validateGoogleConnectState({
    userId, state, cookieValue: readOAuthCookie(request, chatCookie),
  });
  const tokens = await exchangeCodeForTokens({ code, codeVerifier, redirectUri: chatRedirectUri });
  const grantedScopes = [...new Set(tokens.scope?.split(/\s+/).filter(Boolean) ?? [])];
  if (!chatReadScopes.every((scope) => grantedScopes.includes(scope))) {
    throw new AppError("Google Chat read access was not granted", 400, "OAUTH_SCOPE_MISSING", true);
  }
  if (!tokens.refresh_token) {
    throw new AppError("Reconnect and grant consent to enable offline access", 400, "OAUTH_NO_REFRESH_TOKEN", true);
  }
  const profile = await fetchGoogleProfile(tokens.access_token);
  if (!profile.email_verified) {
    throw new AppError("Google email address is unverified", 400, "OAUTH_EMAIL_UNVERIFIED", true);
  }

  const result = await saveChatConnection({
    userId, externalAccountId: profile.sub, email: profile.email, grantedScopes,
    encryptedRefreshToken: encryptToken(tokens.refresh_token, key), accessToken: tokens.access_token,
    names: loadEnv().CHAT_SPACE_NAMES, logger: request.app.locals.logger,
  });
  response.json(result);
});

chatRouter.post("/sync", requireSession, async (_request, response) => {
  const run = await runChatSync({ userId: response.locals.user.id, now: new Date() });
  response.json(run);
});
