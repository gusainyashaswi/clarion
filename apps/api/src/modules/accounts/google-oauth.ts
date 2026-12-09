import { loadEnv } from "@clarion/shared";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";

const authorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const userInfoEndpoint = "https://openidconnect.googleapis.com/v1/userinfo";
export const gmailReadonlyScope = "https://www.googleapis.com/auth/gmail.readonly";

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

const profileSchema = z.object({
  sub: z.string().min(1),
  email: z.string().trim().toLowerCase().email(),
  email_verified: z.boolean(),
});

export function buildAuthorizationUrl({
  state, codeChallenge, scopes = [gmailReadonlyScope], redirectUri,
}: { state: string; codeChallenge: string; scopes?: readonly string[]; redirectUri?: string }): string {
  const env = loadEnv();
  const url = new URL(authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri ?? env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...scopes].join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export async function exchangeCodeForTokens(
  { code, codeVerifier, redirectUri }: { code: string; codeVerifier: string; redirectUri?: string },
  fetcher: typeof fetch = globalThis.fetch,
) {
  const env = loadEnv();
  try {
    const response = await fetcher(tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri ?? env.GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
      }),
      redirect: "error",
    });
    if (response.ok) {
      return tokenSchema.parse(await response.json());
    }
  } catch {
    // Upstream errors and bodies can contain OAuth credentials.
  }
  throw new AppError("Google token exchange failed", 502, "OAUTH_TOKEN_EXCHANGE_FAILED", true);
}

export async function fetchGoogleProfile(accessToken: string, fetcher: typeof fetch = globalThis.fetch) {
  try {
    const response = await fetcher(userInfoEndpoint, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "error",
    });
    if (response.ok) {
      return profileSchema.parse(await response.json());
    }
  } catch {
    // Avoid forwarding upstream details that could include credentials.
  }
  throw new AppError("Google profile lookup failed", 502, "OAUTH_PROFILE_FAILED", true);
}

const revocationEndpoint = "https://oauth2.googleapis.com/revoke";
const refreshedTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});

export async function revokeGoogleToken(token: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  try {
    const response = await fetchImpl(revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      redirect: "error",
    });
    if (response.ok) {
      return;
    }
    if (response.status === 400) {
      const result = z.object({
        error: z.string(),
        error_description: z.string().optional(),
      }).safeParse(await response.json());
      if (result.success && (
        result.data.error === "invalid_token" ||
        (result.data.error === "invalid_request" &&
          result.data.error_description === "Token expired or revoked")
      )) {
        return;
      }
    }
  } catch {
    // Never propagate errors that may contain the request body or token.
  }
  throw new AppError("Google token revocation failed", 502, "REVOCATION_FAILED", true);
}

export async function refreshAccessToken(refreshToken: string, fetchImpl: typeof fetch = globalThis.fetch) {
  const env = loadEnv();
  try {
    const response = await fetchImpl(tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      redirect: "error",
    });
    if (response.ok) {
      const token = refreshedTokenSchema.parse(await response.json());
      return { accessToken: token.access_token, expiresInSeconds: token.expires_in };
    }
  } catch {
    // Never propagate upstream credential data.
  }
  throw new AppError("Google token refresh failed", 502, "OAUTH_REFRESH_FAILED", true);
}
