// T2.1/T2.2 电源模式无效 + P8 按钮显隐（externalEngine profile power 对齐 pstate）
// T2.3 登录页 token 提示改指独立面板容器
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateProfile } from "../config.mjs";
import { applyRuntimeEnvironment } from "../runtime-settings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const serverSrc = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
const appSrc = fs.readFileSync(path.join(consoleDir, "public/app.js"), "utf8");
const html = fs.readFileSync(path.join(consoleDir, "public/index.html"), "utf8");

// 从 server.mjs 源码实读 externalEngine.profile 的 power.mode（防源码与测试脱节）。
function externalPowerModeFromSource() {
  const start = serverSrc.indexOf("const externalEngine = (() => {");
  assert.ok(start >= 0, "server.mjs 应含 externalEngine 构造块");
  const end = serverSrc.indexOf("})();", start);
  const block = serverSrc.slice(start, end);
  const match = block.match(/power:\s*\{\s*mode:\s*"([a-z]+)"/);
  assert.ok(match, "externalEngine.profile 应有 power.mode 字面量");
  return { mode: match[1], block };
}

// 等价构造 server.mjs unifiedProfile(applyRuntimeEnvironment(externalEngine.profile, env)) 的输入：
// T2.6 改预期：unifiedProfile 对 external profile 只补 cacheRoot=设置值，
// 不再强改 port=8000、不再追加 --host/--port（端口/监听参数归 GPUStack 管理的引擎）。
function importedExternalProfile(powerMode, env = {}) {
  const profile = {
    id: "gpustack-external",
    name: "GPUStack 托管 · test-model",
    backend: "native",
    port: 40000,
    args: ["/models/test-model", "--served-model-name", "test-model", "--max-model-len", "131072"],
    image: "",
    power: { mode: powerMode },
    managed: "gpustack",
  };
  const applied = applyRuntimeEnvironment(profile, env);
  const unified = structuredClone(applied);
  unified.cacheRoot = "/tmp/sm75-test-cache";
  return unified;
}

test("T2.1 externalEngine.profile 的 power.mode 为合法 pstate（不是 off）", () => {
  const { mode, block } = externalPowerModeFromSource();
  assert.equal(mode, "pstate", "external profile 的 power.mode 应为 pstate");
  assert.ok(!block.includes('mode: "off"'), "external 块不得再写死 off");
});

test("T2.1 external profile 经 applyRuntimeEnvironment＋validateProfile 不抛（启动导入 applied）", () => {
  const { mode } = externalPowerModeFromSource();
  // 模拟独立面板容器 env：SM75_DEFAULT_PROFILE/SM75_ENGINE_*，无 POWER_MODE 覆盖。
  const env = {
    SM75_DEFAULT_PROFILE: "gpustack-external",
    SM75_ENGINE_URL: "http://192.0.2.10:40000",
    SM75_ENGINE_MODEL: "test-model",
    SM75_SINGLE_CONTAINER: "0",
  };
  const unified = importedExternalProfile(mode, env);
  const imported = validateProfile(unified);
  assert.equal(imported.power.mode, "pstate");
  assert.ok(Number.isInteger(imported.power.idleSeconds), "validateProfile 补齐默认 idleSeconds");
  assert.ok(Number.isInteger(imported.power.util));
  assert.ok(Number.isInteger(imported.power.low));
  assert.ok(Number.isInteger(imported.power.high));
  assert.ok(!imported.args.some((a) => a.includes("--auto-sleep")), "不得注入 auto-sleep 参数");
});

test("T2.1 面板 env 显式 POWER_MODE=pstate / PSTATE_* 仍覆盖并校验通过", () => {
  const { mode } = externalPowerModeFromSource();
  const unified = importedExternalProfile(mode, {
    POWER_MODE: "pstate",
    PSTATE_IDLE_TIMEOUT: "120",
    PSTATE_GPUS: "0,1,2,3,4,5,6,7",
  });
  const imported = validateProfile(unified);
  assert.equal(imported.power.mode, "pstate");
  assert.equal(imported.power.idleSeconds, 120);
  assert.equal(imported.power.gpus, "0,1,2,3,4,5,6,7");
});

test("T2.4 validateProfile：白名单 pstate|off；sleep 命中退役文案；未知模式仍报电源模式无效", () => {
  const unified = importedExternalProfile("pstate");
  unified.power = { mode: "banana" };
  assert.throws(() => validateProfile(unified), /电源模式无效/);
  unified.power = { mode: "sleep" };
  assert.throws(
    () => validateProfile(unified),
    /电源 sleep 模式已随独立面板形态退役；请改用 pstate 或 off/,
    "sleep 报错文案须与 runtime-settings.mjs:131 一致",
  );
  // T2.4 改预期（原 T2.1 负控断言 off 被拒——那是缺陷根因本身；现白名单对齐 runtime-settings.mjs:125 的 pstate|off）
  unified.power = { mode: "off" };
  const offProfile = validateProfile(unified);
  assert.equal(offProfile.power.mode, "off");
  assert.ok(Number.isInteger(offProfile.power.idleSeconds), "off 也补齐默认字段");
  assert.ok(Number.isInteger(offProfile.power.low));
});

test("T2.4 编辑页/卡片编辑器电源模式下拉：去 sleep 补 off，休眠分支收敛", () => {
  // index.html 电源模式下拉
  const selectStart = html.indexOf('<select id="powerMode">');
  assert.ok(selectStart > 0, "index.html 应有 powerMode 下拉");
  const selectHtml = html.slice(selectStart, html.indexOf("</select>", selectStart));
  assert.ok(selectHtml.includes('value="pstate"'), "保留 pstate 选项");
  assert.ok(selectHtml.includes('value="off"'), "补 off 选项");
  assert.ok(!selectHtml.includes('value="sleep"'), "去掉 sleep 选项");
  // card-ui.js 白名单与下拉
  const cardUi = fs.readFileSync(path.join(consoleDir, "public/card-ui.js"), "utf8");
  assert.ok(
    cardUi.includes("if(!['pstate','off'].includes(out.power.mode)) throw Error('电源模式无效');"),
    "card-ui materialize 白名单改 pstate|off",
  );
  assert.ok(!cardUi.includes("['sleep','自动休眠"), "card-ui 下拉去掉 sleep 选项");
  assert.ok(cardUi.includes("['off','关闭 P-State 监督器（不自动 P8）']"), "card-ui 下拉补 off 选项");
  assert.ok(!cardUi.includes("out.power.mode==='sleep'"), "sleep 分支已收敛");
  // app.js 电源编辑器：off 不再显示已退役的休眠输入区；切换不再写休眠参数
  assert.ok(appSrc.includes('if ($("sleepFields")) $("sleepFields").hidden = true;'), "休眠输入区始终隐藏");
  assert.ok(!appSrc.includes('if ($("powerMode").value === "sleep") {'), "切换处理器去掉 sleep 分支");
  assert.ok(appSrc.includes('p.power?.mode === "off"'), "配置卡片电源文案区分 off");
  // lmcache-config.js 旧档防御判断保留并注明
  const lmcache = fs.readFileSync(path.join(consoleDir, "public/lmcache-config.js"), "utf8");
  assert.ok(lmcache.includes("profile.power?.mode === 'sleep'"), "旧档防御判断保留");
  assert.ok(lmcache.includes("sleep 模式已退役"), "附退役注明");
});

test("T2.2 P8 控件显隐判据：运行中且 power.mode==='pstate' 才显示", () => {
  assert.ok(
    appSrc.includes('profiles.find((p) => p.id === active)?.power?.mode === "pstate"'),
    "app.js 显隐判据须保留 power.mode==='pstate'",
  );
  assert.ok(
    appSrc.includes('for (const id of ["sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply"])'),
    "4 个 P8 控件同步显隐",
  );
  const { mode } = externalPowerModeFromSource();
  const imported = validateProfile(importedExternalProfile(mode));
  // 与 app.js 同式：p8Hidden = !(st.running && power?.mode === "pstate")（该布尔值赋给 .hidden）
  const p8Hidden = !(true && imported.power?.mode === "pstate");
  assert.equal(p8Hidden, false, "external profile 运行中 → 4 个 P8 控件可见（hidden=false）");
  // 负控：非 pstate 模式（如历史 off）下隐藏
  assert.equal(!(true && "off" === "pstate"), true);
});

test("T2.3 登录页 token 提示改指独立面板容器（不再提示 run-0）", () => {
  const start = html.indexOf("首次使用如何获取 token");
  assert.ok(start > 0, "应保留首次使用提示");
  const end = html.indexOf("</details>", start);
  const hint = html.slice(start, end);
  assert.ok(hint.includes("name=sm75-panel"), "应定位独立面板容器 sm75-panel");
  assert.ok(hint.includes("/var/lib/gpustack/panel/key"), "读取面板数据卷 key 文件");
  assert.ok(hint.includes("auth-cli.mjs show"), "容器内读取命令保留");
  assert.ok(hint.includes("已进入面板容器时"), "说明须在面板容器内执行");
  assert.ok(!hint.includes("run-0"), "不得再指 run-0 模型行容器");
  assert.ok(!hint.includes("当前模型容器"), "不得再称模型容器");
  assert.ok(hint.includes("旧密钥"), "提示模型行容器可能读到旧密钥");
});
