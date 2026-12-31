// W12 静态防耦合：console 源码不得再出现旧 SM75 引擎耦合标记（A3 严格 0 模式）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const consoleDir = path.join(here, "..");

const PATTERNS = [
  "pstate-command.json",
  "libnvidia-api.so.1",
  "127.0.0.1:8000",
  "SM75_VLLM_BIN",
  "QSA_",
  "SM75_FP8_WINDOWS",
  "SM75_FIT_FP8_PER_SEQ",
  "SM75_FOUR_WAY_PREFILL",
  "VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET",
  "AUTO_SLEEP",
];

function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "test" || ent.name === "branding" || ent.name === "node_modules" || ent.name === "data") continue;
      out.push(...walk(p));
    } else if (/\.(mjs|js|css|html|json|py)$/.test(ent.name)) {
      out.push(p);
    }
  }
  return out;
}

test("A3 严格 0 模式：console 源码无旧引擎耦合标记", () => {
  const offenders = [];
  for (const file of walk(consoleDir)) {
    const text = fs.readFileSync(file, "utf8");
    for (const pat of PATTERNS) {
      if (text.includes(pat)) {
        const line = text.slice(0, text.indexOf(pat)).split("\n").length;
        offenders.push(`${path.relative(consoleDir, file)}:${line} 含 ${pat}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "旧耦合标记残留:\n" + offenders.join("\n"));
});

test("server.mjs：旧 /api/power/p8 路由已退役", () => {
  const server = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  assert.ok(!server.includes('"/api/power/p8"'), "旧 /api/power/p8 路由字面量应已删除");
  assert.ok(!server.includes('"/api/power"'), "旧 /api/power 路由字面量应已删除");
});

test("server.mjs：W4/W9 新链路关键标记仍在（防误删）", () => {
  const server = fs.readFileSync(path.join(consoleDir, "server.mjs"), "utf8");
  for (const marker of [
    "/api/engine/v1/report",
    "/api/engine/v1/state",
    "/api/engine/v1/command",
    "engineReport.enqueue",
    "selectProbeFrame",
    "syncPanelExtensions",
  ]) {
    assert.ok(server.includes(marker), `新链路标记丢失: ${marker}`);
  }
});

test("public：P8 三控件与 sm75P8 标记仍在（防误删）", () => {
  const app = fs.readFileSync(path.join(consoleDir, "public", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(consoleDir, "public", "index.html"), "utf8");
  for (const id of ["sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺控件 ${id}`);
    assert.ok(app.includes(id), `app.js 缺引用 ${id}`);
  }
  assert.ok(!app.includes('api("/console-api/power")'), "旧 /console-api/power 前端调用应已移除");
});

test("standalone.mjs：nvapi 直读与 P8 supervisor 拉起段已退役", () => {
  const standalone = fs.readFileSync(path.join(consoleDir, "standalone.mjs"), "utf8");
  assert.ok(!standalone.includes("pstate-supervisor.sh"), "supervisor 拉起段应已删除");
  assert.ok(!standalone.includes("powerState()"), "powerState 本地文件读取应已删除");
});
