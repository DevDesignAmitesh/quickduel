# Learn: every hard problem this codebase solves

27 short lessons. Each one takes a real problem in this repo, shows the naive approach breaking with the same four players (Riya 1000, Arjun 1500, Kabir 1030, Meera 1480), then explains the actual solution with file and function references, a walkthrough, edge cases, trade-offs, scaling notes, interview questions and a small exercise to build it yourself. Each file reads in about 10–15 minutes.

These docs only describe code. Nothing in the code was changed to write them. Bugs found along the way are listed at the end of each file and collected below.

## Topics

| # | Topic | In one line |
|---|---|---|
| 01 | [game-core: rooms, seeded questions, running totals](01-game-core.md) | The pure game rules: one seed gives both players the same questions, and scores are running totals. |
| 02 | [Server-authoritative play and anti-cheat](02-server-authority-anti-cheat.md) | The server owns the answers, the clock and the score; frame size and rate limits stop floods. |
| 03 | [Shared message contracts (zod schemas)](03-message-contracts.md) | One package of schemas validates every message between browser, gateway, game server and worker. |
| 04 | [Auth: passwords, JWT, and the WebSocket upgrade](04-auth-jwt.md) | bcrypt passwords, 7-day JWTs, and token checks before a socket is even accepted. |
| 05 | [Stateless gateways: presence, per-node channels, forwarding](05-stateless-gateways.md) | Any gateway can serve any user; Redis presence and per-node channels route messages. |
| 06 | [Message ordering: per-user and per-room serial chains](06-message-ordering.md) | Promise chains keep each user's and each room's messages in order without locks. |
| 07 | [Node registry and heartbeats](07-node-registry-heartbeats.md) | Expiring Redis keys tell every process which servers are alive. |
| 08 | [The online-users count](08-online-count.md) | Each gateway publishes its own count; totals come from heartbeats, not N² messages. |
| 09 | [Matchmaking: sorted sets, a widening window, oldest first](09-matchmaking.md) | Pair players by rating with a window that widens the longer they wait. |
| 10 | [One search per account (Lua)](10-search-lock.md) | Check-and-join in one atomic script, so two tabs can't queue twice. |
| 11 | [Claiming a pair, and re-queueing](11-claim-pair-requeue.md) | Claim both players atomically; if no game server receives the room, put them back in place. |
| 12 | [Matchmaker leader election](12-leader-election.md) | A Redis lock with a safety margin makes one matchmaker active and one on standby. |
| 13 | [Consistent hashing](13-consistent-hashing.md) | A hash ring routes each game to a game server; adding a server moves ~1/N of games, not 75%. |
| 14 | [Reconnect and resume](14-reconnect-resume.md) | A dropped socket doesn't end the game; reconnecting re-sends the match, question and scores. |
| 15 | [End of game: the ticker, and the late-answer bug](15-end-of-game.md) | One 250 ms loop finishes rooms; save first, announce second; the fixed late-answer bug. |
| 16 | [TTLs on user state](16-user-state-ttls.md) | Every state expires as a safety net; `playing` is refreshed while the game runs; all changes are conditional. |
| 17 | [Room snapshots in Redis](17-room-snapshots.md) | After every change, the room is written to Redis in the same atomic step as the frames. |
| 18 | [Crash takeover: leases, epochs, fenced writes](18-crash-takeover.md) | A dead game server's rooms are rebuilt elsewhere; epochs stop zombie servers from writing. |
| 19 | [Saving finished games (BullMQ)](19-saving-games.md) | A durable queue and one idempotent transaction save each game exactly once. |
| 20 | [Elo ratings](20-elo.md) | K = 32, zero-sum, rounded once: upsets move ~30 points, expected wins ~2. |
| 21 | [The result page: LIVE, ENDED, FINISHED](21-result-page.md) | One endpoint answers from Postgres or the Redis snapshot, and the page polls until saved. |
| 22 | [The database schema](22-database-schema.md) | `game` + `game_player`, composite keys and indexes that make profiles fast and duplicates impossible. |
| 23 | [The Redis read cache](23-redis-cache.md) | Read-through, fail-open caching with TTLs and targeted invalidation. |
| 24 | [Deployment](24-deployment.md) | Tests → one image → compose on a VM, migrations first, rollback by tag. |
| 25 | [Metrics and /admin/metrics](25-metrics.md) | Every service writes a 5 s snapshot to Redis; answer latency is timed inside the system; histograms merge into one p99. |
| 26 | [Paginated game history](26-paginated-history.md) | Keyset pagination on (endedAt, gameId): every page is one index seek, with no duplicates when new games arrive. |
| 27 | [The load-test bot](27-load-bot.md) | Seeded bots that play like people (think time, mistakes, reconnects), with a client-vs-server latency summary. |

## Reading order

Foundations first, then follow a game from "Play" to the saved result:

1. **The game itself:** 01 game-core → 02 anti-cheat → 03 message contracts
2. **Getting connected:** 04 auth → 05 stateless gateways → 06 ordering → 07 heartbeats → 08 online count
3. **Finding an opponent:** 09 matchmaking → 10 search lock → 11 claim and re-queue → 12 leader election
4. **Routing a game:** 13 consistent hashing
5. **Keeping a game alive:** 14 reconnect → 15 end of game → 16 state TTLs → 17 snapshots → 18 crash takeover
6. **After the game:** 19 saving → 20 Elo → 21 result page
7. **Supporting pieces:** 22 schema → 23 cache → 24 deployment
8. **Seeing and testing it under load:** 25 metrics → 26 paginated history → 27 load bot

If you only have an hour: 01, 05, 09, 13, 18.

## The big picture

```
                                 Browser (Next.js on Vercel)
              HTTP + Bearer JWT [04] │                       │ WebSocket ?token= [04]
                    ┌────────────────┘                       └───────────────┐
                    ▼                                                        ▼
 ┌──────────────────────────────────┐            ┌──────────────────────────────────────────┐
 │ http-backend (Express)           │            │ gateway ×N   [05 stateless, 06 ordering, │
 │  auth [04]  profiles  friends    │            │               02 limits, 08 online,      │
 │  GET /games/:id [21]             │            │               14 resume, 03 contracts]   │
 │  read cache [23]                 │            └──────┬──────────────────────────▲────────┘
 └──────┬──────────────┬────────────┘   MM_SEARCH [10]  │  ANSWER/RESUME/LEAVE    │ frames
        │              │                                │  via hash ring [13]     │ gw:{id}
        │              │                                ▼                         │
        │      ┌───────┴──────────────────────────── REDIS ──────────────────────┴───────────┐
        │      │ presence  user state + TTLs [16]  users:pool / users:joined [09]             │
        │      │ lock:matchmaker [12]  node heartbeats [07]  room:{gid} snapshots [17]        │
        │      │ room leases + epochs + room index [18]  BullMQ queue [19]  cache:* [23]      │
        │      └───────▲──────────────────────────────▲─────────────────────┬────────────────┘
        │              │ claimPair / releasePair [11] │ fenced flush [17,18]│ jobs (jobId = gid)
        │      ┌───────┴──────────────┐   CREATE_ROOM ┌┴───────────────────┐ │
        │      │ matchmaker (leader)  │──────────────►│ game-server ×N     │ │
        │      │ window + oldest first│   gs:{id} [13]│ game-core [01]     │ │
        │      │ [09, 11, 12]         │               │ ticker / end [15]  │ │
        │      └──────────────────────┘               │ takeover [18]      │ │
        │                                             └────────────────────┘ ▼
        │                                                         ┌─────────────────────┐
        │                                                         │ worker ×N           │
        │                                                         │ one transaction [19]│
        │                                                         │ Elo [20]            │
        ▼                                                         └──────────┬──────────┘
 ┌──────────────────────────────────────────────────────────────────────────▼───────────┐
 │ POSTGRES (Neon): user, user_rating, follow, game, game_player   [22]                   │
 └────────────────────────────────────────────────────────────────────────────────────────┘
   Everything backend ships as one image, deployed with compose on one VM   [24]
   Every service → metrics:{nodeId} in Redis → GET /admin/metrics [25];  apps/load-bot drives the gateway [27]
```

**One duel, end to end:** Riya taps Play → the gateway runs the search script [10] → the matchmaker pairs her with Kabir [09] and claims both [11] → the ring picks a game server [13], which creates the room from one seed [01] and writes a snapshot with every frame [17] → answers flow in order [06] and are checked by the server [02] → a dropped Wi-Fi reconnects and resumes [14] → if the game server dies, another takes over [18] → at `endAt` the ticker finishes the game [15] → the worker saves it and updates Elo [19, 20] → the result page shows ENDED, then FINISHED [21].

## All known issues

Collected from every file and grouped by area, with duplicates merged. Each one says where it was found.

### Matchmaking and user state
1. **Searching players become ghosts after 90 s.** `user:{uid}:state = searching` (90 s TTL) is never refreshed. A player waiting alone for more than 90 s is silently removed while their screen still says "searching". (topics 9, 10, 16)
2. **Players stranded for up to 120 s after a failed room creation.** A `PUBLISH` receiver count over 0 is treated as "room created", so a game server that crashes or refuses right after receiving `CREATE_ROOM` leaves both players `playing:{gid}` with no room. A matchmaker crash between claim and publish does the same. (topic 11)
3. The matchmaker reads the entire queue 4 times a second. (topic 9)
4. There's no fencing token for the matchmaker lock, so pairing order can briefly be off if two matchmakers both think they're leader. (topic 12)
5. Players are freed by the TTL within about 2 minutes even if the worker is down, so they can start new games before the previous result is saved. (topic 16)

### Realtime, routing and takeover
6. **Answers to a just-dead game server are lost.** The gateway ignores `PUBLISH`'s receiver count (`publishToGame`), for the ~3–4 s before rings update. (topics 5, 18)
7. A message forwarded to a frozen holder is lost if the room is taken over meanwhile. (topic 18)
8. Forwarded messages during a takeover aren't ordered relative to direct ones. (topic 6)
9. `finish` checks the fence and queues the save in two separate steps (harmless in practice). (topic 18)
10. Lease renewal is one Lua call per room every 1.5 s, which grows linearly with rooms. (topic 18)
11. Crashed node ids stay in `gameserver:nodes` / `gateway:nodes` forever. (topics 5, 7)
12. Node ids aren't checked for uniqueness. (topic 7)
13. The hash ring's split is uneven: about 38% / 32% / 31% with 3 servers, with no weighting. (topic 13)
14. Users are double-counted online for up to 15 s after a gateway crash. (topic 8)
15. `ONLINE` frames go to every user every 5 s, even mid-duel. (topic 8)

### Game rules and fairness
16. **Normal resume doesn't reset `qStartedAt`**, so time spent disconnected inflates `sumAnswerMs`, the tie-breaker (`players.ts` → `join`). (topic 14)
17. There's no forfeit: a player who leaves for good stays in the game until the timer ends. (topics 1, 14)
18. The 150 ms floor is the only bot defence. (topic 2)
19. Only the `+` operator is used. (topic 1)
20. Skew correction counts network delay as clock difference. (topic 14)
21. The reconnect backoff has no jitter. (topic 14)
22. `GAME_END` arrives up to 250 ms after `endAt`. (topic 15)

### Saving, ratings and results
23. **Possible lost rating update.** The worker (concurrency 8) reads ratings and writes absolute values, so two games of one player saved at the same moment can lose a change. (topics 19, 20)
24. **A game that fails 5 save attempts is never saved**, with no alert or replay tool. Its result link 404s after 10 minutes. (topics 19, 21)
25. If queuing the save keeps failing, `finish` retries every 250 ms forever and players see "0:00". (topic 15)
26. BullMQ only remembers the last 1,000 completed job ids (the worker's own check covers older ones). (topic 19)
27. There's no rating uncertainty or provisional period, and no leaderboard yet (the index exists). (topic 20)
28. The result page stops polling after ~30 s. (topic 21)
29. `compare` in `game.service.ts` duplicates game-core's ranking rule. (topic 21)
30. `persistGameJobSchema` only accepts `SPRINT_DUEL`. (topic 3)

### Security and auth
31. **User enumeration:** login reveals whether an email has an account. (topic 4)
32. **No rate limit on login/register.** (topic 4)
33. Tokens can't be revoked (7 days), and an open socket outlives its token. (topic 4)
34. The token is in the WebSocket URL query and in `localStorage`. (topic 4)
35. There's no per-IP or per-user connection limit. (topic 2)
36. Oversized or over-rate frames are dropped silently. (topic 2)
37. Any signed-in user can read any game by id. (topic 21)
38. The snapshot stores the secret seed in plain text (Redis is private). (topic 17)
39. There's no protocol version, and the browser trusts server frames (`as ServerFrame`). (topic 3)

### Database and cache
40. **Reverse friend requests can both be created** (A→B and B→A at the same moment), so a friend can appear twice. (topic 22)
41. **A racing duplicate friend request returns 500** (an uncaught `P2002` in `sendRequest`). (topic 22)
42. **A rejected friend request blocks both users forever.** (topic 22)
43. The `GameStatus` values `WAITING`, `IN_PROGRESS` and `ABANDONED` are unused, and the default is `WAITING`. (topic 22)
44. `countOutcomes` reads all of a player's games on every profile view. (topic 22)
45. The cache has no stampede protection, and failed invalidations are swallowed. (topic 23)
46. `cache:user` (`whoami`) is never invalidated. (topic 23)
47. Every snapshot rewrites the whole room JSON. (topic 17)

### Deployment
48. **`ops/backend.dockerfile` line 22 is garbled**, and runs `bun install bun install --ignore-scripts`. (topic 24)
49. The HTTP API has no SIGTERM handler, so in-flight requests are cut off on deploy. (topic 24)
50. Only `http` and `gateway` have health checks. (topic 24)
51. Every deploy disconnects every player (one VM, one gateway). (topic 24)
52. There's no automatic rollback. (topic 24)
53. Redis has no `maxmemory`, and the cache shares it with live game state. (topics 23, 24)

### Metrics, history and load testing
54. Answer latency mixes two gateways' clocks when the reply is delivered by a different gateway than the one that stamped `rxTs`. (topic 25)
55. Only answers that get an `ANSWER_RESULT` are timed; refused answers aren't. (topic 25)
56. Metrics have no history or alerting: each snapshot is "now" only. (topic 25)
57. Cluster-mode HTTP metrics are named by pid, so restarts churn node ids. (topic 25)
58. The merged p99 is accurate only to the histogram bucket width. (topics 25, 27)
59. Head-to-head on the profile still uses only the first 20 games. (topic 26)
60. Reloading the profile collapses extra loaded pages back to the first page. (topic 26)
61. The "Load more" UI was verified by type checks and lint, not in a browser. (topic 26)
62. Every bot is rated 1000, so matchmaking is easier than in real life. (topic 27)
63. The bot doesn't simulate login, profile or result-page traffic. (topic 27)
64. The bot's `connectedPeak` across processes is an upper bound, and `duelsCompleted` assumes bots only play bots. (topic 27)
65. `tokens.json` holds working 7-day credentials for bot accounts (gitignored). (topic 27)
