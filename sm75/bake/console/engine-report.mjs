// W4 接收端：引擎探针上报 POST /api/engine/v1/report ＋ last-known GET /api/engine/v1/state
// 协议：探针上报帧 schema sm75.probe.v1（面板侧鉴权 env＝SM75_PROBE_TOKEN，与探针侧 SM75_PANEL_TOKEN 同值）。
// 仅依赖 node 内置模块；由 server.mjs 挂载路由，可独立单测。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SCHEMA = "sm75.probe.v1";
const MAX_BODY = 256 * 1024; // 协议帧上限
const MAX_ENGINE_ID = 200;
const OPS = { p8: 0, active: 0 }; // 无参白名单；set_idle_timeout 单独校验参数

function safeEngineId(id) {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_ENGINE_ID &&
    !id.includes("\0") &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)
  );
}

function constantTimeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on("data", (c) => {
      bytes += c.length;
      if (bytes > limit) {
        reject(Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createEngineReport(opts = {}) {
  const {
    root = null, // 传入则落盘 probe-last/；null 仅内存
    token = process.env.SM75_PROBE_TOKEN || "",
    staleMs = null, // 覆盖 stale 判定；默认 max(3*interval_s, 5s)
    commandTimeoutMs = 30_000,
    now = () => Date.now(),
  } = opts;

  const engines = new Map(); // engine_id -> {frame, receivedAt, seq, intervalS, restarts}
  const commands = new Map(); // engine_id -> [{id, op, args, state, queuedAt, sentAt, attempts}]
  const results = new Map(); // engine_id -> last command_results[]
  let events = []; // 面板侧审计事件（seq 回绕、时钟偏差、命令超时）

  const pushEvent = (engine_id, type, detail = {}) => {
    events.push({ engine_id, type, ts: now(), ...detail });
    if (events.length > 500) events = events.slice(-500);
  };

  const isStale = (e) => {
    if (!e) return true;
    const limit =
      staleMs != null ? staleMs : Math.max(3 * (e.intervalS || 2) * 1000, 5000);
    return (
      now() - e.receivedAt > limit || now() - e.frame.ts * 1000 > limit
    );
  };

  function persist(engine_id, frame) {
    if (!root) return;
    try {
      const dir = path.join(root, "probe-last");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${engine_id}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ frame, receivedAt: now() }), {
        mode: 0o600,
      });
      fs.renameSync(tmp, file);
    } catch (e) {
      pushEvent(engine_id, "persist_failed", { error: String(e.message || e) });
    }
  }

  function sweepTimeouts() {
    for (const [engine_id, list] of commands) {
      for (const c of list) {
        if (
          c.state === "in-flight" &&
          now() - c.sentAt > commandTimeoutMs
        ) {
          c.state = "failed";
          c.sentAt = null;
          c.error = "timeout";
          pushEvent(engine_id, "command_timeout", { id: c.id, op: c.op });
        }
      }
    }
  }

  // 校验＋入库；返回 {status, payload}
  async function ingest(raw, headers) {
    const auth = String(headers.authorization || headers.Authorization || "");
    const m = auth.match(/^Bearer\s+(\S+)$/i);
    if (!token || !m || !constantTimeEqual(m[1], token))
      return { status: 401, payload: { ok: false } };
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch {
      return { status: 400, payload: { ok: false, error: "bad_json" } };
    }
    if (!frame || typeof frame !== "object" || Array.isArray(frame))
      return { status: 400, payload: { ok: false, error: "bad_frame" } };
    if (frame.schema !== SCHEMA)
      return { status: 400, payload: { ok: false, error: "bad_schema" } };
    if (!safeEngineId(frame.engine_id))
      return { status: 400, payload: { ok: false, error: "bad_engine_id" } };
    if (typeof frame.ts !== "number" || !Number.isFinite(frame.ts))
      return { status: 400, payload: { ok: false, error: "bad_ts" } };
    if (!Number.isInteger(frame.seq) || frame.seq < 0)
      return { status: 400, payload: { ok: false, error: "bad_seq" } };
    if (!Array.isArray(frame.gpus))
      return { status: 400, payload: { ok: false, error: "bad_gpus" } };
    if (frame.probe !== undefined) {
      if (!frame.probe || typeof frame.probe !== "object" || Array.isArray(frame.probe))
        return { status: 400, payload: { ok: false, error: "bad_probe" } };
    }
    const engine_id = frame.engine_id;
    const prev = engines.get(engine_id) || null;
    if (prev && frame.seq < prev.seq) {
      // 协议§四：seq 回绕＝探针重启。刷新 last-known，记录事件。
      pushEvent(engine_id, "probe_restart", { from: prev.seq, to: frame.seq });
    } else if (prev && frame.seq === prev.seq) {
      // 同帧重发（探针 ring buffer 补传）：照常入库，不算重启
    }
    if (Math.abs(now() / 1000 - frame.ts) > 60 && (!prev || prev.skew == null))
      pushEvent(engine_id, "clock_skew", { skew_s: Math.round(now() / 1000 - frame.ts) });
    const intervalS =
      frame.probe && Number.isFinite(+frame.probe.interval_s) && +frame.probe.interval_s > 0
        ? Math.min(Math.max(+frame.probe.interval_s, 1), 10)
        : prev?.intervalS || 2;
    engines.set(engine_id, {
      frame,
      receivedAt: now(),
      seq: frame.seq,
      intervalS,
      skew: Math.abs(now() / 1000 - frame.ts) > 60 ? true : prev?.skew || null,
    });
    // 命令回执对账（先对账再并入）
    if (Array.isArray(frame.command_results)) {
      const inFlight = new Map(
        (commands.get(engine_id) || []).map((c) => [c.id, c]),
      );
      for (const r of frame.command_results) {
        if (!r || typeof r.id !== "string") continue;
        const c = inFlight.get(r.id);
        if (c) {
          c.state = r.ok ? "done" : "failed";
          c.error = r.ok ? null : (r.error || "failed");
        }
      }
      commands.set(
        engine_id,
        (commands.get(engine_id) || []).filter((c) => c.state !== "done"),
      );
      results.set(engine_id, frame.command_results.slice(-50));
    }
    persist(engine_id, frame);
    sweepTimeouts();
    const list = commands.get(engine_id) || [];
    const out = [];
    for (const c of list) {
      if (c.state === "pending") {
        c.state = "in-flight";
        c.sentAt = now();
        c.attempts += 1;
        out.push({ id: c.id, op: c.op, args: c.args });
      }
    }
    return { status: 200, payload: { ok: true, commands: out } };
  }

  async function handleReport(req, res) {
    let raw = "";
    try {
      raw = await readBody(req);
    } catch {
      return finish(res, 413, { ok: false, error: "body_too_large" });
    }
    const { status, payload } = await ingest(raw, req.headers || {});
    return finish(res, status, payload);
  }

  function finish(res, status, payload) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(payload));
    return true;
  }

  function enqueue(engine_id, op, args = {}) {
    if (!safeEngineId(engine_id)) return { ok: false, error: "bad_engine_id" };
    if (op === "set_idle_timeout") {
      const s = args && args.seconds;
      if (!Number.isInteger(s) || s < 30 || s > 86400)
        return { ok: false, error: "bad_seconds" };
    } else if (!(op in OPS)) {
      return { ok: false, error: "unknown_op" };
    }
    const id = `c-${crypto.randomBytes(6).toString("hex")}`;
    const list = commands.get(engine_id) || [];
    list.push({ id, op, args: { ...args }, state: "pending", queuedAt: now(), sentAt: null, attempts: 0 });
    commands.set(engine_id, list);
    return { ok: true, id };
  }

  function getState() {
    sweepTimeouts();
    const out = {};
    for (const [engine_id, e] of engines) {
      out[engine_id] = {
        frame: e.frame,
        receivedAt: e.receivedAt,
        stale: isStale(e),
        interval_s: e.intervalS,
        pending_commands: (commands.get(engine_id) || []).filter(
          (c) => c.state === "pending",
        ).length,
        in_flight_commands: (commands.get(engine_id) || []).filter(
          (c) => c.state === "in-flight",
        ).length,
        last_command_results: results.get(engine_id) || [],
        clock_skew: !!e.skew,
      };
    }
    return { engines: out, events: events.slice(-100), generatedAt: now() };
  }

  function stateForRouter() {
    return getState();
  }

  return { ingest, handleReport, enqueue, getState, stateForRouter };
}
