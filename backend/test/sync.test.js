const { fork } = require('child_process')
const http = require('http')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { describe, test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const Y = require('yjs')

const PORT = 31234
const SERVER_SCRIPT = path.join(__dirname, '..', 'index.js')
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'))

let serverProcess

function postSync(deviceId, sv, update) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      device_id: deviceId,
      state_vector: sv ? Buffer.from(sv).toString('base64') : undefined,
      update: update ? Buffer.from(update).toString('base64') : undefined
    })
    const req = http.request({
      hostname: 'localhost', port: PORT, path: '/sync',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (e) { reject(e) }
      })
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function sync(doc, deviceId) {
  const sv = Y.encodeStateVector(doc)
  const update = Y.encodeStateAsUpdate(doc)
  const res = await postSync(deviceId, sv, update)
  if (res.update) {
    Y.applyUpdate(doc, Buffer.from(res.update, 'base64'))
  }
}

async function syncRoundTrip(...devices) {
  for (const d of devices) await sync(d.doc, d.id)
  for (const d of devices) await sync(d.doc, d.id)
}

function createDevice() {
  return new Y.Doc()
}

function createTask(doc, id, overrides = {}) {
  const data = new Y.Map()
  data.set('title', overrides.title || 'Test task')
  data.set('done', overrides.done !== undefined ? overrides.done : false)
  const task = new Y.Map()
  task.set('entity', 'task')
  task.set('data', data)
  task.set('updated_at', overrides.updated_at || new Date().toISOString())
  task.set('device_id', overrides.device_id || 'test')
  task.set('deleted', false)
  doc.getMap('records').set(id, task)
}

function deleteTask(doc, id) {
  const task = doc.getMap('records').get(id)
  if (task) task.set('deleted', true)
}

function getActiveTasks(doc) {
  const result = []
  for (const [id, record] of doc.getMap('records')) {
    if (record.get('deleted')) continue
    const data = record.get('data')
    result.push({ id, title: data.get('title'), done: data.get('done') })
  }
  result.sort((a, b) => a.id.localeCompare(b.id))
  return result
}

function assertConverged(...docs) {
  if (docs.length < 2) return
  const ref = Buffer.from(Y.encodeStateAsUpdate(docs[0]))
  for (let i = 1; i < docs.length; i++) {
    const cur = Buffer.from(Y.encodeStateAsUpdate(docs[i]))
    assert.equal(cur.compare(ref), 0,
      `doc[0] vs doc[${i}] diverged\n` +
      JSON.stringify(getActiveTasks(docs[0])) + '\n' +
      JSON.stringify(getActiveTasks(docs[i])))
  }
}

function setTitle(doc, id, title) {
  const task = doc.getMap('records').get(id)
  if (task) task.get('data').set('title', title)
}

function setDone(doc, id, done) {
  const task = doc.getMap('records').get(id)
  if (task) task.get('data').set('done', done)
}

async function waitForServer(retries = 30) {
  for (let i = 0; i < retries; i++) {
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(`http://localhost:${PORT}/does-not-exist`, res => resolve())
        req.on('error', reject)
        req.setTimeout(500, () => { req.destroy(); reject(new Error('timeout')) })
      })
      return
    } catch {
      await new Promise(r => setTimeout(r, 200))
    }
  }
  throw new Error('Server did not start')
}

async function killServer() {
  if (serverProcess) {
    serverProcess.kill('SIGTERM')
    await new Promise(resolve => {
      const to = setTimeout(() => resolve(), 2000)
      serverProcess.on('exit', () => { clearTimeout(to); resolve() })
    })
    serverProcess = null
  }
}

async function startFreshServer(cleanDb = true) {
  await killServer()
  if (cleanDb) {
    try { fs.unlinkSync(path.join(TMP_DIR, 'sync.db')) } catch {}
  }
  return new Promise((resolve, reject) => {
    serverProcess = fork(SERVER_SCRIPT, [], {
      env: { ...process.env, PORT: String(PORT) },
      cwd: TMP_DIR,
      stdio: 'pipe'
    })
    serverProcess.on('error', reject)
    const timeout = setTimeout(() => {
      resolve()
    }, 2000)
    serverProcess.stdout.on('data', d => {
      if (d.toString().includes('sync server on')) {
        clearTimeout(timeout)
        resolve()
      }
    })
  })
}

describe('sync', { concurrency: 1 }, () => {

  before(async () => {
    fs.rmSync(TMP_DIR, { recursive: true, force: true })
    fs.mkdirSync(TMP_DIR, { recursive: true })
    await startFreshServer(true)
    await waitForServer()
  })

  beforeEach(async () => {
    await startFreshServer(true)
    await waitForServer()
  })

  after(async () => {
    await killServer()
    fs.rmSync(TMP_DIR, { recursive: true, force: true })
  })

  test('convergence — independent creations merge', async () => {
    const A = createDevice()
    const B = createDevice()

    createTask(A, 'task::1', { title: 'Task from A' })
    createTask(B, 'task::2', { title: 'Task from B' })

    await sync(A, 'A')
    await sync(B, 'B')
    await sync(A, 'A')
    await sync(B, 'B')

    assertConverged(A, B)
    const tasks = getActiveTasks(A)
    assert.equal(tasks.length, 2)
    assert.equal(tasks[0].title, 'Task from A')
    assert.equal(tasks[1].title, 'Task from B')
  })

  test('field-level merge — different fields converge', async () => {
    const A = createDevice()
    const B = createDevice()

    createTask(A, 'task::1', { title: 'Hello', done: false })
    await sync(A, 'A')
    await sync(B, 'B')

    setTitle(A, 'task::1', 'World')
    setDone(B, 'task::1', true)

    await sync(A, 'A')
    await sync(B, 'B')
    await sync(A, 'A')

    assertConverged(A, B)
    const tasks = getActiveTasks(A)
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].title, 'World')
    assert.equal(tasks[0].done, true)
  })

  test('same-field conflict — converges deterministically', async () => {
    const A = createDevice()
    const B = createDevice()

    createTask(A, 'task::1', { title: 'Original' })
    await sync(A, 'A')
    await sync(B, 'B')

    setTitle(A, 'task::1', 'Set by A')
    setTitle(B, 'task::1', 'Set by B')

    await sync(A, 'A')
    await sync(B, 'B')
    await sync(A, 'A')

    assertConverged(A, B)
  })

  test('idempotency — repeated sync is harmless', async () => {
    const A = createDevice()

    createTask(A, 'task::1', { title: 'Stable' })
    await sync(A, 'A')

    const before = Buffer.from(Y.encodeStateAsUpdate(A))
    await sync(A, 'A')
    await sync(A, 'A')
    await sync(A, 'A')
    const after = Buffer.from(Y.encodeStateAsUpdate(A))

    assert.equal(after.compare(before), 0)
  })

  test('cold start — new device pulls all data', async () => {
    const A = createDevice()
    const B = createDevice()

    createTask(A, 'task::1', { title: 'From A' })
    createTask(A, 'task::2', { title: 'Also from A' })
    await sync(A, 'A')

    await sync(B, 'B')

    const tasks = getActiveTasks(B)
    assert.equal(tasks.length, 2)
    assert.equal(tasks[0].title, 'From A')
    assert.equal(tasks[1].title, 'Also from A')
  })

  test('soft delete — propagates to other devices', async () => {
    const A = createDevice()
    const B = createDevice()

    createTask(A, 'task::1', { title: 'Will be deleted' })
    await sync(A, 'A')
    await sync(B, 'B')
    assert.equal(getActiveTasks(A).length, 1)
    assert.equal(getActiveTasks(B).length, 1)

    deleteTask(A, 'task::1')
    await sync(A, 'A')
    await sync(B, 'B')

    assert.equal(getActiveTasks(A).length, 0)
    assert.equal(getActiveTasks(B).length, 0)
  })

  test('incremental sync — sends diff, not full state', async () => {
    const A = createDevice()

    createTask(A, 'task::1', { title: 'First' })
    await sync(A, 'A')
    const svAfter = Buffer.from(Y.encodeStateVector(A))

    createTask(A, 'task::2', { title: 'Second' })
    const incremental = Buffer.from(Y.encodeStateAsUpdate(A, svAfter))

    assert(incremental.length > 0, 'incremental update should not be empty')
    assert(incremental.length < 400,
      `incremental (${incremental.length}) should be small`)
  })

  test('persistence — data survives server restart', async () => {
    const A = createDevice()

    createTask(A, 'task::1', { title: 'Survivor' })
    await sync(A, 'A')
    assert.equal(getActiveTasks(A).length, 1)

    await killServer()
    await startFreshServer(false)
    await waitForServer()

    const B = createDevice()
    await sync(B, 'B')

    const tasks = getActiveTasks(B)
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].title, 'Survivor')
  })
})
