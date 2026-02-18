# Project Structure

**Last Updated:** 2026-02-18

---

## Overview

ValoSwitcher is a Next.js 14 + Electron application for managing and switching between multiple Riot/Valorant accounts.

---

## Directory Structure

```
valo/
├── app/                      # Next.js App Router
│   ├── api/                  # API routes
│   │   ├── accounts/         # Account CRUD endpoints
│   │   │   ├── [id]/route.ts # GET/PATCH/DELETE by ID
│   │   │   └── route.ts      # GET all, POST new
│   │   └── switch/
│   │       └── route.ts      # POST switch account (SSE)
│   ├── globals.css           # Global Tailwind styles
│   ├── layout.tsx            # Root layout
│   └── page.tsx              # Main page component
│
├── components/               # React components
│   ├── ui/                   # shadcn/ui components
│   │   ├── accordion.tsx
│   │   ├── alert-dialog.tsx
│   │   ├── alert.tsx
│   │   ├── avatar.tsx
│   │   ├── badge.tsx
│   │   ├── button.tsx
│   │   ├── card.tsx
│   │   ├── checkbox.tsx
│   │   ├── dialog.tsx
│   │   ├── dropdown-menu.tsx
│   │   ├── empty.tsx
│   │   ├── input.tsx
│   │   ├── label.tsx
│   │   ├── popover.tsx
│   │   ├── select.tsx
│   │   ├── separator.tsx
│   │   ├── spinner.tsx
│   │   ├── switch.tsx
│   │   ├── toast.tsx
│   │   ├── toaster.tsx
│   │   └── ...              # ~40 more UI components
│   ├── account-card.tsx      # Single account card
│   ├── account-grid.tsx      # Account grid layout
│   ├── add-account-modal.tsx # Add/edit account dialog
│   ├── header.tsx            # App header
│   └── theme-provider.tsx    # Dark mode provider
│
├── docs/                     # Documentation
│   ├── audit-report.md       # Project audit findings
│   ├── debugging-guide.md    # Troubleshooting guide
│   ├── login-flow.md         # Login automation docs
│   ├── project-structure.md  # This file
│   └── ui-analysis.md        # UI regression analysis
│
├── electron/                 # Electron main process
│   ├── main.mjs              # Main process entry
│   └── preload.mjs           # Preload script (placeholder)
│
├── hooks/                    # React hooks
│   ├── use-mobile.ts         # Mobile breakpoint hook
│   └── use-toast.ts          # Toast notification hook
│
├── lib/                      # Core libraries
│   ├── accounts.ts           # Account type definition
│   ├── accounts-store.d.ts   # TypeScript declarations
│   ├── accounts-store.mjs    # File-based account storage
│   ├── ranks.ts              # Rank icons and labels
│   ├── riot-process-control.mjs  # Riot process automation
│   ├── switch-engine.mjs     # Account switch orchestration
│   └── utils.ts              # Utility functions (cn)
│
├── public/                   # Static assets
│   ├── icon.ico              # App icon
│   ├── icon.png              # App icon (PNG)
│   └── ranks/                # Rank images
│       ├── ascendant/
│       ├── bronze/
│       ├── diamond/
│       ├── gold/
│       ├── immortal/
│       ├── iron/
│       ├── platinum/
│       ├── radiant/
│       └── silver/
│
├── scripts/                  # Build scripts
│   └── electron/
│       ├── generate-icons.mjs      # Icon generator
│       └── prepare-next-standalone.mjs  # Standalone prep
│
├── .gitignore                # Git ignore rules
├── components.json           # shadcn/ui config
├── electron-builder.json     # Electron builder config
├── next-env.d.ts             # Next.js TypeScript env
├── next.config.mjs           # Next.js configuration
├── package.json              # Dependencies and scripts
├── pnpm-lock.yaml            # PNPM lockfile
├── postcss.config.mjs        # PostCSS configuration
└── tsconfig.json             # TypeScript configuration
```

---

## Key Files

### Automation Core

| File | Purpose |
|------|---------|
| `lib/riot-process-control.mjs` | Riot Client process management, login automation |
| `lib/switch-engine.mjs` | Orchestrates account switching flow |
| `lib/accounts-store.mjs` | File-based account storage (accounts.txt) |

### API Routes

| Route | Methods | Purpose |
|-------|---------|---------|
| `/api/accounts` | GET, POST | List accounts, create new |
| `/api/accounts/[id]` | GET, PATCH, DELETE | CRUD by account ID |
| `/api/switch` | POST | Trigger account switch (SSE) |

### UI Components

| Component | Purpose |
|-----------|---------|
| `account-card.tsx` | Displays single account with rank, actions |
| `account-grid.tsx` | Grid layout for all accounts |
| `add-account-modal.tsx` | Dialog for add/edit account |
| `header.tsx` | App header with add button |

---

## Technology Stack

### Frontend
- **Next.js 16** - React framework with App Router
- **React 19** - UI library
- **Tailwind CSS 4** - Styling
- **shadcn/ui** - Component library
- **Lucide React** - Icons
- **next-themes** - Dark mode

### Backend
- **Node.js** - Runtime
- **Next.js API Routes** - REST endpoints
- **PowerShell** - Windows automation

### Desktop
- **Electron 34** - Desktop wrapper
- **electron-builder** - Packaging

### Build Tools
- **TypeScript 5.7** - Type checking
- **pnpm** - Package manager
- **PostCSS** - CSS processing

---

## Data Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                         DATA FLOW                                │
└─────────────────────────────────────────────────────────────────┘

┌──────────────┐     HTTP      ┌──────────────┐     File I/O
│  React UI    │◄─────────────►│  API Routes  │◄──────────────►
│  (page.tsx)  │     JSON      │  (route.ts)  │     JSON
└──────────────┘               └──────────────┘
                                      │
                                      │ Import
                                      ▼
                               ┌──────────────┐
                               │  Core Libs   │
                               │  (lib/*.mjs) │
                               └──────────────┘
                                      │
                                      │ Spawn
                                      ▼
                               ┌──────────────┐
                               │  PowerShell  │
                               │  Automation  │
                               └──────────────┘


Data Storage:
┌─────────────────────────────────────────────────┐
│  accounts.txt (JSON)                            │
│  ┌───────────────────────────────────────────┐  │
│  │ [                                         │  │
│  │   { id, username, password, rank, ... },  │  │
│  │   { id, username, password, rank, ... }   │  │
│  │ ]                                         │  │
│  └───────────────────────────────────────────┘  │
└─────────────────────────────────────────────────┘
```

---

## Build & Development

### Development
```bash
# Install dependencies
pnpm install

# Start development server
pnpm dev

# Start with Electron
pnpm electron:dev
```

### Production Build
```bash
# Build Next.js
pnpm build

# Build Electron app
pnpm electron:dist

# Build portable EXE
pnpm electron:dist:portable
```

### Scripts

| Script | Purpose |
|--------|---------|
| `dev` | Start Next.js dev server |
| `build` | Build Next.js for production |
| `start` | Start production server |
| `electron:dev` | Dev mode with Electron |
| `electron:prepare` | Prepare for packaging |
| `electron:dist` | Build Windows installer |
| `electron:dist:portable` | Build portable EXE |

---

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SWITCHER_ACCOUNTS_TXT` | Account storage path | Auto |
| `SWITCHER_LOG_DIR` | Log directory | Auto |
| `RIOT_CLIENT_PATH` | Riot Client executable | Auto-detect |
| `SWITCHER_PORT` | Server port (packaged) | 3210 |

---

## Security Notes

1. **Accounts file contains passwords** - stored in plain text
2. **accounts.txt is gitignored** - never committed
3. **Electron has contextIsolation enabled** - no Node in renderer
4. **No remote content** - localhost only in production
