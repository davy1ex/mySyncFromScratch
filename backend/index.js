const express = require('express')
const cors = require('cors')
const Database = require('better-sqlite3')
const Y = require('yjs')

const PORT = process.env.PORT || 3001
const COMPACT_INTERVAL_MS = 5 * 60 * 1000

const db = new Database('sync.db')

db.exec(`CREATE TABLE IF NOT EXISTS oplog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  data BLOB NOT NULL
)`)

const doc = new Y.Doc()

function loadState() {
  const rows = db.prepare('SELECT data FROM oplog ORDER BY seq').all()
  for (const row of rows) {
    Y.applyUpdate(doc, row.data)
  }
}

function setupObserver() {
  doc.on('update', (update) => {
    db.prepare('INSERT INTO oplog (data) VALUES (?)').run(Buffer.from(update))
  })
}

function compactOplog() {
  const tx = db.transaction(() => {
    const data = Buffer.from(Y.encodeStateAsUpdate(doc))
    db.prepare('DELETE FROM oplog').run()
    db.prepare('INSERT INTO oplog (data) VALUES (?)').run(data)
  })
  tx()
}

function startCompactionTimer() {
  setInterval(() => {
    const cnt = db.prepare('SELECT COUNT(*) as c FROM oplog').get()
    if (cnt.c > 5) compactOplog()
  }, COMPACT_INTERVAL_MS)
}

loadState()
setupObserver()
startCompactionTimer()

const app = express()
app.use(cors())
app.use(express.json({ limit: '10mb' }))

app.post('/sync', (req, res) => {
  const { device_id, state_vector, update } = req.body

  let sv = null
  if (state_vector) {
    sv = Buffer.from(state_vector, 'base64')
  }

  const responseUpdate = Buffer.from(sv
    ? Y.encodeStateAsUpdate(doc, sv)
    : Y.encodeStateAsUpdate(doc))

  if (update) {
    Y.applyUpdate(doc, Buffer.from(update, 'base64'))
  }

  res.json({
    update: responseUpdate.toString('base64')
  })
})

app.post('/reset', (req, res) => {
  doc.transact(() => {
    doc.getMap('records').clear()
  })
  res.json({ ok: true })
})

app.listen(PORT, () => {
  console.log(`sync server on http://localhost:${PORT}`)
})
