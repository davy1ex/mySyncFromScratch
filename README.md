# mySyncFromScratch

Offline-first sync demo for a todo app using [Yjs](https://yjs.dev) CRDT.

## How it works

- Both server and client maintain a Yjs `Doc` in memory — the source of truth.
- SQLite is only a persistence layer: the entire Yjs state is serialised as a binary blob and stored in a single `meta` table.
- Sync is a single `POST /sync` that exchanges Yjs binary updates + state vectors. No custom merge logic.
- Yjs handles field-level conflict resolution (Lamport timestamps, deterministic merge). Two devices changing different fields of the same task converge correctly.
- Device ID is a CLI argument, sent in every sync request.

## Setup

```bash
npm install            # backend/
npm install            # app/
```

## Run

```bash
# terminal 1 — start server
cd backend && npm start

# terminal 2 — device A (creates 2 tasks on first run)
node app/index.js device-a

# terminal 3 — device B (creates 2 different tasks, sees merged state)
node app/index.js device-b

# run device A again — sees all 4 tasks
node app/index.js device-a

# fresh device pulls existing data + creates its own task
node app/index.js device-c

# clear server data
curl -X POST http://localhost:3001/reset
```

## Sync protocol

```
POST /sync
Request:  { device_id, state_vector (base64), update (base64) }
Response: { update (base64) }
```

- `state_vector` — what the client already knows; server replies with only the missing changes.
- `update` — the client's local changes since that state vector.
- Yjs deduplicates — applying the same update twice is a no-op.

## Developing further

Ideas for extending this project:

- **Conflict UI** — surface concurrent edits to the same field so users can choose.
- **Rich data types** — Yjs supports `Y.Array`, `Y.Text` with rich-text formatting, nested maps.
- **Awareness** — use Yjs awareness protocol to show which devices are online.
- **Live sync** — replace `POST` with WebSocket (`y-websocket`) for real-time collaboration.
- **Auth & multi-tenant** — add authentication and isolate documents per user/workspace.
- **Schema validation** — validate field types before inserting into Y.Map.
- **Pagination / streaming** — for large datasets, paginate or stream the binary update.
- **Full-text search** — index the Yjs Doc content with something like `minisearch` or `lyra`.
- **CRDT-native persistence** — store Yjs update log (operation log) instead of snapshot for full crash recovery.
- **Mobile/web** — Yjs works in browsers (IndexedDB) and React Native — reuse the same sync endpoint.
