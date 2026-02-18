import crypto from 'node:crypto'

import { createLogger, createRiotProcessController, sendRiotLoginKeys } from './riot-process-control.mjs'
import { loadAccountById } from './accounts-store.mjs'

/**
 * @typedef {Object} TimingEntry
 * @property {string} step
 * @property {number} durationMs
 * @property {number} startTs
 * @property {number} endTs
 */

/**
 * @typedef {Object} SwitchResult
 * @property {boolean} ok
 * @property {string} operationId
 * @property {string[]} steps
 * @property {string[]} [debugEvents] - Debug events from automation
 * @property {TimingEntry[]} [timings] - Timing data for each step
 * @property {number} [totalDurationMs] - Total switch duration
 * @property {'services-only' | 'none'} [readinessState]
 * @property {string | null} error
 */

/**
 * Debug event types emitted during switch:
 * - WINDOW_FOUND: Riot Client window detected
 * - INPUT_FOUND: Login input detected on screen
 * - INPUT_READY: Input fields ready for typing
 * - USERNAME_TYPED: Username entered
 * - PASSWORD_TYPED: Password entered
 * - LOGIN_SENT: Login form submitted
 * - LOGIN_SCREEN_VISIBLE: Login screen is visible
 * - UI_FOCUS_CHANGED: Window focus changed during automation
 */

/**
 * Timer utility for measuring step durations
 */
class StepTimer {
  constructor(logger) {
    this.logger = logger
    this.timings = []
    this.currentStep = null
    this.currentStart = null
    this.globalStart = Date.now()
  }

  start(stepName) {
    if (this.currentStep) {
      this.end()
    }
    this.currentStep = stepName
    this.currentStart = Date.now()
  }

  end() {
    if (!this.currentStep || !this.currentStart) return null
    
    const endTs = Date.now()
    const durationMs = endTs - this.currentStart
    const entry = {
      step: this.currentStep,
      durationMs,
      startTs: this.currentStart,
      endTs,
    }
    this.timings.push(entry)
    
    // Log timing with [TIMER] prefix
    const flag = durationMs > 2000 ? ' [SLOW]' : ''
    this.logger.info(`[TIMER] ${this.currentStep}: ${durationMs}ms${flag}`, { 
      step: this.currentStep, 
      durationMs,
      slow: durationMs > 2000 
    })
    console.log(`[TIMER] ${this.currentStep}: ${durationMs}ms${flag}`)
    
    this.currentStep = null
    this.currentStart = null
    return entry
  }

  getTotalDuration() {
    return Date.now() - this.globalStart
  }

  getTimings() {
    return this.timings
  }

  getSlowestStep() {
    if (this.timings.length === 0) return null
    return this.timings.reduce((max, t) => t.durationMs > max.durationMs ? t : max)
  }

  getSlowSteps(thresholdMs = 2000) {
    return this.timings.filter(t => t.durationMs > thresholdMs)
  }

  printSummary() {
    const total = this.getTotalDuration()
    console.log('\n' + '='.repeat(50))
    console.log('TIMING SUMMARY')
    console.log('='.repeat(50))
    console.log('Step'.padEnd(25) + 'Duration'.padStart(12) + '  Status')
    console.log('-'.repeat(50))
    
    for (const t of this.timings) {
      const status = t.durationMs > 2000 ? '[SLOW]' : '[OK]'
      console.log(`${t.step.padEnd(25)}${(t.durationMs + 'ms').padStart(12)}  ${status}`)
    }
    
    console.log('-'.repeat(50))
    console.log(`${'TOTAL'.padEnd(25)}${(total + 'ms').padStart(12)}`)
    
    const slowest = this.getSlowestStep()
    if (slowest) {
      console.log(`\nSlowest step: ${slowest.step} (${slowest.durationMs}ms)`)
    }
    
    const slowSteps = this.getSlowSteps()
    if (slowSteps.length > 0) {
      console.log(`\nSteps exceeding 2000ms threshold: ${slowSteps.length}`)
      for (const s of slowSteps) {
        console.log(`  - ${s.step}: ${s.durationMs}ms`)
      }
    }
    console.log('='.repeat(50) + '\n')
  }
}

function assertWindows(logger) {
  if (process.platform !== 'win32') {
    const msg = `Switch engine is only supported on Windows (current: ${process.platform}).`
    logger?.error?.(msg)
    throw new Error(msg)
  }
}

/**
 * Switch mode types
 * @typedef {'FAST_SWITCH' | 'FULL_RESTART'} SwitchMode
 */

/**
 * Switch Riot account by automating login.
 * 
 * SMART SWITCHING:
 * - If Riot login window is already visible, inject credentials directly (FAST_SWITCH)
 * - Otherwise, perform full restart flow (FULL_RESTART)
 * - If FAST_SWITCH fails, fall back to FULL_RESTART
 *
 * @param {Object} opts
 * @param {string} opts.accountId
 * @param {string} [opts.riotClientPath]
 * @param {number} [opts.readinessTimeoutMs]
 * @param {boolean} [opts.forceFullRestart] - Skip smart detection, always restart
 * @param {import('./riot-process-control.mjs').createLogger extends (...args: any) => infer R ? R : any} [opts.logger]
 * @param {(evt: { type: 'step' | 'error' | 'done', message: string, meta?: Record<string, unknown> }) => void} [opts.onProgress]
 * @returns {Promise<SwitchResult>}
 */
export async function switchAccount(opts = {}) {
  const logger = opts.logger ?? createLogger({})
  assertWindows(logger)

  const operationId = crypto.randomUUID()
  const steps = []
  const readinessTimeoutMs = opts.readinessTimeoutMs ?? 12_000
  const onProgress = opts.onProgress ?? (() => {})
  const printTimingSummary = opts.printTimingSummary ?? false
  const forceFullRestart = opts.forceFullRestart ?? false

  const timer = new StepTimer(logger)
  const riot = createRiotProcessController({ logger })

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  /** @type {SwitchMode} */
  let switchMode = 'FULL_RESTART'

  async function resolveAccount(accountId) {
    const account = await loadAccountById(accountId, { logger })
    if (!account) throw new Error('Account not found')
    if (!account.username) throw new Error('Account username is missing')
    if (!account.password) throw new Error('Missing credentials for automation')
    return account
  }

  async function waitForLoginWindow(timeoutMs = 8_000, pollIntervalMs = 250) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const state = await riot.detectRiotLoginRequired()
      if (state.ok) return state
      await sleep(pollIntervalMs)
    }
    return { ok: false, loginRequired: false, windowTitles: [] }
  }

  /**
   * Check if Riot is running and login inputs are ready.
   * Uses input readiness test instead of unreliable window title detection.
   * 
   * Enhanced with retry logic to handle race conditions.
   * 
   * @returns {Promise<{ canFastSwitch: boolean, isRunning: boolean, inputReady: boolean, attempts: number }>}
   */
  async function detectFastSwitchPossible() {
    // Check if Riot UX is running
    const uxRunning = await riot.isRiotUxRunning()
    if (!uxRunning) {
      console.log('[SWITCH] Detection: Riot UX not running')
      return { canFastSwitch: false, isRunning: false, inputReady: false, attempts: 0 }
    }

    // Test input readiness by attempting to interact with input fields
    // This is more reliable than window title detection
    // Uses retry logic: up to 5 attempts with 400ms delay
    const inputTest = await riot.testInputReadiness({ maxAttempts: 5, retryDelayMs: 400 })
    
    if (inputTest.ok && inputTest.inputReady) {
      return { 
        canFastSwitch: true, 
        isRunning: true, 
        inputReady: true,
        attempts: inputTest.attempts
      }
    }

    // Riot is running but inputs are not ready (maybe already logged in, or different screen)
    return { 
      canFastSwitch: false, 
      isRunning: true, 
      inputReady: false,
      attempts: inputTest.attempts
    }
  }

  /**
   * Wait for logout to complete when Riot is running but not showing login screen.
   * This prevents injecting credentials before the login screen is ready.
   * 
   * @returns {Promise<{ ok: boolean, loginReady: boolean, waitedMs: number }>}
   */
  async function waitForLogoutCompletion() {
    logger.info('LOGOUT_WAITING: Riot running but login screen not ready')
    console.log('[SWITCH] LOGOUT_WAITING: Waiting for login screen...')
    
    return await riot.waitForLoginScreen({ timeoutMs: 10_000, pollIntervalMs: 500 })
  }

  /** @param {string} message @param {Record<string, unknown>} [meta] */
  function step(message, meta) {
    steps.push(message)
    logger.info(message, { operationId, switchMode, ...(opts.accountId ? { accountId: opts.accountId } : {}), ...(meta ?? {}) })
    onProgress({ type: 'step', message, meta: { ...meta, switchMode } })
  }

  /** @param {string} message @param {Record<string, unknown>} [meta] */
  function fail(message, meta) {
    logger.error(message, { operationId, switchMode, ...(opts.accountId ? { accountId: opts.accountId } : {}), ...(meta ?? {}) })
    onProgress({ type: 'error', message, meta: { ...meta, switchMode } })
  }

  /**
   * Attempt fast switch (direct credential injection)
   * 
   * Enhanced flow:
   * 1. Focus Riot window
   * 2. Verify input readiness with retry
   * 3. If ready → inject credentials
   * 4. If not ready → return failure (caller will fallback to FULL_RESTART)
   */
  async function attemptFastSwitch(account) {
    step('Attempting FAST SWITCH (login window detected)...', { status: 'switching', step: 'fast_switch' })
    console.log('[SWITCH] Mode: FAST_SWITCH - Skipping Riot restart')
    logger.info('[SWITCH] Mode: FAST_SWITCH - Skipping Riot restart', { operationId })

    // Pre-injection readiness check with retry
    timer.start('fast_switch_readiness_check')
    step('Checking input readiness...', { status: 'switching', step: 'readiness_check' })
    
    // Verify inputs are still ready before injecting (race condition protection)
    const readinessCheck = await riot.testInputReadiness({ maxAttempts: 3, retryDelayMs: 300 })
    timer.end()

    if (!readinessCheck.ok || !readinessCheck.inputReady) {
      logger.warn('FAST_SWITCH readiness check failed', { 
        operationId, 
        attempts: readinessCheck.attempts,
        error: readinessCheck.error 
      })
      console.log(`[SWITCH] FAST_SWITCH readiness check failed after ${readinessCheck.attempts} attempts`)
      
      // Return failure - caller will fallback to FULL_RESTART
      return { 
        ok: false, 
        exitCode: 1, 
        stdout: 'Readiness check failed before injection',
        stderr: '',
        events: ['READINESS_CHECK_FAILED'],
        readinessCheckFailed: true
      }
    }

    logger.info('FAST_SWITCH readiness verified', { operationId, attempts: readinessCheck.attempts })
    console.log(`[SWITCH] Readiness verified (${readinessCheck.attempts} attempts)`)

    // Small additional delay after readiness check
    timer.start('fast_switch_prepare')
    await sleep(150)
    timer.end()

    // Inject credentials directly
    timer.start('autofill_credentials')
    step('Autofilling credentials...', { status: 'switching', step: 'autofill' })
    const autoRes = await sendRiotLoginKeys({ 
      username: account.username, 
      password: account.password, 
      logger,
      enableTiming: true,
    })
    timer.end()

    // Check for injection verification failure (username not typed)
    if (autoRes.ok && autoRes.stdout) {
      const hasVerifyEmpty = autoRes.stdout.includes('USERNAME_VERIFY_EMPTY')
      const hasVerifyFailed = autoRes.stdout.includes('USERNAME_VERIFY_FAILED')
      
      if (hasVerifyEmpty || hasVerifyFailed) {
        logger.warn('INJECTION_RETRY: Username injection verification failed', { 
          operationId,
          hasVerifyEmpty,
          hasVerifyFailed 
        })
        console.log('[SWITCH] INJECTION_RETRY: Username not typed correctly, retrying once...')
        
        // Wait briefly and retry injection once
        await sleep(300)
        
        timer.start('autofill_credentials_retry')
        const retryRes = await sendRiotLoginKeys({ 
          username: account.username, 
          password: account.password, 
          logger,
          enableTiming: true,
          useSafeDelays: true, // Use safer, slower timing for retry
        })
        timer.end()

        // Add retry info to result
        retryRes.injectionRetried = true
        return retryRes
      }
    }

    return autoRes
  }

  /**
   * Perform full restart flow
   */
  async function performFullRestart(account) {
    step('Performing FULL RESTART...', { status: 'switching', step: 'full_restart' })
    console.log('[SWITCH] Mode: FULL_RESTART - Restarting Riot Client')
    logger.info('[SWITCH] Mode: FULL_RESTART - Restarting Riot Client', { operationId })

    // Stop Riot
    timer.start('stop_riot')
    step('Stopping Riot...', { status: 'switching', step: 'stopping' })
    const stopRes = await riot.stopRiotClient()
    timer.end()
    
    if (!stopRes.ok || stopRes.remaining.length > 0) {
      throw new Error('Failed to stop Riot Client')
    }

    // Start Riot
    timer.start('start_riot')
    step('Starting Riot...', { status: 'switching', step: 'starting' })
    const startRes = await riot.startRiotClient({
      riotClientPath: opts.riotClientPath,
      readinessTimeoutMs,
      waitForUx: false,
    })
    timer.end()
    
    if (!startRes.ok) throw new Error('Riot Client failed to start services')

    // Wait for login screen
    timer.start('wait_login_screen')
    step('Waiting for login screen...', { status: 'switching', step: 'waiting' })
    const windowState = await waitForLoginWindow()
    timer.end()
    
    if (!windowState.ok) throw new Error('Riot login window not detected')

    // Inject credentials
    timer.start('autofill_credentials')
    step('Autofilling credentials...', { status: 'switching', step: 'autofill' })
    const autoRes = await sendRiotLoginKeys({ 
      username: account.username, 
      password: account.password, 
      logger,
      enableTiming: true,
    })
    timer.end()

    return { autoRes, startRes }
  }

  try {
    if (!opts.accountId) throw new Error('accountId is required')

    // Start timing: resolve_account
    timer.start('resolve_account')
    step('Switch requested', { status: 'switching', step: 'init' })
    const account = await resolveAccount(opts.accountId)
    timer.end()

    let autoRes
    let startRes = null

    // SMART SWITCH DETECTION
    if (!forceFullRestart) {
      timer.start('detect_fast_switch')
      step('Detecting switch mode...', { status: 'switching', step: 'detect' })
      const detection = await detectFastSwitchPossible()
      timer.end()

      logger.info('Fast switch detection result', { 
        ...detection, 
        operationId,
        forceFullRestart 
      })
      console.log(`[SWITCH] Detection: running=${detection.isRunning}, inputReady=${detection.inputReady}, canFastSwitch=${detection.canFastSwitch}`)

      if (detection.canFastSwitch) {
        // FAST SWITCH PATH
        switchMode = 'FAST_SWITCH'
        
        autoRes = await attemptFastSwitch(account)
        
        // If fast switch failed, fall back to full restart
        if (!autoRes.ok) {
          logger.warn('FAST_SWITCH failed, falling back to FULL_RESTART', { 
            operationId,
            error: autoRes.stdout?.substring(0, 100),
            readinessCheckFailed: autoRes.readinessCheckFailed,
            injectionRetried: autoRes.injectionRetried
          })
          console.log('[SWITCH] FAST_SWITCH failed, falling back to FULL_RESTART')
          
          switchMode = 'FULL_RESTART'
          const fullResult = await performFullRestart(account)
          autoRes = fullResult.autoRes
          startRes = fullResult.startRes
        }
      } else if (detection.isRunning && !detection.inputReady) {
        // RIOT RUNNING BUT NOT ON LOGIN SCREEN
        // Wait for logout to complete before deciding on path
        step('Riot running but inputs not ready, waiting for logout...', { status: 'switching', step: 'waiting_logout' })
        
        timer.start('wait_logout_completion')
        const logoutResult = await waitForLogoutCompletion()
        timer.end()
        
        if (logoutResult.ok && logoutResult.loginReady) {
          // Login screen appeared - try FAST_SWITCH
          logger.info('LOGOUT_DONE: Login screen ready, attempting fast switch', { 
            operationId, 
            waitedMs: logoutResult.waitedMs 
          })
          console.log(`[SWITCH] LOGOUT_DONE: Login ready after ${logoutResult.waitedMs}ms, trying FAST_SWITCH`)
          
          switchMode = 'FAST_SWITCH'
          autoRes = await attemptFastSwitch(account)
          
          // If fast switch still failed, fall back to full restart
          if (!autoRes.ok) {
            logger.warn('FAST_SWITCH failed after logout wait, falling back to FULL_RESTART', { operationId })
            console.log('[SWITCH] FAST_SWITCH failed after logout wait, falling back to FULL_RESTART')
            
            switchMode = 'FULL_RESTART'
            const fullResult = await performFullRestart(account)
            autoRes = fullResult.autoRes
            startRes = fullResult.startRes
          }
        } else {
          // Logout timed out - do full restart
          logger.warn('LOGOUT_TIMEOUT: Login screen not ready after wait, doing full restart', { 
            operationId,
            waitedMs: logoutResult.waitedMs 
          })
          console.log(`[SWITCH] LOGOUT_TIMEOUT after ${logoutResult.waitedMs}ms, doing FULL_RESTART`)
          
          switchMode = 'FULL_RESTART'
          const fullResult = await performFullRestart(account)
          autoRes = fullResult.autoRes
          startRes = fullResult.startRes
        }
      } else {
        // FULL RESTART PATH (Riot not running)
        switchMode = 'FULL_RESTART'
        
        const fullResult = await performFullRestart(account)
        autoRes = fullResult.autoRes
        startRes = fullResult.startRes
      }
    } else {
      // Forced full restart
      switchMode = 'FULL_RESTART'
      console.log('[SWITCH] Mode: FULL_RESTART (forced)')
      logger.info('[SWITCH] Mode: FULL_RESTART (forced)', { operationId })
      
      const fullResult = await performFullRestart(account)
      autoRes = fullResult.autoRes
      startRes = fullResult.startRes
    }
    
    // Process automation result
    const debugEvents = autoRes.events ?? []
    const automationTimings = autoRes.timings ?? []
    
    if (debugEvents.length > 0) {
      logger.info('Automation debug events', { events: debugEvents, operationId })
    }
    
    if (!autoRes.ok) {
      const autoError = `Failed to autofill login credentials. Output: ${autoRes.stdout?.substring(0, 200) ?? 'none'}`
      throw new Error(autoError)
    }

    step('Done', { status: 'done', step: 'done', switchMode })
    
    const totalDurationMs = timer.getTotalDuration()
    const timings = timer.getTimings()
    
    // Determine switch mode result for Part 4 logging
    const wasFastRetry = autoRes.retryMode === 'FAST_RETRY' || autoRes.wasRetry
    const wasSafeFallback = autoRes.retryMode === 'SAFE_FALLBACK' || autoRes.useSafeDelays
    
    let switchModeResult = 'FAST_SUCCESS'
    if (switchMode === 'FAST_SWITCH') {
      if (wasSafeFallback) {
        switchModeResult = 'SAFE_FALLBACK'
      } else if (wasFastRetry) {
        switchModeResult = 'FAST_RETRY_SUCCESS'
      } else {
        switchModeResult = 'FAST_SUCCESS'
      }
    } else {
      switchModeResult = 'FULL_RESTART'
    }
    
    // Part 4: Log mode efficiency result
    console.log('\n' + '='.repeat(40))
    console.log('SWITCH MODE RESULT:')
    console.log(switchModeResult)
    console.log('='.repeat(40) + '\n')
    logger.info('SWITCH MODE RESULT', { switchModeResult, switchMode, totalDurationMs })
    
    // Print summary
    console.log(`[SWITCH] Completed using ${switchMode}`)
    console.log(`[TIMER] total_switch: ${totalDurationMs}ms`)
    logger.info(`[TIMER] total_switch: ${totalDurationMs}ms`, { totalDurationMs, switchMode, switchModeResult })
    
    if (printTimingSummary) {
      timer.printSummary()
    }
    
    onProgress({ 
      type: 'done', 
      message: 'Done', 
      meta: { 
        status: 'done', 
        step: 'done', 
        switchMode,
        debugEvents,
        timings,
        totalDurationMs,
        automationTimings,
      } 
    })

    return {
      ok: true,
      operationId,
      steps,
      switchMode,
      switchModeResult,
      debugEvents,
      timings,
      totalDurationMs,
      automationTimings,
      slowestStep: timer.getSlowestStep(),
      slowSteps: timer.getSlowSteps(),
      readinessState: startRes?.readinessState ?? 'none',
      error: null,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    timer.end() // End any in-progress timing
    fail('Switch failed', { error: msg, status: 'error', step: 'error', switchMode })

    return { 
      ok: false, 
      operationId, 
      steps,
      switchMode, 
      error: msg,
      timings: timer.getTimings(),
      totalDurationMs: timer.getTotalDuration(),
    }
  }
}
