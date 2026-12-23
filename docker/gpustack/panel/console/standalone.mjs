import {preflightCpuKV} from './cpu-kv-resources.mjs';
import {isLMCacheEnabled} from './public/lmcache-config.js';
import {ManagedLMCache, preflightLMCache, lmcacheEnvironment} from './lmcache-runtime.mjs';
import { managedHarnessConfig, harnessPatch, legacyHarnessConfig } from "./harness-config.mjs";
import { seedDshPlugins } from "./dsh-seed.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cacheLayout, containerCache, flashinferWorkspace } from "./config.mjs";

// up-sync (共存移植): upstream sanitize/display helpers — strip 0.30-era flags
// from 0.35 launches and mask credentials in displayed argv.
const LEGACY_V030_VALUE_FLAGS = new Set([
  "--auto-sleep-idle-timeout",
  "--auto-sleep-offload-target",
  "--auto-sleep-reload-path",
  "--auto-sleep-page-cache-keep-interval",
  "--auto-sleep-disk-path",
  "--mamba-cache-mode",
  "--gdn-prefill-backend",
]);

export function sanitizeVllm035Args(rawArgs) {
  const out = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const a = String(rawArgs[i]);
    const eq = a.indexOf("=");
    const flag = eq >= 0 ? a.slice(0, eq) : a;
    if (LEGACY_V030_VALUE_FLAGS.has(flag)) {
      if (eq < 0 && i + 1 < rawArgs.length && !String(rawArgs[i + 1]).startsWith("--")) {
        i += 1;
      }
      continue;
    }
    if (flag === "--scheduler-cls") {
      const val = eq >= 0 ? a.slice(eq + 1) : (i + 1 < rawArgs.length ? String(rawArgs[i + 1]) : "");
      if (val.includes("scheduler_sm75")) {
        if (eq < 0 && i + 1 < rawArgs.length) i += 1;
        continue;
      }
    }
    out.push(rawArgs[i]);
  }
  return out;
}

export function displayLaunchArgs(args) {
  const secret = /(?:api[-_]?key|access[-_]?token|auth[-_]?token|hf[-_]?token|password|credential|secret)/i;
  const clean = (key, value) => secret.test(key) ? '***' : value;
  let mask = false;
  return args.map(arg => {
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      const flag = equal < 0 ? arg : arg.slice(0, equal);
      mask = secret.test(flag);
      if (mask && equal >= 0) return flag + '=***';
      if (equal < 0) return flag;
    }
    if (mask) return '***';
    if (secret.test(arg)) {
      const start = arg.startsWith('--') ? arg.indexOf('=') + 1 : 0;
      try { return arg.slice(0, start) + JSON.stringify(JSON.parse(arg.slice(start)), clean); }
      catch { return '***'; }
    }
    return arg;
  });
}

export function writeHarnessFile(file, text) {
  // The tool user owns this directory. Do not follow a replaced destination
  // symlink when the manager writes configuration on a later restart.
  const temporary = path.join(path.dirname(file), `.sm75-${randomUUID()}`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fchownSync(fd, 1000, 1000);
    fs.renameSync(temporary, file);
  } finally {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(temporary);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function engineBaseFromEnv() {
  const url = String(process.env.SM75_ENGINE_URL || "").trim().replace(/\/+$/, "");
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return {base: parsed.origin, port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80))};
  } catch { return null; }
}

export async function probeEnginePort() {
  const env = engineBaseFromEnv();
  if (env) {
    try {
      const response = await fetch(`${env.base}/v1/models`, {signal: AbortSignal.timeout(800)});
      if (response.ok) return env.port;
    } catch {}
    // GPUStack 分配的端口为准：引擎可能尚未就绪，不退回硬扫（避免误连到旧引擎）
    return env.port;
  }
  for (let port = 40000; port < 40010; port++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {signal: AbortSignal.timeout(800)});
      if (response.ok) return port;
    } catch {}
  }
  return null;
}

export class Standalone {
  constructor(root, key, options = {}) {
    this.preflightLMCache = options.preflight || preflightLMCache;
    this.preflightCpuKV = options.preflightCpuKV || preflightCpuKV;
    this.onEngineChange = options.onEngineChange || (() => {});
    this.root = root;
    this.key = key;
    this.external = options.externalEngine || null;
    this.engine = this.external
      ? {
          id: this.external.id,
          profile: this.external.profile,
          apiKey: this.external.key || key,
          phase: "ready",
        }
      : null;
    this.harness = null;
    this.seedWarning = null;
    this.supervisor = null;
    this.lmcache = new ManagedLMCache({launch: (...args) => this.launch(...args), terminate: child => this.terminate(child), logRoot: root});
    this.cacheCleanup = null;
    this.closing = false;
    this.startFinished = null;
  }
  status(p) {
    return {
      running: !!this.engine && this.engine.id === p.id,
      name: p.id,
      phase: this.engine?.id === p.id ? this.engine.phase || 'starting' : 'stopped',
      backend: "in-container",
      ...(this.seedWarning ? { seedWarning: this.seedWarning } : {}),
    };
  }
  powerState() {
    try {
      return JSON.parse(fs.readFileSync("/tmp/pstate-state.json", "utf8"));
    } catch {
      return null;
    }
  }
  engineKey() {
    if (this.engine?.apiKey) return this.engine.apiKey;
    try {
      const k = JSON.parse(
        fs.readFileSync(path.join(this.root, "api-access.json"), "utf8"),
      ).key;
      return k || this.key;
    } catch {
      return this.key;
    }
  }
  async launch(bin, args, env, log, identity = {}) {
    const fd = fs.openSync(log, "a");
    try {
      return await new Promise((resolve, reject) => {
        const child = spawn(bin, args, {
          env: { ...process.env, ...env },
          stdio: ["ignore", fd, fd],
          detached: true,
          ...identity,
        });
        child.once("error", reject);
        child.once("spawn", () => resolve(child));
      });
    } finally {
      fs.closeSync(fd);
    }
  }
  async terminate(child) {
    if (!child || child.exitCode !== null || child.signalCode != null) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return;
    }
    let timer;
    await Promise.race([
      gone,
      new Promise((resolve) => (timer = setTimeout(resolve, 30000))),
    ]);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode == null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      await gone;
    }
  }
  prepareCache(p) {
    const layout = cacheLayout(p.cacheRoot, p.format);
    for (const [key, target] of Object.entries(layout)) {
      fs.mkdirSync(target, { recursive: true });
      const link = containerCache[key];
      fs.mkdirSync(path.dirname(link), { recursive: true });
      let st;
      try {
        st = fs.lstatSync(link);
      } catch {}
      if (st?.isSymbolicLink()) {
        if (fs.readlinkSync(link) === target) continue;
        fs.unlinkSync(link);
      } else if (st) {
        if (!st.isDirectory() || fs.readdirSync(link).length)
          throw Error("缓存路径存在未迁移内容：" + link);
        fs.rmdirSync(link);
      }
      fs.symlinkSync(target, link, "dir");
    }
    return {
      ...layout,
      FLASHINFER_WORKSPACE_BASE: flashinferWorkspace(p.cacheRoot, true),
    };
  }
  async start(p) {
    if (this.external) throw Error("GPUStack 托管模型由平台启停");
    if (this.closing) throw Error("管理服务正在关闭");
    if (this.starting) throw Error("模型启动进行中");
    if (this.engine) {
      if (this.engine.id === p.id) return this.status(p);
      throw Error("请先停止当前模型");
    }
    this.starting = true;
    let finishStart;
    this.startFinished = new Promise(resolve => {finishStart = resolve;});
    let cacheRuntime, engineChild, cacheFailed = false;
    try {
      if (this.cacheCleanup) { await this.cacheCleanup; this.cacheCleanup = null; }
      await this.preflightCpuKV(p);
      if (isLMCacheEnabled(p)) {
        const checked = await this.preflightLMCache(p, {standalone: true});
        if (this.closing) throw Error("管理服务正在关闭");
        cacheRuntime = await this.lmcache.start(p, {runtimeFingerprint: checked?.runtimeFingerprint});
        cacheRuntime.child.once("exit", () => {
          cacheFailed = true;
          if (this.lmcache.child === cacheRuntime.child && this.engine?.child === engineChild)
            this.terminate(engineChild).catch(() => {});
        });
        if (cacheRuntime.child.exitCode !== null || cacheRuntime.child.signalCode != null)
          throw Error("LMCache 服务在模型启动前退出");
      }
      const preparedCache = this.prepareCache(p);
      const args = [...(cacheRuntime?.plan.engineArgs || p.args)];
      const i = args.indexOf("--port");
      if (i >= 0) args[i + 1] = String(p.port);
      else args.push("--port", String(p.port));
      if (p.power?.mode !== "pstate") {
        try {
          fs.unlinkSync("/tmp/pstate-state.json");
        } catch {}
      }
      if (p.power?.mode === "pstate") {
        const ai = args.indexOf("--auto-sleep-idle-timeout");
        if (ai >= 0) args[ai + 1] = "0";
        if (!fs.existsSync("/usr/local/nvidia/lib64/libnvidia-api.so.1"))
          throw Error(
            "P-State 需要挂载宿主 libnvidia-api.so.1 到 /usr/local/nvidia/lib64/",
          );
        const senv = {
          PSTATE_GPUS: p.power.gpus || "0,1,2,3",
          PSTATE_IDLE_TIMEOUT: String(
            Math.max(
              1,
              Math.round(
                p.power.idleSeconds ??
                  (p.power.idleMinutes != null ? p.power.idleMinutes * 60 : 1),
              ),
            ),
          ),
          PSTATE_UTIL: String(p.power.util ?? 5),
          PSTATE_CONFIRM: String(p.power.confirm ?? 60),
          PSTATE_LOW: String(p.power.low ?? 8),
          PSTATE_HIGH: String(p.power.high ?? 16),
          PSTATE_POLL: String(p.power.poll ?? 5),
        };
        this.supervisor = await this.launch(
          "bash",
          ["/opt/vllm-sm75/pstate-supervisor.sh"],
          senv,
          path.join(this.root, p.id + ".pstate.log"),
        );
      }
      if (this.closing) throw Error("管理服务正在关闭");
      if (cacheFailed) throw Error("LMCache 服务在模型启动前退出");
      const apiKey = this.engineKey();
      const child = await this.launch(
        "vllm",
        ["serve", ...args],
        {
          MALLOC_ARENA_MAX: "2",
          NCCL_P2P_LEVEL: process.env.NCCL_P2P_LEVEL ?? "SYS",
          ...p.env,
          ...(cacheRuntime ? lmcacheEnvironment : {}),
          ...containerCache,
          FLASHINFER_WORKSPACE_BASE:
            preparedCache?.FLASHINFER_WORKSPACE_BASE || "/root",
          VLLM_API_KEY: apiKey,
          VLLM_MONITOR: p.env?.VLLM_MONITOR ?? "0",
        },
        path.join(this.root, p.id + ".log"),
      );
      engineChild = child;
      if (this.closing || (cacheRuntime && (cacheFailed || cacheRuntime.child.exitCode !== null || cacheRuntime.child.signalCode != null))) {
        await this.terminate(child);
        throw Error("LMCache 服务在模型启动期间退出，已停止本次模型进程");
      }
      this.engine = { id: p.id, child, phase:'starting', apiKey, profile:structuredClone(p) };
      this.onEngineChange();
      child.once("exit", async () => {
        if (cacheRuntime) {
          this.cacheCleanup = this.lmcache.stop(cacheRuntime.child);
          this.cacheCleanup.catch(() => {});
        }
        if (this.engine?.child === child) {
          this.engine = null;
          this.onEngineChange();
        }
        if (this.supervisor) {
          const s = this.supervisor;
          this.supervisor = null;
          try {
            process.kill(-s.pid, "SIGINT");
          } catch {}
          try {
            await this.terminate(s);
          } catch {}
          try {
            fs.unlinkSync("/tmp/pstate-state.json");
          } catch {}
        }
      });
      return { started: true, backend: "in-container" };
    } catch (error) {
      if (cacheRuntime) await this.lmcache.stop(cacheRuntime.child);
      const supervisor = this.supervisor;
      this.supervisor = null;
      if (supervisor) await this.terminate(supervisor);
      throw error;
    } finally {
      this.starting = false;
      finishStart();
    }
  }
  async stop(p) {
    if (this.external) return;
    if (this.starting) throw Error("模型启动进行中");
    if (this.engine?.id !== p.id) return;
    if (this.supervisor) {
      const s = this.supervisor;
      this.supervisor = null;
      try {
        process.kill(-s.pid, "SIGINT");
      } catch {}
      await this.terminate(s);
    }
    try {
      fs.unlinkSync("/tmp/pstate-state.json");
    } catch {}
    if (this.engine?.id === p.id) await this.terminate(this.engine.child);
    await this.lmcache.stop();
    await this.cacheCleanup;
  }
  logs(p, offset = 0) {
    const file = path.join(this.root, p.id + ".log");
    if (!fs.existsSync(file))
      return { text: "", offset: 0, size: 0, reset: true };
    const size = fs.statSync(file).size,
      cap = 8 * 1024 * 1024;
    let start = Number(offset) || 0;
    const reset = start <= 0 || start > size;
    if (reset) start = Math.max(0, size - cap);
    start = Math.max(start, size - cap);
    const length = size - start;
    if (length <= 0) return { text: "", offset: size, size, reset: false };
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      return { text: buf.toString(), offset: size, size, reset };
    } finally {
      fs.closeSync(fd);
    }
  }
  harnessLog() {
    return path.join(this.root, "harness-process.log");
  }
  async startHarness(p) {
    if (this.harness) {
      if (this.harness.id !== p.id && this.engine?.phase === 'ready') await this.updateHarnessModel(p);
      return;
    }
    // GPUStack assigns the engine port at each model start; align the managed
    // provider baseURL with the live listener before the harness boots.
    const livePort = await probeEnginePort();
    if (livePort) {
      p = {...p, port: livePort};
      const patchFile = path.join(process.env.SM75_DSH_ROOT || "/dsh", "home", "profiles", "web", "cordis.patch.yml");
      try {
        const text = fs.readFileSync(patchFile, "utf8");
        // 5-digit ports only: GPUStack engine ports are 40000+, while the gpustack provider's
        // API baseURL uses the 4-digit GPUStack server port (e.g. :8180) and must stay intact.
        const next = text.replace(/(?:127\.0\.0\.1|localhost|(?:172|10|192\.168)(?:\.\d{1,3}){1,3}):\d{5}\/v1/g, "127.0.0.1:" + livePort + "/v1");
        if (next !== text) fs.writeFileSync(patchFile, next);
      } catch {}
    }
    const home = path.join(process.env.SM75_DSH_ROOT || "/dsh", "home"),
      work = path.join(process.env.SM75_DSH_ROOT || "/dsh", "workspace");
    const dshHome = process.env.SM75_DSH_ROOT || "/dsh";
    fs.mkdirSync(dshHome, {recursive:true,mode:0o755});
    fs.chmodSync(dshHome,0o755);
    for (const dir of [home, work]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.chownSync(dir, 1000, 1000);
      fs.chmodSync(dir, 0o700);
    }
    // Out-of-the-box plugin seeding: local plugins are installed as standard
    // profile packages (tgz + DSH plugin manager). A failure must not block the
    // engine: record a panel-visible warning and continue starting the harness.
    try {
      const seed = seedDshPlugins({ home, work, writeFile: writeHarnessFile });
      this.seedWarning = null;
      if (seed.seeded)
        console.log('[sm75-seed] 本地插件已按标准插件形态就绪（安装：' + (seed.installed.join(', ') || '无') +
          '；备份旧副本：' + (seed.backups.length || 0) + '）');
    } catch (error) {
      this.seedWarning = '本地插件播种/标准安装失败（dsh-firecrawl/dsh-mineru 可能需手动安装）：' + (error?.message || String(error));
      console.error('[sm75-seed] ' + this.seedWarning);
    }
    const config = managedHarnessConfig(p);
    const file = path.join(home, "settings.yaml");
    const { createRequire } = await import("node:module");
    const require = createRequire("/opt/harness/node_modules/anchor.cjs");
    const legacy = legacyHarnessConfig(file, config, require("yaml").parse);
    if (legacy) writeHarnessFile(file, JSON.stringify(legacy, null, 2));
    const overlay = path.join(home, "sm75-plugins.patch.json");
    writeHarnessFile(overlay, JSON.stringify(harnessPatch(config), null, 2));
    const dshArgs = [
      "/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js",
      "--profile",
      "web",
      "--patch",
      overlay,
      "--no-open",
      "--host",
      "127.0.0.1",
      "--port",
      String(process.env.SM75_HARNESS_PORT || 3085),
    ];
    const dshEnv = {
      DSH_HOME: home,
      HOME: work,
      DSH_TELEMETRY_DISABLED: "1",
      SM75_ENGINE_KEY: this.engineKey(),
      SM75_WORKBENCH_CONTROL_KEY: randomUUID(),
      CUDA_VISIBLE_DEVICES: "",
    };
    const child = await this.launchHarness(dshArgs, dshEnv, work);
    this.harness = { id: p.id, child, controlKey:dshEnv.SM75_WORKBENCH_CONTROL_KEY };
    child.once("exit", () => {
      if (this.harness?.child === child) this.harness = null;
    });
  }
  async harnessRequest(route, body) {
    const response = await fetch('http://127.0.0.1:'+(process.env.SM75_HARNESS_PORT || '3085')+route, {
      method:body === undefined ? 'GET' : 'POST',
      headers:{Authorization:'Bearer '+this.harness?.controlKey,'Content-Type':'application/json'},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}), signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw Error('工作台模型连接更新失败，请保留会话并重试');
    return response.json();
  }
  async assertHarnessIdle() {
    const state = await this.harnessRequest('/sm75/activity');
    if (state.busy) throw Error('工作台仍有任务运行，请等待或停止任务后切换模型');
  }
  async updateHarnessModel(p) {
    if (!this.harness) return;
    const config = managedHarnessConfig(p);
    await this.harnessRequest('/sm75/model',{...config,engineKey:this.engineKey()});
    this.harness.id = p.id;
  }
  async launchHarness(args, env, cwd) {
    // DSH can execute user tools. Never fall back to the manager's root identity.
    // Pass only its explicit environment, not management credentials inherited
    // from the container. The engine API key is intentionally included above.
    const childEnv = { ...env };
    for (const name of [
      "PATH", "LANG", "LC_ALL", "TZ", "NODE_EXTRA_CA_CERTS",
      // 搜索/文档后端的实例地址与凭据：由部署方经 GPUStack 模型实例环境变量注入，
      // 镜像内不预置任何内网地址或密钥，使用者填自己的。
      "SEARXNG_URL", "SEARXNG_BASE_URL",
      "FIRECRAWL_URL", "FIRECRAWL_API_KEY",
      "MINERU_URL", "MINERU_API_KEY",
    ])
      if (process.env[name] !== undefined) childEnv[name] = process.env[name];
    try {
      return await this.launch(
        "/usr/local/bin/node",
        args,
        childEnv,
        this.harnessLog(),
        { uid: 1000, gid: 1000, cwd, env: childEnv },
      );
    } catch (error) {
      if (error?.code === "EPERM")
        throw new Error(
          "DSH 无法切换到 UID/GID 1000；请检查容器降权能力和工作目录权限，禁止以 root 回退启动",
          { cause: error },
        );
      throw error;
    }
  }
  async stopHarness() {
    await this.terminate(this.harness?.child);
  }
  async close() {
    this.closing = true;
    if (this.starting) {
      await this.lmcache.stop();
      await this.startFinished;
    }
    if (this.supervisor) {
      const s = this.supervisor;
      this.supervisor = null;
      try {
        process.kill(-s.pid, "SIGINT");
        await this.terminate(s);
      } catch {}
    }
    await Promise.all([this.terminate(this.engine?.child), this.stopHarness()]);
    await this.lmcache.stop();
    if (this.cacheCleanup) await this.cacheCleanup;
  }
}
