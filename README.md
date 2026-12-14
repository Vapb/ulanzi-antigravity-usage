# Antigravity Usage for Ulanzi Deck (D200 / D200H / D200X / Dial)

Monitor your **Google Antigravity CLI (`agy`)** primary (**5-hour**) and **weekly** model quota limits in real time directly on a physical LCD key of your Ulanzi controller.

<p align="center">
  <img src="previews/preview_normal.png" width="148" alt="Normal state preview" />
  &nbsp;&nbsp;
  <img src="previews/preview_warn.png" width="148" alt="Warning state preview" />
  &nbsp;&nbsp;
  <img src="previews/preview_critical.png" width="148" alt="Critical state preview" />
</p>

---

## Features / Funcionalidades

- **Display Modes (`Display`)**:
  - `Primary (5h) + Weekly` — Dual progress bars with remaining `%` and live reset countdowns (`3H 42M`, `4D 12H`).
  - `Primary (5h) Only` — Large single-metric hero card for the 5-hour rolling window.
  - `Weekly Only` — Large single-metric hero card for the weekly tier quota.
- **Model Pool Selector (`Model Pool`)**:
  - `Auto (Gemini)` / `Gemini Pool` — Tracks your shared Gemini models quota.
  - `Claude / External` — Tracks your external (Claude / GPT) models quota.
  - `Lowest Remaining` — Automatically displays whichever pool is closest to running out.
  - *Tip:* Place two keys side-by-side (one set to `Gemini Pool` and one to `Claude / External`); a shared 10-second cache updates both keys from a single CLI query.
- **Dynamic Alert Thresholds (`Warn Below %` & `Critical Below %`)**:
  - **Normal**: Emerald green (`#22C55E`)
  - **Warning**: Amber (`#F59E0B`, default `≤ 30%`)
  - **Critical**: Vibrant red (`#EF4444`, default `≤ 10%`)
- **Zero Dependencies**:
  - Pure Node.js runtime (uses built-in `zlib`, `http`, `crypto`, `child_process` — no `npm install` required inside the plugin).
  - Localized in **Portuguese (`pt-PT` / `pt-BR`)** and **English (`en`)**.

---

## Prerequisites / Pré-requisitos

1. Install **Google Antigravity CLI (`agy`)**:
   - **Windows (PowerShell):**
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
   - **macOS / Linux:**
     ```bash
     curl -fsSL https://antigravity.google/cli/install.sh | bash
     ```
2. Authenticate once in your terminal (skip if already signed into Antigravity on your machine):
   ```bash
   agy
   ```

---

## Installation / Instalação

### Windows (PowerShell 1-click)
```powershell
powershell -ExecutionPolicy Bypass -File .\install-plugin.ps1
```
Or copy the `com.ulanzi.antigravityusage.ulanziPlugin` folder manually into:
```text
%APPDATA%\Ulanzi\UlanziDeck\Plugins\
```

### macOS
```bash
cp -R com.ulanzi.antigravityusage.ulanziPlugin "$HOME/Library/Application Support/Ulanzi/UlanziDeck/Plugins/"
```

After installing, **completely quit Ulanzi Studio** (including from the system tray / menu bar) and reopen it. Drag **Antigravity → Antigravity Usage** onto any key!

---

## Configuration / Configuração

| Setting | Options / Default | Description |
| :--- | :--- | :--- |
| **Display** | `Primary + Weekly` *(default)*, `Primary Only`, `Weekly Only` | Choose which quota windows are rendered on the LCD key. |
| **Model Pool** | `Auto (Gemini)` *(default)*, `Gemini Pool`, `Claude / External`, `Lowest Remaining` | Select which Antigravity model pool to monitor. |
| **Refresh (min)** | `3` *(1–60 min)* | Background polling interval in minutes. Press the physical key anytime to force an instant refresh. |
| **Warn Below %** | `30%` | Remaining quota threshold for warning (amber) state. |
| **Critical Below %** | `10%` | Remaining quota threshold for critical (red) state. |
| **CLI Path** | *Auto-detected* | Optional custom path to the `agy` binary. |

---

## Development & Tests

```bash
npm run build:assets
npm test
```

### Architecture / Estrutura

- `com.ulanzi.antigravityusage.ulanziPlugin/manifest.json` — Plugin metadata and action definition (`com.ulanzi.ulanzideck.antigravityusage.monitor`).
- `app/index.js` — Main service connecting via WebSocket to Ulanzi Studio (`127.0.0.1:3906`), managing per-key instances, timers, and key press refreshes.
- `app/ws-client.js` — Pure Node.js RFC-6455 WebSocket client.
- `app/usage-provider.js` — Runs `agy usage --json` with a shared 10s cache across keys, formats reset countdowns, and selects the model pool.
- `app/renderer.js` — Pure Node.js `196×196` PNG renderer (`zlib`, vector font, 3-zone capsules, Gemini sparkle, Claude mascot).
- `property-inspector/index.html` — Configuration UI in Ulanzi Studio (`pt_PT.json` and `en.json`).
- `scripts/generate-assets.js` & `scripts/verify-plugin.js` — Asset generator and unit/WebSocket integration tests.

---

## Troubleshooting

- **Plugin doesn't appear in Ulanzi Studio**: Quit Ulanzi Studio completely from the system tray / menu bar and reopen it.
- **`agy` not found / `CLI Error` on key**: Make sure `agy` is in your `PATH`, or set the full binary path in **CLI Path** inside the key's Property Inspector.

---

## License

MIT
