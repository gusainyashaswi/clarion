import { z } from "zod";

// Blank entries in .env.example behave the same as unset entries.
const emptyToUndefined = (value: unknown) => value === "" ? undefined : value;
const optionalAiValue = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1),
  GOOGLE_CLIENT_ID: z.string().trim().min(1),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(1),
  GOOGLE_REDIRECT_URI: z.url(),
  CHAT_SPACE_NAMES: z.string().default("").transform((value) => value.split(",").map((name) => name.trim()).filter(Boolean)),
  TOKEN_ENCRYPTION_KEY: z.base64().refine(
    (value) => Buffer.from(value, "base64").length === 32,
    "Expected a base64-encoded 32-byte key",
  ),
  SYNC_INITIAL_WINDOW_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  AI_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["local", "gemini"]).default("local")),
  OLLAMA_BASE_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:11434")),
  OLLAMA_MODEL: optionalAiValue,
  OLLAMA_THINK: z.enum(["on", "off"]).default("off"),
  GEMINI_API_KEY: optionalAiValue,
  GEMINI_MODEL: optionalAiValue,
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).optional(),
}).superRefine((env, context) => {
  const required = env.AI_PROVIDER === "local" ? ["OLLAMA_MODEL"] as const : ["GEMINI_API_KEY", "GEMINI_MODEL"] as const;
  for (const name of required) {
    if (!env[name]) {
      context.addIssue({ code: "custom", path: [name], message: "Required for the selected AI provider" });
    }
  }
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(problems.join("\n"));
  }
  return result.data;
}
