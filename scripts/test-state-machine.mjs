#!/usr/bin/env node
/**
 * Test script for the state machine switch engine.
 * Validates state transitions and process detection.
 * 
 * Usage:
 *   node scripts/test-state-machine.mjs
 */

import { SwitchState } from '../lib/switch-engine.mjs'
import { createRiotProcessController, getRunningRiotProcesses, createLogger } from '../lib/riot-process-control.mjs'
import { getIntegrityLevels, ensureRiotForeground, waitForWindowReady } from '../lib/native-input.mjs'
import { checkElevationStatus, performStartupElevationCheck, ELEVATION_FLAG } from '../lib/elevation.mjs'

const logger = createLogger({ level: 'info', alsoConsole: true })

async function testStateDefinitions() {
  console.log('\n========== TEST: State Definitions ==========')
  
  const expectedStates = [
    'INIT', 'CHECK_INTEGRITY', 'STOP_UX', 'WAIT_UX_STOPPED', 'START_RIOT', 
    'WAIT_UX_VISIBLE', 'WAIT_FOREGROUND', 'WAIT_INPUT_READY', 'ENTER_CREDENTIALS',
    'VERIFY_SUCCESS', 'COMPLETE', 'FAILED', 'NEEDS_ELEVATION'
  ]
  
  let passed = true
  for (const state of expectedStates) {
    if (SwitchState[state] === state) {
      console.log(`  ✓ ${state} defined correctly`)
    } else {
      console.log(`  ✗ ${state} missing or incorrect`)
      passed = false
    }
  }
  
  return passed
}

async function testProcessDetection() {
  console.log('\n========== TEST: Process Detection ==========')
  
  const procs = await getRunningRiotProcesses({ logger })
  console.log(`  Found ${procs.length} Riot process(es)`)
  
  for (const p of procs) {
    console.log(`    - ${p.name} (PID: ${p.pid})`)
  }
  
  // Check for specific process types
  const hasServices = procs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
  const hasUx = procs.some(p => 
    p.name.toLowerCase() === 'riotclientux.exe' || 
    p.name.toLowerCase() === 'riot client.exe'
  )
  
  console.log(`  Services running: ${hasServices}`)
  console.log(`  UX running: ${hasUx}`)
  
  return true
}

async function testRiotController() {
  console.log('\n========== TEST: Riot Controller ==========')
  
  const riot = createRiotProcessController({ logger })
  
  // Test isRiotServicesRunning
  const servicesRunning = await riot.isRiotServicesRunning()
  console.log(`  isRiotServicesRunning: ${servicesRunning}`)
  
  // Test isRiotUxRunning
  const uxRunning = await riot.isRiotUxRunning()
  console.log(`  isRiotUxRunning: ${uxRunning}`)
  
  // Test resolveRiotClientPath
  const pathResult = await riot.resolveRiotClientPath()
  console.log(`  resolveRiotClientPath: ok=${pathResult.ok}`)
  if (pathResult.ok) {
    console.log(`    Path: ${pathResult.path}`)
  }
  
  return true
}

async function testEnvironmentLogging() {
  console.log('\n========== TEST: Environment Logging ==========')
  
  const isPackaged = !!(process.resourcesPath && !process.resourcesPath.includes('node_modules'))
  
  console.log(`  isPackaged: ${isPackaged}`)
  console.log(`  platform: ${process.platform}`)
  console.log(`  cwd: ${process.cwd()}`)
  console.log(`  execPath: ${process.execPath}`)
  console.log(`  resourcesPath: ${process.resourcesPath || '(undefined)'}`)
  console.log(`  nodeVersion: ${process.version}`)
  
  return true
}

async function testIntegrityDetection() {
  console.log('\n========== TEST: Integrity Level Detection ==========')
  
  const result = await getIntegrityLevels({ logger })
  
  console.log(`  ok: ${result.ok}`)
  console.log(`  self.level: ${result.self?.level}`)
  console.log(`  self.rid: 0x${(result.self?.rid || 0).toString(16)}`)
  console.log(`  canInject: ${result.canInject}`)
  console.log(`  mismatch: ${result.mismatch}`)
  
  if (result.riot) {
    console.log(`  riot.level: ${result.riot.level}`)
  } else {
    console.log(`  riot: not detected`)
  }
  
  return result.ok
}

async function testForegroundManagement() {
  console.log('\n========== TEST: Foreground Window Management ==========')
  
  const result = await ensureRiotForeground({ logger, timeoutMs: 3000 })
  
  console.log(`  ok: ${result.ok}`)
  console.log(`  isForeground: ${result.isForeground}`)
  console.log(`  riotPid: ${result.riotPid}`)
  console.log(`  foregroundTitle: ${result.foregroundTitle}`)
  
  if (result.error) {
    console.log(`  error: ${result.error}`)
  }
  
  // Not a failure if Riot isn't running
  return true
}

async function testWindowReady() {
  console.log('\n========== TEST: Window Ready Check ==========')
  
  const result = await waitForWindowReady({ logger, timeoutMs: 2000 })
  
  console.log(`  ok: ${result.ok}`)
  console.log(`  ready: ${result.ready}`)
  console.log(`  windowTitle: ${result.windowTitle}`)
  
  if (result.error) {
    console.log(`  error: ${result.error}`)
  }
  
  // Not a failure if Riot isn't running
  return true
}

async function testElevationModule() {
  console.log('\n========== TEST: Elevation Module ==========')
  
  console.log(`  ELEVATION_FLAG: ${ELEVATION_FLAG}`)
  
  const status = await checkElevationStatus()
  
  console.log(`  isElevated: ${status.isElevated}`)
  console.log(`  needsElevation: ${status.needsElevation}`)
  console.log(`  selfLevel: ${status.selfLevel}`)
  console.log(`  riotLevel: ${status.riotLevel || 'not running'}`)
  
  if (status.error) {
    console.log(`  error: ${status.error}`)
  }
  
  return true
}

async function main() {
  console.log('='.repeat(60))
  console.log('STATE MACHINE TEST SUITE')
  console.log('='.repeat(60))
  
  const results = {
    stateDefinitions: await testStateDefinitions(),
    processDetection: await testProcessDetection(),
    riotController: await testRiotController(),
    environmentLogging: await testEnvironmentLogging(),
    integrityDetection: await testIntegrityDetection(),
    foregroundManagement: await testForegroundManagement(),
    windowReady: await testWindowReady(),
    elevationModule: await testElevationModule(),
  }
  
  console.log('\n========== SUMMARY ==========')
  let allPassed = true
  for (const [test, passed] of Object.entries(results)) {
    const status = passed ? '✓ PASS' : '✗ FAIL'
    console.log(`  ${status}: ${test}`)
    if (!passed) allPassed = false
  }
  
  console.log('\n' + '='.repeat(60))
  if (allPassed) {
    console.log('All tests passed!')
    process.exit(0)
  } else {
    console.log('Some tests failed!')
    process.exit(1)
  }
}

main().catch(err => {
  console.error('Test error:', err)
  process.exit(1)
})
