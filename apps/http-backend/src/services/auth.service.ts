import { Prisma } from "@repo/db";
import type { LoginInput, RegisterInput } from "@repo/validators";
import { HttpError } from "../lib/http-error.ts";
import { generateToken } from "../lib/jwt.ts";
import { comparePassword, hashPassword } from "../lib/password.ts";
import { userRepo } from "../repos/user.repo.ts";

/** "Jane.Doe+x@mail.com" -> "jane_doe_x"; adds a numeric suffix if taken. */
async function pickUsername(email: string): Promise<string> {
  const base = (email.split("@")[0] ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 20) || "player";

  if (!(await userRepo.usernameTaken(base))) return base;
  for (let i = 0; i < 5; i++) {
    const candidate = `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await userRepo.usernameTaken(candidate))) return candidate;
  }
  return `${base}${Date.now().toString(36)}`;
}

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export const authService = {
  async register({ email, password }: RegisterInput) {
    if (await userRepo.findByEmail(email)) throw new HttpError(403, "email already exists");

    const passwordHash = await hashPassword(password);
    const username = await pickUsername(email);

    try {
      await userRepo.create({ email, username, passwordHash });
    } catch (e) {
      // Lost a race with a concurrent signup for the same email/username.
      if (isUniqueViolation(e)) throw new HttpError(403, "email already exists");
      throw e;
    }
  },

  async login({ email, password }: LoginInput) {
    const user = await userRepo.findByEmail(email);
    if (!user) throw new HttpError(403, "email not found, please register");

    if (!(await comparePassword(password, user.passwordHash))) {
      throw new HttpError(401, "invalid password");
    }

    return generateToken({ userId: user.id });
  },
};
