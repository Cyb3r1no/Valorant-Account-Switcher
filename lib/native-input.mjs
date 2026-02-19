/**
 * Native Input Module
 * 
 * Provides reliable input injection for Riot Client automation using Win32 APIs.
 * 
 * Features:
 * - Integrity level detection (Medium IL vs High IL)
 * - SendInput API for keyboard simulation (more reliable than SendKeys)
 * - Foreground window verification before input
 * - Automatic elevation detection and relaunch support
 * 
 * This module uses PowerShell with C# inline compilation to access Win32 APIs
 * without requiring node-ffi-napi or external binaries.
 */

import { spawn } from 'node:child_process'

/**
 * @typedef {Object} Logger
 * @property {(msg: string, meta?: Record<string, unknown>) => void} debug
 * @property {(msg: string, meta?: Record<string, unknown>) => void} info
 * @property {(msg: string, meta?: Record<string, unknown>) => void} warn
 * @property {(msg: string, meta?: Record<string, unknown>) => void} error
 */

/**
 * @typedef {'Untrusted'|'Low'|'Medium'|'High'|'System'|'Unknown'} IntegrityLevel
 */

/**
 * @typedef {Object} IntegrityInfo
 * @property {IntegrityLevel} level
 * @property {number} rid - Raw integrity RID value
 * @property {string} sidString - Full SID string
 */

/**
 * @typedef {Object} ProcessIntegrityResult
 * @property {boolean} ok
 * @property {IntegrityInfo} self - This process integrity
 * @property {IntegrityInfo | null} riot - Riot UX process integrity
 * @property {boolean} mismatch - True if Riot is higher than self
 * @property {boolean} canInject - True if input injection should work
 * @property {string | null} error
 */

/**
 * @typedef {Object} ForegroundResult
 * @property {boolean} ok
 * @property {boolean} isForeground - True if Riot is foreground
 * @property {number} riotPid
 * @property {number} foregroundPid
 * @property {string} foregroundTitle
 * @property {string | null} error
 */

/**
 * @typedef {Object} SendInputResult
 * @property {boolean} ok
 * @property {number} keysSent
 * @property {string | null} error
 */

// ============================================================================
// POWERSHELL EXECUTION HELPER
// ============================================================================

/**
 * Run PowerShell script and return result.
 * @param {string} script
 * @param {number} [timeoutMs=30000]
 * @returns {Promise<{ok: boolean, exitCode: number, stdout: string, stderr: string}>}
 */
async function runPowerShell(script, timeoutMs = 30000) {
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
// INTEGRITY LEVEL DETECTION
// ============================================================================

/**
 * C# code for integrity level detection via Win32 APIs.
 * This is compiled inline by PowerShell's Add-Type.
 */
const INTEGRITY_CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Security.Principal;

public static class IntegrityChecker {
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
    
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, int TokenInformationLength, out int ReturnLength);
    
    [DllImport("advapi32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern bool ConvertSidToStringSid(IntPtr pSid, out IntPtr pStringSid);
    
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr hMem);
    
    const uint TOKEN_QUERY = 0x0008;
    const int TokenIntegrityLevel = 25;
    
    // Integrity level RIDs
    const int UNTRUSTED_RID = 0x0000;
    const int LOW_RID = 0x1000;
    const int MEDIUM_RID = 0x2000;
    const int HIGH_RID = 0x3000;
    const int SYSTEM_RID = 0x4000;
    
    public static string GetIntegrityLevel(int pid) {
        try {
            Process proc = Process.GetProcessById(pid);
            IntPtr hToken;
            
            if (!OpenProcessToken(proc.Handle, TOKEN_QUERY, out hToken)) {
                return "ERROR:OpenProcessToken failed";
            }
            
            try {
                int length = 0;
                GetTokenInformation(hToken, TokenIntegrityLevel, IntPtr.Zero, 0, out length);
                
                if (length == 0) {
                    return "ERROR:GetTokenInformation length=0";
                }
                
                IntPtr pTil = Marshal.AllocHGlobal(length);
                try {
                    if (!GetTokenInformation(hToken, TokenIntegrityLevel, pTil, length, out length)) {
                        return "ERROR:GetTokenInformation failed";
                    }
                    
                    // TOKEN_MANDATORY_LABEL structure: first field is SID_AND_ATTRIBUTES
                    IntPtr pSid = Marshal.ReadIntPtr(pTil);
                    
                    // Get SID string
                    IntPtr pStringSid;
                    string sidString = "";
                    if (ConvertSidToStringSid(pSid, out pStringSid)) {
                        sidString = Marshal.PtrToStringAuto(pStringSid);
                        LocalFree(pStringSid);
                    }
                    
                    // Get last subauthority (RID) from SID
                    // SID structure: Revision(1) + SubAuthCount(1) + IdentAuth(6) + SubAuth[]
                    byte subAuthCount = Marshal.ReadByte(pSid, 1);
                    int rid = Marshal.ReadInt32(pSid, 8 + (subAuthCount - 1) * 4);
                    
                    string level;
                    if (rid >= SYSTEM_RID) level = "System";
                    else if (rid >= HIGH_RID) level = "High";
                    else if (rid >= MEDIUM_RID) level = "Medium";
                    else if (rid >= LOW_RID) level = "Low";
                    else level = "Untrusted";
                    
                    return level + "|" + rid + "|" + sidString;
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
 * Get integrity levels for this process and Riot UX.
 * @param {Object} [opts]
 * @param {Logger} [opts.logger]
 * @returns {Promise<ProcessIntegrityResult>}
 */
export async function getIntegrityLevels(opts = {}) {
  const logger = opts.logger
  
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @'
${INTEGRITY_CSHARP}
'@

# Get self integrity
$selfPid = $PID
$selfResult = [IntegrityChecker]::GetIntegrityLevel($selfPid)
Write-Output ("SELF:" + $selfPid + ":" + $selfResult)

# Find Riot UX process
$riotProc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -ne $riotProc) {
  $riotResult = [IntegrityChecker]::GetIntegrityLevel($riotProc.Id)
  Write-Output ("RIOT:" + $riotProc.Id + ":" + $riotResult)
} else {
  Write-Output "RIOT:0:NOT_RUNNING"
}

Write-Output "OK"
`

  const res = await runPowerShell(script, 15000)
  
  if (!res.ok) {
    logger?.error('Integrity check failed', { exitCode: res.exitCode, stderr: res.stderr })
    return {
      ok: false,
      self: { level: 'Unknown', rid: 0, sidString: '' },
      riot: null,
      mismatch: false,
      canInject: false,
      error: res.stderr || 'PowerShell execution failed'
    }
  }
  
  // Parse results
  const lines = res.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  
  /** @param {string} result */
  const parseIntegrity = (result) => {
    if (result.startsWith('ERROR:')) {
      return { level: 'Unknown', rid: 0, sidString: '', error: result.substring(6) }
    }
    if (result === 'NOT_RUNNING') {
      return null
    }
    const parts = result.split('|')
    return {
      level: parts[0] || 'Unknown',
      rid: parseInt(parts[1], 10) || 0,
      sidString: parts[2] || ''
    }
  }
  
  let selfInfo = { level: 'Unknown', rid: 0, sidString: '' }
  let riotInfo = null
  
  for (const line of lines) {
    if (line.startsWith('SELF:')) {
      const parts = line.split(':')
      selfInfo = parseIntegrity(parts.slice(2).join(':'))
    } else if (line.startsWith('RIOT:')) {
      const parts = line.split(':')
      riotInfo = parseIntegrity(parts.slice(2).join(':'))
    }
  }
  
  // Determine if there's a mismatch
  const selfRid = selfInfo?.rid ?? 0
  const riotRid = riotInfo?.rid ?? 0
  
  // If we got "Access denied" for Riot, it might be running at higher IL
  // But we can't know for sure without elevation - assume we can try
  const riotAccessDenied = riotInfo?.error?.includes('Access') || riotInfo?.error?.includes('denied')
  
  // Mismatch only if we know Riot's RID and it's higher than ours
  const mismatch = riotInfo !== null && !riotAccessDenied && riotRid > selfRid
  
  // Can inject if:
  // - No mismatch detected
  // - Or we're at High IL or above
  // - Or we couldn't read Riot's IL (try anyway)
  const canInject = !mismatch || (selfRid >= 0x3000) || riotAccessDenied
  
  const result = {
    ok: true,
    self: selfInfo,
    riot: riotInfo,
    mismatch,
    canInject,
    error: null
  }
  
  // Log results
  console.log(`[INTEGRITY] Self: ${selfInfo.level} (RID: 0x${selfInfo.rid.toString(16)})`)
  if (riotInfo) {
    console.log(`[INTEGRITY] Riot: ${riotInfo.level} (RID: 0x${riotInfo.rid.toString(16)})`)
  } else {
    console.log(`[INTEGRITY] Riot: not running`)
  }
  
  if (mismatch) {
    console.warn(`[INTEGRITY] WARNING: Integrity mismatch! Riot is ${riotInfo.level}, we are ${selfInfo.level}`)
    console.warn(`[INTEGRITY] Input injection may fail without elevation.`)
  } else {
    console.log(`[INTEGRITY] OK: Can inject input (no mismatch or we are elevated)`)
  }
  
  logger?.info('Integrity check complete', result)
  
  return result
}

// ============================================================================
// FOREGROUND WINDOW MANAGEMENT
// ============================================================================

/**
 * C# code for foreground window management.
 */
const FOREGROUND_CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;

public static class ForegroundManager {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    
    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);
    
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    
    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    
    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();
    
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    
    [DllImport("user32.dll")]
    public static extern bool AllowSetForegroundWindow(int dwProcessId);
    
    const int SW_RESTORE = 9;
    const int SW_SHOW = 5;
    const byte VK_MENU = 0x12; // Alt key
    
    public static string GetForegroundInfo() {
        IntPtr hWnd = GetForegroundWindow();
        uint pid = 0;
        GetWindowThreadProcessId(hWnd, out pid);
        
        StringBuilder title = new StringBuilder(256);
        GetWindowText(hWnd, title, 256);
        
        return pid + "|" + title.ToString();
    }
    
    public static bool ForceForeground(int targetPid) {
        try {
            Process proc = Process.GetProcessById(targetPid);
            IntPtr hWnd = proc.MainWindowHandle;
            
            if (hWnd == IntPtr.Zero) return false;
            
            // Get current foreground info
            uint dummy;
            IntPtr fgWnd = GetForegroundWindow();
            uint fgThread = GetWindowThreadProcessId(fgWnd, out dummy);
            uint appThread = GetWindowThreadProcessId(hWnd, out dummy);
            uint myThread = GetCurrentThreadId();
            
            // Try multiple strategies
            
            // 1. Allow the target to set foreground
            AllowSetForegroundWindow(targetPid);
            
            // 2. Attach thread input
            if (fgThread != appThread) {
                AttachThreadInput(myThread, fgThread, true);
                AttachThreadInput(myThread, appThread, true);
            }
            
            // 3. Show and restore
            ShowWindow(hWnd, SW_RESTORE);
            ShowWindow(hWnd, SW_SHOW);
            
            // 4. Bring to top
            BringWindowToTop(hWnd);
            
            // 5. Alt key trick (releases foreground lock)
            keybd_event(VK_MENU, 0, 0, UIntPtr.Zero);
            keybd_event(VK_MENU, 0, 2, UIntPtr.Zero);
            
            // 6. Set foreground
            SetForegroundWindow(hWnd);
            
            // Detach
            if (fgThread != appThread) {
                AttachThreadInput(myThread, appThread, false);
                AttachThreadInput(myThread, fgThread, false);
            }
            
            // Verify
            IntPtr newFg = GetForegroundWindow();
            uint newPid = 0;
            GetWindowThreadProcessId(newFg, out newPid);
            
            return newPid == targetPid;
        }
        catch {
            return false;
        }
    }
}
`

/**
 * Get current foreground window info and Riot PID.
 * Used for verification and debugging.
 * 
 * @param {Object} [opts]
 * @param {Logger} [opts.logger]
 * @returns {Promise<{foregroundPid: number, foregroundTitle: string, riotPid: number | null}>}
 */
export async function getForegroundInfo(opts = {}) {
  const logger = opts.logger
  
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @'
${FOREGROUND_CSHARP}
'@

# Get current foreground
$fgInfo = [ForegroundManager]::GetForegroundInfo()
$parts = $fgInfo.Split('|', 2)
$fgPid = [int]$parts[0]
$fgTitle = $parts[1]

# Find Riot process
$riotProc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -ne $riotProc) {
  Write-Output ("FG:" + $fgPid + ":" + $fgTitle)
  Write-Output ("RIOT:" + $riotProc.Id)
} else {
  Write-Output ("FG:" + $fgPid + ":" + $fgTitle)
  Write-Output "RIOT:0"
}
`

  const res = await runPowerShell(script, 5000)
  
  const lines = res.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  
  let foregroundPid = 0
  let foregroundTitle = ''
  let riotPid = null
  
  for (const line of lines) {
    if (line.startsWith('FG:')) {
      const parts = line.split(':')
      foregroundPid = parseInt(parts[1], 10) || 0
      foregroundTitle = parts.slice(2).join(':')
    } else if (line.startsWith('RIOT:')) {
      const pid = parseInt(line.substring(5), 10)
      riotPid = pid > 0 ? pid : null
    }
  }
  
  logger?.debug('getForegroundInfo', { foregroundPid, foregroundTitle, riotPid })
  
  return { foregroundPid, foregroundTitle, riotPid }
}

/**
 * Ensure Riot window is in foreground.
 * Polls until foreground matches Riot or timeout.
 * 
 * @param {Object} [opts]
 * @param {number} [opts.timeoutMs=5000]
 * @param {number} [opts.pollIntervalMs=100]
 * @param {Logger} [opts.logger]
 * @returns {Promise<ForegroundResult>}
 */
export async function ensureRiotForeground(opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 5000
  const pollIntervalMs = opts.pollIntervalMs ?? 100
  const logger = opts.logger
  
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @'
${FOREGROUND_CSHARP}
'@

# Find Riot process
$riotProc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

if ($null -eq $riotProc) {
  Write-Output "ERROR:NO_RIOT_WINDOW"
  exit 1
}

$riotPid = $riotProc.Id
$timeout = ${timeoutMs}
$pollInterval = ${pollIntervalMs}
$startTime = [DateTime]::UtcNow

$attempts = 0
while (([DateTime]::UtcNow - $startTime).TotalMilliseconds -lt $timeout) {
  $attempts++
  
  # Check current foreground
  $fgInfo = [ForegroundManager]::GetForegroundInfo()
  $parts = $fgInfo.Split('|', 2)
  $fgPid = [int]$parts[0]
  $fgTitle = $parts[1]
  
  if ($fgPid -eq $riotPid) {
    Write-Output ("FOREGROUND:" + $riotPid + ":" + $fgPid + ":" + $fgTitle)
    Write-Output "OK"
    exit 0
  }
  
  # Try to force foreground
  $result = [ForegroundManager]::ForceForeground($riotPid)
  
  if ($result) {
    # Verify immediately
    $fgInfo2 = [ForegroundManager]::GetForegroundInfo()
    $parts2 = $fgInfo2.Split('|', 2)
    $fgPid2 = [int]$parts2[0]
    $fgTitle2 = $parts2[1]
    
    if ($fgPid2 -eq $riotPid) {
      Write-Output ("FOREGROUND:" + $riotPid + ":" + $fgPid2 + ":" + $fgTitle2)
      Write-Output "OK"
      exit 0
    }
  }
  
  Start-Sleep -Milliseconds $pollInterval
}

# Timeout - get final state
$fgInfo = [ForegroundManager]::GetForegroundInfo()
$parts = $fgInfo.Split('|', 2)
Write-Output ("TIMEOUT:" + $riotPid + ":" + $parts[0] + ":" + $parts[1])
exit 2
`

  const res = await runPowerShell(script, timeoutMs + 5000)
  
  if (res.stdout.includes('ERROR:NO_RIOT_WINDOW')) {
    return {
      ok: false,
      isForeground: false,
      riotPid: 0,
      foregroundPid: 0,
      foregroundTitle: '',
      error: 'No Riot window found'
    }
  }
  
  // Parse result
  const lines = res.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  
  for (const line of lines) {
    if (line.startsWith('FOREGROUND:') || line.startsWith('TIMEOUT:')) {
      const parts = line.split(':')
      const isTimeout = line.startsWith('TIMEOUT:')
      const riotPid = parseInt(parts[1], 10)
      const foregroundPid = parseInt(parts[2], 10)
      const foregroundTitle = parts.slice(3).join(':')
      
      const result = {
        ok: !isTimeout,
        isForeground: foregroundPid === riotPid,
        riotPid,
        foregroundPid,
        foregroundTitle,
        error: isTimeout ? 'Timeout waiting for foreground' : null
      }
      
      if (result.isForeground) {
        console.log(`[FOREGROUND] Riot window is foreground (PID: ${riotPid})`)
      } else {
        console.warn(`[FOREGROUND] Failed: foreground is PID ${foregroundPid} ("${foregroundTitle}"), not Riot ${riotPid}`)
      }
      
      logger?.info('Foreground check', result)
      return result
    }
  }
  
  return {
    ok: false,
    isForeground: false,
    riotPid: 0,
    foregroundPid: 0,
    foregroundTitle: '',
    error: res.stderr || 'Unknown error'
  }
}

// ============================================================================
// SENDINPUT API
// ============================================================================

/**
 * C# code for SendInput-based keyboard simulation.
 * This is more reliable than SendKeys and works at lower integrity levels.
 */
const SENDINPUT_CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class KeyboardInput {
    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }
    
    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }
    
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx, dy;
        public uint mouseData, dwFlags, time;
        public IntPtr dwExtraInfo;
    }
    
    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }
    
    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL, wParamH;
    }
    
    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    
    [DllImport("user32.dll")]
    public static extern short VkKeyScan(char ch);
    
    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);
    
    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_SCANCODE = 0x0008;
    const uint KEYEVENTF_UNICODE = 0x0004;
    
    // Virtual key codes
    const ushort VK_SHIFT = 0x10;
    const ushort VK_CONTROL = 0x11;
    const ushort VK_TAB = 0x09;
    const ushort VK_RETURN = 0x0D;
    const ushort VK_BACK = 0x08;
    const ushort VK_DELETE = 0x2E;
    
    static int inputSize = Marshal.SizeOf(typeof(INPUT));
    
    static void KeyDown(ushort vk) {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wVk = vk;
        inputs[0].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inputs[0].U.ki.dwFlags = 0;
        SendInput(1, inputs, inputSize);
    }
    
    static void KeyUp(ushort vk) {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wVk = vk;
        inputs[0].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inputs[0].U.ki.dwFlags = KEYEVENTF_KEYUP;
        SendInput(1, inputs, inputSize);
    }
    
    static void TypeChar(char c) {
        // Use Unicode input for most characters
        INPUT[] inputs = new INPUT[2];
        
        // Key down
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wVk = 0;
        inputs[0].U.ki.wScan = (ushort)c;
        inputs[0].U.ki.dwFlags = KEYEVENTF_UNICODE;
        
        // Key up
        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].U.ki.wVk = 0;
        inputs[1].U.ki.wScan = (ushort)c;
        inputs[1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        
        SendInput(2, inputs, inputSize);
    }
    
    public static int TypeString(string text, int delayMs) {
        int count = 0;
        foreach (char c in text) {
            TypeChar(c);
            count++;
            if (delayMs > 0) Thread.Sleep(delayMs);
        }
        return count;
    }
    
    public static void PressTab() {
        KeyDown(VK_TAB);
        Thread.Sleep(10);
        KeyUp(VK_TAB);
    }
    
    public static void PressEnter() {
        KeyDown(VK_RETURN);
        Thread.Sleep(10);
        KeyUp(VK_RETURN);
    }
    
    public static void PressBackspace(int count) {
        for (int i = 0; i < count; i++) {
            KeyDown(VK_BACK);
            Thread.Sleep(5);
            KeyUp(VK_BACK);
            Thread.Sleep(5);
        }
    }
    
    public static void SelectAll() {
        // Ctrl+A
        KeyDown(VK_CONTROL);
        Thread.Sleep(10);
        KeyDown(0x41); // A
        Thread.Sleep(10);
        KeyUp(0x41);
        KeyUp(VK_CONTROL);
    }
    
    public static void Delete() {
        KeyDown(VK_DELETE);
        Thread.Sleep(10);
        KeyUp(VK_DELETE);
    }
    
    public static void ClearField() {
        SelectAll();
        Thread.Sleep(20);
        Delete();
        Thread.Sleep(20);
        // Extra backspaces for safety
        PressBackspace(5);
    }
}
`

/**
 * Send credentials using SendInput API.
 * 
 * @param {Object} opts
 * @param {string} opts.username
 * @param {string} opts.password
 * @param {number} [opts.charDelayMs=0] - Delay between characters (0 = fast)
 * @param {number} [opts.fieldDelayMs=50] - Delay between fields
 * @param {Logger} [opts.logger]
 * @returns {Promise<SendInputResult>}
 */
export async function sendCredentialsNative(opts) {
  const { username, password } = opts
  const charDelayMs = opts.charDelayMs ?? 0
  const fieldDelayMs = opts.fieldDelayMs ?? 50
  const logger = opts.logger
  
  if (!username || !password) {
    return { ok: false, keysSent: 0, error: 'Username and password required' }
  }
  
  // Escape special characters for PowerShell string
  const escapeForPS = (s) => s.replace(/'/g, "''").replace(/`/g, '``')
  const safeUser = escapeForPS(username)
  const safePass = escapeForPS(password)
  
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @'
${SENDINPUT_CSHARP}
'@

$username = '${safeUser}'
$password = '${safePass}'
$charDelay = ${charDelayMs}
$fieldDelay = ${fieldDelayMs}

$startTime = [DateTime]::UtcNow
$keysSent = 0

try {
  # Clear username field
  Write-Output "STEP:CLEAR_USERNAME"
  [KeyboardInput]::ClearField()
  Start-Sleep -Milliseconds $fieldDelay
  
  # Type username
  Write-Output "STEP:TYPE_USERNAME"
  $keysSent += [KeyboardInput]::TypeString($username, $charDelay)
  Start-Sleep -Milliseconds $fieldDelay
  
  # Tab to password
  Write-Output "STEP:TAB"
  [KeyboardInput]::PressTab()
  $keysSent++
  Start-Sleep -Milliseconds $fieldDelay
  
  # Clear password field
  Write-Output "STEP:CLEAR_PASSWORD"
  [KeyboardInput]::ClearField()
  Start-Sleep -Milliseconds $fieldDelay
  
  # Type password
  Write-Output "STEP:TYPE_PASSWORD"
  $keysSent += [KeyboardInput]::TypeString($password, $charDelay)
  Start-Sleep -Milliseconds $fieldDelay
  
  # Press Enter
  Write-Output "STEP:ENTER"
  [KeyboardInput]::PressEnter()
  $keysSent++
  
  $elapsed = ([DateTime]::UtcNow - $startTime).TotalMilliseconds
  Write-Output "KEYS_SENT:$keysSent"
  Write-Output "ELAPSED_MS:$([Math]::Round($elapsed))"
  Write-Output "OK"
}
catch {
  Write-Output "ERROR:$($_.Exception.Message)"
  exit 1
}
`

  console.log(`[SENDINPUT] Starting credential injection...`)
  const startTime = Date.now()
  
  const res = await runPowerShell(script, 30000)
  
  const elapsed = Date.now() - startTime
  
  // Parse result
  const lines = res.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  let keysSent = 0
  let lastStep = ''
  
  for (const line of lines) {
    if (line.startsWith('STEP:')) {
      lastStep = line.substring(5)
      console.log(`[SENDINPUT] ${lastStep}`)
    } else if (line.startsWith('KEYS_SENT:')) {
      keysSent = parseInt(line.substring(10), 10)
    } else if (line.startsWith('ERROR:')) {
      const error = line.substring(6)
      console.error(`[SENDINPUT] Error: ${error}`)
      logger?.error('SendInput failed', { error, lastStep })
      return { ok: false, keysSent, error }
    }
  }
  
  const ok = res.ok && lines.includes('OK')
  
  if (ok) {
    console.log(`[SENDINPUT] Success: ${keysSent} keys sent in ${elapsed}ms`)
  } else {
    console.error(`[SENDINPUT] Failed: exitCode=${res.exitCode}`)
  }
  
  logger?.info('SendInput complete', { ok, keysSent, elapsed })
  
  return {
    ok,
    keysSent,
    error: ok ? null : (res.stderr || 'Unknown error')
  }
}

// ============================================================================
// WINDOW READINESS CHECK
// ============================================================================

/**
 * Check if Riot window is ready to receive input.
 * Uses WM_GETTEXT to verify window responds.
 * 
 * @param {Object} [opts]
 * @param {number} [opts.timeoutMs=5000]
 * @param {number} [opts.pollIntervalMs=200]
 * @param {Logger} [opts.logger]
 * @returns {Promise<{ok: boolean, ready: boolean, windowTitle: string, error: string | null}>}
 */
export async function waitForWindowReady(opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 5000
  const pollIntervalMs = opts.pollIntervalMs ?? 200
  const logger = opts.logger
  
  const script = `
$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WindowChecker {
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam);
    
    const uint WM_GETTEXT = 0x000D;
    const uint WM_GETTEXTLENGTH = 0x000E;
    
    public static string GetWindowTextViaMessage(IntPtr hWnd) {
        int length = (int)SendMessage(hWnd, WM_GETTEXTLENGTH, IntPtr.Zero, null);
        if (length == 0) return "";
        
        StringBuilder sb = new StringBuilder(length + 1);
        SendMessage(hWnd, WM_GETTEXT, (IntPtr)(length + 1), sb);
        return sb.ToString();
    }
}
"@

$timeout = ${timeoutMs}
$pollInterval = ${pollIntervalMs}
$startTime = [DateTime]::UtcNow

while (([DateTime]::UtcNow - $startTime).TotalMilliseconds -lt $timeout) {
  $proc = Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
  
  if ($null -ne $proc) {
    $hWnd = $proc.MainWindowHandle
    
    # Try to get text via WM_GETTEXT
    $title = [WindowChecker]::GetWindowTextViaMessage($hWnd)
    
    if ($title.Length -gt 0) {
      Write-Output "READY:$title"
      Write-Output "OK"
      exit 0
    }
  }
  
  Start-Sleep -Milliseconds $pollInterval
}

Write-Output "TIMEOUT"
exit 1
`

  const res = await runPowerShell(script, timeoutMs + 5000)
  
  for (const line of res.stdout.split('\n').map(l => l.trim())) {
    if (line.startsWith('READY:')) {
      const title = line.substring(6)
      console.log(`[WINDOW_READY] Window ready: "${title}"`)
      logger?.info('Window ready', { title })
      return { ok: true, ready: true, windowTitle: title, error: null }
    }
  }
  
  console.warn(`[WINDOW_READY] Timeout waiting for window`)
  logger?.warn('Window ready timeout')
  return { ok: false, ready: false, windowTitle: '', error: 'Timeout' }
}

// ============================================================================
// AUTO-ELEVATION
// ============================================================================

/**
 * Check if we need elevation and can request it.
 * 
 * @returns {Promise<{needsElevation: boolean, canElevate: boolean}>}
 */
export async function checkElevationNeeded() {
  const integrity = await getIntegrityLevels()
  
  if (!integrity.ok) {
    return { needsElevation: false, canElevate: false }
  }
  
  if (integrity.canInject) {
    return { needsElevation: false, canElevate: true }
  }
  
  // We need elevation - check if we can request it
  // This is true if we're in a GUI context (not a service)
  return { needsElevation: true, canElevate: true }
}

/**
 * Request elevation by relaunching the app with admin rights.
 * Uses ShellExecute with "runas" verb.
 * 
 * @param {string} execPath - Path to executable to relaunch
 * @param {string[]} [args] - Arguments to pass
 * @returns {Promise<{ok: boolean, error: string | null}>}
 */
export async function requestElevation(execPath, args = []) {
  const argsStr = args.map(a => `"${a}"`).join(' ')
  
  const script = `
$ErrorActionPreference = 'Stop'

try {
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = '${execPath.replace(/'/g, "''")}'
  $startInfo.Arguments = '${argsStr.replace(/'/g, "''")}'
  $startInfo.Verb = 'runas'
  $startInfo.UseShellExecute = $true
  
  [System.Diagnostics.Process]::Start($startInfo) | Out-Null
  Write-Output "ELEVATED"
  Write-Output "OK"
}
catch {
  if ($_.Exception.Message -like '*canceled*' -or $_.Exception.Message -like '*cancelled*') {
    Write-Output "CANCELLED"
  } else {
    Write-Output "ERROR:$($_.Exception.Message)"
  }
  exit 1
}
`

  const res = await runPowerShell(script, 60000) // Long timeout for UAC prompt
  
  if (res.stdout.includes('ELEVATED')) {
    console.log('[ELEVATION] Successfully launched elevated process')
    return { ok: true, error: null }
  }
  
  if (res.stdout.includes('CANCELLED')) {
    console.log('[ELEVATION] User cancelled UAC prompt')
    return { ok: false, error: 'User cancelled elevation request' }
  }
  
  const errorMatch = res.stdout.match(/ERROR:(.+)/)
  const error = errorMatch ? errorMatch[1] : (res.stderr || 'Unknown error')
  console.error(`[ELEVATION] Failed: ${error}`)
  return { ok: false, error }
}

// ============================================================================
// COMBINED INJECTION FLOW
// ============================================================================

/**
 * Complete input injection flow with all checks and fallbacks.
 * 
 * Flow:
 * 1. Check integrity levels (for logging, does NOT block on mismatch)
 * 2. Ensure window is foreground
 * 3. Wait for window to be ready
 * 4. Send credentials via SendInput
 * 5. If injection fails AND mismatch was detected, report needsElevation
 * 
 * NOTE: No forced elevation - we attempt injection even with mismatch.
 * Elevation is only requested if injection actually fails.
 * 
 * @param {Object} opts
 * @param {string} opts.username
 * @param {string} opts.password
 * @param {Logger} [opts.logger]
 * @returns {Promise<{ok: boolean, needsElevation: boolean, keysSent: number, error: string | null}>}
 */
export async function injectCredentials(opts) {
  const { username, password, logger } = opts
  
  console.log(`\n[INJECT] ========== CREDENTIAL INJECTION ==========`)
  
  // Step 1: Check integrity levels (for diagnostics only - do NOT block)
  console.log(`[INJECT] Step 1: Checking integrity levels...`)
  const integrity = await getIntegrityLevels({ logger })
  
  // Log integrity but don't fail - attempt injection anyway
  if (!integrity.ok) {
    console.warn(`[INJECT] Could not determine integrity levels: ${integrity.error}`)
    console.log(`[INJECT] Proceeding with injection anyway...`)
  } else if (integrity.mismatch) {
    console.warn(`[INJECT] Integrity mismatch detected - will attempt injection anyway`)
    console.warn(`[INJECT] Self: ${integrity.self.level} (0x${integrity.self.rid.toString(16)})`)
    console.warn(`[INJECT] Riot: ${integrity.riot?.level || 'unknown'} (0x${(integrity.riot?.rid || 0).toString(16)})`)
  }
  
  // Step 2: Ensure foreground
  console.log(`[INJECT] Step 2: Ensuring Riot is foreground...`)
  const foreground = await ensureRiotForeground({ logger, timeoutMs: 5000 })
  
  if (!foreground.ok || !foreground.isForeground) {
    // Foreground failure might be due to IL mismatch
    const needsElevation = integrity.ok && integrity.mismatch && !integrity.canInject
    return { 
      ok: false, 
      needsElevation, 
      keysSent: 0, 
      error: foreground.error || 'Failed to bring Riot to foreground' 
    }
  }
  
  // Step 3: Wait for window ready
  console.log(`[INJECT] Step 3: Waiting for window ready...`)
  const ready = await waitForWindowReady({ logger, timeoutMs: 3000 })
  
  if (!ready.ok || !ready.ready) {
    return { ok: false, needsElevation: false, keysSent: 0, error: ready.error || 'Window not ready' }
  }
  
  // Step 4: Send credentials
  console.log(`[INJECT] Step 4: Sending credentials via SendInput...`)
  const result = await sendCredentialsNative({ username, password, logger })
  
  console.log(`[INJECT] ========== INJECTION ${result.ok ? 'SUCCESS' : 'FAILED'} ==========\n`)
  
  // If injection failed AND we detected mismatch, report needsElevation
  const needsElevation = !result.ok && integrity.ok && integrity.mismatch && !integrity.canInject
  
  if (needsElevation) {
    console.warn(`[INJECT] Injection failed with IL mismatch - elevation required`)
  }
  
  return {
    ok: result.ok,
    needsElevation,
    keysSent: result.keysSent,
    error: result.error
  }
}
