/**
 * Elevation Module
 * 
 * Handles automatic elevation at app startup when needed.
 * 
 * Flow:
 * 1. At app startup, detect current process integrity level
 * 2. Check if Riot is running at higher integrity level
 * 3. If mismatch → relaunch app elevated using ShellExecute("runas")
 * 4. Exit current process
 * 
 * Infinite loop prevention:
 * - Pass a flag (--elevated) when relaunching
 * - If flag present, skip elevation check
 */

import { spawn } from 'node:child_process'

/**
 * Flag passed when app is relaunched elevated.
 * Prevents infinite elevation loop.
 */
export const ELEVATION_FLAG = '--elevated'

/**
 * @typedef {'Untrusted'|'Low'|'Medium'|'High'|'System'|'Unknown'} IntegrityLevel
 */

/**
 * @typedef {Object} ElevationCheckResult
 * @property {boolean} shouldContinue - True if app should continue normally
 * @property {boolean} willRelaunch - True if app will relaunch elevated
 * @property {boolean} isElevated - True if app is already elevated
 * @property {IntegrityLevel} selfLevel - Current process integrity level
 * @property {IntegrityLevel | null} riotLevel - Riot process integrity level (if running)
 * @property {string | null} error - Error message if any
 */

// ============================================================================
// POWERSHELL EXECUTION
// ============================================================================

/**
 * Run PowerShell script and return result.
 */
async function runPowerShell(script, timeoutMs = 15000) {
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
    
    child.stdout.on('data', (data) => { stdout += data.toString() })
    child.stderr.on('data', (data) => { stderr += data.toString() })
    
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code ?? -1,
        stdout: stdout.trim(),
        stderr: stderr.trim()
      })
    })
    
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({
        ok: false,
        exitCode: -1,
        stdout: '',
        stderr: err.message
      })
    })
  })
}

// ============================================================================
// INTEGRITY DETECTION
// ============================================================================

/**
 * C# code for integrity level detection.
 */
const INTEGRITY_CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Diagnostics;

public static class IntegrityChecker {
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
    
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, int TokenInformationLength, out int ReturnLength);
    
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    
    const uint TOKEN_QUERY = 0x0008;
    const int TokenIntegrityLevel = 25;
    
    public static string GetIntegrityLevel(int pid) {
        try {
            Process proc = Process.GetProcessById(pid);
            IntPtr hToken;
            
            if (!OpenProcessToken(proc.Handle, TOKEN_QUERY, out hToken)) {
                return "ERROR:OpenProcessToken";
            }
            
            try {
                int length = 0;
                GetTokenInformation(hToken, TokenIntegrityLevel, IntPtr.Zero, 0, out length);
                
                if (length == 0) return "ERROR:GetTokenInformation";
                
                IntPtr pTil = Marshal.AllocHGlobal(length);
                try {
                    if (!GetTokenInformation(hToken, TokenIntegrityLevel, pTil, length, out length)) {
                        return "ERROR:GetTokenInformation2";
                    }
                    
                    IntPtr pSid = Marshal.ReadIntPtr(pTil);
                    byte subAuthCount = Marshal.ReadByte(pSid, 1);
                    int rid = Marshal.ReadInt32(pSid, 8 + (subAuthCount - 1) * 4);
                    
                    string level;
                    if (rid >= 0x4000) level = "System";
                    else if (rid >= 0x3000) level = "High";
                    else if (rid >= 0x2000) level = "Medium";
                    else if (rid >= 0x1000) level = "Low";
                    else level = "Untrusted";
                    
                    return level + "|" + rid.ToString("X4");
                }
                finally {
                    Marshal.FreeHGlobal(pTil);
                }
            }
            finally {
                CloseHandle(hToken);
            }
        }
        catch (Exception ex) {
            return "ERROR:" + ex.Message;
        }
    }
}
`

/**
 * Get integrity levels for self and Riot processes.
 */
async function getIntegrityLevels() {
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @'
${INTEGRITY_CSHARP}
'@

# Get self integrity
$selfPid = $PID
$selfResult = [IntegrityChecker]::GetIntegrityLevel($selfPid)
Write-Output ("SELF:" + $selfPid + ":" + $selfResult)

# Find Riot processes
$riotProcs = Get-Process -Name "Riot Client","RiotClientUx","RiotClientServices" -ErrorAction SilentlyContinue

if ($riotProcs.Count -gt 0) {
  foreach ($proc in $riotProcs) {
    $result = [IntegrityChecker]::GetIntegrityLevel($proc.Id)
    Write-Output ("RIOT:" + $proc.Id + ":" + $proc.Name + ":" + $result)
  }
} else {
  Write-Output "RIOT:NONE"
}

Write-Output "OK"
`

  const res = await runPowerShell(script)
  
  if (!res.ok) {
    return {
      ok: false,
      selfLevel: 'Unknown',
      selfRid: 0,
      riotLevel: null,
      riotRid: 0,
      error: res.stderr || 'PowerShell failed'
    }
  }
  
  const lines = res.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  
  let selfLevel = 'Unknown'
  let selfRid = 0
  let riotLevel = null
  let riotRid = 0
  let highestRiotRid = 0
  
  for (const line of lines) {
    if (line.startsWith('SELF:')) {
      const parts = line.split(':')
      const result = parts.slice(2).join(':')
      if (!result.startsWith('ERROR:')) {
        const [level, ridHex] = result.split('|')
        selfLevel = level
        selfRid = parseInt(ridHex, 16) || 0
      }
    } else if (line.startsWith('RIOT:') && !line.includes('RIOT:NONE')) {
      const parts = line.split(':')
      // Format: RIOT:pid:name:level|rid or RIOT:pid:name:ERROR:...
      const result = parts.slice(3).join(':')
      if (!result.startsWith('ERROR:')) {
        const [level, ridHex] = result.split('|')
        const rid = parseInt(ridHex, 16) || 0
        if (rid > highestRiotRid) {
          highestRiotRid = rid
          riotLevel = level
          riotRid = rid
        }
      }
    }
  }
  
  return {
    ok: true,
    selfLevel,
    selfRid,
    riotLevel,
    riotRid,
    error: null
  }
}

// ============================================================================
// ELEVATION
// ============================================================================

/**
 * Relaunch the app with elevated privileges.
 */
async function relaunchElevated(execPath, args = []) {
  // Add elevation flag to prevent infinite loop
  const newArgs = [...args.filter(a => a !== ELEVATION_FLAG), ELEVATION_FLAG]
  const argsStr = newArgs.map(a => `"${a}"`).join(' ')
  
  const script = `
$ErrorActionPreference = 'Stop'

try {
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = '${execPath.replace(/\\/g, '\\\\').replace(/'/g, "''")}'
  $startInfo.Arguments = '${argsStr.replace(/'/g, "''")}'
  $startInfo.Verb = 'runas'
  $startInfo.UseShellExecute = $true
  
  [System.Diagnostics.Process]::Start($startInfo) | Out-Null
  Write-Output "ELEVATED_OK"
}
catch {
  if ($_.Exception.Message -like '*canceled*' -or $_.Exception.Message -like '*cancelled*') {
    Write-Output "CANCELLED"
  } else {
    Write-Output ("ERROR:" + $_.Exception.Message)
  }
  exit 1
}
`

  const res = await runPowerShell(script, 60000) // Long timeout for UAC
  
  if (res.stdout.includes('ELEVATED_OK')) {
    return { ok: true, cancelled: false, error: null }
  }
  
  if (res.stdout.includes('CANCELLED')) {
    return { ok: false, cancelled: true, error: 'User cancelled elevation' }
  }
  
  const errorMatch = res.stdout.match(/ERROR:(.+)/)
  return { 
    ok: false, 
    cancelled: false, 
    error: errorMatch ? errorMatch[1] : (res.stderr || 'Unknown error')
  }
}

// ============================================================================
// MAIN EXPORT
// ============================================================================

/**
 * Perform elevation check at app startup.
 * 
 * @param {Object} opts
 * @param {string} opts.execPath - Path to app executable
 * @param {string[]} opts.args - Command line arguments
 * @returns {Promise<ElevationCheckResult>}
 */
export async function performStartupElevationCheck(opts) {
  const { execPath, args = [] } = opts
  
  console.log('[ELEVATION] ========== STARTUP ELEVATION CHECK ==========')
  
  // Check if already elevated (via flag)
  const alreadyElevated = args.includes(ELEVATION_FLAG) || process.argv.includes(ELEVATION_FLAG)
  
  if (alreadyElevated) {
    console.log('[ELEVATION] Already running elevated (flag present)')
    console.log('[ELEVATION] Skipping elevation check')
    return {
      shouldContinue: true,
      willRelaunch: false,
      isElevated: true,
      selfLevel: 'High',
      riotLevel: null,
      error: null
    }
  }
  
  // Get integrity levels
  console.log('[ELEVATION] Checking integrity levels...')
  const integrity = await getIntegrityLevels()
  
  if (!integrity.ok) {
    console.warn(`[ELEVATION] Could not determine integrity: ${integrity.error}`)
    console.log('[ELEVATION] Continuing without elevation check')
    return {
      shouldContinue: true,
      willRelaunch: false,
      isElevated: false,
      selfLevel: 'Unknown',
      riotLevel: null,
      error: integrity.error
    }
  }
  
  console.log(`[ELEVATION] App IL: ${integrity.selfLevel} (0x${integrity.selfRid.toString(16).toUpperCase()})`)
  
  if (integrity.riotLevel) {
    console.log(`[ELEVATION] Riot IL: ${integrity.riotLevel} (0x${integrity.riotRid.toString(16).toUpperCase()})`)
  } else {
    console.log('[ELEVATION] Riot: not running')
  }
  
  // Check if we're already elevated (High or System)
  if (integrity.selfRid >= 0x3000) {
    console.log('[ELEVATION] App is already elevated')
    return {
      shouldContinue: true,
      willRelaunch: false,
      isElevated: true,
      selfLevel: integrity.selfLevel,
      riotLevel: integrity.riotLevel,
      error: null
    }
  }
  
  // Check if Riot is running at higher IL
  const needsElevation = integrity.riotLevel && integrity.riotRid > integrity.selfRid
  
  if (!needsElevation) {
    console.log('[ELEVATION] No elevation needed')
    return {
      shouldContinue: true,
      willRelaunch: false,
      isElevated: false,
      selfLevel: integrity.selfLevel,
      riotLevel: integrity.riotLevel,
      error: null
    }
  }
  
  // Need to elevate
  console.log('[ELEVATION] Riot is running at higher IL than app')
  console.log('[ELEVATION] Relaunching elevated...')
  
  const relaunchResult = await relaunchElevated(execPath, args)
  
  if (relaunchResult.ok) {
    console.log('[ELEVATION] Elevated process started, exiting current instance')
    return {
      shouldContinue: false,
      willRelaunch: true,
      isElevated: false,
      selfLevel: integrity.selfLevel,
      riotLevel: integrity.riotLevel,
      error: null
    }
  }
  
  // Elevation failed or was cancelled
  if (relaunchResult.cancelled) {
    console.warn('[ELEVATION] User cancelled elevation prompt')
    console.warn('[ELEVATION] Account switching may fail if Riot runs as admin')
  } else {
    console.error(`[ELEVATION] Elevation failed: ${relaunchResult.error}`)
  }
  
  return {
    shouldContinue: true,
    willRelaunch: false,
    isElevated: false,
    selfLevel: integrity.selfLevel,
    riotLevel: integrity.riotLevel,
    error: relaunchResult.error
  }
}

/**
 * Check if elevation is needed without triggering relaunch.
 * Useful for checking before operations.
 */
export async function checkElevationStatus() {
  const integrity = await getIntegrityLevels()
  
  if (!integrity.ok) {
    return {
      isElevated: false,
      needsElevation: false,
      selfLevel: 'Unknown',
      riotLevel: null,
      error: integrity.error
    }
  }
  
  const isElevated = integrity.selfRid >= 0x3000
  const needsElevation = !isElevated && integrity.riotLevel && integrity.riotRid > integrity.selfRid
  
  return {
    isElevated,
    needsElevation,
    selfLevel: integrity.selfLevel,
    riotLevel: integrity.riotLevel,
    error: null
  }
}
