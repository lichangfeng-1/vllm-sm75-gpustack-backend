import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncPanelExtensions } from "../panel-version.mjs";

function mkFakeroot(withData) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pv-test-"));
  const root = path.join(tmp, "root");
  const bundled = path.join(tmp, "bundled");
  const versionFile = path.join(tmp, "PANEL_VERSION");
  fs.mkdirSync(root, { recursive: true });
  if (withData) {
    fs.mkdirSync(path.join(root, "extensions", "speedtest"), { recursive: true });
    fs.writeFileSync(path.join(root, "extensions", "speedtest", "old.txt"), "OLD-EXT");
    fs.writeFileSync(path.join(root, "workbench.sqlite"), "SQLITE-BYTES");
    fs.writeFileSync(path.join(root, "key"), "SECRET-BYTES");
    fs.mkdirSync(path.join(root, "metrics"), { recursive: true });
    fs.writeFileSync(path.join(root, "metrics", "x.json"), "{}");
  }
  return { tmp, root, bundled, versionFile };
}

function protectedBytes(root) {
  return {
    sqlite: fs.readFileSync(path.join(root, "workbench.sqlite")),
    key: fs.readFileSync(path.join(root, "key")),
    metrics: fs.readFileSync(path.join(root, "metrics", "x.json")),
  };
}

test("T1 无 version 文件 → skip、目录零变化", () => {
  const { root, bundled, versionFile } = mkFakeroot(true);
  mkBundled(bundled);
  const before = fs.readdirSync(root).sort();
  const res = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(res.action, "skip");
  assert.equal(res.reason, "no-version-file");
  assert.deepEqual(fs.readdirSync(root).sort(), before);
  assert.ok(!fs.existsSync(path.join(root, ".panel-version")));
});

function mkBundled(bundled) {
  fs.mkdirSync(path.join(bundled, "speedtest"), { recursive: true });
  fs.writeFileSync(path.join(bundled, "speedtest", "index.js"), "NEW-EXT");
  fs.mkdirSync(path.join(bundled, "sql"), { recursive: true });
  fs.writeFileSync(path.join(bundled, "sql", "index.js"), "SQL-EXT");
}

test("T2 有 version 文件 & dst 不存在 → 复制 bundled、写 .panel-version", () => {
  const { root, bundled, versionFile } = mkFakeroot(false);
  mkBundled(bundled);
  fs.writeFileSync(versionFile, "v2\n");
  const res = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(res.action, "synced");
  assert.equal(res.from, null);
  assert.equal(res.to, "v2");
  assert.equal(res.backup, null);
  assert.deepEqual(res.types, ["speedtest", "sql"]);
  assert.equal(fs.readFileSync(path.join(root, "extensions", "speedtest", "index.js"), "utf8"), "NEW-EXT");
  assert.equal(fs.readFileSync(path.join(root, ".panel-version"), "utf8").trim(), "v2");
});

test("T3 版本变化 → 备份旧 extensions、dst 换新、保护文件字节不变", () => {
  const { root, bundled, versionFile } = mkFakeroot(true);
  mkBundled(bundled);
  fs.writeFileSync(versionFile, "v2");
  const before = protectedBytes(root);
  const res = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(res.action, "synced");
  assert.ok(res.backup && res.backup.startsWith("extensions.bak-unknown-"), res.backup);
  assert.ok(fs.existsSync(path.join(root, res.backup, "speedtest", "old.txt")));
  assert.equal(fs.readFileSync(path.join(root, res.backup, "speedtest", "old.txt"), "utf8"), "OLD-EXT");
  assert.equal(fs.readFileSync(path.join(root, "extensions", "speedtest", "index.js"), "utf8"), "NEW-EXT");
  assert.ok(!fs.existsSync(path.join(root, "extensions", "speedtest", "old.txt")));
  assert.equal(fs.readFileSync(path.join(root, "extensions", "sql", "index.js"), "utf8"), "SQL-EXT");
  const after = protectedBytes(root);
  assert.equal(after.sqlite.equals(Buffer.from("SQLITE-BYTES")), true);
  assert.equal(after.key.equals(Buffer.from("SECRET-BYTES")), true);
  assert.equal(after.metrics.equals(Buffer.from("{}")), true);
  assert.equal(fs.readFileSync(path.join(root, ".panel-version"), "utf8").trim(), "v2");
});

test("T4 同版本再跑 → 无新备份、内容/戳不变（幂等）", () => {
  const { root, bundled, versionFile } = mkFakeroot(true);
  mkBundled(bundled);
  fs.writeFileSync(versionFile, "v2");
  const r1 = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(r1.action, "synced");
  const entriesAfterFirst = fs.readdirSync(root).sort();
  const stampBytes = fs.readFileSync(path.join(root, ".panel-version"));
  const r2 = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(r2.action, "up-to-date");
  assert.deepEqual(fs.readdirSync(root).sort(), entriesAfterFirst);
  assert.ok(fs.readFileSync(path.join(root, ".panel-version")).equals(stampBytes));
});

test("T5a bundled 缺失 → skip、不写戳、不动数据", () => {
  const { root, versionFile } = mkFakeroot(true);
  fs.writeFileSync(versionFile, "v9");
  const before = fs.readdirSync(root).sort();
  const res = syncPanelExtensions({
    root,
    bundledExtensions: path.join(path.dirname(versionFile), "no-such-bundled"),
    versionFile,
  });
  assert.equal(res.action, "skip");
  assert.equal(res.reason, "no-bundled-extensions");
  assert.deepEqual(fs.readdirSync(root).sort(), before);
  assert.ok(!fs.existsSync(path.join(root, ".panel-version")));
});

test("T5b bundled 存在但无子目录 → skip、不备份", () => {
  const { root, bundled, versionFile } = mkFakeroot(true);
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(versionFile, "v9");
  const res = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile });
  assert.equal(res.action, "skip");
  assert.equal(res.reason, "no-bundled-extensions");
  assert.ok(!fs.existsSync(path.join(root, "extensions", "speedtest", "index.js")));
  assert.ok(fs.readFileSync(path.join(root, "extensions", "speedtest", "old.txt"), "utf8") === "OLD-EXT");
});

test("T5c versionFile 指向目录（读取抛错）→ 吞错返回 skip、不崩", () => {
  const { root, bundled } = mkFakeroot(true);
  mkBundled(bundled);
  const dirAsVersion = path.join(root, "not-a-version-file-dir");
  fs.mkdirSync(dirAsVersion, { recursive: true });
  const logs = [];
  const res = syncPanelExtensions({
    root,
    bundledExtensions: bundled,
    versionFile: dirAsVersion,
    log: (...a) => logs.push(a.join(" ")),
  });
  assert.equal(res.action, "skip");
  assert.equal(res.reason, "no-version-file");
  assert.ok(logs.length >= 1);
  assert.ok(!fs.existsSync(path.join(root, ".panel-version")));
});

test("T5d 同步中途失败 → 不写新版本戳、旧数据保留在备份（下次启动重试）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pv-test-"));
  const root = path.join(tmp, "root");
  const bundled = path.join(tmp, "bundled");
  const versionFile = path.join(tmp, "PANEL_VERSION");
  fs.mkdirSync(root, { recursive: true });
  // root/extensions 是普通文件 → 备份可成，随后 mkdirSync 必失败（ENOTDIR）
  fs.writeFileSync(path.join(root, "extensions"), "OLD-DATA");
  mkBundled(bundled);
  fs.writeFileSync(versionFile, "v3");
  const logs = [];
  const res = syncPanelExtensions({ root, bundledExtensions: bundled, versionFile, log: (...a) => logs.push(a.join(" ")) });
  assert.equal(res.action, "error");
  assert.ok(logs.length >= 1);
  assert.ok(!fs.existsSync(path.join(root, ".panel-version")));
  const baks = fs.readdirSync(root).filter((n) => n.startsWith("extensions.bak-"));
  assert.equal(baks.length, 1);
  assert.equal(fs.readFileSync(path.join(root, baks[0]), "utf8"), "OLD-DATA");
});
