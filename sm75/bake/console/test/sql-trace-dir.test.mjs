// PANEL-PERSIST（2026-12-27）：SQL trace/summary/zip 不再写 extensions/sql/trace_log
// （数据卷 extensions 会被 PANEL_VERSION 同步门整体替换→丢数据），改落面板数据根卷 root/sql-trace-log：
// 1) run_server.py 新增 trace_log_dir()：优先 env SM75_SQL_TRACE_DIR，缺省保持旧路径；save_trace/save_summary/download_zip 三处经它取目录。
// 2) console/original-tests.mjs 启动 original-test-server.py 时 spawn env 传 SM75_SQL_TRACE_DIR=this.root/sql-trace-log。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const runServerSrc = fs.readFileSync(path.join(panelDir, "extensions/sql/run_server.py"), "utf8");
const originalTestsSrc = fs.readFileSync(path.join(panelDir, "console/original-tests.mjs"), "utf8");

const count = (src, re) => [...src.matchAll(re)].length;

test("P1 run_server.py：trace_log_dir() 读 env SM75_SQL_TRACE_DIR，缺省回旧路径 extensions/sql/trace_log", () => {
  const fn = runServerSrc.match(/def trace_log_dir\(\):([\s\S]*?)\n\n/);
  assert.ok(fn, "须定义 trace_log_dir()");
  assert.ok(fn[1].includes('os.environ.get("SM75_SQL_TRACE_DIR")'), "trace_log_dir() 须读 env SM75_SQL_TRACE_DIR");
  assert.ok(
    fn[1].includes('os.path.join(os.path.dirname(os.path.abspath(__file__)), "trace_log")'),
    "env 缺省时保持旧路径（os.path.join(脚本目录, trace_log)）"
  );
  assert.match(fn[1], /\bor\b/, "空 env 须回退旧路径（or）");
});

test("P2 run_server.py：save_trace/save_summary/download_zip 三处经 trace_log_dir() 取目录（旧字面量仅剩函数体内 1 处）", () => {
  assert.equal(count(runServerSrc, /=\s*trace_log_dir\(\)/g), 3, "三处 handler 均调用 trace_log_dir()");
  assert.equal(
    count(runServerSrc, /os\.path\.join\(os\.path\.dirname\(os\.path\.abspath\(__file__\)\), "trace_log"\)/g),
    1,
    "旧路径字面量只保留在 trace_log_dir() 缺省分支"
  );
  assert.ok(!runServerSrc.includes('trace_log_dir = os.path.join'), "不得残留旧的 trace_log 目录赋值");
  assert.ok(!/trace_log_dir\s*=\s*trace_log_dir\(\)/.test(runServerSrc), "同名局部变量会遮蔽函数导致 UnboundLocalError");
  assert.equal(count(runServerSrc, /os\.path\.join\(trace_dir,\s*batch_id\)/g), 3, "三处 batch_dir 均由 trace_dir 拼接");
  assert.ok(runServerSrc.includes("os.path.exists(trace_dir)"), "download_zip 兜底分支也走 trace_dir");
});

test("P3 original-tests.mjs：spawn env 含 SM75_SQL_TRACE_DIR=this.root/sql-trace-log 且保留原 env 字段", () => {
  const m = originalTestsSrc.match(/\{env:\{([^{}]*)\},stdio:/);
  assert.ok(m, "start() 须有 spawn env 对象");
  const envBody = m[1];
  assert.match(
    envBody,
    /SM75_SQL_TRACE_DIR\s*:\s*path\.join\(this\.root\s*,\s*(['"])sql-trace-log\1\)/,
    "spawn env 传 SM75_SQL_TRACE_DIR=path.join(this.root,'sql-trace-log')"
  );
  for (const keep of [
    "...process.env",
    "SM75_ENGINE_KEY:this.keyFn()",
    "SM75_ENGINE_KEY_FILE:path.join(this.root,'engine-key.current')",
    "SM75_CONTAINER_IP:ip",
  ]) {
    assert.ok(envBody.includes(keep), `保留原 spawn env 字段：${keep}`);
  }
});
