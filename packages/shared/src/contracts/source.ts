import { z } from "zod";

export const sourceSchema = z.enum(["gmail", "google_chat"]);
export type Source = z.infer<typeof sourceSchema>;
