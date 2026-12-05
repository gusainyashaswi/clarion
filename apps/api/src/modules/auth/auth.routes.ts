import { Router } from "express";
import { registerUser } from "./auth.service.js";
import { registrationSchema } from "./auth.validation.js";

export const authRouter: Router = Router();

authRouter.post("/register", async (request, response) => {
  const input = registrationSchema.parse(request.body);
  const user = await registerUser(input);
  response.status(201).json({ user });
});
