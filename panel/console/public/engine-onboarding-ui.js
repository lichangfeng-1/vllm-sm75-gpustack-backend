// Q76：设置→模型接入「添加引擎 / GPUStack 对接参数」卡。
// 字段可改（面板地址 / 任务线运行时 / 引擎标识）→ 实时重渲染只读 env 模板；
// 令牌默认掩码展示，仅用户点按「显示令牌 / 复制令牌 / 复制环境变量」时才向
// /console-api/engine/onboarding/token 显式取明文；明文不写入浏览器存储、不写 console 日志。
import {
  buildEngineEnvTemplate,
  ENGINE_ID_PLACEHOLDER,
  RUNTIME_OPTIONS,
  PSTATE_GPUS,
  PSTATE_IDLE_TIMEOUT,
} from "../engine-onboarding.mjs";

export function mountEngineOnboarding(host, { api } = {}) {
  const doc = host.ownerDocument;
  const el = (tag, text = "", cls = "") => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const field = (caption, control) => {
    const label = el("label", "", "api-access-field");
    label.append(el("span", caption), control);
    return label;
  };
  const makeInput = (type, placeholder, ariaLabel) => {
    const node = doc.createElement("input");
    node.type = type;
    if (placeholder) node.placeholder = placeholder;
    if (ariaLabel) node.setAttribute("aria-label", ariaLabel);
    node.autocomplete = "off";
    node.spellcheck = false;
    return node;
  };
  const optionLabel = (item) => `${item.label}（${item.value}）`;

  let info = null;
  let revealedToken = "";

  const status = el("p", "", "help api-access-status engine-onboarding-status");
  status.setAttribute("role", "status");
  const tokenHint = el("p", "", "help engine-onboarding-hint");
  const panelUrlInput = makeInput("text", "http://<面板主机>:<端口>/api/engine/v1/report", "面板对接地址");
  const runtimeSelect = doc.createElement("select");
  runtimeSelect.setAttribute("aria-label", "任务线运行时");
  for (const item of RUNTIME_OPTIONS) {
    const option = doc.createElement("option");
    option.textContent = optionLabel(item);
    option.value = item.value;
    runtimeSelect.append(option);
  }
  const engineIdInput = makeInput("text", ENGINE_ID_PLACEHOLDER, "引擎标识");
  const copyEnvBtn = el("button", "复制环境变量");
  copyEnvBtn.type = "button";
  const revealBtn = el("button", "显示令牌");
  revealBtn.type = "button";
  const copyTokenBtn = el("button", "复制令牌");
  copyTokenBtn.type = "button";
  const actions = el("div", "", "actions");
  actions.append(copyEnvBtn, revealBtn, copyTokenBtn);
  const template = el("pre", "", "engine-onboarding-template");
  template.setAttribute("aria-label", "GPUStack 对接环境变量模板");
  const grid = el("div", "", "engine-onboarding-grid");
  grid.append(
    field("面板地址", panelUrlInput),
    field("任务线 / 运行时", runtimeSelect),
    field("引擎标识", engineIdInput),
  );
  const card = el("div", "", "engine-onboarding-card model-connection-card");
  card.append(
    el("strong", "添加引擎 / GPUStack 对接参数"),
    el("p", "在 GPUStack 新建自定义模型行时，把这些环境变量填进「环境变量」。面板地址需为引擎容器可访问的面板地址；令牌默认掩码显示。", "help"),
    grid,
    el("p", "提示：面板地址（SM75_PANEL_URL）需为引擎容器可访问的面板地址，默认取当前访问地址，可手动修改。", "help engine-onboarding-hint"),
    tokenHint,
    actions,
    template,
    status,
  );
  host.append(card);

  const defaultsOf = () => {
    const d = info && info.defaults && typeof info.defaults === "object" ? info.defaults : {};
    return {
      powerMode: d.powerMode || "pstate",
      pstateGpus: d.pstateGpus || PSTATE_GPUS,
      pstateIdleTimeout: d.pstateIdleTimeout ?? PSTATE_IDLE_TIMEOUT,
      probeP2p: d.probeP2p ?? 1,
      probeModelAccess: d.probeModelAccess ?? 1,
    };
  };
  const currentTemplate = (token = revealedToken) =>
    buildEngineEnvTemplate({
      panelUrl: panelUrlInput.value,
      token,
      engineId: engineIdInput.value,
      runtime: runtimeSelect.value,
      extensions: info && info.extensions && typeof info.extensions === "object" ? info.extensions : {},
      ...defaultsOf(),
    });
  const updateTemplate = () => {
    template.textContent = currentTemplate();
  };

  const applyInfo = (data) => {
    info = data && typeof data === "object" ? data : {};
    const defaults = info.defaults && typeof info.defaults === "object" ? info.defaults : {};
    const engine = info.engine && typeof info.engine === "object" ? info.engine : {};
    panelUrlInput.value = typeof info.panelUrl === "string" ? info.panelUrl : "";
    const runtimeOptions = Array.isArray(defaults.runtimes) && defaults.runtimes.length
      ? defaults.runtimes
      : RUNTIME_OPTIONS;
    runtimeSelect.replaceChildren();
    for (const item of runtimeOptions) {
      const option = doc.createElement("option");
      option.textContent = optionLabel(item);
      option.value = item.value;
      runtimeSelect.append(option);
    }
    const wanted = String(defaults.runtime || engine.runtime || "sm75");
    runtimeSelect.value = runtimeOptions.some((item) => item.value === wanted)
      ? wanted
      : (runtimeOptions[0] && runtimeOptions[0].value) || "sm75";
    engineIdInput.value = typeof engine.id === "string" ? engine.id : "";
    if (defaults.engineIdPlaceholder) engineIdInput.placeholder = defaults.engineIdPlaceholder;
    revealedToken = "";
    revealBtn.textContent = "显示令牌";
    tokenHint.textContent = info.hasProbeToken
      ? "面板令牌已配置（默认掩码显示，点按「显示令牌」或「复制环境变量」时才取用明文）。"
      : "面板未设置 SM75_PROBE_TOKEN：模板中的令牌仅为掩码占位，请先在面板容器环境变量中配置。";
    updateTemplate();
  };

  const fetchToken = async () => {
    const data = await api("/console-api/engine/onboarding/token");
    const token = data && typeof data.token === "string" ? data.token : "";
    if (!data || !data.available || !token) return "";
    return token;
  };

  const copyText = async (text) => {
    try {
      const clipboard = globalThis.navigator && globalThis.navigator.clipboard;
      if (clipboard && typeof clipboard.writeText === "function") {
        await clipboard.writeText(text);
        return true;
      }
    } catch {}
    return false;
  };

  const load = async () => {
    status.textContent = "正在读取对接参数…";
    try {
      const data = await api("/console-api/engine/onboarding");
      applyInfo(data);
      status.textContent = "";
      return data;
    } catch (error) {
      status.textContent = (error && error.message) || String(error);
      return null;
    }
  };

  const clear = () => {
    revealedToken = "";
    revealBtn.textContent = "显示令牌";
    status.textContent = "";
    updateTemplate();
  };

  panelUrlInput.oninput = updateTemplate;
  runtimeSelect.onchange = updateTemplate;
  engineIdInput.oninput = updateTemplate;

  revealBtn.onclick = async () => {
    revealBtn.disabled = true;
    try {
      if (revealedToken) {
        revealedToken = "";
        revealBtn.textContent = "显示令牌";
        updateTemplate();
        status.textContent = "令牌已隐藏";
        return;
      }
      let token = "";
      try {
        token = await fetchToken();
      } catch (error) {
        status.textContent = "读取令牌失败：" + ((error && error.message) || String(error));
        return;
      }
      if (!token) {
        updateTemplate();
        status.textContent = "面板未设置 SM75_PROBE_TOKEN，无法显示令牌";
        return;
      }
      revealedToken = token;
      revealBtn.textContent = "隐藏令牌";
      updateTemplate();
      status.textContent = "已显示令牌（仅当前页面内存，不写入存储）";
    } finally {
      revealBtn.disabled = false;
    }
  };

  copyTokenBtn.onclick = async () => {
    copyTokenBtn.disabled = true;
    try {
      let token = revealedToken;
      if (!token) {
        try {
          token = await fetchToken();
        } catch (error) {
          status.textContent = "读取令牌失败：" + ((error && error.message) || String(error));
          return;
        }
      }
      if (!token) {
        status.textContent = "面板未设置 SM75_PROBE_TOKEN，无令牌可复制";
        return;
      }
      const ok = await copyText(token);
      status.textContent = ok
        ? "已复制面板令牌"
        : "复制失败：浏览器剪贴板不可用，请点「显示令牌」后手动复制";
    } finally {
      copyTokenBtn.disabled = false;
    }
  };

  copyEnvBtn.onclick = async () => {
    copyEnvBtn.disabled = true;
    try {
      let token = revealedToken;
      let note = "";
      if (!token) {
        try {
          token = await fetchToken();
        } catch (error) {
          note = "（读取令牌失败：" + ((error && error.message) || String(error)) + "，已用掩码占位）";
        }
        if (!token && !note) note = "（面板未设置 SM75_PROBE_TOKEN，已用掩码占位）";
      }
      const ok = await copyText(currentTemplate(token));
      if (!ok) {
        status.textContent = "复制失败：浏览器剪贴板不可用，请手动选择模板文本复制";
        return;
      }
      status.textContent = "已复制环境变量模板" + note +
        (token && !revealedToken ? "（含面板令牌，请妥善保管）" : "");
    } finally {
      copyEnvBtn.disabled = false;
    }
  };

  updateTemplate();
  return { load, clear, getTemplate: () => template.textContent };
}
