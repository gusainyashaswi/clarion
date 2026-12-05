import { z } from "zod";

export const registrationSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80).optional(),
}).strict();

export type RegistrationInput = z.infer<typeof registrationSchema>;
