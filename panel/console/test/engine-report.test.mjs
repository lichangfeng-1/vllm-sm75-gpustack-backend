import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngineReport } from "../engine-report.mjs";

const TOKEN = "unit-test-token";

let clock = 1_766_700_000_000; // ms
const now = () => clock;

function mk(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sm75-probe-"));
  return {
    dir,
    er: createEngineReport({
      root: opts.root === false ? null : dir,
      token: TOKEN,
      commandTimeoutMs: opts.commandTimeoutMs ?? 30_000,
      now,
    }),
  };
}

function frame(over = {}) {
  return JSON.stringify({
    schema: "sm75.probe.v1",
    engine_id: "eng-a",
    runtime: "sm75",
    ts: clock / 1000,
    seq: 100,
    probe: { version: "1.0.0", interval_s: 2 },
    gpus: [{ index: 0, uuid: "GPU-1", name: "Tesla T10", pstate: "P8" }],
    engine: { up: true },
    ...over,
  });
}
const bearer = (t = TOKEN) => ({ authorization: `Bearer ${t}` });

test("401：缺 token / 错 token", async () => {
  const { er } = mk();
  assert.equal((await er.ingest(frame(), {})).status, 401);
  assert.equal((await er.ingest(frame(), bearer("wrong"))).status, 401);
});

test("200：合法帧入 last-known，state stale=false pending=0", async () => {
  const { er } = mk();
  const r = await er.ingest(frame(), bearer());
  assert.equal(r.status, 200);
  assert.deepEqual(r.payload, { ok: true, commands: [] });
  const st = er.getState();
  const e = st.engines["eng-a"];
  assert.ok(e, "last-known 存在");
  assert.equal(e.stale, false);
  assert.equal(e.pending_commands, 0);
  assert.equal(e.interval_s, 2);
});

test("过期帧（ts 旧）→ stale=true", async () => {
  const { er } = mk();
  await er.ingest(frame({ ts: clock / 1000 - 60 }), bearer());
  assert.equal(er.getState().engines["eng-a"].stale, true);
});

test("400：坏 JSON / 缺 schema / 类型错", async () => {
  const { er } = mk();
  assert.equal((await er.ingest("{oops", bearer())).status, 400);
  assert.equal((await er.ingest(JSON.stringify({ engine_id: "x", ts: 1, seq: 1, gpus: [] }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ engine_id: "" }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ engine_id: "../evil" }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ ts: "soon" }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ seq: 1.5 }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ gpus: "nope" }), bearer())).status, 400);
  assert.equal((await er.ingest(frame({ probe: "nope" }), bearer())).status, 400);
  // 未知顶层字段忽略
  assert.equal((await er.ingest(frame({ future_field: 1 }), bearer())).status, 200);
});

test("命令：入队→下发 in-flight→回执对账 pending=0", async () => {
  const { er } = mk();
  assert.equal(er.enqueue("eng-a", "p8").ok, true);
  assert.equal(er.enqueue("eng-a", "active").ok, true);
  assert.equal(er.enqueue("eng-a", "set_idle_timeout", { seconds: 1800 }).ok, true);
  const r = await er.ingest(frame({ command_results: [] }), bearer());
  assert.equal(r.payload.commands.length, 3);
  const ids = r.payload.commands.map((c) => c.id);
  assert.equal(er.getState().engines["eng-a"].in_flight_commands, 3);
  const r2 = await er.ingest(
    frame({ seq: 101, command_results: ids.map((id) => ({ id, ok: true, result: {} })) }),
    bearer(),
  );
  assert.deepEqual(r2.payload.commands, []);
  const st = er.getState().engines["eng-a"];
  assert.equal(st.pending_commands, 0);
  assert.equal(st.in_flight_commands, 0);
  assert.equal(st.last_command_results.length, 3);
});

test("命令：未知 op 拒绝；seconds 越界拒绝", async () => {
  const { er } = mk();
  assert.equal(er.enqueue("eng-a", "rm-rf").ok, false);
  assert.equal(er.enqueue("eng-a", "set_idle_timeout", { seconds: 29 }).ok, false);
  assert.equal(er.enqueue("eng-a", "set_idle_timeout", { seconds: 86401 }).ok, false);
  assert.equal(er.enqueue("eng-a", "set_idle_timeout", { seconds: 30 }).ok, true);
  assert.equal(er.enqueue("eng-a", "set_idle_timeout", { seconds: 86400 }).ok, true);
});

test("命令：超时标 failed，可重发（再 report 不带出，failed 留存可查）", async () => {
  const { er } = mk({ commandTimeoutMs: 5_000 });
  const { id } = er.enqueue("eng-a", "p8");
  const r = await er.ingest(frame(), bearer());
  assert.deepEqual(r.payload.commands.map((c) => c.id), [id]);
  clock += 6_000;
  const r2 = await er.ingest(frame({ ts: clock / 1000, seq: 101 }), bearer());
  assert.deepEqual(r2.payload.commands, []);
  const ev = er.getState().events.filter((e) => e.type === "command_timeout");
  assert.equal(ev.length, 1);
});

test("seq 回绕＝探针重启：入库＋事件", async () => {
  const { er } = mk();
  await er.ingest(frame({ seq: 999 }), bearer());
  const r = await er.ingest(frame({ seq: 3 }), bearer());
  assert.equal(r.status, 200);
  assert.equal(er.getState().engines["eng-a"].frame.seq, 3);
  const ev = er.getState().events.filter((e) => e.type === "probe_restart");
  assert.equal(ev.length, 1);
  assert.deepEqual(
    { from: ev[0].from, to: ev[0].to },
    { from: 999, to: 3 },
  );
});

test("落盘：probe-last/<engine_id>.json tmp+rename；损坏文件容忍", async () => {
  const { dir, er } = mk();
  await er.ingest(frame(), bearer());
  const f = path.join(dir, "probe-last", "eng-a.json");
  assert.ok(fs.existsSync(f));
  fs.writeFileSync(f, "{broken");
  const r = await er.ingest(frame({ seq: 101 }), bearer());
  assert.equal(r.status, 200); // 读侧容忍损坏（本实现写侧覆盖即可）
});

test("内存模式（root=null）也可用", async () => {
  const { er } = mk({ root: false });
  assert.equal((await er.ingest(frame(), bearer())).status, 200);
  assert.equal(er.getState().engines["eng-a"].stale, false);
});
