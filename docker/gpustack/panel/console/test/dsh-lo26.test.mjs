// Q91-D2＋Q94：@local/dsh-lo26@1.1.1 插件包契约、seed/tgz/SHA 四方一致、fake ctx 与 fake spawn 正负控（含 UNO 执行器与 tmpdir 回退）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const seedDir = path.join(panelDir, "dsh-seed");
const pluginsDir = path.join(seedDir, "plugins");
const pkgDir = path.join(seedDir, "plugins-pkg");
const pluginDir = path.join(pluginsDir, "dsh-lo26");
const seedSrc = fs.readFileSync(path.join(here, "..", "dsh-seed.mjs"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
const indexSrc = fs.readFileSync(path.join(pluginDir, "index.js"), "utf8");
const pluginMod = await import(pathToFileURL(path.join(pluginDir, "index.js")).href);
const formatsMod = await import(pathToFileURL(path.join(pluginDir, "lib", "formats.js")).href);
const probeMod = await import(pathToFileURL(path.join(pluginDir, "lib", "probe.js")).href);
const runnerMod = await import(pathToFileURL(path.join(pluginDir, "lib", "runner.js")).href);
const compatMod = await import(pathToFileURL(path.join(pluginDir, "lib", "compat.js")).href);
const unoMod = await import(pathToFileURL(path.join(pluginDir, "lib", "uno.js")).href);
const tmpdirMod = await import(pathToFileURL(path.join(pluginDir, "lib", "tmpdir.js")).href);

const OLD_SUMS_LINES = [
  "3036782b069b1c9de80a6954b569710e127cff5496fb7f1885eb9b60f1197a4d  dsh-firecrawl-1.3.0.tgz",
  "42a94664fbbc67ec2c7a561393f80d403fe746553f98ddd635bbd46d6e990c13  dsh-mineru-1.1.0.tgz",
  "a3a05aab92e82b2c9b0be9eb6c04397782868a27d4b5b37aaa8162e3f79813ed  dsh-mineru-1.0.0.tgz",
  "c1a3a1cc2bfe9c43609d6236836383005c0e1676283599ee55e8cd15c5d842a4  dsh-firecrawl-1.2.0.tgz",
];

function listFiles(dir) {
  const out = [];
  const walk = (d, prefix) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(d, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(dir, "");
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
    const size = parseInt(hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
    const type = hdr[156];
    const dataStart = off + 512;
    if (type === 0 || type === 48) entries.set(name, Buffer.from(buf.subarray(dataStart, dataStart + size)));
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function makeFakeChild(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, timeoutMs = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
    await sleep(5);
  }
}

function makeFakeCtx({ withTools = true, withSkills = true, skillsThrows = false, registerThrows = false } = {}) {
  const captured = { tools: [], providers: [], logs: [] };
  const logger = {
    info: (msg) => captured.logs.push(["info", String(msg)]),
    warn: (msg) => captured.logs.push(["warn", String(msg)]),
    debug: (msg) => captured.logs.push(["debug", String(msg)]),
  };
  const ctx = {
    logger: () => logger,
    get(name) {
      if (name === "skills") return withSkills ? ctx.skills : undefined;
      if (name === "workingDirectory") return undefined;
      return undefined;
    },
  };
  if (withTools) {
    ctx.tools = {
      register(def) {
        if (registerThrows) throw new Error("tools 注册被拒绝");
        captured.tools.push(def);
      },
    };
  }
  if (withSkills) {
    ctx.skills = {
      registerProvider(create) {
        if (skillsThrows) throw new Error("skills 注册被拒绝");
        const control = { signal: new AbortController().signal, invalidate() {} };
        const provider = create(control);
        captured.providers.push(provider);
        return () => {};
      },
    };
  }
  return { ctx, captured };
}

function toolByName(captured, name) {
  return captured.tools.find((def) => def.name === name);
}

// ---------------------------------------------------------------- 静态契约

test("package.json 契约：@local/dsh-lo26@1.1.1、零 dependencies、peer 精确 optional、无 client", () => {
  assert.equal(manifest.name, "@local/dsh-lo26");
  assert.equal(manifest.version, "1.1.1");
  assert.equal(manifest.private, true);
  assert.equal(manifest.type, "module");
  assert.equal(manifest.exports["."], "./index.js");
  assert.equal(manifest.exports["./package.json"], "./package.json");
  assert.equal(manifest.exports["./locale/*.json"], "./locale/*.json");
  assert.equal(manifest.exports["./icon"], "./icon.svg");
  assert.deepEqual(manifest.engines, { node: ">=22", dsh: "^0.3.0-rc.4" });
  assert.deepEqual(manifest.peerDependencies, {
    "@deepseek-ai/dsh-tools": "0.3.0-rc.4",
    "@deepseek-ai/schemastery": "~3.20.1",
    "@deepseek-ai/dsh-skill": "0.3.0-rc.4",
  });
  for (const name of Object.keys(manifest.peerDependencies)) {
    assert.equal(manifest.peerDependenciesMeta?.[name]?.optional, true, `${name} peer 应 optional`);
  }
  assert.equal(manifest.dependencies, undefined, "dependencies 必须为空");
  assert.equal(manifest.dsh?.client, undefined, "无 dsh.client");
  assert.equal(manifest.dsh?.manifestVersion, 1);
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  for (const item of ["index.js", "lib/", "cordis.patch.yml", "skills/", "locale/*.json", "docs", "icon.svg", "README.md", "NOTICE", "LICENSE"]) {
    assert.ok(manifest.files.includes(item), `files 应含 ${item}`);
  }
  assert.equal(fs.existsSync(path.join(pluginDir, "client.js")), false, "不得有 client.js");
  for (const rel of [
    "package.json", "cordis.patch.yml", "index.js", "lib/compat.js", "lib/probe.js", "lib/runner.js", "lib/formats.js", "lib/uno.js", "lib/tmpdir.js", "lib/uno/doc_info.py",
    "skills/lo26-full/SKILL.md", "locale/zh.json", "locale/en.json", "docs/DETAIL.md", "icon.svg", "README.md", "NOTICE", "LICENSE",
  ]) {
    assert.ok(fs.existsSync(path.join(pluginDir, rel)), `缺件：${rel}`);
  }
});

test("cordis.patch.yml 仅插入 lo26 一行，不覆写 shipped row，不写死路径", () => {
  const yml = fs.readFileSync(path.join(pluginDir, "cordis.patch.yml"), "utf8");
  assert.ok(yml.includes("- insert:"));
  assert.ok(yml.includes("id: lo26"));
  assert.ok(yml.includes("name: '@local/dsh-lo26'"));
  assert.ok(yml.includes("config: {}"));
  assert.equal((yml.match(/^\s*-?\s*insert:/gm) || []).length, 1, "仅一个 insert 块");
  assert.equal(/^- id:/m.test(yml), false, "不得覆写 shipped row");
  assert.equal(yml.includes("sofficePath"), false, "patch 不写死路径字段");
});

test("源码卫生：无 CRLF、无凭据/内网 IP/本机盘符，kit 路径仅 probe.js 作存在性报告", () => {
  const files = listFiles(pluginDir);
  const allText = [];
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(pluginDir, rel));
    const text = buf.toString("utf8");
    assert.equal(text.includes("\r\n"), false, `CRLF：${rel}`);
    allText.push(text);
    if (rel.endsWith(".js")) {
      if (rel !== "lib/probe.js") {
        assert.equal(text.includes("libreoffice-kit"), false, `${rel} 不得含 kit 路径`);
        assert.equal(text.includes("libreoffice-kit-linux"), false, `${rel} 不得含 kit 路径`);
      }
    }
  }
  const joined = allText.join("\n");
  assert.equal(/sk-[A-Za-z0-9]{8,}/.test(joined), false, "不得有 sk- 凭据样式");
  assert.equal(/token\s*=/.test(joined), false, "不得有 token= 样式");
  assert.equal(/\b172\.17\.\d+\.\d+\b/.test(joined), false, "不得写死内网地址");
  assert.equal(/\b(?:10|192\.168)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(joined), false, "不得写死内网地址");
  assert.equal(/[A-Za-z]:\\/.test(joined), false, "不得写死本机盘符路径");
  const probeSrc = fs.readFileSync(path.join(pluginDir, "lib", "probe.js"), "utf8");
  assert.ok(probeSrc.includes("KIT_DSOFFICE_PATH"), "kit 路径常量仅在 probe.js");
  assert.ok(probeSrc.includes("command: sofficePath"), "probe 只调用 sofficePath");
  assert.equal(probeSrc.includes("command: kitPath"), false, "kit 路径不得作为调用目标");
  assert.equal((probeSrc.match(/libreoffice-kit-linux-x64-glibc/g) || []).length, 1, "kit 路径常量仅一处");
});

test("四方一致：LOCAL_PLUGINS ↔ seed 目录 ↔ tgz ↔ SHA256SUMS（旧行保留、全量校验、tgz 与源文件一致）", () => {
  assert.match(seedSrc, /\{\s*name:\s*'@local\/dsh-lo26',\s*dir:\s*'dsh-lo26'\s*\}/, "dsh-seed.mjs 应含 lo26 条目");
  const sumsText = fs.readFileSync(path.join(pkgDir, "SHA256SUMS"), "utf8");
  const lines = sumsText.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 14, "SHA256SUMS 应 14 行（旧 13 行逐字节保留＋追加 dsh-lo26-1.1.1 行）");
  assert.deepEqual(lines.slice(0, 4), OLD_SUMS_LINES, "旧 4 行逐字节保留");
  assert.equal(lines[4], "1d6ee237ead34bfa3cd5d6abc4f93751f4c533e4741e1c9f0a051725865d9c8a  dsh-lo26-1.0.0.tgz", "旧 1.0.0 行保留");
  const tgzName = `dsh-lo26-${manifest.version}.tgz`;
  assert.equal(tgzName, "dsh-lo26-1.1.1.tgz");
  const tgzPath = path.join(pkgDir, tgzName);
  assert.ok(fs.existsSync(tgzPath), `缺 tgz：${tgzName}`);
  const tgzSha = crypto.createHash("sha256").update(fs.readFileSync(tgzPath)).digest("hex");
  assert.equal(lines[5], "1829e3a1f6bf571129f151d6921b6dd8ecb11d31327733e508c6fd0d3d08c176  dsh-lo26-1.0.1.tgz", "旧 1.0.1 行保留");
  assert.equal(lines[6], "031bbcc0ab1c4da05d1bc0277901956b24248b2e86f2dea00629f1f1ec650ada  dsh-lo26-1.1.0.tgz", "旧 1.1.0 行保留");
  assert.equal(lines[lines.length - 1], `${tgzSha}  ${tgzName}`, "新 1.1.1 行追加在末尾且 sha 一致");
  const sums = new Map(lines.map((line) => {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `SHA256SUMS 行格式：${line}`);
    return [m[2], m[1]];
  }));
  for (const [file, expect] of sums) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(pkgDir, file))).digest("hex");
    assert.equal(actual, expect, `${file} sha 对拍`);
  }
  const entries = readTarGz(tgzPath);
  const sourceFiles = listFiles(pluginDir);
  assert.deepEqual(
    [...entries.keys()].map((k) => k.replace(/^package\//, "")).sort(),
    sourceFiles,
    "tgz 内文件集合应与源目录一致",
  );
  for (const rel of sourceFiles) {
    assert.deepEqual(
      entries.get(`package/${rel}`),
      fs.readFileSync(path.join(pluginDir, rel)),
      `tgz 内 package/${rel} 与源文件字节一致`,
    );
  }
  assert.equal(entries.has("package/client.js"), false, "tgz 不得含 client.js");
});

test("SKILL.md frontmatter：name=lo26-full、description≤500、关键节齐全；provider rank 600 且 get/list 正常", async () => {
  const raw = fs.readFileSync(path.join(pluginDir, "skills", "lo26-full", "SKILL.md"), "utf8");
  const { data, body } = pluginMod.parseSkillFrontmatter(raw);
  assert.equal(data.name, "lo26-full");
  assert.ok(typeof data.description === "string" && data.description.length > 0, "description 非空");
  assert.ok(data.description.length <= 500, `description 过长：${data.description.length}`);
  for (const key of ["何时使用", "lo26_probe", "lo26_export", "pdfOptions", "SelectPdfVersion", "限制", "排障", "内置 office", "lo26_uno", "lo26_doc_info", "UNO 安全警示", "LO26_UNO_ENDPOINT", "容器内代码执行", "insertNewByIndex"]) {
    assert.ok(raw.includes(key), `SKILL.md 应含「${key}」`);
  }
  assert.ok(raw.includes("`inputPath`/`outputPath` 须位于会话工作区内（可用相对路径，或会话工作区内绝对路径；越界会被拒绝）"), "SKILL.md 应说明会话工作区边界");
  assert.equal(raw.includes("/workspace/"), false, "示例不应写死 /workspace 绝对路径");
  assert.ok(raw.includes('{"inputPath": "报告.docx", "outputPath": "报告.html"}'), "示例使用相对路径");
  assert.ok(body.length > 200);

  const provider = pluginMod.createSkillProvider();
  assert.equal(provider.name, "dsh-lo26");
  const listed = await provider.list();
  assert.equal(listed.length, 1);
  const candidate = listed[0];
  assert.equal(candidate.name, "lo26-full");
  assert.equal(candidate.rank, 600);
  assert.equal(candidate.source, "bundled");
  assert.equal(candidate.provider, "dsh-lo26");
  assert.equal(candidate.invocation.modelInvocable, true);
  assert.equal(candidate.invocation.userInvocable, true);
  assert.equal(candidate.resourceBase.kind, "directory");
  assert.equal(candidate.resourceBase.path, path.join(pluginDir, "skills", "lo26-full"));
  assert.ok(fs.existsSync(candidate.resourceBase.path));
  assert.ok(candidate.path.endsWith(path.join("skills", "lo26-full", "SKILL.md")));
  assert.ok(fs.existsSync(candidate.locator));
  assert.ok(candidate.description.length <= 500);

  const definition = await provider.get(candidate);
  assert.ok(definition.content.includes("lo26_probe") && definition.content.includes("lo26_export"));
  assert.ok(definition.content.includes("何时使用"));
  assert.equal(definition.description, candidate.description);
  assert.equal(definition.rank, undefined, "get 结果不再携带 rank");
  assert.equal(await provider.get({ name: "other-skill" }), undefined);

  const missing = pluginMod.createSkillProvider({ skillDir: path.join(os.tmpdir(), "dsh-lo26-missing-skill-dir") });
  assert.deepEqual(await missing.list(), [], "SKILL.md 缺失时 list 返回 []");
  await assert.rejects(() => missing.get({ name: "lo26-full" }), /读取 skill 文件失败/);
});

test("Config 契约：字段 volatile 静态标记、默认值、Config({}) 读改写、skillRank 非 volatile", () => {
  assert.ok(indexSrc.includes("export const Config = z.object({"));
  assert.match(indexSrc, /sofficePath: z\.string\(\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /timeoutMs: z\.number\(\)\.min\(1000\)\.max\(600000\)\.default\(120000\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /maxConcurrency: z\.number\(\)\.min\(1\)\.max\(4\)\.default\(1\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /profileRoot: z\.string\(\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /maxInputBytes: z\.number\(\)\.default\(209715200\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /maxOutputBytes: z\.number\(\)\.default\(524288000\)[^\n]*\.volatile\(\)/);
  // Q94 新增 UNO 配置字段（全部 volatile）
  assert.match(indexSrc, /pythonPath: z\.string\(\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /unoEnabled: z\.boolean\(\)\.default\(true\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /unoTimeoutMs: z\.number\(\)\.min\(1000\)\.max\(600000\)\.default\(60000\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /unoMaxOutputBytes: z\.number\(\)\.default\(1048576\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /unoMaxScriptBytes: z\.number\(\)\.default\(65536\)[^\n]*\.volatile\(\)/);
  assert.match(indexSrc, /unoEndpointMode: z\.string\(\)[^\n]*\.volatile\(\)/);
  const skillLine = indexSrc.split("\n").find((line) => /skillRank:\s*z\.number\(\)/.test(line));
  assert.ok(skillLine && skillLine.includes("z.number().default(600)"), "skillRank 默认 600");
  assert.equal(skillLine.includes(".volatile()"), false, "skillRank 非 volatile");
  assert.equal(pluginMod.name, "lo26");
  assert.deepEqual([...pluginMod.inject], ["tools"]);

  const cfg = pluginMod.Config({});
  assert.equal(typeof cfg.sofficePath.get, "function", "sofficePath 为 volatile");
  assert.equal(cfg.sofficePath.get(), "");
  assert.equal(cfg.timeoutMs.get(), 120000);
  assert.equal(cfg.maxConcurrency.get(), 1);
  assert.equal(cfg.profileRoot.get(), "");
  assert.equal(cfg.maxInputBytes.get(), 209715200);
  assert.equal(cfg.maxOutputBytes.get(), 524288000);
  assert.equal(cfg.skillRank, 600, "skillRank 为普通值");
  // Q94 UNO 字段默认值（pythonPath 经 env 回退，其余直接断言）
  assert.equal(cfg.unoEnabled.get(), true);
  assert.equal(cfg.unoTimeoutMs.get(), 60000);
  assert.equal(cfg.unoMaxOutputBytes.get(), 1048576);
  assert.equal(cfg.unoMaxScriptBytes.get(), 65536);
  assert.equal(cfg.unoEndpointMode.get(), "socket");
  assert.equal(cfg.pythonPath.get(), "");
  cfg.timeoutMs.set(5000);
  assert.equal(cfg.timeoutMs.get(), 5000, "volatile 可改写");
  assert.throws(() => pluginMod.Config({ maxConcurrency: 9 }), /不得大于|RangeError|max/i);
});

// ---------------------------------------------------------------- fake ctx

test("fake ctx：注册 lo26_probe/lo26_export（中文描述与参数）+ skill provider(rank 600)；caps 日志", async () => {
  const { ctx, captured } = makeFakeCtx();
  pluginMod.apply(ctx, {});
  assert.ok(captured.logs.some(([, msg]) => msg.includes('lo26 caps: {"tools":true,"skills":true}')), "记录 caps 一行");
  assert.deepEqual(captured.tools.map((d) => d.name).sort(), ["lo26_doc_info", "lo26_export", "lo26_probe", "lo26_uno"], "四个工具（Q94 增 UNO 两工具），无 lo26_macro"); // 预期由 2→4：Q94 新增 lo26_uno/lo26_doc_info
  const probeTool = toolByName(captured, "lo26_probe");
  const exportTool = toolByName(captured, "lo26_export");
  for (const def of [probeTool, exportTool]) {
    assert.match(def.description, /[\u4e00-\u9fff]/, "工具描述应为中文");
    assert.equal(def.output.schema.type, "string");
    assert.deepEqual(def.output.render({}, "hi"), [{ type: "text", text: "hi" }]);
  }
  assert.equal(probeTool.parameters.refresh.type, "boolean");
  assert.equal(probeTool.parameters.refresh.required, undefined);
  const unoTool = toolByName(captured, "lo26_uno");
  const docTool = toolByName(captured, "lo26_doc_info");
  assert.match(unoTool.description, /容器内代码执行/, "lo26_uno 描述须警示代码执行面");
  assert.equal(unoTool.parameters.script.type, "string");
  assert.equal(unoTool.parameters.scriptPath.type, "string");
  assert.equal(unoTool.parameters.args.type, "object");
  assert.equal(unoTool.parameters.timeoutMs.type, "number");
  assert.equal(docTool.parameters.inputPath.required, true);
  assert.equal(docTool.parameters.includeText.type, "boolean");
  assert.equal(docTool.parameters.maxTextChars.type, "number");
  assert.match(docTool.description, /只读/);
  assert.equal(exportTool.parameters.inputPath.required, true);
  assert.equal(exportTool.parameters.outputPath.required, true);
  assert.equal(exportTool.parameters.inputPath.type, "string");
  assert.equal(exportTool.parameters.outputPath.type, "string");
  assert.equal(exportTool.parameters.format.type, "string");
  assert.equal(exportTool.parameters.pdfOptions.type, "object");
  assert.equal(exportTool.parameters.timeoutMs.type, "number");
  assert.match(exportTool.parameters.inputPath.description, /[\u4e00-\u9fff]/);

  assert.equal(captured.providers.length, 1, "应注册 1 个 skill provider");
  const provider = captured.providers[0];
  const listed = await provider.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "lo26-full");
  assert.equal(listed[0].rank, 600);
  assert.ok(listed[0].description.length <= 500);
});

test("skillRank 配置覆盖（777）与 missing 警告日志；resolveSettings 读取 Volatile 包装", async () => {
  const { ctx, captured } = makeFakeCtx();
  pluginMod.apply(ctx, { skillRank: 777, sofficePath: "/nonexistent/lo26/soffice" });
  assert.equal(captured.providers.length, 1);
  assert.equal((await captured.providers[0].list())[0].rank, 777, "rank 随配置 skillRank");
  assert.ok(captured.logs.some(([level, msg]) => level === "warn" && msg.startsWith("lo26 probe: missing /nonexistent/lo26/soffice")));

  const cfg = pluginMod.Config({ sofficePath: "/x/soffice", timeoutMs: 60000 });
  const resolved = pluginMod.resolveSettings(cfg);
  assert.equal(resolved.sofficePath, "/x/soffice");
  assert.equal(resolved.timeoutMs, 60000);
  assert.equal(resolved.maxConcurrency, 1);
  assert.equal(resolved.profileRoot, tmpdirMod.defaultProfileRoot(), "默认 profileRoot = <tmp>/dsh-lo26-<uid>");
  assert.match(resolved.profileRoot, /dsh-lo26-(?:\d+|user)$/);
  const bare = pluginMod.resolveSettings(undefined);
  assert.equal(bare.sofficePath, probeMod.resolveSofficePath("", process.env));
  assert.equal(bare.timeoutMs, 120000);
  assert.equal(bare.maxInputBytes, 209715200);
  assert.equal(bare.maxOutputBytes, 524288000);
  assert.equal(bare.skillRank, 600);
});

test("负控：skills 缺失 / registerProvider 抛错 / tools.register 抛错 / tools 缺失 → apply 均不抛", async () => {
  const a = makeFakeCtx({ withSkills: false });
  assert.doesNotThrow(() => pluginMod.apply(a.ctx, {}));
  assert.equal(a.captured.tools.length, 4, "缺 skills 仅跳过 provider");
  assert.equal(a.captured.providers.length, 0);
  assert.ok(a.captured.logs.some(([, msg]) => msg.includes("skills 服务不可用")));

  const b = makeFakeCtx({ skillsThrows: true });
  assert.doesNotThrow(() => pluginMod.apply(b.ctx, {}));
  assert.equal(b.captured.tools.length, 4, "provider 抛错不影响工具");

  const c = makeFakeCtx({ registerThrows: true });
  assert.doesNotThrow(() => pluginMod.apply(c.ctx, {}));
  assert.equal(c.captured.tools.length, 0);
  assert.equal(c.captured.providers.length, 1, "工具注册失败仍注册 skill provider");

  const d = makeFakeCtx({ withTools: false });
  assert.doesNotThrow(() => pluginMod.apply(d.ctx, {}));
  assert.equal(d.captured.providers.length, 0, "缺 tools 直接 return");
  assert.ok(d.captured.logs.some(([, msg]) => msg.includes("tools 服务不可用")));
});

// ---------------------------------------------------------------- 工具负控

test("lo26_probe 缺失二进制负控：available=false 中文 reason 含路径，不 spawn", async () => {
  const { ctx, captured } = makeFakeCtx();
  pluginMod.apply(ctx, { sofficePath: "/nonexistent/lo26-soffice" });
  const probeTool = toolByName(captured, "lo26_probe");
  const text = await probeTool.execute({}, {});
  const result = JSON.parse(text);
  assert.equal(result.available, false);
  assert.match(result.reason, /未找到 LibreOffice 26 可执行文件/);
  assert.ok(result.reason.includes("/nonexistent/lo26-soffice"));
  assert.equal(result.kit.dsofficePath, probeMod.KIT_DSOFFICE_PATH);
  assert.equal(typeof result.kit.present, "boolean");
  const refreshed = JSON.parse(await probeTool.execute({ refresh: true }, {}));
  assert.equal(refreshed.available, false);
});

test("lo26_export 参数负控：非法格式/pdfOptions/越界/覆盖/超限 → 中文错误且不进入转换", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-neg-"));
  try {
    const workspace = path.join(root, "workspace");
    const outside = path.join(root, "outside.docx");
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, "in.docx"), "abc");
    fs.writeFileSync(path.join(workspace, "big.docx"), "x".repeat(64));
    fs.writeFileSync(path.join(workspace, "exists.html"), "old");
    fs.writeFileSync(outside, "outside");

    const { ctx, captured } = makeFakeCtx();
    pluginMod.apply(ctx, { sofficePath: "/nonexistent/lo26-soffice", maxInputBytes: 10, profileRoot: path.join(root, "profiles") });
    const exportTool = toolByName(captured, "lo26_export");
    const run = (args) => exportTool.execute(args, { cwd: workspace });

    assert.match(await run({ inputPath: "in.docx", outputPath: "out.foo" }), /不支持的输出格式/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.html", format: "pdf" }), /不一致/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.pdf", pdfOptions: { UnknownKey: true } }), /不支持的 pdfOptions 键/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.pdf", pdfOptions: { SelectPdfVersion: 9 } }), /SelectPdfVersion/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.pdf", pdfOptions: { UseTaggedPDF: "yes" } }), /布尔/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.html", pdfOptions: { UseTaggedPDF: true } }), /仅适用于 format=pdf/);
    assert.match(await run({ inputPath: "missing.docx", outputPath: "out.html" }), /输入文件不存在/);
    assert.match(await run({ inputPath: ".", outputPath: "out.html" }), /不是普通文件/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "in.docx" }), /不得与输入路径相同/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "exists.html" }), /已存在/);
    assert.match(await run({ inputPath: "big.docx", outputPath: "out.html" }), /超过上限/);
    assert.match(await run({ inputPath: "../outside.docx", outputPath: "out.html" }), /越界/);
    assert.match(await run({ inputPath: outside, outputPath: "out.html" }), /越界/);
    assert.match(await run({ inputPath: "in.docx", outputPath: "out.html" }), /不可用|未找到 LibreOffice 26 可执行文件/);
    assert.match(await run({}), /不能为空/);
    const noWs = await exportTool.execute({ inputPath: "../escape.docx", outputPath: path.join(root, "o.html") }, {});
    assert.match(noWs, /不得包含 \.\.|越界/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 模块级正负控

test("formats.resolveExportSpec：pdfOptions 白名单拼装（writer/calc/impress）与纯 pdf/多格式", () => {
  const writer = formatsMod.resolveExportSpec({
    inputPath: "report.docx",
    outputPath: "report.pdf",
    pdfOptions: { SelectPdfVersion: 2, UseTaggedPDF: true },
  });
  assert.equal(writer.ok, true);
  assert.equal(
    writer.spec,
    'pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"2"},"UseTaggedPDF":{"type":"boolean","value":"true"}}',
  );
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.xlsx", outputPath: "a.pdf", pdfOptions: { ExportBookmarks: false } }).spec,
    'pdf:calc_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"false"}}');
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.pptx", outputPath: "a.pdf", pdfOptions: { SelectPdfVersion: 1 } }).spec,
    'pdf:impress_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"1"}}');
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.docx", outputPath: "a.pdf" }).spec, "pdf");
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.docx", outputPath: "a.html" }).format, "html");
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.docx", outputPath: "a.HTML", format: "html" }).spec, "html");
  assert.equal(formatsMod.resolveExportSpec({ inputPath: "a.docx", outputPath: "a.pdf", pdfOptions: {} }).spec, "pdf");
  assert.equal(formatsMod.resolveExportSpec({ outputPath: "a.pdf", pdfOptions: { SelectPdfVersion: 0 } }).ok, false);
  assert.equal(formatsMod.resolveExportSpec({ outputPath: "a.html", pdfOptions: { UseTaggedPDF: true } }).ok, false);
  assert.equal(formatsMod.resolveExportSpec({ outputPath: "a.pdf", pdfOptions: { ReduceImageResolution: 1 } }).ok, false);
  assert.equal(formatsMod.resolveExportSpec({ outputPath: "" }).ok, false);
  assert.equal(formatsMod.resolveExportSpec({ outputPath: "noext" }).ok, false);
});

test("probe：路径优先级、缺失不 spawn、成功解析版本、失败缓存 30s 与 refresh 强制重探", async () => {
  assert.equal(probeMod.resolveSofficePath(" /cfg/soffice ", { SM75_LO26_SOFFICE: "/env/soffice" }), "/cfg/soffice");
  assert.equal(probeMod.resolveSofficePath("", { SM75_LO26_SOFFICE: " /env/soffice " }), "/env/soffice");
  assert.equal(probeMod.resolveSofficePath("", {}), "/opt/libreoffice26.8/program/soffice");

  // 缺失二进制：不 spawn
  let missingSpawns = 0;
  const missing = probeMod.createProbe({
    getConfiguredPath: () => "/nope/soffice",
    accessSyncImpl: () => { throw new Error("ENOENT"); },
    spawnImpl: () => { missingSpawns += 1; throw new Error("不应 spawn"); },
    existsSyncImpl: () => false,
  });
  const missResult = await missing.probe();
  assert.equal(missResult.available, false);
  assert.equal(missResult.python.available, false, "缺失 python 路径也要报告 python 子结构（access 失败即降级，无 spawn）");
  assert.match(missResult.reason, /未找到 LibreOffice 26 可执行文件：\/nope\/soffice/);
  assert.equal(missingSpawns, 0, "缺失二进制不得 spawn");

  // 成功解析版本
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-probe-"));
  try {
    const seen = [];
    const okProbe = probeMod.createProbe({
      getConfiguredPath: () => "/opt/libreoffice26.8/program/soffice",
      getProfileRoot: () => root,
      accessSyncImpl: () => {},
      existsSyncImpl: () => true,
      spawnImpl: (command, args, options) => {
        seen.push({ command, args, options });
        const child = makeFakeChild(9100);
        setImmediate(() => {
          if (command.endsWith("/soffice")) child.stdout.emit("data", "LibreOffice 26.8.4.1 abcdef0123\n");
          else if (args[0] === "--version") child.stdout.emit("data", "Python 3.13.18\n");
          child.emit("close", 0, null);
        });
        return child;
      },
    });
    const good = await okProbe.probe();
    assert.equal(good.available, true);
    assert.equal(good.version, "LibreOffice 26.8.4.1 abcdef0123");
    assert.equal(good.versionNumber, "26.8.4.1");
    assert.equal(good.sofficePath, "/opt/libreoffice26.8/program/soffice");
    assert.deepEqual(good.features.formats, [...formatsMod.FORMATS]);
    assert.equal(good.features.pdfFilterOptions, true);
    assert.equal(good.features.macroTool, false);
    assert.equal(good.kit.present, true);
    // Q94：probe 增 python 子探测（--version＋import 两 spawn）；旧断言改为过滤 soffice 命令（理由：spawn 计数包含新增 python 探测）
    assert.equal(good.features.uno, true, "python available+importOk → features.uno=true");
    assert.equal(good.python.path, unoMod.DEFAULT_PYTHON_PATH);
    assert.equal(good.python.available, true);
    assert.equal(good.python.version, "Python 3.13.18");
    assert.equal(good.python.importOk, true);
    const sofficeSeen = seen.filter((x) => x.command.endsWith("/soffice"));
    assert.equal(sofficeSeen.length, 1);
    assert.equal(seen.length, 3, "soffice×1＋python --version×1＋python -c×1");
    assert.equal(sofficeSeen[0].command, "/opt/libreoffice26.8/program/soffice");
    assert.ok(sofficeSeen[0].args[0].startsWith("-env:UserInstallation=file://"));
    assert.deepEqual(sofficeSeen[0].args.slice(1), ["--headless", "--version"]);
    assert.deepEqual(Object.keys(sofficeSeen[0].options.env).sort(), ["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR"]);
    assert.equal(sofficeSeen[0].options.env.LC_ALL, "C.UTF-8");
    assert.equal(sofficeSeen[0].options.detached, true);
    assert.deepEqual(fs.readdirSync(root), [], "探测临时 profile 应清理");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // 失败缓存 30s：期间不重复 spawn；超时后重探；refresh 强制重探
  let fakeNow = 1000;
  let failureSpawns = 0;
  const failing = probeMod.createProbe({
    getConfiguredPath: () => "/opt/libreoffice26.8/program/soffice",
    getProfileRoot: () => os.tmpdir(),
    accessSyncImpl: () => {},
    existsSyncImpl: () => false,
    now: () => fakeNow,
    spawnImpl: (command) => {
      if (command.endsWith("/soffice")) failureSpawns += 1; // Q94：只计 soffice 探测 spawn（python 子探测另有两 spawn）
      const child = makeFakeChild(9200);
      setImmediate(() => child.emit("close", 1, null));
      return child;
    },
  });
  const f1 = await failing.probe();
  assert.equal(f1.available, false);
  assert.match(f1.reason, /无法识别 LibreOffice 26 版本/);
  assert.equal(failureSpawns, 1);
  fakeNow += 10000;
  await failing.probe();
  assert.equal(failureSpawns, 1, "失败缓存 30s 内不重复 spawn");
  fakeNow += 25000;
  await failing.probe();
  assert.equal(failureSpawns, 2, "超过 30s 后重探");
  await failing.probe({ refresh: true });
  assert.equal(failureSpawns, 3, "refresh 强制重探");
});

test("runner.convert 成功路径：argv/最小 env/spawn --headless --convert-to、输出落位、临时目录清理", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-run-"));
  try {
    const input = path.join(root, "sample.docx");
    fs.writeFileSync(input, "docx-bytes");
    const outPath = path.join(root, "sample.html");
    const profileRoot = path.join(root, "profiles");
    const spawnSeen = [];
    const runner = runnerMod.createRunner({
      spawnImpl: (command, args, options) => {
        spawnSeen.push({ command, args: [...args], options });
        const child = makeFakeChild(8000);
        setImmediate(() => {
          const outIdx = args.indexOf("--outdir");
          const outDir = args[outIdx + 1];
          fs.writeFileSync(path.join(outDir, "sample.html"), "<html>中文</html>");
          child.emit("close", 0, null);
        });
        return child;
      },
      killImpl: () => {},
    });
    const result = await runner.convert({
      sofficePath: "/opt/libreoffice26.8/program/soffice",
      version: "LibreOffice 26.8.4.1 abc",
      inputPath: input,
      outputPath: outPath,
      format: "html",
      spec: "html",
      timeoutMs: 5000,
      maxConcurrency: 1,
      profileRoot,
      maxOutputBytes: 1024,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.format, "html");
    assert.equal(result.bytes, Buffer.byteLength("<html>中文</html>"));
    assert.equal(result.version, "LibreOffice 26.8.4.1 abc");
    assert.equal(result.inputPath, input);
    assert.equal(result.outputPath, outPath);
    assert.equal(typeof result.durationMs, "number");
    assert.equal(fs.readFileSync(outPath, "utf8"), "<html>中文</html>");
    assert.deepEqual(fs.readdirSync(profileRoot), [], "临时目录应清理");

    assert.equal(spawnSeen.length, 1);
    assert.equal(spawnSeen[0].command, "/opt/libreoffice26.8/program/soffice");
    const args = spawnSeen[0].args;
    assert.ok(args[0].startsWith("-env:UserInstallation=file://"));
    assert.deepEqual(args.slice(1, 6), ["--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo"]);
    assert.deepEqual(args.slice(6, 8), ["--convert-to", "html"]);
    assert.equal(args[8], "--outdir");
    assert.equal(args[10], input);
    assert.equal(args.length, 11);
    const opts = spawnSeen[0].options;
    assert.equal(opts.detached, true);
    assert.deepEqual(Object.keys(opts.env).sort(), ["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR"]);
    assert.equal(opts.env.HOME, opts.env.TMPDIR);
    assert.equal(opts.env.TMPDIR.startsWith(profileRoot), true, "HOME/TMPDIR 指向本次临时目录");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runner.convert 负控：输出超限/未生成输出/退出码非 0", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-runneg-"));
  try {
    const input = path.join(root, "in.docx");
    fs.writeFileSync(input, "docx");
    const profileRoot = path.join(root, "profiles");
    const makeRunner = (handler) =>
      runnerMod.createRunner({
        spawnImpl: (command, args) => {
          const child = makeFakeChild(8100);
          setImmediate(() => handler(child, args));
          return child;
        },
        killImpl: () => {},
      });
    const base = { sofficePath: "/fake/soffice", inputPath: input, format: "html", spec: "html", timeoutMs: 2000, maxConcurrency: 1, profileRoot };

    const over = await makeRunner((child, args) => {
      const outDir = args[args.indexOf("--outdir") + 1];
      fs.writeFileSync(path.join(outDir, "in.html"), "x".repeat(100));
      child.emit("close", 0, null);
    }).convert({ ...base, outputPath: path.join(root, "over.html"), maxOutputBytes: 10 });
    assert.equal(over.ok, false);
    assert.match(over.error, /超过上限/);
    assert.equal(fs.existsSync(path.join(root, "over.html")), false);
    assert.deepEqual(fs.readdirSync(profileRoot), []);

    const none = await makeRunner((child) => child.emit("close", 0, null)).convert({ ...base, outputPath: path.join(root, "none.html"), maxOutputBytes: 1024 });
    assert.equal(none.ok, false);
    assert.match(none.error, /未生成输出文件/);

    const failed = await makeRunner((child) => {
      child.stderr.emit("data", "boom-detail");
      child.emit("close", 1, null);
    }).convert({ ...base, outputPath: path.join(root, "fail.html"), maxOutputBytes: 1024 });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /退出码 1/);
    assert.match(failed.error, /boom-detail/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runner.convert 超时负控：挂起 fake spawn → 定时器触发 kill(-pid,SIGTERM) 并返回中文超时消息、清理临时目录", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-timeout-"));
  try {
    const input = path.join(root, "in.docx");
    fs.writeFileSync(input, "docx");
    const profileRoot = path.join(root, "profiles");
    const killCalls = [];
    let childRef = null;
    const runner = runnerMod.createRunner({
      spawnImpl: () => {
        childRef = makeFakeChild(4242);
        return childRef;
      },
      killImpl: (pid, signal) => {
        killCalls.push([pid, signal]);
        if (signal === "SIGTERM") setImmediate(() => childRef.emit("close", null, "SIGTERM"));
      },
      killGraceMs: 10,
    });
    const result = await runner.convert({
      sofficePath: "/fake/soffice",
      inputPath: input,
      outputPath: path.join(root, "out.html"),
      format: "html",
      spec: "html",
      timeoutMs: 40,
      maxConcurrency: 1,
      profileRoot,
      maxOutputBytes: 1024,
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /转换超时（超过 40 ms）/);
    assert.deepEqual(killCalls[0], [-4242, "SIGTERM"], "向进程组 (-pid) 发 SIGTERM");
    assert.deepEqual(fs.readdirSync(profileRoot), [], "超时后临时目录应清理");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runner 并发队列：maxConcurrency=1 时第二调用排队，峰值并发为 1", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-queue-"));
  try {
    const inputA = path.join(root, "a.docx");
    const inputB = path.join(root, "b.docx");
    fs.writeFileSync(inputA, "a");
    fs.writeFileSync(inputB, "b");
    const profileRoot = path.join(root, "profiles");
    const spawnCalls = [];
    const children = [];
    let active = 0;
    let peak = 0;
    const runner = runnerMod.createRunner({
      spawnImpl: (command, args) => {
        const child = makeFakeChild(5000 + spawnCalls.length);
        spawnCalls.push({ args: [...args] });
        children.push(child);
        active += 1;
        peak = Math.max(peak, active);
        child.once("close", () => {
          active -= 1;
        });
        return child;
      },
      killImpl: () => {},
    });
    const base = { sofficePath: "/fake/soffice", format: "html", spec: "html", timeoutMs: 5000, maxConcurrency: 1, profileRoot, maxOutputBytes: 1024 };
    const outA = path.join(root, "a.html");
    const outB = path.join(root, "b.html");
    const runA = runner.convert({ ...base, inputPath: inputA, outputPath: outA });
    await waitFor(() => spawnCalls.length === 1);
    const runB = runner.convert({ ...base, inputPath: inputB, outputPath: outB });
    await sleep(40);
    assert.equal(spawnCalls.length, 1, "第二调用应排队等待");
    const outDirA = spawnCalls[0].args[spawnCalls[0].args.indexOf("--outdir") + 1];
    fs.writeFileSync(path.join(outDirA, "a.html"), "<html>A</html>");
    children[0].emit("close", 0, null);
    const resA = await runA;
    assert.equal(resA.ok, true, JSON.stringify(resA));
    await waitFor(() => spawnCalls.length === 2);
    const outDirB = spawnCalls[1].args[spawnCalls[1].args.indexOf("--outdir") + 1];
    fs.writeFileSync(path.join(outDirB, "b.html"), "<html>B</html>");
    children[1].emit("close", 0, null);
    const resB = await runB;
    assert.equal(resB.ok, true, JSON.stringify(resB));
    assert.equal(peak, 1, "峰值并发必须为 1");
    assert.ok(fs.existsSync(outA) && fs.existsSync(outB));
    assert.deepEqual(fs.readdirSync(profileRoot), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("compat 暴露：uv 兼容 Volatile 与普通值；defineTool 恒等降级；loggerOf 安全", () => {
  assert.equal(compatMod.uv({ get: () => 7 }), 7);
  assert.equal(compatMod.uv(9), 9);
  assert.equal(compatMod.uv(undefined), undefined);
  const def = { name: "x" };
  assert.equal(compatMod.defineTool(def), compatMod.peers.dshTools ? def : def);
  const logger = compatMod.loggerOf({}, "lo26");
  assert.equal(typeof logger.info, "function");
});

// ---------------------------------------------------------------- Q94 UNO 单测

test("resolvePythonPath：Config > env SM75_LO26_PYTHON > 默认", () => {
  assert.equal(unoMod.resolvePythonPath(" /cfg/python ", { SM75_LO26_PYTHON: "/env/python" }), "/cfg/python");
  assert.equal(unoMod.resolvePythonPath("", { SM75_LO26_PYTHON: " /env/python " }), "/env/python");
  assert.equal(unoMod.resolvePythonPath("", {}), "/opt/libreoffice26.8/program/python");
});

test("validateUnoRequest 负控：script/scriptPath 互斥、均缺、非 .py、越界、超限、args 非法", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-unoval-"));
  try {
    const workspace = path.join(root, "ws");
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, "ok.py"), "print(1)");
    fs.mkdirSync(path.join(workspace, "dir.py"));
    const settings = { unoMaxScriptBytes: 64, unoTimeoutMs: 60000 };
    const R = (input) => unoMod.validateUnoRequest({ input, settings, workspaceRoot: workspace });
    assert.match(R({ script: "a", scriptPath: "ok.py" }).error, /二选一/);
    assert.match(R({}).error, /至少给一个/);
    assert.match(R({ script: "x".repeat(100) }).error, /超过上限/);
    assert.match(R({ scriptPath: "a.txt" }).error, /仅接受 \.py/);
    assert.match(R({ scriptPath: "missing.py" }).error, /不存在/);
    assert.match(R({ scriptPath: "dir.py" }).error, /不是普通文件/);
    assert.match(R({ scriptPath: path.join(root, "escape.py") }).error, /越界/);
    assert.match(R({ scriptPath: "../escape.py" }).error, /越界/);
    assert.match(R({ script: "ok", args: [1, 2] }).error, /对象/);
    assert.match(R({ script: "ok", args: { big: "x".repeat(20000) } }).error, /args 序列化后超过上限/);
    assert.match(R({ script: "ok", timeoutMs: -5 }).error, /正数/);
    const good = R({ script: "print(1)", args: { a: 1 } });
    assert.equal(good.ok, true);
    assert.equal(good.kind, "inline");
    assert.equal(good.argsJson, "{\"a\":1}");
    assert.equal(good.timeoutMs, 60000);
    const minT = R({ scriptPath: "ok.py", timeoutMs: 5000 });
    assert.equal(minT.timeoutMs, 5000, "timeoutMs 取 min(requested, unoTimeoutMs)");
    assert.equal(minT.kind, "path");
    // 无工作区根：拒绝 ..，接受普通相对/绝对路径
    const noRoot = unoMod.validateUnoRequest({ input: { scriptPath: "../x.py" }, settings, workspaceRoot: undefined, cwd: workspace });
    assert.match(noRoot.error, /不得包含 \.\./);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeUnoFixture(overrides = {}) {
  const {
    unoEnabled = true,
    endpointMode = "socket",
    ports = [15331, 15442],
    sofficeFirstExit = null, // {code, stderr} 首次 soffice 早退（模拟 bind 冲突）
    pythonScript = (child) => { child.stdout.emit("data", "PYOUT"); child.emit("close", 0, null); },
    pythonHang = false,
    maxOutput = 1048576,
    accessOk = true,
  } = overrides;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-uno-"));
  const spawns = [];
  const argsFile = [];
  let pythonChild = null;
  const kills = [];
  const unlinks = [];
  let portIdx = 0;
  let sofficeCount = 0;
  const settings = {
    sofficePath: "/fake/soffice",
    pythonPath: "/fake/python",
    unoEnabled,
    unoTimeoutMs: 60000,
    unoMaxOutputBytes: maxOutput,
    unoMaxScriptBytes: 65536,
    unoEndpointMode: endpointMode,
    profileRoot: root,
    maxConcurrency: 1,
    maxInputBytes: 209715200,
  };
  const accessImpl = (file, mode) => {
    if (!accessOk) throw new Error("EACCES");
  };
  const spawnImpl = (command, args, options) => {
    spawns.push({ command, args: [...args], options });
    if (command === "/fake/soffice") {
      sofficeCount += 1;
      const child = makeFakeChild(7000 + sofficeCount);
      const first = sofficeFirstExit && sofficeCount === 1;
      if (first) {
        setImmediate(() => {
          child.stderr.emit("data", sofficeFirstExit.stderr);
          child.emit("close", sofficeFirstExit.code, null);
        });
      } else {
        child.__soffice = true;
      }
      return child;
    }
    if (command === "/fake/python") {
      try { argsFile.push(fs.readFileSync(options.env.LO26_ARGS_FILE, "utf8")); } catch {}
      const child = makeFakeChild(8000);
      pythonChild = child;
      if (!pythonHang) setImmediate(() => pythonScript(child));
      return child;
    }
    throw new Error(`unexpected spawn: ${command}`);
  };
  const killImpl = (pid, signal) => {
    kills.push([pid, signal]);
  };
  const runner = unoMod.createUnoRunner({
    spawnImpl,
    killImpl,
    accessImpl,
    existsImpl: () => true,
    unlinkImpl: (f) => unlinks.push(f),
    portProvider: async () => ports[Math.min(portIdx++, ports.length - 1)],
    docInfoPath: "/fake/doc_info.py",
    killGraceMs: 20,
  });
  return { root, settings, spawns, kills, unlinks, runner, argsFile, get pythonChild() { return pythonChild; },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("lo26_uno 负控：unoEnabled=false / python 缺失 / soffice 缺失 → 中文降级且不 spawn", async () => {
  let fx = makeUnoFixture({ unoEnabled: false });
  try {
    const r = await fx.runner.execute({ input: { script: "print(1)" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, false);
    assert.match(r.reason, /UNO 已禁用/);
    assert.equal(fx.spawns.length, 0);
  } finally { fx.cleanup(); }

  fx = makeUnoFixture({ accessOk: false });
  try {
    const r = await fx.runner.execute({ input: { script: "print(1)" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, false);
    assert.match(r.reason, /未找到 LibreOffice 26 可执行文件/);
    assert.equal(fx.spawns.length, 0);
  } finally { fx.cleanup(); }

  fx = makeUnoFixture();
  try {
    const r = await fx.runner.execute({ input: {}, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, false);
    assert.match(r.reason, /缺少脚本|二选一/);
    assert.equal(fx.spawns.length, 0);
  } finally { fx.cleanup(); }
});

test("lo26_uno 正控：内联脚本 argv/env/accept/清理/JSON 返回（socket）", async () => {
  const fx = makeUnoFixture();
  const workspace = path.join(fx.root, "ws");
  fs.mkdirSync(workspace, { recursive: true });
  try {
    const r = await fx.runner.execute({
      input: { script: "print('中文')", args: { k: "v" } },
      settings: fx.settings,
      workspaceRoot: workspace,
      semaphore: null,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.exitCode, 0);
    assert.equal(r.timedOut, false);
    assert.equal(r.truncated, false);
    assert.equal(r.endpointMode, "socket");
    assert.equal(r.stdout, "PYOUT");
    assert.equal(typeof r.durationMs, "number");
    const soffice = fx.spawns[0];
    assert.equal(soffice.command, "/fake/soffice");
    assert.ok(soffice.args[0].startsWith("-env:UserInstallation=file://"));
    assert.deepEqual(soffice.args.slice(1, 7), ["--headless", "--invisible", "--norestore", "--nolockcheck", "--nodefault", "--nologo"]);
    assert.ok(soffice.args[7].startsWith("--accept=socket,host=127.0.0.1,port=15331;urp;"));
    assert.equal(soffice.args[7].includes("0.0.0.0"), false, "绝不对外绑定");
    const python = fx.spawns[1];
    assert.equal(python.command, "/fake/python");
    assert.equal(python.args.length, 1, "argv 仅脚本文件，无 shell");
    assert.ok(python.args[0].endsWith(path.join("scratch", "script.py")));
    assert.equal(python.options.cwd, workspace);
    assert.equal(python.options.detached, true);
    const env = python.options.env;
    assert.ok(env.LO26_UNO_ENDPOINT.startsWith("uno:socket,host=127.0.0.1,port=15331;urp;"));
    assert.equal(env.LO26_ARGS, "{\"k\":\"v\"}");
    assert.ok(env.LO26_ARGS_FILE.endsWith("args.json"));
    assert.equal(env.LO26_WORKSPACE, workspace);
    assert.equal(env.LO26_SOFFICE, "/fake/soffice");
    assert.ok(env.LO26_TMPDIR && env.LO26_PROFILE);
    assert.deepEqual(Object.keys(env).filter((k) => !k.startsWith("LO26_")).sort(), ["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR"], "最小 env＋LO26_*，不继承面板变量");
    // args.json 落盘可回读（spawn 时刻读取；finally 已整目录清理）
    assert.deepEqual(fx.argsFile, ["{\"k\":\"v\"}"]);
    // 已杀 soffice 进程组并清理临时目录
    assert.ok(fx.kills.some(([pid, sig]) => pid === -7001 && sig === "SIGTERM"), "soffice 进程组 SIGTERM");
    assert.deepEqual(fs.readdirSync(fx.root).filter((n) => n.startsWith("dsh-lo26-uno-")), [], "临时目录已清理");
  } finally { fx.cleanup(); }
});

test("lo26_uno pipe 模式：accept/env 用 pipe 端点，finally 尝试清理 OSL_PIPE 残留", async () => {
  const fx = makeUnoFixture({ endpointMode: "pipe" });
  try {
    const r = await fx.runner.execute({ input: { script: "x=1" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.endpointMode, "pipe");
    const accept = fx.spawns[0].args[7];
    assert.match(accept, /^--accept=pipe,name=dsh-lo26-\d+-[a-z0-9]+;urp;/);
    assert.equal(accept.includes("port="), false);
    assert.match(fx.spawns[1].options.env.LO26_UNO_ENDPOINT, /^uno:pipe,name=dsh-lo26-/);
    const name = /name=([^;]+)/.exec(accept)[1];
    assert.ok(fx.unlinks.some((f) => f.includes(`OSL_PIPE_0_${name}`)), "尝试 unlink pipe 残留");
  } finally { fx.cleanup(); }
});

test("lo26_uno 端口冲突正控：首次 soffice bind 失败 → 换端口重试一次成功", async () => {
  let pythonCalls = 0;
  const fx = makeUnoFixture({
    ports: [15331, 15442],
    sofficeFirstExit: { code: 1, stderr: "Fatal Error: bind: address already in use" },
    pythonScript: (child) => {
      pythonCalls += 1;
      if (pythonCalls === 1) child.emit("close", 1, null);
      else { child.stdout.emit("data", "SECOND"); child.emit("close", 0, null); }
    },
  });
  try {
    const r = await fx.runner.execute({ input: { script: "x=1" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.stdout, "SECOND");
    const sofficeArgs = fx.spawns.filter((s) => s.command === "/fake/soffice").map((s) => s.args[7]);
    assert.equal(sofficeArgs.length, 2, "soffice 起两次");
    assert.ok(sofficeArgs[0].includes("port=15331") && sofficeArgs[1].includes("port=15442"), "重试换随机端口");
  } finally { fx.cleanup(); }
});

test("lo26_uno 超时负控：挂起脚本 → 双进程组 SIGTERM、timedOut 中文、临时目录清理", async () => {
  const fx = makeUnoFixture({ pythonHang: true });
  // 让 SIGTERM 到 python 组时关闭 fake child，模拟进程组被杀
  const baseKill = (pid, signal) => {
    fx.kills.push([pid, signal]);
    if (pid === -8000 && fx.pythonChild) setImmediate(() => fx.pythonChild.emit("close", null, signal));
  };
  const runner = unoMod.createUnoRunner({
    spawnImpl: (command, args, options) => {
      fx.spawns.push({ command, args, options });
      if (command === "/fake/soffice") return makeFakeChild(7001);
      const child = makeFakeChild(8000);
      Object.defineProperty(fx, "pythonChild", { value: child, configurable: true });
      return child;
    },
    killImpl: baseKill,
    accessImpl: () => {},
    existsImpl: () => true,
    portProvider: async () => 15331,
    docInfoPath: "/fake/doc_info.py",
    killGraceMs: 20,
  });
  try {
    const started = Date.now();
    const r = await Promise.race([
      runner.execute({ input: { script: "import time; time.sleep(999)", timeoutMs: 60 }, settings: fx.settings, semaphore: null }),
      sleep(4000).then(() => { throw new Error("execute 未在 4s 内返回（清理链挂死）"); }),
    ]);
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, true, JSON.stringify(r));
    assert.match(r.reason, /UNO 执行超时（超过 60 ms）/);
    assert.ok(fx.kills.some(([pid, sig]) => pid === -8000 && sig === "SIGTERM"), "python 进程组 SIGTERM");
    assert.ok(Date.now() - started < 3500, "快速返回（grace 20ms）");
  } finally { fx.cleanup(); }
});

test("lo26_uno 输出截断：stdout 前缀保留＋truncated=true", async () => {
  const fx = makeUnoFixture({
    maxOutput: 8,
    pythonScript: (child) => {
      child.stdout.emit("data", "0123456789abcdef");
      child.stdout.emit("data", "more-more");
      child.emit("close", 0, null);
    },
  });
  try {
    const r = await fx.runner.execute({ input: { script: "x=1" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.stdout, "01234567", "前缀保留（JSON 输出截尾会破坏解析）");
    assert.equal(r.truncated, true);
  } finally { fx.cleanup(); }
});

test("lo26_uno 脚本非零退出：ok=false＋中文 reason 含 stderr 尾，仍清理与杀 soffice", async () => {
  const fx = makeUnoFixture({
    pythonScript: (child) => {
      child.stderr.emit("data", "Traceback: 脚本炸弹");
      child.emit("close", 2, null);
    },
  });
  try {
    const r = await fx.runner.execute({ input: { script: "boom" }, settings: fx.settings, semaphore: null });
    assert.equal(r.ok, false);
    assert.equal(r.exitCode, 2);
    assert.match(r.reason, /UNO 脚本退出码 2/);
    assert.match(r.reason, /脚本炸弹/);
    assert.ok(fx.kills.some(([pid, sig]) => pid === -7001 && sig === "SIGTERM"));
    assert.deepEqual(fs.readdirSync(fx.root).filter((n) => n.startsWith("dsh-lo26-uno-")), []);
  } finally { fx.cleanup(); }
});

test("lo26_doc_info 工具：路径校验、越界拒绝、maxTextChars 越界、内部模式透传与 JSON 解析", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-docinfo-"));
  try {
    const workspace = path.join(root, "ws");
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, "报告.docx"), "abc");
    const calls = [];
    const fakeSem = { setLimit() {}, async acquire() {}, release() {} };
    const stub = {
      docInfoPath: "/fake/doc_info.py",
      async execute(params) {
        calls.push(params);
        return { ok: true, exitCode: 0, durationMs: 1, timedOut: false, stdout: "{\"ok\":true,\"documentType\":\"writer\",\"writer\":{\"pageCount\":1}}", stderr: "", truncated: false, endpointMode: "socket" };
      },
    };
    const settings = {
      sofficePath: "/fake/soffice", pythonPath: "/fake/python", unoEnabled: true, unoTimeoutMs: 60000,
      unoMaxOutputBytes: 1048576, unoMaxScriptBytes: 65536, unoEndpointMode: "socket", profileRoot: root,
      maxConcurrency: 1, maxInputBytes: 209715200, timeoutMs: 120000, skillRank: 600,
    };
    const tools = pluginMod.buildTools({
      readSettings: () => settings,
      probe: { async probe() { return { available: true }; } },
      runner: { semaphore: fakeSem },
      unoRunner: stub,
      ctx: {},
    });
    const docTool = tools.find((t) => t.name === "lo26_doc_info");
    assert.ok(docTool, "应注册 lo26_doc_info");

    assert.match(await docTool.execute({}, { cwd: workspace }), /inputPath 不能为空/);
    assert.match(await docTool.execute({ inputPath: "missing.docx" }, { cwd: workspace }), /输入文件不存在/);
    assert.match(await docTool.execute({ inputPath: path.join(root, "outside.docx") }, { workspaceRoot: workspace, cwd: workspace }), /越界/);
    assert.match(await docTool.execute({ inputPath: "报告.docx", maxTextChars: 9999 }, { workspaceRoot: workspace, cwd: workspace }), /maxTextChars 须为 0–4000/);

    const out = JSON.parse(await docTool.execute({ inputPath: "报告.docx", includeText: false, maxTextChars: 100 }, { workspaceRoot: workspace, cwd: workspace }));
    assert.equal(out.ok, true);
    assert.equal(out.documentType, "writer");
    assert.equal(out.writer.pageCount, 1);
    const call = calls[calls.length - 1];
    assert.equal(call.internal, true, "内置脚本模式，不经用户脚本入口");
    assert.deepEqual(call.internalArgs, { inputPath: path.join(workspace, "报告.docx"), includeText: false, maxTextChars: 100 });
    assert.equal(call.semaphore, fakeSem, "与导出共享信号量");

    // 无法解析 stdout → 中文错误（含 stdout 头/stderr 尾）
    const badStub = { docInfoPath: "/x", async execute() { return { ok: true, exitCode: 0, stdout: "not-json", stderr: "warn", timedOut: false }; } };
    const tools2 = pluginMod.buildTools({ readSettings: () => settings, probe: { async probe() { return { available: true }; } }, runner: { semaphore: fakeSem }, unoRunner: badStub, ctx: {} });
    const out2 = JSON.parse(await tools2.find((t) => t.name === "lo26_doc_info").execute({ inputPath: "报告.docx" }, { workspaceRoot: workspace, cwd: workspace }));
    assert.equal(out2.ok, false);
    assert.match(out2.reason, /无法解析为 JSON/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- tmpdir（默认 uid 隔离/回退/坏 profileRoot 仍可工作）

function withTempEnv(fn) {
  const keys = ["TMPDIR", "TMP", "TEMP", "HOME", "USERPROFILE"];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-lo26-tmpenv-"));
  const fakeTmp = path.join(root, "tmp");
  const fakeHome = path.join(root, "home");
  fs.mkdirSync(fakeTmp, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  for (const k of ["TMPDIR", "TMP", "TEMP"]) process.env[k] = fakeTmp;
  for (const k of ["HOME", "USERPROFILE"]) process.env[k] = fakeHome;
  return Promise.resolve()
    .then(() => fn({ root, fakeTmp, fakeHome }))
    .finally(() => {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      fs.rmSync(root, { recursive: true, force: true });
    });
}

test("默认 profileRoot 按 uid 隔离：<tmp>/dsh-lo26-<uid>（非裸 dsh-lo26）且 resolveSettings/Config 文案同步", () => {
  const uid = tmpdirMod.currentUid();
  const def = tmpdirMod.defaultProfileRoot();
  assert.equal(def, path.join(os.tmpdir(), `dsh-lo26-${uid}`));
  assert.notEqual(def, path.join(os.tmpdir(), "dsh-lo26"), "不得再使用共享固定裸 dsh-lo26");
  assert.match(def, new RegExp(`dsh-lo26-(?:${String(uid)}|user)$`));
  const bare = pluginMod.resolveSettings(undefined);
  assert.equal(bare.profileRoot, def, "resolveSettings 默认使用 defaultProfileRoot()");
  assert.equal(pluginMod.Config({}).profileRoot.get(), "", "Config 默认空串（运行时 resolveSettings 落默认 uid 目录）");
  assert.ok(indexSrc.includes("defaultProfileRoot"), "index.js 接线 defaultProfileRoot");
  const descLine = indexSrc.split("\n").find((line) => line.includes("profileRoot: z.string()")) || "";
  assert.ok(descLine.includes("dsh-lo26-<uid>") && descLine.includes("不可写自动回退"), "Config 描述含 uid 隔离默认与回退说明");
});

test("makeTempDir 候选顺序：显式可写优先；坏显式→默认 uid 目录；默认不可写→~/.cache/dsh-lo26-<uid>；清理后无残留", async () => {
  await withTempEnv(async ({ root, fakeTmp, fakeHome }) => {
    const uid = tmpdirMod.currentUid();
    // 1) 显式可写 profileRoot 仍优先
    const explicit = path.join(root, "explicit-profiles");
    const r1 = tmpdirMod.makeTempDir({ profileRoot: explicit, prefix: "dsh-lo26-x-" });
    assert.equal(r1.base, path.resolve(explicit), "显式可写基目录优先");
    assert.ok(r1.dir.startsWith(r1.base + path.sep) && path.basename(r1.dir).startsWith("dsh-lo26-x-"));
    if (process.platform !== "win32") assert.equal(fs.statSync(r1.dir).mode & 0o777, 0o700, "临时目录 0700");
    fs.rmSync(r1.dir, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(explicit), [], "清理临时目录后显式 base 无残留");
    // 2) 坏显式（普通文件下路径，ENOTDIR）→ 自动回退默认 <tmp>/dsh-lo26-<uid>
    const blocker = path.join(root, "blocker-file");
    fs.writeFileSync(blocker, "x");
    const badExplicit = path.join(blocker, "profiles");
    const r2 = tmpdirMod.makeTempDir({ profileRoot: badExplicit, prefix: "dsh-lo26-y-" });
    const defBase = path.join(fakeTmp, `dsh-lo26-${uid}`);
    assert.equal(r2.base, defBase, "坏显式回退到默认 uid 目录");
    assert.equal(fs.existsSync(r2.dir), true);
    fs.rmSync(r2.dir, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(defBase), [], "回退默认 base 保留且清理后为空");
    // 3) 默认目录被普通文件占住无法 mkdir → 再回退 <home>/.cache/dsh-lo26-<uid>
    fs.rmSync(defBase, { recursive: true, force: true });
    fs.writeFileSync(defBase, "blocked");
    const r3 = tmpdirMod.makeTempDir({ prefix: "dsh-lo26-z-" });
    const cacheBase = path.join(fakeHome, ".cache", `dsh-lo26-${uid}`);
    assert.equal(r3.base, cacheBase, "默认不可用时回退 ~/.cache/dsh-lo26-<uid>");
    assert.equal(fs.existsSync(r3.dir), true);
    fs.rmSync(r3.dir, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(cacheBase), [], "回退 cache base 清理后无残留");
  });
});

test("runner.convert 在坏 profileRoot（普通文件下路径）下自动回退默认 uid 目录并清理临时目录、base 保留", async () => {
  await withTempEnv(async ({ root, fakeTmp }) => {
    const uid = tmpdirMod.currentUid();
    const blocker = path.join(root, "file-block");
    fs.writeFileSync(blocker, "x");
    const badProfileRoot = path.join(blocker, "profiles");
    const input = path.join(root, "sample.docx");
    fs.writeFileSync(input, "docx-bytes");
    const outPath = path.join(root, "sample.html");
    const spawnSeen = [];
    const runner = runnerMod.createRunner({
      spawnImpl: (command, args, options) => {
        spawnSeen.push({ command, args: [...args], options });
        const child = makeFakeChild(8100);
        setImmediate(() => {
          const outDir = args[args.indexOf("--outdir") + 1];
          fs.writeFileSync(path.join(outDir, "sample.html"), "<html>fallback-ok</html>");
          child.emit("close", 0, null);
        });
        return child;
      },
      killImpl: () => {},
    });
    const result = await runner.convert({
      sofficePath: "/opt/libreoffice26.8/program/soffice",
      version: "LibreOffice 26.8.4.1 abc",
      inputPath: input,
      outputPath: outPath,
      format: "html",
      spec: "html",
      timeoutMs: 5000,
      maxConcurrency: 1,
      profileRoot: badProfileRoot,
      maxOutputBytes: 1024,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(fs.readFileSync(outPath, "utf8"), "<html>fallback-ok</html>");
    const fallbackBase = path.join(fakeTmp, `dsh-lo26-${uid}`);
    assert.equal(fs.existsSync(fallbackBase), true, "回退 base 保留");
    assert.deepEqual(fs.readdirSync(fallbackBase), [], "临时目录已清理且 base 无残留");
    const env = spawnSeen[0].options.env;
    assert.equal(env.HOME, env.TMPDIR);
    assert.ok(env.HOME.startsWith(fallbackBase + path.sep), "HOME/TMPDIR 指向回退后的本次临时目录");
    assert.equal(fs.existsSync(path.join(blocker, "profiles")), false, "坏显式目录未被误建");
  });
});
