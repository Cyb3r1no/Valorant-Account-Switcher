import { app, BrowserWindow, dialog, Menu } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Import elevation flag for detection (no forced elevation at startup)
import { ELEVATION_FLAG } from '../lib/elevation.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const isDev = !app.isPackaged

const APP_NAME = 'Valorant Account Switcher'
const APP_ID = 'com.valo.switcher'

try {
  app.setName(APP_NAME)
  app.setAppUserModelId(APP_ID)
} catch {
  // ignore
}

function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true })
  } catch {
    // ignore
  }
}

function getUserDataDirs() {
  const userData = app.getPath('userData')
  const dataDir = path.join(userData, 'data')
  const logDir = path.join(userData, 'logs')
  return { userData, dataDir, logDir }
}

function buildEnvForBackend() {
  const { dataDir, logDir } = getUserDataDirs()
  ensureDir(dataDir)
  ensureDir(logDir)

  return {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    SWITCHER_ACCOUNTS_TXT: path.join(dataDir, 'accounts.txt'),
    SWITCHER_LOG_DIR: logDir,
  }
}

function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs

  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume()
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
          resolve(true)
        } else {
          retry()
        }
      })

      req.on('error', retry)
      req.setTimeout(2_000, () => {
        req.destroy(new Error('timeout'))
      })
    }

    const retry = () => {
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for server: ${url}`))
        return
      }
      setTimeout(attempt, 350)
    }

    attempt()
  })
}

/**
 * Start the Next.js standalone server in a subprocess.
 *
 * In packaged mode, the server bundle is shipped to:
 *   <resources>/next/server.js
 */
function startNextStandaloneServer() {
  const port = Number(process.env.SWITCHER_PORT || 3210)

  const resourcesNextDir = path.join(process.resourcesPath, 'next')
  const serverEntry = path.join(resourcesNextDir, 'server.js')

  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing Next standalone server at ${serverEntry}. Did you run the packaging build step?`)
  }

  const env = {
    ...buildEnvForBackend(),
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    ELECTRON_RUN_AS_NODE: '1',
  }

  const child = spawn(process.execPath, [serverEntry], {
    cwd: resourcesNextDir,
    env,
    windowsHide: true,
    stdio: 'inherit',
  })

  child.on('exit', (code) => {
    if (code && code !== 0) {
      // This is mainly for debugging in packaged apps.
      // The renderer will show a connection error anyway.
      console.error(`Next server exited with code ${code}`)
    }
  })

  return { port, child }
}

/** @type {import('node:child_process').ChildProcess | null} */
let nextServerChild = null

/**
 * Dev mode assumes you run `next dev` externally.
 */
async function resolveAppUrl() {
  if (isDev) {
    return process.env.ELECTRON_START_URL || 'http://localhost:3000'
  }

  const { port, child } = startNextStandaloneServer()
  nextServerChild = child
  const url = `http://127.0.0.1:${port}`
  await waitForHttp(url)
  return url
}

async function createMainWindow() {
  // Remove the default application menu for a cleaner UI
  Menu.setApplicationMenu(null)

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    backgroundColor: '#0b0f16',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: path.join(app.getAppPath(), 'electron', 'preload.mjs'),
    },
  })

  win.once('ready-to-show', () => win.show())

  const url = await resolveAppUrl()
  await win.loadURL(url)

  if (isDev) {
    win.webContents.openDevTools({ mode: 'detach' })
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  if (nextServerChild) {
    try {
      nextServerChild.kill('SIGTERM')
    } catch {
      // ignore
    }
    nextServerChild = null
  }
})

app.whenReady().then(async () => {
  try {
    // Check if we're running with the elevation flag (we were relaunched elevated)
    const wasElevated = process.argv.includes(ELEVATION_FLAG)
    
    if (wasElevated) {
      console.log('[MAIN] Running with elevated privileges (--elevated flag)')
    } else {
      // No forced elevation at startup - let injection fail first, then offer elevation
      // This avoids unnecessary UAC prompts when Riot isn't running as admin
      console.log('[MAIN] Running without forced elevation')
      console.log('[MAIN] Elevation will be requested only if input injection fails due to IL mismatch')
    }
    
    await createMainWindow()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    dialog.showErrorBox('Startup failed', msg)
    app.quit()
  }
})
