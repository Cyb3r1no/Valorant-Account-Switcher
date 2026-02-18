# Project Audit Report

**Generated:** 2026-02-18  
**Project:** Valorant Account Switcher (ValoSwitcher)

---

## Executive Summary

This audit identifies unused files, deprecated automation scripts, duplicate logic, broken imports, legacy login code, and UI changes affecting login timing. The project is a Next.js + Electron app for switching Riot/Valorant accounts.

---

## 1. Unused Files and Folders

### 1.1 Empty/Abandoned Directories

| Path | Issue | Recommendation |
|------|-------|----------------|
| `native/sendinput/` | Empty directory - abandoned native module attempt | **DELETE** |

### 1.2 Duplicate Hook Files

| File | Duplicate Of | Recommendation |
|------|--------------|----------------|
| `components/ui/use-toast.ts` | `hooks/use-toast.ts` | **DELETE** `components/ui/use-toast.ts` |
| `components/ui/use-mobile.tsx` | `hooks/use-mobile.ts` | **DELETE** `components/ui/use-mobile.tsx` |

### 1.3 Zone.Identifier Files (Windows Download Artifacts)

These are Windows ADS (Alternate Data Stream) metadata files created when downloading files. They serve no purpose in the codebase:

```
.gitignoreZone.Identifier
components.jsonZone.Identifier
next.config.mjsZone.Identifier
package.jsonZone.Identifier
pnpm-lock.yamlZone.Identifier
postcss.config.mjsZone.Identifier
tsconfig.jsonZone.Identifier
styles/globals.cssZone.Identifier
lib/utils.tsZone.Identifier
lib/storage.tsZone.Identifier
lib/accounts.tsZone.Identifier
hooks/use-toast.tsZone.Identifier
hooks/use-mobile.tsZone.Identifier
components/ui/*.tsxZone.Identifier (multiple)
components/*.tsxZone.Identifier (multiple)
app/*.tsxZone.Identifier (multiple)
app/globals.cssZone.Identifier
```

**Recommendation:** Delete all `*.Zone.Identifier` files and add `*.Zone.Identifier` to `.gitignore`.

### 1.4 Unused/Legacy Storage Module

| File | Issue | Recommendation |
|------|-------|----------------|
| `lib/storage.ts` | Client-side localStorage storage - superseded by server-side `accounts-store.mjs` | **DELETE** or mark as deprecated |

### 1.5 Minimal Type Definition

| File | Issue | Recommendation |
|------|-------|----------------|
| `lib/accounts.ts` | Only exports `Account` interface (7 lines) - could be merged | Consider merging into `lib/accounts-store.d.ts` |

---

## 2. Deprecated/Legacy Automation Scripts

### 2.1 Current Login Automation Issues

**File:** `lib/riot-process-control.mjs` - `sendRiotLoginKeys()` function (lines 166-334)

**Current Approach (PROBLEMATIC):**
```
1. Find Riot Client window via Get-Process
2. Activate window with WScript.Shell.AppActivate()
3. Set foreground with SetForegroundWindow()
4. Use UI Automation to find Edit controls
5. Use ValuePattern.SetValue() to inject credentials
```

**Problems Identified:**
1. **UI Automation dependency** - Relies on `System.Windows.Automation.AutomationElement` to find Edit controls
2. **ValuePattern fragility** - Some Riot Client versions don't expose `ValuePattern` on password fields
3. **Control tree changes** - Riot UI updates frequently break `FindAll(TreeScope.Descendants)` queries
4. **No fallback** - If UIAutomation fails, no alternative typing method exists

### 2.2 Missing ValoSwitcher Approach

The original ValoSwitcher approach used:
```
1. Start Riot Client
2. Wait for window
3. Focus window
4. SendKeys/SendInput to type credentials directly
5. TAB between fields
6. ENTER to submit
```

This approach is **more robust** because:
- Does not depend on UI Automation control tree
- Works even if Riot changes internal control structure
- Uses low-level keyboard input that always works

---

## 3. Duplicate/Conflicting Logic

### 3.1 Duplicate CSS Files

| File | Duplicate Of | Recommendation |
|------|--------------|----------------|
| `styles/globals.css` | `app/globals.css` | **DELETE** `styles/globals.css` - Next.js 13+ uses `app/globals.css` |

### 3.2 Conflicting Logger Implementations

| Location | Implementation | Notes |
|----------|---------------|-------|
| `lib/riot-process-control.mjs:createLogger()` | Full file + console logging | Primary logger |
| `lib/accounts-store.mjs:createAccountsStoreLogger()` | Console-only, minimal | Separate logger |

**Recommendation:** Unify logging into a single `lib/logger.mjs` module.

---

## 4. Broken/Risky Imports

### 4.1 Cross-Module Import Analysis

| Import | From | To | Status |
|--------|------|-----|--------|
| `@/lib/riot-process-control.mjs` | `app/api/switch/route.ts` | OK |
| `@/lib/switch-engine.mjs` | `app/api/switch/route.ts` | OK |
| `@/lib/accounts-store.mjs` | Multiple API routes | OK |
| `@/lib/storage` | **UNUSED** | Never imported | **DEAD CODE** |

### 4.2 Type Definition Gaps

| File | Issue |
|------|-------|
| `lib/accounts-store.d.ts` | Exists but may be out of sync with `.mjs` |

---

## 5. Login Flow Diagram

```
┌──────────────────────────────────────────────────────────────────┐
│                    CURRENT LOGIN FLOW                             │
└──────────────────────────────────────────────────────────────────┘

User clicks "Switch Account"
        │
        ▼
┌───────────────────┐
│  POST /api/switch │
│  (route.ts)       │
└─────────┬─────────┘
          │
          ▼
┌───────────────────────┐
│  switchAccount()      │
│  (switch-engine.mjs)  │
└─────────┬─────────────┘
          │
          ├──► stopRiotClient()     ──► taskkill /F all Riot processes
          │
          ├──► startRiotClient()    ──► spawn RiotClientServices.exe
          │                             wait for UX window
          │
          ├──► waitForLoginWindow() ──► detectRiotLoginRequired()
          │                             (checks window titles)
          │
          └──► sendRiotLoginKeys()  ──► PowerShell UIAutomation
                     │                  ├── Find Edit controls
                     │                  ├── ValuePattern.SetValue(username)
                     │                  └── ValuePattern.SetValue(password)
                     │
                     ▼
              [FAILURE POINT]
              UIAutomation may fail to find controls
              or ValuePattern may not be available


┌──────────────────────────────────────────────────────────────────┐
│                RECOMMENDED LOGIN FLOW (ValoSwitcher Style)       │
└──────────────────────────────────────────────────────────────────┘

User clicks "Switch Account"
        │
        ▼
┌───────────────────┐
│  POST /api/switch │
└─────────┬─────────┘
          │
          ├──► stopRiotClient()
          │
          ├──► startRiotClient()
          │
          ├──► waitForLoginWindow()
          │
          └──► sendRiotLoginKeyboard()  ──► PowerShell SendKeys
                     │                      ├── Focus window
                     │                      ├── SendWait(username)
                     │                      ├── SendWait("{TAB}")
                     │                      ├── SendWait(password)
                     │                      └── SendWait("{ENTER}")
                     │
                     ▼
              [MORE ROBUST]
              Does not depend on control structure
              Works with any UI layout
```

---

## 6. UI Changes Affecting Login

### 6.1 Known Riot Client UI Issues

| Issue | Impact | Mitigation |
|-------|--------|------------|
| Icon size changes | May affect window detection | Use process name, not window class |
| Edit account dialog | May steal focus | Add retry logic for focus |
| Password visibility toggle | Changes control structure | Use SendKeys instead of UIAutomation |
| Layout shifts | Breaks control indexing | Don't rely on control order |
| Electron window focus | May steal focus from Riot | Minimize Electron during switch |

### 6.2 Focus Stealing Analysis

The Electron app window may interfere with Riot Client focus:
- Electron BrowserWindow stays visible during switch
- PowerShell `SetForegroundWindow` may be blocked
- Solution: Minimize or hide Electron window during automation

---

## 7. Summary of Recommended Actions

### High Priority (Phase 2)
1. Replace UIAutomation-based login with SendKeys/SendInput approach
2. Add robust focus management with retries
3. Add debug logging at each step

### Medium Priority (Phase 4)
1. Delete all Zone.Identifier files
2. Delete `native/sendinput/` empty directory
3. Delete `lib/storage.ts` (unused)
4. Delete `components/ui/use-toast.ts` (duplicate)
5. Delete `components/ui/use-mobile.tsx` (duplicate)
6. Delete `styles/globals.css` (duplicate)

### Low Priority
1. Unify logger implementations
2. Consider merging `lib/accounts.ts` into type definitions
3. Add `.Zone.Identifier` to `.gitignore`

---

## 8. File Inventory

### Active Source Files (Keep)
```
app/
  api/
    accounts/
      [id]/route.ts    ✓ Account CRUD by ID
      route.ts         ✓ Account list/create
    switch/
      route.ts         ✓ Switch account SSE endpoint
  globals.css          ✓ Tailwind styles
  layout.tsx           ✓ Root layout
  page.tsx             ✓ Main page

components/
  account-card.tsx     ✓ Account card UI
  account-grid.tsx     ✓ Account grid layout
  add-account-modal.tsx ✓ Add/edit account modal
  header.tsx           ✓ App header
  theme-provider.tsx   ✓ Dark mode provider
  ui/                  ✓ shadcn/ui components

electron/
  main.mjs             ✓ Electron main process
  preload.mjs          ✓ Preload script (placeholder)

hooks/
  use-mobile.ts        ✓ Mobile breakpoint hook
  use-toast.ts         ✓ Toast notifications

lib/
  accounts.ts          ✓ Account type (minimal)
  accounts-store.d.ts  ✓ Type definitions
  accounts-store.mjs   ✓ File-based account storage
  ranks.ts             ✓ Rank icons/labels
  riot-process-control.mjs ✓ Riot process management
  switch-engine.mjs    ✓ Account switch orchestration
  utils.ts             ✓ Utility functions (cn)

scripts/electron/
  generate-icons.mjs   ✓ Build icon generator
  prepare-next-standalone.mjs ✓ Standalone prep
```

### Files to Delete
```
native/sendinput/           (empty directory)
lib/storage.ts              (unused - localStorage approach)
styles/globals.css          (duplicate of app/globals.css)
components/ui/use-toast.ts  (duplicate of hooks/use-toast.ts)
components/ui/use-mobile.tsx (duplicate of hooks/use-mobile.ts)
*.Zone.Identifier           (Windows download artifacts)
```
