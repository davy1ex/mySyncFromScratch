const { fork, execFile } = require('child_process')
const http = require('http')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { describe, test, before, after } = require('node:test')
const assert = require('node:assert/strict')

const PORT = 31235
const SERVER_SCRIPT = path.join(__dirname, '..', 'index.js')
const CLI_SCRIPT = path.join(__dirname, '..', '..', 'app', 'index.js')
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-test-'))

let serverProcess

function runClient(device, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const child = execFile('node', [CLI_SCRIPT, device], {
      env: { ...process.env, SERVER_PORT: String(PORT) },
      timeout: timeoutMs,
      cwd: TMP_DIR
    }, (err, stdout, stderr) => {
      if (err) {
        if (err.killed) reject(new Error(`timeout (${timeoutMs}ms)`))
        else reject(new Error(`exit ${err.code}: ${stderr}`))
      } else {
        resolve(stdout)
      }
    })
  })
}

async function waitForServer() {
  for (let i = 0; i < 30; i++) {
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

function startServer() {
  return new Promise((resolve) => {
    serverProcess = fork(SERVER_SCRIPT, [], {
      env: { ...process.env, PORT: String(PORT) },
      cwd: TMP_DIR,
      stdio: 'pipe'
    })
    serverProcess.stdout.on('data', d => {
      if (d.toString().includes('sync server on')) resolve()
    })
    setTimeout(() => resolve(), 3000)
  })
}

describe('smoke', { concurrency: 1 }, () => {

  before(async () => {
    await startServer()
    await waitForServer()
  })

  after(() => {
    if (serverProcess) serverProcess.kill()
    fs.rmSync(TMP_DIR, { recursive: true, force: true })
  })

  test('device-a creates tasks and syncs', async () => {
    const out = await runClient('device-a')
    assert.ok(out.includes('Buy groceries'))
    assert.ok(out.includes('Write quarterly report'))
    assert.ok(out.includes('[x]'))
    assert.ok(out.includes('syncing'))
  })

  test('device-b sees device-a tasks after sync', async () => {
    const out = await runClient('device-b')
    assert.ok(out.includes('Read "Designing Data-Intensive Applications"'))
    assert.ok(out.includes('Buy groceries'))
    assert.ok(out.includes('Write quarterly report'))
  })

  test('device-a sees merged state on second run', async () => {
    const out = await runClient('device-a')
    assert.ok(out.includes('Read "Designing Data-Intensive Applications"'))
    assert.ok(out.includes('syncing (incremental)'))
  })

  test('fresh device gets all existing data', async () => {
    const out = await runClient('device-c')
    assert.ok(out.includes('Demo task'))
    assert.ok(out.includes('Buy groceries'))
    assert.ok(out.includes('Write quarterly report'))
  })
})
