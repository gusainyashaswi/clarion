import { AppError } from "../../errors/app-error.js";
import {
  createSession,
  createUserWithProfile,
  findActiveSessionByTokenHash,
  findUserByEmail,
  findUserForLogin,
  revokeSession,
} from "./auth.repository.js";
import { emailSchema, type RegistrationInput } from "./auth.validation.js";
import { hashPassword, verifyPassword } from "./password.js";

import { generateSessionToken, hashSessionToken } from "./session-token.js";

const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
// Fixed for the life of the process, with the same cost as a registered password.
const dummyPasswordHash = hashPassword(generateSessionToken());

function emailTaken() {
  return new AppError("Email already registered", 409, "EMAIL_TAKEN", true);
}

export async function registerUser({ email, password, displayName }: RegistrationInput) {
  if (await findUserByEmail(email)) {
    throw emailTaken();
  }

  const passwordHash = await hashPassword(password);
  try {
    return await createUserWithProfile({ email, passwordHash, displayName });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      throw emailTaken();
    }
    // Prisma errors can contain write arguments. Keep credentials out of logs and responses.
    throw new Error("Registration failed");
  }
}

export async function loginUser(email: string, password: string, now: Date) {
  const account = await findUserForLogin(emailSchema.parse(email));
  const matches = await verifyPassword(password, account?.passwordHash ?? await dummyPasswordHash);
  if (!account?.passwordHash || !matches) {
    throw new AppError("Invalid email or password", 401, "INVALID_CREDENTIALS", true);
  }

  const { id, email: userEmail, displayName, createdAt } = account;
  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + sessionLifetimeMs);
  await createSession({ userId: id, tokenHash: hashSessionToken(token), expiresAt });
  return { token, expiresAt, user: { id, email: userEmail, displayName, createdAt } };
}

export async function logoutSession(token: string, now: Date): Promise<void> {
  const session = await findActiveSessionByTokenHash(hashSessionToken(token), now);
  if (session) {
    await revokeSession(session.id, now);
  }
}

export async function getCurrentUser(token: string, now: Date) {
  const session = await findActiveSessionByTokenHash(hashSessionToken(token), now);
  return session?.user ?? null;
}
