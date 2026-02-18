# Debugging Guide

**Last Updated:** 2026-02-18

---

## Overview

This guide covers common issues with ValoSwitcher and how to diagnose them.

---

## Quick Diagnosis Checklist

1. **Check logs** - `%APPDATA%/valo-switcher/logs/switcher.log`
2. **Verify Riot installation** - `C:\Riot Games\Riot Client\RiotClientServices.exe`
3. **Check accounts.txt** - Ensure password is present
4. **Try manual login** - Verify Riot Client works manually

---

## Log Locations

### Development
```
./logs/switcher.log
```

### Production (Packaged)
```
%APPDATA%/valo-switcher/logs/switcher.log
```

### Log Format
```json
{"ts":"2024-01-15T10:30:00.000Z","level":"info","msg":"Switch requested","meta":{"accountId":"uuid"}}
{"ts":"2024-01-15T10:30:01.000Z","level":"info","msg":"Stopping Riot..."}
{"ts":"2024-01-15T10:30:02.000Z","level":"info","msg":"WINDOW_FOUND"}
```

---

## Common Issues

### 1. "No accounts found"

**Symptom:** Empty account grid in UI

**Check:**
```bash
# Verify accounts.txt exists and has content
type "%APPDATA%\valo-switcher\data\accounts.txt"
# or in development
type accounts.txt
```

**Solution:**
- Add an account via the UI
- Or manually create accounts.txt:
```json
[{"id":"test","username":"user@example.com","password":"pass","rankKey":null,"createdAt":"2024-01-01T00:00:00.000Z","updatedAt":"2024-01-01T00:00:00.000Z","lastUsedAt":null}]
```

---

### 2. "Switch failed: NO_WINDOW"

**Symptom:** Automation fails immediately

**Meaning:** Riot Client window not detected

**Check:**
```powershell
# See if Riot processes are running
Get-Process -Name "Riot Client","RiotClientUx" -ErrorAction SilentlyContinue
```

**Solutions:**
1. **Riot not starting:**
   - Verify installation path
   - Check antivirus logs
   - Try starting Riot manually

2. **Process starting but no window:**
   - Riot may be updating
   - Wait longer (increase timeout)
   - Check Task Manager for multiple instances

---

### 3. "Switch failed: FOCUS_FAILED"

**Symptom:** Window found but can't focus

**Meaning:** OS blocked focus change

**Check logs for:**
```
FOCUS_FAILED
UI_FOCUS_CHANGED
```

**Solutions:**
1. Close other fullscreen applications
2. Ensure ValoSwitcher window is visible
3. Try again (automation has retry logic)

---

### 4. Credentials typed in wrong window

**Symptom:** Password visible in ValoSwitcher or other app

**Cause:** Focus lost during typing

**Solutions:**
1. Don't interact with mouse/keyboard during switch
2. Close other applications
3. Check if antivirus is interrupting

---

### 5. "Switch failed: NO_LOGIN_FIELDS" (Legacy)

**Note:** This error is from the old UIAutomation approach.

**Symptom:** Automation couldn't find login controls

**Solution:** The new SendKeys approach doesn't have this issue.

---

### 6. Login works but no game launch

**Symptom:** Logged in to Riot Client but game doesn't start

**Note:** This is expected behavior. ValoSwitcher only handles login.

**Solution:** Click "Play" in Riot Client to launch game.

---

### 7. Two-Factor Authentication

**Symptom:** Login automation completes but stuck at 2FA

**Note:** This is expected behavior.

**Solution:**
1. Automation fills credentials and submits
2. You complete 2FA manually in Riot Client
3. This is the intended flow

---

## Debug Events Reference

Events logged during automation:

| Event | Status | Action |
|-------|--------|--------|
| `WINDOW_FOUND` | OK | Riot window detected |
| `INPUT_READY` | OK | Ready to type |
| `LOGIN_SCREEN_VISIBLE` | OK | Login form visible |
| `USERNAME_TYPED` | OK | Username sent |
| `PASSWORD_TYPED` | OK | Password sent |
| `LOGIN_SENT` | OK | Enter pressed |
| `AUTOFILL_OK` | OK | Complete success |
| `UI_FOCUS_CHANGED` | Warning | Focus was recovered |
| `FOCUS_FAILED` | Warning | Focus attempts failed |
| `NO_WINDOW` | Error | No Riot window found |
| `NO_WINDOW_RECT` | Error | Window has no size |

---

## Manual Testing

### Test Riot Process Control

```powershell
# In PowerShell
node -e "
const { createRiotProcessController, createLogger } = require('./lib/riot-process-control.mjs');
const riot = createRiotProcessController({ logger: createLogger({}) });

(async () => {
  console.log('Services running:', await riot.isRiotServicesRunning());
  console.log('UX running:', await riot.isRiotUxRunning());
})();
"
```

### Test Account Storage

```powershell
node -e "
const { loadAccountsTxt } = require('./lib/accounts-store.mjs');
loadAccountsTxt().then(accounts => {
  console.log('Accounts:', accounts.length);
  accounts.forEach(a => console.log(' -', a.username));
});
"
```

### Test SendKeys Directly

```powershell
# Test SendKeys in PowerShell
Add-Type -AssemblyName System.Windows.Forms

# Open Notepad for testing
notepad
Start-Sleep -Milliseconds 500

# Focus and type
$proc = Get-Process notepad | Select-Object -First 1
$ws = New-Object -ComObject WScript.Shell
$ws.AppActivate($proc.Id)
Start-Sleep -Milliseconds 200

[System.Windows.Forms.SendKeys]::SendWait("Hello World")
```

---

## Logs to Collect for Bug Reports

When reporting issues, include:

1. **switcher.log** - Full log file
2. **Windows version** - `winver`
3. **Riot Client version** - From Riot Client settings
4. **Error message** - Exact error from UI
5. **Steps to reproduce** - What you did before the error

---

## Performance Issues

### Slow Switch

**Normal timing:**
- Stop Riot: 2-5 seconds
- Start Riot: 3-10 seconds
- Wait for UI: 2-5 seconds
- Type credentials: 1-2 seconds
- Total: 8-22 seconds

**If consistently >30 seconds:**
1. Check disk performance (SSD recommended)
2. Close other applications
3. Check for Windows updates running

### Memory Usage

**Expected:**
- Electron: ~100-200 MB
- Next.js server: ~50-100 MB

**If higher:**
1. Check for memory leaks in DevTools
2. Restart application

---

## Developer Debugging

### Enable Verbose Logging

Edit `lib/riot-process-control.mjs`:

```javascript
const logger = createLogger({ 
  level: 'debug',  // Change from 'info' to 'debug'
  alsoConsole: true 
})
```

### View PowerShell Output

The automation script output is in `stdout`:

```javascript
// In switch-engine.mjs, the autoRes object contains:
console.log(autoRes.stdout)  // PowerShell output
console.log(autoRes.stderr)  // PowerShell errors
console.log(autoRes.events)  // Parsed debug events
```

### Electron DevTools

In development:
- DevTools opens automatically
- Or press `Ctrl+Shift+I`

In production:
- Add `--debug` flag to enable DevTools

---

## Emergency Recovery

### Reset Everything

```powershell
# Kill all Riot processes
taskkill /F /IM "RiotClientServices.exe" /T
taskkill /F /IM "Riot Client.exe" /T
taskkill /F /IM "RiotClientUx.exe" /T

# Clear Riot session
Remove-Item -Path "$env:LOCALAPPDATA\Riot Games\Riot Client\Data\*" -Recurse -Force

# Restart Riot manually
Start-Process "C:\Riot Games\Riot Client\RiotClientServices.exe"
```

### Reset ValoSwitcher Data

```powershell
# Backup and remove accounts
Move-Item "$env:APPDATA\valo-switcher\data\accounts.txt" "$env:APPDATA\valo-switcher\data\accounts.txt.bak"

# Clear logs
Remove-Item "$env:APPDATA\valo-switcher\logs\*" -Force
```
