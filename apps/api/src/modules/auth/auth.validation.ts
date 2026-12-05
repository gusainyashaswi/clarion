import { z } from "zod";

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export const registrationSchema = z.object({
  email: emailSchema,
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80).optional(),
}).strict();

export type RegistrationInput = z.infer<typeof registrationSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
}).strict();
