window.__ModuleLoader__.load({ id: `@local/dsh-firecrawl`, factory: require => {
  var module = { exports: {} }; var exports = module.exports;
  let jsx = require("react/jsx-runtime");
  let prim = require("@deepseek-ai/dsh-client-ui-primitives/client");

  const NS = `plugins.firecrawlConfig`;
  const zh = {
    title: `Firecrawl 搜索与抓取`,
    description: `配置 Firecrawl 搜索/抓取实例的接入地址、密钥与超时。`,
    apiUrl: `实例地址 (apiUrl)`,
    apiUrlHint: `如 http://firecrawl-host:3002；留空回退环境变量 FIRECRAWL_URL。`,
    apiKey: `API 密钥 (apiKey)`,
    apiKeyHint: `留空保持不变；自建无鉴权实例可留空。输入的新值只写入不回显。`,
    timeout: `单请求超时 (ms)`,
    timeoutHint: `单次 Firecrawl HTTP 请求预算，默认 30000。`,
    crawlTimeout: `爬取总超时 (ms)`,
    crawlTimeoutHint: `整站爬取轮询总预算，默认 120000。`,
    pollInterval: `爬取轮询间隔 (ms)`,
    pollIntervalHint: `轮询间隔，默认 2000。`,
    maxSnippetChars: `摘要截断字符数`,
    maxSnippetCharsHint: `web_search 来源摘要上限，默认 600。`,
    overridden: `已覆盖`, reset: `恢复默认`, readOnly: `本部署设置为只读。`, unavailable: `该插件当前未加载，暂时无法配置。`,
    save: `保存`, saving: `保存中…`, saveFailed: `本部署未接受这些值，已保留供你修改。`, invalidNumber: `请填数字；留空表示使用默认值。`,
    keyConfigured: `已配置`, keyUnset: `未配置`, keyState: `密钥状态`,
  };
  const en = {
    title: `Firecrawl search and scraping`,
    description: `Configure the Firecrawl search/scrape instance endpoint, API key, and timeouts.`,
    apiUrl: `Instance URL (apiUrl)`,
    apiUrlHint: `Example: http://firecrawl-host:3002. Leave blank to fall back to the FIRECRAWL_URL environment variable.`,
    apiKey: `API key (apiKey)`,
    apiKeyHint: `Leave blank to keep the current key; self-hosted instances without auth may stay blank. New values are write-only and never echoed.`,
    timeout: `Request timeout (ms)`,
    timeoutHint: `Per-request Firecrawl HTTP budget, default 30000.`,
    crawlTimeout: `Crawl timeout (ms)`,
    crawlTimeoutHint: `Overall crawl polling budget, default 120000.`,
    pollInterval: `Crawl poll interval (ms)`,
    pollIntervalHint: `Interval between crawl polls, default 2000.`,
    maxSnippetChars: `Snippet length cap (chars)`,
    maxSnippetCharsHint: `Maximum source snippet length for web_search, default 600.`,
    overridden: `Overridden`, reset: `Reset to default`, readOnly: `This deployment stores settings read-only.`, unavailable: `This plugin is not loaded, so it cannot be configured right now.`,
    save: `Save`, saving: `Saving…`, saveFailed: `The deployment did not accept these values; they were left for you to correct.`, invalidNumber: `Enter a number, or leave blank to use the default.`,
    keyConfigured: `Configured`, keyUnset: `Not configured`, keyState: `Key status`,
  };
  function formLabels(t) {
    return {
      unavailable: t(`unavailable`), readOnly: t(`readOnly`), saveFailed: t(`saveFailed`),
      save: t(`save`), saving: t(`saving`),
    };
  }

  function FirecrawlCard(props) {
    const { t, view, edit, resetField, save, discard } = props;
    const state = props.useFirecrawlCard(s => s);
    if (view === `summary`) return t(`description`);
    const disabled = !state.writable;
    const f = state.fields;
    const num = (id, key, labelKey, hintKey) => jsx.jsx(prim.SettingsValueField, {
      id: `plugin-config-firecrawl-` + id, label: t(labelKey), hint: t(hintKey),
      overriddenLabel: t(`overridden`), resetLabel: t(`reset`), invalidLabel: t(`invalidNumber`), numeric: true, disabled,
      text: f[key].text, overridden: f[key].overridden, invalid: f[key].invalid,
      onEdit: text => edit(key, text), onReset: () => resetField(key),
    });
    return jsx.jsxs(prim.SettingsForm, { labels: formLabels(t), state, onSave: save, onDiscard: discard, children: [
      jsx.jsx(prim.SettingsValueField, {
        id: `plugin-config-firecrawl-apiUrl`, label: t(`apiUrl`), hint: t(`apiUrlHint`),
        overriddenLabel: t(`overridden`), resetLabel: t(`reset`), invalidLabel: t(`invalidNumber`), disabled,
        text: f.apiUrl.text, overridden: f.apiUrl.overridden, invalid: f.apiUrl.invalid,
        onEdit: text => edit(`apiUrl`, text), onReset: () => resetField(`apiUrl`),
      }),
      jsx.jsx(prim.SettingsSecretField, {
        id: `plugin-config-firecrawl-apiKey`, label: t(`apiKey`), hint: t(`apiKeyHint`),
        text: f.apiKey.text, disabled, configured: state.apiKeyConfigured,
        stateLabel: state.apiKeyConfigured ? t(`keyConfigured`) : t(`keyUnset`),
        onEdit: text => edit(`apiKey`, text),
      }),
      num(`timeout`, `timeout`, `timeout`, `timeoutHint`),
      num(`crawlTimeout`, `crawlTimeout`, `crawlTimeout`, `crawlTimeoutHint`),
      num(`pollInterval`, `pollInterval`, `pollInterval`, `pollIntervalHint`),
      num(`maxSnippetChars`, `maxSnippetChars`, `maxSnippetChars`, `maxSnippetCharsHint`),
    ] });
  }

  class FirecrawlCardController {
    constructor(scope, describe) {
      this.scope = scope;
      this.describe = describe;
      this.form = new prim.SettingsFormModel(scope,
        [prim.settingsTextField(`apiUrl`), prim.settingsNumberField(`timeout`), prim.settingsNumberField(`crawlTimeout`),
         prim.settingsNumberField(`pollInterval`), prim.settingsNumberField(`maxSnippetChars`)],
        [{ field: `apiKey`, write: text => scope.set(`apiKey`, text) }]);
      this.store = this.form.bind(() => this.projection());
    }
    projection() {
      const ns = this.describe()?.getSnapshot()?.view?.namespaces?.find(n => n.ns === `firecrawl`);
      const secret = ns?.secrets?.find(s => s.path.length === 1 && s.path[0] === `apiKey`);
      return {
        ...this.form.shell(),
        fields: {
          apiUrl: this.form.field(`apiUrl`), apiKey: this.form.field(`apiKey`),
          timeout: this.form.field(`timeout`), crawlTimeout: this.form.field(`crawlTimeout`),
          pollInterval: this.form.field(`pollInterval`), maxSnippetChars: this.form.field(`maxSnippetChars`),
        },
        apiKeyConfigured: secret ? secret.set : false,
      };
    }
    inject() { return { hooks: { firecrawlCard: this.store }, ...this.form.actions() }; }
    dispose() { this.form.dispose(); }
  }

  const inject = [`slots`, `locale`, `configForms`];
  function apply(ctx) {
    const t = ctx.locale.bind(NS);
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), `firecrawl: dictionaries`);
    const card = new FirecrawlCardController(ctx.configForms.get(`firecrawl`), () => ctx.configForms.describe());
    ctx.effect(() => () => card.dispose(), `firecrawl: form subscription`);
    ctx.effect(() => ctx.slots.inject(`plugins.row.config`, () => ctx.slots.register({
      name: `plugins.row.config`,
      key: `@local/dsh-firecrawl#firecrawl`,
      locale: NS,
      inject: () => card.inject(),
    }, FirecrawlCard)), `firecrawl: row config page`);
  }
  exports.inject = inject; exports.apply = apply;
  return module.exports;
}});
