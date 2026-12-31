import {preflightCpuKV} from './cpu-kv-resources.mjs';
import {isLMCacheEnabled} from './public/lmcache-config.js';
import {ManagedLMCache, preflightLMCache, lmcacheEnvironment} from './lmcache-runtime.mjs';
import { managedHarnessConfig, harnessPatch, legacyHarnessConfig } from "./harness-config.mjs";
import { defaultAccessFromProbe } from "./model-access.mjs";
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

// DSH 子进程环境：只透传显式 env＋具名白名单，外加 ipsenav-browser 的 IPSENAV_* 整个前缀
// （镜像/部署 ENV，如 IPSENAV_CHROME 指向预置 Chromium；插件 spawn 的 ipsenav serve 继承）。
// 不透传 SM75_* 等面板/管理凭据；其它未列名变量一律不带入。
export function harnessChildEnv(env, source = process.env) {
  const childEnv = { ...env };
  for (const name of [
    "PATH", "LANG", "LC_ALL", "TZ", "NODE_EXTRA_CA_CERTS",
    // 搜索/文档后端的实例地址与凭据：由部署方经 GPUStack 模型实例环境变量注入，
    // 镜像内不预置任何内网地址或密钥，使用者填自己的。
    "SEARXNG_URL", "SEARXNG_BASE_URL",
    "FIRECRAWL_URL", "FIRECRAWL_API_KEY",
    "MINERU_URL", "MINERU_API_KEY",
  ])
    // Q88/D5：显式 env（如 dshEnv.PATH 前置 runtime venv）优先，白名单只补缺省键。
    if (source[name] !== undefined && childEnv[name] === undefined) childEnv[name] = source[name];
  for (const name of Object.keys(source))
    if (name.startsWith("IPSENAV_") && source[name] !== undefined) childEnv[name] = source[name];
  return childEnv;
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
    // MODEL-SETTINGS：DSH 默认模型接入与设置页默认配置同源（引擎探针帧快照）。
    this.probeState = typeof options.probeState === "function" ? options.probeState : () => null;
    // PANEL-v32 §B：DSH sm75-local 按默认配置卡片（无卡 → null → managedHarnessConfig 占位回退旧 env 拼法）。
    this.cardAccess = typeof options.cardAccess === "function" ? options.cardAccess : null;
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
  // Q186：DSH sm75-local 请求走默认配置卡片（baseURL/models 同卡），key 必须同源取卡 apiKey
  // （服务端内存注入，不打印/不进日志）；无卡或无卡 key → 回退旧 engineKey()。
  harnessEngineKey() {
    try {
      const access = this.cardAccess ? this.cardAccess() : null;
      if (access && access.available && typeof access.apiKey === "string" && access.apiKey)
        return access.apiKey;
    } catch {}
    return this.engineKey();
  }
  // 供 managedHarnessConfig 使用的默认接入快照；PANEL-v32：优先默认配置卡片；未配置/不可用返回 null（占位回退旧 env 拼法）。
  defaultAccess() {
    try {
      if (this.cardAccess) {
        const card = this.cardAccess();
        return card && card.available ? card : null;
      }
      return defaultAccessFromProbe(this.probeState(), { env: process.env });
    } catch {
      return null;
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
  // W12：面板退役拉起引擎（R9）；vllm serve 启动与 P8 supervisor 拉起段删除，
  // harness/DSH 与 LMCache 所需的通用 launch/terminate 实现保留。
  async stop(p) {
    if (this.external) return;
    if (this.starting) throw Error("模型启动进行中");
    if (this.engine?.id !== p.id) return;
    await this.terminate(this.engine.child);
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
    // Q88/D5（设计 §5.3）：旧卷里 /dsh/home/profiles 可能是 root 属主 755（home 内唯一
    // root 目录），uid 1000 的 DSH 子进程无法在 profiles 下新建 profile/临时条目 →
    // 非递归修属主（不碰 web 内既有 1000 文件；幂等）。
    const profilesDir = path.join(home, "profiles");
    try {
      const st = fs.lstatSync(profilesDir);
      if (st.isDirectory() && st.uid === 0) {
        fs.chownSync(profilesDir, 1000, 1000);
        fs.chmodSync(profilesDir, 0o755);
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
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
    const config = managedHarnessConfig(p, this.defaultAccess());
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
    // Q88/D5：镜像内统一 Python runtime venv（PPT core 7＋office 4＋常用可选）前置到
    // harness PATH（office skill pythonEnvironment='user' 与 ppt_master_env 都命中它）；
    // DSH_INSTALL_DIR 指向镜像内 DSH 安装根（preset 生成器/升级自检的默认锚点）。
    const runtimeVenvBin = "/opt/sm75-workbench/dsh-runtime/venv/bin";
    const basePath = process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    const dshEnv = {
      DSH_HOME: home,
      HOME: work,
      DSH_INSTALL_DIR: "/opt/harness",
      PATH: basePath.split(path.delimiter).includes(runtimeVenvBin) ? basePath : runtimeVenvBin + path.delimiter + basePath,
      DSH_TELEMETRY_DISABLED: "1",
      SM75_ENGINE_KEY: this.harnessEngineKey(),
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
    const config = managedHarnessConfig(p, this.defaultAccess());
    await this.harnessRequest('/sm75/model',{...config,engineKey:this.harnessEngineKey()});
    this.harness.id = p.id;
  }
  async launchHarness(args, env, cwd) {
    // DSH can execute user tools. Never fall back to the manager's root identity.
    // Pass only its explicit environment, not management credentials inherited
    // from the container. The engine API key is intentionally included above.
    // Q164/A45 v30：harness 降权后只拿白名单 env，ipsenav 运行时靠 IPSENAV_*
    // （镜像 ENV IPSENAV_CHROME 等）——由 harnessChildEnv() 整前缀透传。
    const childEnv = harnessChildEnv(env, process.env);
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
    await Promise.all([this.terminate(this.engine?.child), this.stopHarness()]);
    await this.lmcache.stop();
    if (this.cacheCleanup) await this.cacheCleanup;
  }
}
