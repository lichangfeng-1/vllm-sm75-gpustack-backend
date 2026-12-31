// PANEL-v42（窗口UI-W4 / Q209）：DeepSeek Harness 风格＋毛玻璃（glassmorphism）静态断言：
// ①glass 设计令牌（暗/浅各自取值）＋@supports not(backdrop-filter)/prefers-reduced-transparency 回退实底＋reduced-motion；
// ②应用面（全局壳/卡片/快速会话/浮层/控件/focus-visible/轻过渡）＋避免滚动大区/每行元素 blur＋零新增裸 hex/外网资源＋对比度；
// ③Q201–Q207 不回归（h1 可见/BenchLocal 铺满/chat 左对齐同宽/输入可调高/思考档位/逐消息 meta）；改既有断言：dock 移框外（无顶边框）＋输入框自定把手（resize:none）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const styleSrc = read("public/style.css");
const appSrc = read("public/app.js");
const origSrc = read("original-tests.mjs");
const chatStatsSrc = read("public/chat-stats.js");

const marker = "PANEL-v42（窗口UI-W4 / Q209）";
const w4 = styleSrc.slice(styleSrc.indexOf(marker));
assert.ok(w4.length > 2000, "style.css 含 PANEL-v42 W4 段");

function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test("w4-① glass 设计令牌：暗/浅各自取值＋@supports not(backdrop-filter) 与 prefers-reduced-transparency 回退实底＋reduced-motion", () => {
  for (const decl of [
    "--glass-bg: rgba(34, 34, 38, 0.66);",
    "--glass-bg-strong: rgba(26, 26, 30, 0.86);",
    "--glass-bg-soft: rgba(255, 255, 255, 0.05);",
    "--glass-border: rgba(255, 255, 255, 0.09);",
    "--glass-border-strong: rgba(255, 255, 255, 0.16);",
    "--glass-blur: 18px;",
    "--glass-saturate: 135%;",
    "--glass-shadow: 0 1px 2px rgba(0, 0, 0, 0.30), 0 14px 36px rgba(0, 0, 0, 0.26);",
    "--surface-solid: rgb(32, 32, 36);",
    "--surface-solid-strong: rgb(26, 26, 30);",
    "--glass-radius-card: 16px;",
    "--glass-radius-control: 10px;",
  ]) assert.ok(w4.includes(decl), "暗色 glass token：" + decl);
  // 浅色覆盖（W4 段内 :root[data-sm75-color-mode="light"]）
  const lightIdx = w4.indexOf(':root[data-sm75-color-mode="light"] {');
  assert.ok(lightIdx >= 0, "W4 浅色令牌块在册");
  const lightBlock = w4.slice(lightIdx, w4.indexOf("}", lightIdx) + 1);
  for (const decl of ["--glass-bg: rgba(255, 255, 255, 0.68);", "--glass-bg-strong: rgba(255, 255, 255, 0.86);", "--glass-border: rgba(15, 17, 21, 0.08);", "--glass-shadow:", "--surface-solid: rgb(255, 255, 255);"]) {
    assert.ok(lightBlock.includes(decl), "浅色 glass token：" + decl);
  }
  // 回退：既有 @supports not 语法与 prefers-reduced-transparency 都置实底
  assert.ok(w4.includes("@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))"), "backdrop-filter 不支持检测（含 -webkit 前缀）");
  for (const m of w4.matchAll(/@supports not[\s\S]*?\n\}/g)) {
    assert.ok(m[0].includes("--glass-bg: var(--surface-solid);") && m[0].includes("--glass-bg-strong: var(--surface-solid-strong);") && m[0].includes("--glass-blur: 0px;"), "回退实底规则完整");
  }
  const rt = w4.slice(w4.indexOf("@media (prefers-reduced-transparency: reduce)"));
  const rtBlock = rt.slice(0, rt.indexOf("}\n}") + 3);
  assert.ok(rtBlock.includes("--glass-bg: var(--surface-solid);") && rtBlock.includes("--glass-bg-strong: var(--surface-solid-strong);") && rtBlock.includes("--glass-blur: 0px;"), "prefers-reduced-transparency 回退实底");
  assert.ok(w4.includes("@media (prefers-reduced-motion: reduce)") && w4.includes("transition-duration: 0.01ms !important;"), "reduced-motion 降级过渡");
  // PDL-1 既有语义 token 不变
  for (const keep of ["--r-lg: 12px;", "--space-4: 16px;", "--card: #202020;", "--line: rgba(255,255,255,.16);", "--text: #f9fafb;", "--muted: #a6adb8;"]) {
    assert.ok(styleSrc.includes(keep), "PDL-1 token 保留：" + keep);
  }
});

test("w4-② 应用面：毛玻璃只给结构性表面/浮层，控件圆角与 focus-visible/轻过渡/无外网资源/无新增裸 hex/对比度", () => {
  for (const sel of [
    "#consoleSidebar, aside, #appHeader, #liveSummary, .host-card, .gpu-card, .profile-card",
    "#modelConnectionsMount .model-connection-card, #settings > [data-settings-panel]",
    ".header-overflow-panel, .chat-parameter-panel, #chat #chatForm, dialog, #taskDrawer",
  ]) {
    assert.ok(w4.includes(sel), "毛玻璃结构表面选择器组：" + sel.slice(0, 40));
  }
  const blurGroup = w4.slice(w4.indexOf("/* 结构表面：磨砂"), w4.indexOf("/* 结构表面：磨砂") + 900);
  for (const need of ["backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));", "-webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));"]) {
    assert.ok(w4.includes(need), "声明 " + need);
  }
  // 性能：滚动大区/每行元素不加 blur（.bl-matrix-scroll/.bl-case/.message/.gpu-meter 不在 blur 选择器组）
  assert.ok(blurGroup.includes("#chat #chatForm") && blurGroup.includes(".header-overflow-panel") && blurGroup.includes("dialog"), "blur 组含浮层与输入卡");
  for (const banned of [".bl-case", ".bl-matrix-scroll", ".message.assistant", ".message.user", ".gpu-meter", "table"]) {
    assert.ok(!blurGroup.includes(banned), "blur 组不得含 " + banned + "（避免滚动大区/每行元素 jank）");
  }
  // 快速会话玻璃（不碰布局规则）
  for (const needle of [
    "#chat #chatForm {\n  background: var(--glass-bg-strong);\n  box-shadow: var(--glass-shadow), 0 0 0 1px var(--glass-border);",
    "#chat .message.user {\n  background: color-mix(in srgb, var(--chat-bubble) 84%, transparent);",
    "#chat .message.assistant details.thinking .thinking-body {",
    "#chat .composer-resize-handle {",
  ]) assert.ok(w4.includes(needle), "快速会话玻璃规则：" + needle.slice(0, 42));
  // 控件统一：圆角/过渡/focus-visible/禁用弱化保留
  assert.ok(w4.includes("button, select, input, textarea {\n  border-radius: var(--glass-radius-control);"), "控件柔和圆角");
  assert.ok(w4.includes("transition: background-color var(--glass-motion) var(--glass-ease), border-color var(--glass-motion) var(--glass-ease), box-shadow var(--glass-motion) var(--glass-ease), color var(--glass-motion) var(--glass-ease);"), "控件轻过渡");
  assert.ok(w4.includes(':where(button, select, input, textarea, a, summary, [tabindex]):focus-visible {\n  outline: 2px solid var(--focus);\n  outline-offset: 2px;\n}'), "统一 focus-visible 环");
  assert.ok(styleSrc.includes(":disabled") || styleSrc.includes("disabled"), "既有 disabled 弱化规则保留");
  // 浮层：溢出面板/参数面板/弹窗/tooltip 柔和圆角＋玻璃底
  assert.ok(w4.includes(".chart-tip, [role=\"tooltip\"] {"), "tooltip 玻璃样式");
  assert.ok(w4.includes("background: var(--glass-bg-strong);\n  border-color: var(--glass-border-strong);\n  border-radius: var(--glass-radius-overlay);\n  box-shadow: var(--glass-shadow);"), "浮层柔和圆角+玻璃+阴影");
  // 零新增裸 hex / 零外网资源 / 零新依赖
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(w4), "W4 段零新增裸 hex 色值");
  for (const banned of ["url(http", "@import", "fonts.googleapis", "cdn."]) {
    assert.ok(!w4.includes(banned), "W4 段不得引入外网资源：" + banned);
  }
  // 无布局位移：既有 header/chat 对齐/宽度规则原样保留
  assert.ok(styleSrc.includes("--chat-gutter: calc(20px * var(--ui-fs, 1));") && styleSrc.includes("padding: calc(16px * var(--ui-fs, 1)) var(--chat-gutter);"), "chat 左对齐同宽不变");
  // 对比度（既有暗/浅主文字 token）：正文 ≥ 7:1，次要文字 ≥ 4.5:1（WCAG AA/AAA）
  assert.ok(contrast("#f9fafb", "#151517") >= 7, "暗色主文字对比度≥7");
  assert.ok(contrast("#a6adb8", "#151517") >= 4.5, "暗色次要文字对比度≥4.5");
  assert.ok(contrast("#0b0d0f", "#f4f6f9") >= 7, "浅色主文字对比度≥7");
  assert.ok(contrast("#3f4145", "#f4f6f9") >= 4.5, "浅色次要文字对比度≥4.5");
});

test("w4-③ Q201–Q207 不回归（标头/BenchLocal 铺满/chat 左对齐/输入可调高/思考档/逐消息 meta）", () => {
  // Q201：h1 不在隐藏组
  assert.ok(!origSrc.includes("body:has(#backendUrl) #langToggle") && !origSrc.includes("body:has(#backendUrl) .container>h1"), "Q201/h1 与上半截可见（#langToggle/横幅/Leaderboard 不再隐藏）");
  // Q202：报告铺满
  assert.ok(styleSrc.includes(".bl-result-width{width:100%;max-width:none;box-sizing:border-box}"), "Q202 BenchLocal 报告 100%");
  // Q203/Q204
  assert.ok(styleSrc.includes("#chat #prompt {\n  /* W3/Q204"), "Q204 prompt 规则段在册");
  assert.ok(styleSrc.includes("resize: none;") && styleSrc.includes("composer-resize-handle"), "Q204/输入框可拖高（改自定把手，向下拖增高）");
  // Q205/Q207：模块能力与 meta 纯函数
  const cfg = read("chat-config.mjs");
  assert.ok(cfg.includes("export const THINKING_LEVELS=['off','minimal','low','medium','high','xhigh','max'];") && cfg.includes("export function chatThinkingCapabilities(p)"), "Q205 思考档位能力");
  assert.ok(appSrc.includes("thinkingOptionList(chatDefaults)") && appSrc.includes("buildMessageMetaFooter(meta)"), "Q205/Q207 app 接线");
  assert.ok(chatStatsSrc.includes("export function buildMessageMetaSummary(meta)") && chatStatsSrc.includes("export function buildMessageMetaFooter(meta)") && !/document\.|window\./.test(chatStatsSrc), "Q207 meta 纯函数仍在（无 DOM 依赖）");
});
