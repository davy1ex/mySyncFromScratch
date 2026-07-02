# Onboarding

## Quick start

```bash
git clone <repo> && cd mySyncFromScratch

# install deps (two independent packages)
cd backend && npm install && cd ../app && npm install && cd ..

# terminal 1 — start server
cd backend && npm start

# terminal 2 — run a device
node app/index.js device-a

# terminal 3 — another device (sees merged state)
node app/index.js device-b
```

## Project map

```
mySyncFromScratch/
  backend/                  ← Express server (port 3001)
    index.js                ← единственный файл сервера
    test/
      sync.test.js          ← 8 интеграционных тестов sync
    package.json
  app/                      ← CLI-клиент
    index.js                ← единственный файл клиента
    package.json
  AGENTS.md                 ← для AI-ассистентов
  README.md                 ← overview
  ONBOARDING.md             ← этот файл
```

**Нет**: монорепозитория, workspaces, билд-степа, кодогенерации, линтера, тайпчекера, CI.

## Архитектура

```
┌───────────────────────────────────────────────────┐
│                   Yjs Doc (in memory)              │
│  ┌──────────────┐  ┌──────────────┐                │
│  │   records     │  │   taskOrder  │   ← Y.Map     │
│  │  (Y.Map)      │  │   (Y.Array)  │                │
│  └──────────────┘  └──────────────┘                │
│          │                                          │
│  ┌───────┴──────────────────────┐                   │
│  │     SQLite persistence       │                   │
│  │  meta(key, value) BLOB      │                   │
│  │  key='state' → full Yjs     │                   │
│  └──────────────────────────────┘                   │
└───────────────────────────────────────────────────┘
         │
         │ POST /sync { state_vector, update }
         ▼
┌───────────────────────────────────────────────────┐
│               Сервер (backend/)                    │
│  Yjs Doc (in memory) + SQLite persistence          │
│  POST /sync → merge + diff → respond               │
│  POST /reset → clear records                       │
└───────────────────────────────────────────────────┘
```

- **Клиент и сервер — симметричны**: оба хранят Yjs Doc, оба персистят в SQLite
- **Sync**: клиент отправляет свой state_vector (что знает) и update (свои изменения). Сервер отвечает diff'ом того, чего клиенту не хватает. Никакой кастомной логики merge
- **CRDT**: Yjs field-level merge, Lamport timestamps. Два устройства, меняющие разные поля одной задачи — оба изменения сохраняются

## Sync-протокол

```
POST /sync
Request:  { device_id, state_vector (base64), update (base64) }
Response: { update (base64) }
```

- `state_vector` — что клиент уже знает (encoded by Yjs)
- `update` — локальные изменения клиента (encoded by Yjs)
- `update` в ответе — только то, чего нет в state_vector клиента (изменения от других устройств)

Yjs гарантирует идемпотентность: применить один update дважды — безопасно.

## Тесты

```bash
cd backend
npm test              # node --test — 8 tests, ~4s
```

Тесты поднимают реальный Express-сервер (child process fork), тестируют через HTTP. Каждый тест — отдельный сервер с чистой `sync.db`. Без моков.

## Как добавить новую фичу

### Пример: добавить поле `priority` задаче

**Клиент** (`app/index.js`):
```javascript
// в addTask:
data.set('title', title)
data.set('done', done || false)
data.set('priority', priority || 0)       // ← новое поле
```

**Тест**:
```javascript
// проверить что priority синхронизируется
test('priority field sync', async () => {
  const A = createDevice()
  createTask(A, 'task::1', { title: 'High', priority: 3 })
  await sync(A, 'A')
  const B = createDevice()
  await sync(B, 'B')
  assert.equal(getActiveTasks(B)[0].done, false)  // ← существующее поле
  assert.equal(getActiveTasks(B)[0].priority, 3)   // ← новое поле
})
```

Не нужно менять сервер — Yjs автоматически синхронизирует новые ключи в Y.Map. Сервер — просто Yjs Doc + SQLite, он не знает про схему.

### Пример: добавить массив для порядка задач

```javascript
// app/index.js
const order = doc.getArray('taskOrder')
order.push(['task::uuid'])
// drag-and-drop: order.delete(i); order.insert(j, ['task::uuid'])
```

Сервер можно не трогать — `Y.Array` синхронизируется как часть того же Yjs Doc.

## Где смотреть, если что-то пошло не так

| Симптом | Куда смотреть |
|---|---|
| Тесты не проходят | `backend/test/sync.test.js` — возможно, stale DB в `/tmp/sync-test-*` |
| Данные не сохраняются | `backend/index.js:loadState()` / `saveState()` |
| Конфликт не мержится | Yjs Y.Map LWW — проверь что оба клиента редактируют разные ключи |
| Клиент не видит новые данные | Убедись что сервер запущен. `POST /sync` возвращает update? |
| Несовместимость с прошлой версией | Удали `sync.db` и `app/data-*.db` — формат изменился |
