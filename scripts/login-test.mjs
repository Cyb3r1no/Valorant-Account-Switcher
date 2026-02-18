#!/usr/bin/env node
/**
 * Login Test Script
 * 
 * Tests the login automation flow with dummy credentials.
 * 
 * Usage:
 *   npm run login:test
 *   npm run login:test -- --username=test@example.com --password=testpass
 * 
 * This will:
 * 1. Launch Riot Client
 * 2. Wait for login screen
 * 3. Inject dummy credentials (or provided credentials)
 * 4. Log success/failure at each step
 */

import { createLogger, createRiotProcessController, sendRiotLoginKeys } from '../lib/riot-process-control.mjs'

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2)
  const result = {
    username: 'test@example.com',
    password: 'testpassword123',
    skipLaunch: false,
    skipStop: false,
    help: false,
  }

  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      result.help = true
    } else if (arg.startsWith('--username=')) {
      result.username = arg.split('=')[1]
    } else if (arg.startsWith('--password=')) {
      result.password = arg.split('=')[1]
    } else if (arg === '--skip-launch') {
      result.skipLaunch = true
    } else if (arg === '--skip-stop') {
      result.skipStop = true
    }
  }

  return result
}

function printHelp() {
  console.log(`
Login Test Script
-----------------

Tests the login automation flow with dummy credentials.

Usage:
  npm run login:test [options]

Options:
  --username=EMAIL    Use specific username (default: test@example.com)
  --password=PASS     Use specific password (default: testpassword123)
  --skip-launch       Skip launching Riot (assume already running)
  --skip-stop         Don't stop Riot processes first
  --help, -h          Show this help

Examples:
  npm run login:test
  npm run login:test -- --username=my@email.com --password=mypass
  npm run login:test -- --skip-stop --skip-launch

Note: This will NOT actually log you in. It injects test credentials
to verify the automation pipeline works. Press Ctrl+C to abort.
`)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function main() {
  const args = parseArgs()

  if (args.help) {
    printHelp()
    process.exit(0)
  }

  if (process.platform !== 'win32') {
    console.error('ERROR: This script only works on Windows.')
    process.exit(1)
  }

  console.log('='.repeat(60))
  console.log(' LOGIN AUTOMATION TEST')
  console.log('='.repeat(60))
  console.log()
  console.log('This will test the login automation pipeline.')
  console.log('Credentials used are DUMMY values (unless overridden).')
  console.log()
  console.log(`Username: ${args.username}`)
  console.log(`Password: ${'*'.repeat(args.password.length)}`)
  console.log()

  const logger = createLogger({ level: 'debug', alsoConsole: true })
  const riot = createRiotProcessController({ logger })

  const results = {
    stopRiot: { status: 'pending', time: 0 },
    startRiot: { status: 'pending', time: 0 },
    waitWindow: { status: 'pending', time: 0 },
    injectCredentials: { status: 'pending', time: 0 },
    events: [],
  }

  try {
    // Step 1: Stop Riot (optional)
    if (!args.skipStop) {
      console.log('[STEP 1/4] Stopping Riot Client...')
      const startTime = Date.now()
      const stopRes = await riot.stopRiotClient({ totalTimeoutMs: 15000 })
      results.stopRiot.time = Date.now() - startTime
      
      if (stopRes.ok && stopRes.remaining.length === 0) {
        results.stopRiot.status = 'success'
        console.log(`  SUCCESS: Riot stopped in ${results.stopRiot.time}ms`)
      } else {
        results.stopRiot.status = 'warning'
        console.log(`  WARNING: ${stopRes.remaining.length} processes still running`)
      }
    } else {
      console.log('[STEP 1/4] Skipping stop (--skip-stop)')
      results.stopRiot.status = 'skipped'
    }

    await sleep(500)

    // Step 2: Start Riot (optional)
    if (!args.skipLaunch) {
      console.log('[STEP 2/4] Starting Riot Client...')
      const startTime = Date.now()
      const startRes = await riot.startRiotClient({
        readinessTimeoutMs: 30000,
        waitForUx: true,
      })
      results.startRiot.time = Date.now() - startTime

      if (startRes.ok) {
        results.startRiot.status = 'success'
        console.log(`  SUCCESS: Riot started in ${results.startRiot.time}ms`)
        console.log(`  Readiness: ${startRes.readinessState}`)
        console.log(`  Processes: ${startRes.processes.length}`)
      } else {
        results.startRiot.status = 'failed'
        console.log(`  FAILED: Riot did not start properly`)
        throw new Error('Riot Client failed to start')
      }
    } else {
      console.log('[STEP 2/4] Skipping launch (--skip-launch)')
      results.startRiot.status = 'skipped'
    }

    await sleep(1000)

    // Step 3: Wait for login window
    console.log('[STEP 3/4] Waiting for login window...')
    const startTime3 = Date.now()
    let windowReady = false
    const deadline = Date.now() + 10000

    while (Date.now() < deadline) {
      const state = await riot.detectRiotLoginRequired()
      if (state.ok) {
        windowReady = true
        results.waitWindow.status = 'success'
        results.waitWindow.time = Date.now() - startTime3
        console.log(`  SUCCESS: Login window detected in ${results.waitWindow.time}ms`)
        console.log(`  Window titles: ${state.windowTitles.join(', ')}`)
        break
      }
      await sleep(300)
    }

    if (!windowReady) {
      results.waitWindow.status = 'failed'
      results.waitWindow.time = Date.now() - startTime3
      console.log(`  FAILED: Login window not detected within ${results.waitWindow.time}ms`)
      throw new Error('Login window not detected')
    }

    await sleep(500)

    // Step 4: Inject credentials
    console.log('[STEP 4/4] Injecting test credentials...')
    const startTime4 = Date.now()
    const autoRes = await sendRiotLoginKeys({
      username: args.username,
      password: args.password,
      logger,
      timeoutMs: 20000,
    })
    results.injectCredentials.time = Date.now() - startTime4
    results.events = autoRes.events || []

    if (autoRes.ok) {
      results.injectCredentials.status = 'success'
      console.log(`  SUCCESS: Credentials injected in ${results.injectCredentials.time}ms`)
    } else {
      results.injectCredentials.status = 'failed'
      console.log(`  FAILED: Credential injection failed`)
      console.log(`  Exit code: ${autoRes.exitCode}`)
      console.log(`  Output: ${autoRes.stdout}`)
      if (autoRes.stderr) {
        console.log(`  Errors: ${autoRes.stderr}`)
      }
    }

    console.log()
    console.log('Debug events captured:')
    for (const event of results.events) {
      console.log(`  - ${event}`)
    }

  } catch (error) {
    console.error()
    console.error('ERROR:', error.message)
  }

  // Print summary
  console.log()
  console.log('='.repeat(60))
  console.log(' TEST SUMMARY')
  console.log('='.repeat(60))
  console.log()

  const statusIcon = (status) => {
    switch (status) {
      case 'success': return '[OK]'
      case 'failed': return '[FAIL]'
      case 'warning': return '[WARN]'
      case 'skipped': return '[SKIP]'
      default: return '[----]'
    }
  }

  console.log(`${statusIcon(results.stopRiot.status)} Stop Riot:           ${results.stopRiot.time}ms`)
  console.log(`${statusIcon(results.startRiot.status)} Start Riot:          ${results.startRiot.time}ms`)
  console.log(`${statusIcon(results.waitWindow.status)} Wait Window:         ${results.waitWindow.time}ms`)
  console.log(`${statusIcon(results.injectCredentials.status)} Inject Credentials:  ${results.injectCredentials.time}ms`)
  console.log()

  const allSuccess = [
    results.stopRiot.status,
    results.startRiot.status,
    results.waitWindow.status,
    results.injectCredentials.status,
  ].every(s => s === 'success' || s === 'skipped')

  if (allSuccess) {
    console.log('RESULT: All tests passed!')
    console.log()
    console.log('Note: The login form now contains test credentials.')
    console.log('Close the Riot Client or login manually to complete.')
    process.exit(0)
  } else {
    console.log('RESULT: Some tests failed. Check output above.')
    process.exit(1)
  }
}

main().catch(err => {
  console.error('Unhandled error:', err)
  process.exit(1)
})
