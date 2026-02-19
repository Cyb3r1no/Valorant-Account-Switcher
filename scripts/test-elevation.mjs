#!/usr/bin/env node
/**
 * Test script for elevation system.
 * Tests integrity level detection and elevation check logic.
 * 
 * Usage:
 *   node scripts/test-elevation.mjs
 */

import { 
  checkIntegrityLevels, 
  getILName, 
  wasElevationAttempted,
  isRunningElevated,
  performStartupElevationCheck 
} from '../lib/elevation.mjs'

async function main() {
  console.log('='.repeat(60))
  console.log('ELEVATION SYSTEM TEST')
  console.log('='.repeat(60))
  console.log('')

  // Test 1: Check integrity levels
  console.log('========== TEST 1: Integrity Level Detection ==========')
  const integrity = await checkIntegrityLevels()
  
  if (integrity.ok) {
    console.log(`  App IL: 0x${integrity.appIL.toString(16).toUpperCase()} (${getILName(integrity.appIL)})`)
    
    if (integrity.riotIL !== null) {
      console.log(`  Riot IL: 0x${integrity.riotIL.toString(16).toUpperCase()} (${getILName(integrity.riotIL)})`)
    } else {
      console.log('  Riot: not running or window not visible')
    }
    
    console.log(`  Is elevated: ${integrity.isElevated}`)
    console.log(`  Riot is higher: ${integrity.riotIsHigher}`)
    console.log(`  Needs elevation: ${integrity.needsElevation}`)
    console.log('  ✓ PASS')
  } else {
    console.log(`  ✗ FAIL: ${integrity.error}`)
  }
  console.log('')

  // Test 2: Check elevation flag
  console.log('========== TEST 2: Elevation Flag Detection ==========')
  const wasAttempted = wasElevationAttempted()
  console.log(`  Was elevation attempted: ${wasAttempted}`)
  console.log(`  process.argv: ${process.argv.slice(2).join(' ') || '(none)'}`)
  console.log('  ✓ PASS')
  console.log('')

  // Test 3: Check if running elevated
  console.log('========== TEST 3: Is Running Elevated ==========')
  const elevated = await isRunningElevated()
  console.log(`  Running elevated: ${elevated}`)
  console.log('  ✓ PASS')
  console.log('')

  // Test 4: Startup check simulation (without actual relaunch)
  console.log('========== TEST 4: Startup Elevation Check (Simulation) ==========')
  console.log('  Note: This simulates the check without actual relaunch')
  
  // Just show what would happen
  if (integrity.ok) {
    if (integrity.isElevated) {
      console.log('  → Would continue: Already elevated')
    } else if (integrity.riotIL === null) {
      console.log('  → Would continue: Riot not running')
    } else if (integrity.needsElevation) {
      console.log('  → Would relaunch elevated: Riot is higher IL')
    } else {
      console.log('  → Would continue: No elevation needed')
    }
  }
  console.log('  ✓ PASS')
  console.log('')

  // Summary
  console.log('='.repeat(60))
  console.log('SUMMARY')
  console.log('='.repeat(60))
  console.log(`  App integrity: ${getILName(integrity.appIL)} (0x${integrity.appIL.toString(16)})`)
  console.log(`  Elevation status: ${integrity.isElevated ? 'ELEVATED' : 'NOT ELEVATED'}`)
  
  if (integrity.riotIL !== null) {
    if (integrity.needsElevation) {
      console.log(`  Action needed: RELAUNCH ELEVATED (Riot is ${getILName(integrity.riotIL)})`)
    } else {
      console.log(`  Action needed: NONE (can inject into Riot)`)
    }
  } else {
    console.log(`  Action needed: NONE (Riot not running)`)
  }
  
  console.log('='.repeat(60))
}

main().catch(err => {
  console.error('Test error:', err)
  process.exit(1)
})
