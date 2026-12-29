window.__ModuleLoader__.load({ id: `@local/dsh-mineru`, factory: require => {
  var module = { exports: {} }; var exports = module.exports;
  let jsx = require("react/jsx-runtime");
  let prim = require("@deepseek-ai/dsh-client-ui-primitives/client");

  const NS = `plugins.mineruConfig`;
  const zh = {
    title: `MinerU 文档解析`,
    description: `配置 MinerU 文档解析服务的接入地址、超时与结果目录。`,
    apiUrl: `实例地址 (apiUrl)`,
    apiUrlHint: `如 http://mineru-host:8000；留空回退环境变量 MINERU_URL。`,
    timeout: `任务总超时 (ms)`,
    timeoutHint: `等待解析任务完成的最长时间，默认 600000。`,
    requestTimeout: `单请求超时 (ms)`,
    requestTimeoutHint: `单次 MinerU HTTP 请求预算，默认 60000。`,
    outputDir: `结果目录 (outputDir)`,
    outputDirHint: `容器内可写的绝对路径，如 /dsh/workspace/mineru-results；留空使用 /tmp/mineru-results（容器重建即丢）。`,
    overridden: `已覆盖`, reset: `恢复默认`, readOnly: `本部署设置为只读。`, unavailable: `该插件当前未加载，暂时无法配置。`,
    save: `保存`, saving: `保存中…`, saveFailed: `本部署未接受这些值，已保留供你修改。`, invalidNumber: `请填数字；留空表示使用默认值。`,
  };
  const en = {
    title: `MinerU document parsing`,
    description: `Configure the MinerU parsing service endpoint, timeouts, and result directory.`,
    apiUrl: `Instance URL (apiUrl)`,
    apiUrlHint: `Example: http://mineru-host:8000. Leave blank to fall back to the MINERU_URL environment variable.`,
    timeout: `Task timeout (ms)`,
    timeoutHint: `How long to wait for a parse task to finish, default 600000.`,
    requestTimeout: `Request timeout (ms)`,
    requestTimeoutHint: `Per-request MinerU HTTP budget, default 60000.`,
    outputDir: `Output directory (outputDir)`,
    outputDirHint: `Writable absolute path inside the container, e.g. /dsh/workspace/mineru-results; leave blank to use /tmp/mineru-results (lost when the container is recreated).`,
    overridden: `Overridden`, reset: `Reset to default`, readOnly: `This deployment stores settings read-only.`, unavailable: `This plugin is not loaded, so it cannot be configured right now.`,
    save: `Save`, saving: `Saving…`, saveFailed: `The deployment did not accept these values; they were left for you to correct.`, invalidNumber: `Enter a number, or leave blank to use the default.`,
  };
  function formLabels(t) {
    return {
      unavailable: t(`unavailable`), readOnly: t(`readOnly`), saveFailed: t(`saveFailed`),
      save: t(`save`), saving: t(`saving`),
    };
  }

  function MineruCard(props) {
    const { t, view, edit, resetField, save, discard } = props;
    const state = props.useMineruCard(s => s);
    if (view === `summary`) return t(`description`);
    const disabled = !state.writable;
    const f = state.fields;
    const field = (id, key, labelKey, hintKey, numeric) => jsx.jsx(prim.SettingsValueField, {
      id: `plugin-config-mineru-` + id, label: t(labelKey), hint: t(hintKey),
      overriddenLabel: t(`overridden`), resetLabel: t(`reset`), invalidLabel: t(`invalidNumber`),
      numeric: numeric === true, disabled,
      text: f[key].text, overridden: f[key].overridden, invalid: f[key].invalid,
      onEdit: text => edit(key, text), onReset: () => resetField(key),
    });
    return jsx.jsxs(prim.SettingsForm, { labels: formLabels(t), state, onSave: save, onDiscard: discard, children: [
      field(`apiUrl`, `apiUrl`, `apiUrl`, `apiUrlHint`, false),
      field(`timeout`, `timeout`, `timeout`, `timeoutHint`, true),
      field(`requestTimeout`, `requestTimeout`, `requestTimeout`, `requestTimeoutHint`, true),
      field(`outputDir`, `outputDir`, `outputDir`, `outputDirHint`, false),
    ] });
  }

  class MineruCardController {
    constructor(scope) {
      this.scope = scope;
      this.form = new prim.SettingsFormModel(scope,
        [prim.settingsTextField(`apiUrl`), prim.settingsNumberField(`timeout`),
         prim.settingsNumberField(`requestTimeout`), prim.settingsTextField(`outputDir`)]);
      this.store = this.form.bind(() => this.projection());
    }
    projection() {
      return {
        ...this.form.shell(),
        fields: {
          apiUrl: this.form.field(`apiUrl`), timeout: this.form.field(`timeout`),
          requestTimeout: this.form.field(`requestTimeout`), outputDir: this.form.field(`outputDir`),
        },
      };
    }
    inject() { return { hooks: { mineruCard: this.store }, ...this.form.actions() }; }
    dispose() { this.form.dispose(); }
  }

  const inject = [`slots`, `locale`, `configForms`];
  function apply(ctx) {
    const t = ctx.locale.bind(NS);
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), `mineru: dictionaries`);
    const card = new MineruCardController(ctx.configForms.get(`mineru`));
    ctx.effect(() => () => card.dispose(), `mineru: form subscription`);
    ctx.effect(() => ctx.slots.inject(`plugins.row.config`, () => ctx.slots.register({
      name: `plugins.row.config`,
      key: `@local/dsh-mineru#mineru`,
      locale: NS,
      inject: () => card.inject(),
    }, MineruCard)), `mineru: row config page`);
  }
  exports.inject = inject; exports.apply = apply;
  return module.exports;
}});
