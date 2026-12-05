export const oauthTestEnv = {
  GOOGLE_CLIENT_ID: "google-client.example.test",
  GOOGLE_CLIENT_SECRET: "fixture-only",
  GOOGLE_REDIRECT_URI: "http://localhost:3000/api/v1/accounts/google/callback",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
};
