import fs from 'node:fs';import path from 'node:path';import vm from 'node:vm';
const html=fs.readFileSync(new URL('../vllm/entrypoints/serve/instrumentator/dashboard.html',import.meta.url),'utf8');
const scope={};vm.createContext(scope);vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],scope);export const metrics=scope.MonitorCore;
// v47：监控时序按引擎滚动沉淀：默认保留 24h（SM75_HISTORY_RETENTION_H 可配），
// 最近 15min 全量保真（采样间隔由 server 定时器 SM75_HISTORY_SAMPLE_MS 驱动），更早数据按 2min 桶降采样（保留桶内最后一点，{t,m,...} 原样），
// 文件大小上限默认 48MB（SM75_HISTORY_MAX_BYTES）保护，flush 时裁最旧行；重启后 read() 从盘恢复。
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_FULL_MS = 15 * 60 * 1000;
const DEFAULT_BUCKET_MS = 2 * 60 * 1000;
const DEFAULT_MAX_BYTES = 48 * 1024 * 1024;
const DEFAULT_SAVE_MS = 30000;
export class Telemetry {
 constructor(root, options = {}) {
  this.root = root; this.rows = new Map(); this.lastSave = new Map(); this.failed = new Set(); this.dirty = new Set();
  const num = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  this.retentionMs = num(options.retentionMs, DEFAULT_RETENTION_MS);
  this.fullMs = num(options.fullMs, DEFAULT_FULL_MS);
  this.bucketMs = num(options.bucketMs, DEFAULT_BUCKET_MS);
  this.maxBytes = num(options.maxBytes, DEFAULT_MAX_BYTES);
  this.saveMs = num(options.saveMs, DEFAULT_SAVE_MS);
  fs.mkdirSync(root, { recursive: true });
 }
 // 引擎 id 可为大写/下划线/中文（探针 engine_id 如 Qwen4-35B-A3B-FP8）；文件名用 URI 安全编码（保留 [A-Za-z0-9._%-]）。
 file(id) {
  const raw = typeof id === "string" ? id.trim() : "";
  if (!raw) throw Error("invalid telemetry id");
  const safe = encodeURIComponent(raw).replace(/[^A-Za-z0-9._%-]/g, "_").slice(0, 180);
  if (!safe) throw Error("invalid telemetry id");
  return path.join(this.root, safe + ".json");
 }
 _load(id) {
  if (!this.rows.has(id)) {
   try { const parsed = JSON.parse(fs.readFileSync(this.file(id), "utf8")); this.rows.set(id, Array.isArray(parsed) ? parsed : []); }
   catch { this.rows.set(id, []); }
  }
  const rows = this.rows.get(id);
  this._trimRetention(rows, Date.now());
  return rows;
 }
 read(id) { return this._load(id); }
 _trimRetention(rows, now) {
  const cutoff = now - this.retentionMs;
  let drop = 0;
  while (drop < rows.length && rows[drop].t < cutoff) drop++;
  if (drop) rows.splice(0, drop);
 }
 _compact(rows, now) {
  this._trimRetention(rows, now);
  // 最近 fullMs 全量保留；更早按 bucketMs 桶降采样（保留每桶最后一条），保证 5/15 分钟窗口与全量曲线有数据。
  if (rows.length > 2 && this.fullMs > 0 && this.bucketMs > 0) {
   const fullCut = now - this.fullMs;
   const out = [];
   let bucket = null, pendingOld = null;
   for (const row of rows) {
    if (row.t >= fullCut) {
     if (pendingOld) { out.push(pendingOld); pendingOld = null; }
     out.push(row);
    } else {
     const b = Math.floor(row.t / this.bucketMs);
     if (bucket !== null && b !== bucket && pendingOld) out.push(pendingOld);
     bucket = b; pendingOld = row;
    }
   }
   if (pendingOld) out.push(pendingOld);
   rows.splice(0, rows.length, ...out);
  }
 }
 miss(id) { this.failed.add(id); }
 observe(id, text, t = Date.now()) {
  const m = metrics.parsePrometheus(text);
  if (metrics.sum(m, "num_requests_running") === null && !Object.keys(m || {}).length) throw Error("engine metrics unavailable");
  const rows = this._load(id);
  let prev = rows.at(-1);
  if (prev && metrics.counterReset(m, prev.m)) { rows.length = 0; prev = null; }
  const gap = this.failed.delete(id);
  const rates = gap || !prev ? { prefill: null, decode: null } : metrics.sampleRates(m, prev.m, Math.max(0, (t - prev.t) / 1000));
  const kv = m["vllm:kv_cache_usage_perc"];
  rows.push({ t, m, ...rates, gap, kv: kv?.length === 1 ? kv[0].value * 100 : null, waiting: metrics.sum(m, "num_requests_waiting") });
  this._compact(rows, t);
  this.dirty.add(id);
  if (t - (this.lastSave.get(id) || 0) >= this.saveMs) { this.flush(id); this.lastSave.set(id, t); }
  return rows.at(-1);
 }
 flush(id) {
  const file = this.file(id);
  const rows = this._load(id);
  let data = JSON.stringify(rows);
  while (data.length > this.maxBytes && rows.length > 2) { rows.shift(); data = JSON.stringify(rows); }
  fs.writeFileSync(file + ".tmp", data, { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
  this.dirty.delete(id);
  this.lastSave.set(id, Date.now());
 }
 flushIfDirty(id) { if (this.dirty.has(id)) this.flush(id); }
 flushAll(extraIds = []) {
  const ids = new Set([...this.rows.keys(), ...this.dirty.keys(), ...extraIds]);
  for (const id of ids) { try { this.flush(id); } catch {} }
 }
}
