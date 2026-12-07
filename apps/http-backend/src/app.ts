import cors from "cors";
import express from "express";
import { env } from "./lib/env.ts";
import { sendSuccess } from "./lib/response.ts";
import { router } from "./handlers/index.ts";
import { errorHandler, notFound } from "./middlewares/error.ts";

export const app = express();

app.disable("x-powered-by");
app.use(cors({ origin: env.CORS_ORIGINS }));
app.use(express.json({ limit: "100kb" }));

app.get("/health", (_req, res) => {
  sendSuccess(res, "ok");
});

app.use("/api/v1", router);

app.use(notFound);
app.use(errorHandler);
