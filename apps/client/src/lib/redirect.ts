export const DASHBOARD = "/home";

/**
 * A `?redirect=` value we're willing to follow: a same-origin path only.
 * Anything else (absolute URLs, `//host`, `/\host`, the landing page itself) goes to the dashboard.
 */
export function safeRedirect(raw: string | null | undefined): string {
  if (!raw) return DASHBOARD;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return DASHBOARD;
  if (raw === "/" || raw.startsWith("/?")) return DASHBOARD;
  return raw;
}

/** Landing page URL that brings the user back to `path` after signing in. */
export const loginUrl = (path: string) => (path === DASHBOARD ? "/" : `/?redirect=${encodeURIComponent(path)}`);
