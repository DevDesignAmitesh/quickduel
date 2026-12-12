# load-bot

Fake players for load testing. Each bot is one WebSocket that plays like a person, using only
the public protocol: connect → search → answer each question after a "think time" → game ends
→ rest 1–3 s → search again. One Bun process holds about 2,500 bots; the runner starts as many
processes as needed and adds up their numbers.

What a bot does:
- **Answers** by computing the sum from the operands. It's right 90% of the time (`--accuracy`); a wrong answer is off by 1–3, and the bot then tries the same question again, like a person would.
- **Think time** is log-normal with a mean of about 2 s (most answers are quick, a few are slow), with a 200 ms floor so it never trips the server's 150 ms `TOO_FAST` check. It doesn't send answers that would land after the game's end time.
- **Errors and disconnects** are handled like the browser client:
  - it reconnects with backoff (0.5 s, 1 s, 2 s … max 10 s)
  - it stops on close code 4000 (the same account connected elsewhere)
  - it retries the search on `NO_GAME_SERVER`
  - it gives up on a game whose `GAME_END` never came
- **Every ERROR frame and disconnect is counted** by type.

## 1. Seed bot users

Bots skip the login API: the seed script creates users directly in Postgres and signs their JWTs with the same `JWT_SECRET` the gateway uses. Without this, 20,000 bots would run 20,000 bcrypt checks first.

```sh
bun run loadbot:seed -- --count 1000     # bot-00001 … bot-01000, tokens in apps/load-bot/tokens.json
bun run loadbot:seed -- --delete         # remove every bot and every game a bot played
```

- It **refuses** a `DATABASE_URL` that isn't local (localhost, 127.0.0.1, the compose host `postgres`, `*.test`) unless you pass `--i-know`.
- Bot accounts can't be logged into, because their password hash matches no password.
- Tokens last 7 days. `tokens.json` is gitignored: it contains working credentials for those accounts.

## 2. Run 1,000 bots locally

Start the stack (`bun run db:up`, then the five services: `http:dev`, `gateway:dev`, `matchmaker:dev`, `gameserver:dev`, `worker:dev`), then:

```sh
bun run loadbot:run -- --bots 1000 --ramp-seconds 60 --hold-seconds 180 \
  --admin-url http://localhost:4000 --admin-token "$ADMIN_TOKEN"
```

| Option | Default | Meaning |
|---|---|---|
| `--bots` | 100 | how many bots (needs that many seeded) |
| `--ramp-seconds` | 30 | bots start evenly over this time |
| `--hold-seconds` | 60 | how long to keep going once all are up |
| `--gateway-url` | `ws://localhost:8080` | where to connect |
| `--accuracy` | 0.9 | chance each answer is right |
| `--per-process` | 2500 | bots per child process |
| `--admin-url`, `--admin-token` | off | include the server's `/api/v1/admin/metrics` in the summary (`ADMIN_TOKEN` env works too) |

- **Progress:** every 5 s it prints one line: bots connected, duels done (and the current rate per minute), errors, answer round-trip p50/p95/p99, and match wait p50/p95.
- **Summary:** at the end it prints a JSON summary and saves it to `apps/load-bot/results/run-<time>.json`. With the admin options set, the summary shows the client-side answer latency (what the bot measured, including the network) next to the server-side one (what the gateway measured, inside the system).
- **Percentiles** come from fixed histogram buckets (so several processes can be added together). A p99 of `50` means "between 30 and 50 ms".
- **Ctrl+C** stops early and still prints the summary.

**Any URL that isn't local** gets a big warning and a 5-second countdown before connecting. Real players on that server will feel the load.

## 3. Run from a separate machine

On one machine, the bots and the servers fight over the same CPU, so the numbers mostly measure the bots. For real numbers:

1. Copy the repo to the load machine, then `bun install`.
2. Seed against the **target's** database from a machine that can reach it, and copy `tokens.json` over. The tokens must be signed with the target's `JWT_SECRET`.
3. `bun run loadbot:run -- --gateway-url ws://<server>:8080 --bots 5000 …` (or `wss://…` behind a proxy).
4. Watch the target's `/admin/metrics` during the run, and pass `--admin-url` to keep a copy.

## 4. Kernel limits for big runs

Every bot is one TCP connection, which is one file descriptor on both machines. The client also uses one local port per connection to the same server address.

On the **load machine** (Linux):

```sh
ulimit -n 1048576                                     # open files for this shell (default is often 1024)
sudo sysctl -w fs.file-max=2097152                    # system-wide open files
sudo sysctl -w net.ipv4.ip_local_port_range="1024 65535"   # ~64k ports per target IP:port
sudo sysctl -w net.ipv4.tcp_tw_reuse=1                # reuse TIME_WAIT ports for new connections
```

- One client IP can open about 64k connections to one `ip:port`. Past that, use more load machines, more source IPs, or more gateway ports.
- On the **server**, raise `ulimit -n` for the gateway (in Docker: `ulimits: { nofile: 1048576 }` in compose), and `net.core.somaxconn` / `net.ipv4.tcp_max_syn_backlog` so a fast ramp doesn't overflow the accept queue.
- On macOS, `ulimit -n` is capped by `launchctl limit maxfiles`.
- On Windows, the dynamic port range is `netsh int ipv4 show dynamicport tcp` (about 16k ports by default), so keep local runs small.

## What it doesn't do

- **No login traffic.** Seeded tokens skip the HTTP login entirely.
- **No result-page or profile traffic.** The HTTP API isn't exercised.
- **Every bot is rated 1000,** so matchmaking is easier than with real, spread-out ratings.
