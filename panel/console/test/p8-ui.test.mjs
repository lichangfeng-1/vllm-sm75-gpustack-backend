// W9 静态断言：P8 面板 UI 接线（命令路由＋三控件＋绑定），零浏览器环境
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, "../server.mjs"), "utf8");
const html = fs.readFileSync(path.join(here, "../public/index.html"), "utf8");
const app = fs.readFileSync(path.join(here, "../public/app.js"), "utf8");

test("server：命令入队路由＝双前缀＋登录门＋enqueue", () => {
  assert.ok(
    server.includes(
      'u.pathname === "/api/engine/v1/command" || u.pathname === "/console-api/engine/v1/command"',
    ),
    "双前缀路由在册",
  );
  const routeBlock = server.slice(
    server.indexOf('"/api/engine/v1/command"'),
    server.indexOf("engineReport.enqueue") + 200,
  );
  assert.ok(routeBlock.includes('if (!logged(req)) return json(res, { error: "请先登录" }, 401)'), "登录门在册");
  assert.ok(routeBlock.includes("engineReport.enqueue"), "调用 enqueue");
  // 挂载点须在 harness bridge 整段转发 /api/* 之前
  const bridgeAt = server.indexOf('return bridge.emit("request", req, res)');
  assert.ok(server.indexOf('"/api/engine/v1/command"') < bridgeAt, "先于 bridge 转发挂载");
});

test("index.html：三控件 id 齐＋hidden＋数值边界", () => {
  for (const id of ["sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply"])
    assert.ok(html.includes(`id="${id}"`), `缺控件 ${id}`);
  assert.ok(html.includes('min="30"'), "输入下限 30");
  assert.ok(html.includes('max="86400"'), "输入上限 86400");
  // 顺序：sm75P8 → Active → IdleSeconds → IdleApply → monitorLogs
  const order = ["sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply", "monitorLogs"]
    .map((id) => html.indexOf(`id="${id}"`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "控件顺序保持");
});

test("app.js：p8 改走命令路由＋三 op 绑定＋校验文案", () => {
  assert.ok(app.includes('api("/console-api/engine/v1/command", { op: "p8" })'), "p8 走新路由");
  assert.ok(!app.includes('api("/console-api/power/p8"'), "旧 power/p8 前端调用已移除");
  assert.ok(app.includes('{ op: "active" }'), "active 绑定");
  assert.ok(app.includes("op: \"set_idle_timeout\""), "set_idle_timeout 绑定");
  assert.ok(app.includes("30–86400"), "非法秒数 notice");
  assert.ok(app.includes('["sm75P8", "sm75PActive", "sm75PIdleSeconds", "sm75PIdleApply"]'), "显隐同步");
  // Q112/A57：P 态控件移入 #headerOverflowPanel 溢出菜单；fitHeader 不再向侧栏搬迁，显隐/处理器不变。
  assert.ok(app.includes('$("sm75PGroup").hidden = p8Visible'), "P 态组显隐同步保留（溢出菜单内）");
  assert.ok(html.includes('id="headerOverflow"') && html.includes('id="headerOverflowPanel"'), "Q112：更多控制溢出菜单在册");
});
