import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app } from "http-backend/app";

export type ApiResponse<T = any> = { status: number; body: { success: boolean; message: string; data?: T } };

/** Boots the real express app on a random port; call `stop()` in afterAll. */
export async function startServer() {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function request<T = any>(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown; rawBody?: string } = {},
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined || opts.rawBody !== undefined) headers["content-type"] = "application/json";
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const res = await fetch(base + path, {
      method,
      headers,
      body: opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    });
    return { status: res.status, body: (await res.json()) as ApiResponse<T>["body"] };
  }

  return {
    base,
    get: <T = any>(path: string, token?: string) => request<T>("GET", path, { token }),
    post: <T = any>(path: string, body: unknown, token?: string) => request<T>("POST", path, { body, token }),
    patch: <T = any>(path: string, body: unknown, token?: string) => request<T>("PATCH", path, { body, token }),
    raw: request,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type TestServer = Awaited<ReturnType<typeof startServer>>;
