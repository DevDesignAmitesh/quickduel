# QuickDuel ⚡

Frontend UI for a head-to-head mental-math game. This repo contains only the UI: every screen renders from mock data and receives its data as props. There is no backend, API client, WebSocket or auth logic.

## Tech Stack

* Next.js
* TypeScript
* Tailwind CSS
* Turborepo monorepo (bun)

## Structure

```text
apps/client/              Next.js app
  src/app/                routes (pass mock data into screens)
  src/pages-x/            screens (props only)
  src/components/         UI components (props only)
  src/lib/mock.ts         mock data
  src/lib/types.ts        prop types
packages/ui/              shared UI kit
packages/eslint-config/   shared lint config
packages/typescript-config/ shared TS config
```

## Running Locally

```bash
bun install
bun dev
```

Build and lint:

```bash
bun run build
bun run lint
```
