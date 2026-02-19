/**
 * Script path resolution for production and development environments.
 * 
 * In production (packaged Electron app):
 *   Scripts are in: process.resourcesPath/scripts/
 * 
 * In development:
 *   Scripts are in: <repo>/scripts/
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Get __dirname equivalent for ES modules
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/**
 * Check if running in packaged Electron app.
 * Uses multiple methods for reliability.
 */
export function isPackaged() {
  // Method 1: Check for resourcesPath (only exists in packaged app)
  // In dev, resourcesPath points to electron's resources folder in node_modules
  if (process.resourcesPath && !process.resourcesPath.includes('node_modules')) {
    return true
  }

  // Method 2: Check ELECTRON_IS_PACKAGED env var (set by some setups)
  if (process.env.ELECTRON_IS_PACKAGED === 'true') {
    return true
  }

  // Method 3: Check if running from asar archive
  if (typeof process.mainModule?.filename === 'string' && process.mainModule.filename.includes('.asar')) {
    return true
  }

  return false
}

/**
 * Resolve path to a script file.
 * 
 * @param {string} scriptName - Script filename (e.g., 'login-test.mjs')
 * @returns {string} Absolute path to the script
 */
export function resolveScriptPath(scriptName) {
  const packaged = isPackaged()
  
  let scriptPath
  if (packaged) {
    // Production: scripts are in resources/scripts/
    scriptPath = path.join(process.resourcesPath, 'scripts', scriptName)
  } else {
    // Development: scripts are in <repo>/scripts/
    scriptPath = path.join(__dirname, '..', 'scripts', scriptName)
  }

  console.log(`[SCRIPT_PATH] Resolved "${scriptName}":`)
  console.log(`  - Packaged: ${packaged}`)
  console.log(`  - Path: ${scriptPath}`)

  return scriptPath
}

/**
 * Get the login-test.mjs script path.
 */
export function getLoginTestScriptPath() {
  return resolveScriptPath('login-test.mjs')
}

/**
 * Get the timing-benchmark.mjs script path.
 */
export function getTimingBenchmarkScriptPath() {
  return resolveScriptPath('timing-benchmark.mjs')
}
