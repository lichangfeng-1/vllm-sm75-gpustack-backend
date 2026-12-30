// Q88/D4（设计 §4.4-A.1）：三包 package.json 契约、LOCAL_PLUGINS ↔ 源目录 ↔ tgz ↔ SHA256SUMS
// 四方对齐、旧 tgz 保留、tgz 与源目录字节一致、A32-05 扫描（upstream 以 VENDOR.json 白名单单列）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pluginsDir = path.join(seedDir, "plugins");
const pkgDir = path.join(seedDir, "plugins-pkg");
const seedSrc = fs.readFileSync(path.join(panelDir, "console", "dsh-seed.mjs"), "utf8");

const NEW_PACKAGES = [
  {
    dir: "dsh-ppt-master",
    name: "@local/dsh-ppt-master",
    version: "1.4.1-local.2",
    tgz: "dsh-ppt-master-1.4.1-local.2.tgz",
    tgzSha: "34201b5f3a964beb2e0cb0d06fbe12d1c639367c86d4036eb77d461f5497af0f",
    peers: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/schemastery": "~3.20.1", "@deepseek-ai/dsh": ">=0.3.0-rc.4 <0.4.0-0" },
    hasClient: true,
  },
  {
    dir: "dsh-sm75-debug",
    name: "@local/dsh-sm75-debug",
    version: "1.0.0",
    tgz: "dsh-sm75-debug-1.0.0.tgz",
    tgzSha: "eef0837c99c2d42888a03fec8d99e1efa2f39e144a4fd1eaa95cb1b949916a0a",
    peers: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/dsh-skill": "0.3.0-rc.4" },
    hasClient: false,
  },
  {
    dir: "dsh-zh-first",
    name: "@local/dsh-zh-first",
    version: "1.0.0",
    tgz: "dsh-zh-first-1.0.0.tgz",
    tgzSha: "53c9bcda5cb9f8e0c69c62562709b26009a62ec1e41aac933adac4c657d59650",
    peers: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/schemastery": "~3.20.1" },
    hasClient: false,
  },
];

const OLD_TGZ = [
  "dsh-firecrawl-1.2.0.tgz",
  "dsh-firecrawl-1.3.0.tgz",
  "dsh-mineru-1.0.0.tgz",
  "dsh-mineru-1.1.0.tgz",
  "dsh-lo26-1.0.0.tgz",
  "dsh-lo26-1.0.1.tgz",
  "dsh-lo26-1.1.0.tgz",
  "dsh-gsd-1.0.0.tgz",
  "ipsenav-browser-0.13.0.tgz",
  "ipsenav-browser-core-0.24.0.tgz",
];

function listFiles(dir, rel = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(dir, nextRel));
    else out.push(nextRel);
  }
  return out.sort();
}

function readTarGz(file) {
  const buf = zlib.gunzipSync(fs.readFileSync(file));
  const entries = new Map();
  let off = 0;
  while (off + 512 <= buf.length) {
    const hdr = buf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const name = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = hdr.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
    const type = hdr[156];
    const dataStart = off + 512;
    if (type === 0 || type === 48) entries.set(full, Buffer.from(buf.subarray(dataStart, dataStart + size)));
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

test("D4 三包 package.json 契约：name/version/engines.dsh/peer/dependencies 空/exports/files/dsh.bundle/client", () => {
  for (const spec of NEW_PACKAGES) {
    const dir = path.join(pluginsDir, spec.dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.equal(manifest.name, spec.name, `${spec.dir} name`);
    assert.equal(manifest.version, spec.version, `${spec.dir} version`);
    assert.equal(manifest.type, "module", `${spec.dir} type`);
    assert.equal(manifest.engines?.node, ">=22", `${spec.dir} engines.node`);
    assert.equal(manifest.engines?.dsh, "^0.3.0-rc.4", `${spec.dir} engines.dsh`);
    for (const [peer, range] of Object.entries(spec.peers)) {
      assert.equal(manifest.peerDependencies?.[peer], range, `${spec.dir} peer ${peer}`);
    }
    if (manifest.peerDependencies?.["@deepseek-ai/dsh-tools"] !== undefined) {
      assert.equal(manifest.peerDependenciesMeta?.["@deepseek-ai/dsh-tools"]?.optional, true, `${spec.dir} dsh-tools peer 标 optional`);
    }
    assert.deepEqual(manifest.dependencies ?? {}, {}, `${spec.dir} dependencies 必须为空（离线安装零拉取）`);
    assert.equal(manifest.dsh?.manifestVersion, 1, `${spec.dir} manifestVersion`);
    assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml", `${spec.dir} bundle.patch`);
    assert.ok(manifest.exports?.["."], `${spec.dir} exports .`);
    assert.ok(manifest.exports?.["./package.json"], `${spec.dir} exports ./package.json`);
    assert.equal(manifest.exports?.["./locale/*.json"], "./locale/*.json", `${spec.dir} exports locale`);
    assert.ok(Array.isArray(manifest.files) && manifest.files.length > 0, `${spec.dir} files 非空`);
    for (const item of ["cordis.patch.yml", "locale/*.json", "icon.svg", "README.md"]) {
      assert.ok(manifest.files.includes(item), `${spec.dir} files 缺 ${item}`);
    }
    if (spec.hasClient) {
      assert.deepEqual(manifest.dsh?.client, { platform: "web", inject: [] }, "ppt-master dsh.client");
      assert.ok(manifest.exports?.["./client"] && manifest.exports?.["./preset"], "ppt-master exports client/preset");
    } else {
      assert.equal(manifest.dsh?.client, undefined, `${spec.dir} 无 dsh.client`);
      assert.equal(manifest.exports?.["./client"], undefined, `${spec.dir} 无 ./client export`);
    }
    assert.ok(fs.existsSync(path.join(dir, "cordis.patch.yml")), `${spec.dir} cordis.patch.yml 在盘`);
    assert.ok(fs.existsSync(path.join(dir, "README.md")), `${spec.dir} README.md 在盘`);
    assert.ok(fs.existsSync(path.join(dir, "locale", "zh.json")) && fs.existsSync(path.join(dir, "locale", "en.json")), `${spec.dir} locale 双语`);
  }
});

test("D4 三方对齐：LOCAL_PLUGINS(8) ↔ dsh-seed/plugins/<dir> ↔ plugins-pkg/<dir>-<ver>.tgz", () => {
  const entries = [...seedSrc.matchAll(/\{\s*name:\s*'([^']+)',\s*dir:\s*'([^']+)'\s*\}/g)].map((m) => ({ name: m[1], dir: m[2] }));
  assert.equal(entries.length, 8, "dsh-seed.mjs LOCAL_PLUGINS 应 8 枚");
  assert.deepEqual(entries.map((e) => e.name), [
    "@local/dsh-firecrawl",
    "@local/dsh-mineru",
    "@local/dsh-lo26",
    "@local/dsh-gsd",
    "dsh-plugin-ipsenav-browser",
    "@local/dsh-ppt-master",
    "@local/dsh-sm75-debug",
    "@local/dsh-zh-first",
  ]);
  for (const plugin of entries) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginsDir, plugin.dir, "package.json"), "utf8"));
    assert.equal(manifest.name, plugin.name, `${plugin.dir} package.json name 与 LOCAL_PLUGINS 对齐`);
    const tgz = plugin.dir + "-" + manifest.version + ".tgz";
    assert.ok(fs.existsSync(path.join(pkgDir, tgz)), `plugins-pkg 缺 ${tgz}`);
  }
  for (const spec of NEW_PACKAGES) {
    const tgz = path.join(pkgDir, spec.tgz);
    assert.ok(fs.existsSync(tgz), `新 tgz 在盘：${spec.tgz}`);
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(tgz)).digest("hex"), spec.tgzSha, `${spec.tgz} sha256`);
  }
  for (const old of OLD_TGZ) assert.ok(fs.existsSync(path.join(pkgDir, old)), `旧 tgz 必须保留：${old}`);
});

test("D4 SHA256SUMS：14 行全量对拍磁盘 tgz（旧 13 行逐字节保留 + dsh-lo26-1.1.1 新行），无遗漏无孤儿", () => {
  const text = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8");
  assert.equal(text.includes("\r"), false, "SHA256SUMS 必须 LF");
  const lines = text.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 14, "SHA256SUMS 应 14 行（旧 13 行＋dsh-lo26-1.1.1）");
  const recorded = new Map();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})  (\S+)$/.exec(line);
    assert.ok(m, `SHA256SUMS 行格式：${line}`);
    assert.equal(recorded.has(m[2]), false, `重复行：${m[2]}`);
    recorded.set(m[2], m[1]);
  }
  const diskTgz = fs.readdirSync(pkgDir).filter((f) => f.endsWith(".tgz")).sort();
  assert.deepEqual([...recorded.keys()].sort(), diskTgz, "SHA256SUMS 行集合＝磁盘 tgz 集合（14/14）");
  for (const [file, expect] of recorded) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(pkgDir, file))).digest("hex");
    assert.equal(actual, expect, `${file} sha256 对拍`);
  }
  // 新三行位于末尾（旧 10 行顺序不变）
  assert.equal(recorded.get("dsh-ppt-master-1.4.1-local.2.tgz"), NEW_PACKAGES[0].tgzSha);
  assert.equal(recorded.get("dsh-sm75-debug-1.0.0.tgz"), NEW_PACKAGES[1].tgzSha);
  assert.equal(recorded.get("dsh-zh-first-1.0.0.tgz"), NEW_PACKAGES[2].tgzSha);
  assert.deepEqual(lines.slice(-4, -1).map((l) => l.split("  ")[1]), [
    "dsh-ppt-master-1.4.1-local.2.tgz",
    "dsh-sm75-debug-1.0.0.tgz",
    "dsh-zh-first-1.0.0.tgz",
  ]);
  assert.equal(lines.at(-1).split("  ")[1], "dsh-lo26-1.1.1.tgz", "新行追加在末尾");
});

test("D4 tgz 与源目录一致：sm75-debug/zh-first 全量字节对拍；ppt-master 文件集与关键条目对拍", () => {
  for (const spec of NEW_PACKAGES) {
    const dir = path.join(pluginsDir, spec.dir);
    const entries = readTarGz(path.join(pkgDir, spec.tgz));
    const tarFiles = [...entries.keys()].map((k) => k.replace(/^package\//, "")).sort();
    const sourceFiles = listFiles(dir);
    assert.deepEqual(tarFiles, sourceFiles, `${spec.dir} tgz 文件集合与源目录一致`);
    if (spec.dir !== "dsh-ppt-master") {
      for (const rel of sourceFiles) {
        assert.deepEqual(entries.get(`package/${rel}`), fs.readFileSync(path.join(dir, rel)), `${spec.dir}/package/${rel} 与源文件字节一致`);
      }
    }
    const pkg = JSON.parse(entries.get("package/package.json").toString("utf8"));
    assert.equal(pkg.name, spec.name);
    assert.equal(pkg.version, spec.version, `${spec.dir} tgz 内版本＝文件名版本（seed 取包名 ${spec.dir}-${spec.version}.tgz）`);
  }
  // ppt-master 关键条目在 tgz 内且与源文件同字节（全量 vendor sha 见 dsh-ppt-master.test.mjs）
  const pptEntries = readTarGz(path.join(pkgDir, NEW_PACKAGES[0].tgz));
  assert.ok(pptEntries.size > 13000, "ppt-master tgz 含 vendored upstream（>13000 条目）");
  for (const rel of ["cordis.patch.yml", "lib/index.js", "lib/python.js", "lib/client.js", "upstream/VENDOR.json", "upstream/skills/ppt-master/SKILL.md"]) {
    assert.deepEqual(pptEntries.get(`package/${rel}`), fs.readFileSync(path.join(pluginsDir, "dsh-ppt-master", rel)), `ppt-master/package/${rel} 与源文件一致`);
  }
});

test("D4 证据资产计数：sm75-debug 21 文件（SKILL+CHANGELOG+12ref+4script+3asset）、zh-first 10 文件", () => {
  const dbg = path.join(pluginsDir, "dsh-sm75-debug");
  const skill = path.join(dbg, "skills", "gpu-debug-playbook");
  assert.ok(fs.existsSync(path.join(skill, "SKILL.md")), "SKILL.md");
  assert.ok(fs.existsSync(path.join(skill, "CHANGELOG.md")), "CHANGELOG.md");
  assert.equal(fs.readdirSync(path.join(skill, "references")).filter((f) => f.endsWith(".md")).length, 12, "references 12");
  assert.equal(fs.readdirSync(path.join(skill, "scripts")).filter((f) => f.endsWith(".py")).length, 4, "scripts 4");
  assert.equal(fs.readdirSync(path.join(skill, "assets")).length, 3, "assets 3");
  assert.equal(listFiles(dbg).length, 30, "dsh-sm75-debug 总 30 文件");
  assert.equal(listFiles(skill).length, 21, "skill 资产 21 文件");
  assert.equal(listFiles(path.join(pluginsDir, "dsh-zh-first")).length, 10, "dsh-zh-first 总 10 文件");
  assert.ok(fs.existsSync(path.join(pluginsDir, "dsh-zh-first", "AGENTS.template.md")), "zh-first AGENTS.template.md");
});

test("D4 A32-05 扫描：三包非 upstream 文本 0 命中本机路径/凭据/内网地址；upstream 以 VENDOR.json 白名单单列", () => {
  const scanRoots = ["dsh-ppt-master", "dsh-sm75-debug", "dsh-zh-first"];
  const hits = [];
  for (const dirName of scanRoots) {
    const root = path.join(pluginsDir, dirName);
    for (const rel of listFiles(root)) {
      // upstream 以 VENDOR.json 的 files_sha256 白名单单列（见下方断言），不混入本包自写件扫描
      if (dirName === "dsh-ppt-master" && rel.startsWith("upstream/")) continue;
      if (!/\.(js|mjs|cjs|py|json|yml|yaml|md|svg|txt|toml)$/.test(rel)) continue;
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      if (/(^|[^A-Za-z])[EK]:[\\/]/.test(text) || /C:\\Users/.test(text)) hits.push(`${dirName}/${rel}: drive-path`);
      if (/SynologyDrive|\/Users\/|\/root\//.test(text)) hits.push(`${dirName}/${rel}: host-path`);
      if (/api[_-]?key\s*[:=]\s*['"][A-Za-z0-9_-]{12,}/i.test(text)) hits.push(`${dirName}/${rel}: key-literal`);
      if (/\b172\.17\.\d{1,3}\.\d{1,3}\b/.test(text)) hits.push(`${dirName}/${rel}: intranet-ip`);
      if (/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{24,}/.test(text)) hits.push(`${dirName}/${rel}: token-shape`);
    }
  }
  assert.deepEqual(hits, [], "非 upstream 文本不得命中敏感模式");
  const vendor = JSON.parse(fs.readFileSync(path.join(pluginsDir, "dsh-ppt-master", "upstream", "VENDOR.json"), "utf8"));
  const vendorKeys = Object.keys(vendor.files_sha256);
  assert.equal(vendorKeys.length, 13261, "VENDOR.json 白名单条目数");
  assert.ok(vendorKeys.every((rel) => rel.startsWith("skills/") || rel === "requirements.txt" || rel === "LICENSE"), "白名单仅覆盖 upstream 内容");
  const upstreamFiles = listFiles(path.join(pluginsDir, "dsh-ppt-master", "upstream")).filter((rel) => rel !== "VENDOR.json");
  assert.deepEqual(upstreamFiles.sort(), [...vendorKeys].sort(), "upstream 文件集＝VENDOR.json 白名单（白名单外无未登记件）");
});
