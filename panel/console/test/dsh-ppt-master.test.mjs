// Q88/D1：@local/dsh-ppt-master@1.4.1-local.2 包契约、上游 vendor 完整性、
// lib 改动静态契约、python/skill 行为、sync-ppt-preset 正负控、tgz 字节一致与 standardProblem 静态核对。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pluginsDir = path.join(seedDir, "plugins");
const pkgDir = path.join(seedDir, "plugins-pkg");
const pluginDir = path.join(pluginsDir, "dsh-ppt-master");
const toolPath = path.join(seedDir, "tools", "sync-ppt-preset.mjs");
const fixturePath = path.join(here, "fixtures", "standard-0.3.0-rc.4.patch.yml");
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
const indexSrc = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");
const presetSrc = fs.readFileSync(path.join(pluginDir, "lib", "preset.js"), "utf8");
const pythonSrc = fs.readFileSync(path.join(pluginDir, "lib", "python.js"), "utf8");
const clientSrc = fs.readFileSync(path.join(pluginDir, "lib", "client.js"), "utf8");
const patchSrc = fs.readFileSync(path.join(pluginDir, "cordis.patch.yml"), "utf8");
const pythonMod = await import(pathToFileURL(path.join(pluginDir, "lib", "python.js")).href);
const skillMod = await import(pathToFileURL(path.join(pluginDir, "lib", "skill.js")).href);
const syncMod = await import(pathToFileURL(toolPath).href);

const FIXTURE_SHA = "c218f397bd59dc25064388c06e0940d21d6bf303bb8e2575c23eda283fbb6a2a";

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

test("D1 包清单：@local/dsh-ppt-master@1.4.1-local.2 的 name/version/engines/peer/零 dependencies/dsh 清单/exports/files", () => {
  assert.equal(manifest.name, "@local/dsh-ppt-master");
  assert.equal(manifest.version, "1.4.1-local.2");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.engines?.dsh, "^0.3.0-rc.4");
  assert.equal(manifest.engines?.node, ">=22");
  assert.equal(manifest.peerDependencies?.["@deepseek-ai/dsh-tools"], "0.3.0-rc.4");
  assert.equal(manifest.peerDependencies?.["@deepseek-ai/schemastery"], "~3.20.1");
  assert.equal(manifest.peerDependencies?.["@deepseek-ai/dsh"], ">=0.3.0-rc.4 <0.4.0-0");
  assert.equal(manifest.peerDependenciesMeta?.["@deepseek-ai/dsh"]?.optional, true);
  assert.equal(manifest.peerDependenciesMeta?.["@deepseek-ai/schemastery"]?.optional, true);
  assert.deepEqual(manifest.dependencies ?? {}, {}, "dependencies 必须为空（离线安装零拉取）");
  for (const key of [".", "./client", "./preset", "./package.json", "./locale/*.json", "./icon"]) {
    assert.ok(manifest.exports?.[key], `exports 缺 ${key}`);
  }
  for (const item of ["lib/", "cordis.patch.yml", "locale/*.json", "icon.svg", "README.md", "NOTICE", "LICENSE", "bundled-skills/", "upstream/"]) {
    assert.ok(manifest.files.includes(item), `files 缺 ${item}`);
  }
  assert.equal(manifest.dsh?.manifestVersion, 1);
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.deepEqual(manifest.dsh?.client, { platform: "web", inject: [] });
});

test("D1 包名一致性：client 行 key/模块 id/cordis 名均为 @local/dsh-ppt-master，lib 无旧名残留", () => {
  assert.ok(clientSrc.includes("var ROW_KEY = '@local/dsh-ppt-master#ppt-master'"), "ROW_KEY 已同步");
  assert.ok(clientSrc.includes("id: '@local/dsh-ppt-master'"), "loader id 已同步");
  assert.ok(patchSrc.includes('name: "@local/dsh-ppt-master"'), "host 行名");
  assert.ok(patchSrc.includes("name: '@local/dsh-ppt-master/preset'"), "preset 行名");
  assert.equal(/@xt230\/dsh-ppt-master/.test(indexSrc + presetSrc + pythonSrc + clientSrc + patchSrc), false, "lib/cordis 不得残留旧包名");
  assert.equal(clientSrc.includes("window.__ModuleLoader__.load("), true, "lazy-CJS 基线保留");
  assert.equal(/\bimport\s+.*from\s+["']react/.test(clientSrc), false, "client 不静态 import react");
});

test("D1 上游 vendor：VENDOR.json 固定 ref/许可/archive sha 与全量 files_sha256 对拍＋NOTICE/LICENSE 归属", () => {
  const vendor = JSON.parse(fs.readFileSync(path.join(pluginDir, "upstream", "VENDOR.json"), "utf8"));
  assert.equal(vendor.repo, "https://github.com/hugohe3/ppt-master");
  assert.equal(vendor.ref?.tag, "v8.3.0");
  assert.equal(vendor.ref?.commit, "5dbe3a2cd13697d61d062cc7f2fe8850e4fb3444");
  assert.equal(vendor.license?.spdx, "MIT");
  assert.equal(vendor.archive?.sha256, "5541ad8419b2ccca1382b6124afef2fe257fd2add985b5ccfcb9a5febfc55da7");
  const recorded = Object.keys(vendor.files_sha256);
  assert.equal(recorded.length, vendor.fileCount);
  assert.equal(recorded.length, 13261, "vendored 文件数：skills/ppt-master 13259 + requirements.txt + LICENSE");
  for (const rel of recorded) {
    const file = path.join(pluginDir, "upstream", rel);
    assert.ok(fs.existsSync(file), `缺 vendored 文件 ${rel}`);
    const digest = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    assert.equal(digest, vendor.files_sha256[rel].sha256, `sha256 对拍 ${rel}`);
  }
  const skillMd = fs.readFileSync(path.join(pluginDir, "upstream", "skills", "ppt-master", "SKILL.md"), "utf8");
  assert.ok(skillMd.startsWith("---\nname: ppt-master\n"));
  assert.ok(skillMd.includes('version: "8.3.0"'));
  assert.ok(skillMd.includes('license: "MIT"'));
  const upstreamLicense = fs.readFileSync(path.join(pluginDir, "upstream", "LICENSE"), "utf8");
  assert.ok(upstreamLicense.includes("MIT License") && upstreamLicense.includes("Hugo He"));
  const notice = fs.readFileSync(path.join(pluginDir, "NOTICE"), "utf8");
  assert.ok(notice.includes("hugohe3/ppt-master") && notice.includes("v8.3.0") && notice.includes("5dbe3a2c"));
  assert.ok(notice.includes("@xt230/dsh-ppt-master") && notice.includes("1.4.1-local.2"));
  const readme = fs.readFileSync(path.join(pluginDir, "README.md"), "utf8");
  assert.ok(readme.includes("sync-ppt-preset.mjs") && readme.includes("hugohe3/ppt-master") && readme.includes("MIT"));
  assert.ok(fs.readFileSync(path.join(pluginDir, "LICENSE"), "utf8").includes("Copyright (c) 2026 xt230"));
});

test("D1 lib 静态契约：host 全局注册 provider/tool＋caps 探测＋preset 只留 pin＋packaged/runtime 候选＋无本机路径凭据", () => {
  assert.match(indexSrc, /export const inject = \['skills', 'tools'\]/);
  assert.ok(indexSrc.includes("ctx.skills.registerProvider("), "host 注册 skill provider");
  assert.ok(indexSrc.includes("ctx.tools.register(tool)"), "host 注册 ppt_master_env");
  assert.ok(indexSrc.includes("ppt-master caps:"), "caps 探测日志");
  assert.ok(indexSrc.includes("providerControl?.invalidate?.()"), "volatile 更新时 invalidate");
  assert.ok(indexSrc.includes("'loader/volatile-update'"));
  assert.ok(indexSrc.includes("ctx.get('permissionPresets')"));
  assert.match(presetSrc, /export const inject = \['pptMaster'\]/);
  assert.equal(/registerProvider|tools\.register/.test(presetSrc), false, "preset 半边不再注册 skill/tool");
  assert.ok(presetSrc.includes("agent/inbox/claimed"), "preset 保留 pin 监听");
  assert.ok(pythonSrc.includes("PACKAGED_SKILL_DIR") && pythonSrc.includes("'upstream', 'skills', 'ppt-master'"));
  assert.ok(pythonSrc.includes("SM75_RUNTIME_DIR") && pythonSrc.includes("/opt/sm75-workbench/dsh-runtime"));
  assert.ok(pythonSrc.includes("runtime-venv"));
  // 非 upstream 文本：无本机路径/凭据模式（A32-05）
  const textFiles = listFiles(pluginDir).filter(
    (rel) => !rel.startsWith("upstream/skills/") && /\.(js|mjs|py|json|yml|md|svg|txt)$/.test(rel) && !rel.endsWith("VENDOR.json"),
  );
  for (const rel of textFiles) {
    const text = fs.readFileSync(path.join(pluginDir, rel), "utf8");
    assert.equal(/(^|[^A-Za-z])[EK]:[\\/]/.test(text), false, `${rel} 不得含本机盘符路径`);
    assert.equal(/SynologyDrive|\/Users\/|\/root\//.test(text), false, `${rel} 不得含本机路径`);
    assert.equal(/api[_-]?key\s*[:=]\s*['"][A-Za-z0-9_-]{12,}/i.test(text), false, `${rel} 不得含密钥字面量`);
  }
});

test("D1 python/skill 行为：packaged 候选末尾、requirements 定位、runtime venv 可 env 覆盖、vendored SKILL.md 可解析", () => {
  const packaged = path.join(pluginDir, "upstream", "skills", "ppt-master");
  const candidates = pythonMod.skillDirCandidates("/dsh/home");
  assert.equal(candidates.length, 5, "4 个用户/DSH_HOME 候选 + 包内 packaged 候选");
  assert.equal(candidates[candidates.length - 1], packaged, "packaged 候选在末尾");
  assert.equal(pythonMod.hasSkillFile(packaged), true);
  assert.equal(pythonMod.requirementsFileOf(packaged), path.join(pluginDir, "upstream", "requirements.txt"));
  assert.ok(fs.existsSync(pythonMod.requirementsFileOf(packaged)));
  const venvDefault = pythonMod.venvCandidatePaths(packaged, "/dsh/home");
  assert.ok(
    venvDefault.some((v) => v.source === "runtime-venv" && v.path === path.join("/opt/sm75-workbench/dsh-runtime/venv", "bin", "python3")),
    "默认镜像 runtime venv 候选",
  );
  const old = process.env.SM75_RUNTIME_DIR;
  try {
    process.env.SM75_RUNTIME_DIR = "/tmp/sm75-runtime-test";
    const venvOverride = pythonMod.venvCandidatePaths(packaged, "/dsh/home");
    assert.ok(
      venvOverride.some((v) => v.source === "runtime-venv" && v.path === path.join("/tmp/sm75-runtime-test/venv", "bin", "python3")),
      "SM75_RUNTIME_DIR 覆盖 runtime venv",
    );
  } finally {
    if (old === undefined) delete process.env.SM75_RUNTIME_DIR;
    else process.env.SM75_RUNTIME_DIR = old;
  }
  const parsed = skillMod.parseSkillFile(fs.readFileSync(path.join(packaged, "SKILL.md"), "utf8"));
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.name, "ppt-master");
  assert.equal(parsed.version, "8.3.0");
  assert.ok(parsed.description.length > 100);
  const unconfigured = skillMod.skillDescription(parsed.description, false);
  const configured = skillMod.skillDescription(parsed.description, true);
  assert.ok(unconfigured.startsWith("[Python not configured] ") && unconfigured.length <= 500);
  assert.ok(configured.length <= 500);
});

test("D1 sync-ppt-preset 纯函数：fixture(rc4) 生成 25 行、tool-skill 后插 ppt-master-skill、保留多策略表达式与 disabled 门", () => {
  const standardText = fs.readFileSync(fixturePath, "utf8");
  assert.equal(syncMod.sha256(standardText.replace(/\r\n/g, "\n")), FIXTURE_SHA);
  const parsed = syncMod.extractStandardPlugins(standardText);
  assert.equal(parsed.items.length, 24);
  const block = syncMod.generatePresetBlock(standardText);
  assert.ok(block.startsWith("    # BEGIN preset-ppt-master"));
  assert.ok(block.endsWith("    # END preset-ppt-master"));
  assert.ok(block.includes(`    # @generated from standard.sha256=${FIXTURE_SHA}`));
  assert.ok(block.includes('      disabled: !!js "!ctx.get(\'agentPresets\')"'));
  const ids = [...block.matchAll(/^          - id: (\S+)$/gm)].map((m) => m[1]);
  assert.equal(ids.length, 25);
  assert.equal(ids[ids.indexOf("tool-skill") + 1], "ppt-master-skill");
  assert.ok(block.includes("          - id: ppt-master-skill\n            name: '@local/dsh-ppt-master/preset'"));
  assert.ok(block.includes("customSkillDirs: !!js \"(() => {") && block.includes("bundled-skills") && block.includes("DSH_INSTALL_DIR"));
  assert.equal(block.includes("- !!js process.getBuiltinModule('node:path')"), false, "shipped 单行表达式已被替换");
  assert.equal(syncMod.extractPresetBlock(patchSrc), block, "cordis.patch.yml 生成块与 fixture 一致");
  assert.equal(syncMod.sha256(block + "\n"), syncMod.sha256(syncMod.generatePresetBlock(standardText) + "\n"));
});

test("D1 sync-ppt-preset 漂移门：正控 PASS；fixture 加一行负控 FAIL 且 diff 含新行；--write 能复原", async () => {
  const standardPath = fixturePath;
  const fixtureText = fs.readFileSync(fixturePath, "utf8");
  const log = [];
  const err = [];
  const okCode = syncMod.run(["--check", "--standard", standardPath], (m) => log.push(m), (m) => err.push(m));
  assert.equal(okCode, 0);
  assert.ok(log.join("\n").includes("SYNC_PPT_PRESET_OK") && log.join("\n").includes(FIXTURE_SHA));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppt-preset-drift-"));
  try {
    const drifted = fixtureText.replace(
      "          - id: tool-skill\n            name: '@deepseek-ai/dsh-tool-skill'\n",
      "          - id: tool-skill\n            name: '@deepseek-ai/dsh-tool-skill'\n          - id: fake-extra\n            name: '@deepseek-ai/fake-extra'\n",
    );
    assert.notEqual(drifted, fixtureText, "负控夹具必须真的被改动");
    const driftPath = path.join(root, "standard-drift.patch.yml");
    fs.writeFileSync(driftPath, drifted);
    const log2 = [];
    const err2 = [];
    const badCode = syncMod.run(["--check", "--standard", driftPath], (m) => log2.push(m), (m) => err2.push(m));
    assert.equal(badCode, 1, "漂移应 exit 1");
    const diff = err2.join("\n");
    assert.ok(diff.includes("DRIFT"));
    assert.ok(diff.includes("+          - id: fake-extra"), "diff 应列出新增行");
    // CLI 形态（spawn）同样 exit 1
    const cliBad = spawnSync(process.execPath, [toolPath, "--check", "--standard", driftPath], { encoding: "utf8" });
    assert.equal(cliBad.status, 1);
    assert.ok((cliBad.stderr + cliBad.stdout).includes("DRIFT"));
    // --write 复原 temp 副本
    const tmpPatch = path.join(root, "cordis.patch.yml");
    fs.copyFileSync(path.join(pluginDir, "cordis.patch.yml"), tmpPatch);
    const originalPatch = fs.readFileSync(tmpPatch, "utf8");
    const staleBlock = syncMod.extractPresetBlock(originalPatch).replace("name: PPT Master", "name: STALE");
    assert.notEqual(staleBlock, syncMod.extractPresetBlock(originalPatch), "stale 块必须真的不同");
    fs.writeFileSync(tmpPatch, syncMod.replacePresetBlock(originalPatch, staleBlock));
    assert.equal(syncMod.run(["--check", "--standard", standardPath, "--patch", tmpPatch], () => {}, () => {}), 1, "stale 副本应 FAIL");
    const log3 = [];
    const wCode = syncMod.run(["--write", "--standard", standardPath, "--patch", tmpPatch], (m) => log3.push(m), () => {});
    assert.equal(wCode, 0);
    assert.ok(log3.join("\n").includes("SYNC_PPT_PRESET_WRITTEN"));
    assert.equal(
      fs.readFileSync(tmpPatch, "utf8").replace(/\r\n/g, "\n"),
      originalPatch.replace(/\r\n/g, "\n"),
      "--write 复原后应与正本逐字节一致",
    );
    const after = syncMod.run(["--check", "--standard", standardPath, "--patch", tmpPatch], () => {}, () => {});
    assert.equal(after, 0, "写完再 check 应为 PASS");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("D1 tgz：dsh-ppt-master-1.4.1-local.2.tgz 在盘，条目集合/字节与源目录一致（不改 SHA256SUMS）", () => {
  const tgzName = `dsh-ppt-master-${manifest.version}.tgz`;
  const tgzPath = path.join(pkgDir, tgzName);
  assert.ok(fs.existsSync(tgzPath), `缺 tgz：${tgzName}`);
  const bytes = fs.readFileSync(tgzPath);
  const entries = readTarGz(tgzPath);
  const sourceFiles = listFiles(pluginDir);
  const tarFiles = [...entries.keys()].map((k) => k.replace(/^package\//, "")).sort();
  assert.deepEqual(tarFiles, sourceFiles, "tgz 文件集合与源目录一致");
  for (const rel of sourceFiles) {
    assert.deepEqual(entries.get(`package/${rel}`), fs.readFileSync(path.join(pluginDir, rel)), `tgz 内 package/${rel} 与源文件字节一致`);
  }
  const tgzPkg = JSON.parse(entries.get("package/package.json").toString("utf8"));
  assert.equal(tgzPkg.name, "@local/dsh-ppt-master");
  assert.equal(tgzPkg.version, manifest.version, "tgz 内版本＝文件名版本（seed 取包名 `${dir}-${version}.tgz`）");
  assert.ok(bytes.length > 10 * 1024 * 1024, "tgz 含 vendored 上游技能资产");
  // SHA256SUMS 由汇总窗统一更新：本用例只确认既有文件仍在盘（不写、不要求含新行）
  assert.ok(fs.existsSync(path.join(pkgDir, "SHA256SUMS")));
});

test("D1 standardProblem 六项静态核对：manifest 满足 seed 断言（version/engines.dsh/peer dsh-tools/非 link/实体目录/bundles/lock）", () => {
  // 复刻 console/dsh-seed.mjs 的 standardProblem 判据（静态核对 D1 包契约）。
  function standardProblem(profileDir, pkg, plugin, expected) {
    const spec = pkg?.dependencies?.[plugin.name];
    if (typeof spec !== "string" || spec === "") return "dependencies 缺失";
    if (spec.startsWith("link:")) return "dependencies 仍为 link:" + spec.slice(5);
    const installedDir = path.join(profileDir, "node_modules", ...plugin.name.split("/"));
    let st;
    try {
      st = fs.lstatSync(installedDir);
    } catch {
      return "node_modules 缺失";
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return "node_modules 不是实体目录";
    let installed;
    try {
      installed = JSON.parse(fs.readFileSync(path.join(installedDir, "package.json"), "utf8"));
    } catch {
      return "已安装 package.json 不可读";
    }
    if (installed.version !== expected.version) return `版本不一致（装 ${installed.version}，seed ${expected.version}）`;
    const wantEngines = expected.engines?.dsh;
    if (wantEngines !== undefined && installed.engines?.dsh !== wantEngines) return "engines.dsh 不一致";
    const wantPeer = expected.peerDependencies?.["@deepseek-ai/dsh-tools"];
    if (wantPeer !== undefined && installed.peerDependencies?.["@deepseek-ai/dsh-tools"] !== wantPeer) return "peer @deepseek-ai/dsh-tools 不一致";
    const bundles = pkg?.dsh?.profile?.bundles;
    if (!Array.isArray(bundles) || !bundles.includes(plugin.name)) return "dsh.profile.bundles 未含该名";
    if (!fs.readFileSync(path.join(profileDir, "pnpm-lock.yaml"), "utf8").includes(plugin.name)) return "pnpm-lock.yaml 缺条目";
    return null;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppt-standard-problem-"));
  try {
    const plugin = { name: "@local/dsh-ppt-master", dir: "dsh-ppt-master" };
    const installedDir = path.join(root, "node_modules", "@local", "dsh-ppt-master");
    fs.mkdirSync(installedDir, { recursive: true });
    fs.writeFileSync(path.join(installedDir, "package.json"), JSON.stringify(manifest));
    const pkg = {
      dependencies: { "@local/dsh-ppt-master": "file:/opt/sm75-workbench/dsh-seed/plugins-pkg/dsh-ppt-master-1.4.1-local.2.tgz" },
      dsh: { profile: { bundles: ["@local/dsh-ppt-master"] } },
    };
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "@local/dsh-ppt-master:\n");
    assert.equal(standardProblem(root, pkg, plugin, manifest), null, "正控：六项全过");
    // 负控：link: / 版本 / engines / peer / bundles / lock
    assert.match(standardProblem(root, { ...pkg, dependencies: { "@local/dsh-ppt-master": "link:../x" } }, plugin, manifest), /link:/);
    assert.match(standardProblem(root, pkg, plugin, { ...manifest, version: "9.9.9" }), /版本不一致/);
    assert.match(standardProblem(root, pkg, plugin, { ...manifest, engines: { ...manifest.engines, dsh: "^0.2.0" } }), /engines\.dsh 不一致/);
    assert.match(standardProblem(root, pkg, plugin, { ...manifest, peerDependencies: { ...manifest.peerDependencies, "@deepseek-ai/dsh-tools": "0.2.0" } }), /peer @deepseek-ai\/dsh-tools 不一致/);
    assert.match(standardProblem(root, { ...pkg, dsh: { profile: { bundles: [] } } }, plugin, manifest), /bundles/);
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "other:\n");
    assert.match(standardProblem(root, pkg, plugin, manifest), /pnpm-lock\.yaml 缺条目/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
