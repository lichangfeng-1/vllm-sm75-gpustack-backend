// PANEL-v32（Q173/Q174）：设置→模型接入＝配置卡片（model-card）唯一增删改入口。
// 契约：配置卡片编辑表单（手动保存；保存即校验 GET {baseUrl}/models，失败不覆盖旧值）；
// 删旧「还原默认/从引擎获取/探针默认只读卡」按钮；全局唯一默认；API Key 只写不读（留空沿用）；
// 备注＝探针启动参数模板（可改，另给「恢复自动生成」）；旧 model-connection 由服务端迁移（不丢）。
// PANEL-v34（Q187 R7）：编辑表单 UI 重做——两列对齐分组/统一输入宽/备注与复选全宽/模型单一控件（输入＋校验结果 datalist）/
// 「是否默认」带标签/按钮成组不裁切/说明全文可读（DSH 风格，随 --ui-fs 缩放）。
export function mountModelConnections(host, { api, onChanged } = {}) {
  const document = host.ownerDocument;
  const el = (tag, text = "", cls = "") => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const makeInput = (type, placeholder = "", maxLength = 0) => {
    const node = document.createElement("input");
    node.type = type;
    if (placeholder) node.placeholder = placeholder;
    if (maxLength) node.maxLength = maxLength;
    node.autocomplete = type === "password" ? "new-password" : "off";
    node.spellcheck = false;
    return node;
  };
  const field = (caption, control, extraClass = "") => {
    const label = el("label", "", "api-access-field" + (extraClass ? " " + extraClass : ""));
    label.append(el("span", caption), control);
    return label;
  };
  // 带文字标签的复选框行（Q187：复选不孤悬；18px 图标随 --ui-fs，文字可折行不裁切）。
  const checkRow = (caption, checked = false, extraClass = "") => {
    const input = makeInput("checkbox");
    input.checked = checked;
    const row = el("label", "", "api-access-check" + (extraClass ? " " + extraClass : ""));
    row.append(input, el("span", caption));
    return { row, input };
  };
  const formatTime = (value) => {
    if (!Number.isFinite(value)) return "未校验";
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? "未校验" : date.toLocaleString("zh-CN", { hour12: false });
  };

  let cards = [];
  let defaultCardId = null;
  let cardDefault = { available: false, reason: "unconfigured" };
  let editingId = "";
  const status = el("p", "", "help api-access-status");
  status.setAttribute("role", "status");
  const list = el("div", "", "model-connection-list");
  // Q189 D3：默认卡已由卡片列表「· 默认」/「已是默认」标识，此处仅在未配置时给空态提示（去重）。
  const activeLine = el("p", "未配置：去设置→模型接入填写", "api-access-status model-access-active");

  const idInput = makeInput("text", "如 gw-prod（小写字母/数字/连字符；新建可留空自动生成）", 48);
  const nameInput = makeInput("text", "卡片名称（如 生产 GPUStack）", 64);
  const apiSelect = document.createElement("select");
  apiSelect.setAttribute("aria-label", "API 协议");
  // 4 协议标签对齐 DSH 模型设置 UI（PROTOCOL_LABEL_KEYS）；配置卡片默认 openai-completions。
  const API_OPTIONS = [
    ["OpenAI Chat Completions", "openai-completions"],
    ["OpenAI Responses", "openai-responses"],
    ["Anthropic Messages", "anthropic-messages"],
    ["Gemini API", "google-generative-ai"],
  ];
  const API_LABELS = Object.fromEntries(API_OPTIONS.map(([label, value]) => [value, label]));
  for (const [label, value] of API_OPTIONS) apiSelect.append(new Option(label, value));
  const baseUrlInput = makeInput("text", "http://<GPUStack 地址>:端口/v1");
  const keyInput = makeInput("password", "留空则沿用已保存 Key（不回显）；无鉴权可留空");
  const clearKeyRow = checkRow("清除已保存的 API Key", false);
  const clearKey = clearKeyRow.input;
  const keyTools = el("div", "", "api-access-key-tools");
  keyTools.append(clearKeyRow.row);
  const keyField = el("div", "", "api-access-field api-access-full");
  keyField.append(el("span", "API Key（只写，不回显）"), keyInput, keyTools);
  // 模型＝单一控件：文本输入（可手输）＋校验结果 datalist 下拉（不重复堆叠文本框＋下拉）。
  const modelInput = makeInput("text", "模型/路由名（保存前校验端点 /v1/models 列表）", 200);
  const modelOptions = document.createElement("datalist");
  modelOptions.id = "sm75ModelOptions";
  if (typeof modelInput.setAttribute === "function") modelInput.setAttribute("list", "sm75ModelOptions");
  const probeBtn = el("button", "校验并拉取模型", "secondary btn-secondary");
  probeBtn.type = "button";
  const modelRow = el("div", "", "api-access-model-row");
  modelRow.append(modelInput, modelOptions, probeBtn);
  const modelField = el("div", "", "api-access-field api-access-full");
  modelField.append(el("span", "模型（可输入；校验后可从下拉选择）"), modelRow);
  const noteInput = document.createElement("textarea");
  noteInput.rows = 3;
  noteInput.placeholder = "备注（可改；保存为空则记录名回退模型名）";
  noteInput.setAttribute("aria-label", "备注");
  const noteAutoRow = checkRow("备注自动生成（探针启动参数模板：TP/EP/DCP/DP · 量化 · KV · 模型 · 内存频率）", true);
  const noteAuto = noteAutoRow.input;
  const noteField = el("div", "", "api-access-field api-access-full");
  noteField.append(el("span", "备注（记录名＝时间 · 备注 · 题包/并发）"), noteInput, noteAutoRow.row);
  const defaultRow = checkRow("设为默认卡片（是否默认使用本卡；全局唯一）", false, "api-access-full");
  const defaultCheck = defaultRow.input;
  const autoNoteBtn = el("button", "恢复自动生成");
  autoNoteBtn.type = "button";
  const saveBtn = el("button", "保存配置卡片");
  saveBtn.type = "button";
  const newBtn = el("button", "新建卡片");
  newBtn.type = "button";
  const actions = el("div", "", "actions api-access-full");
  actions.append(saveBtn, autoNoteBtn, newBtn);
  const formTitle = el("h3", "新建配置卡片");
  const form = el("form", "", "api-access-panel");
  form.addEventListener("submit", (event) => event.preventDefault());
  form.append(
    formTitle,
    field("卡片 ID（可选）", idInput),
    field("卡片名称", nameInput),
    field("API 协议", apiSelect),
    field("Base URL（含 /v1）", baseUrlInput),
    keyField,
    modelField,
    noteField,
    defaultRow.row,
    actions,
  );
  host.append(
    el(
      "p",
      "配置卡片是模型接入（快速会话 / 3 个测试页 / 工作台）的唯一入口：保存前会校验地址与模型，失败不覆盖旧配置；API Key 只写不读（留空沿用）。",
      "help api-access-status",
    ),
    activeLine,
    list,
    form,
    status,
  );

  const renderActive = () => {
    if (cardDefault && cardDefault.available) {
      activeLine.textContent = "";
      activeLine.hidden = true;
    } else {
      activeLine.hidden = false;
      activeLine.textContent = "未配置：去设置→模型接入填写";
    }
  };
  const renderCards = () => {
    list.replaceChildren();
    if (!cards.length) {
      list.append(el("p", "尚无配置卡片。填写下方表单并保存（保存前会校验模型端点）；未配置时测试与快速会话显示「未配置：去设置→模型接入填写」。", "help api-access-status"));
      return;
    }
    for (const card of cards) {
      const box = el("div", "", "model-connection-card" + (card.isDefault ? " model-default-card" : ""));
      const title = el(
        "strong",
        (card.name && card.name !== card.id ? card.name + "（" + card.id + "）" : card.id) + (card.isDefault ? " · 默认" : ""),
      );
      box.append(
        title,
        el(
          "p",
          (API_LABELS[card.api] || card.api || "openai-completions") + " · " + (card.baseUrl || "") + " · 模型 " +
            (card.model || "未设置") + " · " + (card.hasKey ? "已存 Key" : "未设 Key") + " · 校验：" +
            (card.validateState === "valid" ? "通过" : card.validateState === "migrated" ? "旧连接迁移（待重新校验）" : "未校验") +
            (card.validatedAt ? "（" + formatTime(card.validatedAt) + "）" : ""),
          "help api-access-status",
        ),
        el("p", "备注：" + (card.note || "（空，记录名回退模型名）") + (card.noteAuto ? " · 自动生成" : " · 手动"), "help api-access-status"),
      );
      const row = el("div", "", "actions");
      const defBtn = el("button", card.isDefault ? "已是默认" : "设为默认");
      defBtn.type = "button";
      defBtn.disabled = !!card.isDefault;
      defBtn.onclick = async () => {
        defBtn.disabled = true;
        try {
          const data = await api("/console-api/model-access", { action: "set_default_card", id: card.id });
          applyState(data);
          status.textContent = "已设为默认卡片：" + (card.name || card.id);
          if (typeof onChanged === "function") onChanged();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          defBtn.disabled = !!card.isDefault;
        }
      };
      const editBtn = el("button", "编辑");
      editBtn.type = "button";
      editBtn.onclick = () => edit(card);
      const autoBtn = el("button", "恢复自动生成");
      autoBtn.type = "button";
      autoBtn.onclick = async () => {
        autoBtn.disabled = true;
        try {
          const data = await api("/console-api/model-access", { action: "auto_note_card", id: card.id });
          applyState(data);
          if (editingId === card.id) noteInput.value = (data.saved && data.saved.note) || "";
          status.textContent = "已恢复自动生成备注：" + ((data.saved && data.saved.note) || "（探针暂无启动参数，保持为空）");
          if (typeof onChanged === "function") onChanged();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          autoBtn.disabled = false;
        }
      };
      const delBtn = el("button", "删除");
      delBtn.type = "button";
      delBtn.onclick = async () => {
        delBtn.disabled = true;
        try {
          const data = await api("/console-api/model-access", { action: "delete_card", id: card.id });
          applyState(data);
          status.textContent = "已删除配置卡片 " + card.id;
          if (editingId === card.id) clearForm();
          if (typeof onChanged === "function") onChanged();
        } catch (error) {
          status.textContent = error.message;
        } finally {
          delBtn.disabled = false;
        }
      };
      row.append(defBtn, editBtn, autoBtn, delBtn);
      box.append(row);
      list.append(box);
    }
  };
  function clearForm() {
    editingId = "";
    idInput.value = "";
    idInput.disabled = false;
    nameInput.value = "";
    apiSelect.value = "openai-completions";
    baseUrlInput.value = "";
    keyInput.value = "";
    clearKey.checked = false;
    modelInput.value = "";
    modelOptions.replaceChildren();
    noteInput.value = "";
    noteAuto.checked = true;
    defaultCheck.checked = cards.length === 0;
    defaultCheck.disabled = false;
    formTitle.textContent = "新建配置卡片";
  }
  function edit(card) {
    editingId = card.id;
    idInput.value = card.id;
    idInput.disabled = true;
    nameInput.value = card.name || "";
    apiSelect.value = card.api || "openai-completions";
    baseUrlInput.value = card.baseUrl || "";
    keyInput.value = "";
    clearKey.checked = false;
    modelInput.value = card.model || "";
    modelOptions.replaceChildren(...(Array.isArray(card.models) ? card.models : [card.model]).filter(Boolean).map((m) => new Option(m, m)));
    noteInput.value = card.note || "";
    noteAuto.checked = card.noteAuto !== false;
    defaultCheck.checked = !!card.isDefault;
    defaultCheck.disabled = !!card.isDefault;
    formTitle.textContent = "编辑配置卡片：" + card.id;
    status.textContent = "正在编辑 " + card.id + (card.hasKey ? "（已保存 Key；留空沿用）" : "");
  }
  const applyState = (data) => {
    const d = data && typeof data === "object" ? data : {};
    cards = Array.isArray(d.cards) ? d.cards : [];
    defaultCardId = d.defaultCardId || null;
    cardDefault = d.cardDefault && typeof d.cardDefault === "object"
      ? d.cardDefault
      : { available: false, reason: "unconfigured" };
    renderCards();
    renderActive();
  };
  const load = async () => {
    status.textContent = "正在读取模型接入…";
    try {
      const data = await api("/console-api/model-access");
      applyState(data);
      status.textContent = "";
      return data;
    } catch (error) {
      status.textContent = error.message;
      return null;
    }
  };
  probeBtn.onclick = async () => {
    probeBtn.disabled = true;
    try {
      const data = await api("/console-api/model-access", {
        action: "probe_card",
        id: editingId || idInput.value.trim(),
        api: apiSelect.value,
        baseUrl: baseUrlInput.value.trim(),
        apiKey: keyInput.value,
      });
      const models = Array.isArray(data.models) ? data.models : [];
      modelOptions.replaceChildren(...models.map((m) => new Option(m, m)));
      if (!modelInput.value.trim() && models[0]) modelInput.value = models[0];
      status.textContent = "校验通过：发现 " + models.length + " 个模型（可从下拉选择）";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      probeBtn.disabled = false;
    }
  };
  autoNoteBtn.onclick = async () => {
    const id = editingId || idInput.value.trim();
    if (!id) {
      status.textContent = "恢复自动生成需先保存或选择一张已有卡片";
      return;
    }
    autoNoteBtn.disabled = true;
    try {
      const data = await api("/console-api/model-access", { action: "auto_note_card", id });
      applyState(data);
      noteInput.value = (data.saved && data.saved.note) || "";
      noteAuto.checked = true;
      status.textContent = "已恢复自动生成备注：" + ((data.saved && data.saved.note) || "（探针暂无启动参数，保持为空）");
      if (typeof onChanged === "function") onChanged();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      autoNoteBtn.disabled = false;
    }
  };
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const data = await api("/console-api/model-access", {
        action: "save_card",
        card: {
          id: editingId || idInput.value.trim() || undefined,
          name: nameInput.value.trim(),
          api: apiSelect.value,
          baseUrl: baseUrlInput.value.trim(),
          apiKey: keyInput.value,
          clearKey: clearKey.checked,
          model: modelInput.value.trim(),
          note: noteInput.value,
          noteAuto: noteAuto.checked,
          isDefault: defaultCheck.checked,
        },
      });
      applyState(data);
      const saved = data.saved || {};
      editingId = saved.id || editingId;
      if (editingId) {
        idInput.value = editingId;
        idInput.disabled = true;
      }
      keyInput.value = "";
      defaultCheck.checked = !!saved.isDefault;
      defaultCheck.disabled = !!saved.isDefault;
      status.textContent = "已保存并校验配置卡片 " + (saved.id || "") + "（" + (saved.model || "") + "）";
      if (typeof onChanged === "function") onChanged();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saveBtn.disabled = false;
    }
  };
  newBtn.onclick = () => {
    clearForm();
    status.textContent = "新建配置卡片";
  };
  return { load, clear: clearForm };
}
