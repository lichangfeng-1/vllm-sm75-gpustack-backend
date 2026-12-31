// Q76：设置页「添加引擎 / GPUStack 对接参数」卡（后端派生 + 前端模板/令牌交互 + 静态断言）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  TOKEN_MASK,
  ENGINE_ID_PLACEHOLDER,
  PSTATE_GPUS,
  RUNTIME_OPTIONS,
  derivePanelUrl,
  maskToken,
  extensionsFromEnv,
  onboardingInfo,
  buildEngineEnvTemplate,
} from "../engine-onboarding.mjs";
import { mountEngineOnboarding } from "../public/engine-onboarding-ui.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const html = fs.readFileSync(path.join(consoleDir, "public/index.html"), "utf8");
const onboardingSrc = fs.readFileSync(path.join(consoleDir, "engine-onboarding.mjs"), "utf8");
const onboardingUiSrc = fs.readFileSync(path.join(consoleDir, "public/engine-onboarding-ui.js"), "utf8");

test("Q76-1 derivePanelUrl：x-forwarded-proto 多值取首 / 默认 http / 连接加密 / host 缺失降级", () => {
  const httpsUrl = derivePanelUrl({
    headers: { host: "panel.example:1615", "x-forwarded-proto": "https" },
    socket: {},
  });
  assert.equal(httpsUrl, "https://panel.example:1615/api/engine/v1/report");
  assert.equal(
    derivePanelUrl({ headers: { host: "panel.example:1615", "x-forwarded-proto": "https, http" }, socket: {} }),
    "https://panel.example:1615/api/engine/v1/report",
    "多值 x-forwarded-proto 取首个",
  );
  assert.equal(
    derivePanelUrl({ headers: { host: "panel.example:1615" }, socket: {} }),
    "http://panel.example:1615/api/engine/v1/report",
    "无 x-forwarded-proto 默认 http",
  );
  assert.equal(
    derivePanelUrl({ headers: { host: "panel.example:1615" }, socket: { encrypted: true } }),
    "https://panel.example:1615/api/engine/v1/report",
    "连接加密时取 https",
  );
  assert.equal(
    derivePanelUrl({ headers: {}, socket: {} }),
    "http://localhost/api/engine/v1/report",
    "host 缺失安全降级到 localhost（不抛错、不写死现网地址）",
  );
  assert.equal(
    derivePanelUrl({ headers: { host: "panel.example:1615", "x-forwarded-proto": "ftp" }, socket: {} }),
    "http://panel.example:1615/api/engine/v1/report",
    "非法 proto 回退连接状态",
  );
  assert.equal(
    derivePanelUrl({ headers: { host: "evil@host/x", "x-forwarded-proto": "https" }, socket: {} }),
    "https://localhost/api/engine/v1/report",
    "非法 host 头安全降级",
  );
});

test("Q76-2 token 掩码与 onboardingInfo：绝不含明文 token / 扩展密钥，engine/extensions/defaults 齐备", () => {
  const secret = "unit-test-token-SECRET-9f3a";
  const firecrawlSecret = "unit-test-firecrawl-key-SECRET-2b7c";
  assert.equal(maskToken(secret), TOKEN_MASK);
  assert.ok(!maskToken(secret).includes(secret) && !maskToken(secret).includes("unit-test"));
  assert.equal(maskToken(""), "");

  const env = {
    SM75_PROBE_TOKEN: secret,
    SM75_ENGINE_ID: "env-engine-id",
    SM75_ENGINE_MODEL: "Qwen4-35B-A3B-FP8",
    FIRECRAWL_URL: "http://fc.example:3002",
    FIRECRAWL_API_KEY: firecrawlSecret,
    MINERU_URL: "http://mineru.example:8000",
  };
  const req = { headers: { host: "panel.example:1615", "x-forwarded-proto": "https" }, socket: {} };
  const info = onboardingInfo({ req, env, engine: { id: "", model: "", runtime: "" } });
  assert.equal(info.panelUrl, "https://panel.example:1615/api/engine/v1/report");
  assert.equal(info.hasProbeToken, true);
  assert.equal(info.tokenMasked, TOKEN_MASK);
  assert.equal(info.engine.id, "env-engine-id", "engine id 缺省回退 env SM75_ENGINE_ID");
  assert.equal(info.engine.model, "Qwen4-35B-A3B-FP8");
  assert.deepEqual(info.extensions, {
    firecrawlUrl: "http://fc.example:3002",
    hasFirecrawlKey: true,
    mineruUrl: "http://mineru.example:8000",
  });
  assert.deepEqual(
    info.defaults.runtimes,
    [
      { value: "sm75", label: "SM75-VLLM" },
      { value: "rt", label: "RT" },
      { value: "fl", label: "FL" },
    ],
  );
  assert.equal(info.defaults.runtime, "sm75");
  const serialized = JSON.stringify(info);
  assert.ok(!serialized.includes(secret), "onboarding 响应不得含明文 token");
  assert.ok(!serialized.includes(firecrawlSecret), "onboarding 响应不得含明文扩展密钥");
  assert.equal(Object.hasOwn(info, "token"), false, "顶层不得有 token 字段");
  assert.ok(!serialized.includes("unit-test-token"), "任何切片都不得泄露 token 片段");

  const selected = onboardingInfo({
    req,
    env: {},
    engine: { id: "eng-a", model: "m-a", runtime: "rt" },
  });
  assert.deepEqual(selected.engine, { id: "eng-a", model: "m-a", runtime: "rt" });
  assert.equal(selected.defaults.runtime, "rt");
  assert.equal(selected.hasProbeToken, false);
  assert.equal(selected.tokenMasked, "");
  assert.deepEqual(selected.extensions, { firecrawlUrl: "", hasFirecrawlKey: false, mineruUrl: "" });
  assert.deepEqual(extensionsFromEnv({}), { firecrawlUrl: "", hasFirecrawlKey: false, mineruUrl: "" });
});

test("Q76-3 buildEngineEnvTemplate：必填键齐全、runtime 随选择变化、可选扩展仅在提供时出现", () => {
  const required = [
    "SM75_PANEL_URL=https://panel.example:1615/api/engine/v1/report",
    "SM75_PANEL_TOKEN=••••••••",
    "SM75_ENGINE_ID=eng-a",
    "SM75_ENGINE_RUNTIME=sm75",
    "POWER_MODE=pstate",
    `PSTATE_GPUS=${PSTATE_GPUS}`,
    "PSTATE_IDLE_TIMEOUT=120",
    "SM75_PROBE_P2P=1",
    "SM75_PROBE_MODEL_ACCESS=1",
  ];
  const base = buildEngineEnvTemplate({
    panelUrl: "https://panel.example:1615/api/engine/v1/report",
    engineId: "eng-a",
    runtime: "sm75",
  });
  for (const line of required) assert.ok(base.includes(line), "模板缺少行: " + line);
  assert.ok(!base.includes("undefined"), "不得出现 undefined");
  assert.ok(!base.includes("FIRECRAWL_") && !base.includes("MINERU_"), "未提供扩展时不得出现扩展行");

  const withToken = buildEngineEnvTemplate({
    panelUrl: "https://panel.example:1615/api/engine/v1/report",
    token: "tok-unit-fake",
    engineId: "eng-a",
    runtime: "rt",
  });
  assert.ok(withToken.includes("SM75_PANEL_TOKEN=tok-unit-fake"));
  assert.ok(withToken.includes("SM75_ENGINE_RUNTIME=rt"));

  const fl = buildEngineEnvTemplate({ panelUrl: "http://p.example/r", engineId: "e", runtime: "fl" });
  assert.ok(fl.includes("SM75_ENGINE_RUNTIME=fl"));
  const unknownRuntime = buildEngineEnvTemplate({ panelUrl: "http://p.example/r", engineId: "e", runtime: "bogus" });
  assert.ok(unknownRuntime.includes("SM75_ENGINE_RUNTIME=sm75"), "未知 runtime 回退 sm75");
  const noEngineId = buildEngineEnvTemplate({ panelUrl: "http://p.example/r", engineId: "", runtime: "sm75" });
  assert.ok(noEngineId.includes(`SM75_ENGINE_ID=${ENGINE_ID_PLACEHOLDER}`), "空引擎标识用占位 Qwen4-...");

  const withExt = buildEngineEnvTemplate({
    panelUrl: "https://panel.example:1615/api/engine/v1/report",
    engineId: "eng-a",
    runtime: "sm75",
    extensions: { firecrawlUrl: "http://fc.example:3002", hasFirecrawlKey: true, mineruUrl: "http://mineru.example:8000" },
  });
  assert.ok(withExt.includes("FIRECRAWL_URL=http://fc.example:3002"));
  assert.ok(withExt.includes("FIRECRAWL_API_KEY=••••••••"), "扩展密钥仅掩码占位");
  assert.ok(withExt.includes("MINERU_URL=http://mineru.example:8000"));
  const onlyMineru = buildEngineEnvTemplate({
    panelUrl: "http://p.example/r",
    engineId: "e",
    extensions: { firecrawlUrl: "", hasFirecrawlKey: false, mineruUrl: "http://mineru.example:8000" },
  });
  assert.ok(onlyMineru.includes("MINERU_URL=http://mineru.example:8000"));
  assert.ok(!onlyMineru.includes("FIRECRAWL_"), "未提供 firecrawl 时不得出现 FIRECRAWL 行");
  assert.equal(RUNTIME_OPTIONS.length, 3);
});

test("Q76-4 server 静态断言：onboarding 两路由位于登录门内、先于 bridge、token no-store 且不写日志", () => {
  assert.ok(serverSrc.includes('import { onboardingInfo } from "./engine-onboarding.mjs";'), "server 引入 engine-onboarding 纯函数");
  const routeAt = serverSrc.indexOf('u.pathname === "/api/engine/onboarding"');
  assert.ok(routeAt > 0, "onboarding 路由在册");
  assert.ok(serverSrc.includes('u.pathname === "/console-api/engine/onboarding"'), "console-api 前缀在册");
  const routeBlock = serverSrc.slice(routeAt - 200, routeAt + 900);
  assert.ok(routeBlock.includes('if (!logged(req)) return json(res, { error: "请先登录" }, 401);'), "onboarding 位于登录门内");
  assert.ok(routeBlock.includes("onboardingInfo({"), "onboarding 调用纯函数");
  const tokenAt = serverSrc.indexOf('u.pathname === "/api/engine/onboarding/token"');
  assert.ok(tokenAt > routeAt, "token 路由在册");
  const tokenBlock = serverSrc.slice(tokenAt - 200, tokenAt + 700);
  assert.ok(tokenBlock.includes('if (!logged(req)) return json(res, { error: "请先登录" }, 401);'), "token 位于登录门内");
  assert.ok(tokenBlock.includes('res.setHeader("Cache-Control", "no-store")'), "token 响应 no-store");
  assert.ok(tokenBlock.includes("{ token, available: true }") && tokenBlock.includes('{ token: "", available: false }'), "token 响应形状");
  assert.ok(!tokenBlock.includes("console.log"), "token 路由不得写日志");
  const bridgeAt = serverSrc.indexOf('return bridge.emit("request", req, res)');
  assert.ok(routeAt < bridgeAt && tokenAt < bridgeAt, "onboarding 路由先于 harness bridge 转发");
  assert.ok(serverSrc.includes('"/engine-onboarding-ui.js": "engine-onboarding-ui.js"'), "server：UI 静态资源登记");
  assert.ok(serverSrc.includes('"/engine-onboarding.mjs": "../engine-onboarding.mjs"'), "server：纯函数模块静态资源登记");
  assert.ok(serverSrc.includes('f.endsWith(".js") || f.endsWith(".mjs")'), "server：.mjs 静态资源按 text/javascript 下发");
  assert.equal(new URL("../engine-onboarding.mjs", "http://panel.example/engine-onboarding-ui.js").pathname, "/engine-onboarding.mjs");
  assert.equal(
    path.join(consoleDir, "public", "../engine-onboarding.mjs"),
    path.join(consoleDir, "engine-onboarding.mjs"),
    "静态映射 ../engine-onboarding.mjs 解析到 console/engine-onboarding.mjs",
  );
});

test("Q76-5 前端静态断言：挂载点/卡片/按钮/调用/无硬编码现网地址/无本地存储", () => {
  assert.ok(html.includes('id="engineOnboardingMount"'), "index.html：挂载点");
  assert.ok(html.includes('id="engineOnboardingSettings"'), "index.html：设置页区块");
  // W1 P1-5（U-28）：低频「添加引擎」折叠为 details（改既有断言理由：折叠入口为接入新引擎）。
  assert.ok(html.includes('data-settings-panel="connections" hidden><details class="settings-disclosure"><summary>接入新引擎（添加 GPUStack 对接参数，部署探针时使用）</summary><div id="engineOnboardingMount"></div></details>'), "位于模型连接页签（折叠 details）");
  assert.ok(appSrc.includes("import {mountEngineOnboarding} from './engine-onboarding-ui.js';"), "app.js：引入 UI 模块");
  assert.ok(appSrc.includes("mountEngineOnboarding($('engineOnboardingMount'),{api})"), "app.js：挂载引擎对接卡");
  assert.ok(appSrc.includes("engineOnboardingSettings.load();"), "app.js：连接页签加载");
  assert.ok(appSrc.includes("engineOnboardingSettings.clear();"), "app.js：切换页签清理");
  assert.ok(onboardingUiSrc.includes("添加引擎 / GPUStack 对接参数"), "UI：卡片标题");
  assert.ok(onboardingUiSrc.includes("需为引擎容器可访问的面板地址"), "UI：面板地址提示");
  assert.ok(onboardingUiSrc.includes("/console-api/engine/onboarding"), "UI：onboarding 调用");
  assert.ok(onboardingUiSrc.includes("/console-api/engine/onboarding/token"), "UI：token 端点显式调用");
  for (const label of ["复制环境变量", "显示令牌", "隐藏令牌", "复制令牌"])
    assert.ok(onboardingUiSrc.includes(label), "UI：按钮 " + label);
  assert.ok(onboardingUiSrc.includes("clipboard.writeText"), "UI：使用 navigator.clipboard 复制");
  assert.ok(onboardingUiSrc.includes("剪贴板不可用"), "UI：剪贴板失败回退提示");
  assert.ok(!onboardingUiSrc.includes("localStorage"), "UI：不得写 localStorage");
  assert.ok(!onboardingUiSrc.includes("sessionStorage"), "UI：不得写 sessionStorage");
  assert.ok(!onboardingUiSrc.includes("console.log"), "UI：不得 console.log");
  assert.ok(!onboardingSrc.includes("console."), "纯函数模块不写日志");
  assert.ok(!onboardingSrc.includes("process.env"), "纯函数模块不直接读 process.env（env 由调用方注入）");

  // 禁止硬编码现网 IP/端口到新增源码（测试自身可含测试用 host:port 样例）。
  const banned = ["192.0.2.10", "172.20.0.3", "1615", "40000"];
  for (const [name, src] of [
    ["engine-onboarding.mjs", onboardingSrc],
    ["public/engine-onboarding-ui.js", onboardingUiSrc],
    ["public/app.js", appSrc],
    ["public/index.html", html],
  ]) {
    for (const token of banned)
      assert.ok(!src.includes(token), `${name} 不得硬编码现网值 ${token}`);
  }
  for (const token of ["192.0.2.10", "172.20.0.3", "40000"])
    assert.ok(!serverSrc.includes(token), `server.mjs 不得硬编码现网值 ${token}`);
  const oAt = serverSrc.indexOf('u.pathname === "/api/engine/onboarding"');
  const oEnd = serverSrc.indexOf("if (\n      u.pathname.startsWith(\"/dsh/\")", oAt);
  assert.ok(oEnd > oAt, "定位 onboarding 路由块结尾");
  const onboardingServerBlock = serverSrc.slice(oAt - 200, oEnd);
  for (const token of banned)
    assert.ok(!onboardingServerBlock.includes(token), `onboarding 路由块不得硬编码现网值 ${token}`);
});

class FakeEl {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.text = "";
    this.className = "";
    this.value = "";
    this.type = "";
    this.placeholder = "";
    this.hidden = false;
    this.disabled = false;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener() {}
  get textContent() { return this.text || this.children.map((child) => child.textContent || "").join(""); }
  set textContent(value) { this.text = String(value); this.children = []; }
}

const allNodes = (node, out = []) => {
  out.push(node);
  for (const child of node.children || []) if (child && typeof child === "object") allNodes(child, out);
  return out;
};
const nodeByAria = (root, label) => allNodes(root).find((n) => n.attrs && n.attrs["aria-label"] === label);
const buttonByText = (root, label) => allNodes(root).find((n) => n.tag === "button" && n.textContent === label);

function withClipboard(value, fn) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value });
  return Promise.resolve().then(fn).finally(() => {
    if (prev) Object.defineProperty(globalThis, "navigator", prev);
    else delete globalThis.navigator;
  });
}

test("Q76-6 UI 交互：可编辑字段实时更新模板＋显示/隐藏令牌＋复制令牌/复制环境变量（含失败回退）", async () => {
  const secretToken = "unit-test-token-ONLY-FAKE-7c1e";
  const firecrawlSecret = "unit-test-firecrawl-ONLY-FAKE-55aa";
  const payload = onboardingInfo({
    req: { headers: { host: "panel.example:1615", "x-forwarded-proto": "https" }, socket: {} },
    env: {
      SM75_PROBE_TOKEN: secretToken,
      FIRECRAWL_URL: "http://fc.example:3002",
      FIRECRAWL_API_KEY: firecrawlSecret,
      MINERU_URL: "http://mineru.example:8000",
    },
    engine: { id: "Qwen4-35B-A3B-FP8", model: "Qwen4-35B-A3B-FP8", runtime: "sm75" },
  });
  const calls = [];
  const tokenCalls = [];
  const api = async (url) => {
    calls.push(url);
    if (url === "/console-api/engine/onboarding") return payload;
    if (url === "/console-api/engine/onboarding/token") {
      tokenCalls.push(1);
      return { token: secretToken, available: true };
    }
    throw Error("unexpected api: " + url);
  };
  const copied = [];
  await withClipboard({ clipboard: { writeText: async (text) => { copied.push(text); } } }, async () => {
    const host = new FakeEl("div");
    host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
    const ui = mountEngineOnboarding(host, { api });
    await ui.load();
    assert.deepEqual(calls, ["/console-api/engine/onboarding"], "load 只拉 onboarding；不得预取 token");
    assert.equal(tokenCalls.length, 0, "未点按前不得请求 token 端点");

    let template = ui.getTemplate();
    assert.ok(host.textContent.includes("添加引擎 / GPUStack 对接参数"));
    assert.ok(host.textContent.includes("需为引擎容器可访问的面板地址"));
    assert.ok(template.includes("SM75_PANEL_URL=https://panel.example:1615/api/engine/v1/report"));
    assert.ok(template.includes("SM75_PANEL_TOKEN=••••••••"), "默认令牌掩码");
    assert.ok(template.includes("SM75_ENGINE_ID=Qwen4-35B-A3B-FP8"));
    assert.ok(template.includes("SM75_ENGINE_RUNTIME=sm75"));
    assert.ok(template.includes("POWER_MODE=pstate"));
    assert.ok(template.includes("PSTATE_GPUS=0,1,2,3,4,5,6,7"));
    assert.ok(template.includes("PSTATE_IDLE_TIMEOUT=120"));
    assert.ok(template.includes("SM75_PROBE_P2P=1"));
    assert.ok(template.includes("SM75_PROBE_MODEL_ACCESS=1"));
    assert.ok(template.includes("FIRECRAWL_URL=http://fc.example:3002"));
    assert.ok(template.includes("FIRECRAWL_API_KEY=••••••••"), "扩展密钥掩码占位");
    assert.ok(template.includes("MINERU_URL=http://mineru.example:8000"));
    assert.ok(!template.includes(secretToken), "模板不得含明文面板令牌");
    assert.ok(!template.includes(firecrawlSecret), "模板不得含明文扩展密钥");

    const panelInput = nodeByAria(host, "面板对接地址");
    const runtimeSelect = nodeByAria(host, "任务线运行时");
    const engineInput = nodeByAria(host, "引擎标识");
    assert.ok(panelInput && runtimeSelect && engineInput, "三个可编辑控件齐备");
    assert.equal(panelInput.value, "https://panel.example:1615/api/engine/v1/report");
    assert.equal(runtimeSelect.value, "sm75");
    assert.equal(engineInput.value, "Qwen4-35B-A3B-FP8");
    assert.equal(runtimeSelect.children.length, 3, "运行时下拉 3 项");
    assert.deepEqual(runtimeSelect.children.map((o) => o.value), ["sm75", "rt", "fl"]);

    panelInput.value = "https://engine-host.example:9443/api/engine/v1/report";
    panelInput.oninput();
    assert.ok(ui.getTemplate().includes("SM75_PANEL_URL=https://engine-host.example:9443/api/engine/v1/report"), "面板地址可改并即时更新模板");
    runtimeSelect.value = "rt";
    runtimeSelect.onchange();
    assert.ok(ui.getTemplate().includes("SM75_ENGINE_RUNTIME=rt"), "运行时切换即时更新模板");
    runtimeSelect.value = "fl";
    runtimeSelect.onchange();
    assert.ok(ui.getTemplate().includes("SM75_ENGINE_RUNTIME=fl"));
    engineInput.value = "eng-custom";
    engineInput.oninput();
    assert.ok(ui.getTemplate().includes("SM75_ENGINE_ID=eng-custom"));

    // 显示令牌 → 调 token 端点，模板短暂含明文；再点隐藏 → 回到掩码
    const revealBtn = buttonByText(host, "显示令牌");
    assert.ok(revealBtn, "显示令牌按钮在册");
    await revealBtn.onclick();
    assert.equal(tokenCalls.length, 1, "点按显示令牌才请求 token 端点");
    assert.ok(ui.getTemplate().includes(`SM75_PANEL_TOKEN=${secretToken}`));
    assert.equal(revealBtn.textContent, "隐藏令牌");
    await revealBtn.onclick();
    assert.ok(ui.getTemplate().includes("SM75_PANEL_TOKEN=••••••••"));
    assert.ok(!ui.getTemplate().includes(secretToken));
    assert.equal(revealBtn.textContent, "显示令牌");

    // 隐藏状态下「复制令牌」：取 token 后仅进剪贴板，不进入 DOM 模板
    copied.length = 0;
    const copyTokenBtn = buttonByText(host, "复制令牌");
    assert.ok(copyTokenBtn, "复制令牌按钮在册");
    await copyTokenBtn.onclick();
    assert.deepEqual(copied, [secretToken], "复制令牌写入剪贴板");
    assert.ok(!ui.getTemplate().includes(secretToken), "复制令牌不改变掩码模板");

    // 隐藏状态下「复制环境变量」：先取 token 再拼模板（含真实 token），DOM 模板保持掩码
    copied.length = 0;
    const copyEnvBtn = buttonByText(host, "复制环境变量");
    assert.ok(copyEnvBtn, "复制环境变量按钮在册");
    await copyEnvBtn.onclick();
    assert.equal(copied.length, 1);
    const envText = copied[0];
    assert.ok(envText.includes(`SM75_PANEL_TOKEN=${secretToken}`), "复制内容含真实令牌");
    assert.ok(envText.includes("SM75_PANEL_URL=https://engine-host.example:9443/api/engine/v1/report"));
    assert.ok(envText.includes("SM75_ENGINE_ID=eng-custom"));
    assert.ok(envText.includes("SM75_ENGINE_RUNTIME=fl"));
    assert.ok(envText.includes("POWER_MODE=pstate"));
    assert.ok(envText.includes("FIRECRAWL_API_KEY=••••••••"), "扩展密钥仍为掩码占位");
    assert.ok(!envText.includes(firecrawlSecret), "复制内容不含扩展密钥明文");
    assert.ok(!ui.getTemplate().includes(secretToken), "复制后 DOM 模板仍为掩码");
    assert.ok(host.textContent.includes("已复制环境变量模板"));
  });

  // 剪贴板不可用 → 回退提示（不抛错）
  await withClipboard({ clipboard: { writeText: async () => { throw Error("denied"); } } }, async () => {
    const host = new FakeEl("div");
    host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
    const ui = mountEngineOnboarding(host, { api });
    await ui.load();
    await buttonByText(host, "复制令牌").onclick();
    assert.ok(host.textContent.includes("复制失败") && host.textContent.includes("剪贴板不可用"), "剪贴板失败回退提示");
  });
});

test("Q76-7 UI：面板未设置 SM75_PROBE_TOKEN 时提示且不泄漏伪令牌", async () => {
  const payload = onboardingInfo({
    req: { headers: { host: "panel.example:1615" }, socket: {} },
    env: {},
    engine: { id: "", model: "", runtime: "" },
  });
  let tokenCalls = 0;
  const api = async (url) => {
    if (url === "/console-api/engine/onboarding") return payload;
    if (url === "/console-api/engine/onboarding/token") {
      tokenCalls += 1;
      return { token: "", available: false };
    }
    throw Error("unexpected api: " + url);
  };
  const copied = [];
  await withClipboard({ clipboard: { writeText: async (text) => { copied.push(text); } } }, async () => {
    const host = new FakeEl("div");
    host.ownerDocument = { createElement: (tag) => new FakeEl(tag) };
    const ui = mountEngineOnboarding(host, { api });
    assert.equal(payload.hasProbeToken, false);
    await ui.load();
    assert.ok(host.textContent.includes("面板未设置 SM75_PROBE_TOKEN"), "提示未配置面板令牌");
    assert.ok(ui.getTemplate().includes("SM75_PANEL_TOKEN=••••••••"));
    await buttonByText(host, "显示令牌").onclick();
    assert.equal(tokenCalls, 1);
    assert.ok(host.textContent.includes("无法显示令牌"));
    assert.ok(!ui.getTemplate().includes("undefined"));
    copied.length = 0;
    await buttonByText(host, "复制环境变量").onclick();
    assert.equal(copied.length, 1);
    assert.ok(copied[0].includes("SM75_PANEL_TOKEN=••••••••"));
    assert.ok(copied[0].includes(`SM75_ENGINE_ID=${ENGINE_ID_PLACEHOLDER}`), "空引擎标识用占位");
    assert.ok(!copied[0].includes("undefined"));
  });
});
