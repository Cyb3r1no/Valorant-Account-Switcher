#!/usr/bin/env node
/**
 * Riot Client Diagnostic Script
 * 
 * Standalone diagnostic tool to analyze Riot Client spawn behavior.
 * Does NOT use Electron APIs or existing project code.
 * Uses pure Node.js + child_process + PowerShell only.
 * 
 * Usage:
 *   node scripts/riot-diagnostic.mjs
 * 
 * Output:
 *   - Console logs with timestamps
 *   - riot-diagnostic.log file with full results
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// Configuration
const RIOT_PATH = 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe'
const RIOT_CWD = 'C:\\Riot Games\\Riot Client'
const POLL_INTERVAL_MS = 500
const TOTAL_DURATION_MS = 30_000
const LOG_FILE = 'riot-diagnostic.log'

// Process names to monitor
const PROCESS_NAMES = [
  'RiotClientServices.exe',
  'RiotClientUx.exe',
  'Riot Client.exe',
  'RiotClientUxRender.exe'
]

// State tracking
const state = {
  startTime: 0,
  servicesFirstSeen: null,
  uxFirstSeen: null,
  windowFirstSeen: null,
  servicesLastSeen: null,
  servicesDied: false,
  totalProcessesSeen: new Set(),
  polls: [],
  errors: []
}

// Logging
const logLines = []

function log(message) {
  const timestamp = new Date().toISOString()
  const line = `[${timestamp}] ${message}`
  console.log(line)
  logLines.push(line)
}

function logError(message) {
  const timestamp = new Date().toISOString()
  const line = `[${timestamp}] ERROR: ${message}`
  console.error(line)
  logLines.push(line)
  state.errors.push(message)
}

// Helper: Sleep
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Helper: Run PowerShell command and return stdout
async function runPowerShell(script, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-Command', script
    ]
    
    const child = spawn('powershell.exe', args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    
    let stdout = ''
    let stderr = ''
    let timedOut = false
    
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    
    child.stdout.on('data', (data) => {
      stdout += data.toString()
    })
    
    child.stderr.on('data', (data) => {
      stderr += data.toString()
    })
    
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        timedOut
      })
    })
    
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({
        ok: false,
        exitCode: -1,
        stdout: '',
        stderr: err.message,
        timedOut: false
      })
    })
  })
}

// Step 1: Kill all Riot processes
async function killAllRiotProcesses() {
  log('========== STEP 1: KILLING ALL RIOT PROCESSES ==========')
  
  for (const name of PROCESS_NAMES) {
    const script = `taskkill /IM "${name}" /F /T 2>$null; $true`
    const result = await runPowerShell(script)
    log(`  taskkill ${name}: exitCode=${result.exitCode}`)
  }
  
  // Wait and verify
  log('  Waiting 2 seconds for processes to terminate...')
  await sleep(2000)
  
  // Check if any processes remain
  const remaining = await getRunningRiotProcesses()
  if (remaining.length > 0) {
    log(`  WARNING: ${remaining.length} processes still running: ${remaining.map(p => p.name).join(', ')}`)
    // Try killing again
    for (const name of PROCESS_NAMES) {
      await runPowerShell(`taskkill /IM "${name}" /F /T 2>$null; $true`)
    }
    await sleep(1000)
  }
  
  const finalRemaining = await getRunningRiotProcesses()
  if (finalRemaining.length === 0) {
    log('  All Riot processes terminated successfully')
  } else {
    logError(`Failed to terminate all processes: ${finalRemaining.map(p => p.name).join(', ')}`)
  }
  
  return finalRemaining.length === 0
}

// Get running Riot processes
async function getRunningRiotProcesses() {
  const namesFilter = PROCESS_NAMES.map(n => `'${n}'`).join(',')
  const script = `
$names = @(${namesFilter})
Get-Process | Where-Object { $names -contains $_.Name -or $names -contains ($_.Name + '.exe') } |
  Select-Object Id, Name, MainWindowHandle, MainWindowTitle |
  ConvertTo-Json -Depth 3
`
  
  const result = await runPowerShell(script)
  if (!result.ok || !result.stdout) {
    return []
  }
  
  try {
    const parsed = JSON.parse(result.stdout)
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return arr.filter(p => p && p.Id).map(p => ({
      pid: p.Id,
      name: p.Name,
      hasWindow: p.MainWindowHandle && Number(p.MainWindowHandle) !== 0,
      windowTitle: p.MainWindowTitle || ''
    }))
  } catch {
    return []
  }
}

// Get window titles containing "Riot"
async function getRiotWindowTitles() {
  const script = `
Get-Process | Where-Object { $_.MainWindowTitle -like '*Riot*' } |
  Select-Object Id, Name, MainWindowTitle |
  ConvertTo-Json -Depth 3
`
  
  const result = await runPowerShell(script)
  if (!result.ok || !result.stdout) {
    return []
  }
  
  try {
    const parsed = JSON.parse(result.stdout)
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return arr.filter(p => p && p.MainWindowTitle).map(p => ({
      pid: p.Id,
      name: p.Name,
      title: p.MainWindowTitle
    }))
  } catch {
    return []
  }
}

// Step 2: Launch RiotClientServices.exe
async function launchRiot() {
  log('========== STEP 2: LAUNCHING RIOT CLIENT ==========')
  log(`  Path: ${RIOT_PATH}`)
  log(`  CWD: ${RIOT_CWD}`)
  log(`  Args: --launch-product=riot-client --launch-patchline=live`)
  
  // Check if executable exists
  if (!fs.existsSync(RIOT_PATH)) {
    logError(`Riot executable not found at: ${RIOT_PATH}`)
    return false
  }
  
  const script = `Start-Process -FilePath "${RIOT_PATH}" -WorkingDirectory "${RIOT_CWD}" -ArgumentList "--launch-product=riot-client","--launch-patchline=live"`
  log(`  PowerShell command: ${script}`)
  
  const result = await runPowerShell(script, 15000)
  
  if (result.ok) {
    log('  Start-Process executed successfully')
    state.startTime = Date.now()
    return true
  } else {
    logError(`Start-Process failed: exitCode=${result.exitCode}, stderr=${result.stderr}`)
    return false
  }
}

// Step 3: Poll for 30 seconds
async function pollForProcesses() {
  log('========== STEP 3: POLLING FOR 30 SECONDS ==========')
  
  const endTime = Date.now() + TOTAL_DURATION_MS
  let pollNum = 0
  
  while (Date.now() < endTime) {
    pollNum++
    const elapsed = Date.now() - state.startTime
    
    // Get current processes
    const processes = await getRunningRiotProcesses()
    const windows = await getRiotWindowTitles()
    
    // Check specific processes
    const hasServices = processes.some(p => 
      p.name.toLowerCase() === 'riotclientservices' || 
      p.name.toLowerCase() === 'riotclientservices.exe'
    )
    const hasUx = processes.some(p => 
      p.name.toLowerCase() === 'riotclientux' || 
      p.name.toLowerCase() === 'riotclientux.exe' ||
      p.name.toLowerCase() === 'riot client' ||
      p.name.toLowerCase() === 'riot client.exe'
    )
    const hasWindow = windows.length > 0
    
    // Track first detections
    if (hasServices && !state.servicesFirstSeen) {
      state.servicesFirstSeen = elapsed
      log(`  [${elapsed}ms] SERVICES FIRST DETECTED`)
    }
    if (hasUx && !state.uxFirstSeen) {
      state.uxFirstSeen = elapsed
      log(`  [${elapsed}ms] UX FIRST DETECTED`)
    }
    if (hasWindow && !state.windowFirstSeen) {
      state.windowFirstSeen = elapsed
      log(`  [${elapsed}ms] WINDOW FIRST DETECTED: ${windows.map(w => w.title).join(', ')}`)
    }
    
    // Track services dying
    if (state.servicesFirstSeen && hasServices) {
      state.servicesLastSeen = elapsed
    }
    if (state.servicesFirstSeen && !hasServices && !state.servicesDied) {
      state.servicesDied = true
      log(`  [${elapsed}ms] WARNING: SERVICES DIED!`)
    }
    
    // Track all processes seen
    for (const p of processes) {
      state.totalProcessesSeen.add(p.name)
    }
    
    // Store poll data
    state.polls.push({
      pollNum,
      elapsed,
      hasServices,
      hasUx,
      hasWindow,
      processCount: processes.length,
      processNames: processes.map(p => p.name),
      windowTitles: windows.map(w => w.title)
    })
    
    // Log every 5 polls (2.5 seconds)
    if (pollNum % 5 === 0) {
      const windowInfo = hasWindow ? `, windows=${windows.map(w => `"${w.title}"`).join(',')}` : ''
      log(`  [${elapsed}ms] Poll ${pollNum}: services=${hasServices}, ux=${hasUx}, window=${hasWindow}, procs=${processes.map(p => p.name).join(',')}${windowInfo}`)
    }
    
    await sleep(POLL_INTERVAL_MS)
  }
  
  log(`  Polling complete. Total polls: ${pollNum}`)
}

// Step 4: Generate summary
function generateSummary() {
  log('========== DIAGNOSTIC SUMMARY ==========')
  
  const summary = {
    timestamp: new Date().toISOString(),
    riot_path: RIOT_PATH,
    riot_cwd: RIOT_CWD,
    
    // Timing results
    time_to_services_ms: state.servicesFirstSeen,
    time_to_ux_ms: state.uxFirstSeen,
    time_to_window_ms: state.windowFirstSeen,
    
    // Process tracking
    total_processes_seen: Array.from(state.totalProcessesSeen),
    did_services_die_early: state.servicesDied,
    services_last_seen_ms: state.servicesLastSeen,
    
    // Status flags
    services_spawned: state.servicesFirstSeen !== null,
    ux_spawned: state.uxFirstSeen !== null,
    window_detected: state.windowFirstSeen !== null,
    
    // Errors
    errors: state.errors,
    
    // Analysis
    diagnosis: []
  }
  
  // Generate diagnosis
  if (!summary.services_spawned) {
    summary.diagnosis.push('CRITICAL: RiotClientServices.exe never started')
  } else if (summary.did_services_die_early && !summary.ux_spawned) {
    summary.diagnosis.push('CRITICAL: Services started but died before UX spawned')
  }
  
  if (summary.services_spawned && !summary.ux_spawned) {
    summary.diagnosis.push('ISSUE: Services running but UX (Riot Client.exe/RiotClientUx.exe) never spawned')
  }
  
  if (summary.ux_spawned && !summary.window_detected) {
    summary.diagnosis.push('ISSUE: UX process running but no window with "Riot" in title detected')
  }
  
  if (summary.services_spawned && summary.ux_spawned && summary.window_detected) {
    summary.diagnosis.push('OK: Full startup sequence completed successfully')
  }
  
  // Calculate time deltas
  if (summary.time_to_services_ms && summary.time_to_ux_ms) {
    summary.services_to_ux_delta_ms = summary.time_to_ux_ms - summary.time_to_services_ms
  }
  if (summary.time_to_ux_ms && summary.time_to_window_ms) {
    summary.ux_to_window_delta_ms = summary.time_to_window_ms - summary.time_to_ux_ms
  }
  
  // Print summary
  log('')
  log('TIMING:')
  log(`  time_to_services_ms: ${summary.time_to_services_ms ?? 'NEVER'}`)
  log(`  time_to_ux_ms: ${summary.time_to_ux_ms ?? 'NEVER'}`)
  log(`  time_to_window_ms: ${summary.time_to_window_ms ?? 'NEVER'}`)
  if (summary.services_to_ux_delta_ms) {
    log(`  services_to_ux_delta_ms: ${summary.services_to_ux_delta_ms}`)
  }
  if (summary.ux_to_window_delta_ms) {
    log(`  ux_to_window_delta_ms: ${summary.ux_to_window_delta_ms}`)
  }
  
  log('')
  log('PROCESSES:')
  log(`  total_processes_seen: ${summary.total_processes_seen.join(', ') || 'NONE'}`)
  log(`  did_services_die_early: ${summary.did_services_die_early}`)
  
  log('')
  log('STATUS:')
  log(`  services_spawned: ${summary.services_spawned}`)
  log(`  ux_spawned: ${summary.ux_spawned}`)
  log(`  window_detected: ${summary.window_detected}`)
  
  log('')
  log('DIAGNOSIS:')
  for (const d of summary.diagnosis) {
    log(`  - ${d}`)
  }
  
  if (summary.errors.length > 0) {
    log('')
    log('ERRORS:')
    for (const e of summary.errors) {
      log(`  - ${e}`)
    }
  }
  
  return summary
}

// Step 5: Write log file
function writeLogFile(summary) {
  const logPath = path.join(process.cwd(), LOG_FILE)
  
  const content = [
    '='.repeat(60),
    'RIOT CLIENT DIAGNOSTIC LOG',
    `Generated: ${new Date().toISOString()}`,
    '='.repeat(60),
    '',
    ...logLines,
    '',
    '='.repeat(60),
    'SUMMARY JSON',
    '='.repeat(60),
    JSON.stringify(summary, null, 2),
    '',
    '='.repeat(60),
    'POLL DATA',
    '='.repeat(60),
    JSON.stringify(state.polls, null, 2)
  ].join('\n')
  
  fs.writeFileSync(logPath, content, 'utf8')
  log('')
  log(`Log written to: ${logPath}`)
}

// Main
async function main() {
  console.log('='.repeat(60))
  console.log('RIOT CLIENT DIAGNOSTIC TOOL')
  console.log('='.repeat(60))
  console.log('')
  
  // Check platform
  if (process.platform !== 'win32') {
    console.error('ERROR: This diagnostic tool only works on Windows.')
    process.exit(1)
  }
  
  log(`Platform: ${process.platform}`)
  log(`Node version: ${process.version}`)
  log(`CWD: ${process.cwd()}`)
  log('')
  
  // Step 1: Kill all processes
  const killed = await killAllRiotProcesses()
  if (!killed) {
    log('WARNING: Could not fully terminate existing processes, continuing anyway...')
  }
  log('')
  
  // Wait a moment
  await sleep(1000)
  
  // Step 2: Launch Riot
  const launched = await launchRiot()
  if (!launched) {
    logError('Failed to launch Riot Client. Aborting.')
    const summary = generateSummary()
    writeLogFile(summary)
    process.exit(1)
  }
  log('')
  
  // Step 3: Poll for 30 seconds
  await pollForProcesses()
  log('')
  
  // Step 4: Generate summary
  const summary = generateSummary()
  
  // Step 5: Write log file
  writeLogFile(summary)
  
  // Exit with appropriate code
  if (summary.services_spawned && summary.ux_spawned && summary.window_detected) {
    log('')
    log('RESULT: Riot Client startup appears healthy.')
    process.exit(0)
  } else {
    log('')
    log('RESULT: Issues detected with Riot Client startup. See diagnosis above.')
    process.exit(1)
  }
}

main().catch(err => {
  console.error('Unhandled error:', err)
  process.exit(1)
})
