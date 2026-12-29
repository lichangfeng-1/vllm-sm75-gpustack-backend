// PANEL-v43（窗口UI-W4FIX）：修 BROWSER-V42 MINOR——① apply() 同步 documentElement.dataset.sm75ColorMode（浅色 glass 令牌随主题）；
// ② .gpu-card/.card 等玻璃底不被 @scope 旧规则与动态主题 !important 压住（body .gpu-card 更高特异性＋!important）。
// 零卡、无浏览器、无外部依赖。既有断言零改动（只增）。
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

test("w4fix-① 主题属性同步：app.js apply() 设 documentElement.dataset.sm75ColorMode=mode（含 colorScheme），各切模式入口均经 apply()", () => {
  const i = appSrc.indexOf("function apply() {");
  assert.ok(i > 0, "app.js 含 apply()");
  const block = appSrc.slice(i, appSrc.indexOf("button.onclick", i));
  assert.ok(block.includes("const rootEl = doc.documentElement;"), "apply() 取根元素");
  assert.ok(block.includes("if (rootEl.dataset.sm75ColorMode !== mode) rootEl.dataset.sm75ColorMode = mode;"), "apply() 同步 data-sm75-color-mode（与 appearance-bootstrap 首屏一致）");
  assert.ok(block.includes("if (rootEl.style.colorScheme !== mode) rootEl.style.colorScheme = mode;"), "apply() 同步 color-scheme");
  // 入口检查：按钮 / sm75-set-theme / storage / sm75-toggle-local / embedded observer 均以 apply() 收敛
  const entry = appSrc.slice(appSrc.indexOf("button.onclick = () => {"), appSrc.indexOf("new MutationObserver(() => {\n    if (readFontScale() !== fontScale) apply();"));
  for (const needle of [
    "mode = mode === \"dark\" ? \"light\" : \"dark\";\n    persistMode();\n    apply();",
    "if (embedded || ![\"light\", \"dark\"].includes(e.detail) || mode === e.detail) return;\n    mode = e.detail;\n    persistMode();\n    apply();",
    "mode = [\"light\", \"dark\"].includes(e.newValue) ? e.newValue : \"dark\";\n      apply();",
    "if (embedded) return;\n    mode = mode === \"dark\" ? \"light\" : \"dark\";\n    persistMode();\n    apply();",
    "if (m !== mode) {\n        mode = m;\n        apply();\n      }",
  ]) assert.ok(entry.includes(needle), "切模式入口经 apply()：" + needle.slice(0, 40));
  // 浅色 glass 令牌值（与 style.css W4 段一致，本修不篡改取值）
  assert.ok(styleSrc.includes(":root[data-sm75-color-mode=\"light\"] {") && styleSrc.includes("--glass-bg: rgba(255, 255, 255, 0.68);") && styleSrc.includes("--glass-bg-strong: rgba(255, 255, 255, 0.86);"), "浅色 glass 令牌在册");
});

test("w4fix-② .gpu-card/.card 玻璃底：body 前缀高特异性＋!important 压过 @scope 旧规则/动态 !important；[data-row=\"1\"] 蓝边保留；零裸 hex", () => {
  const idx = styleSrc.indexOf("PANEL-v43（窗口UI-W4FIX / BROWSER-V42 MINOR）");
  assert.ok(idx > 0, "style.css 含 PANEL-v43 修复段");
  const fix = styleSrc.slice(idx);
  assert.ok(fix.includes("body .gpu-card, body .card, body .profile-card, body .hardware-card {\n  background: var(--glass-bg) !important;\n  border-color: var(--glass-border);\n  border-radius: var(--glass-radius-card);\n}"), "卡片组以 body 前缀（(0,1,1)>(0,1,0)）压过 @scope 旧规则，背景 !important 压过动态 css() 的 --card !important");
  assert.ok(fix.includes("body .chat-parameter-panel { background: var(--glass-bg-strong) !important; }"), "参数面板玻璃强底压过动态 !important");
  // 旧 .gpu-card 在 @scope 内（:100–:2582）→ 文档内写明根因；[data-row="1"] 边框规则仍在且未被 !important 覆盖
  const scopeStart = styleSrc.indexOf("@scope (body)");
  const legacyGpu = styleSrc.indexOf(".gpu-card {");
  assert.ok(legacyGpu > scopeStart && legacyGpu < styleSrc.indexOf(".gpu-card {", legacyGpu + 10), "旧 .gpu-card 在 @scope 内");
  assert.ok(styleSrc.includes(".gpu-card[data-row=\"1\"] {\n  border-color: color-mix(in srgb, var(--blue) 60%, var(--line));"), "data-row=1 高亮蓝边保留");
  assert.ok(!/body \.gpu-card[^{]*\{[^}]*border-color:\s*var\(--glass-border\)\s*!important/.test(fix), "不得用 !important 改 .gpu-card border-color（否则压掉 data-row=1 高亮）");
  // 玻璃组仍覆盖 .gpu-card/.card（blur 生效）
  const blurGroup = styleSrc.slice(styleSrc.indexOf("/* 结构表面：磨砂"), styleSrc.indexOf("/* 结构表面：磨砂") + 900);
  assert.ok(blurGroup.includes(".gpu-card"), "blur 组含 .gpu-card（配合半透明底生效）");
  // 零裸 hex（W4FIX 段与 host 尾段约束保持）
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(fix), "W4FIX 段零裸 hex");
  const hostIdx = styleSrc.indexOf("PANEL-v37（窗口UI-W2-IMPL/Q192/K3）");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(styleSrc.slice(hostIdx)), "host 尾段（含 W4/W4FIX 追加）零裸 hex");
});
