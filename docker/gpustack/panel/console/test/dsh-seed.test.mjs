// PANEL-DSHSEED: pnpm 在 /opt/harness/node_modules/.bin 不在默认 PATH，
// dsh plugin add 与 pnpm install 的 spawn env 必须前置该目录（withPnpmPath）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  seedDshPlugins, withPnpmPath, seedPptMasterPython, resolvePptMasterPython, pptMasterPatchBlock,
  DEFAULT_PPT_MASTER_PYTHON, PPT_MASTER_PYTHON_MARKER,
} from "../dsh-seed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const seedSrc = fs.readFileSync(path.join(here, "..", "dsh-seed.mjs"), "utf8");
const PNPM_BIN_DIR = "/opt/harness/node_modules/.bin";

test("withPnpmPath 把 /opt/harness/node_modules/.bin 置于 PATH 首位并保留原 PATH/其它 env", () => {
  const env = { PATH: "/usr/bin:/bin", HOME: "/work" };
  const out = withPnpmPath(env);
  assert.equal(out.PATH, PNPM_BIN_DIR + path.delimiter + "/usr/bin:/bin");
  assert.equal(out.PATH.split(path.delimiter)[0], PNPM_BIN_DIR);
  assert.equal(out.HOME, "/work");
  assert.equal(env.PATH, "/usr/bin:/bin", "不得原地修改入参 env");
});

test("withPnpmPath 幂等：已有该前缀不重复，缺 PATH 时仅补该目录", () => {
  const once = withPnpmPath({ PATH: "/usr/bin" });
  assert.equal(withPnpmPath(once).PATH, once.PATH, "二次调用不得重复前缀");
  const already = PNPM_BIN_DIR + path.delimiter + "/usr/bin";
  assert.equal(withPnpmPath({ PATH: already }).PATH, already);
  assert.equal(withPnpmPath({ PATH: PNPM_BIN_DIR }).PATH, PNPM_BIN_DIR);
  const noPath = withPnpmPath({ HOME: "/work" });
  assert.equal(noPath.PATH, PNPM_BIN_DIR);
  assert.equal(noPath.HOME, "/work");
});

test("dsh-seed 两处 spawn env 均经 withPnpmPath 注入（addPluginViaDsh / installProfile）", () => {
  const addStart = seedSrc.indexOf("function addPluginViaDsh");
  assert.ok(addStart >= 0, "dsh-seed.mjs 应含 addPluginViaDsh");
  const addBlock = seedSrc.slice(addStart, seedSrc.indexOf("\n}", addStart));
  assert.ok(
    addBlock.includes("env: withPnpmPath({ ...process.env, HOME: work, DSH_HOME: home })"),
    "addPluginViaDsh 的 env 应经 withPnpmPath 注入 PATH",
  );
  const instStart = seedSrc.indexOf("function installProfile");
  assert.ok(instStart >= 0, "dsh-seed.mjs 应含 installProfile");
  const instBlock = seedSrc.slice(instStart);
  assert.ok(
    instBlock.includes("env: withPnpmPath({ ...process.env, HOME: homeDir })"),
    "installProfile 的 env 应经 withPnpmPath 注入 PATH",
  );
  assert.ok(!seedSrc.includes("env: { ...process.env, HOME: work, DSH_HOME: home }"));
  assert.ok(!seedSrc.includes("env: { ...process.env, HOME: homeDir }"));
});

test("seedDshPlugins 注入 runPlugin：已达标跳过，需装调用一次且参数形状正确", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-seed-test-"));
  try {
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    const seedRoot = path.join(root, "seed");
    const profileDir = path.join(home, "profiles", "web");
    const names = ["dsh-firecrawl", "dsh-mineru", "dsh-lo26", "dsh-gsd", "dsh-ppt-master", "dsh-sm75-debug", "dsh-zh-first"]; // Q116：+dsh-gsd；Q88/D5：+三插件（ppt-master/sm75-debug/zh-first，预置为已达标跳过）
    const versions = { "dsh-lo26": "1.1.1", "dsh-ppt-master": "1.4.1-local.2" };
    for (const dir of names) {
      fs.mkdirSync(path.join(profileDir, "node_modules", "@local", dir), { recursive: true });
      fs.mkdirSync(path.join(seedRoot, "plugins", dir), { recursive: true });
      const manifest = JSON.stringify({ name: `@local/${dir}`, version: versions[dir] || "1.0.0" });
      fs.writeFileSync(path.join(seedRoot, "plugins", dir, "package.json"), manifest);
      fs.writeFileSync(path.join(profileDir, "node_modules", "@local", dir, "package.json"), manifest);
    }
    // Q164：第五枚 dsh-plugin-ipsenav-browser（npm 包名无 @local 前缀，node_modules 顶层路径）
    fs.mkdirSync(path.join(profileDir, "node_modules", "dsh-plugin-ipsenav-browser"), { recursive: true });
    fs.mkdirSync(path.join(seedRoot, "plugins", "ipsenav-browser"), { recursive: true });
    const ipManifest = JSON.stringify({ name: "dsh-plugin-ipsenav-browser", version: "0.13.0" });
    fs.writeFileSync(path.join(seedRoot, "plugins", "ipsenav-browser", "package.json"), ipManifest);
    fs.writeFileSync(path.join(profileDir, "node_modules", "dsh-plugin-ipsenav-browser", "package.json"), ipManifest);
    fs.mkdirSync(path.join(seedRoot, "plugins-pkg"), { recursive: true });
    const tgzPath = path.join(seedRoot, "plugins-pkg", "dsh-mineru-1.0.0.tgz");
    fs.writeFileSync(tgzPath, "dummy-tgz");
    // firecrawl 已标准安装达标（跳过）；mineru 缺 dependencies/bundles/lock（需 runPlugin）；lo26 已标准安装达标（跳过）
    const pkgFile = path.join(profileDir, "package.json");
    fs.writeFileSync(
      pkgFile,
      JSON.stringify({
        dependencies: {
          "@local/dsh-firecrawl": "file:pkg/dsh-firecrawl-1.0.0.tgz",
          "@local/dsh-lo26": "file:pkg/dsh-lo26-1.1.1.tgz",
          "@local/dsh-gsd": "file:pkg/dsh-gsd-1.0.0.tgz",
          "@local/dsh-ppt-master": "file:pkg/dsh-ppt-master-1.4.1-local.2.tgz",
          "@local/dsh-sm75-debug": "file:pkg/dsh-sm75-debug-1.0.0.tgz",
          "@local/dsh-zh-first": "file:pkg/dsh-zh-first-1.0.0.tgz",
          "dsh-plugin-ipsenav-browser": "file:pkg/ipsenav-browser-0.13.0.tgz",
        },
        dsh: { profile: { bundles: ["@local/dsh-firecrawl", "@local/dsh-lo26", "@local/dsh-gsd", "dsh-plugin-ipsenav-browser", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first"] } },
      }),
    );
    fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), "@local/dsh-firecrawl\n@local/dsh-lo26\n@local/dsh-gsd\ndsh-plugin-ipsenav-browser\n@local/dsh-ppt-master\n@local/dsh-sm75-debug\n@local/dsh-zh-first\n");

    const calls = [];
    const runPlugin = (args) => {
      calls.push(args);
      const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
      pkg.dependencies["@local/dsh-mineru"] = "file:pkg/dsh-mineru-1.0.0.tgz";
      pkg.dsh.profile.bundles.push("@local/dsh-mineru");
      fs.writeFileSync(pkgFile, JSON.stringify(pkg));
      fs.appendFileSync(path.join(profileDir, "pnpm-lock.yaml"), "@local/dsh-mineru\n");
      return { status: 0, stdout: "", stderr: "" };
    };
    // 关闭 PPT Master 默认解释器预置，隔离本用例安装调用断言
    const res = seedDshPlugins({ home, work, seedRoot, writeFile: (f, c) => fs.writeFileSync(f, c), runPlugin, env: { SM75_PPT_MASTER_PYTHON: "off" } });

    assert.equal(calls.length, 1, "只应对 mineru 调用一次 runPlugin");
    assert.deepEqual(calls[0], { home, work, profileDir, tgzPath });
    assert.deepEqual(res.installed, ["@local/dsh-mineru"]);
    assert.deepEqual(res.skipped, ["@local/dsh-firecrawl", "@local/dsh-lo26", "@local/dsh-gsd", "dsh-plugin-ipsenav-browser", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first"]); // Q116：+dsh-gsd；Q164：+ipsenav；Q88/D5：+三插件（预置达标跳过）
    assert.equal(res.seeded, true);
    assert.deepEqual(res.backups, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// PANEL-UI-FIX：种子清单与 plugins-pkg/*.tgz 内 package.json 对齐。
// v13 播种断言失败：装 engines.dsh=^0.3.0-rc.4，seed=^0.2.3-alpha.4；
// 同族 peerDependencies @deepseek-ai/dsh-tools 也滞后（seed 0.2.2-rc.5 vs tgz 0.3.0-rc.4），
// standardProblem 在 engines 之后会继续比较 peer。期望值取自本轮实读：
// dsh-firecrawl-1.3.0.tgz 与 dsh-mineru-1.1.0.tgz 的 package/package.json。
const seedPluginsDir = path.join(here, "..", "..", "dsh-seed", "plugins");
const seedFirecrawl = JSON.parse(fs.readFileSync(path.join(seedPluginsDir, "dsh-firecrawl", "package.json"), "utf8"));
const seedMineru = JSON.parse(fs.readFileSync(path.join(seedPluginsDir, "dsh-mineru", "package.json"), "utf8"));
const TGZ_EXPECT = {
  firecrawl: { version: "1.3.0", enginesDsh: "^0.3.0-rc.4", peerTools: "0.3.0-rc.4" },
  mineru: { version: "1.1.0", enginesDsh: undefined, peerTools: "0.3.0-rc.4" },
};

test("种子清单与 tgz 对齐：firecrawl engines.dsh=^0.3.0-rc.4、两插件 peer=0.3.0-rc.4（mineru 无 engines 不新增）", () => {
  assert.equal(seedFirecrawl.version, TGZ_EXPECT.firecrawl.version, "firecrawl 版本对齐 tgz（1.3.0，tgz 文件名依赖）");
  assert.equal(seedFirecrawl.engines?.dsh, TGZ_EXPECT.firecrawl.enginesDsh, "firecrawl engines.dsh 对齐 tgz");
  assert.equal(
    seedFirecrawl.peerDependencies?.["@deepseek-ai/dsh-tools"],
    TGZ_EXPECT.firecrawl.peerTools,
    "firecrawl peer @deepseek-ai/dsh-tools 对齐 tgz",
  );
  assert.equal(seedMineru.version, TGZ_EXPECT.mineru.version, "mineru 版本对齐 tgz（1.1.0）");
  assert.equal(seedMineru.engines, undefined, "dsh-mineru 无 engines 字段（保持不动）");
  assert.equal(
    seedMineru.peerDependencies?.["@deepseek-ai/dsh-tools"],
    TGZ_EXPECT.mineru.peerTools,
    "mineru peer @deepseek-ai/dsh-tools 对齐 tgz",
  );
});

test("tgz 安装后标准 profile：三插件 standardProblem 均为 null（seedDshPlugins 全 skipped，不再抛断言失败）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-seed-align-"));
  try {
    const home = path.join(root, "home");
    const work = path.join(root, "work");
    const seedRoot = path.join(root, "seed");
    const profileDir = path.join(home, "profiles", "web");
    // 与 tgz 内 package.json 同形的「已安装」清单（v13 实装结果）。
    const installed = {
      "dsh-firecrawl": {
        name: "@local/dsh-firecrawl",
        version: "1.3.0",
        engines: { dsh: TGZ_EXPECT.firecrawl.enginesDsh },
        peerDependencies: {
          "@deepseek-ai/dsh-tools": TGZ_EXPECT.firecrawl.peerTools,
          "@deepseek-ai/schemastery": "~3.20.1",
        },
      },
      "dsh-mineru": {
        name: "@local/dsh-mineru",
        version: "1.1.0",
        peerDependencies: {
          "@deepseek-ai/dsh-tools": TGZ_EXPECT.mineru.peerTools,
          "@deepseek-ai/schemastery": "~3.20.1",
        },
      },
      "dsh-lo26": {
        name: "@local/dsh-lo26",
        version: "1.1.1", // 稳态＝tgz 1.1.1 已装
        engines: { dsh: "^0.3.0-rc.4" },
        peerDependencies: {
          "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
          "@deepseek-ai/schemastery": "~3.20.1",
          "@deepseek-ai/dsh-skill": "0.3.0-rc.4",
        },
      },
      "dsh-gsd": {
        name: "@local/dsh-gsd",
        version: "1.0.0", // Q116 稳态＝seed 源清单即已装清单
        engines: { node: ">=24", dsh: "^0.3.0-rc.4" },
        peerDependencies: {
          "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
          "@deepseek-ai/schemastery": "~3.20.1",
          "@deepseek-ai/dsh-skill": "0.3.0-rc.4",
        },
      },
      "ipsenav-browser": {
        name: "dsh-plugin-ipsenav-browser",
        version: "0.13.0", // Q164 稳态＝npm tgz 原包（engines.dsh ^0.3.0-rc.3，无 peer）
        engines: { node: ">=22", dsh: "^0.3.0-rc.3" },
      },
      // Q88/D5：三插件稳态（与各自 package.json 同形）
      "dsh-ppt-master": {
        name: "@local/dsh-ppt-master",
        version: "1.4.1-local.2",
        engines: { node: ">=22", dsh: "^0.3.0-rc.4" },
        peerDependencies: {
          "@deepseek-ai/dsh": ">=0.3.0-rc.4 <0.4.0-0",
          "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
          "@deepseek-ai/schemastery": "~3.20.1",
        },
      },
      "dsh-sm75-debug": {
        name: "@local/dsh-sm75-debug",
        version: "1.0.0",
        engines: { node: ">=22", dsh: "^0.3.0-rc.4" },
        peerDependencies: {
          "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
          "@deepseek-ai/dsh-skill": "0.3.0-rc.4",
        },
      },
      "dsh-zh-first": {
        name: "@local/dsh-zh-first",
        version: "1.0.0",
        engines: { node: ">=22", dsh: "^0.3.0-rc.4" },
        peerDependencies: {
          "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
          "@deepseek-ai/schemastery": "~3.20.1",
        },
      },
    };
    for (const dir of Object.keys(installed)) {
      const pkgPath = path.join(profileDir, "node_modules", ...installed[dir].name.split("/"));
      fs.mkdirSync(pkgPath, { recursive: true });
      fs.mkdirSync(path.join(seedRoot, "plugins", dir), { recursive: true });
      fs.copyFileSync(path.join(seedPluginsDir, dir, "package.json"), path.join(seedRoot, "plugins", dir, "package.json"));
      fs.writeFileSync(path.join(pkgPath, "package.json"), JSON.stringify(installed[dir]));
    }
    fs.writeFileSync(
      path.join(profileDir, "package.json"),
      JSON.stringify({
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
        dsh: { profile: { bundles: ["@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first", "dsh-plugin-ipsenav-browser", "@deepseek-ai/dsh-experimental-plugin-market-bundle"] } },
      }),
    );
    fs.writeFileSync(path.join(profileDir, "pnpm-lock.yaml"), "@local/dsh-firecrawl\n@local/dsh-mineru\n@local/dsh-lo26\n@local/dsh-gsd\n@local/dsh-ppt-master\n@local/dsh-sm75-debug\n@local/dsh-zh-first\ndsh-plugin-ipsenav-browser\n");
    // Q88/D5：稳态卷已有与模板逐字节相同的 /dsh/home/AGENTS.md → seedUserAssets 记 skipped 零写入
    fs.copyFileSync(
      path.join(seedPluginsDir, "dsh-zh-first", "AGENTS.template.md"),
      path.join(seedRoot, "plugins", "dsh-zh-first", "AGENTS.template.md"),
    );
    fs.copyFileSync(path.join(seedPluginsDir, "dsh-zh-first", "AGENTS.template.md"), path.join(home, "AGENTS.md"));
    // 稳态 profile 已含 plugin-market 条目（Q92 seed 不得再改）
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), "- id: plugin-market\n  config:\n    indexes: []\n");
    // Q95 一次性迁移标记已存在：默认项预置不再改写 profile（本用例只聚焦本地插件标准安装判定）
    fs.writeFileSync(path.join(profileDir, ".sm75-defaults-v1"), JSON.stringify({ version: 1 }) + "\n");

    let pluginCalls = 0;
    const res = seedDshPlugins({
      home,
      work,
      seedRoot,
      writeFile: (f, c) => fs.writeFileSync(f, c),
      env: { SM75_PPT_MASTER_PYTHON: "off" },
      runPlugin: () => {
        pluginCalls++;
        throw Error("标准安装已达标，不应再调用 dsh plugin add");
      },
    });
    assert.equal(pluginCalls, 0, "不得重新安装");
    assert.deepEqual(res.installed, []);
    assert.deepEqual(res.skipped, ["@local/dsh-firecrawl", "@local/dsh-mineru", "@local/dsh-lo26", "@local/dsh-gsd", "dsh-plugin-ipsenav-browser", "@local/dsh-ppt-master", "@local/dsh-sm75-debug", "@local/dsh-zh-first"]); // Q116：第四枚本地插件；Q164：第五枚 ipsenav；Q88/D5：+三插件（对齐 seed 清单）
    assert.equal(res.seeded, false);
    assert.equal(res.userAssets.agents, "skipped", "AGENTS.md 与模板相同 → skipped");
    assert.deepEqual(res.backups, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Q164/A45：ipsenav-browser 种子对齐——seed 清单版本＝tgz 文件名版本（seed 循环按 `${dir}-${version}.tgz` 取包），
// engines.dsh 满足镜像内 DSH 0.3.0-rc.4，且 plugins-pkg/SHA256SUMS 覆盖两枚 tgz。
const seedIpsenav = JSON.parse(fs.readFileSync(path.join(seedPluginsDir, "ipsenav-browser", "package.json"), "utf8"));
test("Q164 ipsenav-browser 种子：name/version/engines 与 tgz 命名和 SHA256SUMS 对齐", () => {
  assert.equal(seedIpsenav.name, "dsh-plugin-ipsenav-browser");
  assert.equal(seedIpsenav.version, "0.13.0", "版本＝tgz 文件名（plugins-pkg/ipsenav-browser-0.13.0.tgz）");
  assert.equal(seedIpsenav.engines?.dsh, "^0.3.0-rc.3");
  assert.equal(seedIpsenav.dependencies?.["ipsenav-browser-core"], "^0.24.0");
  const pkgDir = path.join(here, "..", "..", "dsh-seed", "plugins-pkg");
  assert.ok(fs.existsSync(path.join(pkgDir, "ipsenav-browser-0.13.0.tgz")), "plugins-pkg 应含插件 tgz");
  assert.ok(fs.existsSync(path.join(pkgDir, "ipsenav-browser-core-0.24.0.tgz")), "plugins-pkg 应含核心 tgz（离线兜底件）");
  const sums = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8");
  assert.ok(sums.includes("ipsenav-browser-0.13.0.tgz"), "SHA256SUMS 含插件行");
  assert.ok(sums.includes("ipsenav-browser-core-0.24.0.tgz"), "SHA256SUMS 含核心行");
});

// PPT Master 默认 Python 解释器预置（幂等/不覆盖用户行/可回退）。
test("PPT Master 默认解释器预置：resolve/首启写入+marker/二启幂等/用户行不覆盖/缺失跳过/删行不回落", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-seed-pptpy-"));
  try {
    const fakePy = path.join(root, "bin", "python3");
    fs.mkdirSync(path.dirname(fakePy), { recursive: true });
    fs.writeFileSync(fakePy, "#!/bin/sh\n");
    // resolve 规则：off 禁用；显式 env 存在才用；缺省路径存在才用
    assert.equal(resolvePptMasterPython({ SM75_PPT_MASTER_PYTHON: "off" }), "", "off 禁用");
    assert.equal(resolvePptMasterPython({ SM75_PPT_MASTER_PYTHON: "OFF" }), "", "off 大小写不敏感");
    assert.equal(resolvePptMasterPython({ SM75_PPT_MASTER_PYTHON: fakePy }), fakePy, "显式 env 路径存在");
    assert.equal(resolvePptMasterPython({ SM75_PPT_MASTER_PYTHON: path.join(root, "missing.py") }), "", "显式 env 不存在 → 空");
    assert.equal(resolvePptMasterPython({}, (p) => p === DEFAULT_PPT_MASTER_PYTHON), DEFAULT_PPT_MASTER_PYTHON, "默认路径存在才用");
    assert.equal(resolvePptMasterPython({}, () => false), "", "默认路径不存在 → 空");
    assert.equal(seedSrc.includes("seedPptMasterPython({ home, writeFile, env })"), true, "seedDshPlugins 已接线 seedPptMasterPython");
    assert.equal(seedSrc.includes("pptMaster, userAssets"), true, "seedDshPlugins 返回值含 pptMaster");

    const env = { SM75_PPT_MASTER_PYTHON: fakePy };
    // A) 首启：写 ppt-master 行＋marker；二启幂等（marker 在 → 跳过且零写入）
    const homeA = path.join(root, "homeA");
    const profileA = path.join(homeA, "profiles", "web");
    fs.mkdirSync(profileA, { recursive: true });
    const writeLog = [];
    const writeFile = (f, c) => { writeLog.push(f); fs.writeFileSync(f, c); };
    const res1 = seedPptMasterPython({ home: homeA, writeFile, env });
    assert.equal(res1.seeded, true);
    assert.equal(res1.python, fakePy);
    assert.equal(res1.markerWritten, true);
    const patchA = fs.readFileSync(path.join(profileA, "cordis.patch.yml"), "utf8");
    assert.ok(patchA.includes(pptMasterPatchBlock(fakePy)), "写入 ppt-master 行（yaml 引号转义）");
    assert.ok(patchA.includes("- id: ppt-master") && patchA.includes("python:"), "行 id/字段在册");
    const markerA = JSON.parse(fs.readFileSync(path.join(profileA, PPT_MASTER_PYTHON_MARKER), "utf8"));
    assert.equal(markerA.python, fakePy);
    writeLog.length = 0;
    const res2 = seedPptMasterPython({ home: homeA, writeFile, env });
    assert.equal(res2.seeded, false);
    assert.equal(res2.skipped, true);
    assert.equal(res2.reason, "marker");
    assert.deepEqual(writeLog, [], "二启幂等零写入");
    // B) 用户既有行（哪怕自定义值）不被覆盖，且不写 marker
    const homeB = path.join(root, "homeB");
    const profileB = path.join(homeB, "profiles", "web");
    fs.mkdirSync(profileB, { recursive: true });
    const userPatch = '- id: ppt-master\n  config:\n    python: "/custom/python3"\n';
    fs.writeFileSync(path.join(profileB, "cordis.patch.yml"), userPatch);
    const resB = seedPptMasterPython({ home: homeB, writeFile, env });
    assert.equal(resB.seeded, false);
    assert.equal(resB.reason, "existing-entry");
    assert.equal(fs.readFileSync(path.join(profileB, "cordis.patch.yml"), "utf8"), userPatch, "用户行逐字节不变");
    assert.equal(fs.existsSync(path.join(profileB, PPT_MASTER_PYTHON_MARKER)), false, "用户行存在时不写 marker");
    // C) 候选解释器缺失 → 跳过不写
    const homeC = path.join(root, "homeC");
    fs.mkdirSync(path.join(homeC, "profiles", "web"), { recursive: true });
    const resC = seedPptMasterPython({ home: homeC, writeFile, env: { SM75_PPT_MASTER_PYTHON: path.join(root, "missing.py") } });
    assert.equal(resC.seeded, false);
    assert.equal(resC.reason, "no-default-interpreter");
    assert.equal(fs.existsSync(path.join(homeC, "profiles", "web", "cordis.patch.yml")), false);
    // D) 可回退：首启写入后删除行（保留 marker）→ 不再自动回填
    const homeD = path.join(root, "homeD");
    const profileD = path.join(homeD, "profiles", "web");
    fs.mkdirSync(profileD, { recursive: true });
    assert.equal(seedPptMasterPython({ home: homeD, writeFile, env }).seeded, true);
    fs.writeFileSync(path.join(profileD, "cordis.patch.yml"), "[]");
    const resD = seedPptMasterPython({ home: homeD, writeFile, env });
    assert.equal(resD.seeded, false);
    assert.equal(resD.reason, "marker", "删行后 marker 防回填（用户可手动删 marker 重新启用）");
    assert.equal(fs.readFileSync(path.join(profileD, "cordis.patch.yml"), "utf8"), "[]");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// DSH-PLUGIN-FIX2-1（v52）：既有 ppt-master 行 python 为空/缺省时块内最小补全（生产同形 flow config 等）。
test("v52 既有 ppt-master 空 python 行最小补全：生产同形/块式/缺键/非空不覆盖/异常跳过 warning/CRLF 保真", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-seed-pptfill-"));
  try {
    const fakePy = path.join(root, "bin", "python3");
    fs.mkdirSync(path.dirname(fakePy), { recursive: true });
    fs.writeFileSync(fakePy, "#!/bin/sh\n");
    const q = JSON.stringify(fakePy);
    const env = { SM75_PPT_MASTER_PYTHON: fakePy };
    const mk = (name, text) => {
      const home = path.join(root, name);
      const profileDir = path.join(home, "profiles", "web");
      fs.mkdirSync(profileDir, { recursive: true });
      if (text !== undefined) fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), text);
      return { home, profileDir, patch: path.join(profileDir, "cordis.patch.yml"), marker: path.join(profileDir, PPT_MASTER_PYTHON_MARKER) };
    };
    const w = (f, c) => fs.writeFileSync(f, c);

    // 1) 生产同形：flow config + name + 其它条目/注释；只替换 python: "" 值，其余逐字节不变
    const prod = [
      "# user patch layer",
      "- id: other-before",
      "  config: { a: 1 }",
      "- id: ppt-master",
      '  name: "@local/dsh-ppt-master"',
      '  config: { python: "", skillDir: "", projectsRoot: workspace, presetPermission: danger-full-access }',
      "- id: other-after",
      "  config: {}",
      "",
    ].join("\n");
    const a = mk("prod", prod);
    const ra = seedPptMasterPython({ home: a.home, writeFile: w, env });
    assert.equal(ra.seeded, true);
    assert.equal(ra.reason, "filled-empty");
    assert.equal(ra.python, fakePy);
    assert.equal(ra.markerWritten, true);
    assert.equal(ra.warnings.length, 0);
    const prodExpected = prod.replace('python: ""', `python: ${q}`);
    assert.equal(fs.readFileSync(a.patch, "utf8"), prodExpected, "仅替换空 python 值，其余字节保持不变");
    assert.equal(JSON.parse(fs.readFileSync(a.marker, "utf8")).python, fakePy);
    const ra2 = seedPptMasterPython({ home: a.home, writeFile: w, env });
    assert.equal(ra2.seeded, false);
    assert.equal(ra2.reason, "marker");
    assert.equal(fs.readFileSync(a.patch, "utf8"), prodExpected, "二次调用幂等");

    // 2) 块式 config：python: "" / '' / 空值 / null → 仅值替换
    for (const [name, line, expectedLine] of [
      ["dq", '    python: ""', `    python: ${q}`],
      ["sq", "    python: ''", `    python: ${q}`],
      ["blank", "    python:", `    python: ${q}`],
      ["null", "    python: null", `    python: ${q}`],
      ["comment", '    python: "" # keep comment', `    python: ${q} # keep comment`],
    ]) {
      const text = `- id: ppt-master\n  name: "@local/dsh-ppt-master"\n  config:\n${line}\n    skillDir: ""\n`;
      const b = mk(`block-${name}`, text);
      const rb = seedPptMasterPython({ home: b.home, writeFile: w, env });
      assert.equal(rb.seeded, true, name + " 应补全");
      assert.equal(rb.reason, "filled-empty");
      assert.equal(fs.readFileSync(b.patch, "utf8"), text.replace(line, expectedLine), name + " 仅替换值");
    }

    // 3) 块式 config 缺 python 键 → 在 config: 下按子键缩进插入一行
    const noKey = '- id: ppt-master\n  name: "@local/dsh-ppt-master"\n  config:\n    skillDir: ""\n    projectsRoot: workspace\n';
    const c = mk("block-missing", noKey);
    const rc = seedPptMasterPython({ home: c.home, writeFile: w, env });
    assert.equal(rc.seeded, true);
    assert.equal(rc.reason, "filled-empty");
    assert.equal(
      fs.readFileSync(c.patch, "utf8"),
      noKey.replace("  config:\n", `  config:\n    python: ${q}\n`),
      "python 插到 config 下 4 空格缩进，其余字节不变",
    );

    // 4) flow config 缺 python 键 → 只插入键，其余字节不变
    const flowNoKey = '- id: ppt-master\n  config: { skillDir: "", projectsRoot: workspace }\n';
    const d = mk("flow-missing", flowNoKey);
    const rd = seedPptMasterPython({ home: d.home, writeFile: w, env });
    assert.equal(rd.seeded, true);
    assert.equal(rd.reason, "filled-empty");
    assert.equal(
      fs.readFileSync(d.patch, "utf8"),
      flowNoKey.replace("{ ", `{python: ${q}, `),
      "flow map 头部插入 python 键，其余字节不变",
    );

    // 5) 既有 python 非空（flow/块式）→ 不覆盖、不写 marker、文件不变
    for (const [name, text] of [
      ["flow-custom", '- id: ppt-master\n  config: { python: "/custom/python3", skillDir: "" }\n'],
      ["block-custom", '- id: ppt-master\n  config:\n    python: "/custom/python3"\n'],
    ]) {
      const e = mk(name, text);
      const re = seedPptMasterPython({ home: e.home, writeFile: w, env });
      assert.equal(re.seeded, false, name);
      assert.equal(re.reason, "existing-entry", name);
      assert.equal(fs.readFileSync(e.patch, "utf8"), text, name + " 逐字节保留");
      assert.equal(fs.existsSync(e.marker), false, name + " 不写 marker");
    }

    // 6) 异常形状：多条目/锚点/未闭合 flow/缺 config/锚点标量 → 跳过 warning、文件原样、不写 marker
    const abnormal = [
      ["dup", '- id: ppt-master\n  config: { python: "" }\n- id: ppt-master\n  config: { python: "" }\n'],
      ["anchor", '- id: ppt-master\n  config: { python: &py "", skillDir: "" }\n'],
      ["unclosed", '- id: ppt-master\n  config: { python: "",\n    skillDir: "" }\n'],
      ["noconfig", '- id: ppt-master\n  name: "@local/dsh-ppt-master"\n'],
      ["anchor-scalar", '- id: ppt-master\n  config:\n    python: &py ""\n'],
    ];
    for (const [name, text] of abnormal) {
      const f = mk(`bad-${name}`, text);
      const rf = seedPptMasterPython({ home: f.home, writeFile: w, env });
      assert.equal(rf.seeded, false, name);
      assert.equal(rf.skipped, true, name);
      assert.equal(rf.reason, "unsupported-shape", name);
      assert.ok(rf.warnings.length >= 1 && rf.warnings.some((x) => x.includes("形状异常")), name + " warning");
      assert.equal(fs.readFileSync(f.patch, "utf8"), text, name + " 文件保持原样");
      assert.equal(fs.existsSync(f.marker), false, name + " 不写 marker");
    }

    // 7) off 禁用：既有空行不动、不写 marker
    const g = mk("off-empty", '- id: ppt-master\n  config: { python: "" }\n');
    const rg = seedPptMasterPython({ home: g.home, writeFile: w, env: { SM75_PPT_MASTER_PYTHON: "off" } });
    assert.equal(rg.seeded, false);
    assert.equal(rg.reason, "no-default-interpreter");
    assert.equal(fs.readFileSync(g.patch, "utf8"), '- id: ppt-master\n  config: { python: "" }\n');
    assert.equal(fs.existsSync(g.marker), false);

    // 8) CRLF 换行保真：只改值，其它行 \r\n 原样
    const crlf = '- id: ppt-master\r\n  name: "@local/dsh-ppt-master"\r\n  config: { python: "", skillDir: "" }\r\n- id: x\r\n  config: {}\r\n';
    const h = mk("crlf", crlf);
    const rh = seedPptMasterPython({ home: h.home, writeFile: w, env });
    assert.equal(rh.seeded, true);
    assert.equal(fs.readFileSync(h.patch, "utf8"), crlf.replace('python: ""', `python: ${q}`), "CRLF 保真");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
