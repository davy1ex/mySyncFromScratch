# AGENTS.md

## Two independent npm packages

- `backend/` — Express server on port 3001
- `app/` — CLI client
- No monorepo tool, no npm workspaces. Run `npm install` in each separately.

## Commands

```bash
# terminal 1 — start server
cd backend && npm start

# terminal 2 — run device client (seeds demo data on first run)
node app/index.js device-a

# clear all server data
curl -X POST http://localhost:3001/reset
```

## Architecture

- **Offline-first via Yjs CRDT** — both server and client maintain a Yjs Doc (in-memory), persisted to SQLite as serialised binary snapshots.
- Single endpoint `POST /sync` exchanges Yjs binary updates + state vectors — no custom merge logic.
- Conflict resolution: Yjs field-level CRDT (Lamport timestamps, deterministic merge).
- Device ID is a CLI argument, sent in every sync request.

## Data

- Server DB: `backend/sync.db` — single `meta` table with `state` blob.
- Client DBs: `app/data-<device-name>.db` — `meta` table with `state` and `sv` (last sync state vector) blobs.
- No ORM, no migrations. Old `.db` files from the pre-Yjs version are incompatible — delete them.

## Sync protocol (`POST /sync`)

```
Request:  { device_id, state_vector (base64), update (base64) }
Response: { update (base64) }
```

- `state_vector` tells the server what the client already knows; server replies with only missing changes.
- `update` carries the client's new local changes since that state vector.
- Yjs handles dedup — applying the same update twice is a no-op.

## Gotchas

- No test/lint/typecheck configured.
- Server must be running before any client syncs.
- No auth or device registration — any device name is accepted.
- Yjs Doc lives in memory; SQLite is only a persistence layer. Data not saved if process crashes between syncs.
