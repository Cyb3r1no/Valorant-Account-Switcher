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
