import { Validator } from "@repo/validators";
import type { z } from "zod";
import { HttpError } from "./http-error.ts";

const validator = Validator.getInstance();

/** Shared schemas, grouped by feature. */
export const schemas = validator.schemas;

/** Parse request input; throws a 400 HttpError when invalid. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = validator.validate(schema, input);
  if (!result.success) throw new HttpError(400, result.message);
  return result.data;
}
