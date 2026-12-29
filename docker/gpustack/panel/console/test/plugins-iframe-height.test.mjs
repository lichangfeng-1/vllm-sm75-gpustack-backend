// Q80/A26 插件页 DSH iframe 高度自适应静态断言（零卡、无浏览器、无外部依赖）：
// plugins 页 iframe 模式恢复 #harness 弹性列 + #root 弹性占满，iframe 高度随可用内容高度自适应；
// 不写死 px/vh；旧内嵌 DOM 规则与 #nativePluginSettingsSurface 设置入口保留；其它页面选择器不受影响。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "..", "public");
const styleSrc = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");
const appSrc = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
const htmlSrc = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");

const PLUGINS = 'main[data-page="plugins"]';
const HARNESS_IFRAME = `${PLUGINS} > #harness:not([hidden]):has(> #root > iframe[data-sm75-native])`;
const ROOT_IFRAME = `${PLUGINS} #harness > #root:has(> iframe[data-sm75-native])`;
const FRAME = `${PLUGINS} #root > iframe[data-sm75-native]`;
const SURFACE_EMPTY = `${PLUGINS} #nativePluginSettingsSurface:empty`;

function ruleBlock(css, selector, label) {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, label || `style.css 缺少规则 ${selector}`);
  const open = css.indexOf("{", start);
  assert.ok(open >= 0, `规则 ${selector} 缺少 {`);
  const close = css.indexOf("}", open);
  assert.ok(close >= 0, `规则 ${selector} 未闭合`);
  return { index: start, body: css.slice(open + 1, close) };
}

test("Q80/A26 plugins iframe 模式：#harness 保持弹性列且外层 overflow:hidden（滚动交给 DSH 内部）", () => {
  const { body } = ruleBlock(styleSrc, HARNESS_IFRAME);
  assert.ok(body.includes("overflow:hidden"), "iframe 模式 #harness 应 overflow:hidden，避免外层内层双滚动");
  assert.ok(!body.includes("overflow-y:auto"), "iframe 模式 #harness 不得保留外层纵向滚动");
  const base = ruleBlock(styleSrc, "#harness:not([hidden])", "缺少基础 #harness:not([hidden]) 规则").body;
  for (const decl of ["display: flex", "flex-direction: column", "flex: 1", "min-height: 0"]) {
    assert.ok(base.includes(decl), `基础 #harness:not([hidden]) 应保留 ${decl}`);
  }
});

test("Q80/A26 plugins iframe 模式：#root 弹性占满剩余高度（显式覆盖旧 flex:0 0 auto;height:auto）", () => {
  const legacy = ruleBlock(styleSrc, `${PLUGINS} #harness > #root`, "旧 plugins #root 规则应保留（直接挂载模式）");
  assert.ok(legacy.body.includes("flex:0 0 auto"), "旧直接挂载规则保留不变");
  const { index, body } = ruleBlock(styleSrc, ROOT_IFRAME);
  assert.ok(index > legacy.index, "iframe 模式覆盖规则应位于旧规则之后");
  for (const decl of ["display:flex", "flex:1 1 0", "min-height:0", "width:100%"]) {
    assert.ok(body.includes(decl), `iframe 模式 #root 应含 ${decl}`);
  }
  assert.ok(!body.includes("flex:0 0 auto"), "iframe 模式 #root 不得停留在 flex:0 0 auto");
});

test("Q80/A26 plugins iframe 高度：iframe[data-sm75-native] 100% 填充，无固定 px/vh 高度", () => {
  const { body } = ruleBlock(styleSrc, FRAME);
  assert.ok(body.includes("height:100%"), "iframe 应以 height:100% 填充确定高度的父容器");
  assert.ok(body.includes("flex:1 1 0"), "iframe 应以 flex 弹性填充");
  assert.ok(body.includes("min-height:0"), "iframe 应允许收缩（min-height:0）");
  assert.ok(body.includes("width:100%"), "iframe 宽度 100% 避免横向溢出");
  assert.ok(!/\d+(\.\d+)?px/.test(body), "plugins iframe 规则不得写死 px 高度/尺寸");
  assert.ok(!/\d+(\.\d+)?d?v[wh]/.test(body), "plugins iframe 规则不得使用 vh/vw 固定值");
  assert.ok(
    appSrc.includes('frame.style.cssText = "border:0;width:100%;height:100%;display:block;background:var(--bg)"'),
    "ensureNativeFrame 内联样式应保持 width/height 100%（无固定 px）",
  );
  assert.ok(!/frame\.style\.[a-zA-Z]+\s*=\s*["'][^"']*\d+px/.test(appSrc), "ensureNativeFrame 不得写死 px 高度");
  assert.ok(!/\.height\s*=\s*["']\d+px/.test(appSrc), "app.js 不得给工作台 iframe 写死 px 高度");
});

test("Q80/A26 plugins 空设置容器不占高：:empty 隐藏，设置入口规则保留", () => {
  const empty = ruleBlock(styleSrc, SURFACE_EMPTY);
  assert.ok(empty.body.includes("display:none"), "空的 #nativePluginSettingsSurface 应 display:none 不挤占 iframe 高度");
  const legacy = ruleBlock(styleSrc, `${PLUGINS} #nativePluginSettingsSurface`, "既有设置入口规则应保留");
  assert.ok(legacy.body.includes("flex:0 0 auto"), "非空设置区保持文档流（flex:0 0 auto）");
  assert.ok(styleSrc.includes(`${PLUGINS} #nativePluginSettingsSurface [data-slot="settings.section"] > *`), "设置区子项规则保留");
});

test("Q80/A26 新规则全部限定 plugins 页，其它页面基础规则不回归", () => {
  for (const selector of [HARNESS_IFRAME, ROOT_IFRAME, FRAME, SURFACE_EMPTY]) {
    assert.ok(selector.startsWith(PLUGINS), `新规则须限定 ${PLUGINS}: ${selector}`);
    ruleBlock(styleSrc, selector);
  }
  const baseRoot = ruleBlock(styleSrc, "#harness > #root", "基础 #harness > #root 规则应保留").body;
  for (const decl of ["flex:1", "min-height:0", "width:100%", "border:0", "border-radius:0"]) {
    assert.ok(baseRoot.includes(decl), `基础 #harness > #root 应保留 ${decl}`);
  }
  const baseFrame = ruleBlock(styleSrc, "iframe", "全局 iframe 规则应保留").body;
  assert.ok(baseFrame.includes("width: 100%"), "全局 iframe 宽度规则保留");
});

test("Q80/A26 document.title 与插件入口 hidden 逻辑未改", () => {
  assert.ok(htmlSrc.includes("<title>VLLM-SM75 工作台</title"), "index.html 固定标题不变");
  assert.ok(!/document\.title\s*=/.test(appSrc), "app.js 不新增 document.title 赋值");
  assert.ok(
    htmlSrc.includes('<button id="harnessPlugins" data-page="plugins" hidden>插件</button'),
    "插件入口按钮保持 hidden（入口仍在 DSH iframe 内）",
  );
  assert.ok(appSrc.includes('const nativeRoutes = new Set(["harness", "usage", "plugins"]);'), "nativeRoutes 仍含 plugins");
  assert.ok(appSrc.includes('$("nativePluginSettingsSurface").hidden = id !== "plugins";'), "设置面显隐逻辑不变");
  assert.ok(
    htmlSrc.includes('<section id="harness" hidden>') &&
      htmlSrc.includes('<div id="root" class="dsh-surface" hidden></div>') &&
      htmlSrc.includes('<div id="nativePluginSettingsSurface" class="dsh-surface" hidden></div>'),
    "index.html #harness 内 #root 与 #nativePluginSettingsSurface 结构不变",
  );
});
