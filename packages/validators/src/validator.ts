import type { z } from "zod";
import { loginSchema, registerSchema } from "./auth.ts";
import {
  respondFriendRequestSchema,
  searchUsersSchema,
  sendFriendRequestSchema,
  usernameParamSchema,
} from "./friends.ts";
import { gameHistoryQuerySchema, gameIdParamSchema } from "./games.ts";

export type ValidationResult<T> = { success: true; data: T } | { success: false; message: string };

/**
 * Every shared schema plus one way to run them, so the client and server
 * report invalid input the same way. Use `Validator.getInstance()`.
 */
export class Validator {
  private static instance: Validator | null = null;

  readonly schemas = {
    auth: { register: registerSchema, login: loginSchema },
    friends: {
      sendRequest: sendFriendRequestSchema,
      respondToRequest: respondFriendRequestSchema,
      search: searchUsersSchema,
    },
    profile: { usernameParam: usernameParamSchema, gamesQuery: gameHistoryQuerySchema },
    games: { idParam: gameIdParamSchema },
  } as const;

  private constructor() {}

  static getInstance(): Validator {
    if (!Validator.instance) Validator.instance = new Validator();
    return Validator.instance;
  }

  /** Parse input; on failure, a message naming the first invalid field. */
  validate<S extends z.ZodType>(schema: S, input: unknown): ValidationResult<z.infer<S>> {
    const result = schema.safeParse(input);
    if (result.success) return { success: true, data: result.data };

    const issue = result.error.issues[0];
    const field = issue?.path.join(".");
    const message = issue?.message ?? "invalid input";
    return { success: false, message: field ? `${field}: ${message}` : message };
  }
}
