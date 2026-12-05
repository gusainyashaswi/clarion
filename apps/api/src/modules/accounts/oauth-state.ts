import { createHash, randomBytes } from "node:crypto";
import { loadEnv } from "@clarion/shared";
import type { CookieOptions, Request, Response } from "express";

export const oauthStateLifetimeMs = 10 * 60 * 1000;
const oauthCookieName = "clarion_oauth";

export function generateState(): string {
  return randomBytes(32).toString("base64url");
}

export function generateCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function codeChallengeFromVerifier(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/api/v1/accounts/google",
    secure: loadEnv().NODE_ENV === "production",
  };
}

export function setOAuthCookie(response: Response, value: string): void {
  response.cookie(oauthCookieName, value, { ...cookieOptions(), maxAge: oauthStateLifetimeMs });
}

export function clearOAuthCookie(response: Response): void {
  response.clearCookie(oauthCookieName, cookieOptions());
}

export function readOAuthCookie(request: Request): string | undefined {
  const prefix = `${oauthCookieName}=`;
  for (const part of request.headers.cookie?.split(";") ?? []) {
    const cookie = part.trim();
    if (cookie.startsWith(prefix)) {
      try {
        return decodeURIComponent(cookie.slice(prefix.length));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
