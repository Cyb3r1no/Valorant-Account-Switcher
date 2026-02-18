# UI Regression Analysis

**Generated:** 2026-02-18  
**Subject:** Riot Client UI changes affecting login automation

---

## Executive Summary

This document analyzes UI changes in the Riot Client that have caused login automation breakage, and provides mitigation strategies implemented in the updated automation code.

---

## 1. Identified UI Issues

### 1.1 Icon Size Changes

**Symptom:** Window detection may fail if relying on visual characteristics.

**Impact:** Low - Current code uses process name detection, not visual matching.

**Mitigation:** 
- Use `Get-Process -Name "Riot Client","RiotClientUx"` for detection
- Match by `MainWindowHandle` presence, not window class or icon

### 1.2 Edit Account Dialog

**Symptom:** The "Edit Account" or "Account Settings" dialog may appear over the login screen, stealing focus.

**Impact:** Medium - Can interfere with credential typing.

**Observed Behavior:**
```
┌─────────────────────────────────┐
│  Riot Client Main Window        │
│  ┌───────────────────────────┐  │
│  │  Edit Account Dialog      │  │  <-- Steals focus
│  │  (modal overlay)          │  │
│  └───────────────────────────┘  │
│  [Username: _______________ ]   │
│  [Password: _______________ ]   │
└─────────────────────────────────┘
```

**Mitigation:**
- Multiple focus attempts with different strategies
- Alt-key simulation to allow focus stealing
- AttachThreadInput for stubborn windows
- Retry logic: up to 5 attempts per focus operation

### 1.3 Password Visibility Toggle

**Symptom:** The password field may have a "show password" button that changes control structure.

**Impact:** High (for UIAutomation) / None (for SendKeys)

**Old Approach Problem:**
```javascript
// UIAutomation finds Edit controls by type
$edits = Get-LoginEdits $root  // May return wrong controls
$passwordField = $edits.Item(1) // Index may be wrong if toggle is present
```

**New Approach Solution:**
```javascript
// SendKeys doesn't care about control structure
[System.Windows.Forms.SendKeys]::SendWait($password)
```

### 1.4 Layout Shifts

**Symptom:** Login form layout changes between Riot Client versions.

**Impact:** High (for UIAutomation) / None (for SendKeys)

**Examples of Layout Changes:**
- Additional promotional banners above login
- "Remember me" checkbox position changes
- Social login buttons (Google, Facebook, Apple)
- Region selector dropdown

**Mitigation:**
- SendKeys approach bypasses all layout concerns
- TAB navigation works regardless of visual layout
- No dependency on control tree structure

### 1.5 Focus Stealing by Electron Window

**Symptom:** The ValoSwitcher Electron window may steal focus during automation.

**Impact:** High - SendKeys sends to wrong window.

**Technical Analysis:**
```
Timeline:
0ms    - User clicks "Switch Account"
100ms  - Electron receives click, shows loading UI
500ms  - PowerShell starts, tries to focus Riot
800ms  - Electron may re-render, stealing focus
1000ms - SendKeys goes to Electron instead of Riot
```

**Mitigation Implemented:**
1. Multiple focus strategies in PowerShell:
   - `SetForegroundWindow`
   - `BringWindowToTop`
   - `AppActivate`
   - `AttachThreadInput` trick
   - Alt-key simulation

2. Focus verification before typing:
   ```powershell
   $fgWnd = [User32]::GetForegroundWindow()
   $fgPid = [uint32]0
   [User32]::GetWindowThreadProcessId($fgWnd, [ref]$fgPid)
   if ($fgPid -eq $proc.Id) { # Focus confirmed }
   ```

---

## 2. Debug Logging Events

The automation now emits the following debug events for troubleshooting:

| Event | Description | When Emitted |
|-------|-------------|--------------|
| `WINDOW_FOUND` | Riot Client process detected with valid window handle | After successful window search |
| `INPUT_READY` | Window is focused and ready for keyboard input | Before typing begins |
| `LOGIN_SCREEN_VISIBLE` | Login screen dimensions verified | After window rect check |
| `UI_FOCUS_CHANGED` | Focus was lost/regained during automation | When focus recovery triggered |
| `USERNAME_TYPED` | Username successfully sent via SendKeys | After username entry |
| `PASSWORD_TYPED` | Password successfully sent via SendKeys | After password entry |
| `LOGIN_SENT` | Enter key pressed to submit login | After form submission |
| `AUTOFILL_OK` | Complete automation sequence successful | At end of script |

### Event Flow Diagram

```
┌─────────────────────────────────────────────────────────────────┐
│                    AUTOMATION EVENT FLOW                         │
└─────────────────────────────────────────────────────────────────┘

Search for window ─────────┬─── NO_WINDOW (exit 2)
                           │
                           ▼
               WINDOW_FOUND ──────────────────────┐
                           │                      │
                           ▼                      │
               Focus window (5 retries)           │
                           │                      │
                           ├─── FOCUS_FAILED      │
                           │    UI_FOCUS_CHANGED  │
                           │                      │
                           ▼                      │
               Verify window rect                 │
                           │                      │
                           ├─── NO_WINDOW_RECT    │
                           │    (exit 3)          │
                           │                      │
                           ▼                      │
               LOGIN_SCREEN_VISIBLE               │
               INPUT_READY                        │
                           │                      │
                           ▼                      │
               Clear existing input               │
               (Ctrl+A, Delete)                   │
                           │                      │
                           ▼                      │
               Type username ─────────────────────┤
               USERNAME_TYPED                     │
                           │                      │
                           ▼                      │
               TAB to password field              │
                           │                      │
                           ▼                      │
               Type password ─────────────────────┤
               PASSWORD_TYPED                     │
                           │                      │
                           ▼                      │
               Press ENTER ───────────────────────┤
               LOGIN_SENT                         │
                           │                      │
                           ▼                      │
               AUTOFILL_OK                        │
               OK                                 │
                           │                      │
                           ▼                      │
                    [SUCCESS]                     │
                                                  │
                    [Process continues in Riot]   │
└─────────────────────────────────────────────────┘
```

---

## 3. Focus Management Strategies

### 3.1 Strategy Matrix

| Strategy | API | When Used | Reliability |
|----------|-----|-----------|-------------|
| ShowWindow | User32 | Always first | High |
| SetForegroundWindow | User32 | Always | Medium (may be blocked) |
| BringWindowToTop | User32 | Always | Medium |
| AppActivate | WScript.Shell | Fallback | Medium |
| AttachThreadInput | User32 | When others fail | High |
| Alt-key simulation | keybd_event | Last resort | High |

### 3.2 Focus Recovery Code

```powershell
function Force-WindowFocus {
  param([System.Diagnostics.Process]$proc, [int]$maxAttempts = 5)
  
  $hWnd = [IntPtr]$proc.MainWindowHandle
  
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    # Strategy 1: Standard approach
    [User32]::ShowWindow($hWnd, $SW_RESTORE)
    [User32]::ShowWindow($hWnd, $SW_SHOW)
    [User32]::BringWindowToTop($hWnd)
    [User32]::SetForegroundWindow($hWnd)
    
    # Strategy 2: Thread attachment
    $foreThread = [User32]::GetWindowThreadProcessId([User32]::GetForegroundWindow(), [IntPtr]::Zero)
    $appThread = [User32]::GetWindowThreadProcessId($hWnd, [IntPtr]::Zero)
    if ($foreThread -ne $appThread) {
      [User32]::AttachThreadInput($foreThread, $appThread, $true)
      [User32]::SetForegroundWindow($hWnd)
      [User32]::AttachThreadInput($foreThread, $appThread, $false)
    }
    
    # Strategy 3: COM automation
    $ws = New-Object -ComObject WScript.Shell
    $ws.AppActivate($proc.Id)
    
    # Strategy 4: Alt-key trick
    [User32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)  # Alt down
    [User32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)  # Alt up
    [User32]::SetForegroundWindow($hWnd)
    
    # Verify focus
    Start-Sleep -Milliseconds 200
    $fgWnd = [User32]::GetForegroundWindow()
    $fgPid = [uint32]0
    [User32]::GetWindowThreadProcessId($fgWnd, [ref]$fgPid)
    if ($fgPid -eq $proc.Id) { return $true }
  }
  return $false
}
```

---

## 4. Comparison: Old vs New Approach

### 4.1 Old Approach (UIAutomation)

```
Pros:
- Direct value injection (no keystrokes visible)
- Works regardless of focus

Cons:
- Breaks when control tree changes
- Requires exact control indexing
- ValuePattern may not be available
- Fragile to UI updates
```

### 4.2 New Approach (SendKeys)

```
Pros:
- Works with any UI layout
- No dependency on control tree
- Resilient to UI updates
- Simple to debug (keystrokes visible)

Cons:
- Requires window focus
- Keystrokes visible to user
- May fail if focus stolen
```

### 4.3 Decision

**The SendKeys approach is recommended** because:
1. Riot Client UI changes frequently
2. Control tree structure is unpredictable
3. Focus management is solvable with multiple strategies
4. Debugging is easier with visible keystrokes

---

## 5. Known Remaining Issues

### 5.1 Two-Factor Authentication

If 2FA is enabled, the automation will:
1. Successfully enter username/password
2. Submit the form
3. **User must complete 2FA manually**

The app shows a message: "Complete 2FA in Riot Client if required."

### 5.2 Captcha

If Riot shows a captcha:
1. Automation will fail silently
2. User must complete captcha manually
3. Consider adding captcha detection in future

### 5.3 Rate Limiting

If too many login attempts:
1. Riot may show "Too many attempts" error
2. Automation will submit but login will fail
3. No current detection for this case

---

## 6. Recommendations

### Immediate
1. **Use the new SendKeys-based automation** (implemented)
2. **Add debug logging** (implemented)
3. **Multiple focus strategies** (implemented)

### Future Enhancements
1. Minimize Electron window during automation
2. Add captcha detection
3. Add rate limit detection
4. Add 2FA state detection
5. Consider native Windows input simulation (SendInput API)
