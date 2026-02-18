# Login Automation Flow

**Last Updated:** 2026-02-18

---

## Overview

ValoSwitcher automates Riot Client login by:
1. Stopping any existing Riot processes
2. Starting the Riot Client fresh
3. Waiting for the login screen
4. Typing credentials using SendKeys
5. Submitting the login form

---

## Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                        LOGIN AUTOMATION FLOW                         │
└─────────────────────────────────────────────────────────────────────┘

User clicks "Switch Account" in ValoSwitcher UI
                │
                ▼
┌───────────────────────────────────────┐
│  Frontend: POST /api/switch           │
│  Body: { accountId: "uuid" }          │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  API Route: app/api/switch/route.ts   │
│  - Validates accountId                │
│  - Loads account from storage         │
│  - Calls switchAccount()              │
│  - Returns SSE stream                 │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  Switch Engine: lib/switch-engine.mjs │
│  - Orchestrates the switch process    │
│  - Emits progress events              │
└───────────────────────┬───────────────┘
                        │
        ┌───────────────┴───────────────┐
        │                               │
        ▼                               ▼
┌───────────────────┐         ┌─────────────────────┐
│  STEP 1: Stop     │         │  Riot Process       │
│  Riot Client      │         │  Controller         │
│                   │◄────────┤  (riot-process-     │
│  taskkill /F      │         │   control.mjs)      │
└─────────┬─────────┘         └─────────────────────┘
          │
          ▼
┌───────────────────────────────────────┐
│  STEP 2: Start Riot Client            │
│  - spawn RiotClientServices.exe       │
│  - Args: --launch-product=riot-client │
│          --launch-patchline=live      │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  STEP 3: Wait for Login Screen        │
│  - Poll for RiotClientUx process      │
│  - Check MainWindowHandle             │
│  - Verify window dimensions           │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  STEP 4: Focus Window                 │
│  - SetForegroundWindow                │
│  - BringWindowToTop                   │
│  - AppActivate (COM)                  │
│  - AttachThreadInput trick            │
│  - Alt-key simulation                 │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  STEP 5: Type Credentials (SendKeys)  │
│  - Ctrl+A, Delete (clear field)       │
│  - SendWait(username)                 │
│  - SendWait("{TAB}")                  │
│  - SendWait(password)                 │
│  - SendWait("{ENTER}")                │
└───────────────────────┬───────────────┘
                        │
                        ▼
┌───────────────────────────────────────┐
│  STEP 6: Complete                     │
│  - Update lastUsedAt timestamp        │
│  - Return success to frontend         │
│  - User completes 2FA if required     │
└───────────────────────────────────────┘
```

---

## How Account Switching Works

### 1. Account Storage

Accounts are stored in `accounts.txt` (JSON format):

```json
[
  {
    "id": "uuid-1234",
    "username": "user@example.com",
    "password": "encrypted-or-plain",
    "rankKey": "diamond_2",
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z",
    "lastUsedAt": "2024-01-15T10:30:00.000Z"
  }
]
```

Location resolution order:
1. `SWITCHER_ACCOUNTS_TXT` environment variable
2. Electron userData: `%APPDATA%/valo-switcher/data/accounts.txt`
3. Fallback: `./accounts.txt` in project root

### 2. Process Management

The `RiotProcessController` manages Riot processes:

```javascript
// Process names monitored
const RIOT_PROCESSES = [
  'RiotClientServices.exe',  // Background service
  'Riot Client.exe',         // Main window (new name)
  'RiotClientUx.exe',        // Main window (old name)
  'RiotClientUxRender.exe',  // Renderer process
  'RiotClientCrashHandler.exe'
]

// Stop all processes
await riot.stopRiotClient()
// Uses: taskkill /IM <name> /T /F

// Start and wait for UX
await riot.startRiotClient({
  waitForUx: true,
  readinessTimeoutMs: 45000
})
```

### 3. Credential Injection

The new SendKeys approach (ValoSwitcher style):

```powershell
# Load SendKeys support
Add-Type -AssemblyName System.Windows.Forms

# Focus window with multiple strategies
Force-WindowFocus -proc $proc -maxAttempts 5

# Clear existing content
[System.Windows.Forms.SendKeys]::SendWait("^a")
[System.Windows.Forms.SendKeys]::SendWait("{DELETE}")

# Type credentials
[System.Windows.Forms.SendKeys]::SendWait($username)
[System.Windows.Forms.SendKeys]::SendWait("{TAB}")
[System.Windows.Forms.SendKeys]::SendWait($password)
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
```

---

## Debug Events

The automation emits these events for troubleshooting:

| Event | Description |
|-------|-------------|
| `WINDOW_FOUND` | Riot Client window located |
| `INPUT_READY` | Window ready for input |
| `LOGIN_SCREEN_VISIBLE` | Login form confirmed visible |
| `USERNAME_TYPED` | Username sent successfully |
| `PASSWORD_TYPED` | Password sent successfully |
| `LOGIN_SENT` | Form submitted with Enter |
| `AUTOFILL_OK` | Automation completed |
| `UI_FOCUS_CHANGED` | Focus was recovered |
| `FOCUS_FAILED` | Could not get focus |

---

## Common Failure Points

### 1. Window Not Found

**Error:** `NO_WINDOW`

**Causes:**
- Riot Client not installed
- Process takes too long to start
- Antivirus blocking

**Solution:**
- Verify Riot Client installation
- Increase `readinessTimeoutMs`
- Check antivirus logs

### 2. Focus Issues

**Error:** `FOCUS_FAILED`

**Causes:**
- Electron window stealing focus
- Another app in foreground
- Windows focus protection

**Solution:**
- Automation uses multiple focus strategies
- Alt-key trick bypasses focus protection
- AttachThreadInput for stubborn windows

### 3. SendKeys to Wrong Window

**Symptoms:**
- Credentials typed in ValoSwitcher instead of Riot
- Partial credentials visible in wrong app

**Solution:**
- Focus verification before each SendKeys call
- Re-focus if window lost

### 4. 2FA Required

**Note:** Not an automation failure.

**Behavior:**
- Automation completes successfully
- User sees 2FA prompt in Riot Client
- User must complete 2FA manually

---

## API Reference

### POST /api/switch

Request:
```json
{
  "accountId": "uuid-string"
}
```

Response (SSE stream):
```
event: step
data: {"message":"Starting switch operation"}

event: step
data: {"message":"Stopping Riot...","meta":{"step":"stopping"}}

event: step
data: {"message":"Starting Riot...","meta":{"step":"starting"}}

event: step
data: {"message":"Waiting for login screen...","meta":{"step":"waiting"}}

event: step
data: {"message":"Autofilling credentials...","meta":{"step":"autofill"}}

event: result
data: {"ok":true,"operationId":"uuid","steps":[...],"debugEvents":[...]}
```

---

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SWITCHER_ACCOUNTS_TXT` | Path to accounts storage | `./accounts.txt` |
| `SWITCHER_LOG_DIR` | Directory for logs | `./logs` |
| `RIOT_CLIENT_PATH` | Custom Riot Client path | Auto-detected |

### Timeouts

| Setting | Default | Description |
|---------|---------|-------------|
| `readinessTimeoutMs` | 45000 | Max wait for Riot UI |
| `gracefulTimeoutMs` | 8000 | Graceful stop timeout |
| `totalTimeoutMs` | 20000 | Total stop timeout |
| `pollIntervalMs` | 400 | Process polling interval |
| `stableWindowSeconds` | 2 | Window stability check |
