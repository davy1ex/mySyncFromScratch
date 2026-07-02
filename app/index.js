const Database = require('better-sqlite3')
const { randomUUID } = require('crypto')
const http = require('http')
const path = require('path')
const Y = require('yjs')

const DEVICE = process.argv[2] || 'device-unknown'
const SERVER_PORT = process.env.SERVER_PORT || 3001
const DB_PATH = path.join(__dirname, `data-${DEVICE}.db`)
const COMPACT_INTERVAL_MS = 60 * 60 * 1000

const db = new Database(DB_PATH)
db.exec(`CREATE TABLE IF NOT EXISTS oplog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  data BLOB NOT NULL
)`)
db.exec(`CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value BLOB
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
  const timer = setInterval(() => {
    const cnt = db.prepare('SELECT COUNT(*) as c FROM oplog').get()
    if (cnt.c > 5) compactOplog()
  }, COMPACT_INTERVAL_MS)
  timer.unref()
}

loadState()
setupObserver()
startCompactionTimer()

function addTask(title, done) {
  const id = randomUUID()
  const now = new Date().toISOString()
  const data = new Y.Map()
  data.set('title', title)
  data.set('done', done || false)
  const task = new Y.Map()
  task.set('entity', 'task')
  task.set('data', data)
  task.set('updated_at', now)
  task.set('device_id', DEVICE)
  task.set('deleted', false)
  doc.getMap('records').set(`task::${id}`, task)
  console.log(`  + ${title}`)
}

function listTasks() {
  const records = doc.getMap('records')
  let count = 0
  for (const [, record] of records) {
    if (record.get('deleted')) continue
    count++
    const data = record.get('data')
    console.log(`  ${data.get('done') ? '[x]' : '[ ]'} ${data.get('title')}`)
  }
  if (count === 0) console.log('  (no tasks)')
}

function fetchSync(body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const opts = {
      hostname: 'localhost', port: SERVER_PORT, path: '/sync',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }
    const req = http.request(opts, res => {
      let body = ''
      res.on('data', c => body += c)
      res.on('end', () => {
        try { resolve(JSON.parse(body)) } catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

async function sync() {
  const svRow = db.prepare(`SELECT value FROM meta WHERE key = 'sv'`).get()
  const lastSV = svRow ? svRow.value : null

  let updateB64, svB64
  if (lastSV) {
    updateB64 = Buffer.from(Y.encodeStateAsUpdate(doc, lastSV)).toString('base64')
    svB64 = lastSV.toString('base64')
  } else {
    updateB64 = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64')
    svB64 = Buffer.from(Y.encodeStateVector(new Y.Doc())).toString('base64')
  }

  const body = {
    device_id: DEVICE,
    state_vector: svB64,
    update: updateB64
  }

  process.stdout.write(`  syncing ${lastSV ? '(incremental)' : '(full)'}... `)
  const result = await fetchSync(body)

  if (result.update) {
    Y.applyUpdate(doc, Buffer.from(result.update, 'base64'))
  }

  const newSV = Buffer.from(Y.encodeStateVector(doc))
  db.prepare(`INSERT INTO meta (key, value) VALUES ('sv', ?) ON CONFLICT(key) DO UPDATE SET value = ?`)
    .run(newSV, newSV)

  console.log(`done`)
}

async function main() {
  console.log(`\n=== ${DEVICE} ===`)

  const records = doc.getMap('records')
  if (records.size === 0) {
    doc.transact(() => {
      if (DEVICE === 'device-a') {
        addTask('Buy groceries')
        addTask('Write quarterly report', true)
      } else if (DEVICE === 'device-b') {
        addTask('Read "Designing Data-Intensive Applications"')
        addTask('Call mom')
      } else {
        addTask('Demo task')
      }
    })
  }

  console.log('  before sync:')
  listTasks()

  await sync()

  console.log('  after sync:')
  listTasks()
}

main().catch(e => { console.error('error:', e); process.exit(1) })
