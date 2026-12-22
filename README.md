# LIFX Football Sync

Synchronize your LIFX smart bulbs with live NFL football scores using ESPN's free public scoreboard API and the LIFX HTTP API.

Built with **Node.js + Express (TypeScript)** on the backend and **Vite + React (TypeScript)** on the frontend.

## Features
- **All 32 NFL teams** with primary and secondary colors (defaults to Kansas City Chiefs `#E31837` / `#FFB81C`)
- **Live ESPN scoreboard picker** — select any game and choose which team to follow (home or away)
- **Score-aware LIFX celebrations**:
  - Touchdown (+6): rapid alternating pulse flashes
  - Field Goal (+3): smooth secondary-color breathe fade
  - Extra Point (+1) / 2-Pt / Safety (+2): quick pulse
  - Optional subtle dim pulse on opponent scores
- **Broadcast delay offset (0–60s)** so your lights don't spoil plays ahead of your TV or stream
- **Live Virtual Bulb Preview** so you can test animations right in the browser even before adding a LIFX API token
- **Target any bulb, group, location, or all lights** pulled from your LIFX account

## Getting Started

1. **Install dependencies** (already done if set up in this workspace):
   ```bash
   npm.cmd --prefix server install
   npm.cmd --prefix client install
   ```

2. **Add your LIFX API token** (from https://cloud.lifx.com/settings):
   - Either paste it directly in the app UI (saved locally to `server/data/config.json`, gitignored), **or**
   - Copy `.env.example` to `.env` and set `LIFX_API_TOKEN=your_token_here`.

3. **Run in development**:
   ```bash
   npm.cmd run dev
   ```
   - Backend API: `http://localhost:3001`
   - Vite + React UI: `http://localhost:5173`

4. **Build & run for production**:
   ```bash
   npm.cmd run build
   npm.cmd run start
   ```
   Then open `http://localhost:3001`.

## Static Frontend + GitHub Actions FTP Deploy

The frontend also supports **browser-direct static mode** (`VITE_STATIC_MODE=true`), which calls ESPN's scoreboard API and LIFX's HTTP API directly from the browser and stores each user's LIFX token privately in their own browser's `localStorage`.

A GitHub Actions workflow is included at `.github/workflows/deploy-ftp.yml`. On every push to `main` (or manual run from the **Actions** tab), it builds `client/dist/` and uploads it via FTP.

### Required GitHub Repository Secrets
In your GitHub repo go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret | Example | Notes |
| --- | --- | --- |
| `FTP_SERVER` | `ftp.nicksalve.com` | Your FTP host |
| `FTP_USERNAME` | `your_ftp_user` | FTP username |
| `FTP_PASSWORD` | `••••••••` | FTP password |
| `FTP_SERVER_DIR` | `./public_html/lifx-football/` | Optional target folder (must end with `/`; defaults to `./public_html/`) |

> **Security:** Never commit `lifx-token`, `.env`, or `server/data/config.json` — all three are listed in `.gitignore`.

