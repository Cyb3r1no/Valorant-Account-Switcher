# Valorant Account Switcher

A desktop application for managing and quickly switching between multiple Riot/Valorant accounts. Built with Next.js and Electron for Windows.

## Features

- **Multi-Account Management** - Store and organize multiple Riot accounts
- **Quick Switching** - Switch accounts with one click, no manual logout required
- **Rank Display** - Visual rank badges for each account
- **Local Storage** - Credentials stored locally on your machine
- **Dark Mode** - Modern dark theme UI

## Screenshots

The application provides a clean grid interface for managing your accounts with rank badges and quick-switch functionality.

## Tech Stack

- **Frontend**: Next.js 16, React 19, Tailwind CSS 4, shadcn/ui
- **Desktop**: Electron 34, electron-builder
- **Backend**: Next.js API Routes, PowerShell automation

## Prerequisites

- **Windows 10/11** (required for Riot Client automation)
- **Node.js 18+**
- **npm** or **pnpm**
- **Riot Client** installed

## Installation

### From Source

```bash
# Clone the repository
git clone https://github.com/yourusername/valo-switcher.git
cd valo-switcher

# Install dependencies
npm install

# Run in development mode
npm run dev
```

### Building the Desktop App

```bash
# Build Windows installer
npm run electron:dist

# Build portable executable (no installation required)
npm run electron:dist:portable
```

The built application will be in the `dist/` folder.

## Usage

1. **Add Account** - Click "Add Account" and enter your Riot credentials
2. **Set Rank** - Optionally select your rank for visual identification
3. **Switch** - Click "Switch" on any account to log in

The app will automatically close the Riot Client, update credentials, and relaunch it with the selected account.

## Architecture

### State Machine

The account switching engine uses a deterministic state machine instead of timing-based logic. This ensures reliable operation across dev and packaged builds.

```
INIT → CHECK_INTEGRITY → STOP_UX → WAIT_UX_STOPPED → START_RIOT → WAIT_UX_VISIBLE → WAIT_FOREGROUND → WAIT_INPUT_READY → ENTER_CREDENTIALS → VERIFY_SUCCESS → COMPLETE
                             ↑                                                                                             |
                             └─────────────────────────────────────────────────────────────────────────────────────────────┘
                                                                 (restart on failure)
```

**States:**
| State | Description |
|-------|-------------|
| `INIT` | Load account, validate credentials |
| `CHECK_INTEGRITY` | Detect process integrity levels (Medium/High IL) |
| `STOP_UX` | Kill UX processes (NOT RiotClientServices) |
| `WAIT_UX_STOPPED` | Poll until UX processes are gone |
| `START_RIOT` | Launch RiotClientServices.exe via PowerShell |
| `WAIT_UX_VISIBLE` | Poll for RiotClientUx.exe or Riot Client.exe |
| `WAIT_FOREGROUND` | Ensure Riot window is foreground |
| `WAIT_INPUT_READY` | Verify window responds to WM_GETTEXT |
| `ENTER_CREDENTIALS` | Type username/password via SendInput API |
| `VERIFY_SUCCESS` | Confirm login was submitted |
| `COMPLETE` | Success |
| `FAILED` | Error state |
| `NEEDS_ELEVATION` | App needs admin rights to inject into Riot |

**Key Design Principles:**
- No arbitrary `sleep()` delays - all waiting uses polling with conditions
- Process detection via `tasklist` (not filesystem checks)
- Only UX processes are killed; RiotClientServices stays running
- Structured logging for every state transition
- Automatic retry with UX restart if input not ready
- Native SendInput API for reliable keyboard simulation
- Integrity level detection to warn about elevation needs

### Input Injection

The app uses native Win32 APIs for reliable input injection:

1. **Integrity Level Detection** - Checks if Riot runs at higher integrity than the app
2. **Foreground Verification** - Uses `SetForegroundWindow` + `AttachThreadInput` tricks
3. **Window Ready Check** - Polls with `WM_GETTEXT` until window responds
4. **SendInput API** - Direct keyboard simulation (more reliable than PowerShell SendKeys)

If Riot is running with elevated privileges (High IL) and the app is not, it will detect this and prompt for elevation.

### Metrics

Each switch operation tracks:
- `time_to_ux_stopped_ms` - Time to stop UX processes
- `time_to_ux_visible_ms` - Time until UX process detected
- `time_to_foreground_ms` - Time to bring Riot to foreground
- `time_to_input_ready_ms` - Time until input fields ready
- `total_switch_ms` - Total switch duration

## Development

### Available Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start Next.js development server |
| `npm run build` | Build for production |
| `npm run electron:dev` | Run with Electron in development |
| `npm run electron:dist` | Build Windows installer |
| `npm run electron:dist:portable` | Build portable EXE |

### Project Structure

```
valo/
├── app/            # Next.js app router & API routes
├── components/     # React UI components
├── hooks/          # Custom React hooks
├── lib/            # Core services & utilities
├── electron/       # Electron main process
├── public/         # Static assets (icons, rank images)
├── scripts/        # Build & automation scripts
└── docs/           # Documentation
```

See [docs/project-structure.md](docs/project-structure.md) for detailed architecture documentation.

## Security

- Credentials are stored locally in `accounts.txt` (not synced or uploaded)
- The file is automatically excluded from git
- No external network calls except to Riot's authentication
- Electron runs with `contextIsolation` enabled

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

MIT License - see [LICENSE](LICENSE) for details.

## Disclaimer

This project is not affiliated with Riot Games. Use at your own risk. Managing multiple accounts may be subject to Riot's Terms of Service.
