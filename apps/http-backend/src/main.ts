import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import { env } from "./lib/env.ts";
import { app } from "./app.ts";

function startServer() {
  app.listen(env.PORT, () => console.log(`[http] worker ${process.pid} listening on :${env.PORT}`));
}

// One worker per core in production; a single process in dev (keeps --watch simple).
if (env.NODE_ENV === "production" && cluster.isPrimary) {
  // Unlike os.cpus().length, this is never 0 (cpus() can return [] in some containers).
  const workers = availableParallelism();
  console.log(`[http] primary ${process.pid} forking ${workers} workers`);
  for (let i = 0; i < workers; i++) cluster.fork();

  cluster.on("exit", (worker, code, signal) => {
    console.error(`[http] worker ${worker.process.pid} died (${signal ?? code}), restarting`);
    cluster.fork();
  });
} else {
  startServer();
}
