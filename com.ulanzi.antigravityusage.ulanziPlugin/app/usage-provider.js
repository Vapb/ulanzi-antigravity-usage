"use strict";

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Locate the Antigravity CLI (`agy`) binary across Windows, macOS, and Linux,
 * even if Ulanzi Studio was launched before `%LOCALAPPDATA%\agy\bin` entered PATH.
 */
function resolveAgyBinary(customPath) {
  if (customPath && String(customPath).trim()) {
    return String(customPath).trim();
  }

  const isWin = process.platform === "win32";
  const home = os.homedir();
  const candidates = isWin
    ? [
        process.env.LOCALAPPDATA
          ? path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe")
          : "",
        path.join(home, "AppData", "Local", "agy", "bin", "agy.exe"),
        path.join(home, ".local", "bin", "agy.exe"),
      ]
    : [
        path.join(home, ".local", "bin", "agy"),
        path.join(home, ".agy", "bin", "agy"),
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
        "/usr/bin/agy",
      ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return isWin ? "agy.exe" : "agy";
}

/**
 * Format an ISO reset timestamp into a compact LCD-friendly countdown (e.g. "4H 02M" or "4D 12H")
 */
function formatResetCountdown(isoString, nowMs = Date.now()) {
  if (!isoString) return "";
  const targetMs = Date.parse(isoString);
  if (!Number.isFinite(targetMs)) return "";
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec <= 0) return "NOW";

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);

  if (days > 0) {
    return `${days}D ${String(hours).padStart(2, "0")}H`;
  }
  if (hours > 0) {
    return `${hours}H ${String(mins).padStart(2, "0")}M`;
  }
  return `${Math.max(1, mins)}M`;
}

function classifyPoolKey(groupName) {
  const lower = String(groupName || "").toLowerCase();
  if (lower.includes("gemini")) return { key: "gemini", label: "GEMINI" };
  if (lower.includes("claude") || lower.includes("gpt") || lower.includes("3p") || lower.includes("external")) {
    return { key: "claude", label: "CLAUDE EXT" };
  }
  const firstWord = String(groupName || "MODEL").trim().split(/\s+/)[0].toUpperCase().slice(0, 7);
  return { key: firstWord.toLowerCase(), label: firstWord || "MODEL" };
}

/**
 * Parse `agy usage --json` output into normalized pool objects:
 * [{ key: "gemini", label: "GEMINI", name: "Gemini Models", primaryPct, primaryResetIso, weeklyPct, weeklyResetIso }]
 */
function parseUsageJson(rawStdout) {
  const trimmed = String(rawStdout || "").trim();
  if (!trimmed) {
    throw new Error("Empty output from agy usage");
  }

  // Extract JSON object in case CLI prepends notices
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  const jsonStr =
    firstBrace !== -1 && lastBrace > firstBrace
      ? trimmed.slice(firstBrace, lastBrace + 1)
      : trimmed;

  const parsed = JSON.parse(jsonStr);
  const groups = parsed?.command?.data?.groups;
  const pools = [];

  if (Array.isArray(groups) && groups.length > 0) {
    for (const grp of groups) {
      const { key, label } = classifyPoolKey(grp.name);
      let primaryPct = null;
      let primaryResetIso = "";
      let weeklyPct = null;
      let weeklyResetIso = "";

      for (const b of grp.buckets || []) {
        const win = String(b.window || b.id || b.name || "").toLowerCase();
        const pct =
          typeof b.remaining_fraction === "number"
            ? clampPct(b.remaining_fraction * 100)
            : typeof b.remaining_percent === "number"
            ? clampPct(b.remaining_percent)
            : null;

        if (win.includes("5h") || win.includes("five") || win.includes("primary") || win.includes("hour")) {
          primaryPct = pct;
          primaryResetIso = b.reset_time || "";
        } else if (win.includes("week")) {
          weeklyPct = pct;
          weeklyResetIso = b.reset_time || "";
        }
      }

      pools.push({
        key,
        label,
        name: grp.name || label,
        primaryPct,
        primaryResetIso,
        weeklyPct,
        weeklyResetIso,
      });
    }
    return pools;
  }

  // Fallback parser for TSV `response` string
  if (typeof parsed?.response === "string" && parsed.response.trim()) {
    const map = new Map();
    for (const line of parsed.response.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [groupName, bucketName, pctStr, resetIso] = line.split("\t");
      if (!groupName || !bucketName) continue;
      if (!map.has(groupName)) {
        const { key, label } = classifyPoolKey(groupName);
        map.set(groupName, {
          key,
          label,
          name: groupName,
          primaryPct: null,
          primaryResetIso: "",
          weeklyPct: null,
          weeklyResetIso: "",
        });
      }
      const entry = map.get(groupName);
      const num = parseFloat(String(pctStr || "").replace("%", ""));
      const pct = Number.isFinite(num) ? clampPct(num) : null;
      const bLower = bucketName.toLowerCase();
      if (bLower.includes("five") || bLower.includes("5h") || bLower.includes("hour")) {
        entry.primaryPct = pct;
        entry.primaryResetIso = (resetIso || "").trim();
      } else if (bLower.includes("week")) {
        entry.weeklyPct = pct;
        entry.weeklyResetIso = (resetIso || "").trim();
      }
    }
    if (map.size > 0) return Array.from(map.values());
  }

  throw new Error("Unrecognized usage payload");
}

function clampPct(v) {
  return v < 0 ? 0 : v > 100 ? 100 : v;
}

class UsageProvider {
  constructor() {
    this.cache = null;
    this.cacheTime = 0;
    this.inflight = null;
  }

  async fetchPools({ cliPath = "", force = false } = {}) {
    const now = Date.now();
    // Deduplicate concurrent/burst requests across multiple keys on the same deck (10s TTL unless forced)
    if (!force && this.cache && now - this.cacheTime < 10000) {
      return this.cache;
    }
    if (this.inflight) {
      return this.inflight;
    }

    const bin = resolveAgyBinary(cliPath);
    this.inflight = new Promise((resolve) => {
      execFile(
        bin,
        ["usage", "--json"],
        {
          timeout: 20000,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          // AGY_CLI_DISABLE_AUTO_UPDATE: otherwise `agy` periodically launches its
          // background updater (`agy --bg-updater` -> `agy --version`), which gets a
          // brand-new console that Windows Terminal shows as a flashing window.
          env: Object.assign({}, process.env, { NO_COLOR: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1" }),
        },
        (err, stdout, stderr) => {
          this.inflight = null;
          if (err) {
            const combined = `${err.message || ""} ${stderr || ""} ${stdout || ""}`.toLowerCase();
            if (err.code === "ENOENT" || combined.includes("not recognized") || combined.includes("not found")) {
              resolve({ status: "no_cli", pools: [], error: "agy CLI not installed" });
              return;
            }
            if (
              combined.includes("login") ||
              combined.includes("auth") ||
              combined.includes("unauthenticated") ||
              combined.includes("sign in") ||
              combined.includes("api key")
            ) {
              resolve({ status: "no_auth", pools: [], error: "Authentication required" });
              return;
            }
            // If transient network blip and we have a recent cache (< 30 min), keep last known values
            if (this.cache && this.cache.status === "ok" && Date.now() - this.cacheTime < 30 * 60 * 1000) {
              resolve(this.cache);
              return;
            }
            resolve({ status: "error", pools: [], error: err.message || "CLI error" });
            return;
          }

          try {
            const pools = parseUsageJson(stdout);
            const result = { status: "ok", pools, fetchedAt: Date.now() };
            this.cache = result;
            this.cacheTime = Date.now();
            resolve(result);
          } catch (parseErr) {
            const lowerOut = `${stdout || ""} ${stderr || ""}`.toLowerCase();
            if (lowerOut.includes("login") || lowerOut.includes("sign in") || lowerOut.includes("auth")) {
              resolve({ status: "no_auth", pools: [], error: "Authentication required" });
              return;
            }
            resolve({ status: "error", pools: [], error: parseErr.message });
          }
        }
      );
    });

    return this.inflight;
  }

  selectPool(pools, modelPool = "auto", displayMode = "both") {
    if (!Array.isArray(pools) || pools.length === 0) {
      return {
        label: modelPool === "claude" ? "CLAUDE EXT" : "GEMINI",
        primaryPct: null,
        primaryResetIso: "",
        weeklyPct: null,
        weeklyResetIso: "",
      };
    }

    if (modelPool === "claude") {
      return pools.find((p) => p.key === "claude") || pools[0];
    }
    if (modelPool === "gemini" || modelPool === "auto") {
      return pools.find((p) => p.key === "gemini") || pools[0];
    }
    if (modelPool === "lowest") {
      let best = pools[0];
      let bestScore = Infinity;
      for (const p of pools) {
        const candidates =
          displayMode === "primary"
            ? [p.primaryPct]
            : displayMode === "weekly"
            ? [p.weeklyPct]
            : [p.primaryPct, p.weeklyPct];
        const valid = candidates.filter((v) => typeof v === "number");
        const score = valid.length ? Math.min(...valid) : Infinity;
        if (score < bestScore) {
          bestScore = score;
          best = p;
        }
      }
      return best;
    }

    return pools[0];
  }
}

module.exports = {
  UsageProvider,
  formatResetCountdown,
  resolveAgyBinary,
  parseUsageJson,
};
