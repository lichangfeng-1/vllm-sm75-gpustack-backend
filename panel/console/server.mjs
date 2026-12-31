import { BenchLocal } from './benchlocal-native.mjs';
import {deleteRuntimeProfile,deletedBootProfile,persistProfiles} from './profile-delete.mjs';
import {thinkingCapabilities,normalizeOptions,digest} from './benchlocal-contract.mjs';
import {preflightCpuKV} from './cpu-kv-resources.mjs';
import {inferenceProfiles} from './inference-profiles.mjs';
import {applyRuntimeEnvironment, hasRuntimeOverrides} from './runtime-settings.mjs';
import {resolvedWindow} from './engine-ready.mjs';
import {modelFormat, createModelDraft, preflightModel, profileModelRoles, catalogModelRole} from './model-launch.mjs';
import {ManagedLMCache, preflightLMCache, lmcachePlan, lmcacheEnvironment, terminateLMCacheProcess} from './lmcache-runtime.mjs';
import {modelContext, retargetContextModel, argValue} from './public/context-config.js';
import { harnessVersion } from "./apply-branding.mjs";
import { harnessPath } from "./harness-config.mjs";
import { repairOpenInAppClient } from "./native-shell.mjs";
import { Attachments } from "./attachments.mjs";
import { Auth, equalSecret } from "./auth.mjs";
import { validateSampling } from "./sampling.mjs";
import { modelSamplingDefaults } from "./sampling-defaults.mjs";
import { deleteModelFiles } from "./model-delete.mjs";
import { OriginalTests, injectFrameAppearance } from "./original-tests.mjs";
import { chatConfig, chatThinkingCapabilities, modelMediaLimits } from "./chat-config.mjs";
import { readHardware } from "./hardware.mjs";
import { resolveChatTarget, connectionList, saveConnection, deleteConnection, probeConnection, connectionChatUrl, chatModelsResponse } from "./chat-models.mjs";
import { publicState, setActiveDefault, setActiveCustom, restoreActiveDefault } from "./model-access.mjs";
import { defaultAccessFromProbe, openAiRootUrl, openAiChatCompletionsUrl, benchModelContextFromTarget, targetUnavailableMessage } from "./model-access.mjs";
// PANEL-v32 §A/§B/§C/§D：配置卡片（唯一增删改入口）＋监控引擎自动跟随默认卡。
import { CARD_KIND, migrateConnectionsToCards, publicCard, listCards, defaultCard, saveCard, setDefaultCard, deleteCard, autoNoteCard, probeCardModels, resolveCardTarget, cardsPublicState } from "./model-cards.mjs";
import { discoverEngineForCard } from "./engine-discovery.mjs";
import { streamChat, openAiSseChunk } from "./llm-piai.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import {
  makeCommand,
  validateProfile,
  cacheLayout,
  recommend,
} from "./config.mjs";
import { liveSummary } from "./live-summary.mjs";
import { Telemetry } from "./telemetry.mjs";
import { Store, presets, applyPreset } from "./store.mjs";
import { Standalone, writeHarnessFile } from "./standalone.mjs";
import { searchModels } from "./model-search.mjs";
import { JobLedger } from "./job-ledger.mjs";
import { createEngineReport } from "./engine-report.mjs";
import { onboardingInfo } from "./engine-onboarding.mjs";
import { selectProbeFrame, listEngines, resolveEngine, requestedEngineId, liveSummaryFromProbe, hardwareFromProbe, powerFromProbe } from "./probe-summary.mjs";
import { syncPanelExtensions } from "./panel-version.mjs";
const exec = promisify(execFile),
  here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(
  process.env.SM75_CONSOLE_ROOT || path.join(here, "data"),
);
const dshRoot = process.env.SM75_DSH_ROOT || "/dsh";
fs.mkdirSync(root, { recursive: true, mode: 0o700 });
const store = new Store(root);
// W4 探针接收端：鉴权 env SM75_PROBE_TOKEN（与探针侧 SM75_PANEL_TOKEN 同值），last-known 落盘 root/probe-last/
const engineReport = createEngineReport({ root, token: process.env.SM75_PROBE_TOKEN || "" });
// PANEL-v32 §A：旧 model-connection → model-card 一次性迁移（幂等；旧记录原样保留不删）。
try {
  const migrated = migrateConnectionsToCards(store);
  if (migrated.migrated) console.log("[model-cards] migrated " + migrated.migrated + " model-connection -> model-card");
} catch (error) {
  console.error("[model-cards] migration failed:", error.message);
}
// W6a：顶栏/每卡优先探针帧；无探针数据返回 null → 旧路径原样不变。
// Q75 MULTI-ENGINE：有引擎时取解析出的当前引擎（env → 唯一 → 第一引擎），不混用其它引擎帧。
const probeSel = () => {
  const state = engineReport.getState();
  const resolved = resolveEngine(state, { env: process.env });
  if (resolved.error) return null;
  return selectProbeFrame(state, { engine_id: resolved.engine_id, env: process.env });
};
// Q75 MULTI-ENGINE：当前请求的引擎解析（body.engine_id > ?engine= > header x-sm75-engine > env > 唯一 > 第一引擎）。
// 显式指定不存在 → error="unknown_engine"（路由 404/400，不回退其它引擎）；无任何引擎上报 → error="no_engine"（旧本机兜底路径）。
function requestEngine(req, payload) {
  const state = engineReport.getState();
  const requested = requestedEngineId(req, payload);
  const resolved = resolveEngine(state, { engine_id: requested || undefined, env: process.env });
  return { state, requested, ...resolved };
}
function engineMetaOf(state, engine_id) {
  return listEngines(state).find((e) => e.engine_id === engine_id) || null;
}
const probeFor = (engineId) =>
  selectProbeFrame(engineReport.getState(), { engine_id: engineId, env: process.env });
const unknownEngine = (res, eng) =>
  json(res, { error: "engine_not_found", engine_id: eng.engine_id || null, engines: (eng.engines || []).map((e) => e.engine_id) }, 404);
// SM75_EXTENSIONS enables baked test extensions on first boot; users can still
// toggle them in the panel afterwards. SM75_EXTENSIONS_FORCE=1 additionally
// re-enables an extension that was explicitly disabled (off by default).
const requestedExtensions = new Set(
  String(process.env.SM75_EXTENSIONS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean),
);
const forceExtensions =
  String(process.env.SM75_EXTENSIONS_FORCE || "") === "1";
const bundledExtensions = path.join(path.dirname(here), "extensions");
// W5 PANEL_VERSION 同步门：镜像版本变化时备份并刷新 root/extensions；无版本文件时 no-op。
syncPanelExtensions({ root, bundledExtensions });
for (const type of ["speedtest", "sql"]) {
  if (!requestedExtensions.has(type)) continue;
  const current = store.get("extension", type);
  const src = path.join(bundledExtensions, type);
  const dst = path.join(root, "extensions", type);
  if (fs.existsSync(src) && !fs.existsSync(dst))
    fs.cpSync(src, dst, { recursive: true });
  if (!current || (forceExtensions && current.enabled !== true))
    store.put("extension", type, { ...(current || {}), enabled: true });
}
const benchStateDir = process.env.SM75_BENCH_VERIFIER_STATE_DIR || root;
function writeBenchEnabled(enabled) {
  try {
    fs.mkdirSync(benchStateDir, { recursive: true, mode: 0o700 });
    const file = path.join(benchStateDir, "benchlocal.enabled");
    fs.writeFileSync(file + ".tmp", enabled ? "1\n" : "0\n", { mode: 0o644 });
    fs.renameSync(file + ".tmp", file);
  } catch (error) {
    console.error("benchlocal flag:", error.message);
  }
}
const benchExtensionEnabled = String(process.env.SM75_EXTENSIONS || "")
  .split(",")
  .map((name) => name.trim())
  .includes("benchlocal");
writeBenchEnabled(
  benchExtensionEnabled &&
    (store.get("extension", "benchlocal") || { enabled: true }).enabled !== false,
);
const secretPath = path.join(root, "key");
const existingInstall = fs.existsSync(secretPath);
const auth = new Auth(root, {
  ttlSeconds: Number(process.env.SM75_SESSION_TTL_SECONDS || 43200),
  trustedProxies: (process.env.SM75_TRUSTED_PROXIES || "")
    .split(",")
    .filter(Boolean),
});
const key = auth.key;
const externalEngineUrl = String(process.env.SM75_ENGINE_URL || "").trim().replace(/\/+$/, "");
const accessFile = path.join(root, "api-access.json");
// T2.6：external（GPUStack 托管）形态下面板不对外供 OpenAI API、也不管理引擎 Key，
// 不创建/改写 api-access.json；已存在的历史文件保留不删，端点由下方 external 守卫拒绝。
if (!externalEngineUrl) {
  if (!fs.existsSync(accessFile))
    fs.writeFileSync(
      accessFile,
      JSON.stringify({
        key: existingInstall ? key : crypto.randomBytes(32).toString("base64url"),
      }),
      { mode: 0o600, flag: "wx" },
    );
  // Match standard Docker's credential setting once at startup. Subsequent
  // changes in the panel remain effective until the container restarts.
  if (process.env.VLLM_API_KEY) {
    const suppliedKey = process.env.VLLM_API_KEY;
    if (suppliedKey.length < 8 || suppliedKey.length > 512 || /[\s\x00-\x1f]/.test(suppliedKey))
      throw Error("VLLM_API_KEY 需要 8–512 位且不含空白");
    fs.writeFileSync(accessFile + '.tmp', JSON.stringify({key:suppliedKey}), {mode:0o600});
    fs.renameSync(accessFile + '.tmp', accessFile);
  }
}
// GPUStack owns the engine process: the panel started by panel-sidecar.py must
// observe that engine instead of launching one of its own.
const externalEngine = (() => {
  const url = externalEngineUrl;
  if (!url) return null;
  let args = [];
  try { args = JSON.parse(process.env.SM75_ENGINE_ARGS || "[]"); } catch {}
  if (!Array.isArray(args)) args = [];
  args = args.filter((a) => typeof a === "string");
  const modelPath = String(process.env.SM75_ENGINE_MODEL_PATH || "");
  if (!args.length && modelPath)
    args = [modelPath, ...(process.env.SM75_ENGINE_MODEL
      ? ["--served-model-name", process.env.SM75_ENGINE_MODEL] : [])];
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const model = String(
    process.env.SM75_ENGINE_MODEL || (args[0] ? path.basename(args[0]) : "model"),
  );
  return {
    id: "gpustack-external",
    url,
    model,
    port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
    key: String(process.env.SM75_ENGINE_KEY || ""),
    args,
    profile: {
      id: "gpustack-external",
      name: "GPUStack 托管 · " + model,
      backend: "native",
      port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
      args,
      image: String(process.env.SM75_ENGINE_IMAGE || ""),
      // GPUStack 托管引擎的容器默认以 POWER_MODE=pstate 运行 P-State 监督器，
      // 探针上报的 power.mode 同为 pstate；validateProfile 接受 pstate|off（sleep 已退役），
      // 且 P8 控件显隐判据要求 power.mode==="pstate"，故此处不得写 "off"。
      power: { mode: "pstate" },
      managed: "gpustack",
    },
  };
})();
const isExternalProfile = (p) => !!externalEngine && p?.id === externalEngine.id;
// v54：独立面板·无引擎形态（未设 SM75_ENGINE_URL 且非单容器）不再把 standalone 置 null：
// 仍需 Standalone 承载工作台（/api/harness/* 不再落 409 兜底）；不得创建 gpustack-external 假引擎。
const singleContainer = process.env.SM75_SINGLE_CONTAINER === "1";
const independentPanel = !singleContainer && !externalEngine;
const standalone = new Standalone(root, key, {
  // 单容器形态优先（沿用旧优先级：SM75_SINGLE_CONTAINER=1 时不挂 externalEngine）。
  ...(singleContainer ? {} : externalEngine ? { externalEngine } : {}),
  onEngineChange: () => syncEngineKeyFile(),
  probeState: () => engineReport.getState(),
  cardAccess: cardAccessForHarness,
});
const configuredEngineKey = () => {
  try {
    const k = JSON.parse(
      fs.readFileSync(path.join(root, "api-access.json"), "utf8"),
    ).key;
    return k || key;
  } catch {
    return key;
  }
};
const engineKey = () => externalEngine?.key || standalone?.engine?.apiKey || configuredEngineKey();
const syncEngineKeyFile = () => {
  try {
    const file = path.join(root, "engine-key.current");
    fs.writeFileSync(file + ".tmp", engineKey(), {mode: 0o600});
    fs.renameSync(file + ".tmp", file);
  } catch {}
};
syncEngineKeyFile();
// 旧镜像的 /opt/harness 里 open-in-app client.js 曾被 native-shell 改写成
// `/harness-ui/open-in-app/...`，在 /harness-ui/ iframe 文档下解析成
// /harness-ui/harness-ui/... → 404；启动时幂等修复（文件不存在/只读则跳过）。
// 新镜像（native-shell 不再加前缀）本调用为 no-op。
repairOpenInAppClient("/opt/harness/node_modules");
// PANEL-v32 §B：统一解析源＝默认卡（3 测试页选卡时传 cardId）；无卡 → available:false, reason:"unconfigured"。
function activeOpenAiTarget(cardId) {
  return resolveCardTarget(store, { cardId: cardId || undefined });
}
// Q181 R2：GPUStack 管理 API＝可选配置（显式 env SM75_GPUSTACK_API_URL/KEY，缺省不启用）；
// 红线：不得用默认卡（OpenAI 兼容 baseUrl）的 origin 当管理 API，也不拿卡 key 当管理凭据。
function gpuStackManagementApi() {
  const baseUrl = String(process.env.SM75_GPUSTACK_API_URL || "").trim();
  if (!baseUrl) return null;
  return { baseUrl, apiKey: String(process.env.SM75_GPUSTACK_API_KEY || "").trim() };
}
function cardAccessForHarness() {
  const t = activeOpenAiTarget();
  // Q186：apiKey 仅服务端内存注入 DSH（sm75-local 的 SM75_ENGINE_KEY）；绝不进 /api/session 等响应/日志。
  return t.available
    ? { available: true, baseUrl: t.baseUrl, models: [t.model], name: t.name, hasKey: t.hasKey, apiKey: t.apiKey || "" }
    : null;
}
const originalTests = new OriginalTests(root, store, engineKey, {
  engineUrl: externalEngine?.url || "",
  external: !!externalEngine,
  activeTarget: () => activeOpenAiTarget(),
  activeTargetFor: (engineId, cardId) => activeOpenAiTarget(cardId || undefined),
});
const benchLocal = new BenchLocal(root);
const attachments = new Attachments(root);
const profilesPath = path.join(root, "profiles.json");
let profiles = fs.existsSync(profilesPath)
  ? JSON.parse(fs.readFileSync(profilesPath))
  : [];
if (externalEngine)
  profiles = [externalEngine.profile, ...profiles.filter((p) => p.id !== externalEngine.id)];
const withExternal = (list) =>
  externalEngine
    ? [externalEngine.profile, ...list.filter((p) => p.id !== externalEngine.id)]
    : list;
const ledger = new JobLedger(store),
  jobs = ledger.jobs;
let locks = new Set(),
  native = new Map();
const nativeCaches = new Map();
const pendingStarts = new Set();
let shuttingDown = false;
const history = new Map();
const historyNum = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 ? n : fallback; };
const HISTORY_RETENTION_H = historyNum("SM75_HISTORY_RETENTION_H", 24) > 0 ? historyNum("SM75_HISTORY_RETENTION_H", 24) : 24;
const HISTORY_SAMPLE_MS = process.env.SM75_HISTORY_SAMPLE_MS === "0" ? 0 : Math.max(200, historyNum("SM75_HISTORY_SAMPLE_MS", 2000));
const HISTORY_MAX_BYTES = historyNum("SM75_HISTORY_MAX_BYTES", 48 * 1024 * 1024) || 48 * 1024 * 1024;
const HISTORY_SAVE_MS = historyNum("SM75_HISTORY_SAVE_MS", 30000);
// v47：监控时序按引擎滚动沉淀（默认保留 24h；最近 15min 全量，更早 2min 桶降采样；48MB 上限；重启从 metrics/<id>.json 恢复）。
const telemetry = new Telemetry(path.join(root, "metrics"), {
  retentionMs: HISTORY_RETENTION_H * 3600 * 1000,
  maxBytes: HISTORY_MAX_BYTES,
  saveMs: HISTORY_SAVE_MS,
});
const host = process.env.SM75_CONSOLE_HOST || "127.0.0.1",
  port = Number(process.env.SM75_CONSOLE_PORT || 1616);
const harnessName = "sm75-v015-test-harness",
  harnessPort = Number(process.env.SM75_HARNESS_PORT || 3085),
  proxyPort = Number(process.env.SM75_HARNESS_PROXY_PORT || 1617); // 1617 not listened by design: harness UI is served via in-process bridge.emit() on 1615
let harnessCookie = "",
  harnessAuthTask = null;
async function nativeHarnessCookie() {
  if (harnessCookie) return harnessCookie;
  if (!harnessAuthTask)
    harnessAuthTask = (async () => {
      const log = standalone
        ? {
            stdout: fs.existsSync(standalone.harnessLog())
              ? fs.readFileSync(standalone.harnessLog(), "utf8")
              : "",
            stderr: "",
          }
        : await docker(["logs", "--tail", "80", harnessName]);
      const tokens = [
        ...(log.stdout + log.stderr).matchAll(/[?&]token=([A-Za-z0-9_-]+)/g),
      ];
      const token = tokens.at(-1)?.[1];
      if (!token) throw Error("Harness 尚未就绪");
      const r = await fetch(
        `http://127.0.0.1:${harnessPort}/?token=${encodeURIComponent(token)}`,
        { redirect: "manual", signal: AbortSignal.timeout(5000) },
      );
      harnessCookie = r.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      if (!harnessCookie) throw Error("Harness 认证握手未完成");
      return harnessCookie;
    })().finally(() => (harnessAuthTask = null));
  return harnessAuthTask;
}
const json = (res, data, code = 200) => {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
};
async function body(req, limit=1_000_000) {
  const chunks=[];let bytes=0;
  for await (const c of req) {
    bytes+=c.length;chunks.push(c);
    if (bytes > limit) throw Error("请求过大");
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || "{}");
}
const equal = equalSecret;
function logged(req) {
  return !!auth.principal(req);
}
function save(next=profiles) {
  persistProfiles(profilesPath, next.filter((p) => !isExternalProfile(p)));
}
function profile(id) {
  const p = profiles.find((p) => p.id === id);
  if (!p) throw Error("配置不存在");
  return p;
}
const docker = (args) =>
  exec("docker", args, { maxBuffer: 4 * 1024 * 1024, timeout: 15000 });
async function inspect(name) {
  try {
    return JSON.parse((await docker(["inspect", name])).stdout)[0];
  } catch {
    return null;
  }
}
async function managed(id) {
  const name = makeCommand(profile(id), key).name,
    c = await inspect(name);
  if (c && c.Config.Labels?.["sm75.managed"] !== "v015-candidate")
    throw Error("拒绝操作非候选容器");
  return { name, c };
}
function launchJob(
  kind,
  bin,
  args,
  env = {},
  container = null,
  download = null,
) {
  const j = ledger.create(kind, { container, download });
  const c = spawn(bin, args, {
    env: { ...process.env, ...env },
    windowsHide: true,
  });
  j.child = c;
  j.command = { bin, args, env };
  const record = (d) => {
    j.log = (j.log + d.toString()).slice(-64000);
    ledger.persist(j);
  };
  c.stdout.on("data", record);
  c.stderr.on("data", record);
  c.on("error", (e) => {
    j.state = "failed";
    j.finished = Date.now();
    record(e.message);
  });
  c.on("close", (code) => {
    j.exitCode = code;
    if (j.state !== "cancelled") j.state = code === 0 ? "complete" : "failed";
    if (code === 0 && j.state === "complete" && j.download?.destination) {
      try {
        store.registerModel(j.download.destination, j.download.repo);
      } catch (e) {
        j.state = "failed";
        record(e.message);
      }
    }
    j.finished = Date.now();
    ledger.persist(j);
  });
  return j.id;
}
async function launchDownload(repo, provider, options = {}) {
  if (locks.has("model-delete")) throw Error("模型删除进行中");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || ""))
    throw Error("模型 ID 应为 owner/name");
  if (!["huggingface", "modelscope"].includes(provider))
    throw Error("请选择下载源");
  const duplicate = [...jobs.values()].find(
    (j) =>
      j.kind === "download" &&
      j.state === "running" &&
      j.download?.repo === repo &&
      j.download?.provider === provider,
  );
  if (duplicate) return { id: duplicate.id };
  const modelRoot = options.modelRoot || store.settings().modelRoot;
  fs.mkdirSync(modelRoot, { recursive: true });
  const destination = path.join(modelRoot, provider, repo.replace("/", "--"));
  fs.mkdirSync(destination, { recursive: true });
  const py =
    provider === "modelscope"
      ? "from modelscope import snapshot_download; snapshot_download(model_id=repo,local_dir=dest)"
      : "from huggingface_hub import snapshot_download; snapshot_download(repo_id=repo,local_dir=dest)";
  const script = `import sys\nrepo=sys.argv[1]\ndest='/downloads/'+repo.replace('/','--')\n${py}`;
  if (standalone) {
    const localScript = script.replace(
      "dest='/downloads/'+repo.replace('/','--')",
      "dest=sys.argv[2]",
    );
    const sdkRoot = path.join(modelRoot, ".sdk-cache");
    const id = launchJob(
      "download",
      "python3",
      ["-c", localScript, repo, destination],
      {
        HF_HOME: path.join(sdkRoot, "huggingface"),
        HF_HUB_CACHE: path.join(sdkRoot, "huggingface", "hub"),
        HF_XET_CACHE: path.join(sdkRoot, "huggingface", "xet"),
        MODELSCOPE_CACHE: path.join(sdkRoot, "modelscope"),
      },
      null,
      { repo, provider, modelRoot, destination },
    );
    return { id };
  }
  const container = "sm75-v015-test-download-" + crypto.randomUUID();
  await docker([
    "create",
    "--rm",
    "--name",
    container,
    "--label",
    "sm75.managed=v015-candidate",
    "--volume",
    `${modelRoot}:/downloads`,
    "--entrypoint",
    "python3",
    "vllm-sm75:v0.1.7-beta2",
    "-c",
    script,
    repo,
  ]);
  const id = launchJob(
    "download",
    "docker",
    ["start", "--attach", container],
    {},
    container,
    { repo, provider, modelRoot, destination },
  );
  return { id };
}
// Q115-②：按上游 v0.2.1 chatMediaInfo() 形态输出模态与媒体上限（面板/前端共用）。
function chatMediaInfo(p) {
  const mediaLimits = modelMediaLimits(p);
  return {
    modalities: {
      text: true,
      image: mediaLimits.allowImage,
      video: mediaLimits.allowVideo,
      audio: false,
    },
    mediaLimits,
  };
}
const activeMediaProfile = () =>
  (externalEngine && profiles.find((x) => x.id === externalEngine.id)) ||
  standalone?.engine?.profile ||
  null;
let hardwareSnapshot = null,
  hardwareAt = 0,
  hardwarePending = null;
async function hardware(p2p = false) {
  if (!p2p && hardwareSnapshot && Date.now() - hardwareAt < 3000)
    return hardwareSnapshot;
  if (!p2p && hardwarePending) return hardwarePending;
  const read = async () => {
    // Q115-①：本机硬件兜底改为上游 v0.2.1 移植版 hardware.mjs（纯 Node，零 Python/pynvml）。
    // 无 nvidia-smi/sm75-rt 时 graceful 返回 available:false/gpus:[]，不再调用 hardware.py（该文件保留为旧件）。
    const result = await readHardware({ p2p });
    if (!p2p) {
      hardwareSnapshot = result;
      hardwareAt = Date.now();
    }
    return result;
  };
  if (p2p) return read();
  hardwarePending = read();
  try {
    return await hardwarePending;
  } finally {
    hardwarePending = null;
  }
}
async function gpu() {
  try {
    return (await hardware()).gpus;
  } catch {
    return [];
  }
}
async function externalEngineStatus() {
  // W12：探针心跳主判据（新鲜帧按 engine.up）；无探针→仅可选 /health 兜底，不再硬依赖
  const _pe = probeSel();
  if (_pe && _pe.frame && !_pe.entry?.stale)
    return _pe.frame.engine?.up === true
      ? { running: true, phase: "ready", state: "running" }
      : { running: false, phase: "stopped", state: "stopped" };
  try {
    const r = await fetch(externalEngine.url + "/health", {
      signal: AbortSignal.timeout(2500),
    });
    if (r.ok) return { running: true, phase: "ready", state: "running" };
    if (r.status === 503) return { running: true, phase: "loading", state: "starting" };
  } catch {}
  let alive = false;
  try {
    const cmd = fs.readFileSync("/proc/1/cmdline", "utf8").replace(/\0/g, " ");
    alive = /(^|[\/ ])vllm( |$)/.test(cmd);
  } catch {}
  return alive
    ? { running: true, phase: "loading", state: "starting" }
    : { running: false, phase: "stopped", state: "stopped" };
}
async function status(p) {
  if (isExternalProfile(p)) return externalEngineStatus();
  if (standalone) return standalone.status(p);
  if (p.backend === "native")
    return { running: native.has(p.id), name: makeCommand(p, key).name };
  const { name, c } = await managed(p.id);
  return {
    name,
    running: !!c?.State.Running,
    state: c?.State.Status || "not-created",
  };
}
function endpoint(p) {
  return isExternalProfile(p) ? externalEngine.url : `http://127.0.0.1:${p.port}`;
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function waitHarnessReady() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const cookie = await nativeHarnessCookie();
      if (standalone) {
        const response = await fetch(`http://127.0.0.1:${harnessPort}/sm75/ready`, {
          headers: {cookie}, signal: AbortSignal.timeout(5000),
        });
        if (!response.ok || !(await response.json()).ready) throw Error("Harness model setup pending");
      }
      return;
    } catch {
      await sleep(500);
    }
  }
  throw Error("Harness 启动未就绪，请查看日志后重试");
}
function unifiedProfile(input) {
  const p = structuredClone(input);
  if (standalone) {
    // external profile 的 cacheRoot 仍需补齐（validateProfile 要求绝对缓存根目录），
    // 但端口与监听参数由 GPUStack/externalEngine 管理，不得强改 8000（T2.6）。
    p.cacheRoot = store.settings().cacheRoot;
    if (!isExternalProfile(p)) {
      p.port = 8000;
      const args = p.args;
      for (const [flag, value] of [
        ["--host", "0.0.0.0"],
        ["--port", "8000"],
      ]) {
        const i = args.indexOf(flag);
        if (i >= 0) args[i + 1] = value;
        else args.push(flag, value);
      }
    }
  }
  return p;
}
const weightSizeCache = new Map();
function weightGiB(dir) {
  try {
    const real = fs.realpathSync(dir),
      st = fs.statSync(real),
      hit = weightSizeCache.get(real);
    if (hit && hit.mtime === st.mtimeMs) return hit.gib;
    let total = 0;
    const walk = (d, depth) => {
      if (depth > 5) return;
      let ents;
      try {
        ents = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        if (e.name === ".git") continue;
        const fp = path.join(d, e.name);
        if (e.isDirectory()) walk(fp, depth + 1);
        else if (/\.(safetensors|bin|pt|pth|gguf|onnx)$/i.test(e.name)) {
          try {
            total += fs.statSync(fp).size;
          } catch {}
        }
      }
    };
    walk(real, 0);
    const gib = Math.round((total / 2 ** 30) * 10) / 10;
    weightSizeCache.set(real, { mtime: st.mtimeMs, gib });
    return gib;
  } catch {
    return null;
  }
}
function modelCatalog() {
  const found = new Map();
  const referencedRoles = profileModelRoles(profiles);
  const add = (dir, name, format, role = "main") => {
    try {
      const actual = fs.realpathSync(dir),
        file = path.join(actual, "config.json");
      if (!fs.existsSync(file)) return;
      const cfg = JSON.parse(fs.readFileSync(file));
      const quant = String(cfg.quantization_config?.quant_method || "");
      const detected = modelFormat(cfg);
      const kind = detected;
      const old = found.get(actual);
      found.set(actual, {
        ...old,
        id: crypto
          .createHash("sha256")
          .update(actual)
          .digest("hex")
          .slice(0, 16),
        name: name || old?.name || path.basename(actual),
        path: dir,
        format: kind,
        modelType: cfg.model_type,
        context: modelContext(cfg),
        weightGiB: weightGiB(actual),
        role: catalogModelRole(actual, referencedRoles, old?.role, role),
      });
    } catch {}
  };
  for (const p of profiles) {
    add(p.args[0], null, p.format);
    try {
      const spec = JSON.parse(argValue(p.args, "--speculative-config", "{}"));
      if (spec.model) add(spec.model, null, null, "draft");
    } catch {}
  }
  for (const m of store.list("model")) add(m.path, m.name, m.format, m.role);
  const root = store.settings().modelRoot;
  fs.mkdirSync(root, { recursive: true });
  for (const d of fs.readdirSync(root, { withFileTypes: true }))
    if (d.isDirectory()) add(path.join(root, d.name));
  return [...found.values()];
}
// W12：面板退役拉起引擎/切模型（R9：引擎由 GPUStack 或独立启动脚本起停；探针自行上报）
async function start(p) {
  throw Error("面板不再拉起引擎；启停由 GPUStack 或引擎独立启动脚本负责");
}

async function stop(p) {
  throw Error("面板不再停止引擎；启停由 GPUStack 或引擎独立启动脚本负责");
}

async function proxyUrl(req, res, url, fetchHeaders, payload, onText) {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  const upstream = await fetch(url, {
    method: payload ? "POST" : "GET",
    headers: fetchHeaders,
    body: payload ? JSON.stringify(payload) : undefined,
    signal: abort.signal,
  });
  res.writeHead(upstream.status, {
    "Content-Type": upstream.headers.get("content-type") || "text/plain",
    "Cache-Control": "no-store",
  });
  const captured = onText ? [] : null;
  if (upstream.body)
    for await (const chunk of upstream.body) {
      if (captured) captured.push(Buffer.from(chunk));
      if (res.destroyed) break;
      res.write(chunk);
    }
  res.end();
  // v47：页面请求代理 /metrics 成功时同步记录时序（页面不开则由后台定时采样）。
  if (onText) { try { onText(Buffer.concat(captured).toString("utf8")); } catch {} }
}
async function proxy(req, res, p, suffix, payload, onText) {
  return proxyUrl(req, res, endpoint(p) + suffix, {
    Authorization: `Bearer ${engineKey()}`,
    "Content-Type": "application/json",
  }, payload, onText);
}
// A21 PANEL-MONFIX：监控指标源按选中引擎解析（/metrics、/monitor/spec_decode、/history）。
// 规则（不混引擎数据）：
// - 无任何引擎上报（no_engine）→ 旧主引擎路径 endpoint(p)＋engineKey()（单引擎/无探针旧行为不变）；
// - 未知引擎（unknown_engine）→ 调用方 404 engine_not_found，不回退其它引擎；
// - 选中引擎帧 model_access.baseUrl 可解析：
//     origin 与主引擎 endpoint(p) 相同 → 沿用 endpoint(p)＋Authorization engineKey()；
//     不同 origin（如 B 引擎）→ 该 origin，绝不回退 endpoint(p)（防止显示 A 数据）；
// - 选中引擎无 model_access.baseUrl：仅单引擎（旧行为）按主引擎处理；多引擎无法证明是主引擎 → unavailable（503），不混 A。
// 返回 { eng, error?, source: "main"|"origin"|"unavailable", base, origin, engine_id, keyed, hasKey?, message? }。
function metricsSourceForEngine(eng, p) {
  if (eng.error === "unknown_engine")
    return { eng, error: "unknown_engine", engine_id: eng.engine_id || null };
  const base = endpoint(p);
  let mainOrigin = "";
  try { mainOrigin = new URL(base).origin; } catch {}
  if (eng.error === "no_engine")
    return { eng, source: "main", base, origin: mainOrigin, engine_id: null, keyed: true };
  const selectedId = eng.engine_id;
  const frame = probeFor(selectedId)?.frame || null;
  const ma =
    frame && frame.model_access && typeof frame.model_access === "object" && !Array.isArray(frame.model_access)
      ? frame.model_access
      : null;
  let origin = "";
  try {
    const parsed = new URL(typeof ma?.baseUrl === "string" ? ma.baseUrl.trim() : "");
    if (["http:", "https:"].includes(parsed.protocol)) origin = parsed.origin;
  } catch {}
  const hasKey = !!ma?.hasKey;
  if (origin && mainOrigin && origin === mainOrigin)
    return { eng, source: "main", base, origin, engine_id: selectedId, keyed: true, hasKey };
  if (origin)
    return { eng, source: "origin", base: origin, origin, engine_id: selectedId, keyed: false, hasKey };
  if (listEngines(eng.state).length <= 1)
    return { eng, source: "main", base, origin: mainOrigin, engine_id: selectedId, keyed: true, hasKey };
  return {
    eng,
    source: "unavailable",
    base: "",
    origin: "",
    engine_id: selectedId,
    keyed: false,
    hasKey,
    message: `引擎 ${selectedId} 未上报指标源（model_access.baseUrl），无法定位指标端点；不回退主引擎数据`,
  };
}
function metricsSourceFor(req, p, payload) {
  return metricsSourceForEngine(requestEngine(req, payload), p);
}
function telemetryKeyFor(src, p) {
  if (!src || src.error) return null;
  if (src.source === "main" || src.source === "origin") return src.engine_id || p?.id || null;
  return null;
}
// A21 PANEL-MONFIX＋B1FIX(S1)：指标源请求头。主引擎 Key 只发主引擎 origin（src.keyed）；
// 不同 origin 一律不发 Authorization——面板没有该引擎的 Key，不能把主引擎 Key 外发（即使帧 model_access.hasKey=true）。
function metricsSourceHeaders(src, extra = {}) {
  const headers = { ...extra };
  if (src.keyed) headers.Authorization = `Bearer ${engineKey()}`;
  return headers;
}
// Q134-①（面板侧兜底）：探针帧未直报 ssd_kv/cacheHit 时从该引擎 /metrics 推导真实读数。
// 口径：前缀命中率=Σhits/Σqueries（进程启动以来累计，返回 cacheHitScope="metrics-cumulative" 供前端标注）；
// ssd 仅当 sm75_ssd_kv_used_bytes>0 时给出 {used_bytes}；无数据/失败一律 null——不造假值。
// 同源主引擎才发 engineKey；不同 origin 不发 Authorization（沿用 B1FIX 密钥口径）。TTL 15s 防 5s 轮询放大。
const probeMetricsCache = new Map();
function probeMetricSum(text, name) {
  let total = 0, seen = false;
  const re = new RegExp(
    "^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:\\{[^}]*\\})?\\s+([0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)",
    "gm",
  );
  for (const m of text.matchAll(re)) { total += Number(m[1]); seen = true; }
  return seen ? total : null;
}
async function probeMetricsFallback(engine_id, frame) {
  const hit = probeMetricsCache.get(engine_id);
  if (hit && Date.now() - hit.t <= 15000) return hit.r;
  const ma = frame && frame.model_access && typeof frame.model_access === "object" ? frame.model_access : null;
  let origin = "";
  try {
    const parsed = new URL(typeof ma?.baseUrl === "string" ? ma.baseUrl.trim() : "");
    if (["http:", "https:"].includes(parsed.protocol)) origin = parsed.origin;
  } catch {}
  let r = null;
  if (origin) {
    try {
      const headers = {};
      let mainOrigin = "";
      try {
        const base = externalEngine ? endpoint(externalEngine) : "";
        if (base) mainOrigin = new URL(base).origin;
      } catch {}
      if (origin === mainOrigin) headers.Authorization = `Bearer ${engineKey()}`;
      const rr = await fetch(origin + "/metrics", {
        headers, cache: "no-store", signal: AbortSignal.timeout(2500),
      });
      if (rr.ok) {
        const text = await rr.text();
        r = {
          ssd_used: probeMetricSum(text, "sm75_ssd_kv_used_bytes"),
          hits: probeMetricSum(text, "vllm:prefix_cache_hits_total"),
          queries: probeMetricSum(text, "vllm:prefix_cache_queries_total"),
        };
      }
    } catch {}
  }
  probeMetricsCache.set(engine_id, { t: Date.now(), r });
  return r;
}
function metricsSourceFailure(res, src, kind, detail) {
  return json(res, {
    error: `${kind}_source_unreachable`,
    engine_id: src.engine_id || null,
    source: src.origin || src.base || "",
    message: `引擎 ${src.engine_id || "主引擎"} 的指标源 ${src.origin || src.base || "未知"} 不可达：${detail}（不回退主引擎数据）`,
  }, 502);
}
// T2.7：模型连接非 openai-completions 协议（openai-responses / anthropic-messages / google-generative-ai）
// → 镜像内 DSH 同款 @earendil-works/pi-ai（llm-piai.mjs），归一事件写成 OpenAI chat.completion.chunk SSE；
// 前端快速会话按既有 OpenAI SSE 解析（app.js 不改）。openai-completions 保留旧直通（B9 实测基线）。
async function proxyPiAiChat(res, connection, modelId, body) {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  const meta = {
    id: "chatcmpl-" + crypto.randomUUID().replace(/-/g, ""),
    model: modelId,
    created: Math.floor(Date.now() / 1000),
  };
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
  };
  const events = streamChat(connection, modelId, body.messages || [], {
    signal: abort.signal,
    temperature: body.temperature,
    maxTokens: body.max_tokens,
  });
  try {
    for await (const ev of events) {
      if (res.destroyed) break;
      start();
      const frame = openAiSseChunk(ev, meta);
      if (frame) res.write(frame);
    }
    if (!res.destroyed) {
      start();
      res.write("data: [DONE]\n\n");
      res.end();
    }
  } catch (e) {
    const message = e?.message || String(e);
    if (!started) return json(res, { error: message }, 502);
    if (!res.destroyed) {
      res.write(openAiSseChunk({ type: "error", message }, meta));
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }
}
function customApiBase(url) {
  return String(url || "").trim().replace(/\/+$/, "").replace(/\/v1(\/(chat\/completions|models))?$/, "");
}
// MODEL-CONSUMERS：BenchLocal 上下文来自当前使用配置（active target），不再硬查引擎 /v1/models。
// default：url=探针 baseUrl 去 /v1、model=active.model、engineKey=active.apiKey/engineKey、profileName='GPUStack 引擎'；
// custom：url=连接 baseUrl 去 /v1、model=active.model、engineKey=连接 apiKey、profileName=连接名。
// 不可用/非 OpenAI 协议：requireReady=false 返回可读不可用上下文（available:false + message），true 时抛可读错误。
function cardNoteOf(cardId) {
  try {
    const card = cardId ? store.get(CARD_KIND, String(cardId).trim().toLowerCase()) : defaultCard(store);
    return String(card?.note || "").trim();
  } catch { return ""; }
}
// MODEL-CONSUMERS：BenchLocal 上下文统一来自配置卡片（默认卡或显式 cardId）；无卡 → unconfigured 可读提示。
async function benchModelContext(requireReady=false, cardId) {
  const target=activeOpenAiTarget(cardId||undefined);
  const isCard=!!(target.available&&target.source==="card");
  const engine=standalone?.engine;
  const p=engine?.profile||externalEngine?.profile||profiles.find(x=>x.id===engine?.id)||profiles.find(x=>x.id===store.settings().defaultProfile)||profiles[0]||null;
  let engineState=null;
  let capabilities={toggle:false,budget:false,reason:"配置卡片"};
  if(isCard)capabilities=p?thinkingCapabilities(p):{toggle:false,budget:false,reason:"请先启动当前模型"};
  let snapshot=null,identity=null,engineKeyForRun="";
  if(isCard&&requireReady){
    if(p)engineState=await status(p);
    const args=p?.args||[];
    let spec={},config={};
    try{spec=JSON.parse(argValue(args,"--speculative-config")||"{}");}catch{}
    try{config=JSON.parse(fs.readFileSync(path.join(args[0],"config.json"),"utf8"));}catch{}
    snapshot={engine:"vLLM 0.35.0 / SM75 v0.1.7",kv:argValue(args,"--kv-cache-dtype"),context:(p?resolvedWindow(p):undefined)??argValue(args,"--max-model-len"),
      tp:argValue(args,"--tensor-parallel-size"),quantization:argValue(args,"--quantization")||config.quantization_config?.quant_method||"auto",
      speculation:{method:spec.method||"none",tokens:spec.num_speculative_tokens||0,draft:spec.model?path.basename(spec.model):null}};
    identity=digest({config,modelName:target.model,snapshot,cardId:target.cardId});
    engineKeyForRun=target.apiKey||"";
  }
  const isCurrent=()=>{const t=activeOpenAiTarget(cardId||undefined);return !!(t.available&&t.provider===target.provider&&t.model===target.model&&t.baseUrl===target.baseUrl);};
  return benchModelContextFromTarget(target,{requireReady,profile:p,engineState,capabilities,snapshot,identity,engineKey:engineKeyForRun,isCurrent});
}
const server = http.createServer(async (req, res) => {
  try {
    if(await benchLocal.proxy.handle(req,res))return;
    if (!auth.networkAllowed(req)) return json(res, { error: "当前地址不在允许网段内" }, 403);
    const u = new URL(req.url, "http://local");
    if (u.pathname.startsWith("/brand/")) {
      const name = u.pathname.slice(7);
      if (!/^[a-z0-9.-]+$/i.test(name))
        return json(res, { error: "路径不存在" }, 404);
      const file = path.join(here, "branding", name);
      if (!fs.existsSync(file)) return json(res, { error: "路径不存在" }, 404);
      const type = name.endsWith(".svg")
        ? "image/svg+xml"
        : name.endsWith(".ico")
          ? "image/x-icon"
          : name.endsWith(".png")
            ? "image/png"
            : name.endsWith(".webmanifest")
              ? "application/manifest+json"
              : null;
      if (!type) return json(res, { error: "路径不存在" }, 404);
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(fs.readFileSync(file));
    }
    if (u.pathname.startsWith("/bench-app/")) {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      auth.track(req, res);
      if (!auth.originAllowed(req))
        return json(res, { error: "来源不匹配" }, 403);
      const m = u.pathname.match(/^\/bench-app\/(speedtest|sql)(\/.*)$/);
      if (!m) return json(res, { error: "路径不存在" }, 404);
      const eng = requestEngine(req);
      if (eng.error === "unknown_engine") return unknownEngine(res, eng);
      const p = profile(
        u.searchParams.get("profile") ||
          store.settings().defaultProfile ||
          profiles[0]?.id,
      );
      return await originalTests.handle(req, res, {
        type: m[1],
        suffix: m[2] + (u.search || ""),
        profile: p,
        ip: uHost(req),
        engineId: eng.error ? "" : eng.engine_id,
        cardId: String(u.searchParams.get("card") || "").trim(),
      });
    }
    if (u.pathname === "/dsh" || u.pathname === "/dsh/") {
      res.writeHead(308, {Location: "/" + u.search, "Cache-Control": "no-store"});
      return res.end();
    }
    // W4 探针接收端：report 走 Bearer（SM75_PROBE_TOKEN）不收 session，须在 harness bridge 转发与登录门之前挂载
    if (req.method === "POST" && (u.pathname === "/api/engine/v1/report" || u.pathname === "/console-api/engine/v1/report"))
      return engineReport.handleReport(req, res);
    if (req.method === "GET" && (u.pathname === "/api/engine/v1/state" || u.pathname === "/console-api/engine/v1/state")) {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      const state = engineReport.getState();
      const eng = requestEngine(req);
      const meta = eng.error ? null : engineMetaOf(state, eng.engine_id);
      res.setHeader("Cache-Control", "no-store");
      return json(res, {
        ...state,
        engine_list: eng.engines,
        selected: meta,
        selected_engine_id: eng.error ? null : eng.engine_id,
        selected_error: eng.error || null,
        requested_engine_id: eng.requested || null,
      });
    }
    // W9 命令入队：登录门内、双前缀，须在 harness bridge 整段转发 /api/* 之前挂载；白名单与 seconds 校验由 enqueue 保证
    if (req.method === "POST" && (u.pathname === "/api/engine/v1/command" || u.pathname === "/console-api/engine/v1/command")) {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      let payload = null;
      try {
        payload = await body(req, 64 * 1024);
      } catch {}
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return json(res, { error: "bad_json" }, 400);
      // Q75 MULTI-ENGINE：命令只入选中/指定引擎队列（body.engine_id > ?engine= > x-sm75-engine > env > 唯一 > 第一引擎），不广播。
      const _ce = requestEngine(req, payload);
      if (_ce.error)
        return json(res, { ok: false, error: _ce.error === "unknown_engine" ? "unknown_engine" : "no_engine", engine_id: _ce.engine_id || null }, 400);
      const eid = _ce.engine_id;
      const r = engineReport.enqueue(
        eid,
        String(payload.op || ""),
        payload.args && typeof payload.args === "object" ? payload.args : {},
      );
      return json(
        res,
        r.ok ? { ok: true, id: r.id, engine_id: eid } : { ok: false, error: r.error || "rejected" },
        r.ok ? 200 : 400,
      );
    }
    // Q76：添加引擎 / GPUStack 对接参数指引（登录门内；响应绝不含明文 token 与扩展密钥）。
    if (req.method === "GET" && (u.pathname === "/api/engine/onboarding" || u.pathname === "/console-api/engine/onboarding")) {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      const eng = requestEngine(req);
      const meta = eng.error ? null : engineMetaOf(engineReport.getState(), eng.engine_id);
      return json(res, onboardingInfo({
        req,
        env: process.env,
        engine: {
          id: (meta && meta.engine_id) || (eng.error ? "" : eng.engine_id) || "",
          model: (meta && meta.model) || "",
          runtime: (meta && meta.runtime) || "",
        },
      }));
    }
    // Q76：面板令牌明文仅在用户显式点按时返回（no-store；不写日志）。
    if (req.method === "GET" && (u.pathname === "/api/engine/onboarding/token" || u.pathname === "/console-api/engine/onboarding/token")) {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      const token = process.env.SM75_PROBE_TOKEN || "";
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      return json(res, token ? { token, available: true } : { token: "", available: false });
    }
    if (
      u.pathname.startsWith("/dsh/") ||
      u.pathname.startsWith("/harness-ui/") ||
      u.pathname.startsWith("/plugins/") ||
      u.pathname.startsWith("/assets/") ||
      ["/favicon.svg", "/manifest.webmanifest"].includes(u.pathname) ||
      u.pathname.startsWith("/api/")
    ) {
      return bridge.emit("request", req, res);
    }
    if (u.pathname.startsWith("/console-api/"))
      u.pathname = u.pathname.replace("/console-api/", "/api/");
    if (u.pathname === "/api/login" && req.method === "POST") {
      if (!auth.originAllowed(req))
        return json(res, { error: "来源不匹配" }, 403);
      const payload = await body(req),
        result = payload.username !== undefined
          ? await auth.loginAccount(payload.username, payload.password, req)
          : auth.login(payload.token, req);
      if (result.cookie) res.setHeader("Set-Cookie", result.cookie);
      if (result.status === 429) res.setHeader("Retry-After", "60");
      return json(
        res,
        result.status === 200
          ? { ok: true, expiresAt: result.expiresAt }
          : { error: result.error },
        result.status,
      );
    }
    if (u.pathname === "/api/session" && req.method === "GET") {
      const principal = auth.principal(req);
      const _mediaP = activeMediaProfile();
      // PANEL-v32 §E：engineModel 取探针 selected 引擎模型 / 默认配置卡片模型（不再取 env externalEngine.model）。
      const _seng = requestEngine(req);
      const _smeta = _seng.error ? null : engineMetaOf(engineReport.getState(), _seng.engine_id);
      const _scard = activeOpenAiTarget();
      return json(res, { authenticated: !!principal, principal, accountConfigured: !!auth.policy.account,
        externalEngine: !!externalEngine,
        independentPanel,
        engineModel: _smeta?.model || (_scard.available ? _scard.model : null),
        engineModelSource: _smeta?.model ? "probe" : (_scard.available ? "card" : null),
        // Q115-③：面板版本（SM75_PANEL_VERSION env 优先，回退 package.json）
        version: String(process.env.SM75_PANEL_VERSION || JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8")).version || ""),
        // Q115-②：模态/媒体上限（供版本徽标外的快速会话降级）
        ...(_mediaP ? chatMediaInfo(_mediaP) : {}) });
    }
    if (u.pathname === "/api/logout" && req.method === "POST") {
      if (!auth.originAllowed(req))
        return json(res, { error: "来源不匹配" }, 403);
      auth.revoke(auth.sessionId(req));
      res.setHeader("Set-Cookie", auth.cookie("", req, 0));
      return json(res, { ok: true });
    }
    if (u.pathname === "/api/session/stream" && req.method === "GET") {
      if (!logged(req)) return json(res, { error: "请先登录" }, 401);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
      });
      res.write('data: {"authenticated":true}\n\n');
      auth.track(req, res);
      const heartbeat = setInterval(() => {
        try {
          if (!auth.principal(req))
            res.end('data: {"authenticated":false}\n\n');
          else res.write(": keepalive\n\n");
        } catch {
          res.destroy();
        }
      }, 15000);
      heartbeat.unref();
      res.on("close", () => clearInterval(heartbeat));
      return;
    }
    if (
      u.pathname === "/console-ui" ||
      u.pathname === "/" ||
      u.pathname === "/app.js" ||
      u.pathname === "/api-access-ui.js" ||
      u.pathname === "/model-connections-ui.js" ||
      u.pathname === "/cards-ui.js" ||
      u.pathname === "/chat-stats.js" ||
      u.pathname === "/engine-onboarding-ui.js" ||
      u.pathname === "/engine-onboarding.mjs" ||
      u.pathname === "/benchlocal-native-ui.js" ||
      u.pathname === "/appearance-bootstrap.js" ||
      u.pathname === "/live-summary.js" ||
      u.pathname === "/context-config.js" ||
      u.pathname === "/lmcache-config.js" ||
      u.pathname === "/p2p-copy.js" ||
      u.pathname === "/style.css"
    ) {
      const f = {
        "/console-ui": "index.html",
        "/": "index.html",
        "/app.js": "app.js",
        "/api-access-ui.js": "api-access-ui.js",
        "/model-connections-ui.js": "model-connections-ui.js",
        "/cards-ui.js": "cards-ui.js",
        "/chat-stats.js": "chat-stats.js",
        "/engine-onboarding-ui.js": "engine-onboarding-ui.js",
        "/engine-onboarding.mjs": "../engine-onboarding.mjs",
        "/benchlocal-native-ui.js": "benchlocal-native-ui.js",
        "/appearance-bootstrap.js": "appearance-bootstrap.js",
        "/live-summary.js": "live-summary.js",
        "/context-config.js": "context-config.js",
        "/lmcache-config.js": "lmcache-config.js",
        "/p2p-copy.js": "p2p-copy.js",
        "/style.css": "style.css",
      }[u.pathname];
      res.writeHead(200, {
        "Content-Type": f.endsWith(".html")
          ? "text/html; charset=utf-8"
          : f.endsWith(".js") || f.endsWith(".mjs")
            ? "text/javascript"
            : "text/css",
        "Cache-Control": "no-store",
      });
      return res.end(fs.readFileSync(path.join(here, "public", f)));
    }
    if (!logged(req)) return json(res, { error: "请先登录" }, 401);
    auth.track(req, res);
    if (req.method !== "GET" && !auth.originAllowed(req))
      return json(res, { error: "来源不匹配" }, 403);
    if (u.pathname === "/api/attachments" && req.method === "POST") {
      const p = profile(u.searchParams.get("profile"));
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      const kindParam = String(u.searchParams.get("kind") || "").trim().toLowerCase();
      if (kindParam && kindParam !== "image" && kindParam !== "video") {
        return json(res, { error: "不支持的附件类型" }, 400);
      }
      const kind = kindParam === "video" || (!kindParam && contentType.startsWith("video/")) ? "video" : "image";
      const _lim = modelMediaLimits(p);
      if (kind === "video") {
        if (!_lim.allowVideo) return json(res, { error: "当前模型未启用视频输入" }, 422);
      } else if (!_lim.allowImage) {
        return json(res, { error: "当前模型未启用图片输入" }, 422);
      }
      try { return json(res, await attachments.upload(req,p.id,{ kind })); }
      catch(error) { return json(res,{error:error.message},400); }
    }
    const attachmentPath = u.pathname.match(/^\/api\/attachments\/([a-f0-9]{32})$/);
    if (attachmentPath && req.method === "GET") {
      try {
        const {meta,data}=attachments.read(attachmentPath[1]);
        res.writeHead(200,{"Content-Type":meta.mime,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"});
        return res.end(data);
      } catch { return json(res,{error:"附件不存在"},404); }
    }
    const b = req.method === "POST" ? await body(req,u.pathname==='/api/benchlocal/import'?25*1024*1024:1_000_000) : {};
    if (u.pathname === "/api/security") {
      if (req.method === "GET") return json(res, auth.securityInfo(req));
      if (req.method === "POST") {
        try { return json(res, await auth.updateSecurity(b, req)); }
        catch (error) { return json(res, { error: error.message }, 400); }
      }
      return json(res, { error: "方法不支持" }, 405);
    }
    if (u.pathname === "/api/workspace-file" && req.method === "GET") {
      const raw = (u.search.match(/[?&]path=([^&]*)/) || [])[1];
      const rel = raw ? decodeURIComponent(raw) : "";
      const roots = [path.join(dshRoot, "workspace") + "/", path.join(dshRoot, "home") + "/"];
      const abs = fs.realpathSync(
        path.normalize(rel.startsWith("/") ? rel : path.join(roots[0], rel)),
      );
      if (!roots.some((r) => abs.startsWith(r))) throw Error("路径不允许");
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile())
        throw Error("文件不存在");
      const st = fs.statSync(abs),
        name = path.basename(abs);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Content-Length": st.size,
        "Cache-Control": "no-store",
      });
      const stream = fs.createReadStream(abs);
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
      return;
    }
    if (u.pathname === "/api/benchlocal") {
      const _be = requestEngine(req, b);
      if (_be.error === "unknown_engine") return unknownEngine(res, _be);
      let setting=store.get("extension","benchlocal")||{enabled:true,presets:[]};
      if(req.method==="POST") {
        if(b.enabled!==undefined) {
          if(typeof b.enabled!=="boolean")throw Error("开关格式错误");
          if(!b.enabled&&benchLocal.busy)throw Error("请先停止BenchLocal测试");
          setting={...setting,enabled:b.enabled};
        }
        if(b.preset!==undefined) {
          const name=String(b.preset.name||'').trim();if(!name||name.length>100)throw Error('请输入1–100字的参数方案名称');
          const options=normalizeOptions({...b.preset.options,presetName:name},{toggle:true,budget:true});
          const item={name,options:{...options.generation,thinking:options.thinking,effort:options.effort,presetName:name}};
          const presets=(setting.presets||[]).filter(x=>x.name!==name);if(presets.length>=30)throw Error('参数方案最多保存30项');
          setting={...setting,presets:[...presets,item]};
        }
        store.put("extension","benchlocal",setting);
        if(b.enabled!==undefined)writeBenchEnabled(setting.enabled!==false);
      } else if(req.method!=="GET")return json(res,{error:"不支持的方法"},405);
      // PANEL-v32 §B：BenchLocal 可按选中卡片取上下文（?card=<id>，缺省默认卡）。
      const _blCard = String((req.method === "POST" ? b.card_id : u.searchParams.get("card")) || "").trim() || undefined;
      return json(res,{...benchLocal.catalog(),enabled:setting.enabled!==false,presets:setting.presets||[],currentModel:await benchModelContext(false,_blCard),
        cardId:_blCard||defaultCard(store)?.id||null, note:cardNoteOf(_blCard),
        engine_id:_be.engine_id||null,readiness:await benchLocal.readiness(),jobs:benchLocal.list(),activeId:benchLocal.active?.id||null});
    }
    if (u.pathname === "/api/benchlocal/models" && req.method === "POST") {
      // PANEL-v32 §B：从选中配置卡片（或默认卡）拉 /v1/models；无卡片时保留旧 url/key 手填形态（兼容）。
      const _blCardId = String(b.card_id || "").trim();
      if (_blCardId || (!b.url && defaultCard(store))) {
        const t = activeOpenAiTarget(_blCardId || undefined);
        if (!t.available) throw Error(targetUnavailableMessage(t));
        const rootUrl = openAiRootUrl(t.baseUrl);
        const response = await fetch(rootUrl + "/v1/models", {
          headers: t.apiKey ? { Authorization: "Bearer " + t.apiKey } : {},
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw Error("拉取模型失败：HTTP " + response.status);
        const data = await response.json();
        return json(res, {
          cardId: t.cardId,
          models: (Array.isArray(data.data) ? data.data : [])
            .map((item) => item.id)
            .filter(Boolean),
        });
      }
      const base = customApiBase(b.url);
      if (!/^https?:\/\//i.test(base)) throw Error("API 地址需以 http(s):// 开头");
      const key = String(b.key || "");
      const response = await fetch(base + "/v1/models", {
        headers: key ? { Authorization: "Bearer " + key } : {},
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw Error("拉取模型失败：HTTP " + response.status);
      const data = await response.json();
      return json(res, {
        models: (Array.isArray(data.data) ? data.data : [])
          .map((item) => item.id)
          .filter(Boolean),
      });
    }
    if (u.pathname === "/api/benchlocal/run" && req.method === "POST") {
      if((store.get("extension","benchlocal")||{enabled:true}).enabled!==true)throw Error("请先开启BenchLocal");
      if(locks.has("model-switch")||[...jobs.values()].some(j=>j.kind==="benchmark"&&j.state==="running"))throw Error("其他操作或测试正在运行");
      const _br = requestEngine(req, b);
      if (_br.error === "unknown_engine") return unknownEngine(res, _br);
      const custom = b.api && b.api.enabled ? b.api : null;
      if (custom) {
        const base = customApiBase(custom.url);
        const model = String(custom.model || "").trim();
        const key = String(custom.key || "");
        if (!/^https?:\/\//i.test(base) || !model)
          throw Error("自定义 API 需要地址和模型名称");
        const probe = await fetch(base + "/v1/models", {
          headers: key ? { Authorization: "Bearer " + key } : {},
          signal: AbortSignal.timeout(8000),
        });
        if (!probe.ok) throw Error("自定义 API 不可用：HTTP " + probe.status);
        return json(res, await benchLocal.start(b, {
          url: base,
          model,
          modelName: model,
          profileName: "自定义 API",
          profile: "custom-api",
          capabilities: { toggle: false, budget: false, reason: "自定义 API" },
          snapshot: {
            engine: "自定义 OpenAI 兼容 API",
            kv: "unknown",
            context: "unknown",
            tp: "unknown",
            quantization: "unknown",
            speculation: { method: "none", tokens: 0, draft: null },
          },
          identity: digest({ base, model }),
          engineKey: key,
          isCurrent: () => true,
        }));
      }
      // PANEL-v32 §B/§D：BenchLocal 运行统一走配置卡片（card_id 可指定选卡；缺省默认卡），
      // 上下文失败给统一未配置文案；note 随作业落盘供记录名「时间 · note · 题包」使用。
      const _blRunCard = String(b.card_id || "").trim() || undefined;
      const _blCtx = await benchModelContext(true, _blRunCard);
      return json(res, await benchLocal.start(b, { ..._blCtx, note: cardNoteOf(_blRunCard), cardId: _blRunCard || defaultCard(store)?.id || null }));
    }
    if (u.pathname === "/api/benchlocal/cancel" && req.method === "POST")return json(res,await benchLocal.cancel(b.id));
    if (u.pathname === "/api/benchlocal/result" && req.method === "GET")return json(res,benchLocal.detail(u.searchParams.get("id")));
    if (u.pathname === '/api/benchlocal/import' && req.method==='POST')return json(res,benchLocal.import(b.report));
    if (u.pathname === '/api/benchlocal/export' && req.method==='GET') {
      const id=u.searchParams.get('id'),format=u.searchParams.get('format')==='csv'?'csv':'json';
      return json(res,{filename:'BenchLocal-'+id+'.'+format,content:benchLocal.export(id,{format,detailed:u.searchParams.get('detailed')==='1'})});
    }
    if (u.pathname === "/api/benchmarks/extension") {
      const type = u.searchParams.get("type") === "sql" ? "sql" : "speedtest",
        dir = path.join(root, "extensions", type),
        manifest = path.join(dir, "manifest.json");
      let setting = store.get("extension", type) || { enabled: false };
      const installing = [...jobs.values()].find(
        (j) => j.kind === "benchmark-install-" + type && j.state === "running",
      );
      if (req.method === "POST") {
        if (typeof b.enabled !== "boolean") throw Error("开关格式错误");
        if (
          !b.enabled &&
          [...jobs.values()].some(
            (j) => j.kind === "benchmark" && j.state === "running",
          )
        )
          throw Error("请先取消正在运行的测试");
        setting = store.put("extension", type, { enabled: b.enabled });
        if (!b.enabled) originalTests.stop(type);
        if (b.enabled && !originalTests.ready(type) && !installing)
          launchJob("benchmark-install-" + type, "python3", [
            path.join(
              here,
              type === "sql"
                ? "install-sql-benchmark.py"
                : "install-benchmark.py",
            ),
            dir,
          ]);
      }
      return json(res, {
        ...setting,
        installed: originalTests.ready(type),
        installing: [...jobs.values()].some(
          (j) =>
            j.kind === "benchmark-install-" + type && j.state === "running",
        ),
        manifest: fs.existsSync(manifest)
          ? JSON.parse(fs.readFileSync(manifest))
          : null,
      });
    }
    if (u.pathname === "/api/benchmarks") {
      if (req.method === "POST") {
        const type = b.type === "sql" ? "sql" : "speedtest";
        if (!store.get("extension", type)?.enabled)
          throw Error("请先开启测速扩展");
        const extension = path.join(root, "extensions", type);
        if (!fs.existsSync(path.join(extension, "manifest.json")))
          throw Error("测速组件尚未部署完成");
        if (
          [...jobs.values()].some(
            (j) => j.kind === "benchmark" && j.state === "running",
          )
        )
          throw Error("已有测试正在运行");
        const p = profile(b.profile);
        if (!(await status(p)).running) throw Error("请先启动当前模型");
        if (
          type === "sql" &&
          (!Array.isArray(b.questions) ||
            !b.questions.length ||
            b.questions.length > 25 ||
            b.questions.some((x) => !Number.isInteger(x) || x < 1 || x > 25))
        )
          throw Error("SQL 题号范围 1–25");
        const lengths = type === "sql" ? [32] : b.lengths;
        if (
          !Array.isArray(lengths) ||
          !lengths.length ||
          lengths.length > 8 ||
          lengths.some((x) => !Number.isInteger(x) || x < 32 || x > 131072)
        )
          throw Error("输入长度范围 32–131072，最多 8 组");
        for (const [field, min, max] of [
          ["output", 16, 4096],
          ["concurrency", 1, 16],
          ["repeats", 1, 5],
          ["timeout", 30, 1800],
        ])
          if (!Number.isInteger(b[field]) || b[field] < min || b[field] > max)
            throw Error(field + " 超出范围");
        if (lengths.length * b.concurrency * b.repeats > 128)
          throw Error("单次最多 128 个请求");
        const ci = p.args.indexOf("--max-model-len"),
          context = Number(p.args[ci + 1]);
        if (
          ci >= 0 &&
          Number.isFinite(context) &&
          Math.max(...lengths) + b.output + 512 > context
        )
          throw Error("输入与输出超过配置上下文上限");
        const models = await fetch(endpoint(p) + "/v1/models", {
          headers: { Authorization: `Bearer ${engineKey()}` },
          signal: AbortSignal.timeout(5000),
        }).then((r) => r.json());
        const model = models.data?.[0]?.id;
        if (!model) throw Error("模型尚未就绪");
        const id = crypto.randomUUID(),
          dir = path.join(root, "benchmarks");
        fs.mkdirSync(dir, { recursive: true });
        const config = {
          id,
          type,
          questions: type === "sql" ? [...new Set(b.questions)] : undefined,
          profile: p.id,
          profileSnapshot: p,
          lengths,
          output: b.output,
          concurrency: b.concurrency,
          repeats: b.repeats,
          timeout: b.timeout,
          thinking: !!b.thinking,
          warmup: b.warmup !== false,
          model,
          url: endpoint(p) + "/v1/chat/completions",
          created: Date.now(),
          source: JSON.parse(
            fs.readFileSync(path.join(extension, "manifest.json")),
          ),
        };
        const file = path.join(dir, id + ".json");
        fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
        const job = launchJob(
          "benchmark",
          type === "sql" ? process.execPath : "python3",
          [
            path.join(
              here,
              type === "sql"
                ? "sql-benchmark-runner.mjs"
                : "benchmark-runner.py",
            ),
            extension,
            file,
          ],
          { SM75_BENCH_KEY: engineKey(), PYTHONUNBUFFERED: "1" },
        );
        store.put("benchmark", id, { ...config, job });
        return json(res, { id, job });
      }
      return json(
        res,
        store
          .list("benchmark")
          .sort((a, b) => b.created - a.created)
          .map((v) => {
            const f = path.join(
              root,
              "benchmarks",
              v.id + ".json.results.json",
            );
            return {
              ...v,
              state: jobs.get(v.job)?.state || "interrupted",
              results: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f)) : null,
            };
          }),
      );
    }
    if (u.pathname === "/api/model-search")
      return json(
        res,
        await searchModels(
          u.searchParams.get("provider"),
          u.searchParams.get("q"),
          u.searchParams.get("page") || 1,
        ),
      );
    if (["/api/api-access", "/api/api-access/reveal"].includes(u.pathname)) {
      // T2.6：GPUStack 托管形态下面板不提供对外接入，也不管理 GPUStack 引擎 Key。
      if (externalEngine)
        return json(res, {error:"GPUStack 托管形态请使用 GPUStack 的模型 API（面板不提供对外客户端接入）"},409);
      const saved = configuredEngineKey();
      const active = standalone?.engine?.apiKey;
      const details = {configured:!!saved, running:!!active, pending:!!active && active !== saved,
        port:profiles.find(p=>p.id===standalone?.engine?.id)?.port || 8000};
      if (u.pathname.endsWith('/reveal')) {
        if (req.method !== 'POST') return json(res,{error:'请使用查看或复制按钮'},405);
        if (b.source && !['current','saved'].includes(b.source)) return json(res,{error:'无效的密钥来源'},400);
        return json(res,{...details,key:b.source === 'saved' ? saved : active || saved});
      }
      if (req.method === "POST") {
        if (typeof b.key !== "string" || b.key.length < 8 || b.key.length > 512 || /[\s\x00-\x1f]/.test(b.key))
          throw Error("API Key 需要 8–512 位且不含空白");
        fs.writeFileSync(accessFile,JSON.stringify({key:b.key}),{mode:0o600});
        fs.chmodSync(accessFile,0o600);
        syncEngineKeyFile();
        return json(res,{configured:true,restartRequired:!!active && active !== b.key});
      }
      if (req.method !== 'GET') return json(res,{error:'请求方式不支持'},405);
      return json(res,details);
    }
    // T3.1/T3.2 模型连接（DSH 提供商形态）：设置可配第三方/自定义 OpenAI 兼容网关；
    // GET 合并 GPUStack 引擎 /v1/models 与已配置连接模型，POST 执行 save/delete/probe。Key 只写不读。
    if (u.pathname === "/api/chat-models") {
      if (req.method === "POST") {
        if (b.action === "delete")
          return json(res, { ...deleteConnection(store, b.id), providers: connectionList(store) });
        if (b.action === "probe") {
          const prev = store.get("model-connection", String(b.id || "").trim().toLowerCase());
          const apiKey = typeof b.apiKey === "string" && b.apiKey.trim()
            ? b.apiKey.trim() : prev?.apiKey;
          return json(res, { models: await probeConnection({ baseUrl: b.baseUrl || prev?.baseUrl, apiKey, api: b.api || prev?.api || "openai-completions" }) });
        }
        if (b.action === "save" || b.connection)
          return json(res, { saved: saveConnection(store, b.connection || b), providers: connectionList(store) });
        return json(res, { error: "未知操作" }, 400);
      }
      const connections = store.list("model-connection");
      // MODEL-CONSUMERS：引擎模型来源＝当前默认配置（探针 model_access.models）；默认不可用时不造假，连接模型照常列出。
      // Q75 MULTI-ENGINE：GET 按当前请求引擎解析（?engine= / x-sm75-engine），模型与 active 只来自该引擎，不混帧。
      const _che = requestEngine(req);
      if (_che.error === "unknown_engine") return unknownEngine(res, _che);
      // PANEL-v32 §B：有配置卡片时，快速会话模型下拉与 active 跟默认卡（仅默认卡模型，避免列了不可用选项）。
      if (listCards(store).length) {
        const _cpub = cardsPublicState(store);
        const _def = defaultCard(store);
        const _models = _def && _def.model
          ? [{
              value: _def.model,
              model: _def.model,
              label: _def.model + " · " + (_def.name || _def.id) + "（默认）",
              provider: "card",
              source: "card",
              cardId: _def.id,
            }]
          : [];
        return json(res, {
          models: _models,
          active: { mode: "card", cardId: _def?.id || null, provider: "card", model: _def?.model || null },
          activeValue: _def?.model || null,
          providers: connectionList(store),
          cards: _cpub.cards,
          defaultCardId: _cpub.defaultCardId,
          engine_id: _che.engine_id || null,
        });
      }
      const pub = publicState(engineReport.getState(), connections, store, { env: process.env, engine_id: _che.engine_id || undefined });
      return json(res, {
        ...chatModelsResponse({ defaultAccess: pub.default, active: pub.active, connections }),
        providers: connectionList(store),
        engine_id: _che.engine_id || null,
      });
    }
    // MODEL-SETTINGS：默认配置（来自引擎探针 model_access，只读）＋当前使用切换/恢复默认。
    // GET 返回 {default, connections, active}（绝不含 apiKey）；POST 按 action 校验并落盘。
    // Q75 MULTI-ENGINE：按当前请求引擎取 default；active 按引擎分键（active:<engine_id>），显式指定不存在 → 404。
    if (u.pathname === "/api/model-access") {
      const eng = requestEngine(req, b);
      if (eng.error === "unknown_engine") return unknownEngine(res, eng);
      const eid = eng.engine_id || undefined;
      // PANEL-v32 §A：响应同时带 legacy 字段（default/connections/active，旧测试/旧客户端兼容）
      // 与新配置卡片字段（cards/defaultCardId/cardDefault；cards 为唯一增删改入口，绝不含 apiKey）。
      const withCards = (extra = {}) => ({
        ...publicState(engineReport.getState(), store.list("model-connection"), store, { env: process.env, engine_id: eid }),
        ...cardsPublicState(store),
        engine_id: eid || null,
        ...extra,
      });
      const cardFail = (res, error) =>
        json(res, { error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status || 400);
      if (req.method === "POST") {
        const action = b.action;
        if (action === "save_card") {
          try {
            const saved = await saveCard(store, b.card || {}, { fetchImpl: fetch, frameState: engineReport.getState(), env: process.env });
            return json(res, withCards({ saved: publicCard(saved) }));
          } catch (error) { return cardFail(res, error); }
        }
        if (action === "set_default_card") {
          try { return json(res, withCards({ saved: setDefaultCard(store, b.id) })); } catch (error) { return cardFail(res, error); }
        }
        if (action === "delete_card") {
          try { return json(res, withCards({ deleted: deleteCard(store, b.id).deleted })); } catch (error) { return cardFail(res, error); }
        }
        if (action === "probe_card") {
          try {
            const prev = b.id ? store.get(CARD_KIND, String(b.id).trim().toLowerCase()) : null;
            const apiKey = typeof b.apiKey === "string" && b.apiKey.trim() ? b.apiKey.trim() : prev?.apiKey || "";
            const models = await probeCardModels({ baseUrl: b.baseUrl || prev?.baseUrl, apiKey, fetchImpl: fetch });
            return json(res, { models });
          } catch (error) { return cardFail(res, error); }
        }
        if (action === "auto_note_card") {
          try {
            const card = autoNoteCard(store, b.id, engineReport.getState(), { env: process.env });
            return json(res, withCards({ saved: publicCard(card) }));
          } catch (error) { return cardFail(res, error); }
        }
        if (action === "set_default") {
          setActiveDefault(store, { state: engineReport.getState(), env: process.env, model: b.model, engine_id: eid });
        } else if (action === "set_custom") {
          setActiveCustom(store, b.provider, b.model, { engine_id: eid });
        } else if (action === "restore_default") {
          // 兼容旧客户端保留（设置页 v32 已删「一键还原默认」按钮）；新模型接入唯一入口＝配置卡片。
          restoreActiveDefault(store, { engine_id: eid });
        } else {
          return json(res, { error: "未知操作" }, 400);
        }
        return json(res, withCards());
      }
      if (req.method !== "GET") return json(res, { error: "请求方式不支持" }, 405);
      return json(res, withCards());
    }
    // PANEL-v32 §C/§E：监控引擎自动跟随默认卡（或 ?card=<id>）：GPUStack /v2/model-routes → targets → instances
    // → 端口匹配探针帧；多活动行取第一个；401/不可达返回 ok:false（前端退回手动选择器并提示）。
    if (u.pathname === "/api/engine/auto" && req.method === "GET") {
      const cardId = String(u.searchParams.get("card") || "").trim().toLowerCase();
      const card = cardId ? store.get(CARD_KIND, cardId) : defaultCard(store);
      const result = await discoverEngineForCard(card, engineReport.getState(), { fetchImpl: fetch, timeoutMs: 3000, managementApi: gpuStackManagementApi() });
      return json(res, {
        cardId: card?.id || null,
        cardName: card?.name || "",
        cardModel: card?.model || "",
        ...result,
      });
    }
    if (u.pathname === "/api/settings") {
      return json(
        res,
        req.method === "POST"
          ? store.saveSettings(b, profiles)
          : {...store.settings(), runtimeEnvironment:store.get("startup", "environment")},
      );
    }
    if (u.pathname === "/api/templates") {
      if (req.method === "POST")
        return json(
          res,
          store.saveTemplate(b.name, validateProfile(b.profile), b.id),
        );
      return json(res, {
        recommended: [...presets,...inferenceProfiles().map(p=>({id:p.id,name:p.name,modelProfile:true}))],
        personal: store.list("template"),
      });
    }
    if (u.pathname === "/api/templates/apply" && req.method === "POST")
      return json(res, { args: applyPreset(b.args, b.id) });
    if (u.pathname === "/api/sampling") {
      const data = store.get("sampling", "main") || {
        templates: [],
        models: {},
      };
      if (req.method === "POST") {
        if (b.action === "template") {
          if (
            typeof b.name !== "string" ||
            !b.name.trim() ||
            b.name.length > 80
          )
            throw Error("填写模板名称（最多 80 字）");
          const params = validateSampling(b.params);
          const old = data.templates.find((t) => t.name === b.name.trim());
          if (old) old.params = params;
          else
            data.templates.push({
              id: crypto.randomUUID(),
              name: b.name.trim(),
              params,
            });
        } else if (b.action === "model") {
          if (typeof b.model !== "string" || !b.model.includes("/"))
            throw Error("选择模型");
          data.models[b.model] = validateSampling(b.params);
        } else throw Error("无效操作");
        store.put("sampling", "main", data);
        if (standalone) {
          fs.mkdirSync(path.join(dshRoot, "home"), { recursive: true });
          writeHarnessFile(
            path.join(dshRoot, "home", "sm75-sampling.json"),
            JSON.stringify(data),
          );
        }
      }
      let configured = [];
      if (standalone)
        try {
          const response = await fetch(`http://127.0.0.1:${harnessPort}/sm75/configured-models`, {
            headers: {cookie: await nativeHarnessCookie()}, signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) throw Error("Harness model settings unavailable");
          const snapshot = await response.json();
          configured = snapshot.models.map(({model, config, ...row}) => ({
            ...row, defaults: modelSamplingDefaults(row.provider, config, model, profiles, standalone.engine?.id),
          }));
        } catch {}
      return json(res, { ...data, configured });
    }
    if (u.pathname === "/api/models/delete" && req.method === "POST") {
      if (locks.size) throw Error("模型操作进行中，请稍后重试");
      locks.add("model-delete");
      try {
        const model = modelCatalog().find((m) => m.id === b.id);
        if (!model) throw Error("模型不存在");
        const running = [];
        for (const p of profiles)
          if ((await status(p)).running) running.push(p);
        const result = deleteModelFiles(model, b.path, {
          running,
          downloads: [...jobs.values()]
            .filter((j) => j.state === "running" && j.download)
            .map((j) => j.download.destination),
          protectedPaths: [
            root,
            store.settings().modelRoot,
            store.settings().cacheRoot,
          ],
        });
        store.db
          .prepare("DELETE FROM records WHERE kind=? AND id=?")
          .run("model", model.id);
        return json(res, result);
      } finally {
        locks.delete("model-delete");
      }
    }
    if (u.pathname === "/api/models/register" && req.method === "POST")
      return json(res, store.registerModel(b.path, b.name));
    if (["/api/models/draft", "/api/models/use"].includes(u.pathname) && req.method === "POST") {
      const model = modelCatalog().find(m => m.id === b.model);
      if (!model) throw Error("本地模型不存在");
      let original = b.source ? validateProfile(unifiedProfile(b.source)) : null;
      if (!original && b.template && !b.template.startsWith('base:') && b.template !== 'custom') {
        original = b.template.startsWith('personal:') ? store.get('template',b.template.slice(9))?.profile : profile(b.template);
        if (!original) throw Error('模板不存在');
      }
      const result = createModelDraft(model, original, {settings:store.settings(), cards:await gpu(),
        preset:b.template === 'custom' ? 'custom' : b.template?.startsWith('base:') ? b.template.slice(5) : 'default', standalone:!!standalone});
      result.profile = validateProfile(unifiedProfile(result.profile));
      if (u.pathname.endsWith('/draft')) return json(res,result);
      // Legacy callers still receive a saved profile, after all preflight checks.
      preflightModel(result.profile,{requireWeights:!!b.start});
      profiles.push(result.profile); save();
      return json(res,{profile:result.profile.id,startUnavailable:"面板不再拉起引擎；启停由 GPUStack 或引擎独立启动脚本负责"});
    }
    if (u.pathname === '/api/profiles/validate' && req.method === 'POST') {
      const p = validateProfile(unifiedProfile(b));
      preflightModel(p,{cards:await gpu()});
      if (standalone || p.backend === "native") preflightCpuKV(p, {capacityOnly:!!standalone?.engine});
      await preflightLMCache(p,{standalone:!!standalone,ownedPorts:standalone?.lmcache.child ? standalone.lmcache.ports : []});
      return json(res,{ok:true});
    }
    if (u.pathname === '/api/runtime' && req.method === 'GET') {
      const _mediaP = activeMediaProfile();
      if (externalEngine) {
        const st = await externalEngineStatus();
        return json(res,{profile:externalEngine.id,phase:st.phase,error:null,external:true,
          ...(_mediaP ? chatMediaInfo(_mediaP) : {})});
      }
      const id = standalone?.engine?.id || null;
      return json(res,{profile:id,phase:standalone?.engine?.phase || 'stopped',error:standalone?.lastStartError || null,
        ...(_mediaP ? chatMediaInfo(_mediaP) : {})});
    }
    // W12：旧电源路由退役（原写 /tmp 命令文件与 nvapi 直读）→ 现返回 404；P8 统一走 /api/engine/v1/command＋探针回执
    if (u.pathname === "/api/profiles") {
      if (req.method === "POST") {
        if (externalEngine && b.id === externalEngine.id)
          throw Error("GPUStack 托管模型由 GPUStack 管理，不能在面板修改配置");
        const p = validateProfile(unifiedProfile(b));
        if(shuttingDown||locks.has('model-switch')||locks.has('model-delete')||locks.has(p.id))throw Error('配置操作进行中，请稍后重试');
        locks.add(p.id);locks.add('model-switch');
        try {
          const old=profiles.findIndex(x=>x.id===p.id);
          if(old>=0&&(await status(profiles[old])).running)throw Error('先停止候选模型再修改配置');
          const next=[...profiles];if(old>=0)next[old]=p;else next.push(p);
          save(next);profiles=next;
          store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run('profile-deletion',p.id);
        } finally {locks.delete(p.id);locks.delete('model-switch');}
      }
      return json(res, profiles);
    }
    if (u.pathname === "/api/live-summary" && req.method === "GET") {
      const requested = u.searchParams.get("profile");
      // Q75 MULTI-ENGINE：有引擎 → 只取选中引擎帧（stale/无帧返回 stale/空，不回退其它引擎）；无引擎 → 旧本机链路兜底
      const eng = requestEngine(req);
      if (eng.error === "unknown_engine") return unknownEngine(res, eng);
      if (eng.engine_id) {
        const _ps = probeFor(eng.engine_id);
        const meta = engineMetaOf(eng.state, eng.engine_id);
        res.setHeader("Cache-Control", "no-store");
        if (_ps && _ps.frame) {
          const base = liveSummaryFromProbe(_ps.frame, _ps.entry);
          // Q134-①：帧缺 ssd_kv/cacheHit 时从 metrics 推导兜底（仅 fresh 帧；失败保持 null 不造假）。
          let fallback = null;
          if (base.fresh && (base.ssd_kv === null || base.cacheHit === null))
            fallback = await probeMetricsFallback(eng.engine_id, _ps.frame);
          if (fallback) {
            if (base.ssd_kv === null && Number.isFinite(fallback.ssd_used) && fallback.ssd_used > 0)
              base.ssd_kv = { used_bytes: fallback.ssd_used };
            if (
              base.cacheHit === null &&
              Number.isFinite(fallback.hits) && Number.isFinite(fallback.queries) &&
              fallback.queries > 0 && fallback.hits >= 0 && fallback.hits <= fallback.queries
            ) {
              base.cacheHit = (fallback.hits / fallback.queries) * 100;
              base.cacheHitScope = "metrics-cumulative";
            }
          }
          return json(res, { ...base, engine_id: eng.engine_id, engine: meta, profile: _ps.engine_id, running: _ps.frame.engine?.up ?? null,
            powerMode: _ps.frame.power?.mode ?? null, powerState: powerFromProbe(_ps.frame, _ps.entry) });
        }
        return json(res, { ...liveSummaryFromProbe(null, _ps?.entry || { stale: true }), engine_id: eng.engine_id, engine: meta,
          profile: eng.engine_id, running: false, powerMode: null, powerState: null });
      }
      const id =
        requested || standalone?.engine?.id || externalEngine?.id || store.settings().defaultProfile;
      const p = id ? profiles.find((p) => p.id === id) : null;
      if (requested && !p) return json(res, { error: "运行配置不存在" }, 404);
      const hw = await hardware().catch(() => null);
      const processStatus = p ? await status(p).catch(() => null) : { running: false };
      const result = liveSummary(p ? telemetry.read(p.id) : [], hw, {
        failed: p
          ? processStatus?.running !== true || telemetry.failed.has(p.id) ||
            (standalone && standalone.engine?.id !== p.id)
          : true,
      });
      res.setHeader("Cache-Control", "no-store");
      return json(res, { ...result, profile: p?.name || p?.id || null,
        running: processStatus?.running ?? null,
        powerMode: p?.power?.mode || null,
        powerState: null,
      });
    }
    if (u.pathname === "/api/hardware") {
      const eng = requestEngine(req);
      if (eng.error === "unknown_engine") return unknownEngine(res, eng);
      if (eng.engine_id) {
        const _ps2 = probeFor(eng.engine_id);
        const meta = engineMetaOf(eng.state, eng.engine_id);
        res.setHeader("Cache-Control", "no-store");
        if (_ps2 && _ps2.frame)
          return json(res, { ...hardwareFromProbe(_ps2.frame, _ps2.entry), engine_id: eng.engine_id, engine: meta });
        return json(res, { time: null, gpus: [], p2p: [], topology: {}, source: "probe", stale: true, engine_id: eng.engine_id, engine: meta });
      }
      // Q75：直读本机 hardware.mjs 仅在无任何探针引擎（同机兜底）时使用，不用于替代多引擎数据
      return json(res, await hardware(u.searchParams.get("p2p") === "1"));
    }
    if (u.pathname === "/api/system") {
      const eng = requestEngine(req);
      if (eng.error === "unknown_engine") return unknownEngine(res, eng);
      const _sysBase = {
        root,
        version: JSON.parse(fs.readFileSync(path.join(here, "package.json"), "utf8")).version,
        external: !!externalEngine,
        engineModel: (() => { try { return defaultCard(store)?.model || null; } catch { return null; } })(),
        scope: externalEngine
          ? "GPUStack 托管的模型；启停与模型连接由 GPUStack 管理"
          : independentPanel
            ? "独立面板（尚未接入引擎）；工作台与设置可用，模型连接请在设置→模型接入配置"
            : standalone
              ? "单容器内模型与工作区进程"
              : "仅管理 sm75-v015-test-* 候选容器",
      };
      if (eng.engine_id) {
        const _ps3 = probeFor(eng.engine_id);
        const meta = engineMetaOf(eng.state, eng.engine_id);
        return json(res, {
          ..._sysBase,
          gpus: _ps3 && _ps3.frame ? hardwareFromProbe(_ps3.frame, _ps3.entry).gpus : [],
          engineModel: meta?.model || _sysBase.engineModel,
          engine_id: eng.engine_id,
          engine: meta,
        });
      }
      return json(res, { ..._sysBase, gpus: await gpu() });
    }
    if (u.pathname === "/api/jobs") {
      if (req.method === "POST" && b.cancel) {
        const j = jobs.get(b.cancel);
        if (!j) throw Error("任务不存在");
        if (j.state === "running") {
          j.state = "cancelled";
          if (j.container) {
            const c = await inspect(j.container);
            if (c) {
              if (c.Config.Labels?.["sm75.managed"] !== "v015-candidate")
                throw Error("任务容器归属不符");
              await docker(["rm", "--force", j.container]);
            }
          }
          j.state = "cancelled";
          j.child?.kill("SIGTERM");
          j.finished = Date.now();
          ledger.persist(j);
        }
      }
      if (req.method === "POST" && b.retry) {
        const j = jobs.get(b.retry);
        if (!j || !["failed", "cancelled", "interrupted"].includes(j.state))
          throw Error("仅重试失败、已取消或中断任务");
        return json(
          res,
          j.download
            ? await launchDownload(
                j.download.repo,
                j.download.provider,
                j.download,
              )
            : (() => {
                if (!j.command) throw Error("请从原功能页面重新启动任务");
                return {
                  id: launchJob(
                    j.kind,
                    j.command.bin,
                    j.command.args,
                    j.command.env,
                    j.container,
                  ),
                };
              })(),
        );
      }
      return json(res, ledger.list());
    }
    if (u.pathname === "/api/models") return json(res, modelCatalog());
    const chatPath = u.pathname.match(/^\/api\/chats\/([a-z0-9-]+)$/);
    if (chatPath) {
      const p = profile(chatPath[1]),
        dir = path.join(root, "chats");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, p.id + ".json");
      if (req.method === "POST") {
        attachments.validate(b.messages, p.id);
        fs.writeFileSync(
          file + ".tmp",
          JSON.stringify({ messages: b.messages, updated: Date.now() }),
          { mode: 0o600 },
        );
        fs.renameSync(file + ".tmp", file);
      }
      return json(
        res,
        fs.existsSync(file)
          ? JSON.parse(fs.readFileSync(file))
          : { messages: [] },
      );
    }
    if (u.pathname === "/api/download" && req.method === "POST")
      return json(res, await launchDownload(b.repo, b.provider));
    const match = u.pathname.match(/^\/api\/profiles\/([a-z0-9-]+)\/(.+)$/);
    if (match) {
      const p = profile(match[1]),
        action = match[2];
      if (isExternalProfile(p) && ["start", "stop", "delete"].includes(action))
        throw Error("GPUStack 托管模型请在其模型实例页启停或删除，面板不接管引擎");
      if (isExternalProfile(p) && action === "logs")
        return json(res, {
          text: "GPUStack 托管模型的日志请在 GPUStack 的模型实例日志中查看。",
          offset: 0,
          size: 0,
          reset: true,
        });
      if (action === "status") return json(res, await status(p));
      if(action==='delete'&&req.method==='POST'){
        if(shuttingDown)throw Error('管理服务正在关闭');
        const checkedStatus=async candidate=>{
          if(standalone||candidate.backend==='native')return status(candidate);
          const name=makeCommand(candidate,key).name;
          try {
            const c=JSON.parse((await docker(['inspect',name])).stdout)[0];
            if(c.Config.Labels?.['sm75.managed']!=='v015-candidate')throw Error('拒绝操作非候选容器');
            return {running:!!c.State.Running};
          } catch(error){
            if(/No such (?:object|container)/i.test(String(error.stderr||'')))return {running:false};
            throw Error('无法确认模型状态，未删除配置');
          }
        };
        const result=await deleteRuntimeProfile({id:p.id,profiles,profilesPath,store,status:checkedStatus,locks});
        profiles=withExternal(result.profiles);
        return json(res,{ok:true,deleted:result.deleted});
      }
      if (action === "history") {
        const src = metricsSourceFor(req, p);
        if (src.error === "unknown_engine") return unknownEngine(res, src.eng);
        if (src.source === "unavailable")
          return json(res, {
            points: [],
            engine_id: src.engine_id || null,
            source: src.source,
            ...(src.message ? { message: src.message } : {}),
          });
        // v47：按选中引擎键读取持久化时序（探针/外部引擎同样有历史；不同引擎按 engine_id 分存不混）；{t,m,...} 原样供 dashboard 消费。
        const key = telemetryKeyFor(src, p);
        let points = key ? telemetry.read(key) : [];
        if (key) telemetry.flushIfDirty(key);
        const hours = Number(u.searchParams.get("hours") || u.searchParams.get("window_h") || 0);
        if (Number.isFinite(hours) && hours > 0) {
          const since = Date.now() - hours * 3600 * 1000;
          points = points.filter((x) => x.t >= since);
        }
        return json(res, {
          points,
          engine_id: src.engine_id || p.id,
          retention_h: HISTORY_RETENTION_H,
          ...(src.source !== "main" ? { source: src.source } : {}),
        });
      }
      if (action === "preview" && isExternalProfile(p))
        return json(res, {
          bin: "GPUStack",
          args: [],
          lmcache: null,
          cache: null,
          backend: "external",
          note: "GPUStack 托管模型，启停命令请在平台查看",
        });
      if (action === "preview" && standalone)
        return json(res, {
          bin: "vllm",
          args: ["serve", ...(lmcachePlan(p)?.engineArgs || p.args), "--port", String(p.port)],
          lmcache: lmcachePlan(p)?.summary || null,
          cache: cacheLayout(p.cacheRoot, p.format),
          backend: "in-container",
        });
      if (action === "preview") {
        const c = makeCommand(p, "<managed>");
        return json(res, {
          bin: c.bin,
          args: c.args,
          lmcache: lmcachePlan(p)?.summary || null,
          cache: cacheLayout(p.cacheRoot, p.format),
        });
      }
      if ((action === "start" || action === "stop") && req.method === "POST")
        throw Error("面板不再启动或停止引擎；启停由 GPUStack 或引擎独立启动脚本负责");
      if (action === "logs" && standalone) {
        const offset = Number(u.searchParams.get("offset") || 0);
        return json(res, standalone.logs(p, offset));
      }
      if (action === "logs") {
        const { name, c } = await managed(p.id);
        const r = c ? await docker(["logs", name]) : {};
        return json(res, {
          text: c ? r.stdout + r.stderr : "尚未创建",
          offset: 0,
          size: 0,
          reset: true,
        });
      }
      if (action === "metrics") {
        const src = metricsSourceFor(req, p);
        if (src.error === "unknown_engine") return unknownEngine(res, src.eng);
        if (src.source === "unavailable")
          return json(res, { error: "metrics_source_unavailable", engine_id: src.engine_id, message: src.message }, 503);
        const recKey = telemetryKeyFor(src, p);
        const recordMetrics = (text) => { if (!recKey) return; try { telemetry.observe(recKey, text); } catch { telemetry.miss(recKey); } };
        if (src.source === "main") return await proxy(req, res, p, "/metrics", undefined, recordMetrics);
        let r;
        try {
          r = await fetch(src.base + "/metrics", {
            headers: metricsSourceHeaders(src),
            signal: AbortSignal.timeout(8000),
          });
        } catch (e) {
          return metricsSourceFailure(res, src, "metrics", e?.message || String(e));
        }
        if (!r.ok) {
          const detail = (await r.text().catch(() => "")).slice(0, 200);
          return json(res, {
            error: "metrics_source_error",
            engine_id: src.engine_id || null,
            source: src.origin,
            upstream_status: r.status,
            message: `引擎 ${src.engine_id} 的指标源 ${src.origin}/metrics 返回 HTTP ${r.status}${detail ? "：" + detail : ""}（不回退主引擎数据）`,
          }, 502);
        }
        res.writeHead(r.status, {
          "Content-Type": r.headers.get("content-type") || "text/plain",
          "Cache-Control": "no-store",
        });
        const chunks = [];
        if (r.body)
          for await (const chunk of r.body) {
            chunks.push(Buffer.from(chunk));
            if (res.destroyed) break;
            res.write(chunk);
          }
        res.end();
        if (!res.destroyed) recordMetrics(Buffer.concat(chunks).toString("utf8"));
        return;
      }
      if (action === "monitor") {
        const eng = requestEngine(req);
        if (eng.error === "unknown_engine") return unknownEngine(res, eng);
        // A21 PANEL-MONFIX：显式 ?engine=（或 x-sm75-engine 头）时把选中引擎带到监控页的 metrics/spec/history URL；
        // 无 engine 时保持旧 URL 不变（旧行为兼容；无 query 的指标请求由服务端 requestEngine 解析同一默认引擎）。
        const engineQuery = eng.requested ? `?engine=${encodeURIComponent(eng.requested)}` : "";
        const html = fs
          .readFileSync(
            path.join(
              here,
              "../vllm/entrypoints/serve/instrumentator/dashboard.html",
            ),
            "utf8",
          )
          .replaceAll("'/metrics'", `'/console-api/profiles/${p.id}/metrics${engineQuery}'`)
          .replaceAll(
            "'/monitor/spec_decode'",
            `'/console-api/profiles/${p.id}/spec${engineQuery}'`,
          )
          .replace(
            "</head>",
            `<style>main{max-width:none;padding:0 0 24px}header>div:first-child{display:none}header{justify-content:flex-end;margin:0 0 16px}h2{font-size:16px}section{margin-top:20px}.card{border-radius:12px}</style></head>`,
          )
          .replace(
            "<script>",
            `<script>globalThis.SM75_HISTORY_URL='/console-api/profiles/${p.id}/history${engineQuery}';`,
          );
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        return res.end(injectFrameAppearance(html));
      }
      if (action === "chat" && req.method === "POST") {
        // DSH 式模型连接：model 值形如 "<provider>:<model>" 且 provider 在已保存连接中
        // → 按连接协议执行（T2.7：openai-completions 直通旧路径；其余 3 协议走 pi-ai 桥）；否则走 GPUStack 引擎原路径。
        const target = resolveChatTarget(b.model, store.list("model-connection"));
        if (target) {
          if ((target.connection.api || "openai-completions") === "openai-completions") {
            const headers = { "Content-Type": "application/json" };
            if (target.connection.apiKey)
              headers.Authorization = `Bearer ${target.connection.apiKey}`;
            return await proxyUrl(
              req,
              res,
              connectionChatUrl(target.connection),
              headers,
              { ...b, model: target.model, stream: true, stream_options: { include_usage: true } },
            );
          }
          return await proxyPiAiChat(res, target.connection, target.model, b);
        }
        // PANEL-v32 §B：快速会话默认接入＝默认配置卡片（OpenAI 兼容）；无卡 → 503 统一未配置文案。
        const _chatCard = activeOpenAiTarget();
        if (!_chatCard.available)
          return json(res, { error: targetUnavailableMessage(_chatCard), reason: _chatCard.reason || "unconfigured" }, 503);
        // Q115-②：展开附件时按模型媒体上限校验（图片/视频/视频帧）
        const _ml = modelMediaLimits(p);
        return await proxyUrl(
          req,
          res,
          openAiChatCompletionsUrl(_chatCard.baseUrl),
          {
            ...(_chatCard.apiKey ? { Authorization: `Bearer ${_chatCard.apiKey}` } : {}),
            "Content-Type": "application/json",
          },
          {
            ...b,
            model: _chatCard.model,
            messages: attachments.expand(b.messages,p.id,_ml.allowImage,_ml.allowVideo,_ml),
            stream: true,
            stream_options: { include_usage: true },
          },
        );
      }
      if (action === "chat-config") return json(res, { ...chatConfig(p), ...chatThinkingCapabilities(p), ...chatMediaInfo(p) });
      if (action === "models") return await proxy(req, res, p, "/v1/models");
      if (action === "spec") {
        const src = metricsSourceFor(req, p, req.method === "POST" ? b : undefined);
        if (src.error === "unknown_engine") return unknownEngine(res, src.eng);
        if (src.source === "unavailable")
          return json(res, { error: "spec_source_unavailable", engine_id: src.engine_id, message: src.message }, 503);
        const main = src.source === "main";
        const specUrl = (main ? endpoint(p) : src.base) + "/monitor/spec_decode";
        if (req.method === "GET") {
          let r;
          try {
            r = await fetch(specUrl, {
              headers: main ? {} : metricsSourceHeaders(src),
              signal: AbortSignal.timeout(8000),
            });
          } catch (e) {
            if (main) throw e;
            return metricsSourceFailure(res, src, "spec", e?.message || String(e));
          }
          let d;
          try {
            d = await r.json();
          } catch (e) {
            if (main) throw e;
            return json(res, {
              error: "spec_source_error",
              engine_id: src.engine_id || null,
              source: src.origin,
              upstream_status: r.status,
              message: `引擎 ${src.engine_id} 的投机解码端点 ${specUrl} 返回 HTTP ${r.status}（非 JSON，不回退主引擎数据）`,
            }, 502);
          }
          return json(
            res,
            {
              ...d,
              desired_enabled:
                typeof d.desired_enabled === "boolean"
                  ? d.desired_enabled
                  : !!d.enabled,
              pending: !!d.pending,
              auth_required: false,
            },
            r.status,
          );
        }
        const keyHash = crypto
          .createHash("sha256")
          .update(engineKey())
          .digest("hex");
        const headers = main
          ? { "Content-Type": "application/json", "x-api-key-hash": keyHash }
          : metricsSourceHeaders(src, {
              "Content-Type": "application/json",
              ...(src.hasKey ? { "x-api-key-hash": keyHash } : {}),
            });
        let r;
        try {
          r = await fetch(specUrl, {
            method: "POST",
            headers,
            body: JSON.stringify(b),
            signal: AbortSignal.timeout(8000),
          });
        } catch (e) {
          if (main) throw e;
          return metricsSourceFailure(res, src, "spec", e?.message || String(e));
        }
        let d;
        try {
          d = await r.json();
        } catch (e) {
          if (main) throw e;
          return json(res, {
            error: "spec_source_error",
            engine_id: src.engine_id || null,
            source: src.origin,
            upstream_status: r.status,
            message: `引擎 ${src.engine_id} 的投机解码端点 ${specUrl} 返回 HTTP ${r.status}（非 JSON，不回退主引擎数据）`,
          }, 502);
        }
        return json(
          res,
          {
            ...d,
            desired_enabled:
              typeof d.desired_enabled === "boolean"
                ? d.desired_enabled
                : !!d.enabled,
          },
          r.status,
        );
      }
    }
    if (standalone && u.pathname === "/api/harness")
      return json(res, {
        running: !!standalone.harness,
        version: harnessVersion(),
        backend: "in-container",
      });
    if (standalone && u.pathname === "/api/harness/install")
      return json(res, {
        installed: fs.existsSync(
          "/opt/harness/node_modules/@deepseek-ai/dsh/lib/bin.js",
        ),
      });
    if (
      standalone &&
      u.pathname === "/api/harness/stop" &&
      req.method === "POST"
    ) {
      await standalone.stopHarness();
      harnessCookie = "";
      return json(res, { ok: true });
    }
    if (
      standalone &&
      u.pathname === "/api/harness/start" &&
      req.method === "POST"
    ) {
      harnessCookie = "";
      const running = standalone.engine?.id;
      const chosen = profiles.find(p => p.id === (running || b.profile)) || profiles[0]
        || {id:'offline',args:['sm75-local'],port:8000};
      await standalone.startHarness(chosen);
      await waitHarnessReady();
      return json(res, { url: "/harness-ui/", ...(standalone.seedWarning ? { seedWarning: standalone.seedWarning } : {}) });
    }
    if (u.pathname === "/api/harness" && req.method === "GET")
      return json(res, {
        version: null,
        supported: false,
        message: "独立旧版 Harness 构建已移除；请使用 ultra 容器内工作台",
        running: !!(await inspect(harnessName))?.State.Running,
        home: path.join(root, "harness/home"),
      });
    if (u.pathname === "/api/harness/stop" && req.method === "POST") {
      const c = await inspect(harnessName);
      if (c?.Config.Labels?.["sm75.managed"] === "v015-candidate")
        await docker(["stop", "--time", "10", harnessName]);
      return json(res, { ok: true });
    }
    if (["/api/harness/start", "/api/harness/install"].includes(u.pathname) && req.method === "POST")
      return json(res, {error: "独立旧版 Harness 构建已移除；请使用 ultra 容器内工作台"}, 409);
    return json(res, { error: "接口不存在" }, 404);
  } catch (e) {
    if (!res.headersSent) json(res, { error: e.message }, 400);
    else res.end();
  }
});
// Import Docker settings once before listening. Later edits in the panel are
// authoritative until the next manager start; never reapply env per launch.
let runtimeImportError = null;
if (standalone && (hasRuntimeOverrides(process.env) || process.env.SM75_LAUNCH_PROFILE)) {
  try {
    const settings = store.settings();
    const boot = process.env.SM75_LAUNCH_PROFILE ? JSON.parse(process.env.SM75_LAUNCH_PROFILE) : null;
    const deleted=deletedBootProfile(profiles,store,boot,process.env);
    if(deleted){
      store.put('startup','environment',{state:'deleted',profile:deleted,time:Date.now()});
      console.log('已删除的运行配置不再从Docker参数重新导入：',deleted);
    } else {
    const targetId = boot?.id || process.env.SM75_DEFAULT_PROFILE || settings.defaultProfile;
    const matchingModel = process.env.MODEL ? profiles.filter(p => p.args[0] === process.env.MODEL) : [];
    if (!targetId && matchingModel.length > 1) throw Error("同一模型有多个配置，请指定 SM75_DEFAULT_PROFILE");
    let selected = boot || (targetId ? profiles.find(p => p.id === targetId)
      : matchingModel[0] || (!process.env.MODEL && profiles.length === 1 ? profiles[0] : null));
    if (targetId && !selected) throw Error("Docker 指定的默认运行配置不存在");
    if (process.env.MODEL && (!selected || selected.args[0] !== process.env.MODEL)) {
      let config = {};
      try {config = JSON.parse(fs.readFileSync(path.join(process.env.MODEL, 'config.json'), 'utf8'));} catch {}
      const draft = createModelDraft({path:process.env.MODEL,
        name:process.env.SERVED_MODEL_NAME || path.basename(process.env.MODEL),
        format:modelFormat(config)}, selected, {settings, standalone:true}).profile;
      const tp = Number(process.env.TENSOR_PARALLEL_SIZE);
      if (!selected && !Object.hasOwn(process.env, 'PSTATE_GPUS') && Number.isInteger(tp) && tp > 0 && tp <= 256)
        draft.power.gpus = Array.from({length:tp}, (_, index) => String(index)).join(',');
      selected = selected ? {...draft,id:selected.id,name:selected.name} : draft;
    }
    if (!selected) throw Error("Docker 启动参数需要 MODEL 或已选择的默认运行配置");
    const imported = validateProfile(unifiedProfile(applyRuntimeEnvironment(selected, process.env)));
    const old = profiles.findIndex(p => p.id === imported.id);
    if (old >= 0) profiles[old] = imported; else profiles.push(imported);
    save();
    if (boot || !settings.defaultProfile || process.env.SM75_DEFAULT_PROFILE)
      store.saveSettings({defaultProfile:imported.id,...(boot ? {autoStart:true} : {})}, profiles);
    store.put('startup','environment',{state:'applied',profile:imported.id,time:Date.now()});
    }
  } catch (error) {
    runtimeImportError = error;
    store.put('startup','environment',{state:'failed',time:Date.now(),error:error.message});
    console.error('Docker 启动参数导入失败：', error.message);
  }
}
server.listen(port, host, async () => {
  console.log(
    `SM75 console http://${host}:${port}; login token file: ${secretPath}`,
  );
  // W12：面板起服后不再自动拉起引擎（R9：引擎由 GPUStack 或独立启动脚本起停）
});
function uHost(req) {
  return (
    process.env.SM75_CONSOLE_PUBLIC_HOST ||
    new URL(`http://${req.headers.host}`).hostname
  );
}
// Separate browser origin for the native Harness UI. Only authenticated console sessions pass.
const bridge = http.createServer(async (req, res) => {
  if (!auth.networkAllowed(req)) return json(res, { error: "当前地址不在允许网段内" }, 403);
  if (!logged(req)) {
    if (
      req.method === "GET" &&
      (req.headers.accept || "").includes("text/html")
    ) {
      res.writeHead(302, {
        Location: "/",
        "Cache-Control": "no-store",
      });
      return res.end();
    }
    return json(res, { error: "请先登录 SM75 控制台" }, 401);
  }
  auth.track(req, res);
  if (!auth.originAllowed(req)) {
    res.writeHead(403);
    return res.end();
  }
  let cookie;
  try {
    cookie = await nativeHarnessCookie();
  } catch {
    res.writeHead(503);
    return res.end("Harness 正在启动，请稍后刷新");
  }
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port: harnessPort,
      path: harnessPath(req.url),
      method: req.method,
      headers: {
        ...req.headers,
        authorization: "",
        host: `127.0.0.1:${harnessPort}`,
        "accept-encoding": "identity",
        cookie,
        ...(req.headers.origin
          ? { origin: `http://127.0.0.1:${harnessPort}` }
          : {}),
      },
    },
    (r) => {
      const headers = { ...r.headers, "cache-control": "no-store" };
      delete headers["set-cookie"];
      if (r.statusCode === 401 || r.statusCode === 403) harnessCookie = "";
      if (
        (r.headers["content-type"] || "").includes("text/html") &&
        r.statusCode === 200
      ) {
        const chunks = [];
        r.on("data", (chunk) => chunks.push(chunk));
        r.on("end", () => {
          delete headers["content-length"];
          delete headers["content-encoding"];
          res.writeHead(r.statusCode, headers);
          res.end(Buffer.concat(chunks).toString("utf8"));
        });
      } else {
        res.writeHead(r.statusCode, headers);
        r.pipe(res);
      }
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(503);
    res.end("Harness 正在启动，请稍后刷新");
  });
  req.pipe(upstream);
  res.on("close", () => upstream.destroy());
});
bridge.on("upgrade", async (req, socket, head) => {
  if (!logged(req) || !auth.originAllowed(req, true)) {
    socket.destroy();
    return;
  }
  auth.track(req, socket);
  let cookie;
  try {
    cookie = await nativeHarnessCookie();
  } catch {
    socket.destroy();
    return;
  }
  const up = http.request({
    host: "127.0.0.1",
    port: harnessPort,
    path: harnessPath(req.url),
    headers: {
      ...req.headers,
      authorization: "",
      host: `127.0.0.1:${harnessPort}`,
      "accept-encoding": "identity",
      cookie,
      ...(req.headers.origin
        ? { origin: `http://127.0.0.1:${harnessPort}` }
        : {}),
    },
  });
  up.on("upgrade", (r, s, h) => {
    socket.write(
      `HTTP/1.1 ${r.statusCode} Switching Protocols\r\n` +
        Object.entries(r.headers)
          .filter(([k]) => k !== "set-cookie")
          .map(([k, v]) => `${k}: ${v}`)
          .join("\r\n") +
        "\r\n\r\n",
    );
    if (h.length) socket.write(h);
    if (head.length) s.write(head);
    s.pipe(socket);
    socket.pipe(s);
    s.on("error", () => socket.destroy());
    socket.on("error", () => s.destroy());
  });
  up.on("response", (r) => {
    socket.end(
      `HTTP/1.1 ${r.statusCode} Upstream rejected upgrade\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
    r.resume();
  });
  up.setTimeout(10000, () => up.destroy());
  socket.on("close", () => up.destroy());
  up.on("error", () => socket.destroy());
  up.end();
});
server.on("upgrade", (req, socket, head) => {
  const m = req.url.match(/^\/bench-app\/(speedtest|sql)(\/.*)$/);
  if (m) {
    if (!logged(req) || !auth.originAllowed(req, true)) {
      socket.destroy();
      return;
    }
    auth.track(req, socket);
    return originalTests.upgrade(req, socket, head, m[1], m[2]);
  }
  bridge.emit("upgrade", req, socket, head);
});
let collecting = false;
async function collectHistoryOnce() {
  if (collecting) return;
  collecting = true;
  try {
    const state = engineReport.getState();
    const probeIds = listEngines(state).map((e) => e.engine_id).filter(Boolean);
    const sampled = new Set();
    for (const engineId of probeIds) {
      const p = profiles.find((x) => x.id === engineId) || externalEngine?.profile || profiles[0] || null;
      if (!p) continue;
      const eng = { state, requested: engineId, engine_id: engineId, error: null };
      const src = metricsSourceForEngine(eng, p);
      if (src.error || src.source === "unavailable" || !src.base) { telemetry.miss(engineId); continue; }
      const frame = probeFor(engineId)?.frame;
      if (frame && frame.engine && frame.engine.up === false) continue;
      try {
        const r = await fetch(src.base + "/metrics", { headers: metricsSourceHeaders(src), signal: AbortSignal.timeout(3000) });
        if (!r.ok) throw Error("metrics");
        telemetry.observe(engineId, await r.text());
        sampled.add(engineId);
      } catch { telemetry.miss(engineId); }
    }
    for (const p of profiles) {
      if (sampled.has(p.id)) continue;
      if (isExternalProfile(p) && probeIds.length) continue;
      try {
        if (!(await status(p)).running) continue;
        const r = await fetch(endpoint(p) + "/metrics", {
          headers: isExternalProfile(p) ? { Authorization: `Bearer ${engineKey()}` } : undefined,
          signal: AbortSignal.timeout(2500),
        });
        if (!r.ok) throw Error("metrics");
        telemetry.observe(p.id, await r.text());
      } catch {
        telemetry.miss(p.id);
      }
    }
  } finally {
    collecting = false;
  }
}
const collectTimer = HISTORY_SAMPLE_MS > 0 ? setInterval(collectHistoryOnce, HISTORY_SAMPLE_MS) : null;
process.on("SIGTERM", async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(collectTimer);
  for (const id of auth.connections.keys()) auth.closeConnections(id);
  bridge.close();
  server.close();
  originalTests.close();
  benchLocal.close();
  if (standalone) standalone.closing = true;
  for (const [id, cache] of nativeCaches) if (!native.has(id)) await cache.stop();
  await Promise.all([...pendingStarts]);
  if (standalone) await standalone.close();
  telemetry.flushAll([...profiles.map((p) => p.id), ...listEngines(engineReport.getState()).map((e) => e.engine_id)]);
  for (const [id, c] of native) {
    const cache = nativeCaches.get(id);
    if (cache) { await terminateLMCacheProcess(c); await cache.stop(); }
    else c.kill();
  }
  for (const cache of nativeCaches.values()) await cache.stop();
  bridge.closeAllConnections();
  server.closeAllConnections();
  process.exit(0);
});
