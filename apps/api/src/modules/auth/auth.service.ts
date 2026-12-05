import { AppError } from "../../errors/app-error.js";
import { createUserWithProfile, findUserByEmail } from "./auth.repository.js";
import type { RegistrationInput } from "./auth.validation.js";
import { hashPassword } from "./password.js";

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
