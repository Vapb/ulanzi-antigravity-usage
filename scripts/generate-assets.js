"use strict";

const fs = require("fs");
const path = require("path");
const { renderUsageKeyCard, renderWideUsageKeyCard, renderStaticIcon } = require("../com.ulanzi.antigravityusage.ulanziPlugin/app/renderer");

const pluginRoot = path.resolve(__dirname, "../com.ulanzi.antigravityusage.ulanziPlugin");
const assetsDir = path.join(pluginRoot, "assets");
const runtimeDir = path.join(assetsDir, "runtime");

fs.mkdirSync(runtimeDir, { recursive: true });

fs.writeFileSync(path.join(assetsDir, "category_icon.png"), renderStaticIcon(56, "category"));
fs.writeFileSync(path.join(assetsDir, "action_icon.png"), renderStaticIcon(56, "action"));
fs.writeFileSync(path.join(assetsDir, "plugin_icon.png"), renderStaticIcon(196, "plugin"));
fs.writeFileSync(path.join(assetsDir, "key_default.png"), renderStaticIcon(196, "plugin"));
fs.writeFileSync(
  path.join(assetsDir, "key_wide_default.png"),
  renderWideUsageKeyCard({
    status: "ok",
    poolLabel: "GEMINI",
    displayMode: "both",
    primaryPct: 86,
    primaryReset: "3H 40M",
    weeklyPct: 72,
    weeklyReset: "4D 12H",
    warnBelow: 30,
    criticalBelow: 10,
  })
);

// Also generate preview samples for visual verification
const previewDir = path.resolve(__dirname, "../previews");
fs.mkdirSync(previewDir, { recursive: true });

fs.writeFileSync(
  path.join(previewDir, "preview_normal.png"),
  renderUsageKeyCard({
    status: "ok",
    poolLabel: "GEMINI",
    displayMode: "both",
    primaryPct: 84,
    primaryReset: "3H 42M",
    weeklyPct: 68,
    weeklyReset: "4D 12H",
    warnBelow: 30,
    criticalBelow: 10,
  })
);

fs.writeFileSync(
  path.join(previewDir, "preview_warn.png"),
  renderUsageKeyCard({
    status: "ok",
    poolLabel: "GEMINI",
    displayMode: "both",
    primaryPct: 24,
    primaryReset: "1H 15M",
    weeklyPct: 62,
    weeklyReset: "4D 12H",
    warnBelow: 30,
    criticalBelow: 10,
  })
);

fs.writeFileSync(
  path.join(previewDir, "preview_critical.png"),
  renderUsageKeyCard({
    status: "ok",
    poolLabel: "CLAUDE",
    displayMode: "primary",
    primaryPct: 8,
    primaryReset: "28M",
    weeklyPct: 41,
    weeklyReset: "2D 05H",
    warnBelow: 30,
    criticalBelow: 10,
  })
);

console.log("Assets and previews generated successfully.");
