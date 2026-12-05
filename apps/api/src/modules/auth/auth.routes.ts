import { Router } from "express";
import { loginUser, logoutSession, registerUser } from "./auth.service.js";
import { loginSchema, registrationSchema } from "./auth.validation.js";

import { requireSession } from "./require-session.js";
import { clearSessionCookie, readSessionCookie, setSessionCookie } from "./session-cookie.js";

export const authRouter: Router = Router();

authRouter.post("/register", async (request, response) => {
  const input = registrationSchema.parse(request.body);
  const user = await registerUser(input);
  response.status(201).json({ user });
});

authRouter.post("/login", async (request, response) => {
  const { email, password } = loginSchema.parse(request.body);
  const { token, expiresAt, user } = await loginUser(email, password, new Date());
  setSessionCookie(response, token, expiresAt);
  request.app.locals.logger.info({ userId: user.id }, "Login succeeded");
  response.status(200).json({ user });
});

authRouter.post("/logout", async (request, response) => {
  const token = readSessionCookie(request);
  if (token) {
    await logoutSession(token, new Date());
  }
  clearSessionCookie(response);
  response.status(204).end();
});

authRouter.get("/me", requireSession, (_request, response) => {
  response.json({ user: response.locals.user });
});
