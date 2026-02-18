#!/usr/bin/env node
/**
 * Timing Benchmark Script
 * 
 * Runs the login automation multiple times and computes:
 * - Average duration per step
 * - Slowest steps
 * - Suggestions for optimization
 * 
 * Usage:
 *   npm run timing:benchmark
 *   npm run timing:benchmark -- --runs=5
 */

import { createLogger, createRiotProcessController, sendRiotLoginKeys } from '../lib/riot-process-control.mjs'
import { switchAccount } from '../lib/switch-engine.mjs'
import { loadAccountsTxt } from '../lib/accounts-store.mjs'

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2)
  const result = {
    runs: 3,
    help: false,
    automationOnly: false,
  }

  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      result.help = true
    } else if (arg.startsWith('--runs=')) {
      result.runs = parseInt(arg.split('=')[1], 10) || 3
    } else if (arg === '--automation-only') {
      result.automationOnly = true
    }
  }

  return result
}

function printHelp() {
  console.log(`
Timing Benchmark Script
-----------------------

Runs login automation multiple times and computes averages.

Usage:
  npm run timing:benchmark [options]

Options:
  --runs=N            Number of runs (default: 3)
  --automation-only   Only benchmark the credential injection (skip Riot launch)
  --help, -h          Show this help

Output:
  - Table of step durations per run
  - Average durations
  - Slowest steps
  - Optimization suggestions
`)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Aggregate timings across runs
function aggregateTimings(allTimings) {
  const stepTotals = new Map()
  const stepCounts = new Map()

  for (const runTimings of allTimings) {
    for (const t of runTimings) {
      const current = stepTotals.get(t.step) || 0
      stepTotals.set(t.step, current + t.durationMs)
      stepCounts.set(t.step, (stepCounts.get(t.step) || 0) + 1)
    }
  }

  const averages = []
  for (const [step, total] of stepTotals) {
    const count = stepCounts.get(step)
    averages.push({
      step,
      avgMs: Math.round(total / count),
      totalMs: total,
      count,
    })
  }

  return averages.sort((a, b) => b.avgMs - a.avgMs)
}

// Print timing table
function printTimingTable(runData, title) {
  console.log('\n' + '='.repeat(70))
  console.log(title)
  console.log('='.repeat(70))

  // Collect all unique steps
  const allSteps = new Set()
  for (const run of runData) {
    for (const t of run.timings) {
      allSteps.add(t.step)
    }
  }
  const stepList = Array.from(allSteps)

  // Header
  let header = 'Step'.padEnd(25)
  for (let i = 0; i < runData.length; i++) {
    header += `Run ${i + 1}`.padStart(12)
  }
  header += 'Average'.padStart(12)
  console.log(header)
  console.log('-'.repeat(70))

  // Data rows
  for (const step of stepList) {
    let row = step.padEnd(25)
    let total = 0
    let count = 0

    for (const run of runData) {
      const timing = run.timings.find(t => t.step === step)
      if (timing) {
        row += (timing.durationMs + 'ms').padStart(12)
        total += timing.durationMs
        count++
      } else {
        row += '-'.padStart(12)
      }
    }

    const avg = count > 0 ? Math.round(total / count) : 0
    row += (avg + 'ms').padStart(12)
    console.log(row)
  }

  // Total row
  console.log('-'.repeat(70))
  let totalRow = 'TOTAL'.padEnd(25)
  let grandTotal = 0
  let totalCount = 0

  for (const run of runData) {
    totalRow += (run.totalDurationMs + 'ms').padStart(12)
    grandTotal += run.totalDurationMs
    totalCount++
  }

  const avgTotal = totalCount > 0 ? Math.round(grandTotal / totalCount) : 0
  totalRow += (avgTotal + 'ms').padStart(12)
  console.log(totalRow)
}

// Print suggestions
function printSuggestions(averages) {
  console.log('\n' + '='.repeat(70))
  console.log('OPTIMIZATION SUGGESTIONS')
  console.log('='.repeat(70))

  const slowSteps = averages.filter(a => a.avgMs > 2000)
  const moderateSteps = averages.filter(a => a.avgMs > 500 && a.avgMs <= 2000)

  if (slowSteps.length > 0) {
    console.log('\n[CRITICAL] Steps exceeding 2000ms threshold:')
    for (const s of slowSteps) {
      console.log(`  - ${s.step}: ${s.avgMs}ms average`)
      
      // Specific suggestions per step
      if (s.step === 'stop_riot') {
        console.log('    Suggestion: Processes may be hanging. Consider force-kill earlier.')
      } else if (s.step === 'start_riot') {
        console.log('    Suggestion: Riot startup is slow. Consider pre-warming or caching.')
      } else if (s.step === 'wait_login_screen') {
        console.log('    Suggestion: UI takes time to render. May need longer delays.')
      } else if (s.step === 'find_window') {
        console.log('    Suggestion: Window detection is slow. Check if Riot is starting properly.')
      } else if (s.step === 'focus_window') {
        console.log('    Suggestion: Focus strategies take time. Reduce retry attempts.')
      } else if (s.step.includes('delay') || s.step.includes('wait')) {
        console.log('    Suggestion: This is a deliberate delay. Review if duration can be reduced.')
      }
    }
  }

  if (moderateSteps.length > 0) {
    console.log('\n[WARNING] Steps between 500-2000ms:')
    for (const s of moderateSteps) {
      console.log(`  - ${s.step}: ${s.avgMs}ms average`)
    }
  }

  // Overall suggestions
  console.log('\n[SUMMARY]')
  const totalAvg = averages.reduce((sum, a) => sum + a.avgMs, 0)
  console.log(`  Total average time: ${totalAvg}ms`)
  
  const typingSteps = averages.filter(a => 
    a.step.includes('type') || a.step.includes('clear') || a.step.includes('tab') || a.step.includes('submit')
  )
  const typingTotal = typingSteps.reduce((sum, a) => sum + a.avgMs, 0)
  console.log(`  Typing operations: ${typingTotal}ms (${Math.round(typingTotal / totalAvg * 100)}%)`)

  const waitSteps = averages.filter(a => 
    a.step.includes('wait') || a.step.includes('delay') || a.step.includes('ready')
  )
  const waitTotal = waitSteps.reduce((sum, a) => sum + a.avgMs, 0)
  console.log(`  Wait/delay time: ${waitTotal}ms (${Math.round(waitTotal / totalAvg * 100)}%)`)

  const processSteps = averages.filter(a => 
    a.step.includes('start') || a.step.includes('stop') || a.step.includes('find') || a.step.includes('focus')
  )
  const processTotal = processSteps.reduce((sum, a) => sum + a.avgMs, 0)
  console.log(`  Process management: ${processTotal}ms (${Math.round(processTotal / totalAvg * 100)}%)`)

  console.log('\n' + '='.repeat(70))
}

async function runAutomationOnly(runs) {
  console.log(`Running automation-only benchmark (${runs} runs)...`)
  console.log('This tests credential injection without launching Riot.\n')

  const logger = createLogger({ level: 'info', alsoConsole: false })
  const runData = []

  for (let i = 0; i < runs; i++) {
    console.log(`\n--- Run ${i + 1}/${runs} ---`)
    
    const startTime = Date.now()
    const result = await sendRiotLoginKeys({
      username: 'test@example.com',
      password: 'testpassword123',
      logger,
      timeoutMs: 30000,
    })
    const totalDurationMs = Date.now() - startTime

    runData.push({
      run: i + 1,
      ok: result.ok,
      timings: result.timings || [],
      totalDurationMs,
    })

    if (!result.ok) {
      console.log(`Run ${i + 1} failed: check if Riot Client is running`)
    }

    // Wait between runs
    if (i < runs - 1) {
      console.log('Waiting 2s before next run...')
      await sleep(2000)
    }
  }

  return runData
}

async function runFullSwitch(runs) {
  console.log(`Running full switch benchmark (${runs} runs)...`)
  console.log('This tests the complete account switch flow.\n')

  // Load first account
  const accounts = await loadAccountsTxt()
  if (accounts.length === 0) {
    console.error('ERROR: No accounts found in accounts.txt')
    console.error('Add an account first or use --automation-only')
    process.exit(1)
  }

  const account = accounts[0]
  console.log(`Using account: ${account.username}`)

  const logger = createLogger({ level: 'info', alsoConsole: false })
  const runData = []

  for (let i = 0; i < runs; i++) {
    console.log(`\n--- Run ${i + 1}/${runs} ---`)
    
    const result = await switchAccount({
      accountId: account.id,
      logger,
      enableTiming: true,
      printTimingSummary: false,
    })

    runData.push({
      run: i + 1,
      ok: result.ok,
      timings: result.timings || [],
      automationTimings: result.automationTimings || [],
      totalDurationMs: result.totalDurationMs || 0,
      error: result.error,
    })

    if (!result.ok) {
      console.log(`Run ${i + 1} failed: ${result.error}`)
    } else {
      console.log(`Run ${i + 1} completed in ${result.totalDurationMs}ms`)
    }

    // Wait between runs
    if (i < runs - 1) {
      console.log('Waiting 3s before next run...')
      await sleep(3000)
    }
  }

  return runData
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

  console.log('='.repeat(70))
  console.log(' TIMING BENCHMARK')
  console.log('='.repeat(70))
  console.log(`Runs: ${args.runs}`)
  console.log(`Mode: ${args.automationOnly ? 'Automation only' : 'Full switch'}`)
  console.log('')

  let runData
  if (args.automationOnly) {
    runData = await runAutomationOnly(args.runs)
  } else {
    runData = await runFullSwitch(args.runs)
  }

  // Filter successful runs for analysis
  const successfulRuns = runData.filter(r => r.ok)

  if (successfulRuns.length === 0) {
    console.log('\nNo successful runs to analyze.')
    process.exit(1)
  }

  // Print results
  printTimingTable(successfulRuns, 'STEP DURATIONS BY RUN')

  // Calculate averages
  const allTimings = successfulRuns.map(r => r.timings)
  const averages = aggregateTimings(allTimings)

  // Print suggestions
  printSuggestions(averages)

  // Also analyze automation timings if available
  const hasAutomationTimings = successfulRuns.some(r => r.automationTimings && r.automationTimings.length > 0)
  if (hasAutomationTimings) {
    console.log('\n' + '='.repeat(70))
    console.log('AUTOMATION STEP BREAKDOWN (from PowerShell)')
    console.log('='.repeat(70))

    const automationRuns = successfulRuns
      .filter(r => r.automationTimings && r.automationTimings.length > 0)
      .map(r => ({ timings: r.automationTimings, totalDurationMs: r.automationTimings.reduce((s, t) => s + t.durationMs, 0) }))

    if (automationRuns.length > 0) {
      printTimingTable(automationRuns, 'AUTOMATION SUBSTEPS')
    }
  }

  // Final summary
  console.log('\n' + '='.repeat(70))
  console.log('FINAL RESULTS')
  console.log('='.repeat(70))
  console.log(`Successful runs: ${successfulRuns.length}/${runData.length}`)
  
  const avgTotal = Math.round(successfulRuns.reduce((s, r) => s + r.totalDurationMs, 0) / successfulRuns.length)
  const minTotal = Math.min(...successfulRuns.map(r => r.totalDurationMs))
  const maxTotal = Math.max(...successfulRuns.map(r => r.totalDurationMs))
  
  console.log(`Average total time: ${avgTotal}ms`)
  console.log(`Min: ${minTotal}ms, Max: ${maxTotal}ms`)
  
  if (averages.length > 0) {
    console.log(`Slowest step: ${averages[0].step} (${averages[0].avgMs}ms avg)`)
  }

  const slowCount = averages.filter(a => a.avgMs > 2000).length
  if (slowCount > 0) {
    console.log(`Steps exceeding 2s threshold: ${slowCount}`)
  }

  console.log('='.repeat(70))
}

main().catch(err => {
  console.error('Unhandled error:', err)
  process.exit(1)
})
