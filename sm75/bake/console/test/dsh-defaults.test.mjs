// Q95：DSH 默认设置预置（9 项主列表实验性 bundle＋subagent 上限 3＋新版文件预览全开＋一次性迁移标记）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  seedDshDefaults,
  seedDshPlugins,
  insertPatchBlock,
  hasPatchEntry,
} from "../dsh-seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const profileTemplateDir = path.join(seedDir, "profile-web");
const MARKER = ".sm75-defaults-v1";
const DEFAULT_BUNDLES = [
  "@deepseek-ai/dsh-experimental-auto-review",
  "@deepseek-ai/dsh-experimental-plugin-market-bundle",
  "@deepseek-ai/dsh-experimental-inspector-profile",
  "@deepseek-ai/dsh-client-ui-connectors",
  "@deepseek-ai/dsh-timeline",
  "@deepseek-ai/dsh-experimental-terminal-bundle",
  "@deepseek-ai/dsh-experimental-voice-input-bundle",
  "@deepseek-ai/dsh-read-aloud-bundle",
  "@deepseek-ai/dsh-experimental-forge-bundle",
];
const V18_BUNDLES = [
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@deepseek-ai/dsh-experimental-auto-review",
  "@local/dsh-firecrawl",
  "@local/dsh-mineru",
  "@deepseek-ai/dsh-experimental-plugin-market-bundle",
  "@local/dsh-lo26",
  "@local/dsh-gsd",
  "@deepseek-ai/dsh-experimental-inspector-profile",
  "@deepseek-ai/dsh-client-ui-connectors",
  "@deepseek-ai/dsh-timeline",
  "@deepseek-ai/dsh-experimental-terminal-bundle",
];
const V18_PATCH =
  "- id: plugin-market\n  config:\n    indexes:\n      - \"https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json\"\n    fetchTimeoutMs: 60000\n" +
  "- id: web\n  config:\n    searchProvider: firecrawl\n";
const SUBAGENT_BLOCK = "- id: subagent\n  config:\n    maxActiveSubagents: 3\n";
const PREVIEW_BLOCK = "- id: ui-sidebar-documentpreview\n  config:\n    newFilePreview: true\n";

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-defaults-${tag}-`));
}

function makeProfile(root) {
  const home = path.join(root, "home");
  const profileDir = path.join(home, "profiles", "web");
  fs.mkdirSync(profileDir, { recursive: true });
  return { home, profileDir };
}

function writeProfile(profileDir, bundles, patch) {
  fs.writeFileSync(
    path.join(profileDir, "package.json"),
    JSON.stringify({ name: "dsh-profile-web", private: true, dsh: { profile: { bundles } } }, null, 2) + "\n",
  );
  if (patch !== undefined) fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), patch);
}

function recordingWrite() {
  const calls = [];
  const writeFile = (file, content) => {
    calls.push(file);
    fs.writeFileSync(file, content);
  };
  return { calls, writeFile };
}

function yamlParseIfAvailable(text) {
  try {
    const require = createRequire("/opt/harness/node_modules/anchor.cjs");
    const yaml = require("yaml");
    return yaml.parse(text);
  } catch {
    return undefined;
  }
}

function assertPatchYaml(text, expectedIds) {
  const parsed = yamlParseIfAvailable(text);
  if (parsed !== undefined) {
    assert.ok(Array.isArray(parsed), "cordis.patch.yml 顶层必须是 YAML 数组");
    for (const id of expectedIds) {
      assert.ok(parsed.some((entry) => entry && entry.id === id), "YAML 解析后应含条目 " + id);
    }
    if (expectedIds.includes("subagent")) {
      const entry = parsed.find((item) => item?.id === "subagent");
      assert.equal(entry.config.maxActiveSubagents, 3);
    }
    if (expectedIds.includes("ui-sidebar-documentpreview")) {
      const entry = parsed.find((item) => item?.id === "ui-sidebar-documentpreview");
      assert.equal(entry.config.newFilePreview, true);
    }
    return;
  }
  // 本机无 yaml 包时做严格行结构校验（镜像内 node --test 走上面的真实 YAML 解析）。
  const lines = text.split("\n");
  assert.ok(!lines.some((line) => line.includes("\t")), "不得含 tab 缩进");
  assert.ok(!/^\s*\[\]\s*$/m.test(text), "[] 占位不得残留");
  for (const id of expectedIds) {
    const index = lines.indexOf("- id: " + id);
    assert.ok(index >= 0, "应含 - id: " + id);
    assert.equal(lines[index + 1], "  config:");
  }
  if (expectedIds.includes("subagent")) {
    const index = lines.indexOf("- id: subagent");
    assert.equal(lines[index + 2], "    maxActiveSubagents: 3");
  }
  if (expectedIds.includes("ui-sidebar-documentpreview")) {
    const index = lines.indexOf("- id: ui-sidebar-documentpreview");
    assert.equal(lines[index + 2], "    newFilePreview: true");
  }
}

test("模板 profile-web/package.json bundles 含 9 项默认且不含 plugin-manager 安装的本地插件；patch 模板保持 []", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(profileTemplateDir, "package.json"), "utf8"));
  const bundles = pkg.dsh?.profile?.bundles || [];
  for (const name of DEFAULT_BUNDLES) {
    assert.ok(bundles.includes(name), "模板 bundles 应含默认项：" + name);
  }
  assert.equal(bundles.filter((name, i) => bundles.indexOf(name) === i).length, bundles.length, "模板 bundles 不重复");
  for (const local of ["@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd"]) {
    assert.ok(!bundles.includes(local), "本地插件由 plugin manager 安装，模板不应含 " + local);
  }
  for (const keep of ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]) {
    assert.ok(bundles.includes(keep), "基础 bundle 保留：" + keep);
  }
  assert.ok(/\n\[\]\s*$/.test(fs.readFileSync(path.join(profileTemplateDir, "cordis.patch.yml"), "utf8")));
});

test("新卷模板 profile（patch 为 []）：补 2 条默认配置＋写标记，package.json 逐字节不动，注释保留", () => {
  const root = tmpRoot("fresh");
  try {
    const { home, profileDir } = makeProfile(root);
    const templatePatch = fs.readFileSync(path.join(profileTemplateDir, "cordis.patch.yml"), "utf8");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), templatePatch);
    fs.copyFileSync(path.join(profileTemplateDir, "package.json"), path.join(profileDir, "package.json"));
    const pkgBefore = fs.readFileSync(path.join(profileDir, "package.json"));

    const { calls, writeFile } = recordingWrite();
    const res = seedDshDefaults({ home, writeFile, env: {} });
    assert.equal(res.seeded, true);
    assert.equal(res.skipped, false);
    assert.deepEqual(res.bundlesAdded, []);
    assert.deepEqual(res.patchAdded, ["subagent", "ui-sidebar-documentpreview"]);
    assert.equal(res.markerWritten, true);
    assert.deepEqual(res.warnings, []);
    assert.deepEqual(calls, [path.join(profileDir, "cordis.patch.yml"), path.join(profileDir, MARKER)]);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), pkgBefore, "模板已含默认 bundle，package.json 不动");

    const patch = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    for (const line of templatePatch.split("\n").filter((l) => l.startsWith("#"))) {
      assert.ok(patch.includes(line), "保留模板注释：" + line);
    }
    assert.ok(!/^\s*\[\]\s*$/m.test(patch), "[] 占位应被替换");
    assert.ok(patch.includes(SUBAGENT_BLOCK), "含 subagent maxActiveSubagents:3 块");
    assert.ok(patch.includes(PREVIEW_BLOCK), "含 ui-sidebar-documentpreview newFilePreview:true 块");
    assertPatchYaml(patch, ["subagent", "ui-sidebar-documentpreview"]);

    const marker = JSON.parse(fs.readFileSync(path.join(profileDir, MARKER), "utf8"));
    assert.equal(marker.version, 1);
    assert.deepEqual(marker.bundles, DEFAULT_BUNDLES);
    assert.deepEqual(marker.patch, ["subagent", "ui-sidebar-documentpreview"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v18 风格存量 profile 迁移：只补 3 个 bundle＋2 条 patch，原 order/字节保前缀", () => {
  const root = tmpRoot("migrate");
  try {
    const { home, profileDir } = makeProfile(root);
    writeProfile(profileDir, [...V18_BUNDLES], V18_PATCH);
    const res = seedDshDefaults({ home, writeFile: (f, c) => fs.writeFileSync(f, c), env: {} });
    assert.equal(res.seeded, true);
    assert.equal(res.skipped, false);
    assert.deepEqual(res.bundlesAdded, [
      "@deepseek-ai/dsh-experimental-voice-input-bundle",
      "@deepseek-ai/dsh-read-aloud-bundle",
      "@deepseek-ai/dsh-experimental-forge-bundle",
    ]);
    assert.deepEqual(res.patchAdded, ["subagent", "ui-sidebar-documentpreview"]);
    assert.equal(res.markerWritten, true);
    assert.deepEqual(res.warnings, []);

    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
    const bundles = pkg.dsh.profile.bundles;
    assert.deepEqual(bundles, [...V18_BUNDLES, ...res.bundlesAdded], "原有 11 项顺序保持，新 3 项追加且不重复");
    assert.equal(new Set(bundles).size, bundles.length, "bundles 无重复");

    const patch = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    assert.ok(patch.startsWith(V18_PATCH), "既有 patch 逐字节为前缀");
    assert.equal(patch, V18_PATCH + SUBAGENT_BLOCK + PREVIEW_BLOCK, "只追加两条默认块");
    assertPatchYaml(patch, ["plugin-market", "web", "subagent", "ui-sidebar-documentpreview"]);
    assert.ok(fs.existsSync(path.join(profileDir, MARKER)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("已有用户条目逐字节不动：subagent 已设 5、newFilePreview 已设 false 时不追加不覆写", () => {
  const root = tmpRoot("userkeep");
  try {
    const { home, profileDir } = makeProfile(root);
    const custom = [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      ...DEFAULT_BUNDLES,
      "@deepseek-ai/dsh-experimental-ralph-bundle",
    ];
    const userPatch =
      "# 用户补丁\n- id: subagent\n  config:\n    maxActiveSubagents: 5\n    maxDepth: 2\n" +
      "- id: ui-sidebar-documentpreview\n  config:\n    newFilePreview: false\n";
    writeProfile(profileDir, custom, userPatch);
    const pkgBefore = fs.readFileSync(path.join(profileDir, "package.json"));

    const { calls, writeFile } = recordingWrite();
    const res = seedDshDefaults({ home, writeFile, env: {} });
    assert.equal(res.skipped, false);
    assert.deepEqual(res.bundlesAdded, []);
    assert.deepEqual(res.patchAdded, []);
    assert.equal(res.markerWritten, true);
    assert.equal(res.seeded, true, "写标记计为 seeded");
    assert.deepEqual(calls, [path.join(profileDir, MARKER)], "仅写标记，不碰 package.json/cordis.patch.yml");
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), pkgBefore);
    assert.equal(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8"), userPatch, "用户条目逐字节不动");
    const pkg = JSON.parse(pkgBefore.toString());
    assert.ok(pkg.dsh.profile.bundles.includes("@deepseek-ai/dsh-experimental-ralph-bundle"), "用户已有其它 bundle 保留");

    // 缺 voice-input bundle 但用户 patch 已有两条：只补 bundle，patch 仍逐字节不动
    const root2 = tmpRoot("userkeep2");
    try {
      const { home: home2, profileDir: profileDir2 } = makeProfile(root2);
      writeProfile(
        profileDir2,
        custom.filter((name) => name !== "@deepseek-ai/dsh-experimental-voice-input-bundle"),
        userPatch,
      );
      const { calls: calls2, writeFile: writeFile2 } = recordingWrite();
      const res2 = seedDshDefaults({ home: home2, writeFile: writeFile2, env: {} });
      assert.deepEqual(res2.bundlesAdded, ["@deepseek-ai/dsh-experimental-voice-input-bundle"]);
      assert.deepEqual(res2.patchAdded, []);
      assert.deepEqual(calls2, [path.join(profileDir2, "package.json"), path.join(profileDir2, MARKER)]);
      assert.equal(fs.readFileSync(path.join(profileDir2, "cordis.patch.yml"), "utf8"), userPatch);
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("幂等：二次调用 skipped=true seeded=false 且零写入、文件逐字节不变", () => {
  const root = tmpRoot("idem");
  try {
    const { home, profileDir } = makeProfile(root);
    writeProfile(profileDir, [...V18_BUNDLES], V18_PATCH);
    const first = seedDshDefaults({ home, writeFile: (f, c) => fs.writeFileSync(f, c), env: {} });
    assert.equal(first.seeded, true);
    assert.equal(first.skipped, false);
    const snap = {
      pkg: fs.readFileSync(path.join(profileDir, "package.json")),
      patch: fs.readFileSync(path.join(profileDir, "cordis.patch.yml")),
      marker: fs.readFileSync(path.join(profileDir, MARKER)),
    };
    const { calls, writeFile } = recordingWrite();
    const second = seedDshDefaults({ home, writeFile, env: {} });
    assert.equal(second.seeded, false);
    assert.equal(second.skipped, true);
    assert.deepEqual(second.bundlesAdded, []);
    assert.deepEqual(second.patchAdded, []);
    assert.equal(second.markerWritten, false);
    assert.deepEqual(second.warnings, []);
    assert.deepEqual(calls, [], "标记存在后不得写任何文件");
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), snap.pkg);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "cordis.patch.yml")), snap.patch);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, MARKER)), snap.marker);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("标记存在后用户删 bundle / 改配置不回补：不覆盖用户后续修改", () => {
  const root = tmpRoot("marker");
  try {
    const { home, profileDir } = makeProfile(root);
    writeProfile(profileDir, [...V18_BUNDLES], V18_PATCH);
    const first = seedDshDefaults({ home, writeFile: (f, c) => fs.writeFileSync(f, c), env: {} });
    assert.equal(first.markerWritten, true);
    assert.ok(fs.existsSync(path.join(profileDir, MARKER)));

    // 模拟用户在 UI 关闭 voice-input 并把 subagent 改 5、newFilePreview 改 false
    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((name) => name !== "@deepseek-ai/dsh-experimental-voice-input-bundle");
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    const userPatch = fs
      .readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8")
      .replace("maxActiveSubagents: 3", "maxActiveSubagents: 5")
      .replace("newFilePreview: true", "newFilePreview: false");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), userPatch);
    const pkgBefore = fs.readFileSync(path.join(profileDir, "package.json"));

    const { calls, writeFile } = recordingWrite();
    const second = seedDshDefaults({ home, writeFile, env: {} });
    assert.equal(second.skipped, true);
    assert.equal(second.seeded, false);
    assert.deepEqual(calls, []);
    const pkgAfter = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
    assert.ok(!pkgAfter.dsh.profile.bundles.includes("@deepseek-ai/dsh-experimental-voice-input-bundle"), "不得补回用户删除的 bundle");
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), pkgBefore);
    const patchAfter = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    assert.equal(patchAfter, userPatch, "用户改过的配置不得被覆盖");
    assert.ok(patchAfter.includes("maxActiveSubagents: 5"));
    assert.ok(patchAfter.includes("newFilePreview: false"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("insertPatchBlock / hasPatchEntry：空文本、纯注释、[]（含无尾换行）、引号写法与相似 id 不误配", () => {
  const block = "- id: subagent\n  config:\n    maxActiveSubagents: 3\n";
  assert.equal(insertPatchBlock("", block), block);
  assert.equal(insertPatchBlock("# c\n", block), "# c\n" + block);
  assert.equal(insertPatchBlock("# c\n[]\n", block), "# c\n" + block);
  assert.equal(insertPatchBlock("# c\n[]", block), "# c\n" + block);
  assert.equal(insertPatchBlock("- id: web\n  config: {}\n", block), "- id: web\n  config: {}\n" + block);
  assert.equal(insertPatchBlock("- id: web\n  config: {}", block), "- id: web\n  config: {}\n" + block);

  assert.equal(hasPatchEntry("- id: subagent\n  config: {}\n", "subagent"), true);
  assert.equal(hasPatchEntry("- id: 'subagent'\n  config: {}\n", "subagent"), true);
  assert.equal(hasPatchEntry('- id: "subagent"\n  config: {}\n', "subagent"), true);
  assert.equal(hasPatchEntry("id: subagent\n", "subagent"), true);
  assert.equal(hasPatchEntry("- id: subagent-spawn-in-process\n", "subagent"), false, "相似前缀 id 不得误配");
  assert.equal(hasPatchEntry("# - id: subagent\n", "subagent"), false, "注释行不算条目");
  assert.equal(hasPatchEntry("- id: ui-sidebar-documentpreview # note\n", "ui-sidebar-documentpreview"), true);
  assert.equal(hasPatchEntry("", "subagent"), false);
});

test("失败隔离：写 package.json 或 patch 抛错均记 warning 不抛，且未成功时不写标记", () => {
  const root = tmpRoot("failpkg");
  try {
    const { home, profileDir } = makeProfile(root);
    writeProfile(profileDir, [...V18_BUNDLES], V18_PATCH);
    const origError = console.error;
    const logged = [];
    console.error = (...a) => { logged.push(a.join(" ")); };
    try {
      const res = seedDshDefaults({
        home,
        env: {},
        writeFile: (file, content) => {
          if (file.endsWith("package.json")) throw new Error("模拟写 package.json 失败");
          fs.writeFileSync(file, content);
        },
      });
      assert.deepEqual(res.bundlesAdded, []);
      assert.deepEqual(res.patchAdded, ["subagent", "ui-sidebar-documentpreview"]);
      assert.equal(res.markerWritten, false);
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0], /模拟写 package\.json 失败/);
      assert.ok(logged.some((line) => line.includes("sm75-seed") && line.includes("模拟写 package.json 失败")));
      assert.ok(!fs.existsSync(path.join(profileDir, MARKER)), "部分失败不得写标记（下次可重试）");
      assert.ok(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8").startsWith(V18_PATCH));
    } finally {
      console.error = origError;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  const root2 = tmpRoot("failpatch");
  try {
    const { home, profileDir } = makeProfile(root2);
    writeProfile(profileDir, [...V18_BUNDLES], V18_PATCH);
    const origError = console.error;
    console.error = () => {};
    try {
      const res = seedDshDefaults({
        home,
        env: {},
        writeFile: (file, content) => {
          if (file.endsWith("cordis.patch.yml")) throw new Error("模拟写 patch 失败");
          fs.writeFileSync(file, content);
        },
      });
      assert.deepEqual(res.bundlesAdded, [
        "@deepseek-ai/dsh-experimental-voice-input-bundle",
        "@deepseek-ai/dsh-read-aloud-bundle",
        "@deepseek-ai/dsh-experimental-forge-bundle",
      ]);
      assert.deepEqual(res.patchAdded, []);
      assert.equal(res.markerWritten, false);
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0], /模拟写 patch 失败/);
      assert.ok(!fs.existsSync(path.join(profileDir, MARKER)));
      assert.equal(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8"), V18_PATCH, "patch 保持原样");
      const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
      assert.equal(pkg.dsh.profile.bundles.length, V18_BUNDLES.length + 3);
    } finally {
      console.error = origError;
    }
  } finally {
    fs.rmSync(root2, { recursive: true, force: true });
  }
});

test("package.json 缺失：记 warning 不抛、不写标记（不阻塞启动）", () => {
  const root = tmpRoot("nopkg");
  try {
    const { home, profileDir } = makeProfile(root);
    const origError = console.error;
    console.error = () => {};
    try {
      const res = seedDshDefaults({ home, env: {}, writeFile: (f, c) => fs.writeFileSync(f, c) });
      assert.equal(res.markerWritten, false);
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0], /package\.json 缺失或不可读/);
      assert.ok(!fs.existsSync(path.join(profileDir, MARKER)));
    } finally {
      console.error = origError;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("seedDshPlugins 末尾集成：v18 风格卷首启补默认项并计 seeded，二启幂等零写入", () => {
  const root = tmpRoot("integ");
  try {
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    const seedRoot = path.join(root, "seed");
    const profileDir = path.join(home, "profiles", "web");
    const pluginSrc = path.join(seedDir, "plugins");
    const names = ["dsh-firecrawl", "dsh-mineru", "dsh-lo26", "dsh-gsd", "dsh-ppt-master", "dsh-sm75-debug", "dsh-zh-first"]; // Q116：第四枚本地插件；Q88/D5：+三插件（seed 清单 5→8 同步）
    const versions = { "dsh-firecrawl": "1.3.0", "dsh-mineru": "1.1.0", "dsh-lo26": "1.1.1", "dsh-gsd": "1.0.0", "dsh-ppt-master": "1.4.1-local.2", "dsh-sm75-debug": "1.0.0", "dsh-zh-first": "1.0.0" };
    const dependencies = {};
    for (const dir of names) {
      fs.mkdirSync(path.join(profileDir, "node_modules", "@local", dir), { recursive: true });
      fs.mkdirSync(path.join(seedRoot, "plugins", dir), { recursive: true });
      fs.copyFileSync(path.join(pluginSrc, dir, "package.json"), path.join(seedRoot, "plugins", dir, "package.json"));
      fs.copyFileSync(path.join(pluginSrc, dir, "package.json"), path.join(profileDir, "node_modules", "@local", dir, "package.json"));
      dependencies[`@local/${dir}`] = `file:pkg/${dir}-${versions[dir]}.tgz`;
    }
    // Q88/D5：AGENTS.template.md 随 seed 树（seedUserAssets 首启写 /dsh/home/AGENTS.md）
    fs.copyFileSync(path.join(pluginSrc, "dsh-zh-first", "AGENTS.template.md"), path.join(seedRoot, "plugins", "dsh-zh-first", "AGENTS.template.md"));
    // Q164：第五枚 dsh-plugin-ipsenav-browser（npm 包名无 @local 前缀）
    fs.mkdirSync(path.join(profileDir, "node_modules", "dsh-plugin-ipsenav-browser"), { recursive: true });
    fs.mkdirSync(path.join(seedRoot, "plugins", "ipsenav-browser"), { recursive: true });
    fs.copyFileSync(path.join(pluginSrc, "ipsenav-browser", "package.json"), path.join(seedRoot, "plugins", "ipsenav-browser", "package.json"));
    fs.copyFileSync(path.join(pluginSrc, "ipsenav-browser", "package.json"), path.join(profileDir, "node_modules", "dsh-plugin-ipsenav-browser", "package.json"));
    dependencies["dsh-plugin-ipsenav-browser"] = "file:pkg/ipsenav-browser-0.13.0.tgz";
    const pkgFile = path.join(profileDir, "package.json");
    fs.writeFileSync(
      pkgFile,
      JSON.stringify({ dependencies, dsh: { profile: { bundles: [...V18_BUNDLES, "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first", "dsh-plugin-ipsenav-browser"] } } }, null, 2) + "\n",
    );
    fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), names.map((dir) => `@local/${dir}`).join("\n") + "\ndsh-plugin-ipsenav-browser\n");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), V18_PATCH);

    // 关闭 PPT Master 默认解释器预置，保持本用例既有 patch/写入计数断言平台一致
    const res1 = seedDshPlugins({
      home, work, seedRoot, writeFile: (f, c) => fs.writeFileSync(f, c), env: { SM75_PPT_MASTER_PYTHON: "off" },
      runPlugin: () => { throw Error("已标准安装，不应触发 dsh plugin add"); },
    });
    assert.deepEqual(res1.installed, []);
    assert.deepEqual(res1.skipped, ["@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd", "dsh-plugin-ipsenav-browser", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first"]);
    assert.equal(res1.seeded, true, "补默认项应计为 seeded");
    assert.equal(res1.userAssets.agents, "written", "首启应写 /dsh/home/AGENTS.md");
    assert.equal(
      fs.readFileSync(path.join(home, "AGENTS.md"), "utf8"),
      fs.readFileSync(path.join(pluginSrc, "dsh-zh-first", "AGENTS.template.md"), "utf8"),
      "AGENTS.md 内容＝zh-first 模板",
    );
    assert.equal(res1.pluginMarket.seeded, false, "plugin-market 已有条目，不重复写");
    assert.deepEqual(res1.defaults.bundlesAdded, [
      "@deepseek-ai/dsh-experimental-voice-input-bundle",
      "@deepseek-ai/dsh-read-aloud-bundle",
      "@deepseek-ai/dsh-experimental-forge-bundle",
    ]);
    assert.deepEqual(res1.defaults.patchAdded, ["subagent", "ui-sidebar-documentpreview"]);
    assert.equal(res1.defaults.markerWritten, true);
    assert.deepEqual(res1.defaults.warnings, []);

    const pkg1 = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    for (const name of DEFAULT_BUNDLES) assert.ok(pkg1.dsh.profile.bundles.includes(name), "9 项默认 bundle 齐：" + name);
    for (const dir of names) assert.ok(pkg1.dsh.profile.bundles.includes(`@local/${dir}`), "本地插件 bundle 保留：" + dir);
    const patch1 = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    assert.ok(patch1.startsWith(V18_PATCH), "既有 patch 逐字节为前缀");
    assert.ok(patch1.includes(SUBAGENT_BLOCK));
    assert.ok(patch1.includes(PREVIEW_BLOCK));
    assert.ok(hasPatchEntry(patch1, "plugin-market"));
    assert.ok(fs.existsSync(path.join(profileDir, MARKER)));

    const snapPkg = fs.readFileSync(pkgFile);
    const snapPatch = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"));
    const snapMarker = fs.readFileSync(path.join(profileDir, MARKER));
    const writes = [];
    const res2 = seedDshPlugins({
      home, work, seedRoot, env: { SM75_PPT_MASTER_PYTHON: "off" },
      writeFile: (f, c) => { writes.push(f); fs.writeFileSync(f, c); },
      runPlugin: () => { throw Error("不应触发安装"); },
    });
    assert.equal(res2.seeded, false);
    assert.equal(res2.defaults.skipped, true);
    assert.equal(res2.userAssets.agents, "skipped", "二启 AGENTS.md 与模板相同 → skipped");
    assert.deepEqual(res2.pluginMarket.warnings, []);
    assert.deepEqual(writes, [], "二启稳定态零写入");
    assert.deepEqual(fs.readFileSync(pkgFile), snapPkg);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "cordis.patch.yml")), snapPatch);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, MARKER)), snapMarker);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
