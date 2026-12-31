// PANEL-v28 SSD 格隐藏修复回归（BROWSER-V27 E2E FAIL：ssdCell.hidden=true 仍显示「SSD —」）。
// 根因：live-summary 是 Shadow DOM 组件，文档级 [hidden]{display:none!important}（style.css 多处）
// 不穿 shadow 边界；shadow 内作者规则 .item{display:grid} 优先级高于 UA 的 [hidden] 规则。
// 修法：shadow <style> 内补 .item[hidden]{display:none}（specificity (0,2,0) > .item (0,1,0)）。
// 纯源码级静态断言，零卡零网络零 DOM，镜像内可跑（全 pass，不得 skip）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");
const read = (...p) => fs.readFileSync(path.join(consoleDir, ...p), "utf8");

const liveSrc = read("public/live-summary.js");
const styleSrc = read("public/style.css");

test("v28-① shadow 样式含 .item[hidden] 隐藏规则（display:none）", () => {
  const rule = liveSrc.match(/\.item\[hidden\]\s*\{[^}]*display\s*:\s*none[^}]*\}/);
  assert.ok(rule, "live-summary.js shadow <style> 必须存在 .item[hidden]{display:none}");
  // 不得反写成 display:grid/inherit 之类
  assert.ok(!/\.item\[hidden\]\s*\{[^}]*display\s*:\s*(?!none)\w/.test(liveSrc), ".item[hidden] 不得携带其它 display 值");
});

test("v28-② 规则位于 .item{display:grid} 之后（顺序＋specificity 双保险）", () => {
  const gridPos = liveSrc.search(/\.item\s*\{[^}]*display\s*:\s*grid/);
  const hidePos = liveSrc.search(/\.item\[hidden\]\s*\{/);
  assert.ok(gridPos >= 0, ".item{display:grid} 仍在案（原布局不动）");
  assert.ok(hidePos > gridPos, ".item[hidden] 规则须在 .item 之后（同表来源时后者胜出）");
});

test("v28-③ ssdCell 仍走 hidden 属性驱动（非改渲染逻辑，锁行为口径）", () => {
  assert.ok(/ssdCell\.hidden\s*=\s*true/.test(liveSrc), "初始 hidden=true（无数据不显示）");
  assert.ok(/ssdCell\.hidden\s*=\s*!ssdActive/.test(liveSrc), "tick 按 ssdActive 切换 hidden");
  assert.ok(/dataset\.metric\s*=\s*"ssd"/.test(liveSrc), "SSD 格标记在案");
});

test("v28-④ 既有隐藏语义不回归：shadow :host([hidden]) 与文档级 [hidden] !important 均保留", () => {
  assert.ok(/:host\(\[hidden\]\)\s*\{\s*display\s*:\s*none\s*\}/.test(liveSrc), "shadow :host([hidden]) 在案");
  const docHidden = styleSrc.match(/\[hidden\]\s*\{\s*display\s*:\s*none\s*!important/g) || [];
  assert.ok(docHidden.length >= 3, "style.css 文档级 [hidden]{display:none!important} 段未被改动（≥3 处）");
});

test("v28-⑤ 同族封闭：live-summary 是面板唯一 attachShadow 组件，修复范围无遗漏", () => {
  const publicDir = path.join(consoleDir, "public");
  const shadowFiles = fs
    .readdirSync(publicDir)
    .filter((f) => /\.(js|html)$/.test(f))
    .filter((f) => {
      try {
        return /attachShadow/.test(fs.readFileSync(path.join(publicDir, f), "utf8"));
      } catch {
        return false;
      }
    });
  assert.deepEqual(shadowFiles, ["live-summary.js"], "shadow 组件仅 live-summary.js（其它 .item 无 hidden 语义）");
});
