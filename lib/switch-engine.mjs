import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'

import { createLogger, createRiotProcessController, sendRiotLoginKeys, getRunningRiotProcesses } from './riot-process-control.mjs'
import { loadAccountById } from './accounts-store.mjs'
import { 
  getIntegrityLevels, 
  ensureRiotForeground, 
  injectCredentials,
  checkElevationNeeded,
  requestElevation,
  getForegroundInfo
} from './native-input.mjs'

// ============================================================================
// STATE MACHINE DEFINITION
// ============================================================================

/**
 * Switch states - deterministic state machine for account switching.
 * Flow: WAIT_UX_VISIBLE → WAIT_FOREGROUND → ENTER_CREDENTIALS (with 500ms settle delay)
 */
export const SwitchState = {
  INIT: 'INIT',
  CHECK_INTEGRITY: 'CHECK_INTEGRITY',
  STOP_UX: 'STOP_UX',
  WAIT_UX_STOPPED: 'WAIT_UX_STOPPED',
  START_RIOT: 'START_RIOT',
  WAIT_UX_VISIBLE: 'WAIT_UX_VISIBLE',
  WAIT_FOREGROUND: 'WAIT_FOREGROUND',
  ENTER_CREDENTIALS: 'ENTER_CREDENTIALS',
  VERIFY_SUCCESS: 'VERIFY_SUCCESS',
  COMPLETE: 'COMPLETE',
  FAILED: 'FAILED',
  NEEDS_ELEVATION: 'NEEDS_ELEVATION',
}

/**
 * State transition rules - defines valid transitions.
 * WAIT_FOREGROUND now transitions directly to ENTER_CREDENTIALS (no WAIT_INPUT_READY).
 */
const STATE_TRANSITIONS = {
  [SwitchState.INIT]: [SwitchState.CHECK_INTEGRITY, SwitchState.FAILED],
  [SwitchState.CHECK_INTEGRITY]: [SwitchState.STOP_UX, SwitchState.FAILED],
  [SwitchState.STOP_UX]: [SwitchState.WAIT_UX_STOPPED, SwitchState.FAILED],
  [SwitchState.WAIT_UX_STOPPED]: [SwitchState.START_RIOT, SwitchState.FAILED],
  [SwitchState.START_RIOT]: [SwitchState.WAIT_UX_VISIBLE, SwitchState.FAILED],
  [SwitchState.WAIT_UX_VISIBLE]: [SwitchState.WAIT_FOREGROUND, SwitchState.FAILED],
  [SwitchState.WAIT_FOREGROUND]: [SwitchState.ENTER_CREDENTIALS, SwitchState.FAILED],
  [SwitchState.ENTER_CREDENTIALS]: [SwitchState.VERIFY_SUCCESS, SwitchState.FAILED],
  [SwitchState.VERIFY_SUCCESS]: [SwitchState.COMPLETE, SwitchState.FAILED],
  [SwitchState.COMPLETE]: [],
  [SwitchState.FAILED]: [],
  [SwitchState.NEEDS_ELEVATION]: [], // Deprecated - elevation happens on-demand
}

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Timeouts for each state (in milliseconds).
 * These are MAXIMUM wait times, not arbitrary delays.
 */
const STATE_TIMEOUTS = {
  [SwitchState.CHECK_INTEGRITY]: 10_000,
  [SwitchState.STOP_UX]: 5_000,
  [SwitchState.WAIT_UX_STOPPED]: 10_000,
  [SwitchState.START_RIOT]: 5_000,
  [SwitchState.WAIT_UX_VISIBLE]: 20_000,
  [SwitchState.WAIT_FOREGROUND]: 3_000, // Max 3 seconds - proceed anyway if verification fails
  [SwitchState.ENTER_CREDENTIALS]: 30_000,
  [SwitchState.VERIFY_SUCCESS]: 5_000,
}

/**
 * Polling intervals for condition checks (in milliseconds).
 * All reduced to 100ms for faster switching (<2s goal).
 */
const POLL_INTERVALS = {
  UX_STOPPED: 100,
  UX_VISIBLE: 100,
  FOREGROUND: 100,
}

/**
 * Fixed delay after foreground is acquired before typing (in milliseconds).
 * Allows CEF to settle without unreliable WM_GETTEXT polling.
 */
const FOREGROUND_SETTLE_DELAY_MS = 500

/**
 * Retry configuration.
 */
const RETRY_CONFIG = {
  FOREGROUND_MAX_ATTEMPTS: 3, // Max attempts to bring Riot to foreground
  FOREGROUND_ATTEMPT_TIMEOUT_MS: 300, // Max time per attempt (3 attempts = ~1 second)
}

/**
 * UX process names to detect/kill.
 * Services (RiotClientServices.exe) are NOT in this list.
 */
const UX_PROCESS_NAMES = ['RiotClientUx.exe', 'Riot Client.exe']

// ============================================================================
// TYPES
// ============================================================================

/**
 * @typedef {Object} StateMetrics
 * @property {string} state - State name
 * @property {number} startMs - Start timestamp
 * @property {number} endMs - End timestamp
 * @property {number} durationMs - Time spent in state
 */

/**
 * @typedef {Object} SwitchMetrics
 * @property {number} time_to_ux_stopped_ms - Time to stop UX processes
 * @property {number} time_to_ux_visible_ms - Time until UX process detected
 * @property {number} time_to_input_ready_ms - Time until input fields ready
 * @property {number} total_switch_ms - Total switch duration
 * @property {StateMetrics[]} stateTimings - Per-state timing data
 */

/**
 * @typedef {Object} SwitchResult
 * @property {boolean} ok
 * @property {string} operationId
 * @property {string} finalState
 * @property {string[]} stateHistory
 * @property {SwitchMetrics} metrics
 * @property {Object} environment
 * @property {number} restartCount
 * @property {string | null} error
 */

// ============================================================================
// ENVIRONMENT DETECTION
// ============================================================================

/**
 * Get environment info for logging and debugging.
 * Critical for diagnosing packaged vs dev differences.
 */
function getEnvironmentInfo() {
  const isPackaged = !!(process.resourcesPath && !process.resourcesPath.includes('node_modules'))
  return {
    isPackaged,
    platform: process.platform,
    cwd: process.cwd(),
    execPath: process.execPath,
    resourcesPath: process.resourcesPath || null,
    nodeVersion: process.version,
  }
}

// ============================================================================
// STATE MACHINE IMPLEMENTATION
// ============================================================================

/**
 * State machine context - holds all data needed during switch.
 */
class SwitchContext {
  constructor(opts, logger) {
    this.operationId = crypto.randomUUID()
    this.logger = logger
    this.accountId = opts.accountId
    this.account = null
    this.riotClientPath = opts.riotClientPath
    this.onProgress = opts.onProgress ?? (() => {})
    
    // State tracking
    this.currentState = SwitchState.INIT
    this.stateHistory = [SwitchState.INIT]
    this.stateTimings = []
    this.stateStartTime = Date.now()
    this.switchStartTime = Date.now()
    
    // High-resolution profiling (performance.now())
    this.profileStartTime = performance.now()
    this.stateProfileStart = performance.now()
    
    // Metrics
    this.metrics = {
      time_to_ux_stopped_ms: null,
      time_to_ux_visible_ms: null,
      time_to_foreground_ms: null,
      total_switch_ms: null,
      stateTimings: [],
    }
    
    // Retry tracking
    this.restartCount = 0
    
    // Environment
    this.environment = getEnvironmentInfo()
    
    // Integrity info
    this.integrityInfo = null
    this.needsElevation = false
    
    // Error tracking
    this.error = null
    
    // Riot controller
    this.riot = createRiotProcessController({ logger })
    
    // Use native input (SendInput API) instead of SendKeys
    this.useNativeInput = opts.useNativeInput ?? true
  }
  
  /**
   * Transition to a new state with logging and high-resolution profiling.
   */
  transition(newState) {
    const oldState = this.currentState
    const now = Date.now()
    const stateDuration = now - this.stateStartTime
    
    // High-resolution profiling
    const profileNow = performance.now()
    const stateDurationHR = profileNow - this.stateProfileStart
    const totalElapsedHR = profileNow - this.profileStartTime
    
    // Profile exit log
    console.log(`[PROFILE][EXIT] ${oldState} duration=${stateDurationHR.toFixed(2)}ms totalElapsed=${totalElapsedHR.toFixed(2)}ms`)
    
    // Validate transition
    const validTransitions = STATE_TRANSITIONS[oldState] || []
    if (!validTransitions.includes(newState)) {
      this.logger.error('Invalid state transition', { from: oldState, to: newState, valid: validTransitions })
      throw new Error(`Invalid state transition: ${oldState} → ${newState}`)
    }
    
    // Record timing for previous state (high-resolution)
    const timing = {
      state: oldState,
      startMs: this.stateStartTime,
      endMs: now,
      durationMs: stateDuration,
      durationHR: stateDurationHR,
    }
    this.stateTimings.push(timing)
    this.metrics.stateTimings.push(timing)
    
    // Log transition
    const logLine = `[SWITCH][STATE_CHANGE] ${oldState} → ${newState}`
    console.log(logLine)
    this.logger.info(logLine, {
      operationId: this.operationId,
      from: oldState,
      to: newState,
      durationMs: stateDuration,
      durationHR: stateDurationHR,
      elapsedMs: now - this.switchStartTime,
      totalElapsedHR,
    })
    
    // Update state
    this.currentState = newState
    this.stateHistory.push(newState)
    this.stateStartTime = now
    this.stateProfileStart = profileNow
    
    // Profile enter log for new state
    console.log(`[PROFILE][ENTER] ${newState} at ${profileNow.toFixed(2)}ms (totalElapsed=${totalElapsedHR.toFixed(2)}ms)`)
    
    // Emit progress
    this.onProgress({
      type: 'state_change',
      from: oldState,
      to: newState,
      durationMs: stateDuration,
      durationHR: stateDurationHR,
      totalElapsedHR,
    })
  }
  
  /**
   * Fail the switch with an error.
   */
  fail(error) {
    this.error = error
    this.logger.error('Switch failed', { 
      operationId: this.operationId, 
      error,
      currentState: this.currentState,
      stateHistory: this.stateHistory,
    })
    
    if (this.currentState !== SwitchState.FAILED) {
      this.transition(SwitchState.FAILED)
    }
  }
  
  /**
   * Get elapsed time since switch started.
   */
  elapsed() {
    return Date.now() - this.switchStartTime
  }
  
  /**
   * Finalize metrics.
   */
  finalizeMetrics() {
    this.metrics.total_switch_ms = this.elapsed()
  }
}

// ============================================================================
// STATE HANDLERS
// ============================================================================

/**
 * INIT → CHECK_INTEGRITY
 * Load account and validate inputs.
 */
async function handleInit(ctx) {
  ctx.logger.info('[SWITCH] INIT', { 
    operationId: ctx.operationId,
    accountId: ctx.accountId,
    environment: ctx.environment,
  })
  
  console.log(`[SWITCH] ========== ENVIRONMENT ==========`)
  console.log(`[SWITCH] isPackaged: ${ctx.environment.isPackaged}`)
  console.log(`[SWITCH] cwd: ${ctx.environment.cwd}`)
  console.log(`[SWITCH] execPath: ${ctx.environment.execPath}`)
  console.log(`[SWITCH] resourcesPath: ${ctx.environment.resourcesPath}`)
  console.log(`[SWITCH] useNativeInput: ${ctx.useNativeInput}`)
  
  // Validate account ID
  if (!ctx.accountId) {
    ctx.fail('accountId is required')
    return
  }
  
  // Load account
  const account = await loadAccountById(ctx.accountId, { logger: ctx.logger })
  if (!account) {
    ctx.fail('Account not found')
    return
  }
  if (!account.username) {
    ctx.fail('Account username is missing')
    return
  }
  if (!account.password) {
    ctx.fail('Missing credentials for automation')
    return
  }
  
  ctx.account = account
  ctx.transition(SwitchState.CHECK_INTEGRITY)
}

/**
 * CHECK_INTEGRITY → STOP_UX
 * Check process integrity levels for logging and diagnostics.
 * Does NOT block on mismatch - injection will be attempted anyway.
 * Elevation is only requested if injection actually fails.
 */
async function handleCheckIntegrity(ctx) {
  ctx.logger.info('[SWITCH] CHECK_INTEGRITY', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== CHECKING INTEGRITY LEVELS ==========`)
  
  const integrity = await getIntegrityLevels({ logger: ctx.logger })
  ctx.integrityInfo = integrity
  
  if (!integrity.ok) {
    // Could not determine integrity - proceed anyway
    console.warn(`[SWITCH] Could not determine integrity levels: ${integrity.error}`)
    console.log(`[SWITCH] Proceeding anyway...`)
    ctx.transition(SwitchState.STOP_UX)
    return
  }
  
  // Log integrity info
  console.log(`[SWITCH] Self integrity: ${integrity.self.level} (RID: 0x${integrity.self.rid.toString(16)})`)
  if (integrity.riot) {
    console.log(`[SWITCH] Riot integrity: ${integrity.riot.level} (RID: 0x${integrity.riot.rid.toString(16)})`)
  } else {
    console.log(`[SWITCH] Riot: not running (will be started)`)
  }
  
  if (integrity.mismatch) {
    // Log warning but continue - no forced elevation
    // If injection fails, the ENTER_CREDENTIALS handler will report needsElevation
    console.warn(`[SWITCH] INTEGRITY MISMATCH: Riot runs at higher integrity level`)
    console.warn(`[SWITCH] Will attempt injection anyway - elevation only if needed`)
  }
  
  console.log(`[SWITCH] Integrity check passed - proceeding with switch`)
  ctx.transition(SwitchState.STOP_UX)
}

/**
 * STOP_UX → WAIT_UX_STOPPED
 * Kill UX processes (NOT services).
 */
async function handleStopUx(ctx) {
  ctx.logger.info('[SWITCH] STOP_UX', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== STOPPING UX PROCESSES ==========`)
  console.log(`[SWITCH] Will kill: ${UX_PROCESS_NAMES.join(', ')}`)
  console.log(`[SWITCH] Will NOT kill: RiotClientServices.exe, RiotClientCrashHandler.exe`)
  
  // Check current state
  const procs = await getRunningRiotProcesses({ logger: ctx.logger })
  const uxProcs = procs.filter(p => 
    UX_PROCESS_NAMES.some(name => p.name.toLowerCase() === name.toLowerCase())
  )
  const servicesRunning = procs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
  
  console.log(`[SWITCH] Current UX processes: ${uxProcs.length}`)
  console.log(`[SWITCH] Services running: ${servicesRunning}`)
  
  // Stop UX (this only kills UX, not services)
  const stopResult = await ctx.riot.stopRiotClient({
    totalTimeoutMs: STATE_TIMEOUTS[SwitchState.STOP_UX],
    pollIntervalMs: POLL_INTERVALS.UX_STOPPED,
  })
  
  console.log(`[SWITCH] stopRiotClient result: ok=${stopResult.ok}, servicesRunning=${stopResult.servicesRunning}`)
  
  ctx.transition(SwitchState.WAIT_UX_STOPPED)
}

/**
 * WAIT_UX_STOPPED → START_RIOT
 * Poll until UX processes are gone.
 */
async function handleWaitUxStopped(ctx) {
  ctx.logger.info('[SWITCH] WAIT_UX_STOPPED', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== WAITING FOR UX TO STOP ==========`)
  
  const timeout = STATE_TIMEOUTS[SwitchState.WAIT_UX_STOPPED]
  const pollInterval = POLL_INTERVALS.UX_STOPPED
  const deadline = Date.now() + timeout
  let pollNum = 0
  
  while (Date.now() < deadline) {
    pollNum++
    
    const procs = await getRunningRiotProcesses({ logger: ctx.logger })
    const uxProcs = procs.filter(p => 
      UX_PROCESS_NAMES.some(name => p.name.toLowerCase() === name.toLowerCase())
    )
    const servicesRunning = procs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
    
    console.log(`[SWITCH] Poll ${pollNum}: uxRemaining=${uxProcs.length}, servicesRunning=${servicesRunning}`)
    
    // SUCCESS: No UX processes (services can remain)
    if (uxProcs.length === 0) {
      ctx.metrics.time_to_ux_stopped_ms = ctx.elapsed()
      console.log(`[SWITCH] UX stopped after ${ctx.metrics.time_to_ux_stopped_ms}ms`)
      ctx.transition(SwitchState.START_RIOT)
      return
    }
    
    // Poll condition check (not arbitrary delay)
    await sleep(pollInterval)
  }
  
  // Timeout
  ctx.fail(`Timeout waiting for UX processes to stop (${timeout}ms)`)
}

/**
 * START_RIOT → WAIT_UX_VISIBLE
 * Launch RiotClientServices.exe via PowerShell Start-Process.
 */
async function handleStartRiot(ctx) {
  ctx.logger.info('[SWITCH] START_RIOT', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== STARTING RIOT CLIENT ==========`)
  
  const startResult = await ctx.riot.startRiotClient({
    riotClientPath: ctx.riotClientPath,
    readinessTimeoutMs: 10_000, // Quick check, detailed waiting is in WAIT_UX_VISIBLE
    waitForUx: false,
  })
  
  console.log(`[SWITCH] startRiotClient result: ok=${startResult.ok}`)
  
  if (!startResult.ok) {
    ctx.fail('Failed to start Riot Client')
    return
  }
  
  ctx.transition(SwitchState.WAIT_UX_VISIBLE)
}

/**
 * WAIT_UX_VISIBLE → WAIT_FOREGROUND
 * Poll for UX process (RiotClientUx.exe OR Riot Client.exe) via tasklist.
 */
async function handleWaitUxVisible(ctx) {
  ctx.logger.info('[SWITCH] WAIT_UX_VISIBLE', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== WAITING FOR UX PROCESS ==========`)
  
  const timeout = STATE_TIMEOUTS[SwitchState.WAIT_UX_VISIBLE]
  const pollInterval = POLL_INTERVALS.UX_VISIBLE
  const deadline = Date.now() + timeout
  let pollNum = 0
  
  while (Date.now() < deadline) {
    pollNum++
    
    const procs = await getRunningRiotProcesses({ logger: ctx.logger })
    const uxProcs = procs.filter(p => 
      UX_PROCESS_NAMES.some(name => p.name.toLowerCase() === name.toLowerCase())
    )
    const servicesRunning = procs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
    
    console.log(`[SWITCH] Poll ${pollNum}: uxCount=${uxProcs.length}, servicesRunning=${servicesRunning}`)
    
    // SUCCESS: UX process detected
    if (uxProcs.length > 0) {
      ctx.metrics.time_to_ux_visible_ms = ctx.elapsed()
      console.log(`[SWITCH] UX visible after ${ctx.metrics.time_to_ux_visible_ms}ms`)
      ctx.transition(SwitchState.WAIT_FOREGROUND)
      return
    }
    
    // Services died - critical failure
    if (!servicesRunning && pollNum > 3) {
      ctx.fail('RiotClientServices died while waiting for UX')
      return
    }
    
    // Poll condition check (not arbitrary delay)
    await sleep(pollInterval)
  }
  
  // Timeout
  ctx.fail(`Timeout waiting for UX process to appear (${timeout}ms)`)
}

/**
 * WAIT_FOREGROUND → ENTER_CREDENTIALS
 * Ensure Riot window is foreground before input injection.
 * Uses Win32 APIs to force foreground with explicit verification and retry.
 * 
 * IMPORTANT: Do NOT block on perfect PID match. Visual foreground ≠ GetForegroundWindow.
 * Max 3 attempts within ~1 second, then proceed anyway.
 * After foreground is acquired (or attempts exhausted), waits 500ms for CEF to settle.
 */
async function handleWaitForeground(ctx) {
  ctx.logger.info('[SWITCH] WAIT_FOREGROUND', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== ENSURING RIOT IS FOREGROUND ==========`)
  
  const maxAttempts = RETRY_CONFIG.FOREGROUND_MAX_ATTEMPTS
  const attemptTimeout = RETRY_CONFIG.FOREGROUND_ATTEMPT_TIMEOUT_MS
  
  let lastResult = null
  let foregroundAcquired = false
  
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    console.log(`[SWITCH] Foreground attempt ${attempt}/${maxAttempts} (timeout: ${attemptTimeout}ms)`)
    
    // Try to bring Riot to foreground with short timeout
    const result = await ensureRiotForeground({
      logger: ctx.logger,
      timeoutMs: attemptTimeout,
      pollIntervalMs: POLL_INTERVALS.FOREGROUND,
    })
    
    lastResult = result
    
    if (!result.ok) {
      console.warn(`[SWITCH] ensureRiotForeground failed: ${result.error}`)
      continue
    }
    
    // Explicit verification: get current foreground and compare
    const verification = await getForegroundInfo({ logger: ctx.logger })
    
    console.log(`[SWITCH] Verification: foregroundPID=${verification.foregroundPid}, riotPID=${result.riotPid}, title="${verification.foregroundTitle}"`)
    
    if (verification.foregroundPid === result.riotPid) {
      ctx.metrics.time_to_foreground_ms = ctx.elapsed()
      console.log(`[SWITCH] ✓ Riot is foreground (verified) after ${ctx.metrics.time_to_foreground_ms}ms`)
      foregroundAcquired = true
      break
    }
    
    console.warn(`[SWITCH] Foreground PID mismatch: expected ${result.riotPid}, got ${verification.foregroundPid}`)
    
    // Small delay before retry
    if (attempt < maxAttempts) {
      await sleep(50)
    }
  }
  
  if (!foregroundAcquired) {
    // All attempts failed - proceed anyway, do NOT block
    console.warn(`[FOREGROUND] Verification failed after ${maxAttempts} retries. Proceeding anyway.`)
    console.warn(`[SWITCH] Last state: foreground=${lastResult?.foregroundPid}, riot=${lastResult?.riotPid}`)
    ctx.metrics.time_to_foreground_ms = ctx.elapsed()
  }
  
  // Fixed delay to allow CEF to settle (no WM_GETTEXT polling)
  console.log(`[SWITCH] Waiting ${FOREGROUND_SETTLE_DELAY_MS}ms for CEF to settle...`)
  await sleep(FOREGROUND_SETTLE_DELAY_MS)
  
  ctx.transition(SwitchState.ENTER_CREDENTIALS)
}

/**
 * ENTER_CREDENTIALS → VERIFY_SUCCESS
 * Type username, password, and submit.
 * Uses SendInput API (native) or SendKeys (legacy) based on configuration.
 * 
 * DEBUG LOGGING: Logs integrity levels, foreground state, and SendInput results.
 */
async function handleEnterCredentials(ctx) {
  ctx.logger.info('[SWITCH] ENTER_CREDENTIALS', { operationId: ctx.operationId, useNativeInput: ctx.useNativeInput })
  console.log(`[SWITCH] ========== ENTERING CREDENTIALS ==========`)
  console.log(`[SWITCH] Method: ${ctx.useNativeInput ? 'Native SendInput' : 'Legacy SendKeys'}`)
  
  // DEBUG: Log integrity levels
  console.log(`[SWITCH] [DEBUG] ========== PRE-INJECTION STATE ==========`)
  if (ctx.integrityInfo) {
    console.log(`[SWITCH] [DEBUG] Self IL: ${ctx.integrityInfo.self?.level || 'Unknown'} (RID: 0x${(ctx.integrityInfo.self?.rid || 0).toString(16)})`)
    console.log(`[SWITCH] [DEBUG] Riot IL: ${ctx.integrityInfo.riot?.level || 'Unknown'} (RID: 0x${(ctx.integrityInfo.riot?.rid || 0).toString(16)})`)
    console.log(`[SWITCH] [DEBUG] IL Mismatch: ${ctx.integrityInfo.mismatch}`)
    console.log(`[SWITCH] [DEBUG] Can Inject: ${ctx.integrityInfo.canInject}`)
  } else {
    console.log(`[SWITCH] [DEBUG] Integrity info not available`)
  }
  
  // DEBUG: Log current foreground state
  const preInjectionFg = await getForegroundInfo({ logger: ctx.logger })
  console.log(`[SWITCH] [DEBUG] Foreground PID: ${preInjectionFg.foregroundPid}`)
  console.log(`[SWITCH] [DEBUG] Foreground Title: "${preInjectionFg.foregroundTitle}"`)
  console.log(`[SWITCH] [DEBUG] Riot PID: ${preInjectionFg.riotPid || 'unknown'}`)
  console.log(`[SWITCH] [DEBUG] Is Riot Foreground: ${preInjectionFg.foregroundPid === preInjectionFg.riotPid}`)
  console.log(`[SWITCH] [DEBUG] ======================================`)
  
  const credStart = Date.now()
  
  let result
  
  if (ctx.useNativeInput) {
    // Use native SendInput API
    result = await injectCredentials({
      username: ctx.account.username,
      password: ctx.account.password,
      logger: ctx.logger,
    })
  } else {
    // Use legacy SendKeys via PowerShell
    result = await sendRiotLoginKeys({
      username: ctx.account.username,
      password: ctx.account.password,
      logger: ctx.logger,
      timeoutMs: STATE_TIMEOUTS[SwitchState.ENTER_CREDENTIALS],
    })
  }
  
  const credDuration = Date.now() - credStart
  
  // DEBUG: Log SendInput result details
  console.log(`[SWITCH] [DEBUG] ========== POST-INJECTION STATE ==========`)
  console.log(`[SWITCH] [DEBUG] SendInput OK: ${result.ok}`)
  console.log(`[SWITCH] [DEBUG] Keys Sent: ${result.keysSent || 0}`)
  console.log(`[SWITCH] [DEBUG] Duration: ${credDuration}ms`)
  if (result.error) {
    console.log(`[SWITCH] [DEBUG] Error: ${result.error}`)
  }
  if (result.needsElevation !== undefined) {
    console.log(`[SWITCH] [DEBUG] Needs Elevation: ${result.needsElevation}`)
  }
  console.log(`[SWITCH] [DEBUG] =========================================`)
  
  if (ctx.useNativeInput) {
    // Using native SendInput
    console.log(`[SWITCH] injectCredentials: ok=${result.ok}, keysSent=${result.keysSent}, duration=${credDuration}ms`)
    
    if (result.needsElevation) {
      ctx.needsElevation = true
      ctx.fail('Input injection requires elevation - Riot is running at higher integrity level')
      return
    }
  } else {
    // Using legacy SendKeys
    console.log(`[SWITCH] sendRiotLoginKeys: ok=${result.ok}, duration=${credDuration}ms`)
    console.log(`[SWITCH] Events: ${result.events?.join(', ') || 'none'}`)
    
    if (result.timings) {
      console.log(`[SWITCH] Credential timing breakdown:`)
      for (const t of result.timings) {
        console.log(`[SWITCH]   ${t.step}: ${t.durationMs}ms${t.slow ? ' [SLOW]' : ''}`)
      }
    }
  }
  
  if (!result.ok) {
    ctx.fail(`Failed to enter credentials: ${result.error || result.stdout?.substring(0, 200) || 'unknown error'}`)
    return
  }
  
  ctx.transition(SwitchState.VERIFY_SUCCESS)
}

/**
 * VERIFY_SUCCESS → COMPLETE
 * Verify login was initiated (credentials were typed and submitted).
 */
async function handleVerifySuccess(ctx) {
  ctx.logger.info('[SWITCH] VERIFY_SUCCESS', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== VERIFYING SUCCESS ==========`)
  
  // For now, we trust that ENTER_CREDENTIALS succeeded
  // Future enhancement: detect login success/failure from UI
  
  ctx.transition(SwitchState.COMPLETE)
}

/**
 * NEEDS_ELEVATION - Terminal state
 * User needs to restart app with admin rights.
 */
async function handleNeedsElevation(ctx) {
  ctx.logger.info('[SWITCH] NEEDS_ELEVATION', { operationId: ctx.operationId })
  console.log(`[SWITCH] ========== ELEVATION REQUIRED ==========`)
  console.log(`[SWITCH] Riot is running at a higher integrity level than this app.`)
  console.log(`[SWITCH] To switch accounts, please restart the app as Administrator.`)
  
  // This is a terminal state - no transition needed
}

/**
 * State handler dispatch.
 */
const STATE_HANDLERS = {
  [SwitchState.INIT]: handleInit,
  [SwitchState.CHECK_INTEGRITY]: handleCheckIntegrity,
  [SwitchState.STOP_UX]: handleStopUx,
  [SwitchState.WAIT_UX_STOPPED]: handleWaitUxStopped,
  [SwitchState.START_RIOT]: handleStartRiot,
  [SwitchState.WAIT_UX_VISIBLE]: handleWaitUxVisible,
  [SwitchState.WAIT_FOREGROUND]: handleWaitForeground,
  [SwitchState.ENTER_CREDENTIALS]: handleEnterCredentials,
  [SwitchState.VERIFY_SUCCESS]: handleVerifySuccess,
  [SwitchState.NEEDS_ELEVATION]: handleNeedsElevation,
}

// ============================================================================
// MAIN ENTRY POINT
// ============================================================================

/**
 * Sleep helper - ONLY used inside polling loops with condition checks.
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Switch Riot account using deterministic state machine.
 * 
 * Flow:
 * INIT → CHECK_INTEGRITY → STOP_UX → WAIT_UX_STOPPED → START_RIOT → WAIT_UX_VISIBLE → WAIT_FOREGROUND → ENTER_CREDENTIALS → VERIFY_SUCCESS → COMPLETE
 * 
 * After WAIT_FOREGROUND, a fixed 500ms delay allows CEF to settle before typing.
 * No WM_GETTEXT polling (unreliable for CEF DOM readiness).
 * Uses native SendInput API for input injection (more reliable than SendKeys).
 *
 * @param {Object} opts
 * @param {string} opts.accountId
 * @param {string} [opts.riotClientPath]
 * @param {boolean} [opts.useNativeInput=true] - Use SendInput API instead of SendKeys
 * @param {import('./riot-process-control.mjs').Logger} [opts.logger]
 * @param {(evt: { type: string, [key: string]: any }) => void} [opts.onProgress]
 * @returns {Promise<SwitchResult>}
 */
export async function switchAccount(opts = {}) {
  const logger = opts.logger ?? createLogger({})
  const ctx = new SwitchContext(opts, logger)
  
  logger.info('[SWITCH] Starting account switch', {
    operationId: ctx.operationId,
    accountId: opts.accountId,
    useNativeInput: ctx.useNativeInput,
    environment: ctx.environment,
  })
  
  console.log(`\n${'='.repeat(60)}`)
  console.log(`SWITCH ACCOUNT - State Machine v2`)
  console.log(`Operation ID: ${ctx.operationId}`)
  console.log(`Input Method: ${ctx.useNativeInput ? 'Native SendInput' : 'Legacy SendKeys'}`)
  console.log(`${'='.repeat(60)}\n`)
  
  // Log initial state entry
  console.log(`[PROFILE][ENTER] ${ctx.currentState} at 0.00ms (totalElapsed=0.00ms)`)
  
  // Terminal states
  const terminalStates = [SwitchState.COMPLETE, SwitchState.FAILED, SwitchState.NEEDS_ELEVATION]
  
  // Run state machine
  while (!terminalStates.includes(ctx.currentState)) {
    const handler = STATE_HANDLERS[ctx.currentState]
    
    if (!handler) {
      ctx.fail(`No handler for state: ${ctx.currentState}`)
      break
    }
    
    try {
      await handler(ctx)
    } catch (err) {
      ctx.fail(err instanceof Error ? err.message : String(err))
    }
  }
  
  // Finalize
  ctx.finalizeMetrics()
  
  // Determine result status
  const isComplete = ctx.currentState === SwitchState.COMPLETE
  const needsElevation = ctx.currentState === SwitchState.NEEDS_ELEVATION
  const statusText = isComplete ? 'COMPLETED' : (needsElevation ? 'NEEDS ELEVATION' : 'FAILED')
  
  // Final profiling
  const finalProfileTime = performance.now()
  const totalElapsedHR = finalProfileTime - ctx.profileStartTime
  
  // Print summary
  console.log(`\n${'='.repeat(60)}`)
  console.log(`SWITCH ${statusText}`)
  console.log(`${'='.repeat(60)}`)
  console.log(`Total duration: ${ctx.metrics.total_switch_ms}ms (HR: ${totalElapsedHR.toFixed(2)}ms)`)
  console.log(`State history: ${ctx.stateHistory.join(' → ')}`)
  console.log(`Restart count: ${ctx.restartCount}`)
  
  if (ctx.integrityInfo) {
    console.log(`Self integrity: ${ctx.integrityInfo.self?.level || 'unknown'}`)
    if (ctx.integrityInfo.riot) {
      console.log(`Riot integrity: ${ctx.integrityInfo.riot.level}`)
    }
  }
  
  if (ctx.metrics.time_to_ux_stopped_ms) {
    console.log(`Time to UX stopped: ${ctx.metrics.time_to_ux_stopped_ms}ms`)
  }
  if (ctx.metrics.time_to_ux_visible_ms) {
    console.log(`Time to UX visible: ${ctx.metrics.time_to_ux_visible_ms}ms`)
  }
  if (ctx.metrics.time_to_foreground_ms) {
    console.log(`Time to foreground: ${ctx.metrics.time_to_foreground_ms}ms`)
  }
  
  // High-resolution state timing breakdown
  console.log(`\n[PROFILE] State timing breakdown:`)
  for (const timing of ctx.metrics.stateTimings) {
    console.log(`[PROFILE]   ${timing.state}: ${timing.durationHR?.toFixed(2) || timing.durationMs}ms`)
  }
  
  if (needsElevation) {
    console.log(`\nELEVATION REQUIRED: Please restart the app as Administrator.`)
  }
  
  if (ctx.error) {
    console.log(`Error: ${ctx.error}`)
  }
  
  console.log(`${'='.repeat(60)}\n`)
  
  logger.info('[SWITCH] Switch complete', {
    operationId: ctx.operationId,
    ok: isComplete,
    finalState: ctx.currentState,
    needsElevation,
    metrics: ctx.metrics,
    integrityInfo: ctx.integrityInfo,
    restartCount: ctx.restartCount,
    error: ctx.error,
  })
  
  return {
    ok: isComplete,
    operationId: ctx.operationId,
    finalState: ctx.currentState,
    stateHistory: ctx.stateHistory,
    metrics: ctx.metrics,
    environment: ctx.environment,
    integrityInfo: ctx.integrityInfo,
    needsElevation,
    restartCount: ctx.restartCount,
    error: ctx.error,
  }
}
