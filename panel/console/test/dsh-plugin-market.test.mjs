// Q92：DSH 插件发现索引源预置（幂等、不覆盖用户条目、环境变量覆盖、失败隔离）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  seedDshPlugins,
  seedPluginMarket,
  resolvePluginMarketConfig,
  hasPluginMarketEntry,
  insertPluginMarketBlock,
} from "../dsh-seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const profileTemplateDir = path.join(seedDir, "profile-web");
const MARKET_BUNDLE = "@deepseek-ai/dsh-experimental-plugin-market-bundle";
const DEFAULT_URL = "https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json";

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-market-${tag}-`));
}

function makeProfile(root) {
  const home = path.join(root, "home");
  const profileDir = path.join(home, "profiles", "web");
  fs.mkdirSync(profileDir, { recursive: true });
  return { home, profileDir };
}

test("模板 profile-web/package.json 的 bundles 含 plugin-market-bundle（新卷模板）", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(profileTemplateDir, "package.json"), "utf8"));
  const bundles = pkg.dsh?.profile?.bundles || [];
  assert.ok(bundles.includes(MARKET_BUNDLE), "模板 bundles 应含 " + MARKET_BUNDLE);
  for (const keep of ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-experimental-auto-review"]) {
    assert.ok(bundles.includes(keep), "原有 bundle 保留：" + keep);
  }
  // 模板 cordis.patch.yml 保持 []（运行时由 seed 写入默认条目，模板不硬编码）
  assert.ok(/\n\[\]\s*$/.test(fs.readFileSync(path.join(profileTemplateDir, "cordis.patch.yml"), "utf8")));
});

test("resolvePluginMarketConfig 默认值：jsdelivr 索引 + fetchTimeoutMs 60000", () => {
  const cfg = resolvePluginMarketConfig({});
  assert.deepEqual(cfg.indexes, [DEFAULT_URL]);
  assert.equal(cfg.fetchTimeoutMs, 60000);
});

test("resolvePluginMarketConfig 环境覆盖：逗号分隔、过滤空/非 https?://、去重、超时可覆盖/非法回退", () => {
  const cfg = resolvePluginMarketConfig({
    SM75_PLUGIN_INDEXES: " https://a.example/i.json, , ftp://bad.example/i.json, http://b.example/i.json#frag, git+https://x.example/r.git, https://c.example/i.json, https://a.example/i.json ",
    SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS: " 90000 ",
  });
  assert.deepEqual(cfg.indexes, ["https://a.example/i.json", "https://c.example/i.json"]);
  assert.equal(cfg.fetchTimeoutMs, 90000);
  // 全部非法时回退默认；超时 0/非数字回退 60000
  assert.deepEqual(resolvePluginMarketConfig({ SM75_PLUGIN_INDEXES: "ftp://x, not-a-url" }).indexes, [DEFAULT_URL]);
  assert.equal(resolvePluginMarketConfig({ SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS: "0" }).fetchTimeoutMs, 60000);
  assert.equal(resolvePluginMarketConfig({ SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS: "abc" }).fetchTimeoutMs, 60000);
});

test("新卷空 patch（模板 []）→ 写入合法 plugin-market 条目并保留注释", () => {
  const root = tmpRoot("fresh");
  try {
    const { home, profileDir } = makeProfile(root);
    const templatePatch = fs.readFileSync(path.join(profileTemplateDir, "cordis.patch.yml"), "utf8");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), templatePatch);
    // 模拟旧模板缺 bundle：seed 应补齐
    const pkgBefore = { name: "dsh-profile-web", private: true, dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } } };
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify(pkgBefore, null, 2) + "\n");

    const res = seedPluginMarket({ home, writeFile: (f, c) => fs.writeFileSync(f, c), env: {} });
    assert.equal(res.seeded, true);
    assert.deepEqual(res.bundlesAdded, [MARKET_BUNDLE]);
    assert.equal(res.patchUpdated, true);
    assert.deepEqual(res.warnings, []);
    assert.deepEqual(res.indexes, [DEFAULT_URL]);
    assert.equal(res.fetchTimeoutMs, 60000);

    const pkgAfter = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
    assert.deepEqual(pkgAfter.dsh.profile.bundles, ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", MARKET_BUNDLE]);
    assert.equal(pkgAfter.name, "dsh-profile-web");
    assert.equal(pkgAfter.private, true);

    const patch = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    const comments = templatePatch.split("\n").filter((l) => l.startsWith("#"));
    for (const line of comments) assert.ok(patch.includes(line), "保留注释：" + line);
    assert.ok(!/^\[\]\s*$/m.test(patch), "[] 占位应被替换");
    assert.ok(hasPluginMarketEntry(patch));
    const lines = patch.split("\n");
    const i = lines.indexOf("- id: plugin-market");
    assert.ok(i >= 0, "应含 - id: plugin-market");
    assert.equal(lines[i + 1], "  config:");
    assert.equal(lines[i + 2], "    indexes:");
    assert.equal(lines[i + 3], '      - "' + DEFAULT_URL + '"');
    assert.equal(lines[i + 4], "    fetchTimeoutMs: 60000");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("模板新卷（package.json 已含 bundle）：只补 patch，不再写 package.json", () => {
  const root = tmpRoot("template");
  try {
    const { home, profileDir } = makeProfile(root);
    const templatePatch = fs.readFileSync(path.join(profileTemplateDir, "cordis.patch.yml"), "utf8");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), templatePatch);
    fs.copyFileSync(path.join(profileTemplateDir, "package.json"), path.join(profileDir, "package.json"));
    const pkgBytes = fs.readFileSync(path.join(profileDir, "package.json"));
    const calls = [];
    const res = seedPluginMarket({ home, writeFile: (f, c) => { calls.push(f); fs.writeFileSync(f, c); }, env: {} });
    assert.equal(res.seeded, true);
    assert.deepEqual(res.bundlesAdded, []);
    assert.equal(res.patchUpdated, true);
    assert.deepEqual(calls, [path.join(profileDir, "cordis.patch.yml")]);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), pkgBytes, "package.json 逐字节不动");
    assert.ok(hasPluginMarketEntry(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("已有用户条目（无 plugin-market）：只追加，不改 / 不丢既有字节", () => {
  const root = tmpRoot("append");
  try {
    const { home, profileDir } = makeProfile(root);
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({ dsh: { profile: { bundles: [MARKET_BUNDLE] } } }, null, 2) + "\n");
    const original = "# 用户补丁\n- id: web\n  config:\n    searchProvider: firecrawl\n- id: agent-default-model\n  config:\n    model: x\n";
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), original);
    const res = seedPluginMarket({ home, writeFile: (f, c) => fs.writeFileSync(f, c), env: { SM75_PLUGIN_INDEXES: "https://idx.example/a.json", SM75_PLUGIN_INDEX_FETCH_TIMEOUT_MS: "45000" } });
    assert.equal(res.patchUpdated, true);
    assert.deepEqual(res.bundlesAdded, []);
    const after = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    assert.ok(after.startsWith(original), "既有内容必须逐字节为前缀");
    assert.ok(after.includes('- id: plugin-market\n  config:\n    indexes:\n      - "https://idx.example/a.json"\n    fetchTimeoutMs: 45000\n'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("已存在 plugin-market 条目（含 indexes 空数组 / 自定义 URL / 引号写法）：逐字节不动", () => {
  const cases = [
    "- id: plugin-market\n  config:\n    indexes: []\n",
    "# c\n- id: plugin-market\n  config:\n    indexes:\n      - \"https://mine.example/index.json\"\n    fetchTimeoutMs: 1000\n",
    "- id: 'plugin-market'\n  config:\n    fetchTimeoutMs: 2000\n",
    '- id: "plugin-market"\n  config:\n    indexes: []\n',
  ];
  for (const original of cases) {
    const root = tmpRoot("keep");
    try {
      const { home, profileDir } = makeProfile(root);
      const pkgText = JSON.stringify({ dsh: { profile: { bundles: [MARKET_BUNDLE] } } }, null, 2) + "\n";
      fs.writeFileSync(path.join(profileDir, "package.json"), pkgText);
      fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), original);
      const calls = [];
      const res = seedPluginMarket({ home, writeFile: (f, c) => { calls.push(f); fs.writeFileSync(f, c); }, env: {} });
      assert.equal(res.seeded, false);
      assert.equal(res.patchUpdated, false);
      assert.deepEqual(calls, [], "不得有任何写回");
      assert.equal(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8"), original);
      assert.equal(hasPluginMarketEntry(original), true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("幂等：二次调用 seeded=false 且零写入、文件逐字节不变", () => {
  const root = tmpRoot("idem");
  try {
    const { home, profileDir } = makeProfile(root);
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({ dsh: { profile: { bundles: [MARKET_BUNDLE] } } }, null, 2) + "\n");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), "- id: web\n  config: {}\n");
    const writeFile = (f, c) => fs.writeFileSync(f, c);
    const first = seedPluginMarket({ home, writeFile, env: {} });
    assert.equal(first.seeded, true);
    const pkg1 = fs.readFileSync(path.join(profileDir, "package.json"));
    const patch1 = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"));
    const calls = [];
    const second = seedPluginMarket({ home, writeFile: (f, c) => { calls.push(f); fs.writeFileSync(f, c); }, env: {} });
    assert.equal(second.seeded, false);
    assert.deepEqual(calls, []);
    assert.deepEqual(second.warnings, []);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "package.json")), pkg1);
    assert.deepEqual(fs.readFileSync(path.join(profileDir, "cordis.patch.yml")), patch1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("失败隔离：写 patch 抛错不抛出、记 warning；另一侧（bundles）仍生效", () => {
  const root = tmpRoot("fail");
  try {
    const { home, profileDir } = makeProfile(root);
    fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({ dsh: { profile: { bundles: [] } } }, null, 2) + "\n");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), "[]");
    const origError = console.error;
    const logged = [];
    console.error = (...a) => { logged.push(a.join(" ")); };
    try {
      const res = seedPluginMarket({
        home,
        env: {},
        writeFile: (f, c) => {
          if (f.endsWith("cordis.patch.yml")) throw new Error("EACCES 模拟只读");
          fs.writeFileSync(f, c);
        },
      });
      assert.deepEqual(res.bundlesAdded, [MARKET_BUNDLE], "bundles 步骤仍成功");
      assert.equal(res.patchUpdated, false);
      assert.equal(res.warnings.length, 1);
      assert.match(res.warnings[0], /EACCES 模拟只读/);
      assert.ok(logged.some((l) => l.includes("sm75-seed") && l.includes("EACCES")));
      const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, "package.json"), "utf8"));
      assert.ok(pkg.dsh.profile.bundles.includes(MARKET_BUNDLE));
    } finally {
      console.error = origError;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("insertPluginMarketBlock：纯注释尾声/空文本/[]带换行 均可形成合法条目且不重复", () => {
  const block = "- id: plugin-market\n  config:\n    indexes:\n      - \"https://x.example/i.json\"\n    fetchTimeoutMs: 60000\n";
  assert.equal(insertPluginMarketBlock("", block), block);
  assert.equal(insertPluginMarketBlock("# c\n[]\n", block), "# c\n" + block);
  assert.equal(insertPluginMarketBlock("# c\n", block), "# c\n" + block);
  const once = insertPluginMarketBlock("- id: web\n  config: {}\n", block);
  assert.ok(once.endsWith(block));
  assert.equal(hasPluginMarketEntry(once), true);
});

test("seedDshPlugins 集成：稳态（全部已装 + plugin-market 已在）二次调用 seeded=false；首次补 market 条目计入 seeded", () => {
  const root = tmpRoot("integ");
  try {
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    const seedRoot = path.join(root, "seed");
    const profileDir = path.join(home, "profiles", "web");
    const pluginSrc = path.join(seedDir, "plugins");
    const installed = {
      "dsh-firecrawl": { name: "@local/dsh-firecrawl", version: "1.3.0", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4" } },
      "dsh-mineru": { name: "@local/dsh-mineru", version: "1.1.0", peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4" } },
      "dsh-lo26": { name: "@local/dsh-lo26", version: "1.1.1", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/dsh-skill": "0.3.0-rc.4" } },
      "dsh-gsd": { name: "@local/dsh-gsd", version: "1.0.0", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/dsh-skill": "0.3.0-rc.4" } }, // Q116：第四枚本地插件
      "ipsenav-browser": { name: "dsh-plugin-ipsenav-browser", version: "0.13.0", engines: { dsh: "^0.3.0-rc.3" } }, // Q164：第五枚（npm 包名无 @local 前缀）
      "dsh-ppt-master": { name: "@local/dsh-ppt-master", version: "1.4.1-local.2", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/schemastery": "~3.20.1" } }, // Q88/D5：第六枚
      "dsh-sm75-debug": { name: "@local/dsh-sm75-debug", version: "1.0.0", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/dsh-skill": "0.3.0-rc.4" } }, // Q88/D5：第七枚
      "dsh-zh-first": { name: "@local/dsh-zh-first", version: "1.0.0", engines: { dsh: "^0.3.0-rc.4" }, peerDependencies: { "@deepseek-ai/dsh-tools": "0.3.0-rc.4", "@deepseek-ai/schemastery": "~3.20.1" } }, // Q88/D5：第八枚
    };
    for (const dir of Object.keys(installed)) {
      const pkgNodePath = path.join(profileDir, "node_modules", ...installed[dir].name.split("/"));
      fs.mkdirSync(pkgNodePath, { recursive: true });
      fs.mkdirSync(path.join(seedRoot, "plugins", dir), { recursive: true });
      fs.copyFileSync(path.join(pluginSrc, dir, "package.json"), path.join(seedRoot, "plugins", dir, "package.json"));
      fs.writeFileSync(path.join(pkgNodePath, "package.json"), JSON.stringify(installed[dir]));
    }
    const pkgFile = path.join(profileDir, "package.json");
    fs.writeFileSync(pkgFile, JSON.stringify({
      dependencies: {
        "@local/dsh-firecrawl": "file:pkg/dsh-firecrawl-1.3.0.tgz",
        "@local/dsh-mineru": "file:pkg/dsh-mineru-1.1.0.tgz",
        "@local/dsh-lo26": "file:pkg/dsh-lo26-1.1.1.tgz",
        "@local/dsh-gsd": "file:pkg/dsh-gsd-1.0.0.tgz",
        "@local/dsh-ppt-master": "file:pkg/dsh-ppt-master-1.4.1-local.2.tgz",
        "@local/dsh-sm75-debug": "file:pkg/dsh-sm75-debug-1.0.0.tgz",
        "@local/dsh-zh-first": "file:pkg/dsh-zh-first-1.0.0.tgz",
        "dsh-plugin-ipsenav-browser": "file:pkg/ipsenav-browser-0.13.0.tgz",
      },
      dsh: { profile: { bundles: ["@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first", "dsh-plugin-ipsenav-browser", MARKET_BUNDLE] } },
    }, null, 2) + "\n");
    fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), "@local/dsh-firecrawl\n@local/dsh-mineru\n@local/dsh-lo26\n@local/dsh-gsd\n@local/dsh-ppt-master\n@local/dsh-sm75-debug\n@local/dsh-zh-first\ndsh-plugin-ipsenav-browser\n");
    // 首次：patch 只有用户条目（无 plugin-market）→ market 写入，seeded=true
    const original = "- id: web\n  config:\n    searchProvider: firecrawl\n";
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), original);
    // 关闭 PPT Master 默认解释器预置，隔离本用例 plugin-market 断言
    const res1 = seedDshPlugins({
      home, work, seedRoot, writeFile: (f, c) => fs.writeFileSync(f, c), env: { SM75_PPT_MASTER_PYTHON: "off" },
      runPlugin: () => { throw Error("不应触发安装"); },
    });
    assert.deepEqual(res1.installed, []);
    assert.equal(res1.seeded, true, "补 plugin-market 条目应计为 seeded");
    assert.equal(res1.pluginMarket.patchUpdated, true);
    const patch1 = fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8");
    assert.ok(patch1.startsWith(original));
    assert.ok(hasPluginMarketEntry(patch1));
    // 二次：稳态 seeded=false 且文件不动
    const res2 = seedDshPlugins({
      home, work, seedRoot, writeFile: (f, c) => fs.writeFileSync(f, c), env: { SM75_PPT_MASTER_PYTHON: "off" },
      runPlugin: () => { throw Error("不应触发安装"); },
    });
    assert.equal(res2.seeded, false);
    assert.equal(res2.pluginMarket.seeded, false);
    assert.deepEqual(res2.pluginMarket.warnings, []);
    assert.equal(fs.readFileSync(path.join(profileDir, "cordis.patch.yml"), "utf8"), patch1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
