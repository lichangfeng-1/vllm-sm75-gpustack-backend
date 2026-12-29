// PANEL-v49：输入框拖拽把手置顶（textarea 之上、卡片顶边）＋向上拖增高/向下拖缩小＋ArrowUp 增高/ArrowDown 减小＋最高硬上限 min(40vh, 360px*--ui-fs)。
// 零卡、无浏览器、无外部依赖；单独新文件理由：v49 方向/上限与 v47（布局/把手样式）、v48（发送禁用）职责分离。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (rel) => fs.readFileSync(path.join(consoleDir, rel), "utf8");
const appSrc = read("public/app.js");
const htmlSrc = read("public/index.html");
const styleSrc = read("public/style.css");

test("v49-① 把手置顶：DOM 顺序 把手→textarea→底部行；role=separator/grip；title/aria 文案「向上拖动增高」；样式/滚动保留", () => {
  const formStart = htmlSrc.indexOf('<form id="chatForm">');
  const formEnd = htmlSrc.indexOf("</form>", formStart);
  const form = htmlSrc.slice(formStart, formEnd);
  const handleIdx = form.indexOf('id="promptResizeHandle"');
  const promptIdx = form.indexOf('id="prompt"');
  const controlsIdx = form.indexOf('class="chat-controls"');
  assert.ok(handleIdx > 0 && handleIdx < promptIdx && promptIdx < controlsIdx, "DOM 顺序：顶部把手 → textarea → 底部行（v49 置顶）");
  const hb = form.slice(handleIdx, form.indexOf(">", form.indexOf('class="composer-resize-grip"')) + 1);
  assert.ok(hb.includes('role="separator"') && hb.includes('aria-orientation="horizontal"') && hb.includes('class="composer-resize-handle"') && hb.includes('class="composer-resize-grip"'), "把手节点属性（separator/aria/类/三线 grip）保留");
  assert.ok(hb.includes("向上拖动增高"), "aria-label/title 文案改为向上拖动增高");
  assert.ok(!hb.includes("向下拖动增高"), "旧「向下拖动增高」文案已移除");
  assert.ok(form.indexOf('class="chat-attach-group"') > controlsIdx && form.indexOf('id="sendChat"') > controlsIdx, "底部行布局未动（左附件右发送）");
  const promptRule = styleSrc.slice(styleSrc.indexOf("#chat #prompt {"), styleSrc.indexOf("}", styleSrc.indexOf("#chat #prompt {")) + 1);
  assert.ok(promptRule.includes("resize: none;") && promptRule.includes("overflow-y: auto;") && promptRule.includes("max-height: 40vh;"), "resize:none / overflow-y:auto / 兜底 max-height:40vh 保留");
  assert.ok(styleSrc.includes("#chat .composer-resize-handle {") && styleSrc.includes("cursor: ns-resize;") && styleSrc.includes("#chat .composer-resize-grip {"), "把手样式（ns-resize/三线）保留");
  // 顶部把手位于卡片内（#chatForm 顶部 padding 内），视觉不贴边（沿用 6px*fs 顶部留白）
  assert.ok(styleSrc.includes("padding: calc(6px * var(--ui-fs, 1)) 0 calc(2px * var(--ui-fs, 1));"), "#chatForm 顶部留白保留");
});

test("v49-② 方向与最高硬上限：onPromptMove startH-(clientY-startY)；ArrowUp 增高/ArrowDown 减小；maxH=min(40vh,360*fs)（读 --ui-fs）且 autoGrow/setPromptHeight 同钳", () => {
  // 方向：向上拖（clientY 减小）→ startH - dy 增大；向下拖 → 减小
  assert.ok(appSrc.includes("setPromptHeight(promptDragging.startH - (e.clientY - promptDragging.startY))"), "onPromptMove 方向反转：startH-(clientY-startY)");
  assert.ok(!appSrc.includes("setPromptHeight(promptDragging.startH + (e.clientY - promptDragging.startY))"), "旧向下拖增高公式已移除");
  assert.ok(appSrc.includes('e.key === "ArrowUp" ? 24 : -24'), "keydown：ArrowUp 增高(+24) / ArrowDown 减小(-24)");
  assert.ok(!appSrc.includes('e.key === "ArrowDown" ? 24 : -24'), "旧 ArrowDown 增高公式已移除");
  assert.ok(appSrc.includes('promptResizeHandle.addEventListener("dblclick", resetPromptHeight);'), "双击复位保留");
  assert.ok(appSrc.includes("function resetPromptHeight()") && appSrc.includes("promptManualH = 0;"), "复位清 manual 高度保留");
  // 最高硬上限：读取 --ui-fs；maxH = Math.max(minH, Math.min(round(0.4*innerHeight), round(360*fs)))
  const limitsStart = appSrc.indexOf("function promptLimits() {");
  const limitsEnd = appSrc.indexOf("\n  }", limitsStart) + 4;
  const limits = appSrc.slice(limitsStart, limitsEnd);
  assert.ok(limits.includes('getPropertyValue("--ui-fs")') && limits.includes("|| 1"), "fs 读 --ui-fs（缺省 1）");
  assert.ok(limits.includes("const maxH = Math.max(minH, Math.min(Math.round(window.innerHeight * 0.4), Math.round(360 * fs)));"), "maxH=min(40vh, 360px*fs) 硬上限公式在册");
  assert.ok(limits.includes("const minH = parseFloat(cs.minHeight) || 52;"), "min 2 行（52px*fs）下限不变");
  // setPromptHeight 与 autoGrowPrompt 均使用 promptLimits 的 maxH 钳制
  for (const fn of ["function autoGrowPrompt() {", "function setPromptHeight(height) {"]) {
    const s0 = appSrc.indexOf(fn);
    const body = appSrc.slice(s0, appSrc.indexOf("\n  }", s0) + 4);
    assert.ok(body.includes("promptLimits()") || body.includes("maxH"), fn + " 使用 promptLimits.maxH 钳制");
  }
  const grow = appSrc.slice(appSrc.indexOf("function autoGrowPrompt() {"), appSrc.indexOf("\n  }", appSrc.indexOf("function autoGrowPrompt() {")) + 4);
  assert.ok(grow.includes("const need = Math.min(Math.max(el.scrollHeight, minH, promptManualH), maxH);"), "autoGrowPrompt 仍钳 maxH（自动增高受限）");
  const setH = appSrc.slice(appSrc.indexOf("function setPromptHeight(height) {"), appSrc.indexOf("\n  }", appSrc.indexOf("function setPromptHeight(height) {")) + 4);
  assert.ok(setH.includes("Math.min(Math.max(Math.round(height), Math.round(minH)), maxH)"), "setPromptHeight 钳 [minH,maxH]（拖到上限停住）");
  // 公式期望值（独立核对）：min(40vh, 360*fs)，且不低于 minH
  const cap = (vh, fs) => { const minH = 52 * fs; return Math.max(minH, Math.min(Math.round(vh * 0.4), Math.round(360 * fs))); };
  assert.equal(cap(1080, 1), 360, "1920x1080 fs1 → min(432,360)=360");
  assert.equal(cap(2160, 1), 360, "4K fs1 → 360（360px 硬上限生效）");
  assert.equal(cap(2160, 2), 720, "4K fs2 → min(864,720)=720（360*fs）");
  assert.equal(cap(900, 2), 360, "900 高 fs2 → min(360,720)=360（40vh 生效）");
  assert.equal(cap(1080, 0.71), 256, "1080 fs0.71 → round(360*0.71)=256");
});
