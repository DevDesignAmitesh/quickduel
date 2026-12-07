# 10 — frontend integration implementation

Implements `09-integrate-fe.md` in `apps/client`.

## Run

```bash
bun run db:up && bun run http:dev   # API on :4000
cd apps/client && bun run dev       # client on :3000
```

Client env: `NEXT_PUBLIC_API_URL` (default `http://localhost:4000/api/v1`).

## Layout

```
apps/client/src
  lib/api/client.ts      api<T>(path): unwraps { success, message, data }, throws ApiError; tokenStore
  lib/api/endpoints.ts   authApi, profileApi, friendsApi, metaApi
  lib/api/types.ts       response shapes (mirror http-backend)
  lib/display.ts         per-mode card art/color, rating tiles per category
  providers/auth-provider.tsx  session: whoami on load, login/register/logout, myProfile
  components/authgate.tsx      (main) routes: guests -> "/"
  hooks/useApi.ts        load-on-mount with loading/error/reload, ignores stale results
```

## What's wired

| Feature | API |
| --- | --- |
| Register / login (shared `@repo/validators` rules), auto-login after register | `POST /auth/register`, `/auth/login` |
| Session restore, logout, route guard | `GET /profile/whoami` |
| Header username + rating, sidebar ratings (+ refresh) | `GET /profile/:me` |
| Profile page: stats, last 5 games (1v1), friend button (send / accept) | `GET /profile/:username`, `POST`/`PATCH /friends/requests` |
| Dashboard game cards (own image + color per mode) | `GET /game-modes` (new, public, cached 1h) |
| Player search (300ms debounce) | `GET /friends/search` |

Still mock: live players, friends list (no list route yet), game/result pages (need WebSocket).

## Decisions

- Token in `localStorage` (backend uses Bearer). Any 401 → logout. Move to an httpOnly cookie before launch.
- Card look lives in the client (`gameModeDisplay`); the API only sends data. Unknown modes are skipped.
- Profile hides email for other users (the API never sends it); own email comes from `whoami`.
- "Demo account" button removed (auth guard would bounce it).
- Total-users stats removed for now (`TotalUsers` component kept, unused).

## Learnings

- **Next + workspace TS packages:** `transpilePackages: ["@repo/validators"]` and `allowImportingTsExtensions` in the client tsconfig (validators import `./x.ts`).
- **Windows Python writes cp1252 by default** → a `·` broke the Turbopack build ("invalid utf-8"). Always `open(..., encoding="utf-8")`.
- **React lint `set-state-in-effect`:** defer the localStorage session check (`Promise.resolve().then(loadSession)`).
- **Icon-style images with `fill` cover the card text** → pin icons bottom-right (`imageStyle: "icon"`).
- Hydration warning about `data-gr-*` on `<body>` is the Grammarly extension, not app code.
- Stopping `next dev` via the task runner can leave its node child on :3000 — check `netstat -ano | grep :3000`.
