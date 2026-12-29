// PANEL-v45：qwen4 完整 7 档思考等级映射；助手回复卡片气泡；GPU 实时状态 0.5s 刷新。

// 零卡、无浏览器、无外部依赖。改既有断言（panel-ui-w3 ⑤ qwen4 四档→七档；header-layout/w2 hardwareStamp 5s→0.5s）已写理由见对应测试说明。

import { test } from "node:test";

import assert from "node:assert/strict";

import fs from "node:fs";

import path from "node:path";

import { fileURLToPath } from "node:url";

import {

  THINKING_LEVELS, THINKING_LEVEL_LABELS, harnessThinking, chatThinkingCapabilities,

} from "../chat-config.mjs";
import { applySqlPage, speedtestTargetDefaults } from "../original-tests.mjs";



const here = path.dirname(fileURLToPath(import.meta.url));

const consoleDir = path.join(here, "..");

const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");

const styleSrc = read("public/style.css");

const appSrc = read("public/app.js");

if (!globalThis.document) globalThis.document = { getElementById: () => null };

const appModule = await import("../public/app.js");

const { thinkingOptionList } = appModule;



test("v45-① qwen4 完整 7 档：capabilities/labels/effortMap/请求映射（minimal→low、max→xhigh、off→不传 effort）", () => {

  const qwen4 = { args: ["/nonexistent/model", "--reasoning-parser", "qwen4"] };

  const cap = chatThinkingCapabilities(qwen4);

  assert.deepEqual(cap.thinkingLevels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"], "qwen4 7 档全开");

  assert.equal(cap.thinkingMode, "reasoning-effort");

  assert.deepEqual(cap.thinkingLabels, THINKING_LEVEL_LABELS, "中文标签全量透出");

  assert.deepEqual(cap.effortMap, { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" });

  assert.deepEqual(harnessThinking(qwen4).reasoningEfforts, { off: null, minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" });

  // 下拉选项：模型默认＋7 档（中文标签）

  const opts = thinkingOptionList(cap);

  assert.deepEqual(opts.map((o) => o.value), ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max"]);

  assert.deepEqual(opts.map((o) => o.label), ["模型默认", "关闭", "极低", "低", "中", "高", "极高", "最大"]);

  // 请求映射样例（与 app.js 公式一致：off→enable_thinking:false 且不传 reasoning_effort；其余用 effortMap）

  const mapReq = (lv) => (lv === "off" ? { enable_thinking: false } : { enable_thinking: true, reasoning_effort: cap.effortMap[lv] || lv });

  assert.deepEqual(mapReq("off"), { enable_thinking: false });

  assert.deepEqual(mapReq("minimal"), { enable_thinking: true, reasoning_effort: "low" });

  assert.deepEqual(mapReq("low"), { enable_thinking: true, reasoning_effort: "low" });

  assert.deepEqual(mapReq("medium"), { enable_thinking: true, reasoning_effort: "medium" });

  assert.deepEqual(mapReq("high"), { enable_thinking: true, reasoning_effort: "high" });

  assert.deepEqual(mapReq("xhigh"), { enable_thinking: true, reasoning_effort: "xhigh" });

  assert.deepEqual(mapReq("max"), { enable_thinking: true, reasoning_effort: "xhigh" });

  assert.ok(appSrc.includes('const kwargs = { enable_thinking: effort !== "off" };') && appSrc.includes('if (effort !== "off")') && appSrc.includes('kwargs.reasoning_effort = (chatDefaults.effortMap && chatDefaults.effortMap[effort]) || effort;'), "app.js 请求映射接线在册");

  assert.ok(THINKING_LEVELS.length === 7 && THINKING_LEVELS[1] === "minimal" && THINKING_LEVELS[6] === "max", "DSH 词表不变");

});



test("v45-② 回复气泡：#chat .message.assistant 卡片气泡（圆角/半透明底/边/阴影/内边距；无 backdrop-filter；暗浅 token）", () => {

  const v45 = styleSrc.slice(styleSrc.indexOf("/* ===== PANEL-v45"));

  assert.ok(v45.length > 200 && v45.includes("#chat .message.assistant {"), "PANEL-v45 段在册");

  const rule = v45.slice(v45.indexOf("#chat .message.assistant {"), v45.indexOf("}", v45.indexOf("#chat .message.assistant {")) + 1);

  for (const decl of [

    "border-radius: var(--glass-radius-card);",

    "background: var(--glass-bg);",

    "border: 1px solid var(--glass-border);",

    "box-shadow: var(--glass-shadow-soft);",

    "padding: calc(12px * var(--ui-fs, 1)) calc(16px * var(--ui-fs, 1));",

  ]) assert.ok(rule.includes(decl), "助手气泡应含 " + decl);

  assert.ok(!rule.includes("backdrop-filter"), "不给每条消息加 backdrop-filter（用半透明实底）");

  // W4 毛玻璃排除项语义保持：blur 组仍不含 .message.assistant/.message.user

  const blurGroup = styleSrc.slice(styleSrc.indexOf("/* 结构表面：磨砂"), styleSrc.indexOf("/* 结构表面：磨砂") + 900);

  assert.ok(!blurGroup.includes(".message.assistant") && !blurGroup.includes(".message.user"), "W4 blur 组仍排除消息元素");

  // 用户气泡与 thinking/meta 规则不回归

  assert.ok(styleSrc.includes("#chat .message.user {\n  background: color-mix(in srgb, var(--chat-bubble) 84%, transparent);"), "用户气泡玻璃规则保留");

  assert.ok(styleSrc.includes("#chat .message.assistant .message-meta {") && styleSrc.includes("#chat .message.assistant details.thinking .thinking-body {"), "thinking/meta 规则保留");

  // 暗/浅 token 定义仍在（各 ≥2 处 --glass-bg: 定义）

  assert.ok((styleSrc.match(/--glass-bg:/g) || []).length >= 2, "--glass-bg 暗/浅 token 均在册");

  assert.ok(styleSrc.includes("--glass-border:") && styleSrc.includes("--glass-shadow-soft:") && styleSrc.includes("--glass-radius-card:"), "边框/阴影/圆角 token 在册");

});



test("v45-③ GPU 实时状态 0.5s：独立 hardwareTimer＋互斥＋可见性＋dispose＋文案＋gpuHistory 600/300s；refreshTimer 5s 保留", () => {

  const idx = appSrc.indexOf("const hardwareTimer = setInterval");

  assert.ok(idx > 0, "独立 hardwareTimer 在册");

  const slice = appSrc.slice(idx, idx + 520);

  for (const needle of ["}, 500);", "hwRefreshing", 'document.visibilityState === "hidden"', "$(\"monitorLiveView\").hidden", "refreshHardwareOnce"])

    assert.ok(slice.includes(needle), "hardwareTimer 应含 " + needle);

  assert.ok(appSrc.includes("async function refreshHardwareOnce()") && appSrc.includes("if (hwRefreshing || disposed) return;"), "互斥包装 refreshHardwareOnce 在册");

  assert.ok(appSrc.includes("await refreshHardwareOnce();"), "refresh() 经互斥包装调用");

  assert.ok(appSrc.includes('"每 0.5 秒更新 · "'), "hardwareStamp 文案改 0.5 秒");

  assert.ok(appSrc.includes("if (history.length > 600) history.shift();") && appSrc.includes("(p) => p.time >= data.time - 300"), "gpuHistory 0.5s 适配（同帧去重＋cap 600＋300s 窗）");

  assert.ok(appSrc.includes("clearInterval(hardwareTimer);"), "dispose 清理 hardwareTimer");

  assert.ok(appSrc.includes("}, 5000);"), "refreshTimer 5s 分频保留");

});


test("v45-④ SQL 页头部恢复：h1/版本 tag/副标题不被隐藏或压缩；config-card/Quick Start 规则保留；common 字阶在", () => {
  const sqlHtml = "<html><head></head><body><header><div class=\"header-title\"><h1>LLM SQL Local Benchmark <span class=\"version-tag\">V1.2.6-sm75.2（20261224）</span></h1><p>1:1 本地独立测试模块 · AdventureWorks 数据集</p></div></header><section class=\"config-card\"><h3><strong>Quick Start</strong></h3><ol><li>x</li></ol></section><input id=\"api-endpoint\"></body></html>";
  const outQ = applySqlPage(sqlHtml, speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg"), { prefix: "/bench-app/sql", engine: "" });
  assert.ok(!outQ.includes("header-title h1{display:none"), "sqlCss 不含 header-title h1{display:none");
  assert.ok(!outQ.includes("body:has(#api-endpoint)>header"), "不再压缩/覆盖 SQL header padding 与 p 字号颜色");
  // v46：SQL 不再注入 common/config-card 扁平覆写，保留原页 javier 样式；仅 style 标记＋手填隐藏/note。
  assert.ok(outQ.includes("<style data-sm75-theme data-sm75-bench-shell>"), "SQL 壳 style 标记在");
  for (const banned of ["body h1{font-size:calc(18px", "body:has(#api-endpoint) section.config-card:has(>h3 strong)", "section.config-card:has(>h3 strong) ol{font-size:calc(11px*var(--ui-fs,1))!important"]) assert.ok(!outQ.includes(banned), "SQL 壳不得扁平覆写：" + banned.slice(0, 40));
  assert.ok(outQ.includes("data-sm75-hide-handfill") && outQ.includes("data-sm75-test-note"), "SQL 手填隐藏/note 仍在");
  assert.ok(outQ.includes("LLM SQL Local Benchmark") && outQ.includes("V1.2.6-sm75.2") && outQ.includes("AdventureWorks"), "原页头元素仍在 HTML 中");
});
