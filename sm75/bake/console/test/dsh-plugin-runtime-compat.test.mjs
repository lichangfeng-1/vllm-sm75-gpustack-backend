// Q88/D4（设计 §4.4-A.2）：三包 fake-ctx 运行时兼容（零载体依赖）。
// - SM75：skills provider 形状/list/get/负控（缺服务不抛、缺目录 list→[]）
// - zh-first：systemPrompt.section 唯一名/order/volatile 热更/interpolate:false/负控
// - PPT：静态契约（无本机路径凭据、dependencies 空、schemastery peer、lazy-CJS）＋
//   schema 桩下动态 import + apply（host 注册 provider/tool、caps 日志、packaged skill 命中）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const panelDir = path.join(here, "..", "..");
const pluginsDir = path.join(panelDir, "dsh-seed", "plugins");
const debugDir = path.join(pluginsDir, "dsh-sm75-debug");
const zhDir = path.join(pluginsDir, "dsh-zh-first");
const pptDir = path.join(pluginsDir, "dsh-ppt-master");

const debugMod = await import(pathToFileURL(path.join(debugDir, "index.js")).href);
const zhMod = await import(pathToFileURL(path.join(zhDir, "index.js")).href);

function quietLogger() {
  const logs = [];
  return { logs, info: (m) => logs.push(["info", String(m)]), warn: (m) => logs.push(["warn", String(m)]) };
}

// ---------------------------------------------------------------- SM75 debug

test("D4-compat SM75：inject/name 契约＋skills provider 形状（rank 600、kebab、desc≤500、resourceBase/locator 在盘）", async () => {
  assert.equal(debugMod.name, "sm75-debug-skill");
  assert.deepEqual(debugMod.inject, ["skills"]);
  const captured = { providers: [], logs: [] };
  const skills = {
    registerProvider(create) {
      captured.providers.push(create({ signal: new AbortController().signal, invalidate() {} }));
      return () => {};
    },
  };
  const ctx = {
    logger: quietLogger(),
    effect(fn) {
      const dispose = fn();
      return dispose;
    },
    get: (name) => (name === "skills" ? skills : undefined),
    skills,
  };
  debugMod.apply(ctx);
  assert.equal(captured.providers.length, 1, "host 注册 1 个 skill provider");
  const provider = captured.providers[0];
  assert.equal(typeof provider.list, "function");
  assert.equal(typeof provider.get, "function");
  const listed = await provider.list();
  assert.equal(listed.length, 1, "list() 返回 1 条 gpu-debug-playbook");
  const cand = listed[0];
  assert.equal(cand.name, "gpu-debug-playbook");
  assert.match(cand.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case");
  assert.equal(typeof cand.description, "string");
  assert.ok(cand.description.length > 0 && cand.description.length <= 500, `description 1..500（实测 ${cand.description.length}）`);
  assert.equal(cand.invocation?.modelInvocable, true);
  assert.equal(cand.invocation?.userInvocable, true);
  assert.equal(cand.rank, 600, "rank=BUNDLED_SKILL_RANK 600");
  assert.equal(cand.resourceBase?.kind, "directory");
  assert.equal(fs.existsSync(cand.resourceBase.path), true, "resourceBase 目录在盘");
  assert.equal(fs.existsSync(cand.locator), true, "locator 文件在盘");
  const got = await provider.get(cand);
  assert.equal(typeof got.content, "string");
  assert.ok(got.content.length > 500 && got.content.includes("症状路由"), "get() 返回正文且含「症状路由」");
  assert.equal(got.rank, undefined, "summary 落盘不含 rank");
  // 缺 skills 服务：apply 不抛、不注册（inject 会使其 inactive）
  let threw = false;
  try {
    debugMod.apply({ logger: quietLogger(), effect: (fn) => fn(), get: () => undefined });
  } catch {
    threw = true;
  }
  assert.equal(threw, false, "缺 skills 服务 apply 不得抛");
});

test("D4-compat SM75 负控：skill 目录缺失 → list()=[]；get() 抛标准错", async () => {
  const missing = path.join(os.tmpdir(), "sm75-debug-missing-" + process.pid + "-" + Date.now());
  const provider = debugMod.createSkillProvider({ skillRoot: missing });
  assert.deepEqual(await provider.list(), [], "缺目录 list 返回 []（不抛）");
  await assert.rejects(() => provider.get({ name: "gpu-debug-playbook" }), /读取 skill 文件失败/);
  // 前端元数据：SKILL.md frontmatter name 与投递名一致
  const raw = fs.readFileSync(path.join(debugDir, "skills", "gpu-debug-playbook", "SKILL.md"), "utf8");
  const parsed = debugMod.parseSkillFrontmatter(raw);
  assert.equal(parsed.data.name, "gpu-debug-playbook");
  assert.equal(typeof parsed.data.description, "string");
  assert.ok(parsed.data.description.length > 0 && parsed.data.description.length <= 500);
});

// ---------------------------------------------------------------- zh-first

test("D4-compat zh-first：唯一 section 名 local:zh-first/order=1/interpolate=false/rule 含「始终使用中文」/volatile 热更", () => {
  assert.equal(zhMod.name, "zh-first");
  assert.deepEqual(zhMod.inject, ["systemPrompt"]);
  assert.equal(zhMod.SECTION_NAME, "local:zh-first");
  const sections = [];
  const systemPrompt = {
    section(spec) {
      sections.push(spec);
      return () => {};
    },
  };
  const ctx = {
    logger: quietLogger(),
    effect(fn) {
      const dispose = fn();
      return dispose;
    },
    get: (name) => (name === "systemPrompt" ? systemPrompt : undefined),
    systemPrompt,
  };
  const cfg = zhMod.Config({});
  zhMod.apply(ctx, cfg);
  assert.equal(sections.length, 1, "注册 1 个 section");
  const spec = sections[0];
  assert.equal(spec.name, "local:zh-first", "唯一名（不与 deployment:persona-* 撞名）");
  assert.equal(spec.order, 1, "order 1（紧跟 persona prefix order 0）");
  assert.equal(spec.interpolate, false, "interpolate:false 保字面");
  assert.equal(typeof spec.text, "function", "text 为回调（每次 assemble 求值）");
  assert.ok(spec.text().includes("始终使用中文"), "默认规则含「始终使用中文」");
  assert.equal(zhMod.readVolatile(cfg.rule), zhMod.DEFAULT_RULE, "Config 默认 rule=DEFAULT_RULE");
  assert.equal(zhMod.readVolatile(cfg.order), 1, "Config 默认 order=1");
  // volatile 热更：改 rule 后同一 section 的 text() 立即变化
  cfg.rule.set("临时规则：只回中文");
  assert.equal(spec.text(), "临时规则：只回中文");
  cfg.rule.set("");
  assert.equal(spec.text(), "", "空 rule → 空文本");
  cfg.rule.set(zhMod.DEFAULT_RULE);
  // 显式配置覆盖默认
  const custom = zhMod.Config({ rule: "自定义", order: 5 });
  assert.equal(zhMod.readVolatile(custom.rule), "自定义");
  assert.equal(zhMod.readVolatile(custom.order), 5);
});

test("D4-compat zh-first 负控：缺 systemPrompt 不抛；section 抛错仅告警不抛", () => {
  let threw = false;
  try {
    zhMod.apply({ logger: quietLogger(), effect: (fn) => fn(), get: () => undefined }, zhMod.Config({}));
  } catch {
    threw = true;
  }
  assert.equal(threw, false, "缺 systemPrompt 服务 apply 不抛");
  threw = false;
  const logger = quietLogger();
  try {
    zhMod.apply(
      {
        logger,
        effect: (fn) => fn(),
        get: () => ({
          section() {
            throw new Error("模拟 section 不可用");
          },
        }),
      },
      zhMod.Config({}),
    );
  } catch {
    threw = true;
  }
  assert.equal(threw, false, "section 抛错 apply 不抛（catch 生效）");
  assert.ok(logger.logs.some(([lvl, m]) => lvl === "warn" && m.includes("section")), "告警留痕");
});

// ---------------------------------------------------------------- PPT Master

test("D4-compat PPT 静态契约：dependencies 空/schemastery peer/无本机路径凭据/client lazy-CJS 基线", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pptDir, "package.json"), "utf8"));
  assert.deepEqual(manifest.dependencies ?? {}, {}, "dependencies 为空");
  assert.equal(manifest.peerDependencies?.["@deepseek-ai/schemastery"], "~3.20.1", "schemastery 为 peer");
  const indexSrc = fs.readFileSync(path.join(pptDir, "lib", "index.js"), "utf8");
  const clientSrc = fs.readFileSync(path.join(pptDir, "lib", "client.js"), "utf8");
  assert.match(indexSrc, /export const inject = \['skills', 'tools'\]/);
  for (const [rel, text] of [["lib/index.js", indexSrc], ["lib/client.js", clientSrc], ["lib/python.js", fs.readFileSync(path.join(pptDir, "lib", "python.js"), "utf8")]]) {
    assert.equal(/(^|[^A-Za-z])[EK]:[\\/]/.test(text), false, `${rel} 不得含本机盘符路径`);
    assert.equal(/SynologyDrive|\/Users\/|\/root\//.test(text), false, `${rel} 不得含本机路径`);
    assert.equal(/api[_-]?key\s*[:=]\s*['"][A-Za-z0-9_-]{12,}/i.test(text), false, `${rel} 不得含密钥字面量`);
  }
  assert.equal(clientSrc.includes("window.__ModuleLoader__.load("), true, "client lazy-CJS 基线保留");
  assert.equal(/\bimport\s+.*from\s+["']react/.test(clientSrc), false, "client 不静态 import react");
});

test("D4-compat PPT 动态 import＋fake ctx：schema 桩下 apply 注册 provider/tool、caps 日志、packaged skill 命中、缺服务降级", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ppt-compat-"));
  try {
    fs.mkdirSync(path.join(tmp, "lib"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "node_modules", "@deepseek-ai", "schemastery"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "upstream", "skills", "ppt-master"), { recursive: true });
    for (const f of fs.readdirSync(path.join(pptDir, "lib"))) {
      fs.copyFileSync(path.join(pptDir, "lib", f), path.join(tmp, "lib", f));
    }
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "ppt-compat-sandbox", type: "module" }));
    fs.writeFileSync(
      path.join(tmp, "node_modules", "@deepseek-ai", "schemastery", "package.json"),
      JSON.stringify({ name: "@deepseek-ai/schemastery", version: "0.0.0-stub", type: "module", main: "index.js" }),
    );
    fs.writeFileSync(
      path.join(tmp, "node_modules", "@deepseek-ai", "schemastery", "index.js"),
      `function field(dv) {
  const state = { defaultValue: dv, volatile: false };
  const api = {
    default(v) { state.defaultValue = v; return api },
    volatile() { state.volatile = true; return api },
    description() { return api },
    role() { return api },
    get() { return state.defaultValue },
  };
  return api;
}
const z = {
  string() { return field("") },
  number() { return field(0) },
  boolean() { return field(false) },
  object(spec) { return { kind: "object", spec } },
};
export default z;
`,
    );
    fs.writeFileSync(
      path.join(tmp, "upstream", "skills", "ppt-master", "SKILL.md"),
      "---\nname: ppt-master\ndescription: \"沙箱夹具：最小 PPT Master skill，用于兼容测试\"\nmetadata:\n  version: \"8.3.0\"\n---\n\n# 夹具正文\n\n用于 D4 兼容测试的占位正文。\n",
    );
    const indexMod = await import(pathToFileURL(path.join(tmp, "lib", "index.js")).href);
    assert.equal(indexMod.name, "ppt-master");
    assert.deepEqual(indexMod.inject, ["skills", "tools"]);

    const logs = [];
    const captured = { providers: [], tools: [], provided: [], routes: [], listeners: new Map(), pinned: [] };
    const services = {};
    const makeCtx = () => {
      const ctx = {
        logger: { info: (m) => logs.push(["info", String(m)]), warn: (m) => logs.push(["warn", String(m)]) },
        fiber: { entry: { options: { id: "ppt-master" } } },
        effect(fn) {
          const dispose = fn();
          return dispose;
        },
        on(event, handler) {
          if (!captured.listeners.has(event)) captured.listeners.set(event, []);
          captured.listeners.get(event).push(handler);
          return () => {};
        },
        get(name) {
          return services[name];
        },
        skills: services.skills,
        tools: services.tools,
        provide(name, value) {
          captured.provided.push([name, value]);
          services[name] = value;
        },
        inject(names, cb) {
          const present = names.every((n) => services[n] !== undefined);
          if (!present) return;
          cb({
            effect: ctx.effect,
            on: ctx.on,
            get: ctx.get,
            settings: services.settings,
            webServer: services.webServer,
          });
        },
      };
      return ctx;
    };
    const skills = {
      registerProvider(create) {
        captured.providers.push(create({ signal: new AbortController().signal, invalidate() {} }));
        return () => {};
      },
    };
    const tools = {
      register(def) {
        captured.tools.push(def);
        return () => {};
      },
    };
    const settings = { writable: false, documentPath: "/tmp/profile/cordis.patch.yml", configure: () => {} };
    const permissionPresets = { set: (session, name) => captured.pinned.push([session, name]) };
    const agentPresets = { composedPreset: () => "ppt-master" };
    const sessions = { get: (id) => ({ id }) };
    const webServer = { register: (route) => captured.routes.push(route) };
    Object.assign(services, { skills, tools, settings, permissionPresets, agentPresets, sessions, webServer });

    const ctx = makeCtx();
    const config = {
      python: { get: () => "" },
      skillDir: { get: () => "" }, // 自动候选：packaged = tmp/upstream/skills/ppt-master
      projectsRoot: { get: () => "workspace" },
      presetPermission: { get: () => "danger-full-access" },
    };
    indexMod.apply(ctx, config);
    assert.equal(captured.providers.length, 1, "host 注册 1 provider");
    assert.equal(captured.tools.length, 1, "host 注册 1 tool");
    assert.equal(captured.tools[0].name, "ppt_master_env");
    assert.ok(captured.provided.some(([n]) => n === "pptMaster"), "provide pptMaster 服务");
    assert.equal(captured.routes.length, 1, "/ppt-master/env 路由注册");
    assert.ok(logs.some(([lvl, m]) => lvl === "info" && m.startsWith("ppt-master caps:")), "caps 探测日志");
    const listed = await captured.providers[0].list();
    assert.equal(listed.length, 1, "packaged skill 命中（list 1 条）");
    assert.equal(listed[0].name, "ppt-master");
    assert.equal(listed[0].rank, 600);
    assert.ok(listed[0].description.length <= 500, "description ≤ 500");
    const got = await captured.providers[0].get(listed[0]);
    assert.ok(typeof got.content === "string" && got.content.length > 0, "get 返回正文");
    // 缺服务负控：空 ctx 下 apply 不抛（skills/tools 缺失只告警）
    let threw = false;
    try {
      indexMod.apply(
        { logger: { info: () => {}, warn: () => {} }, effect: (fn) => fn(), on: () => () => {}, provide: () => {}, inject: () => {}, get: () => undefined, fiber: {} },
        config,
      );
    } catch {
      threw = true;
    }
    assert.equal(threw, false, "缺服务 apply 不抛");
    // preset 半边：inject=['pptMaster']、仅 agent/inbox/claimed、缺 pptMaster no-op
    const presetMod = await import(pathToFileURL(path.join(tmp, "lib", "preset.js")).href);
    assert.deepEqual(presetMod.inject, ["pptMaster"]);
    const presetEvents = [];
    presetMod.apply({
      pptMaster: captured.provided.find(([n]) => n === "pptMaster")[1],
      effect: (fn) => fn(),
      on: (event) => {
        presetEvents.push(event);
        return () => {};
      },
    });
    assert.deepEqual(presetEvents, ["agent/inbox/claimed"]);
    let presetThrew = false;
    try {
      presetMod.apply({ effect: (fn) => fn(), on: () => () => {} });
    } catch {
      presetThrew = true;
    }
    assert.equal(presetThrew, false, "缺 pptMaster 时 preset 半边 no-op 不抛");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
