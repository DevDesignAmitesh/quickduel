/** Hosts that are this machine, a docker-compose service, or a reserved test name. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOCAL_HOSTS.has(h) || h.endsWith(".localhost") || h.endsWith(".test") || /^127\./.test(h);
}

/** ws://localhost:8080 and friends. Anything unparsable counts as not local. */
export function isLocalUrl(url: string): boolean {
  try {
    return isLocalHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * A database URL is "safe to seed" when it points at this machine or the compose service
 * named `postgres`. Managed hosts (e.g. *.neon.tech) never are, without --i-know.
 */
export function isLocalDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return isLocalHost(host) || host === "postgres";
  } catch {
    return false;
  }
}

/** Big warning + countdown before pointing bots at a machine that isn't this one. */
export async function warnIfRemote(url: string, seconds = 5): Promise<void> {
  if (isLocalUrl(url)) return;
  const line = "!".repeat(72);
  console.warn(`\n${line}\n!!  LOAD TEST AGAINST A NON-LOCAL TARGET: ${url}\n!!  Real players on it will feel this. Ctrl+C now to abort.\n${line}\n`);
  for (let s = seconds; s > 0; s--) {
    process.stderr.write(`starting in ${s}… `);
    await Bun.sleep(1_000);
  }
  process.stderr.write("\n");
}
