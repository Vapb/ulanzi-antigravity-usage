"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { SimpleWebSocket } = require("./ws-client");
const { renderUsageKeyCard, renderWideUsageKeyCard } = require("./renderer");
const { UsageProvider, formatResetCountdown } = require("./usage-provider");

const PLUGIN_UUID = "com.ulanzi.ulanzideck.antigravityusage";
const ACTION_UUID = "com.ulanzi.ulanzideck.antigravityusage.monitor";
const WIDE_ACTION_UUID = "com.ulanzi.ulanzideck.antigravityusage.wide";

const DEFAULT_SETTINGS = {
  displayMode: "both", // "both" | "primary" | "weekly"
  modelPool: "auto",   // "auto" | "gemini" | "claude" | "lowest"
  refreshMinutes: 3,
  warnBelow: 30,
  criticalBelow: 10,
  cliPath: "",
};

const pluginRoot = path.resolve(__dirname, "..");
const runtimeDir = path.join(pluginRoot, "assets", "runtime");
fs.mkdirSync(runtimeDir, { recursive: true });

// Clean up old runtime PNGs on startup
try {
  for (const file of fs.readdirSync(runtimeDir)) {
    if (file.endsWith(".png")) {
      fs.unlinkSync(path.join(runtimeDir, file));
    }
  }
} catch {}

class AntigravityUsageService {
  constructor(host, port) {
    this.host = host || "127.0.0.1";
    this.port = port || "3906";
    this.ws = null;
    this.provider = new UsageProvider();
    /** @type {Map<string, object>} contextId -> instance state */
    this.instances = new Map();
    this.countdownTickTimer = null;
  }

  start() {
    this.connect();
    // Re-render reset countdown labels every 60s locally without hitting network
    this.countdownTickTimer = setInterval(() => {
      for (const inst of this.instances.values()) {
        if (inst.lastResult) {
          this.renderInstance(inst, inst.lastResult, false);
        }
      }
    }, 60 * 1000);
  }

  connect() {
    const url = `ws://${this.host}:${this.port}`;
    this.ws = new SimpleWebSocket(url);

    this.ws.on("open", () => {
      this.send(PLUGIN_UUID, "connected", { code: 0 });
    });

    this.ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg) this.handleMessage(msg);
      } catch (err) {
        console.error("[AntigravityUsage] Invalid WS message:", err);
      }
    });

    this.ws.on("error", (err) => {
      console.error("[AntigravityUsage] WS error:", err.message);
    });

    this.ws.on("close", () => {
      setTimeout(() => this.connect(), 3000);
    });
  }

  send(uuid, cmd, payload = {}) {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(Object.assign({ uuid, cmd }, payload)));
  }

  makeInstanceKey(key, actionid) {
    return `${key}___${actionid}`;
  }

  normalizeSettings(param = {}) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, param || {});
    const refreshMinutes = Math.max(1, Math.min(60, parseInt(merged.refreshMinutes, 10) || 3));
    const warnBelow = Math.max(1, Math.min(99, parseInt(merged.warnBelow, 10) || 30));
    const criticalBelow = Math.max(1, Math.min(warnBelow, parseInt(merged.criticalBelow, 10) || 10));
    return {
      displayMode: ["both", "primary", "weekly"].includes(merged.displayMode)
        ? merged.displayMode
        : "both",
      modelPool: ["auto", "gemini", "claude", "lowest"].includes(merged.modelPool)
        ? merged.modelPool
        : "auto",
      refreshMinutes,
      warnBelow,
      criticalBelow,
      cliPath: String(merged.cliPath || "").trim(),
    };
  }

  handleMessage(msg) {
    const { uuid, cmd, key, actionid, param, active } = msg;

    if (cmd === "setactive") {
      if (active === true) {
        this.send(uuid || ACTION_UUID, "setactive", {
          code: 0,
          active: true,
          key,
          actionid,
        });
      }
      return;
    }

    if (cmd === "clear") {
      const list = Array.isArray(param) ? param : [{ key, actionid }];
      for (const item of list) {
        if (item && item.key !== undefined && item.actionid !== undefined) {
          this.removeInstance(this.makeInstanceKey(item.key, item.actionid));
        }
      }
      return;
    }

    if (uuid && uuid !== ACTION_UUID && uuid !== WIDE_ACTION_UUID && uuid !== PLUGIN_UUID) {
      return;
    }

    if (cmd === "add") {
      this.upsertInstance(key, actionid, param, false, uuid || ACTION_UUID);
    } else if (cmd === "paramfromplugin" || cmd === "paramfromapp") {
      const force = Boolean(param && param.forceRefreshAt);
      this.upsertInstance(key, actionid, param, force, uuid || ACTION_UUID);
    } else if (cmd === "run" || cmd === "keydown" || cmd === "dialdown") {
      const id = this.makeInstanceKey(key, actionid);
      const inst = this.instances.get(id);
      if (inst) {
        this.refreshInstance(inst, true);
      } else {
        this.upsertInstance(key, actionid, param, true, uuid || ACTION_UUID);
      }
    }
  }

  upsertInstance(key, actionid, param, forceFetch, actionUuid = ACTION_UUID) {
    if (key === undefined || actionid === undefined) return;
    const id = this.makeInstanceKey(key, actionid);
    const settings = this.normalizeSettings(param);
    let inst = this.instances.get(id);

    if (!inst) {
      const isWide = actionUuid === WIDE_ACTION_UUID;
      inst = {
        id,
        actionUuid,
        isWide,
        safeFileId: crypto.createHash("md5").update(id).digest("hex").slice(0, 10),
        key,
        actionid,
        settings,
        timer: null,
        lastImageFile: "",
        lastPngHash: "",
        lastResult: null,
      };
      this.instances.set(id, inst);
      const renderFn = isWide ? renderWideUsageKeyCard : renderUsageKeyCard;
      // Paint loading card immediately on initial add
      this.pushCardToKey(inst, renderFn({
        status: "loading",
        poolLabel: settings.modelPool === "claude" ? "CLAUDE" : "GEMINI",
        displayMode: settings.displayMode,
        warnBelow: settings.warnBelow,
        criticalBelow: settings.criticalBelow,
      }));
    } else {
      inst.settings = settings;
    }

    this.scheduleTimer(inst);
    this.refreshInstance(inst, forceFetch);
  }

  scheduleTimer(inst) {
    if (inst.timer) {
      clearInterval(inst.timer);
      inst.timer = null;
    }
    const intervalMs = inst.settings.refreshMinutes * 60 * 1000;
    inst.timer = setInterval(() => {
      this.refreshInstance(inst, true);
    }, intervalMs);
  }

  removeInstance(id) {
    const inst = this.instances.get(id);
    if (!inst) return;
    if (inst.timer) clearInterval(inst.timer);
    if (inst.lastImageFile) {
      try {
        fs.unlinkSync(path.join(runtimeDir, inst.lastImageFile));
      } catch {}
    }
    this.instances.delete(id);
  }

  async refreshInstance(inst, force) {
    const result = await this.provider.fetchPools({
      cliPath: inst.settings.cliPath,
      force,
    });
    inst.lastResult = result;
    this.renderInstance(inst, result, force);
  }

  renderInstance(inst, result, forcePush) {
    const { settings } = inst;
    const renderFn = inst.isWide ? renderWideUsageKeyCard : renderUsageKeyCard;
    let pngBuf;

    if (!result || result.status !== "ok") {
      pngBuf = renderFn({
        status: result ? result.status : "error",
        poolLabel: settings.modelPool === "claude" ? "CLAUDE" : "GEMINI",
        displayMode: settings.displayMode,
        warnBelow: settings.warnBelow,
        criticalBelow: settings.criticalBelow,
      });
    } else {
      const pool = this.provider.selectPool(
        result.pools,
        settings.modelPool,
        settings.displayMode
      );
      pngBuf = renderFn({
        status: "ok",
        poolLabel: pool.label,
        displayMode: settings.displayMode,
        primaryPct: pool.primaryPct,
        primaryReset: formatResetCountdown(pool.primaryResetIso),
        weeklyPct: pool.weeklyPct,
        weeklyReset: formatResetCountdown(pool.weeklyResetIso),
        warnBelow: settings.warnBelow,
        criticalBelow: settings.criticalBelow,
      });
    }

    this.pushCardToKey(inst, pngBuf, forcePush);
  }

  pushCardToKey(inst, pngBuf, forcePush = false) {
    const hash = crypto.createHash("md5").update(pngBuf).digest("hex").slice(0, 8);
    if (!forcePush && hash === inst.lastPngHash && inst.lastImageFile) {
      return;
    }

    // Include content hash (+ optional nonce on forcePush) in filename so Qt's QPixmapCache never serves a stale key image
    const suffix = forcePush ? `${hash}_${Date.now() % 1000}` : hash;
    const filename = `k_${inst.safeFileId}_${suffix}.png`;
    const fullPath = path.join(runtimeDir, filename);

    try {
      fs.writeFileSync(fullPath, pngBuf);
    } catch (err) {
      console.error("[AntigravityUsage] Failed writing key PNG:", err.message);
      return;
    }

    const prevFile = inst.lastImageFile;
    inst.lastImageFile = filename;
    inst.lastPngHash = hash;

    this.send(PLUGIN_UUID, "state", {
      param: {
        statelist: [
          {
            uuid: inst.actionUuid || ACTION_UUID,
            actionid: inst.actionid,
            key: inst.key,
            type: 2,
            path: `assets/runtime/${filename}`,
          },
        ],
      },
    });

    if (prevFile && prevFile !== filename) {
      setTimeout(() => {
        try {
          fs.unlinkSync(path.join(runtimeDir, prevFile));
        } catch {}
      }, 1500);
    }
  }
}

if (require.main === module) {
  const host = process.argv[2] || "127.0.0.1";
  const port = process.argv[3] || "3906";
  const service = new AntigravityUsageService(host, port);
  service.start();
}

module.exports = { AntigravityUsageService };

