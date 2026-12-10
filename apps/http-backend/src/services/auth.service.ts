import { Prisma } from "@repo/db";
import type { LoginInput, RegisterInput } from "@repo/validators";
import { HttpError } from "../lib/http-error.ts";
import { generateToken } from "../lib/jwt.ts";
import { comparePassword, hashPassword } from "../lib/password.ts";
import { userRepo } from "../repos/user.repo.ts";

/**
 * "Jane.Doe+x@mail.com" -> "jane_doe_x", or "jane_doe_x_k3f9q2" if taken.
 * A suffix collision is near-impossible; the unique constraint catches it anyway.
 */
async function pickUsername(email: string): Promise<string> {
  const base = (email.split("@")[0] ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 20) || "player";

  if (!(await userRepo.usernameTaken(base))) return base;
  return `${base}_${Math.random().toString(36).slice(2, 8)}`;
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
      // Lost a race with a concurrent signup, or (rarely) the username suffix collided.
      if (!isUniqueViolation(e)) throw e;
      if (await userRepo.findByEmail(email)) throw new HttpError(403, "email already exists");
      throw new HttpError(409, "username clash, please try again");
    }
  },

  async login({ email, password }: LoginInput) {
    const user = await userRepo.findByEmail(email);
    if (!user) throw new HttpError(403, "email not found, please register");

    if (!(await comparePassword(password, user.passwordHash))) {
      throw new HttpError(401, "invalid password");
    }

    return generateToken({ userId: user.id, username: user.username });
  },
};
