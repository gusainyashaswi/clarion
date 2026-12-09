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

function cookieOptions(path: string): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path,
    secure: loadEnv().NODE_ENV === "production",
  };
}

type OAuthCookie = { name: string; path: string };
const googleCookie = { name: oauthCookieName, path: "/api/v1/accounts/google" };

export function setOAuthCookie(response: Response, value: string, cookie: OAuthCookie = googleCookie): void {
  response.cookie(cookie.name, value, { ...cookieOptions(cookie.path), maxAge: oauthStateLifetimeMs });
}

export function clearOAuthCookie(response: Response, cookie: OAuthCookie = googleCookie): void {
  response.clearCookie(cookie.name, cookieOptions(cookie.path));
}

export function readOAuthCookie(request: Request, cookie: OAuthCookie = googleCookie): string | undefined {
  const prefix = `${cookie.name}=`;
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
