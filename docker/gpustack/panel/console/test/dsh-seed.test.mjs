// PANEL-DSHSEED: pnpm 在 /opt/harness/node_modules/.bin 不在默认 PATH，
// dsh plugin add 与 pnpm install 的 spawn env 必须前置该目录（withPnpmPath）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seedDshPlugins, withPnpmPath } from "../dsh-seed.mjs";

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
    const versions = { "dsh-lo26": "1.1.0", "dsh-ppt-master": "1.4.1-local.2" };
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
          "@local/dsh-lo26": "file:pkg/dsh-lo26-1.1.0.tgz",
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
    const res = seedDshPlugins({ home, work, seedRoot, writeFile: (f, c) => fs.writeFileSync(f, c), runPlugin });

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
        version: "1.1.0", // Q94 稳态＝tgz 1.1.0 已装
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
          "@local/dsh-lo26": "file:pkg/dsh-lo26-1.1.0.tgz",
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
