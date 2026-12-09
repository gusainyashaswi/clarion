import { timingSafeEqual } from "node:crypto";
import { loadEnv } from "@clarion/shared";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import {
  findAccountForUser, listAccountsForUser, loadEncryptedRefreshToken, markAccountDisconnected,
  upsertGoogleAccount,
} from "./accounts.repository.js";
import {
  buildAuthorizationUrl, exchangeCodeForTokens, fetchGoogleProfile, gmailReadonlyScope,
  refreshAccessToken, revokeGoogleToken,
} from "./google-oauth.js";
import {
  codeChallengeFromVerifier, generateCodeVerifier, generateState, oauthStateLifetimeMs,
} from "./oauth-state.js";
import { decryptToken, encryptToken } from "./token-crypto.js";

const stateSchema = z.object({
  userId: z.uuid(),
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().int(),
});

export function invalidOAuthState(): AppError {
  return new AppError("Invalid OAuth state", 400, "OAUTH_STATE_INVALID", true);
}

export function startGoogleConnect(
  userId: string,
  options?: { scopes: readonly string[]; redirectUri: string },
) {
  const key = Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64");
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  const cookieValue = encryptToken(JSON.stringify({
    userId, state, codeVerifier, expiresAt: Date.now() + oauthStateLifetimeMs,
  }), key);
  const authorizationUrl = buildAuthorizationUrl({
    state, codeChallenge: codeChallengeFromVerifier(codeVerifier), ...options,
  });
  return { authorizationUrl, cookieValue };
}

export function validateGoogleConnectState({
  userId, state, cookieValue,
}: { userId: string; state: string; cookieValue?: string }) {
  const key = Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64");
  if (!cookieValue) {
    throw invalidOAuthState();
  }

  let stored: z.infer<typeof stateSchema>;
  try {
    stored = stateSchema.parse(JSON.parse(decryptToken(cookieValue, key)));
  } catch {
    throw invalidOAuthState();
  }
  const supplied = Buffer.from(state);
  const expected = Buffer.from(stored.state);
  if (stored.userId !== userId || stored.expiresAt <= Date.now() ||
      supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw invalidOAuthState();
  }

  return { key, codeVerifier: stored.codeVerifier };
}

export async function completeGoogleConnect({
  userId, code, state, cookieValue,
}: { userId: string; code: string; state: string; cookieValue?: string }) {
  const { key, codeVerifier } = validateGoogleConnectState({ userId, state, cookieValue });
  const tokens = await exchangeCodeForTokens({ code, codeVerifier });
  if (!tokens.refresh_token) {
    throw new AppError("Reconnect and grant consent to enable offline access", 400, "OAUTH_NO_REFRESH_TOKEN", true);
  }
  const grantedScopes = tokens.scope?.split(/\s+/).filter(Boolean) ?? [];
  if (!grantedScopes.includes(gmailReadonlyScope)) {
    throw new AppError("Gmail read access was not granted", 400, "OAUTH_SCOPE_MISSING", true);
  }

  const profile = await fetchGoogleProfile(tokens.access_token);
  if (!profile.email_verified) {
    throw new AppError("Google email address is unverified", 400, "OAUTH_EMAIL_UNVERIFIED", true);
  }

  try {
    return await upsertGoogleAccount({
      userId, externalAccountId: profile.sub, email: profile.email, grantedScopes,
      encryptedRefreshToken: encryptToken(tokens.refresh_token, key),
    });
  } catch {
    // Prisma errors can include write arguments. Never propagate credential data.
    throw new AppError("Could not save Google account", 500, "OAUTH_STORAGE_FAILED", false);
  }
}

export async function listConnectedAccounts(userId: string) {
  return listAccountsForUser(userId);
}

async function requireOwnedAccount(userId: string, accountId: string) {
  const account = await findAccountForUser(userId, accountId);
  if (!account) {
    throw new AppError("Connected account not found", 404, "ACCOUNT_NOT_FOUND", true);
  }
  return account;
}

async function readRefreshToken(accountId: string) {
  try {
    const ciphertext = await loadEncryptedRefreshToken(accountId);
    if (ciphertext) {
      const key = Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64");
      return { ciphertext, refreshToken: decryptToken(ciphertext, key) };
    }
  } catch {
    // Stored credentials and decryption errors must not reach the logs.
  }
  throw new AppError("Stored credential could not be read", 500, "CREDENTIAL_UNREADABLE", false);
}

export async function disconnectAccount(userId: string, accountId: string, now: Date): Promise<void> {
  const account = await requireOwnedAccount(userId, accountId);
  if (account.status === "disconnected") {
    return;
  }

  const { ciphertext, refreshToken } = await readRefreshToken(account.id);
  await revokeGoogleToken(refreshToken);
  try {
    await markAccountDisconnected(account.id, now, ciphertext);
  } catch {
    throw new AppError("Could not update the disconnected account", 500, "OAUTH_STORAGE_FAILED", false);
  }
}

export async function getFreshAccessToken(userId: string, accountId: string, now: Date) {
  const account = await requireOwnedAccount(userId, accountId);
  if (account.status !== "active") {
    throw new AppError("Connected account is inactive", 409, "ACCOUNT_INACTIVE", true);
  }

  const { refreshToken } = await readRefreshToken(account.id);
  const { accessToken, expiresInSeconds } = await refreshAccessToken(refreshToken);
  return { accessToken, expiresAt: new Date(now.getTime() + expiresInSeconds * 1000) };
}
