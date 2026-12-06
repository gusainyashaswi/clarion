import { z } from "zod";

export const CATEGORIES = [
  "event", "opportunity", "scholarship", "action_required", "important_update",
  "academic", "financial", "promotional", "general",
] as const;

export const categorySchema = z.enum(CATEGORIES);
export type Category = z.infer<typeof categorySchema>;
