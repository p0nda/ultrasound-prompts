import { selectAnalysisModel } from './analysisModel.js';
import { getModelSummary, evaluationLabel, caseEvaluationLabel, modelIssues } from './evaluationState.js';
// 院内模型报告生成测试平台 —— 前端逻辑
import { renderGatePanel, needsGateReview } from './gateView.js';

const state = {
  models: [],
  templates: [],
  reportBatches: [],
  voiceBatches: [],
  voiceTemplates: [],
  editingVoiceTemplateId: '',
  voiceTemplateDirty: false,
  runs: [],
  scenarios: null,
  promptSchemes: [],
  editingSchemeId: '',
  schemeDirty: false,
  uploadToken: '',
  uploadSheets: [],
  uploadSheetIndex: 0,
  // 语音直跑（导入原始语音文本 + 正式报告）
  directBatches: [],
  directUploadToken: '',
  directUploadSheets: [],
  directUploadSheetIndex: 0,
  directUploadHeaders: [],
  directRunId: '',
  directTimer: null,
  currentRun: null,
  overview: null,
  detailRunId: '',
  voiceTimer: null,
  runTimer: null,
  activeView: 'reports',
  onlyIssues: false,
  // 对比分析的数据来源：'run'（测试记录） / 'import'（导入记录）
  compareSource: 'run',
  compareImports: [],
  cmpImportModels: [],
  cmpImportDefaultModelId: '',
  cmpImportToken: '',
  cmpImportFilename: '',
  cmpImportSheetIndex: 0,
  currentCompareImport: null,
  // 导入记录分析是否在跑：渲染结果时靠它判断「续跑」按钮能不能显示
  cmpImportRunning: false,
  // 门禁模式下的效果筛选：'all' | '有改进' | '无明显变化' | '变差' | '无法判断'
  gateVerdict: 'all'
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function showMessage(selector, text, type = '') {
  const box = $(selector);
  if (!box) return;
  box.textContent = text || '';
  box.className = `message${type ? ` ${type}` : ''}`;
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      headers: options.body instanceof FormData ? undefined : { 'content-type': 'application/json' },
      ...options
    });
  } catch {
    // fetch 直接抛错 = 请求根本没送达服务（服务未启动 / 已退出 / 地址不对）
    markOffline();
    throw new Error('服务未连接：请双击项目目录里的「启动服务.command」启动服务，并确认地址是 http://127.0.0.1:3000');
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!response.ok) {
    throw new Error(data?.error || `请求失败（${response.status}）`);
  }
  return data;
}

/** 网络层失败时，立刻把顶部状态与提示条切到「服务未连接」 */
function markOffline() {
  const pill = $('#healthStatus');
  if (pill) {
    pill.textContent = '服务未连接';
    pill.classList.remove('ok');
    pill.classList.add('warn');
  }
  if (location.protocol !== 'file:') $('#offlineNotice')?.classList.remove('hidden');
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function formatShortTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = n => String(n).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ============================== 视图切换 ==============================

const VIEW_META = {
  reports: {
    title: '导入院内历史报告',
    desc: '上传医院已完成的超声报告（Excel），系统会解析每一个工作表与列，供你指定哪一列是最终报告正文。'
  },
  voice: {
    title: '生成口述样例',
    desc: '按口述规则把院内报告反向生成为"医生现场口述（语音转写文本）"，并保留原始报告作为对照。'
  },
  scenarios: {
    title: '提示词场景配置',
    desc: '按名称管理多套提示词方案，每套包含语音修正与报告生成提示词，并可分别绑定院内模板。测试时选择方案，历史版本独立保留。'
  },
  direct: {
    title: '语音直跑测试',
    desc: '导入真实的「原始语音转写文本 + 正式发布报告」，选好院内模板、两套提示词与模型，直接跑出提示词生成的报告，并与正式报告逐条对比。'
  },
  runs: {
    title: '批量测试',
    desc: '选择口述批次、提示词方案和评测模型，先跑院内双场景，再自动评测并统计问题。'
  },
  compare: {
    title: '对比分析',
    desc: '与院内正确报告逐条对比，判断问题归属场景一（语音修正）还是场景二（报告生成）。'
  },
  history: {
    title: '历史记录',
    desc: '所有测试记录、口述样例与历史报告批次都保存在本机，重启服务、关闭浏览器都不会丢失。'
  },
  models: {
    title: '模型配置',
    desc: '支持 OpenAI 兼容接口与院内 Copilot 直连（/api/v1/copilot/prompt）两种类型。',
    badge: '密钥本机保存'
  },
  templates: {
    title: '院内报告模板',
    desc: '维护院内标准报告模板，供场景二 {templateInfo} 动态绑定。'
  },
  harness: {
    title: '提示词 & Harness 推理快测',
    desc: '直接基于 manifest.json 活跃版本（或同步方案）做 Schema 校验、单句推理快测与临床断言检查。'
  }
};

function switchView(view) {
  state.activeView = view;
  $$('.lab-view').forEach(section => section.classList.add('hidden'));
  $(`#view-${view}`)?.classList.remove('hidden');
  $$('[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === view));
  const meta = VIEW_META[view];
  if (meta) {
    $('#pageTitle').textContent = meta.title;
    $('#pageDesc').textContent = meta.desc;
  }
  const badge = $('#pageBadge');
  if (badge) {
    if (meta?.badge) {
      badge.textContent = meta.badge;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
  // 进入对比分析时若还没加载过记录，自动加载第一条，避免表格空白
  //（当前停在「导入记录」来源时不要去拉测试记录，否则会把用户切回测试记录视图）
  if (view === 'compare' && state.compareSource !== 'import' && !state.currentRun) {
    loadCompare().catch(() => {});
  }
  // 进入语音直跑时，若这一轮已经跑过，把汇总表拉回来
  if (view === 'direct' && state.directRunId) {
    loadDirectRun(state.directRunId).catch(() => {});
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function initNav() {
  $$('[data-view]').forEach(el => {
    el.addEventListener('click', event => {
      event.preventDefault();
      switchView(el.dataset.view);
    });
  });
}

// ============================== 健康检查 ==============================

async function checkHealth() {
  const pill = $('#healthStatus');
  const isFileProtocol = location.protocol === 'file:';
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) throw new Error('health check failed');
    pill.textContent = '服务正常';
    pill.classList.remove('warn');
    pill.classList.add('ok');
    $('#fileModeNotice').classList.add('hidden');
    $('#offlineNotice').classList.add('hidden');
  } catch {
    pill.textContent = '服务未连接';
    pill.classList.remove('ok');
    pill.classList.add('warn');
    // 用 file:// 打开时是脚本被拦截/地址不对；否则是服务没起来（被回收或没启动）
    $('#fileModeNotice').classList.toggle('hidden', !isFileProtocol);
    $('#offlineNotice').classList.toggle('hidden', isFileProtocol);
  }
}

// ============================== 模型配置 ==============================

async function loadModels() {
  const data = await api('/api/models');
  state.models = data.models || [];
  renderModels();
  fillModelSelects();
}

function adapterShortTag(adapter) {
  if (adapter === 'copilot') return '院内Copilot';
  if (adapter === 'codebuddy') return 'WorkBuddy';
  return 'OpenAI';
}

function renderModels() {
  const tbody = $('#modelTable tbody');
  tbody.innerHTML = state.models.map(model => {
    const isCopilot = (model.adapter || 'openai') === 'copilot';
    const typeTag = isCopilot
      ? '<span class="tag s2">院内 Copilot</span>'
      : (model.adapter === 'codebuddy'
        ? '<span class="tag s2">WorkBuddy</span>'
        : '<span class="tag ok">OpenAI</span>');
    const detail = isCopilot
      ? `SOID: ${escapeHtml(model.hospitalSOID || '未填')} ｜ user: ${escapeHtml(model.wxUserId || '-')}`
      : escapeHtml(model.model);
    return `
    <tr>
      <td>${escapeHtml(model.name)}</td>
      <td>${typeTag}</td>
      <td class="muted-cell">${escapeHtml(model.baseUrl)}</td>
      <td class="muted-cell">${detail}</td>
      <td class="muted-cell">${isCopilot ? '—' : escapeHtml(model.apiKey)}</td>
      <td>${escapeHtml(model.timeoutMs)} ms</td>
      <td>${model.enabled ? '<span class="badge">启用</span>' : '<span class="badge high">停用</span>'}</td>
      <td class="row-actions">
        <button type="button" data-edit-model="${model.id}">编辑</button>
        <button type="button" data-del-model="${model.id}" class="secondary">删除</button>
      </td>
    </tr>
  `;
  }).join('') || '<tr><td colspan="8" class="empty-text">还没有模型，请先新增一个</td></tr>';

  tbody.querySelectorAll('[data-edit-model]').forEach(btn => btn.addEventListener('click', () => editModel(btn.dataset.editModel)));
  tbody.querySelectorAll('[data-del-model]').forEach(btn => btn.addEventListener('click', () => deleteModel(btn.dataset.delModel)));
}

function fillModelSelects() {
  const enabled = state.models.filter(m => m.enabled);
  const options = enabled
    .map(model => {
      const tag = adapterShortTag(model.adapter || 'openai');
      return `<option value="${model.id}">[${tag}] ${escapeHtml(model.name)}</option>`;
    })
    .join('');
  // 没有历史选择时优先落到 WorkBuddy 通道（院内网关额度用尽时仍可用），否则取第一个启用的模型
  const preferred = enabled.find(m => m.adapter === 'codebuddy') || enabled[0];
  for (const id of ['#voiceModel', '#scenario1Model', '#scenario2Model', '#directS1Model', '#directS2Model', '#quickModelSelect']) {
    const select = $(id);
    if (!select) continue;
    const keep = select.value;
    select.innerHTML = options || '<option value="">请先配置模型</option>';
    if (!enabled.length) continue;
    select.value = enabled.some(m => m.id === keep) ? keep : (preferred?.id || '');
  }
  for (const id of ['#runAnalysisModel', '#directAnalysisModel']) {
    const select = $(id);
    if (!select) continue;
    const keep = select.value;
    select.innerHTML = '<option value="">请选择评测模型</option>' + options;
    if (state.models.some(m => m.id === keep && m.enabled)) select.value = keep;
    else {
      try { select.value = selectAnalysisModel(state.models).id; }
      catch { select.value = ''; } // 无默认模型时保留“请选择”，启动前明确校验。
    }
  }
}

function toggleAdapterFields() {
  const adapter = $('#modelAdapter')?.value || 'openai';
  const isCopilot = adapter === 'copilot';
  $('#copilotFields')?.classList.toggle('hidden', !isCopilot);
  $$('.openai-field').forEach(el => el.classList.toggle('hidden', isCopilot));
}

function editModel(id) {
  const model = state.models.find(item => item.id === id);
  if (!model) return;
  const form = $('#modelForm');
  form.id.value = model.id;
  form.name.value = model.name;
  form.adapter.value = model.adapter || 'openai';
  form.baseUrl.value = model.baseUrl;
  form.model.value = model.model;
  form.apiKey.value = '';
  form.apiSecret.value = '';
  form.authType.value = model.authType;
  form.timeoutMs.value = model.timeoutMs;
  form.maxTokens.value = model.maxTokens;
  form.temperature.value = model.temperature;
  form.thinkingLevel.value = model.thinkingLevel || '';
  form.hospitalSOID.value = model.hospitalSOID || '';
  form.traceId.value = model.traceId || '';
  form.wxUserId.value = model.wxUserId || '';
  form.wxBizCode.value = model.wxBizCode || '';
  form.wxApiKey.value = '';
  form.customHeaders.value = model.customHeaders || '';
  form.enabled.checked = !!model.enabled;
  toggleAdapterFields();
  showMessage('#modelMessage', '编辑中：留空 APIKey/APISecret 表示不修改');
}

async function deleteModel(id) {
  if (!confirm('确认删除该模型？')) return;
  await api(`/api/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
  await loadModels();
}

function initModelForm() {
  $('#modelAdapter')?.addEventListener('change', toggleAdapterFields);

  $('#modelForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    const payload = {
      id: form.id.value || undefined,
      name: form.name.value.trim(),
      adapter: form.adapter.value,
      baseUrl: form.baseUrl.value.trim(),
      model: form.model.value.trim(),
      apiKey: form.apiKey.value,
      apiSecret: form.apiSecret.value,
      authType: form.authType.value,
      timeoutMs: Number(form.timeoutMs.value),
      maxTokens: Number(form.maxTokens.value),
      temperature: Number(form.temperature.value),
      thinkingLevel: form.thinkingLevel.value,
      hospitalSOID: form.hospitalSOID.value.trim(),
      traceId: form.traceId.value.trim(),
      wxUserId: form.wxUserId.value.trim(),
      wxBizCode: form.wxBizCode.value.trim(),
      wxApiKey: form.wxApiKey.value,
      customHeaders: form.customHeaders.value,
      enabled: form.enabled.checked
    };
    try {
      await api('/api/models', { method: 'POST', body: JSON.stringify(payload) });
      showMessage('#modelMessage', '模型已保存', '');
      resetModelForm();
      await loadModels();
    } catch (error) {
      showMessage('#modelMessage', error.message, 'error');
    }
  });
  $('#resetModelForm').addEventListener('click', resetModelForm);
  toggleAdapterFields();
}

function resetModelForm() {
  const form = $('#modelForm');
  form.reset();
  form.id.value = '';
  form.timeoutMs.value = 120000;
  form.maxTokens.value = 4000;
  form.temperature.value = 0.1;
  form.wxBizCode.value = 'WiNEX_PACS';
  form.enabled.checked = true;
  toggleAdapterFields();
}

// ============================== 院内模板 ==============================

async function loadTemplates() {
  const data = await api('/api/hospital-templates');
  state.templates = data.templates || [];
  renderTemplates();
  fillTemplateSelect();
}

function snippet(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (!value) return '—';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function renderTemplates() {
  const tbody = $('#templateTable tbody');
  tbody.innerHTML = state.templates.map(tpl => `
    <tr>
      <td><div class="cell-title">${escapeHtml(tpl.name)}</div></td>
      <td class="wide-cell muted-cell">${escapeHtml(snippet(tpl.findings, 70))}</td>
      <td class="wide-cell muted-cell">${escapeHtml(snippet(tpl.conclusion, 40))}</td>
      <td class="muted-cell">${formatTime(tpl.createdAt)}</td>
      <td class="row-actions">
        <button type="button" data-edit-tpl="${tpl.id}">编辑</button>
        <button type="button" data-del-tpl="${tpl.id}" class="secondary">删除</button>
      </td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="empty-text">还没有模板</td></tr>';

  tbody.querySelectorAll('[data-edit-tpl]').forEach(btn => btn.addEventListener('click', () => {
    const tpl = state.templates.find(item => item.id === btn.dataset.editTpl);
    if (!tpl) return;
    const form = $('#templateForm');
    form.id.value = tpl.id;
    form.name.value = tpl.name;
    form.findings.value = tpl.findings || '';
    form.conclusion.value = tpl.conclusion || '';
    showMessage('#templateMessage', '编辑中：保存将更新该模板');
  }));
  tbody.querySelectorAll('[data-del-tpl]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该模板？')) return;
    await api(`/api/hospital-templates/${encodeURIComponent(btn.dataset.delTpl)}`, { method: 'DELETE' });
    await loadTemplates();
  }));
}

/** 统一填充「院内模板」下拉：场景一、场景二与语音直跑各有一处，选项相同 */
function fillTemplateSelect() {
  const options = '<option value="">（不绑定模板）</option>' + state.templates
    .map(tpl => `<option value="${tpl.id}">${escapeHtml(tpl.name)}</option>`)
    .join('');
  for (const id of ['#scenario1Template', '#scenario2Template', '#directRunTemplate', '#quickTemplateSelect']) {
    const select = $(id);
    if (!select) continue;
    const keep = select.value;
    select.innerHTML = options;
    if (keep && state.templates.some(tpl => tpl.id === keep)) select.value = keep;
  }
}

function initTemplateForm() {
  $('#templateForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    try {
      await api('/api/hospital-templates', {
        method: 'POST',
        body: JSON.stringify({
          id: form.id.value || undefined,
          name: form.name.value.trim(),
          findings: form.findings.value,
          conclusion: form.conclusion.value
        })
      });
      showMessage('#templateMessage', '模板已保存', '');
      resetTemplateForm();
      await Promise.all([loadTemplates(), loadScenarios()]);
    } catch (error) {
      showMessage('#templateMessage', error.message, 'error');
    }
  });
  $('#resetTemplateForm').addEventListener('click', resetTemplateForm);

  $('#importDttBtn').addEventListener('click', () => $('#templateDttFile').click());

  $('#templateDttFile').addEventListener('change', async () => {
    const file = $('#templateDttFile').files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('file', file);
    try {
      showMessage('#templateImportMessage', '正在解析…');
      const data = await api('/api/lab/templates/import-dtt', { method: 'POST', body: formData });
      const form = $('#templateForm');
      form.id.value = '';
      form.name.value = data.suggestedName || '';
      form.findings.value = data.findings || '';
      form.conclusion.value = data.conclusion || '';
      showMessage('#templateImportMessage', '解析成功，请确认名称后点「保存模板」', '');
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      showMessage('#templateImportMessage', error.message, 'error');
    } finally {
      $('#templateDttFile').value = '';
    }
  });
}

function resetTemplateForm() {
  const form = $('#templateForm');
  form.reset();
  form.id.value = '';
}

// ============================== Step 1 历史报告 ==============================

async function loadReportBatches() {
  const data = await api('/api/lab/reports/batches');
  state.reportBatches = data.batches || [];
  renderReportBatches();
  fillReportBatchSelect();
}

function renderReportBatches() {
  const tbody = $('#reportBatchTable tbody');
  tbody.innerHTML = state.reportBatches.map(batch => `
    <tr>
      <td>${escapeHtml(batch.name)}</td>
      <td class="muted-cell">${escapeHtml(batch.filename)}</td>
      <td>${escapeHtml(batch.reportColumn)}</td>
      <td>${batch.totalRows}</td>
      <td class="muted-cell">${formatTime(batch.createdAt)}</td>
      <td class="row-actions">
        <button type="button" data-view-report="${batch.id}">查看</button>
        <button type="button" data-del-report="${batch.id}" class="secondary">删除</button>
      </td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="empty-text">还没有导入批次</td></tr>';

  tbody.querySelectorAll('[data-view-report]').forEach(btn => btn.addEventListener('click', () => previewReportBatch(btn.dataset.viewReport)));
  tbody.querySelectorAll('[data-del-report]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该批次？')) return;
    await api(`/api/lab/reports/batches/${encodeURIComponent(btn.dataset.delReport)}`, { method: 'DELETE' });
    await loadReportBatches();
  }));
}

function fillReportBatchSelect() {
  const select = $('#voiceReportBatch');
  if (!select) return;
  select.innerHTML = state.reportBatches.map(batch => `<option value="${batch.id}">${escapeHtml(batch.name)}（${batch.totalRows} 份）</option>`).join('') || '<option value="">请先导入历史报告</option>';
}

async function previewReportBatch(id) {
  const data = await api(`/api/lab/reports/batches/${encodeURIComponent(id)}`);
  const batch = data.batch;
  const rows = (batch.reports || []).slice(0, 20).map(item => `
    <tr><td>${item.rowNumber}</td><td class="compare-cell">${escapeHtml(item.reportText)}</td></tr>
  `).join('');
  const win = window.open('', '_blank');
  win.document.write(`<title>${escapeHtml(batch.name)}</title><style>body{font-family:-apple-system,"PingFang SC",sans-serif;padding:24px;color:#162231}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d8e2ec;padding:8px;vertical-align:top;font-size:13px;white-space:pre-wrap}th{background:#f7fafc}</style><h2>${escapeHtml(batch.name)}（共 ${batch.reports.length} 份，预览前20）</h2><table><thead><tr><th>行号</th><th>报告正文</th></tr></thead><tbody>${rows}</tbody></table>`);
  win.document.close();
}

async function uploadReportFile(file) {
  if (!file) { showMessage('#reportMessage', '请先选择 Excel 文件', 'error'); return; }
  const formData = new FormData();
  formData.append('file', file);
  try {
    showMessage('#reportMessage', '正在解析…');
    const data = await api('/api/lab/reports/upload', { method: 'POST', body: formData });
    state.uploadToken = data.token;
    state.uploadSheets = data.sheets || [];
    state.uploadSheetIndex = data.sheetIndex || 0;
    $('#reportConfirmBox').classList.remove('hidden');
    $('#reportBatchName').value = `${data.filename.replace(/\.xlsx$/i, '')} ${new Date().toLocaleDateString('zh-CN')}`;
    $('#reportSheetSelect').innerHTML = state.uploadSheets.map((name, index) => `<option value="${index}"${index === state.uploadSheetIndex ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');
    applyUploadPreview(data);
    showMessage('#reportMessage', `解析成功，共 ${data.totalRows} 行，请确认报告列后入库`, '');
  } catch (error) {
    showMessage('#reportMessage', error.message, 'error');
  } finally {
    // 重置以允许重复选择同一个文件
    $('#reportFile').value = '';
  }
}

function initReportUpload() {
  const pickReportFile = () => $('#reportFile').click();

  $('#uploadReportBtn').addEventListener('click', event => {
    event.stopPropagation();
    pickReportFile();
  });

  // 点击整块拖拽区也能唤起文件选择（避开内部按钮重复触发）
  $('#reportDropzone').addEventListener('click', event => {
    if (event.target.closest('button')) return;
    pickReportFile();
  });

  $('#reportFile').addEventListener('change', () => {
    const file = $('#reportFile').files?.[0];
    if (file) uploadReportFile(file);
  });

  const dropzone = $('#reportDropzone');
  if (dropzone) {
    ['dragenter', 'dragover'].forEach(evt => dropzone.addEventListener(evt, event => {
      event.preventDefault();
      dropzone.classList.add('dragging');
    }));
    ['dragleave', 'dragend'].forEach(evt => dropzone.addEventListener(evt, () => dropzone.classList.remove('dragging')));
    dropzone.addEventListener('drop', event => {
      event.preventDefault();
      dropzone.classList.remove('dragging');
      const file = event.dataTransfer?.files?.[0];
      if (file) uploadReportFile(file);
    });
  }

  $('#reportSheetSelect').addEventListener('change', async event => {
    state.uploadSheetIndex = Number(event.target.value);
    try {
      const data = await api('/api/lab/reports/preview-sheet', {
        method: 'POST',
        body: JSON.stringify({ token: state.uploadToken, sheetIndex: state.uploadSheetIndex })
      });
      applyUploadPreview(data);
    } catch (error) {
      showMessage('#reportMessage', error.message, 'error');
    }
  });

  $('#confirmReportBtn').addEventListener('click', async () => {
    try {
      const data = await api('/api/lab/reports/confirm', {
        method: 'POST',
        body: JSON.stringify({
          token: state.uploadToken,
          sheetIndex: state.uploadSheetIndex,
          reportColumn: $('#reportColumnSelect').value,
          conclusionColumn: $('#reportConclusionColumnSelect').value,
          name: $('#reportBatchName').value.trim()
        })
      });
      showMessage('#reportMessage', `入库成功，共 ${data.total} 份报告`, '');
      $('#reportConfirmBox').classList.add('hidden');
      $('#reportFile').value = '';
      await loadReportBatches();
    } catch (error) {
      showMessage('#reportMessage', error.message, 'error');
    }
  });
}

function applyUploadPreview(data) {
  const headers = data.headers || [];
  $('#reportColumnSelect').innerHTML = headers
    .map(header => `<option value="${escapeHtml(header)}"${header === data.suggestedColumn ? ' selected' : ''}>${escapeHtml(header)}</option>`)
    .join('');
  $('#reportConclusionColumnSelect').innerHTML = '<option value="">不合并（仅用所见列）</option>'
    + headers
      .map(header => `<option value="${escapeHtml(header)}"${header === data.suggestedConclusionColumn ? ' selected' : ''}>${escapeHtml(header)}</option>`)
      .join('');

  const preview = data.preview || [];
  const showHeaders = ['行号', ...headers.slice(0, 4)];
  $('#reportPreviewTable thead').innerHTML = `<tr>${showHeaders.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr>`;
  $('#reportPreviewTable tbody').innerHTML = preview.map(row => `
    <tr><td>${row.rowNumber}</td>${headers.slice(0, 4).map(h => `<td class="compare-cell">${escapeHtml(String(row[h] || '').slice(0, 120))}</td>`).join('')}</tr>
  `).join('');
}

// ============================== Step 2 口述样例 ==============================

async function loadVoiceTemplates() {
  const data = await api('/api/lab/voice-templates');
  state.voiceTemplates = data.templates || [];
  renderVoiceTemplateSelect();
  const current = state.voiceTemplates.find(item => item.id === state.editingVoiceTemplateId) || state.voiceTemplates[0] || null;
  selectVoiceTemplate(current);
}

function renderVoiceTemplateSelect() {
  const options = state.voiceTemplates
    .map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · v${item.version}</option>`)
    .join('');
  // 正在新建（还没落盘）时给一个占位项，避免下拉框显示成别的模板
  const placeholder = state.editingVoiceTemplateId ? '' : '<option value="">（新模板，未保存）</option>';
  $('#voiceTemplateSelect').innerHTML = placeholder + options;
  $('#voiceTemplateSelect').value = state.editingVoiceTemplateId;
}

function selectVoiceTemplate(template) {
  state.editingVoiceTemplateId = template?.id || '';
  state.voiceTemplateDirty = false;
  $('#voiceTemplateSelect').value = state.editingVoiceTemplateId;
  $('#voiceTemplateName').value = template?.name || '';
  const textarea = $('#voiceRulePrompt');
  textarea.value = template?.promptTemplate || '';
  $('#voiceTemplateHint').textContent = template
    ? `当前模板「${template.name}」v${template.version}，生成与重新生成都用它。`
    : '新模板：填写名称和提示词后点「保存修改」。';
  $('#voiceRuleHint').textContent = template?.updatedAt ? `上次保存：${formatTime(template.updatedAt)}` : '尚未保存';
  $('#delVoiceTemplateBtn').disabled = !template || template.id === 'default';
}

/** 当前选中的模板（未选中说明正在新建） */
function currentVoiceTemplate() {
  return state.voiceTemplates.find(item => item.id === state.editingVoiceTemplateId) || null;
}

/** 把编辑框内容保存为当前模板（id 为空则新建）。返回保存后的模板，失败返回 null。 */
async function saveVoiceTemplate() {
  const name = $('#voiceTemplateName').value.trim();
  const promptTemplate = $('#voiceRulePrompt').value;
  if (!name) {
    showMessage('#voiceMessage', '请先填写模板名称', 'error');
    return null;
  }
  if (!promptTemplate.includes('{finalReport}')) {
    showMessage('#voiceMessage', '提示词必须包含 {finalReport} 占位符', 'error');
    return null;
  }
  const data = await api('/api/lab/voice-templates', {
    method: 'POST',
    body: JSON.stringify({
      id: state.editingVoiceTemplateId || undefined,
      version: currentVoiceTemplate()?.version,
      name,
      promptTemplate
    })
  });
  state.editingVoiceTemplateId = data.template.id;
  await loadVoiceTemplates();
  return data.template;
}

/**
 * 生成 / 重新生成前把编辑内容落盘：
 * 有未保存修改就先存回当前模板（没有选中模板则新建），保证「模板内容 = 这次用的提示词」。
 */
async function ensureVoiceTemplateSaved() {
  if (!state.voiceTemplateDirty && state.editingVoiceTemplateId) return currentVoiceTemplate();
  const saved = await saveVoiceTemplate();
  if (saved) showMessage('#voiceMessage', `已保存模板「${saved.name}」`);
  return saved;
}

async function loadVoiceBatches() {
  const data = await api('/api/lab/voice-batches');
  state.voiceBatches = data.batches || [];
  renderVoiceBatches();
  fillVoiceBatchSelect();
}

function renderVoiceBatches() {
  const tbody = $('#voiceBatchTable tbody');
  tbody.innerHTML = state.voiceBatches.map(batch => `
    <tr>
      <td>${escapeHtml(batch.name)}</td>
      <td class="muted-cell">${escapeHtml(batch.reportBatchName || '')}</td>
      <td class="muted-cell">${escapeHtml(batch.templateName || '')}</td>
      <td class="muted-cell">${escapeHtml(batch.modelName || '')}</td>
      <td>${batch.success} / ${batch.total}</td>
      <td class="muted-cell nowrap">${formatTime(batch.updatedAt || batch.createdAt)}</td>
      <td class="row-actions">
        <button type="button" data-view-voice="${batch.id}">预览</button>
        <button type="button" data-regen-voice="${batch.id}">重新生成</button>
        ${batch.failed > 0 ? `<button type="button" data-retry-voice="${batch.id}">重跑失败 ${batch.failed}</button>` : ''}
        <a class="plain-link" href="/api/lab/voice-batches/${encodeURIComponent(batch.id)}/export">导出</a>
        <button type="button" data-del-voice="${batch.id}" class="secondary">删除</button>
      </td>
    </tr>
  `).join('') || '<tr><td colspan="7" class="empty-text">还没有口述样例批次</td></tr>';

  tbody.querySelectorAll('[data-view-voice]').forEach(btn => btn.addEventListener('click', () => previewVoiceBatch(btn.dataset.viewVoice)));
  tbody.querySelectorAll('[data-regen-voice]').forEach(btn => btn.addEventListener('click', () => regenerateVoiceBatch(btn.dataset.regenVoice, false)));
  tbody.querySelectorAll('[data-retry-voice]').forEach(btn => btn.addEventListener('click', () => regenerateVoiceBatch(btn.dataset.retryVoice, true)));
  tbody.querySelectorAll('[data-del-voice]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该批次？')) return;
    await api(`/api/lab/voice-batches/${encodeURIComponent(btn.dataset.delVoice)}`, { method: 'DELETE' });
    await loadVoiceBatches();
  }));
}

/**
 * 用当前所选模板重新生成某批口述样例（提示词有改动会先保存）。
 * onlyFailed = true 时保留已成功的样例，只补跑失败的（模板没变时用）。
 */
async function regenerateVoiceBatch(id, onlyFailed) {
  const batch = state.voiceBatches.find(item => item.id === id);
  if (!batch) return;
  const templateName = $('#voiceTemplateName').value.trim() || '当前模板';
  const tip = onlyFailed
    ? `将用模板「${templateName}」重跑「${batch.name}」中失败的 ${batch.failed} 条，已成功的 ${batch.success} 条会保留。确定继续？`
    : `将用模板「${templateName}」重新生成「${batch.name}」的全部 ${batch.total} 条，原有结果会被覆盖。确定继续？`;
  if (!confirm(tip)) return;
  try {
    const template = await ensureVoiceTemplateSaved();
    if (!template) return;
    const data = await api('/api/lab/voice-batches/generate', {
      method: 'POST',
      body: JSON.stringify({
        voiceBatchId: id,
        reportBatchId: batch.reportBatchId,
        modelId: batch.modelId,
        templateId: template.id,
        templateName: template.name,
        promptTemplate: template.promptTemplate,
        concurrency: Number($('#voiceConcurrency').value) || 3,
        maxCases: onlyFailed ? 0 : (Number($('#voiceMaxCases').value) || 0),
        keepSucceeded: onlyFailed,
        name: batch.name
      })
    });
    showMessage('#voiceMessage', onlyFailed ? '正在重跑失败项…' : `正在用模板「${template.name}」重新生成…`);
    pollVoiceProgress(data.batchId);
  } catch (error) {
    showMessage('#voiceMessage', error.message, 'error');
  }
}

function fillVoiceBatchSelect() {
  const select = $('#runVoiceBatch');
  if (!select) return;
  select.innerHTML = state.voiceBatches
    .filter(batch => batch.success > 0)
    .map(batch => `<option value="${batch.id}">${escapeHtml(batch.name)}（${batch.success} 条可用）</option>`)
    .join('') || '<option value="">请先生成口述样例</option>';
}

async function previewVoiceBatch(id) {
  const data = await api(`/api/lab/voice-batches/${encodeURIComponent(id)}`);
  const batch = data.batch;
  $('#voicePreviewWrap').classList.remove('hidden');
  $('#voicePreviewName').textContent = `${batch.name}（${batch.cases.length} 条）${batch.templateName ? ` · 模板：${batch.templateName}` : ''}`;

  // 展示该批次实际使用的提示词，便于核对「是否用上了最新规则」
  const usedPrompt = batch.promptTemplate || '';
  $('#voicePreviewPrompt').textContent = usedPrompt || '（该批次没有记录提示词）';
  const hint = $('#voicePreviewPromptHint');
  const selected = currentVoiceTemplate();
  const label = batch.templateName ? `模板「${batch.templateName}」` : '该批次未记录模板名';
  if (!usedPrompt) hint.textContent = '';
  else if (selected && usedPrompt === selected.promptTemplate) hint.textContent = `· ${label}，与当前所选模板一致`;
  else hint.textContent = `· ${label}，⚠️ 与当前所选模板「${selected?.name || '未命名'}」不同（生成之后模板又被改过或换了模板）`;
  $('#voicePreviewTable tbody').innerHTML = batch.cases.slice(0, 50).map((item, index) => `
    <tr>
      <td>${index + 1}</td>
      <td class="compare-cell">${escapeHtml(item.voiceText) || '<span class="muted-cell">（空）</span>'}</td>
      <td class="compare-cell muted-cell">${escapeHtml(item.finalReport)}</td>
      <td>${item.status === '成功'
        ? '<span class="tag ok">成功</span>'
        : `<span class="tag s2">失败</span>${item.error ? `<div class="muted-cell">${escapeHtml(String(item.error).slice(0, 60))}</div>` : ''}`}</td>
    </tr>
  `).join('') || '<tr><td colspan="4" class="empty-text">暂无样例</td></tr>';
  $('#voicePreviewWrap').scrollIntoView({ behavior: 'smooth' });
}

function initVoiceGen() {
  const markDirty = () => { state.voiceTemplateDirty = true; };
  $('#voiceTemplateName').addEventListener('input', markDirty);
  $('#voiceRulePrompt').addEventListener('input', markDirty);

  // 切换模板前先问一句，避免未保存的修改被静默丢掉
  $('#voiceTemplateSelect').addEventListener('change', event => {
    if (state.voiceTemplateDirty && !confirm('当前模板有未保存修改，是否放弃修改并切换？')) {
      event.target.value = state.editingVoiceTemplateId;
      return;
    }
    selectVoiceTemplate(state.voiceTemplates.find(item => item.id === event.target.value) || null);
    showMessage('#voiceMessage', '');
  });

  $('#newVoiceTemplateBtn').addEventListener('click', () => {
    if (state.voiceTemplateDirty && !confirm('当前模板有未保存修改，是否放弃修改并新增？')) return;
    state.editingVoiceTemplateId = '';
    selectVoiceTemplate(null);
    renderVoiceTemplateSelect();
    showMessage('#voiceMessage', '填写模板名称与提示词后点「保存修改」');
    $('#voiceTemplateName').focus();
  });

  $('#saveVoiceTemplateBtn').addEventListener('click', async () => {
    if ($('#saveVoiceTemplateBtn').disabled) return;
    $('#saveVoiceTemplateBtn').disabled = true;
    try {
      const saved = await saveVoiceTemplate();
      if (saved) showMessage('#voiceMessage', `已保存模板「${saved.name}」v${saved.version}`);
    } catch (error) {
      showMessage('#voiceMessage', error.message, 'error');
    } finally {
      $('#saveVoiceTemplateBtn').disabled = false;
    }
  });

  // 另存为：保留当前名称与提示词，改名后保存成新模板（不会覆盖原模板）
  $('#saveVoiceTemplateAsBtn').addEventListener('click', () => {
    const base = $('#voiceTemplateName').value.trim();
    state.editingVoiceTemplateId = '';
    state.voiceTemplateDirty = true;
    $('#voiceTemplateName').value = base ? `${base}－副本` : '';
    renderVoiceTemplateSelect();
    $('#voiceTemplateHint').textContent = '另存为新模板：下方提示词已保留，填写新名称后点「保存修改」。';
    showMessage('#voiceMessage', '请在上方填写新模板名称，再点「保存修改」');
    $('#voiceTemplateName').focus();
  });

  $('#resetVoiceRuleBtn').addEventListener('click', async () => {
    const selected = currentVoiceTemplate();
    if (!selected) {
      showMessage('#voiceMessage', '请先选择要恢复的模板（新建的模板需先保存）', 'error');
      return;
    }
    const name = $('#voiceTemplateName').value.trim() || selected.name;
    if (!confirm(`把模板「${name}」的提示词恢复为系统内置默认？保存后立即生效。`)) return;
    try {
      const data = await api('/api/lab/voice-templates', {
        method: 'POST',
        body: JSON.stringify({ id: selected.id, version: selected.version, name, promptTemplate: '' })
      });
      state.editingVoiceTemplateId = data.template.id;
      await loadVoiceTemplates();
      showMessage('#voiceMessage', `模板「${data.template.name}」已恢复为系统默认提示词`);
    } catch (error) {
      showMessage('#voiceMessage', error.message, 'error');
    }
  });

  $('#delVoiceTemplateBtn').addEventListener('click', async () => {
    const selected = currentVoiceTemplate();
    if (!selected) return;
    if (!confirm(`确认删除模板「${selected.name}」？删除后无法恢复。`)) return;
    try {
      await api(`/api/lab/voice-templates/${encodeURIComponent(selected.id)}`, { method: 'DELETE' });
      state.editingVoiceTemplateId = '';
      state.voiceTemplateDirty = false;
      await loadVoiceTemplates();
      showMessage('#voiceMessage', `已删除模板「${selected.name}」`);
    } catch (error) {
      showMessage('#voiceMessage', error.message, 'error');
    }
  });

  $('#generateVoiceBtn').addEventListener('click', async () => {
    const reportBatchId = $('#voiceReportBatch').value;
    const modelId = $('#voiceModel').value;
    if (!reportBatchId) { showMessage('#voiceMessage', '请先选择报告批次', 'error'); return; }
    if (!modelId) { showMessage('#voiceMessage', '请先配置生成模型', 'error'); return; }
    try {
      const template = await ensureVoiceTemplateSaved();  // 有改动先存回模板，生成用的就是它
      if (!template) return;
      const data = await api('/api/lab/voice-batches/generate', {
        method: 'POST',
        body: JSON.stringify({
          reportBatchId,
          modelId,
          templateId: template.id,
          templateName: template.name,
          promptTemplate: template.promptTemplate,
          concurrency: Number($('#voiceConcurrency').value) || 3,
          maxCases: Number($('#voiceMaxCases').value) || 0,
          name: $('#voiceReportBatch').selectedOptions[0]?.textContent?.trim() || ''
        })
      });
      showMessage('#voiceMessage', `已用模板「${template.name}」开始生成，请稍候…`);
      pollVoiceProgress(data.batchId);
    } catch (error) {
      showMessage('#voiceMessage', error.message, 'error');
    }
  });
}

function pollVoiceProgress(batchId) {
  clearInterval(state.voiceTimer);
  const box = $('#voiceProgress');
  box.classList.remove('hidden');
  let misses = 0;
  const tick = async () => {
    try {
      const data = await api(`/api/lab/voice-batches/${encodeURIComponent(batchId)}/progress`);
      misses = 0;
      const p = data.progress;
      const percent = p.total ? Math.round((p.success + p.failed) / p.total * 100) : 0;
      $('#voiceProgressFill').style.width = `${percent}%`;
      $('#voiceProgressText').textContent = `${p.success + p.failed} / ${p.total}（成功 ${p.success}，失败 ${p.failed}）`;
      if (!data.generating) {
        clearInterval(state.voiceTimer);
        showMessage('#voiceMessage', `生成完成：成功 ${p.success}，失败 ${p.failed}`, p.failed ? 'error' : '');
        await loadVoiceBatches();
        await previewVoiceBatch(batchId);
      }
    } catch (error) {
      // 偶发失败先重试几次：生成任务在后台持续重写数据文件，轮询偶尔读不到不代表任务失败
      misses += 1;
      if (misses <= 3) return;
      clearInterval(state.voiceTimer);
      showMessage('#voiceMessage', error.message, 'error');
    }
  };
  tick();
  state.voiceTimer = setInterval(tick, 2000);
}

// ============================== Step 3 场景配置 ==============================

async function loadScenarios() {
  const data = await api('/api/lab/prompt-schemes');
  state.promptSchemes = data.schemes || [];
  const runChoice = $('#runPromptScheme').value;
  const options = state.promptSchemes.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} · v${s.version}</option>`).join('');
  $('#promptSchemeSelect').innerHTML = options;
  $('#runPromptScheme').innerHTML = options;
  if (state.promptSchemes.some(s => s.id === runChoice)) $('#runPromptScheme').value = runChoice;
  selectPromptScheme(state.promptSchemes.find(s => s.id === state.editingSchemeId) || state.promptSchemes[0]);
  // 语音直跑页也要选方案，选项跟着一起刷新
  fillDirectSchemeSelects();
}

function selectPromptScheme(scheme) {
  state.editingSchemeId = scheme?.id || '';
  state.scenarios = scheme || { scenario1: {}, scenario2: {} };
  state.schemeDirty = false;
  $('#promptSchemeSelect').value = state.editingSchemeId;
  $('#promptSchemeName').value = scheme?.name || '';
  $('#promptSchemeVersion').textContent = scheme ? `当前方案：${scheme.name} · v${scheme.version}。保存修改不会改变已有测试记录。` : '新方案：填写名称和两段提示词后保存。';
  $('#scenario1Prompt').value = scheme?.scenario1.promptTemplate || '';
  $('#scenario2Prompt').value = scheme?.scenario2.promptTemplate || '';
  $('#scenario1Model').value = scheme?.scenario1.modelId || '';
  $('#scenario2Model').value = scheme?.scenario2.modelId || '';
  fillTemplateSelect();
  $('#scenario1Template').value = scheme?.scenario1.templateId || '';
  $('#scenario2Template').value = scheme?.scenario2.templateId || '';
}

function initScenarios() {
  for (const id of ['#promptSchemeName', '#scenario1Prompt', '#scenario2Prompt', '#scenario1Model', '#scenario2Model', '#scenario1Template', '#scenario2Template']) {
    $(id).addEventListener('input', () => { state.schemeDirty = true; });
  }
  $('#promptSchemeSelect').addEventListener('change', event => {
    if (state.schemeDirty && !confirm('当前方案有未保存修改，是否放弃修改并切换？')) {
      event.target.value = state.editingSchemeId;
      return;
    }
    selectPromptScheme(state.promptSchemes.find(s => s.id === event.target.value));
    showMessage('#scenarioMessage', '');
  });
  $('#newPromptSchemeBtn').addEventListener('click', () => {
    if (state.schemeDirty && !confirm('当前方案有未保存修改，是否放弃修改并新增？')) return;
    selectPromptScheme(null);
    $('#promptSchemeName').focus();
  });
  async function saveScheme(asNew) {
    let name = $('#promptSchemeName').value.trim();
    if (asNew) {
      state.editingSchemeId = '';
      state.schemeDirty = true;
      $('#promptSchemeSelect').value = '';
      $('#promptSchemeName').value = `${name}－副本`;
      $('#promptSchemeVersion').textContent = '另存为新方案：下方两段提示词已保留，填写新名称后点击“保存方案”。';
      showMessage('#scenarioMessage', '请在上方填写新方案名称，再保存');
      $('#promptSchemeName').focus();
      return;
    }
    const buttons = ['#saveScenariosBtn', '#savePromptSchemeAsBtn'];
    if (buttons.some(id => $(id).disabled)) return;
    buttons.forEach(id => { $(id).disabled = true; });
    try {
      const data = await api('/api/lab/prompt-schemes', {
        method: 'POST',
        body: JSON.stringify({
          id: asNew ? undefined : state.editingSchemeId || undefined,
          version: state.scenarios?.version,
          name,
          scenario1: { name: '语音转文字修正', promptTemplate: $('#scenario1Prompt').value, modelId: $('#scenario1Model').value, templateId: $('#scenario1Template').value },
          scenario2: { name: '生成报告', promptTemplate: $('#scenario2Prompt').value, modelId: $('#scenario2Model').value, templateId: $('#scenario2Template').value }
        })
      });
      state.editingSchemeId = data.scheme.id;
      await loadScenarios();
      $('#runPromptScheme').value = data.scheme.id;
      renderRunScenarioSummary();
      showMessage('#scenarioMessage', `已保存「${data.scheme.name}」v${data.scheme.version}`);
    } catch (error) {
      showMessage('#scenarioMessage', error.message, 'error');
    } finally {
      buttons.forEach(id => { $(id).disabled = false; });
    }
  }
  $('#saveScenariosBtn').addEventListener('click', () => saveScheme(false));
  $('#savePromptSchemeAsBtn').addEventListener('click', () => saveScheme(true));

  $('#saveComparePromptsBtn').addEventListener('click', async () => {
    try {
      await api('/api/lab/compare-prompts', {
        method: 'PUT',
        body: JSON.stringify({
          issuePrompt: $('#issuePrompt').value,
          reviewPrompt: $('#reviewPrompt').value,
          advicePrompt: $('#advicePrompt').value
        })
      });
      $('#issuePrompt').dataset.dirty = '';
      $('#reviewPrompt').dataset.dirty = '';
      $('#advicePrompt').dataset.dirty = '';
      showMessage('#comparePromptsMessage', '对比分析提示词已保存');
    } catch (error) {
      showMessage('#comparePromptsMessage', error.message, 'error');
    }
  });

  $('#resetComparePromptsBtn').addEventListener('click', async () => {
    if (!confirm('恢复为内置默认提示词？当前编辑的内容会被覆盖。')) return;
    try {
      // 传空串即恢复默认（服务端会回填内置模板）
      await api('/api/lab/compare-prompts', {
        method: 'PUT',
        body: JSON.stringify({ issuePrompt: '', reviewPrompt: '', advicePrompt: '' })
      });
      $('#issuePrompt').dataset.dirty = '';
      $('#reviewPrompt').dataset.dirty = '';
      $('#advicePrompt').dataset.dirty = '';
      await loadComparePrompts();
      showMessage('#comparePromptsMessage', '已恢复默认提示词');
    } catch (error) {
      showMessage('#comparePromptsMessage', error.message, 'error');
    }
  });

  for (const id of ['#issuePrompt', '#reviewPrompt', '#advicePrompt']) {
    $(id).addEventListener('input', event => { event.target.dataset.dirty = '1'; });
  }
}

async function loadComparePrompts() {
  const data = await api('/api/lab/compare-prompts');
  const prompts = data.prompts || {};
  if (!$('#issuePrompt').dataset.dirty) $('#issuePrompt').value = prompts.issuePrompt || '';
  if (!$('#reviewPrompt').dataset.dirty) $('#reviewPrompt').value = prompts.reviewPrompt || '';
  if (!$('#advicePrompt').dataset.dirty) $('#advicePrompt').value = prompts.advicePrompt || '';
}

// ============================== Step 4 语音直跑测试 ==============================
// 与「口述样例生成 → 批量测试」相反的一条链路：不反向生成口述，而是直接导入真实的
// 「原始语音转写文本 + 正式发布报告」，跑完场景一/场景二后与正式报告逐条对比。

async function loadDirectBatches() {
  const data = await api('/api/lab/direct/batches');
  state.directBatches = data.batches || [];
  renderDirectBatches();
  fillDirectBatchSelect();
}

function renderDirectBatches() {
  const tbody = $('#directBatchTable tbody');
  tbody.innerHTML = state.directBatches.map(batch => `
    <tr>
      <td><div class="cell-title">${escapeHtml(batch.name)}</div></td>
      <td class="muted-cell">${escapeHtml(batch.filename || '')}</td>
      <td class="muted-cell">${escapeHtml(batch.voiceColumn || '—')} / ${escapeHtml(batch.reportColumn || '—')}</td>
      <td>${batch.usable}/${batch.total}${batch.skipped ? ` <span class="muted-cell">（跳过 ${batch.skipped}）</span>` : ''}</td>
      <td class="muted-cell">${formatTime(batch.createdAt)}</td>
      <td class="row-actions"><button type="button" data-del-direct="${batch.id}" class="secondary">删除</button></td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="empty-text">还没有导入语音批次</td></tr>';

  tbody.querySelectorAll('[data-del-direct]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该语音批次？删除后不可恢复。')) return;
    await api(`/api/lab/direct/batches/${encodeURIComponent(btn.dataset.delDirect)}`, { method: 'DELETE' });
    await loadDirectBatches();
  }));
}

function fillDirectBatchSelect() {
  const select = $('#directRunBatch');
  if (!select) return;
  const keep = select.value;
  select.innerHTML = state.directBatches
    .map(batch => `<option value="${batch.id}">${escapeHtml(batch.name)}（可用 ${batch.usable}/${batch.total}）</option>`)
    .join('') || '<option value="">请先导入语音批次</option>';
  if (keep && state.directBatches.some(batch => batch.id === keep)) select.value = keep;
}

/** 汇总表 / 预览表共用：一小段文本，避免整页被长报告撑开 */
function previewCell(value) {
  return escapeHtml(snippet(value, 120));
}

/** 正式报告列多选：排除语音列；不传 selected 时保留当前勾选 */
function renderDirectReportColumns(selected) {
  const box = $('#directReportColumns');
  if (!box) return;
  const voiceColumn = $('#directVoiceColumn').value;
  const checked = selected instanceof Set
    ? selected
    : new Set($$('#directReportColumns input:checked').map(input => input.value));
  const candidates = (state.directUploadHeaders || []).filter(header => header !== voiceColumn);
  box.innerHTML = candidates.length
    ? candidates.map(header => `<label class="check-item"><input type="checkbox" value="${escapeHtml(header)}"${checked.has(header) ? ' checked' : ''} /><span>${escapeHtml(header)}</span></label>`).join('')
    : '<span class="check-empty">没有可选的列</span>';
}

function applyDirectPreview(data) {
  state.directUploadSheetIndex = data.sheetIndex || 0;
  const headers = data.headers || [];
  state.directUploadHeaders = headers;
  $('#directSheetSelect').innerHTML = state.directUploadSheets
    .map((name, index) => `<option value="${index}">${escapeHtml(name)}</option>`).join('');
  $('#directSheetSelect').value = String(state.directUploadSheetIndex);
  $('#directVoiceColumn').innerHTML = headers
    .map(header => `<option value="${escapeHtml(header)}">${escapeHtml(header)}</option>`).join('');
  $('#directVoiceColumn').value = data.suggestedVoiceColumn && headers.includes(data.suggestedVoiceColumn)
    ? data.suggestedVoiceColumn
    : (headers[0] || '');
  // 正式报告常拆成「检查所见 + 检查结论」，后端会把两列都猜出来默认勾上
  const suggested = (data.suggestedReportColumns || [data.suggestedReportColumn])
    .filter(header => header && headers.includes(header) && header !== $('#directVoiceColumn').value);
  renderDirectReportColumns(new Set(suggested));
  const thead = $('#directPreviewTable thead');
  const tbody = $('#directPreviewTable tbody');
  thead.innerHTML = `<tr>${headers.map(header => `<th>${escapeHtml(header)}</th>`).join('')}</tr>`;
  tbody.innerHTML = (data.preview || []).map(row =>
    `<tr>${headers.map(header => `<td class="compare-cell muted-cell">${previewCell(row[header])}</td>`).join('')}</tr>`
  ).join('');
  $('#directConfirmBox').classList.remove('hidden');
}

async function uploadDirectFile(file) {
  if (!file) return;
  const formData = new FormData();
  formData.append('file', file);
  showMessage('#directMessage', '正在解析…');
  try {
    const data = await api('/api/lab/direct/upload', { method: 'POST', body: formData });
    state.directUploadToken = data.token;
    state.directUploadSheets = data.sheets || [];
    $('#directBatchName').value = String(data.filename || '').replace(/\.(xlsx?|xls)$/i, '').trim();
    applyDirectPreview(data);
    showMessage('#directMessage', `已解析「${data.filename}」，共 ${data.totalRows} 行；请确认语音列与正式报告列（可多选）后点「确认入库」`);
  } catch (error) {
    showMessage('#directMessage', error.message, 'error');
  } finally {
    $('#directFile').value = '';
  }
}

/** 当前要用的两段提示词：各自下拉选中的方案，未选则用第一个方案 */
function directPrompts() {
  const fallback = state.promptSchemes[0];
  const s1 = state.promptSchemes.find(s => s.id === $('#directS1PromptFrom').value) || fallback;
  const s2 = state.promptSchemes.find(s => s.id === $('#directS2PromptFrom').value) || fallback;
  return {
    s1Prompt: s1?.scenario1?.promptTemplate || '',
    s2Prompt: s2?.scenario2?.promptTemplate || ''
  };
}

function promptSourceLabel(schemeId) {
  const scheme = state.promptSchemes.find(s => s.id === schemeId);
  return scheme ? `${scheme.name} v${scheme.version}` : '未选择';
}

/** 模型名 + 本地转发提醒（院内 Copilot / 门禁走本机端口，客户端没开就是 ECONNREFUSED） */
function modelLabelFor(modelId) {
  const model = state.models.find(m => m.id === modelId);
  if (!model) return '未选择模型';
  const local = /127\.0\.0\.1|localhost/i.test(model.baseUrl || '');
  return local ? `${model.name}（本地转发，需客户端在线）` : model.name;
}

function renderDirectPromptPreview() {
  const { s1Prompt, s2Prompt } = directPrompts();
  $('#directS1PromptView').textContent = s1Prompt || '（未选择提示词）';
  $('#directS2PromptView').textContent = s2Prompt || '（未选择提示词）';
  const template = state.templates.find(tpl => tpl.id === $('#directRunTemplate').value);
  $('#directRunHint').textContent = `本次使用：院内模板「${template ? template.name : '未绑定'}」`
    + ` ｜ 语音修正提示词 ${s1Prompt.length} 字（${promptSourceLabel($('#directS1PromptFrom').value)}）`
    + ` ｜ 生成报告提示词 ${s2Prompt.length} 字（${promptSourceLabel($('#directS2PromptFrom').value)}）`
    + ` ｜ 生成模型 ${modelLabelFor($('#directS1Model').value)}`;
}

/**
 * 换了提示词 → 自动带出该提示词所属方案绑定的院内模板。
 * 「生成报告提示词」所属方案的模板优先（模板是给生成报告用的骨架）。
 */
function syncDirectTemplateFromPrompts(priority = 's2') {
  const ids = priority === 's1'
    ? [$('#directS1PromptFrom').value, $('#directS2PromptFrom').value]
    : [$('#directS2PromptFrom').value, $('#directS1PromptFrom').value];
  for (const id of ids) {
    const scheme = state.promptSchemes.find(s => s.id === id);
    const templateId = scheme?.scenario2?.templateId || scheme?.scenario1?.templateId || '';
    if (templateId && state.templates.some(tpl => tpl.id === templateId)) {
      $('#directRunTemplate').value = templateId;
      return;
    }
  }
}

/** 首次进入或方案列表刷新后，把提示词来源、模板与两个场景模型落到默认值 */
function applyDirectDefaults() {
  const scheme = state.promptSchemes[0];
  if (!scheme) return;
  let changed = false;
  if (!$('#directS1PromptFrom').value) { $('#directS1PromptFrom').value = scheme.id; changed = true; }
  if (!$('#directS2PromptFrom').value) { $('#directS2PromptFrom').value = scheme.id; changed = true; }
  if (changed) syncDirectTemplateFromPrompts();
  if (!$('#directRunTemplate').value && scheme.scenario2?.templateId) {
    $('#directRunTemplate').value = scheme.scenario2.templateId;
  }
  if (state.models.some(m => m.id === scheme.scenario1?.modelId && m.enabled)) {
    $('#directS1Model').value = scheme.scenario1.modelId;
  }
  if (state.models.some(m => m.id === scheme.scenario2?.modelId && m.enabled)) {
    $('#directS2Model').value = scheme.scenario2.modelId;
  }
  renderDirectPromptPreview();
}

function fillDirectSchemeSelects() {
  const options = state.promptSchemes
    .map(scheme => `<option value="${escapeHtml(scheme.id)}">${escapeHtml(scheme.name)} · v${scheme.version}</option>`)
    .join('');
  const placeholder = '<option value="">请先在「提示词场景配置」保存方案</option>';
  for (const id of ['#directS1PromptFrom', '#directS2PromptFrom']) {
    const select = $(id);
    if (!select) continue;
    const keep = select.value;
    select.innerHTML = options || placeholder;
    if (keep && state.promptSchemes.some(scheme => scheme.id === keep)) select.value = keep;
  }
}

async function startDirectRun() {
  if ($('#directStartBtn').disabled) return;
  const directBatchId = $('#directRunBatch').value;
  if (!directBatchId) { showMessage('#directRunMessage', '请先导入并选择语音批次', 'error'); return; }
  const autoAnalyze = $('#directAutoAnalyze').checked;
  const analysisModelId = $('#directAnalysisModel').value;
  if (autoAnalyze && !analysisModelId) {
    showMessage('#directRunMessage', '请选择评测模型（或取消勾选「生成后自动评测」）', 'error');
    return;
  }
  const templateId = $('#directRunTemplate').value;
  const { s1Prompt, s2Prompt } = directPrompts();
  if (!s1Prompt.includes('{voiceInfo}')) {
    showMessage('#directRunMessage', '语音转文字修正提示词必须包含 {voiceInfo} 占位符', 'error');
    return;
  }
  if (!s2Prompt.includes('{voiceInfo}') && !s2Prompt.includes('{structuredData}') && !s2Prompt.includes('{processedText}')) {
    showMessage('#directRunMessage', '生成报告提示词必须包含 {voiceInfo} 或 {structuredData} 占位符', 'error');
    return;
  }
  const scenario1 = { name: '语音转文字修正', promptTemplate: s1Prompt, modelId: $('#directS1Model').value, templateId };
  const scenario2 = { name: '生成报告', promptTemplate: s2Prompt, modelId: $('#directS2Model').value, templateId };
  if (!scenario1.modelId || !scenario2.modelId) {
    showMessage('#directRunMessage', '请选择两个场景的生成模型', 'error');
    return;
  }
  $('#directStartBtn').disabled = true;
  try {
    const data = await api('/api/lab/runs', {
      method: 'POST',
      body: JSON.stringify({
        voiceBatchId: directBatchId,
        scenario1,
        scenario2,
        harnessId: $('#directRunHarness')?.value || '',
        analysisModelId: autoAnalyze ? analysisModelId : '',
        autoAnalyze,
        concurrency: Number($('#directConcurrency').value) || 2,
        name: `语音直跑 ${new Date().toLocaleString('zh-CN')}`
      })
    });
    state.directRunId = data.runId;
    $('#directResultHint').textContent = '';
    showMessage('#directRunMessage', autoAnalyze
      ? '已开始：先按两段提示词生成报告，整批完成后自动评测…'
      : '已开始：只跑生成、不评测。跑完后可在「对比分析」页点「用模型重新分析」补评测。');
    await loadRuns();
    pollDirectRun(data.runId);
  } catch (error) {
    showMessage('#directRunMessage', error.message, 'error');
  } finally {
    $('#directStartBtn').disabled = false;
  }
}

async function loadDirectRun(runId) {
  if (!runId) runId = state.directRunId;
  if (!runId) return;
  const data = await api(`/api/lab/runs/${encodeURIComponent(runId)}`);
  state.directRunId = runId;
  renderDirectResult(data.run);
}

/**
 * 场景二输出是 JSON，汇总表里要按报告书写格式展示「超声所见 / 超声提示」，不能直接显示 JSON。
 * 后端已按同一规则算好 scenario2ReportText（GET /api/lab/runs/:id 会带上），
 * 这里只在拿不到后端结果时（例如旧页面缓存）做一层本地兜底。
 */
function generatedReportText(item) {
  if (item.scenario2ReportText) return item.scenario2ReportText;
  const findings = String(item.scenario2Findings || '').trim();
  const conclusion = String(item.scenario2Conclusion || '').trim();
  if (!findings && !conclusion) return item.scenario2Output || '';
  if (!conclusion) return findings;
  if (!findings) return conclusion;
  return /(?:超声提示|影像结论|内镜诊断|检查结论|检查提示|超声结论|提示|结论|诊断)\s*[:：]/.test(conclusion)
    ? `${findings}\n\n${conclusion}`
    : `${findings}\n\n超声提示：\n${conclusion}`;
}

function renderDirectResult(run) {
  const tbody = $('#directResultTable tbody');
  const results = run.results || [];
  const failed = results.filter(item => item.scenario1Status !== '成功' || item.scenario2Status !== '成功').length;
  $('#directResultHint').textContent = `${run.name || run.id} ｜ ${evaluationLabel(run)} ｜ 共 ${run.caseCount || results.length} 条`
    + (failed ? ` ｜ 生成失败 ${failed} 条（单元格里是失败原因）` : '');
  tbody.innerHTML = results.map((item, index) => {
    const issues = modelIssues(item);
    const issueHtml = item.issuesSource === 'model'
      ? renderIssueList(issues, { withSeverity: true })
      : escapeHtml(caseEvaluationLabel(item));
    // 失败时不回退显示原文，直接给出原因 —— 否则看起来像「跑了但没变化」
    const s1Html = item.scenario1Status === '成功'
      ? escapeHtml(item.scenario1ProcessedText || item.scenario1Output)
      : `<span class="cell-error">场景一调用失败：${escapeHtml(item.scenario1Error || '未知原因')}</span>`;
    const s2Html = item.scenario2Status === '成功'
      ? escapeHtml(generatedReportText(item))
      : `<span class="cell-error">场景二调用失败：${escapeHtml(item.scenario2Error || '未知原因')}</span>`;
    return `
      <tr>
        <td>${index + 1}</td>
        <td class="compare-cell muted-cell">${escapeHtml(item.originalVoice)}</td>
        <td class="compare-cell">${s1Html}</td>
        <td class="compare-cell">${s2Html}</td>
        <td class="compare-cell muted-cell">${escapeHtml(item.finalReport)}</td>
        <td>${issueHtml}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="6" class="empty-text">还没有结果，先在下方配置好再点「开始跑」</td></tr>';
  $('#directExportBtn').disabled = !results.length;
}

function pollDirectRun(runId) {
  clearInterval(state.directTimer);
  $('#directProgress').classList.remove('hidden');
  let misses = 0;
  const tick = async () => {
    try {
      const data = await api(`/api/lab/runs/${encodeURIComponent(runId)}/progress`);
      misses = 0;
      const progress = data.run.progress || {};
      const analysis = data.run.analysis;
      const evaluating = analysis && analysis.status !== 'pending';
      const done = evaluating ? analysis.analyzedCases || 0 : progress.completedCases || 0;
      const total = progress.totalCases || 0;
      $('#directProgressFill').style.width = `${total ? Math.round(done / total * 100) : 0}%`;
      const stage = progress.stage && data.run.status === 'running'
        ? `（正在跑第 ${progress.currentCase} 行的 ${progress.stage}）` : '';
      $('#directProgressText').textContent = `${evaluationLabel(data.run)}：${done} / ${total}${stage}`;
      if (!data.running && !data.analyzing) {
        clearInterval(state.directTimer);
        const bad = ['failed', 'partial', 'interrupted'].includes(analysis?.status)
          || ['failed', 'interrupted'].includes(data.run.status);
        showMessage('#directRunMessage', `${evaluationLabel(data.run)}。`, bad ? 'error' : '');
        await loadDirectRun(runId);
        await loadRuns();
      }
    } catch (error) {
      // 后台仍在重写数据文件时读取可能瞬时失败，容忍几次再报错
      misses += 1;
      if (misses <= 3) return;
      clearInterval(state.directTimer);
      showMessage('#directRunMessage', error.message, 'error');
    }
  };
  tick();
  state.directTimer = setInterval(tick, 2500);
}

function initDirect() {
  const pickFile = () => $('#directFile').click();
  $('#directUploadBtn').addEventListener('click', event => {
    event.stopPropagation();
    pickFile();
  });
  $('#directDropzone').addEventListener('click', event => {
    if (event.target.closest('button')) return;
    pickFile();
  });
  $('#directFile').addEventListener('change', () => {
    const file = $('#directFile').files?.[0];
    if (file) uploadDirectFile(file);
  });

  const dropzone = $('#directDropzone');
  ['dragenter', 'dragover'].forEach(evt => dropzone.addEventListener(evt, event => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  }));
  ['dragleave', 'dragend'].forEach(evt => dropzone.addEventListener(evt, () => dropzone.classList.remove('dragging')));
  dropzone.addEventListener('drop', event => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadDirectFile(file);
  });

  $('#directSheetSelect').addEventListener('change', async event => {
    state.directUploadSheetIndex = Number(event.target.value);
    try {
      const data = await api('/api/lab/direct/preview-sheet', {
        method: 'POST',
        body: JSON.stringify({ token: state.directUploadToken, sheetIndex: state.directUploadSheetIndex })
      });
      applyDirectPreview(data);
    } catch (error) {
      showMessage('#directMessage', error.message, 'error');
    }
  });

  // 语音列变了 → 正式报告列候选里要去掉它（已勾选的其他列保留）
  $('#directVoiceColumn').addEventListener('change', () => renderDirectReportColumns());

  $('#directConfirmBtn').addEventListener('click', async () => {
    const voiceColumn = $('#directVoiceColumn').value;
    const reportColumns = $$('#directReportColumns input:checked').map(input => input.value);
    if (!voiceColumn || !reportColumns.length) {
      showMessage('#directMessage', '请先选择「原始语音文本」列，并至少勾选一列作为正式报告', 'error');
      return;
    }
    $('#directConfirmBtn').disabled = true;
    try {
      const data = await api('/api/lab/direct/confirm', {
        method: 'POST',
        body: JSON.stringify({
          token: state.directUploadToken,
          sheetIndex: state.directUploadSheetIndex,
          voiceColumn,
          reportColumns,
          name: $('#directBatchName').value.trim()
        })
      });
      const skipped = data.total - data.usable;
      showMessage('#directMessage', `已入库「${data.batch.name}」：可用 ${data.usable} 条${skipped ? `，跳过 ${skipped} 条（缺语音或缺报告）` : ''}`);
      $('#directConfirmBox').classList.add('hidden');
      await loadDirectBatches();
      $('#directRunBatch').value = data.batch.id;
    } catch (error) {
      showMessage('#directMessage', error.message, 'error');
    } finally {
      $('#directConfirmBtn').disabled = false;
    }
  });

  // 换提示词 → 带出该提示词所属方案绑定的院内模板（生成报告提示词所属方案优先）
  for (const [id, priority] of [['#directS1PromptFrom', 's1'], ['#directS2PromptFrom', 's2']]) {
    $(id).addEventListener('change', () => {
      syncDirectTemplateFromPrompts(priority);
      renderDirectPromptPreview();
    });
  }
  $('#directRunTemplate').addEventListener('change', renderDirectPromptPreview);
  for (const id of ['#directS1Model', '#directS2Model']) {
    $(id).addEventListener('change', renderDirectPromptPreview);
  }
  // 关掉「生成后自动评测」时，评测模型不用选（灰掉）
  const syncDirectAnalyzeFields = () => {
    const on = $('#directAutoAnalyze').checked;
    $('#directAnalysisModel').disabled = !on;
    $('#directAnalysisModel').style.opacity = on ? '' : '0.5';
  };
  $('#directAutoAnalyze').addEventListener('change', syncDirectAnalyzeFields);
  syncDirectAnalyzeFields();

  $('#directStartBtn').addEventListener('click', startDirectRun);
  $('#directExportBtn').disabled = true;
  $('#directExportBtn').addEventListener('click', () => {
    if (!state.directRunId) { showMessage('#directRunMessage', '请先跑一次再导出', 'error'); return; }
    window.location.href = `/api/lab/direct/runs/${encodeURIComponent(state.directRunId)}/export`;
  });
}

// ============================== Step 5 批量测试 ==============================

async function loadRuns() {
  const data = await api('/api/lab/runs');
  state.runs = data.runs || [];
  renderRuns();
  fillCompareSelect();
}

function renderRuns() {
  const tbody = $('#runTable tbody');
  tbody.innerHTML = state.runs.map(run => {
    const canResume = run.status === 'interrupted' || run.status === 'failed';
    const chain = [
      run.scenario1ModelName || run.scenario1Name,
      run.scenario2ModelName || run.scenario2Name
    ].filter(Boolean).join(' → ');
    const meta = [schemeLabel(run), runModeLabel(run), chain, run.templateName ? `报告模板：${run.templateName}` : ''].filter(Boolean).join(' ｜ ');
    const progressText = run.progress
      ? `${run.progress.completedCases || 0}/${run.progress.totalCases || 0}`
      : '';
    return `
    <tr>
      <td>
        <div class="cell-title">${escapeHtml(run.name || run.id)}</div>
        <div class="muted-cell">${escapeHtml(meta)}</div>
      </td>
      <td class="muted-cell">${escapeHtml(run.voiceBatchName || '')}</td>
      <td>${run.caseCount || 0}${progressText ? ` <span class="muted-cell">(${progressText})</span>` : ''}</td>
      <td>${runStatusTag(run)}</td>
      <td>${escapeHtml(getModelSummary(run)?.issueRate || evaluationLabel(run))}</td>
      <td class="muted-cell">${formatTime(run.startedAt)}</td>
      <td class="row-actions">
        ${canResume ? `<button type="button" data-resume="${run.id}">继续</button>` : ''}
        ${run.status === 'completed' ? `<button type="button" data-analyze="${run.id}">重新分析</button>` : ''}
        <button type="button" data-view-run="${run.id}">查看对比</button>
        <button type="button" data-del-run="${run.id}" class="secondary">删除</button>
      </td>
    </tr>
  `;
  }).join('') || '<tr><td colspan="7" class="empty-text">还没有测试记录。完成一次测试后，记录会自动保存在本机并可随时回看</td></tr>';

  tbody.querySelectorAll('[data-resume]').forEach(btn => btn.addEventListener('click', async () => {
    try {
      await api(`/api/lab/runs/${encodeURIComponent(btn.dataset.resume)}/resume`, {
        method: 'POST',
        body: JSON.stringify({ concurrency: Number($('#runConcurrency').value) || 2 })
      });
      showMessage('#runMessage', '已从断点继续，请稍候…');
      pollRunProgress(btn.dataset.resume);
      await loadRuns();
    } catch (error) {
      showMessage('#runMessage', error.message, 'error');
    }
  }));
  tbody.querySelectorAll('[data-view-run]').forEach(btn => btn.addEventListener('click', async () => {
    await loadCompare(btn.dataset.viewRun);
    switchView('compare');
  }));
  tbody.querySelectorAll('[data-analyze]').forEach(btn => btn.addEventListener('click', () => analyzeFromList(btn.dataset.analyze)));
  tbody.querySelectorAll('[data-del-run]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该测试记录？删除后不可恢复。')) return;
    await api(`/api/lab/runs/${encodeURIComponent(btn.dataset.delRun)}`, { method: 'DELETE' });
    if (state.currentRun?.id === btn.dataset.delRun) {
      state.currentRun = null;
      $('#compareSummary').innerHTML = '';
      $('#compareVerdict').classList.add('hidden');
      $('#compareTable tbody').innerHTML = '';
    }
    await loadRuns();
  }));
}

function statusTag(status) {
  if (status === 'completed') return '<span class="tag ok">已完成</span>';
  if (status === 'running') return '<span class="tag s1">进行中</span>';
  if (status === 'interrupted') return '<span class="tag s1">已中断</span>';
  return '<span class="tag s2">失败</span>';
}

function schemeLabel(run) {
  // 语音直跑不绑定固定方案（两段提示词可在页面上自由组合），快照才是准的
  if (run?.sourceType === 'direct') return '语音直跑 · 自选提示词';
  return run.promptScheme ? `${run.promptScheme.name} · v${run.promptScheme.version}` : '历史未命名方案';
}

/**
 * 测试模式标签：
 * - 门禁前后效果对比（仅走门禁）→ 记录里 gateSettings.enabled 为 true，对比分析看门禁前/后表格
 * - 院内 Copilot 直连（默认）    → 对比分析看原来的问题详情表
 */
function runModeLabel(run) {
  return run?.gateSettings?.enabled ? '门禁对比' : '院内直连';
}

function runStatusTag(run) {
  return `<span class="tag ${getModelSummary(run) ? 'ok' : 's1'}">${escapeHtml(evaluationLabel(run))}</span>`;
}

function renderRunScenarioSummary() {
  const box = $('#runScenarioSummary');
  const scheme = state.promptSchemes.find(s => s.id === $('#runPromptScheme').value);
  if (!scheme) { box.textContent = '请先保存并选择提示词方案'; return; }
  const s1 = scheme.scenario1;
  const s2 = scheme.scenario2;
  const model1 = state.models.find(m => m.id === s1.modelId);
  const model2 = state.models.find(m => m.id === s2.modelId);
  box.innerHTML = `
    <strong>${escapeHtml(scheme.name)} · v${scheme.version}</strong> ｜
    场景一「${escapeHtml(s1.name)}」：${model1 ? escapeHtml(model1.name) : '<span style="color:#b42318">未选择模型</span>'} ｜
    场景二「${escapeHtml(s2.name)}」：${model2 ? escapeHtml(model2.name) : '<span style="color:#b42318">未选择模型</span>'}
  `;
}

function initRuns() {
  $('#runPromptScheme').addEventListener('change', renderRunScenarioSummary);
  // 关掉自动评测时评测模型不用选（灰掉）
  const syncRunAnalyzeFields = () => {
    const on = $('#runAutoAnalyze').checked;
    $('#runAnalysisModel').disabled = !on;
    $('#runAnalysisModel').style.opacity = on ? '' : '0.5';
  };
  $('#runAutoAnalyze').addEventListener('change', syncRunAnalyzeFields);
  syncRunAnalyzeFields();
  $('#runMode').addEventListener('change', () => {
    $('#gateRunFields').classList.toggle('hidden', $('#runMode').value !== 'gate');
  });
  $('#startRunBtn').addEventListener('click', async () => {
    if ($('#startRunBtn').disabled) return;
    const voiceBatchId = $('#runVoiceBatch').value;
    if (!voiceBatchId) { showMessage('#runMessage', '请先选择口述样例批次', 'error'); return; }
    const promptSchemeId = $('#runPromptScheme').value;
    const scheme = state.promptSchemes.find(s => s.id === promptSchemeId);
    if (!scheme?.scenario1?.modelId || !scheme?.scenario2?.modelId) {
      showMessage('#runMessage', '请先保存包含两个场景模型的提示词方案', 'error');
      return;
    }
    const autoAnalyze = $('#runAutoAnalyze').checked;
    const analysisModelId = $('#runAnalysisModel').value;
    if (autoAnalyze && !analysisModelId) {
      showMessage('#runMessage', '请选择评测模型（或取消勾选「生成后自动评测」）', 'error');
      return;
    }
    const gateSettings = { enabled: $('#runMode').value === 'gate',
      baseUrl: $('#gateBaseUrl').value.trim(), systemSourceNo: $('#gateSystemSource').value.trim() };
    $('#startRunBtn').disabled = true;
    try {
      const data = await api('/api/lab/runs', {
        method: 'POST',
        body: JSON.stringify({
          voiceBatchId,
          promptSchemeId,
          harnessId: $('#runHarness')?.value || '',
          analysisModelId: autoAnalyze ? analysisModelId : '',
          autoAnalyze,
          concurrency: Number($('#runConcurrency').value) || 2,
          gateSettings
        })
      });
      showMessage('#runMessage', `已使用「${scheme.name}」开始${gateSettings.enabled ? '门禁生成与质控' : '院内生成'}${autoAnalyze ? '，完成后将自动评测…' : '（本次不评测）…'}`);
      await loadRuns();
      await loadCompare(data.runId);
      pollRunProgress(data.runId);
    } catch (error) {
      showMessage('#runMessage', error.message, 'error');
    } finally {
      $('#startRunBtn').disabled = false;
    }
  });
}

function pollRunProgress(runId) {
  clearInterval(state.runTimer);
  const box = $('#runProgress');
  box.classList.remove('hidden');
  let misses = 0;
  const tick = async () => {
    try {
      const data = await api(`/api/lab/runs/${encodeURIComponent(runId)}/progress`);
      misses = 0;
      const p = data.run.progress || {};
      const a = data.run.analysis;
      const evaluating = a && a.status !== 'pending';
      const done = evaluating ? a.analyzedCases || 0 : p.completedCases || 0;
      const percent = p.totalCases ? Math.round(done / p.totalCases * 100) : 0;
      $('#runProgressFill').style.width = `${percent}%`;
      const stage = p.stage && data.run.status === 'running'
        ? `（正在跑第 ${p.currentCase} 行的 ${p.stage}）` : '';
      $('#runProgressText').textContent = `${evaluationLabel(data.run)}：${done} / ${p.totalCases || 0}${stage}`;
      if (state.currentRun?.id === runId) renderAnalysisInfo({ ...state.currentRun, status: data.run.status, analysis: a, summary: data.run.summary });
      if (!data.running && !data.analyzing) {
        clearInterval(state.runTimer);
        showMessage('#runMessage', `${evaluationLabel(data.run)}。${getModelSummary(data.run) ? '可前往「对比分析」查看结果' : '当前不统计问题占比，可在对比分析中重试评测'}`,
          ['failed', 'partial', 'interrupted'].includes(a?.status) || ['failed', 'interrupted'].includes(data.run.status) ? 'error' : '');
        await loadHistory();
        await loadCompare(runId);
      }
    } catch (error) {
      // 轮询期间偶发失败（任务还没落盘、服务正在重写数据文件等）先重试几次，
      // 否则一次瞬时错误就会终止进度显示，让人误以为任务失败了（后台其实还在跑）
      misses += 1;
      if (misses <= 3) return;
      clearInterval(state.runTimer);
      showMessage('#runMessage', error.message, 'error');
    }
  };
  tick();
  state.runTimer = setInterval(tick, 2500);
}

// ============================== Step 5 对比分析 ==============================

function fillCompareSelect() {
  const select = $('#compareRunSelect');
  if (!select) return;
  const current = select.value;
  select.innerHTML = state.runs.map(run => `<option value="${run.id}">${escapeHtml(schemeLabel(run))} ｜ ${escapeHtml(runModeLabel(run))} ｜ ${escapeHtml(run.name || run.id)}（${run.caseCount || 0} 条）</option>`).join('') || '<option value="">暂无测试记录</option>';
  if (current) select.value = current;
}

async function loadCompare(runId) {
  if (!runId) runId = $('#compareRunSelect').value;
  if (!runId) return;
  const data = await api(`/api/lab/runs/${encodeURIComponent(runId)}`);
  // 换了一条记录就把门禁效果筛选复位，避免「切过去是空的」这种困惑
  if (state.currentRun?.id !== data.run.id) state.gateVerdict = 'all';
  state.currentRun = data.run;
  $('#compareRunSelect').value = runId;
  renderCompare(data.run);
  $('#analyzeRunBtn').disabled = !!data.running || !!data.analyzing;
  if (data.running || data.analyzing) pollRunProgress(runId);
}

/** 找出两段文本的公共前后缀，返回 [前缀, 差异, 后缀]，用于高亮"哪里不一样" */
function diffPair(a, b) {
  const A = String(a || '');
  const B = String(b || '');
  const max = Math.min(A.length, B.length);
  let start = 0;
  while (start < max && A[start] === B[start]) start += 1;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return {
    a: [A.slice(0, start), A.slice(start, endA), A.slice(endA)],
    b: [B.slice(0, start), B.slice(start, endB), B.slice(endB)]
  };
}

/** 把 [前缀, 差异, 后缀] 拼成 HTML，差异部分用 <mark> 标出 */
function markHtml(parts) {
  if (!parts[1]) return escapeHtml(parts[0] + parts[2]);
  return `${escapeHtml(parts[0])}<mark>${escapeHtml(parts[1])}</mark>${escapeHtml(parts[2])}`;
}

/**
 * 渲染问题列表：每条问题一段「人话说明」+「应为 / 实际」对照（差异高亮）+「怎么改」。
 * 旧记录没有 expected/actual 字段时，自动只显示原来的描述，保证兼容。
 */
function renderIssueList(issues, opts = {}) {
  if (!issues || !issues.length) return '<span class="issue-none">无明显问题</span>';
  return `<ul class="issue-list">${issues.map(item => {
    const tag = `${escapeHtml(item.scope)}·${escapeHtml(item.type)}${opts.withSeverity && item.severity ? `·${escapeHtml(item.severity)}` : ''}`;
    const rows = [];
    const canDiff = item.type === '字段不一致' && item.expected && item.actual;
    const parts = canDiff ? diffPair(item.expected, item.actual) : null;
    if (item.expected) {
      rows.push(`<div class="diff-row"><span class="diff-k">应为</span><span class="diff-v">${parts ? markHtml(parts.a) : escapeHtml(item.expected)}</span></div>`);
    }
    if (item.actual) {
      rows.push(`<div class="diff-row"><span class="diff-k">实际</span><span class="diff-v">${parts ? markHtml(parts.b) : escapeHtml(item.actual)}</span></div>`);
    }
    if (item.evidence) {
      rows.push(`<div class="diff-row"><span class="diff-k">依据</span><span class="diff-v">${escapeHtml(item.evidence)}</span></div>`);
    }
    if (item.fix) {
      rows.push(`<div class="diff-row fix"><span class="diff-k">怎么改</span><span class="diff-v">${escapeHtml(item.fix)}</span></div>`);
    }
    return `<li class="${item.scope === '场景一' ? 's1' : 's2'}"><strong>${tag}</strong>：${escapeHtml(item.description)}${rows.length ? `<div class="issue-diff">${rows.join('')}</div>` : ''}</li>`;
  }).join('')}</ul>`;
}

function renderCompare(run) {
  // 两种测试模式展示不同的对比表，二选一：
  //   门禁前后效果对比 → 只显示门禁前/后 6 列表格（gateComparePanel）
  //   院内 Copilot 直连 → 只显示原来的 问题详情 8 列表格（compareTable）
  const gateMode = !!run.gateSettings?.enabled;
  const gatePanel = $('#gateComparePanel');
  gatePanel.innerHTML = gateMode ? renderGatePanel(run, state.onlyIssues, state.gateVerdict) : '';
  gatePanel.classList.toggle('hidden', !gateMode);
  $('#compareTableWrap').classList.toggle('hidden', gateMode);
  // 门禁前后效果对比只看门禁效果，不提供「提示词修改建议」（那是直连模式问题分析的产物）
  $('#adviceBox').classList.toggle('hidden', gateMode);
  const analyzeDesc = $('#analyzeDesc');
  if (analyzeDesc) {
    analyzeDesc.textContent = gateMode
      ? '把同一次门禁请求的「门禁前报告 / 门禁后报告」连同原始口述、清洗口述、模板与院内参考报告交给分析模型，给出「门禁效果分析」列的评价（结论、修改依据、残留与新增问题）。'
      : '把每条样例的「原始口述 / 场景一输出 / 场景二输出 / 院内正确报告」交给模型对比，判断问题出在场景一还是场景二，结果会覆盖下方「问题详情」列。';
  }
  const analyzeTitle = $('#analyzeTitle');
  if (analyzeTitle) analyzeTitle.textContent = gateMode ? '门禁效果分析（模型对比）' : '问题详情（模型对比）';
  // 切换记录时清掉上一次生成的建议，避免误读
  $('#adviceContent').classList.add('hidden');
  showMessage('#adviceMessage', '');
  showMessage('#analyzeMessage', '');
  fillAnalyzeModelSelect();
  renderAnalysisInfo(run);

  const ready = getModelSummary(run);
  const summary = ready || {};
  const waiting = evaluationLabel(run);
  $('#genAdviceBtn').disabled = !ready;
  const scope1 = summary.scopeCount?.['场景一'] || 0;
  const scope2 = summary.scopeCount?.['场景二'] || 0;
  $('#compareSummary').innerHTML = [
    ['样例总数', run.caseCount || 0],
    ['有问题样例', ready ? `${summary.casesWithIssue}（${summary.issueRate}）` : waiting],
    ['场景一 问题数', ready ? scope1 : '—'],
    ['场景二 问题数', ready ? scope2 : '—'],
    ['高严重问题', ready ? summary.severityCount?.['高'] || 0 : '—'],
    ['生成模型', run.scenario2?.modelName || '']
  ].map(([label, value]) => `
    <div class="summary-card"><h3>${escapeHtml(label)}</h3><dl><dd>${escapeHtml(value)}</dd></dl></div>
  `).join('');

  // 结论条只保留「没问题」这一句。
  // 有问题时不再写「问题主要集中在…」——那和上方统计卡片（场景一/场景二问题数）完全重复。
  const verdict = $('#compareVerdict');
  const clean = !!ready && summary.casesWithIssue === 0;
  verdict.classList.toggle('ok', clean);
  const gateNote = run.gateSettings?.enabled ? '门禁前后效果见下方表格。' : '';
  const verdictText = clean
    ? `未发现明显问题：模型输出与院内报告基本一致。${gateNote}`
    : ready ? gateNote : `${waiting}：整批评测完成后才发布问题占比，未评测样例不计为通过。`;
  if (verdictText) {
    verdict.classList.remove('hidden');
    verdict.textContent = verdictText;
  } else {
    verdict.classList.add('hidden');
    verdict.textContent = '';
  }
  const scopeSet = new Set(adviceScopeRows(run));
  const rows = (run.results || []).filter(item => !state.onlyIssues || modelIssues(item).length || item.issuesSource !== 'model' || needsGateReview(item));
  $('#compareTable tbody').innerHTML = rows.map((item, index) => {
    const issues = modelIssues(item);
    const issueHtml = item.issuesSource === 'model' ? renderIssueList(issues) : escapeHtml(caseEvaluationLabel(item));
    const included = scopeSet.has(item.rowNumber);
    // 「纳入建议」开关：只对检出了问题的案例显示；分析错的可以点掉，不进建议
    const scopeCell = ready && issues.length
      ? `<button type="button" class="scope-btn${included ? ' on' : ''}" data-scope-row="${item.rowNumber}">${included ? '已纳入' : '纳入'}</button>`
      : '<span class="muted-cell">—</span>';
    return `
      <tr>
        <td>${index + 1}</td>
        <td><span class="tag ${item.issuesSource === 'model' && !issues.length ? 'ok' : 's1'}">${escapeHtml(caseEvaluationLabel(item))}</span>${issues.some(i => i.scope === '场景一') ? '<span class="tag s1">场景一</span>' : ''}${issues.some(i => i.scope === '场景二') ? '<span class="tag s2">场景二</span>' : ''}${item.issuesSource === 'model' ? '<span class="tag model">模型</span>' : ''}</td>
        <td>${scopeCell}</td>
        <td class="compare-cell muted-cell">${escapeHtml(item.originalVoice)}</td>
        <td class="compare-cell">${escapeHtml(item.scenario1ProcessedText || item.scenario1Output)}</td>
        <td class="compare-cell muted-cell">${escapeHtml(item.finalReport)}</td>
        <td class="compare-cell">${escapeHtml(generatedReportText(item) || item.scenario2Output || '')}</td>
        <td>${issueHtml}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="8" class="empty-text">暂无数据</td></tr>';

  renderAdviceScopeBar(run);
}

/**
 * 本次「提示词修改建议」要纳入的案例行号。
 * 没设置过（run.adviceRows 为 undefined）→ 默认把所有「有问题」的案例都纳入；
 * 设置过 → 以勾选的为准（可以一个都不选）。
 */
function adviceScopeRows(run) {
  const withIssues = (run?.results || []).filter(item => modelIssues(item).length).map(item => item.rowNumber);
  if (!Array.isArray(run?.adviceRows)) return withIssues;
  const picked = new Set(run.adviceRows);
  return withIssues.filter(row => picked.has(row));
}

/** 建议面板顶部的勾选汇总 + 全选/全不选 */
function renderAdviceScopeBar(run) {
  const bar = $('#adviceScopeBar');
  if (!bar) return;
  const withIssues = (run?.results || []).filter(item => modelIssues(item).length);
  const picked = adviceScopeRows(run);
  const pickedSet = new Set(picked);
  const issueCount = withIssues
    .filter(item => pickedSet.has(item.rowNumber))
    .reduce((sum, item) => sum + item.issues.length, 0);
  bar.innerHTML = `
    <span>纳入建议：<strong>${picked.length}</strong> / ${withIssues.length} 个有问题案例（共 <strong>${issueCount}</strong> 项问题）</span>
    <span class="muted-cell">在下表「纳入建议」列逐条点选——分析错的案例点掉，就不会进建议。</span>`;
}

/** 保存勾选结果（写进记录，刷新页面不丢），并就地更新按钮与汇总，避免整表重绘 */
async function saveAdviceScope(run, rows) {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  try {
    await api(`/api/lab/runs/${encodeURIComponent(run.id)}/advice-scope`, {
      method: 'PUT',
      body: JSON.stringify({ rows: sorted })
    });
  } catch (error) {
    showMessage('#adviceMessage', error.message, 'error');
    return;
  }
  run.adviceRows = sorted;
  const pickedSet = new Set(adviceScopeRows(run));
  $$('#compareTable [data-scope-row]').forEach(btn => {
    const on = pickedSet.has(Number(btn.dataset.scopeRow));
    btn.classList.toggle('on', on);
    btn.textContent = on ? '已纳入' : '纳入';
  });
  renderAdviceScopeBar(run);
}

// ---------------------- 模型对比分析 ----------------------

const ANALYSIS_MODEL_KEY = 'lab.analyzeModelId.deepseek-v2';

/**
 * 填装「分析模型」下拉。
 * 优先用这次会话里选过的，其次用上次记住的，最后才回落为本记录场景二所用模型。
 * （场景二常用院内 Copilot，若 5894 没起，分析会直接失败，所以不要无脑默认它）
 */
function fillAnalyzeModelSelect() {
  const select = $('#analyzeModel');
  if (!select) return;
  const keep = select.value;
  const options = state.models
    .filter(m => m.enabled)
    .map(m => {
      const tag = adapterShortTag(m.adapter || 'openai');
      return `<option value="${m.id}">[${tag}] ${escapeHtml(m.name)}</option>`;
    })
    .join('');
  select.innerHTML = `<option value="">（默认：院外 DeepSeek）</option>${options}`;
  const remembered = localStorage.getItem(ANALYSIS_MODEL_KEY) || '';
  const exists = value => [...select.options].some(option => option.value === value);
  if (keep && exists(keep)) select.value = keep;
  else if (remembered && exists(remembered)) select.value = remembered;
  else {
    try { select.value = selectAnalysisModel(state.models).id; }
    catch (error) { showMessage('#analyzeMessage', error.message, 'error'); }
  }
}

/** 从「测试记录」列表直接发起重新分析 */
async function analyzeFromList(runId) {
  const run = (state.runs || []).find(item => item.id === runId);
  if (!run) return;
  if (run.status !== 'completed') {
    showMessage('#runMessage', '这条记录还没跑完，跑完再分析', 'error');
    return;
  }
  const modelName = $('#analyzeModel')?.selectedOptions?.[0]?.textContent || '默认模型';
  const ok = confirm(
    `将用当前「对比分析提示词」重新分析这条记录的 ${run.caseCount || ''} 条样例。\n\n`
    + `分析模型：${modelName.trim()}\n`
    + `每批 5 条、逐批调用模型，预计 5~15 分钟；期间可以关闭页面，结果会自动保存。\n\n`
    + '确定开始吗？'
  );
  if (!ok) return;
  await loadCompare(runId);
  switchView('compare');
  await runAnalysis();
}

/** 展示上一次模型分析的信息（模型、批次、更新时间） */
function renderAnalysisInfo(run) {
  const box = $('#analyzeSummary');
  if (!box) return;
  const analysis = run.analysis;
  if (!analysis) {
    box.textContent = `${schemeLabel(run)} ｜ ${evaluationLabel(run)}。旧规则结果不参与新统计，请先运行模型评测。`;
    return;
  }
  const statusText = evaluationLabel(run);
  const parts = [
    `提示词方案：<strong>${escapeHtml(schemeLabel(run))}</strong>（使用运行时快照）`,
    `问题详情来源：<strong>模型分析</strong>（${escapeHtml(analysis.modelName || '')}，${statusText}）`,
    `批次 成功 ${analysis.doneBatches || 0} / 失败 ${analysis.failedBatches || 0}${analysis.retriedBatches ? ` / 自动重试 ${analysis.retriedBatches}` : ''}（共 ${analysis.totalBatches || 0} 批，每批 ${analysis.batchSize || ''} 例）`,
    `已评测 ${analysis.analyzedCases || 0} / ${run.caseCount || run.results?.length || 0} 条样例`
  ];
  if (analysis.updatedAt) parts.push(`更新于 ${formatTime(analysis.updatedAt)}`);
  box.innerHTML = parts.join(' ｜ ');
  if (analysis.error) {
    box.innerHTML += `<div class="message error">${escapeHtml(analysis.error)}${analysis.failedRows?.length ? `（未覆盖行号：${escapeHtml(analysis.failedRows.join(', '))}，不计为通过，不使用规则兜底）` : ''}</div>`;
  }
}

async function runAnalysis() {
  const run = state.currentRun;
  if (!run) { showMessage('#analyzeMessage', '请先选择测试记录', 'error'); return; }
  if (run.status !== 'completed') { showMessage('#analyzeMessage', '请等测试跑完再做模型分析', 'error'); return; }
  const btn = $('#analyzeRunBtn');
  btn.disabled = true;
  btn.textContent = '分析中…';
  showMessage('#analyzeMessage', '正在逐批调用模型对比，请保持页面打开…');
  try {
    await api(`/api/lab/runs/${encodeURIComponent(run.id)}/analyze`, {
      method: 'POST',
      body: JSON.stringify({
        modelId: $('#analyzeModel').value,
        batchSize: Number($('#analyzeBatch').value) || 5
      })
    });
    run.summary = null;
    run.analysis = { status: 'running', analyzedCases: 0 };
    run.results.forEach(item => { item.issues = []; item.issuesSource = 'pending'; });
    renderCompare(run);
    await pollAnalysis(run.id);
  } catch (error) {
    showMessage('#analyzeMessage', error.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '用模型重新分析';
  }
}

/** 轮询分析进度，结束后重新加载记录 */
async function pollAnalysis(runId) {
  const box = $('#analyzeProgress');
  box.classList.remove('hidden');
  let rounds = 0;
  let misses = 0;
  try {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      rounds += 1;
      let data;
      try {
        data = await api(`/api/lab/runs/${encodeURIComponent(runId)}/progress`);
        misses = 0;
      } catch (error) {
        // 分析在后台持续重写结果文件，轮询偶发失败先跳过本轮，不要中断进度显示
        misses += 1;
        if (misses <= 3) continue;
        throw error;
      }
      const analysis = data.run?.analysis;
      if (analysis) {
        const total = analysis.totalBatches || 0;
        const done = (analysis.doneBatches || 0) + (analysis.failedBatches || 0);
        const pct = total ? Math.round((done / total) * 100) : 0;
        $('#analyzeProgressFill').style.width = `${pct}%`;
        $('#analyzeProgressText').textContent = `已处理 ${done}/${total} 批（成功 ${analysis.doneBatches || 0}，失败 ${analysis.failedBatches || 0}）｜已更新 ${analysis.analyzedCases || 0} 条样例`;
      }
      if (!data.analyzing) break;
      if (rounds > 600) break; // 兜底：最多等 20 分钟
    }
  } finally {
    box.classList.add('hidden');
    $('#analyzeProgressFill').style.width = '0%';
  }
  await loadHistory();
  if (state.currentRun?.id !== runId) return;
  await loadCompare(runId);
  const run = state.currentRun;
  const retried = run?.analysis?.retriedBatches || 0;
  const retryNote = retried ? `（另有 ${retried} 批模型漏行/截断，已自动重试补齐）` : '';
  if (run?.analysis?.status === 'failed') {
    showMessage('#analyzeMessage', run.analysis.error || '模型分析失败', 'error');
  } else if (run?.analysis?.failedBatches) {
    showMessage('#analyzeMessage', `部分评测失败，暂不发布整批问题占比。可重试评测${retryNote}`, 'error');
  } else if (!getModelSummary(run)) {
    showMessage('#analyzeMessage', `${evaluationLabel(run)}，暂不发布问题占比`, 'error');
  } else {
    showMessage('#analyzeMessage', retried ? `模型分析完成${retryNote}` : '模型分析完成');
  }
}

function initCompare() {
  // 建议里的提示词代码块：一键复制，并自动剥掉【改N】改动标记
  $('#adviceContent').addEventListener('click', async event => {
    const btn = event.target.closest('.advice-copy');
    if (!btn) return;
    const pre = btn.parentElement.querySelector('.advice-code');
    if (!pre) return;
    const text = (pre.textContent || '').replace(/【改\d+】\s*/g, '').trim();
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = `已复制 ${text.length} 字 ✓`;
    } catch {
      // 无剪贴板权限时退化为选中，让用户自己按 Cmd+C
      const range = document.createRange();
      range.selectNodeContents(pre);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      btn.textContent = '已选中，请按 Cmd+C';
    }
    setTimeout(() => { btn.textContent = original; }, 2000);
  });

  // 门禁效果筛选：点「有改进 / 无明显变化 / 变差 / 无法判断」只看这一类
  $('#gateComparePanel').addEventListener('click', event => {
    const chip = event.target.closest('[data-gate-verdict]');
    if (!chip || !state.currentRun) return;
    state.gateVerdict = chip.dataset.gateVerdict;
    renderCompare(state.currentRun);
  });

  // 「纳入建议」开关：点一下纳入/取消，结果写进记录
  $('#compareTable').addEventListener('click', event => {
    const btn = event.target.closest('[data-scope-row]');
    if (!btn || !state.currentRun) return;
    const row = Number(btn.dataset.scopeRow);
    const current = new Set(adviceScopeRows(state.currentRun));
    if (current.has(row)) current.delete(row);
    else current.add(row);
    saveAdviceScope(state.currentRun, [...current]);
  });

  $('#analyzeRunBtn').addEventListener('click', runAnalysis);
  $('#analyzeModel').addEventListener('change', event => {
    localStorage.setItem(ANALYSIS_MODEL_KEY, event.target.value);
  });
  $('#compareRunSelect').addEventListener('change', () => loadCompare($('#compareRunSelect').value));
  $('#onlyIssues').addEventListener('change', event => {
    state.onlyIssues = event.target.checked;
    if (state.currentRun) renderCompare(state.currentRun);
  });
  $('#exportRunBtn').addEventListener('click', () => {
    const runId = $('#compareRunSelect').value;
    if (!runId) return;
    window.location.href = `/api/lab/runs/${encodeURIComponent(runId)}/export`;
  });
  $('#genAdviceBtn').addEventListener('click', generateAdvice);
}

/** 生成「提示词修改建议」：把本次测试检出的问题 + 当前提示词交给模型分析 */
async function generateAdvice() {
  const run = state.currentRun;
  if (!run) { showMessage('#adviceMessage', '请先选择测试记录', 'error'); return; }
  const rows = adviceScopeRows(run);
  if (!rows.length) {
    showMessage('#adviceMessage', '还没有勾选任何案例：请先在下方「纳入建议」列勾选你人工确认有问题的案例', 'error');
    return;
  }
  const btn = $('#genAdviceBtn');
  btn.disabled = true;
  btn.textContent = '分析中…';
  showMessage('#adviceMessage', `正在结合你勾选的 ${rows.length} 个案例生成建议（要输出两份完整提示词，约几分钟），请稍候…`);
  try {
    const data = await api(`/api/lab/runs/${encodeURIComponent(run.id)}/advice`, {
      method: 'POST',
      body: JSON.stringify({ modelId: $('#analyzeModel').value, rows })
    });
    if (state.currentRun?.id !== run.id) return;
    const counts = data.counts || {};
    const scopeText = data.scopeCases ? ` ｜ 本次纳入 ${data.scopeCases} 个案例` : '';
    $('#adviceContent').innerHTML = [
      `<p class="muted-cell">提示词方案：${escapeHtml(schemeLabel(run))}（运行时版本） ｜ 分析模型：${escapeHtml(data.modelName || '')} ｜ 问题：场景一 ${counts.scope1 || 0} 项，场景二 ${counts.scope2 || 0} 项${scopeText}</p>`,
      `<div class="advice-text">${renderAdviceMarkdown(data.advice)}</div>`
    ].join('');
    $('#adviceContent').classList.remove('hidden');
    showMessage('#adviceMessage', '');
  } catch (error) {
    showMessage('#adviceMessage', error.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '分析并生成建议';
  }
}

/** 轻量 Markdown 渲染：标题 / 引用 / 列表 / 加粗 / ```代码块，够显示建议即可 */
function renderAdviceMarkdown(text) {
  const inline = value => value.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const out = [];
  let codeLines = null;
  const flushCode = () => {
    if (codeLines === null) return;
    out.push(`<div class="advice-code-box"><button type="button" class="advice-copy secondary">复制（自动去掉【改N】标记）</button><pre class="advice-code">${escapeHtml(codeLines.join('\n'))}</pre></div>`);
    codeLines = null;
  };
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    // ``` 围栏整段原样放进 <pre>，方便直接选中复制「修订后的提示词全文」
    if (/^```/.test(trimmed)) {
      if (codeLines === null) codeLines = [];
      else flushCode();
      continue;
    }
    if (codeLines !== null) { codeLines.push(line); continue; }
    if (!trimmed) { out.push(''); continue; }
    if (/^#{1,6}\s+/.test(trimmed)) {
      out.push(`<h4 class="advice-h">${inline(escapeHtml(trimmed.replace(/^#{1,6}\s+/, '')))}</h4>`);
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      out.push(`<blockquote class="advice-quote">${inline(escapeHtml(trimmed.replace(/^>\s?/, '')))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      out.push(`<p class="advice-li">· ${inline(escapeHtml(trimmed.replace(/^[-*]\s+/, '')))}</p>`);
      continue;
    }
    out.push(`<p class="advice-p">${inline(escapeHtml(trimmed))}</p>`);
  }
  flushCode();
  return out.join('');
}

// ============================== 对比分析 · 导入记录 ==============================
// 六列：本段口述 / 修正结果 / 生成所见 / 生成结论 / 正式报告所见 / 正式报告结论
// 与「测试记录」链路完全独立：这里没有提示词与模板快照，只做「差别点 → 根因 → 真实问题点」三步复盘。

const CMP_IMPORT_FIELDS = [
  { key: 'voiceText', label: '本段口述', required: true },
  { key: 'fixedText', label: '修正结果' },
  { key: 'genFindings', label: '生成所见' },
  { key: 'genConclusion', label: '生成结论' },
  { key: 'finalFindings', label: '正式报告所见' },
  { key: 'finalConclusion', label: '正式报告结论' }
];

// 键名升到 v2：旧键里存的是千问等历史选择，不清掉会盖住后端推荐的新默认模型
const CMP_IMPORT_MODEL_KEY = 'lab.cmpImportModelId.v2';
const CMP_IMPORT_ROUNDS_KEY = 'lab.cmpImportRounds';

/** 切换对比分析的数据来源 */
function switchCompareSource(source) {
  state.compareSource = source;
  $$('[data-compare-source]').forEach(btn => btn.classList.toggle('active', btn.dataset.compareSource === source));
  $('#compareRunPane').classList.toggle('hidden', source !== 'run');
  $('#compareImportPane').classList.toggle('hidden', source !== 'import');
  if (source === 'import' && !state.compareImports.length) {
    loadCompareImports().catch(() => {});
  }
}

async function loadCompareImports() {
  try {
    const data = await api('/api/lab/compare-imports');
    state.compareImports = data.batches || [];
  } catch (error) {
    state.compareImports = [];
    console.error('加载对比分析导入记录失败:', error);
  }
  renderCompareImportTable();
}

function renderCompareImportTable() {
  const tbody = $('#cmpImportTable tbody');
  if (!tbody) return;
  if (!state.compareImports.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-text">还没有导入过对比记录</td></tr>';
    return;
  }
  tbody.innerHTML = state.compareImports.map(batch => `
    <tr>
      <td>
        <div class="cell-title">${escapeHtml(batch.name || batch.id)}</div>
        <div class="muted-cell">${escapeHtml(batch.sheetName || '')}</div>
      </td>
      <td class="muted-cell">${escapeHtml(batch.filename || '—')}</td>
      <td>${batch.usable || 0} / ${batch.total || 0}</td>
      <td>${batch.analyzed || 0} / ${batch.usable || 0}</td>
      <td class="muted-cell">${formatTime(batch.createdAt)}</td>
      <td class="row-actions">
        <button type="button" data-cmp-open="${batch.id}">打开</button>
        <button type="button" class="ghost-danger" data-cmp-delete="${batch.id}">删除</button>
      </td>
    </tr>
  `).join('');
}

async function uploadCompareImportFile(file) {
  showMessage('#cmpImportMessage', `正在上传解析 ${file.name}…`);
  try {
    const form = new FormData();
    form.append('file', file);
    const response = await fetch('/api/lab/compare-imports/upload', { method: 'POST', body: form });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || '上传失败');
    state.cmpImportToken = data.token;
    state.cmpImportFilename = data.filename;
    $('#cmpImportSheet').innerHTML = (data.sheets || []).map((name, index) => `<option value="${index}">${escapeHtml(name)}</option>`).join('');
    $('#cmpImportSheet').value = '0';
    $('#cmpImportConfirmBox').classList.remove('hidden');
    if (!$('#cmpImportName').value.trim()) {
      $('#cmpImportName').value = (data.filename || '').replace(/\.(xls|xlsx)$/i, '');
    }
    applyCompareImportPreview(data, 0);
    showMessage('#cmpImportMessage', `已解析 ${data.filename}，请核对六列映射`);
  } catch (error) {
    showMessage('#cmpImportMessage', error.message, 'error');
  }
}

/** 渲染六列映射下拉 + 预览表 */
function applyCompareImportPreview(data, sheetIndex) {
  state.cmpImportSheetIndex = sheetIndex;
  const headers = data.headers || [];
  const suggestions = data.suggestions || {};
  $('#cmpImportMapping').innerHTML = CMP_IMPORT_FIELDS.map(field => {
    const selected = suggestions[field.key] || '';
    const options = ['<option value="">（不映射）</option>'].concat(
      headers.map(header => `<option value="${escapeHtml(header)}"${header === selected ? ' selected' : ''}>${escapeHtml(header)}</option>`)
    ).join('');
    return `<label><span>${escapeHtml(field.label)}${field.required ? '<em>必填</em>' : ''}</span><select data-cmp-field="${field.key}">${options}</select></label>`;
  }).join('');

  const preview = data.preview || [];
  const shown = headers.slice(0, 6);
  $('#cmpImportPreviewTable thead').innerHTML = `<tr>${shown.map(header => `<th>${escapeHtml(header)}</th>`).join('')}</tr>`;
  $('#cmpImportPreviewTable tbody').innerHTML = preview.map(row => `
    <tr>${shown.map(header => `<td class="compare-cell muted-cell">${escapeHtml(String(row[header] ?? '').slice(0, 90))}</td>`).join('')}</tr>
  `).join('') || `<tr><td colspan="${shown.length}" class="empty-text">没有可预览的数据行</td></tr>`;
}

function renderCmpImportModelSelect() {
  const select = $('#cmpImportModel');
  if (!select) return;
  const models = state.cmpImportModels || state.models || [];
  // 后端推荐模型排第一，避免欠费/不可用模型占首位被默认选中
  const preferredId = state.cmpImportDefaultModelId || '';
  const ordered = preferredId
    ? [...models].sort((a, b) => (a.id === preferredId ? -1 : 0) - (b.id === preferredId ? -1 : 0))
    : models;
  const current = select.value || localStorage.getItem(CMP_IMPORT_MODEL_KEY) || preferredId || '';
  select.innerHTML = ordered.map(model => `<option value="${model.id}">${escapeHtml(model.name || model.model || model.id)}</option>`).join('')
    || '<option value="">（没有可用模型）</option>';
  if (current && ordered.some(model => model.id === current)) select.value = current;
}

/** 打开一份导入记录：拉全量案例并渲染复盘结果 */
async function openCompareImport(id) {
  try {
    const data = await api(`/api/lab/compare-imports/${encodeURIComponent(id)}`);
    state.currentCompareImport = data.batch;
    renderCompareImportResult(data.batch);
    setCmpImportRunning(!!data.analyzing);
    if (data.analyzing) pollCompareImport(id);
  } catch (error) {
    showMessage('#cmpImportMessage', error.message, 'error');
  }
}

/** 结论配色：场景一偏黄、场景二偏红、语音模型单独一色、口述/报告端走中性 */
function cmpVerdictClass(verdict) {
  if (verdict === '场景一缺陷') return 's1';
  if (verdict === '场景二缺陷') return 's2';
  if (verdict === '疑似语音识别错误') return 'voice';
  if (verdict === '口述缺失' || verdict === '口述错误') return 'ok';
  if (verdict === '正式报告改动') return 'doctor';
  return '';
}

/** 四环节状态的小色块：绿=正确、红=丢失/多出/改写、灰=不适用/无法判断 */
function renderChainStates(cause) {
  // ①口述原句：模型用 voiceSide 记原话，「（未提及）」表示口述没提
  const voiceText = String(cause.voiceSide || '').trim();
  const voiceState = !voiceText ? '无法判断'
    : /^（未提及）$|^\(未提及\)$/.test(voiceText) ? '缺失'
    : '原文';
  const items = [
    ['①口述', voiceState],
    ['②转写', cause.transcribeState || ''],
    ['③场景一', cause.scene1State || ''],
    ['④场景二', cause.scene2State || ''],
    ['⑤正式报告', cause.finalReportState || '']
  ];
  const tone = state => {
    if (!state || state === '无法判断') return 'unknown';
    if (state === '正确' || state === '原文') return 'ok';
    if (state === '不适用') return 'na';
    return 'bad';
  };
  return `<div class="chain-states">${items.map(([label, state]) => `
    <span class="chain-chip ${tone(state)}" title="${escapeHtml(label)}：${escapeHtml(state || '未判定')}">
      ${escapeHtml(label)}<b>${escapeHtml(state || '—')}</b>
    </span>`).join('')}</div>`;
}

/** 把带标记的片段渲染成 HTML：
 *  del 红线删除、add 绿底新增、mod 整段被改写（无字符被删、只是多了内容）*/
function renderDiffPieces(pieces) {
  return (pieces || []).map(piece => {
    const text = escapeHtml(piece.text);
    if (piece.kind === 'add') {
      return `<ins class="cmp-mark add"${piece.peer ? ` title="生成报告写的是：${escapeHtml(piece.peer)}"` : ''}>${text}</ins>`;
    }
    if (piece.kind === 'del') {
      return `<del class="cmp-mark del"${piece.peer ? ` title="正式报告改成：${escapeHtml(piece.peer)}"` : ''}>${text}</del>`;
    }
    if (piece.kind === 'mod') {
      return `<mark class="cmp-mark mod"${piece.peer ? ` title="正式报告补了：${escapeHtml(piece.peer)}"` : ''}>${text}</mark>`;
    }
    return text;
  }).join('');
}

/** 差异统计小徽标 */
function renderDiffBadge(stats, compact = false) {
  if (!stats) return '';
  const parts = [];
  if (stats.del) parts.push(`<span class="cmp-stat del">删 ${stats.del}</span>`);
  if (stats.add) parts.push(`<span class="cmp-stat add">增 ${stats.add}</span>`);
  if (stats.change) parts.push(`<span class="cmp-stat change">改 ${stats.change}</span>`);
  if (!parts.length) return compact ? '' : '<span class="cmp-stat same">一致</span>';
  return `<span class="cmp-stat-group">${parts.join('')}</span>`;
}

/** 四列一行的对照行：口述 / 修正结果 / 生成报告 / 正式报告 */
function renderCompareRow(item, index, openByDefault) {
  const a = item.analysis || {};
  const diff = item.diff || {};
  const findings = diff.findings || { generated: [], final: [], stats: null };
  const conclusion = diff.conclusion || { generated: [], final: [], stats: null };
  const merged = a.mergeInfo || {};
  const unstable = (merged.unstable || []).length;

  const diffRows = (a.differences || []).map(d => {
    const cause = (a.rootCauses || []).find(c => Number(c.seq) === Number(d.seq));
    return `
      <tr>
        <td>${escapeHtml(String(d.seq))}</td>
        <td>${escapeHtml(d.location || '—')}
          ${d.rounds && merged.rounds > 1 ? `<span class="cmp-rounds" title="在 ${d.rounds} / ${merged.rounds} 轮中被判出">${d.rounds}/${merged.rounds} 轮</span>` : ''}
        </td>
        <td class="compare-cell">${escapeHtml(d.generatedValue || '—')}</td>
        <td class="compare-cell">${escapeHtml(d.finalValue || '—')}</td>
        <td class="muted-cell">${escapeHtml(d.summary || '')}</td>
        <td>${cause ? `<span class="tag ${cmpVerdictClass(cause.verdict)}">${escapeHtml(cause.verdict)}</span>` : '—'}</td>
      </tr>
    `;
  }).join('');

  const causeRows = (a.rootCauses || []).map(cause => `
    <div class="cmp-cause">
      <div class="cmp-cause-head">
        <span class="cmp-seq">${escapeHtml(String(cause.seq))}</span>
        <strong>${escapeHtml(cause.location || '—')}</strong>
        <span class="tag ${cmpVerdictClass(cause.verdict)}">${escapeHtml(cause.verdict)}</span>
        ${cause.rounds && merged.rounds > 1
          ? `<span class="muted-cell">${cause.agree || 0}/${merged.rounds} 轮一致</span>` : ''}
      </div>
      ${renderChainStates(cause)}
      <div class="cmp-chain">${escapeHtml(cause.checkChain || cause.reason || '')}</div>
      ${cause.reason && cause.checkChain ? `<div class="cmp-reason">结论：${escapeHtml(cause.reason)}</div>` : ''}
    </div>
  `).join('');

  const issueList = (a.realIssues || []).length
    ? `<ul class="cmp-issues">${a.realIssues.map(issue => `
        <li class="${issue.target === '场景一' ? 's1' : issue.target === '场景二' ? 's2' : ''}">
          <strong>${escapeHtml(issue.target)}</strong>：${escapeHtml(issue.problem)}
          ${issue.evidence ? `<div class="cmp-evidence">依据：${escapeHtml(issue.evidence)}</div>` : ''}
          ${issue.suggestion ? `<div class="cmp-suggest">建议：${escapeHtml(issue.suggestion)}</div>` : ''}
        </li>`).join('')}</ul>`
    : '<p class="muted-cell">该案例没有归因到场景一 / 场景二的问题点</p>';

  return `
    <details class="cmp-case" ${openByDefault ? 'open' : ''}>
      <summary>
        <span class="cmp-case-title">案例 ${index + 1}　行号 ${item.rowNumber}</span>
        <span class="muted-cell">差别点 ${(a.differences || []).length} ｜ 问题点 ${(a.realIssues || []).length}</span>
        ${unstable ? `<span class="tag s1" title="只在部分轮次被判出，建议人工确认">${unstable} 项不稳定</span>` : ''}
        ${a.consistent ? '<span class="tag ok">两份报告一致</span>' : ''}
      </summary>

      <div class="cmp-row-grid">
        <div class="cmp-col">
          <div class="cmp-col-head">本段口述</div>
          <div class="cmp-col-body">${escapeHtml(item.voiceText) || '<span class="muted-cell">（空）</span>'}</div>
        </div>
        <div class="cmp-col">
          <div class="cmp-col-head">修正结果</div>
          <div class="cmp-col-body">${escapeHtml(item.fixedText) || '<span class="muted-cell">（空）</span>'}</div>
        </div>
        <div class="cmp-col">
          <div class="cmp-col-head">生成报告</div>
          <div class="cmp-col-body">
            <div class="cmp-sec-label">所见 ${renderDiffBadge(findings.stats, true)}</div>
            <div>${renderDiffPieces(findings.generated) || '<span class="muted-cell">（空）</span>'}</div>
            <div class="cmp-sec-label">提示 ${renderDiffBadge(conclusion.stats, true)}</div>
            <div>${renderDiffPieces(conclusion.generated) || '<span class="muted-cell">（空）</span>'}</div>
          </div>
        </div>
        <div class="cmp-col cmp-col-final">
          <div class="cmp-col-head">正式报告</div>
          <div class="cmp-col-body">
            <div class="cmp-sec-label">所见</div>
            <div>${renderDiffPieces(findings.final) || '<span class="muted-cell">（空）</span>'}</div>
            <div class="cmp-sec-label">提示</div>
            <div>${renderDiffPieces(conclusion.final) || '<span class="muted-cell">（空）</span>'}</div>
          </div>
        </div>
      </div>

      <div class="cmp-block">
        <h4>第一步 · 差别点（${(a.differences || []).length} 条${merged.rounds > 1 ? `，${merged.rounds} 轮各报出的条数合计 ${merged.rawDiffs || 0}，去重后 ${merged.mergedDiffs ?? (a.differences || []).length} 条` : ''}）</h4>
        ${diffRows ? `<div class="table-wrap"><table class="cmp-diff-table">
          <thead><tr><th>#</th><th>差别点所在项</th><th>生成报告</th><th>正式报告</th><th>说明</th><th>定责</th></tr></thead>
          <tbody>${diffRows}</tbody></table></div>` : '<p class="muted-cell">两份报告没有实质差别</p>'}
      </div>
      <div class="cmp-block">
        <h4>第二步 · 差别点根因</h4>
        ${causeRows || '<p class="muted-cell">无差别点，无需归因</p>'}
      </div>
      <div class="cmp-block">
        <h4>第三步 · 该案例真实的问题点</h4>
        ${issueList}
      </div>
      ${a.summary ? `<div class="cmp-block"><h4>案例结论</h4><div class="cmp-summary-lines">${
        String(a.summary).split('\n').filter(line => line.trim()).map(line => `<p>${escapeHtml(line)}</p>`).join('')
      }</div></div>` : ''}
    </details>
  `;
}

function renderCompareImportResult(batch) {
  const cases = batch.cases || [];
  const done = cases.filter(item => item.analysis?.status === 'completed');
  const summary = summarizeCmpImport(cases);
  const bar = $('#cmpImportResultBar');
  if (bar) bar.classList.toggle('hidden', !done.length);

  $('#cmpImportSummary').innerHTML = [
    ['已分析案例', `${summary.analyzed} / ${summary.usable}`],
    ['有差别点的案例', summary.casesWithDiff],
    ['差别点合计', summary.diffCount],
    ['场景一问题', summary.targetCount['场景一']],
    ['场景二问题', summary.targetCount['场景二']],
    ['口述本身问题', summary.targetCount['口述']]
  ].map(([label, value]) => `
    <div class="summary-card"><h3>${escapeHtml(label)}</h3><dl><dd>${escapeHtml(String(value))}</dd></dl></div>
  `).join('');

  if (!done.length) {
    $('#cmpImportResult').innerHTML = `<p class="empty-text">${batch.analysis?.status === 'running' ? '正在分析，结果会逐例出现…' : '这份记录还没有分析结果，点上方「开始分析」'}</p>`;
    refreshCmpImportResumeBtn();
    return;
  }

  const failed = cases.filter(item => item.analysis?.status === 'failed');
  const failedNote = failed.length
    ? `<p class="message error">有 ${failed.length} 例分析失败（行号 ${failed.map(item => item.rowNumber).join('、')}），可再点一次「开始分析」补齐。</p>`
    : '';
  // 只跑了一部分（中断/停止/部分失败）时，在结果区顶部明说还剩多少，别让人以为总共就这么几例
  const usableAll = cases.filter(item => item.usable !== false).length;
  const leftNote = done.length && done.length < usableAll && batch.analysis?.status !== 'running'
    ? `<p class="message">还有 ${usableAll - done.length} 例没跑（共 ${usableAll} 例）。点「续跑未完成的」只补这些，已完成的结果会保留。</p>`
    : '';

  $('#cmpImportResult').innerHTML = leftNote + failedNote
    + done.map((item, index) => renderCompareRow(item, index, done.length <= 2)).join('');
  // 汇总卡片/结果变了，续跑按钮的「还剩 N 例」也要跟着变
  refreshCmpImportResumeBtn();
}

/** 前端侧汇总，与服务端 summarizeImportAnalysis 口径一致 */
function summarizeCmpImport(cases) {
  const done = cases.filter(item => item.analysis?.status === 'completed');
  const targetCount = { 场景一: 0, 场景二: 0, 口述: 0, 无: 0 };
  let casesWithDiff = 0;
  let diffCount = 0;
  for (const item of done) {
    const diffs = item.analysis?.differences || [];
    if (diffs.length) casesWithDiff += 1;
    diffCount += diffs.length;
    for (const issue of item.analysis?.realIssues || []) {
      if (Object.hasOwn(targetCount, issue.target)) targetCount[issue.target] += 1;
    }
  }
  return {
    analyzed: done.length,
    usable: cases.filter(item => item.usable !== false).length,
    casesWithDiff,
    diffCount,
    targetCount
  };
}

async function runCompareImportAnalysis(options = {}) {
  const batch = state.currentCompareImport;
  if (!batch) { showMessage('#cmpImportRunMessage', '请先在下方「已导入的对比记录」里点开一份记录', 'error'); return; }
  const modelId = $('#cmpImportModel').value;
  if (!modelId) { showMessage('#cmpImportRunMessage', '请先选择分析模型', 'error'); return; }
  const rounds = Number($('#cmpImportRounds')?.value) || 2;
  const resume = options.resume === true;
  const usable = (batch.cases || []).filter(item => item.usable !== false).length;
  const doneCount = (batch.cases || []).filter(item => item.analysis?.status === 'completed').length;
  const todo = resume ? Math.max(0, usable - doneCount) : usable;
  if (!resume && rounds > 1 && usable > 10) {
    const ok = confirm(`这份记录有 ${usable} 例，按 ${rounds} 轮分析预计耗时较长（每例每轮约 2~3 分钟）。确定继续吗？\n（想先看效果可以先导少几行，或改成 1 轮）`);
    if (!ok) return;
  }
  if (resume && todo > 0) {
    const ok = confirm(`将只补跑剩下的 ${todo} 例（已有 ${doneCount} 例结果会保留），按 ${rounds} 轮分析。确定继续吗？`);
    if (!ok) return;
  }
  setCmpImportRunning(true);
  showMessage('#cmpImportRunMessage', resume
    ? `正在续跑剩余 ${todo} 例（${rounds} 轮合并），已完成的结果会保留…`
    : `正在逐例分析（${rounds} 轮合并），结果会边跑边出现，请保持页面打开…`);
  try {
    await api(`/api/lab/compare-imports/${encodeURIComponent(batch.id)}/analyze`, {
      method: 'POST',
      body: JSON.stringify({
        modelId,
        batchSize: Number($('#cmpImportBatch').value) || 1,
        rounds,
        resume
      })
    });
    await pollCompareImport(batch.id);
  } catch (error) {
    showMessage('#cmpImportRunMessage', error.message, 'error');
  } finally {
    setCmpImportRunning(false);
  }
}

/** 统一切换「分析中 / 空闲」两个状态下的按钮与提示 */
function setCmpImportRunning(running) {
  state.cmpImportRunning = running;
  const analyzeBtn = $('#cmpImportAnalyzeBtn');
  const cancelBtn = $('#cmpImportCancelBtn');
  const resumeBtn = $('#cmpImportResumeBtn');
  if (analyzeBtn) {
    analyzeBtn.disabled = running;
    analyzeBtn.textContent = running ? '分析中…' : '开始分析';
  }
  if (cancelBtn) cancelBtn.classList.toggle('hidden', !running);
  refreshCmpImportResumeBtn();
}

/** 只刷新「续跑」按钮：渲染结果时调用它，不会误改「停止分析」的显隐 */
function refreshCmpImportResumeBtn() {
  const resumeBtn = $('#cmpImportResumeBtn');
  if (!resumeBtn) return;
  const running = Boolean(state.cmpImportRunning);
  const batch = state.currentCompareImport;
  const usable = (batch?.cases || []).filter(item => item.usable !== false).length;
  const done = (batch?.cases || []).filter(item => item.analysis?.status === 'completed').length;
  const canResume = !running && done > 0 && done < usable;
  resumeBtn.classList.toggle('hidden', !canResume);
  resumeBtn.textContent = canResume ? `续跑未完成的（还剩 ${usable - done} 例）` : '续跑未完成的';
  resumeBtn.disabled = running;
}

/** 轮询导入记录分析进度：边跑边显示已完成案例 */
async function pollCompareImport(id) {
  const box = $('#cmpImportProgress');
  box.classList.remove('hidden');
  let rounds = 0;
  try {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      rounds += 1;
      let data;
      try {
        data = await api(`/api/lab/compare-imports/${encodeURIComponent(id)}`);
      } catch {
        if (rounds > 900) break;
        continue;
      }
      const analysis = data.batch?.analysis;
      if (analysis) {
        const total = analysis.totalBatches || 0;
        const done = (analysis.doneBatches || 0) + (analysis.failedBatches || 0);
        const round = analysis.rounds > 1 ? `（第 ${analysis.currentRound || 1}/${analysis.rounds} 轮）` : '';
        $('#cmpImportProgressFill').style.width = `${total ? Math.round((done / total) * 100) : 0}%`;

        // 当前这一例已经跑了多久 —— 没有这个，模型挂 5 分钟和真卡死看起来一模一样
        const item = analysis.currentItem;
        const elapsed = item?.startedAt
          ? Math.max(0, Math.round((Date.now() - new Date(item.startedAt).getTime()) / 1000))
          : 0;
        const busy = item?.row?.length
          ? `｜正在分析第 ${(done + 1)}/${total} 批（行号 ${item.row.join('/')}）已用 ${elapsed}s`
          : '';
        $('#cmpImportProgressText').textContent =
          `已处理 ${done}/${total} 批${round}（失败 ${analysis.failedBatches || 0}）｜已完成 ${analysis.analyzedCases || 0} 例${busy}`;

        // 单次调用超过 60s 提醒一句，免得用户以为死机；不是错误，只是慢
        if (item?.row?.length && elapsed >= 60) {
          showMessage('#cmpImportRunMessage',
            `第 ${done + 1}/${total} 批（行号 ${item.row.join('/')}）正在等模型返回，已用 ${elapsed}s。`
            + `模型单次调用最慢可到 ${Math.round((analysis.callTimeoutMs || 300000) / 1000)}s 才超时，期间没有结果属正常；`
            + `若长时间不动可点「停止分析」。`);
        }
      }
      state.currentCompareImport = data.batch;
      renderCompareImportResult(data.batch);
      if (data.cancelling) {
        showMessage('#cmpImportRunMessage', '正在停止：等当前这一例跑完就收手，已完成的结果会保留…');
      }
      if (!data.analyzing) {
        const status = data.batch?.analysis?.status;
        const analysis = data.batch?.analysis || {};
        const totalCases = (data.batch?.cases || []).length;
        if (status === 'failed') {
          showMessage('#cmpImportRunMessage', analysis.error || '分析失败', 'error');
        } else if (status === 'cancelled') {
          showMessage('#cmpImportRunMessage',
            `已停止分析，保留已完成的 ${analysis.analyzedCases || 0} 例结果；可再点「开始分析」继续。`, '');
        } else if (status === 'partial') {
          showMessage('#cmpImportRunMessage', `部分案例分析失败，可再点一次「开始分析」补齐${analysis.error ? `（${analysis.error}）` : ''}`, 'error');
        } else if (data.orphaned) {
          // 磁盘还写着 running、后端却没有活动任务 = 服务重启/进程被杀，不能报成「完成」
          const left = Math.max(0, totalCases - (analysis.analyzedCases || 0));
          showMessage('#cmpImportRunMessage',
            `分析被中断：已完成 ${analysis.analyzedCases || 0}/${totalCases} 例，还剩 ${left} 例没跑。`
            + `常见原因是服务在分析过程中被重启。再点一次「开始分析」会重跑全部案例，已完成的会被覆盖。`, 'error');
        } else if (status === 'running') {
          // 兜底：状态还在跑但没有活动任务，也只是提示，不谎报完成
          showMessage('#cmpImportRunMessage',
            `分析状态异常（记录显示仍在分析，但后台已无任务），已完成 ${analysis.analyzedCases || 0}/${totalCases} 例。可点「开始分析」重跑。`, 'error');
        } else {
          showMessage('#cmpImportRunMessage', `分析完成：${analysis.analyzedCases || 0}/${totalCases} 例`);
        }
        break;
      }
      if (rounds > 900) break; // 兜底：最多等 30 分钟
    }
  } finally {
    box.classList.add('hidden');
    $('#cmpImportProgressFill').style.width = '0%';
  }
  await loadCompareImports();
}

function initCompareImport() {
  $$('[data-compare-source]').forEach(btn => {
    btn.addEventListener('click', () => switchCompareSource(btn.dataset.compareSource));
  });

  const dropzone = $('#cmpImportDropzone');
  const pickFile = () => $('#cmpImportFile').click();
  $('#cmpImportUploadBtn').addEventListener('click', event => { event.stopPropagation(); pickFile(); });
  dropzone.addEventListener('click', event => { if (!event.target.closest('button')) pickFile(); });
  $('#cmpImportFile').addEventListener('change', () => {
    const file = $('#cmpImportFile').files?.[0];
    if (file) uploadCompareImportFile(file);
  });
  ['dragenter', 'dragover'].forEach(evt => dropzone.addEventListener(evt, event => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  }));
  ['dragleave', 'dragend'].forEach(evt => dropzone.addEventListener(evt, () => dropzone.classList.remove('dragging')));
  dropzone.addEventListener('drop', event => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadCompareImportFile(file);
  });

  $('#cmpImportSheet').addEventListener('change', async event => {
    const index = Number(event.target.value) || 0;
    try {
      const data = await api('/api/lab/compare-imports/preview-sheet', {
        method: 'POST',
        body: JSON.stringify({ token: state.cmpImportToken, sheetIndex: index })
      });
      applyCompareImportPreview(data, index);
    } catch (error) {
      showMessage('#cmpImportMessage', error.message, 'error');
    }
  });

  $('#cmpImportConfirmBtn').addEventListener('click', async () => {
    const mapping = {};
    $$('#cmpImportMapping [data-cmp-field]').forEach(select => {
      if (select.value) mapping[select.dataset.cmpField] = select.value;
    });
    if (!mapping.voiceText) {
      showMessage('#cmpImportMessage', '「本段口述」必须映射一列', 'error');
      return;
    }
    const btn = $('#cmpImportConfirmBtn');
    btn.disabled = true;
    try {
      const data = await api('/api/lab/compare-imports/confirm', {
        method: 'POST',
        body: JSON.stringify({
          token: state.cmpImportToken,
          sheetIndex: state.cmpImportSheetIndex,
          name: $('#cmpImportName').value.trim(),
          mapping
        })
      });
      $('#cmpImportConfirmBox').classList.add('hidden');
      showMessage('#cmpImportMessage', `已入库：${data.batch.name}（可用 ${data.usable}/${data.total} 行）`);
      await loadCompareImports();
      await openCompareImport(data.batch.id);
    } catch (error) {
      showMessage('#cmpImportMessage', error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#cmpImportTable').addEventListener('click', async event => {
    const openBtn = event.target.closest('[data-cmp-open]');
    if (openBtn) {
      await openCompareImport(openBtn.dataset.cmpOpen);
      $('#cmpImportRunBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const delBtn = event.target.closest('[data-cmp-delete]');
    if (delBtn) {
      if (!confirm('删除这份导入记录？已分析的结果一并删除，不可恢复。')) return;
      try {
        await api(`/api/lab/compare-imports/${encodeURIComponent(delBtn.dataset.cmpDelete)}`, { method: 'DELETE' });
        if (state.currentCompareImport?.id === delBtn.dataset.cmpDelete) state.currentCompareImport = null;
        await loadCompareImports();
        $('#cmpImportResult').innerHTML = '';
        $('#cmpImportSummary').innerHTML = '';
      } catch (error) {
        showMessage('#cmpImportMessage', error.message, 'error');
      }
    }
  });

  $('#cmpImportAnalyzeBtn').addEventListener('click', runCompareImportAnalysis);
  $('#cmpImportModel').addEventListener('change', event => {
    localStorage.setItem(CMP_IMPORT_MODEL_KEY, event.target.value);
  });
  $('#cmpImportRounds')?.addEventListener('change', event => {
    localStorage.setItem(CMP_IMPORT_ROUNDS_KEY, event.target.value);
  });
  $('#cmpImportExportBtn').addEventListener('click', () => {
    const batch = state.currentCompareImport;
    if (!batch) return;
    window.open(`/api/lab/compare-imports/${encodeURIComponent(batch.id)}/export`, '_blank');
  });
  $('#cmpImportResumeBtn').addEventListener('click', () => runCompareImportAnalysis({ resume: true }));
  $('#cmpImportCancelBtn').addEventListener('click', async () => {
    const batch = state.currentCompareImport;
    if (!batch) return;
    if (!confirm('停止后已完成的案例结果会保留，未跑的部分不再分析。确定停止吗？')) return;
    try {
      await api(`/api/lab/compare-imports/${encodeURIComponent(batch.id)}/cancel`, { method: 'POST' });
      showMessage('#cmpImportRunMessage', '已发出停止请求，正在收尾（当前这一例跑完就停）…');
    } catch (error) {
      showMessage('#cmpImportRunMessage', error.message, 'error');
    }
  });
}

/** 拉取分析模型清单与默认批次大小（页面初始化时调用） */
async function loadCompareImportConfig() {
  try {
    const data = await api('/api/lab/compare-imports/config');
    state.cmpImportModels = data.models || [];
    state.cmpImportDefaultModelId = data.defaultModelId || '';
    renderCmpImportModelSelect();
    if (Number(data.defaultBatchSize)) $('#cmpImportBatch').value = data.defaultBatchSize;
    const roundsSelect = $('#cmpImportRounds');
    if (roundsSelect && Number(data.defaultRounds)) {
      const saved = localStorage.getItem(CMP_IMPORT_ROUNDS_KEY);
      const want = Number(saved) || Number(data.defaultRounds);
      const allowed = [...roundsSelect.options].map(opt => opt.value);
      roundsSelect.value = allowed.includes(String(want)) ? String(want) : String(data.defaultRounds);
    }
  } catch {
    state.cmpImportModels = state.models || [];
    renderCmpImportModelSelect();
  }
}

// ============================== 历史记录 ==============================

async function loadHistory() {
  try {
    const [overviewData, runsData, voiceData, reportsData] = await Promise.all([
      api('/api/lab/history/overview'),
      api('/api/lab/runs'),
      api('/api/lab/voice-batches'),
      api('/api/lab/reports/batches')
    ]);
    state.overview = overviewData.overview || null;
    state.runs = runsData.runs || [];
    state.voiceBatches = voiceData.batches || [];
    state.reportBatches = reportsData.batches || [];

    renderHistory();
    renderRuns();
    renderVoiceBatches();
    renderReportBatches();
    fillVoiceBatchSelect();
    fillReportBatchSelect();
    fillCompareSelect();
  } catch (error) {
    console.error('加载历史记录失败:', error);
  }
}

function renderHistory() {
  const o = state.overview || {};
  const cards = [
    ['测试次数', o.totalRuns || 0],
    ['测试样例总数', o.totalCases || 0],
    ['模型检出问题总数', o.evaluatedRuns ? o.totalIssues || 0 : '—'],
    ['场景一问题', o.evaluatedRuns ? o.scopeCount?.['场景一'] || 0 : '—'],
    ['场景二问题', o.evaluatedRuns ? o.scopeCount?.['场景二'] || 0 : '—'],
    ['口述样例', o.totalVoices || 0],
    ['历史报告', o.totalReports || 0],
    ['最近测试', o.lastRunAt ? formatShortTime(o.lastRunAt) : '—']
  ];
  $('#historyOverview').innerHTML = cards.map(([label, value]) => `
    <div class="summary-card"><h3>${escapeHtml(label)}</h3><dl><dd>${escapeHtml(value)}</dd></dl></div>
  `).join('');

  $('#tabCountRuns').textContent = state.runs.length;
  $('#tabCountVoice').textContent = state.voiceBatches.length;
  $('#tabCountReports').textContent = state.reportBatches.length;

  renderHistoryRuns();
  renderHistoryVoice();
  renderHistoryReports();
}

function renderHistoryRuns() {
  const tbody = $('#historyRunTable tbody');
  tbody.innerHTML = state.runs.map(run => {
    const canResume = run.status === 'interrupted' || run.status === 'failed';
    const summary = getModelSummary(run);
    const scope1 = summary?.scopeCount?.['场景一'] || 0;
    const scope2 = summary?.scopeCount?.['场景二'] || 0;
    const chain = [run.scenario1ModelName, run.scenario2ModelName].filter(Boolean).join(' → ') || '—';
    return `
      <tr>
        <td>
          <div class="cell-title">${escapeHtml(run.name || run.id)}</div>
          <div class="muted-cell">${escapeHtml(run.id)}</div>
          <div class="muted-cell">${escapeHtml(schemeLabel(run))}</div>
        </td>
        <td class="muted-cell">${escapeHtml(chain)}</td>
        <td class="muted-cell">${escapeHtml(run.templateName || '—')}</td>
        <td>${run.caseCount || 0}</td>
        <td>${runStatusTag(run)}</td>
        <td class="muted-cell">${summary ? `${escapeHtml(summary.issueRate)} ｜ 场景一 ${scope1} ｜ 场景二 ${scope2}` : escapeHtml(evaluationLabel(run))}</td>
        <td class="muted-cell">${formatTime(run.startedAt)}</td>
        <td class="row-actions">
          <button type="button" data-detail="${run.id}">详情</button>
          ${canResume ? `<button type="button" data-resume-history="${run.id}">继续</button>` : ''}
          <a class="plain-link" href="/api/lab/runs/${encodeURIComponent(run.id)}/export">导出</a>
          <button type="button" data-del-history="${run.id}" class="secondary">删除</button>
        </td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="8" class="empty-text">还没有测试记录</td></tr>';

  tbody.querySelectorAll('[data-detail]').forEach(btn => btn.addEventListener('click', () => showRunDetail(btn.dataset.detail)));
  tbody.querySelectorAll('[data-resume-history]').forEach(btn => btn.addEventListener('click', async () => {
    try {
      await api(`/api/lab/runs/${encodeURIComponent(btn.dataset.resumeHistory)}/resume`, {
        method: 'POST',
        body: JSON.stringify({ concurrency: 2 })
      });
      await loadHistory();
      pollRunProgress(btn.dataset.resumeHistory);
    } catch (error) {
      alert(error.message);
    }
  }));
  tbody.querySelectorAll('[data-del-history]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm('确认删除该测试记录？删除后不可恢复。')) return;
    await api(`/api/lab/runs/${encodeURIComponent(btn.dataset.delHistory)}`, { method: 'DELETE' });
    await loadHistory();
  }));
}

function renderHistoryVoice() {
  const tbody = $('#historyVoiceTable tbody');
  tbody.innerHTML = state.voiceBatches.map(batch => `
    <tr>
      <td><div class="cell-title">${escapeHtml(batch.name)}</div></td>
      <td class="muted-cell">${escapeHtml(batch.reportBatchName || '—')}</td>
      <td class="muted-cell">${escapeHtml(batch.modelName || '—')}</td>
      <td>${batch.success} / ${batch.total}</td>
      <td class="muted-cell">${formatTime(batch.createdAt)}</td>
      <td class="row-actions">
        <a class="plain-link" href="/api/lab/voice-batches/${encodeURIComponent(batch.id)}/export">导出</a>
      </td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="empty-text">还没有口述样例批次</td></tr>';
}

function renderHistoryReports() {
  const tbody = $('#historyReportTable tbody');
  tbody.innerHTML = state.reportBatches.map(batch => `
    <tr>
      <td><div class="cell-title">${escapeHtml(batch.name)}</div></td>
      <td class="muted-cell">${escapeHtml(batch.filename || '—')}</td>
      <td class="muted-cell">${escapeHtml(batch.reportColumn || '—')}</td>
      <td>${batch.totalRows || 0}</td>
      <td class="muted-cell">${formatTime(batch.createdAt)}</td>
      <td class="row-actions"><button type="button" data-view-report-history="${batch.id}">查看</button></td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="empty-text">还没有导入过历史报告</td></tr>';

  tbody.querySelectorAll('[data-view-report-history]').forEach(btn => btn.addEventListener('click', () => previewReportBatch(btn.dataset.viewReportHistory)));
}

async function showRunDetail(runId) {
  try {
    const data = await api(`/api/lab/runs/${encodeURIComponent(runId)}`);
    const run = data.run;
    state.detailRunId = runId;
    $('#drawerTitle').textContent = run.name || run.id;
    $('#drawerSubtitle').textContent = `${run.id} ｜ ${formatTime(run.startedAt)} ｜ ${(run.results || []).length} 条样例`;
    $('#drawerBody').innerHTML = renderRunDetail(run);
    $('#runDrawer').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  } catch (error) {
    alert(error.message);
  }
}

function closeRunDetail() {
  $('#runDrawer').classList.add('hidden');
  document.body.style.overflow = '';
}

function renderRunDetail(run) {
  const s = getModelSummary(run) || {};
  const configHtml = `
    <div class="detail-section">
      <h4>运行配置与汇总</h4>
      <div class="detail-grid">
        <div class="detail-item"><div class="k">状态</div><div class="v">${runStatusTag(run)}</div></div>
        <div class="detail-item"><div class="k">提示词方案</div><div class="v">${escapeHtml(schemeLabel(run))}</div></div>
        <div class="detail-item"><div class="k">评测覆盖</div><div class="v">${run.analysis?.analyzedCases || 0} / ${run.caseCount || 0}</div></div>
        <div class="detail-item"><div class="k">评测模型</div><div class="v">${escapeHtml(run.analysis?.modelName || run.evaluationModel?.name || '—')}</div></div>
        <div class="detail-item"><div class="k">样例数</div><div class="v">${run.caseCount || 0}</div></div>
        <div class="detail-item"><div class="k">口述样例批次</div><div class="v">${escapeHtml(run.voiceBatchName || '—')}</div></div>
        <div class="detail-item"><div class="k">场景一模型</div><div class="v">${escapeHtml(run.scenario1?.modelName || '—')}</div></div>
        <div class="detail-item"><div class="k">场景二模型</div><div class="v">${escapeHtml(run.scenario2?.modelName || '—')}</div></div>
        <div class="detail-item"><div class="k">绑定模板</div><div class="v">${escapeHtml(run.scenario2?.templateName || '—')}</div></div>
        <div class="detail-item"><div class="k">开始时间</div><div class="v">${formatTime(run.startedAt) || '—'}</div></div>
        <div class="detail-item"><div class="k">结束时间</div><div class="v">${formatTime(run.finishedAt) || '—'}</div></div>
        <div class="detail-item"><div class="k">有问题样例</div><div class="v">${s.casesWithIssue ?? '—'}（${escapeHtml(s.issueRate || '—')}）</div></div>
        <div class="detail-item"><div class="k">问题归属</div><div class="v">场景一 ${s.scopeCount?.['场景一'] ?? '—'} ｜ 场景二 ${s.scopeCount?.['场景二'] ?? '—'}</div></div>
        ${s.conclusionText ? `<div class="detail-item" style="grid-column:1/-1"><div class="k">总体结论</div><div class="v">${escapeHtml(s.conclusionText)}</div></div>` : ''}
        ${run.error ? `<div class="detail-item" style="grid-column:1/-1"><div class="k">错误信息</div><div class="v">${escapeHtml(run.error)}</div></div>` : ''}
      </div>
    </div>
    <div class="detail-section">
      <h4>场景一（语音转文字修正）提示词快照</h4>
      <div class="prompt-snapshot">${escapeHtml(run.scenario1?.promptTemplate || '（空）')}</div>
    </div>
    <div class="detail-section">
      <h4>场景二（生成报告）提示词快照</h4>
      <div class="prompt-snapshot">${escapeHtml(run.scenario2?.promptTemplate || '（空）')}</div>
    </div>
  `;

  const casesHtml = (run.results || []).map((item, index) => {
    const issues = modelIssues(item);
    const tags = issues.length
      ? `${issues.some(i => i.scope === '场景一') ? '<span class="tag s1">场景一</span>' : ''}${issues.some(i => i.scope === '场景二') ? '<span class="tag s2">场景二</span>' : ''}`
      : `<span class="tag ${item.issuesSource === 'model' ? 'ok' : 's1'}">${escapeHtml(caseEvaluationLabel(item))}</span>`;
    const issueHtml = item.issuesSource === 'model' ? renderIssueList(issues, { withSeverity: true, withFix: true }) : escapeHtml(caseEvaluationLabel(item));
    return `
      <div class="case-block">
        <div class="case-head">
          <span>样例 ${index + 1}</span>
          <span class="muted-cell">行号 ${item.rowNumber}</span>
          ${tags}
        </div>
        <div class="case-body">
          <div class="case-field"><div class="k">原始口述（语音转写）</div><div class="v">${escapeHtml(item.originalVoice)}</div></div>
          <div class="case-field"><div class="k">场景一输出（清洗后口述）</div><div class="v">${escapeHtml(item.scenario1ProcessedText || item.scenario1Output || '')}</div></div>
          <div class="case-field"><div class="k">院内正确报告</div><div class="v">${escapeHtml(item.finalReport)}</div></div>
          <div class="case-field"><div class="k">场景二输出（模型生成报告）</div><div class="v">${escapeHtml(generatedReportText(item) || item.scenario2Output || '')}</div></div>
          <div class="case-field"><div class="k">问题</div><div class="v">${issueHtml}</div></div>
        </div>
      </div>
    `;
  }).join('') || '<div class="empty-text">暂无样例结果</div>';

  return configHtml + renderGatePanel(run, false, 'all', false) + `<div class="detail-section"><h4>报告生成样例结果（${(run.results || []).length} 条）</h4>${casesHtml}</div>`;
}

function initHistory() {
  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    $$('.tab').forEach(item => item.classList.toggle('active', item === tab));
    $$('.history-panel').forEach(panel => panel.classList.add('hidden'));
    $(`#panel-${tab.dataset.tab}`)?.classList.remove('hidden');
  }));
  $$('[data-close-drawer]').forEach(el => el.addEventListener('click', closeRunDetail));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeRunDetail();
  });
  $('#drawerExportBtn').addEventListener('click', () => {
    if (state.detailRunId) window.location.href = `/api/lab/runs/${encodeURIComponent(state.detailRunId)}/export`;
  });
}

// ============================== 提示词 & Harness 快测 ==============================

async function loadPlatformMeta() {
  try {
    const [mData, hData] = await Promise.all([
      api('/api/platform/manifest'),
      api('/api/platform/harnesses')
    ]);
    const ver = mData.activeVersion || '-';
    const fmt = mData.versionInfo?.intermediate_format || '-';
    const infoEl = $('#harnessManifestInfo');
    if (infoEl) infoEl.textContent = `当前活跃版本：v${ver} ｜ 中间协议：${fmt}`;

    const harnesses = hData.harnesses || [];
    const quickSel = $('#quickHarnessSelect');
    if (quickSel) {
      quickSel.innerHTML = harnesses
        .map(h => `<option value="${escapeHtml(h.id)}">${escapeHtml(h.name)} (${escapeHtml(h.id)})</option>`)
        .join('');
      if (harnesses.some(h => h.id === 'v2-structured')) quickSel.value = 'v2-structured';
    }
    const autoOpt = '<option value="">自动（按方案/提示词）</option>' + harnesses
      .map(h => `<option value="${escapeHtml(h.id)}">${escapeHtml(h.name)} (${escapeHtml(h.id)})</option>`)
      .join('');
    for (const selId of ['#directRunHarness', '#runHarness']) {
      const sel = $(selId);
      if (sel) sel.innerHTML = autoOpt;
    }
  } catch (error) {
    console.warn('加载平台元数据失败:', error.message);
  }
}

function initHarnessView() {
  $('#validateRepoBtn')?.addEventListener('click', async () => {
    const out = $('#validateOutput');
    try {
      showMessage('#harnessRepoMessage', '正在执行静态校验...');
      const res = await api('/api/platform/validate', { method: 'POST' });
      const lines = [
        `Active Version: ${res.activeVersion}`,
        `Schema Draft 2020-12: ${res.schemaMeta?.valid ? 'PASS' : 'FAIL'}`,
        ...(res.checksumChecks || []).map(c => `Checksum [${c.key}] ${c.path}: ${c.ok ? 'PASS' : 'FAIL'}`),
        `Clean 正例: ${(res.cleanExamples || []).filter(e => e.ok).length}/${(res.cleanExamples || []).length} PASS`,
        `Generation 示例: ${(res.generationExamples || []).filter(e => e.ok).length}/${(res.generationExamples || []).length} PASS`
      ];
      if (res.errors?.length) lines.push('', 'Errors:', ...res.errors.map(e => `- ${e}`));
      if (out) {
        out.textContent = lines.join('\n');
        out.classList.remove('hidden');
      }
      showMessage('#harnessRepoMessage', res.ok ? '校验全部通过' : `发现 ${res.errors?.length || 1} 项校验问题`, res.ok ? '' : 'error');
    } catch (error) {
      showMessage('#harnessRepoMessage', error.message, 'error');
    }
  });

  $('#syncManifestSchemeBtn')?.addEventListener('click', async () => {
    try {
      showMessage('#harnessRepoMessage', '正在同步仓库 v2 提示词到方案...');
      const data = await api('/api/platform/sync-manifest-scheme', { method: 'POST', body: '{}' });
      await loadScenarios();
      showMessage('#harnessRepoMessage', `已同步方案「${data.scheme.name}」v${data.scheme.version}，可在「提示词场景配置」与「批量测试」直接使用`);
    } catch (error) {
      showMessage('#harnessRepoMessage', error.message, 'error');
    }
  });

  $('#quickRunBtn')?.addEventListener('click', async () => {
    const voiceText = $('#quickVoiceInput')?.value?.trim() || '';
    if (!voiceText) {
      showMessage('#quickRunMessage', '请先输入要测试的原始口述文本', 'error');
      return;
    }
    const modelId = $('#quickModelSelect')?.value || '';
    if (!modelId) {
      showMessage('#quickRunMessage', '请先配置并启用推理模型', 'error');
      return;
    }
    const btn = $('#quickRunBtn');
    btn.disabled = true;
    showMessage('#quickRunMessage', '正在串联调用推理服务（Stage 1 → Schema 校验 → Stage 2）...');
    try {
      const data = await api('/api/platform/quick-run', {
        method: 'POST',
        body: JSON.stringify({
          voiceText,
          modelId,
          templateId: $('#quickTemplateSelect')?.value || '',
          harnessId: $('#quickHarnessSelect')?.value || 'v2-structured',
          templateAutoSelect: Boolean($('#quickAutoTemplate')?.checked)
        })
      });
      const r = data.result || {};
      const badge = $('#quickSchemaBadge');
      if (badge) {
        badge.textContent = r.s1SchemaValid === undefined
          ? (r.s1ParseOk ? 'JSON ✓' : 'TEXT')
          : (r.s1SchemaValid ? 'Schema ✓' : `Schema ✗ (${(r.s1SchemaErrors || []).length})`);
      }
      $('#quickTemplateUsed').textContent = r.templateName || '默认';
      $('#quickS1Output').textContent = r.scenario1StructuredData
        ? JSON.stringify(r.scenario1StructuredData, null, 2)
        : (r.scenario1ProcessedText || r.scenario1Output || '（空）');
      $('#quickS2Output').textContent = data.reportText || r.scenario2Output || '（空）';
      const audit = data.audit;
      $('#quickAuditSummary').textContent = audit
        ? `${audit.passed ? 'PASS' : 'FAIL'} ｜ 重试 ${data.harnessTrace?.retryCount || 0} 次 ｜ 耗时 ${(r.scenario1DurationMs || 0) + (r.scenario2DurationMs || 0)}ms`
        : '-';
      $('#quickAuditIssues').textContent = (audit?.issues || []).length
        ? audit.issues.map(i => `[${i.severity}] ${i.code}: ${i.message}`).join('\n')
        : '临床断言全部通过（零空槽 / 数值守恒 / 结论忠实）。';
      $('#quickResultBox')?.classList.remove('hidden');
      showMessage('#quickRunMessage', data.ok ? '推理测试完成' : `调用异常：${r.scenario1Error || r.scenario2Error || '部分失败'}`, data.ok ? '' : 'error');
    } catch (error) {
      showMessage('#quickRunMessage', error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

// ============================== 初始化 ==============================

async function bootstrap() {
  // 标记脚本已成功执行，隐藏「脚本未加载」自检提示
  window.__labBooted = true;
  $('#bootNotice')?.classList.add('hidden');

  initNav();
  initModelForm();
  initTemplateForm();
  initReportUpload();
  initVoiceGen();
  initScenarios();
  initDirect();
  initRuns();
  initCompare();
  initCompareImport();
  initHistory();
  initHarnessView();

  await checkHealth();
  // 服务被回收/退出时及时把提示条亮出来（本地轮询，开销可忽略）
  setInterval(checkHealth, 15000);
  try {
    await Promise.all([loadModels(), loadTemplates(), loadPlatformMeta()]);
    await Promise.all([loadVoiceTemplates(), loadScenarios(), loadComparePrompts()]);
    await Promise.all([loadHistory(), loadDirectBatches()]);
    renderRunScenarioSummary();
    applyDirectDefaults();
    await loadCompareImportConfig();
  } catch (error) {
    console.error(error);
  }
}

bootstrap();
