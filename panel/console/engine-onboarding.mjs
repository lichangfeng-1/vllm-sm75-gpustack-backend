// Q76：面板「添加引擎 / GPUStack 对接参数」纯函数模块（node / 浏览器共用；无外部依赖）。
// 仅做派生与模板渲染：不回读密钥（只给掩码）、不落盘、不改配置、不打印日志。
// 面板地址由当前请求头动态派生，源码内不写死任何现网地址或端口。

export const TOKEN_MASK = "••••••••";
export const ENGINE_ID_PLACEHOLDER = "Qwen4-...";
export const PSTATE_GPUS = "0,1,2,3,4,5,6,7";
export const PSTATE_IDLE_TIMEOUT = 120;
export const RUNTIME_OPTIONS = Object.freeze([
  { value: "sm75", label: "SM75-VLLM" },
  { value: "rt", label: "RT" },
  { value: "fl", label: "FL" },
]);
const RUNTIME_VALUES = RUNTIME_OPTIONS.map((item) => item.value);

const HOST_PATTERN = /^[A-Za-z0-9._\-\[\]:]+$/;

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  let raw = headers[name];
  if (raw === undefined) {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
    raw = key ? headers[key] : undefined;
  }
  if (Array.isArray(raw)) raw = raw[0];
  if (typeof raw !== "string") return "";
  return raw.split(",")[0].trim();
}

// 由当前请求派生引擎上报地址：
// - scheme：x-forwarded-proto 多值取首（http/https），否则按连接是否加密（https/http）；
// - host：Host 头（含端口）；缺失/非法时安全降级为 localhost（不抛错、不写死现网地址）。
export function derivePanelUrl(req = {}) {
  const headers = (req && req.headers) || {};
  const forwarded = headerValue(headers, "x-forwarded-proto").toLowerCase();
  const encrypted = !!(req && req.socket && req.socket.encrypted);
  const proto = forwarded === "https" || forwarded === "http" ? forwarded : encrypted ? "https" : "http";
  const host = headerValue(headers, "host");
  const safeHost = HOST_PATTERN.test(host) ? host : "localhost";
  return `${proto}://${safeHost}/api/engine/v1/report`;
}

export function maskToken(token = "") {
  return String(token || "").length > 0 ? TOKEN_MASK : "";
}

export function extensionsFromEnv(env = {}) {
  const text = (value) => String(value ?? "").trim();
  const firecrawlUrl = text(env.FIRECRAWL_URL);
  const mineruUrl = text(env.MINERU_URL);
  return {
    firecrawlUrl,
    hasFirecrawlKey: !!text(env.FIRECRAWL_API_KEY),
    mineruUrl,
  };
}

// GET /console-api/engine/onboarding 的响应（绝不含明文 token 与扩展密钥）。
export function onboardingInfo({ req = {}, env = {}, engine = null } = {}) {
  const token = String(env.SM75_PROBE_TOKEN || "");
  const eng = engine && typeof engine === "object" ? engine : {};
  const pick = (...values) => {
    for (const value of values) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return "";
  };
  const id = pick(eng.id, eng.engine_id, env.SM75_ENGINE_ID);
  const model = pick(eng.model, env.SM75_ENGINE_MODEL);
  const runtime = pick(eng.runtime);
  return {
    panelUrl: derivePanelUrl(req),
    hasProbeToken: !!token,
    tokenMasked: maskToken(token),
    engine: { id, model, runtime },
    extensions: extensionsFromEnv(env),
    defaults: {
      runtime: RUNTIME_VALUES.includes(runtime) ? runtime : "sm75",
      runtimes: RUNTIME_OPTIONS.map((item) => ({ ...item })),
      engineIdPlaceholder: ENGINE_ID_PLACEHOLDER,
      powerMode: "pstate",
      pstateGpus: PSTATE_GPUS,
      pstateIdleTimeout: PSTATE_IDLE_TIMEOUT,
      probeP2p: 1,
      probeModelAccess: 1,
    },
  };
}

// 渲染 GPUStack 自定义模型行「环境变量」模板（逐行 KEY=VALUE）。
// token 缺省时用掩码占位；扩展密钥仅以掩码占位出现，永不回显真实值。
export function buildEngineEnvTemplate({
  panelUrl = "",
  token = "",
  engineId = "",
  runtime = "sm75",
  extensions = null,
  powerMode = "pstate",
  pstateGpus = PSTATE_GPUS,
  pstateIdleTimeout = PSTATE_IDLE_TIMEOUT,
  probeP2p = 1,
  probeModelAccess = 1,
} = {}) {
  const tokenText = String(token ?? "");
  const rt = RUNTIME_VALUES.includes(runtime) ? runtime : "sm75";
  const lines = [
    `SM75_PANEL_URL=${String(panelUrl || "").trim()}`,
    `SM75_PANEL_TOKEN=${tokenText.trim() ? tokenText : TOKEN_MASK}`,
    `SM75_ENGINE_ID=${String(engineId || "").trim() || ENGINE_ID_PLACEHOLDER}`,
    `SM75_ENGINE_RUNTIME=${rt}`,
    `POWER_MODE=${String(powerMode || "pstate")}`,
    `PSTATE_GPUS=${String(pstateGpus || PSTATE_GPUS)}`,
    `PSTATE_IDLE_TIMEOUT=${pstateIdleTimeout ?? PSTATE_IDLE_TIMEOUT}`,
    `SM75_PROBE_P2P=${probeP2p ?? 1}`,
    `SM75_PROBE_MODEL_ACCESS=${probeModelAccess ?? 1}`,
  ];
  const ext = extensions && typeof extensions === "object" ? extensions : {};
  const firecrawlUrl = String(ext.firecrawlUrl || "").trim();
  const mineruUrl = String(ext.mineruUrl || "").trim();
  if (firecrawlUrl) lines.push(`FIRECRAWL_URL=${firecrawlUrl}`);
  if (ext.hasFirecrawlKey) lines.push(`FIRECRAWL_API_KEY=${TOKEN_MASK}`);
  if (mineruUrl) lines.push(`MINERU_URL=${mineruUrl}`);
  return lines.join("\n");
}
