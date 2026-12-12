# Matchmaker leader election

## 1. The problem

You run two matchmakers, `mm-1` and `mm-2`, so that matchmaking survives one of them crashing. Both run a tick every 250 ms that reads the whole queue and pairs players (topic 9).

**Naive approach: both tick.**
- Both read the same queue at the same moment: Riya 1000, Kabir 1030, Arjun 1500, Meera 1480.
- Both decide "Riya vs Kabir" and "Arjun vs Meera".
- Both try to claim the same pairs. Thanks to the atomic claim (topic 11), only one wins each pair. But the work is doubled, the losing claims are wasted Redis calls, and worse: with an uneven queue the two passes pick *different* pairs. `mm-1` pairs Riya–Kabir, while `mm-2` (reading 1 ms later, after Kabir was claimed) pairs Riya with someone else and fails. Fairness ("oldest first") is only defined for one pass at a time.

**Naive approach 2: run only one matchmaker.** When it crashes, nobody gets matched until someone restarts it by hand.

You want exactly one active matchmaker (the **leader**) at a time, and a standby that takes over automatically when the leader dies.

## 2. The solution in one paragraph

Leadership is a **lock** in Redis: the key `lock:matchmaker` holds the leader's node id, with a 3-second expiry. Every second, each matchmaker runs `step()`. A non-leader tries to create the key with `SET … NX PX 3000` (only if it doesn't exist, expiring in 3,000 ms). The leader extends it with a Lua script that checks it is still the owner. The leader treats itself as leader only until 250 ms *before* the lock could expire, judged from when it *sent* its last successful request. That way, it stops ticking before anyone else could possibly take over. If the leader crashes, the key expires within 3 s and a standby grabs it. On a clean shutdown the leader deletes the key, so the standby takes over at once.

## 3. How it works here

**Files and functions**

- `apps/matchmaker/src/leader.ts` → `LeaderLock.step`, `isLeader`, `release`
- `apps/matchmaker/src/main.ts` → `loop("lock", 1000ms, lock.step)`, `loop("tick", 250ms, … if (!lock.isLeader) return …)`, `shutdown` (calls `lock.release()`)
- `packages/redis/src/scripts.ts` → `LOCK_EXTEND` / `rtScripts.extendLock`, `DEL_IF_EQUALS` / `rtScripts.delIfEquals`
- `packages/redis/src/keys.ts` → `rtKeys.matchmakerLock()` = `lock:matchmaker`, `rtTtl.matchmakerLockMs = 3000`

**Redis key:** `lock:matchmaker` = `mm-1`, PX 3000.

**Key code** (`leader.ts`):

```ts
get isLeader(): boolean {
  // Stop 250 ms early, so we never tick while another node could already hold the lock.
  return Date.now() < this.validUntil - 250;
}

async step(): Promise<boolean> {
  const startedAt = Date.now();               // measured BEFORE the request
  const wasLeader = this.isLeader;
  try {
    const ok = wasLeader
      ? await rtScripts.extendLock(this.redis, this.key, this.nodeId, this.ttlMs)   // owner? extend
      : (await this.redis.set(this.key, this.nodeId, "PX", this.ttlMs, "NX")) === "OK" // free? take
        || (await rtScripts.extendLock(this.redis, this.key, this.nodeId, this.ttlMs)); // maybe still ours
    this.validUntil = ok ? startedAt + this.ttlMs : 0;  // safe until startedAt + 3 s
  } catch (err) {
    this.validUntil = 0;                       // Redis error: assume we are NOT leader
  }
  return this.isLeader;
}
```

```lua
-- LOCK_EXTEND  KEYS: lock   ARGV: owner, ttlMs
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end  -- someone else owns it now
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1
```

**Why `startedAt` and not "when the reply arrived".** The request might sit in the network for 800 ms before Redis applies it. Redis sets the expiry when *it* runs the command, which is somewhere between sending and receiving. Counting from the moment of *sending* is the pessimistic choice: our real lock lasts at least as long as we think it does.

**Timeline:**

```
mm-1 (leader)  step  step  step  X crash
lock key:      [==3s==]
                     [==3s==]
                           [==3s==]  ← expires ≤3 s after last extend
mm-1 ticks:    ████████████████████  stops (it's dead)
mm-2 step every 1 s: SET NX fails … fails … OK  → leader
mm-2 ticks:                                ████████
gap with no matching: ≤ 3 s + up to 1 s until mm-2's next step
```

## 4. Walkthrough: the leader freezes for 5 seconds

1. `mm-1` has been leader. At t=0 its step succeeds: `validUntil = 0 + 3000`.
2. At t=0.5 s, `mm-1`'s event loop freezes (a long GC pause, or the VM is paused).
3. At t=3.0 s, `lock:matchmaker` expires in Redis.
4. At t≈3.4 s, `mm-2`'s step runs `SET NX`, which succeeds. `mm-2` is leader and starts ticking.
5. At t=5.5 s, `mm-1` wakes up. Its pending timers fire, and the tick loop checks `isLeader`: `Date.now() (5500) < validUntil - 250 (2750)` is **false**. So it does not tick, even though it hasn't contacted Redis yet.
6. `mm-1`'s next step: `wasLeader` is false, so it tries `SET NX` (fails: `mm-2` holds the key) and then `extendLock` (fails: the owner is `mm-2`). `validUntil = 0`, and it logs "lost leadership".

The local clock check in step 5 is what stops two leaders from ticking at once in the common case. The atomic claim (topic 11) is the backstop for anything the clock check misses.

## 5. Edge cases and failure modes

- **Redis is slow or down.** Any error sets `validUntil = 0`, so the leader stops ticking immediately ("when in doubt, you're not the leader").
- **A slow reply that made us doubt.** If a step took long and `isLeader` turned false, the next step first tries `SET NX`. That fails because the key is still ours, so it then tries `extendLock`, which succeeds. That's the `||` in `step()`. Leadership is kept without a gap.
- **A crash.** There's no cleanup. The standby takes over within about 3–4 s. Pairs mid-claim are safe because claims are atomic (topic 11).
- **Clean shutdown.** `release()` sets `validUntil = 0` and runs `delIfEquals(lock, nodeId)`, which only deletes the key if it's still ours. The standby takes over at its next step (≤ 1 s).
- **Clock jumps on the leader's machine.** `isLeader` uses the local `Date.now()`. A clock jumping *backwards* would make the leader think it's valid for longer than it is. The atomic claim keeps this safe; only efficiency suffers.
- **Overlapping steps.** `loop()` in `main.ts` schedules the next run only after the previous one finishes, so a step never overlaps itself.

## 6. Trade-offs

- **A Redis lock instead of a consensus system** (etcd, ZooKeeper, Raft). No new infrastructure. A single Redis lock isn't safe on its own against long pauses (the "Redlock debate": a paused process can wake up believing it still holds the lock). Here that's acceptable because the lock is for **efficiency**, not correctness: correctness comes from the atomic claim. That's the key design point.
- **A 3 s TTL, 1 s step, 250 ms margin.** Up to about 4 s with no matchmaking after a crash, which feels like a slightly longer search. A shorter TTL means faster failover but more chance of losing leadership during a GC pause.
- **Active–standby instead of sharding.** Simple and fair (one global oldest-first order), but only one machine does the matching work.

## 7. At 10x or 100x scale

- **One leader becomes the bottleneck** once the queue is huge (topic 9). You'd shard the queue (by region or rating band) and elect one leader *per shard*, with one lock key per shard.
- **Correctness under pauses.** If you ever needed the lock itself to be safe, you'd add **fencing tokens**: an increasing number handed out with each lock acquisition, which the protected resource checks and uses to reject writes from older holders. This codebase does exactly that for game rooms (topic 18), but not for the matchmaker.

## 8. Interview questions

1. **Why only one active matchmaker?** Two would read the same queue and compete for the same players. That wastes work and breaks the oldest-first order, which only makes sense within one pass.
2. **How does leader election work here?** Each node runs `SET lock:matchmaker <id> NX PX 3000` every second. The holder extends it with a Lua owner check, and if the holder dies the key expires and a standby takes it.
3. **Why does the leader stop 250 ms before its lock expires?** Its view of the expiry is approximate (network delay, timers). Stopping early, and counting from when the request was sent, means it never ticks while another node could already hold the lock.
4. **Is a Redis lock safe against a paused process?** Not on its own: a paused leader can wake up still believing it's the leader. Here the lock only avoids duplicate work; the atomic pair claim guarantees nobody is matched twice even with two leaders.
5. **Why extend with a Lua script instead of `PEXPIRE`?** A plain `PEXPIRE` would extend someone else's lock if ours had expired and another node took it. The script checks the owner and extends in one atomic step.
6. **What happens on deploy?** The old leader releases the lock on SIGTERM, deleting it only if it's still the owner, and the standby takes over at its next step, within about a second.

## 9. Build it yourself

Write a `Leader` class with `step()` and `isLeader` against Redis (SET NX PX + Lua extend). Run two instances in one test:

```ts
test("exactly one leader; failover after the leader stops", async () => {
  const a = new Leader("a", 1000), b = new Leader("b", 1000);   // 1 s TTL
  await a.step(); await b.step();
  expect([a.isLeader, b.isLeader]).toEqual([true, false]);
  // a "crashes": stops stepping, no release
  await sleep(1100); await b.step();
  expect(b.isLeader).toBe(true);
  expect(a.isLeader).toBe(false);   // its local validUntil has passed too
});
```

## Known issues

- There is no fencing token for the matchmaker. Two matchmakers can briefly both think they're leader, for example after a clock jump on the old leader. Players can't be double-matched (the claim is atomic), but pairing order and fairness can briefly be off.
