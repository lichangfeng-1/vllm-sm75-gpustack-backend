// PANEL-v44：顶栏“•••”溢出面板被 #liveSummary 遮挡（#appHeader z-index 20）；
// 吞吐测试页（speedtest iframe）恢复原页上半截（#langToggle/黄色感谢横幅/排行榜链接/.api-selector/#apiDescription），
// 仅保留手填 API 输入区隐藏；SQL 页不回归。
// 零卡、无浏览器、无外部依赖。改既有断言（panel-ui-w1/w2/w3/w4 隐藏组相关）已写理由见对应测试说明。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySpeedtestPage, applySqlPage, speedtestTargetDefaults } from "../original-tests.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const origSrc = read("original-tests.mjs");

test("v44-① 顶栏层叠：#appHeader z-index:20 高于 #liveSummary；溢出面板/浮层/毛玻璃回退不坏", () => {
  const rule = "#appHeader:not([hidden]) { z-index: 20; }";
  assert.ok(styleSrc.includes(rule), "PANEL-v44 段含 #appHeader z-index:20 规则");
  const v44Start = styleSrc.indexOf("/* ===== PANEL-v44");
  const w4Start = styleSrc.indexOf("/* ===== PANEL-v42");
  assert.ok(v44Start > w4Start && v44Start > 0, "PANEL-v44 段位于 W4/PANEL-v42 玻璃段之后（覆盖生效）");
  assert.ok(styleSrc.indexOf(rule) > styleSrc.indexOf("#consoleSidebar, aside, #appHeader, #liveSummary, .host-card"), "z-index 规则在 W4 blur 组之后");
  // 溢出面板自身 z-index:90 保留；后置浮层仍在上：taskDrawer / chat-parameter-panel z-index:20（DOM 在后），dialog 顶层
  const panelBlock = styleSrc.slice(styleSrc.indexOf(".header-overflow-panel {"), styleSrc.indexOf(".header-overflow-section"));
  assert.ok(panelBlock.includes("z-index:90;") && panelBlock.includes("position:absolute;"), "溢出面板 position:absolute + z-index:90 保留");
  const drawerBlock = styleSrc.slice(styleSrc.indexOf("#taskDrawer {"), styleSrc.indexOf("#taskDrawer {") + 120);
  const paramBlock = styleSrc.slice(styleSrc.indexOf(".chat-parameter-panel {"), styleSrc.indexOf(".chat-parameter-panel {") + 400);
  assert.ok(drawerBlock.includes("z-index: 20;"), "#taskDrawer z-index:20 保留（DOM 在后仍压 header）");
  assert.ok(paramBlock.includes("z-index: 20;"), ".chat-parameter-panel z-index:20 保留");
  // 毛玻璃不降级：W4 blur 组仍含 #appHeader/#liveSummary/#liveSummary，回退分支仍在
  assert.ok(styleSrc.includes("#consoleSidebar, aside, #appHeader, #liveSummary, .host-card, .gpu-card, .profile-card,"), "W4 blur 组含 #appHeader/#liveSummary");
  assert.ok(styleSrc.includes("backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));"), "backdrop-filter 主声明保留");
  assert.ok(styleSrc.includes("@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))"), "@supports 回退分支保留");
  assert.ok(styleSrc.includes("@media (prefers-reduced-transparency: reduce)"), "prefers-reduced-transparency 回退分支保留");
});

test("v44-② 吞吐测试页上半截恢复：h1/#langToggle/黄色横幅/Leaderboard/.api-selector/#apiDescription 不隐藏；手填 API 仍隐藏", () => {
  const defaults = speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg");
  const html = "<html><head><title>t</title></head><body><div class=\"container\"><h1>大模型 Prefill &amp; Decode 性能测试工具<button id=\"langToggle\">English</button></h1><div style=\"background: #fffbf0\">感谢 <a href=\"LLM_Speed_Test_v3_Leaderboard.html\">查看测速排行榜</a></div><div class=\"api-selector\"><div class=\"api-option active\">OpenAI兼容接口</div></div><div class=\"api-description\" id=\"apiDescription\"><h3>OpenAI兼容接口测试说明</h3></div><div class=\"config-section\"><h2>API 信息</h2></div><div class=\"form-group\"><input id=\"apiUrl\"></div><div class=\"form-group\"><input id=\"modelName\"></div><div class=\"form-group\"><input id=\"apiKey\"></div><input id=\"backendUrl\" value=\"\"></div></body></html>";
  const out = applySpeedtestPage(html, defaults, { prefix: "/bench-app/speedtest", engine: "" });
  for (const sel of ["body:has(#backendUrl) #langToggle", 'body:has(#backendUrl) .container>div[style*="fffbf0"]', "body:has(#backendUrl) .container>div[data-sm75-benchmark-notice]", 'body:has(#backendUrl) a[href*="Leaderboard"]', "body:has(#backendUrl) .container>h1"]) {
    assert.ok(!out.includes(sel), "原页上半截不再被隐藏：" + sel);
  }
  assert.ok(!out.includes(".api-selector,#apiDescription"), "手填隐藏 CSS 不再包含 .api-selector/#apiDescription");
  assert.ok(origSrc.includes("data-sm75-hide-handfill") && out.includes(".form-group:has(#apiUrl)") && out.includes(".form-group:has(#modelName)") && out.includes(".form-group:has(#apiKey)"), "手填 API 输入区仍隐藏（#apiUrl/#modelName/#apiKey）");
  assert.ok(out.includes('id="langToggle"') && out.includes("api-selector") && out.includes('id="apiDescription"') && out.includes("LLM_Speed_Test_v3_Leaderboard.html"), "原页上半截元素仍在 HTML 中（未被删除）");
  assert.ok(out.includes("body:has(#backendUrl) .container{max-width:100%!important") && out.includes("body:has(#backendUrl) .container>h2{margin:calc(8px*var(--ui-fs,1)) 0!important}"), "壳布局样式保留（container/h2）");
  assert.ok(out.includes("body h1{font-size:calc(18px*var(--ui-fs,1))!important;line-height:1.4!important}"), "h1 走共享 18px*fs 层级");
});

test("v44-③ SQL 页不回归：手填 API 输入仍隐藏；speedtest 专属恢复不泄漏到 SQL", () => {
  const defaults = speedtestTargetDefaults({ available: true, api: "openai-completions", baseUrl: "http://10.0.0.5:40000/v1", model: "m1", apiKey: "sk-1", note: "n" }, "m-arg");
  const sqlHtml = "<html><head></head><body><header><div class=\"header-title\"><h1>LLM SQL Local Benchmark</h1><p>1:1 本地独立测试模块</p></div></header><section class=\"config-card\"><h3><strong>Quick Start</strong></h3><ol><li>x</li></ol></section><input id=\"api-endpoint\"><input id=\"api-key\"><input id=\"api-model\"></body></html>";
  const outQ = applySqlPage(sqlHtml, defaults, { prefix: "/bench-app/sql", engine: "" });
  assert.ok(outQ.includes("data-sm75-hide-handfill") && outQ.includes(".input-group:has(#api-endpoint)") && outQ.includes(".input-group:has(#api-key)") && outQ.includes(".input-group:has(#api-model)"), "SQL 手填 API 输入仍隐藏");
  assert.ok(!outQ.includes(".api-selector,#apiDescription"), "SQL 页不引入 speedtest 专属选择器");
  assert.ok(!outQ.includes("body:has(#backendUrl) #langToggle"), "SQL 页不引入 speedtest 隐藏/恢复规则");
  assert.ok(outQ.includes("data-sm75-theme") && outQ.includes("data-sm75-bench-shell"), "SQL 外壳主题仍注入");
  assert.ok(!outQ.includes("header-title h1{display:none") && !outQ.includes("body:has(#api-endpoint)>header"), "SQL 头部恢复（h1/版本 tag/副标题不隐藏不压缩）");
});
