import { spawn } from 'node:child_process'
import * as fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/**
 * Riot process names to detect via tasklist.
 * This is the ONLY source of truth for process detection.
 * Do NOT use filesystem checks for these executables.
 */

export const DEFAULT_RIOT_PROCESS_NAMES = [
  'RiotClientServices.exe',
  'Riot Client.exe',
  'RiotClientUx.exe',
  'RiotClientUxRender.exe',
  'RiotClientCrashHandler.exe',
]
/**
 * @typedef {'debug'|'info'|'warn'|'error'} LogLevel
 */

/**
 * @typedef {Object} Logger
 * @property {(msg: string, meta?: Record<string, unknown>) => void} debug
 * @property {(msg: string, meta?: Record<string, unknown>) => void} info
 * @property {(msg: string, meta?: Record<string, unknown>) => void} warn
 * @property {(msg: string, meta?: Record<string, unknown>) => void} error
 */

/**
 * @typedef {Object} CmdResult
 * @property {number} exitCode
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {Object} RiotProcess
 * @property {number} pid
 * @property {string} name
 * @property {string | null} [executablePath]
 * @property {string | null} [commandLine]
 */

function nowIso() {
  return new Date().toISOString()
}

function levelRank(level) {
  switch (level) {
    case 'debug':
      return 10
    case 'info':
      return 20
    case 'warn':
      return 30
    case 'error':
      return 40
    default:
      return 20
  }
}
/**
 * @param {Object} [opts]
 * @param {LogLevel} [opts.level]
 * @param {boolean} [opts.alsoConsole]
 * @param {string} [opts.logDir]
 * @param {string} [opts.logFileName]
 * @returns {Logger}
 */
export function createLogger(opts = {}) {
  const level = opts.level ?? 'info'
  const alsoConsole = opts.alsoConsole ?? true
  const logDir = opts.logDir ?? process.env.SWITCHER_LOG_DIR ?? path.join(process.cwd(), 'logs')
  const logFileName = opts.logFileName ?? 'switcher.log'
  const logPath = path.join(logDir, logFileName)

  try {
    fs.mkdirSync(logDir, { recursive: true })
  } catch {
    // Best-effort: if we cannot create the dir, we still log to console.
  }

  /** @param {LogLevel} lvl @param {string} msg @param {Record<string, unknown>} [meta] */
  function write(lvl, msg, meta) {
    if (levelRank(lvl) < levelRank(level)) return

    const line = JSON.stringify({ ts: nowIso(), level: lvl, msg, ...(meta ? { meta } : {}) })

    if (alsoConsole) {
      const out = lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout
      out.write(line + os.EOL)
    }

    try {
      fs.appendFileSync(logPath, line + os.EOL)
    } catch {
      // Ignore file logging errors.
    }
  }

  return {
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
  }
}

/**
 * @param {Object} p
 * @param {string} p.command
 * @param {string[]} p.args
 * @param {number} [p.timeoutMs]
 * @param {Logger} p.logger
 * @returns {Promise<CmdResult>}
 */
async function runCmd({ command, args, timeoutMs, logger }) {
  return await new Promise((resolve) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')

    child.stdout.on('data', (d) => {
      stdout += d
    })
    child.stderr.on('data', (d) => {
      stderr += d
    })

    /** @type {NodeJS.Timeout | undefined} */
    let to
    if (typeof timeoutMs === 'number' && timeoutMs > 0) {
      to = setTimeout(() => {
        logger.warn('Command timeout; killing process', { command, args, timeoutMs })
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }, timeoutMs)
    }

    child.on('close', (code) => {
      if (to) clearTimeout(to)
      resolve({ exitCode: typeof code === 'number' ? code : 1, stdout, stderr })
    })
  })
}

/**
 * Force UTF8 encoding prefix for PowerShell scripts.
 * This ensures consistent encoding behavior between packaged and dev environments.
 */
const POWERSHELL_UTF8_PREFIX = '$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;'

/**
 * @param {string} script
 * @param {Object} opts
 * @param {Logger} opts.logger
 * @param {number} [opts.timeoutMs]
 */
async function runPowerShell(script, { logger, timeoutMs }) {
  // Prepend UTF8 encoding to ensure consistent output across environments
  const fullScript = `${POWERSHELL_UTF8_PREFIX}\n${script}`
  
  // Build arguments array explicitly
  const args = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden',
    '-Command', fullScript
  ]
  
  // Log execution context for debugging packaged vs dev differences
  const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules')
  console.log(`[POWERSHELL] ========== POWERSHELL EXECUTION ==========`)
  console.log(`[POWERSHELL] Environment:`)
  console.log(`  - isPackaged: ${isPackaged}`)
  console.log(`  - cwd: ${process.cwd()}`)
  console.log(`  - resourcesPath: ${process.resourcesPath || '(undefined)'}`)
  console.log(`  - execPath: ${process.execPath}`)
  console.log(`[POWERSHELL] Command:`)
  console.log(`  - executable: powershell.exe`)
  console.log(`  - args: ${JSON.stringify(args.slice(0, -1))}`)  // Don't log full script
  console.log(`  - script length: ${fullScript.length} chars`)
  console.log(`[POWERSHELL] Full command array:`)
  console.log(`  ["powershell.exe", ${args.slice(0, -1).map(a => `"${a}"`).join(', ')}, "<script>"]`)
  
  const result = await runCmd({ command: 'powershell.exe', args, timeoutMs, logger })
  
  // Log full result including stderr
  console.log(`[POWERSHELL] Result:`)
  console.log(`  - exitCode: ${result.exitCode}`)
  console.log(`  - stdout length: ${result.stdout?.length || 0}`)
  console.log(`  - stderr length: ${result.stderr?.length || 0}`)
  
  // If exit code is non-zero, treat stderr as primary diagnostic
  if (result.exitCode !== 0) {
    console.error(`[POWERSHELL] NON-ZERO EXIT CODE: ${result.exitCode}`)
    if (result.stderr && result.stderr.trim()) {
      console.error(`[POWERSHELL] STDERR (primary diagnostic):`)
      console.error(`  ${result.stderr.trim()}`)
    }
    if (result.stdout && result.stdout.trim()) {
      console.log(`[POWERSHELL] STDOUT (secondary):`)
      console.log(`  ${result.stdout.trim().substring(0, 500)}`)
    }
    logger.error('PowerShell execution failed', {
      exitCode: result.exitCode,
      stderr: result.stderr?.trim(),
      stdoutPreview: result.stdout?.trim().substring(0, 200)
    })
  } else {
    if (result.stderr && result.stderr.trim()) {
      console.log(`[POWERSHELL] STDERR (warnings): ${result.stderr.trim()}`)
    }
  }
  
  return result
}

/**
 * Robust login automation using SendKeys (ValoSwitcher approach).
 * This method does NOT depend on UIAutomation control tree structure.
 * It uses direct keyboard input which works regardless of Riot UI changes.
 *
 * Flow:
 * 1. Find Riot Client window
 * 2. Focus the window with multiple retry attempts
 * 3. Wait for login screen to be ready
 * 4. Type username via SendKeys
 * 5. TAB to password field
 * 6. Type password via SendKeys
 * 7. ENTER to submit
 *
 * Debug logs emitted:
 * - WINDOW_FOUND
 * - INPUT_FOUND (window ready for input)
 * - USERNAME_TYPED
 * - PASSWORD_TYPED
 * - LOGIN_SENT
 *
 * @param {Object} opts
 * @param {string} opts.username
 * @param {string} opts.password
 * @param {number} [opts.timeoutMs]
 * @param {Logger} [opts.logger]
 * @returns {Promise<{ ok: boolean, exitCode: number, stdout: string, stderr: string }>}
 */
export async function sendRiotLoginKeys(opts = {}) {
  const logger = opts.logger ?? createLogger({})
  const username = opts.username
  const password = opts.password
  const timeoutMs = opts.timeoutMs ?? 30_000

  if (!username || typeof username !== 'string') throw new Error('username is required')
  if (!password || typeof password !== 'string') throw new Error('password is required')
  if (process.platform !== 'win32') throw new Error(`Riot login automation is only supported on Windows (current: ${process.platform}).`)

  // Escape special characters for PowerShell SendKeys
  // SendKeys special chars: +^%~(){}[]
  const escapeSendKeys = (str) => {
    return str
      .replace(/([+^%~(){}[\]])/g, '{$1}')
      .replace(/"/g, '`"')
  }

  const safeUser = escapeSendKeys(username)
  const safePass = escapeSendKeys(password)

  logger.info('AUTOMATION_START', { usernameLength: username.length, passwordLength: password.length })
  console.log('[DEBUG] AUTOMATION INPUT:', {
    usernameLength: username.length,
    passwordLength: password.length,
  })

  // Delay configuration - FAST mode (reduced delays)
  // Original delays are used for retry fallback
  // Note: Clear-Field uses fixed internal delays (10+10+40ms = 60ms per call, called twice = 120ms)
  const DELAYS_FAST = {
    waitReady: 250,          // was 600ms
    preTypeDelay1: 150,      // was 400ms
    preTypeDelay2: 50,       // was 150ms
    afterUsername: 50,       // was 150ms
    afterTab: 60,            // was 200ms
    afterPassword: 50,       // was 150ms
    beforeEnter: 40,         // was 100ms
  }

  const DELAYS_SAFE = {
    waitReady: 600,
    preTypeDelay1: 400,
    preTypeDelay2: 150,
    afterUsername: 150,
    afterTab: 200,
    afterPassword: 150,
    beforeEnter: 100,
  }

  // Use fast mode by default, safe mode for retry
  const useSafeMode = opts.useSafeDelays ?? false
  const delays = useSafeMode ? DELAYS_SAFE : DELAYS_FAST
  const modeLabel = useSafeMode ? 'SAFE' : 'FAST'

  logger.info(`AUTOMATION_START [${modeLabel} mode]`, { 
    usernameLength: username.length, 
    passwordLength: password.length,
    delays 
  })
  console.log(`[DEBUG] AUTOMATION INPUT [${modeLabel} mode]:`, {
    usernameLength: username.length,
    passwordLength: password.length,
  })

  // PowerShell script using SendKeys - ValoSwitcher approach
  // This does NOT use UIAutomation, making it resilient to UI changes
  // Now includes timing instrumentation and configurable delays
  const script = `
$ErrorActionPreference = 'Stop'

# Delay configuration (injected from Node.js)
$DELAY_WAIT_READY = ${delays.waitReady}
$DELAY_PRE_TYPE_1 = ${delays.preTypeDelay1}
$DELAY_PRE_TYPE_2 = ${delays.preTypeDelay2}
$DELAY_AFTER_USERNAME = ${delays.afterUsername}
$DELAY_AFTER_TAB = ${delays.afterTab}
$DELAY_AFTER_PASSWORD = ${delays.afterPassword}
$DELAY_BEFORE_ENTER = ${delays.beforeEnter}
# Note: Clear-Field uses fixed internal delays (10+10+10+50ms per call)

# Timing helper
$global:scriptStartTime = [DateTime]::UtcNow
$global:stepTimings = @()

function Start-Timer {
  param([string]$stepName)
  $global:currentStep = $stepName
  $global:currentStepStart = [DateTime]::UtcNow
}

function Stop-Timer {
  if ($global:currentStep) {
    $elapsed = ([DateTime]::UtcNow - $global:currentStepStart).TotalMilliseconds
    $elapsed = [Math]::Round($elapsed)
    $slow = if ($elapsed -gt 2000) { " [SLOW]" } else { "" }
    Write-Output ("[TIMER] " + $global:currentStep + ": " + $elapsed + "ms" + $slow)
    $global:stepTimings += @{ step = $global:currentStep; ms = $elapsed }
    $global:currentStep = $null
  }
}

Write-Output "MODE: ${modeLabel}"

# Load Windows Forms for SendKeys
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class User32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern System.UInt32 GetWindowThreadProcessId(IntPtr hWnd, out System.UInt32 lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr ProcessId);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
}
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
"@

$SW_RESTORE = 9
$SW_SHOW = 5

$username = "${safeUser}"
$password = "${safePass}"

# Helper: Force focus on window with multiple strategies
function Force-WindowFocus {
  param([System.Diagnostics.Process]$proc, [int]$maxAttempts = 5)
  
  $hWnd = [IntPtr]$proc.MainWindowHandle
  if ($hWnd -eq [IntPtr]::Zero) { return $false }
  
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    # Strategy 1: ShowWindow + SetForegroundWindow
    [User32]::ShowWindow($hWnd, $SW_RESTORE) | Out-Null
    [User32]::ShowWindow($hWnd, $SW_SHOW) | Out-Null
    [User32]::BringWindowToTop($hWnd) | Out-Null
    [User32]::SetForegroundWindow($hWnd) | Out-Null
    
    # Strategy 2: AttachThreadInput trick for stubborn windows
    $foreThread = [User32]::GetWindowThreadProcessId([User32]::GetForegroundWindow(), [IntPtr]::Zero)
    $appThread = [User32]::GetWindowThreadProcessId($hWnd, [IntPtr]::Zero)
    if ($foreThread -ne $appThread) {
      [User32]::AttachThreadInput($foreThread, $appThread, $true) | Out-Null
      [User32]::SetForegroundWindow($hWnd) | Out-Null
      [User32]::AttachThreadInput($foreThread, $appThread, $false) | Out-Null
    }
    
    # Strategy 3: WScript.Shell AppActivate
    $ws = New-Object -ComObject WScript.Shell
    $ws.AppActivate($proc.Id) | Out-Null
    
    # Strategy 4: Simulate Alt key to allow focus change
    [User32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)  # Alt down
    [User32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)  # Alt up
    [User32]::SetForegroundWindow($hWnd) | Out-Null
    
    Start-Sleep -Milliseconds 150
    
    # Check if we have focus
    $fgWnd = [User32]::GetForegroundWindow()
    $fgPid = [uint32]0
    [User32]::GetWindowThreadProcessId($fgWnd, [ref]$fgPid) | Out-Null
    if ($fgPid -eq $proc.Id) {
      return $true
    }
  }
  return $false
}

# Delay after focus to stabilize injection (Part 3: 250-350ms post-focus delay)
$DELAY_POST_FOCUS = 300

# Minimum safe window size for automation
$MIN_WIDTH = 1280
$MIN_HEIGHT = 720

# Helper: Ensure window is at minimum size, resize if needed
function Ensure-MinimumWindowSize {
  param([System.Diagnostics.Process]$proc)
  
  $hWnd = [IntPtr]$proc.MainWindowHandle
  if ($hWnd -eq [IntPtr]::Zero) { return $false }
  
  $rect = New-Object RECT
  $rectOk = [User32]::GetWindowRect($hWnd, [ref]$rect)
  if (-not $rectOk) { return $false }
  
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  
  if ($width -lt $MIN_WIDTH -or $height -lt $MIN_HEIGHT) {
    $oldSize = "" + $width + "x" + $height
    
    # Restore window first (in case minimized/maximized)
    [User32]::ShowWindow($hWnd, $SW_RESTORE) | Out-Null
    Start-Sleep -Milliseconds 50
    
    # Resize to minimum dimensions, keeping current position
    $newWidth = [Math]::Max($width, $MIN_WIDTH)
    $newHeight = [Math]::Max($height, $MIN_HEIGHT)
    
    $moveOk = [User32]::MoveWindow($hWnd, $rect.Left, $rect.Top, $newWidth, $newHeight, $true)
    
    if ($moveOk) {
      Write-Output ("WINDOW_RESIZED_AUTOMATICALLY: " + $oldSize + " -> " + $newWidth + "x" + $newHeight)
      Start-Sleep -Milliseconds 300  # Wait for resize to settle
      return $true
    }
  }
  return $false
}

# === STEP: find_window ===
Start-Timer -stepName "find_window"
Write-Output 'Searching for Riot Client window...'
$proc = $null
$attempts = 0
$maxWaitMs = 8000
$startTime = [DateTime]::UtcNow

while ($null -eq $proc -and ([DateTime]::UtcNow - $startTime).TotalMilliseconds -lt $maxWaitMs) {
  $proc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
  if ($null -eq $proc) {
    Start-Sleep -Milliseconds 300
    $attempts++
  }
}
Stop-Timer

if ($null -eq $proc) {
  Write-Output 'NO_WINDOW'
  exit 2
}

Write-Output 'WINDOW_FOUND'
Write-Output ("Process: " + $proc.Name + " (PID: " + $proc.Id + ")")

# === STEP: focus_window ===
Start-Timer -stepName "focus_window"
Write-Output 'Focusing window...'
$focused = Force-WindowFocus -proc $proc -maxAttempts 5
Stop-Timer

if (-not $focused) {
  Write-Output 'FOCUS_FAILED'
  Write-Output 'UI_FOCUS_CHANGED'
  # Continue anyway - SendKeys may still work
}

# === STEP: post_focus_stabilize ===
# Part 3: Add short delay (250-350ms) after window focus to stabilize injection
Start-Timer -stepName "post_focus_stabilize"
Write-Output 'Stabilizing after focus...'
Start-Sleep -Milliseconds $DELAY_POST_FOCUS
Stop-Timer

# === STEP: ensure_window_size ===
# Check and resize window if below minimum safe size (before wait_ready)
Start-Timer -stepName "ensure_window_size"
$hWnd = [IntPtr]$proc.MainWindowHandle
$rect = New-Object RECT
$rectOk = [User32]::GetWindowRect($hWnd, [ref]$rect)
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top

if (-not $rectOk -or $width -lt 100 -or $height -lt 100) {
  Write-Output 'NO_WINDOW_RECT'
  Stop-Timer
  exit 3
}

Write-Output ("Window size: " + $width + "x" + $height)

# Auto-resize if window is too small for reliable automation
if ($width -lt $MIN_WIDTH -or $height -lt $MIN_HEIGHT) {
  $oldSize = "" + $width + "x" + $height
  
  # Restore window first
  [User32]::ShowWindow($hWnd, $SW_RESTORE) | Out-Null
  Start-Sleep -Milliseconds 50
  
  # Calculate new size (at least minimum dimensions)
  $newWidth = [Math]::Max($width, $MIN_WIDTH)
  $newHeight = [Math]::Max($height, $MIN_HEIGHT)
  
  # Resize window
  $moveOk = [User32]::MoveWindow($hWnd, $rect.Left, $rect.Top, $newWidth, $newHeight, $true)
  
  if ($moveOk) {
    Write-Output ("WINDOW_RESIZED_AUTOMATICALLY: " + $oldSize + " -> " + $newWidth + "x" + $newHeight)
    # Wait for resize to settle
    Start-Sleep -Milliseconds 300
    
    # Update dimensions for logging
    $width = $newWidth
    $height = $newHeight
  } else {
    Write-Output ("WINDOW_RESIZE_FAILED: " + $oldSize)
  }
}
Stop-Timer

# === STEP: wait_ready ===
Start-Timer -stepName "wait_ready"
# Wait for window to be ready (CONFIGURABLE)
Start-Sleep -Milliseconds $DELAY_WAIT_READY
Stop-Timer

Write-Output ("Final window size: " + $width + "x" + $height)
Write-Output 'LOGIN_SCREEN_VISIBLE'
Write-Output 'INPUT_READY'

# === STEP: pre_type_delay ===
Start-Timer -stepName "pre_type_delay"
# Additional delay to ensure login form is fully loaded (CONFIGURABLE)
Start-Sleep -Milliseconds $DELAY_PRE_TYPE_1

# Re-focus before typing (critical for SendKeys)
Force-WindowFocus -proc $proc -maxAttempts 3 | Out-Null
Start-Sleep -Milliseconds $DELAY_PRE_TYPE_2
Stop-Timer

# Optimized field clearing function
# Sends Ctrl+A, Delete, then 15 Backspaces as safety net
# Reduced from 20+20 to 15 backspaces only for ~2s savings
function Clear-Field {
  [System.Windows.Forms.SendKeys]::SendWait("^a")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{DELETE}")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{BACKSPACE 15}")
  Start-Sleep -Milliseconds 40
}

# === STEP: clear_username_field ===
Start-Timer -stepName "clear_username_field"
Write-Output 'Clearing username field...'
Clear-Field
Stop-Timer

# === STEP: type_username ===
Start-Timer -stepName "type_username"
Write-Output 'Typing username...'
[System.Windows.Forms.SendKeys]::SendWait($username)
Start-Sleep -Milliseconds $DELAY_AFTER_USERNAME
Stop-Timer
Write-Output 'USERNAME_TYPED'

# Verify username was typed by checking clipboard after Ctrl+A, Ctrl+C
# This is injection verification - if field is empty, typing failed
Start-Timer -stepName "verify_username"
try {
  # Select all in username field
  [System.Windows.Forms.SendKeys]::SendWait("^a")
  Start-Sleep -Milliseconds 20
  # Copy to clipboard
  [System.Windows.Forms.SendKeys]::SendWait("^c")
  Start-Sleep -Milliseconds 30
  # Get clipboard content
  $clipText = [System.Windows.Forms.Clipboard]::GetText()
  if ($clipText.Length -gt 0) {
    Write-Output 'USERNAME_VERIFIED'
  } else {
    Write-Output 'USERNAME_VERIFY_EMPTY'
  }
  # Deselect by pressing End key
  [System.Windows.Forms.SendKeys]::SendWait("{END}")
  Start-Sleep -Milliseconds 10
} catch {
  Write-Output 'USERNAME_VERIFY_FAILED'
}
Stop-Timer

# === STEP: tab_to_password ===
Start-Timer -stepName "tab_to_password"
Write-Output 'Tabbing to password field...'
[System.Windows.Forms.SendKeys]::SendWait("{TAB}")
Start-Sleep -Milliseconds $DELAY_AFTER_TAB
Stop-Timer

# === STEP: clear_password_field ===
Start-Timer -stepName "clear_password_field"
Write-Output 'Clearing password field...'
Clear-Field
Stop-Timer

# === STEP: type_password ===
Start-Timer -stepName "type_password"
Write-Output 'Typing password...'
[System.Windows.Forms.SendKeys]::SendWait($password)
Start-Sleep -Milliseconds $DELAY_AFTER_PASSWORD
Stop-Timer
Write-Output 'PASSWORD_TYPED'

# === STEP: submit_login ===
Start-Timer -stepName "submit_login"
Write-Output 'Submitting login...'
Start-Sleep -Milliseconds $DELAY_BEFORE_ENTER
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
Stop-Timer
Write-Output 'LOGIN_SENT'

# Calculate total
$totalMs = [Math]::Round(([DateTime]::UtcNow - $global:scriptStartTime).TotalMilliseconds)
Write-Output ("[TIMER] automation_total: " + $totalMs + "ms")

# Print delay savings info
# Clear-Field adds ~60ms per call (10+10+40), called twice = 120ms
$clearFieldDelay = 120
$totalDelays = $DELAY_WAIT_READY + $DELAY_PRE_TYPE_1 + $DELAY_PRE_TYPE_2 + $clearFieldDelay + $DELAY_AFTER_USERNAME + $DELAY_AFTER_TAB + $DELAY_AFTER_PASSWORD + $DELAY_BEFORE_ENTER
Write-Output ("[INFO] Total configured delays: " + $totalDelays + "ms")

Write-Output 'AUTOFILL_OK'
Write-Output 'OK'
`.trim()

  const res = await runPowerShell(script, { logger, timeoutMs })
  const stdout = res.stdout.trim()
  const stderr = res.stderr.trim()
  const ok = res.exitCode === 0

  // Parse debug events from stdout
  const events = stdout.split('\n').filter(line => 
    ['WINDOW_FOUND', 'INPUT_FOUND', 'INPUT_READY', 'USERNAME_TYPED', 'PASSWORD_TYPED', 'LOGIN_SENT', 
     'LOGIN_SCREEN_VISIBLE', 'UI_FOCUS_CHANGED', 'FOCUS_FAILED', 'AUTOFILL_OK',
     'WINDOW_RESIZED_AUTOMATICALLY', 'WINDOW_RESIZE_FAILED', 'NO_WINDOW_RECT'].some(e => line.includes(e))
  )
  
  // Check if window was auto-resized
  const wasResized = events.some(e => e.includes('WINDOW_RESIZED_AUTOMATICALLY'))

  // Parse timing data from stdout
  // Format: [TIMER] step_name: 123ms
  const timingRegex = /\[TIMER\]\s+(\w+):\s+(\d+)ms/g
  const timings = []
  let match
  while ((match = timingRegex.exec(stdout)) !== null) {
    const step = match[1]
    const durationMs = parseInt(match[2], 10)
    timings.push({ step, durationMs, slow: durationMs > 2000 })
    
    // Log timing
    const flag = durationMs > 2000 ? ' [SLOW]' : ''
    console.log(`[TIMER] ${step}: ${durationMs}ms${flag}`)
  }

  // Find slowest step
  const slowestStep = timings.length > 0 
    ? timings.reduce((max, t) => t.durationMs > max.durationMs ? t : max)
    : null

  // Find steps over threshold
  const slowSteps = timings.filter(t => t.durationMs > 2000)

  // Extract mode and delay info
  const modeMatch = stdout.match(/MODE:\s*(\w+)/)
  const mode = modeMatch ? modeMatch[1] : 'UNKNOWN'
  const delayMatch = stdout.match(/\[INFO\] Total configured delays:\s*(\d+)ms/)
  const totalDelays = delayMatch ? parseInt(delayMatch[1], 10) : 0

  if (!ok) {
    logger.warn('Riot login automation failed', { exitCode: res.exitCode, stdout, stderr, events, timings, mode })
    
    // RETRY LOGIC (Part 2): FAST -> wait -> retry FAST -> SAFE fallback only if retry fails
    // Changed from: FAST -> FAIL -> SAFE
    // Changed to:   FAST -> wait -> retry FAST -> SAFE fallback only if retry fails
    if (opts.enableRetry !== false) {
      const retryCount = opts._retryCount ?? 0
      
      if (retryCount === 0 && !useSafeMode) {
        // First retry: Try FAST mode again
        logger.info('FAST_RETRY: First failure, retrying FAST mode once...')
        console.log('[RETRY] FAST mode failed, retrying FAST mode once before SAFE fallback...')
        
        // Wait before FAST retry (400ms)
        await sleep(400)
        
        // Recursive call with FAST mode (retry count incremented)
        const retryResult = await sendRiotLoginKeys({
          ...opts,
          useSafeDelays: false, // Keep FAST mode
          _retryCount: 1,
        })
        
        // Mark as retry in result
        retryResult.wasRetry = true
        retryResult.retryMode = 'FAST_RETRY'
        retryResult.fastModeResult = { ok: false, exitCode: res.exitCode, events, timings }
        return retryResult
        
      } else if (retryCount === 1 && !useSafeMode) {
        // Second retry: Now fall back to SAFE mode
        logger.info('SAFE_FALLBACK: FAST retry failed, falling back to SAFE mode...')
        console.log('[RETRY] FAST retry failed, falling back to SAFE mode...')
        
        // Wait before SAFE fallback (500ms)
        await sleep(500)
        
        // Recursive call with SAFE mode
        const retryResult = await sendRiotLoginKeys({
          ...opts,
          useSafeDelays: true,
          _retryCount: 2,
          enableRetry: false, // Prevent further retry
        })
        
        // Mark as retry in result
        retryResult.wasRetry = true
        retryResult.retryMode = 'SAFE_FALLBACK'
        retryResult.fastModeResult = { ok: false, exitCode: res.exitCode, events, timings }
        return retryResult
      }
    }
  } else {
    logger.info('Riot login automation completed', { stdout, events, timings, mode, totalDelays, wasResized })
    console.log(`[TIMER] Total configured delays: ${totalDelays}ms`)
    if (wasResized) {
      console.log('[INFO] Window was automatically resized during automation')
    }
  }

  // Part 4: Log mode efficiency result
  // Determine switch mode result for performance tracking
  const retryCount = opts._retryCount ?? 0
  let switchModeResult = 'FAST_SUCCESS'
  if (retryCount === 1 && ok) {
    switchModeResult = 'FAST_RETRY_SUCCESS'
  } else if (retryCount === 2 || useSafeMode) {
    switchModeResult = ok ? 'SAFE_FALLBACK_SUCCESS' : 'SAFE_FALLBACK_FAIL'
  } else if (!ok) {
    switchModeResult = 'FAST_FAIL'
  }

  // Log the mode result for performance tracking
  logger.info('SWITCH MODE RESULT', { switchModeResult, ok, mode, retryCount })
  console.log(`\n[SWITCH MODE RESULT] ${switchModeResult}`)
  console.log(`  Mode: ${mode}, Retries: ${retryCount}, OK: ${ok}\n`)

  return { 
    ok, 
    exitCode: res.exitCode, 
    stdout, 
    stderr, 
    events, 
    timings, 
    slowestStep, 
    slowSteps,
    mode,
    totalDelays,
    wasRetry: false,
    wasResized,
    switchModeResult,
  }
}

/**
 * Legacy UIAutomation-based login (kept for fallback/reference).
 * This approach is LESS reliable due to dependency on UI control tree.
 * @deprecated Use sendRiotLoginKeys instead
 */
export async function sendRiotLoginKeysLegacy(opts = {}) {
  const logger = opts.logger ?? createLogger({})
  const username = opts.username
  const password = opts.password
  const timeoutMs = opts.timeoutMs ?? 30_000

  if (!username || typeof username !== 'string') throw new Error('username is required')
  if (!password || typeof password !== 'string') throw new Error('password is required')
  if (process.platform !== 'win32') throw new Error(`Riot login automation is only supported on Windows (current: ${process.platform}).`)

  const safeUser = username.replace(/"/g, '`"')
  const safePass = password.replace(/"/g, '`"')

  logger.info('Typing credentials (legacy UIAutomation)...')

  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class User32Legacy {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern System.UInt32 GetWindowThreadProcessId(IntPtr hWnd, out System.UInt32 lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
"@

Add-Type -AssemblyName UIAutomationClient

function Wait-ForForeground([System.Int32]$targetPid, [System.Int32]$timeoutMs = 4000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $hWnd = [User32Legacy]::GetForegroundWindow()
    if ($hWnd -ne [IntPtr]::Zero) {
      $fgPid = [System.UInt32]0
      [User32Legacy]::GetWindowThreadProcessId($hWnd, [ref]$fgPid) | Out-Null
      if ($fgPid -eq $targetPid) { return $true }
    }
    Start-Sleep -Milliseconds 120
  }
  return $false
}

function Get-LoginEdits([System.Windows.Automation.AutomationElement]$root) {
  $editCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  return $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCondition)
}

$username = "${safeUser}"
$password = "${safePass}"

$proc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -eq $proc) {
  Write-Output 'NO_WINDOW'
  exit 2
}

$ws = New-Object -ComObject WScript.Shell
$null = $ws.AppActivate($proc.Id)
if ($proc.MainWindowHandle -ne 0) {
  [User32Legacy]::SetForegroundWindow([IntPtr]$proc.MainWindowHandle) | Out-Null
}
if (-not (Wait-ForForeground -targetPid $proc.Id -timeoutMs 4000)) {
  $null = $ws.AppActivate($proc.Id)
  Start-Sleep -Milliseconds 250
}
Start-Sleep -Milliseconds 800

$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$proc.MainWindowHandle)
if ($null -eq $root) {
  Write-Output 'NO_WINDOW_ROOT'
  exit 4
}

$edits = Get-LoginEdits $root
if ($null -eq $edits -or $edits.Count -lt 2) {
  Write-Output 'NO_LOGIN_FIELDS'
  exit 4
}

$usernameField = $edits.Item(0)
$passwordField = $edits.Item(1)

$userPattern = $null
try { $userPattern = $usernameField.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) } catch { }
if ($null -eq $userPattern) {
  Write-Output 'NO_VALUE_PATTERN_USERNAME'
  exit 4
}
$userPattern.SetValue($username)

$passPattern = $null
try { $passPattern = $passwordField.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) } catch { }
if ($null -eq $passPattern) {
  Write-Output 'NO_VALUE_PATTERN_PASSWORD'
  exit 4
}
$passPattern.SetValue($password)

Write-Output 'AUTOFILL_OK'
Write-Output 'OK'
`.trim()

  const res = await runPowerShell(script, { logger, timeoutMs })
  const stdout = res.stdout.trim()
  const stderr = res.stderr.trim()
  const ok = res.exitCode === 0

  if (!ok) {
    logger.warn('Riot login automation failed (legacy)', { exitCode: res.exitCode, stdout, stderr })
  } else {
    logger.info('Riot login automation completed (legacy)', { stdout })
  }

  return { ok, exitCode: res.exitCode, stdout, stderr }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * Get list of running Riot-related processes using tasklist.
 * This is the ONLY reliable way to detect Riot processes.
 * Do NOT use filesystem checks for executables.
 * 
 * @param {Object} opts
 * @param {Logger} opts.logger
 * @param {string[]} [opts.processNames] - Process names to check (defaults to DEFAULT_RIOT_PROCESS_NAMES)
 * @returns {Promise<RiotProcess[]>}
 */
export async function getRunningRiotProcesses(opts = {}) {
  const logger = opts.logger ?? createLogger({})
  const processNames = opts.processNames ?? DEFAULT_RIOT_PROCESS_NAMES

  if (process.platform !== 'win32') {
    logger.warn('getRunningRiotProcesses is only supported on Windows')
    return []
  }

  // Use tasklist with CSV output for reliable parsing
  const args = ['/c', 'tasklist', '/FO', 'CSV', '/NH']
  const res = await runCmd({ command: 'cmd.exe', args, timeoutMs: 15_000, logger })
  
  if (res.exitCode !== 0) {
    logger.warn('tasklist failed', { exitCode: res.exitCode, stderr: res.stderr.trim() })
    return []
  }

  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean)
  const processes = []
  
  // CSV format: "Image Name","PID","Session Name","Session#","Mem Usage"
  for (const line of lines) {
    // Parse CSV - handle quoted fields
    const match = line.match(/^"([^"]+)","(\d+)"/)
    if (!match) continue
    
    const name = match[1]
    const pid = parseInt(match[2], 10)
    
    // Check if this is a Riot process we're looking for
    const isRiotProcess = processNames.some(
      pn => pn.toLowerCase() === name.toLowerCase()
    )
    
    if (isRiotProcess) {
      processes.push({ pid, name, executablePath: null, commandLine: null })
    }
  }

  logger.info('getRunningRiotProcesses result', { 
    count: processes.length, 
    processes: processes.map(p => ({ pid: p.pid, name: p.name }))
  })
  
  return processes
}

/**
 * @param {Object} opts
 * @param {number} opts.timeoutMs
 * @param {number} opts.intervalMs
 * @param {() => Promise<boolean>} opts.check
 */
async function waitFor({ timeoutMs, intervalMs, check }) {
  const deadline = Date.now() + timeoutMs
  while (true) {
    if (await check()) return true
    if (Date.now() >= deadline) return false
    await sleep(intervalMs)
  }
}

/**
 * @typedef {Object} RiotProcessController
 * @property {() => Promise<boolean>} isRiotServicesRunning
 * @property {() => Promise<boolean>} isRiotUxRunning
 * @property {(opts?: { gracefulTimeoutMs?: number, totalTimeoutMs?: number, pollIntervalMs?: number, processNames?: string[] }) => Promise<{ ok: boolean, stopped: boolean, remaining: RiotProcess[] }>} stopRiotClient
 * @property {(opts?: { riotClientPath?: string, args?: string[], readinessTimeoutMs?: number, pollIntervalMs?: number, stableWindowSeconds?: number, processNames?: string[], waitForUx?: boolean }) => Promise<{ ok: boolean, started: boolean, readinessState: 'services-only' | 'none', processes: RiotProcess[] }>} startRiotClient
 * @property {(opts?: { timeoutMs?: number, pollIntervalMs?: number, stableCount?: number, stableWindowSeconds?: number, processNames?: string[] }) => Promise<{ ok: boolean, ready: boolean, readinessState: 'services-only' | 'none', processes: RiotProcess[] }>} waitForRiotReady
 * @property {() => Promise<{ ok: boolean, loginRequired: boolean, windowTitles: string[] }>} detectRiotLoginRequired
 * @property {(opts?: { maxAttempts?: number, retryDelayMs?: number }) => Promise<{ ok: boolean, inputReady: boolean, attempts: number, error?: string }>} testInputReadiness
 * @property {(opts?: { timeoutMs?: number, pollIntervalMs?: number }) => Promise<{ ok: boolean, loginReady: boolean, waitedMs: number }>} waitForLoginScreen
 * @property {(opts?: { riotClientPath?: string }) => Promise<{ ok: boolean, path: string | null, tried: string[] }>} resolveRiotClientPath
 */

/**
 * Create a reusable Riot process controller.
 *
 * This module is intentionally Node-only and guarded for Windows, since Riot Client process
 * control is Windows-specific in the MVP.
 *
 * @param {Object} [opts]
 * @param {Logger} [opts.logger]
 * @param {string[]} [opts.processNames]
 * @param {string} [opts.logDir]
 * @returns {RiotProcessController}
 */
export function createRiotProcessController(opts = {}) {
  const logger = opts.logger ?? createLogger({ logDir: opts.logDir })
  const baseProcessNames = opts.processNames ?? DEFAULT_RIOT_PROCESS_NAMES

  function assertWindows() {
    if (process.platform !== 'win32') {
      const msg = `Riot process control is only supported on Windows (current: ${process.platform}).`
      logger.error(msg)
      throw new Error(msg)
    }
  }

  /**
   * @param {string[]} processNames
   * @returns {Promise<RiotProcess[]>}
   */
  async function listRiotProcessesImpl(processNames) {
    assertWindows()

    const namesLiteral = processNames.map((n) => `'${n.replace(/'/g, "''")}'`).join(',')
    const script = `
$names = @(${namesLiteral})
$procs = Get-CimInstance Win32_Process | Where-Object { $names -contains $_.Name } |
  Select-Object ProcessId, Name, ExecutablePath, CommandLine |
  ConvertTo-Json -Depth 3
if ($null -eq $procs) { '[]' } else { $procs }
`.trim()

    const res = await runPowerShell(script, { logger, timeoutMs: 15_000 })
    if (res.exitCode !== 0) {
      logger.warn('Failed to list Riot processes', { exitCode: res.exitCode, stderr: res.stderr.trim() })
      return []
    }

    const text = res.stdout.trim()
    if (!text) return []

    /** @type {any} */
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      // Sometimes PowerShell emits warnings/noise; attempt to extract last JSON-looking line.
      const lastLine = text.split(/\r?\n/).filter(Boolean).at(-1)
      if (!lastLine) return []
      try {
        parsed = JSON.parse(lastLine)
      } catch {
        logger.warn('Could not parse process JSON', { stdout: text })
        return []
      }
    }

    const arr = Array.isArray(parsed) ? parsed : [parsed]
    return arr
      .filter((p) => p && p.ProcessId && p.Name)
      .map((p) => ({
        pid: Number(p.ProcessId),
        name: String(p.Name),
        executablePath: p.ExecutablePath ? String(p.ExecutablePath) : null,
        commandLine: p.CommandLine ? String(p.CommandLine) : null,
      }))
  }

  /**
   * @returns {Promise<{ hasProcess: boolean, hasVisibleWindow: boolean, windowTitles: string[] }>}
   */
  async function getRiotUxWindowState() {
    assertWindows()

    const script = `
$procs = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Select-Object Id, MainWindowHandle, MainWindowTitle |
  ConvertTo-Json -Depth 3
if ($null -eq $procs) { '[]' } else { $procs }
`.trim()

    const res = await runPowerShell(script, { logger, timeoutMs: 10_000 })
    if (res.exitCode !== 0) {
      logger.warn('Failed to query RiotClientUx window state', { exitCode: res.exitCode, stderr: res.stderr.trim() })
      return { hasProcess: false, hasVisibleWindow: false, windowTitles: [] }
    }

    const text = res.stdout.trim()
    if (!text) return { hasProcess: false, hasVisibleWindow: false, windowTitles: [] }

    /** @type {any} */
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      const lastLine = text.split(/\r?\n/).filter(Boolean).at(-1)
      if (!lastLine) return { hasProcess: false, hasVisibleWindow: false, windowTitles: [] }
      try {
        parsed = JSON.parse(lastLine)
      } catch {
        logger.warn('Could not parse RiotClientUx window JSON', { stdout: text })
        return { hasProcess: false, hasVisibleWindow: false, windowTitles: [] }
      }
    }

    const arr = Array.isArray(parsed) ? parsed : [parsed]
    const windowTitles = arr
      .filter((p) => p && p.MainWindowHandle && Number(p.MainWindowHandle) !== 0)
      .map((p) => (p.MainWindowTitle ? String(p.MainWindowTitle) : ''))
      .filter((t) => t.length > 0)

    return {
      hasProcess: arr.length > 0,
      hasVisibleWindow: windowTitles.length > 0,
      windowTitles,
    }
  }

  /**
   * @param {string} imageName
   * @param {boolean} force
   */
  async function taskkillByImage(imageName, force) {
    assertWindows()
    const args = ['/c', 'taskkill', '/IM', imageName, '/T', ...(force ? ['/F'] : [])]
    const res = await runCmd({ command: 'cmd.exe', args, timeoutMs: 30_000, logger })
    logger.info('taskkill executed', {
      imageName,
      force,
      exitCode: res.exitCode,
      stdout: res.stdout.trim(),
      stderr: res.stderr.trim(),
    })
    return res
  }

  /**
   * @param {string[]} processNames
   */
  async function attemptGracefulStop(processNames) {
    logger.info('Attempting graceful shutdown', { processNames })
    for (const name of processNames) {
      // taskkill without /F attempts a close before termination.
      await taskkillByImage(name, false)
    }
  }

  /**
   * @param {string[]} processNames
   */
  async function attemptForcedStop(processNames) {
    logger.warn('Attempting forced termination', { processNames })
    for (const name of processNames) {
      await taskkillByImage(name, true)
    }
  }

  async function isRiotServicesRunning() {
    const procs = await listRiotProcessesImpl(['RiotClientServices.exe'])
    return procs.length > 0
  }

  async function isRiotUxRunning() {
    const procs = await listRiotProcessesImpl(['Riot Client.exe', 'RiotClientUx.exe'])
    const hasRiotClient = procs.some((p) => p.name.toLowerCase() === 'riot client.exe')
    if (hasRiotClient) {
      logger.info('UX detected via Riot Client.exe')
    }
    return procs.length > 0
  }

  async function stopRiotClient(opts2 = {}) {
    const totalTimeoutMs = opts2.totalTimeoutMs ?? 15_000
    const pollIntervalMs = opts2.pollIntervalMs ?? 500

    // UX-level processes to kill (NOT services)
    const uxProcessNames = ['RiotClientUx.exe', 'Riot Client.exe']
    // Processes to ignore (not failure conditions)
    const ignoredProcesses = ['RiotClientServices.exe', 'RiotClientCrashHandler.exe']

    assertWindows()

    logger.info('Stop UX requested', { totalTimeoutMs, pollIntervalMs, uxProcessNames })
    console.log(`[RIOT_STOP] ========== STOPPING RIOT UX (not services) ==========`)
    console.log(`[RIOT_STOP] Will kill: ${uxProcessNames.join(', ')}`)
    console.log(`[RIOT_STOP] Will ignore: ${ignoredProcesses.join(', ')}`)

    // Check initial state
    const allProcs = await listRiotProcessesImpl(baseProcessNames)
    const uxProcs = allProcs.filter(p => 
      uxProcessNames.some(name => p.name.toLowerCase() === name.toLowerCase())
    )
    const servicesRunning = allProcs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
    const crashHandlerRunning = allProcs.some(p => p.name.toLowerCase() === 'riotclientcrashhandler.exe')

    console.log(`[RIOT_STOP] Initial state:`)
    console.log(`  - uxRemainingCount: ${uxProcs.length}`)
    console.log(`  - servicesRunning: ${servicesRunning}`)
    console.log(`  - crashHandlerRunning: ${crashHandlerRunning}`)
    
    if (uxProcs.length === 0) {
      logger.info('No UX processes detected; already stopped')
      console.log(`[RIOT_STOP] No UX processes running, already stopped`)
      return { ok: true, stopped: true, remaining: [], servicesRunning, crashHandlerRunning }
    }

    console.log(`[RIOT_STOP] Found ${uxProcs.length} UX processes to kill:`)
    for (const p of uxProcs) {
      console.log(`  - ${p.name} (PID: ${p.pid})`)
    }

    // Force kill ONLY UX processes (not services)
    console.log(`[RIOT_STOP] Force killing UX processes...`)
    for (const name of uxProcessNames) {
      await taskkillByImage(name, true)
    }

    // Poll until UX processes are gone (services may remain)
    const deadline = Date.now() + totalTimeoutMs
    let pollCount = 0
    let lastKillAt = Date.now()

    while (Date.now() < deadline) {
      pollCount++
      await sleep(pollIntervalMs)

      const currentProcs = await listRiotProcessesImpl(baseProcessNames)
      const currentUx = currentProcs.filter(p => 
        uxProcessNames.some(name => p.name.toLowerCase() === name.toLowerCase())
      )
      const currentServices = currentProcs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
      const currentCrashHandler = currentProcs.some(p => p.name.toLowerCase() === 'riotclientcrashhandler.exe')

      console.log(`[RIOT_STOP] Poll ${pollCount}: uxRemainingCount=${currentUx.length}, servicesRunning=${currentServices}, crashHandlerRunning=${currentCrashHandler}`)

      // SUCCESS: No UX processes remain (services can still be running)
      if (currentUx.length === 0) {
        console.log(`[RIOT_STOP] SUCCESS: All UX processes terminated`)
        console.log(`[RIOT_STOP]   servicesRunning: ${currentServices} (allowed)`)
        console.log(`[RIOT_STOP]   crashHandlerRunning: ${currentCrashHandler} (ignored)`)
        logger.info('UX processes stopped', { 
          pollCount, 
          servicesRunning: currentServices, 
          crashHandlerRunning: currentCrashHandler 
        })
        return { 
          ok: true, 
          stopped: true, 
          remaining: currentUx, 
          servicesRunning: currentServices, 
          crashHandlerRunning: currentCrashHandler 
        }
      }

      // Log remaining UX processes
      console.log(`[RIOT_STOP]   UX still running: ${currentUx.map(p => `${p.name}(${p.pid})`).join(', ')}`)

      // Retry kill every 2 seconds
      if (Date.now() - lastKillAt >= 2000) {
        console.log(`[RIOT_STOP] Retrying force kill on UX processes...`)
        for (const name of uxProcessNames) {
          await taskkillByImage(name, true)
        }
        lastKillAt = Date.now()
      }
    }

    // Final check
    const finalProcs = await listRiotProcessesImpl(baseProcessNames)
    const finalUx = finalProcs.filter(p => 
      uxProcessNames.some(name => p.name.toLowerCase() === name.toLowerCase())
    )
    const finalServices = finalProcs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
    const finalCrashHandler = finalProcs.some(p => p.name.toLowerCase() === 'riotclientcrashhandler.exe')

    if (finalUx.length === 0) {
      console.log(`[RIOT_STOP] SUCCESS (final): All UX processes terminated`)
      return { 
        ok: true, 
        stopped: true, 
        remaining: [], 
        servicesRunning: finalServices, 
        crashHandlerRunning: finalCrashHandler 
      }
    }

    console.error(`[RIOT_STOP] FAILED: ${finalUx.length} UX processes still running after timeout`)
    console.error(`[RIOT_STOP]   uxRemainingCount: ${finalUx.length}`)
    console.error(`[RIOT_STOP]   servicesRunning: ${finalServices}`)
    console.error(`[RIOT_STOP]   crashHandlerRunning: ${finalCrashHandler}`)
    console.error(`[RIOT_STOP]   Remaining UX: ${finalUx.map(p => `${p.name}(${p.pid})`).join(', ')}`)
    
    logger.error('Failed to stop UX processes', { 
      uxRemaining: finalUx.map(p => ({ pid: p.pid, name: p.name })),
      servicesRunning: finalServices,
      crashHandlerRunning: finalCrashHandler
    })

    return { 
      ok: false, 
      stopped: false, 
      remaining: finalUx, 
      servicesRunning: finalServices, 
      crashHandlerRunning: finalCrashHandler 
    }
  }

  async function resolveRiotClientPath(opts2 = {}) {
    assertWindows()

    const tried = []
    const envPath = process.env.RIOT_CLIENT_PATH
    const candidateFromOpts = opts2.riotClientPath
    const candidates = [
      candidateFromOpts,
      envPath,
      'C:\\Riot Games\\Riot Client\\RiotClientServices.exe',
      path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Riot Games', 'Riot Client', 'RiotClientServices.exe'),
      path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Riot Games', 'Riot Client', 'RiotClientServices.exe'),
    ].filter(Boolean)

    for (const p of candidates) {
      tried.push(p)
      try {
        if (fsSync.existsSync(p)) {
          logger.info('Resolved Riot client path', { path: p })
          return { ok: true, path: p, tried }
        }
      } catch {
        // ignore
      }
    }

    // Optional registry hint (best-effort). Do not fail if unavailable.
    const regScript = `
$keys = @(
  'HKLM:\\SOFTWARE\\WOW6432Node\\Riot Games\\Riot Client',
  'HKLM:\\SOFTWARE\\Riot Games\\Riot Client'
)
foreach ($k in $keys) {
  try {
    $v = (Get-ItemProperty -Path $k -ErrorAction Stop)
    if ($v -and $v.InstallFolder) { $v.InstallFolder; break }
  } catch { }
}
`.trim()

    const regRes = await runPowerShell(regScript, { logger, timeoutMs: 10_000 })
    const installFolder = regRes.exitCode === 0 ? regRes.stdout.trim() : ''
    if (installFolder) {
      const regCandidate = path.join(installFolder, 'RiotClientServices.exe')
      tried.push(regCandidate)
      try {
        if (fsSync.existsSync(regCandidate)) {
          logger.info('Resolved Riot client path via registry', { path: regCandidate })
          return { ok: true, path: regCandidate, tried }
        }
      } catch {
        // ignore
      }
    }

    logger.warn('Could not resolve Riot client path', { tried })
    return { ok: false, path: null, tried }
  }

  async function waitForRiotReady(opts2 = {}) {
    const processNames = opts2.processNames ?? baseProcessNames
    const timeoutMs = opts2.timeoutMs ?? 45_000
    const pollIntervalMs = opts2.pollIntervalMs ?? 400
    const stableCount = opts2.stableCount ?? 5
    const stableWindowSeconds = opts2.stableWindowSeconds ?? 2
    const requiredStableTicks = Math.max(
      stableCount,
      Math.ceil((stableWindowSeconds * 1000) / pollIntervalMs)
    )

    assertWindows()

    logger.info('Waiting for Riot readiness', {
      timeoutMs,
      pollIntervalMs,
      stableCount: requiredStableTicks,
      stableWindowSeconds,
      processNames,
    })

    const checkReady = async () => {
      const procs = await listRiotProcessesImpl(processNames)
      const hasServices = procs.some((p) => p.name.toLowerCase() === 'riotclientservices.exe')
      if (!hasServices) {
        return { ok: false, hasServices: false, hasUx: false, hasTray: false, readinessState: 'none' }
      }

      const hasRiotClient = procs.some((p) => p.name.toLowerCase() === 'riot client.exe')
      const hasUxProcess = procs.some((p) => p.name.toLowerCase() === 'riotclientux.exe')
      if (hasRiotClient) {
        logger.info('UX detected via Riot Client.exe')
      }
      const windowState = await getRiotUxWindowState()
      if (hasUxProcess) {
        logger.info('Riot UX process detected')
      }
      if (windowState.hasVisibleWindow) {
        logger.info('Riot UX window detected', { titles: windowState.windowTitles })
      }
      if ((!hasRiotClient && !hasUxProcess) || !windowState.hasVisibleWindow) {
        return { ok: false, hasServices: true, hasUx: hasUxProcess, hasTray: false, readinessState: 'services-only' }
      }

      return { ok: true, hasServices: true, hasUx: true, hasTray: false, readinessState: 'services-only' }
    }

    let stable = 0
    /** @type {'services-only' | 'none'} */
    let lastReadinessState = 'none'
    const readyOk = await waitFor({
      timeoutMs,
      intervalMs: pollIntervalMs,
      check: async () => {
        const state = await checkReady()
        lastReadinessState = state.readinessState
        if (!state.ok) {
          if (state.hasServices) {
            logger.warn('Riot UX missing; waiting for UI')
          } else {
            logger.warn('Riot services not detected yet')
          }
          stable = 0
          return false
        }
        stable += 1
        return stable >= requiredStableTicks
      },
    })

    const processes = await listRiotProcessesImpl(processNames)
    if (readyOk) {
      logger.info('Riot UX stable', { stableWindowSeconds })
      logger.info('Riot readiness reached', { count: processes.length })
      return { ok: true, ready: true, readinessState: lastReadinessState, processes }
    }

    const fallbackState = await checkReady()
    if (fallbackState.hasServices) {
      logger.warn('Riot readiness timed out; services still running', { count: processes.length })
      return { ok: false, ready: false, readinessState: 'services-only', processes }
    }

    logger.error('Riot readiness failed; services not running', { count: processes.length })
    return { ok: false, ready: false, readinessState: 'none', processes }
  }

  async function detectRiotLoginRequired() {
    const state = await getRiotUxWindowState()
    if (!state.hasVisibleWindow) {
      return { ok: false, loginRequired: false, windowTitles: state.windowTitles }
    }

    const loginRegex = /(sign\s*in|log\s*in|login)/i
    const loginRequired = state.windowTitles.some((title) => loginRegex.test(title))
    return { ok: true, loginRequired, windowTitles: state.windowTitles }
  }

  /**
   * Resize the Riot Client window to the specified dimensions.
   * Used to fix WINDOW_TOO_SMALL issues automatically.
   * 
   * @param {Object} opts
   * @param {number} opts.width - Target width
   * @param {number} opts.height - Target height
   * @param {Logger} [opts.logger]
   * @returns {Promise<{ ok: boolean, error?: string, oldSize?: string, newSize?: string }>}
   */
  async function resizeRiotWindow(opts = {}) {
    const targetWidth = opts.width ?? 1280
    const targetHeight = opts.height ?? 720

    const resizeScript = `
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class User32Resize {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
"@

$SW_RESTORE = 9

# Find Riot window
$proc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -eq $proc) {
  Write-Output 'NO_WINDOW'
  exit 1
}

$hWnd = [IntPtr]$proc.MainWindowHandle

# Get current window rect
$rect = New-Object RECT
$rectOk = [User32Resize]::GetWindowRect($hWnd, [ref]$rect)

if (-not $rectOk) {
  Write-Output 'RECT_FAILED'
  exit 2
}

$oldWidth = $rect.Right - $rect.Left
$oldHeight = $rect.Bottom - $rect.Top
Write-Output ("OLD_SIZE: " + $oldWidth + "x" + $oldHeight)

# Restore window first (in case it's minimized or maximized)
[User32Resize]::ShowWindow($hWnd, $SW_RESTORE) | Out-Null
Start-Sleep -Milliseconds 100

# Calculate new position (center on current position)
$newX = $rect.Left
$newY = $rect.Top
$newWidth = ${targetWidth}
$newHeight = ${targetHeight}

# Move and resize the window
$moveOk = [User32Resize]::MoveWindow($hWnd, $newX, $newY, $newWidth, $newHeight, $true)

if (-not $moveOk) {
  Write-Output 'MOVE_FAILED'
  exit 3
}

Write-Output ("NEW_SIZE: " + $newWidth + "x" + $newHeight)
Write-Output 'RESIZE_OK'
`.trim()

    const res = await runPowerShell(resizeScript, { logger, timeoutMs: 10_000 })
    const stdout = res.stdout.trim()
    const ok = res.exitCode === 0 && stdout.includes('RESIZE_OK')

    if (!ok) {
      const error = stdout.includes('NO_WINDOW') ? 'No Riot window found' :
                    stdout.includes('RECT_FAILED') ? 'Failed to get window rect' :
                    stdout.includes('MOVE_FAILED') ? 'Failed to move window' :
                    'Unknown resize error'
      return { ok: false, error }
    }

    // Parse sizes from output
    const oldMatch = stdout.match(/OLD_SIZE:\s*(\d+x\d+)/)
    const newMatch = stdout.match(/NEW_SIZE:\s*(\d+x\d+)/)

    return {
      ok: true,
      oldSize: oldMatch ? oldMatch[1] : 'unknown',
      newSize: newMatch ? newMatch[1] : `${targetWidth}x${targetHeight}`,
    }
  }

  /**
   * Test if login input fields are ready by attempting to interact with them.
   * This is more reliable than window title detection.
   * 
   * Flow:
   * 1. Focus Riot window
   * 2. Check window size - auto-resize if too small
   * 3. Try Ctrl+A + Delete to clear any existing input
   * 4. Type a test character
   * 5. Clear it immediately with Ctrl+A + Delete
   * 6. If no errors → input is ready for credentials
   * 
   * With retry logic: up to 5 attempts with 300-500ms delay between each.
   * Auto-resizes window if WINDOW_TOO_SMALL is detected (once per call).
   * 
   * @param {Object} [opts]
   * @param {number} [opts.maxAttempts] - Maximum retry attempts (default: 5)
   * @param {number} [opts.retryDelayMs] - Delay between retries (default: 400)
   * @param {boolean} [opts._resizeAttempted] - Internal: whether resize was already attempted
   * @returns {Promise<{ ok: boolean, inputReady: boolean, attempts: number, wasResized?: boolean, error?: string }>}
   */
  async function testInputReadiness(opts2 = {}) {
    assertWindows()

    const maxAttempts = opts2.maxAttempts ?? 5
    const retryDelayMs = opts2.retryDelayMs ?? 400
    const resizeAttempted = opts2._resizeAttempted ?? false

    // Minimum safe window size for automation
    const MIN_WIDTH = 1280
    const MIN_HEIGHT = 720

    logger.info('INPUT_READY_TEST_START', { maxAttempts, retryDelayMs, resizeAttempted })
    console.log(`[SWITCH] INPUT_READY_TEST_START (maxAttempts=${maxAttempts}, resizeAttempted=${resizeAttempted})`)

    const script = `
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class User32InputTest {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern System.UInt32 GetWindowThreadProcessId(IntPtr hWnd, out System.UInt32 lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr ProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
}
public struct RECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}
"@

$SW_RESTORE = 9
$SW_SHOW = 5

# Minimum safe window size for automation
$MIN_WIDTH = ${MIN_WIDTH}
$MIN_HEIGHT = ${MIN_HEIGHT}

# Find Riot window
$proc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -eq $proc) {
  Write-Output 'NO_WINDOW'
  exit 1
}

$hWnd = [IntPtr]$proc.MainWindowHandle

# Check window has valid dimensions
$rect = New-Object RECT
$rectOk = [User32InputTest]::GetWindowRect($hWnd, [ref]$rect)
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top

Write-Output ("Window size: " + $width + "x" + $height)

# Check if window is too small (below minimum safe size)
if (-not $rectOk -or $width -lt $MIN_WIDTH -or $height -lt $MIN_HEIGHT) {
  Write-Output ("WINDOW_TOO_SMALL: " + $width + "x" + $height)
  Write-Output ("MIN_REQUIRED: " + $MIN_WIDTH + "x" + $MIN_HEIGHT)
  exit 2
}

# Focus the window
[User32InputTest]::ShowWindow($hWnd, $SW_RESTORE) | Out-Null
[User32InputTest]::ShowWindow($hWnd, $SW_SHOW) | Out-Null
[User32InputTest]::BringWindowToTop($hWnd) | Out-Null
[User32InputTest]::SetForegroundWindow($hWnd) | Out-Null

# AttachThreadInput trick
$foreThread = [User32InputTest]::GetWindowThreadProcessId([User32InputTest]::GetForegroundWindow(), [IntPtr]::Zero)
$appThread = [User32InputTest]::GetWindowThreadProcessId($hWnd, [IntPtr]::Zero)
if ($foreThread -ne $appThread) {
  [User32InputTest]::AttachThreadInput($foreThread, $appThread, $true) | Out-Null
  [User32InputTest]::SetForegroundWindow($hWnd) | Out-Null
  [User32InputTest]::AttachThreadInput($foreThread, $appThread, $false) | Out-Null
}

# WScript.Shell AppActivate
$ws = New-Object -ComObject WScript.Shell
$ws.AppActivate($proc.Id) | Out-Null

# Alt key trick
[User32InputTest]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[User32InputTest]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[User32InputTest]::SetForegroundWindow($hWnd) | Out-Null

# Part 3: Post-focus stabilization delay (300ms)
Start-Sleep -Milliseconds 300

# Verify we have focus
$fgWnd = [User32InputTest]::GetForegroundWindow()
$fgPid = [uint32]0
[User32InputTest]::GetWindowThreadProcessId($fgWnd, [ref]$fgPid) | Out-Null
if ($fgPid -ne $proc.Id) {
  Write-Output 'FOCUS_FAILED'
  # Continue anyway - SendKeys may still work
}

Write-Output 'WINDOW_FOCUSED'

# Small delay for window to be ready
Start-Sleep -Milliseconds 100

# Test 1: Try optimized clear sequence (Ctrl+A, Delete, Backspace 15)
try {
  [System.Windows.Forms.SendKeys]::SendWait("^a")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{DELETE}")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{BACKSPACE 15}")
  Start-Sleep -Milliseconds 40
  Write-Output 'CLEAR_OK'
} catch {
  Write-Output 'CLEAR_FAILED'
  exit 3
}

# Test 2: Type a test character (underscore - unlikely to cause issues)
try {
  [System.Windows.Forms.SendKeys]::SendWait("_")
  Start-Sleep -Milliseconds 30
  Write-Output 'TYPE_OK'
} catch {
  Write-Output 'TYPE_FAILED'
  exit 4
}

# Test 3: Clear the test character using optimized clear sequence
try {
  [System.Windows.Forms.SendKeys]::SendWait("^a")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{DELETE}")
  Start-Sleep -Milliseconds 10
  [System.Windows.Forms.SendKeys]::SendWait("{BACKSPACE 15}")
  Start-Sleep -Milliseconds 40
  Write-Output 'FINAL_CLEAR_OK'
} catch {
  Write-Output 'FINAL_CLEAR_FAILED'
  exit 5
}

Write-Output 'INPUT_READY'
Write-Output 'OK'
`.trim()

    // Retry loop
    let lastResult = null
    let wasResized = false
    
    // Log environment info once at start
    const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules')
    console.log(`[INPUT_READINESS] Environment:`)
    console.log(`  - isPackaged: ${isPackaged}`)
    console.log(`  - platform: ${process.platform}`)
    console.log(`  - cwd: ${process.cwd()}`)
    console.log(`  - resourcesPath: ${process.resourcesPath || '(undefined)'}`)
    console.log(`  - execPath: ${process.execPath}`)
    
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      logger.info(`Input readiness test attempt ${attempt}/${maxAttempts}`)
      console.log(`[SWITCH] Input readiness test attempt ${attempt}/${maxAttempts}`)

      const res = await runPowerShell(script, { logger, timeoutMs: 10_000 })
      const stdout = res.stdout.trim()
      const stderr = res.stderr?.trim() || ''
      const ok = res.exitCode === 0 && stdout.includes('INPUT_READY')
      
      // Log stderr if present (critical for debugging packaged mode failures)
      if (stderr) {
        console.log(`[INPUT_READINESS] STDERR (attempt ${attempt}): ${stderr}`)
        logger.warn('PowerShell stderr output', { attempt, stderr })
      }

      // Parse events
      const events = stdout.split('\n').filter(line => 
        ['NO_WINDOW', 'WINDOW_TOO_SMALL', 'WINDOW_FOCUSED', 'FOCUS_FAILED', 
         'CLEAR_OK', 'TYPE_OK', 'FINAL_CLEAR_OK', 'INPUT_READY',
         'CLEAR_FAILED', 'TYPE_FAILED', 'FINAL_CLEAR_FAILED',
         'WINDOW_RESIZED_AUTOMATICALLY', 'MIN_REQUIRED'].some(e => line.includes(e))
      )

      lastResult = { ok, inputReady: ok, events, attempts: attempt, wasResized, stdout, stderr, error: ok ? undefined : stderr || stdout }

      // Log full stdout for debugging
      console.log(`[SWITCH] DETECTION STDOUT (attempt ${attempt}):`, stdout)
      if (stderr) {
        console.log(`[SWITCH] DETECTION STDERR (attempt ${attempt}):`, stderr)
      }

      if (ok) {
        logger.info('INPUT_READY_SUCCESS', { attempt, events, wasResized, stdout, stderr })
        console.log(`[SWITCH] INPUT_READY_SUCCESS (attempt ${attempt}${wasResized ? ', after resize' : ''})`)
        return lastResult
      }

      // Determine error for logging
      const errorMsg = stdout.includes('NO_WINDOW') ? 'No Riot window found' :
                       stdout.includes('WINDOW_TOO_SMALL') ? 'Window too small' :
                       stdout.includes('FOCUS_FAILED') ? 'Failed to focus window' :
                       stdout.includes('CLEAR_FAILED') ? 'Clear field failed' :
                       stdout.includes('TYPE_FAILED') ? 'Type test failed' :
                       stdout.includes('FINAL_CLEAR_FAILED') ? 'Final clear failed' :
                       'Unknown error'

      logger.info('INPUT_READY_FAIL', { attempt, error: errorMsg, events, exitCode: res.exitCode })
      console.log(`[SWITCH] INPUT_READY_FAIL attempt ${attempt}: ${errorMsg}`)

      // Don't retry if no window at all
      if (stdout.includes('NO_WINDOW')) {
        logger.warn('No Riot window found, aborting readiness test')
        break
      }

      // Auto-resize if window is too small (only attempt once)
      if (stdout.includes('WINDOW_TOO_SMALL') && !resizeAttempted && !wasResized) {
        logger.info('WINDOW_TOO_SMALL detected, attempting auto-resize...')
        console.log(`[SWITCH] WINDOW_TOO_SMALL detected, attempting auto-resize to ${MIN_WIDTH}x${MIN_HEIGHT}...`)
        
        // Extract current dimensions from output
        const sizeMatch = stdout.match(/WINDOW_TOO_SMALL:\s*(\d+)x(\d+)/)
        const oldWidth = sizeMatch ? sizeMatch[1] : 'unknown'
        const oldHeight = sizeMatch ? sizeMatch[2] : 'unknown'
        
        // Run resize script
        const resizeResult = await resizeRiotWindow({ width: MIN_WIDTH, height: MIN_HEIGHT, logger })
        
        if (resizeResult.ok) {
          wasResized = true
          logger.info('WINDOW_RESIZED_AUTOMATICALLY', { 
            oldSize: `${oldWidth}x${oldHeight}`, 
            newSize: `${MIN_WIDTH}x${MIN_HEIGHT}` 
          })
          console.log(`[SWITCH] WINDOW_RESIZED_AUTOMATICALLY: ${oldWidth}x${oldHeight} -> ${MIN_WIDTH}x${MIN_HEIGHT}`)
          
          // Wait for resize to settle
          await sleep(300)
          
          // Continue to next retry attempt (don't count this as a failed attempt)
          continue
        } else {
          logger.warn('Window resize failed, continuing with retries', { error: resizeResult.error })
          console.log(`[SWITCH] Window resize failed: ${resizeResult.error}`)
        }
      }

      // Wait before retry (unless last attempt)
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs)
      }
    }

    logger.warn('INPUT_READY_FAIL (all attempts exhausted)', { attempts: maxAttempts })
    console.log(`[SWITCH] INPUT_READY_FAIL (all ${maxAttempts} attempts exhausted)`)
    return lastResult ?? { ok: false, inputReady: false, attempts: maxAttempts, error: 'All attempts exhausted' }
  }

  /**
   * Wait for the Riot client to reach the login screen.
   * Used when Riot is running but not showing login (e.g., still logging out).
   * 
   * @param {Object} [opts]
   * @param {number} [opts.timeoutMs] - Maximum wait time (default: 10000)
   * @param {number} [opts.pollIntervalMs] - Check interval (default: 500)
   * @returns {Promise<{ ok: boolean, loginReady: boolean, waitedMs: number }>}
   */
  async function waitForLoginScreen(opts2 = {}) {
    assertWindows()

    const timeoutMs = opts2.timeoutMs ?? 10_000
    const pollIntervalMs = opts2.pollIntervalMs ?? 500
    const startTime = Date.now()

    logger.info('LOGOUT_WAITING', { timeoutMs, pollIntervalMs })
    console.log(`[SWITCH] LOGOUT_WAITING (timeout=${timeoutMs}ms)`)

    while (Date.now() - startTime < timeoutMs) {
      // Test if input fields are ready (single attempt, no retry in this poll)
      const readyTest = await testInputReadiness({ maxAttempts: 1, retryDelayMs: 0 })
      
      if (readyTest.ok && readyTest.inputReady) {
        const waitedMs = Date.now() - startTime
        logger.info('LOGOUT_DONE', { waitedMs })
        console.log(`[SWITCH] LOGOUT_DONE (waited ${waitedMs}ms)`)
        return { ok: true, loginReady: true, waitedMs }
      }

      await sleep(pollIntervalMs)
    }

    const waitedMs = Date.now() - startTime
    logger.warn('LOGOUT_TIMEOUT', { waitedMs, timeoutMs })
    console.log(`[SWITCH] LOGOUT_TIMEOUT (waited ${waitedMs}ms)`)
    return { ok: false, loginReady: false, waitedMs }
  }

  async function startRiotClient(opts2 = {}) {
    assertWindows()

    const processNames = opts2.processNames ?? baseProcessNames
    const readinessTimeoutMs = opts2.readinessTimeoutMs ?? 45_000
    const pollIntervalMs = opts2.pollIntervalMs ?? 400
    const stableWindowSeconds = opts2.stableWindowSeconds ?? 2
    // Changed: use --launch-product=valorant instead of riot-client
    const args = opts2.args ?? ['--launch-product=valorant', '--launch-patchline=live']
    const riotCwd = 'C:\\Riot Games\\Riot Client'

    // Log initial state
    console.log(`[RIOT_LAUNCH] ========== INITIAL STATE CHECK ==========`)
    const servicesRunning = await isRiotServicesRunning()
    const uxRunning = await isRiotUxRunning()
    const windowState = await getRiotUxWindowState()
    
    console.log(`[RIOT_LAUNCH] servicesRunning: ${servicesRunning}`)
    console.log(`[RIOT_LAUNCH] uxRunning: ${uxRunning}`)
    console.log(`[RIOT_LAUNCH] windowTitles: ${JSON.stringify(windowState.windowTitles)}`)
    logger.info('Initial Riot state', { servicesRunning, uxRunning, windowTitles: windowState.windowTitles })

    // If both services AND UX are already running with visible window, we're good
    if (servicesRunning && uxRunning && windowState.hasVisibleWindow) {
      logger.info('Riot services and UX already running with visible window')
      console.log(`[RIOT_LAUNCH] Riot already fully running, skipping launch`)
      const processes = await listRiotProcessesImpl(processNames)
      return { ok: true, started: true, readinessState: 'ux-ready', processes }
    }

    // If services running but no UX, need to restart
    if (servicesRunning && !uxRunning) {
      logger.info('Services running but UX missing; will restart')
      console.log(`[RIOT_LAUNCH] Services running but no UX - will restart`)
    }

    const resolved = await resolveRiotClientPath({ riotClientPath: opts2.riotClientPath })
    if (!resolved.ok || !resolved.path) {
      logger.error('Start failed: Riot client path not found', { tried: resolved.tried })
      return { ok: false, started: false, processes: await listRiotProcessesImpl(processNames) }
    }

    const maxAttempts = 2
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // Log full environment info before spawn (critical for debugging packaged mode)
      const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules')
      console.log(`[RIOT_LAUNCH] ========== SPAWN ENVIRONMENT ==========`)
      console.log(`[RIOT_LAUNCH] isPackaged: ${isPackaged}`)
      console.log(`[RIOT_LAUNCH] process.cwd(): ${process.cwd()}`)
      console.log(`[RIOT_LAUNCH] process.resourcesPath: ${process.resourcesPath || '(undefined)'}`)
      console.log(`[RIOT_LAUNCH] process.execPath: ${process.execPath}`)
      console.log(`[RIOT_LAUNCH] process.env.PATH: ${process.env.PATH?.substring(0, 200)}...`)
      // Build the PowerShell Start-Process command
      const psCommand = `Start-Process -FilePath "${resolved.path}" -WorkingDirectory "${riotCwd}" -ArgumentList "--launch-product=riot-client","--launch-patchline=live"`
      const psArgs = [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-Command', psCommand
      ]
      
      console.log(`[RIOT_LAUNCH] ========== SPAWN CONFIG ==========`)
      console.log(`[RIOT_LAUNCH] Method: PowerShell Start-Process`)
      console.log(`[RIOT_LAUNCH] Working directory: ${riotCwd}`)
      console.log(`[RIOT_LAUNCH] Attempt: ${attempt}/${maxAttempts}`)
      console.log(`[RIOT_LAUNCH] ========== EXACT POWERSHELL COMMAND ==========`)
      console.log(`[RIOT_LAUNCH] powershell.exe -NoProfile -ExecutionPolicy Bypass -Command`)
      console.log(`[RIOT_LAUNCH]   ${psCommand}`)
      console.log(`[RIOT_LAUNCH] psArgs: ${JSON.stringify(psArgs)}`)
      console.log(`[RIOT_LAUNCH] stdio: 'ignore' (no detached, no cmd.exe)`)
      
      logger.info('Launching Riot via PowerShell Start-Process', { 
        psCommand,
        cwd: riotCwd, 
        attempt,
        isPackaged,
        execPath: process.execPath,
        resourcesPath: process.resourcesPath
      })

      const startOk = await new Promise((resolve) => {
        const child = spawn('powershell.exe', psArgs, {
          windowsHide: false,
          stdio: 'ignore',
        })

        let settled = false

        child.once('spawn', () => {
          if (settled) return
          settled = true
          console.log(`[RIOT_LAUNCH] PowerShell spawn successful!`)
          console.log(`[RIOT_LAUNCH] PowerShell PID: ${child.pid}`)
          logger.info('PowerShell spawn successful', { pid: child.pid, attempt })
          resolve(true)
        })

        child.once('error', (err) => {
          if (settled) return
          settled = true
          const errorMsg = err?.message ?? String(err)
          console.error(`[RIOT_LAUNCH] PowerShell Spawn ERROR: ${errorMsg}`)
          console.error(`[RIOT_LAUNCH] Error code: ${err?.code || 'unknown'}`)
          console.error(`[RIOT_LAUNCH] Error stack: ${err?.stack || 'no stack'}`)
          logger.error('PowerShell spawn failed', { 
            error: errorMsg, 
            code: err?.code,
            attempt,
            psCommand
          })
          resolve(false)
        })
      })

      if (!startOk) {
        if (attempt >= maxAttempts) {
          return { ok: false, started: false, readinessState: 'none', processes: await listRiotProcessesImpl(processNames) }
        }
        logger.warn('Retry triggered after start failure', { attempt })
        continue
      }

      logger.info('Riot services started', { attempt })

      // Wait for UX to spawn (NOT just services)
      // Poll every 500ms for up to 10 seconds waiting for Riot Client.exe OR RiotClientUx.exe
      console.log(`[RIOT_LAUNCH] ========== WAITING FOR UX (10s timeout) ==========`)
      const uxWaitDeadline = Date.now() + 10_000
      let uxDetected = false
      let pollNum = 0
      
      while (Date.now() < uxWaitDeadline) {
        pollNum++
        await sleep(500)
        
        const procs = await listRiotProcessesImpl(processNames)
        const servicesNow = procs.some(p => p.name.toLowerCase() === 'riotclientservices.exe')
        const uxNow = procs.some(p => p.name.toLowerCase() === 'riotclientux.exe')
        const riotClientNow = procs.some(p => p.name.toLowerCase() === 'riot client.exe')
        
        // Get window titles for additional context
        const winState = await getRiotUxWindowState()
        
        console.log(`[RIOT_LAUNCH] Poll ${pollNum}: services=${servicesNow}, ux=${uxNow}, riotClient=${riotClientNow}`)
        console.log(`[RIOT_LAUNCH]   windowTitles: ${JSON.stringify(winState.windowTitles)}`)
        logger.info('UX wait poll', { 
          pollNum, 
          servicesRunning: servicesNow, 
          uxRunning: uxNow || riotClientNow,
          windowTitles: winState.windowTitles
        })
        
        if (uxNow || riotClientNow) {
          uxDetected = true
          console.log(`[RIOT_LAUNCH] UX DETECTED after ${pollNum} polls (${pollNum * 500}ms)`)
          logger.info('UX detected', { pollNum, uxType: uxNow ? 'RiotClientUx.exe' : 'Riot Client.exe' })
          break
        }
        
        // If services died, that's a problem
        if (!servicesNow) {
          console.error(`[RIOT_LAUNCH] ERROR: RiotClientServices died during UX wait!`)
          logger.error('Services died during UX wait', { pollNum, attempt })
          break
        }
      }
      
      // If only services running after 10 seconds, treat as FAILED and restart
      if (!uxDetected) {
        const finalProcs = await listRiotProcessesImpl(processNames)
        const servicesOnly = finalProcs.some(p => p.name.toLowerCase() === 'riotclientservices.exe') &&
                            !finalProcs.some(p => p.name.toLowerCase() === 'riotclientux.exe') &&
                            !finalProcs.some(p => p.name.toLowerCase() === 'riot client.exe')
        
        console.error(`[RIOT_LAUNCH] UX NOT DETECTED after 10 seconds!`)
        console.error(`[RIOT_LAUNCH]   servicesOnly: ${servicesOnly}`)
        console.error(`[RIOT_LAUNCH]   processes: ${finalProcs.map(p => p.name).join(', ') || 'none'}`)
        logger.error('UX not detected after timeout', { servicesOnly, attempt, processes: finalProcs.map(p => p.name) })
        
        if (attempt < maxAttempts) {
          console.log(`[RIOT_LAUNCH] Will restart (attempt ${attempt + 1})`)
          // Kill UX processes only (services can remain)
          for (const name of ['RiotClientUx.exe', 'Riot Client.exe']) {
            await taskkillByImage(name, true)
          }
          // Poll until UX processes are gone (no arbitrary delay)
          const uxGoneDeadline = Date.now() + 5000
          while (Date.now() < uxGoneDeadline) {
            const checkProcs = await listRiotProcessesImpl(['RiotClientUx.exe', 'Riot Client.exe'])
            if (checkProcs.length === 0) break
            await sleep(300)
          }
          continue
        }
        
        return { ok: false, started: false, readinessState: 'services-only', processes: finalProcs }
      }

      // UX detected, wait for window to stabilize
      console.log(`[RIOT_LAUNCH] ========== WAITING FOR STABLE WINDOW ==========`)
      const ready = await waitForRiotReady({
        timeoutMs: readinessTimeoutMs,
        pollIntervalMs,
        stableWindowSeconds,
        processNames,
      })

      // Log final state
      const finalProcsAfterReady = await listRiotProcessesImpl(processNames)
      const finalWinState = await getRiotUxWindowState()
      console.log(`[RIOT_LAUNCH] ========== FINAL STATE ==========`)
      console.log(`[RIOT_LAUNCH] ready.ok: ${ready.ok}`)
      console.log(`[RIOT_LAUNCH] ready.readinessState: ${ready.readinessState}`)
      console.log(`[RIOT_LAUNCH] processes: ${finalProcsAfterReady.map(p => p.name).join(', ')}`)
      console.log(`[RIOT_LAUNCH] windowTitles: ${JSON.stringify(finalWinState.windowTitles)}`)
      
      if (ready.ok && ready.ready) {
        return {
          ok: true,
          started: true,
          readinessState: ready.readinessState,
          processes: ready.processes,
        }
      }

      logger.warn('Riot UX not stable', { attempt, readinessState: ready.readinessState })
      if (attempt >= maxAttempts) {
        return {
          ok: false,
          started: false,
          readinessState: ready.readinessState,
          processes: ready.processes,
        }
      }
      
      // Retry - kill UX processes only (services can remain)
      console.log(`[RIOT_LAUNCH] Window not stable, restarting (attempt ${attempt + 1})`)
      for (const name of ['RiotClientUx.exe', 'Riot Client.exe']) {
        await taskkillByImage(name, true)
      }
      // Poll until UX processes are gone (no arbitrary delay)
      const uxGoneDeadline = Date.now() + 5000
      while (Date.now() < uxGoneDeadline) {
        const checkProcs = await listRiotProcessesImpl(['RiotClientUx.exe', 'Riot Client.exe'])
        if (checkProcs.length === 0) break
        await sleep(300)
      }
    }

    return { ok: false, started: false, readinessState: 'none', processes: await listRiotProcessesImpl(processNames) }
  }

  return {
    isRiotServicesRunning,
    isRiotUxRunning,
    stopRiotClient,
    startRiotClient,
    waitForRiotReady,
    detectRiotLoginRequired,
    testInputReadiness,
    waitForLoginScreen,
    resolveRiotClientPath,
  }
}
