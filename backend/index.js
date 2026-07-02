const express = require('express')
const cors = require('cors')
const Database = require('better-sqlite3')
const Y = require('yjs')

const PORT = process.env.PORT || 3001
const db = new Database('sync.db')

db.exec(`CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value BLOB
)`)

const doc = new Y.Doc()

function loadState() {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'state'`).get()
  if (row) {
    Y.applyUpdate(doc, row.value)
  }
}

function saveState() {
  const update = Buffer.from(Y.encodeStateAsUpdate(doc))
  db.prepare(`INSERT INTO meta (key, value) VALUES ('state', ?) ON CONFLICT(key) DO UPDATE SET value = ?`)
    .run(update, update)
}

loadState()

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

  saveState()

  res.json({
    update: responseUpdate.toString('base64')
  })
})

app.post('/reset', (req, res) => {
  doc.transact(() => {
    doc.getMap('records').clear()
  })
  saveState()
  res.json({ ok: true })
})

app.listen(PORT, () => {
  console.log(`sync server on http://localhost:${PORT}`)
})
