import { language, setLanguage, t } from './i18n.js';
const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const status = document.querySelector('#status');
let session = { user: null, csrf: null, branding: null, authOptions: null };
const defaultBranding = { siteName: 'IDC 控制台', serverUrl: '', asyncTaskUrl: '', docsUrl: '/api-docs.md', logoUrl: '', footerText: '', aboutHtml: '', homeContent: '', userAgreement: '', privacyPolicy: '', availabilityEnabled: true, availabilityProbeNodes: true, availabilityNote: '', helpEnabled: true, helpIntro: '', helpShowApiDocs: true };
const brand = () => ({ ...defaultBranding, ...(session.branding || {}) });
const brandName = () => brand().siteName || 'IDC 控制台';
const isAdmin = user => ['admin', 'super_admin'].includes(user?.role);
let loginStep = {};
let routeVersion = 0;
let statusTimer;
let formHandler;
const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const formatMoney = (value = 0) => `￥${value < 0 ? '-' : ''}${Math.trunc(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`;
const ddosGradeFromSnapshot = row => row.options?.ddosProtectionLevel ?? row.product?.ddosProtectionLevel ?? (row.ddosPricingMode === 'label-only' ? null : row.options?.ddos);
const ddosGradeRow = (level, historical = false) => Number.isInteger(level) && level > 0 ? [['DDoS 防护等级', `${level} Gbps${historical ? '（历史收费）' : ''}`]] : [];
const date = value => value ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Hong_Kong', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(value)) : '—';
const formatBytes = value => { const size=Number(value||0); if (!size) return '0 B'; const units=['B','KiB','MiB','GiB','TiB']; const index=Math.min(units.length-1,Math.floor(Math.log(size)/Math.log(1024))); return `${(size/1024**index).toFixed(index ? 1 : 0)} ${units[index]}`; };
const labels = { pending: '待处理', unpaid: '待支付', provisioning: '开通中', cancelled: '已取消', fulfilled: '已开通', refunded: '已退款', active: '已开通', expired: '已逾期', open: '待回复', closed: '已关闭', accepted: '已接收', rejected: '已拒绝', paid: '已登记付款', awaiting_payment: '待支付', credited: '已到账', queued: '排队中', running: '执行中', uploading: '上传中', restoring: '恢复中', deleting: '删除中', deleted: '已删除', completed: '已完成', failed: '失败', creating: '创建中' };
const statusBadge = (value, custom) => `<span class="badge ${['active','fulfilled','paid','accepted','credited'].includes(value) ? 'success' : ['pending','open','awaiting_payment'].includes(value) ? 'warning' : ''}">${e(custom || labels[value] || value)}</span>`;
function progressBar({ bytes = 0, total = 0, percent = null, stage = '', tone = '', indeterminate = false, note = '', showTransfer = true } = {}) {
  const safeBytes = Math.max(0, Number(bytes || 0));
  const safeTotal = Math.max(0, Number(total || 0));
  const computedPct = percent != null ? Math.max(0, Math.min(100, Number(percent))) : (safeTotal > 0 ? Math.min(100, Math.round((safeBytes / safeTotal) * 100)) : null);
  const pct = indeterminate ? 42 : (computedPct ?? 0);
  const statText = !showTransfer ? '' : safeTotal > 0
    ? `${formatBytes(safeBytes)} / ${formatBytes(safeTotal)}${computedPct != null ? ` · ${computedPct}%` : ''}`
    : ([safeBytes > 0 ? formatBytes(safeBytes) : '', computedPct != null ? `${computedPct}%` : ''].filter(Boolean).join(' · ') || (indeterminate ? '处理中…' : '等待中'));
  const fillCls = ['progress-fill', tone ? `is-${tone}` : '', indeterminate ? 'is-indeterminate' : ''].filter(Boolean).join(' ');
  return `<div class="progress-box"><div class="progress-meta"><span class="progress-stage">${e(stage || '传输中')}</span>${statText ? `<span class="progress-stat">${e(statText)}</span>` : ''}</div><div class="progress-track" role="progressbar" aria-label="${e(stage || '传输中')}" aria-valuemin="0" aria-valuemax="100"${computedPct != null && !indeterminate ? ` aria-valuenow="${computedPct}"` : ''}><div class="${fillCls}" style="width:${pct}%"></div></div>${note ? `<small class="muted">${e(note)}</small>` : ''}</div>`;
}
function backupProgressHtml(backup) {
  const parts = backup.transferState?.completedParts ?? backup.transferState?.completedChunks;
  const note = parts != null ? `已完成分片 ${parts}` : '';
  const st = backup.status;
  if (st === 'deleted') return `<span class="muted">已删除</span>`;
  if (st === 'completed') {
    const total = Number(backup.sizeBytes || backup.progressBytes || 0);
    return progressBar({ bytes: total, total, percent: 100, stage: '已完成', tone: 'done', note });
  }
  const active = ['queued', 'running', 'uploading', 'restoring', 'deleting'].includes(st);
  const stageMap = {
    queued: '排队中',
    running: backup.localVolid ? '准备传输' : '备份卷生成中',
    uploading: '上传至云端',
    restoring: Number(backup.progressBytes || 0) > 0 && Number(backup.progressBytes) >= Number(backup.sizeBytes || 0) ? '正在恢复虚拟机' : '从云端下载归档',
    deleting: '清理备份中',
    failed: '已中断',
  };
  const total = Number(backup.sizeBytes || 0);
  const bytes = Number(backup.progressBytes || 0);
  const indeterminate = active && (st === 'queued' || st === 'deleting' || (st === 'running' && !backup.localVolid) || (st === 'restoring' && bytes === 0) || (total === 0 && bytes === 0));
  return progressBar({
    bytes,
    total,
    stage: stageMap[st] || (labels[st] || st),
    tone: st === 'failed' ? 'failed' : '',
    indeterminate,
    note,
  });
}
const templateJobPhases = {
  manifest: '校验分卷清单', downloading: '下载分卷', verifying: '校验模板',
  merging: '合并分卷', importing: '恢复到 PVE', confirming: '确认模板',
};
const jobStateLabel = status => ({ pending: '排队中', running: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消' })[status] || status;
function multipartJobActions(job) {
  if (job.payload?.archiveKind !== 'multipart') return '';
  if (job.cancelRequested && ['pending', 'running'].includes(job.status)) return '<span class="muted">正在取消</span>';
  if (['failed', 'cancelled'].includes(job.status)) return (job.payload.manual ? btn('重试', 'text-btn', `data-retry-template="${job.id}"`) : '')
    + btn('清理暂存', 'text-btn', `data-clean-template="${job.id}"`);
  if (job.status === 'pending' || (job.status === 'running' && !['importing', 'confirming', 'completed'].includes(job.progress?.phase))) {
    return btn('取消', 'text-btn danger', `data-cancel-template="${job.id}"`);
  }
  return '';
}
function jobProgressHtml(job) {
  const p = job.progress;
  if (!p && !['pending', 'running'].includes(job.status)) return '';
  if (job.status === 'completed') {
    const size = Number(p?.total || p?.bytes || job.result?.sizeBytes || 0);
    return size ? progressBar({ bytes: size, total: size, percent: 100, stage: '已完成', tone: 'done' }) : '';
  }
  const phaseMap = {
    downloading: '正在下载',
    uploading: '正在上传云端',
    restoring: '正在恢复虚拟机',
    downloaded: '下载完成',
    importing: '正在导入为 PVE 模板',
    completed: '已完成',
  };
  const phase = p?.phase || 'downloading';
  const failureMap = { downloading: '下载失败', uploading: '上传失败', restoring: '恢复失败', importing: '导入失败' };
  const multipart = job.payload?.archiveKind === 'multipart';
  const part = p?.part ? `（${p.part}/${p.parts}）` : '';
  const stage = job.status === 'cancelled' ? '已取消' : job.cancelRequested ? '正在取消'
    : job.status === 'failed' ? (multipart ? `${templateJobPhases[phase] || '模板任务'}失败` : failureMap[phase] || '任务失败')
    : job.status === 'pending' ? '排队等待执行'
    : multipart ? `${templateJobPhases[phase] || '执行中'}${part}` : phaseMap[phase] || '执行中';
  const bytes = Number(p?.bytes || 0);
  const total = Number(p?.total || job.payload?.sizeBytes || 0);
  const indeterminate = ['pending', 'running'].includes(job.status) && (job.status === 'pending' || phase === 'importing' || (multipart && phase !== 'downloading') || total === 0);
  return progressBar({
    bytes,
    total,
    percent: p?.percent ?? null,
    stage,
    tone: job.status === 'failed' ? 'failed' : '',
    indeterminate,
  });
}
const categories = ['售前咨询', '技术支持', '订单财务', '服务投诉'];
const iconPaths = {
  home: '<path d="m3 10 9-7 9 7M5 9v11h5v-6h4v6h5V9"/>', menu: '<path d="M4 6h16M4 12h16M4 18h16"/>', tickets: '<path d="M4 13v-1a8 8 0 0 1 16 0v1M4 12h3v6H4zM17 12h3v6h-3z"/>', cart: '<path d="M3 4h2l3 11h10l3-8H6m3 12h.01m8 0h.01"/>', server: '<rect x="3" y="4" width="18" height="7" rx="1"/><rect x="3" y="13" width="18" height="7" rx="1"/><path d="M7 7.5h.01m0 9h.01m4-9h6m-6 9h6"/>', shield: '<path d="m12 3 8 3v5c0 5-3 8-8 10-5-2-8-5-8-10V6z"/>', transfer: '<path d="M3 8h16l-4-4M21 16H5l4 4"/>', user: '<circle cx="12" cy="7" r="3"/><path d="M4 21v-2a8 6 0 0 1 16 0v2"/>', wallet: '<path d="M20 8H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h15V8zM3 10V6l14-3v5m3 4h-4v4h4"/>', order: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2m-6 6h6m-6 5h6"/>', file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>', pulse: '<path d="M3 13h4l3-8 4 14 3-6h4"/>', book: '<path d="M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h8"/>', notice: '<path d="M4 9h5l10-5v16l-10-5H4zM7 15l2 5"/>', bell: '<path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4zm5 3h4"/>', moon: '<path d="M20 15a9 9 0 0 1-11-11A9 9 0 1 0 20 15Z"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>', next: '<path d="m9 5 7 7-7 7"/>', cloud: '<path d="M6 18h11a4 4 0 0 0 0-8 6 6 0 0 0-11-2 5 5 0 0 0 0 10Z"/>', firstPage: '<path d="M18 6l-6 6 6 6M6 6v12"/>', prevPage: '<path d="m15 6-6 6 6 6"/>', nextPage: '<path d="m9 6 6 6-6 6"/>', lastPage: '<path d="m6 6 6 6-6 6M18 6v12"/>', plus: '<path d="M12 5v14M5 12h14"/>', search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>', clear: '<path d="m4 15 9-10 7 6-7 9H8zM8 11l7 6m-2 3h8"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>', key: '<circle cx="8" cy="9" r="4"/><path d="m11 12 9 9m-4-4 3-3"/>', copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 10v6m0-9h.01"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  desktop: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  hammer: '<path d="m15 12-8.5 8.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L12 9"/><path d="M17.64 15 22 10.64"/><path d="m20.91 11.7-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>'
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] || ''}</svg>`;
const link = (url, title, type = '', i = '') => `<a class="${type ? `btn ${type}` : ''}" href="${e(url)}">${i ? icon(i) : ''}${e(title)}</a>`;
const feedLink = (url, title, detail) => `<a href="${e(url)}"><span>${e(title)}</span><small>${detail}</small></a>`;
const btn = (title, type = '', attrs = '', i = '') => `<button class="btn ${type}" type="button" ${attrs}>${i ? icon(i) : ''}${e(title)}</button>`;
const pillToggle = (checked, label, attrs = '') => `<button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" class="pill-switch${checked ? ' is-on' : ''}" ${attrs}><span class="pill-switch-track"><span class="pill-switch-thumb"></span></span><span class="pill-switch-label">${e(label)}</span></button>`;
const field = (label, input) => `<label class="field"><span>${e(label)}</span>${input}</label>`;
const fieldGroup = (label, content) => `<fieldset class="config-field"><legend>${e(label)}</legend>${content}</fieldset>`;
const overrideSelect = (name, value, inherited) => select(name, [['', inherited], ['true', '启用'], ['false', '关闭']], value == null ? '' : String(value));
const optionalBoolean = (value) => value == null || value === '' ? null : value === 'true';
const input = (name, options = {}) => {
  const html = `<input ${options.id ? `id="${e(options.id)}" ` : ''}name="${e(name)}" type="${options.type || 'text'}" value="${e(options.value)}" placeholder="${e(options.placeholder)}" ${options.required ? 'required' : ''} ${options.min != null ? `min="${options.min}"` : ''} ${options.max != null ? `max="${options.max}"` : ''} ${options.minlength ? `minlength="${options.minlength}"` : ''} ${options.maxlength ? `maxlength="${options.maxlength}"` : ''} ${options.pattern ? `pattern="${e(options.pattern)}"` : ''} ${options.inputmode ? `inputmode="${e(options.inputmode)}"` : ''} ${options.autocomplete ? `autocomplete="${e(options.autocomplete)}"` : ''} ${options.type === 'number' ? `step="${options.step || 1}"` : ''}>`;
  return options.type === 'password'
    ? `<div class="password-input-wrap">${html}<button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div>`
    : html;
};
const select = (name, options, value, placeholder = '', { id, selectedContent = false } = {}) => {
  const labelAttr = id ? `id="${e(id)}"` : `aria-label="${e(placeholder || name)}"`;
  const preview = selectedContent && globalThis.CSS?.supports?.('appearance', 'base-select')
    ? '<button type="button"><selectedcontent></selectedcontent></button>' : '';
  const emptyOption = placeholder ? `<option value="">${e(placeholder)}</option>` : '';
  const choices = options.map(option => {
    const [val, label] = Array.isArray(option) ? option : [option, option];
    return `<option value="${e(val)}" ${String(val) === String(value) ? 'selected' : ''}>${e(label)}</option>`;
  }).join('');
  return `<select name="${e(name)}" ${labelAttr}>${preview}${emptyOption}${choices}</select>`;
};
const area = (name, placeholder, value = '', required = true) => `<textarea name="${e(name)}" placeholder="${e(placeholder)}" ${required ? 'required' : ''} rows="6">${e(value)}</textarea>`;
const tile = (title, content, classes = '', more = '') => `<section class="tile ${classes}"><div class="tile-head"><strong>${e(title)}</strong>${more ? `<a href="${e(more)}" aria-label="查看${e(title)}">${icon('next')}</a>` : ''}</div>${content}</section>`;
const pageHead = (title, action = '') => `<div class="page-head"><h1>${e(title)}</h1>${action ? `<div class="page-head-actions">${action}</div>` : ''}</div>`;
// 自动续费文案：开关开启即授权到期前从钱包扣款；站点全局关闭（AUTO_RENEW_ENABLED=0）时只记录偏好。
// 策略来自 /branding 的 autoRenew 字段，缺失时按默认值（启用、到期前 3 天）展示。
const autoRenewPolicy = () => {
  const policy = brand().autoRenew;
  const days = Number.isSafeInteger(policy?.daysBefore) && policy.daysBefore >= 0 ? policy.daysBefore : 3;
  return { enabled: !policy || policy.enabled !== false, days };
};
const autoRenewLabel = () => (autoRenewPolicy().enabled ? '自动续费（到期前从钱包扣款）' : '自动续费（站点未启用）');
const autoRenewHint = () => {
  const { enabled, days } = autoRenewPolicy();
  if (!enabled) return '站点当前未启用自动续费，此开关仅作记录，不会扣款。';
  // 用 {days} 占位，交给 t() 按当前语言替换，切换语言后重新渲染即可得到对应译文。
  return t(days > 0
    ? '开启即授权扣款：到期前 {days} 天内自动从钱包余额扣除续费费用并延长一个账期（30 天），余额不足则不续费。'
    : '开启即授权扣款：到期时自动从钱包余额扣除续费费用并延长一个账期（30 天），余额不足则不续费。', { days });
};
const alertBox = (message, type = '') => `<div class="alert ${type}">${icon('info')}<div>${message}</div></div>`;
const zNoticeCard = (title, items, tone = 'info', extraHtml = '') => `<div class="z-modal-notice is-${tone}"><div class="z-modal-notice-title">${tone === 'danger' ? icon('info') : ''}${e(title)}</div>${items.length ? `<ol class="z-modal-notice-list">${items.map(t => `<li>${e(t)}</li>`).join('')}</ol>` : ''}${extraHtml}</div>`;
const zTipIcon = (text) => `<span class="z-help-dot" title="${e(text)}" aria-label="${e(text)}">?</span>`;
const zGenPassword = () => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower = 'abcdefghijkmnopqrstuvwxyz', digits = '23456789', sym = '!@#$%^&*';
  const all = upper + lower + digits + sym;
  const pick = s => s[Math.floor(Math.random() * s.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(sym)];
  while (chars.length < 16) chars.push(pick(all));
  return chars.sort(() => Math.random() - 0.5).join('');
};
const zPwdInputGroup = (name = 'password', placeholder = '输入密码') => `<div class="z-pwd-gen-group"><div class="password-input-wrap"><input name="${e(name)}" type="password" placeholder="${e(placeholder)}" minlength="10" maxlength="128" autocomplete="new-password" required><button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div><button type="button" class="btn primary z-pwd-gen-btn" data-fill-gen-pwd="${e(name)}">${icon('copy')}<span>自动生成密码</span></button></div>`;
const empty = (name = '暂无数据', desc = '', action = '', i = 'file') => `<div class="empty">${icon(i)}<h3>${e(name)}</h3>${desc ? `<p>${e(desc)}</p>` : ''}${action}</div>`;
const zSettingRow = (label, rightHtml, desc = '') => `<div class="z-setting-row"><div class="z-setting-label"><strong>${e(label)}</strong></div><div class="z-setting-content">${rightHtml}${desc ? `<small class="muted z-setting-desc">${desc}</small>` : ''}</div></div>`;
function snapshotSection({ managed = false } = {}) {
  const formId = managed ? 'z-snapshot-inline-form' : 'vm-snapshot-inline-form';
  const listId = managed ? 'snapshot-list' : 'vm-snapshot-list';
  const namePattern = String.raw`[${managed ? 'A-Za-z0-9' : 'A-Za-z'}][A-Za-z0-9_.\-]{0,39}`;
  const create = `<form id="${formId}" class="z-snapshot-form">
    <p id="${formId}-note" class="z-snapshot-note muted">创建时可能短暂影响性能。重装系统会清除快照，请提前备份重要数据。</p>
    <label class="z-snapshot-field"><span>快照名称</span>${input('name', { required: true, maxlength: 40, pattern: namePattern, placeholder: '如 before-upgrade' })}</label>
    <label class="z-snapshot-field"><span>说明 <small class="muted">（选填）</small></span>${input('description', { maxlength: 300 })}</label>
    <div class="z-snapshot-actions">
      <label class="check switch-check"><input type="checkbox" name="vmstate"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>包含内存</span></label>
      <fieldset class="z-snapshot-submit"${managed ? ' id="z-snapshot-submit-control"' : ''}>
        <button type="submit" class="btn primary" data-loading-text="正在创建…" aria-describedby="${formId}-note">
          <span class="z-snapshot-submit-ready">${icon('check')}确认</span>
          ${managed ? '<span class="z-snapshot-submit-full">已达上限</span>' : ''}
        </button>
      </fieldset>
    </div>
  </form>`;
  return `<section class="z-section-block">
    <div class="z-section-head"><h2>快照</h2></div>
    <div class="z-setting-panel z-snapshot-panel">
      ${managed ? zSettingRow('计数 / 上限', '<strong id="snapshot-quota-text">— / —</strong>') : ''}
      ${zSettingRow('创建快照', create)}
      ${zSettingRow('快照列表', `<div id="${listId}" class="z-snapshot-list"></div>`)}
    </div>
  </section>`;
}
function snapshotTable(snapshots, { managed = false } = {}) {
  const rollbackAttr = managed ? 'data-snapshot-rollback' : 'data-vm-snap-rb';
  const deleteAttr = managed ? 'data-snapshot-delete' : 'data-vm-snap-del';
  return {
    simple: true,
    columns: ['快照名称', '说明', '包含内存', ...(managed ? ['状态'] : []), '创建时间', '操作'],
    rows: snapshots.map(snapshot => {
      const name = e(managed ? snapshot.snapName : snapshot.name);
      return record(snapshot, [
        name, e(snapshot.description || '—'), snapshot.vmstate ? '是' : '否',
        ...(managed ? [statusBadge(snapshot.status)] : []), date(snapshot.createdAt),
        `<span class="z-snapshot-row-actions">
          ${btn(managed ? '恢复' : '回滚', 'text-btn', `${rollbackAttr}="${name}"`)}
          ${btn('删除', 'text-btn danger', `${deleteAttr}="${name}"`)}
        </span>`,
      ]);
    }),
    emptyMarkup: '<span class="muted">暂无快照</span>',
  };
}
const zPanel = (pairs, suffix = '') => `<div class="z-setting-panel">${pairs.map(([k, v, d]) => zSettingRow(k, v, d || '')).join('')}${suffix}</div>`;
const info = pairs => `<dl class="info-grid">${pairs.map(([key, value]) => `<dt>${e(key)}</dt><dd>${value}</dd>`).join('')}</dl>`;
const tabs = (options, active) => `<nav class="tabs" aria-label="栏目">${options.map(([key, label, href]) => `<a href="${e(href)}" ${key === active ? 'aria-current="page"' : ''}>${e(label)}</a>`).join('')}</nav>`;
const aId = (href, id) => link(href, `#${id}`);
const openVncConsole = (target) => window.open('/console.html?' + new URLSearchParams(target), '_blank', 'noopener');
const openSerialTerminal = (target) => window.open('/terminal.html?' + new URLSearchParams(target), '_blank', 'noopener');
const requestId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
const resourceFields = [['cpu','CPU','核'],['memory','内存','GB'],['disk','系统盘','GB'],['bandwidth','带宽上限','Mbps'],['traffic','流量配额','GB']];
const OS_FAMILIES = [
  { asset: 'Windows', label: 'Windows', pattern: /\b(?:windows(?:\s*server)?|win\s*(?:server|pe|xp|vista|\d+)|w(?:in)?2k\d*|wvista|wxp|wepe)(?=\b|\d)/ },
  { asset: 'TencentOS-Server', label: 'TencentOS Server', pattern: /\b(?:tencent\s*os(?:\s*server)?|tlinux)(?=\b|\d)/ },
  { asset: 'LinuxMint', label: 'Linux Mint', pattern: /\b(?:linux\s*mint|mint)(?=\b|\d)/ },
  { asset: 'AlmaLinux', label: 'AlmaLinux', pattern: /\b(?:alma\s*linux|alma)(?=\b|\d)/ },
  { asset: 'Rocky', label: 'Rocky Linux', pattern: /\brocky(?:\s*linux)?(?=\b|\d)/ },
  { asset: 'RedHat', label: 'Red Hat', pattern: /\b(?:red\s*hat|rhel)(?=\b|\d)/ },
  { asset: 'CentOS', label: 'CentOS', pattern: /\bcent\s*os(?:\s*stream)?(?=\b|\d)/ },
  { asset: 'Kali', label: 'Kali Linux', pattern: /\bkali(?:\s*linux)?(?=\b|\d)/ },
  { asset: 'Deepin', label: 'Deepin', pattern: /\bdeepin(?=\b|\d)|深度系统/ },
  { asset: 'Ubuntu', label: 'Ubuntu', pattern: /\bubuntu(?=\b|\d)|\b(?:jammy|noble|focal)\b/ },
  { asset: 'Debian', label: 'Debian', pattern: /\bdebian(?=\b|\d)|\b(?:bullseye|bookworm|trixie)\b/ },
  { asset: 'Fedora', label: 'Fedora', pattern: /\bfedora(?=\b|\d)/ },
  { asset: 'Alpine', label: 'Alpine', pattern: /\balpine(?=\b|\d)/ },
  { asset: 'openSUSE', label: 'openSUSE', pattern: /\b(?:open\s*suse|suse|sles)(?=\b|\d)/ },
  { asset: 'FreeBSD', label: 'FreeBSD', pattern: /\bfree\s*bsd(?=\b|\d)/ },
  { asset: 'Arch', label: 'Arch Linux', pattern: /\barch\s*linux(?=\b|\d)|(?<!\bmulti )\barch(?=\b|\d)/ },
];
const osName = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ').trim();
const osFamily = normalized => OS_FAMILIES.find(entry => entry.pattern.test(normalized));
const imageGroup = name => osFamily(osName(name))?.label || String(name ?? '').split(/[-_\s]+(?=\d)/, 1)[0];
function matchOsIcon(...names) {
  const normalized = names.map(osName);
  const family = normalized.map(osFamily).find(Boolean);
  if (family) return family.asset;
  return normalized.some(name => /\blinux\b|^l2[46]$/.test(name)) ? 'Linux' : '';
}
function templateMappingSuggestion(template) {
  const alias = template.aliases?.[0] || template.cachedAlias;
  if (alias) return alias;

  const name = String(template.name ?? '').trim();
  const normalized = osName(name);
  const family = osFamily(normalized);
  if (!family) return name;
  const match = family.pattern.exec(normalized);
  const suffix = normalized.slice(match.index + match[0].length).trim();

  if (family.asset === 'Ubuntu') {
    const release = /^(\d{2})\s?(0[1-9]|1[0-2])(?= |$)/.exec(suffix);
    const codename = /\b(noble|jammy|focal)\b/.exec(normalized)?.[1];
    const version = release ? `${release[1]}.${release[2]}` : { noble: '24.04', jammy: '22.04', focal: '20.04' }[codename];
    if (!version) return name;
    const lts = /\blts\b/.test(normalized) || /^(?:1[02468]|2[02468]|30)\.04$/.test(version);
    const variant = /\bdesktop\b/.test(normalized) ? ' Desktop' : '';
    return `Ubuntu ${version}${lts ? ' LTS' : ''}${variant}`;
  }
  if (family.asset === 'Windows') {
    const release = /\b(?:windows|win)\s*(?:(server)\s*)?(20\d{2}|11|10|8|7|xp|vista)(?= |$)/.exec(normalized);
    if (!release) return name;
    const [, server, version] = release;
    if (server && version === '2022' && /\bstandard\b/.test(suffix)) {
      if (/\bcore\b/.test(suffix)) return 'Windows Server 2022 Standard Core';
      if (/\bdesktop\b/.test(suffix)) return 'Windows Server 2022 Standard Desktop Experience';
    }
    const editions = { r2: 'R2', datacenter: 'Datacenter', standard: 'Standard', enterprise: 'Enterprise',
      evaluation: 'Evaluation', essentials: 'Essentials', core: 'Core', desktop: 'Desktop', home: 'Home',
      pro: 'Pro', ltsc: 'LTSC', education: 'Education', iot: 'IoT' };
    const qualifiers = normalized.slice(release.index + release[0].length).trim().split(' ')
      .filter(word => Object.hasOwn(editions, word)).map(word => editions[word]);
    const label = server || /^20\d{2}$/.test(version) ? 'Windows Server' : 'Windows';
    return [label, { xp: 'XP', vista: 'Vista' }[version] || version, ...qualifiers].join(' ');
  }
  if (family.asset === 'Debian') {
    const codename = /\b(trixie|bookworm|bullseye)\b/.exec(normalized)?.[1];
    const version = /^([1-9]\d?)(?= |$)/.exec(suffix)?.[1] || { trixie: '13', bookworm: '12', bullseye: '11' }[codename];
    return version ? `Debian ${version}` : name;
  }
  // Preserve explicit dotted versions without treating trailing VMIDs as version components.
  const releaseSuffix = name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9.\u3400-\u9fff]+/g, ' ')
    .split(family.pattern, 2)[1]?.trim();
  const version = /^v?([1-9]\d?(?:\.\d{1,2}){0,2})(?= |$)/.exec(releaseSuffix || '')?.[1];
  if (!version) return name;
  const label = family.asset === 'CentOS' && /\bstream\b/.test(match[0]) ? 'CentOS Stream' : family.label;
  return `${label} ${version}`;
}
const osIconImage = (asset, size, className = '') => `<img src="/cvm-os/${asset}.png"${className ? ' class="' + className + '"' : ''} alt="" width="${size}" height="${size}" decoding="async">`;
function osLogoHtml(imageName, { aliases = [], decorative = false } = {}) {
  const raw = String(imageName ?? '').trim();
  if (!raw || raw === '—') return '<span class="muted">—</span>';
  const matched = matchOsIcon(...aliases, raw);
  const attributes = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${e(raw)}" title="${e(raw)}"`;
  return `<span class="list-os-badge${matched ? '' : ' list-os-fallback'}" ${attributes}>${matched ? osIconImage(matched, 26) : icon('server')}</span>`;
}
const templateOsLabel = (name, aliases) => `<span class="os-title">${osLogoHtml(name, { aliases, decorative: true })}<strong>${e(name)}</strong></span>`;
function osSelectHtml(name, values, current) {
  const opts = values.map(v => {
    const matched = matchOsIcon(v);
    const graphic = matched
      ? osIconImage(matched, 20, 'os-opt-img')
      : `<span class="os-opt-fallback" aria-hidden="true">${icon('server')}</span>`;
    return `<option value="${e(v)}" ${String(v) === String(current) ? 'selected' : ''}>${graphic}<span>${e(v)}</span></option>`;
  }).join('');
  return `<select name="${e(name)}" class="os-select" aria-label="${e(name)}"><button type="button"><selectedcontent></selectedcontent></button>${opts}</select>`;
}
function listTrafficHtml(usedGB, totalGB) {
  const used = Math.max(0, Number(usedGB || 0));
  const total = Math.max(0, Number(totalGB || 0));
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const label = total > 0
    ? `已用流量 ${used.toFixed(2)}GB (${pct}%)`
    : `已用流量 ${used.toFixed(2)}GB (不限)`;
  return `<div class="list-traffic-cell"><div class="list-traffic-bar"><span style="width:${pct}%"></span></div><div class="list-traffic-label">${icon('transfer')}<span>${e(label)}</span></div></div>`;
}
const periods = [[1,'1个月'],[3,'3个月'],[6,'6个月'],[12,'12个月'],[24,'24个月'],[36,'36个月']];
const adminSections = [
  ['overview', '运营总览', '/admin'],
  ['products', '商品管理', '/admin/products'],
  ['users', '用户列表', '/admin/users'],
  ['realname', '实名认证', '/admin/realnames'],
  ['instances', '实例台账', '/admin/instances'],
  ['vms', '虚拟机列表', '/admin/vms'],
  ['nodes', '计算节点', '/admin/compute-nodes'],
  ['ipam', 'IP 地址池', '/admin/ip-addresses'],
  ['ipv6-pool', 'IPv6 地址库', '/admin/ipv6-addresses'],
  ['nat', 'NAT 规则', '/admin/nat-rules'],
  ['ip-changes', 'IP 更换', '/admin/ip-changes'],
  ['backups', '云端备份', '/admin/backups'],
  ['tickets', '工单处理', '/admin/tickets'],
  ['orders', '订单交付', '/admin/orders'],
  ['recharges', '充值记录', '/admin/recharges'],
  ['withdrawals', '提现审核', '/admin/withdrawals'],
  ['billing-settings', '货币与支付网关', '/admin/billing-settings'],
  ['reconcile', '资金对账', '/admin/reconcile'],
  ['coupons', '优惠码', '/admin/coupons'],
  ['branding', '站点与品牌', '/admin/branding'],
  ['notices', '公告管理', '/admin/notices'],
  ['help-docs', '帮助文档', '/admin/help-docs'],
  ['operations', '运维通知', '/admin/operations'],
  ['config', '系统配置', '/admin/system-config'],
  ['auth-settings', '身份验证与安全', '/admin/auth-settings'],
  ['email', '邮件服务与验证', '/admin/email'],
  ['assistant', 'AI 配置助手', '/admin/assistant'],
  ['jobs', '异步任务', '/admin/jobs'],
  ['lifecycle', '生命周期日志', '/admin/lifecycle-logs'],
  ['email-logs', '邮件投递日志', '/admin/email-logs'],
  ['audit', '操作审计', '/admin/audit'],
  ['log-cleanup', '日志清理', '/admin/log-cleanup']
];
const adminGroups = [
  ['dashboard', '数据看板', 'pulse', ['overview']],
  ['catalog', '商品配置', 'cart', ['products']],
  ['users', '用户管理', 'user', ['users', 'realname']],
  ['instances', '实例管理', 'server', ['instances', 'vms', 'nodes', 'ipam', 'ipv6-pool', 'nat', 'ip-changes', 'backups', 'config:templates']],
  ['support', '工单处理', 'tickets', ['tickets']],
  ['finance', '财务管理', 'wallet', ['orders', 'recharges', 'withdrawals', 'billing-settings', 'reconcile']],
  ['marketing', '营销推广', 'notice', ['coupons']],
  ['content', '站点内容', 'book', ['branding', 'notices', 'help-docs', 'operations']],
  ['settings', '系统设置', 'wrench', ['config:runtime', 'auth-settings', 'config:identity', 'config:security', 'config:social', 'config:delivery', 'config:quotas', 'config:lifecycle', 'config:monitoring', 'config:finance', 'config:epay', 'email', 'assistant']],
  ['logs', '日志中心', 'order', ['jobs', 'lifecycle', 'email-logs', 'audit', 'log-cleanup']]
];
const adminEntryMeta = {
  'config:epay': ['config:epay', '易支付参数', '/admin/system-config?group=epay'],
  'config:identity': ['config:identity', '实名渠道参数', '/admin/system-config?group=identity'],
  'config:security': ['config:security', '安全与反代', '/admin/system-config?group=security'],
  'config:social': ['config:social', '社交账户开关', '/admin/system-config?group=social'],
  'config:runtime': ['config:runtime', '服务运行参数', '/admin/system-config?group=runtime'],
  'config:delivery': ['config:delivery', '全局交付设置', '/admin/system-config?group=delivery'],
  'config:quotas': ['config:quotas', '带宽与上限设置', '/admin/system-config?group=quotas'],
  'config:lifecycle': ['config:lifecycle', '生命周期与冷却', '/admin/system-config?group=lifecycle'],
  'config:monitoring': ['config:monitoring', '节点监控告警', '/admin/system-config?group=monitoring'],
  'config:finance': ['config:finance', '资金对账设置', '/admin/system-config?group=reconcile'],
  'config:templates': ['config:templates', '模板下载设置', '/admin/system-config?group=templates'],
};
const adminSectionMap = new Map(adminSections.map(item => [item[0], item]));
const resolveAdminEntry = key => adminEntryMeta[key] || adminSectionMap.get(key);
const activeAdminEntry = section => {
  if (section !== 'config') return section;
  const group = new URLSearchParams(location.search).get('group') || 'runtime';
  return adminEntryMeta[`config:${group}`] ? `config:${group}` : 'config:runtime';
};
function adminNav(activeSection) {
  const entry = activeAdminEntry(activeSection);
  const [activeGroupId, , , activeKeys] = adminGroups.find(([, , , keys]) => keys.includes(entry)) || adminGroups[0];
  const groupItems = activeKeys.map(resolveAdminEntry);
  return `<nav class="admin-cat-nav" aria-label="管理中心分类"><div class="admin-cat-pills">${adminGroups.map(([id, title, glyph, keys]) => {
    const firstHref = resolveAdminEntry(keys[0])[2];
    const current = id === activeGroupId;
    return `<a class="admin-cat-pill${current ? ' is-active' : ''}" href="${e(firstHref)}" ${current ? 'aria-current="true"' : ''}>${icon(glyph)}<span>${e(title)}</span></a>`;
  }).join('')}</div>${groupItems.length > 1 ? tabs(groupItems, entry) : ''}</nav>`;
}
const accountTabs = [['profile','资料','/account'],['password','密码','/account?tab=password'],['email','邮箱','/account?tab=email'],['realname','实名认证','/account?tab=realname'],['totp','两步验证','/account?tab=totp']];
const deploymentFailed = row => row.provisionStatus === 'failed' || (row.status === 'pending' && Boolean(row.deploymentFailedAt));
const templateStage = row => ({
  ...templateJobPhases,
  queued: '等待模板下载', downloading: '下载系统模板', downloaded: '准备导入系统模板',
  importing: '导入系统模板', completed: '准备启动实例',
})[row.templateProgress?.phase];
const deliveredCount = order => (order.instanceIds || []).filter(Boolean).length;
const deliveryIsActive = order => order.type === '新订单' && order.status === 'provisioning'
  && !order.legacyUpstreamOrder && order.deliveryActive === true
  && order.refundStatus !== 'processing' && !deploymentFailed(order);
const deliveryAwaitsScheduling = order => order.type === '新订单' && order.status === 'pending'
  && !order.legacyUpstreamOrder && !order.provisionStatus && !deploymentFailed(order) && order.refundStatus !== 'processing';
function deliveryProgressHtml(order) {
  if (!deliveryIsActive(order)) return '';
  const progress = order.templateProgress;
  const stage = templateStage(order) || ({
    queued: '等待开通',
    retrying: '等待自动重试', waiting_guest: '正在配置 Windows 登录',
  })[order.deliveryStage] || '正在创建并启动实例';
  const downloading = progress?.phase === 'downloading';
  const total = Number(order.quantity || 1);
  return `<div class="delivery-progress">${progressBar({
    ...(downloading ? progress : {}),
    stage,
    showTransfer: downloading,
    indeterminate: !downloading || (!progress.total && progress.percent == null),
    note: total > 1 ? `已交付 ${deliveredCount(order)} / ${total} 台` : '',
  })}</div>`;
}
const ticketPriorityLabel = priority => ({ low:'低', normal:'普通', high:'高', urgent:'紧急' }[priority] || '普通');
const passwordChangeMessage = method => method === 'cloud-init' ? '已写入引导配置，尚未确认系统密码生效'
  : '密码已重置';
const legacyUpstreamProduct = row => Boolean(row?.providerId || row?.providerProductCode || row?.driverType === 'zmf');
const orderBadge = row => {
  if (row.refundStatus === 'processing') return statusBadge('warning', '退款处理中');
  if (row.status === 'refunded') return statusBadge('refunded', row.refundedAmount > 0 && row.refundedAmount < row.total ? '已按比例退款' : '已退款');
  if (row.refundedAmount > 0) return statusBadge('warning', '部分已退款');
  if (row.legacyUpstreamOrder && ['unpaid', 'pending', 'provisioning'].includes(row.status)) return statusBadge('pending', '历史订单 · 待人工处理');
  if (row.provisionStatus === 'cancelled') return statusBadge('pending', '开通已暂停');
  if (row.provisionStatus === 'reconciliation_required') return statusBadge('pending', '节点结果待核对');
  if (deploymentFailed(row)) return statusBadge('pending', '部署失败 · 待处理');
  if (templateStage(row)) return statusBadge('warning', templateStage(row));
  if (row.provisionStatus === 'waiting_guest') return statusBadge('warning', '正在配置 Windows 登录');
  if (row.provisionStatus === 'retrying') return statusBadge('warning', '等待自动重试');
  if (row.provisionStatus === 'partial') return statusBadge('warning', '部分已开通');
  return statusBadge(row.status);
};
const upstreamSystemLabel = '供应商默认系统（以实际交付为准）';
const instancesLink = instance => `${instance.kind === 'cloud' ? '/cloud-servers' : '/dedicated-servers'}/server?id=${instance.id}`;
function flash(message, err = false) {
  status.className = err ? 'toast error' : 'toast';
  status.textContent = t(message);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ''; status.className = ''; }, 4200);
}
function fallbackExecCopy(str) {
  try {
    const host = dialog?.open ? dialog : document.body;
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;outline:0;opacity:0.01;pointer-events:none;';
    host.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, str.length);
    const ok = Boolean(document.execCommand && document.execCommand('copy'));
    host.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
async function copyTextSafe(value, okMsg = '已复制到剪贴板') {
  const str = String(value ?? '');
  if (!str) { flash('暂无可复制内容', true); return false; }
  // Preserve synchronous user gesture for HTTP origins (where navigator.clipboard is disabled/blocked)
  const canUseAsyncClipboard = typeof navigator !== 'undefined' && navigator.clipboard?.writeText && (typeof window === 'undefined' || window.isSecureContext !== false);
  if (!canUseAsyncClipboard && fallbackExecCopy(str)) {
    flash(okMsg);
    return true;
  }
  if (canUseAsyncClipboard) {
    try {
      await navigator.clipboard.writeText(str);
      flash(okMsg);
      return true;
    } catch { /* fallback below */ }
  }
  if (fallbackExecCopy(str)) {
    flash(okMsg);
    return true;
  }
  flash('当前环境限制自动复制，请手动复制：' + str, true);
  return false;
}
function setBtnLoading(button, loading, loadingText = '') {
  if (!button || !('disabled' in button)) return;
  if (loading) {
    if (button.dataset.prevHtml === undefined) button.dataset.prevHtml = button.innerHTML;
    button.disabled = true;
    button.classList?.add('is-loading');
    button.setAttribute?.('aria-busy', 'true');
    const label = loadingText || button.dataset.loadingText || ((button.textContent || '').trim() + '中...');
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${e(label)}</span>`;
  } else {
    button.disabled = false;
    button.classList?.remove('is-loading');
    button.removeAttribute?.('aria-busy');
    if (button.dataset.prevHtml !== undefined) {
      button.innerHTML = button.dataset.prevHtml;
      delete button.dataset.prevHtml;
    }
  }
}
async function runAction(button, fn, loadingText = '') {
  if (button?.disabled) return;
  setBtnLoading(button, true, loadingText);
  try {
    return await fn();
  } catch (error) {
    flash(error?.message || '操作失败，请稍后重试', true);
  } finally {
    setBtnLoading(button, false);
  }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('unhandledrejection', event => {
    const msg = event?.reason?.message;
    if (msg) flash(msg, true);
  });
}
async function api(path, method = 'GET', body) {
  const headers = {};
  if (session.csrf) headers['X-CSRF-Token'] = session.csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/v1' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error?.message || '服务暂时不可用，请刷新后重试。'), { code: result?.error?.code, status: response.status });
  }
  return result.data;
}
function initialTheme() {
  try {
    const saved = localStorage.getItem('idc-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* Storage can be blocked by browser settings. */ }
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
const theme = () => document.documentElement.dataset.theme;
function applyTheme(value) {
  document.documentElement.dataset.theme = value;
  const toggle = document.querySelector('button[data-theme-toggle]');
  if (toggle) {
    toggle.innerHTML = icon(value === 'dark' ? 'moon' : 'sun');
    toggle.setAttribute('aria-pressed', String(value === 'dark'));
  }
}
function switchTheme(button) {
  const next = theme() === 'dark' ? 'light' : 'dark';
  button.classList?.remove('is-switching');
  void button.offsetWidth;
  button.classList?.add('is-switching');
  if (typeof setTimeout === 'function') setTimeout(() => button.classList?.remove('is-switching'), 420);
  try { localStorage.setItem('idc-theme', next); } catch { /* The choice still applies to this page. */ }
  transitionView(() => applyTheme(next));
}
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let viewTransitionBusy = false;
async function transitionView(update) {
  if (!document.startViewTransition || reducedMotion() || viewTransitionBusy) { await update(); return; }
  viewTransitionBusy = true;
  try { await document.startViewTransition(update).finished; }
  finally { viewTransitionBusy = false; }
}
const navMatches = url => {
  const current = location.pathname + location.search;
  if (url.includes('?')) return current === url;
  if (url === '/') return location.pathname === '/';
  return location.pathname === url || location.pathname.startsWith(url + '/');
};
function menuLink(url, title, glyph, child = false) {
  const active = navMatches(url);
  return `<a href="${e(url)}" class="nav-item${child ? ' nav-child' : ''}${active ? ' current' : ''}" ${active ? 'aria-current="page"' : ''}>${glyph ? `<span class="nav-icon">${icon(glyph)}</span>` : ''}<span class="nav-text">${e(title)}</span></a>`;
}
function navGroup(title, glyph, children, activePaths = children.map(([url]) => url)) {
  const open = activePaths.some(navMatches);
  return `<div class="nav-group${open ? ' open' : ''}" data-nav-group><button type="button" class="nav-item nav-group-toggle" data-nav-group-toggle aria-expanded="${open}"><span class="nav-icon">${icon(glyph)}</span><span class="nav-text">${e(title)}</span>${icon('next', 'chevron')}</button><div class="nav-children" data-nav-children style="max-height:${open ? 'none' : '0px'}"><div class="nav-children-inner">${children.map(([url, label]) => menuLink(url, label, '', true)).join('')}</div></div></div>`;
}
const navSection = (label, content) => `<div class="nav-section"><div class="nav-label">${e(label)}</div><div class="nav-list">${content}</div></div>`;
function sidebar() {
  return `<aside class="sidebar" id="sidebar"><nav aria-label="控制台导航">
    <div class="nav-list">${menuLink('/', '首页', 'home')}${menuLink('/tickets', '工单', 'tickets')}</div>
    ${navSection('产品与服务', navGroup('订购产品', 'cart', [['/products/cloud-server', '云服务器'], ['/products/dedicated-server', '物理服务器']]) + navGroup('服务器', 'server', [['/cloud-servers', '云服务器'], ['/dedicated-servers', '物理服务器']]) + navGroup('安全', 'shield', [['/security/groups', '安全组'], ['/security/ssh-keys', 'SSH 密钥']]) + navGroup('服务变更', 'transfer', [['/ip-changes', 'IP 更换记录'], ['/transfer', '实例转移']]))}
    ${navSection('账户', menuLink('/account', '账户', 'user') + menuLink('/wallet', '钱包', 'wallet') + menuLink('/orders', '订单', 'order') + menuLink('/logbook', '日志', 'file'))}
    ${navSection('支持', (brand().availabilityEnabled !== false ? menuLink('/status', '可用性监控', 'pulse') : '') + (brand().helpEnabled !== false ? menuLink('/help', '帮助文档', 'book') : '') + menuLink('/notices', '公告', 'notice'))}
    ${isAdmin(session.user) ? navSection('运营', menuLink('/admin', '平台管理', 'shield')) : ''}
  </nav></aside>`;
}
function brandMarkHtml(b) {
  if (b.logoUrl) return '<span class="brand-mark has-logo"><img src="' + e(b.logoUrl) + '" alt=""></span>';
  const ch = (b.siteName || 'I').trim().slice(0, 1).toUpperCase() || 'I';
  return '<span class="brand-mark">' + e(ch) + '</span>';
}
function siteFooterHtml(b) {
  const legal = [
    b.aboutHtml ? link('/about', '关于我们', 'text-btn') : '',
    b.userAgreement ? link('/agreement', '用户协议', 'text-btn') : '',
    b.privacyPolicy ? link('/privacy', '隐私政策', 'text-btn') : '',
  ].filter(Boolean);
  if (!b.footerText && !legal.length) return '';
  if (b.docsUrl && (b.footerText || legal.length)) {
    legal.push('<a class="btn text-btn" href="' + e(b.docsUrl) + '" target="_blank" rel="noopener">文档</a>');
  }
  return '<footer class="site-footer">' + (b.footerText ? '<span>' + e(b.footerText) + '</span>' : '<span></span>') + (legal.length ? '<div class="site-footer-links">' + legal.join('') + '</div>' : '') + '</footer>';
}
function shell(content, title, mode = 'console') {
  const b = brand();
  const siteTitle = b.siteName || 'IDC 控制台';
  document.title = t(title) + ' - ' + siteTitle;
  const activeUser = session.user && !session.user.mustChangePassword;
  const withNav = activeUser && mode === 'console';
  const topbarHtml = '<header class="topbar"><div class="topbar-inner"><a class="brand" href="/products" aria-label="' + e(siteTitle) + ' 首页">' + brandMarkHtml(b) + '<span>' + e(siteTitle) + '</span></a>'
  + (withNav ? btn('', 'bare nav-toggle', 'data-toggle-nav aria-label="切换导航" aria-controls="sidebar" aria-expanded="false"', 'menu') : '')
  + ((withNav && location.pathname !== '/') || mode === 'product' ? '<nav class="crumb" aria-label="面包屑"><a href="/" aria-label="首页">' + icon('home') + '</a>' + icon('next') + (location.pathname !== '/products' && (mode === 'product' || location.pathname.startsWith('/products')) ? link('/products', '产品与服务') + icon('next') : '') + '<span>' + e((mode === 'product' || location.pathname.startsWith('/products')) && title === '创建云服务器实例' ? '云服务器' : title === '订单' ? '订单列表' : title) + '</span></nav>' : '')
  + '<div class="top-actions">' + (activeUser ? btn('', 'bare', 'data-notifications aria-label="打开事件通知"', 'bell') : '') + '<button type="button" class="btn bare lang-toggle" data-lang-toggle data-i18n-skip aria-label="' + (language() === 'en' ? '切换到中文' : 'Switch to English') + '" aria-pressed="' + (language() === 'en') + '"><span>' + (language() === 'en' ? '中文' : 'EN') + '</span></button>' + btn('', 'bare', 'data-theme-toggle aria-label="切换深色模式" aria-pressed="' + (theme() === 'dark') + '"', theme() === 'dark' ? 'sun' : 'moon')
  + (activeUser ? '<details class="user-menu"><summary aria-label="用户菜单">' + icon('user') + '</summary><div class="menu-panel"><strong>' + e(session.user.name) + '</strong>' + link('/account', '账户') + link('/wallet', '钱包') + (isAdmin(session.user) ? link('/admin', '平台管理') : '') + btn('退出登录', 'secondary', 'data-logout') + '</div></details>' : mode !== 'auth' ? link('/login', '登录', 'secondary', 'user') : '')
  + (activeUser && mode === 'product' ? link('/', '控制台', 'primary console-shortcut', 'home') : '') + '</div></div></header>';
  const mainHtml = content + siteFooterHtml(b);
  const existingMain = app.querySelector?.(':scope > .shell > main');
  const existingSidebar = app.querySelector?.(':scope > .shell > #sidebar');
  if (withNav && existingMain && existingSidebar && existingMain.className === 'console') {
    const existingHeader = app.querySelector(':scope > header.topbar');
    if (existingHeader) existingHeader.outerHTML = topbarHtml;
    for (const a of existingSidebar.querySelectorAll('a.nav-item')) {
      const href = a.getAttribute('href') || '';
      const active = navMatches(href);
      a.classList.toggle('current', active);
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    existingMain.innerHTML = mainHtml;
  } else {
    app.innerHTML = topbarHtml
    + '<div class="shell ' + (withNav ? 'has-nav' : '') + '">' + (withNav ? sidebar() + '<button class="backdrop" data-toggle-nav aria-label="关闭导航" hidden></button>' : '') + '<main class="' + mode + '">' + mainHtml + '</main></div>';
  }
  document.querySelector('.tabs [aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
const MODAL_SECRET_NAMES = new Set(['password','currentPassword','newPassword','code','pveToken','pvePassword','sshPassword','sshPrivateKey','sshPassphrase','backupAccessKey','backupSecretKey','backupUsername','backupPassword','backupPrivateKey','backupPassphrase','ikuaiToken','ikuaiUsername','ikuaiPassword','defaultPassword']);
let activeModalDraftKey = '';
let activeModalIsDirty = false;
function modalHasFormFields() {
  return Boolean(dialog?.querySelector?.('.modal-content input, .modal-content select, .modal-content textarea'));
}
function loadModalDraft(key) {
  if (!key) return null;
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function saveModalDraft(key, data) {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
}
function clearModalDraft(key) {
  if (!key) return;
  try { localStorage.removeItem(key); } catch {}
}

function modal(title, fields, submitTitle, onSubmit, options = {}) {
  formHandler = onSubmit;
  activeModalIsDirty = false;
  dialog.classList.remove('notifications-dialog', 'wizard-dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.innerHTML = `<form><div class="modal-head"><h2 id="dialog-title">${e(title)}</h2>${btn('', 'bare', 'data-close-dialog aria-label="关闭"', 'close')}</div><div class="modal-content">${fields}</div><div class="modal-footer">${btn('取消', 'secondary', 'data-close-dialog')}<button class="btn primary" type="submit">${e(submitTitle)}</button></div><p class="form-error" role="alert"></p></form>`;
  if (!dialog.open) dialog.showModal();

  const isFormModal = modalHasFormFields();
  const skipDraft = options.draft === false || Boolean(dialog.classList?.contains?.('wizard-dialog'));
  const draftKey = isFormModal && !skipDraft ? `idc-modal-draft:${session.user?.id || 'guest'}:${options.draftKey || title}` : '';
  activeModalDraftKey = draftKey;
  if (!draftKey) return;

  const form = dialog?.querySelector?.('form');
  if (!form) return;
  const footer = form.querySelector('.modal-footer');
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn text-btn';
  clearBtn.textContent = '清空草稿';
  clearBtn.hidden = true;
  footer.insertBefore(clearBtn, footer.firstChild);

  const saved = loadModalDraft(draftKey);
  if (saved && saved.values) {
    let restoredAny = false;
    for (const el of form.elements) {
      if (!el.name || MODAL_SECRET_NAMES.has(el.name) || el.type === 'password' || !Object.hasOwn(saved.values, el.name)) continue;
      if (el.type === 'checkbox') el.checked = Boolean(saved.values[el.name]);
      else el.value = String(saved.values[el.name] ?? '');
      restoredAny = true;
    }
    if (restoredAny) {
      clearBtn.hidden = false;
      const tip = document.createElement('div');
      tip.className = 'alert';
      tip.style.marginBottom = '10px';
      tip.innerHTML = icon('info') + '<div>已自动恢复上次未提交的填写内容。</div>';
      form.querySelector('.modal-content')?.prepend(tip);
    }
  }

  const persist = () => {
    const values = {};
    for (const el of form.elements) {
      if (!el.name || MODAL_SECRET_NAMES.has(el.name) || el.type === 'password') continue;
      values[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    saveModalDraft(draftKey, { values, updatedAt: Date.now() });
    activeModalIsDirty = true;
    clearBtn.hidden = false;
  };
  form.addEventListener('input', persist);
  form.addEventListener('change', persist);
  clearBtn.addEventListener('click', () => {
    clearModalDraft(draftKey);
    activeModalIsDirty = false;
    dialog.close();
    flash('已清空未保存草稿');
  });
}
async function notifications() {
  formHandler = null;
  dialog.classList.add('notifications-dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.innerHTML = `<div class="modal-head"><h2 id="dialog-title">运维通知</h2>${btn('', 'bare', 'data-close-dialog aria-label="关闭"', 'close')}</div><div class="modal-content" aria-live="polite">${empty('加载中')}</div>`;
  if (!dialog.open) dialog.showModal();
  const content = dialog.querySelector('.modal-content');
  let state = 'pending', rows;
  const current = () => dialog.open && content.isConnected;
  const stateButton = () => content.querySelector(`[data-notice-state="${state}"]`);
  const show = () => {
    const visible = rows.filter(row => Boolean(row.acknowledgedAt) === (state === 'acknowledged'));
    const stateTabs = rows.length ? `<div class="action-row">${[['pending','待确认'],['acknowledged','已确认']].map(([key,label]) => btn(label, `option ${key === state ? 'selected' : ''}`, `data-notice-state="${key}" aria-pressed="${key === state}"`)).join('')}</div>` : '';
    content.innerHTML = `${stateTabs}${visible.length ? `<div class="thread">${visible.map(row => `<article><strong>${e(row.title)}</strong><small>${date(row.createdAt)}</small><p>${e(row.content)}</p>${row.acknowledgedAt ? `<small>确认于 ${date(row.acknowledgedAt)}</small>` : btn('确认收到','secondary',`data-acknowledge="${row.id}"`)}</article>`).join('')}</div>` : empty(rows.length && state === 'acknowledged' ? '暂无已确认通知' : '暂无运维通知', rows.length ? '' : '目前没有任何待确认的运维通知', '', 'bell')}`;
  };
  const load = async () => {
    try { rows = await api('/operations-notices'); if (current()) show(); }
    catch (error) { if (current()) content.innerHTML = alertBox(e(error.message), 'error') + btn('重试','secondary','data-notice-retry'); }
  };
  content.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const { noticeState, acknowledge } = button.dataset;
    if (noticeState) { state = noticeState; show(); stateButton()?.focus(); }
    if (button.hasAttribute('data-notice-retry')) { button.disabled = true; await load(); stateButton()?.focus(); }
    if (acknowledge) {
      button.disabled = true;
      try {
        const receipt = await api(`/operations-notices/${acknowledge}/acknowledge`, 'POST', {});
        const row = rows.find(item => item.id === receipt.id);
        if (row) row.acknowledgedAt = receipt.acknowledgedAt;
        if (current()) { show(); stateButton()?.focus(); }
      } catch (error) { if (current()) { flash(error.message, true); if (error.status === 404) await load(); } }
      finally { button.disabled = false; }
    }
  });
  await load();
}
function localAction(title, description, fn) { modal(title, `<p>${e(description)}</p>`, '确认', fn); }
function vmDeletionModal({ nodeId, vmid, name, instanceId, template = false, onCancel, onDeleted }) {
  const label = template ? '模板' : '虚拟机';
  const target = `「${name || ('#' + vmid)}」 (#${vmid})`;
  const warning = template
    ? `将永久删除模板 ${target} 及其磁盘与快照，并清除该节点的关联镜像映射和默认模板引用。依赖此模板的开通或重装需要重新绑定。`
    : `将永久删除虚拟机 ${target} 及其磁盘与快照。${instanceId ? `关联实例 #${instanceId} 将同步注销，并释放其 NAT 端口映射与 IP 地址。` : ''}`;
  modal(`删除${label}（高危操作）`, alertBox(e(warning), 'warning')
    + field('请输入 DELETE 以确认销毁', input('confirmText', { required: true, placeholder: '输入 DELETE 确认' })),
  '确认删除', async values => {
    if (String(values.confirmText || '').trim().toUpperCase() !== 'DELETE') throw new Error(`请输入 DELETE 确认删除${label}`);
    const path = `/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}`;
    await api(path + (template ? '?templateOnly=1' : ''), 'DELETE');
    if (onDeleted) await onDeleted();
    else {
      dialog.close();
      flash(`${label} #${vmid} 已删除`);
      await render();
    }
  }, { draft: false });
  const submit = dialog.querySelector('[type="submit"]');
  submit.classList.replace('primary', 'danger-solid');
  submit.dataset.loadingText = `正在删除${label}…`;
  dialog.querySelector('[name="confirmText"]')?.focus();
  if (onCancel) {
    dialog.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      if (!submit.disabled) onCancel();
    }));
  }
}
function setupForm(selector, handler) {
  const form = document.querySelector(selector);
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    const logout = form.querySelector('[data-logout]');
    if (submit?.disabled || submit?.matches?.(':disabled') || logout?.disabled) return;
    if (submit) setBtnLoading(submit, true);
    if (logout) logout.disabled = true;
    try { await handler(Object.fromEntries(new FormData(form)), form); }
    catch (error) { const target = form.querySelector('.form-error'); if (target) target.textContent = error.message; else flash(error.message, true); }
    finally {
      if (submit) setBtnLoading(submit, false);
      if (logout) logout.disabled = false;
    }
  });
}
const tableListenerControllers = new WeakMap();
function attachTable(root, spec) {
  tableListenerControllers.get(root)?.abort();
  const listenerController = new AbortController();
  tableListenerControllers.set(root, listenerController);
  const { columns, filters = [], choices = [], defaultChoice = '', emptyMarkup = '暂无数据', pageSize = 15, simple = false, tabsClass = '', orderBy = {}, selectable = false, bulkActions = [], onBulk } = spec;
  let rows = spec.rows;
  let choice = defaultChoice, page = 1, size = pageSize, sortKey = null, sortDirection = 1, currentRows = [];
  let previousBody, previousPager, previousRows = [];
  const selected = new Set();
  const offset = selectable ? 1 : 0;
  const headings = [
    ...(selectable ? ['<th scope="col" class="select-cell"><input type="checkbox" data-select-all aria-label="选择当前页全部记录"></th>'] : []),
    ...columns.map((label, index) => orderBy[index]
      ? `<th scope="col" aria-sort="none"><button class="sort-button" type="button" data-sort-key="${index}">${e(label)}<span aria-hidden="true">↕</span></button></th>`
      : `<th scope="col">${e(label)}</th>`)
  ];
  const filterMarkup = filters.map(filter => select(filter.name, filter.options, filter.value ?? '', filter.label, { selectedContent: filter.selectedContent })).join('');
  const bulkMenuHtml = selectable && bulkActions.length
    ? `<details class="bulk-menu"><summary class="btn secondary">批量操作 <span class="bulk-count" data-selected-count hidden>0</span></summary><div class="bulk-actions">${bulkActions.map(action => { const value = typeof action === 'string' ? action : action.value; const label = typeof action === 'string' ? action : action.label; return btn(label, 'text-btn', `data-bulk="${e(value)}"`); }).join('')}</div></details>`
    : '';
  const extraItems = [bulkMenuHtml, spec.toolbarRight].filter(Boolean).join('');
  root.innerHTML = `${simple ? '' : `<div class="toolbar">${choices.length ? `<div class="segments ${tabsClass}" role="group">${choices.map(([value, label]) => `<button class="btn segment" type="button" data-choice="${e(value)}" aria-pressed="${value === choice}"><span>${e(label)}</span></button>`).join('')}</div>` : ''}<form class="filters" role="search"><label class="search-field">${icon('search')}<input name="q" aria-label="输入关键字" placeholder="${e(spec.placeholder || '输入关键字')}"></label>${filterMarkup}${btn('清除筛选', 'secondary', 'data-clear', 'clear')}</form>${extraItems ? `<div class="toolbar-extra">${extraItems}</div>` : ''}</div>`}<div class="z-box" style="margin-bottom:16px"><div class="z-box-body"><div class="table-wrap" tabindex="0"><table><thead><tr>${headings.join('')}</tr></thead><tbody></tbody></table></div></div></div><nav class="pager" aria-label="分页"></nav>`;
  const form = root.querySelector('.filters');
  const tbody = root.querySelector('tbody');
  const pager = root.querySelector('.pager');
  function filteredRows() {
    if (!form) return sortKey === null ? rows : [...rows];
    const fields = Object.fromEntries(new FormData(form));
    const q = (fields.q || '').trim().toLowerCase();
    return rows.filter(row => (!q || row.search.toLowerCase().includes(q)) && (!choice || choice === 'all' || row.choice === choice || row.tags?.includes(choice)) && filters.every(filter => !fields[filter.name] || row[filter.name] === fields[filter.name] || (filter.name === 'status' && row.tags?.includes(fields[filter.name]))));
  }
  function updateSelection() {
    if (!selectable) return;
    const count = root.querySelector('[data-selected-count]');
    if (count) {
      count.textContent = String(selected.size);
      count.hidden = selected.size === 0;
    }
    for (const checkbox of root.querySelectorAll('[data-select-row]')) checkbox.checked = selected.has(String(checkbox.dataset.selectRow));
    const all = root.querySelector('[data-select-all]');
    if (all) {
      const visibleSelected = currentRows.filter(row => selected.has(String(row.id))).length;
      all.checked = currentRows.length > 0 && visibleSelected === currentRows.length;
      all.indeterminate = visibleSelected > 0 && visibleSelected < currentRows.length;
    }
  }
  function update() {
    const filtered = filteredRows();
    if (sortKey !== null) {
      const getSortValue = orderBy[sortKey];
      filtered.sort((a, b) => {
        const av = getSortValue(a), bv = getSortValue(b);
        const compared = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''), 'zh-CN', { numeric: true });
        return sortDirection * compared;
      });
    }
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    page = Math.min(page, pages);
    currentRows = filtered.slice((page - 1) * size, page * size);
    const body = currentRows.length ? currentRows.map(row => `<tr>${selectable ? `<td class="select-cell"><input type="checkbox" data-select-row="${row.id}" aria-label="选择第 ${row.id} 项" ${selected.has(String(row.id)) ? 'checked' : ''}></td>` : ''}${row.cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') : `<tr><td class="empty-cell" colspan="${columns.length + offset}">${emptyMarkup}</td></tr>`;
    if (body !== previousBody) {
      if (spec.patchCells && currentRows.length && currentRows.length === previousRows.length
        && currentRows.every((row, i) => row.id === previousRows[i].id)) {
        currentRows.forEach((row, i) => row.cells.forEach((cell, j) => {
          if (cell !== previousRows[i].cells[j]) tbody.rows[i].cells[j + offset].innerHTML = cell;
        }));
      } else tbody.innerHTML = body;
      previousBody = body;
    }
    previousRows = currentRows;
    const pagination = (simple && pages <= 1) || !filtered.length ? '' : `${btn('', 'bare', `aria-label="第一页" data-page="1" ${page === 1 ? 'disabled' : ''}`, 'firstPage')}${btn('', 'bare', `aria-label="上一页" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}`, 'prevPage')}${btn(String(page), 'page-current', `aria-label="第${page}页" aria-current="page"`)}${btn('', 'bare', `aria-label="下一页" data-page="${page + 1}" ${page === pages ? 'disabled' : ''}`, 'nextPage')}${btn('', 'bare', `aria-label="最后一页" data-page="${pages}" ${page === pages ? 'disabled' : ''}`, 'lastPage')}${simple ? '' : select('size', [...new Set([pageSize, 10, 15, 25, 50])], size, '每页行数')}`;
    if (pagination !== previousPager) pager.innerHTML = previousPager = pagination;
    updateSelection();
  }
  const listenerOptions = { signal: listenerController.signal };
  root.addEventListener('click', async event => {
    const control = event.target.closest('button,summary');
    if (!control) return;
    if ('choice' in control.dataset) { choice = control.dataset.choice; page = 1; root.querySelectorAll('[data-choice]').forEach(item => item.setAttribute('aria-pressed', String(item === control))); update(); }
    if ('clear' in control.dataset) { form.reset(); page = 1; update(); }
    if ('sortKey' in control.dataset) {
      const key = Number(control.dataset.sortKey);
      sortDirection = sortKey === key ? -sortDirection : 1;
      sortKey = key;
      page = 1;
      for (const button of root.querySelectorAll('[data-sort-key]')) {
        const active = button === control;
        button.closest('th').setAttribute('aria-sort', active ? (sortDirection === 1 ? 'ascending' : 'descending') : 'none');
        button.querySelector('span').textContent = active ? (sortDirection === 1 ? '↑' : '↓') : '↕';
      }
      update();
    }
    if ('page' in control.dataset) { page = Number(control.dataset.page); update(); }
    if ('bulk' in control.dataset) {
      control.closest('details')?.removeAttribute('open');
      const picked = rows.filter(row => selected.has(String(row.id)));
      if (onBulk) await onBulk(control.dataset.bulk, picked);
    }
  }, listenerOptions);
  root.addEventListener('input', event => { if (form?.contains(event.target)) { page = 1; update(); } }, listenerOptions);
  root.addEventListener('change', event => {
    if (event.target.name === 'size') { size = Number(event.target.value) || pageSize; page = 1; update(); }
    if (event.target.matches('[data-select-all]')) {
      for (const row of currentRows) event.target.checked ? selected.add(String(row.id)) : selected.delete(String(row.id));
      updateSelection();
    }
    if (event.target.matches('[data-select-row]')) {
      const id = String(event.target.dataset.selectRow);
      event.target.checked ? selected.add(id) : selected.delete(id);
      updateSelection();
    }
  }, listenerOptions);
  form?.addEventListener('submit', event => event.preventDefault(), listenerOptions);
  update();
  return nextRows => { rows = nextRows; update(); };
}
function refreshableTable(root) {
  let replaceRows;
  return spec => {
    if (replaceRows) replaceRows(spec.rows);
    else replaceRows = attachTable(root, spec);
  };
}
function createPollingRefresh(root, readAndRender, delay = 1500, initiallyActive = false) {
  let timer = null, pending = null, active = initiallyActive;
  function schedule() {
    if (!active || pending || timer !== null || !root?.isConnected) return;
    timer = setTimeout(() => {
      timer = null;
      // Keep the last result visible through a transient polling failure.
      void refresh().catch(() => {});
    }, typeof delay === 'function' ? delay() : delay);
  }
  function refresh() {
    if (!root?.isConnected) return Promise.resolve();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    // A user action needs a fresh result, not a response already in flight.
    const next = (pending || Promise.resolve()).catch(() => {}).then(async () => {
      if (root.isConnected) active = Boolean(await readAndRender());
    }).finally(() => {
      if (pending === next) {
        pending = null;
        schedule();
      }
    });
    pending = next;
    return next;
  }
  return refresh;
}
const record = (row, cells, extra = {}) => ({ ...row, search: Object.values(row).filter(value => typeof value !== 'object').join(' '), cells, ...extra });
const list = spec => {
  const inlineAction = spec.action && !spec.actionInHead;
  const headAction = inlineAction ? '' : spec.action;
  const tableSpec = inlineAction
    ? { ...spec, toolbarRight: [spec.toolbarRight, spec.action].filter(Boolean).join('') }
    : spec;
  return {
    body: (spec.intro || '') + pageHead(spec.title, headAction) + (spec.navigation || '') + (spec.afterNavigation || '') + `<div id="list" class="${spec.tableClass || ''}"></div>` + (spec.afterList || ''),
    title: spec.title,
    mount: () => {
      const root = document.querySelector('#list');
      const replaceRows = attachTable(root, tableSpec);
      spec.afterMount?.(root, replaceRows);
    }
  };
};
const view = (title, body, mount, mode) => ({ title, body, mount, mode });
const filters = (name, label, options, value = '') => ({ name, label, options, value });
async function homePage() {
  const data = await api('/dashboard');
  const instances = data.instances;
  const pendingOrders = (data.pendingOrders || []);
  const homeServers = [
    ...pendingOrders.map(order => ({
      href: `/orders/order?id=${order.id}`,
      title: order.product?.name || '云服务器',
      sub: `订单 #${order.id} / 等待开通`,
      dateText: '—',
      badge: statusBadge('warning', order.status === 'unpaid' ? '待支付' : order.status === 'provisioning' ? '开通中' : '等待开通'),
    })),
    ...instances.map(instance => ({
      href: instancesLink(instance),
      title: instance.product.name,
      sub: `#${instance.id} / ${instance.ip || '待分配'}`,
      dateText: date(instance.expiresAt),
      badge: statusBadge(instance.status),
    })),
  ].slice(0, 5);
  const serviceRows = homeServers.length ? `<div class="mini-table"><div class="mini-row mini-head"><span>名称</span><span>到期时间</span><span>计费状态</span></div>${homeServers.map(item => `<a class="mini-row" href="${e(item.href)}"><span><strong>${e(item.title)}</strong><small>${e(item.sub)}</small></span><span>${item.dateText}</span><span>${item.badge}</span></a>`).join('')}</div><div class="card-footer">${link('/cloud-servers', '查看全部', 'text-btn')}</div>` : empty('暂无服务器', '', link('/products/cloud-server', '订购云服务器', 'btn primary', 'plus'), 'server');
  const noticeRows = data.notices.length ? `<div class="notice-list">${data.notices.map(row => `<a class="notice-item" href="/notices/notice?id=${row.id}"><div><span class="badge">${row.category === 'service' ? '服务公告' : '安全公告'}</span><strong>${e(row.title)}</strong></div><small>${date(row.createdAt)}</small></a>`).join('')}</div><div class="card-footer">${link('/notices', '查看全部', 'text-btn')}</div>` : empty('暂无公告');
  const ticketRows = data.tickets.length ? `<div class="notice-list">${data.tickets.map(row => feedLink(`/tickets/ticket?id=${row.id}`, row.title, statusBadge(row.status))).join('')}</div>` : empty('提交工单', '', link('/tickets/create', '提交工单', 'btn primary', 'plus'), 'tickets');
  const account = `<div class="account-summary"><div><strong>欢迎回来，${e(data.user.name)}</strong><div class="account-meta"><span class="account-role">${['admin','super_admin'].includes(data.user.role) ? '管理员' : '普通账户'}</span><small>#${data.user.id}</small>${btn('', 'bare', 'data-copy-account aria-label="复制账户编号"', 'copy')}</div></div></div><div class="account-contact"><small>邮箱</small><span>${e(data.user.email || '未绑定')}</span></div>`;
  const wallet = `<div class="wallet-summary"><div><span class="muted">可用余额</span><strong>${formatMoney(data.user.balance)}</strong></div><div class="wallet-actions">${btn('提现', 'secondary', 'data-wallet-withdraw')}${btn('充值', 'primary', 'data-home-topup', 'plus')}</div></div>`;
  const help = `<div class="help-grid">${[['⚡','产品指南','丰富的功能，满足您的需求'],['🧑','用户指南','详细的账户操作说明'],['📘','操作指南','订购、续费和使用教程'],['🛠','疑难解答','专业的工单支持']].map(([glyph,title,desc]) => `<a href="/help"><b>${glyph}</b><span><strong>${title}</strong><small>${desc}</small></span></a>`).join('')}</div><div class="card-footer">${link('/help','浏览文档','secondary','book')}</div>`;
  const overview = `<section class="tile overview"><div class="tile-head">${icon('home')}<a href="/account" aria-label="查看账户">${icon('next')}</a></div>${account}</section>`;
  const serverCard = `<section class="tile server-card"><div class="tile-head"><strong>服务器</strong><div class="server-links">${link('/cloud-servers','云服务器')}${link('/dedicated-servers','物理服务器')}</div></div>${serviceRows}</section>`;
  const affiliate = `<section class="tile affiliate-card"><div class="affiliate-copy"><small>合作伙伴</small><h3>推广返利计划即将上线</h3><p>推广本站产品即可获得返利。功能上线后，可在这里查看推广链接与返利记录。</p></div><div class="affiliate-art"><svg class="affiliate-svg" viewBox="0 0 170 190" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M54 47c-13 0-23 9-23 20s9 19 21 19h62c13 0 23-9 23-21 0-11-9-19-20-19-4-14-16-24-31-24-15 0-27 10-32 25Z"/><path d="M84 92v39"/><path d="M66 111h36"/><path d="M65 147c0-14 9-25 20-25s20 11 20 25"/><path d="M53 183c2-20 13-31 32-31s30 11 32 31"/><circle cx="120" cy="34" r="9"/><circle cx="145" cy="56" r="4"/><path d="M31 91h12M25 104h8"/></svg></div></section>`;
  const customHome = brand().homeContent ? tile('站点公告与介绍', '<div class="prose">' + e(brand().homeContent) + '</div>', 'home-custom-card') : '';
  const body = customHome + `<div class="home-grid"><div class="home-main">${overview}${tile('钱包', wallet, 'wallet-card', '/wallet')}${tile('工单处理', ticketRows + `<div class="card-footer">${link('/tickets','查看全部','text-btn')}</div>`, 'tickets-card','/tickets')}${serverCard}${tile('公告板', noticeRows, 'notices-card', '/notices')}</div><div class="home-bottom">${tile('帮助文档', help, 'help-card','/help')}${affiliate}</div></div>`;
  return view('控制台首页', body, () => {
    document.querySelector('[data-wallet-withdraw]')?.addEventListener('click', () => withdrawModal());
    document.querySelector('[data-home-topup]')?.addEventListener('click', async () => {
      try {
        const [opts, bcfg] = await Promise.all([api('/wallet/recharge-options'), api('/wallet/billing-config').catch(() => null)]);
        const merged = bcfg ? { ...opts, ...bcfg, channels: (bcfg.channels?.length ? bcfg.channels : opts.channels), enabled: opts.enabled } : opts;
        if (merged.enabled) rechargeModal(merged);
        else { flash('在线充值暂未开放，请前往钱包查看或联系管理员。'); await navigate('/wallet'); }
      } catch (err) { flash(err.message, true); }
    });
    document.querySelector('[data-copy-account]')?.addEventListener('click', async () => {
      await copyTextSafe(String(data.user.id), '账户编号已复制');
    });
  });
}
async function withdrawModal() {
  modal('提现', `${alertBox('提现金额以元为单位。平台审核后会按你提交的收款信息处理。')} ${field('金额（元）', input('amount', { type: 'number', min: 0.01, step: 0.01, required: true, placeholder: '例如 10.00' }))}${field('收款信息', input('destination', { required: true, placeholder: '支付宝账号或银行账户' }))}${field('请求编号', input('requestId', { required: true, value: requestId(), minlength: 12 }))}`, '提交申请', async values => {
    await api('/wallet/withdrawals', 'POST', { ...values, amount: Math.round(Number(values.amount) * 100), requestId: values.requestId }); dialog.close(); flash('提现申请已提交'); await render();
  });
}
async function ticketsPage() {
  const rows = await api('/tickets');
  return list({ intro: alertBox('<p>尊敬的用户您好：</p><p>为了提升沟通效率，请在提交工单时描述问题场景，并附上相关信息，帮助工程师更精准定位问题。</p><p>也可在帮助文档中查看相关说明。</p>', 'info ticket-guidance'),
    title: '工单', tableClass: 'tickets-table', action: link('/tickets/create', '创建工单', 'primary', 'plus'), columns: ['ID','标题','工单类型','优先级','SLA 截止','提交时间','最近回复时间','状态'],
    filters: [filters('category','选择工单类型',categories),filters('status','选择工单状态',[['open','待回复'],['closed','已关闭']])],
    rows: rows.map(row => record(row, [aId(`/tickets/ticket?id=${row.id}`, row.id), link(`/tickets/ticket?id=${row.id}`, row.title), e(row.category), e(ticketPriorityLabel(row.priority)), date(row.slaDueAt), date(row.createdAt), date(row.updatedAt), statusBadge(row.status)])), emptyMarkup: empty('暂无工单', '', '', 'tickets') });
}
async function ticketCreatePage() {
  const instances = await api('/instances');
  const body = pageHead('创建工单') + `<form class="form-card narrow" id="ticket-form"><div class="section-label">基本信息</div><fieldset><legend>工单类型</legend><div class="radio-row">${categories.map(category => `<label><input type="radio" name="category" value="${e(category)}" required> ${e(category)}</label>`).join('')}</div></fieldset>${field('工单标题', input('title', { placeholder: '输入工单标题', required: true }))}${field('优先级', select('priority', [['low','低'],['normal','普通'],['high','高'],['urgent','紧急']], 'normal'))}${field('关联产品', select('instanceId', instances.map(x => [x.id, `${x.name} #${x.id}`]), new URLSearchParams(location.search).get('instance'), '选择关联产品'))}<div class="section-label">详细信息</div>${field('工单内容', area('content', '请尽可能详细地描述问题'))}<div class="form-actions">${link('/tickets', '取消', 'secondary')}<button class="btn primary" type="submit">提交工单</button></div><p class="form-error" role="alert"></p></form>`;
  return view('创建工单', body, () => setupForm('#ticket-form', async values => { const ticket = await api('/tickets', 'POST', { ...values, instanceId: values.instanceId ? Number(values.instanceId) : null }); flash('工单已提交'); await navigate(`/tickets/ticket?id=${ticket.id}`); }));
}
async function serviceList(kind) {
  const readInstances = () => api(`/instances?kind=${kind}`);
  const readOrders = () => api(`/orders?deliveryKind=${kind}`);
  let { pendingOrders, instances } = await api(`/instances?kind=${kind}&includeDelivery=1`);
  const title = kind === 'cloud' ? '云服务器' : '物理服务器';
  const action = link(`/products/${kind === 'cloud' ? 'cloud-server' : 'dedicated-server'}`, `订购${title}`, 'btn primary', 'plus');
  const productCodeOf = (itemOrOrder, fallbackId) => {
    const code = itemOrOrder.productCode || itemOrOrder.product?.code || itemOrOrder.product?.sku || itemOrOrder.orderNo;
    if (code) return String(code);
    const num = Number(itemOrOrder.productId ?? fallbackId ?? 0);
    return num > 0 ? `IDC${String(num).padStart(7, '0')}` : '—';
  };
  const instanceRow = item => {
    const state = serviceState(item);
    const ipText = item.sshEndpoint || item.ipv4 || item.ip || '待分配';
    const prodCode = productCodeOf(item, item.productId);
    const displayName = item.product?.name || item.name;
    const totalTrafficGB = Number(item.product?.traffic || 0);
    const usedTrafficGB = Number(item.trafficUsedGB || 0);
    return record(item, [
      `<span class="status-dot ${e(state)}" title="${e(labels[state] || state)}"></span>`,
      aId(instancesLink(item), item.id),
      e(ipText),
      e(prodCode),
      link(instancesLink(item), displayName),
      listTrafficHtml(usedTrafficGB, totalTrafficGB),
      date(item.expiresAt),
      osLogoHtml(item.provisionMode === 'upstream' ? upstreamSystemLabel : item.image),
      item.lifecycleAction === 'refund_destroy' ? statusBadge('warning', '退款处理中') : statusBadge(state),
    ], {
      status: state,
      choice: state,
      trafficGB: totalTrafficGB,
      tags: Date.parse(item.expiresAt) - Date.now() <= 604800000 && state === 'active' ? ['soon'] : [],
      search: `${item.name} ${displayName} ${ipText} ${prodCode} ${item.id}`,
    });
  };
  const orderRow = order => {
    const state = order.status === 'unpaid' ? 'unpaid' : 'provisioning';
    const orderUrl = `/orders/order?id=${order.id}`;
    const progress = deliveryProgressHtml(order);
    const badge = order.status === 'pending' && !order.provisionStatus && !order.legacyUpstreamOrder
      && !deploymentFailed(order) && !order.refundedAmount && order.refundStatus !== 'processing'
      ? statusBadge('pending', '等待开通') : orderBadge(order);
    const trafficGB = Number(order.config?.traffic ?? order.product?.traffic ?? 0);
    const prodCode = productCodeOf(order, order.productId);
    return record({
      id: `order-${order.id}`,
      status: state,
      region: order.product?.region || '',
      productId: order.productId,
      name: `${order.product?.name || title}（订单 #${order.id}）`,
      ip: '',
      expiresAt: '',
    }, [
      `<span class="status-dot ${e(state)}" title="${e(labels[order.status] || '等待开通')}"></span>`,
      aId(orderUrl, `订单${order.id}`),
      e('待分配'),
      e(prodCode),
      link(orderUrl, order.product?.name || title),
      listTrafficHtml(0, trafficGB),
      '—',
      osLogoHtml(order.product?.providerId ? upstreamSystemLabel : order.image),
      progress || badge,
    ], {
      status: state,
      choice: state,
      trafficGB,
      search: `${order.id} ${prodCode} ${order.product?.name || ''} ${order.image || ''} ${labels[order.status] || ''} ${templateStage(order) || ''}`,
    });
  };
  const buildRows = () => [...pendingOrders.map(orderRow), ...instances.map(instanceRow)];
  return list({
    title, action, selectable: true, pageSize: 10, patchCells: true,
    columns:['','ID','IP','产品编号','名称','流量','到期时间','镜像','状态'], rows: buildRows(),
    filters:[
      filters('status','全部状态',[['active','使用中'],['provisioning','等待开通 / 开通中'],['unpaid','未支付'],['soon','即将到期'],['expired','已逾期'],['deleted','已删除'],['suspended','已暂停']], ''),
      filters('region','选择区域',[...new Set([...instances.map(row=>row.region), ...pendingOrders.map(o=>o.product?.region)].filter(Boolean))])
    ],
    orderBy:{1:row=>row.id,2:row=>row.ip || '',3:row=>row.productId,4:row=>row.name,5:row=>row.trafficGB,6:row=>Date.parse(row.expiresAt) || 0,8:row=>serviceState(row)},
    bulkActions:[{value:'copy',label:'复制选中 ID'},{value:'export',label:'导出选中 CSV'}],
    onBulk:async (action,picked) => {
      if (!picked.length) { flash('请先选择服务器', true); return; }
      if (action === 'copy') {
        await copyTextSafe(picked.map(row => `#${row.id}`).join(', '), '已复制选中服务器 ID');
      }
      if (action === 'export') {
        const csv = ['ID,IP,产品编号,名称,到期时间', ...picked.map(row => [row.id,row.ip || '',row.productId,row.name,row.expiresAt].map(value => `"${String(value).replace(/"/g,'""')}"`).join(','))].join('\n');
        const url = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${kind}-servers.csv`; anchor.click(); URL.revokeObjectURL(url); flash('已导出选中服务器');
      }
    },
    emptyMarkup:empty(kind==='dedicated'?'暂无物理服务器':'暂无服务器','','','server'),
    afterMount: (root, replaceRows) => {
      const active = () => pendingOrders.some(deliveryIsActive);
      const shouldPoll = () => active() || pendingOrders.some(deliveryAwaitsScheduling);
      if (!shouldPoll()) return;
      const refresh = createPollingRefresh(root, async () => {
        const latest = await readOrders();
        if (!root.isConnected) return false;
        const byId = new Map(latest.map(order => [order.id, order]));
        // Fetch instances when a pending order disappears or delivers another VM.
        if (pendingOrders.some(order => !byId.has(order.id) || deliveredCount(order) !== deliveredCount(byId.get(order.id)))) {
          const updatedInstances = await readInstances();
          if (!root.isConnected) return false;
          instances = updatedInstances;
        }
        pendingOrders = latest;
        replaceRows(buildRows());
        return shouldPoll();
      }, () => active() ? 3500 : 15000, true);
      void refresh().catch(() => {});
    },
  });
}
async function unboundVmDetail(nodeId, vmid) {
  const tfParam = new URLSearchParams(location.search).get('tf') || 'hour';
  const timeframe = ['hour', 'day', 'week', 'month', 'year'].includes(tfParam) ? tfParam : 'hour';
  const detail = await api(`/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}`);
  if (detail.instance?.id) return serviceDetail(detail.instance.id);
  const st = detail.status || {};
  const cfg = detail.config || {};
  const sum = detail.summary || {};
  const vmName = cfg.name || sum.name || `VM ${vmid}`;
  const vmOsIcon = matchOsIcon(vmName, cfg.ostype);
  const vmStatus = st.status || sum.status || 'stopped';
  const isRunning = vmStatus === 'running';
  const cpuPct = st.cpu != null ? Math.round(Number(st.cpu) * 100) : 0;
  const totalMemGB = Math.max(1, Math.round((st.maxmem || sum.maxmem || (cfg.memory || 1024) * 1024 ** 2) / 1024 ** 3));
  const usedMemGB = st.mem != null ? Number((st.mem / 1024 ** 3).toFixed(2)) : 0;
  const memPct = totalMemGB > 0 ? Math.min(100, Math.round((usedMemGB / totalMemGB) * 100)) : 0;
  const diskKeys = Object.keys(cfg).filter(k => /^(scsi|virtio|sata|ide)\d+$/.test(k) && !String(cfg[k]).includes('media=cdrom') && !String(cfg[k]).includes(':cloudinit'));
  const netKeys = Object.keys(cfg).filter(k => /^net\d+$/.test(k));
  const diskMatch = String(cfg[diskKeys[0]] || '').match(/(?:^|,)size=(\d+)G/i);
  const currentDiskGB = diskMatch ? Number(diskMatch[1]) : Math.max(1, Math.round((sum.maxdisk || 10 * 1024 ** 3) / 1024 ** 3));
  const sections = [['overview', '概要'], ['access', '访问控制'], ['disks', '硬盘'], ['network', '网络与安全'], ['backups', '备份与快照']];
  const key = new URLSearchParams(location.search).get('tab');
  const active = sections.some(([value]) => value === key) ? key : 'overview';
  const vmBase = `/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}`;
  const baseUrl = `/cloud-servers/server?nodeId=${encodeURIComponent(nodeId)}&vmid=${encodeURIComponent(vmid)}&from=vms`;

  const zSettingRow = (label, rightHtml, desc = '') => `<div class="z-setting-row"><div class="z-setting-label"><strong>${e(label)}</strong></div><div class="z-setting-content">${rightHtml}${desc ? `<small class="muted z-setting-desc">${desc}</small>` : ''}</div></div>`;

  const heroHeader = `<div class="z-detail-topbar">${link('/admin/vms', '返回虚拟机列表', 'secondary')}</div>
  <header class="z-detail-hero">
    <div class="z-hero-left">
      <div class="z-hero-icon-wrap"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 30) : icon('server')}</div><span class="z-hero-pulse ${isRunning ? 'is-online' : 'is-offline'}"><span class="z-hero-pulse-ring"></span><span class="z-hero-pulse-dot"></span></span></div>
      <div class="z-hero-main">
        <div class="z-hero-title-row"><h1>${e(vmName)}</h1><span class="z-hero-id">#${e(vmid)}</span></div>
        <div class="z-hero-sub-row"><span>节点 ${e(detail.nodeName)} (${e(nodeId)}) · 未认领虚拟机</span></div>
        <div class="z-hero-facts">
          <div class="z-fact"><span>所属节点</span><strong>${e(detail.nodeName)}</strong></div>
          <div class="z-fact"><span>系统配置</span><strong>${e(cfg.cores || sum.cpus || 1)}vCPU | ${totalMemGB}GB | ${currentDiskGB}GB</strong></div>
          <div class="z-fact"><span>实时状态</span><div>${pvePowerBadge(vmStatus)}</div></div>
          <div class="z-fact"><span>认领状态</span><div>${detail.infra ? statusBadge('active', `基础设施 · ${e(detail.infra.name || detail.infra.role)}`) : statusBadge('pending', '未认领（仅直接管理）')}</div></div>
        </div>
      </div>
    </div>
    <div class="z-hero-actions">
      ${isRunning ? btn('关机', 'danger-solid', 'data-vm-op-power="stop"', 'power') : btn('开机', 'primary', 'data-vm-op-power="start"', 'power')}
      ${btn('重启', 'secondary', 'data-vm-op-power="reboot"', 'refresh')}
      ${btn('VNC', 'secondary', 'data-vm-op-vnc', 'desktop')}
      ${btn('串口终端', 'secondary', 'data-vm-op-serial', 'monitor')}
      ${btn('认领虚拟机', 'primary', `data-claim-node="${e(nodeId)}" data-claim-vmid="${e(vmid)}" data-claim-name="${e(vmName)}"`)}
      <details class="z-more-menu">
        <summary class="btn secondary">${icon('plus')}<span>更多</span></summary>
        <div class="z-more-dropdown">
          ${btn('重置系统密码', 'text-btn', 'data-vm-op-password')}
          ${btn('扩容系统盘', 'text-btn', 'data-vm-op-resize')}
          ${btn(detail.rescueMode ? '退出救援模式' : '救援模式', 'text-btn', 'data-vm-op-rescue')}
          ${detail.capabilities?.reinstall ? btn('重装系统', 'text-btn danger', 'data-vm-op-reinstall') : ''}
        </div>
      </details>
    </div>
  </header>`;
  const navTabs = `<div class="z-server-tabs">${tabs(sections.map(([value, label]) => [value, label, baseUrl + (value === 'overview' ? '' : `&tab=${value}`)]), active)}</div>`;

  const pane = {
    overview: `<div class="z-bento-grid">
      <section class="tile z-card z-span-12">
        <div class="z-card-head"><strong>资源</strong></div>
        <div class="z-card-body">
          <div>
            <div class="z-res-chip"><span>${icon('pulse')} CPU</span><strong>${cfg.cores || sum.cpus || 1}核</strong></div>
            <div class="z-res-row">${renderDonutSvg(cpuPct, 'CPU')}${renderSparklineSvg([cpuPct, cpuPct], '#60a5fa', '%')}</div>
            <div class="z-divider"></div>
            <div class="z-res-chip"><span>${icon('server')} 内存</span><strong>${totalMemGB}GB</strong></div>
            <div class="z-res-row">${renderDonutSvg(memPct, 'RAM', `${usedMemGB}/${totalMemGB}G`)}${renderSparklineSvg([usedMemGB, usedMemGB], '#4ade80', ' GB')}</div>
          </div>
          ${btn('认领并分配给账户', 'primary w-full', `data-claim-node="${e(nodeId)}" data-claim-vmid="${e(vmid)}" data-claim-name="${e(vmName)}"`)}
        </div>
      </section>
      <section class="tile z-card z-span-8">
        <div class="z-card-head"><strong>系统与引导</strong></div>
        <div class="z-card-body">
          <div class="z-kv-list">
            <div class="z-kv"><span>实时状态</span><div>${pvePowerBadge(vmStatus)}</div></div>
            <div class="z-kv"><span>系统类型 / BIOS</span><div>${e(`${cfg.ostype || 'l26'} / ${cfg.bios || 'seabios'}`)}</div></div>
            <div class="z-kv"><span>启动顺序</span><div>${e(cfg.boot || '—')}</div></div>
            <div class="z-kv"><span>QEMU Agent</span><div>${e(cfg.agent ? '已启用' : '未配置')}</div></div>
            <div class="z-kv"><span>默认用户</span><div><code>${e(detail.cloudUser || cfg.ciuser || 'root')}</code></div></div>
          </div>
          ${btn('打开 VNC 控制台', 'secondary w-full', 'data-vm-op-vnc', 'desktop')}
        </div>
      </section>
      <section class="tile z-card z-span-5">
        <div class="z-card-head"><strong>硬盘</strong><a class="z-card-jump" href="${e(baseUrl)}&tab=disks">${icon('next')}</a></div>
        <div class="z-card-body">
          <div class="z-res-chip"><span>${icon('server')} system</span><strong>${currentDiskGB}GB</strong></div>
          ${link(`${baseUrl}&tab=disks`, '硬盘管理', 'secondary w-full', 'next')}
        </div>
      </section>
    </div>`,
    access: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>访问信息</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('节点 / VMID', `<span class="z-ip-pill">${e(detail.nodeName)} (#${e(vmid)})</span>`)}
          ${zSettingRow('默认系统用户', `<code>${e(cfg.ciuser || detail.cloudUser || 'root')}</code>`)}
          ${zSettingRow('密码管理', `<div class="action-row" style="margin-top:0">${btn('重置系统密码', 'primary', 'data-vm-op-password', 'key')}</div>`, '通过 QEMU Guest Agent 或 Cloud-Init 重置系统登录密码。')}
        </div>
      </section>
      <section class="z-section-block">
        <div class="z-section-head"><h2>VNC 连接</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('VNC 连接', `<div class="action-row" style="margin-top:0">${btn('启动 VNC 连接', 'primary', 'data-vm-op-vnc', 'desktop')}</div>`, '无需安装额外客户端，直接在浏览器内远程接管屏幕。')}
        </div>
      </section>
      <section class="z-section-block">
        <div class="z-section-head"><h2>系统修复</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('救援模式', `<div class="action-row" style="margin-top:0">${btn(detail.rescueMode ? '退出救援模式' : '进入救援模式', 'primary', 'data-vm-op-rescue', 'next')}</div>`)}
          ${detail.capabilities?.reinstall ? zSettingRow('重装系统', btn('重装系统', 'primary', 'data-vm-op-reinstall', 'hammer'), '重装系统会清除系统盘上的数据。') : ''}
        </div>
      </section>
    </div>`,
    disks: `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>硬盘</h2></div><div class="z-setting-panel">
      ${zSettingRow('系统盘', `<div class="z-box" style="margin-bottom:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>设备</th><th>配置</th><th>容量</th></tr></thead><tbody>${diskKeys.map(k => `<tr><td><strong>${e(k)}</strong></td><td><code>${e(cfg[k])}</code></td><td>${currentDiskGB}GB</td></tr>`).join('') || '<tr><td colspan="3" class="empty-cell muted">暂无磁盘记录</td></tr>'}</tbody></table></div></div></div>`)}
      ${zSettingRow('在线扩容', btn('扩容系统盘', 'primary', 'data-vm-op-resize', 'plus'))}
    </div></section></div>`,
    network: `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>网络与硬件</h2><p class="muted">当前虚拟机尚未认领绑定到平台账户；如需配发爱快 NAT 映射或计费，请点右上角「认领虚拟机」。</p></div><div class="z-setting-panel">
      ${netKeys.map(k => zSettingRow(k, `<code>${e(cfg[k])}</code>`)).join('') || zSettingRow('网卡', '<span class="muted">未配置网卡</span>')}
      ${cfg.ipconfig0 ? zSettingRow('Cloud-Init IP', `<code>${e(cfg.ipconfig0)}</code>`) : ''}
      ${cfg.nameserver ? zSettingRow('DNS', `<code>${e(cfg.nameserver)}</code>`) : ''}
      ${cfg.cicustom ? zSettingRow('Snippet', `<code>${e(cfg.cicustom)}</code>`) : ''}
    </div></section></div>`,
    backups: `<div class="z-section-stack">${snapshotSection()}</div>`,
  };

  const body = heroHeader + navTabs + `<div class="z-tab-content">${pane[active]}</div>`;

  return view(`#${vmid} · ${vmName}`, body, async () => {
    document.querySelectorAll('[data-vm-op-vnc]').forEach(button => button.addEventListener('click', () => openVncConsole({ node: nodeId, vmid })));
    document.querySelectorAll('[data-vm-op-serial]').forEach(button => button.addEventListener('click', () => openSerialTerminal({ node: nodeId, vmid })));
    document.querySelectorAll('[data-vm-op-power]').forEach(button => button.addEventListener('click', () => {
      const act = button.dataset.vmOpPower;
      const execPower = () => runAction(button, async () => {
        await api(`${vmBase}/power`, 'POST', { action: act });
        flash('电源操作已完成'); await render();
      });
      if (act === 'start') void execPower();
      else localAction(act === 'stop' ? '确认关机' : '确认重启', act === 'stop' ? `确认对虚拟机 #${vmid} 执行强制关机吗？未保存的数据可能会丢失。` : `确认立即重启虚拟机 #${vmid} 吗？`, async () => { dialog.close(); await execPower(); });
    }));
    document.querySelectorAll('[data-vm-op-password]').forEach(btnEl => btnEl.addEventListener('click', () => modal('重置系统密码', alertBox('请先启动虚拟机并确认来宾代理可用。') + field('用户名', input('username', { value: cfg.ciuser || detail.cloudUser || 'root', required: true })) + field('新密码（至少 10 位）', input('password', { type: 'password', required: true, minlength: 10, maxlength: 128 })), '确认重置', async values => {
      const result = await api(`${vmBase}/password`, 'POST', { username: values.username, password: values.password });
      dialog.close(); flash(passwordChangeMessage(result.method)); await render();
    }, { draft: false })));
    document.querySelectorAll('[data-vm-op-resize]').forEach(btnEl => btnEl.addEventListener('click', () => modal('扩容系统盘', alertBox('系统盘扩容后容量不可缩减，请确认目标容量无误。', 'warning') + field('目标容量（GB）', input('sizeGB', { type: 'number', min: currentDiskGB + 1, max: 4096, value: currentDiskGB + 10, required: true })), '确认扩容', async values => {
      await api(`${vmBase}/resize-disk`, 'POST', { sizeGB: Number(values.sizeGB) });
      dialog.close(); flash('系统盘扩容已完成'); await render();
    }, { draft: false })));
    document.querySelectorAll('[data-vm-op-rescue]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const mode = detail.rescueMode ? 'exit' : 'enter';
      const title = mode === 'exit' ? '退出救援模式' : '进入救援模式';
      const notice = detail.rescueRecoveryPending ? '上次切换未完成，将尝试恢复原引导并启动。' : '此操作将改变引导顺序并自动重启虚拟机。';
      modal(title, alertBox(notice, 'warning') + (mode === 'enter' ? field('救援镜像', select('osType', [['auto','自动识别'],['linux','Linux'],['windows','Windows PE']], 'auto')) : ''), '确认并重启', async values => {
        await api(`${vmBase}/rescue`, 'POST', { mode, ...(values.osType && { osType: values.osType }) });
        dialog.close(); flash(mode === 'enter' ? '已挂载救援镜像并重启' : '已恢复原引导并重启'); await render();
      }, { draft: false });
    }));
    document.querySelectorAll('[data-vm-op-reinstall]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const choices = detail.imageChoices || [];
      modal('重装系统（高危操作）', alertBox('高危警告：重装系统将彻底清空系统盘所有数据并重建虚拟机，无法撤销！', 'warning') + (choices.length ? field('目标模板系统', osSelectHtml('image', choices, choices[0])) : '') + field('请输入 REINSTALL 以确认', input('confirmText', { required: true, placeholder: '输入 REINSTALL 确认重装' })), '确认重装', async values => {
        if (String(values.confirmText || '').trim().toUpperCase() !== 'REINSTALL') throw new Error('请输入 REINSTALL 确认重装系统');
        await api(`${vmBase}/reinstall`, 'POST', { image: values.image || '' });
        dialog.close(); flash('系统重装已完成'); await render();
      }, { draft: false });
    }));
    const snapRoot = document.querySelector('#vm-snapshot-list');
    if (snapRoot) {
      const updateSnapshotTable = refreshableTable(snapRoot);
      const refreshSnapshots = createPollingRefresh(snapRoot, async () => {
        const snapData = await api(`${vmBase}/snapshots`);
        if (snapRoot.isConnected) updateSnapshotTable(snapshotTable(snapData.snapshots || []));
      });
      await refreshSnapshots();
      setupForm('#vm-snapshot-inline-form', async (values, form) => {
        await api(`${vmBase}/snapshots`, 'POST', { name: values.name, description: values.description || '', vmstate: values.vmstate === 'on' });
        form.reset();
        flash('快照已创建');
        await refreshSnapshots();
      });
      snapRoot.addEventListener('click', event => {
        const rollback = event.target.closest('[data-vm-snap-rb]')?.dataset.vmSnapRb;
        const remove = event.target.closest('[data-vm-snap-del]')?.dataset.vmSnapDel;
        if (rollback) localAction('回滚快照', `确认回滚到快照 ${rollback}？服务器当前的数据将被覆盖。`, async () => {
          await api(`${vmBase}/snapshots/${encodeURIComponent(rollback)}/rollback`, 'POST', {});
          dialog.close();
          flash('快照回滚已完成');
          await refreshSnapshots();
        });
        if (remove) localAction('删除快照', `确认删除快照 ${remove}？删除后无法恢复。`, async () => {
          await api(`${vmBase}/snapshots/${encodeURIComponent(remove)}`, 'DELETE');
          dialog.close();
          flash('快照已删除');
          await refreshSnapshots();
        });
      });
    }
  });
}
async function groupsPage() {
  const [groups, instances] = await Promise.all([api('/security/groups'), api('/instances')]);
  const counts = new Map();
  for (const instance of instances) if (instance.securityGroupId) counts.set(instance.securityGroupId, (counts.get(instance.securityGroupId) || 0) + 1);
  return list({ title: '安全组', action: btn('创建安全组', 'primary', 'data-new-group', 'plus'), placeholder: '输入关键字', columns: ['ID','名称','描述','创建时间','实例数量','规则数量'], rows: groups.map(row => record(row, [row.id, link(`/security/groups/group?id=${row.id}`,row.name), e(row.description || '—'), date(row.createdAt), counts.get(row.id) || 0, row.rules.length])), emptyMarkup: empty('暂无安全组', '', '', 'shield') });
}
async function groupDetail(id) {
  const group = await api(`/security/groups/${id}`);
  const actions = `<div class="action-row" style="margin-top:0">${btn('新增规则','primary','data-rule','plus')}${btn('删除安全组','secondary danger','data-delete-group')}</div>`;
  return view('安全组详情', pageHead(group.name, link('/security/groups','返回安全组','secondary')) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>安全组规则</h2><p class="muted">${e(group.description || '安全组规则同步到已绑定的 PVE 实例防火墙。')}</p></div><div class="z-box"><div class="z-box-head"><span>规则列表（${group.rules.length}）</span>${actions}</div><div class="z-box-body" id="group-rules"></div></div></section></div>`, () => {
    attachTable(document.querySelector('#group-rules'),{simple:true,columns:['方向','协议','端口','地址','动作'],rows:group.rules.map(r=>record(r,[r.direction==='in'?'入站':'出站',e(r.protocol),e(r.port||'—'),e(r.source),r.action==='allow'?'允许':'拒绝']))});
    document.querySelector('[data-rule]').addEventListener('click', () => {
      modal('新增规则', field('方向', select('direction', [['in','入站'],['out','出站']], 'in'))
        + field('协议', select('protocol', ['tcp','udp','icmp','all'], 'tcp')) + field('端口', input('port'))
        + field('地址', input('source', { required: true })) + field('动作', select('action', [['allow','允许'],['deny','拒绝']], 'allow')),
      '保存', async values => {
        const result = await api('/security/groups/' + id, 'PATCH', { rules: [...group.rules, values] });
        dialog.close();
        const failed = result.firewallSync?.failed || 0;
        flash(failed ? '规则已保存，' + failed + ' 台实例同步失败，可在实例详情重试' : '规则已保存');
        await render();
      });
      const protocol = dialog.querySelector('[name="protocol"]');
      const port = dialog.querySelector('[name="port"]');
      const updatePort = () => {
        const available = ['tcp', 'udp'].includes(protocol.value);
        port.disabled = !available;
        port.closest('.field').hidden = !available;
      };
      protocol.addEventListener('change', updatePort);
      updatePort();
    });
    document.querySelector('[data-delete-group]').addEventListener('click',()=>localAction('删除安全组','该安全组及其本地规则将被删除。',async()=>{await api(`/security/groups/${id}`,'DELETE');dialog.close();await navigate('/security/groups');}));
  });
}
async function keysPage() {
  const keyRow = row => record(row, [row.id, e(row.name), e(row.fingerprint), btn('删除', 'text-btn danger', `data-delete-key="${row.id}"`)]);
  let rows = (await api('/security/ssh-keys')).map(keyRow);
  return list({ title: 'SSH 密钥', action: btn('创建密钥', 'primary', 'data-new-key', 'plus'), placeholder: '输入关键字', columns: ['ID','名称','指纹',''], rows,
    emptyMarkup: empty('暂无密钥', '', '', 'key'),
    afterMount: (root, replaceRows) => root.addEventListener('click', event => {
      if (event.target.closest('[data-new-key]')) {
        modal('创建 SSH 密钥', field('名称', input('name', { required: true })) + field('公钥', area('publicKey', '粘贴 OpenSSH 公钥')), '创建', async values => {
          const saved = await api('/security/ssh-keys', 'POST', values);
          dialog.close();
          if (root.isConnected) replaceRows(rows = [keyRow(saved), ...rows]);
          flash('SSH 密钥已创建');
        });
      }
      const button = event.target.closest('[data-delete-key]');
      if (button) localAction('删除密钥', '删除后将无法使用该密钥关联新实例。', async () => {
        const { id } = await api(`/security/ssh-keys/${button.dataset.deleteKey}`, 'DELETE');
        dialog.close();
        if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
        flash('SSH 密钥已删除');
      });
    }),
  });
}
async function ordersPage() {
  let orders = await api('/orders');
  const orderRow = row => record(row, [date(row.createdAt), aId(`/orders/order?id=${row.id}`, row.id), e(row.type),
    e(row.product.name), e(row.payment), deliveryProgressHtml(row) || orderBadge(row), formatMoney(row.total), ''], {
    choice: ({ '新订单': 'new', '续费订单': 'renew', '充值订单': 'recharge' }[row.type] || 'manual'),
    search: `${row.id} ${row.product.name} ${row.type}`,
  });
  const isTracking = row => deliveryIsActive(row) || deliveryAwaitsScheduling(row);
  return list({
    title: '订单', tableClass: 'orders-table', patchCells: true,
    orderBy: { 0: row => Date.parse(row.createdAt), 1: row => row.id, 6: row => row.total },
    columns: ['下单时间','ID','类型','商品','支付方式','状态','总价',''],
    choices: [['all','全部'],['new','新订单'],['renew','续费订单'],['upgrade','升降级订单'],['manual','人工订单'],['recharge','充值订单']],
    defaultChoice: 'all', rows: orders.map(orderRow), placeholder: '输入关键字',
    filters: [filters('status', '选择状态', [['unpaid','待支付'],['pending','待处理'],['provisioning','开通中'],['fulfilled','已开通'],['cancelled','已取消'],['refunded','已退款'],['awaiting_payment','待支付'],['credited','已到账']])],
    emptyMarkup: '暂无数据',
    afterMount(root, replaceRows) {
      if (!orders.some(isTracking)) return;
      const refresh = createPollingRefresh(root, async () => {
        const latest = await api('/orders?deliveryKind=all');
        if (!root.isConnected) return false;
        const byId = new Map(latest.map(row => [row.id, row]));
        // A delivered or cancelled order drops out of the progress feed.
        orders = orders.some(row => isTracking(row) && !byId.has(row.id))
          ? await api('/orders') : orders.map(row => byId.get(row.id) ?? row);
        if (!root.isConnected) return false;
        replaceRows(orders.map(orderRow));
        return orders.some(isTracking);
      }, () => orders.some(deliveryIsActive) ? 3500 : 15000, true);
      void refresh().catch(() => {});
    },
  });
}
const rechargeChannel = value => ({ alipay: '支付宝', wxpay: '微信支付', qqpay: 'QQ 钱包' }[value] ?? value);
const rechargeOrderPath = id => `/orders/order?id=${id}`;
const rechargeCheckoutButton = row => btn('继续支付', 'secondary', `data-recharge-checkout="${row.id}"`);

function openEpay(result) {
  if (!result.checkoutUrl) return navigate(rechargeOrderPath(result.order.id));
  const url = new URL(result.checkoutUrl);
  if (url.protocol !== 'https:') throw new Error('支付网关地址无效');
  location.assign(url.href);
}

function rechargeModal(options) {
  let attempt;
  const presets = Array.isArray(options.presetAmounts) ? options.presetAmounts : [];
  const discounts = Array.isArray(options.amountDiscounts) ? options.amountDiscounts : [];
  const presetsHtml = presets.length
    ? `<div class="field"><span>快捷充值金额</span><div class="option-row">${presets.map(amt => btn(`￥${amt}`, 'option', `data-preset-amount="${amt}"`)).join('')}</div></div>`
    : '';
  const discountsHint = discounts.length
    ? `<p class="muted" style="margin:4px 0 8px">阶梯优惠：${discounts.map(d => `满 ￥${d.minAmountYuan} 享 ${(d.discountPercent / 10).toFixed(1).replace(/\.0$/, '')} 折`).join(' · ')}</p>`
    : '';
  modal('在线充值', presetsHtml + field('金额（人民币元）', input('amount', {
    type: 'number', required: true, min: options.minAmount / 100, max: options.maxAmount / 100, step: 0.01, placeholder: '例如 10.00'
  })) + discountsHint + '<p class="muted" data-recharge-discount-preview></p>' + field('支付渠道', select('channel', options.channels.map(({ id, label }) => [id, label]), options.channels[0].id)),
  '前往支付', async values => {
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(values.amount);
    if (!match) throw new Error('请输入最多两位小数的充值金额');
    const amount = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
    const { channel } = values;
    if (!attempt || attempt.amount !== amount || attempt.channel !== channel) attempt = { amount, channel, requestId: requestId() };
    await openEpay(await api('/wallet/recharges', 'POST', attempt));
  }, { draft: false });

  const amtInput = dialog.querySelector?.('[name="amount"]');
  const previewEl = dialog.querySelector?.('[data-recharge-discount-preview]');
  const updatePreview = () => {
    const val = Number(amtInput?.value || 0);
    (dialog.querySelectorAll ? dialog.querySelectorAll('[data-preset-amount]') : []).forEach(b => b.classList.toggle('selected', Number(b.dataset.presetAmount) === val));
    if (!previewEl || !discounts.length || !Number.isFinite(val) || val <= 0) { if (previewEl) previewEl.textContent = ''; return; }
    let matched = null;
    for (const d of discounts) if (val >= d.minAmountYuan) matched = d;
    if (matched && matched.discountPercent < 100) {
      const pay = (val * matched.discountPercent / 100).toFixed(2);
      previewEl.textContent = `实付金额：￥${pay}（已享 ${(matched.discountPercent / 10).toFixed(1).replace(/\.0$/, '')} 折，到账 ￥${val.toFixed(2)}）`;
    } else {
      previewEl.textContent = '';
    }
  };
  amtInput?.addEventListener('input', updatePreview);
  (dialog.querySelectorAll ? dialog.querySelectorAll('[data-preset-amount]') : []).forEach(b => b.addEventListener('click', () => {
    if (amtInput) { amtInput.value = b.dataset.presetAmount; updatePreview(); }
  }));
}
function rechargeResult(row) {
  const paid = row.status === 'credited';
  const message = paid ? `充值 ${formatMoney(row.amount)} 已到账。` : '充值单等待易支付确认。如果已付款，请稍后刷新到账状态。';
  return tile(`充值订单 #${row.id}`, alertBox(message) + `<div class="action-row">${link(rechargeOrderPath(row.id), '查看订单', 'secondary')}${paid ? '' : btn('刷新状态', 'secondary', 'data-recharge-refresh')}</div>`);
}

async function walletPage() {
  const params = new URLSearchParams(location.search);
  const rechargeId = params.get('recharge');
  const tab = ['balance','recharges','withdrawals'].includes(params.get('tab')) ? params.get('tab') : 'bill';
  const [data, options, recharges, result] = await Promise.all([
    api('/wallet'), api('/wallet/recharge-options'), tab === 'recharges' ? api('/wallet/recharges') : [],
    rechargeId ? api(`/wallet/recharges/${encodeURIComponent(rechargeId)}`).catch(error => {
      if (error.status === 404 || error.status === 400) return false;
      throw error;
    }) : null
  ]);
  const summary = `<div class="wallet-hero"><div><span class="muted">可用余额</span><strong>${formatMoney(data.balance)}</strong></div><div class="wallet-hero-actions">${btn('提现', 'secondary', 'data-wallet-withdraw')}${btn('充值', 'primary', 'data-wallet-topup', 'plus')}</div></div>`;
  const resultMarkup = result ? rechargeResult(result) : result === false ? alertBox('未找到该充值单，请从充值记录查看本人订单。') : '';
  const nav = tabs([['bill','账单','/wallet'],['balance','余额变动','/wallet?tab=balance'],['recharges','充值记录','/wallet?tab=recharges'],['withdrawals','提现记录','/wallet?tab=withdrawals']], tab);
  return view('钱包', `${summary}${resultMarkup}${nav}<div id="wallet-list"></div>`, () => {
    const root = document.querySelector('#wallet-list');
    if (tab === 'withdrawals') attachTable(root, { columns: ['申请时间','ID','金额','收款信息','状态'], rows: data.withdrawals.map(row => record(row, [date(row.createdAt), `#${row.id}`, formatMoney(row.amount), e(row.destination), statusBadge(row.status)])), emptyMarkup: empty('暂无提现记录') });
    else if (tab === 'recharges') attachTable(root, {
      columns: ['创建时间','订单 ID','金额','渠道','状态','到账时间'],
      rows: recharges.map(row => record(row, [date(row.createdAt), aId(rechargeOrderPath(row.id), row.id), formatMoney(row.amount), e(rechargeChannel(row.channel)), statusBadge(row.status), date(row.paidAt)])),
      emptyMarkup: empty('暂无充值记录')
    });
    else {
      const balanceTab = tab === 'balance';
      const amountCell = row => `<strong class="${row.amount < 0 ? 'negative' : 'positive'}">${row.amount < 0 ? '-' : '+'}${formatMoney(Math.abs(row.amount))}</strong>`;
      attachTable(root, {
        columns: balanceTab ? ['变动时间','ID','类型','说明','金额','余额'] : ['交易时间','交易 ID','订单 ID','类型','支付方式','交易流水号','金额'],
        choices: balanceTab ? [] : [['all','全部'],['新订单','新订单'],['续费订单','续费订单'],['升降级订单','升降级订单'],['充值','充值订单']],
        defaultChoice: 'all',
        rows: data.transactions.map(row => record(row, balanceTab
          ? [date(row.createdAt),`#${row.id}`,e(row.type),e(row.note),amountCell(row),formatMoney(row.balance)]
          : [date(row.createdAt),`#${row.id}`,row.orderId ? aId(rechargeOrderPath(row.orderId), row.orderId) : '—',e(row.type),e(row.payment ?? '钱包'),e(row.tradeNo ?? `TX-${row.id}`),amountCell(row)],
        { choice: ['在线充值','人工充值'].includes(row.type) ? '充值' : row.type })),
        emptyMarkup: empty(balanceTab ? '暂无余额变动' : '暂无账单')
      });
    }
    document.querySelector('[data-wallet-withdraw]')?.addEventListener('click', withdrawModal);
    document.querySelector('[data-wallet-topup]')?.addEventListener('click', () => {
      if (!options.enabled) { flash('在线充值暂未开放，请联系平台运营办理人工充值。'); return; }
      const bcfg = options.presetAmounts ? options : (brand().billingConfig || null);
      const merged = bcfg ? { ...bcfg, ...options, channels: (bcfg.channels?.length ? bcfg.channels : options.channels), presetAmounts: bcfg.presetAmounts || options.presetAmounts, amountDiscounts: bcfg.amountDiscounts || options.amountDiscounts, minAmount: Math.max(options.minAmount, bcfg.minAmount || 0), maxAmount: Math.min(options.maxAmount, bcfg.maxAmount || options.maxAmount) } : options;
      rechargeModal(merged);
    });
  });
}
async function logbookPage() {
  const rows = await api('/logbook');
  return list({ title: '日志', columns: ['创建时间','ID','描述','IP 地址'], rows: rows.map(row => record(row, [date(row.createdAt), `#${row.id}`, e(row.description), e(row.ip || '本地会话')])), placeholder: '输入关键字', emptyMarkup: empty('暂无日志') });
}
const ipChangeStates = { pending:'待处理', approved:'已更换', rejected:'已拒绝', cancelled:'已取消' };
const ipChangeBadge = row => statusBadge(row.status, ipChangeStates[row.status] ?? row.status);
async function ipChangesPage() {
  const [changes, instances] = await Promise.all([api('/ip-changes'), api('/instances?kind=cloud')]);
  const rows = changes.map(row => record(row, [date(row.createdAt), e(row.requestNumber || `IP${String(row.id).padStart(6,'0')}`), e(row.instanceName || `#${row.instanceId}`), row.orderAccessible ? aId(`/orders/order?id=${row.orderId}`, row.orderId) : '—', ipChangeBadge(row), e(row.refundProgress || '—'), formatMoney(row.amount || 0)], { status: row.status, search: `${row.requestNumber} ${row.instanceName} ${row.orderId} ${row.status}` }));
  return list({
    title: '我的更换记录', tableClass: 'ip-changes-table', pageSize: 15,
    action: btn('申请更换 IP', instances.length ? 'primary' : 'secondary', 'data-new-ip-change', 'plus'),
    columns: ['申请时间','申请编号','云服务器','付款订单','申请状态','退款进度','金额'], rows,
    filters: [filters('status','申请状态',Object.entries(ipChangeStates), '')],
    emptyMarkup: empty('暂无数据'),
    afterMount: () => document.querySelector('[data-new-ip-change]')?.addEventListener('click', () => {
      if (!instances.length) { flash('暂无可申请实例，请先订购云服务器', true); return; }
      modal('申请更换 IP', field('云服务器', select('instanceId', instances.map(item => [item.id, `${item.name} #${item.id}${item.ip ? ` · ${item.ip}` : ''}`]), instances[0].id)) + field('请求编号', input('requestId', { value: requestId(), minlength: 12, required: true })), '提交申请', async values => {
        await api('/ip-changes', 'POST', { instanceId: Number(values.instanceId), requestId: values.requestId });
        dialog.close(); flash('IP 更换申请已提交'); await render();
      });
    })
  });
}
async function noticesPage() {
  const notices = await api('/notices');
  const active = new URLSearchParams(location.search).get('category') || 'security';
  const rows = notices.filter(row => row.category === active);
  return view('公告', `${pageHead('公告')}${tabs([['security','安全公告','/notices?category=security'],['service','服务公告','/notices?category=service']], active)}<div class="notice-feed">${rows.length ? rows.map(row => feedLink(`/notices/notice?id=${row.id}`, row.title, date(row.createdAt))).join('') : empty('暂无公告')}</div>`);
}
async function transferPage() {
  const [data,instances] = await Promise.all([api('/transfers'),api('/instances')]);
  const active = new URLSearchParams(location.search).get('tab') || 'available';
  const available = active === 'available';
  const incoming = row => row.recipientId === session.user.id && row.status === 'pending';
  const rows = available ? instances.map(row => record(row, [`#${row.id}`,e(row.name),e(row.ip || '待分配'),formatMoney(row.monthlyPrice),date(row.expiresAt),'—',btn('转移','text-btn',`data-start-transfer="${row.id}" data-transfer-name="${e(row.name)}"`)])) : data.transfers.filter(row=>active !== 'incoming' || incoming(row)).map(row=>record(row,[`#${row.instanceId}`,e(row.name),statusBadge(row.status),date(row.createdAt),incoming(row) ? btn('接收','text-btn',`data-transfer-id="${row.id}" data-decision="accept"`) + btn('拒绝','text-btn',`data-transfer-id="${row.id}" data-decision="reject"`) : row.status === 'pending' ? btn('取消','text-btn',`data-transfer-id="${row.id}" data-decision="cancel"`) : '—']));
  const codeBanner = `<div class="transfer-code-bar"><div class="transfer-code-left">${icon('info')}<span class="muted">您的转移码</span><code class="transfer-code-pill">${e(data.code)}</code></div><div class="transfer-code-actions">${btn('复制转移码', 'secondary', 'data-copy-code', 'copy')}</div></div>`;
  return view('实例转移', `${pageHead('实例转移')}${tabs([['available','可转移实例','/transfer'],['incoming','待接收实例','/transfer?tab=incoming'],['history','转移记录','/transfer?tab=history']], active)}${codeBanner}<div id="transfer-list"></div>`, () => {
    attachTable(document.querySelector('#transfer-list'), { columns: available ? ['ID','实例名称','IP地址','续费价格','到期时间','转移手续费','操作'] : ['ID','实例名称','状态','提交时间','操作'], rows, emptyMarkup:empty(available?'暂无可转移实例':'暂无转移记录') });
    document.querySelector('[data-copy-code]').addEventListener('click', async () => {await copyTextSafe(data.code, '转移码已复制');});
  });
}
function usernameField(value, optional = false) {
  return field(optional ? '用户名（选填）' : '用户名', input('username', {
    value, minlength: 3, maxlength: 32,
    placeholder: optional ? '3–32 位字母、数字或 . _ -' : '3–32 个字母、数字、点、下划线或连字符',
    autocomplete: 'username',
  }));
}
async function loadTurnstileScript() {
  if (window.turnstile) return true;
  return new Promise((resolve) => {
    const existing = document.querySelector('script[data-cf-turnstile]');
    if (existing) { existing.addEventListener('load', () => resolve(true), { once: true }); existing.addEventListener('error', () => resolve(false), { once: true }); return; }
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.defer = true;
    s.dataset.cfTurnstile = '1';
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

async function oauthCallbackPage(provider, params) {
  const errDesc = params.get('error_description') || params.get('error');
  if (errDesc) {
    return view('登录失败', `<div class="auth-card"><h1>第三方登录取消或失败</h1><p class="muted" style="margin:12px 0">${e(errDesc)}</p>${link('/login', '返回登录', 'primary')}</div>`, null, 'auth');
  }
  const payload = Object.fromEntries(params.entries());
  try {
    const result = await api(`/oauth/${encodeURIComponent(provider)}/callback`, 'POST', payload);
    if (result.requiresTotp) {
      loginStep = { totp: result };
      history.replaceState({}, '', '/login');
      return authPage(false);
    }
    session = { ...result, branding: result.branding || session.branding, authOptions: result.authOptions || session.authOptions };
    const destination = sessionStorage.getItem('idc-return');
    sessionStorage.removeItem('idc-return');
    const target = destination?.startsWith('/') && !destination.startsWith('//') ? destination : (isAdmin(session.user) ? '/admin' : '/');
    history.replaceState({}, '', target);
    setTimeout(() => render(), 0);
    return view('登录成功', '<div class="auth-card"><p class="muted">正在跳转控制台…</p></div>', null, 'auth');
  } catch (err) {
    return view('登录失败', `<div class="auth-card"><h1>OAuth 登录失败</h1><p class="form-error" style="margin:12px 0">${e(err.message)}</p>${link('/login', '返回登录', 'primary')}</div>`, null, 'auth');
  }
}

function readInjectedAuthOptions() {
  try {
    const raw = document.querySelector('meta[name="idc-auth-options"]')?.getAttribute?.('content');
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function authPage(register = false) {
  const authOpts = session.authOptions || readInjectedAuthOptions() || {
    passwordLoginEnabled: true, registrationEnabled: true, passwordRegistrationEnabled: true,
    turnstileEnabled: false, turnstileSiteKey: '', oauthProviders: [],
  };
  const { challenge, totp, account: previousAccount, message } = register ? {} : loginStep;
  const step = challenge || totp;
  const title = register ? '创建账户' : totp ? '两步验证' : challenge ? '验证登录' : '欢迎回来';
  const account = field(register ? '邮箱' : '用户名或邮箱', input(register ? 'email' : 'account', {
    type: register ? 'email' : 'text', required: true, maxlength: 254, value: previousAccount,
    placeholder: register ? '请输入邮箱' : '请输入用户名或邮箱', autocomplete: register ? 'email' : 'username'
  }));
  const pass = field('密码', input('password', {
    type: 'password', required: true, minlength: register ? 12 : undefined, maxlength: 128,
    placeholder: register ? '至少 12 个字符' : '请输入密码', autocomplete: register ? 'new-password' : 'current-password'
  }));
  const codeField = challenge ? `<p class="muted">验证码已发送至 ${e(challenge.maskedEmail)}，10 分钟内有效。</p>${field('六位验证码', input('code', {
    inputmode: 'numeric', pattern: '[0-9]{6}', minlength: 6, maxlength: 6, autocomplete: 'one-time-code', required: true
  }))}` : '';
  const totpField = totp ? `<p class="muted">请输入身份验证器中的 6 位动态验证码，5 分钟内有效。</p>${field('动态验证码', input('code', {
    inputmode: 'numeric', pattern: '[0-9]{6}', minlength: 6, maxlength: 6, autocomplete: 'one-time-code', required: true
  }))}` : '';
  const regDisabled = register && (!authOpts.registrationEnabled || !authOpts.passwordRegistrationEnabled);
  const credentials = (register ? field('姓名', input('name', {
    required: true, maxlength: 60, placeholder: '输入您的姓名', autocomplete: 'name',
  })) + usernameField(undefined, true) : '') + account + pass;
  const turnstileBox = !step && !regDisabled && authOpts.turnstileEnabled && authOpts.turnstileSiteKey
    ? `<div id="turnstile-widget" class="turnstile-box"></div>` : '';
  const oauthList = authOpts.oauthProviders || [];
  const oauthSection = !step && oauthList.length
    ? `<div class="oauth-login-divider"><span>或使用第三方账号继续</span></div>
       <div class="oauth-login-buttons">${oauthList.map(p => btn(p.name, 'secondary', `data-oauth-login="${e(p.id)}"`)).join('')}</div>`
    : '';
  const canSubmit = !regDisabled;
  const switchLink = !step && !register && authOpts.registrationEnabled && authOpts.passwordRegistrationEnabled
    ? link('/register', '没有账户？立即注册') : '';

  const authFormHtml = `<form id="auth-form" class="auth-card" method="post">
    <div class="auth-title"><h1>${title}</h1>${switchLink}</div>
    ${regDisabled ? alertBox('当前平台暂未开放密码注册，请返回登录或联系管理员。') : (step ? (totp ? totpField : codeField) : credentials)}
    ${turnstileBox}
    ${step ? `<div class="form-actions"><button class="btn primary" type="submit">确认登录</button>${btn('返回账号登录', 'secondary', 'data-login-back')}</div>` : (canSubmit ? `<button class="btn primary" type="submit">${register ? title : '登录'}</button>` : '')}
    <p class="form-error auth-form-error" role="alert">${e(message)}</p>
    ${oauthSection}
    ${register ? `<p class="auth-switch">已有账户？${link('/login', '登录')}</p>` : ''}
  </form>`;
  const authBody = `<div class="z-auth-split${register ? ' z-auth-split--register' : ''}">
    <div class="z-auth-shell">
      <div class="z-auth-visual">
        <div><span class="badge" style="background:rgba(255,255,255,.16);color:#fff">${e(brandName())}</span><h2 style="margin-top:20px">云基础设施控制台</h2>
          ${register ? '' : '<p>高性能云服务器、弹性网络、自动快照与云端容灾备份，一站式全链路交付。</p>'}
        </div>
        ${register ? '' : '<div class="z-kv-list"><div class="z-kv"><span style="color:#bfdbfe">高可用基础设施</span><strong>99.95% SLA</strong></div><div class="z-kv"><span style="color:#bfdbfe">交付模式</span><strong>PVE 原生直连</strong></div></div>'}
      </div>
      <div class="z-auth-form-pane">${authFormHtml}</div>
    </div>
  </div>`;
  return view(register ? '注册' : '登录', authBody, async () => {
    let turnstileToken = '';
    if (turnstileBox) {
      const ok = await loadTurnstileScript();
      const widget = document.querySelector('#turnstile-widget');
      if (ok && window.turnstile && widget) {
        window.turnstile.render(widget, {
          sitekey: authOpts.turnstileSiteKey,
          theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
          ...(register && widget.clientWidth < 300 ? { size: 'compact' } : {}),
          callback: (token) => { turnstileToken = token; },
          'expired-callback': () => { turnstileToken = ''; },
        });
      }
    }
    (document.querySelectorAll ? document.querySelectorAll('[data-oauth-login]') : []).forEach(button => button.addEventListener('click', async () => {
      const provider = button.dataset.oauthLogin;
      button.disabled = true;
      try {
        const res = await api(`/oauth/${encodeURIComponent(provider)}/start`);
        if (res.widgetMode && res.botUsername) {
          modal('Telegram 授权登录', '<p class="muted">请点击下方 Telegram 按钮完成授权：</p><div id="tg-login-container" style="margin-top:12px"></div>', '关闭', async () => dialog.close(), { draft: false });
          const sc = document.createElement('script');
          sc.src = 'https://telegram.org/js/telegram-widget.js?22';
          sc.async = true;
          sc.setAttribute('data-telegram-login', res.botUsername);
          sc.setAttribute('data-size', 'large');
          sc.setAttribute('data-auth-url', res.callbackUrl);
          sc.setAttribute('data-request-access', 'write');
          document.querySelector('#tg-login-container')?.appendChild(sc);
          button.disabled = false;
          return;
        }
        if (res.url) location.href = res.url;
      } catch (err) {
        flash(err.message, true);
        button.disabled = false;
      }
    }));
    if (step) {
      document.querySelector('#auth-form [name="code"]')?.focus();
      document.querySelector('[data-login-back]')?.addEventListener('click', async () => {
        if (document.querySelector('#auth-form [type="submit"]')?.disabled) return;
        loginStep = { account: previousAccount };
        await render();
      });
    } else if (previousAccount) document.querySelector('#auth-form [name="password"]')?.focus();
    setupForm('#auth-form', async (values, form) => {
      form.querySelector('.form-error').textContent = '';
      const version = routeVersion;
      let result;
      if (step) {
        try {
          result = await api(totp ? '/login/totp/confirm' : '/login/verification/confirm', 'POST', { challengeId: step.challengeId, code: values.code.trim() });
        } catch (error) {
          if (!['LOGIN_EMAIL_CODE_EXPIRED', 'TOTP_CHALLENGE_EXPIRED', 'TOTP_INVALID'].includes(error.code)) throw error;
          if (version !== routeVersion) return;
          loginStep = { account: previousAccount, message: error.message };
          return render();
        }
      } else {
        if (register && !values.username?.trim()) delete values.username;
        if (turnstileBox) values.turnstileToken = turnstileToken;
        result = await api(register ? '/register' : '/login', 'POST', values);
        if (result.requiresEmailVerification) {
          if (version !== routeVersion) return;
          loginStep = { challenge: result, account: values.account };
          return render();
        }
        if (result.requiresTotp) {
          if (version !== routeVersion) return;
          loginStep = { totp: result, account: values.account };
          return render();
        }
        if (result.requiresLogin) {
          if (version !== routeVersion) return;
          loginStep = { account: values.email };
          await navigate('/login');
          flash('账户已创建，请登录并完成邮箱验证');
          return;
        }
      }
      loginStep = {};
      session = { ...result, branding: result.branding || session.branding };
      const destination = sessionStorage.getItem('idc-return');
      sessionStorage.removeItem('idc-return');
      if (session.user.mustChangePassword) return render();
      await navigate(destination?.startsWith('/') && !destination.startsWith('//') ? destination : '/');
    });
  }, 'auth');
}
function changePasswordPage() {
  const newPassword = { type: 'password', required: true, minlength: 12, maxlength: 128, autocomplete: 'new-password' };
  return view('修改初始密码', `<form id="change-password-form" class="auth-card" method="post">
    <div class="auth-title"><h1>修改初始密码</h1></div>
    <p class="muted">首次登录必须设置新密码，完成后才能进入控制台。</p>
    ${field('当前密码', input('currentPassword', { type: 'password', required: true, maxlength: 128, autocomplete: 'current-password' }))}
    ${field('新密码', input('password', { ...newPassword, placeholder: '输入 12–128 个字符' }))}
    ${field('确认新密码', input('confirm', newPassword))}
    <div class="form-actions">${btn('退出登录', 'secondary', 'data-logout')}<button class="btn primary" type="submit">保存新密码</button></div>
    <p class="form-error auth-form-error" role="alert"></p>
  </form>`, () => setupForm('#change-password-form', async (values, form) => {
    form.querySelector('.form-error').textContent = '';
    if (values.password !== values.confirm) throw new Error('两次输入的新密码不一致');
    try {
      const nextSess = await api('/account/password', 'POST', { currentPassword: values.currentPassword, password: values.password }); session = { ...nextSess, branding: nextSess.branding || session.branding, authOptions: nextSess.authOptions || session.authOptions };
    } catch (error) {
      if (error.status !== 401) throw error;
      session = { user: null, csrf: null, branding: session.branding, authOptions: session.authOptions };
      return render();
    }
    history.replaceState({}, '', '/admin');
    await render();
  }), 'auth');
}
async function accountPage() {
  const user = await api('/account');
  const active = new URLSearchParams(location.search).get('tab') || 'profile';
  if (active === 'email') return accountEmailPage(user);
  if (active === 'realname') return accountRealnamePage(user);
  if (active === 'totp') return accountTotpPage(user);
  const isPass = active === 'password';
  const title = isPass ? '密码' : '资料';
  const roleLabel = ['admin','super_admin'].includes(user.role) ? '管理员' : '普通账户';
  const countries = [...new Set([user.country, '中国香港', '中国大陆', '中国台湾', '日本', '新加坡', '美国', '德国', '英国', '澳大利亚', '加拿大', '其他'].filter(Boolean))];
  const socialEnabled = user.features?.telegramLinking === true;
  const socialSection = socialEnabled || user.telegram
    ? `<div class="section-label social-label">社交账户（可选）</div><div class="social-account"><div><strong>Telegram</strong><small>${user.telegram ? `已关联 ${e(user.telegram)}` : '未关联'}</small></div>${socialEnabled || user.telegram ? btn(user.telegram ? '取消关联' : '关联', 'secondary', 'data-telegram') : ''}</div><p class="muted">${socialEnabled ? '可按需绑定 Telegram 用户名，用于联系与工单沟通备注。' : '当前平台已关闭新增社交账户关联，仅保留已有绑定供取消。'}</p>`
    : '';
  const profileControls = field('姓名', input('name', { value: user.name, required: true })) +
    (!user.email && user.username === 'admin' ? info([['用户名', e(user.username)]]) : usernameField(user.username)) +
    field('组织机构名称', input('organization', { value: user.organization })) +
    field('国家/地区', select('country', countries, user.country, '选择国家/地区')) +
    field('地址', input('address', { value: user.address })) +
    socialSection;
  const controls = isPass ? field('当前密码', input('currentPassword', { type: 'password', required: true })) + field('新密码', input('password', { type: 'password', required: true, minlength: 12 })) + field('确认新密码', input('confirm', { type: 'password', required: true, minlength: 12 })) + '' : profileControls;
  return view('账户管理', `<div class="z-account-container">${tabs(accountTabs, active)}<form class="form-card" id="account-form" method="post"><div class="section-heading"><div class="section-label">${title}</div><span class="account-role">${roleLabel}</span></div>${controls}<div class="form-actions">${link('/', '取消', 'secondary')}<button class="btn primary" type="submit">保存变更</button></div><p class="form-error" role="alert"></p></form></div>`, () => {
    setupForm('#account-form', async values => {
      if (isPass) {
        if (values.confirm !== values.password) throw new Error('两次输入的密码不一致');
        session = await api('/account/password', 'POST', { currentPassword: values.currentPassword, password: values.password });
      } else {
        if (!values.username?.trim() && !user.username) delete values.username;
        session.user = await api('/account', 'PATCH', values);
      }
      flash('已保存'); await render();
    });
    document.querySelector('[data-telegram]')?.addEventListener('click', () => {
      if (user.telegram) {
        modal('取消 Telegram 关联', '<p>取消后需要重新关联才能使用快捷登录。</p>', '取消关联', async () => {
          session.user = await api('/account', 'PATCH', { telegram: '' });
          dialog.close(); flash('Telegram 已取消关联'); await render();
        });
      } else {
        modal('关联 Telegram', field('Telegram 用户名', input('telegram', { placeholder: '@username', required: true, maxlength: 64 })), '保存', async values => {
          session.user = await api('/account', 'PATCH', { telegram: values.telegram });
          dialog.close(); flash('Telegram 已关联'); await render();
        });
      }
    });
  });
}
const emailPasswordField = () => field('当前密码', input('currentPassword', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }));
async function accountRealnamePage(user) {
  const record = await api('/account/realname');
  const status = record.status === 'approved' ? statusBadge('active', '已通过') : record.status === 'pending' ? statusBadge('pending', '审核中') : record.status === 'rejected' ? statusBadge('failed', '未通过') : statusBadge('', '未提交');
  const detailsRows = record.status === 'none' ? [] : [
    ['认证类型', e({id_card:'身份证',passport:'护照',business:'企业'}[record.type] || record.type)],
    ['姓名', e(record.maskedName)],
    ['证件号', e(record.maskedIdNumber)],
    ['提交时间', date(record.submittedAt)],
    ['审核时间', date(record.reviewedAt)],
    ...(record.rejectReason ? [['拒绝原因', e(record.rejectReason)]] : [])
  ];
  const external = record.identity?.enabled ? btn('使用渠道认证','secondary','data-realname-external') + (record.status === 'pending' ? btn('查询渠道结果','secondary','data-realname-query') : '') : '';
  const form = record.status === 'approved' ? '' : `<form id="realname-form" class="form-card">${field('认证类型', select('type', [['id_card','身份证'],['passport','护照'],['business','企业资质']], record.type || 'id_card'))}${field('姓名 / 企业名称', input('name', { required: true, maxlength: 80 }))}${field('证件号码 / 统一社会信用代码', input('idNumber', { required: true, maxlength: 64 }))}<div class="form-actions">${external}<button class="btn primary" type="submit">提交审核</button></div><p class="form-error" role="alert"></p></form>`;
  return view('账户管理', `<div class="z-account-container">${tabs(accountTabs, 'realname')}<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>实名认证</h2></div>${zPanel([['认证状态', status], ...detailsRows])}${form}</section></div></div>`, () => {
    setupForm('#realname-form', async values => { await api('/account/realname', 'POST', values); flash('实名资料已提交'); await render(); });
    document.querySelector('[data-realname-external]')?.addEventListener('click', () => modal('渠道实名认证', field('姓名', input('name',{required:true})) + field('身份证号', input('idNumber',{required:true,maxlength:18})), '发起认证', async values => { const task = await api('/account/realname/verify','POST',{...values,returnUrl:location.href}); dialog.close(); if (task.verifyUrl) window.open(task.verifyUrl,'_blank','noopener'); flash('认证任务已创建'); await render(); }));
    document.querySelector('[data-realname-query]')?.addEventListener('click', async () => { const result = await api('/account/realname/verify/query','POST',{}); flash(result.message || `认证状态：${result.status}`); await render(); });
  });
}
async function accountTotpPage(user) {
  const enabled = user.totpEnabled === true;
  const action = enabled ? btn('关闭两步验证', 'secondary danger', 'data-totp-disable') : btn('设置两步验证', 'primary', 'data-totp-setup');
  return view('账户管理', `<div class="z-account-container">${tabs(accountTabs, 'totp')}<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>两步验证</h2></div>${zPanel([['当前状态', statusBadge(enabled ? 'active' : 'pending', enabled ? '已启用' : '未启用')], ['适用账户', '超级管理员登录时必须验证'], ['操作', `<div class="action-row" style="margin-top:0">${action}</div>`]])}</section></div></div>`, () => {
    document.querySelector('[data-totp-setup]')?.addEventListener('click', async () => {
      const setup = await api('/account/totp/setup', 'POST', {});
      modal('设置两步验证', info([['密钥', `<code>${e(setup.secret)}</code>`],['配置地址', `<code class="break-all">${e(setup.otpauth)}</code>`]]) + alertBox('请将密钥或配置地址添加到身份验证器，然后输入当前 6 位验证码。') + field('验证码', input('code', { inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: 6, required: true })), '启用', async values => {
        await api('/account/totp/enable', 'POST', { code: values.code }); dialog.close(); flash('两步验证已启用'); await render();
      });
    });
    document.querySelector('[data-totp-disable]')?.addEventListener('click', () => modal('关闭两步验证', alertBox('关闭后登录将不再要求动态验证码。') + field('当前验证码', input('code', { inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: 6, required: true })), '确认关闭', async values => {
      await api('/account/totp/disable', 'POST', { code: values.code }); dialog.close(); flash('两步验证已关闭'); await render();
    }));
  });
}
async function accountEmailPage(user) {
  const smtp = await api('/account/email');
  const state = user.emailVerifiedAt ? statusBadge('active', '已验证') : statusBadge(user.email ? 'pending' : '', user.email ? '待验证' : '未绑定');
  const verificationRequired = smtp.enabled || smtp.loginEmailVerification;
  const manage = verificationRequired && !smtp.configured ? btn('邮件服务未就绪', 'secondary', 'disabled aria-disabled="true"') : btn(user.email ? (verificationRequired ? '验证或更换邮箱' : '更换邮箱') : '绑定邮箱', 'secondary', 'data-manage-email');
  const canUnbind = user.email && user.username && !smtp.loginEmailVerification;
  const actions = `<div class="form-actions">${manage}${canUnbind ? btn('解绑邮箱', 'text-btn danger', 'data-unbind-email') : ''}</div>`;
  const notice = smtp.configured ? '' : alertBox(verificationRequired ? '邮件服务尚未配置，暂时无法发送验证码和业务通知。' : '邮件服务未启用。保存的邮箱可用于登录，业务通知需在启用后完成验证。');
  const unbindHint = smtp.loginEmailVerification ? '<p class="muted">全站已开启登录邮箱验证，可验证或更换邮箱。</p>' : !user.username && user.email ? `<p class="muted">解绑前请先在${link('/account', '账户资料', 'text-btn')}设置用于登录的用户名。</p>` : '';
  return view('账户管理', `<div class="z-account-container">${tabs(accountTabs, 'email')}<form class="form-card narrow" id="email-preferences" method="post"><div class="section-heading"><div class="section-label">邮箱</div>${state}</div>${info([['邮箱地址', e(user.email || '—')]])}${notice}${actions}${unbindHint}<div class="section-label social-label">邮件通知</div><label class="check switch-check"><input type="checkbox" name="emailNotifications" ${user.emailNotifications !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>接收业务通知</span></label><div class="form-actions"><button class="btn primary" type="submit">保存通知偏好</button></div><p class="form-error" role="alert"></p></form></div>`, () => {
    setupForm('#email-preferences', async (_values, form) => {
      session.user = await api('/account', 'PATCH', { emailNotifications: form.elements.emailNotifications.checked });
      flash('通知偏好已保存'); await render();
    });
    document.querySelector('[data-manage-email]')?.addEventListener('click', () => accountEmailModal(user, { ...smtp, enabled: verificationRequired }));
    document.querySelector('[data-unbind-email]')?.addEventListener('click', () => modal('解绑邮箱', alertBox('解绑后请使用用户名登录，邮件通知将暂停。') + emailPasswordField(), '确认解绑', async values => {
      session.user = await api('/account', 'PATCH', { email: '', currentPassword: values.currentPassword });
      dialog.close(); flash('邮箱已解绑'); await render();
    }));
  });
}
function accountEmailModal(user, smtp) {
  const addressField = field('邮箱地址', input('email', { type: 'email', value: user.email || '', placeholder: 'name@example.com', required: true, maxlength: 254, autocomplete: 'email' }));
  modal(user.email ? '验证或更换邮箱' : '绑定邮箱', addressField + (smtp.enabled ? emailPasswordField() : ''), smtp.enabled ? '发送验证码' : '保存邮箱', async values => {
    if (!smtp.enabled) {
      session.user = await api('/account', 'PATCH', { email: values.email });
      dialog.close(); flash('邮箱已保存'); await render();
      return;
    }
    const email = values.email.trim().toLowerCase();
    const { resendAfter } = await api('/account/email/verification/request', 'POST', { email, currentPassword: values.currentPassword });
    modal('确认邮箱验证码', info([['邮箱地址', e(email)]]) + `<p class="muted">请在 10 分钟内输入验证码。${resendAfter} 秒后可重新获取。</p>` + field('六位验证码', input('code', { minlength: 6, maxlength: 6, autocomplete: 'one-time-code', required: true })), '验证邮箱', async ({ code }) => {
      session.user = await api('/account/email/verification/confirm', 'POST', { email, code: code.trim() });
      dialog.close(); flash('邮箱已验证'); await render();
    });
  });
}
const productBlock = (title, body) => `<section class="product-block"><h2>${title}</h2>${body}</section>`;
async function productsIndexPage() {
  const [cloudProducts, dedicatedProducts] = await Promise.all([
    api('/products?kind=cloud').catch(() => []),
    api('/products?kind=dedicated').catch(() => []),
  ]);
  const all = [...cloudProducts, ...dedicatedProducts];
  const regions = [...new Set(all.map(p => p.region).filter(Boolean))];
  const lowestOf = list => list.length ? Math.min(...list.map(p => Number(p.monthlyPrice || 0))) : 0;
  const cloudMin = lowestOf(cloudProducts);
  const dedMin = lowestOf(dedicatedProducts);
  const hotProducts = all.slice(0, 6);
  const cardsHtml = [
    '<div class="products-hero tile">',
      '<div class="products-hero-copy">',
        `<span class="badge">${e(brandName())}</span>`,
        '<h1>产品与服务</h1>',
        '<p class="muted">按区域与线路灵活选购高性能云服务器与独享物理服务器，支持即时交付与全栈自助运维。</p>',
      '</div>',
      '<div class="products-hero-stats">',
        `<div class="products-stat"><span>云服务器</span><strong>${cloudProducts.length} 款</strong></div>`,
        `<div class="products-stat"><span>物理服务器</span><strong>${dedicatedProducts.length} 款</strong></div>`,
        `<div class="products-stat"><span>可用区域</span><strong>${regions.length || 1} 个</strong></div>`,
      '</div>',
    '</div>',
    '<div class="products-category-grid">',
      '<section class="tile product-hub-card">',
        '<div class="product-hub-head">',
          `<div class="product-hub-icon">${icon('cloud')}</div>`,
          '<div><h2>云服务器</h2><small class="muted">Elastic Cloud Server</small></div>',
          cloudProducts.length ? '<span class="badge success">可订购</span>' : '<span class="badge">暂未上架</span>',
        '</div>',
        '<p class="muted">KVM 全虚拟化独立内核，秒级创建，支持弹性升降级、快照备份、自定义端口映射与在线控制台。</p>',
        '<div class="product-hub-specs">',
          `<span>${icon('pulse')} 支持弹性配置与按月计费</span>`,
          `<span>${icon('shield')} 支持安全组防火墙</span>`,
          `<span>${icon('transfer')} 支持独立公网 IP 与 NAT 端口转发</span>`,
        '</div>',
        '<div class="product-hub-foot">',
          `<div class="product-hub-price">${cloudMin > 0 ? `<strong>${formatMoney(cloudMin)}</strong><small> / 月起</small>` : '<span class="muted">按配置计费</span>'}</div>`,
          link('/products/cloud-server', '立即选购', 'primary', 'cart'),
        '</div>',
      '</section>',
      '<section class="tile product-hub-card">',
        '<div class="product-hub-head">',
          `<div class="product-hub-icon">${icon('server')}</div>`,
          '<div><h2>物理服务器</h2><small class="muted">Dedicated Bare Metal</small></div>',
          dedicatedProducts.length ? '<span class="badge success">可订购</span>' : '<span class="badge">按需咨询</span>',
        '</div>',
        '<p class="muted">独享物理机 CPU、内存与 NVMe/SSD 磁盘性能，无虚拟化性能损耗，适合高并发、大流量与核心数据库负载。</p>',
        '<div class="product-hub-specs">',
          `<span>${icon('server')} 独享硬件与高主频处理器</span>`,
          `<span>${icon('shield')} 独立网络接入</span>`,
          `<span>${icon('tickets')} 支持工单定制与专属交付</span>`,
        '</div>',
        '<div class="product-hub-foot">',
          `<div class="product-hub-price">${dedMin > 0 ? `<strong>${formatMoney(dedMin)}</strong><small> / 月起</small>` : '<span class="muted">查看可用机型</span>'}</div>`,
          link('/products/dedicated-server', '浏览机型', 'secondary', 'next'),
        '</div>',
      '</section>',
    '</div>',
    hotProducts.length ? `<section class="tile products-featured"><div class="tile-head"><strong>热门产品方案</strong>${link('/products/cloud-server', '查看全部', 'text-btn')}</div><div class="products-featured-grid">${hotProducts.map(p => {
      const href = p.kind === 'dedicated' ? `/products/dedicated-server/configure?id=${p.id}` : `/products/cloud-server?id=${p.id}`;
      const trafficText = Number(p.traffic || 0) > 0 ? `${p.traffic}GB/月` : '不限流量';
      return `<a class="featured-plan" href="${e(href)}"><div class="featured-plan-top"><strong>${e(p.name)}</strong><span class="badge">${e(p.region)}</span></div><small class="muted">${e(p.family)} · ${p.cpu} vCPU / ${p.memory}GB / ${p.disk}GB</small><div class="featured-plan-meta"><span>${p.bandwidth}Mbps · ${e(trafficText)}</span><b>${formatMoney(p.monthlyPrice)}<small>/月</small></b></div></a>`;
    }).join('')}</div></section>` : '',
  ].join('');
  return view('产品与服务', `<div class="product-container products-hub">${cardsHtml}</div>`, null, 'product');
}
async function dedicatedCatalog() {
  const products = await api('/products?kind=dedicated');
  const regions = [...new Set(products.map(product => product.region))];
  const families = [...new Set(products.map(product => product.family))];
  const vendors = [...new Set(products.map(product => product.cpuVendor).filter(Boolean))];
  return view('物理服务器', `<div class="product-container">${pageHead('物理服务器')}<div class="dedicated-grid"><aside class="form-card dedicated-filters"><h2>筛选 <button class="btn text-btn" type="button" data-dedicated-clear>清除</button></h2><form id="dedicated-filters">
    <details open><summary>价格</summary><div class="price-range">${field('最低月价',input('min',{type:'number',min:0,step:'0.01',placeholder:'￥'}))}${field('最高月价',input('max',{type:'number',min:0,step:'0.01',placeholder:'￥'}))}</div></details>
    <details open><summary>地区</summary>${select('region',regions,'','全部地区')}</details>
    <details open><summary>运营商 / 线路</summary>${select('family',families,'','全部线路')}</details>
    <details><summary>CPU 厂商</summary>${select('cpuVendor',vendors,'','全部厂商')}</details>
    <details><summary>加速频率</summary>${input('frequency',{placeholder:'例如 4.30'})}</details>
    ${[['cpu','CPU 核心','核'],['memory','内存','GB'],['disk','硬盘','GB'],['ssd','SSD 容量','GB'],['hdd','HDD 容量','GB']].map(([key,label,unit]) => `<details><summary>${label}</summary>${field(`最小 ${label}（${unit}）`,input(key,{type:'number',min:0}))}</details>`).join('')}
    <button class="btn secondary" type="reset">清除筛选</button></form></aside><section class="dedicated-results"><h2 aria-live="polite"></h2><div class="dedicated-items"></div></section><aside class="form-card dedicated-summary"><h2>当前选择</h2><div data-dedicated-summary></div></aside></div></div>`, () => {
    const form = document.querySelector('#dedicated-filters');
    const results = document.querySelector('.dedicated-results');
    const summary = document.querySelector('[data-dedicated-summary]');
    let selected = products.find(product => product.stock > 0) || products[0] || null;
    function renderSummary() {
      if (!selected) { summary.innerHTML = empty('未选择机型', '', '', 'server'); return; }
      summary.innerHTML = `<div class="dedicated-selected"><strong>${e(selected.name)}</strong><small>${e(selected.region)} · ${e(selected.family)}</small></div><dl class="info-grid"><dt>CPU</dt><dd>${e(selected.cpuVendor || '未指定')} · ${selected.cpu} 核</dd><dt>加速频率</dt><dd>${e(selected.cpuFrequency || '—')}</dd><dt>内存</dt><dd>${selected.memory} GB</dd><dt>SSD</dt><dd>${selected.ssd ? `${selected.ssd} GB` : '—'}</dd><dt>HDD</dt><dd>${selected.hdd ? `${selected.hdd} GB` : '—'}</dd><dt>流量</dt><dd>${selected.traffic} GB</dd><dt>带宽</dt><dd>${selected.bandwidth} Mbps</dd><dt>交付</dt><dd>${e(selected.deliveryTime || '—')}</dd><dt>价格</dt><dd>${formatMoney(selected.monthlyPrice)} / 月</dd></dl>${selected.stock ? link(`/products/dedicated-server/configure?id=${selected.id}`, '立即订购', 'primary', 'cart') : statusBadge('pending','库存不足')}`;
    }
    function renderResults(matches) {
      results.querySelector('h2').textContent = `${matches.length} 款机型`;
      results.querySelector('.dedicated-items').innerHTML = matches.length ? matches.map(product => `<button class="dedicated-card ${selected?.id === product.id ? 'selected' : ''}" type="button" data-dedicated-product="${product.id}" ${product.stock ? '' : 'disabled'}><div class="dedicated-card-head"><strong>${e(product.name)}</strong>${product.stock ? statusBadge('active','可订购') : statusBadge('pending','库存不足')}</div><p class="muted">${e(product.description || '按需选择线路与配置。')}</p><div class="dedicated-card-specs"><span>${e(product.cpuVendor || 'CPU')} ${product.cpu} 核</span>${product.cpuFrequency ? `<span>${e(product.cpuFrequency)}</span>` : ''}<span>内存 ${product.memory} GB</span>${product.ssd ? `<span>SSD ${product.ssd} GB</span>` : ''}${product.hdd ? `<span>HDD ${product.hdd} GB</span>` : ''}<span>流量 ${product.traffic} GB</span></div><div class="dedicated-card-foot"><strong>${formatMoney(product.monthlyPrice)} / 月</strong><small>${e(product.deliveryTime || `${product.region} · ${product.family}`)}</small></div></button>`).join('') : empty('暂无可订购产品','','','server');
    }
    function update() {
      const { min,max,region,family,cpuVendor,frequency,cpu,memory,disk,ssd,hdd } = Object.fromEntries(new FormData(form));
      const matches = products.filter(product => product.monthlyPrice >= Math.round(Number(min) * 100) &&
        (!max || product.monthlyPrice <= Math.round(Number(max) * 100)) && (!region || product.region === region) &&
        (!family || product.family === family) && (!cpuVendor || product.cpuVendor === cpuVendor) &&
        (!frequency || String(product.cpuFrequency || '').includes(frequency)) && product.cpu >= Number(cpu) && product.memory >= Number(memory) &&
        product.disk >= Number(disk) && (product.ssd || 0) >= Number(ssd) && (product.hdd || 0) >= Number(hdd));
      if (!matches.some(product => product.id === selected?.id)) selected = matches.find(product => product.stock > 0) || matches[0] || null;
      renderResults(matches); renderSummary();
    }
    form.addEventListener('input', update);
    form.addEventListener('reset', () => queueMicrotask(update));
    form.addEventListener('submit', event => event.preventDefault());
    document.querySelector('[data-dedicated-clear]').addEventListener('click', () => { form.reset(); queueMicrotask(update); });
    results.addEventListener('click', event => {
      const button = event.target.closest('[data-dedicated-product]');
      if (!button || button.disabled) return;
      selected = products.find(product => product.id === Number(button.dataset.dedicatedProduct)) || null;
      update();
    });
    update();
  }, session.user ? 'console' : 'product');
}
let purchaseReturnDraft;
const cvmFlag = (() => {
  const petal = '<path fill="#fff" d="M12 8c-3-1-3.5-4 .2-5.3-1 1.4 1.6 2.4-.2 5.3Z"/>';
  const stripes = Array.from({ length:7 }, (_, i) => `<path d="M0 ${i * 2.46 + .61}h24"/>`).join('');
  const flags = new Map([
    ['HK', '<path fill="#de2910" d="M0 0h24v16H0z"/>' + Array.from({ length:5 }, (_, i) => `<g transform="rotate(${72 * i} 12 8)">${petal}</g>`).join('')],
    ['JP', '<path fill="#fff" d="M0 0h24v16H0z"/><circle cx="12" cy="8" r="4.7" fill="#bc002d"/>'],
    ['DE', '<path d="M0 0h24v16H0z"/><path fill="#df171d" d="M0 5.33h24V16H0z"/><path fill="#ffce00" d="M0 10.67h24V16H0z"/>'],
    ['US', `<path fill="#fff" d="M0 0h24v16H0z"/><g stroke="#b31942" stroke-width="1.23">${stripes}</g><path fill="#29356b" d="M0 0h9.6v8.62H0z"/><path stroke="#fff" stroke-dasharray=".7 1" d="M1 1.5h8M1 3.3h8M1 5.1h8M1 6.9h8"/>`],
    ['SG', '<path fill="#fff" d="M0 0h24v16H0z"/><path fill="#ed2939" d="M0 0h24v8H0z"/><circle cx="4.7" cy="4" r="2.75" fill="#fff"/><circle cx="5.7" cy="3.8" r="2.35" fill="#ed2939"/><path stroke="#fff" stroke-linecap="round" d="M7 2.5h.02m1.6 1.3h.02m-3.2 0h.02m2.5 2h.02m-2.1 0h.02"/>'],
  ]);
  return code => flags.has(code) ? `<svg viewBox="0 0 24 16" width="24" height="16" focusable="false">${flags.get(code)}</svg>` : icon('external');
})();
async function productPage(kind) {
  const cloud = kind === 'cloud';
  const purchaseRoute = location.pathname + location.search;
  const [catalog, securityGroups] = await Promise.all([
    api(`/products?kind=${kind}`),
    session.user ? api('/security/groups').catch(() => []) : Promise.resolve([]),
  ]);
  const sgList = Array.isArray(securityGroups) ? securityGroups : [];
  const selection = Number(new URLSearchParams(location.search).get('id'));
  const products = cloud ? catalog : catalog.filter(product => product.id === selection);
  const title = cloud ? '创建云服务器实例' : '物理服务器';
  const regions = [...new Set(products.map(p => p.region))];
  const families = [...new Set(products.map(p => p.family))];
  const restored = purchaseReturnDraft?.path === purchaseRoute ? purchaseReturnDraft : null;
  purchaseReturnDraft = undefined;
  const initialProduct = products.find(p => p.id === (restored?.productId ?? selection)) || products.find(p => p.stock > 0) || products[0];
  let region = initialProduct?.region || '', family = initialProduct?.family || '', chosen = null, image = '', months = 1, quantity = 1, hostname = '', agree = false, autoRenew = false;
  let accessPassword = '', passwordVisible = false, appliedCoupon = null, couponMessage = '', couponError = false;
  let couponOpen = cloud, couponDraft = '', dataDiskOpen = false, mobileOpen = false;
  const newPassword = () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    return Array.from(crypto.getRandomValues(new Uint8Array(20)), byte => alphabet[byte & 63]).join('');
  };
  const familyHelp = name => ({ '经典通用型':'高性价比，适合大多数业务场景', '大盘存储型':'大容量存储，适合数据密集业务', '高频性能型':'高频处理器，单核性能强劲', General:'高性价比，适合大多数业务场景', Storage:'大容量存储，适合数据密集业务', Performance:'高频处理器，单核性能强劲' })[name] || '';
  const familyTitle = name => ({ General:'经典通用型', Storage:'大盘存储型', Performance:'高频性能型' })[name] || name;
  let lastOrderPayload, orderRequestId;
  let currentFilter = [], config = {}, group = '';
  let options = { dataDisk: 0, ipv4: 1, ipv6: 0, securityGroup: false, securityGroupId: sgList[0]?.id ?? null, discountCode: '' };
  const dynamic = () => chosen?.billingMode === 'dynamic';
  const optionMonthly = () => {
    const addons = chosen?.addonPrices || {};
    const price = (key, fallback = 0) => Number.isSafeInteger(addons[key]) && addons[key] >= 0 ? addons[key] : fallback;
    return Math.trunc(options.dataDisk / 100) * price('dataDisk') + ((chosen?.networkMode || 'nat') === 'dedicated' ? Math.max(0, options.ipv4 - 1) * price('ipv4') : 0) + Math.max(0, options.ipv6) * price('ipv6');
  };
  const quoteInput = () => {
    const { securityGroupId, ...restOpts } = options;
    return { productId: chosen?.id, months, quantity, image, ...(dynamic() ? { config: { ...config } } : {}), options: { ...restOpts, ...(options.securityGroup && securityGroupId ? { securityGroupId: Number(securityGroupId) } : {}) } };
  };
  const quoteSignature = () => JSON.stringify(quoteInput());
  const setProduct = product => {
    chosen = product;
    image = chosen?.images[0] || '';
    group = imageGroup(image);
    config = Object.fromEntries(resourceFields.map(([key]) => [key, chosen?.[key]]));
    options = { dataDisk: 0, ipv4: 1, ipv6: 0, securityGroup: false, securityGroupId: sgList[0]?.id ?? null, discountCode: options.discountCode };
    dataDiskOpen = false;
    accessPassword = '';
    passwordVisible = false;
  };
  const resourceText = key => chosen && Number.isSafeInteger(config[key]) ? `${config[key]}${resourceFields.find(([id]) => id === key)[2]}` : '—';
  const specText = () => chosen && Number.isSafeInteger(config.cpu) && Number.isSafeInteger(config.memory) ? `${config.cpu}vCPU | ${config.memory}GB` : '—';
  const priceFor = product => product.monthlyPrice + (product.billingMode === 'dynamic'
    ? resourceFields.reduce((sum, [key]) => sum + product[key] * product.resources[key].unitPrice, 0) : 0);
  const estimate = () => {
    if (!chosen || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) return '—';
    let price = chosen.monthlyPrice;
    if (chosen.billingMode === 'dynamic') for (const [key] of resourceFields) {
      const rule = chosen.resources[key], amount = config[key];
      if (!Number.isSafeInteger(amount) || amount < rule.min || amount > rule.max) return '—';
      if (rule.choices ? !rule.choices.includes(amount) : (amount - rule.min) % rule.step) return '—';
      price += amount * rule.unitPrice;
    }
    price += optionMonthly();
    if (appliedCoupon?.signature === quoteSignature()) price = appliedCoupon.quote.monthlyPrice;
    return formatMoney(price * months * quantity);
  };
  const resourceForm = fields => fields.map(([key,label,unit]) => {
    const { min, max, step, unitPrice, choices } = chosen.resources[key];
    const count = (max - min) / step + 1;
    const values = choices || (key !== 'disk' && count <= 8 ? Array.from({length:count}, (_, i) => min + step * i) : null);
    const price = unitPrice ? `<small class="muted cvm-resource-price">${formatMoney(unitPrice)} / ${unit} / 月</small>` : '';
    if (values) {
      const options = values.map(value => {
        const selected = config[key] === value;
        return btn(key === 'traffic' && value === 0 ? '无限' : `${value}${unit}`, `option ${selected ? 'selected' : ''}`, `data-resource="${key}" data-resource-value="${value}" aria-pressed="${selected}"`);
      }).join('');
      return fieldGroup(label, `<div class="option-row">${options}</div>${input(`config-${key}`,{type:'hidden',value:config[key]})}${price}`);
    }
    const number = input(`config-${key}`, { type:'number', value:config[key], min, max, step, required:true });
    const slider = key === 'disk' && max > min ? `<input type="range" aria-label="调整系统盘" data-disk-slider min="${min}" max="${max}" step="${step}" value="${config[key]}">` : '';
    if (key === 'disk' && cloud) return fieldGroup(label, `<div class="cvm-system-disk"><div class="cvm-disk-head"><strong>系统盘存储</strong><label class="cvm-disk-size"><span class="sr-only">系统盘容量</span>${number}<span>${unit}</span></label></div>${slider}<small class="muted">${min}–${max}${unit} · 步长 ${step}</small>${price}</div>`);
    const control = `${field(`${label}（${unit}）`, number)}${slider}<small class="muted">${min}–${max}${unit} · 步长 ${step}</small>${price}`;
    return fieldGroup(label, control);
  }).join('');
  const optionChoices = (key, values, unit = '', labels = {}) => values.map(value => {
    const selected = options[key] === value;
    return btn(labels[value] ?? `${value}${unit}`, `option ${selected ? 'selected' : ''}`, `data-option="${key}" data-option-value="${value}" aria-pressed="${selected}"`);
  }).join('');
  return view(title, `<div class="product-container${cloud ? ' cvm-purchase' : ''}">${pageHead(title)}<div id="product-config"></div></div>`, () => {
    const root = document.querySelector('#product-config');
    let groups = [];
    function updateSummary() {
      root.querySelector('[data-summary-spec]').textContent = chosen && cloud ? `${familyTitle(chosen.family)} | ${specText()}` : specText();
      root.querySelector('[data-summary-disk]').textContent = chosen && cloud ? `SSD | ${resourceText('disk')}` : resourceText('disk');
      root.querySelector('[data-summary-bandwidth]').textContent = chosen && cloud ? `${config.traffic ? '按流量配额计费 | ' : ''}${resourceText('bandwidth')}` : resourceText('bandwidth');
      root.querySelector('[data-summary-traffic]').textContent = chosen && config.traffic === 0 ? '不限流量' : resourceText('traffic');
      root.querySelector('[data-summary-ip]').textContent = chosen ? `${chosen.networkMode === 'dedicated' ? `${options.ipv4}IPv4` : 'NAT'}${options.ipv6 ? ` | ${options.ipv6}IPv6` : ''}` : '—';
      root.querySelector('[data-summary-data-disk]').textContent = options.dataDisk ? `${options.dataDisk}GB` : '未添加';
      const ddBadge = root.querySelector('[data-data-disk-badge]'); if (ddBadge) { ddBadge.textContent = options.dataDisk ? `${options.dataDisk}GB` : '未添加'; ddBadge.className = 'badge ' + (options.dataDisk ? 'info' : ''); }
      const pickedSg = options.securityGroup && options.securityGroupId ? sgList.find(g => Number(g.id) === Number(options.securityGroupId)) : null;
      root.querySelector('[data-summary-security]').textContent = options.securityGroup ? (pickedSg ? pickedSg.name : '已启用') : '未启用';
      for (const [key, visible] of [['data-disk', Boolean(options.dataDisk)], ['security', Boolean(options.securityGroup)]]) {
        const rowValue = root.querySelector(`[data-summary-${key}]`)?.closest('dd');
        if (!rowValue) continue;
        rowValue.hidden = !visible;
        const rowLabel = rowValue.previousElementSibling;
        if (rowLabel?.tagName === 'DT') rowLabel.hidden = !visible;
      }
      const total = estimate();
      root.querySelector('#buy-total').textContent = total;
      root.querySelector('[data-mobile-total]').textContent = total;
      const coupon = root.querySelector('[data-coupon-feedback]');
      if (coupon) { coupon.textContent = couponMessage; coupon.dataset.error = String(couponError); }
      root.querySelector('[data-quantity-step="-1"]').disabled = quantity <= 1;
      root.querySelector('[data-quantity-step="1"]').disabled = quantity >= 20;
    }
    let activeCouponRequest = 0;
    function checkCoupon() {
      const signature = quoteSignature();
      if (!options.discountCode || !chosen || estimate() === '—' || appliedCoupon?.signature === signature) {
        updateSummary();
        return;
      }
      const token = ++activeCouponRequest;
      couponMessage = '正在核对优惠码…'; couponError = false; updateSummary();
      void api('/quote', 'POST', quoteInput()).then(quote => {
        if (!root.isConnected || token !== activeCouponRequest || signature !== quoteSignature()) return;
        appliedCoupon = { signature, quote };
        couponMessage = quote.discount ? `已优惠 ${formatMoney(quote.discount)} / 台 / 月` : '优惠码已应用';
      }).catch(error => {
        if (!root.isConnected || token !== activeCouponRequest || signature !== quoteSignature()) return;
        appliedCoupon = null; couponMessage = error.message; couponError = true;
      }).finally(() => { if (root.isConnected && token === activeCouponRequest && signature === quoteSignature()) updateSummary(); });
    }
    function display() {
      const regionProducts = products.filter(p => p.region === region);
      const availableFamilies = [...new Set(regionProducts.map(p => p.family))];
      if (!availableFamilies.includes(family)) family = (regionProducts.find(p => p.stock > 0) || regionProducts[0])?.family || '';
      currentFilter = regionProducts.filter(p => p.family === family);
      if (!currentFilter.some(p => p.id === chosen?.id)) {
        setProduct(currentFilter.find(p => p.id === selection && p.stock > 0) || currentFilter.find(p => p.stock > 0) || null);
      }
      const regionMeta = new Map([
        ['HK',['HK','中国香港']], ['HONG KONG',['HK','中国香港']], ['中国香港',['HK','中国香港']],
        ['JP',['JP','日本']], ['JAPAN',['JP','日本']], ['日本',['JP','日本']],
        ['DE',['DE','德国']], ['GERMANY',['DE','德国']], ['德国',['DE','德国']],
        ['US',['US','美国']], ['USA',['US','美国']], ['美国',['US','美国']],
        ['SG',['SG','新加坡']], ['SINGAPORE',['SG','新加坡']], ['新加坡',['SG','新加坡']],
      ]);
      const regionLabel = value => regionMeta.get(value?.toUpperCase())?.[1] || value || '—';
      const card = (type, label, index, selected, graphic = '', sub = '') =>
        `<button type="button" class="btn option cvm-choice ${type}-option ${selected ? 'selected' : ''}" data-${type}="${index}" aria-pressed="${selected}">${graphic}<strong>${e(label)}</strong>${sub ? `<small>${e(sub)}</small>` : ''}</button>`;
      const regionBtns = regions.map((r,i) => card('region', regionLabel(r), i, r === region,
        `<span class="region-flag" aria-hidden="true">${cvmFlag(regionMeta.get(r.toUpperCase())?.[0])}</span>`)).join('');
      const familyBtns = availableFamilies.map(f => card('family', familyTitle(f), families.indexOf(f), f === family, '', familyHelp(f))).join('');
      const billingMode = chosen?.traffic === 0 && !chosen?.resources?.traffic?.max ? '不限流量' : '按流量配额计费';
      const catalog = currentFilter.map(p => `<button type="button" class="product-option ${chosen?.id === p.id ? 'selected' : ''}" data-product="${p.id}" aria-pressed="${chosen?.id === p.id}" ${p.stock > 0 ? '' : 'disabled'}><span class="product-option-body">
        <strong class="product-option-heading">${e(p.name)}</strong>
        <span class="product-option-copy"><span>${e(p.description || `${regionLabel(p.region)} · ${familyTitle(p.family)}`)}</span><small>${icon('server')} ${e([p.cpuVendor, p.cpuFrequency].filter(Boolean).join(' ') || `${p.cpu} vCPU | ${p.memory} GB`)}</small></span>
        <span class="product-option-price"><strong>${formatMoney(priceFor(p))}<small> 起</small></strong><small>${p.traffic ? `含 ${p.traffic}GB 流量` : '不限流量'}</small></span>
      </span>${p.stock > 0 ? '' : '<span class="product-sold-out">库存不足</span>'}</button>`).join('');
      groups = [...new Set((chosen?.images || []).map(imageGroup))];
      const images = (chosen?.images || []).filter(name => imageGroup(name) === group);
      const imageOptions = groups.map((name, i) => {
        const osIcon = matchOsIcon(name);
        const graphic = osIcon ? osIconImage(osIcon, 42, 'cvm-os') : `<span class="cvm-os cvm-os-fallback" aria-hidden="true">${icon('desktop')}</span>`;
        return card('image-group', name, i, name === group, graphic);
      }).join('');
      const imageControls = !groups.length ? '<p class="muted">该商品暂无可用系统模板</p>' :
        fieldGroup('镜像', `<div class="cvm-choice-grid image-options">${imageOptions}</div>`) + field('版本', select('image', images, image))
        + (chosen?.checkout?.onDemandImages?.includes(image) ? '<small class="muted">节点没有此模板时，将在开通时自动下载。</small>' : '');
      const summaryValue = (key, value = '—') => `<span data-summary-${key}>${value}</span>`;
      const summary = info([
        ['线路', e(regionLabel(chosen?.region))], ['规格', summaryValue('spec')], ['镜像', summaryValue('image', e(image || '—'))],
        ['系统盘', summaryValue('disk')], ['数据盘', summaryValue('data-disk')], ['公网 IP', summaryValue('ip')],
        ['带宽', summaryValue('bandwidth')], ['流量', summaryValue('traffic')], ['安全组', summaryValue('security')],
        ...ddosGradeRow(chosen?.ddosProtectionLevel),
      ]);
      const dataDiskAvailable = chosen?.checkout?.dataDiskImages?.includes(image);
      if (!dataDiskAvailable) { options.dataDisk = 0; dataDiskOpen = false; }
      const total = estimate();
      const diskPricePer100 = Number(chosen?.addonPrices?.dataDisk || 0);
      const diskOptions = optionChoices('dataDisk', [0, 100, 200, 500], 'GB', { 0: '不添加' });
      const dataDisk = dataDiskAvailable
        ? `<div class="cvm-data-disk-card">
            <div class="cvm-disk-head">
              <div><strong>附加数据盘 (SSD)</strong>${diskPricePer100 > 0 ? `<small class="muted">${formatMoney(diskPricePer100)} / 100GB / 月</small>` : ''}</div>
              <span class="badge ${options.dataDisk ? 'info' : ''}" data-data-disk-badge>${options.dataDisk ? `${options.dataDisk}GB` : '未添加'}</span>
            </div>
            <div id="data-disk-options" class="option-row cvm-disk-options">${diskOptions}</div>
          </div>`
        : '<small class="muted">所选镜像暂不支持添加数据盘。</small>';
      const ipv4Options = optionChoices('ipv4', [1]);
      const ipv6Options = optionChoices('ipv6', chosen?.checkout?.ipv6Enabled ? [0, 1] : [0], '', { 0: '不添加' });
      const networkOptions = (chosen?.networkMode === 'dedicated' ? fieldGroup('IPv4 地址数量', `<div class="option-row">${ipv4Options}</div>`) : '') +
        fieldGroup('IPv6 地址数量', `<div class="option-row">${ipv6Options}</div>`) +
        fieldGroup('启用安全组', `<div class="cvm-sg-box">
          <label class="check switch-check" style="margin:0"><input type="checkbox" role="switch" aria-label="启用安全组" name="securityGroup" ${options.securityGroup ? 'checked' : ''} ${session.user && !sgList.length ? 'disabled' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span class="switch-text">${options.securityGroup ? '开启（开通时自动绑定所选安全组）' : '关闭'}</span></label>
          <div class="cvm-sg-picker" data-sg-picker ${options.securityGroup ? '' : 'hidden'}>
            ${!session.user
              ? '<small class="muted">请先 <a href="/login">登录</a> 后选择已有安全组，或在开通后于控制台绑定。</small>'
              : sgList.length
                ? `<div class="cvm-sg-select-row">${select('securityGroupId', sgList.map(g => [String(g.id), `${g.name} (${(g.rules || []).length} 条规则)`]), options.securityGroupId ? String(options.securityGroupId) : String(sgList[0].id))}${link('/security/groups', '管理安全组', 'secondary', 'external')}</div>`
                : `<div class="cvm-sg-select-row"><span class="muted">暂无可用安全组</span>${link('/security/groups', '去创建安全组', 'secondary', 'plus')}</div>`}
          </div>
        </div>`);
      const passwordAvailable = chosen?.checkout?.passwordImages?.includes(image);
      if (passwordAvailable && !accessPassword) accessPassword = newPassword();
      const windowsImage = osFamily(osName(image))?.asset === 'Windows';
      const passwordField = passwordAvailable ? `<div class="field"><label for="cvm-password">登录密码</label><div class="purchase-password"><input id="cvm-password" name="initialPassword" type="${passwordVisible ? 'text' : 'password'}" placeholder="输入密码" minlength="12" maxlength="64" autocomplete="new-password" required><button class="btn secondary" type="button" data-password-visibility aria-label="${passwordVisible ? '隐藏密码' : '显示密码'}">${icon('eye')}</button><button class="btn primary" type="button" data-password-generate>自动生成密码</button></div><small>${windowsImage ? 'Administrator · 12–64 位，至少含大写字母、小写字母、数字、符号中的三类' : 'root · 12–64 位可见 ASCII 字符'}</small></div>` : '';
      const resources = keys => dynamic() ? resourceForm(keys) : keys.map(([key,label]) => fieldGroup(label, `<div class="option-row"><span class="btn option selected cvm-static-option">${resourceText(key)}</span></div>`)).join('');
      const emptyCatalog = empty('暂无可订购产品', '', '', 'server');
      root.innerHTML = `<form class="product-grid" id="buy-form">
        <div class="product-main">
          ${productBlock(cloud ? '选择线路' : '选择产品', products.length ? fieldGroup('区域', `<div class="cvm-choice-grid">${regionBtns}</div>`) +
            fieldGroup('类型', `<div class="cvm-choice-grid">${familyBtns}</div>`) +
            (cloud ? fieldGroup('计费方式', `<div class="cvm-choice-grid"><span class="billing-card selected"><strong>${billingMode}</strong></span></div>`) : '') +
            fieldGroup('产品', `<div class="catalog">${catalog}</div>`) : emptyCatalog)}
          ${chosen && cloud ? productBlock('计算资源', resources(resourceFields.slice(0, 3)) + fieldGroup('数据盘', dataDisk)) + productBlock('网络与安全', resources(resourceFields.slice(3).toReversed()) + networkOptions) : ''}
          ${chosen ? productBlock('选择镜像', imageControls) + productBlock('其他设置', field('主机名（选填）', input('hostname',{value:hostname,placeholder:'输入主机名',maxlength:63})) + passwordField) : ''}
        </div>
        <aside id="buy-summary" class="product-summary${mobileOpen ? ' cvm-summary-open' : ''}" tabindex="-1" aria-labelledby="buy-summary-title">
          <h2 id="buy-summary-title">所选配置</h2><div class="form-card product-summary-card">
            ${cloud ? '<div class="cvm-summary-details">' : ''}<h3>配置详情</h3>${summary}${cloud ? '</div><div class="cvm-summary-divider"></div><div class="cvm-summary-order">' : ''}
            ${field('购买时长', select('months', periods, months))}
            <div class="field"><label for="buy-quantity">购买数量</label><div class="quantity-stepper"><button class="btn secondary" type="button" data-quantity-step="-1" aria-label="减少数量">−</button><input id="buy-quantity" name="quantity" type="number" value="${quantity || ''}" min="1" max="20" required><span class="cvm-quantity-unit">台</span><button class="btn secondary" type="button" data-quantity-step="1" aria-label="增加数量">+</button></div></div>
            <label class="check switch-check" title="${e(autoRenewHint())}"><input type="checkbox" name="autoRenew" ${autoRenew ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(autoRenewLabel())}</span></label>
            ${cloud ? '</div><div class="cvm-summary-divider"></div><div class="cvm-summary-price">' : ''}
            <div class="total"><strong>配置费用</strong><b id="buy-total" aria-live="polite">${total}</b></div>
            <div class="coupon-box">${cloud ? '' : `<button class="btn text-btn" type="button" data-coupon-toggle aria-expanded="${couponOpen}" aria-controls="buy-coupon">${couponOpen ? '收起优惠码' : '我有优惠码，立即使用'}</button>`}<div id="buy-coupon" class="coupon-entry" ${couponOpen ? '' : 'hidden'}><input name="discountCode" value="${e(couponDraft)}" aria-label="优惠码" placeholder="输入优惠码" maxlength="32" autocomplete="off"><button class="btn secondary" type="button" data-coupon-apply>应用</button><small data-coupon-feedback role="status" data-error="${couponError}">${e(couponMessage)}</small></div></div>
            ${cloud ? '</div>' : ''}
            <label class="check purchase-agreement"><input type="checkbox" name="agree" ${agree ? 'checked' : ''} required><span>我已阅读并同意 <a href="/agreement" target="_blank" rel="noopener">《服务协议》</a></span></label>
            <p class="form-error" role="alert"></p>
            <button class="btn primary" type="submit" ${!chosen || !image ? 'disabled' : ''}>${chosen ? '立即购买' : currentFilter.length ? '库存不足' : '暂无产品'}</button>
          </div>
        </aside>
      </form>
      <div class="mobile-total">${cloud ? `<button type="button" data-summary-link aria-expanded="${mobileOpen}" aria-controls="buy-summary"><span>总价<strong data-mobile-total>${total}</strong></span>${icon('next')}</button>` : `<a href="#buy-summary">总价 <strong data-mobile-total>${total}</strong> ${icon('next')}</a>`}</div>`;
      if (passwordAvailable) root.querySelector('[name="initialPassword"]').value = accessPassword;
      checkCoupon();
      setupForm('#buy-form', submitPurchase);
    }
    async function submitPurchase(values, form) {
      if (!session.user) {
        purchaseReturnDraft = { path: purchaseRoute, productId: chosen?.id, months, quantity, config: { ...config }, image, hostname, autoRenew, options: { ...options }, couponDraft };
        sessionStorage.setItem('idc-return', purchaseRoute);
        return navigate('/login');
      }
      if (!chosen || !image || estimate() === '—') throw new Error('请检查所选商品、规格、镜像和数量。');
      if (couponDraft.trim().toUpperCase() !== options.discountCode) throw new Error('请先应用优惠码，或清空输入框。');
      const source = quoteInput();
      const product = chosen;
      const payload = { ...source, hostname: values.hostname, ...(values.initialPassword ? { initialPassword: values.initialPassword } : {}), autoRenew: values.autoRenew === 'on' };
      const quote = await api('/quote', 'POST', source);
      if (!form.isConnected || location.pathname + location.search !== purchaseRoute || quoteSignature() !== JSON.stringify(source)) return;
      if (!quote.available) throw new Error('所选规格或数量超出可用库存');
      payload.quoteKey = quote.quoteKey;
      const sgLabel = quote.options.securityGroup ? (sgList.find(g => Number(g.id) === Number(quote.options.securityGroupId))?.name || '已启用') : '未启用';
      const netLabel = product.networkMode === 'dedicated' ? `独立 IP (${quote.options.ipv4} IPv4${quote.options.ipv6 ? ` / ${quote.options.ipv6} IPv6` : ''})` : `NAT${quote.options.ipv6 ? ` + ${quote.options.ipv6} IPv6` : ''}`;
      const specPairs = [
        ['CPU / 内存', `${quote.config.cpu} 核 / ${quote.config.memory} GB`],
        ['系统盘', `SSD ${quote.config.disk} GB`],
        ...(cloud ? [['数据盘', quote.options.dataDisk ? `${quote.options.dataDisk} GB` : '未添加']] : []),
        ['带宽 / 流量', `${quote.config.bandwidth} Mbps · ${Number(quote.config.traffic) === 0 ? '不限流量' : `${quote.config.traffic} GB/月`}`],
        ...(cloud ? [['网络模式', netLabel], ['安全组', sgLabel]] : []),
        ...ddosGradeRow(quote.options.ddosProtectionLevel),
        ['每台月价', formatMoney(quote.monthlyPrice)],
        ['优惠折扣', quote.discount ? `−${formatMoney(quote.discount)} / 台 / 月` : '未使用'],
      ];
      const details = `<div class="confirm-order-box">
        <div class="confirm-order-hero">
          <div><strong>${e(product.name)}</strong><small class="muted">${e(product.region)} · ${e(payload.image)}</small></div>
          <span class="badge info">${quote.months} 个月 × ${quote.quantity} 台</span>
        </div>
        <div class="confirm-order-specs">${specPairs.map(([k, v]) => `<div class="confirm-spec-item"><span>${e(k)}</span><strong>${e(v)}</strong></div>`).join('')}</div>
        <div class="confirm-order-total"><span>配置费用</span><strong>${formatMoney(quote.total)}</strong></div>
      </div>`;
      modal('确认购买', details + '<label class="check switch-check confirm-defer-row"><input type="checkbox" name="deferPayment"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>稍后支付（库存短时保留）</span></label>', '提交订单', async confirmed => {
        const request = { ...payload, deferPayment: confirmed.deferPayment === 'on' };
        const signature = JSON.stringify(request);
        if (signature !== lastOrderPayload) {
          orderRequestId = requestId();
          lastOrderPayload = signature;
        }
        let order;
        try { order = await api('/orders', 'POST', { ...request, requestId: orderRequestId }); }
        catch (error) {
          if (error.code === 'QUOTE_CHANGED' && form.isConnected) {
            dialog.close(); form.querySelector('.form-error').textContent = error.message;
            form.querySelector('[type="submit"]').focus();
            return;
          }
          throw error;
        }
        accessPassword = ''; lastOrderPayload = '';
        dialog.close(); flash('订单已提交'); await navigate(`/orders/order?id=${order.id}`);
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
    }

    function changeImage(next) {
      if (!next || next === image) return;
      image = next; group = imageGroup(next);
      accessPassword = ''; passwordVisible = false;
      display();
    }
    if (restored && initialProduct?.id === restored.productId && initialProduct.stock > 0) {
      setProduct(initialProduct);
      ({ months, quantity, hostname, autoRenew, couponDraft } = restored);
      config = restored.config;
      for (const key of Object.keys(options)) if (Object.hasOwn(restored.options, key)) options[key] = restored.options[key];
      image = initialProduct.images.includes(restored.image) ? restored.image : image;
      group = imageGroup(image);
      couponOpen = cloud || Boolean(couponDraft);
    }
    root.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const d = button.dataset;
      if (d.summaryLink !== undefined) {
        mobileOpen = !mobileOpen;
        button.setAttribute('aria-expanded', String(mobileOpen));
        const summary = root.querySelector('#buy-summary');
        summary.classList.toggle('cvm-summary-open', mobileOpen);
        if (mobileOpen) summary.focus({ preventScroll: true });
      } else if (d.dataDiskToggle !== undefined) {
        dataDiskOpen = !dataDiskOpen;
        button.setAttribute('aria-expanded', String(dataDiskOpen));
        button.textContent = dataDiskOpen ? '收起数据盘选项' : '+ 添加数据盘';
        root.querySelector('#data-disk-options').hidden = !dataDiskOpen;
      } else if (d.option || d.resource) {
        const key = d.option || d.resource, value = Number(d.option ? d.optionValue : d.resourceValue);
        (d.option ? options : config)[key] = value;
        for (const item of root.querySelectorAll(d.option ? '[data-option]' : '[data-resource]')) {
          if ((item.dataset.option || item.dataset.resource) !== key) continue;
          const selected = Number(item.dataset.optionValue ?? item.dataset.resourceValue) === value;
          item.classList.toggle('selected', selected);
          item.setAttribute('aria-pressed', String(selected));
        }
        checkCoupon();
      } else if (d.quantityStep) {
        quantity = Math.max(1, Math.min(20, (quantity || 1) + Number(d.quantityStep)));
        root.querySelector('[name="quantity"]').value = quantity;
        checkCoupon();
      } else if (d.passwordVisibility !== undefined || d.passwordGenerate !== undefined) {
        const password = root.querySelector('[name="initialPassword"]');
        if (d.passwordVisibility !== undefined) {
          passwordVisible = !passwordVisible;
          password.type = passwordVisible ? 'text' : 'password';
          button.setAttribute('aria-label', passwordVisible ? '隐藏密码' : '显示密码');
        } else {
          accessPassword = newPassword();
          password.value = accessPassword;
        }
      } else if (d.couponToggle !== undefined) {
        couponOpen = !couponOpen;
        button.setAttribute('aria-expanded', String(couponOpen));
        button.textContent = couponOpen ? '收起优惠码' : '我有优惠码，立即使用';
        root.querySelector('#buy-coupon').hidden = !couponOpen;
        if (couponOpen) root.querySelector('[name="discountCode"]').focus();
      } else if (d.couponApply !== undefined) {
        options.discountCode = couponDraft.trim().toUpperCase();
        appliedCoupon = null;
        couponMessage = ''; couponError = false;
        checkCoupon();
      } else if (d.imageGroup !== undefined) {
        changeImage(chosen.images.find(name => imageGroup(name) === groups[Number(d.imageGroup)]));
        root.querySelector(`[data-image-group="${d.imageGroup}"]`)?.focus({ preventScroll:true });
      } else if (d.product || d.region !== undefined || d.family !== undefined) {
        if (d.product && Number(d.product) !== chosen?.id) setProduct(currentFilter.find(p => p.id === Number(d.product) && p.stock > 0) || chosen);
        if (d.region !== undefined) region = regions[Number(d.region)];
        if (d.family !== undefined) family = families[Number(d.family)];
        display();
        const [attribute, value] = Object.entries(d).find(([key]) => ['product','region','family'].includes(key));
        root.querySelector(`[data-${attribute}="${value}"]`)?.focus({ preventScroll:true });
      }
    });
    root.addEventListener('input', ({target}) => {
      const { name, value, checked } = target;
      if (name === 'agree') agree = checked;
      else if (name === 'autoRenew') autoRenew = checked;
      else if (name === 'hostname') hostname = value;
      else if (name === 'initialPassword') accessPassword = value;
      else if (name === 'discountCode') {
        couponDraft = value;
        if (value.trim().toUpperCase() !== options.discountCode) {
          options.discountCode = ''; appliedCoupon = null; couponMessage = ''; couponError = false; updateSummary();
        }
      } else if (name === 'image') {
        changeImage(value);
        root.querySelector('[name="image"]')?.focus({ preventScroll:true });
      } else {
        if (name === 'months') months = Number(value);
        else if (name === 'quantity') quantity = Number(value);
        else if (name === 'securityGroup') {
          options.securityGroup = checked;
          if (checked && !options.securityGroupId && sgList[0]?.id) options.securityGroupId = sgList[0].id;
          const picker = root.querySelector('[data-sg-picker]');
          if (picker) picker.hidden = !checked;
          const lbl = target.closest('.switch-check')?.querySelector('.switch-text');
          if (lbl) lbl.textContent = checked ? '开启（开通时自动绑定所选安全组）' : '关闭';
        }
        else if (name === 'securityGroupId') options.securityGroupId = value ? Number(value) : null;
        else if (target.matches('[data-disk-slider]')) {
          config.disk = Number(value);
          root.querySelector('[name="config-disk"]').value = value;
        } else if (dynamic() && name?.startsWith('config-')) {
          const key = name.slice('config-'.length);
          config[key] = value === '' ? null : Number(value);
          const slider = key === 'disk' && root.querySelector('[data-disk-slider]');
          if (slider && value !== '') slider.value = value;
        } else return;
        checkCoupon();
      }
    });
    root.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target.name === 'discountCode') {
        event.preventDefault(); root.querySelector('[data-coupon-apply]').click();
      }
      if (event.key === 'Escape' && mobileOpen && event.target.closest('#buy-summary')) root.querySelector('[data-summary-link]').click();
    });
    display();
  }, session.user ? 'console' : 'product');
}
async function orderDetail(id) {
  const order = await api(`/orders/${id}`);
  if (order.recharge) {
    const row = order.recharge;
    const options = await api('/wallet/recharge-options');
    const pending = row.status === 'awaiting_payment';
    const actions = pending ? `<div class="action-row" style="margin-top:0">${btn('刷新状态','secondary','data-recharge-refresh')}${options.channels.some(channel => channel.id === row.channel) ? rechargeCheckoutButton(row) : ''}</div>` : '';
    return view('充值订单', pageHead(`充值订单 #${row.id}`, link('/orders','返回订单','secondary')) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>订单详情</h2></div>${zPanel([
      ['状态', statusBadge(row.status)], ['充值金额', `<strong>${formatMoney(row.amount)}</strong>`], ['币种', e(row.currency)], ['支付渠道', e(rechargeChannel(row.channel))],
      ['商户订单号', `<code>${e(row.outTradeNo)}</code>`], ['网关流水号', `<code>${e(row.tradeNo ?? '—')}</code>`], ['创建时间', date(row.createdAt)], ['到账时间', date(row.paidAt)],
      ['钱包流水', row.transactionId ? link('/wallet', `#${row.transactionId}`) : '—'],
      ...(actions ? [['操作', actions]] : [])
    ])}</section></div>`);
  }
  const instanceLinks = row => (row.visibleInstanceIds ?? row.instanceIds ?? [])
    .map(instanceId => aId(`/${row.product.kind === 'cloud' ? 'cloud' : 'dedicated'}-servers/server?id=${instanceId}`, instanceId)).join('　') || '—';
  const deliveryStatus = row => deliveryIsActive(row) && !deploymentFailed(row) && row.refundStatus !== 'processing'
    ? statusBadge('warning', '开通中') : orderBadge(row);
  const deliveryNotice = row => deploymentFailed(row)
    ? alertBox(`${e(row.provisionError || '订单部署失败，仍待处理。')} ${link('/tickets/create', '提交工单', 'text-btn')}`) : '';
  const refundRow = row => {
    const credited = row.refundedAmount > 0 && row.refundedAt ? zSettingRow('已退至余额',
      `<strong>${formatMoney(row.refundedAmount)}</strong> · ${date(row.refundedAt)}`) : '';
    if (row.refundStatus === 'processing') return credited + zSettingRow('退款进度', e(row.refundDelayed
      ? '处理延迟，平台正在重试或核对。' : '服务正在停机和销毁，确认完成后自动入账。'));
    if (row.canRefundToWallet) return credited + zSettingRow('操作', btn('退款至余额', 'secondary danger', 'data-refund-order'));
    if (['pending', 'provisioning', 'fulfilled'].includes(row.status) && ['新订单', '续费订单'].includes(row.type) && row.refundUnavailableReason) {
      return credited + zSettingRow('自助退款', e(row.refundUnavailableReason));
    }
    return credited;
  };
  const unpaidActions = order.status === 'unpaid' ? `<div class="action-row" style="margin-top:0">${order.legacyDdosRefundRequired || order.legacyUpstreamOrder ? '' : btn('立即支付','primary','data-pay-order', 'check')}${btn('取消订单','secondary danger','data-cancel-order')}</div>` : '';
  return view('订单详情', pageHead(`订单 #${order.id}`, link('/orders','返回订单','secondary')) + `<div class="z-section-stack"><section class="z-section-block" data-order-delivery><div data-delivery-notice aria-live="polite">${deliveryNotice(order)}</div><div class="z-section-head"><h2>订单概览</h2></div>${zPanel([
    ['商品', `<strong>${e(order.product.name)}</strong>`], ['计价方式', order.product.billingMode === 'dynamic' ? '自选规格' : '固定规格'],
    ['订单类型', e(order.type)], ['订单状态', `<div data-delivery-status>${deliveryStatus(order)}</div><div data-template-progress>${deliveryProgressHtml(order)}</div>`], ...(order.deliveryMode === 'pve' ? [['交付方式', '云节点自动开通']] : []), ['支付方式', e(order.payment)], ['镜像', e(order.product.providerId ? upstreamSystemLabel : order.image)],
    ...resourceFields.map(([key,label,unit]) => [label, e(`${order.product[key]} ${unit}`)]),
    ...(order.options ? [['数据盘', order.options.dataDisk ? `${order.options.dataDisk}GB` : '未添加'], ['公网 IP', `${order.options.ipv4}IPv4`], ['IPv6', `${order.options.ipv6}IPv6`], ['安全组', order.options.securityGroup ? '已启用' : '未启用'], ['优惠码', order.options.discountCode || '未使用']] : []),
    ...ddosGradeRow(ddosGradeFromSnapshot(order), order.legacyDdosRefundRequired),
    ['购买时长', `${order.months}个月`], ['购买数量', String(order.quantity)], ['每台月价', formatMoney(order.product.monthlyPrice)],
    ['创建时间', date(order.createdAt)], ['总价', `<strong style="font-size:18px;color:var(--blue)">${formatMoney(order.total)}</strong>`],
    ['关联服务', `<span data-delivery-instances>${instanceLinks(order)}</span>`],
    ...(unpaidActions ? [['操作', unpaidActions]] : [])
  ], `<div data-refund-row aria-live="polite">${refundRow(order)}</div>`)}</section></div>`, () => {
    const section = document.querySelector('[data-order-delivery]');
    let processingRefund = order.refundStatus === 'processing';
    const shouldPoll = row => row.refundStatus === 'processing' || deliveryIsActive(row) || deliveryAwaitsScheduling(row);
    let currentOrder = order;
    const updateDetail = row => {
      const update = (selector, markup) => {
        const el = section.querySelector(selector);
        if (el.innerHTML !== markup) el.innerHTML = markup;
      };
      update('[data-delivery-status]', deliveryStatus(row));
      update('[data-template-progress]', deliveryProgressHtml(row));
      update('[data-delivery-notice]', deliveryNotice(row));
      update('[data-delivery-instances]', instanceLinks(row));
      update('[data-refund-row]', refundRow(row));
      if (processingRefund && row.refundStatus !== 'processing' && row.refundedAmount > 0) flash('退款已退回余额');
      processingRefund = row.refundStatus === 'processing';
      currentOrder = row;
    };
    const readOrder = () => api(`/orders/${order.id}`);
    const refresh = createPollingRefresh(section, async () => {
      const latest = await readOrder();
      if (!section.isConnected) return false;
      updateDetail(latest);
      return shouldPoll(latest);
    }, () => deliveryAwaitsScheduling(currentOrder) ? 15000 : 3500, shouldPoll(order));
    if (shouldPoll(order)) void refresh().catch(() => {});
    const payButton = section.querySelector('[data-pay-order]');
    payButton?.addEventListener('click', () => runAction(payButton, async () => {
      await api(`/orders/${order.id}/pay`, 'POST', {});
      flash('订单已支付'); await render();
    }, '支付中…'));
    document.querySelector('[data-cancel-order]')?.addEventListener('click', () => localAction('取消订单', '取消后会释放库存和优惠码占用。', async () => {
      await api(`/orders/${order.id}/cancel`, 'POST', {}); dialog.close(); flash('订单已取消'); await render();
    }));
    section.addEventListener('click', event => {
      const button = event.target.closest('[data-refund-order]');
      if (!button) return;
      void runAction(button, async () => {
        const latest = await readOrder(), quote = latest.refundQuote;
        if (!section.isConnected) return;
        if (!quote) {
          updateDetail(latest);
          if (shouldPoll(latest)) void refresh().catch(() => {});
          flash(latest.refundUnavailableReason || '订单已更新，请确认当前状态', true);
          return;
        }
        const prorated = quote.kind === 'prorated';
        const details = prorated
          ? zNoticeCard('确认后立即停机并销毁以下实例，磁盘与快照无法恢复。备份按节点策略处理。', [], 'danger')
            + zPanel([['受影响实例', quote.instanceIds.map(id => `#${e(id)}`).join('、')],
              ...(quote.entries || []).map(line => [`订单 #${e(line.orderId)}`, formatMoney(line.amount)]),
              ['预计退回余额', `<strong>${formatMoney(quote.amount)}</strong>`, '按提交时的剩余有效期结算。']])
          : zPanel([['退回余额', `<strong>${formatMoney(quote.amount)}</strong>`]]);
        modal('退款至余额', details, prorated ? '确认销毁并退款' : '确认退款', async () => {
          const result = await api(`/orders/${order.id}/refund`, 'POST', prorated ? { quoteKey: quote.key } : {});
          dialog.close();
          if (!section.isConnected) return;
          updateDetail(result);
          if (result.refundStatus === 'processing') {
            flash('退款已受理，正在终止服务');
            void refresh().catch(() => {});
          } else flash('退款已退回余额');
        }, { draft: false });
        dialog.querySelector('button[type="submit"]')?.classList.add('danger');
      }, '查询中…');
    });
  });
}

function renderDonutSvg(pct, label, sub = '') {
  const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
  const r = 42, c = 2 * Math.PI * r, dash = (clamped / 100) * c;
  return `<div class="z-donut"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--line)" stroke-width="8"></circle><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--blue)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"></circle></svg><div class="z-donut-center"><strong>${Math.round(clamped)}%</strong><small>${e(label)}</small>${sub ? `<small>${e(sub)}</small>` : ''}</div></div>`;
}
function renderSparklineSvg(values = [], color = 'var(--blue)', unit = '') {
  const pts = values.length >= 2 ? values : [0, 0, 0, 0, 0, 0];
  const min = Math.min(...pts), max = Math.max(...pts, min + 1), w = 240, h = 74, pad = 6;
  const coords = pts.map((v, i) => `${(pad + (i / (pts.length - 1)) * (w - pad * 2)).toFixed(1)},${(h - pad - ((v - min) / (max - min)) * (h - pad * 2)).toFixed(1)}`);
  const area = `${pad},${h - pad} ${coords.join(' ')} ${(w - pad).toFixed(1)},${h - pad}`;
  return `<div class="z-spark-wrap"><svg viewBox="0 0 ${w} ${h}" class="z-spark-svg" preserveAspectRatio="none" aria-hidden="true"><polygon points="${area}" fill="${color}" fill-opacity="0.14"></polygon><polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></polyline></svg><div class="z-spark-meta"><span>${e(String(Number(pts[pts.length - 1] || 0).toFixed(2)))}${e(unit)}</span></div></div>`;
}
function renderMonitorChart(title, points, series, unit = '') {
  const w = 720, h = 160, pad = 20;
  const max = Math.max(1, ...series.flatMap(s => points.map(p => Number(s.pick(p) || 0))));
  const lines = series.map(s => {
    const pts = (points.length >= 2 ? points : [{}, {}]).map((p, i, arr) => `${(pad + (i / (arr.length - 1)) * (w - pad * 2)).toFixed(1)},${(h - pad - (Number(s.pick(p) || 0) / max) * (h - pad * 2)).toFixed(1)}`);
    return `<polyline points="${pts.join(' ')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></polyline>`;
  }).join('');
  const legend = series.map(s => `<span class="z-legend-item"><i style="background:${s.color}"></i>${e(s.label)}：<strong>${points.length ? Number(s.pick(points[points.length - 1]) || 0).toFixed(2) : '0.00'}${e(unit)}</strong></span>`).join('');
  return `<section class="tile z-monitor-card"><div class="tile-head"><strong>${e(title)}</strong><div class="z-legend">${legend}</div></div><svg viewBox="0 0 ${w} ${h}" class="z-chart-svg" preserveAspectRatio="none" aria-hidden="true"><line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="var(--line)" stroke-width="1"></line><line x1="${pad}" y1="${h / 2}" x2="${w - pad}" y2="${h / 2}" stroke="var(--line)" stroke-dasharray="4 4" stroke-width="1"></line>${lines}</svg></section>`;
}
async function serviceDetail(id) {
  const search = new URLSearchParams(location.search);
  const ownerId = isAdmin(session.user) && /^[1-9]\d*$/.test(search.get('owner') || '') ? Number(search.get('owner')) : null;
  const fromVms = search.get('from') === 'vms';
  const detailContext = ownerId ? `&owner=${ownerId}` : fromVms ? '&from=vms' : '';
  const tfParam = search.get('tf') || 'hour';
  const timeframe = ['hour', 'day', 'week', 'month', 'year'].includes(tfParam) ? tfParam : 'hour';
  const item = await api(ownerId ? `${userVmsPath(ownerId)}/${id}` : `/instances/${id}`);
  const cap = item.capabilities || {
    power: true, password: true, console: true, nodeControls: true, resize: true, dataDisk: true, upgrade: true, rescue: true,
    reinstall: item.deliveryMode === 'pve', renew: true,
  };
  const isOwner = Number(item.userId) === Number(session.user.id);
  const [metricsData, securityGroupsList] = await Promise.all([
    api(`/instances/${id}/metrics?timeframe=${encodeURIComponent(timeframe)}`).catch(error => ({ source: 'none', points: [], error: error.message })),
    search.get('tab') === 'network' && cap.nodeControls ? api(`/instances/${id}/security-groups`).catch(error => ({ error: error.message })) : [],
  ]);
  const sgList = Array.isArray(securityGroupsList) ? securityGroupsList : [];
  const groupLoadError = securityGroupsList?.error;
  const currentSg = item.securityGroupId ? sgList.find(g => Number(g.id) === Number(item.securityGroupId)) : null;
  const back = item.kind === 'cloud' ? '/cloud-servers' : '/dedicated-servers';
  const sections = [['overview','概要'],['monitor','监控'],['access','访问控制'],['disks','硬盘'],['network','网络与安全'],
    ...(cap.nodeControls ? [['backups','备份与快照']] : []), ['billing','计费'],['activity','日志']];
  const key = search.get('tab');
  const active = sections.some(([value]) => value === key) ? key : 'overview';
  const activeInstance = cap.nodeControls;
  const liveStatus = metricsData?.live?.status || (item.status === 'active' ? 'running' : item.status);
  const isRunning = liveStatus === 'running';
  const totalTrafficGB = Number(item.product?.traffic || 0), usedTrafficGB = Number(item.trafficUsedGB || 0), remainTrafficGB = Math.max(0, totalTrafficGB - usedTrafficGB);
  const trafficPct = totalTrafficGB > 0 ? Math.min(100, (usedTrafficGB / totalTrafficGB) * 100) : 0;
  const resetText = item.trafficResetAt ? date(item.trafficResetAt) : date(new Date(Date.now() + 28 * 86400000).toISOString());
  const pts = Array.isArray(metricsData?.points) ? metricsData.points : [];
  const cpuPct = metricsData?.live?.cpu != null ? Math.round(Number(metricsData.live.cpu) * 100) : (pts.length ? Math.round(pts[pts.length - 1].cpu || 0) : 0);
  const totalMemGB = Number(item.product?.memory || 1);
  const usedMemGB = metricsData?.live?.mem != null ? Number((metricsData.live.mem / 1024 ** 3).toFixed(2)) : (pts.length ? Number(pts[pts.length - 1].memUsedGB || 0) : 0);
  const memPct = totalMemGB > 0 ? Math.min(100, Math.round((usedMemGB / totalMemGB) * 100)) : 0;
  const cpuSeries = pts.slice(-24).map(p => Number(p.cpu || 0));
  const memSeries = pts.slice(-24).map(p => Number(p.memUsedGB || 0));
  const netSeries = pts.slice(-24).map(p => Number(p.netInMbps || 0) + Number(p.netOutMbps || 0));
  const ipDisplay = item.ipv4 || item.ip || '待登记';
  const imageLabel = item.provisionMode === 'upstream' ? upstreamSystemLabel : (item.image || '—');
  const vmOsIcon = item.provisionMode === 'upstream' ? null : matchOsIcon(item.image);
  const loginUser = item.initialUser || (item.provisionMode === 'upstream' ? '' : 'root');
  const specText = `${item.product.cpu}vCPU | ${item.product.memory}GB`;
  const relatedOrder = item.orderId && item.orderAccessible !== false ? aId(`/orders/order?id=${item.orderId}`, item.orderId) : '—';
  const heroHeader = `<div class="z-detail-topbar">${ownerId ? link(userVmsPath(ownerId), '返回用户虚拟机', 'secondary') : fromVms ? link('/admin/vms', '返回虚拟机列表', 'secondary') : link(back, '返回服务器列表', 'secondary')}</div>
  <header class="z-detail-hero">
    <div class="z-hero-left">
      <div class="z-hero-icon-wrap"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 30) : icon('server')}</div><span class="z-hero-pulse ${isRunning ? 'is-online' : 'is-offline'}" title="${isRunning ? '运行中' : '已停止'}"><span class="z-hero-pulse-ring"></span><span class="z-hero-pulse-dot"></span></span></div>
      <div class="z-hero-main">
        <div class="z-hero-title-row"><h1>${e(item.name)}</h1><span class="z-hero-id">#${e(item.id)} <button type="button" class="z-inline-icon-btn" data-copy-id="${e(item.id)}" title="复制实例编号" aria-label="复制实例编号">${icon('copy')}</button></span></div>
        <div class="z-hero-sub-row"><span>${e(item.product.family || 'KVM')} | ${e(item.remark || '备注')}</span><button type="button" class="z-inline-icon-btn" data-instance-edit title="编辑名称与备注" aria-label="编辑名称与备注">${icon('pencil')}</button></div>
        <div class="z-hero-facts">
          <div class="z-fact"><span>地区线路</span><strong>${e(item.region)} · ${e(item.product.name)}</strong></div>
          <div class="z-fact"><span>IP 地址</span><strong>${e(ipDisplay)}${item.ipv6 ? ` · ${e(item.ipv6)}` : ''}</strong></div>
          <div class="z-fact"><span>计算资源</span><strong>${e(specText)}</strong></div>
          <div class="z-fact"><span>计费状态</span><div>${statusBadge(serviceState(item))}</div></div>
        </div>
      </div>
    </div>
    ${item.kind === 'cloud' ? `<div class="z-hero-actions">${cap.power ? (isRunning ? btn('关机', 'danger-solid', 'data-power="stop"', 'power') + btn('重启', 'secondary', 'data-power="reboot"', 'refresh') : btn('开机', 'primary', 'data-power="start"', 'power')) : ''}${cap.console ? btn('VNC', 'secondary', 'data-vnc', 'desktop') : ''}${cap.renew ? btn('续费', 'secondary', 'data-renew') : ''}<details class="z-more-menu"><summary class="btn secondary">${icon('plus')}<span>更多</span></summary><div class="z-more-dropdown">${cap.password ? btn('重置登录密码', 'text-btn', 'data-password') : ''}${item.hasInitialPassword ? btn('查看登录凭据', 'text-btn', 'data-show-credentials') : ''}${cap.upgrade ? btn('配置升降级', 'text-btn', 'data-upgrade-open') : ''}${cap.resize ? btn('扩容系统盘', 'text-btn', 'data-resize') : ''}${cap.rescue ? btn(item.rescueMode ? '退出救援模式' : '救援模式', 'text-btn', 'data-rescue') : ''}${cap.reinstall ? btn('重装系统', 'text-btn danger', 'data-reinstall') : ''}${btn('编辑实例设置', 'text-btn', 'data-instance-edit')}</div></details></div>` : ''}
  </header>`;
  const navTabs = `<div class="z-server-tabs">${tabs(sections.map(([value, label]) => [value, label, instancesLink(item) + (value === 'overview' ? '' : `&tab=${value}`) + detailContext]), active)}</div>`;
  const rescueBanner = item.rescueMode
    ? `<div class="z-rescue-banner" role="status"><div class="z-rescue-banner-left">${icon('info')}<span>该实例当前处于救援模式中${item.rescueOs === 'windows' ? '（Windows PE）' : item.rescueOs === 'linux' ? '（Linux 救援）' : ''}，可通过 VNC 控制台进行系统修复。</span></div>${activeInstance ? btn('退出救援模式', 'secondary', 'data-rescue') : ''}</div>`
    : '';
  const helpDocsLinks = [['云服务器控制台操作指南','/help'],['云服务器计费详情介绍','/help'],['云服务器常见问题解答','/help'],['端口映射与防火墙排查方法','/help'],['无法连接服务器公网IP排查方法','/help']];
  const overviewBento = `<div class="z-bento-grid">
    <section class="tile z-card z-span-8"><div class="z-card-head"><strong>流量</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=network${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-meter"><div class="z-meter-bar"><span style="width:${trafficPct.toFixed(1)}%"></span></div><div class="z-meter-label"><span>${icon('transfer')} 已用流量 ${usedTrafficGB.toFixed(2)}GB (${trafficPct.toFixed(0)}%)</span></div></div><div class="z-kv-list"><div class="z-kv"><span>总流量</span><div>${totalTrafficGB}GB</div></div><div class="z-kv"><span>剩余流量</span><div><strong>${remainTrafficGB.toFixed(0)}GB</strong></div></div><div class="z-kv"><span>重置时间</span><div>${e(resetText)}</div></div><div class="z-kv"><span>购流偏好</span><div><label class="check switch-check" style="margin:0;min-height:auto"><input type="checkbox" data-toggle-auto-traffic aria-label="购流偏好（不会自动扣款）" ${item.autoTrafficPurchase ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label></div></div></div></div>${cap.upgrade ? btn('购买流量 / 升级配额', 'primary w-full', 'data-upgrade-open', 'plus') : ''}</div></section>
    <section class="tile z-card z-span-8"><div class="z-card-head"><strong>访问</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=access${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div style="display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:14px"><div class="z-hero-icon-wrap" style="width:52px;height:52px;border-radius:12px"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 30) : icon('server')}</div></div><strong>${e(imageLabel)}</strong></div><div class="z-kv-list"><div class="z-kv"><span>IP 地址</span><div class="z-kv-inline"><span>${e(ipDisplay)}</span><button type="button" class="z-inline-icon-btn" data-copy-text="${e(ipDisplay)}" aria-label="复制 IP">${icon('copy')}</button></div></div><div class="z-kv"><span>用户名</span><div class="z-kv-inline"><span>${e(loginUser || '未同步')}</span>${loginUser ? `<button type="button" class="z-inline-icon-btn" data-copy-text="${e(loginUser)}" aria-label="复制用户名">${icon('copy')}</button>` : ''}</div></div><div class="z-kv"><span>密码</span><div class="z-kv-inline">${item.hasInitialPassword ? `<span data-ov-pwd>********</span><button type="button" class="z-inline-icon-btn" data-ov-toggle-pwd aria-label="显示或隐藏密码">${icon('eye')}</button><button type="button" class="z-inline-icon-btn" data-ov-copy-pwd aria-label="复制密码">${icon('copy')}</button>` : '未保存'}</div></div></div></div><div class="z-help-actions">${cap.rescue ? btn(item.rescueMode ? '退出救援模式' : '救援模式', item.rescueMode ? 'primary' : 'secondary', 'data-rescue') : ''}${cap.reinstall ? btn('重装系统', 'primary', 'data-reinstall', 'hammer') : (cap.password ? btn('重置密码', 'primary', 'data-password', 'key') : '')}</div></div></section>
    <section class="tile z-card z-span-7"><div class="z-card-head"><strong>计费</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=billing${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div class="z-kv-list"><div class="z-kv"><span>计费方式</span><div>${totalTrafficGB > 0 ? '按流量配额计费' : '按月固定计费'}</div></div><div class="z-kv"><span>计费状态</span><div>${statusBadge(serviceState(item))}</div></div><div class="z-kv"><span>续费金额</span><div><strong>${formatMoney(item.monthlyPrice)}</strong></div></div><div class="z-kv"><span>到期时间</span><div>${date(item.expiresAt)}</div></div><div class="z-kv"><span>自动续费</span><div><label class="check switch-check" style="margin:0;min-height:auto" title="${e(autoRenewHint())}"><input type="checkbox" data-toggle-auto-renew aria-label="${e(autoRenewLabel())}" ${item.autoRenew ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label></div></div></div>${cap.renew ? btn('￥ 续费', 'primary w-full', 'data-renew') : ''}</div></section>
    <section class="tile z-card z-span-11"><div class="z-card-head"><strong>网络</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=network${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-kv-list"><div class="z-kv"><span>带宽上限</span><div>${item.product.bandwidth}Mbps</div></div><div class="z-kv"><span>${item.networkMode === 'dedicated' ? 'IPv4 地址' : '内网 / 入口'}</span><div><span class="z-ip-pill">${e(ipDisplay)}</span></div></div>${item.sshEndpoint ? `<div class="z-kv"><span>SSH 入口</span><div><span class="z-ip-pill">${e(item.sshEndpoint)}</span></div></div>` : ''}${item.ipv6 ? `<div class="z-kv"><span>IPv6 地址</span><div><span class="z-ip-pill">${e(item.ipv6)}</span></div></div>` : ''}</div><div class="z-divider"></div><div class="z-mini-chart-title"><span>实时网络吞吐</span><small class="muted">Mbps</small></div>${renderSparklineSvg(netSeries, '#38bdf8', ' Mbps')}</div>${link(`${instancesLink(item)}&tab=network${detailContext}`, '网络管理', 'secondary w-full', 'next')}</div></section>
    <section class="tile z-card z-span-12"><div class="z-card-head"><strong>资源</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=monitor${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-res-chip"><span>${icon('pulse')} CPU</span><strong>${item.product.cpu}核</strong></div><div class="z-res-row">${renderDonutSvg(cpuPct, 'CPU')}${renderSparklineSvg(cpuSeries, '#60a5fa', '%')}</div><div class="z-divider"></div><div class="z-res-chip"><span>${icon('server')} 内存</span><strong>${item.product.memory}GB</strong></div><div class="z-res-row">${renderDonutSvg(memPct, 'RAM', `${usedMemGB}/${totalMemGB}G`)}${renderSparklineSvg(memSeries, '#4ade80', ' GB')}</div></div>${cap.upgrade ? btn('升降级', 'primary w-full', 'data-upgrade-open') : ''}</div></section>
    <section class="tile z-card z-span-5"><div class="z-card-head"><strong>硬盘</strong><a class="z-card-jump" href="${e(instancesLink(item))}&tab=disks${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-res-chip"><span>${icon('server')} system</span><strong>${item.product.disk}GB</strong></div>${item.options?.dataDisk ? `<div class="z-res-chip" style="margin-top:8px"><span>${icon('server')} data</span><strong>${item.options.dataDisk}GB</strong></div>` : ''}</div>${link(`${instancesLink(item)}&tab=disks${detailContext}`, '硬盘管理', 'secondary w-full', 'next')}</div></section>
    <section class="tile z-card z-span-8"><div class="z-card-head"><strong>帮助文档</strong><a class="z-card-jump" href="/help">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-help-links">${helpDocsLinks.map(([t, href]) => `<a href="${href}">${e(t)} ${icon('external')}</a>`).join('')}</div><p class="muted" style="margin:10px 0">如果问题仍然存在，请通过提交工单与我们联系。</p></div><div class="z-help-actions">${link(`/tickets/create?instance=${id}`, '提交工单', 'secondary', 'tickets')}${link('/help', '浏览文档', 'primary', 'book')}</div></div></section>
  </div>`;
  const tfBar = `<div class="z-tf-bar"><div class="segments">${[['hour','1小时'],['day','24小时'],['week','7天'],['month','1个月'],['year','1年']].map(([v, lbl]) => `<a class="btn segment${timeframe === v ? ' is-selected' : ''}" href="${e(instancesLink(item))}&tab=monitor&tf=${v}${detailContext}" aria-pressed="${timeframe === v}">${lbl}</a>`).join('')}</div>${statusBadge(metricsData?.source === 'pve' ? 'active' : 'pending', metricsData.error || (metricsData.source === 'pve' ? '实时监控数据' : metricsData.source === 'upstream' ? '上游仅提供实例状态' : '暂无采样数据'))}</div>`;
  const isDedicated = item.networkMode === 'dedicated';
  const v4List = Array.isArray(item.ipv4Addresses) && item.ipv4Addresses.length ? item.ipv4Addresses : ((item.ipv4 || item.ip) ? [item.ipv4 || item.ip] : []);
  const v4Rows = v4List.length
    ? v4List.map(ip4 => `<tr><td><span class="z-ip-pill">${e(ip4)}</span></td><td>${e(item.networkProfile?.prefix ? ('255.255.255.0 /' + item.networkProfile.prefix) : '255.255.255.0')}</td><td>${e(item.networkProfile?.gateway || '—')}</td></tr>`).join('')
    : `<tr><td colspan="3" class="empty-cell muted">暂未分配 IPv4 地址</td></tr>`;
  const v6List = item.ipv6Addresses?.length ? item.ipv6Addresses : (item.ipv6 ? [item.ipv6] : []);
  const v6Rows = v6List.length
    ? v6List.map(ip6 => `<tr><td><span class="z-ip-pill">${e(ip6)}</span></td><td>/${e(item.networkProfile?.ipv6Prefix || 64)}</td><td>${e(item.networkProfile?.ipv6Gateway || 'SLAAC / 自动')}</td></tr>`).join('')
    : `<tr><td colspan="3" class="empty-cell muted">暂未配置 IPv6 地址</td></tr>`;
  const sysDiskType = item.product?.ssd ? 'SSD' : 'NVMe / SSD';

  const zSettingRow = (label, rightHtml, desc = '') => `<div class="z-setting-row">
    <div class="z-setting-label"><strong>${e(label)}</strong></div>
    <div class="z-setting-content">${rightHtml}${desc ? `<small class="muted z-setting-desc">${desc}</small>` : ''}</div>
  </div>`;

  const pane = {
    overview: overviewBento,
    monitor: tfBar + (metricsData.error ? '' : `<div class="z-monitor-grid">
      ${renderMonitorChart('CPU 占用率（%）', pts, [{ label: 'CPU', color: '#60a5fa', pick: p => p.cpu }], '%')}
      ${renderMonitorChart('内存使用量（GB）', pts, [{ label: '已用内存', color: '#4ade80', pick: p => p.memUsedGB }, { label: '总内存', color: '#94a3b8', pick: p => p.memTotalGB }], ' GB')}
      ${renderMonitorChart('网络上下行速率（Mbps）', pts, [{ label: '下行', color: '#38bdf8', pick: p => p.netInMbps }, { label: '上行', color: '#fbbf24', pick: p => p.netOutMbps }], ' Mbps')}
      ${renderMonitorChart('磁盘 I/O 速率（MB/s）', pts, [{ label: '读取', color: '#a78bfa', pick: p => p.diskReadMBps }, { label: '写入', color: '#fb7185', pick: p => p.diskWriteMBps }], ' MB/s')}
    </div>`),
    access: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head">
          <h2>访问控制</h2>
          
        </div>
        <div class="z-setting-panel">
          ${cap.console ? zSettingRow('VNC 控制台', btn('打开 VNC 控制台', 'primary', 'data-vnc', 'desktop')) : ''}
          ${cap.serial && !/^windows/i.test(item.image || '') ? zSettingRow('串口终端', btn('打开串口终端', 'secondary', 'data-serial', 'monitor'), '命令行连接，需要系统已在串口上启用登录') : ''}
          ${zSettingRow('系统登录用户', `<code>${e(loginUser || '未同步')}</code>`)}
          ${zSettingRow('登录密码', `<div class="action-row" style="margin-top:0">${item.hasInitialPassword ? btn('查看初始密码', 'secondary', 'data-show-credentials') : ''}${cap.password ? btn('重置登录密码', 'primary', 'data-password', 'key') : '<span class="muted">当前实例不支持重置密码</span>'}</div>`)}
          ${zSettingRow('SSH 连接入口', `<div class="z-kv-inline"><span class="z-ip-pill">${e(item.sshEndpoint || item.ip || '待分配')}</span>${(item.sshEndpoint || item.ip) ? `<button type="button" class="z-inline-icon-btn" data-copy-text="${e(item.sshEndpoint || item.ip)}" aria-label="复制 SSH 入口">${icon('copy')}</button>` : ''}</div>`)}
          ${isOwner ? zSettingRow('SSH 公钥', `<div class="action-row" style="margin-top:0">${link('/security/ssh-keys', '管理 SSH 密钥', 'secondary', 'key')}</div>`) : ''}
          ${(cap.rescue || cap.reinstall) ? zSettingRow(cap.reinstall ? '救援与重装' : '救援模式', `<div class="action-row" style="margin-top:0">${cap.rescue ? btn(item.rescueMode ? '退出救援模式' : '进入救援模式', 'secondary', 'data-rescue', 'shield') : ''}${cap.reinstall ? btn('重装系统', 'secondary danger', 'data-reinstall') : ''}</div>`) : ''}
        </div>
      </section>
    </div>`,
    disks: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>硬盘</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('系统盘', `<div class="z-box" style="margin-bottom:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>名称</th><th>容量</th><th>类型</th><th>创建时间</th></tr></thead><tbody><tr><td><strong>system</strong></td><td>${item.product.disk}GB</td><td>${e(sysDiskType)}</td><td>${date(item.createdAt).slice(0, 10)}</td></tr></tbody></table></div></div></div>${cap.resize ? `<div class="action-row" style="margin-top:8px">${btn('扩容系统盘', 'primary', 'data-resize', 'plus')}</div>` : ''}`)}
          ${zSettingRow('数据盘', `<div class="z-box" style="margin-bottom:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>名称</th><th>容量</th><th>类型</th><th>创建时间</th></tr></thead><tbody>${item.options?.dataDisk ? `<tr><td><strong>data</strong></td><td>${item.options.dataDisk}GB</td><td>${e(sysDiskType)}</td><td>${date(item.createdAt).slice(0, 10)}</td></tr>` : '<tr><td colspan="4" class="empty-cell muted">暂无数据盘</td></tr>'}</tbody></table></div></div></div>${cap.dataDisk ? `<div class="action-row" style="margin-top:8px">${btn(item.options?.dataDisk ? '升级数据盘' : '添加数据盘', 'primary', 'data-data-disk', 'plus')}</div>` : ''}`)}
        </div>
      </section>
    </div>`,
    network: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head">
          <h2>公共网络</h2>
          ${cap.upgrade ? `<p class="muted">如需调整带宽上限或流量配额，请 <button type="button" class="btn text-btn" style="padding:0 2px;min-height:auto;vertical-align:baseline" data-upgrade-open>前往升降级</button>。</p>` : ''}
        </div>
        <div class="z-setting-panel">
          ${zSettingRow('带宽上限', `<strong>${item.product.bandwidth}Mbps</strong>`)}
          ${ddosGradeRow(ddosGradeFromSnapshot(item), item.legacyDdosRenewalReview).map(([label, value]) => zSettingRow(label, `<strong>${e(value)}</strong>`)).join('')}
          ${zSettingRow('网络模式', `<div class="action-row" style="margin-top:0;align-items:center">${item.dualNic ? `<strong>双网卡 (NAT + IPv6)</strong> <span class="z-ip-pill">NAT: ${e(item.bridge || 'vmbr1')}</span> <span class="z-ip-pill">IPv6 公网: ${e(item.bridge1 || 'vmbr0')}</span>` : (isDedicated ? '<strong>独立公网直连</strong>' : (item.networkMode === 'nat' ? '<strong>NAT 内网映射</strong>' : '<strong>未记录</strong>'))}${!isDedicated && item.allowDedicatedSwitch && activeInstance ? btn('切换为独立 IP 模式', 'primary', 'data-switch-dedicated', 'transfer') : ''}</div>`, isDedicated ? '当前实例为独立公网 IPv4 模式，已隐藏 NAT 端口映射相关配置。' : (item.allowDedicatedSwitch ? '当前为 NAT 模式，不可增购独立 IPv4；如需独立公网 IP，可一键切换为独立 IP 模式。' : '当前商品仅支持 NAT 内网映射模式，不可添加独立 IPv4。'))}
          ${isDedicated ? zSettingRow('IPv4 地址', `<div class="z-box" style="margin-bottom:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>IP 地址</th><th>子网掩码</th><th>网关</th></tr></thead><tbody>${v4Rows}</tbody></table></div></div></div>${activeInstance && !v4List.length ? `<div class="action-row" style="margin-top:0">${btn('添加 IPv4 地址', 'primary', 'data-add-ipv4', 'plus')}</div>` : ''}`) : ''}
          ${zSettingRow('IPv6 地址', `<div class="z-box" style="margin-bottom:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>IPv6 地址</th><th>前缀</th><th>网关</th></tr></thead><tbody>${v6Rows}</tbody></table></div></div></div>${activeInstance && !v6List.length ? `<div class="action-row" style="margin-top:0">${btn('添加 IPv6 地址', 'primary', 'data-add-ipv6', 'plus')}</div>` : ''}`)}
        </div>
      </section>
      ${isDedicated || !activeInstance ? '' : `<section class="z-section-block">
        <div class="z-section-head">
          <h2>NAT 端口映射</h2>
          <p class="muted">通过节点边缘网关将公网端口转发到本实例内网端口（内网地址：${e(ipDisplay)} · SSH 默认入口：${e(item.sshEndpoint || '待分配')}）。</p>
        </div>
        <div class="z-setting-panel">
          ${zSettingRow('计数 / 上限', '<strong id="nat-quota-text">—</strong>')}
          ${zSettingRow('访问控制', `<div id="instance-nat"></div>${activeInstance ? `<div class="action-row" style="margin-top:10px">${btn('新增端口映射', 'primary', 'data-nat-add', 'plus')}</div>` : ''}`)}
        </div>
      </section>`}
      <section class="z-section-block">
        <div class="z-section-head">
          <h2>安全组</h2>
          
        </div>
        <div class="z-setting-panel">
          ${activeInstance && item.securityGroupId ? zSettingRow('安全组', `<div class="z-sg-current"><strong>${e(currentSg?.name || `安全组 #${item.securityGroupId}`)}</strong> ${statusBadge(item.firewallSyncStatus === 'synced' ? 'active' : 'pending', item.firewallSyncStatus === 'synced' ? '已同步' : (item.firewallSyncStatus === 'failed' ? '同步失败' : '待同步'))}</div><div class="action-row" style="margin-top:6px">${btn('解除关联', 'danger-solid', 'data-sg-unbind', 'close')}${isOwner ? link(`/security/groups/group?id=${item.securityGroupId}`, '管理此安全组', 'primary', 'external') : ''}${btn('同步安全组', 'secondary', 'data-firewall-sync', 'refresh')}</div>`) : ''}
          ${!activeInstance ? zSettingRow('绑定状态', '<span class="muted">当前实例不支持安全组同步</span>') : (groupLoadError ? zSettingRow('可选安全组', alertBox(e(groupLoadError), 'warning')) : zSettingRow(item.securityGroupId ? '修改安全组' : '加入安全组', `<div class="z-sg-join-row">${select('sgSelectId', sgList.map(g => [String(g.id), g.name]), item.securityGroupId ? String(item.securityGroupId) : '', '选择安全组')}${btn('', 'secondary z-icon-square-btn', 'data-sg-refresh title="刷新安全组" aria-label="刷新安全组"', 'refresh')}${btn('确认', 'primary', 'data-sg-join', 'check')}</div><p class="muted z-setting-desc" style="margin-top:4px">请确保所选安全组已放通 22 端口（Linux SSH 登录）或 3389 端口（Windows 远程登录），以便正常远程连接。</p>`))}
        </div>
      </section>
      <section class="z-section-block">
        <div class="z-section-head"><h2>网络流量</h2><p class="muted">当前周期已用流量 <strong>${usedTrafficGB.toFixed(2)} GB</strong> / 总配额 <strong>${totalTrafficGB} GB</strong>（剩余 ${remainTrafficGB.toFixed(0)} GB）。</p></div>
        <div class="z-setting-panel">
          ${zSettingRow('流量进度', `<div class="z-meter" style="margin:0"><div class="z-meter-bar"><span style="width:${trafficPct.toFixed(1)}%"></span></div><div class="z-meter-label"><span>已用 ${trafficPct.toFixed(1)}% · 重置时间：${e(resetText)}</span></div></div>`)}
          ${zSettingRow('购流偏好', `<label class="check switch-check" style="margin:0"><input type="checkbox" data-toggle-auto-traffic aria-label="购流偏好（不会自动扣款）" ${item.autoTrafficPurchase ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>仅保存偏好，不会自动购流或扣款</span></label>`)}
        </div>
      </section>
    </div>`,
    backups: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>备份</h2></div>
        ${isRunning ? alertBox('您的服务器正在运行中。为了确保数据的完整性和一致性，我们建议您在执行备份前确认服务器处于非I/O活跃状态；或在关闭服务器后再执行备份。', 'warning') : ''}
        <div id="backup-section-wrap" class="z-setting-panel">
          ${zSettingRow('计数 / 上限', `<strong id="backup-quota-text">— / —</strong>`)}
          ${zSettingRow('创建整机备份', `<form id="z-backup-inline-form" class="z-inline-create-form">${input('name', { placeholder: '备注 / 备份名称（选填）', maxlength: 119 })}<button type="submit" class="btn primary" id="z-backup-submit">${icon('check')}确认</button></form>`)}
          ${zSettingRow('备份副本', `<div id="backup-list"></div>`)}
        </div>
      </section>
      ${snapshotSection({ managed: true })}
      <section class="z-section-block">
        <div class="z-section-head">
          <h2>任务列表</h2>
          <p class="muted">备份与快照任务会自动按顺序排队执行；尚未开始执行（排队中）的任务可随时取消。</p>
        </div>
        <div class="z-setting-panel">
          ${zSettingRow('队列任务', `<div id="instance-task-list"></div>`)}
        </div>
      </section>
    </div>`,
    billing: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>计费与续费</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('购买订单', relatedOrder)}
          ${zSettingRow('计费方式', totalTrafficGB > 0 ? '按流量配额计费' : '按月固定计费')}
          ${zSettingRow('计费状态', statusBadge(serviceState(item)))}
          ${zSettingRow('续费单价', `<strong>${formatMoney(item.monthlyPrice)} / 月</strong>`)}
          ${zSettingRow('到期时间', date(item.expiresAt))}
          ${zSettingRow('自动续费', `<label class="check switch-check" style="margin:0" title="${e(autoRenewHint())}"><input type="checkbox" data-toggle-auto-renew aria-label="${e(autoRenewLabel())}" ${item.autoRenew ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(autoRenewLabel())}</span></label>`, e(autoRenewHint()))}
          ${item.autoRenewedAt ? zSettingRow('上次自动续费', date(item.autoRenewedAt)) : ''}
          ${item.autoRenewError ? zSettingRow('自动续费未执行', alertBox(e(item.autoRenewError), 'error')) : ''}
          ${zSettingRow('操作', `<div class="action-row" style="margin-top:0">${cap.renew ? btn('￥ 立即续费', 'primary', 'data-renew') : ''}${btn('编辑偏好', 'secondary', 'data-instance-edit')}${isOwner && cap.renew ? link('/wallet', '前往钱包充值', 'secondary', 'wallet') : ''}</div>`)}
        </div>
      </section>
    </div>`,
    activity: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>实例日志</h2></div>
        ${item.activity?.length ? `<div class="table-wrap" style="margin:0"><table><thead><tr><th>时间</th><th>事件说明</th></tr></thead><tbody>${item.activity.map(row => `<tr><td>${date(row.createdAt)}</td><td>${e(row.description)}</td></tr>`).join('')}</tbody></table></div>` : empty('暂无活动记录')}
      </section>
    </div>`,
  };
  const body = heroHeader + navTabs + rescueBanner + `<div class="z-tab-content">${pane[active]}</div>`;
  return view(item.name, body, async () => {
    document.querySelectorAll('[data-copy-id]').forEach(btnEl => btnEl.addEventListener('click', async () => {
      await copyTextSafe(String(item.id), '实例编号已复制');
    }));
    document.querySelectorAll('[data-copy-text]').forEach(btnEl => btnEl.addEventListener('click', async () => {
      await copyTextSafe(btnEl.dataset.copyText || '', '已复制到剪贴板');
    }));
    let ovRevealed = false, ovCachedPwd = null;
    const loadOvPassword = async () => {
      if (ovCachedPwd !== null) return ovCachedPwd;
      const cred = await api(`/instances/${id}/credentials`);
      ovCachedPwd = cred.password || '';
      return ovCachedPwd;
    };
    document.querySelectorAll('[data-ov-toggle-pwd]').forEach(ovBtn => ovBtn.addEventListener('click', () => runAction(ovBtn, async () => {
      const ovText = ovBtn.parentElement?.querySelector('[data-ov-pwd]') || document.querySelector('[data-ov-pwd]');
      if (!ovText) return;
      if (!ovRevealed) {
        const pwd = await loadOvPassword();
        ovText.textContent = pwd || '未记录';
        ovBtn.innerHTML = icon('eyeOff');
        ovBtn.setAttribute('aria-pressed', 'true');
        ovRevealed = true;
      } else {
        ovText.textContent = '********';
        ovBtn.innerHTML = icon('eye');
        ovBtn.setAttribute('aria-pressed', 'false');
        ovRevealed = false;
      }
    })));
    document.querySelectorAll('[data-ov-copy-pwd]').forEach(copyBtn => copyBtn.addEventListener('click', () => runAction(copyBtn, async () => {
      const pwd = await loadOvPassword();
      if (!pwd) { flash('该实例未记录初始密码（可在访问控制重置密码）', true); return; }
      await copyTextSafe(pwd, '登录密码已复制');
    })));
    document.querySelector('[data-toggle-auto-renew]')?.addEventListener('change', async ev => {
      try {
        await api(`/instances/${id}`, 'PATCH', { autoRenew: ev.target.checked });
        flash(ev.target.checked ? (autoRenewPolicy().enabled ? '已开启自动续费：到期前将从钱包自动扣款' : '已记录续费偏好：站点当前未启用自动续费，不会扣款') : '已关闭自动续费');
      } catch (err) { ev.target.checked = !ev.target.checked; flash(err.message, true); }
    });
    document.querySelector('[data-toggle-auto-traffic]')?.addEventListener('change', async ev => {
      try {
        await api(`/instances/${id}`, 'PATCH', { autoTrafficPurchase: ev.target.checked });
        flash(ev.target.checked ? '已开启自动购流偏好' : '已关闭自动购流偏好');
      } catch (err) { ev.target.checked = !ev.target.checked; flash(err.message, true); }
    });
    document.querySelectorAll('[data-renew]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const key = requestId();
      let renewMonths = 1;
      const renewNotice = zNoticeCard('续费说明', [
        '您可以根据需要选择不同的续费时长（如按月、按季或按年）。',
        '若未能按时续费，服务器将会暂停；宽限期结束后数据将被永久删除且无法恢复。',
      ], 'info');
      const cards = [[1, '月'], [3, '季'], [12, '年']].map(([m, label]) => `<button type="button" class="z-choice-card${m === 1 ? ' selected' : ''}" data-renew-months="${m}"><div class="z-choice-card-top"><strong>${label}</strong><span class="z-choice-check">${icon('check')}</span></div><div class="z-choice-card-price">${formatMoney(item.monthlyPrice * m)}</div></button>`).join('');
      modal('续费', renewNotice + `<div class="z-modal-field"><span class="z-modal-label">续费时长</span><div class="z-choice-cards">${cards}</div></div>`, '确认', async () => {
        await api(`/instances/${id}/renew`, 'POST', { months: renewMonths, requestId: key });
        dialog.close(); flash('续费完成'); await render();
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      dialog.querySelectorAll('[data-renew-months]').forEach(card => card.addEventListener('click', () => {
        renewMonths = Number(card.dataset.renewMonths);
        dialog.querySelectorAll('[data-renew-months]').forEach(c => c.classList.toggle('selected', Number(c.dataset.renewMonths) === renewMonths));
      }));
    }));
    document.querySelectorAll('[data-instance-edit]').forEach(elBtn => elBtn.addEventListener('click', () => modal('实例设置',field('名称',input('name',{value:item.name,required:true})) + field('备注', input('remark', { value: item.remark || '', maxlength: 120, placeholder: '可选备注' })) + field('自动续费',select('autoRenew',[[false,'关闭'],[true,autoRenewLabel()]],item.autoRenew)),'保存',async values => {
      await api(`/instances/${id}`, 'PATCH', { name:values.name, remark: values.remark || '', autoRenew:values.autoRenew === 'true' });
      dialog.close(); flash('实例设置已保存'); await render();
    })));
    document.querySelectorAll('[data-vnc]').forEach(button => button.addEventListener('click', () => openVncConsole({ instance: id })));
    document.querySelectorAll('[data-serial]').forEach(button => button.addEventListener('click', () => openSerialTerminal({ instance: id })));
    document.querySelectorAll('[data-power]').forEach(button => button.addEventListener('click', () => {
      const act = button.dataset.power;
      const execPower = () => runAction(button, async () => {
        await api(`/instances/${id}/power`, 'POST', { action: act });
        flash(act === 'start' ? '已开机' : act === 'stop' ? '已关机' : '已发送重启指令');
        await render();
      });
      if (act === 'start') void execPower();
      else localAction(act === 'stop' ? '确认关机' : '确认重启', act === 'stop' ? `确认关闭服务器「${item.name}」吗？未保存的内存数据将会丢失。` : `确认立即重启服务器「${item.name}」吗？`, async () => { dialog.close(); await execPower(); });
    }));
    document.querySelectorAll('[data-show-credentials]').forEach(btnEl => btnEl.addEventListener('click', () => runAction(btnEl, async () => {
      const cred = await api(`/instances/${id}/credentials`);
      modal('实例登录凭据', info([
        ['登录地址', `<div class="z-kv-inline"><span>${e(item.sshEndpoint || item.ip || '—')}</span>${(item.sshEndpoint || item.ip) ? `<button type="button" class="z-inline-icon-btn" data-modal-copy="${e(item.sshEndpoint || item.ip)}" aria-label="复制登录地址">${icon('copy')}</button>` : ''}</div>`],
        ['用户名', `<div class="z-kv-inline"><code>${e(cred.username)}</code><button type="button" class="z-inline-icon-btn" data-modal-copy="${e(cred.username)}" aria-label="复制用户名">${icon('copy')}</button></div>`],
        ['登录密码', cred.password ? `<div class="z-kv-inline"><code>${e(cred.password)}</code><button type="button" class="z-inline-icon-btn" data-modal-copy="${e(cred.password)}" aria-label="复制密码">${icon('copy')}</button></div>` : '未记录'],
      ]), '关闭', async () => dialog.close());
      dialog.querySelectorAll('[data-modal-copy]').forEach(copyBtn => copyBtn.addEventListener('click', () => void copyTextSafe(copyBtn.dataset.modalCopy || '', '已复制到剪贴板')));
    })));
    document.querySelectorAll('[data-password]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const warn = zNoticeCard('请先启动实例并确认来宾代理可用。修改成功后，原登录密码将失效。', [], 'danger');
      const windows = item.guestOsFamily === 'windows' || item.initialUser === 'Administrator';
      const passwordHint = windows ? '10-128 位字符，至少包含大写字母、小写字母、数字、符号中的三类' : '10-128 位字符，建议包含大小写字母、数字与特殊符号';
      const body = warn + `<div class="z-modal-field"><span class="z-modal-label">登录用户</span><code>${e(item.initialUser || 'root')}</code></div><div class="z-modal-field"><span class="z-modal-label">登录密码 ${zTipIcon(passwordHint)}</span>${zPwdInputGroup('password', '输入密码')}</div>`;
      modal('重置密码', body, '确认', async values => {
        const result = await api(`/instances/${id}/password`, 'POST', { password: values.password });
        dialog.close(); flash(passwordChangeMessage(result.passwordMethod)); await render();
      }, { draft: false });
    }));
    document.querySelectorAll('[data-upgrade-open]').forEach(elBtn => elBtn.addEventListener('click', () => runAction(elBtn, async () => {
      const upData = await api(`/instances/${id}/upgrade-options`);
      const cur = upData.current;
      const opts = upData.options;
      const sel = { cpu: cur.cpu, memory: cur.memory, bandwidth: cur.bandwidth, traffic: cur.traffic };
      const reqKey = `upg-${id}-${requestId()}`;
      const bwRule = opts.bandwidth || { type: 'step', min: 10, max: 1000, step: 10 };

      const fmtUpgVal = (key, v, unit) => key === 'traffic' && Number(v) === 0 ? '无限' : `${v}${unit}`;
      const changeTag = (key, oldV, newV, unit = '') => {
        if (newV === oldV) return '';
        const isUp = key === 'traffic' ? (newV === 0 || (oldV !== 0 && newV > oldV)) : newV > oldV;
        const cls = isUp ? 'success' : 'danger';
        return `<span class="badge ${cls}">${fmtUpgVal(key, oldV, unit)} → ${fmtUpgVal(key, newV, unit)}</span>`;
      };
      const optBtns = (key, list, unit) => list.map(v => btn(fmtUpgVal(key, v, unit), `option ${sel[key] === v ? 'selected' : ''}`, `data-upg-key="${key}" data-upg-val="${v}"`)).join('');
      const bwControl = bwRule.choices
        ? `<div class="option-row">${optBtns('bandwidth', bwRule.choices, 'Mbps')}</div>`
        : `<div class="z-upg-bw-wrap"><div class="z-kv-inline"><input type="number" name="upgBandwidthNum" value="${sel.bandwidth}" step="1" style="width:130px"> <strong>Mbps</strong></div><input type="range" name="upgBandwidthRange" min="${bwRule.min}" max="${bwRule.max}" step="${bwRule.step}" value="${sel.bandwidth}" style="width:100%;accent-color:var(--blue)"><small class="muted">可调整至 ${bwRule.min}–${bwRule.max} Mbps，每档 ${bwRule.step} Mbps</small></div>`;

      const bodyHtml = `
        ${zNoticeCard('升降级配置计费说明', [
          '可根据需求随时调整 CPU、内存、带宽与流量配额，确认后自动同步至实例配置。',
          '中途变更按当前计费周期剩余天数折算差价；降级差价自动退回钱包余额。',
        ], 'info')}
        <div class="z-upg-body">
          <div class="z-upg-group"><div class="z-upg-head"><strong>CPU</strong><span data-upg-badge="cpu"></span></div><div class="option-row">${optBtns('cpu', opts.cpu, '核')}</div></div>
          <div class="z-upg-group"><div class="z-upg-head"><strong>内存</strong><span data-upg-badge="memory"></span></div><div class="option-row">${optBtns('memory', opts.memory, 'GB')}</div></div>
          <div class="z-upg-group"><div class="z-upg-head"><strong>带宽上限</strong><span data-upg-badge="bandwidth"></span></div>${bwControl}<small class="muted">确认后自动应用虚拟网卡限速。</small></div>
          <div class="z-upg-group"><div class="z-upg-head"><strong>流量配额</strong><span data-upg-badge="traffic"></span></div><div class="option-row">${optBtns('traffic', opts.traffic, 'GB')}</div></div>
          <div class="z-setting-panel">
            ${zSettingRow('当前月费', `<strong>${formatMoney(upData.currentMonthlyPrice)} / 月</strong>`)}
            ${zSettingRow('变更后月费', '<strong id="upg-new-monthly">—</strong>')}
            ${zSettingRow('本次结算差价', '<strong id="upg-prorated" style="font-size:17px;color:var(--blue)">未变更</strong>', '按当前剩余周期自动折算；降级差价将自动退回钱包余额。')}
          </div>
        </div>
      `;

      modal('实例配置升降级', bodyHtml, '确认升降级', async () => {
        const res = await api(`/instances/${id}/upgrade`, 'POST', { ...sel, requestId: reqKey });
        dialog.close();
        flash(res.pveSyncWarning ? `升降级已生效（提示：${res.pveSyncWarning}）` : '升降级完成，实例配置已自动同步');
        await render();
      }, { draft: false });
      dialog.classList.add('wizard-dialog');

      const refreshQuote = async () => {
        const unitMap = { cpu: '核', memory: 'GB', bandwidth: 'Mbps', traffic: 'GB' };
        for (const k of Object.keys(unitMap)) {
          const b = dialog.querySelector(`[data-upg-badge="${k}"]`);
          if (b) b.innerHTML = changeTag(k, cur[k], sel[k], unitMap[k]);
        }
        const submitBtn = dialog.querySelector('.modal-footer [type="submit"]');
        try {
          const q = await api(`/instances/${id}/upgrade/quote`, 'POST', sel);
          const nm = dialog.querySelector('#upg-new-monthly');
          const pr = dialog.querySelector('#upg-prorated');
          if (nm) nm.textContent = `${formatMoney(q.newMonthlyPrice)} / 月`;
          if (pr) {
            if (!q.changed) { pr.textContent = '未变更'; pr.style.color = 'var(--muted)'; }
            else if (q.proratedCents >= 0) { pr.textContent = `需支付 ${formatMoney(q.proratedCents)}`; pr.style.color = 'var(--blue)'; }
            else { pr.textContent = `退还至钱包 ${formatMoney(Math.abs(q.proratedCents))}`; pr.style.color = 'var(--ok)'; }
          }
          if (submitBtn) submitBtn.disabled = !q.changed;
        } catch (err) {
          const errBox = dialog.querySelector('.form-error');
          if (errBox) errBox.textContent = err.message;
          if (submitBtn) submitBtn.disabled = true;
        }
      };

      dialog.querySelector('.modal-content')?.addEventListener('click', ev => {
        const b = ev.target.closest('[data-upg-key]');
        if (!b) return;
        const k = b.dataset.upgKey;
        const v = Number(b.dataset.upgVal);
        sel[k] = v;
        dialog.querySelectorAll(`[data-upg-key="${k}"]`).forEach(btnEl => {
          btnEl.classList.toggle('selected', Number(btnEl.dataset.upgVal) === v);
        });
        refreshQuote();
      });
      const bwNum = dialog.querySelector('[name="upgBandwidthNum"]');
      const bwRange = dialog.querySelector('[name="upgBandwidthRange"]');
      bwNum?.addEventListener('input', () => {
        const v = Number(bwNum.value || cur.bandwidth);
        sel.bandwidth = v;
        if (bwRange) bwRange.value = String(v);
        refreshQuote();
      });
      bwRange?.addEventListener('input', () => {
        const v = Number(bwRange.value);
        sel.bandwidth = v;
        if (bwNum) bwNum.value = String(v);
        refreshQuote();
      });
      await refreshQuote();
    })));
    document.querySelectorAll('[data-resize]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const curDisk = Number(item.product.disk || 10);
      const notice = zNoticeCard('扩容说明', [
        '系统盘容量仅支持扩容，扩容后不可缩减。',
        '执行后将自动调整虚拟磁盘大小，部分系统需重启或在线扩展分区生效。',
      ], 'info');
      const body = notice
        + zNoticeCard('操作前请确认已做好重要数据快照或备份。', [], 'danger')
        + `<div class="z-box" style="margin:12px 0 4px"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>类型</th><th>当前容量</th><th>目标容量 (GB)</th></tr></thead><tbody><tr><td><strong>system (SSD)</strong></td><td>${curDisk} GB</td><td><div class="z-kv-inline"><input name="sizeGB" type="number" min="${curDisk + 1}" max="4096" value="${curDisk + 10}" required style="width:120px"> <span>GB</span></div></td></tr></tbody></table></div></div></div>`;
      modal('扩容系统盘', body, '确认', async values => {
        await api(`/instances/${id}/resize-disk`, 'POST', { sizeGB: Number(values.sizeGB) });
        dialog.close(); flash('系统盘扩容已完成'); await render({ preserveScroll: true });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
    }));
    document.querySelectorAll('[data-data-disk]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const curData = Number(item.options?.dataDisk ?? 0);
      const minTarget = curData + 100;
      if (minTarget > 4096) { flash('数据盘已达单盘最大容量上限 4096GB', true); return; }
      const unitPer100 = Number(item.product?.addonPrices?.dataDisk ?? 0);
      const remainMs = Math.max(0, Date.parse(item.expiresAt || '') - Date.now());
      const ratio = Math.min(1, Math.max(0.05, remainMs / (30 * 86400000)));
      const reqKey = `dd-${id}-${requestId()}`;
      const notice = zNoticeCard('添加 / 升级数据盘说明', [
        '数据盘以 100GB 为一档增购或扩容，支持挂载新盘及在线扩容已有数据盘。',
        '新增费用按当前计费周期剩余天数折算；下周期续费按调整后总月价计算。',
      ], 'info');
      const warn = zNoticeCard('扩容后容量不可缩减。新增数据盘挂载后需在系统内执行分区、格式化与挂载，操作前请做好重要数据备份。', [], 'danger');
      const tableHtml = `<div class="z-box" style="margin:12px 0 4px"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>磁盘</th><th>当前容量</th><th>目标容量 (GB)</th></tr></thead><tbody><tr><td><strong>data (${e(sysDiskType)})</strong></td><td>${curData ? `${curData} GB` : '未挂载'}</td><td><div class="quantity-stepper" style="width:190px"><button class="btn secondary" type="button" data-dd-step="-100">−</button><input name="sizeGB" type="number" min="${minTarget}" max="4096" step="100" value="${minTarget}" required><button class="btn secondary" type="button" data-dd-step="100">+</button></div></td></tr></tbody></table></div></div></div>`;
      const summaryHtml = `<div class="z-ip-price-line"><span>所需费用：<strong id="dd-charge-now">—</strong></span><span class="muted">|</span><span>下周期续费：<strong id="dd-next-monthly">—</strong></span><span class="muted">|</span><span>较当前多付：<strong id="dd-monthly-delta">—</strong></span></div>`;
      modal(curData > 0 ? '升级数据盘' : '添加数据盘', notice + warn + tableHtml + summaryHtml, '确认', async values => {
        const sizeGB = Number(values.sizeGB);
        if (!Number.isInteger(sizeGB) || sizeGB < minTarget || sizeGB > 4096 || sizeGB % 100 !== 0) {
          throw new Error(`目标容量需为 100 的整数倍，且在 ${minTarget}–4096 GB 之间`);
        }
        const res = await api(`/instances/${id}/data-disk`, 'POST', { sizeGB, requestId: reqKey });
        dialog.close();
    flash(res.diskIoStatus === 'pending' ? '数据盘配置已保存，完整关机再开机后生效' :
      res.action === 'resized' ? `数据盘已扩容至 ${sizeGB}GB` : `已挂载 ${sizeGB}GB 数据盘（请在系统内初始化挂载）`);
        await render({ preserveScroll: true });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      const sizeInput = dialog.querySelector('[name="sizeGB"]');
      const updatePrice = () => {
        const raw = Number(sizeInput?.value || minTarget);
        const valid = Number.isFinite(raw) ? Math.min(4096, Math.max(minTarget, Math.round(raw / 100) * 100)) : minTarget;
        const deltaGB = Math.max(100, valid - curData);
        const deltaMonthly = Math.trunc(deltaGB / 100) * unitPer100;
        const charge = deltaMonthly > 0 ? Math.max(1, Math.round(deltaMonthly * ratio)) : 0;
        const nowEl = dialog.querySelector('#dd-charge-now');
        const nextEl = dialog.querySelector('#dd-next-monthly');
        const deltaEl = dialog.querySelector('#dd-monthly-delta');
        if (nowEl) nowEl.textContent = formatMoney(charge);
        if (nextEl) nextEl.textContent = `${formatMoney(Number(item.monthlyPrice || 0) + deltaMonthly)} / 月`;
        if (deltaEl) deltaEl.textContent = `+${formatMoney(deltaMonthly)} / 月`;
      };
      dialog.querySelectorAll('[data-dd-step]').forEach(stepBtn => stepBtn.addEventListener('click', () => {
        const step = Number(stepBtn.dataset.ddStep || 0);
        const curVal = Number(sizeInput?.value || minTarget);
        const next = Math.min(4096, Math.max(minTarget, Math.round((curVal + step) / 100) * 100));
        if (sizeInput) sizeInput.value = String(next);
        updatePrice();
      }));
      sizeInput?.addEventListener('input', updatePrice);
      updatePrice();
    }));
    document.querySelectorAll('[data-reinstall]').forEach(btnEl => btnEl.addEventListener('click', async () => {
      const choices = item.product?.images?.filter(Boolean) || [];
      if (!choices.length && item.image) choices.push(item.image);
      const sshKeys = await api('/security/ssh-keys').catch(() => []);
      const groupList = [...new Set(choices.map(imageGroup))];
      const currentImage = choices.includes(item.image) ? item.image : (choices[0] || '');
      const curGroup = imageGroup(currentImage);
      const notice = zNoticeCard('重装系统注意事项', [
        '重装系统会清除系统盘上的所有数据，包括操作系统、已安装的软件和系统设置。',
        '检测到附加数据盘时会阻止重装。',
      ], 'info');
      const snapWarn = zNoticeCard('如果该实例有已创建的快照，重装系统可能会导致快照失效，请提前备份。', [], 'danger');
      const versionsFor = grp => choices.filter(c => imageGroup(c) === grp);
      const body = notice + snapWarn
        + field('镜像', osSelectHtml('imgGroup', groupList, curGroup))
        + field('版本', select('image', versionsFor(curGroup), currentImage))
        + `<div class="z-modal-field"><span class="z-modal-label">登录方式</span><div class="radio-row"><label><input type="radio" name="reinstallAuth" value="password" checked> 密码</label><label><input type="radio" name="reinstallAuth" value="ssh"${sshKeys.length ? '' : ' disabled'}> SSH 密钥${sshKeys.length ? '' : '（未配置）'}</label></div></div>`
        + `<div data-reinstall-pwd-wrap><div class="z-modal-field"><span class="z-modal-label">登录密码 ${zTipIcon('10-128 位；留空则沿用原密码或随机生成')}</span><div class="z-pwd-gen-group"><div class="password-input-wrap"><input name="reinstallPassword" type="password" placeholder="留空沿用当前密码" minlength="10" maxlength="128" autocomplete="new-password"><button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div><button type="button" class="btn primary z-pwd-gen-btn" data-fill-gen-pwd="reinstallPassword">${icon('copy')}<span>自动生成密码</span></button></div></div></div>`
        + `<div data-reinstall-ssh-wrap hidden>${field('选择 SSH 密钥', select('sshKeyId', sshKeys.map(k => [String(k.id), k.name]), sshKeys[0] ? String(sshKeys[0].id) : '', '请选择 SSH 密钥'))}</div>`
        + field('输入 REINSTALL 确认重装', input('confirmText', { required: true, placeholder: '输入 REINSTALL 确认' }));

      modal('重装系统', body, '确认', async values => {
        if (String(values.confirmText || '').trim().toUpperCase() !== 'REINSTALL') throw new Error('请输入 REINSTALL 确认重装系统');
        const payload = { image: values.image || item.image };
        if (values.reinstallAuth === 'ssh' && values.sshKeyId) payload.sshKeyId = Number(values.sshKeyId);
        else if (values.reinstallPassword) payload.password = values.reinstallPassword;
        await api(`/instances/${id}/reinstall`, 'POST', payload);
        dialog.close(); flash('系统重装已完成'); await render();
      }, { draft: false });
      dialog.classList.add('wizard-dialog');

      const grpSel = dialog.querySelector('[name="imgGroup"]');
      const verSel = dialog.querySelector('[name="image"]');
      grpSel?.addEventListener('change', () => {
        const list = versionsFor(grpSel.value);
        if (verSel) verSel.innerHTML = list.map(v => `<option value="${e(v)}">${e(v)}</option>`).join('');
      });
      const pwdWrap = dialog.querySelector('[data-reinstall-pwd-wrap]');
      const sshWrap = dialog.querySelector('[data-reinstall-ssh-wrap]');
      dialog.querySelectorAll('[name="reinstallAuth"]').forEach(r => r.addEventListener('change', () => {
        const isSsh = dialog.querySelector('[name="reinstallAuth"]:checked')?.value === 'ssh';
        if (pwdWrap) pwdWrap.hidden = isSsh;
        if (sshWrap) sshWrap.hidden = !isSsh;
      }));
    }));
    document.querySelector('[data-sg-refresh]')?.addEventListener('click', () => runAction(document.querySelector('[data-sg-refresh]'), async () => {
      await render({ preserveScroll: true });
      flash('安全组列表已刷新');
    }));
    document.querySelector('[data-sg-join]')?.addEventListener('click', async () => {
      const sel = document.querySelector('[name="sgSelectId"]');
      const gid = Number(sel?.value || 0);
      if (!gid) { flash('请先选择要加入的安全组', true); return; }
      const targetName = sgList.find(g => Number(g.id) === gid)?.name || `#${gid}`;
      localAction('提示', `您确定将实例加入安全组 ${targetName} 吗？`, async () => {
        const updated = await api(`/instances/${id}/security-group`, 'POST', { groupId: gid });
        const synced = updated.firewallSyncStatus === 'synced';
        dialog.close();
        flash(synced ? '安全组已绑定并同步' : (updated.firewallSyncError || '安全组已绑定，等待节点同步'), !synced);
        await render({ preserveScroll: true });
      });
    });
    document.querySelector('[data-sg-unbind]')?.addEventListener('click', () => localAction(
      '提示', '确定从安全组中移除该实例吗？',
      async () => {
        await api(`/instances/${id}/security-group`, 'POST', { groupId: null });
        dialog.close(); flash('已解除安全组关联'); await render();
      }
    ));
    document.querySelectorAll('[data-firewall-sync]').forEach(btnEl => btnEl.addEventListener('click', () => runAction(btnEl, async () => {
      try {
        await api(`/instances/${id}/firewall/sync`, 'POST', {});
        flash('安全组规则已同步');
      } finally { await render({ preserveScroll: true }); }
    })));
    const openAddIpModal = (ipKind) => {
      const isV6 = ipKind === 'ipv6';
      const unitMonthly = Number(item.product?.addonPrices?.[isV6 ? 'ipv6' : 'ipv4'] ?? 0);
      const remainMs = Math.max(0, Date.parse(item.expiresAt || '') - Date.now());
      const ratio = Math.min(1, Math.max(0.05, remainMs / (30 * 86400000)));
      const notice = zNoticeCard('新增 IP 计费说明', [
        `将自动从节点「${isV6 ? 'IPv6 地址库' : '独立公网 IPv4 地址池'}」分配地址并配置到实例网卡。`,
        '新增费用按当前计费周期剩余天数折算，下周期续费按新增后总月价计算。',
      ], 'info');
      const summary = `<div class="z-ip-price-line"><span>所需费用：<strong id="ip-charge-now">—</strong></span><span class="muted">|</span><span>下周期续费：<strong id="ip-next-monthly">—</strong></span></div>`;
      modal('添加 IP 地址', notice + summary, '确认', async () => {
        const res = await api(`/instances/${id}/${ipKind}`, 'POST', { count: 1 });
        dialog.close(); flash(`已自动分配 ${isV6 ? 'IPv6' : 'IPv4'}：${(res.added || []).join(', ')}`); await render({ preserveScroll: true });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      const charge = unitMonthly > 0 ? Math.max(1, Math.round(unitMonthly * ratio)) : 0;
      const nowEl = dialog.querySelector('#ip-charge-now');
      const nextEl = dialog.querySelector('#ip-next-monthly');
      if (nowEl) nowEl.textContent = formatMoney(charge);
      if (nextEl) nextEl.textContent = formatMoney(Number(item.monthlyPrice || 0) + unitMonthly) + ' / 月';
    };
    document.querySelector('[data-add-ipv4]')?.addEventListener('click', () => openAddIpModal('ipv4'));
    document.querySelector('[data-add-ipv6]')?.addEventListener('click', () => openAddIpModal('ipv6'));
    document.querySelector('[data-switch-dedicated]')?.addEventListener('click', () => localAction(
      '切换为独立公网 IP 模式',
      '切换后将从节点公网池自动分配独立 IPv4、切换网卡至公网直连，并自动清理该实例现有的 NAT 端口映射规则。是否确认切换？',
      async () => {
        const res = await api(`/instances/${id}/network-mode`, 'POST', { networkMode: 'dedicated' });
        dialog.close(); flash(`已切换为独立 IP 模式（${res.instance?.ipv4 || ''}）`); await render();
      }
    ));
    const natRoot = document.querySelector('#instance-nat');
    if (natRoot) {
      const updateNatTable = refreshableTable(natRoot);
      const renderNatTable = async () => {
        const nat = await api(`/instances/${id}/nat-rules`);
        if (!natRoot.isConnected) return;
        const natRules = nat.rules || [];
        const maxNatRules = Number(nat.maxRules ?? 10);
        const natQuotaEl = document.querySelector('#nat-quota-text');
        if (natQuotaEl) natQuotaEl.textContent = `${natRules.length} / ${maxNatRules === 0 ? '不限' : maxNatRules}`;
        const natAddBtn = document.querySelector('[data-nat-add]');
        if (natAddBtn) {
          const full = maxNatRules > 0 && natRules.length >= maxNatRules;
          natAddBtn.disabled = full;
          natAddBtn.innerHTML = full ? '已达上限' : `${icon('plus')}新增端口映射`;
        }
        updateNatTable({
          simple: true,
          columns: ['公网地址', '私网地址', '协议', '状态', '操作'],
          rows: natRules.map(rule => record(rule, [e(`${rule.publicIp}:${rule.publicPort}`), e(`${rule.privateIp}:${rule.privatePort}`), e(rule.protocol.toUpperCase()), statusBadge(rule.status), btn('删除', 'text-btn danger', `data-nat-delete="${rule.id}"`)])),
          emptyMarkup: '<span class="muted">暂无数据</span>',
        });
      };
      await renderNatTable();
      natRoot.addEventListener('click', event => {
        const delBtn = event.target.closest?.('[data-nat-delete]');
        if (!delBtn) return;
        localAction('删除端口映射', '删除后公网端口将立即释放。', async () => {
          await api(`/instances/${id}/nat-rules/${delBtn.dataset.natDelete}`, 'DELETE');
          dialog.close();
          flash('端口映射已删除');
          await renderNatTable();
        });
      });
      document.querySelector('[data-nat-add]')?.addEventListener('click', () => modal('新增端口映射', field('公网端口', input('publicPort', { type: 'number', min: 1, max: 65535, placeholder: '留空自动分配' })) + field('私网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22, required: true })) + field('协议', select('protocol', [['tcp', 'TCP'], ['udp', 'UDP']], 'tcp')), '保存', async values => {
        await api(`/instances/${id}/nat-rules`, 'POST', { publicPort: values.publicPort ? Number(values.publicPort) : null, privatePort: Number(values.privatePort), protocol: values.protocol });
        dialog.close();
        flash('端口映射已创建');
        await renderNatTable();
      }));
    }
    let renderBackupTable = null;
    const taskRoot = document.querySelector('#instance-task-list');
    const taskTypeMap = {
      backup_create: '创建备份',
      backup_upload: '上传云端备份',
      backup_restore: '恢复备份',
      backup_delete: '删除备份',
      snapshot_create: '创建快照',
      snapshot_rollback: '回滚快照',
      snapshot_delete: '删除快照',
    };
    const snapshotRoot = document.querySelector('#snapshot-list');
    const updateSnapshotTable = refreshableTable(snapshotRoot);
    const updateTaskTable = refreshableTable(taskRoot);
    const renderSnapshotTable = createPollingRefresh(snapshotRoot, async () => {
      const snapshotData = await api(`/instances/${id}/snapshots`);
      if (!snapshotRoot.isConnected) return;
      const snaps = snapshotData.snapshots || [];
      const maxSnaps = Number(snapshotData.maxSnapshots ?? 5);
      const snapQuotaEl = document.querySelector('#snapshot-quota-text');
      if (snapQuotaEl) snapQuotaEl.textContent = `${snaps.length} / ${maxSnaps === 0 ? '不限' : maxSnaps}`;
      const snapSubmitControl = document.querySelector('#z-snapshot-submit-control');
      if (snapSubmitControl) snapSubmitControl.disabled = maxSnaps > 0 && snaps.length >= maxSnaps;
      updateSnapshotTable(snapshotTable(snaps, { managed: true }));
    });
    let snapshotTaskRevision;
    const activeTask = task => task.status === 'pending' || task.status === 'running';
    const renderTaskTable = createPollingRefresh(taskRoot, async () => {
      const data = await api(`/instances/${id}/tasks`);
      if (!taskRoot.isConnected) return;
      const tasks = data.tasks || [];
      updateTaskTable({
        simple: true,
        columns: ['任务 ID', '类型', '对象', '状态', '进度 / 说明', '创建时间', '操作'],
        rows: tasks.map(t => {
          const badgeTone = t.status === 'completed' ? 'active' : t.status === 'failed' ? 'pending' : t.status === 'cancelled' ? 'cancelled' : t.status === 'running' ? 'warning' : 'pending';
          const statusLabel = t.status === 'pending' ? '排队中' : t.status === 'running' ? '执行中' : t.status === 'completed' ? '已完成' : t.status === 'cancelled' ? '已取消' : '失败';
          const detailCell = t.error
            ? `<span class="negative">${e(t.error)}</span>`
            : (jobProgressHtml(t) || '<span class="muted">—</span>');
          const actionCell = t.status === 'pending'
            ? btn('取消任务', 'text-btn danger', `data-cancel-task="${t.id}"`)
            : '<span class="muted">—</span>';
          return record(t, [
            '#' + t.id,
            e(taskTypeMap[t.type] || t.type),
            e(t.targetName || '—'),
            statusBadge(badgeTone, statusLabel),
            detailCell,
            date(t.createdAt),
            actionCell,
          ]);
        }),
        emptyMarkup: '<span class="muted">暂无任务</span>'
      });
      // Avoid calling the node's snapshot API while only backup uploads are progressing.
      const snapshotTasks = tasks.filter(t => t.type?.startsWith('snapshot_') || t.type === 'backup_restore');
      const revision = snapshotTasks.map(t => `${t.id}:${t.status}`).join(',');
      if (revision !== snapshotTaskRevision || snapshotTasks.some(activeTask)) await renderSnapshotTable();
      snapshotTaskRevision = revision;
      return tasks.some(activeTask);
    });
    if (snapshotRoot) {
      if (!taskRoot) await renderSnapshotTable();
      setupForm('#z-snapshot-inline-form', async (values, form) => {
        const res = await api(`/instances/${id}/snapshots`, 'POST', { name: values.name, description: values.description || '', vmstate: values.vmstate === 'on' });
        form.reset();
        if (res?.queued) {
          flash(`当前实例有任务进行中，快照创建已自动排队（任务 #${res.job?.id || '—'}）`);
          await renderTaskTable();
        } else {
          flash('快照已创建');
          await renderSnapshotTable();
          await renderTaskTable();
        }
      });
      snapshotRoot.addEventListener('click', event => {
        const rbBtn = event.target.closest?.('[data-snapshot-rollback]');
        if (rbBtn) {
          localAction('提示', `确认恢复到快照 ${rbBtn.dataset.snapshotRollback} 吗？恢复到选定的快照将会覆盖您云服务器上的现有数据，请确保在操作前已经保存所有重要信息。`, async () => {
            const res = await api(`/instances/${id}/snapshots/${encodeURIComponent(rbBtn.dataset.snapshotRollback)}/rollback`, 'POST', {});
            dialog.close();
            flash(res?.queued ? `快照回滚已自动排队（任务 #${res.job?.id || '—'}）` : '快照回滚已完成');
            await renderSnapshotTable();
            await renderTaskTable();
          });
          return;
        }
        const delBtn = event.target.closest?.('[data-snapshot-delete]');
        if (delBtn) {
          localAction('提示', `确认要删除快照 ${delBtn.dataset.snapshotDelete} 吗？删除后，该快照将被永久移除且无法恢复，请谨慎操作。`, async () => {
            const res = await api(`/instances/${id}/snapshots/${encodeURIComponent(delBtn.dataset.snapshotDelete)}`, 'DELETE');
            dialog.close();
            flash(res?.queued ? `快照删除已自动排队（任务 #${res.job?.id || '—'}）` : '快照已删除');
            await renderSnapshotTable();
            await renderTaskTable();
          });
        }
      });
    }
    if (taskRoot) {
      await renderTaskTable();
      taskRoot.addEventListener('click', event => {
        const cancelBtn = event.target.closest?.('[data-cancel-task]');
        if (!cancelBtn) return;
        const jobId = cancelBtn.dataset.cancelTask;
        localAction('取消排队任务', `确定取消尚未执行的任务 #${jobId} 吗？`, async () => {
          await api(`/instances/${id}/tasks/${jobId}/cancel`, 'POST', {});
          dialog.close();
          flash(`任务 #${jobId} 已取消`);
          await renderTaskTable();
          await renderBackupTable?.();
        });
      });
    }
    const backupRoot = document.querySelector('#backup-list');
    if (backupRoot) {
      const modeLabel = mode => ({ local: '本地', cloud: '远程云端', local_staging_cloud: '暂存+云端' }[mode] || mode);
      const backupStatus = backup => statusBadge(backup.status) + (backup.errorMessage ? `<div class="muted">${e(backup.errorMessage)}</div>` : '');
      const ACTIVE_BK = new Set(['queued', 'running', 'uploading', 'restoring', 'deleting']);
      const updateBackupTable = refreshableTable(backupRoot);
      renderBackupTable = createPollingRefresh(backupRoot, async () => {
        const backupData = await api(`/instances/${id}/backups`);
        if (!backupRoot.isConnected) return;
        const backups = backupData.backups || [];
        const activeBackups = backups.filter(b => b.status !== 'deleted');
        const maxBackups = Number(backupData.maxBackups ?? 3);
        const bkQuotaEl = document.querySelector('#backup-quota-text');
        if (bkQuotaEl) bkQuotaEl.textContent = `${activeBackups.length} / ${maxBackups === 0 ? '不限' : maxBackups}`;
        const bkSubmit = document.querySelector('#z-backup-submit');
        if (bkSubmit) {
          const full = maxBackups > 0 && activeBackups.length >= maxBackups;
          bkSubmit.disabled = full;
          bkSubmit.textContent = full ? '已达上限' : '立即备份';
        }
        updateBackupTable({
          simple: true,
          columns: ['名称', '模式', '状态', '进度', '创建时间', '操作'],
          rows: backups.map(backup => record(backup, [
            e(backup.name), e(modeLabel(backup.storageMode)), backupStatus(backup), backupProgressHtml(backup), date(backup.createdAt),
            `<span class="action-row" style="margin-top:0">${backup.status === 'failed' ? btn('重试','text-btn',`data-backup-retry="${backup.id}"`) : ''}${backup.status === 'completed' ? btn('恢复','text-btn',`data-backup-restore="${backup.id}"`, 'refresh') : ''}${backup.status !== 'deleted' ? btn('删除','text-btn danger',`data-backup-delete="${backup.id}"`) : ''}</span>`
          ])),
          emptyMarkup: '<span class="muted">暂无数据</span>'
        });
        return backups.some(b => ACTIVE_BK.has(b.status));
      });
      await renderBackupTable();
      backupRoot.addEventListener('click', async event => {
        const retryBtn = event.target.closest?.('[data-backup-retry]');
        if (retryBtn) {
          await runAction(retryBtn, async () => {
            const result = await api(`/instances/${id}/backups/${retryBtn.dataset.backupRetry}/retry`, 'POST', {});
            flash(`已重新排队（任务 #${result.job?.id || '—'}）`);
            await renderBackupTable();
            await renderTaskTable();
          });
          return;
        }
        const restoreBtn = event.target.closest?.('[data-backup-restore]');
        if (restoreBtn) {
          localAction('提示', '确认恢复到选定的备份副本吗？恢复到选定的备份副本将会覆盖您云服务器上的现有数据和现有快照，无法恢复，请确保在操作前已经保存所有重要信息。', async () => {
            const result = await api(`/instances/${id}/backups/${restoreBtn.dataset.backupRestore}/restore`, 'POST', {});
            dialog.close();
            flash(`恢复任务已排队（任务 #${result.job?.id || '—'}）`);
            await renderBackupTable();
            await renderTaskTable();
          });
          return;
        }
        const delBtn = event.target.closest?.('[data-backup-delete]');
        if (delBtn) {
          localAction('提示', '确认要删除该备份副本吗？删除后，该备份将被永久移除（含本地暂存与云端文件）且无法恢复，请谨慎操作。', async () => {
            const result = await api(`/instances/${id}/backups/${delBtn.dataset.backupDelete}`, 'DELETE');
            dialog.close();
            flash(`删除任务已排队（任务 #${result.job?.id || '—'}）`);
            await renderBackupTable();
            await renderTaskTable();
          });
        }
      });
      setupForm('#z-backup-inline-form', async values => {
        const result = await api(`/instances/${id}/backups`, 'POST', { name: values.name || undefined });
        flash(result.queued ? `当前实例有任务进行中，备份已自动排队（任务 #${result.job?.id || '—'}）` : `备份任务已排队（任务 #${result.job?.id || '—'}）`);
        await renderBackupTable();
        await renderTaskTable();
      });
    }
    document.querySelectorAll('[data-rescue]').forEach(btnEl => btnEl.addEventListener('click', () => {
      if (item.rescueMode) {
        const exitNotice = zNoticeCard('退出救援模式说明', [
          ...(item.rescueRecoveryPending ? ['上次切换未完成，此操作会尝试恢复。'] : []),
          '将卸载救援光盘、恢复原引导设置并自动启动实例。',
        ], 'info');
        modal('退出救援模式', exitNotice, '确认退出并重启', async (_values, form) => {
          const sub = form?.querySelector?.('[type="submit"]');
          if (sub) sub.dataset.loadingText = '正在退出并重启...';
          await api(`/instances/${id}/rescue`, 'POST', { mode: 'exit' });
          dialog.close(); flash('已退出救援模式，实例已重启恢复正常引导'); await render();
        }, { draft: false });
        dialog.classList.add('wizard-dialog');
        return;
      }
      const notice = zNoticeCard('救援模式注意事项', [
        '救援模式提供一个独立的最小化系统环境，用于诊断和修复问题。',
        '确认后将挂载救援镜像并自动重启实例从救援环境引导。',
        '操作完成后再次点击「退出救援模式」，恢复原引导设置。',
      ], 'info');
      const isWinImg = matchOsIcon(item.image) === 'Windows';
      const defaultOs = isWinImg ? 'windows' : 'linux';
      const linuxGraphic = osIconImage('Linux', 20, 'os-opt-img');
      const winGraphic = osIconImage('Windows', 20, 'os-opt-img');
      const osPickerHtml = `<div class="z-modal-field"><span class="z-modal-label">救援模式镜像</span><select name="osType" class="os-select z-full-select" aria-label="救援模式镜像"><button type="button"><selectedcontent></selectedcontent></button><option value="linux" ${defaultOs === 'linux' ? 'selected' : ''}>${linuxGraphic}<span>Linux 救援镜像（SystemRescue / Alpine）</span></option><option value="windows" ${defaultOs === 'windows' ? 'selected' : ''}>${winGraphic}<span>Windows PE 救援镜像（WePE）</span></option></select></div>`;
      modal('进入救援模式', notice + osPickerHtml, '确认进入并重启', async (values, form) => {
        const sub = form?.querySelector?.('[type="submit"]');
        if (sub) sub.dataset.loadingText = '正在挂载并重启...';
        await api(`/instances/${id}/rescue`, 'POST', { mode: 'enter', osType: values.osType || defaultOs });
        dialog.close(); flash('已进入救援模式并自动重启，请通过 VNC 控制台连接'); await render();
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
    }));
  });
}
async function ticketDetail(id) {
  const item = await api(`/tickets/${id}`);
  return view('工单详情', pageHead(item.title, link('/tickets','返回工单','secondary')) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>工单信息</h2></div>${zPanel([
    ['工单编号', `#${item.id} / ${e(item.category)}`],
    ['当前状态', statusBadge(item.status)],
    ['优先级', e(ticketPriorityLabel(item.priority))],
    ['SLA 截止', date(item.slaDueAt)],
    ...(item.instanceId ? [['关联产品', aId(`/cloud-servers/server?id=${item.instanceId}`, item.instanceId)]] : [])
  ])}</section><section class="z-section-block"><div class="z-section-head"><h2>沟通记录</h2></div><div class="z-box" style="padding:16px"><div class="thread" style="margin-top:0">${item.messages.map(message => `<article><strong>${message.author === 'admin' ? '平台运营' : '客户'}</strong><small>${date(message.createdAt)}</small><p data-i18n-skip>${e(message.content)}</p></article>`).join('')}</div>${item.status === 'open' ? `<form id="reply-form" style="margin-top:16px">${field('回复',area('content','输入回复内容'))}<div class="form-actions">${btn('关闭工单','secondary','data-ticket-close')}<button class="btn primary" type="submit">回复</button></div><p class="form-error" role="alert"></p></form>` : ''}</div></section></div>`, () => {
    setupForm('#reply-form',async values=>{await api(`/tickets/${id}/replies`,'POST',values); await render();});
    document.querySelector('[data-ticket-close]')?.addEventListener('click',()=>localAction('关闭工单','关闭后的工单将停止接收回复。', async()=>{await api(`/tickets/${id}/close`,'POST',{});dialog.close();await render();}));
  });
}
async function noticeDetail(id) {
  const item = await api(`/notices/${id}`);
  return view('公告详情', pageHead('公告详情',link('/notices','返回公告','secondary')) + tile(item.title,`<small>${date(item.createdAt)}</small><p class="prose">${e(item.content)}</p>`));
}
const serviceState = row => row.status === 'active' && Date.parse(row.expiresAt) <= Date.now() ? 'expired' : row.status;
const adminTab = (section, spec) => list({ ...spec, navigation:adminNav(section) });
const ipPoolStatuses = { available: '可用', reserved: '已预留', allocated: '已分配', cooldown: '冷却中', disabled: '已停用' };
const selectedIpPoolNode = () => new URLSearchParams(location.search).get('node') || '';
function setIpPoolNode(nodeId) {
  if (selectedIpPoolNode() === nodeId) return;
  const url = new URL(location.href);
  if (nodeId) url.searchParams.set('node', nodeId);
  else url.searchParams.delete('node');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}
async function adminIpPoolPage(section) {
  const ipv6 = section === 'ipv6-pool';
  const data = await api(ipv6 ? '/admin/ip-addresses?pool=ipv6' : '/admin/ip-addresses');
  let addresses = (data.addresses || []).filter(row => (row.poolType === 'ipv6') === ipv6);
  const nodes = new Map((data.nodes || []).map(({ id, name }) => [id, name || id]));
  const counts = new Map();
  const recalculateCounts = () => {
    counts.clear();
    for (const { nodeId } of addresses) {
      if (!nodes.has(nodeId)) nodes.set(nodeId, nodeId);
      counts.set(nodeId, (counts.get(nodeId) || 0) + 1);
    }
  };
  recalculateCounts();
  const nodeLabel = id => nodes.get(id) === id ? id : `${nodes.get(id)} · ${id}`;
  const nodeOption = id => id ? `${nodeLabel(id)}（${counts.get(id) || 0}）` : `全部节点（${addresses.length}）`;
  const poolSummary = () => `全库 IPv6 · 可用 ${addresses.filter(row => row.status === 'available').length} 个 · 已分配或预留 ${addresses.filter(row => ['allocated', 'reserved'].includes(row.status)).length} 个`;
  const makeRows = () => addresses.map(row => {
    const nodeName = nodes.get(row.nodeId);
    return record({ ...row, nodeName }, [
      ipv6 ? `<span class="z-ip-pill">${e(row.ip)}</span>` : e(row.ip),
      e(nodeLabel(row.nodeId)),
      ipv6 ? `/${e(row.prefix || 64)}` : row.poolType === 'public' ? '独立公网' : 'NAT',
      e(row.gateway || '—'),
      ...(ipv6 ? [e(row.bridgeOverride || '跟随节点 IPv6 网桥')] : []),
      statusBadge(row.status === 'available' ? 'active' : row.status === 'disabled' ? 'pending' : 'warning', ipPoolStatuses[row.status] || row.status),
      row.instanceId ? '实例 #' + row.instanceId : '—',
      row.status === 'available' ? btn('删除', 'text-btn danger', `data-delete-ip="${e(row.id)}"`) : '—'
    ]);
  });
  const rows = makeRows();
  const replaceAddressRows = (root, replaceRows, nextAddresses) => {
    if (!root.isConnected) return;
    addresses = nextAddresses.filter(row => (row.poolType === 'ipv6') === ipv6);
    recalculateCounts();
    replaceRows(makeRows());
    const nodeSelect = root.querySelector('.filters select[name="nodeId"]');
    if (nodeSelect) {
      const existing = new Set();
      for (const option of nodeSelect.options) {
        option.textContent = nodeOption(option.value);
        existing.add(option.value);
      }
      for (const id of nodes.keys()) if (!existing.has(id)) nodeSelect.add(new Option(nodeOption(id), id));
    }
    const summary = document.querySelector('[data-ip-pool-summary]');
    if (summary && ipv6) summary.textContent = poolSummary();
  };
  return adminTab(section, {
    title: ipv6 ? 'IPv6 地址库' : 'IP 地址池',
    action: ipv6 ? btn('批量导入 IPv6', 'primary', 'data-import-ipv6', 'plus') : btn('导入地址', 'primary', 'data-import-ip', 'plus'),
    afterNavigation: ipv6 ? alertBox(`<span data-ip-pool-summary>${poolSummary()}</span>`) : '',
    placeholder: '搜索 IP 或节点',
    tableClass: 'ip-pool-table',
    columns: ipv6 ? ['IPv6 地址', '节点', '前缀', '网关', '网桥', '状态', '归属', '操作'] : ['IP 地址', '节点', '池类型', '网关', '状态', '归属', '操作'],
    filters: [
      { ...filters('nodeId', nodeOption(''), Array.from(nodes.keys(), id => [id, nodeOption(id)])), selectedContent: true },
      filters('status', '全部状态', Object.entries(ipPoolStatuses))
    ],
    rows,
    emptyMarkup: empty(ipv6 ? '暂无 IPv6 地址' : '暂无 IP 地址', '', '', 'network'),
    afterMount(root, replaceRows) {
      const nodeSelect = root.querySelector('.filters select[name="nodeId"]');
      if (nodeSelect) {
        const selected = selectedIpPoolNode();
        if (nodes.has(selected)) {
          nodeSelect.value = selected;
          nodeSelect.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (selected) setIpPoolNode('');
        nodeSelect.addEventListener('change', () => setIpPoolNode(nodeSelect.value));
        nodeSelect.form.addEventListener('reset', () => setIpPoolNode(''));
      }
      root.addEventListener('click', event => {
        const importButton = event.target.closest('[data-import-ip], [data-import-ipv6]');
        if (importButton) {
          void ipImportModalWithPool(ipv6 ? 'ipv6' : 'nat', created => replaceAddressRows(root, replaceRows, [...addresses, ...created]), data.nodes)
            .catch(error => flash(error.message, true));
          return;
        }
        const deleteButton = event.target.closest('[data-delete-ip]');
        if (!deleteButton) return;
        localAction('删除 IP 地址', '仅未分配地址可以删除。', async () => {
          const { id } = await api('/admin/ip-addresses/' + deleteButton.dataset.deleteIp, 'DELETE');
          dialog.close();
          replaceAddressRows(root, replaceRows, addresses.filter(row => row.id !== id));
          flash('IP 地址已删除');
        });
      });
    }
  });
}
const userVmsPath = userId => `/admin/users/${userId}/instances`;
const canManageUserVms = user => user.role !== 'super_admin' || session.user?.role === 'super_admin';
const vmAccountLabel = user => `${user.username || user.name} (#${user.id})`;
async function adminUserVmsPage(userId) {
  const { owner, instances } = await api(userVmsPath(userId));
  const base = userVmsPath(owner.id);
  return adminTab('users', {
    title: `虚拟机 · ${vmAccountLabel(owner)}`,
    action: link('/admin/users', '返回用户列表', 'secondary'),
    actionInHead: true,
    placeholder: '搜索实例 ID、VMID、名称、节点或 IP',
    columns: ['实例', '节点 / VMID', '规格', 'IP 地址', '状态', '到期时间', '操作'],
    orderBy: { 0: r => r.id, 5: r => Date.parse(r.expiresAt) },
    rows: instances.map(row => {
      const path = `${base}/${row.id}`;
      const detail = `${instancesLink(row)}&owner=${owner.id}`;
      return record(row, [
        `<strong>${e(row.name)}</strong><small>#${row.id}</small>`,
        e([row.nodeName, row.vmid ? '#' + row.vmid : ''].filter(Boolean).join(' / ') || '—'),
        row.cpu ? `${e(row.cpu)} vCPU / ${e(row.memory)} GB / ${e(row.disk)} GB` : '—',
        [row.ip, row.ipv6].filter(Boolean).map(e).join('<br>') || '—',
        statusBadge(serviceState(row)),
        date(row.expiresAt),
        link(detail, '查看详情', 'text-btn')
          + btn('修改', 'text-btn', `data-user-vm-edit="${e(path)}"`)
          + (row.diskIoAvailable ? diskIoButton(row.id) : '')
          + btn('转移', 'text-btn', `data-user-vm-transfer="${e(path)}"`),
      ]);
    }),
    emptyMarkup: empty('该用户名下暂无虚拟机', '', '', 'server'),
  });
}
async function adminPage(section = 'overview') {
  if (!adminSections.some(([key]) => key === section)) return view('页面不存在',pageHead('页面不存在')+empty('找不到这个栏目','',link('/admin','返回平台管理','primary')));
  if (section === 'vms') {
    const inventory = await api('/admin/pve/inventory');
    const nodes = inventory.nodes || [];
    const allVms = inventory.vms || [];
    const isTemplateVm = vm => Boolean(vm.template || (Array.isArray(vm.templateAliases) && vm.templateAliases.length > 0));
    const templates = allVms.filter(isTemplateVm);
    const vms = allVms.filter(vm => !isTemplateVm(vm));
    const runningCount = vms.filter(vm => vm.status === 'running').length;
    const boundCount = vms.filter(vm => vm.instanceId).length;
    const infraCount = vms.filter(vm => vm.infraId).length;
    const failed = nodes.filter(node => !node.ok).map(node => `${node.nodeName}: ${node.error}`).join('；');
    const summaryCard = tile('全平台虚拟机总览', info([
      ['在线节点', `${nodes.filter(n => n.ok).length} / ${nodes.length}`],
      ['实例虚拟机', vms.length],
      ['运行中 / 已停止', `${runningCount} / ${vms.length - runningCount}`],
      ['实例 / 基础设施 / 未认领', `${boundCount} / ${infraCount} / ${vms.length - boundCount - infraCount}`],
      ['模板镜像 (Template)', `${templates.length} 个`],
    ]) + (failed ? alertBox(e(`部分节点扫描失败：${failed}`), 'warning') : ''));
    const templateActions = tpl => btn('管理绑定', 'text-btn', `data-components-node="${e(tpl.nodeId)}"`)
      + btn(tpl.template ? '删除模板' : '删除', 'text-btn danger', `data-vm-delete="${e(tpl.nodeId)}:${e(tpl.vmid)}" data-vm-name="${e(tpl.name)}" data-vm-inst="${e(tpl.instanceId || '')}" ${tpl.template ? 'data-vm-template' : ''}`);
    const templateSection = `<section class="tile" style="margin-top:18px"><div class="tile-head"><strong>模板虚拟机（${templates.length}）</strong><span class="muted">已转换为 PVE 模板，专用于克隆开通与重装，不在上方实例虚拟机中混排</span></div>${templates.length ? `<div class="z-box" style="margin:0"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>节点</th><th>VMID</th><th>模板名称</th><th>绑定镜像别名</th><th>规格 (CPU / 内存 / 磁盘)</th><th>状态</th><th>操作</th></tr></thead><tbody>${templates.map(tpl => `<tr><td>${e(tpl.nodeName)}</td><td>#${e(tpl.vmid)}</td><td>${templateOsLabel(tpl.name, tpl.templateAliases)}</td><td>${(tpl.templateAliases || []).length ? (tpl.templateAliases || []).map(a => `<span class="badge success">${e(a)}</span>`).join(' ') : '<span class="muted">未绑定镜像别名</span>'}</td><td>${tpl.cpus} vCPU / ${pveGiB(tpl.maxmem)} GiB / ${pveGiB(tpl.maxdisk)} GiB</td><td>${tpl.template ? statusBadge('info', 'PVE 模板') : statusBadge('warning', '已绑定模板(未转template)')}</td><td>${templateActions(tpl)}</td></tr>`).join('')}</tbody></table></div></div></div>` : '<div class="muted" style="padding:8px 0">当前节点暂无已标记为模板（template=1）的虚拟机</div>'}</section>`;
    const nodeFilters = [...new Set(vms.map(vm => vm.nodeName).filter(Boolean))].map(n => [n, n]);
    return adminTab(section, {
      title: '虚拟机列表',
      selectable: true,
      bulkActions: [
        { value: 'start', label: '批量开机' },
        { value: 'shutdown', label: '批量正常关机' },
        { value: 'stop', label: '批量强制断电' },
        { value: 'reboot', label: '批量重启' },
        { value: 'delete', label: '批量销毁删除' },
      ],
      onBulk: async (action, picked) => {
        if (!picked.length) { flash('请先勾选要操作的虚拟机', true); return; }
        const targets = picked.map(v => ({ nodeId: v.nodeId, vmid: String(v.vmid), name: v.name }));
        if (action === 'delete') {
          modal('批量销毁虚拟机（高危操作）', alertBox(`即将永久销毁 ${targets.length} 台虚拟机（${targets.map(t => '#' + t.vmid).join('、')}）及其磁盘、快照、绑定实例和 NAT/IP，无法恢复！`, 'warning') + field('请输入 DELETE 以确认', input('confirmText', { required: true, placeholder: '输入 DELETE 确认批量删除' })), '确认销毁', async (values, form) => {
            const sub = form?.querySelector?.('[type="submit"]');
            if (sub) sub.dataset.loadingText = '正在批量销毁...';
            if (String(values.confirmText || '').trim().toUpperCase() !== 'DELETE') throw new Error('请输入 DELETE 确认批量删除');
            const res = await api('/admin/pve/vms/batch-delete', 'POST', { targets });
            dialog.close();
            flash(`已销毁 ${res.count} / ${targets.length} 台虚拟机`);
            await render();
          }, { draft: false });
          return;
        }
        const res = await api('/admin/pve/vms/batch-power', 'POST', { action, targets });
        flash(`已对 ${res.count} / ${targets.length} 台虚拟机执行 ${action}`);
        await render();
      },
      action: link('/admin/vms', '刷新列表', 'secondary', 'pulse'),
      afterNavigation: summaryCard,
      afterList: templateSection,
      placeholder: '搜索 VMID、名称、节点、IP 或客户',
      filters: [
        filters('claimStatus', '全部认领状态', [['claimed', '已认领'], ['unclaimed', '未认领']]),
        filters('status', '运行状态', [['running', '运行中'], ['stopped', '已停止']]),
        ...(nodeFilters.length ? [filters('nodeName', '所属节点', nodeFilters)] : []),
      ],
      columns: ['节点', 'VMID', '名称', '状态', '规格 (CPU / 内存 / 磁盘)', '运行时长', '网络 / IP', '归属用户 / 实例', '操作'],
      orderBy: { 0: r => r.nodeName, 1: r => Number(r.vmid), 2: r => r.name, 3: r => r.status, 5: r => Number(r.uptime || 0) },
      rows: vms.map(vm => {
        const claimed = Boolean(vm.instanceId || vm.infraId);
        const up = vm.uptime ? `${Math.floor(vm.uptime / 3600)}h ${Math.floor((vm.uptime % 3600) / 60)}m` : '—';
        const netText = vm.ip ? `${vm.ip}${vm.sshEndpoint && vm.sshEndpoint !== vm.ip + ':22' ? ' · ' + vm.sshEndpoint : ''}` : (vm.bridge || '—');
        const infraRoleMap = { ikuai: '爱快软路由', router: '路由器', gateway: '网关/防火墙', dns: 'DNS', storage: '存储节点', monitor: '监控节点', control: '管控面板', other: '基础设施' };
        const ownerCell = vm.instanceId
          ? `${e(vm.userId ? `${vm.ownerName ? vm.ownerName + ' · ' : '用户 '}#${vm.userId}` : '账户未登记')}<small>实例 #${e(vm.instanceId)}</small>`
          : vm.infraId
            ? `${statusBadge('active', infraRoleMap[vm.infraRole] || '基础设施')}${vm.infraProtected ? ' ' + statusBadge('', '受保护') : ''}`
            : '未认领';
        const actions = [
          btn('查看详情', 'text-btn', `data-vm-detail="${e(vm.nodeId)}:${e(vm.vmid)}" data-vm-instance="${e(vm.instanceId || '')}"`),
          vm.diskIoAvailable ? diskIoButton(vm.instanceId) : '',
          vm.canReassignUser ? btn('重新划归用户', 'text-btn', `data-user-vm-transfer="${e(`${userVmsPath(vm.userId)}/${vm.instanceId}`)}" data-vm-reassign`) : '',
          vm.status === 'running'
            ? btn('关机', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:stop"`) + btn('重启', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:reboot"`)
            : btn('开机', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:start"`),
          claimed ? '' : btn('认领', 'text-btn', `data-claim-node="${e(vm.nodeId)}" data-claim-vmid="${e(vm.vmid)}" data-claim-name="${e(vm.name)}"`),
          vm.infraId ? btn('解除设施', 'text-btn', `data-unclaim-infra="${e(vm.infraId)}" data-infra-name="${e(vm.infraName || vm.name)}"`) : '',
          vm.infraId ? '' : btn('删除', 'text-btn danger', `data-vm-delete="${e(vm.nodeId)}:${e(vm.vmid)}" data-vm-name="${e(vm.name)}" data-vm-inst="${e(vm.instanceId || '')}"`),
        ].filter(Boolean).join('');
        return record({ ...vm, id: `${vm.nodeId}:${vm.vmid}` }, [
          e(vm.nodeName),
          '#' + e(vm.vmid),
          btn(vm.name, 'text-btn', `data-vm-detail="${e(vm.nodeId)}:${e(vm.vmid)}" data-vm-instance="${e(vm.instanceId || '')}"`),
          pvePowerBadge(vm.status),
          `${vm.cpus} vCPU / ${pveGiB(vm.maxmem)} GiB / ${pveGiB(vm.maxdisk)} GiB`,
          e(up),
          e(netText),
          ownerCell,
          actions,
        ], {
          claimStatus: claimed ? 'claimed' : 'unclaimed',
          status: vm.status === 'running' ? 'running' : 'stopped',
          nodeName: vm.nodeName,
          search: `${vm.vmid} ${vm.name} ${vm.nodeName} ${vm.nodeId} ${vm.ip || ''} ${vm.ownerName || ''} ${vm.userId ? '#' + vm.userId : ''} ${vm.instanceName || ''}`,
        });
      }),
      emptyMarkup: empty('暂无虚拟机', '', '', 'server'),
    });
  }
  if (section === 'nodes') {
    const [data, capacities] = await Promise.all([api('/admin/compute-nodes'), api('/admin/capacity')]);
    const capacityMap = new Map((capacities || []).map(row => [row.nodeId, row]));
    const rows = (data.nodes || []).map(node => {
      const cap = capacityMap.get(node.id);
      return record(node, [
        e(node.id), e(node.name), e(node.driverType), e(node.pve?.endpoint || '—'),
        e(node.pve?.nodeName || '—'), e(node.ikuai?.publicHost || '—'),
        cap ? (cap.available.cpu + '/' + cap.capacity.cpu + ' vCPU · ' + Math.floor(cap.available.memoryMB / 1024) + '/' + Math.floor(cap.capacity.memoryMB / 1024) + ' GB') : '未配置',
        `<div class="node-tpl-summary"><small>模板: <code>${e(node.pve?.templateVmid ? '#' + node.pve.templateVmid : '未设')}</code> · 映射 ${Object.keys(node.pve?.imageSources || {}).length} 项</small><small>救援: ${node.pve?.rescueIso ? `<code>${e(String(node.pve.rescueIso).replace(/^[^:]+:iso\//, ''))}</code>` : '未设'} / ${node.pve?.winRescueIso ? `<code>${e(String(node.pve.winRescueIso).replace(/^[^:]+:iso\//, ''))}</code>` : '未设'}</small></div>`,
        `<div class="node-monitor-cell">${statusBadge(node.enabled ? 'active' : 'pending', node.enabled ? '已启用' : '已停用')}${monitorBadge(node)}</div>`,
        btn('编辑', 'text-btn', `data-edit-node="${node.id}"`) + btn('网卡绑定', 'text-btn', `data-binding-node="${node.id}"`) + btn('节点控制', 'text-btn', `data-control-node="${node.id}"`) + btn('模板与组件', 'text-btn', `data-components-node="${node.id}"`) + btn('连通性测试', 'text-btn', `data-test-all="${node.id}"`) + (['pbs','nfs','cifs'].includes(node.backup?.cloudProtocol) ? btn('同步存储', 'text-btn', `data-sync-storage="${node.id}"`) : '') + btn('探测', 'text-btn', `data-discover-node="${node.id}"`) + btn('删除', 'text-btn danger', `data-delete-node="${node.id}"`)
      ]);
    });
    return adminTab(section, {
      title: '计算节点',
      action: btn('添加节点', 'primary', 'data-new-node', 'plus'),
      columns: ['节点 ID', '名称', '驱动', 'PVE 地址', 'PVE 节点名', '公网入口', '剩余容量', '模板与救援摘要', '状态', '操作'],
      rows,
      emptyMarkup: empty('暂无计算节点', '', '', 'server')
    });
  }
  if (section === 'ipam') return adminIpPoolPage(section);
  if (section === 'ipv6-pool') return adminIpPoolPage(section);
  if (section === 'nat') {
    const data = await api('/admin/nat-rules');
    const natRow = row => record(row, [e(row.nodeId), e(row.wanInterface), e(row.publicIp + ':' + row.publicPort), e(row.privateIp + ':' + row.privatePort), e(row.protocol.toUpperCase()), row.instanceId ? '实例 #' + row.instanceId : '—', statusBadge(row.status === 'active' ? 'active' : 'pending', ({ active: '已生效', failed: '失败 · 待核对' })[row.status] || '待同步'), btn('删除', 'text-btn danger', `data-delete-nat="${e(row.id)}"`)]);
    let rows = (data.rules || []).map(natRow);
    return adminTab(section, {
      title: 'NAT 规则', action: btn('添加规则', 'primary', 'data-new-nat', 'plus'), columns: ['节点', 'WAN', '公网入口', '私网目标', '协议', '实例', '状态', '操作'],
      rows, emptyMarkup: empty('暂无 NAT 规则', '', '', 'network'),
      afterMount(root, replaceRows) {
        const refresh = async () => {
          const latest = await api('/admin/nat-rules');
          if (root.isConnected) replaceRows(rows = (latest.rules || []).map(natRow));
        };
        root.addEventListener('click', event => {
          const add = event.target.closest('[data-new-nat]');
          if (add) void runAction(add, () => natRuleModal(add, created => {
            if (root.isConnected) replaceRows(rows = [...rows, natRow(created)]);
          }, refresh), '加载中…');
          const button = event.target.closest('[data-delete-nat]');
          if (!button) return;
          localAction('删除 NAT 规则', '将同步清理节点上的端口映射。', async () => {
            await api('/admin/nat-rules/' + button.dataset.deleteNat, 'DELETE');
            dialog.close();
            if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== button.dataset.deleteNat));
            flash('NAT 规则已删除');
          });
        });
      },
    });
  }
  if (section === 'instances') {
    const rows = await api('/admin/instances');
    return adminTab(section, {
      title:'实例台账', columns:['ID','名称','客户','区域','地址','带宽 / 配额','到期时间','计费状态','PVE 资产','操作'],
      rows: rows.map(row => {
        const natMax = row.effectiveLimits?.maxNatRules;
        const natLabel = row.networkMode === 'dedicated' ? '独立 IP' : (natMax === 0 ? 'NAT 不限' : `NAT ${natMax ?? '—'} 条`);
        const bwLabel = `${row.product?.bandwidth ?? '—'} Mbps · ${natLabel}`;
        return record(row, [`#${row.id}`, e(row.name), `${e(row.ownerName)} #${row.userId}`, e(row.region), e(row.ip || '待登记'), e(bwLabel), date(row.expiresAt), statusBadge(serviceState(row)), row.pve ? e(`${row.pve.node} / ${row.pve.vmid}`) : '—',
          btn('网络与上限', 'text-btn', `data-register-ip="${row.id}"`) + (row.diskIoAvailable ? diskIoButton(row.id) : '')]);
      }),
      emptyMarkup:empty('暂无实例','','','server')
    });
  }
  if (section === 'backups') {
    const readBackups = () => api('/admin/backups');
    const backups = await readBackups();
    const hasActiveBackup = rows => rows.some(row => ['queued', 'running', 'uploading', 'restoring', 'deleting'].includes(row.status));
    const backupRow = row => record(row, [`#${row.id}`, e(row.instanceName || `实例 #${row.instanceId}`), e(row.ownerName || `用户 #${row.userId}`), e(row.storageMode), e(row.cloudProtocol), statusBadge(row.status), backupProgressHtml(row), e(row.cloudLocation || '—'), e(row.errorMessage || '—'), date(row.createdAt), `<span class="action-row">${row.status === 'failed' ? btn('重试','text-btn',`data-admin-backup-retry="${row.id}"`) : ''}${row.status !== 'deleted' ? btn('删除','text-btn danger',`data-admin-backup-delete="${row.id}"`) : ''}</span>`]);
    return adminTab(section, {
      title: '云端备份', columns: ['ID', '实例', '客户', '模式', '协议', '状态', '进度', '云端位置', '错误', '创建时间', '操作'],
      patchCells: true,
      rows: backups.map(backupRow),
      emptyMarkup: empty('暂无备份', '', '', 'cloud'),
      afterMount: (root, replaceRows) => {
        if (!hasActiveBackup(backups)) return;
        const refresh = createPollingRefresh(root, async () => {
          const latest = await readBackups();
          if (!root.isConnected) return false;
          replaceRows(latest.map(backupRow));
          return hasActiveBackup(latest);
        }, 2500, true);
        void refresh().catch(() => {});
      },
    });
  }
  if (section === 'help-docs') return adminHelpDocsPage(section);
  if (section === 'assistant') return adminAssistantPage(section);
  if (section === 'billing-settings') return adminBillingSettingsPage(section);
  if (section === 'reconcile') return adminReconcilePage(section);
  if (section === 'auth-settings') return adminAuthSettingsPage(section);
  if (section === 'branding') return adminBrandingPage(section);
  if (section === 'config') return adminConfigPage(section);
  if (section === 'log-cleanup') return adminLogCleanupPage(section);
  if (section === 'jobs') {
    const data = await api('/admin/jobs');
    const jobs = data.jobs || [];
    const hasActiveJob = jobs.some(j => ['pending', 'running'].includes(j.status));
    const jobRow = job => {
      const legacy = job.type === 'provision_upstream_order';
      const refund = job.targetType === 'order_refund';
      const label = legacy ? '历史供应商任务' : refund ? '订单退款' : job.payload?.archiveKind === 'multipart' ? job.payload.alias : job.type;
      let action = '—';
      if (!legacy && job.status === 'failed') action = btn('重试', 'text-btn', 'data-retry-job="' + job.id + '"');
      if (!legacy && !refund && job.status === 'pending') action = btn('取消', 'text-btn danger', 'data-cancel-admin-job="' + job.id + '"');
      if (job.payload?.archiveKind === 'multipart') action = multipartJobActions(job) || '—';
      return record(job, ['#' + job.id, e(label),
        statusBadge(job.status === 'completed' ? 'active' : job.status === 'failed' ? 'pending' : job.status === 'cancelled' ? 'cancelled' : 'warning', jobStateLabel(job.status)),
        jobProgressHtml(job) || '—', job.attempts || 0, e(job.error || '—'), date(job.createdAt), action]);
    };
    return adminTab(section, {
      title: '异步任务',
      action: btn('生命周期巡检', 'secondary', 'data-job-lifecycle') + btn('流量采集', 'secondary', 'data-job-traffic'),
      columns: ['ID', '类型', '状态', '进度', '次数', '错误', '创建时间', '操作'],
      patchCells: true,
      rows: jobs.map(jobRow),
      emptyMarkup: empty('暂无异步任务', '', '', 'pulse'),
      afterMount: (root, replaceRows) => {
        if (!hasActiveJob || typeof setTimeout !== 'function') return;
        const refresh = createPollingRefresh(root, async () => {
          if (dialog?.open) return true;
          const latest = await api('/admin/jobs');
          if (!root.isConnected) return false;
          const nextJobs = latest.jobs || [];
          replaceRows(nextJobs.map(jobRow));
          return nextJobs.some(job => ['pending', 'running'].includes(job.status));
        }, 2500, true);
        void refresh().catch(() => {});
      },
    });
  }
  if (section === 'email') return adminEmailSettingsPage(section);
  if (section === 'email-logs') return adminEmailLogsPage(section);
  if (section === 'audit') {
    const rows = await api('/admin/audit');
    return adminTab(section, {
      title:'操作审计', columns:['时间','账户','操作','关联记录'],
      rows:rows.map(row=>record(row,[date(row.createdAt),row.source === 'epay' ? `易支付 · #${row.userId}` : `#${row.actorId ?? row.userId}`,e(row.description),e([row.instanceId && `实例 #${row.instanceId}`,row.orderId && `订单 #${row.orderId}`,row.ipChangeId && `IP 更换 #${row.ipChangeId}`,row.noticeId && `通知 #${row.noticeId}`,row.ticketId && `工单 #${row.ticketId}`,row.emailJobId && `邮件 #${row.emailJobId}`,row.transactionId && `钱包流水 #${row.transactionId}`].filter(Boolean).join(' · ') || '—')])),
      emptyMarkup:empty('暂无审计记录')
    });
  }
  if (section === 'operations') {
    const rows = await api('/admin/operations-notices');
    return adminTab(section, {
      title:'运维通知', action:btn('发布通知','primary','data-new-operation','plus'), columns:['标题','范围','发布时间','已确认人数','状态','操作'],
      rows:rows.map(row=>record(row,[btn(row.title,'text-btn',`data-view-operation="${row.id}"`),row.userId ? `用户 #${row.userId}` : '全部用户',date(row.createdAt),row.acknowledgedCount,row.withdrawnAt ? statusBadge('cancelled','已撤回') : statusBadge('active','发布中'),row.withdrawnAt ? '—' : btn('撤回','text-btn danger',`data-withdraw-operation="${row.id}"`)])),
      emptyMarkup:empty('暂无运维通知','','','bell')
    });
  }
  if (section === 'withdrawals') {
    const withdrawals = await api('/admin/withdrawals');
    return adminTab(section, { title:'提现审核',
      columns:['申请时间','ID','客户','收款信息','金额','状态','操作'],
      rows:withdrawals.map(row=>record(row,[date(row.createdAt),`#${row.id}`,`#${row.userId}`,e(row.destination),formatMoney(row.amount),statusBadge(row.status),row.status==='pending'?btn('登记已付款','text-btn',`data-withdrawal-id="${row.id}" data-withdrawal-action="record_paid"`)+btn('拒绝','text-btn danger',`data-withdrawal-id="${row.id}" data-withdrawal-action="reject"`):'—'])),
      emptyMarkup:empty('暂无提现记录')
    });
  }
  if (section === 'ip-changes') {
    const changes = await api('/admin/ip-changes');
    const rows = changes.map(row => {
      const actions = [];
      if (row.canApprove) actions.push(btn('登记更换', 'text-btn', `data-ip-change="${row.id}" data-ip-action="approve"`));
      if (row.status === 'pending') actions.push(btn('拒绝', 'text-btn danger', `data-ip-change="${row.id}" data-ip-action="reject"`));
      return record(row, [date(row.createdAt), e(row.requestNumber), e(`${row.ownerName} #${row.userId}`),
        e(`${row.instanceName} #${row.instanceId}`), e(row.ip || '—'), ipChangeBadge(row), actions.join(' ') || '—']);
    });
    return adminTab(section, { title:'IP 更换申请', columns:['申请时间','申请编号','客户','实例','新地址','状态','处理'],
      filters:[filters('status', '申请状态', Object.entries(ipChangeStates))], rows, emptyMarkup:empty('暂无 IP 更换申请') });
  }
  if (section === 'products') {
    const products = await api('/admin/products');
    const productRow = row => record(row, [
      `#${row.id}`,
      e(row.name),
      row.kind === 'cloud' ? '云服务器' : '物理服务器',
      e(row.region),
      row.billingMode === 'dynamic' ? '自选规格' : '固定规格',
      formatMoney(row.monthlyPrice) + (row.billingMode === 'dynamic' ? ' 起算' : ''),
      row.stock,
      legacyUpstreamProduct(row) ? statusBadge('pending', '历史商品') : row.active ? statusBadge('active', '已上架') : statusBadge('pending', '已下架'),
      legacyUpstreamProduct(row) ? '—' : btn('编辑', 'text-btn', `data-edit-product="${row.id}"`),
    ]);
    let rows = products.map(productRow);
    return adminTab(section, {
      title: '商品管理',
      toolbarRight: btn('JSON 导入', 'secondary', 'data-import-products-json', 'plus') + btn('导出 JSON', 'secondary', 'data-export-products-json') + btn('新增商品', 'primary', 'data-new-product', 'plus'),
      columns: ['ID', '商品', '类型', '线路', '计价', '月价', '库存', '状态', '操作'],
      rows,
      emptyMarkup: empty('暂无商品'),
      afterMount: (root, replaceRows) => {
        const saveRows = changes => {
          if (!root.isConnected) return;
          const byId = new Map(changes.map(row => [row.id, productRow(row)]));
          rows = rows.map(row => {
            const updated = byId.get(row.id);
            byId.delete(row.id);
            return updated || row;
          });
          rows = [...[...byId.values()].sort((a, b) => b.id - a.id), ...rows];
          replaceRows(rows);
        };
        root.addEventListener('click', event => {
          if (event.target.closest('[data-import-products-json]')) productJsonImportModal(saveRows);
          const button = event.target.closest('[data-new-product], [data-edit-product]');
          if (!button) return;
          event.stopPropagation();
          const existing = rows.find(row => row.id === Number(button.dataset.editProduct));
          void runAction(button, () => productModal(existing, saved => saveRows([saved]), button), '加载中…');
        });
      },
    });
  }
  if (section === 'coupons') {
    const data = await api('/admin/coupons');
    const couponRow = coupon => record(coupon, [
      e(coupon.code), coupon.discountType === 'percent' ? coupon.discountValue + '%' : formatMoney(coupon.discountValue),
      formatMoney(coupon.minAmount || 0), e(coupon.validUntil || '长期'), (coupon.usedCount || 0) + '/' + (coupon.maxUses ?? '不限'),
      statusBadge(coupon.enabled ? 'active' : 'pending', coupon.enabled ? '已启用' : '已停用'),
      btn('编辑', 'text-btn', 'data-edit-coupon="' + coupon.id + '"') + btn('删除', 'text-btn danger', 'data-delete-coupon="' + coupon.id + '"')
    ]);
    let rows = (data.coupons || []).map(couponRow);
    return adminTab(section, { title: '优惠码', action: btn('创建优惠码', 'primary', 'data-new-coupon', 'plus'), columns: ['代码', '折扣', '最低消费', '有效期至', '已用/上限', '状态', '操作'], rows, emptyMarkup: empty('暂无优惠码'),
      afterMount: (root, replaceRows) => {
        const save = coupon => {
          if (!root.isConnected) return;
          const updated = couponRow(coupon);
          rows = rows.some(row => row.id === updated.id)
            ? rows.map(row => row.id === updated.id ? updated : row) : [...rows, updated];
          replaceRows(rows);
        };
        root.addEventListener('click', event => {
          if (event.target.closest('[data-new-coupon]')) couponModal(null, save);
          const edit = event.target.closest('[data-edit-coupon]');
          if (edit) {
            const coupon = rows.find(row => row.id === edit.dataset.editCoupon);
            if (coupon) couponModal(coupon, save);
          }
          const button = event.target.closest('[data-delete-coupon]');
          if (button) localAction('删除优惠码', '已有使用记录的优惠码不能删除。', async () => {
            const { id } = await api(`/admin/coupons/${button.dataset.deleteCoupon}`, 'DELETE');
            dialog.close();
            if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
            flash('优惠码已删除');
          });
        });
      },
    });
  }
  if (section === 'orders') {
    const orders = await api('/admin/orders');
    const rows = orders.map(row => {
      const review = row.type === '升降级订单' && row.status === 'provisioning' && row.canReconcileHardware;
      const newOrder = row.type === '新订单' && ['pending', 'provisioning'].includes(row.status);
      const allowDelivery = newOrder && !row.legacyUpstreamOrder && !row.provisionJobActive && !row.legacyDdosRefundRequired && !row.pveProvisionNeedsReview;
      const refund = newOrder && row.canRefundProvision;
      const manualDdosRefund = row.canRefundLegacyDdos && btn('退历史防护费', 'text-btn danger', `data-manual-ddos-refund="${row.id}"`);
      const actions = [
        review && btn('核对节点配置', 'text-btn', `data-reconcile-hardware="${row.id}"`),
        allowDelivery && row.product.kind === 'cloud' && btn(row.status === 'pending' ? '节点开通' : '继续节点开通', 'text-btn', `data-pve-provision="${row.id}"`),
        allowDelivery && row.status === 'pending' && btn('手工交付', 'text-btn', `data-fulfill="${row.id}"`),
        allowDelivery && row.status === 'pending' && !row.deploymentFailedAt && btn('登记部署失败', 'text-btn', `data-deployment-failure="${row.id}"`),
        refund && btn('退款', 'text-btn danger', `data-refund="${row.id}"`),
        manualDdosRefund,
      ].filter(Boolean).join(' ') || '—';
      const ddosRefunded = Number(row.legacyDdosRefundedAmount || 0);
      const note = row.legacyDdosRefundRequired
        ? (ddosRefunded > 0 ? `已退防护费 ${formatMoney(ddosRefunded)}` : row.canRefundLegacyDdos ? '' : '历史防护费需人工核对')
        : row.pveProvisionNeedsReview && newOrder ? '节点开通结果不明，请在计算节点核对原虚拟机' : row.provisionError;
      return record(row,[date(row.createdAt),`#${row.id}`,`#${row.userId}`,e(row.product.name),e(row.type),formatMoney(row.total),
        orderBadge(row) + (note ? `<small class="muted" title="${e(note)}">${e(note)}</small>` : ''),
        row.deliveryMode === 'pve' ? 'PVE' : row.deliveryMode === 'upstream' ? '上游' : '—',actions]);
    });
    return adminTab(section, {
      title: '订单交付',
      columns: ['时间','ID','客户','商品','类型','金额','状态','交付方式','操作'],
      rows,
      emptyMarkup: empty('暂无订单'),
    });
  }
  if (section === 'recharges') {
    const rows = await api('/admin/recharges');
    return adminTab(section, {
      title: '充值记录', placeholder: '搜索订单号、流水号或客户', columns: ['创建时间','订单 ID','客户','金额','渠道','状态','商户订单号','网关流水号','钱包流水','到账时间'],
      filters: [filters('status','选择状态',[['awaiting_payment','待支付'],['credited','已到账']])],
      rows: rows.map(row => record(row, [date(row.createdAt),`#${row.id}`,e(`${row.userName} #${row.userId}`),formatMoney(row.amount),e(rechargeChannel(row.channel)),statusBadge(row.status),e(row.outTradeNo),e(row.tradeNo ?? '—'),row.transactionId ? `#${row.transactionId}` : '—',date(row.paidAt)], {
        search: `${row.id} ${row.userId} ${row.userName} ${row.outTradeNo} ${row.tradeNo ?? ''} ${row.transactionId ?? ''}`
      })), emptyMarkup: empty('暂无充值记录')
    });
  }
  if (section === 'users') {
    const users = await api('/admin/users');
    const roleLabel = role => role === 'super_admin' ? '超级管理员' : role === 'admin' ? '管理员' : '普通用户';
    return adminTab(section, {
      title: '用户管理',
      selectable: true,
      bulkActions: [
        { value: 'credit', label: '批量赠送余额' },
        { value: 'enable', label: '批量启用账户' },
        { value: 'disable', label: '批量禁用账户' },
      ],
      onBulk: async (action, picked) => {
        if (!picked.length) { flash('请先勾选目标用户', true); return; }
        const userIds = picked.map(u => Number(u.id));
        if (action === 'enable' || action === 'disable') {
          const res = await api('/admin/users/batch', 'POST', { userIds, disabled: action === 'disable' });
          flash(`已${action === 'disable' ? '禁用' : '启用'} ${res.count} 位用户`);
          await render();
          return;
        }
        if (action === 'credit') {
          modal(`批量赠送余额（已选 ${userIds.length} 人）`, field('赠送金额（元 / 每人）', input('creditYuan', { type: 'number', min: 0.01, step: 0.01, required: true, placeholder: '10.00' })) + field('备注说明', input('note', { value: '管理员批量赠送余额', required: true })), '确认发放', async values => {
            const res = await api('/admin/users/batch', 'POST', { userIds, creditYuan: Number(values.creditYuan), note: values.note });
            dialog.close(); flash(`已为 ${res.count} 位用户赠送余额`); await render();
          }, { draft: false });
        }
      },
      action: btn('添加用户', 'primary', 'data-new-user', 'plus'),
      placeholder: '按用户名、姓名或邮箱筛选...',
      filters: [
        filters('accountState', '状态', [['enabled', '已启用'], ['disabled', '已禁用']]),
        filters('role', '角色', [['customer', '普通用户'], ['admin', '管理员'], ['super_admin', '超级管理员']]),
      ],
      columns: ['ID', '用户名 / 姓名', '邮箱', '状态', '可用余额', '角色', '虚拟机', '时间', '操作'],
      orderBy: { 0: r => r.id, 1: r => r.username || r.name, 4: r => r.balance, 6: r => r.vmCount || 0, 7: r => Date.parse(r.createdAt || 0) },
      rows: users.map(row => {
        const accountState = row.disabled ? 'disabled' : 'enabled';
        const actions = [
          btn('详情', 'text-btn', `data-user-detail="${row.id}"`),
          btn('编辑', 'text-btn', `data-edit-user="${row.id}"`),
          btn('调整额度', 'text-btn', `data-adjust-balance="${row.id}"`),
        ].filter(Boolean).join('');
        return record(row, [
          `#${row.id}`,
          `<button type="button" class="btn text-btn" style="padding:0;min-height:auto;font-weight:700" data-user-detail="${row.id}">${e(row.username || row.name)}</button>${row.username && row.name !== row.username ? `<small>${e(row.name)}</small>` : ''}`,
          e(row.email || '—') + (row.email ? ' ' + statusBadge(row.emailVerifiedAt ? 'active' : 'pending', row.emailVerifiedAt ? '已验证' : '待验证') : ''),
          statusBadge(row.disabled ? 'cancelled' : 'active', row.disabled ? '已禁用' : '已启用'),
          formatMoney(row.balance),
          e(roleLabel(row.role)),
          canManageUserVms(row) ? link(userVmsPath(row.id), `${row.vmCount || 0} 台`, 'text-btn') : e(`${row.vmCount || 0} 台`),
          date(row.createdAt),
          actions,
        ], {
          accountState,
          role: row.role,
          search: `${row.id} ${row.username || ''} ${row.name || ''} ${row.email || ''}`,
        });
      }),
      emptyMarkup: empty('暂无用户', '', '', 'user'),
    });
  }
  if (section === 'realname') {
    const records = await api('/admin/realnames');
    return view('实名认证', `${pageHead('实名认证')}${adminNav('realname')}<div id="admin-list"></div>`, () => attachTable(document.querySelector('#admin-list'), {columns:['用户','姓名','类型','证件号','状态','提交时间','操作'],rows:records.map(row=>record(row,[`#${row.userId} ${e(row.name)}`,e(row.maskedName),e({id_card:'身份证',passport:'护照',business:'企业'}[row.type]||row.type),e(row.maskedIdNumber),statusBadge(row.status==='approved'?'active':row.status==='pending'?'pending':'failed',row.status==='approved'?'已通过':row.status==='pending'?'待审核':'未通过'),date(row.submittedAt),row.status==='pending'?btn('通过','text-btn','data-realname-approve="'+row.userId+'"')+btn('拒绝','text-btn danger','data-realname-reject="'+row.userId+'"'):'—'])),emptyMarkup:empty('暂无实名记录')}));
  }
  if (section === 'tickets') {
    const [tickets, users] = await Promise.all([api('/admin/tickets'), api('/admin/users')]);
    const names = new Map(users.map(user => [user.id, user.name]));
    return view('工单处理', `${pageHead('工单处理')}${adminNav('tickets')}<div id="admin-list"></div>`, () => attachTable(document.querySelector('#admin-list'), {columns:['ID','标题','用户','类型','优先级','SLA 截止','指派','更新时间','状态','操作'],rows:tickets.map(row=>record(row,[`#${row.id}`,e(row.title),`#${row.userId}`,e(row.category),e(ticketPriorityLabel(row.priority)),date(row.slaDueAt),e(row.assignedTo ? (names.get(row.assignedTo) || `#${row.assignedTo}`) : '未指派'),date(row.updatedAt),statusBadge(row.status),btn('查看','text-btn','data-admin-ticket="'+row.id+'"')])),emptyMarkup:empty('暂无工单')}));
  }
  if (section === 'lifecycle') {
    const logs = await api('/admin/lifecycle-logs');
    return view('生命周期日志', `${pageHead('生命周期日志')}${adminNav('lifecycle')}<div id="admin-list"></div>`, () => attachTable(document.querySelector('#admin-list'), {columns:['时间','用户','说明','关联实例'],rows:logs.map(row=>record(row,[date(row.createdAt),`#${row.userId}`,e(row.description),row.instanceId?`#${row.instanceId}`:'—'])),emptyMarkup:empty('暂无生命周期记录')}));
  }
  if (section === 'notices') {
    const noticeRow = row => record(row, [
      `#${row.id}`, link(`/notices/notice?id=${row.id}`, row.title) + (row.pinned ? statusBadge('active', '置顶') : ''),
      row.category === 'service' ? '服务公告' : '安全公告', date(row.createdAt),
      btn('编辑', 'text-btn', `data-edit-notice="${row.id}"`) + btn('删除', 'text-btn danger', `data-delete-notice="${row.id}"`),
    ]);
    let rows = (await api('/notices')).map(noticeRow);
    return adminTab(section, { title: '公告管理', action: btn('发布公告', 'primary', 'data-new-notice', 'plus'), columns: ['ID','标题','分类','发布时间','操作'], rows, emptyMarkup: empty('暂无公告'),
      afterMount: (root, replaceRows) => {
        const save = notice => {
          if (!root.isConnected) return;
          rows = [...rows.filter(row => row.id !== notice.id), noticeRow(notice)]
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.id - a.id);
          replaceRows(rows);
        };
        root.addEventListener('click', event => {
          if (event.target.closest('[data-new-notice]')) noticesAdminModal(null, save);
          const edit = event.target.closest('[data-edit-notice]');
          if (edit) {
            const notice = rows.find(row => row.id === Number(edit.dataset.editNotice));
            if (notice) noticesAdminModal(notice, save);
          }
          const button = event.target.closest('[data-delete-notice]');
          if (button) localAction('删除公告', '公告会从客户入口隐藏。', async () => {
            const { id } = await api(`/admin/notices/${button.dataset.deleteNotice}`, 'DELETE');
            dialog.close();
            if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
            flash('公告已删除');
          });
        });
      },
    });
  }
  const [products,orders,users,tickets,withdrawals,ipChanges,sysStatus,sysConfig] = await Promise.all([
    api('/admin/products'),
    api('/admin/orders'),
    api('/admin/users'),
    api('/admin/tickets'),
    api('/admin/withdrawals'),
    api('/admin/ip-changes'),
    api('/admin/system-status'),
    api('/admin/config-center'),
  ]);
  const summaryGrid = `<div class="admin-overview-grid">
    ${tile('运行底座', info([['数据库', e(sysStatus.database)], ['监听地址', e(`${sysConfig.runtime?.host || '127.0.0.1'}:${sysConfig.runtime?.port || 4180}`)], ['配置加密', sysStatus.vault ? '已启用' : '未启用'], ['密钥来源', e(sysConfig.runtime?.vaultSource || '—')], ['实例 / 逾期', `${sysStatus.instances} / ${sysStatus.expiredInstances}`]]))}
    ${tile('节点与网络', info([['计算节点', `${sysStatus.enabledNodes} / ${sysStatus.nodes} 启用`], ['IP 地址', `${sysStatus.availableIps} / ${sysStatus.ipAddresses} 可用`], ['NAT 规则', sysStatus.natRules], ['优惠码 / 异步任务', `${sysStatus.coupons} / ${sysStatus.asyncJobs}`]]))}
  </div>`;
  return view('平台管理', `${pageHead('平台管理')}${adminNav('overview')}<div class="metric-grid">${[['商品',products.length,'/admin/products'],['待交付订单',orders.filter(x=>x.status==='pending').length,'/admin/orders'],['客户',users.filter(x=>x.role==='customer').length,'/admin/users'],['待处理工单',tickets.filter(x=>x.status==='open').length,'/admin/tickets'],['待审提现',withdrawals.filter(x=>x.status==='pending').length,'/admin/withdrawals'],['待处理 IP 更换',ipChanges.filter(x=>x.status==='pending').length,'/admin/ip-changes']].map(([label,value,href])=>`<a class="metric" href="${href}"><span>${label}</span><strong>${value}</strong>${icon('next')}</a>`).join('')}</div>${summaryGrid}${''}`, null);
}
const emailTypes = { ticket_reply: '工单回复', recharge_credited: '充值到账', instance_opened: '实例开通', deployment_failed: '部署失败', smtp_test: 'SMTP 测试', auto_renewed: '自动续费成功', auto_renew_skipped: '自动续费未执行', login_locked: '登录锁定', node_offline: '节点掉线', node_recovery: '节点恢复', daily_reconcile: '每日对账' };
async function adminLogCleanupPage(section) {
  const path = '/admin/log-cleanup';
  let preview = await api(path);
  const rows = () => preview.categories.map(({ id, label, count, scopeBlocked }) => `<div class="setting-switch-row log-cleanup-row">
    <strong>${e(label)}</strong><span class="log-cleanup-count${count ? '' : ' muted'}">${scopeBlocked ? '全局记录' : `${count.toLocaleString('zh-CN')} 条可清理`}</span>
    ${btn('清理', 'secondary danger', `data-log-cleanup-category="${e(id)}" aria-label="清理${e(label)}" ${count && !scopeBlocked ? '' : 'disabled'}`, 'clear')}
  </div>`).join('');
  const controls = `<div class="log-cleanup-controls">
    ${field('保留期限', select('keepDays', [[0,'不限清理时间'],[1,'保留最近 1 天'],[7,'保留最近 7 天'],[30,'保留最近 30 天'],[90,'保留最近 90 天'],[365,'保留最近 365 天']], preview.keepDays, '', { id: 'log-cleanup-days' }))}
    ${field('清理范围', select('nodeId', [['','全部节点与全局记录'], ...preview.nodes.map(node => [node.id, node.name && node.name !== node.id ? `${node.name}（${node.id}）` : node.id])], preview.nodeId, '', { id: 'log-cleanup-node' }))}
    <label class="check switch-check"><input type="checkbox" name="includeFailed"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>包含失败记录</span></label>
    <button class="btn secondary" type="submit">${icon('refresh')}刷新预览</button>
  </div>`;
  const body = `<div class="config-page"><section class="form-card config-card log-cleanup-card">
    <form id="log-cleanup-filters">${controls}<p class="form-error" role="alert"></p></form>
    <div class="setting-switch-list" data-log-cleanup-counts>${rows()}</div>
    <p class="muted log-cleanup-note">排队中、执行中和待核对的任务会保留。</p>
    <p class="muted log-cleanup-note" role="status" data-log-cleanup-status></p>
  </section></div>`;
  return view('日志清理', pageHead('日志清理') + adminNav(section) + body, () => {
    const form = document.querySelector('#log-cleanup-filters');
    const list = document.querySelector('[data-log-cleanup-counts]');
    const note = document.querySelector('[data-log-cleanup-status]');
    const refresh = form.querySelector('[type=submit]');
    const errorBox = form.querySelector('.form-error');
    let requestId = 0;
    const load = async () => {
      const current = ++requestId;
      const { keepDays, nodeId, includeFailed } = form.elements;
      const query = new URLSearchParams({ keepDays: keepDays.value, nodeId: nodeId.value, includeFailed: String(includeFailed.checked) });
      errorBox.textContent = '';
      for (const button of list.querySelectorAll('button')) button.disabled = true;
      list.setAttribute('aria-busy', 'true');
      setBtnLoading(refresh, true, '刷新中…');
      try {
        const result = await api(path + '?' + query);
        if (current !== requestId || !form.isConnected) return;
        preview = result;
        list.innerHTML = rows();
      } catch (error) {
        if (current === requestId && form.isConnected) errorBox.textContent = error.message;
      } finally {
        if (current === requestId) {
          list.removeAttribute('aria-busy');
          setBtnLoading(refresh, false);
        }
      }
    };
    form.addEventListener('change', load);
    form.addEventListener('submit', event => { event.preventDefault(); void load(); });
    list.addEventListener('click', event => {
      const button = event.target.closest('[data-log-cleanup-category]');
      if (!button || button.disabled) return;
      const { keepDays, nodeId, includeFailed, before, categories, nodes } = preview;
      const category = categories.find(row => row.id === button.dataset.logCleanupCategory);
      if (!category?.count) return;
      const scope = category.nodeScoped
        ? ` · ${nodes.find(node => node.id === nodeId)?.name || nodeId || '全部节点'}`
        : '';
      const warnings = [
        `将永久删除 ${category.count.toLocaleString('zh-CN')} 条${keepDays ? `超过 ${keepDays} 天的` : ''}记录。`,
        ...(includeFailed && category.id !== 'lifecycle' ? ['清理后，这些失败任务将从原任务列表移除，无法在该列表中重试。'] : []),
        ...(category.id === 'lifecycle' ? ['对应事件也会从操作审计和用户活动中移除。'] : []),
      ];
      modal(`清理${category.label}${scope}`, zNoticeCard('确认清理', warnings, 'danger'), '确认清理', async () => {
        const result = await api(path, 'POST', { category: category.id, keepDays, nodeId, includeFailed, before, revision: category.revision, confirm: true });
        dialog.close();
        const message = `${category.label}已清理 ${result.deleted.toLocaleString('zh-CN')} 条。`;
        note.textContent = message;
        flash(message);
        await load();
        list.querySelector(`[data-log-cleanup-category="${category.id}"]:not(:disabled)`)?.focus();
        if (!list.contains(document.activeElement)) refresh.focus();
      });
      dialog.querySelector('[type=submit]')?.classList.add('danger-solid');
    });
  });
}

const emailStates = { queued: '排队中', sending: '发送中', sent: 'SMTP 已接收', failed: '发送失败', uncertain: '需确认投递', skipped: '已跳过' };
const emailErrors = { SMTP_REJECTED: 'SMTP 已拒绝', SMTP_CONNECTION_FAILED: 'SMTP 连接或认证失败', SMTP_DELIVERY_UNKNOWN: '投递结果未知', RECIPIENT_CHANGED: '收件人或通知偏好已变更', ORDER_RESOLVED: '订单已处理或服务已转移', EVENT_MISSING: '关联事件已不存在' };
function emailRelations(row) { return [row.orderId && `订单 #${row.orderId}`, row.ticketId && `工单 #${row.ticketId}`, row.transactionId && `流水 #${row.transactionId}`].filter(Boolean).join(' · ') || '—'; }
async function adminEmailSettingsPage(section) {
  const [smtp, loginEmail, config] = await Promise.all([
    api('/admin/smtp/status'),
    api('/admin/login-email-verification'),
    api('/admin/config-center').catch(error => {
      if (error.code === 'CONFIG_CENTER_NOT_CONFIGURED') return null;
      throw error;
    }),
  ]);
  const smtpFields = (config?.fields || []).filter(item => item.group === 'smtp');
  const hint = !smtp.configured ? '请先配置并启用 SMTP 发信服务。' : !smtp.testRecipients.length ? '配置运营收件人或先验证当前管理员的邮箱，即可发送测试邮件。' : '';
  const actions = link('/admin/email-logs', '查看投递日志', 'secondary')
    + (smtp.configured && smtp.testRecipients.length ? btn('发送测试邮件', 'secondary', 'data-smtp-test') : '');
  const status = info([
    ['SMTP 状态', statusBadge(smtp.configured ? 'active' : 'pending', smtp.configured ? '已配置' : smtp.enabled ? '配置未完成' : '未启用')],
    ['测试收件人', e(smtp.testRecipients.join('、') || '—')],
  ]);
  const smtpForm = smtpFields.length ? `<form class="form-card config-card" id="smtp-settings-form" method="post">
    <div class="config-card-head">
      <div><h2>SMTP 邮件服务</h2>${hint ? `<p class="muted">${e(hint)}</p>` : ''}</div>
      <button class="btn primary" type="submit">保存设置</button>
    </div>
    ${status}
    <div class="setting-switch-list">${smtpFields.filter(item => item.type === 'boolean').map(renderConfigField).join('')}</div>
    <div class="config-grid">${smtpFields.filter(item => item.type !== 'boolean').map(renderConfigField).join('')}</div>
    <p class="form-error" role="alert"></p>
  </form>` : `<div class="form-card config-card"><div class="config-card-head"><h2>SMTP 邮件服务</h2></div>${status}${alertBox('配置中心未启用，请通过服务端环境变量配置 SMTP。')}</div>`;
  const verification = `<div class="form-card config-card">
    <div class="config-card-head"><h2>登录邮箱验证</h2></div>
    <div class="setting-switch-list">
      <div class="setting-switch-row">
        <div class="setting-switch-meta">
          <strong>登录邮箱验证码</strong>
          <small>开启前，所有账户需绑定有效邮箱，当前管理员需完成邮箱验证。未绑定有效邮箱：${e(loginEmail.missingEmailCount)} 个账户。</small>
        </div>
        ${pillToggle(loginEmail.enabled, loginEmail.enabled ? '已开启' : '已关闭', `data-login-email-toggle="${!loginEmail.enabled}" aria-label="切换登录邮箱验证开关"`)}
      </div>
    </div>
  </div>`;
  return view('邮件服务与验证', pageHead('邮件服务与验证', actions) + adminNav(section) + `<div class="config-page">${smtpForm}${verification}</div>`, () => {
    setupForm('#smtp-settings-form', async (values, form) => {
      await api('/admin/config-center', 'PUT', { values: configFormValues(smtpFields, values, form) });
      flash('SMTP 设置已保存并生效');
      await render({ preserveScroll: true });
    });
  });
}
async function adminEmailLogsPage(section) {
  const [smtp, rows] = await Promise.all([api('/admin/smtp/status'), api('/admin/email-logs')]);
  return adminTab(section, { title: '邮件投递日志', action: btn('刷新记录', 'secondary', 'data-email-refresh', 'refresh'), placeholder: '搜索邮件 ID、收件人或业务编号', columns: ['邮件 ID','事件','收件人','关联记录','状态','尝试次数','更新时间','操作'], filters: [filters('status', '选择状态', Object.entries(emailStates))], rows: rows.map(row => record(row, [`#${row.id}`, e(emailTypes[row.type] ?? row.type), e(row.to), e(emailRelations(row)), statusBadge(row.status === 'sent' ? 'active' : row.status === 'skipped' ? 'cancelled' : 'pending', emailStates[row.status] ?? row.status) + (row.errorCode ? `<div class="muted">${e(emailErrors[row.errorCode] ?? row.errorCode)}</div>` : ''), e(row.attempts), date(row.updatedAt), smtp.configured && ['failed','uncertain'].includes(row.status) ? btn('重试', 'text-btn', `data-retry-email="${row.id}" data-email-state="${row.status}"`) : '—'])), emptyMarkup: empty('暂无邮件记录', '', '', 'bell') });
}
const pvePowerBadge = status => status === 'running' ? statusBadge('active','运行中') : statusBadge('stopped','已停止');
const pveGiB = bytes => (bytes / 2 ** 30).toFixed(1);
async function pveClaimModal(nodeId, vmid, name) {
  const [users, products, nodesData, ikuaiOpts] = await Promise.all([
    api('/admin/users'),
    api('/admin/products'),
    api('/admin/compute-nodes').catch(() => ({ nodes: [] })),
    api(`/admin/pve/claim-options?nodeId=${encodeURIComponent(nodeId || '')}&vmid=${encodeURIComponent(vmid || '')}`).catch(() => ({ addresses: [], dnatRules: [], detectedSpecs: null })),
  ]);
  const eligibleUsers = users.filter(user => !user.disabled && ['customer', 'admin', 'super_admin'].includes(user.role));
  const cloudProducts = products.filter(product => product.kind === 'cloud');
  const allNodes = nodesData.nodes || [];
  const d = ikuaiOpts.detectedSpecs || {};
  const prod0 = cloudProducts[0] || { id: '', cpu: 1, memory: 1, disk: 10, bandwidth: 100, traffic: 0, monthlyPrice: 0, networkMode: 'nat', images: [] };
  const roleTag = role => role === 'super_admin' ? '超管' : role === 'admin' ? '管理员' : '客户';
  const ipChoices = [['', '手动输入或留空'], ...(ikuaiOpts.addresses || []).map(a => [a.ip, `${a.ip}（${a.label}${a.mac ? ' · ' + a.mac : ''}）`])];
  const ruleChoices = [['', '请选择爱快现有 DNAT 规则'], ...(ikuaiOpts.dnatRules || []).map(r => [String(r.id), `#${r.id} ${r.interfaceName || 'wan'}:${r.wanPort} → ${r.lanAddr}:${r.lanPort} (${(r.protocol || 'tcp').toUpperCase()})`])];
  const detectedSummary = [
    ['节点', e(nodeId)], ['VMID', `#${vmid}`], ['名称', e(d.name || name || '—')],
    ['PVE 识别配置', d.cpus ? `${d.cpus}核 / ${d.memoryGB}GB / ${d.diskGB}GB${d.dataDiskGB ? ` (数据盘 ${d.dataDiskGB}GB)` : ''}` : '未读取到（请手动核对下方规格）'],
    ['虚拟网卡识别', d.bridge ? `${e(d.bridge)}${d.bandwidthMbps ? ` · 限速 ${d.bandwidthMbps}Mbps` : ' · 未限速'}${d.bridge1 ? ` · net1: ${e(d.bridge1)}` : ''}` : '未识别到 net0'],
    ['爱快状态', e(ikuaiOpts.ikuaiMode && ikuaiOpts.ikuaiMode !== 'none' ? `${ikuaiOpts.ikuaiMode}（在线终端 ${(ikuaiOpts.addresses || []).length} / DNAT ${(ikuaiOpts.dnatRules || []).length}）` : '未绑定节点')]
  ];
  const guessInfraRole = /ikuai|爱快/i.test(d.name || name || '') ? 'ikuai' : /ros|router|openwrt|vyos|opnsense|pfsense/i.test(d.name || name || '') ? 'router' : 'gateway';

  const instancePane = cloudProducts.length
    ? '<div class="modal-grid">'
      + field('归属账户（含管理员）', select('userId', eligibleUsers.map(user => [String(user.id), `${user.name} #${user.id} [${roleTag(user.role)}]`]), String(eligibleUsers[0]?.id || '')))
      + field('关联商品', select('productId', cloudProducts.map(product => [String(product.id), product.name]), String(prod0.id)))
      + field('服务周期', select('months', periods, '1'))
      + field('网络模式', select('networkMode', [['nat', 'NAT 内网映射（爱快）'], ['dedicated', '独立公网直连']], prod0.networkMode || 'nat'))
      + field('从爱快选择在线 IP', select('ikuaiIpPick', ipChoices, ''))
      + field('实例 IP（优先识别 Cloud-Init）', input('ip', { value: d.ip || '', placeholder: '192.168.x.x 或公网 IP' }))
      + field('网关（选填）', input('gateway', { value: d.gateway || '', placeholder: '例如 192.168.9.1' }))
      + field('IPv6 地址（识别或手填）', input('ipv6', { value: d.ipv6 || '', placeholder: '例如 240e::10' }))
      + '</div>'
      + fieldGroup('实例实际配置（已自动填入 PVE 识别值，缺失项可手动补充）', `<div class="modal-grid">
        ${field('CPU（核）', input('cpu', { type: 'number', min: 1, max: 1024, value: d.cpus || prod0.cpu }))}
        ${field('内存（GB）', input('memory', { type: 'number', min: 1, max: 1048576, value: d.memoryGB || prod0.memory }))}
        ${field('系统盘（GB）', input('disk', { type: 'number', min: 1, max: 1048576, value: d.diskGB || prod0.disk }))}
        ${field('带宽上限（Mbps，选填）', input('bandwidth', { type: 'number', min: 1, max: 1000000, value: d.bandwidthMbps || '', placeholder: '留空沿用识别值或所选商品的带宽' }))}
        ${field('流量配额（GB，0 为不限）', input('traffic', { type: 'number', min: 0, max: 100000000, value: prod0.traffic ?? 0 }))}
        ${field('续费月价（元）', input('monthlyPrice', { type: 'number', min: 0, step: 0.01, value: ((prod0.monthlyPrice || 0) / 100).toFixed(2) }))}
        ${field('操作系统名称（选填）', input('image', { value: prod0.images?.[0] || '', placeholder: '例如 Debian-13 / Ubuntu-22.04' }))}
        ${field('端口映射上限（0 不限）', input('maxNatRules', { type: 'number', min: 0, max: 1000, placeholder: '跟随商品、节点或全局' }))}
        ${field('快照上限（0 不限）', input('maxSnapshots', { type: 'number', min: 0, max: 1000, placeholder: '跟随商品、节点或全局' }))}
        ${field('备份上限（0 不限）', input('maxBackups', { type: 'number', min: 0, max: 1000, placeholder: '跟随商品、节点或全局' }))}
      </div><label class="check switch-check" style="margin-top:8px"><input type="checkbox" name="applyPveBandwidth"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>将生效的带宽上限同步到虚拟网卡限速（rate）</span></label>`)
      + fieldGroup('爱快 NAT 联动', `<div class="modal-grid">
        ${field('联动方式', select('ikuaiAction', [['none', '暂不操作爱快'], ['bind_existing', '绑定爱快已有 DNAT 规则'], ['create_nat', '在爱快新建 SSH 端口映射']], 'none'))}
        <div data-claim-bind-wrap hidden>${field('爱快已有规则', select('ikuaiRuleId', ruleChoices, ''))}</div>
        <div data-claim-create-wrap hidden>${field('公网端口（留空自动分配）', input('publicPort', { type: 'number', min: 1, max: 65535, placeholder: '自动' }))}${field('内网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22 }))}</div>
      </div>`)
    : alertBox('尚未创建云服务器商品，无法认领为业务实例（仍可认领为「基础设施」）。', 'warning');

  const infraPane = `
    <div class="z-modal-notice is-info">
      <div class="z-modal-notice-title">基础设施虚拟机认领说明</div>
      <ol class="z-modal-notice-list">
        <li>适用于部署在 PVE 内的<strong>爱快软路由、核心网关、DNS、监控或控制面板</strong>等基础设施虚拟机。</li>
        <li>认领后不计入客户业务实例配额与到期计费，且默认开启<strong>防误删保护</strong>；选择「爱快软路由」时可一键同步管理地址到对应计算节点。</li>
      </ol>
    </div>
    <div class="modal-grid">
      ${field('基础设施角色', select('infraRole', [['ikuai', '爱快软路由 (iKuai)'], ['router', '路由器 / 旁路由'], ['gateway', '网关 / 防火墙'], ['dns', 'DNS / 内网服务'], ['storage', '存储 / 备份节点'], ['monitor', '监控 / 探针节点'], ['control', '控制台 / 管控节点'], ['other', '其他基础设施']], guessInfraRole))}
      ${field('基础设施名称', input('infraName', { value: d.name || name || `infra-${vmid}`, maxlength: 120, placeholder: '例如 主路由爱快' }))}
      ${field('关联服务节点', select('boundNodeId', [['', '不绑定特定节点'], ...allNodes.map(n => [n.id, `${n.name} (${n.id})`])], nodeId !== 'direct' ? nodeId : (allNodes[0]?.id || '')))}
      ${field('管理内网 / 入口 IP（选填）', input('infraIp', { value: d.ip || '', placeholder: '例如 192.168.9.1' }))}
      ${field('管理后台地址（选填）', input('infraUrl', { placeholder: '例如 https://192.168.9.1' }))}
      ${field('备注说明（选填）', input('infraNotes', { maxlength: 500, placeholder: '例如 负责本节点 NAT 端口映射与网关路由' }))}
    </div>
    <div class="wizard-checks">
      <label class="check switch-check"><input type="checkbox" name="infraProtected" checked><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>开启销毁保护（防止在虚拟机列表误删）</span></label>
      <label class="check switch-check"><input type="checkbox" name="syncToNode" ${guessInfraRole === 'ikuai' ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>若为爱快且填写了管理地址，同步更新所选节点的爱快接入地址</span></label>
    </div>`;

  const defaultClaimType = guessInfraRole === 'ikuai' ? 'infra' : (cloudProducts.length ? 'instance' : 'infra');
  modal(`认领 PVE 虚拟机 #${vmid}`, info(detectedSummary)
    + field('认领类型', select('claimType', [['instance', '业务实例（分配给客户或管理员账户）'], ['infra', '基础设施（爱快软路由 / 网关 / 管控节点等）']], defaultClaimType))
    + `<div data-claim-pane="instance">${instancePane}</div>`
    + `<div data-claim-pane="infra">${infraPane}</div>`,
  '确认认领', async values => {
    if (values.claimType === 'infra') {
      const result = await api('/admin/pve/claim', 'POST', {
        claimType: 'infra',
        nodeId,
        vmid,
        role: values.infraRole,
        name: values.infraName || d.name || name,
        boundNodeId: values.boundNodeId || '',
        managementIp: values.infraIp || '',
        managementUrl: values.infraUrl || '',
        notes: values.infraNotes || '',
        protected: values.infraProtected === 'on',
        syncToNode: values.syncToNode === 'on',
      });
      dialog.close();
      flash(`已认领为基础设施：${result.infra.name}`);
      await render();
      return;
    }
    if (!eligibleUsers.length) throw new Error('没有可用的归属账户');
    if (!cloudProducts.length) throw new Error('请先创建云服务器商品');
    const result = await api('/admin/pve/claim', 'POST', {
      claimType: 'instance',
      nodeId,
      vmid,
      userId: Number(values.userId),
      productId: Number(values.productId),
      months: Number(values.months),
      name: d.name || name,
      networkMode: values.networkMode,
      ip: values.ip || '',
      gateway: values.gateway || '',
      ipv6: values.ipv6 || '',
      cpu: Number(values.cpu),
      memory: Number(values.memory),
      disk: Number(values.disk),
      ...(values.bandwidth ? { bandwidth: Number(values.bandwidth) } : {}),
      traffic: Number(values.traffic || 0),
      monthlyPrice: Math.round(Number(values.monthlyPrice || 0) * 100),
      image: values.image || '',
      ...(values.maxNatRules !== '' ? { maxNatRules: Number(values.maxNatRules) } : {}),
      ...(values.maxSnapshots !== '' ? { maxSnapshots: Number(values.maxSnapshots) } : {}),
      ...(values.maxBackups !== '' ? { maxBackups: Number(values.maxBackups) } : {}),
      applyPveBandwidth: values.applyPveBandwidth === 'on',
      ikuaiAction: values.ikuaiAction,
      ...(values.ikuaiAction === 'bind_existing' && values.ikuaiRuleId ? { ikuaiRuleId: Number(values.ikuaiRuleId) } : {}),
      ...(values.ikuaiAction === 'create_nat' ? { ...(values.publicPort ? { publicPort: Number(values.publicPort) } : {}), privatePort: Number(values.privatePort || 22) } : {}),
    });
    dialog.close(); flash(`已认领为实例 #${result.instance.id}`); await render();
  }, { draft: false });
  dialog.classList.add('wizard-dialog');

  const typeSel = dialog.querySelector('[name="claimType"]');
  const paneInst = dialog.querySelector('[data-claim-pane="instance"]');
  const paneInfra = dialog.querySelector('[data-claim-pane="infra"]');
  const syncClaimType = () => {
    const isInfra = typeSel?.value === 'infra';
    if (paneInst) paneInst.hidden = isInfra;
    if (paneInfra) paneInfra.hidden = !isInfra;
  };
  typeSel?.addEventListener('change', syncClaimType);
  syncClaimType();

  const productSelect = dialog.querySelector('[name="productId"]');
  const ipSelect = dialog.querySelector('[name="ikuaiIpPick"]');
  const ipInput = dialog.querySelector('[name="ip"]');
  const actionSelect = dialog.querySelector('[name="ikuaiAction"]');
  const bindWrap = dialog.querySelector('[data-claim-bind-wrap]');
  const createWrap = dialog.querySelector('[data-claim-create-wrap]');
  const ruleSelect = dialog.querySelector('[name="ikuaiRuleId"]');
  productSelect?.addEventListener('change', () => {
    const selProd = cloudProducts.find(p => String(p.id) === productSelect.value);
    if (!selProd) return;
    const nmEl = dialog.querySelector('[name="networkMode"]');
    if (nmEl) nmEl.value = selProd.networkMode || 'nat';
    const trEl = dialog.querySelector('[name="traffic"]');
    if (trEl) trEl.value = String(selProd.traffic ?? 0);
    const mpEl = dialog.querySelector('[name="monthlyPrice"]');
    if (mpEl) mpEl.value = ((selProd.monthlyPrice || 0) / 100).toFixed(2);
    const imgEl = dialog.querySelector('[name="image"]');
    if (imgEl && !imgEl.value) imgEl.value = selProd.images?.[0] || '';
  });
  ipSelect?.addEventListener('change', () => { if (ipSelect.value) ipInput.value = ipSelect.value; });
  ruleSelect?.addEventListener('change', () => {
    const matched = (ikuaiOpts.dnatRules || []).find(r => String(r.id) === ruleSelect.value);
    if (matched?.lanAddr && !ipInput.value) ipInput.value = matched.lanAddr;
  });
  const syncIkuaiAction = () => {
    const act = actionSelect?.value || 'none';
    if (bindWrap) bindWrap.hidden = act !== 'bind_existing';
    if (createWrap) createWrap.hidden = act !== 'create_nat';
  };
  actionSelect?.addEventListener('change', syncIkuaiAction);
  syncIkuaiAction();
}
const nodeWizardDraftKey = id => `idc-node-wizard-draft:${id || 'new'}`;
function loadNodeWizardDraft(id) {
  try {
    const raw = localStorage.getItem(nodeWizardDraftKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function saveNodeWizardDraft(id, draft) {
  try { localStorage.setItem(nodeWizardDraftKey(id), JSON.stringify(draft)); } catch {}
}
function clearNodeWizardDraft(id) {
  try { localStorage.removeItem(nodeWizardDraftKey(id)); } catch {}
}
const NODE_SECRET_KEYS = new Set(['pveToken','pvePassword','sshPassword','sshPrivateKey','sshPassphrase','backupAccessKey','backupSecretKey','backupUsername','backupPassword','backupPrivateKey','backupPassphrase','ikuaiToken','ikuaiUsername','ikuaiPassword']);

const DISK_IO_FORM_FIELDS = [
  ['readMiB', '读取速率（MiB/s）', 100000], ['writeMiB', '写入速率（MiB/s）', 100000],
  ['readIops', '读取 IOPS', 1000000], ['writeIops', '写入 IOPS', 1000000],
];
const DISK_IO_PRESET = { readMiB: 100, writeMiB: 50, readIops: 3000, writeIops: 1500 };
const diskIoHelp = '系统盘和数据盘分别限速，多块盘的上限可叠加。单项填 0 表示不限。';
const diskIoButton = id => btn('磁盘 I/O', 'text-btn', `data-disk-io-instance="${e(id)}"`);
const diskIoSummary = limits => limits ? DISK_IO_FORM_FIELDS.map(([key]) => limits[key] || '不限') : [];
function diskIoFields(custom, inherited, inheritLabel, scope = 'diskIo') {
  const mode = !custom ? 'inherit' : DISK_IO_FORM_FIELDS.some(([key]) => custom[key] > 0) ? 'custom' : 'unlimited';
  return field('限速策略', select(scope + 'Mode', [['inherit', inheritLabel], ['custom', '自定义'], ['unlimited', '不限速']], mode))
    + `<fieldset class="config-field" aria-label="读写上限" data-disk-io-values="${scope}" ${mode === 'custom' ? '' : 'disabled hidden'}>${
      DISK_IO_FORM_FIELDS.map(([key, title, max]) => field(title, input(`${scope}-${key}`, {
        type: 'number', min: 0, max, value: custom?.[key] ?? inherited?.[key] ?? 0, required: true,
      }))).join('')
    }</fieldset>`;
}
function syncDiskIoFields(form, available = true, scope = 'diskIo') {
  const mode = form.elements[scope + 'Mode'];
  if (!mode) return;
  mode.disabled = !available;
  const fields = form.querySelector(`[data-disk-io-values="${scope}"]`);
  fields.hidden = fields.disabled = !available || mode.value !== 'custom';
}
function readDiskIoFields(values, scope = 'diskIo') {
  const mode = values[scope + 'Mode'];
  if (mode !== 'custom' && mode !== 'unlimited') return null;
  return Object.fromEntries(DISK_IO_FORM_FIELDS.map(([key]) => [key, mode === 'unlimited' ? 0 : Number(values[`${scope}-${key}`])]));
}

const VM_PREFERENCE_FIELDS = {
  onboot: 'vpOnboot', startupOrder: 'vpStartupOrder', startupUpDelay: 'vpStartupUp', startupDownDelay: 'vpStartupDown',
  machine: 'vpMachine', bios: 'vpBios', cpuType: 'vpCpuType', cpuUnits: 'vpCpuUnits', osType: 'vpOsType',
  scsihw: 'vpScsihw', vga: 'vpVga', acpi: 'vpAcpi', rtc: 'vpRtc', tpm: 'vpTpm', secureBoot: 'vpSecureBoot',
  balloon: 'vpBalloon', balloonMinMB: 'vpBalloonMin', numa: 'vpNuma', kvm: 'vpKvm', tablet: 'vpTablet',
  netModel: 'vpNetModel', netQueues: 'vpNetQueues', cache: 'vpCache', diskAio: 'vpDiskAio', ssd: 'vpSsd',
  discard: 'vpDiscard', iothread: 'vpIothread', backupOnCreate: 'vpBackupOnCreate',
};
const VM_HOTPLUG_FIELDS = [
  ['network', 'vpHotplugNetwork', '网卡'], ['disk', 'vpHotplugDisk', '磁盘'], ['usb', 'vpHotplugUsb', 'USB'],
];
// Fallback for a cached frontend paired with a response without vmPreferencePreset.
const MODERN_VM_PREFERENCES = Object.freeze({
  onboot: false, machine: 'auto', bios: 'auto', cpuType: 'x86-64-v2-AES',
  scsihw: 'auto', vga: 'auto', osType: 'inherit', netModel: 'virtio',
  balloon: true, numa: false, kvm: true, tablet: true, tpm: false,
  secureBoot: false, ssd: true, discard: true, iothread: true, cache: 'none', backupOnCreate: true,
  cpuUnits: 100, balloonMinMB: null, acpi: 'on', rtc: 'inherit', hotplug: 'network,disk,usb',
  startupOrder: null, startupUpDelay: null, startupDownDelay: null, diskAio: 'auto', netQueues: 0,
});

function nodeVmPreferenceFields() {
  const labeledSelect = (name, label, options) => field(label, select(name, options, undefined, '', { id: name }));
  const choice = (key, label, options) => labeledSelect(VM_PREFERENCE_FIELDS[key], label, options);
  const number = (key, label, min, max, placeholder) => field(label, input(VM_PREFERENCE_FIELDS[key], { type: 'number', min, max, placeholder }));
  const toggle = (name, label, title) => `<label class="check switch-check"${title ? ` title="${e(title)}"` : ''}><input type="checkbox" name="${name}"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(label)}</span></label>`;
  const prefToggle = (key, label, title) => toggle(VM_PREFERENCE_FIELDS[key], label, title);
  const inherit = ['inherit', '跟随模板'];
  return `<div class="node-vm-preset">
    <span>仅用于后续创建。自动模式保留模板的启动硬件。</span>
    ${btn('应用现代预设', 'secondary', 'data-vm-pref-preset', 'refresh')}
  </div>
  ${fieldGroup('主板与启动', `<div class="modal-grid">
    ${choice('machine', '机型', [['auto','自动（无模板用 q35）'], inherit, ['q35','q35（PCIe）'], ['pc','i440fx（传统兼容）']])}
    ${choice('bios', '引导固件', [['auto','自动（无模板用 UEFI）'], inherit, ['ovmf','OVMF（UEFI）'], ['seabios','SeaBIOS（传统 BIOS）']])}
    ${choice('acpi', 'ACPI 电源管理', [inherit, ['on','启用'], ['off','关闭']])}
    ${choice('rtc', '硬件时钟', [inherit, ['utc','UTC'], ['local','本地时间']])}
  </div><div class="wizard-checks">
    ${prefToggle('tpm', '添加 TPM 2.0')}
    ${prefToggle('secureBoot', '预置安全启动密钥', '仅在显式选择 OVMF 且新建 EFI 变量盘时生效；模板已有 EFI 盘时保留其固件设置')}
    ${prefToggle('onboot', '随宿主机开机启动')}
  </div><div class="modal-grid" data-vp-startup>
    ${number('startupOrder', '启动顺序（数值越小越先启动）', 0, 999999, '跟随模板')}
    ${number('startupUpDelay', '启动后等待（秒）', 0, 86400, '跟随模板')}
    ${number('startupDownDelay', '关机超时（秒）', 0, 86400, '跟随模板')}
  </div>`)}
  ${fieldGroup('处理器、内存与显示', `<div class="modal-grid">
    ${choice('cpuType', 'CPU 类型', [inherit, ['x86-64-v2','x86-64-v2'], ['x86-64-v2-AES','x86-64-v2-AES（推荐）'], ['x86-64-v3','x86-64-v3'], ['x86-64-v4','x86-64-v4'], ['host','host（透传宿主机指令集）'], ['kvm64','kvm64'], ['qemu64','qemu64']])}
    ${number('cpuUnits', 'CPU 调度权重', 1, 10000, '跟随模板')}
    ${choice('osType', '系统类型', [inherit, ['l26','Linux（现代内核）'], ['l24','Linux 2.4'], ['win11','Windows 11 / Server 2022、2025'], ['win10','Windows 10 / Server 2016、2019'], ['win8','Windows 8 / Server 2012'], ['win7','Windows 7 / Server 2008 R2'], ['w2k8','Windows Server 2008'], ['wvista','Windows Vista'], ['w2k3','Windows Server 2003'], ['w2k','Windows 2000'], ['wxp','Windows XP'], ['solaris','Solaris'], ['other','其他']])}
    ${choice('vga', '显示模式', [['auto','自动（无模板用标准 VGA）'], inherit, ['std','标准 VGA（VNC）'], ['virtio','VirtIO GPU'], ['qxl','QXL（SPICE）'], ['serial0','串口终端'], ['vmware','VMware 兼容'], ['none','无显示设备']])}
  </div><div class="wizard-checks">
    ${prefToggle('kvm', 'KVM 硬件虚拟化')}
    ${prefToggle('numa', '启用 NUMA')}
    ${prefToggle('tablet', 'USB 指针定位')}
    ${prefToggle('balloon', '启用内存气球')}
  </div><div class="modal-grid">
    ${number('balloonMinMB', '气球内存下限（MiB）', 16, 1048576, '留空等于商品内存')}
  </div>`)}
  ${fieldGroup('磁盘与网络', `<div class="modal-grid">
    ${choice('scsihw', 'SCSI 控制器', [['auto','自动（无模板用 VirtIO SCSI single）'], inherit, ['virtio-scsi-single','VirtIO SCSI single'], ['virtio-scsi-pci','VirtIO SCSI'], ['lsi','LSI 53C895A'], ['lsi53c810','LSI 53C810'], ['megasas','MegaRAID SAS'], ['pvscsi','VMware PVSCSI']])}
    ${choice('cache', '磁盘缓存', [['none','无缓存（推荐）'], ['writeback','Write back'], ['writethrough','Write through'], ['directsync','Direct sync'], ['unsafe','Write back（不安全）']])}
    ${choice('diskAio', '磁盘异步 I/O', [inherit, ['auto','自动（按存储后端选择）'], ['native','Native'], ['threads','Threads'], ['io_uring','io_uring']])}
    ${choice('netModel', '虚拟网卡模型', [['virtio','VirtIO（推荐）'], ['e1000','Intel E1000'], ['e1000e','Intel E1000e'], ['vmxnet3','VMware vmxnet3'], ['rtl8139','Realtek RTL8139']])}
    ${number('netQueues', 'VirtIO 网卡队列（0 自动）', 0, 64, '留空使用单队列')}
  </div><div class="wizard-checks">
    ${prefToggle('ssd', 'SSD 仿真')}
    ${prefToggle('discard', '丢弃 / TRIM')}
    ${prefToggle('iothread', '磁盘 I/O 线程', '仅对 VirtIO Block 或使用 VirtIO SCSI single 控制器的磁盘生效')}
    ${prefToggle('backupOnCreate', '磁盘纳入备份')}
  </div>`)}
  ${fieldGroup('设备热插拔', `<div class="modal-grid">
    ${labeledSelect('vpHotplugMode', '策略', [inherit, ['custom','自定义（不选则关闭）']])}
  </div><div class="wizard-checks" data-vp-hotplug>
    ${VM_HOTPLUG_FIELDS.map(([, name, label]) => toggle(name, label)).join('')}
  </div>`)}`;
}

function setNodeVmPreferences(form, prefs) {
  for (const [key, name] of Object.entries(VM_PREFERENCE_FIELDS)) {
    const control = form.elements[name];
    if (control.type === 'checkbox') control.checked = prefs[key] === true;
    else control.value = prefs[key] == null ? '' : String(prefs[key]);
  }
  form.elements.vpHotplugMode.value = prefs.hotplug === 'inherit' ? 'inherit' : 'custom';
  const devices = String(prefs.hotplug || '').split(',');
  for (const [device, name] of VM_HOTPLUG_FIELDS) form.elements[name].checked = devices.includes(device);
}

function readNodeVmPreferences(form) {
  const prefs = Object.fromEntries(Object.entries(VM_PREFERENCE_FIELDS).map(([key, name]) => {
    const control = form.elements[name];
    if (control.type === 'checkbox') return [key, control.checked && !control.disabled];
    if (control.type === 'number') return [key, control.disabled || control.value === '' ? null : Number(control.value)];
    return [key, control.value];
  }));
  prefs.hotplug = form.elements.vpHotplugMode.value === 'inherit' ? 'inherit' : VM_HOTPLUG_FIELDS
    .filter(([, name]) => form.elements[name].checked && !form.elements[name].disabled).map(([device]) => device).join(',') || '0';
  return prefs;
}

function syncNodeVmPreferenceFields(form) {
  const { vpBios, vpSecureBoot, vpKvm, vpCpuType, vpVga, vpTablet, vpScsihw, vpIothread, vpCache, vpDiskAio, vpNetModel, vpNetQueues, vpBalloon, vpBalloonMin, vpOnboot, vpHotplugMode } = form.elements;
  const syncControl = (control, available) => {
    control.closest('label').hidden = !available;
    control.disabled = !available;
    if (!available && control.type === 'checkbox') control.checked = false;
  };
  syncControl(vpSecureBoot, vpBios.value === 'ovmf');
  syncControl(vpTablet, !['serial0', 'none'].includes(vpVga.value));
  syncControl(vpIothread, ['auto', 'inherit', 'virtio-scsi-single'].includes(vpScsihw.value));
  syncControl(vpNetQueues, vpNetModel.value === 'virtio');
  syncControl(vpBalloonMin, vpBalloon.checked);
  form.querySelector('[data-vp-startup]').hidden = !vpOnboot.checked;
  for (const name of ['vpStartupOrder', 'vpStartupUp', 'vpStartupDown']) form.elements[name].disabled = !vpOnboot.checked;
  const customHotplug = vpHotplugMode.value === 'custom';
  form.querySelector('[data-vp-hotplug]').hidden = !customHotplug;
  for (const [, name] of VM_HOTPLUG_FIELDS) form.elements[name].disabled = !customHotplug;
  const nativeAio = vpDiskAio.querySelector('option[value="native"]');
  const nativeAvailable = ['none', 'directsync'].includes(vpCache.value);
  if (!nativeAvailable && vpDiskAio.value === 'native') vpDiskAio.value = 'auto';
  nativeAio.hidden = nativeAio.disabled = !nativeAvailable;
  const hostCpu = vpCpuType.querySelector('option[value="host"]');
  if (!vpKvm.checked && vpCpuType.value === 'host') vpCpuType.value = 'qemu64';
  hostCpu.hidden = hostCpu.disabled = !vpKvm.checked;
}

function nodeModal(existing, modernPreset) {
  const preset = { ...MODERN_VM_PREFERENCES, ...modernPreset };
  const draft = loadNodeWizardDraft(existing?.id);
  const p = existing?.pve || {};
  const ssh = existing?.ssh || {};
  const backup = existing?.backup || {};
  const cloud = backup.cloudConfig || {};
  const k = existing?.ikuai || {};
  const cap = existing?.capacity || {};
  const steps = [
    ['basic', '1. 基础与 PVE'],
    ['vm-prefs', '2. 虚拟机偏好'],
    ['network', '3. 爱快与网络'],
    ['ssh', '4. 节点 SSH'],
    ['backup', '5. 备份与快照'],
    ['capacity', '6. 容量与启用'],
  ];
  let currentStep = 0;
  const idField = existing ? '' : field('节点编号', input('id', { value: '', required: true, pattern: '[a-z0-9][a-z0-9-]{0,63}', placeholder: 'hk-1' }));

  modal(existing ? '编辑计算节点 · ' + existing.id : '添加计算节点（向导）', `
    <div class="wizard-steps" role="tablist">${steps.map(([key, label], idx) => `<button type="button" class="wizard-step${idx === 0 ? ' is-active' : ''}" data-wizard-step="${idx}" role="tab" aria-selected="${idx === 0}">${e(label)}</button>`).join('')}</div>
    <p class="muted wizard-hint" data-wizard-hint></p>

    <section class="wizard-pane" data-wizard-pane="0">
      <div class="modal-grid">${idField}
        ${field('节点名称', input('name', { value: existing?.name || '', required: true, placeholder: '香港节点 1' }))}
        ${field('驱动类型', select('driverType', [['pve','PVE'],['mock','Mock'],['manual','人工'],['zmf','ZMF']], existing?.driverType || 'pve'))}
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px"><span class="muted">填写地址与凭据后，可实时拉取节点存储池、网桥与物理机资源基数：</span>${btn('从节点自动获取配置', 'secondary', 'data-node-autofill', 'refresh')}</div>
      ${fieldGroup('PVE 连接与默认参数', `<div class="modal-grid" data-pve-fields>
        ${field('PVE 地址', input('pveEndpoint', { value: p.endpoint || '', placeholder: 'https://192.168.9.100:8006' }))}
        ${field('PVE 用户名', input('pveUsername', { value: p.username || 'root@pam', placeholder: 'root@pam' }))}
        ${field('PVE 节点名', input('pveNodeName', { value: p.nodeName || 'pve', required: true }))}
        ${field('存储池', input('pveStorage', { value: p.storage || 'local-lvm', required: true }))}
        ${field('默认网桥', input('pveBridge', { value: p.bridge || 'vmbr0', required: true }))}
        ${field('API Token（推荐）', input('pveToken', { value: '', placeholder: existing?.hasPveAuth ? '留空不修改' : 'user@realm!tokenid=uuid' }))}
        ${field('密码（Ticket 兼容）', input('pvePassword', { type: 'password', value: '', placeholder: existing?.hasPveAuth ? '留空不修改' : '使用 API Token 时可留空' }))}
        ${field('cloud-init 用户', input('pveCloudUser', { value: p.cloudUser || 'root', placeholder: 'root' }))}
        ${field('默认 DNS', input('pveNameserver', { value: p.nameserver || '', placeholder: '223.5.5.5' }))}
        ${field('cloud-init snippet', input('pveCicustom', { value: p.cicustom || '', placeholder: 'user=local:snippets/user.yaml' }))}
        ${field('请求超时 (ms)', input('pveTimeoutMs', { type: 'number', value: p.timeoutMs || 30000, min: 1000, max: 600000 }))}
      </div>
      <label class="check switch-check"><input type="checkbox" name="pveTlsVerify" ${p.tlsVerify !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>校验 PVE 证书</span></label>`)}
    </section>

    <section class="wizard-pane" data-wizard-pane="1" hidden>
      ${nodeVmPreferenceFields()}
      <div data-node-disk-io>
        <fieldset class="config-field"><legend>NAT 磁盘 I/O 默认限制</legend>
          ${diskIoFields(p.natDiskIoLimits, p.effectiveNatDiskIoLimits || DISK_IO_PRESET, '使用预设')}
        </fieldset>
        <fieldset class="config-field"><legend>独立 IP 磁盘 I/O 默认限制</legend>
          ${diskIoFields(p.dedicatedDiskIoLimits, p.effectiveDedicatedDiskIoLimits || DISK_IO_PRESET, '使用预设', 'dedicatedDiskIo')}
        </fieldset>
        <p class="muted">每盘预设读 / 写 100 / 50 MiB/s、3000 / 1500 IOPS。单项填 0 表示不限。修改仅影响之后的交付。</p>
      </div>
    </section>

    <section class="wizard-pane" data-wizard-pane="2" hidden>
      ${fieldGroup('爱快（iKuai）联动配置', `<div class="modal-grid">
        ${field('模式', select('ikuaiMode', [['mock','模拟（测试用）'],['v4','4.0 Token'],['legacy','旧版 Action']], k.mode || 'mock'))}
        ${field('爱快地址', input('ikuaiEndpoint', { value: k.endpoint || '', placeholder: 'https://192.168.9.1' }))}
        ${field('WAN 接口', input('ikuaiWanInterface', { value: k.wanInterface || 'wan1' }))}
        ${field('公网入口', input('ikuaiPublicHost', { value: k.publicHost || '', placeholder: '203.0.113.1' }))}
        ${field('端口范围', input('ikuaiPortRanges', { value: k.portRanges || '', placeholder: '30000-30100,32000-32200' }))}
        ${field('来源地址限制', input('ikuaiSrcAddr', { value: k.srcAddr || '', placeholder: '留空允许任意来源' }))}
        ${field('API Token', input('ikuaiToken', { value: '', placeholder: existing?.hasIkuaiAuth ? '留空不修改' : '4.0 Token' }))}
        ${field('旧版用户名', input('ikuaiUsername', { value: '', placeholder: 'admin' }))}
        ${field('旧版密码', input('ikuaiPassword', { type: 'password', value: '', placeholder: existing?.hasIkuaiAuth ? '留空不修改' : '' }))}
      </div><label class="check switch-check"><input type="checkbox" name="ikuaiTlsInsecure" ${k.tlsInsecure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>跳过爱快证书校验</span></label>`)}
      ${fieldGroup('网络配额', `<div class="modal-grid">
        ${field('单机 NAT 映射上限（0 不限）', input('maxNatRulesPerInstance', { type: 'number', min: 0, max: 1000, value: existing?.maxNatRulesPerInstance ?? '', placeholder: '跟随全局' }))}
        ${field('单机升降级带宽上限（Mbps）', input('bandwidthMaxMbps', { type: 'number', min: 1, max: 1000000, value: existing?.bandwidth?.maxMbps ?? '', placeholder: '跟随全局' }))}
        ${field('IP 回收冷却（分钟，0 立即释放）', input('ipCooldownMinutes', { type: 'number', min: 0, max: 525600, value: existing?.ipCooldownMinutes ?? '', placeholder: '跟随全局' }))}
      </div>`)}
    </section>

    <section class="wizard-pane" data-wizard-pane="3" hidden>
      ${fieldGroup('节点 SSH 直传', `<label class="check switch-check"><input type="checkbox" name="sshEnabled" ${ssh.enabled ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用节点 SSH（镜像传输、服务维护与物理网卡实时采样）</span></label><div class="modal-grid" data-ssh-fields>
        ${field('SSH 地址', input('sshHost', { value: ssh.host || '', placeholder: '192.168.9.100' }))}
        ${field('SSH 端口', input('sshPort', { type: 'number', value: ssh.port || 22, min: 1, max: 65535 }))}
        ${field('SSH 用户名', input('sshUsername', { value: ssh.username || '', placeholder: 'root' }))}
        ${field('认证方式', select('sshAuthType', [['password','密码'],['key','私钥']], ssh.authType || 'password'))}
        ${field('主机指纹', input('sshHostKeyFingerprint', { value: ssh.hostKeyFingerprint || '', placeholder: 'SHA256:...（推荐）' }))}
        ${field('SSH 密码', input('sshPassword', { type: 'password', value: '', placeholder: existing?.hasSshAuth ? '留空不修改' : '' }))}
        ${field('SSH 私钥', area('sshPrivateKey', '仅在使用私钥认证时填写；留空不修改', '', false))}
        ${field('私钥口令', input('sshPassphrase', { type: 'password', value: '', placeholder: existing?.hasSshAuth ? '留空不修改' : '' }))}
      </div>`)}
    </section>

    <section class="wizard-pane" data-wizard-pane="5" hidden>
      ${fieldGroup('快照与备份存储', `<div class="modal-grid">
        ${field('存储模式', select('storageMode', [['local','仅本地'],['cloud','仅云端直写（PBS/NFS/CIFS）'],['local_staging_cloud','本地暂存 + 云端持久']], backup.storageMode || 'local'))}
        ${field('本地 PVE 存储', input('localStorage', { value: backup.localStorage || 'local', placeholder: 'local' }))}
        ${field('本地 dump 目录', input('localDumpDir', { value: backup.localDumpDir || '', placeholder: '/var/lib/vz/dump' }))}
        ${field('云端协议', select('cloudProtocol', [['none','无'],['pbs','PBS'],['nfs','NFS'],['cifs','CIFS'],['s3','S3'],['webdav','WebDAV'],['sftp','SFTP'],['ftp','FTP']], backup.cloudProtocol || 'none'))}
        ${field('PVE 存储 ID', input('cloudStorageId', { value: backup.cloudStorageId || '', placeholder: 'pbs-backup / nfs-backup' }))}
        ${field('压缩', select('compression', [['zstd','zstd'],['lzo','lzo'],['gzip','gzip']], backup.compression || 'zstd'))}
        ${field('分片大小 (MB)', input('chunkSizeMB', { type: 'number', value: backup.chunkSizeMB || 16, min: 1, max: 1024 }))}
        ${field('快照上限（0 不限）', input('maxSnapshotsPerInstance', { type: 'number', value: backup.maxSnapshotsPerInstance ?? '', min: 0, max: 1000, placeholder: '跟随全局' }))}
        ${field('备份上限（0 不限）', input('maxBackupsPerInstance', { type: 'number', value: backup.maxBackupsPerInstance ?? '', min: 0, max: 1000, placeholder: '跟随全局' }))}
        ${field('实例销毁后的备份', select('deleteCloudBackupsOnDestroy', [['','跟随全局'],['true','删除'],['false','保留']], backup.deleteCloudBackupsOnDestroy == null ? '' : String(backup.deleteCloudBackupsOnDestroy)))}
      </div><div class="wizard-checks"><label class="check switch-check"><input type="checkbox" name="keepLocalAfterUpload" ${backup.keepLocalAfterUpload ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>上传成功后保留本地暂存</span></label></div>`)}
      <div data-cloud-config-wrap>${fieldGroup('云端连接参数与凭据', `<div class="modal-grid">
        ${field('S3 / WebDAV Endpoint', input('cloudEndpoint', { value: cloud.endpoint || '', placeholder: 'https://s3.example.com' }))}
        ${field('云端主机', input('cloudHost', { value: cloud.host || '', placeholder: 'sftp.example.com' }))}
        ${field('云端端口', input('cloudPort', { type: 'number', value: cloud.port || 0, min: 0, max: 65535 }))}
        ${field('S3 Bucket', input('cloudBucket', { value: cloud.bucket || '' }))}
        ${field('S3 区域', input('cloudRegion', { value: cloud.region || 'us-east-1' }))}
        ${field('对象前缀', input('cloudPrefix', { value: cloud.prefix || '', placeholder: 'idc/backups' }))}
        ${field('远端基础路径', input('cloudBasePath', { value: cloud.basePath || '', placeholder: '/backups' }))}
        ${field('PBS/NFS/CIFS 服务端', input('cloudServer', { value: cloud.server || '' }))}
        ${field('NFS 导出 / CIFS 共享', input('cloudExport', { value: cloud.export || cloud.share || '' }))}
        ${field('PBS Datastore', input('cloudDatastore', { value: cloud.datastore || '' }))}
        ${field('PBS TLS 指纹（自签名证书）', input('cloudPbsFingerprint', { value: cloud.fingerprint || '', maxlength: 95 }))}
        ${field('S3 Access Key', input('backupAccessKey', { value: '', placeholder: existing?.hasBackupAuth ? '留空不修改' : '' }))}
        ${field('S3 Secret Key', input('backupSecretKey', { type: 'password', value: '', placeholder: existing?.hasBackupAuth ? '留空不修改' : '' }))}
        ${field('云端用户名', input('backupUsername', { value: '', placeholder: existing?.hasBackupAuth ? '留空不修改' : 'WebDAV / SFTP / FTP' }))}
        ${field('云端密码', input('backupPassword', { type: 'password', value: '', placeholder: existing?.hasBackupAuth ? '留空不修改' : '' }))}
        ${field('SFTP 私钥', area('backupPrivateKey', 'SFTP 私钥；留空不修改', '', false))}
        ${field('私钥口令', input('backupPassphrase', { type: 'password', value: '', placeholder: existing?.hasBackupAuth ? '留空不修改' : '' }))}
      </div><div class="wizard-checks"><label class="check switch-check"><input type="checkbox" name="cloudForcePathStyle" ${cloud.forcePathStyle !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>S3 使用 Path Style</span></label><label class="check switch-check"><input type="checkbox" name="cloudInsecure" ${cloud.insecure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>跳过 TLS/SSH 校验</span></label><label class="check switch-check"><input type="checkbox" name="cloudSecure" ${cloud.secure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>FTP 使用 FTPS</span></label></div>`)}</div>
    </section>

    <section class="wizard-pane" data-wizard-pane="4" hidden>
      ${fieldGroup('资源容量与超开配置', `<div class="modal-grid">
        ${field('CPU 基数', input('cpuBase', { type: 'number', value: cap.cpuBase ?? 0, min: 0 }))}
        ${field('CPU 超开比', input('cpuOvercommit', { type: 'number', value: cap.cpuOvercommit ?? 1, min: 1, max: 10, step: 0.1 }))}
        ${field('内存基数 (MB)', input('memMbBase', { type: 'number', value: cap.memMbBase ?? 0, min: 0 }))}
        ${field('内存超开比', input('memOvercommit', { type: 'number', value: cap.memOvercommit ?? 1, min: 1, max: 10, step: 0.1 }))}
        ${field('磁盘基数 (GB)', input('diskGbBase', { type: 'number', value: cap.diskGbBase ?? 0, min: 0 }))}
      </div>`)}
      ${fieldGroup('可用性监控', `<div class="modal-grid">
        ${field('公开可用性监控', overrideSelect('availabilityProbe', existing?.availabilityProbe, '跟随全局'))}
      </div>`)}
      <label class="check switch-check"><input type="checkbox" name="enabled" ${existing?.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用此计算节点</span></label>
    </section>
  `, existing ? '保存节点' : '完成创建', async values => {
    const body = {
      ...(existing ? {} : { id: values.id }),
      name: values.name,
      driverType: values.driverType,
      enabled: values.enabled === 'on',
      availabilityProbe: optionalBoolean(values.availabilityProbe),
      bandwidth: { maxMbps: values.bandwidthMaxMbps === '' ? null : Number(values.bandwidthMaxMbps) },
      maxNatRulesPerInstance: values.maxNatRulesPerInstance === '' ? null : Number(values.maxNatRulesPerInstance),
      ipCooldownMinutes: values.ipCooldownMinutes === '' ? null : Number(values.ipCooldownMinutes),
      pve: {
        endpoint: values.pveEndpoint,
        username: values.pveUsername,
        nodeName: values.pveNodeName,
        storage: values.pveStorage,
        bridge: values.pveBridge,
        templateVmid: p.templateVmid || '',
        imageSources: p.imageSources || {},
        cloudUser: values.pveCloudUser,
        nameserver: values.pveNameserver,
        cicustom: values.pveCicustom,
        rescueIso: p.rescueIso || '',
        winRescueIso: p.winRescueIso || '',
        timeoutMs: Number(values.pveTimeoutMs || 30000),
        tlsVerify: values.pveTlsVerify === 'on',
        cloudInit: true,
        ...(values.driverType === 'pve' ? {
          natDiskIoLimits: readDiskIoFields(values),
          dedicatedDiskIoLimits: readDiskIoFields(values, 'dedicatedDiskIo'),
        } : {}),
        vmPreferences: readNodeVmPreferences(form)
      },
      ssh: {
        enabled: values.sshEnabled === 'on', host: values.sshHost, port: Number(values.sshPort || 22), username: values.sshUsername,
        authType: values.sshAuthType, hostKeyFingerprint: values.sshHostKeyFingerprint
      },
      backup: {
        storageMode: values.storageMode, localStorage: values.localStorage, localDumpDir: values.localDumpDir,
        cloudProtocol: values.cloudProtocol, cloudStorageId: values.cloudStorageId, compression: values.compression,
        chunkSizeMB: Number(values.chunkSizeMB),
        maxSnapshotsPerInstance: values.maxSnapshotsPerInstance === '' ? null : Number(values.maxSnapshotsPerInstance),
        maxBackupsPerInstance: values.maxBackupsPerInstance === '' ? null : Number(values.maxBackupsPerInstance),
        keepLocalAfterUpload: values.keepLocalAfterUpload === 'on',
        deleteCloudBackupsOnDestroy: optionalBoolean(values.deleteCloudBackupsOnDestroy),
        cloudConfig: { endpoint: values.cloudEndpoint, host: values.cloudHost, port: Number(values.cloudPort || 0), bucket: values.cloudBucket, region: values.cloudRegion, prefix: values.cloudPrefix, basePath: values.cloudBasePath, server: values.cloudServer, export: values.cloudExport, share: values.cloudProtocol === 'cifs' ? values.cloudExport : '', datastore: values.cloudDatastore, fingerprint: values.cloudPbsFingerprint, forcePathStyle: values.cloudForcePathStyle === 'on', secure: values.cloudSecure === 'on', insecure: values.cloudInsecure === 'on' }
      },
      ikuai: {
        mode: values.ikuaiMode,
        endpoint: values.ikuaiEndpoint,
        wanInterface: values.ikuaiWanInterface,
        srcAddr: values.ikuaiSrcAddr,
        tlsInsecure: values.ikuaiTlsInsecure === 'on',
        publicHost: values.ikuaiPublicHost,
        portRanges: values.ikuaiPortRanges
      },
      capacity: {
        cpuBase: Number(values.cpuBase),
        cpuOvercommit: Number(values.cpuOvercommit),
        memMbBase: Number(values.memMbBase),
        memOvercommit: Number(values.memOvercommit),
        diskGbBase: Number(values.diskGbBase)
      },
      pveToken: values.pveToken || undefined,
      pvePassword: values.pvePassword || undefined,
      sshPassword: values.sshPassword || undefined, sshPrivateKey: values.sshPrivateKey || undefined, sshPassphrase: values.sshPassphrase || undefined,
      backupAccessKey: values.backupAccessKey || undefined, backupSecretKey: values.backupSecretKey || undefined, backupUsername: values.backupUsername || undefined, backupPassword: values.backupPassword || undefined, backupPrivateKey: values.backupPrivateKey || undefined, backupPassphrase: values.backupPassphrase || undefined,
      ikuaiToken: values.ikuaiToken || undefined,
      ikuaiUsername: values.ikuaiUsername || undefined,
      ikuaiPassword: values.ikuaiPassword || undefined
    };
    const savedNode = await api(existing ? '/admin/compute-nodes/' + existing.id : '/admin/compute-nodes', existing ? 'PATCH' : 'POST', body);
    clearNodeWizardDraft(existing?.id);
    dialog.close();
    flash(existing ? '计算节点已保存' : '计算节点已创建');
    await render();
    if (!existing && savedNode?.id) {
      const createdId = savedNode.id;
      modal(`节点 ${createdId} 已创建`, alertBox(`计算节点「${e(savedNode.name || createdId)}」创建成功。建议立即进入「模板与组件」导入系统模板、设定默认模板并启用救援镜像。`) + zPanel([
        ['节点编号', `<code>${e(createdId)}</code>`],
        ['PVE 地址', e(savedNode.pve?.endpoint || '—')],
        ['默认网桥 / 存储', e(`${savedNode.pve?.bridge || 'vmbr0'} / ${savedNode.pve?.storage || 'local-lvm'}`)],
      ]), '进入模板与组件', async () => {
        dialog.close();
        await nodeComponentsModal(createdId);
      }, { draft: false });
      const skipBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
      if (skipBtn) skipBtn.textContent = '稍后配置';
    }
  }, { draft: false });

  dialog.classList.add('wizard-dialog');
  const form = dialog.querySelector('form');
  const footer = form.querySelector('.modal-footer');
  setNodeVmPreferences(form, p.vmPreferences || preset);
  const submitBtn = footer.querySelector('[type="submit"]');
  const cancelBtn = footer.querySelector('[data-close-dialog]');
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'btn secondary';
  prevBtn.textContent = '上一步';
  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'btn primary';
  nextBtn.textContent = '下一步';
  footer.insertBefore(prevBtn, submitBtn);
  footer.insertBefore(nextBtn, submitBtn);

  const hints = [
    '第 1 步：设置节点识别信息及这台 PVE 宿主机的 :8006 API 连接、存储与默认网桥。',
    '第 2 步：虚拟机偏好',
    '第 3 步：配置该节点对应的爱快（iKuai）路由器地址、公网入口与 NAT 端口池（可先选模拟模式）。',
    '第 4 步：按需开启节点 SSH，用于物理网卡实时采样、模板和救援镜像传输、在线升级与断点续传。',
    '第 5 步：配置节点本地/云端快照备份模式、限额与云端存储协议；仅本地备份可跳过云端参数。',
    '第 6 步：设置物理机总容量基数与超开比；保存后可在列表点击「连通性测试」验证。',
  ];
  const hintBox = form.querySelector('[data-wizard-hint]');
  const panes = [...form.querySelectorAll('[data-wizard-pane]')];
  const stepBtns = [...form.querySelectorAll('[data-wizard-step]')];

  const validatePane = idx => {
    const pane = panes[idx];
    for (const inputEl of pane.querySelectorAll('input, select, textarea')) {
      if (inputEl.closest('[hidden]') || inputEl.disabled) continue;
      if (!inputEl.checkValidity()) {
        inputEl.reportValidity();
        return false;
      }
    }
    return true;
  };

  const draftKeyId = existing?.id;
  const persistDraft = () => {
    const values = {};
    for (const el of form.elements) {
      if (!el.name || NODE_SECRET_KEYS.has(el.name)) continue;
      values[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    saveNodeWizardDraft(draftKeyId, { step: currentStep, values });
  };

  const resetDraftBtn = document.createElement('button');
  resetDraftBtn.type = 'button';
  resetDraftBtn.className = 'btn text-btn';
  resetDraftBtn.textContent = '清空草稿';
  resetDraftBtn.hidden = !draft;
  resetDraftBtn.addEventListener('click', () => {
    clearNodeWizardDraft(draftKeyId);
    dialog.close();
    nodeModal(existing, modernPreset);
    flash('已清空未保存草稿');
  });
  footer.insertBefore(resetDraftBtn, footer.firstChild);

  const setStep = (idx, save = true) => {
    currentStep = Math.max(0, Math.min(steps.length - 1, idx));
    panes.forEach((pane, i) => { pane.hidden = i !== currentStep; });
    stepBtns.forEach((btnEl, i) => {
      btnEl.classList.toggle('is-active', i === currentStep);
      btnEl.setAttribute('aria-selected', String(i === currentStep));
    });
    if (hintBox) hintBox.textContent = hints[currentStep];
    if (cancelBtn) cancelBtn.hidden = false;
    prevBtn.hidden = currentStep === 0;
    nextBtn.hidden = currentStep === steps.length - 1;
    submitBtn.hidden = !existing && currentStep < steps.length - 1;
    if (save) persistDraft();
  };

  stepBtns.forEach(btnEl => btnEl.addEventListener('click', () => {
    const target = Number(btnEl.dataset.wizardStep);
    if (target > currentStep && !validatePane(currentStep)) return;
    setStep(target);
  }));
  prevBtn.addEventListener('click', () => setStep(currentStep - 1));
  nextBtn.addEventListener('click', () => { if (validatePane(currentStep)) setStep(currentStep + 1); });
  form.addEventListener('invalid', event => {
    if (event.target !== form.querySelector('input:invalid, select:invalid, textarea:invalid')) return;
    const step = panes.indexOf(event.target.closest('[data-wizard-pane]'));
    if (step >= 0 && step !== currentStep) setStep(step, false);
  }, true);

  const storageMode = dialog.querySelector('[name="storageMode"]');
  const cloudProtocol = dialog.querySelector('[name="cloudProtocol"]');
  const cloudWrap = dialog.querySelector('[data-cloud-config-wrap]');
  const pbsFingerprint = form.elements.cloudPbsFingerprint;
  const sshEnabled = dialog.querySelector('[name="sshEnabled"]');
  const sshFields = dialog.querySelector('[data-ssh-fields]');
  const syncConditional = () => {
    syncNodeVmPreferenceFields(form);
    const managesDisks = form.elements.driverType.value === 'pve';
    form.querySelector('[data-node-disk-io]').hidden = !managesDisks;
    syncDiskIoFields(form, managesDisks);
    syncDiskIoFields(form, managesDisks, 'dedicatedDiskIo');
    if (storageMode && cloudProtocol) {
      const mode = storageMode.value;
      const allowed = mode === 'local' ? ['none'] : mode === 'cloud' ? ['pbs', 'nfs', 'cifs'] : ['s3', 'webdav', 'sftp', 'ftp'];
      [...cloudProtocol.options].forEach(option => { option.disabled = !allowed.includes(option.value); });
      if (!allowed.includes(cloudProtocol.value)) cloudProtocol.value = allowed[0];
      if (cloudWrap) cloudWrap.hidden = mode === 'local' || cloudProtocol.value === 'none';
      pbsFingerprint.disabled = cloudProtocol.value !== 'pbs';
      pbsFingerprint.closest('.field').hidden = pbsFingerprint.disabled;
    }
    if (sshEnabled && sshFields) sshFields.hidden = !sshEnabled.checked;
  };

  if (draft?.values) {
    for (const el of form.elements) {
      if (!el.name || NODE_SECRET_KEYS.has(el.name) || !Object.hasOwn(draft.values, el.name)) continue;
      if (el.type === 'checkbox') el.checked = Boolean(draft.values[el.name]);
      else el.value = String(draft.values[el.name] ?? '');
    }
    const tip = document.createElement('span');
    tip.className = 'badge warning';
    tip.textContent = '已恢复上次未提交草稿（密码/密钥需重新确认）';
    form.querySelector('.wizard-steps')?.insertAdjacentElement('afterend', tip);
  }

  form.addEventListener('input', () => { resetDraftBtn.hidden = false; persistDraft(); });
  form.addEventListener('change', () => { resetDraftBtn.hidden = false; persistDraft(); });

  storageMode?.addEventListener('change', syncConditional);
  cloudProtocol?.addEventListener('change', syncConditional);
  sshEnabled?.addEventListener('change', syncConditional);
  form.elements.driverType.addEventListener('change', syncConditional);
  form.elements.diskIoMode.addEventListener('change', syncConditional);
  form.elements.dedicatedDiskIoMode.addEventListener('change', syncConditional);
  for (const name of ['vpBios', 'vpKvm', 'vpCpuType', 'vpVga', 'vpScsihw', 'vpOnboot', 'vpBalloon', 'vpHotplugMode', 'vpNetModel', 'vpCache']) {
    form.elements[name].addEventListener('change', syncConditional);
  }
  form.querySelector('[data-vm-pref-preset]').addEventListener('click', () => {
    setNodeVmPreferences(form, preset);
    syncConditional();
    persistDraft();
    resetDraftBtn.hidden = false;
    flash('已应用现代预设，安全启动默认关闭');
  });
  syncConditional();
  setStep(Number.isInteger(draft?.step) ? draft.step : 0, Boolean(draft));
  form.querySelector('[data-node-autofill]')?.addEventListener('click', (ev) => runAction(ev.currentTarget, async () => {
    const fd = new FormData(form);
    const pveEndpoint = String(fd.get('pveEndpoint') || '').trim();
    const pveNodeName = String(fd.get('pveNodeName') || '').trim() || 'pve';
    const pveUsername = String(fd.get('pveUsername') || '').trim() || 'root@pam';
    const pveToken = String(fd.get('pveToken') || '').trim();
    const pvePassword = String(fd.get('pvePassword') || '').trim();
    const driverType = String(fd.get('driverType') || existing?.driverType || 'pve');
    const useFormCreds = !existing || Boolean(pveToken || pvePassword || (pveEndpoint && pveEndpoint !== (p.endpoint || '')));
    const d = useFormCreds
      ? await api('/admin/compute-nodes/discover', 'POST', {
          id: existing?.id || String(fd.get('id') || 'probe-preview').trim() || 'probe-preview',
          name: String(fd.get('name') || existing?.name || 'probe').trim() || 'probe',
          driverType,
          pve: {
            endpoint: pveEndpoint,
            username: pveUsername,
            nodeName: pveNodeName,
            storage: String(fd.get('pveStorage') || '').trim() || 'local-lvm',
            bridge: String(fd.get('pveBridge') || '').trim() || 'vmbr0',
            timeoutMs: Number(fd.get('pveTimeoutMs') || 30000),
            tlsVerify: form.elements.pveTlsVerify?.checked !== false,
          },
          ...(pveToken ? { pveToken } : {}),
          ...(pvePassword ? { pvePassword } : {}),
        })
      : await api('/admin/compute-nodes/' + encodeURIComponent(existing.id) + '/discover', 'POST', {});
    const nets = (d.networks || []).filter(n => ['bridge', 'OVSBridge', 'vnet'].includes(String(n.type || '')) || /^vmbr\d+/i.test(String(n.iface || '')));
    const stores = (d.storage || []).filter(s => s.active !== false);
    const cpuCount = Number(d.status?.cpuinfo?.cpus || 0);
    const memMB = Math.floor(Number(d.status?.memory?.total || 0) / 1024 ** 2);
    const curStore = form.elements.pveStorage?.value || '';
    const matchedStore = stores.find(s => s.storage === curStore) || stores.find(s => /lvm|zfs|ceph|rbd/i.test(s.type)) || stores[0];
    const diskGB = Math.floor(Number(matchedStore?.total || 0) / 1024 ** 3);
    if (d.node && form.elements.pveNodeName) form.elements.pveNodeName.value = d.node;
    if (matchedStore?.storage && form.elements.pveStorage && (!curStore || !existing)) form.elements.pveStorage.value = matchedStore.storage;
    if (nets[0]?.iface && form.elements.pveBridge && (!form.elements.pveBridge.value || !existing)) form.elements.pveBridge.value = nets[0].iface;
    if (cpuCount > 0 && form.elements.cpuBase) form.elements.cpuBase.value = String(cpuCount);
    if (memMB > 0 && form.elements.memMbBase) form.elements.memMbBase.value = String(memMB);
    if (diskGB > 0 && form.elements.diskGbBase) form.elements.diskGbBase.value = String(diskGB);
    if (nets.length && form.elements.pveBridge) form.elements.pveBridge.setAttribute('title', '可用网桥: ' + nets.map(n => n.iface).join(', '));
    if (stores.length && form.elements.pveStorage) form.elements.pveStorage.setAttribute('title', '可用存储: ' + stores.map(s => s.storage).join(', '));
    persistDraft();
    flash('已获取：节点 ' + d.node + ' · 网桥 ' + (nets.map(n => n.iface).join('/') || '—') + ' · 存储 ' + (stores.map(s => s.storage).join('/') || '—') + ' · ' + cpuCount + 'C/' + Math.round(memMB / 1024) + 'G/' + diskGB + 'G');
  }, '探测中...'));
}
async function ipImportModalWithPool(defaultPool, onSaved, nodes = []) {
  if (!nodes.length) throw new Error('请先添加计算节点');
  const currentNode = selectedIpPoolNode();
  const importNode = nodes.find(node => node.id === currentNode) || nodes[0];
  modal(defaultPool === 'ipv6' ? '导入 IPv6 地址库' : '导入 IP 地址', `
    <div class="modal-grid">
      ${field('节点', select('nodeId', nodes.map(node => [node.id, node.id + ' · ' + node.name]), importNode.id))}
      ${field('池类型', select('poolType', [['nat','NAT 私网 (IPv4)'],['public','独立公网 (IPv4)'],['ipv6','IPv6 公网地址库']], defaultPool))}
      ${field('网关', input('gateway', { placeholder: '192.168.9.1 或 240e::1' }))}
      ${field('前缀长度', input('prefix', { type: 'number', value: defaultPool === 'ipv6' ? 64 : 24, min: 1, max: 128 }))}
      ${field('网桥覆盖', input('bridgeOverride', { placeholder: '留空使用节点绑定网桥' }))}
    </div>
    ${field('地址列表', area('addresses', '每行一个地址、范围或 CIDR，例如 192.168.9.200-192.168.9.220 或 240e::10-240e::50 或 240e:100::/120', '', true))}
  `, '导入', async values => {
    const created = await api('/admin/ip-addresses', 'POST', { ...values, prefix: Number(values.prefix) });
    dialog.close(); flash(`已导入 ${created.length} 个 IP 地址`);
    onSaved(created);
  });
  const poolSel = dialog.querySelector?.('[name="poolType"]');
  const prefixEl = dialog.querySelector?.('[name="prefix"]');
  poolSel?.addEventListener('change', () => {
    if (!prefixEl) return;
    if (poolSel.value === 'ipv6' && prefixEl.value === '24') prefixEl.value = '64';
    else if (poolSel.value !== 'ipv6' && prefixEl.value === '64') prefixEl.value = '24';
  });
}

async function natRuleModal(trigger, onSaved, refresh) {
  const data = await api('/admin/compute-nodes');
  if (!trigger.isConnected) return;
  const nodes = data.nodes || [];
  if (!nodes.length) throw new Error('请先添加计算节点');
  modal('添加 NAT 规则', `
    <div class="modal-grid">
      ${field('节点', select('nodeId', nodes.map(node => [node.id, node.id + ' · ' + node.name]), nodes[0].id))}
      ${field('WAN 接口', input('wanInterface', { value: 'wan1', required: true }))}
      ${field('公网 IP', input('publicIp', { required: true, placeholder: '203.0.113.1' }))}
      ${field('公网端口', input('publicPort', { type: 'number', min: 1, max: 65535, required: true }))}
      ${field('私网 IP', input('privateIp', { required: true, placeholder: '192.168.9.200' }))}
      ${field('私网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22, required: true }))}
      ${field('协议', select('protocol', [['tcp','TCP'],['udp','UDP']], 'tcp'))}
    </div>
  `, '创建', async values => {
    let created;
    try {
      created = await api('/admin/nat-rules', 'POST', { ...values, publicPort: Number(values.publicPort), privatePort: Number(values.privatePort) });
    } catch (error) {
      if (error.status >= 500) void refresh().catch(() => {});
      throw error;
    }
    dialog.close(); flash('NAT 规则已创建');
    onSaved(created);
  });
}

function userAdminModal(existing) {
  const u = existing || { name: '', username: '', email: '', role: 'customer', balance: 0, disabled: false, mustChangePassword: false };
  const roleOptions = session.user?.role === 'super_admin'
    ? [['customer', '普通用户'], ['admin', '管理员'], ['super_admin', '超级管理员']]
    : [['customer', '普通用户'], ['admin', '管理员']];
  modal(existing ? `编辑用户 · #${u.id}` : '添加用户', `<div class="modal-grid">
    ${field('姓名', input('name', { value: u.name, required: true, maxlength: 60, placeholder: '张三' }))}
    ${field('用户名', input('username', { value: u.username || '', minlength: 3, maxlength: 32, placeholder: '3-32位字母数字或._-' }))}
    ${field('邮箱', input('email', { type: 'email', value: u.email || '', maxlength: 254, placeholder: 'user@example.com' }))}
    ${field(existing ? '重置密码（留空不改）' : '登录密码（至少 12 位）', input('password', { type: 'password', minlength: 12, maxlength: 128, required: !existing, placeholder: existing ? '留空不修改' : '至少 12 位字符' }))}
    ${field('角色', select('role', roleOptions, u.role || 'customer'))}
    ${field('可用余额（元）', input('balanceYuan', { type: 'number', min: 0, step: 0.01, value: ((u.balance || 0) / 100).toFixed(2), placeholder: '0.00' }))}
  </div>
  <div class="wizard-checks">
    <label class="check switch-check"><input type="checkbox" name="disabled" ${u.disabled ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>禁用账户</span></label>
    <label class="check switch-check"><input type="checkbox" name="mustChangePassword" ${u.mustChangePassword ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>首次登录强制改密</span></label>
  </div>`, existing ? '保存' : '创建用户', async values => {
    const payload = {
      name: values.name,
      username: values.username || '',
      email: values.email || '',
      role: values.role,
      balance: values.balanceYuan === '' ? undefined : Math.round(Number(values.balanceYuan) * 100),
      disabled: values.disabled === 'on',
      mustChangePassword: values.mustChangePassword === 'on',
    };
    if (values.password) payload.password = values.password;
    await api(existing ? `/admin/users/${u.id}` : '/admin/users', existing ? 'PATCH' : 'POST', payload);
    dialog.close();
    flash(existing ? '用户信息已更新' : '用户已创建');
    await render();
  });
}
function adjustBalanceModal(u) {
  let mode = 'add';
  const curCents = Number(u.balance || 0);
  const fmtCny = c => `¥${(Number(c || 0) / 100).toFixed(2)}`;
  const body = `
    <p class="muted" style="margin-bottom:8px">选择操作模式并输入金额</p>
    <p id="adj-preview" style="margin-bottom:14px;font-variant-numeric:tabular-nums">当前额度: <strong>${fmtCny(curCents)}</strong> +¥0.00 = <strong>${fmtCny(curCents)}</strong></p>
    <div class="z-modal-field">
      <span class="z-modal-label">模式</span>
      <div class="option-row" role="group" aria-label="调账模式">
        ${btn('添加', 'option selected', 'data-adj-mode="add"')}
        ${btn('减少', 'option', 'data-adj-mode="subtract"')}
        ${btn('覆盖', 'option', 'data-adj-mode="set"')}
      </div>
    </div>
    ${field('金额 (CNY)', input('amountYuan', { type: 'number', min: 0, step: 0.01, required: true, placeholder: '输入金额（CNY）' }))}
    ${field('备注说明（选填）', input('note', { maxlength: 200, placeholder: '例如：线下转账调账 / 活动赠送' }))}
  `;
  modal(`调整额度 · ${u.username || u.name} (#${u.id})`, body, '确认', async values => {
    const rawAmt = Number(values.amountYuan);
    if (!Number.isFinite(rawAmt) || rawAmt < 0 || (mode !== 'set' && rawAmt <= 0)) {
      throw new Error(mode === 'set' ? '请输入有效的非负金额' : '请输入大于 0 的金额');
    }
    const amountCents = Math.round(rawAmt * 100);
    await api(`/admin/users/${u.id}/adjust-balance`, 'POST', { mode, amount: amountCents, note: values.note || '' });
    dialog.close();
    flash('用户额度已更新');
    await render();
  }, { draft: false });

  const amtInput = dialog.querySelector('[name="amountYuan"]');
  const preview = dialog.querySelector('#adj-preview');
  const updatePreview = () => {
    const raw = Number(amtInput?.value || 0);
    const cents = Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) : 0;
    const next = mode === 'add' ? curCents + cents : mode === 'subtract' ? Math.max(0, curCents - cents) : cents;
    const opSign = mode === 'add' ? `+${fmtCny(cents)}` : mode === 'subtract' ? `-${fmtCny(cents)}` : `→ ${fmtCny(cents)}`;
    if (preview) preview.innerHTML = `当前额度: <strong>${fmtCny(curCents)}</strong> ${opSign} = <strong>${fmtCny(next)}</strong>`;
  };
  dialog.querySelectorAll('[data-adj-mode]').forEach(b => b.addEventListener('click', () => {
    mode = b.dataset.adjMode;
    dialog.querySelectorAll('[data-adj-mode]').forEach(x => x.classList.toggle('selected', x.dataset.adjMode === mode));
    updatePreview();
  }));
  amtInput?.addEventListener('input', updatePreview);
}

async function userDetailModal(userId) {
  const u = await api(`/admin/users/${userId}`);
  const bindings = u.oauthBindings || {};
  const roField = (label, val) => `<div class="z-ro-field"><span>${e(label)}</span><div class="z-ro-box">${e(val || '-')}</div></div>`;
  const bindText = (provider, fallback = '') => {
    const b = bindings[provider];
    if (b?.id) return b.username ? `${b.id} (${b.username})` : String(b.id);
    return fallback || '-';
  };
  const roleLabel = r => r === 'super_admin' ? '超级管理员' : r === 'admin' ? '管理员' : '普通用户';
  const body = `
    <div class="z-user-detail-head">
      <div>
        <strong>${e(u.username || u.name)}</strong> <span class="muted">#${u.id}</span>
        <div class="muted" style="margin-top:2px">${e(roleLabel(u.role))} · ${u.disabled ? '已禁用' : '已启用'} · 实例 ${u.stats?.instances ?? 0} · 订单 ${u.stats?.orders ?? 0}</div>
      </div>
      <div class="action-row" style="margin-top:0">
        ${canManageUserVms(u) ? btn('名下虚拟机', 'secondary', 'data-ud-vms', 'server') : ''}
        ${btn('调整额度', 'primary', 'data-ud-adjust')}
        ${btn('编辑资料', 'secondary', 'data-ud-edit')}
      </div>
    </div>
    <div class="z-ro-grid">
      ${roField('可用余额', formatMoney(u.balance))}
      ${roField('姓名', u.name)}
      ${roField('用户名', u.username || '-')}
      ${roField('注册时间', date(u.createdAt))}
    </div>
    <div class="section-label">绑定信息</div>
    <p class="muted" style="margin-bottom:10px">第三方账户绑定（只读，由用户在“安全与访问”中管理）</p>
    <div class="z-ro-stack">
      ${roField('GitHub ID', bindText('github'))}
      ${roField('Discord ID', bindText('discord'))}
      ${roField('OIDC ID', bindText('oidc'))}
      ${roField('WeChat ID', bindText('wechat'))}
      ${roField('LinuxDO ID', bindText('linuxdo'))}
      ${roField('邮箱', u.email || '-')}
      ${roField('Telegram ID', bindText('telegram', u.telegram))}
    </div>
    ${(u.transactions || []).length ? `<div class="section-label" style="margin-top:16px">近期余额变动</div><div class="table-wrap" style="margin:0"><table><thead><tr><th>时间</th><th>类型</th><th>金额</th><th>余额</th><th>说明</th></tr></thead><tbody>${u.transactions.slice(0, 6).map(tx => `<tr><td>${date(tx.createdAt)}</td><td>${e(tx.type)}</td><td>${tx.amount >= 0 ? '+' : ''}${formatMoney(tx.amount)}</td><td>${formatMoney(tx.balance)}</td><td>${e(tx.note || '—')}</td></tr>`).join('')}</tbody></table></div>` : ''}
  `;
  modal(`用户详情 · ${u.username || u.name}`, body, '关闭', async () => dialog.close(), { draft: false });
  dialog.classList.add('wizard-dialog');
  dialog.querySelector('[data-ud-vms]')?.addEventListener('click', async () => {
    dialog.close();
    await navigate(userVmsPath(u.id));
  });
  dialog.querySelector('[data-ud-adjust]')?.addEventListener('click', () => adjustBalanceModal(u));
  dialog.querySelector('[data-ud-edit]')?.addEventListener('click', () => userAdminModal(u));
}

async function adminDiskIoModal(id, trigger) {
  const path = `/admin/instances/${id}/disk-io`;
  const state = await api(path);
  if (!trigger.isConnected) return;
  const label = { unmanaged: '平台未设置', applied: '节点已应用', pending: '待生效', unconfirmed: '未确认' };
  const describe = limits => {
    const [read, write, rd, wr] = diskIoSummary(limits);
    return limits ? `${read} / ${write} MiB/s · ${rd} / ${wr} IOPS` : '—';
  };
  modal(`磁盘 I/O · ${state.name}`, info([
    ['状态', e(label[state.status] || '未确认')], ['磁盘槽位', e(state.disks.join('、') || '—')],
    ['已保存策略（读 / 写）', e(describe(state.limits))],
    ['节点 / 商品当前默认（读 / 写）', e(describe(state.defaults))],
  ]) + diskIoFields(state.override, state.limits || state.defaults, '应用当前默认')
    + `<p class="muted">${diskIoHelp}</p>`
    + alertBox('保存不会重启实例。若显示待生效，请选择合适的时间完整关机再开机。'),
  '保存并应用', async values => {
    const result = await api(path, 'PATCH', { limits: readDiskIoFields(values) });
    dialog.close();
    if (result.status === 'applied') flash('磁盘 I/O 限制已应用');
    else if (result.status === 'pending') flash('配置已保存，完整关机再开机后生效');
    else flash('策略已保存，但节点结果未确认，请重新打开核对', true);
  }, { draft: false });
  const form = dialog.querySelector('form');
  form.elements.diskIoMode.addEventListener('change', () => syncDiskIoFields(form));
}

function adminInstanceEditModal(instance, path, { userScoped = false } = {}) {
  const limitField = (name, label) => field(label, input(name, {
    type: 'number', min: 0, max: 1000, value: instance[name] ?? '', placeholder: '跟随商品、节点或全局',
  }));
  const nat = (instance.networkMode || instance.product?.networkMode) !== 'dedicated';
  const fields = [
    ...(userScoped ? [field('名称', input('name', { value: instance.name, required: true, maxlength: 120 })),
      field('备注', input('remark', { value: instance.remark || '', maxlength: 120 }))] : []),
    field('登记 IP（留空清除）', input('ip', { value: instance.ip, maxlength: 45 })),
    field('带宽上限（Mbps）', input('bandwidth', { type: 'number', min: 1, max: 1000000, value: instance.product?.bandwidth || '' })),
    ...(nat ? [limitField('maxNatRules', '端口映射上限（0 不限）')] : []),
    limitField('maxSnapshots', '快照上限（0 不限）'),
    limitField('maxBackups', '备份上限（0 不限）'),
  ];
  modal(userScoped ? `修改虚拟机 · #${instance.id}` : '实例网络、带宽与上限设置',
    info([['实例', e(instance.name)], ['模式', nat ? 'NAT 映射' : '独立公网']])
      + `<div class="modal-grid">${fields.join('')}</div>`
      + alertBox('登记 IP 用于更新台账。修改带宽会同步虚拟网卡限速。'),
    '保存', async values => {
      const patch = { ...values };
      for (const key of ['bandwidth', 'maxNatRules', 'maxSnapshots', 'maxBackups']) {
        if (Object.hasOwn(values, key)) patch[key] = values[key] === '' ? null : Number(values[key]);
      }
      if (!instance.ip && !patch.ip) delete patch.ip;
      await api(path, 'PATCH', patch);
      dialog.close();
      flash('虚拟机设置已保存');
      await render({ preserveScroll: true });
    }, { draftKey: path });
}

async function adminUserVmTransferModal(path, trigger) {
  const reassign = trigger.hasAttribute('data-vm-reassign');
  const [instance, users] = await Promise.all([api(path), api('/admin/users')]);
  if (!trigger.isConnected) return;
  const owner = users.find(user => user.id === instance.userId);
  const recipients = users.filter(user => user.id !== instance.userId && !user.disabled && canManageUserVms(user))
    .sort((a, b) => vmAccountLabel(a).localeCompare(vmAccountLabel(b), 'zh-CN'));
  if (!recipients.length) throw new Error('暂无可接收虚拟机的其他账户');
  const summary = [['虚拟机', e(`#${instance.id} · ${instance.name}`)], ['当前账户', e(owner ? vmAccountLabel(owner) : `#${instance.userId}`)]];
  modal(reassign ? '重新划归用户' : '转移虚拟机', info(summary)
    + field('目标账户', select('recipientId', recipients.map(user => [user.id, vmAccountLabel(user)]), '', '请选择目标账户')),
  '下一步', async values => {
    const recipient = recipients.find(user => user.id === Number(values.recipientId));
    if (!recipient) throw new Error('请选择目标账户');
    modal(reassign ? '确认重新划归用户' : '确认转移虚拟机', info([...summary, ['接收账户', e(vmAccountLabel(recipient))]])
      + alertBox(`${reassign ? '仅变更平台账户归属，不迁移虚拟机。' : ''}确认后接收方立即获得控制权限，自动续费与自动购流关闭。原账户已知的系统密码和 SSH 密钥需在系统内更换。`, 'warning'),
    reassign ? '确认重新划归' : '确认转移', async () => {
      await api(`${path}/transfer`, 'POST', { recipientId: recipient.id });
      dialog.close();
      flash(`虚拟机已${reassign ? '划归至' : '转移至'} ${vmAccountLabel(recipient)}`);
      await render({ preserveScroll: true });
    }, { draft: false });
  }, { draft: false });
}

function couponModal(existing, onSaved) {
  const c = existing || {};
  modal(existing ? '编辑优惠码' : '创建优惠码', `
    <div class="modal-grid">
      ${field('优惠码', input('code', { value: c.code || '', required: true, pattern: '[A-Za-z0-9]{4,32}', placeholder: 'SAVE10' }))}
      ${field('折扣类型', select('discountType', [['percent','百分比折扣'],['fixed','固定立减']], c.discountType || 'percent'))}
      ${field('折扣值', input('discountValue', { type: 'number', value: c.discountType === 'fixed' ? (c.discountValue || 0) / 100 : (c.discountValue || 10), min: 1, step: 0.01, required: true }))}
      ${field('最低消费（元）', input('minAmount', { type: 'number', value: (c.minAmount || 0) / 100, min: 0, step: 0.01 }))}
      ${field('生效时间', input('validFrom', { type: 'datetime-local', value: (c.validFrom || '').slice(0, 16) }))}
      ${field('失效时间', input('validUntil', { type: 'datetime-local', value: (c.validUntil || '').slice(0, 16) }))}
      ${field('最大使用次数', input('maxUses', { type: 'number', value: c.maxUses ?? '', min: 1, placeholder: '留空不限' }))}
    </div>
    <label class="check switch-check"><input type="checkbox" name="enabled" ${c.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用优惠码</span></label>
  `, existing ? '保存' : '创建', async values => {
    const discountValue = values.discountType === 'fixed' ? Math.round(Number(values.discountValue) * 100) : Number(values.discountValue);
    const saved = await api(existing ? '/admin/coupons/' + existing.id : '/admin/coupons', existing ? 'PATCH' : 'POST', {
      code: values.code,
      discountType: values.discountType,
      discountValue,
      minAmount: Math.round(Number(values.minAmount || 0) * 100),
      validFrom: values.validFrom,
      validUntil: values.validUntil,
      maxUses: values.maxUses === '' ? null : Number(values.maxUses),
      enabled: values.enabled === 'on'
    });
    dialog.close(); onSaved(saved); flash('优惠码已保存');
  }, { draftKey: existing ? `coupon:${existing.id}` : 'coupon:new' });
}

async function nodeControlModal(nodeId) {
  let ctrlTimer = null;
  let ctrlBusy = false;
  let ctrlData = null;
  let ctrlMounted = false;
  const clearCtrlPoll = () => { if (ctrlTimer) { clearInterval(ctrlTimer); ctrlTimer = null; } };
  modal(`宿主机节点控制 · ${nodeId}`, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在读取节点运行状态与更新信息…</span></div>', '刷新状态', async () => {
    await refreshControl({ live: false });
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  const controlContent = dialog.querySelector('.modal-content');
  const isCurrentControl = () => dialog.open && dialog.querySelector('.modal-content') === controlContent;
  const initCloseBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
  if (initCloseBtn) initCloseBtn.textContent = '关闭';
  dialog?.addEventListener?.('close', clearCtrlPoll, { once: true });

  const meterRow = (label, usedText, pct, tone = '') => {
    const safePct = pct == null ? null : Math.max(0, Math.min(100, Number(pct)));
    return `<div class="node-res-grid">
      <div class="node-res-bar-head"><strong>${e(label)}</strong><span class="node-res-meta">${e(usedText)}${safePct != null ? ` (${safePct.toFixed(1)}%)` : ''}</span></div>
      ${safePct != null ? `<div class="progress-track"><div class="progress-fill${tone ? ' ' + tone : ''}" style="width:${safePct.toFixed(1)}%"></div></div>` : ''}
    </div>`;
  };

  const buildLiveMetrics = (data) => {
    const st = data.status || {};
    const cpuInfo = st.cpuinfo || {};
    const cpuCores = Number(cpuInfo.cpus || 0);
    const cpuSockets = Number(cpuInfo.sockets || 1);
    const cpuModel = String(cpuInfo.model || '').trim();
    const cpuMhz = cpuInfo.mhz ? `${Number(cpuInfo.mhz).toFixed(0)} MHz` : '';
    const cpuPct = st.cpu != null ? Number(st.cpu) * 100 : null;
    const loadAvg = Array.isArray(st.loadavg) && st.loadavg.length ? st.loadavg.slice(0, 3).join(' / ') : '';
    const cpuSummaryText = [cpuModel, cpuCores ? `${cpuCores} 核${cpuSockets > 1 ? ` (${cpuSockets} 路)` : ''}` : '', cpuMhz, loadAvg ? `负载 ${loadAvg}` : ''].filter(Boolean).join(' · ') || '—';
    const memUsed = Number(st.memory?.used || 0);
    const memTotal = Number(st.memory?.total || 0);
    const memPct = memTotal > 0 ? (memUsed / memTotal) * 100 : null;
    const memText = memTotal > 0 ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : '—';
    const storageRows = Array.isArray(data.storage) && data.storage.length ? data.storage.filter(s => s.total > 0) : [];
    const rootfs = st.rootfs && Number(st.rootfs.total || 0) > 0 ? { storage: 'rootfs (宿主机根分区)', total: Number(st.rootfs.total), used: Number(st.rootfs.used || 0) } : null;
    const diskItems = storageRows.length ? storageRows : (rootfs ? [rootfs] : []);
    const storageHtml = diskItems.length
      ? diskItems.map(s => meterRow(s.storage + (s.type ? ` (${s.type})` : ''), `${formatBytes(s.used)} / ${formatBytes(s.total)}`, (s.used / s.total) * 100)).join('')
      : '<span class="muted">未读取到存储池容量信息</span>';
    const upText = st.uptime ? `${Math.floor(st.uptime / 3600)} 小时 ${Math.floor((st.uptime % 3600) / 60)} 分钟` : '—';
    return { cpuSummaryText, cpuPct, memText, memPct, storageHtml, upText };
  };

  const networkNotice = {
    ssh_disabled: '启用节点 SSH 后可读取物理网卡。',
    unavailable: '暂无法读取物理网卡，请检查节点 SSH 连接和 Python 3。',
    host_mismatch: 'SSH 主机名与计算节点不一致，请检查节点 SSH 地址。',
    no_interfaces: '此节点未检测到物理网卡。',
    simulated: '模拟数据',
  };
  const portCards = new Map();
  const activeSaves = new Set();
  const portVisibilityKey = `idc-node-hidden-ports:${session.user?.id || 'guest'}:${nodeId}`;
  const hiddenPorts = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(portVisibilityKey));
    if (Array.isArray(saved)) {
      for (const name of saved) if (typeof name === 'string') hiddenPorts.add(name);
    }
  } catch { /* Continue with all ports visible if browser storage is unavailable. */ }
  const savePortVisibility = () => {
    try {
      if (hiddenPorts.size) localStorage.setItem(portVisibilityKey, JSON.stringify([...hiddenPorts]));
      else localStorage.removeItem(portVisibilityKey);
    } catch { /* Keep the selection for this dialog even without browser storage. */ }
  };
  const applyPortVisibility = (wrap) => {
    let visible = 0;
    for (const [name, card] of portCards) {
      card.hidden = hiddenPorts.has(name);
      if (!card.hidden) visible++;
    }
    const total = portCards.size;
    const count = wrap.querySelector('[data-port-count]');
    const label = `${visible} / ${total}`;
    if (count.textContent !== label) count.textContent = label;
    wrap.querySelector('[data-node-nic-filter]').hidden = !total;
    wrap.querySelector('[data-no-visible-ports]').hidden = !total || visible > 0;
    wrap.querySelector('[data-port-cards]').hidden = visible === 0;
    wrap.querySelector('[data-show-all-ports]').disabled = !hiddenPorts.size;
  };
  const asInputValue = (value) => value == null ? '' : String(value);
  const updatePortMeter = (meter, rate, total) => {
    const pct = rate != null && total > 0 ? rate / total * 100 : null;
    meter.querySelector('[data-rate]').textContent = rate == null ? '—' : `${rate.toFixed(2)}${total > 0 ? ` / ${total}` : ''} Mbps`;
    meter.querySelector('[data-percent]').textContent = pct == null ? '—' : `${pct.toFixed(1)}%`;
    meter.querySelector('.progress-fill').style.width = `${Math.min(100, pct ?? 0)}%`;
  };
  const paintPort = (card, port, status) => {
    const link = card.querySelector('[data-link]');
    const linkLabel = status === 'unavailable' ? '暂不可用' : port.link === 'down' ? '链路断开'
      : port.rxMbps == null && port.txMbps == null ? '等待采样' : port.link === 'up' ? '链路已连接' : '链路状态未知';
    if (link.textContent !== linkLabel) link.textContent = linkLabel;
    link.className = `badge ${port.link === 'up' && linkLabel === '链路已连接' ? 'active' : 'info'}`;
    updatePortMeter(card.querySelector('[data-port-meter="rx"]'), port.rxMbps, port.totalInMbps ?? port.totalMbps);
    updatePortMeter(card.querySelector('[data-port-meter="tx"]'), port.txMbps, port.totalMbps);
    if (activeSaves.has(port.name)) return;
    card.querySelector('[data-save-port]').disabled = status === 'unavailable';
    card.querySelectorAll('input').forEach((input) => {
      if (document.activeElement !== input && input.value === input.defaultValue) {
        const value = asInputValue(port[input.name]);
        if (input.value !== value) input.defaultValue = input.value = value;
      }
    });
  };
  const createPortCard = (port) => {
    const card = document.createElement('section');
    card.className = 'node-nic-card';
    card.dataset.port = port.name;
    const metric = (key, label) => `<div class="node-nic-metric" data-port-meter="${key}"><div class="node-nic-metric-label"><strong>${label}</strong><span data-percent>—</span></div><div class="progress-track" aria-hidden="true"><div class="progress-fill"></div></div><span class="node-res-meta" data-rate>—</span></div>`;
    card.innerHTML = `<div class="node-nic-head"><strong>${e(port.name)}</strong><span class="badge info" data-link></span></div>
      <div class="node-nic-meters">${metric('rx', '入口 RX')}${metric('tx', '出口 TX')}</div>
      <div class="node-nic-totals"><div class="node-nic-total-label"><span class="muted">总带宽（Mbps）</span><span class="muted" data-port-saved role="status"></span></div>
        <label><span>出口</span><input type="number" name="totalMbps" min="1" max="1000000" value="${e(asInputValue(port.totalMbps))}" placeholder="未设置" aria-label="${e(port.name)} 出口总带宽（Mbps）"></label>
        <label><span>入口</span><input type="number" name="totalInMbps" min="1" max="1000000" value="${e(asInputValue(port.totalInMbps))}" placeholder="同出口" aria-label="${e(port.name)} 入口总带宽（Mbps）"></label>
        ${btn('保存', 'secondary', `data-save-port aria-label="保存 ${e(port.name)} 总带宽"`)}</div><small class="negative" data-port-error role="alert" hidden></small>`;
    const button = card.querySelector('[data-save-port]');
    const inputs = [...card.querySelectorAll('input')];
    const savedNote = card.querySelector('[data-port-saved]');
    const errorNote = card.querySelector('[data-port-error]');
    inputs.forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); button.click(); }
      });
      input.addEventListener('input', () => { savedNote.textContent = ''; errorNote.hidden = true; });
    });
    button.addEventListener('click', async () => {
      if (inputs.some((input) => !input.reportValidity())) return;
      const submitted = Object.fromEntries(inputs.map((input) => [input.name, input.value]));
      const payload = Object.fromEntries(inputs.map((input) => [input.name, input.value === '' ? null : input.valueAsNumber]));
      await runAction(button, async () => {
        savedNote.textContent = '';
        errorNote.hidden = true;
        activeSaves.add(port.name);
        try {
          const saved = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/network-interfaces/${encodeURIComponent(port.name)}/bandwidth`, 'PATCH', payload);
          inputs.forEach((input) => {
            const draft = input.value;
            input.defaultValue = asInputValue(saved[input.name]);
            input.value = draft === submitted[input.name] ? input.defaultValue : draft;
          });
          const latest = ctrlData?.network?.interfaces.find((item) => item.name === port.name);
          if (latest) {
            Object.assign(latest, saved);
            paintPort(card, latest, ctrlData.network.status);
          }
          if (inputs.every(input => input.value === input.defaultValue)) savedNote.textContent = '已保存';
        } catch (error) {
          errorNote.textContent = error.message || '保存失败，请重试。';
          errorNote.hidden = false;
        } finally { activeSaves.delete(port.name); }
      }, '保存中');
      if (ctrlData?.network?.status === 'unavailable') button.disabled = true;
    });
    return card;
  };
  const patchNetwork = (content, network = {}) => {
    const wrap = content.querySelector('[data-ctrl-network]');
    if (!wrap) return;
    const notice = wrap.querySelector('[data-network-notice]');
    const message = networkNotice[network.status] || '';
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
    const ports = network.interfaces || [];
    const list = wrap.querySelector('[data-port-cards]');
    const options = wrap.querySelector('[data-port-options]');
    const present = new Set(ports.map(({ name }) => name));
    const inventory = JSON.stringify([...present]);
    if (options.dataset.inventory !== inventory) {
      options.dataset.inventory = inventory;
      options.innerHTML = [...present].map(name => `<label><input type="checkbox" value="${e(name)}" data-port-visible ${hiddenPorts.has(name) ? '' : 'checked'}><span>${e(name)}</span></label>`).join('');
    }
    for (const [name, card] of portCards) {
      if (!present.has(name)) { card.remove(); portCards.delete(name); }
    }
    for (const port of ports) {
      let card = portCards.get(port.name);
      if (!card) {
        card = createPortCard(port);
        portCards.set(port.name, card);
      }
      if (card.parentNode !== list) list.append(card);
      paintPort(card, port, network.status);
    }
    applyPortVisibility(wrap);
  };

  const patchLiveDom = (content, data) => {
    const m = buildLiveMetrics(data);
    const cpuCell = content.querySelector('[data-ctrl-cpu]');
    if (cpuCell) cpuCell.innerHTML = `<div>${e(m.cpuSummaryText)}</div>` + (m.cpuPct != null ? meterRow('CPU 实时占用', `${m.cpuPct.toFixed(1)}%`, m.cpuPct) : '');
    const memCell = content.querySelector('[data-ctrl-mem]');
    if (memCell) memCell.innerHTML = meterRow('物理内存', m.memText, m.memPct);
    const storageCell = content.querySelector('[data-ctrl-storage]');
    if (storageCell) storageCell.innerHTML = m.storageHtml;
    patchNetwork(content, data.network);
    const uptimeCell = content.querySelector('[data-ctrl-uptime]');
    if (uptimeCell) uptimeCell.textContent = m.upText;
    const jobsWrap = content.querySelector('[data-ctrl-jobs-wrap]');
    if (jobsWrap) {
      const jobsHtml = (data.jobs || []).slice(0, 5).map(j => `<div class="comp-job"><span>#${j.id} · ${e(j.payload?.action)}</span>${statusBadge(j.status === 'completed' ? 'active' : j.status === 'failed' ? 'pending' : 'warning', j.status)}${j.result?.pveVersion ? `<small>${e(j.result.pveVersion)}</small>` : ''}${j.error ? `<small class="negative">${e(j.error)}</small>` : ''}</div>`).join('');
      jobsWrap.innerHTML = jobsHtml ? `<div class="section-label">最近维护任务</div><div class="comp-jobs">${jobsHtml}</div>` : '';
      jobsWrap.hidden = !jobsHtml;
    }
  };

  const mountControl = (data) => {
    const content = dialog.querySelector('.modal-content');
    if (!content) return;
    const filterOpen = content.querySelector('[data-node-nic-filter]')?.open;
    const st = data.status || {};
    const ver = data.version || {};
    const m = buildLiveMetrics(data);
    const updates = data.updates || [];
    const services = (data.services || []).filter(s => ['pveproxy', 'pvedaemon', 'pvestatd', 'corosync', 'pve-cluster'].includes(s.name));
    const svcBadges = services.length
      ? `<div class="node-svc-pills">${services.map(s => {
        const isSingleCorosync = s.name === 'corosync' && s.state !== 'running';
        return statusBadge(s.state === 'running' ? 'active' : isSingleCorosync ? 'info' : 'pending', isSingleCorosync ? 'corosync: 单机未组集群' : `${s.name}: ${s.state || 'unknown'}`);
      }).join('')}</div>`
      : '—';
    const updateRows = updates.slice(0, 20).map(u => `<div class="comp-row"><div class="comp-info"><div class="comp-title"><strong>${e(u.Package || u.Title)}</strong></div><small>${e(u.OldVersion || '—')} → ${e(u.Version || '—')}</small></div></div>`).join('');
    const updateBox = updates.length
      ? `<div class="node-pkg-scroll"><div class="comp-list" style="margin:0">${updateRows}</div></div>` + (updates.length > 20 ? `<small class="muted" style="margin-top:8px">仅显示前 20 项，共 ${updates.length} 个可更新软件包</small>` : '')
      : '<p class="muted">当前软件源无待更新软件包（可点「刷新更新列表」重新检查）。</p>';
    const jobsHtml = (data.jobs || []).slice(0, 5).map(j => `<div class="comp-job"><span>#${j.id} · ${e(j.payload?.action)}</span>${statusBadge(j.status === 'completed' ? 'active' : j.status === 'failed' ? 'pending' : 'warning', j.status)}${j.result?.pveVersion ? `<small>${e(j.result.pveVersion)}</small>` : ''}${j.error ? `<small class="negative">${e(j.error)}</small>` : ''}</div>`).join('');

    content.innerHTML = `<div class="node-ctrl-body">
      ${zPanel([
        ['PVE / 内核', `<div class="node-ver-row"><span class="badge info">PVE ${e(ver.release || st.pveversion || ver.version || '—')}</span><span class="node-kver">${e(st.kversion || '—')}</span></div>`],
        ['CPU 信息', `<div data-ctrl-cpu style="display:grid;gap:8px;width:100%"><div>${e(m.cpuSummaryText)}</div>${m.cpuPct != null ? meterRow('CPU 实时占用', `${m.cpuPct.toFixed(1)}%`, m.cpuPct) : ''}</div>`],
        ['内存占用', `<div data-ctrl-mem style="width:100%">${meterRow('物理内存', m.memText, m.memPct)}</div>`],
        ['存储占用', `<div data-ctrl-storage style="display:grid;gap:10px;width:100%">${m.storageHtml}</div>`],
        ['物理网卡带宽', `<div class="node-nic-list" data-ctrl-network>
          <details class="node-nic-filter" data-node-nic-filter ${filterOpen ? 'open' : ''} hidden>
            <summary class="btn secondary">${icon('eye')}<span>显示网卡</span><span class="muted" data-port-count></span>${icon('next', 'node-nic-chevron')}</summary>
            <div class="node-nic-filter-body">
              <div class="node-nic-options" data-port-options role="group" aria-label="选择显示的网卡"></div>
              ${btn('显示全部', 'text-btn', 'data-show-all-ports')}
            </div>
          </details>
          <small class="muted" data-network-notice role="status" hidden></small>
          <p class="node-nic-empty muted" data-no-visible-ports hidden>未选择显示的网卡</p>
          <div class="node-nic-list" data-port-cards hidden></div>
        </div>`],
        ['运行时长', `<span data-ctrl-uptime>${e(m.upText)}</span>`],
        ['核心服务', svcBadges],
      ])}
      <div class="node-ctrl-toolbar">
        <div class="node-ctrl-actions">
          ${btn('刷新更新列表', 'secondary', 'data-node-action="apt_refresh"', 'refresh')}
          ${btn('升级 PVE 版本', data.sshEnabled ? 'primary' : 'secondary', 'data-node-action="pve_upgrade"' + (data.sshEnabled ? '' : ' disabled aria-disabled="true"'))}
          ${btn('重启 PVE 服务', 'secondary', 'data-node-action="restart_pve_services"' + (data.sshEnabled ? '' : ' disabled aria-disabled="true"'))}
        </div>
        <div class="node-ctrl-actions">
          ${btn('重启物理机', 'secondary danger', 'data-node-action="reboot"', 'power')}
          ${btn('关闭物理机', 'secondary danger', 'data-node-action="shutdown"', 'power')}
        </div>
      </div>
      ${data.sshEnabled ? '' : alertBox('当前节点未开启「节点 SSH 直传」，「升级 PVE 版本 / 重启 PVE 服务」需启用 SSH 后方可执行。')}
      <div class="node-ctrl-section" data-ctrl-updates-wrap>
        <div class="section-label">待更新软件包（${updates.length}）</div>
        ${updateBox}
      </div>
      <div class="node-ctrl-section" data-ctrl-jobs-wrap ${jobsHtml ? '' : 'hidden'}>${jobsHtml ? `<div class="section-label">最近维护任务</div><div class="comp-jobs">${jobsHtml}</div>` : ''}</div>
    </div>`;

    // Refresh is independent of the per-port bandwidth fields and must not validate them.
    dialog.querySelector('.modal-footer [type="submit"]').formNoValidate = true;
    patchNetwork(content, data.network);
    const networkWrap = content.querySelector('[data-ctrl-network]');
    networkWrap.addEventListener('change', event => {
      const checkbox = event.target;
      if (!checkbox.matches('[data-port-visible]')) return;
      if (checkbox.checked) hiddenPorts.delete(checkbox.value);
      else hiddenPorts.add(checkbox.value);
      savePortVisibility();
      applyPortVisibility(networkWrap);
    });
    networkWrap.querySelector('[data-show-all-ports]').addEventListener('click', () => {
      hiddenPorts.clear();
      savePortVisibility();
      for (const checkbox of networkWrap.querySelectorAll('[data-port-visible]')) checkbox.checked = true;
      networkWrap.querySelector('summary').focus();
      applyPortVisibility(networkWrap);
    });

    content.querySelectorAll('[data-node-action]').forEach(button => button.addEventListener('click', async () => {
      const action = button.dataset.nodeAction;
      if (['reboot', 'shutdown', 'pve_upgrade'].includes(action)) {
        const label = action === 'reboot' ? '重启该物理机节点' : action === 'shutdown' ? '关闭该物理机节点（关机后需物理/IPMI唤醒）' : '执行 apt-get dist-upgrade 升级 PVE 系统';
        if (!confirm(`确认要${label}吗？`)) return;
      }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/control`, 'POST', { action });
        flash(res.job ? `升级任务 #${res.job.id} 已入队，后台执行完成后可在列表刷新查看` : `已执行节点操作：${action}`);
        await refreshControl({ live: false });
      } catch (err) {
        flash(err.message, true);
        button.disabled = false;
      }
    }));
    ctrlMounted = true;
  };

  const refreshControl = async ({ live = false } = {}) => {
    if (ctrlBusy || !isCurrentControl()) return;
    ctrlBusy = true;
    try {
      const data = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/control${live ? '?live=1' : ''}`);
      if (!isCurrentControl()) return;
      if (live && ctrlData) {
        data.version = data.version || ctrlData.version;
        data.updates = ctrlData.updates;
        data.services = ctrlData.services;
      }
      ctrlData = data;
      const content = dialog.querySelector('.modal-content');
      if (!ctrlMounted || !live) {
        const prevScroll = content?.scrollTop || 0;
        mountControl(data);
        if (content) content.scrollTop = prevScroll;
      } else if (content) {
        patchLiveDom(content, data);
      }
    } catch (error) {
      if (isCurrentControl() && ctrlData?.network) {
        const network = ctrlData.network;
        const unavailable = { ...network, status: 'unavailable', interfaces: network.interfaces.map(port => ({ ...port, rxMbps: null, txMbps: null })) };
        ctrlData.network = unavailable;
        patchNetwork(controlContent, unavailable);
      }
      throw error;
    } finally {
      ctrlBusy = false;
    }
  };

  await refreshControl({ live: false });
  if (isCurrentControl() && !ctrlTimer && typeof setInterval === 'function') {
    ctrlTimer = setInterval(async () => {
      if (!isCurrentControl()) { clearCtrlPoll(); return; }
      try { await refreshControl({ live: true }); } catch {}
    }, 2000);
  }
}
async function nodeComponentsModal(nodeId) {
  let ghRepo = 'NKBaa/pve-vm-templates';
  let ghData = null;
  let ghError = '';
  let ghLoading = true;
  let compData = null;
  let activeTab = 'templates';
  let imageData = null;
  let imageError = '';
  let imageLoading = false;
  let imageConfirm = null;
  let imageAction = false;
  let imageDeleteVersion = 0;
  let imageInventoryDirty = false;
  const imageDraft = { url: '', filename: '', storage: '' };
  const imageUrl = `/admin/compute-nodes/${encodeURIComponent(nodeId)}/images`;
  let pollTimer = null;
  let pollingBusy = false;
  let confirmingTemplateDeletion = false;
  let templateDeleteFeedback = '';
  const clearPoll = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  };

  modal(`节点模板与组件 · ${nodeId}`, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在检测节点模板、组件与 GitHub 仓库…</span></div>', '刷新状态', async () => {}, { draft: false });
  dialog.classList.add('wizard-dialog');

  const loadGithubCatalog = async (repoInput) => {
    ghRepo = (repoInput || ghRepo || 'NKBaa/pve-vm-templates').trim();
    ghLoading = true;
    ghError = '';
    try {
      ghData = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/github-templates?repo=${encodeURIComponent(ghRepo)}`);
    } catch (err) {
      ghError = err.message || '获取 GitHub 模板列表失败';
      ghData = null;
    } finally {
      ghLoading = false;
    }
  };

  const fetchComponents = async () => {
    compData = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components`);
    return compData;
  };
  const fetchImages = async (canApply = () => true) => {
    imageLoading = true;
    try {
      const result = await api(imageUrl);
      if (!canApply()) return false;
      imageData = result;
      imageError = '';
    } catch (err) {
      if (!canApply()) return false;
      imageError = err.message || '读取节点镜像失败';
    } finally { imageLoading = false; }
    return true;
  };

  const imageListHtml = () => {
    const images = imageData?.images || [];
    const groupLabels = { iso: 'ISO 镜像', library: '已下载磁盘镜像', 'legacy-iso': '模板磁盘文件', 'legacy-dump': '模板归档' };
    return images.length ? `<div class="comp-list">${images.map(image => {
      const description = [image.storage || '节点文件', image.modifiedAt ? date(new Date(image.modifiedAt * 1000).toISOString()) : ''].filter(Boolean).join(' · ');
      const deleteAction = image.blocked
        ? statusBadge('pending', image.blocked)
        : imageData?.sshEnabled ? btn('删除', 'text-btn danger', `data-delete-node-image aria-label="删除镜像 ${e(image.filename)}"`) : '';
      return `<div class="comp-row nc-image-row" data-image-group="${e(image.group)}" data-image-name="${e(image.filename)}" data-image-storage="${e(image.storage || '')}">
        <div class="comp-info">
          <div class="comp-title"><strong class="nc-image-filename" title="${e(image.filename)}">${icon('file')} <span>${e(image.filename)}</span></strong> ${statusBadge('', groupLabels[image.group] || image.group)} ${statusBadge('', formatBytes(image.size))}</div>
          <small>${e(description || image.storage || '节点本地镜像')}</small>
        </div>
        ${deleteAction ? `<div class="comp-actions">${deleteAction}</div>` : ''}
        ${imageData?.sshEnabled && !image.blocked ? `<div class="nc-image-confirm" role="group" aria-label="确认删除镜像 ${e(image.filename)}" hidden></div>` : ''}
      </div>`;
    }).join('')}</div>` : !imageData ? '' : '<p class="muted">暂无已下载镜像。</p>';
  };
  const imageNoticesHtml = () => `
    ${imageError ? alertBox(e(imageError), 'error') : ''}
    ${imageData?.warnings?.length ? alertBox(e(imageData.warnings.join('；')), 'warning') : ''}
    ${imageData && !imageData.sshEnabled ? alertBox('启用节点 SSH 后可查看模板源文件、远程添加和删除。', 'warning') : ''}`;
  const imageJobsHtml = (jobs) => {
    const rows = jobs.filter(job => job.type === 'node_image_download').slice(0, 5);
    if (!rows.length) return '';
    return `<div class="nc-card-block"><div class="nc-block-head"><h3>最近镜像下载</h3></div><div class="comp-jobs">${rows.map(job => `<div class="comp-job"><div class="comp-job-head"><span>${e(job.payload?.filename || '')}</span>${statusBadge(job.status, job.status === 'running' ? '下载中' : job.status === 'pending' ? '排队中' : '')}</div>${jobProgressHtml(job)}${job.error ? `<small class="negative">${e(job.error)}</small>` : ''}</div>`).join('')}</div></div>`;
  };
  const patchJobProgress = (content, jobs) => {
    const byId = new Map(jobs.map(job => [String(job.id), job]));
    content.querySelectorAll('[data-node-job-progress]').forEach(slot => {
      const job = byId.get(slot.dataset.nodeJobProgress);
      if (!job) return;
      const html = jobProgressHtml(job) + (job.error ? `<small class="negative">${e(job.error)}</small>` : '');
      if (slot.innerHTML !== html) slot.innerHTML = html;
    });
  };
  const imageTabLabel = (count) => `镜像列表${count ? ` (${count})` : ''}`;
  const jobsTabLabel = (count, active) => `下载任务${active ? ` (${active} 进行中)` : count ? ` (${count})` : ''}`;
  const patchImageCount = (content) => {
    const count = imageData?.images?.length || 0;
    content.querySelector('[data-node-image-count]').textContent = `节点镜像（${count}）`;
    content.querySelector('[data-nc-tab="images"]').textContent = imageTabLabel(count);
  };

  const renderModal = async ({ refreshComponents = true } = {}) => {
    if (imageConfirm) return;
    if (refreshComponents || !compData) await fetchComponents();
    if (!dialog?.open || confirmingTemplateDeletion || imageConfirm) return;
    const data = compData;
    const toolsList = Object.entries(data.ssh?.tools || {}).map(([name, ok]) => statusBadge(ok ? 'active' : 'pending', `${name}: ${ok ? '可用' : '缺失'}`)).join(' ');
    const statusSummary = `<div class="nc-status-card">
      <div class="nc-status-grid">
        <div class="nc-status-item"><span>PVE API</span><div>${data.pve?.ok ? statusBadge('active', '已连接') : statusBadge('pending', data.pve?.error || '未连接')}</div></div>
        <div class="nc-status-item"><span>节点 SSH</span><div>${!data.ssh?.enabled ? statusBadge('pending', '未启用') : data.ssh?.ok ? statusBadge('active', '已连接') : statusBadge('pending', data.ssh?.error || '连接失败')}</div></div>
        <div class="nc-status-item"><span>Snippets 存储</span><div>${data.ssh?.snippetsEnabled ? statusBadge('active', 'local 已启用') : statusBadge('pending', '未启用或待检测')}</div></div>
      </div>
      <div class="nc-tools-bar"><span class="nc-tools-label">宿主机工具</span>${toolsList || '<span class="muted">未检测</span>'}</div>
      <div class="nc-summary-grid">
        <div class="nc-status-item"><span>默认模板 VMID</span><div>${data.defaults?.templateVmid ? `<code>#${e(data.defaults.templateVmid)}</code>` : '<span class="muted">未设置</span>'}</div></div>
        <div class="nc-status-item"><span>Linux 救援 ISO</span><div>${data.rescue?.linuxIso ? `<code>${e(data.rescue.linuxIso)}</code>` : '<span class="muted">未设置</span>'}</div></div>
        <div class="nc-status-item"><span>Windows PE 救援 ISO</span><div>${data.rescue?.winIso ? `<code>${e(data.rescue.winIso)}</code>` : '<span class="muted">未设置</span>'}</div></div>
      </div>
    </div>`;

    const templates = data.templates || [];
    const tplRows = templates.length
      ? `<div class="comp-list">${templates.map(tpl => `<div class="comp-row">
          <div class="comp-info">
            <div class="comp-title">${templateOsLabel("#" + tpl.vmid + " · " + (tpl.cachedAlias || tpl.name), [...tpl.aliases, tpl.cachedAlias, tpl.name])} ${tpl.isDefault ? statusBadge('active', '默认模板') : ''} ${tpl.cachedAlias ? statusBadge('active', '按需缓存') : ''}</div>
            ${tpl.aliases.length ? `<div class="tpl-alias-list">${tpl.aliases.map(a => `<span class="badge success tpl-alias-chip">映射: ${e(a)} <button type="button" class="tpl-alias-remove" data-unbind-alias="${e(a)}" aria-label="解除映射 ${e(a)}" title="解除此系统映射">×</button></span>`).join('')}</div>` : ''}
            <small>${tpl.cpus} vCPU / ${pveGiB(tpl.maxmem)} GiB / ${pveGiB(tpl.maxdisk)} GiB</small>
          </div>
          <div class="action-row tpl-row-actions" style="margin-top:0">
            ${btn(tpl.aliases.length ? '重新绑定' : '一键绑定系统映射', 'primary', `data-bind-template="${e(tpl.vmid)}" data-bind-name="${e(templateMappingSuggestion(tpl))}"`)}
            ${tpl.isDefault ? '' : btn('设为默认', 'secondary', `data-default-template="${e(tpl.vmid)}"`)}
            ${btn('删除模板', 'text-btn danger', `data-delete-node-template="${e(tpl.vmid)}"`)}
          </div>
        </div>`).join('')}</div>`
      : '<p class="muted">节点尚无模板。使用仓库中已发布的系统开通时，节点会自动下载并导入。</p>';

    const cloudBindings = data.cloudBindings || [];
    const systemKey = name => name.toLowerCase().replace(/[\s_.-]+/g, '-');
    const ghList = ghData?.templates || [];
    const boundRows = cloudBindings.map((asset, idx) => `<div class="comp-row">
      <div class="comp-info">
        <div class="comp-title">${templateOsLabel(asset.alias, [asset.alias])} ${statusBadge('', asset.tag)}</div>
        <small>${asset.cachedVmid ? `已下载 · #${e(asset.cachedVmid)}` : '开通时自动下载'}</small>
      </div>
      <div class="comp-actions">
        ${!asset.cachedVmid && data.ssh?.enabled ? btn('提前下载', 'secondary', `data-prefetch-cloud="${idx}"`) : ''}
        ${btn('解除绑定', 'text-btn danger', `data-unbind-cloud="${idx}"`)}
      </div>
    </div>`).join('');
    const ghRows = ghLoading
      ? '<p class="muted">正在从 GitHub 获取模板清单与 Release 资产…</p>'
      : ghError
        ? alertBox(e(ghError))
        : ghData === null
          ? '<p class="muted">点击「获取模板列表」拉取仓库中的 <code>.vma.zst</code> / <code>.qcow2</code> 模板资源。</p>'
          : ghList.length
            ? `<div class="comp-list">${ghList.map((item, idx) => {
                const activeJob = (data.jobs || []).find(j => j.type === 'node_template_import' && j.payload?.url === item.url && ['pending', 'running'].includes(j.status));
                const binding = cloudBindings.find(row => systemKey(row.alias) === systemKey(item.alias));
                const sizeText = item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : '';
                const actionHtml = activeJob
                  ? statusBadge('warning', activeJob.progress?.phase === 'importing' ? '导入 PVE 模板中...' : activeJob.status === 'running' ? '下载中...' : '排队中...')
                  : data.ssh?.enabled
                    ? btn('提前下载', 'secondary', `data-import-gh="${idx}"`)
                    : '<span class="muted">需启用 SSH</span>';
                const cloudActions = item.bindingKey ? (binding?.key === item.bindingKey
                  ? statusBadge('active', '已绑定')
                  : btn(binding ? '重新绑定' : '绑定系统映射', 'primary', `data-bind-cloud="${idx}"`)) : '';
                const progressHtml = activeJob ? jobProgressHtml({ ...activeJob, payload: { ...activeJob.payload, sizeBytes: activeJob.payload?.sizeBytes || item.sizeBytes || 0 } }) : '';
                return `<div class="comp-row">
                  <div class="comp-info">
                    <div class="comp-title">${templateOsLabel(item.name, [item.alias, item.filename, item.ostype])} ${statusBadge('', item.format.toUpperCase())} ${item.tag ? statusBadge('', item.tag) : ''}</div>
                    <small>${e(item.description || '支持断点续传下载并自动转换为 PVE 模板')}${e(sizeText)}</small>
                    <small>推荐映射名：<code>${e(item.alias)}</code>${item.recommendedVmid ? ` · 推荐 VMID: <code>${e(item.recommendedVmid)}</code>` : ''}</small>
                    ${activeJob ? `<div data-node-job-progress="${activeJob.id}">${progressHtml}</div>` : ''}
                  </div>
                  <div class="comp-actions">${cloudActions || actionHtml}</div>
                </div>`;
              }).join('')}</div>`
            : `<p class="muted">仓库 <a href="${e(ghData.repoUrl)}" target="_blank" rel="noopener">${e(ghData.repo)}</a> 暂未上传模板文件（请将 <code>.vma.zst</code> 或 <code>.qcow2</code> 上传到 GitHub Releases 或写入 <code>templates.json</code>）。</p>`;

    const renderCompRows = (items) => items.map(item => {
      const stateBadge = item.installed ? statusBadge('active', `已就绪 · ${formatBytes(item.sizeBytes)}`) : statusBadge('pending', '缺失');
      const applyTag = item.configured ? statusBadge('active', '当前已启用') : '';
      const activeJob = (data.jobs || []).find(j => j.payload?.componentId === item.id && ['pending', 'running'].includes(j.status));
      const useBtn = item.installed && item.storageVolume
        ? (item.configured
            ? btn('已启用', 'secondary', 'disabled aria-disabled="true"')
            : btn('设为启用', 'primary', `data-activate-rescue="${e(item.osFamily || 'linux')}" data-rescue-vol="${e(item.storageVolume)}"`))
        : '';
      const dlBtn = item.canDownload
        ? btn(item.installed ? '重新下载' : '自动安装', item.installed ? 'secondary' : 'primary', `data-install-comp="${e(item.id)}"`)
        : '<span class="muted">需启用 SSH</span>';
      const actionBtn = activeJob
        ? statusBadge('warning', activeJob.status === 'running' ? '下载中...' : '排队中...')
        : `<div class="action-row" style="margin-top:0">${useBtn}${dlBtn}</div>`;
      const progressHtml = activeJob ? jobProgressHtml(activeJob) : '';
      return `<div class="comp-row">
        <div class="comp-info">
          <div class="comp-title"><strong>${e(item.name)}</strong> ${stateBadge} ${applyTag}</div>
          <small>${e(item.description || '')}</small>
          <small><code>${e(item.path)}</code></small>
          ${activeJob ? `<div data-node-job-progress="${activeJob.id}">${progressHtml}</div>` : ''}
        </div>
        <div class="comp-actions">${actionBtn}</div>
      </div>`;
    }).join('');
    const isoVolumes = Array.isArray(data.isoVolumes) ? data.isoVolumes : [];
    const isoSwitchBar = (osKey, curIso) => {
      if (!isoVolumes.length) return '';
      const opts = isoVolumes.map(v => [v.volid, `${v.filename} (${formatBytes(v.size)})`]);
      return `<div class="comp-custom" style="margin-bottom:8px;padding-top:0;border-top:0"><div class="nc-iso-pick-row"><span class="muted">从节点已有 ISO 切换启用：</span>${select(`pickIso-${osKey}`, opts, curIso || opts[0][0])}${btn('设为启用', 'primary', `data-pick-rescue-iso="${osKey}"`)}</div></div>`;
    };
    const linuxCompRows = renderCompRows((data.components || []).filter(item => item.osFamily !== 'windows'));
    const winCompRows = renderCompRows((data.components || []).filter(item => item.osFamily === 'windows'));
    const jobsList = data.jobs || [];
    const activeJobCount = jobsList.filter(j => ['pending', 'running'].includes(j.status)).length;
    const jobsHtml = jobsList.slice(0, 12).map(j => {
      const title = j.type === 'node_template_import'
        ? `GitHub 模板导入 · ${e(j.payload?.alias || j.payload?.filename || '')}${j.result?.vmid ? ` (#${e(j.result.vmid)})` : ''}`
        : j.type === 'node_image_download'
          ? `远程镜像 · ${e(j.payload?.filename || '')}`
        : e(j.payload?.componentId || j.type);
      const bar = jobProgressHtml(j);
      return `<div class="comp-job"><div class="comp-job-head"><span>#${j.id} · ${title}</span>${statusBadge(j.status === 'completed' ? 'active' : j.status === 'failed' ? 'pending' : 'warning', jobStateLabel(j.status))}</div><div data-node-job-progress="${j.id}">${bar}${j.error ? `<small class="negative">${e(j.error)}</small>` : ''}</div><div class="comp-actions">${multipartJobActions(j)}</div></div>`;
    }).join('');

    const templatesPanel = `<div class="nc-panel" ${activeTab === 'templates' ? '' : 'hidden'}>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>已有 PVE 模板虚拟机（${templates.length}）</h3><span class="muted">将已转为模板的 VM 绑定为系统镜像</span></div>
        ${templateDeleteFeedback ? `<div role="status">${alertBox(e(templateDeleteFeedback))}</div>` : ''}
        ${tplRows}
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>已绑定云端模板（${cloudBindings.length}）</h3></div>
        ${boundRows ? `<div class="comp-list">${boundRows}</div>` : '<p class="muted">暂无云端系统映射</p>'}
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>GitHub 模板目录</h3><a class="btn secondary" href="https://github.com/${encodeURIComponent(ghRepo.split('/')[0] || 'NKBaa')}/${encodeURIComponent(ghRepo.split('/')[1] || 'pve-vm-templates')}" target="_blank" rel="noopener">打开仓库</a></div>
        <div class="gh-repo-bar">
          <input id="gh-template-repo" class="gh-repo-input" type="text" value="${e(ghRepo)}" placeholder="owner/repo，例如 NKBaa/pve-vm-templates" />
          ${btn('获取模板列表', 'secondary', 'data-fetch-gh')}
          <a class="btn secondary" href="/admin/system-config?group=templates" target="_blank" rel="noopener">API 令牌设置</a>
        </div>
        ${ghData?.warnings?.length ? `<p class="muted">${e(ghData.warnings.join('；'))}</p>` : ''}
        ${ghRows}
      </div>
    </div>`;

    const rescuePanel = `<div class="nc-panel" ${activeTab === 'rescue' ? '' : 'hidden'}>
      ${data.ssh?.enabled ? '' : alertBox('如需自动下载救援 ISO，请先编辑节点开启「节点 SSH 直传」。')}
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>Linux 救援镜像</h3><span><code>${e(data.rescue?.linuxIso || '未配置')}</code> ${data.rescue?.linuxInstalled ? statusBadge('active', `已就绪 · ${formatBytes(data.rescue.linuxSizeBytes)}`) : (data.rescue?.linuxIso ? statusBadge('pending', '文件缺失') : '')}</span></div>
        ${isoSwitchBar('linux', data.rescue?.linuxIso)}
        <div class="comp-list">${linuxCompRows}</div>
        <div class="comp-custom">
          <div class="nc-winpe-grid">
            <input id="linux-rescue-url" type="url" placeholder="或填入自定义 Linux 救援 ISO 直链 (https://.../rescue.iso)" />
            <input id="linux-rescue-filename" type="text" value="linux-rescue.iso" placeholder="保存文件名" />
            ${btn('下载并设为 Linux 救援镜像', 'secondary', 'data-install-linux-rescue', 'plus')}
          </div>
        </div>
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>Windows PE 救援镜像</h3><span><code>${e(data.rescue?.winIso || '未配置')}</code> ${data.rescue?.winInstalled ? statusBadge('active', `已就绪 · ${formatBytes(data.rescue.winSizeBytes)}`) : (data.rescue?.winIso ? statusBadge('pending', '文件缺失') : '')}</span></div>
        ${isoSwitchBar('windows', data.rescue?.winIso)}
        ${winCompRows ? `<div class="comp-list">${winCompRows}</div>` : ''}
        <div class="comp-custom">
          <div class="nc-winpe-grid">
            <input id="win-pe-url" type="url" placeholder="或填入自定义 Windows PE ISO 直链 (https://.../winpe.iso)" />
            <input id="win-pe-filename" type="text" value="winpe-rescue.iso" placeholder="保存文件名" />
            ${btn('下载并设为 Win 救援镜像', 'secondary', 'data-install-winpe', 'plus')}
          </div>
        </div>
      </div>
    </div>`;

    const jobsPanel = `<div class="nc-panel" ${activeTab === 'jobs' ? '' : 'hidden'}>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>最近下载与导入任务（${jobsList.length}）</h3></div>
        ${jobsHtml ? `<div class="comp-jobs">${jobsHtml}</div>` : '<p class="muted">暂无下载或导入任务记录。</p>'}
      </div>
    </div>`;

    const images = imageData?.images || [];
    const writableImages = Boolean(imageData?.sshEnabled);
    const storageChoices = (imageData?.storages || []).map(storage => [storage.id, `${storage.id}${storage.available ? ` · 可用 ${formatBytes(storage.available)}` : ''}`]);
    const imagePanel = `<div class="nc-panel" data-node-image-panel ${activeTab === 'images' ? '' : 'hidden'}>
      <div data-node-image-notices ${imageError || imageData?.warnings?.length || (imageData && !writableImages) ? '' : 'hidden'}>${imageNoticesHtml()}</div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3 data-node-image-count>节点镜像（${images.length}）</h3>${btn('刷新列表', 'secondary', 'data-refresh-node-images', 'refresh')}</div>
        <div data-node-image-list>${imageListHtml()}</div>
      </div>
      ${writableImages ? `<div class="nc-card-block">
        <div class="nc-block-head"><h3>远程添加镜像</h3></div>
        <div class="nc-image-add-grid">
          ${field('HTTPS 镜像直链', input('node-image-url', { type: 'text', inputmode: 'url', maxlength: 4096, value: imageDraft.url, placeholder: 'https://example.com/image.iso' }))}
          ${field('保存名称', input('node-image-filename', { maxlength: 200, value: imageDraft.filename, placeholder: '留空时从链接提取' }))}
          <label class="field" data-node-image-storage hidden><span>ISO 存储</span>${select('node-image-storage', storageChoices, imageDraft.storage || storageChoices[0]?.[0], storageChoices.length ? '' : '没有可用的 ISO 存储')}</label>
        </div>
        <div class="nc-image-add-actions">${btn('开始下载', 'primary', 'data-download-node-image', 'cloud')}</div>
        <small class="muted">支持 ISO、QCOW2、IMG、RAW 和 VMA 归档，单个文件上限 64 GiB。</small>
      </div>` : ''}
      <div data-node-image-jobs ${jobsList.some(job => job.type === 'node_image_download') ? '' : 'hidden'}>${imageJobsHtml(jobsList)}</div>
    </div>`;

    const subTabs = `<div class="nc-subtabs" role="tablist">
      <button type="button" class="nc-subtab${activeTab === 'templates' ? ' is-active' : ''}" data-nc-tab="templates">系统模板 (${templates.length})</button>
      <button type="button" class="nc-subtab${activeTab === 'rescue' ? ' is-active' : ''}" data-nc-tab="rescue">救援镜像</button>
      <button type="button" class="nc-subtab${activeTab === 'images' ? ' is-active' : ''}" data-nc-tab="images">${imageTabLabel(images.length)}</button>
      <button type="button" class="nc-subtab${activeTab === 'jobs' ? ' is-active' : ''}" data-nc-tab="jobs">${jobsTabLabel(jobsList.length, activeJobCount)}</button>
    </div>`;

    modal(`节点模板与组件 · ${nodeId}`,
      `<div class="nc-modal-body">${statusSummary}${subTabs}${templatesPanel}${rescuePanel}${imagePanel}${jobsPanel}</div>`,
      '刷新状态', async () => {
        if (imageAction) return;
        if (activeTab === 'images') await refreshImages();
        else await renderModal();
      }, { draft: false });
    dialog.classList.add('wizard-dialog');
    const closeBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
    if (closeBtn) closeBtn.textContent = '关闭';
    const content = dialog.querySelector('.modal-content');
    if (activeTab === 'images') closeBtn?.insertAdjacentHTML('beforebegin', '<p class="nc-image-delete-feedback" role="status"></p>');
    const feedback = dialog.querySelector('.nc-image-delete-feedback');
    const closeImageConfirm = ({ restoreFocus = false } = {}) => {
      if (!imageConfirm) return;
      const row = imageConfirm;
      imageConfirm = null;
      row.classList.remove('is-confirming');
      const confirmation = row.querySelector('.nc-image-confirm');
      confirmation.hidden = true;
      confirmation.replaceChildren();
      if (restoreFocus) row.querySelector('[data-delete-node-image]').focus({ preventScroll: true });
    };
    content.querySelectorAll('[data-nc-tab]').forEach(tabBtn => tabBtn.addEventListener('click', () => runAction(tabBtn, async () => {
      if (imageAction) return;
      closeImageConfirm();
      activeTab = tabBtn.dataset.ncTab;
      if (activeTab === 'images' && (!imageData || imageInventoryDirty) && !imageLoading) {
        await fetchImages();
        imageInventoryDirty = false;
      }
      if (activeTab === 'rescue') await fetchComponents();
      await renderModal({ refreshComponents: false });
    }, '加载中...')));
    content.querySelector('[data-refresh-node-images]')?.addEventListener('click', ev => runAction(ev.currentTarget, async () => {
      if (imageAction) return;
      await refreshImages();
    }, '刷新中...'));
    const renderImagesAtScroll = async () => {
      const scrollTop = content.scrollTop;
      await renderModal({ refreshComponents: false });
      const next = dialog.querySelector('.modal-content');
      if (next) next.scrollTop = scrollTop;
    };
    const refreshImages = async () => {
      closeImageConfirm();
      imageAction = true;
      try {
        await fetchImages();
        imageInventoryDirty = false;
        if (content.isConnected) await renderImagesAtScroll();
      } finally { imageAction = false; }
    };
    const imageList = content.querySelector('[data-node-image-list]');
    imageList?.addEventListener('click', async event => {
      if (imageAction) return;
      const row = event.target.closest('.nc-image-row');
      if (!row) return;
      if (event.target.closest('[data-delete-node-image]')) {
        closeImageConfirm();
        if (feedback) feedback.textContent = '';
        imageConfirm = row;
        row.classList.add('is-confirming');
        const confirmation = row.querySelector('.nc-image-confirm');
        confirmation.innerHTML = `<div class="nc-image-confirm-main">
          <span class="nc-image-confirm-label" id="node-image-delete-warning">${icon('info')}<span>永久删除此镜像？此操作无法撤销。</span></span>
          <div class="nc-image-confirm-actions">${btn('取消', 'secondary', 'data-cancel-node-image')}${btn('确认删除', 'danger-solid', 'data-confirm-node-image aria-describedby="node-image-delete-warning"')}</div>
        </div><p class="nc-image-delete-error" role="alert"></p>`;
        confirmation.hidden = false;
        const cancel = confirmation.querySelector('[data-cancel-node-image]');
        cancel.focus({ preventScroll: true });
        cancel.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (row !== imageConfirm) return;
      if (event.target.closest('[data-cancel-node-image]')) {
        closeImageConfirm({ restoreFocus: true });
        return;
      }
      const confirm = event.target.closest('[data-confirm-node-image]');
      if (!confirm) return;
      const cancel = row.querySelector('[data-cancel-node-image]');
      const errorBox = row.querySelector('.nc-image-delete-error');
      const { imageGroup: group, imageName: filename, imageStorage: storage } = row.dataset;
      const refresh = content.querySelector('[data-refresh-node-images]');
      const temporarilyDisabled = [cancel, refresh, ...dialog.querySelectorAll(
        '[data-close-dialog], .modal-footer [type="submit"], [data-nc-tab], [data-delete-node-image], [data-download-node-image]',
      )]
        .filter(button => button && !button.disabled);
      errorBox.textContent = '';
      imageDeleteVersion++;
      imageAction = true;
      for (const button of temporarilyDisabled) button.disabled = true;
      setBtnLoading(confirm, true, '删除中…');
      let nextFocus = confirm;
      try {
        await api(imageUrl + '?' + new URLSearchParams({ group, filename, storage }), 'DELETE');
        imageConfirm = null;
        imageData.images = imageData.images.filter(item => item.group !== group || item.filename !== filename || (item.storage || '') !== storage);
        if (!dialog.open || !content.isConnected) return;
        nextFocus = row.nextElementSibling?.querySelector('[data-delete-node-image]')
          || row.previousElementSibling?.querySelector('[data-delete-node-image]') || refresh;
        row.remove();
        if (!imageData.images.length) imageList.innerHTML = imageListHtml();
        patchImageCount(content);
        if (feedback) feedback.textContent = `已删除镜像 ${filename}`;
      } catch (error) {
        errorBox.textContent = error?.message || '删除失败，请重试';
        setBtnLoading(confirm, false);
      } finally {
        imageAction = false;
        for (const button of temporarilyDisabled) button.disabled = false;
        if (dialog.open && content.isConnected) nextFocus?.focus({ preventScroll: true });
      }
    });
    const imageInputs = Object.fromEntries(Object.keys(imageDraft).map(key => [key, content.querySelector(`[name="node-image-${key}"]`)]));
    const looksLikeIso = () => {
      try { return /\.iso$/i.test(imageDraft.filename.trim() || decodeURIComponent(new URL(imageDraft.url).pathname)); }
      catch { return /\.iso$/i.test(imageDraft.filename.trim()); }
    };
    const updateStorage = () => {
      const field = content.querySelector('[data-node-image-storage]');
      if (field) field.hidden = !looksLikeIso();
    };
    for (const [key, element] of Object.entries(imageInputs)) {
      element?.addEventListener('input', () => { imageDraft[key] = element.value; updateStorage(); });
      element?.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); content.querySelector('[data-download-node-image]')?.click(); }
      });
    }
    updateStorage();
    content.querySelector('[data-download-node-image]')?.addEventListener('click', ev => runAction(ev.currentTarget, async () => {
      if (imageAction) return;
      const url = imageDraft.url.trim();
      const filename = imageDraft.filename.trim();
      const storage = looksLikeIso() ? imageInputs.storage?.value || '' : '';
      if (!url) throw new Error('请填写镜像 HTTPS 直链');
      if (looksLikeIso() && !storage) throw new Error('请选择 ISO 存储');
      closeImageConfirm();
      imageAction = true;
      try {
        const res = await api(imageUrl, 'POST', { url, filename, storage });
        flash(`镜像下载任务已提交 #${res.job.id}`);
        compData.jobs = [res.job, ...(compData.jobs || []).filter(job => job.id !== res.job.id)];
        Object.assign(imageDraft, { url: '', filename: '', storage });
        if (content.isConnected) await renderImagesAtScroll();
      } finally { imageAction = false; }
    }, '提交中...'));
    const repoEl = content.querySelector('#gh-template-repo');
    if (repoEl) repoEl.addEventListener('input', () => { ghRepo = repoEl.value.trim(); });
    const fetchBtn = content.querySelector('[data-fetch-gh]');
    if (fetchBtn) fetchBtn.addEventListener('click', async () => {
      fetchBtn.disabled = true;
      await loadGithubCatalog(repoEl ? repoEl.value : ghRepo);
      await renderModal({ refreshComponents: false });
    });
    content.querySelectorAll('[data-bind-cloud], [data-unbind-cloud], [data-prefetch-cloud]').forEach(button => button.addEventListener('click', async () => {
      const op = button.hasAttribute('data-bind-cloud') ? 'bind-cloud' : button.hasAttribute('data-unbind-cloud') ? 'unbind-cloud' : 'prefetch';
      const idx = Number(button.dataset.bindCloud ?? button.dataset.unbindCloud ?? button.dataset.prefetchCloud);
      const item = op === 'bind-cloud' ? ghList[idx] : cloudBindings[idx];
      const key = op === 'bind-cloud' ? item?.bindingKey : item?.key;
      if (!key) return;
      if (op === 'unbind-cloud' && !confirm(`解除「${item.alias}」的云端映射？`)) return;
      const rebind = op === 'bind-cloud' && cloudBindings.some(row => systemKey(row.alias) === systemKey(item.alias));
      if (rebind && !confirm(`将「${item.alias}」切换到 ${item.tag}？`)) return;
      button.disabled = true;
      try {
        const path = `/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/${op}`;
        const result = await api(path, 'POST', { key, alias: item.alias });
        if (op === 'prefetch') {
          activeTab = 'jobs';
          flash(`已提交节点模板下载任务 #${result.job.id}`);
        } else {
          flash(op === 'bind-cloud' ? `已${rebind ? '重新' : ''}绑定 ${item.alias}` : `已解除 ${item.alias} 的映射`);
        }
        await renderModal();
      } catch (error) { flash(error.message, true); }
      finally { button.disabled = false; }
    }));
    content.querySelectorAll('[data-import-gh]').forEach(button => button.addEventListener('click', async () => {
      const idx = Number(button.dataset.importGh);
      const item = ghList[idx];
      if (!item) return;
      const alias = item.archiveKind === 'multipart' ? item.alias : prompt('请确认系统映射名称（用于匹配商品可选系统，例如 Ubuntu-22.04）：', item.alias || '');
      if (alias === null) return;
      const cleanAlias = alias.trim();
      if (!cleanAlias) { flash('请输入系统映射名称', true); return; }
      const vmidInput = prompt('目标模板 VMID（留空则自动从 PVE 分配可用 ID）：', item.recommendedVmid || '');
      if (vmidInput === null) return;
      const asDefault = confirm('是否同时将导入后的模板设为本节点默认模板？\n（点「确定」设为默认，点「取消」仅加入系统映射）');
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/import-github`, 'POST', {
          url: item.url,
          ...(item.archiveKind === 'multipart' ? { assetId: item.id } : {}),
          filename: item.filename,
          alias: cleanAlias,
          vmid: vmidInput.trim(),
          asDefault,
          ostype: item.ostype || 'l26',
          sizeBytes: Number(item.sizeBytes || 0),
          async: true,
        });
        activeTab = 'jobs';
        flash(`已提交 GitHub 模板下载导入任务 #${res.job?.id || ''}`);
        await renderModal();
      } catch (err) {
        flash(err.message, true);
        button.disabled = false;
      }
    }));
    content.querySelectorAll('[data-retry-template], [data-clean-template], [data-cancel-template]').forEach(button => button.addEventListener('click', async event => {
      event.stopPropagation();
      const id = button.dataset.retryTemplate || button.dataset.cleanTemplate || button.dataset.cancelTemplate;
      const op = button.dataset.retryTemplate ? 'retry' : button.dataset.cleanTemplate ? 'template-cleanup' : 'cancel';
      if (op === 'template-cleanup' && !confirm('清理此版本的暂存分卷与归档？重试时需重新下载。')) return;
      if (op === 'cancel' && !confirm('取消模板任务？已下载的分卷将保留。')) return;
      button.disabled = true;
      try {
        const result = await api('/admin/jobs/' + id + '/' + op, 'POST', {});
        flash(op === 'template-cleanup' ? `已清理 ${result.deleted} 个暂存文件` : op === 'retry' ? '任务已重新入队' : result.status === 'cancelled' ? '任务已取消' : '已请求取消');
        await renderModal();
      } catch (error) { flash(error.message, true); }
      finally { button.disabled = false; }
    }));
    content.querySelectorAll('[data-bind-template]').forEach(button => button.addEventListener('click', async () => {
      const vmid = button.dataset.bindTemplate;
      const suggested = button.dataset.bindName || '';
      const alias = prompt(`为模板 #${vmid} 指定商品系统名称（例如 Ubuntu 24.04 LTS、Debian 13）：`, suggested);
      if (alias === null) return;
      const clean = alias.trim();
      if (!clean) { flash('请输入系统映射名称', true); return; }
      const previous = templates.find(template => template.vmid !== vmid && template.aliases.includes(clean));
      if (previous && !confirm(`「${clean}」已绑定到模板 #${previous.vmid}，确定改绑到 #${vmid}？`)) return;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/bind`, 'POST', { vmid, alias: clean });
      flash(`已绑定 ${clean} → template:${vmid}`);
      await renderModal();
    }));
    content.querySelectorAll('[data-default-template]').forEach(button => button.addEventListener('click', async () => {
      const vmid = button.dataset.defaultTemplate;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/bind`, 'POST', { vmid, asDefault: true });
      flash(`已将 #${vmid} 设为节点默认模板`);
      await renderModal();
    }));
    content.querySelectorAll('[data-unbind-alias]').forEach(button => button.addEventListener('click', async () => {
      const alias = button.dataset.unbindAlias;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/unbind`, 'POST', { alias });
      flash(`已解除映射 ${alias}`);
      await renderModal();
    }));
    content.querySelectorAll('[data-delete-node-template]').forEach(button => button.addEventListener('click', () => {
      const tpl = templates.find(row => row.vmid === button.dataset.deleteNodeTemplate);
      if (!tpl) return;
      const scrollTop = content.scrollTop;
      confirmingTemplateDeletion = true;
      const returnToTemplates = async () => {
        confirmingTemplateDeletion = false;
        await renderModal({ refreshComponents: false });
        const newContent = dialog.querySelector('.modal-content');
        if (newContent) newContent.scrollTop = scrollTop;
      };
      vmDeletionModal({
        nodeId, vmid: tpl.vmid, name: tpl.name, template: true,
        onCancel: returnToTemplates,
        onDeleted: async () => {
          compData.templates = compData.templates.filter(row => row.vmid !== tpl.vmid);
          templateDeleteFeedback = `模板 #${tpl.vmid} 已删除，关联的镜像映射与默认模板引用已清理。`;
          flash(`模板 #${tpl.vmid} 已删除`);
          await returnToTemplates();
        },
      });
    }));
    content.querySelector('[data-install-linux-rescue]')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget;
      const url = content.querySelector('#linux-rescue-url')?.value?.trim() || '';
      const filename = content.querySelector('#linux-rescue-filename')?.value?.trim() || 'linux-rescue.iso';
      if (!url) { flash('请填写 Linux 救援 ISO 直链地址', true); return; }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
          componentId: 'rescue-linux-custom',
          customUrl: url,
          filename,
          kind: 'rescue_iso',
          applyToNode: true,
          async: true,
        });
        flash(res.result ? 'Linux 救援镜像已就绪并配置到节点' : `已入队 Linux 救援镜像下载任务 #${res.job?.id || ''}`);
        await renderModal();
      } catch (err) { flash(err.message, true); button.disabled = false; }
    });
    content.querySelector('[data-install-winpe]')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget;
      const url = content.querySelector('#win-pe-url')?.value?.trim() || '';
      const filename = content.querySelector('#win-pe-filename')?.value?.trim() || 'winpe-rescue.iso';
      if (!url) { flash('请填写 Windows PE ISO 直链地址', true); return; }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
          componentId: 'rescue-winpe',
          customUrl: url,
          filename,
          kind: 'win_rescue_iso',
          applyToNode: true,
          async: true,
        });
        flash(res.result ? 'Windows PE 救援镜像已就绪并配置到节点' : `已入队 Windows PE 下载任务 #${res.job?.id || ''}`);
        await renderModal();
      } catch (err) { flash(err.message, true); button.disabled = false; }
    });
    content.querySelectorAll('[data-activate-rescue]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const osType = button.dataset.activateRescue;
      const volid = button.dataset.rescueVol;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/rescue-iso`, 'POST', { osType, volid });
      flash(`已切换启用 ${osType === 'windows' ? 'Windows PE' : 'Linux'} 救援镜像：${volid}`);
      await renderModal();
    }, '切换中...')));
    content.querySelectorAll('[data-pick-rescue-iso]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const osType = button.dataset.pickRescueIso;
      const volid = content.querySelector(`[name="pickIso-${osType}"]`)?.value || '';
      if (!volid) { flash('请先选择镜像', true); return; }
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/rescue-iso`, 'POST', { osType, volid });
      flash(`已切换启用 ${osType === 'windows' ? 'Windows PE' : 'Linux'} 救援镜像：${volid}`);
      await renderModal();
    }, '切换中...')));
    content.querySelectorAll('[data-install-comp]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true;
      const cid = button.dataset.installComp;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', { componentId: cid, applyToNode: true, async: true });
        flash(res.result ? '组件已就绪并应用到节点' : `已入队下载任务 #${res.job?.id || ''}`);
        await renderModal();
      } catch (err) { flash(err.message, true); button.disabled = false; }
    }));

    const hasActiveNodeJobs = (data.jobs || []).some(j => ['pending', 'running'].includes(j.status));
    if (hasActiveNodeJobs && !pollTimer && typeof setInterval === 'function') {
      pollTimer = setInterval(async () => {
        if (!dialog?.open) { clearPoll(); return; }
        if (pollingBusy || confirmingTemplateDeletion || imageAction || imageConfirm || imageLoading) return;
        const currentContent = dialog.querySelector('.modal-content');
        if (!currentContent?.querySelector('.nc-modal-body')) { clearPoll(); return; }
        pollingBusy = true;
        try {
          const jobsRes = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/jobs`);
          if (!dialog.open || !currentContent.isConnected || confirmingTemplateDeletion || imageAction || imageConfirm) return;
          const nextJobs = jobsRes.jobs || [];
          const previousJobs = compData?.jobs || [];
          const prevActive = previousJobs.some(j => ['pending', 'running'].includes(j.status));
          const nextActiveCount = nextJobs.filter(j => ['pending', 'running'].includes(j.status)).length;
          const nextActive = nextActiveCount > 0;
          const newDownloads = nextJobs.some(j => j.status === 'completed' && j.type !== 'node_maintenance'
            && previousJobs.some(prev => prev.id === j.id && prev.status !== 'completed'));
          if (compData) compData.jobs = nextJobs;
          if (activeTab === 'images') {
            const jobSection = currentContent.querySelector('[data-node-image-jobs]');
            const jobsMarkup = imageJobsHtml(nextJobs);
            if (jobSection.innerHTML !== jobsMarkup) jobSection.innerHTML = jobsMarkup;
            jobSection.hidden = !jobsMarkup;
            currentContent.querySelector('[data-nc-tab="jobs"]').textContent = jobsTabLabel(nextJobs.length, nextActiveCount);
            if (newDownloads) imageInventoryDirty = true;
            if (imageInventoryDirty) {
              const version = imageDeleteVersion;
              const canApplyInventory = () => dialog.open && currentContent.isConnected && activeTab === 'images'
                && !imageConfirm && !imageAction && version === imageDeleteVersion;
              if (!(await fetchImages(canApplyInventory)) || !canApplyInventory()) return;
              imageInventoryDirty = false;
              const notices = currentContent.querySelector('[data-node-image-notices]');
              notices.innerHTML = imageNoticesHtml();
              notices.hidden = !notices.innerHTML.trim();
              patchImageCount(currentContent);
              currentContent.querySelector('[data-node-image-list]').innerHTML = imageListHtml();
            }
            if (!nextActive) clearPoll();
            return;
          }
          if (newDownloads) imageData = null;
          if (prevActive && !nextActive) await fetchComponents();
          const activeEl = document.activeElement;
          if (activeEl && currentContent.contains(activeEl) && activeEl.matches('input, textarea, select')) {
            patchJobProgress(currentContent, nextJobs);
            if (!nextActive) activeEl.addEventListener('blur', () => {
              if (currentContent.isConnected && !imageAction && !imageConfirm) void renderModal({ refreshComponents: false });
            }, { once: true });
            return;
          }
          const scrollTop = currentContent.scrollTop;
          await renderModal({ refreshComponents: false });
          const newContent = dialog.querySelector('.modal-content');
          if (newContent) newContent.scrollTop = scrollTop;
        } catch { /* Retry polling on the next tick. */ }
        finally { pollingBusy = false; }
      }, 1200);
    } else if (!hasActiveNodeJobs) {
      clearPoll();
    }
  };
  dialog?.addEventListener?.('close', clearPoll, { once: true });
  const ghPromise = loadGithubCatalog(ghRepo).then(() => { if (dialog?.open && compData && activeTab === 'templates') return renderModal({ refreshComponents: false }); }).catch(() => {});
  await fetchComponents();
  await renderModal({ refreshComponents: false });
  await ghPromise;
}
async function bindingModal(nodeId) {
  modal('节点网卡绑定 · ' + nodeId, '<div class="network-binding-form"><div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在读取节点网桥…</span></div></div>', '保存', async () => {}, { draft: false });
  dialog.classList.add('wizard-dialog');
  const loadingContent = dialog.querySelector('.modal-content');
  const [data, discovery] = await Promise.all([
    api('/admin/network-bindings'),
    api('/admin/compute-nodes/' + encodeURIComponent(nodeId) + '/discover', 'POST', {}).catch(err => ({ _error: err.message })),
  ]);
  if (!dialog.open || dialog.querySelector('.modal-content') !== loadingContent) return;
  const binding = (data.bindings || []).find(row => row.nodeId === nodeId) || {};
  const rawNets = Array.isArray(discovery?.networks) ? discovery.networks : [];
  const bridgeNets = rawNets.filter(n => ['bridge', 'OVSBridge', 'vnet'].includes(String(n.type || '')) || /^vmbr\d+/i.test(String(n.iface || '')));
  const inferBridgeType = (net) => {
    if (!net) return 'linux-bridge';
    if (String(net.type) === 'OVSBridge') return 'ovs-bridge';
    if (String(net.type) === 'vnet') return 'sdn';
    return net.vlanAware ? 'vlan-aware' : 'linux-bridge';
  };
  const bridgeLabel = (net) => {
    const tags = [];
    if (net.type === 'OVSBridge') tags.push('OVS');
    else if (net.vlanAware) tags.push('VLAN-aware');
    if (net.cidr || net.address) tags.push(net.cidr || net.address);
    if (net.bridgePorts) tags.push('端口 ' + net.bridgePorts);
    if (net.comments) tags.push(net.comments);
    if (!net.active) tags.push('未激活');
    return tags.length ? `${net.iface} (${tags.join(' · ')})` : net.iface;
  };
  const fieldId = name => 'network-binding-' + name;
  const selectControl = (name, options, value) => select(name, options, value, '', { id: fieldId(name), selectedContent: true });
  const bridgeControl = (name, curVal, emptyLabel) => {
    const cleanVal = String(curVal || '').trim();
    const hasCustom = cleanVal && !bridgeNets.some(n => n.iface === cleanVal);
    if (!bridgeNets.length) {
      return input(name, { id: fieldId(name), value: cleanVal, placeholder: name === 'ipv6Bridge' ? emptyLabel : name === 'natBridge' ? '如 vmbr1' : '如 vmbr0' });
    }
    const opts = [
      ['', emptyLabel],
      ...bridgeNets.map(n => [n.iface, bridgeLabel(n)]),
      ...(hasCustom ? [[cleanVal, `${cleanVal} (当前配置 · 节点未返回)`]] : []),
      ['__custom__', '手动输入其他网桥名称…'],
    ];
    return `<div class="bridge-select-wrap">
      ${selectControl(name, opts, cleanVal)}
      <input type="text" name="${e(name)}_custom" aria-label="手动网桥名称" placeholder="如 vmbr2" hidden>
    </div>`;
  };
  const discoveryBanner = bridgeNets.length ? '' : alertBox('未读取到节点网桥，请手动填写。' + (discovery?._error ? `（${e(discovery._error)}）` : ''), 'warning');
  const defaultDedBridge = binding.dedicatedBridge || bridgeNets[0]?.iface || '';
  const defaultNatBridge = binding.natBridge || (bridgeNets[1]?.iface || '');
  const row = (name, label, control) => `<div class="z-setting-row">
    <label class="z-setting-label" for="${e(fieldId(name))}">${e(label)}</label>
    <div class="z-setting-content">${control}</div>
  </div>`;
  const group = (key, title, rows, nic = '') => `<section class="z-box" aria-labelledby="network-binding-${key}">
    <div class="z-box-head"><h3 id="network-binding-${key}">${e(title)}</h3>${nic ? `<code class="badge">${e(nic)}</code>` : ''}</div>
    <div>${rows}</div>
  </section>`;
  const bridgeTypes = [['linux-bridge', 'Linux Bridge'], ['vlan-aware', 'VLAN-aware'], ['ovs-bridge', 'Open vSwitch'], ['sdn', 'SDN']];
  const typeRow = (name, value) => row(name, '网桥类型', selectControl(name, bridgeTypes, value));
  const vlanRow = (name, value) => row(name, 'VLAN', input(name, { id: fieldId(name), type: 'number', value: value ?? '', min: 1, max: 4094 }));
  const ipv6Modes = [['pool', '地址池静态分配'], ['slaac', 'SLAAC / DHCPv6 自动获取'], ['none', '不启用 IPv6']];
  const bodyHtml = `<div class="network-binding-form">
    ${discoveryBanner}
    ${group('public', '独立公网 IPv4',
      row('dedicatedBridge', '网桥', bridgeControl('dedicatedBridge', defaultDedBridge, '不配置'))
      + typeRow('dedicatedType', binding.dedicatedType || inferBridgeType(bridgeNets[0]))
      + vlanRow('dedicatedVlanTag', binding.dedicatedVlanTag))}
    ${group('nat', 'NAT 内网',
      row('natBridge', '网桥', bridgeControl('natBridge', defaultNatBridge, '不配置'))
      + typeRow('natType', binding.natType || inferBridgeType(bridgeNets[1] || bridgeNets[0]))
      + vlanRow('natVlanTag', binding.natVlanTag), 'net0')}
    ${group('ipv6', 'NAT 公网 IPv6',
      row('ipv6Mode', '分配方式', selectControl('ipv6Mode', ipv6Modes, binding.ipv6Mode || 'pool'))
      + row('ipv6Bridge', '网桥', bridgeControl('ipv6Bridge', binding.ipv6Bridge, '复用 IPv4 公网网桥'))
      + typeRow('ipv6Type', binding.ipv6Type || 'linux-bridge')
      + vlanRow('ipv6VlanTag', binding.ipv6VlanTag), 'net1')}
  </div>`;
  modal('节点网卡绑定 · ' + nodeId, bodyHtml, '保存', async values => {
    const pickBridge = (name) => values[name] === '__custom__' ? (values[name + '_custom'] || '').trim() : (values[name] || '').trim();
    await api('/admin/network-bindings', 'PUT', {
      nodeId,
      dedicatedBridge: pickBridge('dedicatedBridge'),
      dedicatedType: values.dedicatedType,
      dedicatedVlanTag: values.dedicatedVlanTag === '' ? null : Number(values.dedicatedVlanTag),
      natBridge: pickBridge('natBridge'),
      natType: values.natType,
      natVlanTag: values.natVlanTag === '' ? null : Number(values.natVlanTag),
      ipv6Bridge: pickBridge('ipv6Bridge'),
      ipv6Mode: values.ipv6Mode,
      ipv6Type: values.ipv6Type,
      ipv6VlanTag: values.ipv6VlanTag === '' ? null : Number(values.ipv6VlanTag),
    });
    clearModalDraft(activeModalDraftKey);
    dialog.close(); flash('节点网卡绑定已保存'); await render();
  });
  dialog.classList.add('wizard-dialog');

  const bindBridgeSync = (bridgeField, typeField) => {
    const sel = dialog.querySelector('[name="' + bridgeField + '"]');
    const customInput = dialog.querySelector('[name="' + bridgeField + '_custom"]');
    const typeSel = dialog.querySelector('[name="' + typeField + '"]');
    if (!sel || sel.tagName !== 'SELECT') return;
    if (customInput) customInput.hidden = sel.value !== '__custom__';
    sel.addEventListener('change', () => {
      const isCustom = sel.value === '__custom__';
      if (customInput) {
        customInput.hidden = !isCustom;
        if (isCustom) customInput.focus();
      }
      const found = bridgeNets.find(n => n.iface === sel.value);
      if (found && typeSel) typeSel.value = inferBridgeType(found);
    });
  };
  bindBridgeSync('dedicatedBridge', 'dedicatedType');
  bindBridgeSync('natBridge', 'natType');
  bindBridgeSync('ipv6Bridge', 'ipv6Type');
}
function renderConfigField(item) {
  const tags = [
    item.requiresRestart ? statusBadge('warning', '重启生效') : statusBadge('active', '热重载'),
    item.source === 'config-center' ? statusBadge('', '已保存') : item.source === 'env' ? statusBadge('', '环境变量') : ''
  ].filter(Boolean).join('');
  if (item.type === 'boolean') {
    return `<div class="setting-switch-row">
      <div class="setting-switch-meta">
        <strong>${e(item.label)}</strong>
        <small><code>${e(item.key)}</code> · ${tags}</small>
      </div>
      <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(item.key)}" aria-label="${e(item.label)}" ${item.value === '1' ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
    </div>`;
  }
  let control;
  if (item.type === 'select') {
    control = field(item.label, select(item.key, item.options || [], item.value || ''));
  } else if (item.secret) {
    control = field(item.label, input(item.key, { type: 'password', value: '', placeholder: item.hasValue ? '已配置（留空不修改）' : (item.placeholder || '未配置') }))
      + (item.hasValue ? `<div class="config-secret-row"><small class="muted">已加密保存</small><label class="check switch-check"><input type="checkbox" data-clear-secret="${e(item.key)}"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>清空当前值</span></label></div>` : '');
  } else if (item.type === 'number') {
    const isYuan = item.unit === 'yuan';
    const displayVal = isYuan && item.value !== '' && item.value != null
      ? String(Math.round(Number(item.value)) / 100)
      : (item.value || '');
    control = field(item.label, input(item.key, {
      type: 'number', value: displayVal, placeholder: item.placeholder || '',
      min: item.min, max: isYuan && item.max != null ? item.max / 100 : item.max, step: item.step,
    }));
  } else {
    control = field(item.label, input(item.key, { value: item.value || '', placeholder: item.placeholder || '' }));
  }
  return `<div class="brand-field-cell">${control}<small class="muted"><code>${e(item.key)}</code> · ${tags}</small></div>`;
}
function renderBrandPolicyCard(title, content, emptyDesc) {
  return view(title, pageHead(title, link('/', '返回首页', 'secondary', 'home')) + tile(title, content ? '<div class="prose">' + e(content) + '</div>' : empty('暂未配置内容', emptyDesc)), null, session.user ? 'console' : 'auth');
}

function helpDocModal(existing, onSaved) {
  const row = existing || { category: '操作指南', icon: '📘', title: '', summary: '', content: '', sortOrder: 10, published: true };
  modal(existing ? `编辑帮助文档 · #${row.id}` : '新增帮助文档', `<div class="modal-grid">
    ${field('分类', select('category', [['产品指南', '产品指南'], ['用户指南', '用户指南'], ['操作指南', '操作指南'], ['疑难解答', '疑难解答']], row.category || '操作指南'))}
    ${field('图标 Emoji', input('icon', { value: row.icon || '📘', required: true, maxlength: 8, placeholder: '📘' }))}
    ${field('标题', input('title', { value: row.title || '', required: true, maxlength: 120, placeholder: '例如：如何重置服务器密码' }))}
    ${field('排序（数字越小越靠前）', input('sortOrder', { type: 'number', value: row.sortOrder ?? 10, min: 0, max: 9999 }))}
  </div>
  ${field('摘要（选填）', input('summary', { value: row.summary || '', maxlength: 240, placeholder: '一句话简介' }))}
  ${field('正文内容', area('content', '输入详细帮助说明...', row.content || '', true))}
  <label class="check switch-check"><input type="checkbox" name="published" ${row.published !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>立即发布（对客户可见）</span></label>`,
  existing ? '保存' : '创建文档', async values => {
    const payload = {
      category: values.category,
      icon: values.icon || '📘',
      title: values.title,
      summary: values.summary || '',
      content: values.content,
      sortOrder: Number(values.sortOrder || 10),
      published: values.published === 'on',
    };
    const saved = await api(existing ? `/admin/help-docs/${row.id}` : '/admin/help-docs', existing ? 'PATCH' : 'POST', payload);
    dialog.close(); onSaved(saved); flash(existing ? '帮助文档已更新' : '帮助文档已创建');
  }, { draftKey: existing ? `helpdoc:${row.id}` : 'helpdoc:new' });
}

async function adminHelpDocsPage(section) {
  const data = await api('/admin/help-docs');
  const settingsCard = `<form class="form-card config-card" id="help-settings-form" method="post">
    <div class="config-card-head">
      <div><h2>帮助文档设置</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存设置</button></div>
    </div>
    <div class="setting-switch-list">
      <div class="setting-switch-row">
        <div class="setting-switch-meta"><strong>启用帮助文档</strong><small>开启后客户可通过侧栏和首页访问帮助文档中心</small></div>
        <label class="check switch-check" style="margin:0"><input type="checkbox" name="helpEnabled" ${data.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
      </div>
      <div class="setting-switch-row">
        <div class="setting-switch-meta"><strong>显示接口文档入口</strong><small>在帮助文档页顶部展示 API 接口文档跳转卡片</small></div>
        <label class="check switch-check" style="margin:0"><input type="checkbox" name="helpShowApiDocs" ${data.showApiDocs !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
      </div>
    </div>
    <div class="config-grid">
      <div class="brand-field-cell">${field('页面导语（选填）', input('helpIntro', { value: data.intro || '', maxlength: 1000, placeholder: '欢迎查阅使用指南与常见问题...' }))}<small class="muted">展示在客户帮助中心顶部的欢迎说明</small></div>
      <div class="brand-field-cell">${field('接口文档链接', input('docsUrl', { value: data.docsUrl || '', maxlength: 240, placeholder: '/api-docs.md 或 https://docs.example.com' }))}<small class="muted">点击「接口文档入口」时跳转的目标地址</small></div>
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const docRow = row => record(row, [
    `#${row.id}`,
    `${e(row.icon || '📘')} ${e(row.category)}`,
    `<strong>${e(row.title)}</strong>${row.summary ? `<small>${e(row.summary)}</small>` : ''}`,
    String(row.sortOrder ?? 10),
    statusBadge(row.published !== false ? 'active' : 'pending', row.published !== false ? '已发布' : '草稿'),
    btn('编辑', 'text-btn', `data-edit-help-doc="${row.id}"`) + btn('删除', 'text-btn danger', `data-delete-help-doc="${row.id}"`),
  ], {
    search: `${row.title} ${row.category} ${row.summary || ''} ${row.content || ''}`,
  });
  let rows = (data.docs || []).map(docRow);
  return adminTab(section, {
    title: '帮助文档',
    action: btn('新增文档', 'primary', 'data-new-help-doc', 'plus'),
    afterNavigation: settingsCard,
    placeholder: '搜索文档标题、分类或摘要',
    columns: ['ID', '分类', '标题', '排序', '状态', '操作'],
    orderBy: { 0: r => r.id, 3: r => Number(r.sortOrder || 0) },
    rows,
    emptyMarkup: empty('暂无帮助文档', '', '', 'book'),
    afterMount: (root, replaceRows) => {
      const save = doc => {
        if (!root.isConnected) return;
        rows = [...rows.filter(row => row.id !== doc.id), docRow(doc)]
          .sort((a, b) => (a.sortOrder ?? 10) - (b.sortOrder ?? 10) || a.id - b.id);
        replaceRows(rows);
      };
      root.addEventListener('click', event => {
        if (event.target.closest('[data-new-help-doc]')) helpDocModal(null, save);
        const edit = event.target.closest('[data-edit-help-doc]');
        if (edit) {
          const doc = rows.find(row => row.id === Number(edit.dataset.editHelpDoc));
          if (doc) helpDocModal(doc, save);
        }
        const button = event.target.closest('[data-delete-help-doc]');
        if (!button) return;
        const doc = rows.find(row => row.id === Number(button.dataset.deleteHelpDoc));
        if (!doc) return;
        localAction('删除帮助文档', '删除后客户将无法在帮助中心看到此文章。', () => {
          dialog.close();
          replaceRows(rows = rows.filter(row => row.id !== doc.id));
          flash('正在删除帮助文档…');
          void api(`/admin/help-docs/${doc.id}`, 'DELETE').then(() => {
            flash('帮助文档已删除');
          }).catch(error => {
            if (error.status === 404) return flash('帮助文档已删除');
            save(doc);
            flash(`删除未确认，已恢复列表记录。${error.message}`, true);
          });
        });
      });
      setupForm('#help-settings-form', async (values, form) => {
        const saved = await api('/admin/branding', 'PUT', {
          helpEnabled: form.elements.helpEnabled?.checked ?? true,
          helpShowApiDocs: form.elements.helpShowApiDocs?.checked ?? true,
          helpIntro: values.helpIntro || '',
          docsUrl: values.docsUrl || '',
        });
        session.branding = saved;
        if (form.isConnected) {
          form.elements.helpEnabled.checked = saved.helpEnabled !== false;
          form.elements.helpShowApiDocs.checked = saved.helpShowApiDocs !== false;
          form.elements.helpIntro.value = saved.helpIntro || '';
          form.elements.docsUrl.value = saved.docsUrl || '';
          const helpLink = document.querySelector('#sidebar a[href="/help"]');
          if (saved.helpEnabled === false) helpLink?.remove();
          else if (!helpLink) document.querySelector('#sidebar a[href="/notices"]')
            ?.insertAdjacentHTML('beforebegin', menuLink('/help', '帮助文档', 'book'));
        }
        flash('帮助文档设置已保存');
      });
    },
  });
}

async function adminBrandingPage(section) {
  const data = await api('/admin/branding');
  let logoDataUrl = data.logoUrl || '';
  let logoLinkMode = Boolean(logoDataUrl && !logoDataUrl.startsWith('data:'));

  const logoPreviewHtml = () => {
    const thumb = logoDataUrl
      ? '<img class="brand-logo-preview-img" src="' + e(logoDataUrl) + '" alt="徽标预览">'
      : '<span class="brand-mark">' + e((data.siteName || 'I').slice(0, 1).toUpperCase()) + '</span>';
    const meta = !logoDataUrl
      ? '<strong>未设置自定义徽标</strong><small>当前使用站点首字母默认徽标</small>'
      : logoDataUrl.startsWith('data:')
        ? '<strong>本地已上传图片</strong><small>Base64 Data URL</small>'
        : '<strong>网络图片链接</strong><small>' + e(logoDataUrl) + '</small>';
    return '<div class="brand-logo-preview">' + thumb + '<div class="brand-logo-meta">' + meta + '</div></div>';
  };

  const formBody = '<form class="form-card config-card" id="branding-form" method="post">'
    + '<div class="config-card-head"><div><h2>系统信息</h2></div><div class="action-row">' + btn('重置', 'secondary', 'data-brand-reset') + '<button class="btn primary" type="submit">保存更改</button></div></div>'
    + '<div class="config-grid">'
    + '<div class="brand-field-cell">' + field('系统名称', input('siteName', { value: data.siteName || 'IDC 控制台', required: true, maxlength: 80, placeholder: 'IDC 控制台' })) + '<small class="muted">在整个应用程序中显示的名称</small></div>'
    + '<div class="brand-field-cell">' + field('服务器地址', input('serverUrl', { value: data.serverUrl || '', maxlength: 240, placeholder: 'https://idc.example.com' })) + '<small class="muted">服务器的公开 URL，用于回调、Webhook 和其他外部集成</small></div>'
    + '<div class="brand-field-cell">' + field('异步任务对外地址', input('asyncTaskUrl', { value: data.asyncTaskUrl || '', maxlength: 240, placeholder: 'https://media.example.com/tasks' })) + '<small class="muted">异步任务与备份传输的公开基础地址；留空时回退到服务器地址</small></div>'
    + '<div class="brand-field-cell">' + field('文档链接', input('docsUrl', { value: data.docsUrl || '', maxlength: 240, placeholder: '/api-docs.md 或 https://docs.example.com' })) + '<small class="muted">您的帮助文档与接口文档站点链接</small></div>'
    + '</div>'
    + '<div class="brand-logo-block">'
    + '<div class="brand-logo-head"><span class="brand-block-title">徽标</span>' + btn(logoLinkMode ? '切换为本地上传图片' : '切换为填入网络图片链接', 'text-btn', 'data-brand-logo-mode') + '</div>'
    + '<div class="brand-logo-box" id="brand-logo-box"><div id="brand-logo-preview-wrap">' + logoPreviewHtml() + '</div><div class="brand-logo-actions">'
    + '<input type="file" id="brand-logo-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden>'
    + '<span id="brand-logo-url-wrap" ' + (logoLinkMode ? '' : 'hidden') + '>' + input('logoUrlInput', { value: logoLinkMode ? logoDataUrl : '', placeholder: 'https://example.com/logo.png 或 /logo.png' }) + '</span>'
    + btn(logoDataUrl ? '更换图片' : '上传图片', 'secondary', 'data-brand-logo-upload')
    + btn('移除图片', 'secondary danger', 'data-brand-logo-remove')
    + '</div></div>'
    + '<small class="muted">系统徽标图片（本地上传将自动内嵌保存，无需第三方图床；亦可填入网络图片链接）</small>'
    + '</div>'
    + '<div class="brand-field-cell">' + field('页脚', area('footerText', '© 2026 您的公司。保留所有权利。', data.footerText || '', false)) + '<small class="muted">显示在页面底部的页脚文本</small></div>'
    + '<div class="brand-field-cell">' + field('关于', area('aboutHtml', '输入说明内容（例如关于我们的介绍）', data.aboutHtml || '', false)) + '<small class="muted">用于站点「关于我们」页面展示</small></div>'
    + '<div class="brand-field-cell">' + field('首页内容', area('homeContent', '欢迎使用我们的控制台...', data.homeContent || '', false)) + '<small class="muted">控制台首页展示的欢迎内容与公告说明（留空则不显示额外卡片）</small></div>'
    + '<div class="brand-field-cell">' + field('用户协议', area('userAgreement', '输入用户协议内容，留空以禁用协议展示', data.userAgreement || '', false)) + '<small class="muted">留空以禁用用户协议入口；支持长文本协议条款</small></div>'
    + '<div class="brand-field-cell">' + field('隐私政策', area('privacyPolicy', '输入隐私政策内容，留空以禁用隐私政策展示', data.privacyPolicy || '', false)) + '<small class="muted">留空以禁用隐私政策入口</small></div>'
    + '<div class="section-label social-label">可用性监控设置</div>'
    + '<div class="wizard-checks">'
    + '<label class="check switch-check"><input type="checkbox" name="availabilityEnabled" ' + (data.availabilityEnabled !== false ? 'checked' : '') + '><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用可用性监控</span></label>'
    + '<label class="check switch-check"><input type="checkbox" name="availabilityProbeNodes" ' + (data.availabilityProbeNodes !== false ? 'checked' : '') + '><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>实时探测已启用计算节点</span></label>'
    + '</div>'
    + '<div class="brand-field-cell">' + field('监控页公告备注（选填）', input('availabilityNote', { value: data.availabilityNote || '', maxlength: 1000, placeholder: '例如：所有节点运行正常，每周日凌晨例行维护' })) + '<small class="muted">展示在可用性监控页顶部的说明文字</small></div>'
    + '<p class="form-error" role="alert"></p>'
    + '</form>';

  return view('站点与品牌', pageHead('站点与品牌') + adminNav(section) + '<div class="config-page">' + formBody + '</div>', () => {
    const form = document.querySelector('#branding-form');
    const previewWrap = document.querySelector('#brand-logo-preview-wrap');
    const fileInput = document.querySelector('#brand-logo-file');
    const urlWrap = document.querySelector('#brand-logo-url-wrap');
    const urlInput = form.elements.logoUrlInput;
    const modeBtn = form.querySelector('[data-brand-logo-mode]');
    const refreshLogo = () => { previewWrap.innerHTML = logoPreviewHtml(); };

    modeBtn?.addEventListener('click', () => {
      logoLinkMode = !logoLinkMode;
      urlWrap.hidden = !logoLinkMode;
      modeBtn.textContent = logoLinkMode ? '切换为本地上传图片' : '切换为填入网络图片链接';
      if (logoLinkMode && !logoDataUrl.startsWith('data:')) urlInput.value = logoDataUrl;
    });
    urlInput?.addEventListener('input', () => {
      logoDataUrl = urlInput.value.trim();
      refreshLogo();
    });
    form.querySelector('[data-brand-logo-upload]')?.addEventListener('click', () => fileInput?.click());
    form.querySelector('[data-brand-logo-remove]')?.addEventListener('click', () => {
      logoDataUrl = '';
      if (urlInput) urlInput.value = '';
      if (fileInput) fileInput.value = '';
      refreshLogo();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > 300 * 1024) { flash('徽标图片大小请控制在 300 KiB 以内', true); return; }
      const reader = new FileReader();
      reader.onload = () => {
        logoDataUrl = String(reader.result || '');
        logoLinkMode = false;
        urlWrap.hidden = true;
        modeBtn.textContent = '切换为填入网络图片链接';
        refreshLogo();
      };
      reader.readAsDataURL(file);
    });
    form.querySelector('[data-brand-reset]')?.addEventListener('click', () => localAction('恢复默认品牌配置', '确定将站点名称、徽标、页脚与协议文案全部恢复为默认设置吗？', async () => {
      const saved = await api('/admin/branding', 'PUT', defaultBranding);
      session.branding = saved;
      dialog.close(); flash('已重置为默认站点与品牌配置'); await render();
    }));
    setupForm('#branding-form', async values => {
      const payload = {
        siteName: values.siteName,
        serverUrl: values.serverUrl,
        asyncTaskUrl: values.asyncTaskUrl,
        docsUrl: values.docsUrl,
        logoUrl: logoLinkMode ? (values.logoUrlInput || '') : logoDataUrl,
        footerText: values.footerText,
        aboutHtml: values.aboutHtml,
        homeContent: values.homeContent,
        userAgreement: values.userAgreement,
        privacyPolicy: values.privacyPolicy,
        availabilityEnabled: form.elements.availabilityEnabled?.checked ?? true,
        availabilityProbeNodes: form.elements.availabilityProbeNodes?.checked ?? true,
        availabilityNote: values.availabilityNote || '',
      };
      const saved = await api('/admin/branding', 'PUT', payload);
      session.branding = saved;
      flash('站点与品牌配置已保存并立即生效');
      await render();
    });
  });
}
const assistantHistory = [];
async function adminAssistantPage(section) {
  const llm = await api('/admin/llm-settings');
  if (!assistantHistory.length) {
    assistantHistory.push({
      role: 'assistant',
      content: '您好！我是平台大模型配置助手。您可以通过自然语言问答让我帮您：\n1) 创建/上架或修改商品（支持规格、节点、网络模式、月价、库存）\n2) 批量管理用户（改分组、启用/禁用、批量赠送余额）\n3) 批量操作虚拟机（开机/关机/重启）\n\n所有写操作都会先生成待确认方案，您点击「确认执行」后才会生效。',
      actions: [],
      mode: llm.enabled && llm.hasApiKey ? 'llm' : 'local-guided',
    });
  }

  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta"><strong>${e(title)}</strong><small>${e(desc)}</small></div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;

  const llmConfigCard = `<details class="form-card config-card" ${llm.enabled && llm.hasApiKey ? '' : 'open'}>
    <summary class="config-card-head" style="cursor:pointer;list-style:none">
      <div><h2>大模型接入设置 ${statusBadge(llm.enabled && llm.hasApiKey ? 'active' : 'pending', llm.enabled && llm.hasApiKey ? `已启用 · ${llm.model}` : '未配置（当前使用本地引导模式）')}</h2><p class="muted">支持 OpenAI 兼容接口（OpenAI / DeepSeek / OpenRouter / OneAPI / vLLM）及 Anthropic Claude；未配置时自动降级为内置本地问答引导。</p></div>
    </summary>
    <form id="llm-settings-form" method="post" style="display:grid;gap:14px;margin-top:12px">
      <div class="setting-switch-list">${switchRow('enabled', '启用外部大模型推理', '开启后优先调用下方配置的大模型 API 理解复杂多轮意图', llm.enabled)}</div>
      <div class="config-grid">
        ${field('接口协议', select('provider', [['openai_compatible', 'OpenAI 兼容 (/v1/chat/completions)'], ['anthropic', 'Anthropic (/v1/messages)']], llm.provider || 'openai_compatible'))}
        ${field('API Base URL', input('baseUrl', { value: llm.baseUrl || 'https://api.openai.com/v1', placeholder: 'https://api.openai.com/v1 或 https://api.deepseek.com/v1' }))}
        ${field('模型名称 (Model)', input('model', { value: llm.model || 'gpt-4o-mini', placeholder: 'gpt-4o-mini / deepseek-chat / claude-3-5-sonnet' }))}
        ${field('API Key', input('apiKey', { type: 'password', value: '', placeholder: llm.hasApiKey ? '已加密保存（留空不修改）' : 'sk-...' }))}
        ${field('Temperature', input('temperature', { type: 'number', step: '0.1', min: 0, max: 2, value: llm.temperature ?? 0.2 }))}
        ${field('Max Tokens', input('maxTokens', { type: 'number', step: 64, min: 256, max: 16384, value: llm.maxTokens ?? 2048 }))}
      </div>
      <div class="action-row" style="margin-top:0;justify-content:flex-end">
        ${llm.hasApiKey ? btn('清除 API Key', 'secondary danger', 'data-clear-llm-key') : ''}
        <button class="btn primary" type="submit">保存大模型设置</button>
      </div>
      <p class="form-error" role="alert"></p>
    </form>
  </details>`;

  const actionSummary = (act) => {
    if (act.type === 'create_products') {
      const items = act.items || [];
      return items.map(it => `创建商品「${e(it.name)}」 · ${it.cpu}C${it.memory}G/${it.disk}G · ￥${e(it.monthlyPriceYuan)}/月 · 库存 ${e(it.stock)} · ${it.networkMode === 'dedicated' ? '独立IP' : 'NAT'}`).join('<br>');
    }
    if (act.type === 'update_products') {
      return (act.items || []).map(it => `更新商品 #${e(it.id)}：${e(JSON.stringify(it))}`).join('<br>');
    }
    if (act.type === 'batch_users') {
      const parts = [`目标用户 ${(act.userIds || []).length} 人`];
      if (act.set?.disabled !== undefined) parts.push(act.set.disabled ? '批量禁用' : '批量启用');
      if (act.creditYuan) parts.push(`每人赠送 ￥${e(act.creditYuan)}`);
      return parts.join(' · ');
    }
    if (act.type === 'batch_vms_power') {
      return `操作：${e(act.action)} · 目标：${(act.targets || []).map(t => `#${e(t.vmid)} ${e(t.name || '')}`).join('、')}`;
    }
    return e(JSON.stringify(act));
  };

  const renderMessages = () => assistantHistory.map((msg, idx) => {
    const proposals = Array.isArray(msg.actions) && msg.actions.length
      ? `<div class="assistant-proposals">
          ${msg.actions.map(act => `<div class="assistant-action-card">
            <strong>${e(act.title || act.type)}</strong>
            <div class="muted" style="margin-top:4px;font-size:12px">${actionSummary(act)}</div>
          </div>`).join('')}
          <div class="action-row" style="margin-top:8px">
            ${msg.executed ? statusBadge('active', '已执行') : btn('确认执行以上动作', 'primary', `data-exec-proposal="${idx}"`)}
          </div>
        </div>`
      : '';
    return `<article class="assistant-msg assistant-${msg.role}">
      <div class="assistant-msg-head"><strong>${msg.role === 'user' ? '管理员' : 'AI 配置助手'}</strong>${msg.model ? statusBadge('', msg.mode === 'llm' ? msg.model : '本地引导') : ''}</div>
      <div class="prose">${e(msg.content)}</div>
      ${proposals}
    </article>`;
  }).join('');

  const quickPrompts = [
    '帮我创建一个 香港 2核 2G 20G盘 100M带宽 月付29.9元 NAT 商品',
    '给所有客户赠送 10 元余额并启用账户',
    '把所有已停止的虚拟机开机',
  ];

  const chatCard = `<div class="form-card config-card">
    <div class="config-card-head">
      <div><h2>智能运维对话台</h2></div>
      <div class="action-row" style="margin-top:0">${btn('清空对话', 'secondary', 'data-clear-chat')}</div>
    </div>
    <div class="assistant-quick-row">${quickPrompts.map(q => btn(q, 'option', `data-quick-prompt="${e(q)}"`)).join('')}</div>
    <div class="assistant-thread" id="assistant-thread">${renderMessages()}</div>
    <form id="assistant-chat-form" method="post" class="assistant-input-bar">
      <textarea name="prompt" rows="2" required placeholder="输入需求，例如：新增一个 香港 4核4G 月付59元 独立IP 商品 / 禁用某个分组用户 / 重启 #100 和 #101…"></textarea>
      <button class="btn primary" type="submit">发送</button>
    </form>
  </div>`;

  const body = pageHead('AI 配置助手') + adminNav(section) + `<div class="config-page">${llmConfigCard}${chatCard}</div>`;
  return view('AI 配置助手', body, () => {
    const threadEl = document.querySelector('#assistant-thread');
    if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;

    setupForm('#llm-settings-form', async (values, form) => {
      await api('/admin/llm-settings', 'PUT', {
        enabled: form.elements.enabled.checked,
        provider: values.provider,
        baseUrl: values.baseUrl,
        model: values.model,
        temperature: Number(values.temperature ?? 0.2),
        maxTokens: Number(values.maxTokens ?? 2048),
        ...(values.apiKey ? { apiKey: values.apiKey } : {}),
      });
      flash('大模型接入设置已保存');
      await render();
    });
    document.querySelector('[data-clear-llm-key]')?.addEventListener('click', () => localAction('清除大模型 API Key', '确定清除已保存的大模型 API Key 并关闭 AI 配置助手吗？', async () => {
      await api('/admin/llm-settings', 'PUT', { clearApiKey: true, enabled: false });
      dialog.close(); flash('已清除大模型 API Key'); await render();
    }));
    document.querySelector('[data-clear-chat]')?.addEventListener('click', async () => {
      assistantHistory.length = 0;
      await render();
    });
    document.querySelectorAll('[data-quick-prompt]').forEach(b => b.addEventListener('click', () => {
      const box = document.querySelector('#assistant-chat-form [name="prompt"]');
      if (box) { box.value = b.dataset.quickPrompt; box.focus(); }
    }));
    document.querySelectorAll('[data-exec-proposal]').forEach(button => button.addEventListener('click', async () => {
      const idx = Number(button.dataset.execProposal);
      const item = assistantHistory[idx];
      if (!item?.actions?.length || item.executed) return;
      button.disabled = true;
      try {
        const res = await api('/admin/assistant/execute', 'POST', { actions: item.actions });
        item.executed = true;
        const summary = (res.results || []).map(r => `${r.type}: 成功处理 ${r.count ?? 0} 项`).join('；');
        assistantHistory.push({ role: 'assistant', content: `执行完成：${summary || '已生效'}`, actions: [] });
        flash('配置助手操作已执行');
        await render();
      } catch (err) {
        flash(err.message, true);
        button.disabled = false;
      }
    }));
    const chatForm = document.querySelector('#assistant-chat-form');
    chatForm?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const inputEl = chatForm.elements.prompt;
      const msg = inputEl.value.trim();
      if (!msg) return;
      const sendBtn = chatForm.querySelector('[type="submit"]');
      sendBtn.disabled = true;
      assistantHistory.push({ role: 'user', content: msg });
      inputEl.value = '';
      try {
        const res = await api('/admin/assistant/chat', 'POST', {
          messages: assistantHistory.map(m => ({ role: m.role, content: m.content })),
        });
        assistantHistory.push({ role: 'assistant', content: res.reply, actions: res.actions || [], mode: res.mode, model: res.model });
        await render();
      } catch (err) {
        assistantHistory.push({ role: 'assistant', content: '请求失败：' + err.message, actions: [] });
        flash(err.message, true);
        await render();
      } finally {
        sendBtn.disabled = false;
      }
    });
  });
}
async function adminBillingSettingsPage(section) {
  const data = await api('/admin/billing-settings');
  let payMethods = (data.payMethods || []).map(m => ({ ...m }));
  let presetAmounts = [...(data.presetAmounts || [10, 50, 100, 200, 500])];
  let amountDiscounts = (data.amountDiscounts || []).map(d => ({ ...d }));
  let activeGateway = new URLSearchParams(location.search).get('gw') || 'general';
  const gwTabs = [
    ['general', '常规'],
    ['epay', 'Epay (易支付)'],
    ['stripe', 'Stripe'],
    ['creem', 'Creem'],
    ['waffoPancake', 'Waffo Pancake'],
    ['waffo', 'Waffo'],
  ];
  if (!gwTabs.some(([k]) => k === activeGateway)) activeGateway = 'general';

  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta">
      <strong>${e(title)}</strong>
      <small>${e(desc)}</small>
    </div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;



  const gwPanesHtml = () => {
    const ep = data.gateways?.epay || {};
    const st = data.gateways?.stripe || {};
    const cr = data.gateways?.creem || {};
    const wp = data.gateways?.waffoPancake || {};
    const wf = data.gateways?.waffo || {};
    return `
      <div class="oauth-pane" data-gw-pane="general" ${activeGateway === 'general' ? '' : 'hidden'}>
        <div class="section-label">通用设置</div>
        
        <div class="config-grid">
          <div class="brand-field-cell">
            ${field('最低充值（元）', input('minTopupYuan', { type: 'number', step: '0.01', min: 0.01, max: 100000, value: data.minTopupYuan ?? 1 }))}
            <small class="muted">用户可以发起在线充值的最小金额</small>
          </div>
          <div class="brand-field-cell">
            ${field('最高充值（元）', input('maxTopupYuan', { type: 'number', step: '1', min: 1, max: 1000000, value: data.maxTopupYuan ?? 10000 }))}
            <small class="muted">单笔充值订单允许的最大金额</small>
          </div>
        </div>
        <div class="section-heading" style="margin-top:8px">
          <div class="section-label">付款方式</div>
          <div class="action-row" style="margin-top:0">
            ${btn('JSON 编辑', 'secondary', 'data-edit-methods-json')}
            ${btn('恢复模板', 'secondary', 'data-reset-methods-tpl')}
            ${btn('添加方法', 'primary', 'data-add-pay-method', 'plus')}
          </div>
        </div>
        <div id="pay-methods-table-wrap"></div>
        <small class="muted">保存为付款方式列表；<code>type</code> 值决定提交给 Epay 的支付渠道或网关标识（如 <code>alipay</code>、<code>wxpay</code>、<code>cloudpay</code>）。</small>

        <div class="billing-bottom-grid">
          <div class="billing-subcard">
            <div class="section-heading">
              <div class="section-label">充值金额选项</div>
              <div class="action-row" style="margin-top:0">${btn('JSON 编辑', 'secondary', 'data-edit-presets-json')}${btn('添加金额', 'secondary', 'data-add-preset', 'plus')}</div>
            </div>
            <div class="preset-chips" id="preset-chips-wrap"></div>
            <small class="muted">向用户弹窗展示的预设快捷充值金额（元）。</small>
          </div>
          <div class="billing-subcard">
            <div class="section-heading">
              <div class="section-label">金额折扣</div>
              <div class="action-row" style="margin-top:0">${btn('JSON 编辑', 'secondary', 'data-edit-discounts-json')}${btn('添加折扣等级', 'primary', 'data-add-discount', 'plus')}</div>
            </div>
            <div id="discounts-wrap"></div>
            <small class="muted">配置基于充值金额的阶梯折扣率（如满 100 元享 95 折，实付 95 元到账 100 元）。</small>
          </div>
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="epay" ${activeGateway === 'epay' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_epay_enabled', '启用易支付 (Epay)', '开启后客户可在钱包发起在线充值，回调路径 /api/v1/payments/epay/notify', ep.enabled)}</div>
        <div class="config-grid">
          ${field('支付网关地址 (EPAY_URL)', input('gw_epay_url', { value: ep.url || '', placeholder: 'https://pay.example.com/submit.php' }))}
          ${field('主动查单地址 (EPAY_QUERY_URL)', input('gw_epay_queryUrl', { value: ep.queryUrl || '', placeholder: 'https://pay.example.com/api.php' }))}
          ${field('站点公网地址 (EPAY_PUBLIC_URL)', input('gw_epay_publicUrl', { value: ep.publicUrl || '', placeholder: 'https://idc.example.com' }))}
          ${field('商户 ID (EPAY_PID)', input('gw_epay_pid', { value: ep.pid || '', placeholder: '商户数字 PID' }))}
          ${field('商户密钥 (EPAY_KEY)', input('gw_epay_key', { type: 'password', value: '', placeholder: ep.hasKey ? '已配置（留空不修改）' : '商户签名密钥' }))}
          ${field('启用支付渠道 (EPAY_TYPES)', input('gw_epay_types', { value: ep.types || 'alipay,wxpay', placeholder: 'alipay,wxpay,cloudpay' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="stripe" ${activeGateway === 'stripe' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_stripe_enabled', '启用 Stripe', '支持国际信用卡 / Apple Pay / Google Pay 收款（凭据加密存储）', st.enabled)}</div>
        <div class="config-grid">
          ${field('Publishable Key', input('gw_stripe_pk', { value: st.publishableKey || '', placeholder: 'pk_live_...' }))}
          ${field('Secret Key', input('gw_stripe_sk', { type: 'password', value: '', placeholder: st.hasSecret ? '已配置（留空不修改）' : 'sk_live_...' }))}
          ${field('Webhook Signing Secret', input('gw_stripe_wh', { type: 'password', value: '', placeholder: st.hasWebhookSecret ? '已配置（留空不修改）' : 'whsec_...' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="creem" ${activeGateway === 'creem' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_creem_enabled', '启用 Creem', 'Creem 全球 SaaS 支付网关凭据管理', cr.enabled)}</div>
        <div class="config-grid">
          ${field('Product ID', input('gw_creem_productId', { value: cr.productId || '', placeholder: 'prod_...' }))}
          ${field('API Key', input('gw_creem_apiKey', { type: 'password', value: '', placeholder: cr.hasSecret ? '已配置（留空不修改）' : 'creem_...' }))}
          ${field('Webhook Secret', input('gw_creem_wh', { type: 'password', value: '', placeholder: cr.hasWebhookSecret ? '已配置（留空不修改）' : 'whsec_...' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="waffoPancake" ${activeGateway === 'waffoPancake' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_wp_enabled', '启用 Waffo Pancake', 'Waffo Pancake 收银台通道配置', wp.enabled)}</div>
        <div class="config-grid">
          ${field('网关地址', input('gw_wp_endpoint', { value: wp.endpoint || '', placeholder: 'https://pancake.waffo.com' }))}
          ${field('Merchant ID', input('gw_wp_merchantId', { value: wp.merchantId || '' }))}
          ${field('Secret Key', input('gw_wp_secret', { type: 'password', value: '', placeholder: wp.hasSecret ? '已配置（留空不修改）' : '' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="waffo" ${activeGateway === 'waffo' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_wf_enabled', '启用 Waffo', 'Waffo 聚合支付通道配置', wf.enabled)}</div>
        <div class="config-grid">
          ${field('网关地址', input('gw_wf_endpoint', { value: wf.endpoint || '', placeholder: 'https://api.waffo.com' }))}
          ${field('Merchant ID', input('gw_wf_merchantId', { value: wf.merchantId || '' }))}
          ${field('Secret Key', input('gw_wf_secret', { type: 'password', value: '', placeholder: wf.hasSecret ? '已配置（留空不修改）' : '' }))}
        </div>
      </div>
    `;
  };

  const gatewayCard = `<div class="form-card config-card">
    <div class="config-card-head">
      <div><h2>支付与计费（人民币 ￥）</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存所有设置</button></div>
    </div>
    <div class="oauth-subtabs" role="tablist">
      ${gwTabs.map(([id, label]) => `<button type="button" class="oauth-subtab${id === activeGateway ? ' is-active' : ''}" data-gw-tab="${id}">${e(label)}${id !== 'general' && data.gateways?.[id]?.enabled ? '<span class="oauth-dot"></span>' : ''}</button>`).join('')}
    </div>
    ${gwPanesHtml()}
    <p class="form-error" role="alert"></p>
  </div>`;

  const body = pageHead('货币与支付网关') + adminNav(section) + `<form id="billing-settings-form" class="config-page" method="post">${gatewayCard}</form>`;
  return view('货币与支付网关', body, () => {
    const renderPayMethods = () => {
      const wrap = document.querySelector('#pay-methods-table-wrap');
      if (!wrap) return;
      wrap.innerHTML = `<div class="table-wrap" style="margin:8px 0"><table><thead><tr><th>名称</th><th>支付处理标识</th><th>图标</th><th>最低充值</th><th>状态</th><th>操作</th></tr></thead><tbody>${
        payMethods.length ? payMethods.map((m, idx) => `<tr>
          <td><strong>${e(m.name)}</strong></td>
          <td><code>${e(m.type)}</code></td>
          <td><code>${e(m.icon || 'LuCreditCard')}</code></td>
          <td>${m.minAmount ? `￥${m.minAmount}` : '—'}</td>
          <td>${statusBadge(m.enabled !== false ? 'active' : 'pending', m.enabled !== false ? '启用' : '停用')}</td>
          <td>${btn('编辑', 'text-btn', `data-edit-method="${idx}"`)}${btn('删除', 'text-btn danger', `data-del-method="${idx}"`)}</td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty-cell muted">暂无付款方式</td></tr>'
      }</tbody></table></div>`;
      wrap.querySelectorAll('[data-edit-method]').forEach(b => b.addEventListener('click', () => openMethodModal(Number(b.dataset.editMethod))));
      wrap.querySelectorAll('[data-del-method]').forEach(b => b.addEventListener('click', () => { payMethods.splice(Number(b.dataset.delMethod), 1); renderPayMethods(); }));
    };

    const renderPresets = () => {
      const wrap = document.querySelector('#preset-chips-wrap');
      if (!wrap) return;
      wrap.innerHTML = presetAmounts.length
        ? presetAmounts.map((amt, idx) => `<span class="preset-chip">￥${amt} <button type="button" class="btn bare" data-del-preset="${idx}" aria-label="删除">×</button></span>`).join('')
        : '<span class="muted">暂无预设金额</span>';
      wrap.querySelectorAll('[data-del-preset]').forEach(b => b.addEventListener('click', () => { presetAmounts.splice(Number(b.dataset.delPreset), 1); renderPresets(); }));
    };

    const renderDiscounts = () => {
      const wrap = document.querySelector('#discounts-wrap');
      if (!wrap) return;
      wrap.innerHTML = amountDiscounts.length
        ? `<div class="comp-list" style="margin:8px 0">${amountDiscounts.map((d, idx) => `<div class="comp-row"><span>满 <strong>￥${d.minAmountYuan}</strong> 享 <strong>${(d.discountPercent / 10).toFixed(1).replace(/\.0$/, '')} 折</strong>（支付 ${d.discountPercent}%）</span>${btn('删除', 'text-btn danger', `data-del-discount="${idx}"`)}</div>`).join('')}</div>`
        : '<p class="muted" style="margin:8px 0">暂未配置金额折扣阶梯。</p>';
      wrap.querySelectorAll('[data-del-discount]').forEach(b => b.addEventListener('click', () => { amountDiscounts.splice(Number(b.dataset.delDiscount), 1); renderDiscounts(); }));
    };

    const openMethodModal = (editIdx = -1) => {
      const cur = editIdx >= 0 ? payMethods[editIdx] : { name: '', type: '', icon: 'LuCreditCard', minAmount: '', enabled: true };
      modal(editIdx >= 0 ? '编辑付款方式' : '添加付款方式', `<div class="modal-grid">
        ${field('名称', input('name', { value: cur.name, required: true, placeholder: '例如 支付宝' }))}
        ${field('支付处理标识 (type)', input('type', { value: cur.type, required: true, placeholder: 'alipay / wxpay / cloudpay' }))}
        ${field('图标标识', input('icon', { value: cur.icon || 'LuCreditCard', placeholder: 'SiAlipay / SiWechat / LuCreditCard' }))}
        ${field('最低充值（元，选填）', input('minAmount', { type: 'number', step: '0.01', min: 0.01, value: cur.minAmount ?? '' }))}
      </div>
      <label class="check switch-check"><input type="checkbox" name="enabled" ${cur.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用此付款方式</span></label>`, '确定', async (values, formEl) => {
        const next = { id: values.type.trim(), name: values.name.trim(), type: values.type.trim(), icon: values.icon.trim() || 'LuCreditCard', minAmount: values.minAmount ? Number(values.minAmount) : null, enabled: formEl.elements.enabled.checked };
        if (editIdx >= 0) payMethods[editIdx] = next; else payMethods.push(next);
        dialog.close();
        renderPayMethods();
      }, { draft: false });
    };

    renderPayMethods();
    renderPresets();
    renderDiscounts();

    const gwTabEls = document.querySelectorAll('[data-gw-tab]');
    const gwPaneEls = document.querySelectorAll('[data-gw-pane]');
    gwTabEls.forEach(t => t.addEventListener('click', () => {
      activeGateway = t.dataset.gwTab;
      gwTabEls.forEach(x => x.classList.toggle('is-active', x.dataset.gwTab === activeGateway));
      gwPaneEls.forEach(p => { p.hidden = p.dataset.gwPane !== activeGateway; });
    }));

    document.querySelector('[data-add-pay-method]')?.addEventListener('click', () => openMethodModal(-1));
    document.querySelector('[data-reset-methods-tpl]')?.addEventListener('click', () => {
      payMethods = [
        { id: 'alipay', name: '支付宝', type: 'alipay', icon: 'SiAlipay', minAmount: null, enabled: true },
        { id: 'wxpay', name: '微信支付', type: 'wxpay', icon: 'SiWechat', minAmount: null, enabled: true },
        { id: 'cloudpay', name: '云闪付', type: 'cloudpay', icon: 'LuCreditCard', minAmount: null, enabled: true },
      ];
      renderPayMethods();
      flash('已填入默认付款方式模板（记得点右上角保存）');
    });
    document.querySelector('[data-edit-methods-json]')?.addEventListener('click', () => modal('编辑付款方式 JSON', field('PayMethods JSON', area('json', '', JSON.stringify(payMethods, null, 2), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数组');
      payMethods = parsed;
      dialog.close();
      renderPayMethods();
    }, { draft: false }));
    document.querySelector('[data-add-preset]')?.addEventListener('click', () => modal('添加快捷充值金额', field('金额（元）', input('amt', { type: 'number', min: 1, step: 1, required: true, placeholder: '例如 100' })), '添加', async v => {
      const n = Number(v.amt);
      if (!presetAmounts.includes(n)) presetAmounts.push(n);
      presetAmounts.sort((a, b) => a - b);
      dialog.close();
      renderPresets();
    }, { draft: false }));
    document.querySelector('[data-edit-presets-json]')?.addEventListener('click', () => modal('编辑充值金额选项 JSON', field('JSON 数组', area('json', '', JSON.stringify(presetAmounts), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数字数组');
      presetAmounts = parsed.map(Number).filter(n => Number.isFinite(n) && n >= 1);
      dialog.close();
      renderPresets();
    }, { draft: false }));
    document.querySelector('[data-add-discount]')?.addEventListener('click', () => modal('添加金额折扣等级', `<div class="modal-grid">${field('满额（元）', input('minAmountYuan', { type: 'number', min: 1, step: 1, required: true, placeholder: '100' }))}${field('折扣百分比（如 95 表示 95 折）', input('discountPercent', { type: 'number', min: 1, max: 100, step: 1, required: true, value: 95 }))}</div>`, '添加', async v => {
      amountDiscounts.push({ minAmountYuan: Number(v.minAmountYuan), discountPercent: Number(v.discountPercent) });
      amountDiscounts.sort((a, b) => a.minAmountYuan - b.minAmountYuan);
      dialog.close();
      renderDiscounts();
    }, { draft: false }));
    document.querySelector('[data-edit-discounts-json]')?.addEventListener('click', () => modal('编辑金额折扣 JSON', field('JSON 数组', area('json', '', JSON.stringify(amountDiscounts, null, 2), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数组');
      amountDiscounts = parsed;
      dialog.close();
      renderDiscounts();
    }, { draft: false }));

    setupForm('#billing-settings-form', async (values, form) => {
      await api('/admin/billing-settings', 'PUT', {
        displayCurrency: 'CNY',
        minTopupYuan: Number(values.minTopupYuan || 1),
        maxTopupYuan: Number(values.maxTopupYuan || 10000),
        presetAmounts,
        amountDiscounts,
        payMethods,
        gateways: {
          epay: {
            enabled: form.elements.gw_epay_enabled.checked,
            url: values.gw_epay_url || '',
            queryUrl: values.gw_epay_queryUrl || '',
            publicUrl: values.gw_epay_publicUrl || '',
            pid: values.gw_epay_pid || '',
            types: values.gw_epay_types || 'alipay,wxpay',
            ...(values.gw_epay_key ? { key: values.gw_epay_key } : {}),
          },
          stripe: {
            enabled: form.elements.gw_stripe_enabled.checked,
            publishableKey: values.gw_stripe_pk || '',
            ...(values.gw_stripe_sk ? { secretKey: values.gw_stripe_sk } : {}),
            ...(values.gw_stripe_wh ? { webhookSecret: values.gw_stripe_wh } : {}),
          },
          creem: {
            enabled: form.elements.gw_creem_enabled.checked,
            productId: values.gw_creem_productId || '',
            ...(values.gw_creem_apiKey ? { apiKey: values.gw_creem_apiKey } : {}),
            ...(values.gw_creem_wh ? { webhookSecret: values.gw_creem_wh } : {}),
          },
          waffoPancake: {
            enabled: form.elements.gw_wp_enabled.checked,
            endpoint: values.gw_wp_endpoint || '',
            merchantId: values.gw_wp_merchantId || '',
            ...(values.gw_wp_secret ? { secretKey: values.gw_wp_secret } : {}),
          },
          waffo: {
            enabled: form.elements.gw_wf_enabled.checked,
            endpoint: values.gw_wf_endpoint || '',
            merchantId: values.gw_wf_merchantId || '',
            ...(values.gw_wf_secret ? { secretKey: values.gw_wf_secret } : {}),
          },
        },
      });
      flash('货币与支付网关设置已保存并立即生效');
      await render();
    });
  });
}
// 节点定时监控的结果；未探测过的节点不显示标签。
function monitorBadge(node) {
  if (!node.monitorCheckedAt) return '';
  const checked = new Date(node.monitorCheckedAt).toLocaleString();
  if (node.monitorStatus === 'offline') {
    const since = node.monitorSince ? new Date(node.monitorSince).toLocaleString() : '';
    return `<span class="badge danger" title="${e(`自 ${since} 起离线，已连续失败 ${node.monitorFailures || 0} 次：${node.monitorError || '未知错误'}`)}">监控离线</span>`;
  }
  return `<span class="badge info" title="${e(`最近探测：${checked}`)}">在线 · ${Number(node.monitorLatencyMs) || 0} ms</span>`;
}
// 与服务端 daily-reconcile 的摘要保持一致，金额单位为分。
function reconcileSummaryText(report) {
  const money = cents => `¥${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;
  const parts = [`当日订单 ${report.orders.count} 笔，合计 ${money(report.orders.total)}`,
    `钱包收入 ${money(report.wallet.inflow.total)}、支出 ${money(Math.abs(report.wallet.outflow.total))}`,
    `待处理提现 ${report.withdrawals.pendingCount} 笔，合计 ${money(report.withdrawals.pendingTotal)}`];
  parts.push(report.channelEnabled ? `已向支付网关核对 ${report.checks.channelChecked} 笔在线充值，其中 ${report.checks.channelMatched} 笔一致` : '未启用支付网关查单，在线充值未与网关核对');
  return parts;
}

// 每日资金对账报告列表；可手动对账昨天或指定日期。
async function adminReconcilePage(section) {
  const run = async (day) => {
    await api('/admin/reconcile-reports/run', 'POST', day ? { day } : {});
    flash(`已完成 ${day || '昨天'} 的资金对账`);
    await render();
  };
  const cell = (report) => {
    const pending = report.attention.length;
    return `<div class="reconcile-cell">
      <strong>${e(report.day)}</strong>
      <small class="muted">${e(new Date(report.generatedAt).toLocaleString())} 生成</small>
      <small>${pending ? `<span class="badge danger">${pending} 项需要关注</span>` : '<span class="badge success">核对一致</span>'}</small>
      ${report.attention.map((item) => `<small class="form-error">${e(item)}</small>`).join('')}
      <small class="muted">${e(reconcileSummaryText(report).join('；'))}</small>
      <button class="btn bare text-btn" type="button" data-reconcile-day="${e(report.day)}">重新对账该日</button>
    </div>`;
  };
  const data = await api('/admin/reconcile-reports');
  return list({
    title: '资金对账',
    action: btn('立即对账昨天', 'primary', 'data-reconcile-now', 'check'),
    columns: ['对账日', '核对结果与汇总'],
    rows: (data.reports || []).map(report => [e(report.day), cell(report)]),
    emptyMarkup: empty('暂无对账报告', '每天会自动生成前一天的报告，也可以点击右上角按钮立即对账。', '', 'wallet'),
    navigation: adminNav(section),
    afterMount(root) {
      root.addEventListener('click', event => {
        if (event.target.closest('[data-reconcile-now]')) void runAction(event.target.closest('[data-reconcile-now]'), () => run());
        const again = event.target.closest('[data-reconcile-day]');
        if (again) void runAction(again, () => run(again.dataset.reconcileDay));
      });
    },
  });
}

async function adminAuthSettingsPage(section) {
  const data = await api('/admin/auth-settings');
  const providers = data.providers || [
    { id: 'github', name: 'GitHub', callbackPath: '/oauth/github' },
    { id: 'discord', name: 'Discord', callbackPath: '/oauth/discord' },
    { id: 'oidc', name: 'OIDC', callbackPath: '/oauth/oidc' },
    { id: 'telegram', name: 'Telegram', callbackPath: '/oauth/telegram' },
    { id: 'linuxdo', name: 'LinuxDO', callbackPath: '/oauth/linuxdo' },
    { id: 'wechat', name: '微信', callbackPath: '/oauth/wechat' },
  ];
  const baseUrl = (data.baseUrl || location.origin).replace(/\/+$/, '');
  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta">
      <strong>${e(title)}</strong>
      <small>${e(desc)}</small>
    </div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;
  const copyRow = (label, value) => `<div class="oauth-guide-row">
    <span class="muted">${e(label)}</span>
    <div class="oauth-copy-box"><code>${e(value)}</code><button type="button" class="btn bare" data-copy-text="${e(value)}" title="复制" aria-label="复制">${icon('copy')}</button></div>
  </div>`;

  let activeProvider = new URLSearchParams(location.search).get('provider');
  if (!providers.some(p => p.id === activeProvider)) activeProvider = providers[0].id;

  const basicForm = `<form class="form-card config-card" id="auth-basic-form" method="post">
    <div class="config-card-head">
      <div><h2>基本身份验证</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="setting-switch-list">
      ${switchRow('passwordLoginEnabled', '密码登录', '允许普通用户使用用户名或邮箱+密码登录（管理员账户始终保留密码登录）', data.passwordLoginEnabled)}
      ${switchRow('registrationEnabled', '注册已启用', '允许新用户注册账户（包含密码注册与 OAuth 首次自动注册）', data.registrationEnabled)}
      ${switchRow('passwordRegistrationEnabled', '密码注册', '允许使用密码方式直接注册新账户', data.passwordRegistrationEnabled)}
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('单 IP 注册上限（24小时）', input('ipRegistrationLimit24h', { type: 'number', min: 0, max: 10000, value: data.ipRegistrationLimit24h ?? 0 }))}
      <small class="muted">单个客户端 IP 在 24 小时内最多允许注册的账号数，设为 0 为不限制</small>
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('登录失败锁定次数', input('loginMaxFailures', { type: 'number', min: 0, max: 1000, value: data.loginMaxFailures ?? 5 }))}
      <small class="muted">同一账号在统计窗口内密码错误达到该次数后临时锁定，设为 0 为不锁定</small>
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('失败次数统计窗口（分钟）', input('loginWindowMinutes', { type: 'number', min: 1, max: 1440, value: data.loginWindowMinutes ?? 15 }))}
      <small class="muted">密码错误次数在该时间范围内累计</small>
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('锁定时长（分钟）', input('loginLockMinutes', { type: 'number', min: 1, max: 10080, value: data.loginLockMinutes ?? 10 }))}
      <small class="muted">锁定期间该账号无法用密码登录，并邮件通知账号已验证的邮箱；服务重启会清除锁定状态</small>
    </div>
    <div class="setting-switch-list">
      ${switchRow('requireEmailVerificationOnRegister', '电子邮件验证', '要求新注册账户先绑定/验证有效邮箱后再登录', data.requireEmailVerificationOnRegister)}
      ${switchRow('emailDomainRestrictionEnabled', '电子邮件域限制', '仅允许下表白名单中的特定电子邮件域名注册', data.emailDomainRestrictionEnabled)}
      ${switchRow('emailAliasRestrictionEnabled', '电子邮件别名限制', '阻止电子邮件别名（例如 user+alias@domain.com）', data.emailAliasRestrictionEnabled)}
    </div>
    <div class="brand-field-cell">
      ${field('电子邮件域白名单', area('emailDomainWhitelist', 'qq.com\n163.com\ngmail.com', data.emailDomainWhitelist || '', false))}
      <small class="muted">每行一个域名（仅在启用电子邮件域限制时使用）</small>
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const oauthTabContent = (p) => {
    const cfg = data.oauth?.[p.id] || {};
    const callbackUrl = `${baseUrl}${p.callbackPath}`;
    const guide = `<div class="oauth-guide-box">
      <div class="oauth-guide-head"><strong>设置引导</strong><small class="muted">${e(p.docHint || '启用登录前，请先在提供商应用中设置这些值。')}</small></div>
      ${copyRow('主页 URL', baseUrl)}
      ${copyRow('授权回调 URL', callbackUrl)}
    </div>`;
    let fieldsHtml = '';
    if (p.id === 'telegram') {
      fieldsHtml = `<div class="config-grid">
        ${field('Bot 用户名', input('oauth_telegram_botUsername', { value: cfg.botUsername || '', placeholder: '例如 my_idc_bot' }))}
        ${field('Bot Token', input('oauth_telegram_botToken', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的 Telegram Bot Token' }))}
      </div>`;
    } else if (p.id === 'wechat') {
      fieldsHtml = `<div class="config-grid">
        ${field('App ID', input('oauth_wechat_appId', { value: cfg.appId || '', placeholder: '您的微信开放平台 AppID' }))}
        ${field('App Secret', input('oauth_wechat_appSecret', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的微信开放平台 AppSecret' }))}
      </div>`;
    } else if (p.id === 'oidc') {
      fieldsHtml = `<div class="config-grid">
        ${field('Client ID', input('oauth_oidc_clientId', { value: cfg.clientId || '', placeholder: '您的 OIDC Client ID' }))}
        ${field('Client Secret', input('oauth_oidc_clientSecret', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的 OIDC Client Secret' }))}
        ${field('授权端点 (Authorization URL)', input('oauth_oidc_authorizationEndpoint', { value: cfg.authorizationEndpoint || '', placeholder: 'https://sso.example.com/application/o/authorize/' }))}
        ${field('令牌端点 (Token URL)', input('oauth_oidc_tokenEndpoint', { value: cfg.tokenEndpoint || '', placeholder: 'https://sso.example.com/application/o/token/' }))}
        ${field('用户信息端点 (UserInfo URL)', input('oauth_oidc_userinfoEndpoint', { value: cfg.userinfoEndpoint || '', placeholder: 'https://sso.example.com/application/o/userinfo/' }))}
        ${field('Scope', input('oauth_oidc_scope', { value: cfg.scope || 'openid profile email', placeholder: 'openid profile email' }))}
      </div>`;
    } else {
      fieldsHtml = `<div class="config-grid">
        ${field('Client ID', input(`oauth_${p.id}_clientId`, { value: cfg.clientId || '', placeholder: `您的 ${p.name} OAuth Client ID` }))}
        ${field('Client Secret', input(`oauth_${p.id}_clientSecret`, { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : `您的 ${p.name} OAuth 客户端密钥` }))}
      </div>`;
    }
    return `<div class="oauth-pane" data-oauth-pane="${e(p.id)}" ${p.id === activeProvider ? '' : 'hidden'}>
      ${guide}
      <div class="setting-switch-list">
        ${switchRow(`oauth_${p.id}_enabled`, `启用 ${p.name} OAuth`, `允许用户使用 ${p.name} 账号登录${p.id === 'oidc' ? '（通用 OpenID Connect）' : ''}`, cfg.enabled)}
      </div>
      ${fieldsHtml}
    </div>`;
  };

  const oauthForm = `<form class="form-card config-card" id="auth-oauth-form" method="post">
    <div class="config-card-head">
      <div><h2>OAuth 集成</h2></div>
      <div class="action-row">${btn('重置当前渠道', 'secondary', 'data-oauth-reset')}<button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="oauth-subtabs" role="tablist">
      ${providers.map(p => `<button type="button" class="oauth-subtab${p.id === activeProvider ? ' is-active' : ''}" data-oauth-tab="${e(p.id)}" role="tab" aria-selected="${p.id === activeProvider}">${e(p.name)}${data.oauth?.[p.id]?.enabled ? '<span class="oauth-dot"></span>' : ''}</button>`).join('')}
    </div>
    ${providers.map(oauthTabContent).join('')}
    <p class="form-error" role="alert"></p>
  </form>`;

  const botForm = `<form class="form-card config-card" id="auth-bot-form" method="post">
    <div class="config-card-head">
      <div><h2>机器人保护</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="setting-switch-list">
      ${switchRow('turnstileEnabled', '启用 Turnstile', '使用 Cloudflare Turnstile 保护登录和注册', data.turnstileEnabled)}
    </div>
    <div class="config-grid">
      ${field('站点密钥 (Site Key)', input('turnstileSiteKey', { value: data.turnstileSiteKey || '', placeholder: '您的 Turnstile 站点密钥' }))}
      ${field('密钥 (Secret Key)', input('turnstileSecretKey', { type: 'password', value: '', placeholder: data.hasTurnstileSecret ? '已配置（留空不修改）' : '您的 Turnstile 密钥' }))}
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const body = pageHead('身份验证与安全') + adminNav(section) + `<div class="config-page">${basicForm}${oauthForm}${botForm}</div>`;
  return view('身份验证与安全', body, () => {
    document.querySelectorAll('[data-copy-text]').forEach(button => button.addEventListener('click', async () => {
      await copyTextSafe(button.dataset.copyText || '', '已复制到剪贴板');
    }));
    const tabsEl = document.querySelectorAll('[data-oauth-tab]');
    const panesEl = document.querySelectorAll('[data-oauth-pane]');
    tabsEl.forEach(tab => tab.addEventListener('click', () => {
      activeProvider = tab.dataset.oauthTab;
      tabsEl.forEach(t => { const on = t.dataset.oauthTab === activeProvider; t.classList.toggle('is-active', on); t.setAttribute('aria-selected', String(on)); });
      panesEl.forEach(p => { p.hidden = p.dataset.oauthPane !== activeProvider; });
    }));
    document.querySelector('[data-oauth-reset]')?.addEventListener('click', () => localAction('重置 OAuth 配置', `确定清空并停用 ${activeProvider.toUpperCase()} 的 OAuth 配置和密钥吗？`, async () => {
      const clearPayload = { oauth: { [activeProvider]: { enabled: false, clientId: '', appId: '', botUsername: '', authorizationEndpoint: '', tokenEndpoint: '', userinfoEndpoint: '', clearSecret: true } } };
      await api('/admin/auth-settings', 'PUT', clearPayload);
      dialog.close(); flash(`已重置 ${activeProvider.toUpperCase()} OAuth 配置`); await render();
    }));
    setupForm('#auth-basic-form', async (values, form) => {
      await api('/admin/auth-settings', 'PUT', {
        passwordLoginEnabled: form.elements.passwordLoginEnabled.checked,
        registrationEnabled: form.elements.registrationEnabled.checked,
        passwordRegistrationEnabled: form.elements.passwordRegistrationEnabled.checked,
        ipRegistrationLimit24h: Number(values.ipRegistrationLimit24h || 0),
        loginMaxFailures: Number(values.loginMaxFailures || 0),
        loginWindowMinutes: Number(values.loginWindowMinutes || 15),
        loginLockMinutes: Number(values.loginLockMinutes || 10),
        requireEmailVerificationOnRegister: form.elements.requireEmailVerificationOnRegister.checked,
        emailDomainRestrictionEnabled: form.elements.emailDomainRestrictionEnabled.checked,
        emailAliasRestrictionEnabled: form.elements.emailAliasRestrictionEnabled.checked,
        emailDomainWhitelist: values.emailDomainWhitelist || '',
      });
      flash('基本身份验证设置已保存');
      await render();
    });
    setupForm('#auth-oauth-form', async (values, form) => {
      const oauth = {
        github: { enabled: form.elements.oauth_github_enabled.checked, clientId: values.oauth_github_clientId, ...(values.oauth_github_clientSecret ? { clientSecret: values.oauth_github_clientSecret } : {}) },
        discord: { enabled: form.elements.oauth_discord_enabled.checked, clientId: values.oauth_discord_clientId, ...(values.oauth_discord_clientSecret ? { clientSecret: values.oauth_discord_clientSecret } : {}) },
        oidc: {
          enabled: form.elements.oauth_oidc_enabled.checked,
          clientId: values.oauth_oidc_clientId,
          authorizationEndpoint: values.oauth_oidc_authorizationEndpoint,
          tokenEndpoint: values.oauth_oidc_tokenEndpoint,
          userinfoEndpoint: values.oauth_oidc_userinfoEndpoint,
          scope: values.oauth_oidc_scope,
          ...(values.oauth_oidc_clientSecret ? { clientSecret: values.oauth_oidc_clientSecret } : {}),
        },
        telegram: { enabled: form.elements.oauth_telegram_enabled.checked, botUsername: values.oauth_telegram_botUsername, ...(values.oauth_telegram_botToken ? { botToken: values.oauth_telegram_botToken } : {}) },
        linuxdo: { enabled: form.elements.oauth_linuxdo_enabled.checked, clientId: values.oauth_linuxdo_clientId, ...(values.oauth_linuxdo_clientSecret ? { clientSecret: values.oauth_linuxdo_clientSecret } : {}) },
        wechat: { enabled: form.elements.oauth_wechat_enabled.checked, appId: values.oauth_wechat_appId, ...(values.oauth_wechat_appSecret ? { appSecret: values.oauth_wechat_appSecret } : {}) },
      };
      await api('/admin/auth-settings', 'PUT', { oauth });
      flash('OAuth 集成设置已保存');
      await render();
    });
    setupForm('#auth-bot-form', async (values, form) => {
      await api('/admin/auth-settings', 'PUT', {
        turnstileEnabled: form.elements.turnstileEnabled.checked,
        turnstileSiteKey: values.turnstileSiteKey || '',
        ...(values.turnstileSecretKey ? { turnstileSecretKey: values.turnstileSecretKey } : {}),
      });
      flash('机器人保护设置已保存');
      await render();
    });
  });
}
async function editDeliveryOverrides(button) {
  await runAction(button, async () => {
    const [{ nodes }, products] = await Promise.all([api('/admin/compute-nodes'), api('/admin/products')]);
    if (!button.isConnected) return;
    const targets = new Map([
      ...nodes.map(node => [`node:${node.id}`, {
        row: node, label: `节点 · ${node.name} #${node.id}`, path: `/admin/compute-nodes/${encodeURIComponent(node.id)}`,
        inheritLabel: '跟随全局',
      }]),
      ...products.filter(product => product.kind === 'cloud' && !legacyUpstreamProduct(product)).map(product => [`product:${product.id}`, {
        row: product, label: `商品 · ${product.name} #${product.id}`, path: `/admin/products/${product.id}`,
        inheritLabel: '跟随节点或全局', revision: product.revision ?? 0,
      }]),
    ]);
    if (!targets.size) return flash('暂无可设置的节点或云服务器商品');
    const choices = [...targets].sort(([, a], [, b]) => Number(b.row.autoProvision != null) - Number(a.row.autoProvision != null))
      .map(([id, { row, label }]) => [id, row.autoProvision == null ? label : `${label}（${row.autoProvision ? '单独启用' : '单独关闭'}）`]);
    modal('节点与商品自动开通', `<div class="modal-grid">
      ${field('选择节点或商品', select('deliveryTarget', choices, '', '请选择节点或商品'))}
      <div data-delivery-override-field></div>
    </div>`, '保存设置', async values => {
      const target = targets.get(values.deliveryTarget);
      if (!target) throw new Error('请选择节点或商品');
      const autoProvision = optionalBoolean(values.autoProvision);
      if (autoProvision !== (target.row.autoProvision ?? null)) {
        await api(target.path, 'PATCH', {
          autoProvision,
          ...(target.revision != null ? { expectedRevision: target.revision } : {}),
        });
      }
      dialog.close();
      flash('自动开通设置已保存');
    }, { draft: false });
    const picker = dialog.querySelector('[name="deliveryTarget"]');
    const editor = dialog.querySelector('[data-delivery-override-field]');
    const submit = dialog.querySelector('[type="submit"]');
    const syncTarget = () => {
      const target = targets.get(picker.value);
      editor.innerHTML = target ? field('支付后自动开通', overrideSelect('autoProvision', target.row.autoProvision, target.inheritLabel)) : '';
      submit.disabled = !target;
    };
    picker.addEventListener('change', syncTarget);
    syncTarget();
  }, '正在加载…');
}

function configFormValues(fields, values, form) {
  const payload = {};
  for (const item of fields) {
    if (item.type === 'boolean') payload[item.key] = form.elements[item.key]?.checked ? '1' : '0';
    else if (item.secret) {
      const shouldClear = form.querySelector(`[data-clear-secret="${item.key}"]`)?.checked;
      payload[item.key] = shouldClear ? '__CLEAR__' : (values[item.key] ? values[item.key] : '__KEEP__');
    } else if (item.unit === 'yuan') {
      const raw = String(values[item.key] ?? '').trim();
      payload[item.key] = raw === '' ? '' : String(Math.round(Number(raw) * 100));
    } else {
      payload[item.key] = values[item.key] ?? '';
    }
  }
  return payload;
}
async function adminConfigPage(section) {
  const [status, config] = await Promise.all([api('/admin/system-status'), api('/admin/config-center')]);
  const groups = config.groups || [];
  const fields = config.fields || [];
  const requested = new URLSearchParams(location.search).get('group') || '';
  const activeGroup = groups.some(group => group.id === requested) ? requested : 'runtime';
  const currentGroup = groups.find(group => group.id === activeGroup) || groups[0];
  const groupFields = fields.filter(item => item.group === activeGroup);
  const overrideButton = activeGroup === 'delivery' ? btn('节点与商品例外', 'secondary', 'data-delivery-overrides') : '';
  const runtimeCard = activeGroup === 'runtime'
    ? tile('运行底座', info([['数据库', e(status.database)], ['监听地址', e(`${config.runtime?.host || '127.0.0.1'}:${config.runtime?.port || 4180}`)], ['配置加密', status.vault ? '已启用' : '未启用'], ['密钥来源', e(config.runtime?.vaultSource || '—')], ['实例 / 逾期', `${status.instances} / ${status.expiredInstances}`]]))
    : '';
  const formBody = `<form class="form-card config-card" id="system-config-form" method="post">
    <div class="config-card-head"><div><h2>${e(currentGroup?.name || '环境变量配置')}</h2><p class="muted">${e(currentGroup?.description || '')}</p></div><div class="action-row">${overrideButton}${btn('导出 .env 模板', 'secondary', 'data-export-env', 'copy')}<button class="btn primary" type="submit">保存当前分组</button></div></div>
    ${currentGroup?.id === 'runtime' ? alertBox('此分组中标记「重启生效」的监听地址与端口在服务启动前读取；数据库配置已固定由服务端环境变量读取（未设置时默认使用 SQLite）。') : ''}
    ${groupFields.some(i => i.type === 'boolean') ? `<div class="setting-switch-list">${groupFields.filter(i => i.type === 'boolean').map(renderConfigField).join('')}</div>` : ''}
    <div class="config-grid">${groupFields.filter(i => i.type !== 'boolean').map(renderConfigField).join('')}</div>
    <p class="form-error" role="alert"></p>
  </form>`;
  const backupBtn = activeGroup === 'runtime' && status.database === 'sqlite' ? btn('创建 SQLite 备份', 'secondary', 'data-backup', 'copy') : '';
  const body = pageHead(currentGroup?.name || '系统配置', backupBtn)
    + adminNav(section)
    + `<div class="config-page">${runtimeCard}${formBody}</div>`;
  return view(currentGroup?.name || '系统配置', body, () => {
    document.querySelector('[data-delivery-overrides]')?.addEventListener('click', event => editDeliveryOverrides(event.currentTarget));
    setupForm('#system-config-form', async (values, form) => {
      await api('/admin/config-center', 'PUT', { values: configFormValues(groupFields, values, form) });
      flash(currentGroup?.id === 'runtime' ? '配置已保存（如需生效请导出 .env 并重启服务）' : '系统配置已保存并热重载');
      await render();
    });
    document.querySelectorAll('[data-export-env]').forEach(button => button.addEventListener('click', async () => {
      const result = await api('/admin/config-center/env-export');
      modal('导出 .env 环境变量', alertBox('以下内容包含当前配置中心及进程环境中的敏感密钥，请妥善保管并写入服务端环境文件后重启。') + `<pre class="config-env-pre">${e(result.env)}</pre>`, '复制到剪贴板', async () => {
        await copyTextSafe(result.env, '已复制到剪贴板');
      });
    }));
    document.querySelector('[data-backup]')?.addEventListener('click', async () => {
      const result = await api('/admin/backup', 'POST', {});
      flash('备份已创建：' + result.file);
    });
  });
}
function productJsonImportModal(updateTable) {
  const sample = JSON.stringify([
    {
      name: '香港 BGP 标准型',
      kind: 'cloud',
      region: '香港',
      family: '通用型',
      nodeId: 'pve-main',
      networkMode: 'nat',
      monthlyPrice: 1990,
      stock: 20,
      cpu: 1,
      memory: 1,
      disk: 15,
      bandwidth: 100,
      traffic: 1024,
      images: ['Ubuntu-24.04'],
      active: true,
    },
  ], null, 2);
  const body = `
    <div class="z-modal-notice is-info">
      <div class="z-modal-notice-title">JSON 导入说明</div>
      <ol class="z-modal-notice-list">
        <li>支持粘贴单个商品对象 <code>{...}</code>、商品数组 <code>[...]</code> 或 <code>{"products":[...]}</code>，也可直接上传 <code>.json</code> 文件。</li>
        <li>金额字段（如 <code>monthlyPrice</code>、<code>addonPrices</code>、<code>upgradeUnitPrices</code>）单位为<strong>分</strong>（例如 <code>1990</code> 表示 ￥19.90）。</li>
      </ol>
    </div>
    ${field('导入模式', select('mode', [['create', '仅新增商品（忽略原 ID）'], ['upsert', '匹配更新 / 不存在则新增（按 ID 或 名称+区域）']], 'create'))}
    <div class="z-modal-field">
      <span class="z-modal-label">选择 JSON 文件（可选）</span>
      <div class="action-row" style="margin-top:0">
        <input type="file" accept=".json,application/json" data-import-json-file>
        ${btn('填入示例模板', 'secondary', 'data-fill-sample-json')}
      </div>
    </div>
    ${field('商品 JSON 内容', area('jsonText', '粘贴商品 JSON 数组或对象…', '', true))}
  `;
  modal('JSON 批量导入商品', body, '导入', async values => {
    let parsed;
    try { parsed = JSON.parse(String(values.jsonText || '').trim()); }
    catch (err) { throw new Error('JSON 解析失败：' + err.message); }
    const products = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.products) ? parsed.products : (parsed && typeof parsed === 'object' ? [parsed] : null));
    if (!products || !products.length) throw new Error('JSON 中未找到有效的商品对象或数组');
    if (products.length > 200) throw new Error('每批最多导入 200 个商品');
    const res = await api('/admin/products/import', 'POST', { products, mode: values.mode || 'create' });
    dialog.close();
    updateTable(res.products);
    flash(`JSON 导入完成：新增 ${res.created} 条，更新 ${res.updated} 条`);
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  dialog.querySelector('[type="submit"]').dataset.loadingText = '正在校验并导入…';
  const ta = dialog.querySelector('[name="jsonText"]');
  dialog.querySelector('[data-fill-sample-json]')?.addEventListener('click', () => {
    if (ta) ta.value = sample;
  });
  dialog.querySelector('[data-import-json-file]')?.addEventListener('change', async ev => {
    const file = ev.target.files?.[0];
    if (!file || !ta) return;
    ta.value = await file.text();
  });
}

async function productModal(existing, onSaved, trigger) {
  const [nodes, config, templateOptions] = await Promise.all([
    api('/admin/compute-nodes'), api('/admin/config-center').catch(() => null),
    existing?.nodeId ? api(`/admin/product-template-options?nodeId=${encodeURIComponent(existing.nodeId)}`).catch(() => null) : null,
  ]);
  if (!trigger.isConnected) return;
  const globalValue = key => Number(config?.fields?.find(item => item.key === key)?.value || 0);
  const globalDefaultBandwidth = globalValue('GLOBAL_DEFAULT_BANDWIDTH_MBPS') || 100;
  const resourceCaps = [
    ['GLOBAL_MAX_CPU_CORES', 'CPU', '核'], ['GLOBAL_MAX_MEMORY_GB', '内存', 'GB'],
  ].flatMap(([key, label, unit]) => globalValue(key) > 0 ? [`${label} ${globalValue(key)} ${unit}`] : []);
  const resourceHelp = resourceCaps.length ? `<p class="muted">当前平台安全上限：${e(resourceCaps.join('、'))}。CPU 和内存默认规格仍由商品决定。</p>` : '';
  const p = existing || { name:'',kind:'cloud',region:'',family:'',description:'',monthlyPrice:'',stock:0,cpu:'',memory:'',disk:'',bandwidth:globalDefaultBandwidth,traffic:0,images:[],active:false };
  const mode = p.billingMode || 'fixed';
  const resources = resourceFields.map(([key,label,unit]) => {
    const minDefault = Math.max(key === 'traffic' ? 0 : 1, Number(p[key]) || 0);
    const rule = p.resources?.[key] ?? { min:minDefault, max:minDefault, step:1, unitPrice:0, stock:null };
    return `<div class="section-label">${e(label)}（${unit}）</div><div class="modal-grid">${[['min','最小值',key === 'traffic' ? 0 : 1],['max','最大值',key === 'traffic' ? 0 : 1],['step','步长',1],['unitPrice','单价（元 / 单位 / 月）',0],['stock','可用资源库存（空为不限）',0]].map(([prop,title,min]) => field(title,input(`${key}-${prop}`,{type:'number',value:prop === 'unitPrice' ? (rule[prop] ?? 0) / 100 : (rule[prop] ?? ''),min,required:prop !== 'stock'}))).join('')}</div>${field('离散选项（逗号分隔，可选）',input(`${key}-choices`,{value:(rule.choices || []).join(',')}))}`;
  }).join('');
  modal(existing ? '编辑商品' : '新增商品', `<div class="modal-grid">
    ${field('名称',input('name',{value:p.name,required:true}))}
    ${field('类型',select('kind',[['cloud','云服务器'],['dedicated','物理服务器']],p.kind))}
    ${field('区域',input('region',{value:p.region,required:true}))}
    ${field('产品系列',input('family',{value:p.family,required:true}))}
    ${field('计算节点',select('nodeId',[['','未绑定'],...(nodes.nodes||[]).map(node=>[node.id,`${node.name} #${node.id}`])],p.nodeId||''))}
    ${field('网络模式',select('networkMode',[['nat','NAT 内网映射（爱快）'],['dedicated','独立公网直连']],p.networkMode||'nat'))}
    ${field('允许 NAT 切换独立 IP',select('allowDedicatedSwitch',[[false,'不允许（仅 NAT）'],[true,'允许用户切换为独立公网 IP']],Boolean(p.allowDedicatedSwitch)))}
    ${field('DDoS 防护等级（仅标注）',select('ddosProtectionLevel',[['','不标注'], ...[10,20,50,100].map(level => [String(level), `${level} Gbps`])],String(p.ddosProtectionLevel ?? '')))}
    ${field('端口映射上限（0 不限）',input('maxNatRules',{type:'number',value:p.maxNatRules ?? '',min:0,max:1000,placeholder:'跟随节点或全局'}))}
    ${field('快照上限（留空跟随节点/全局，0 不限）',input('maxSnapshots',{type:'number',value:p.maxSnapshots ?? '',min:0,max:1000,placeholder:'跟随上级'}))}
    ${field('备份上限（留空跟随节点/全局，0 不限）',input('maxBackups',{type:'number',value:p.maxBackups ?? '',min:0,max:1000,placeholder:'跟随上级'}))}
    ${field('CPU 厂商',select('cpuVendor',[['','未指定'],['AMD','AMD'],['Intel','Intel'],['Other','其他']],p.cpuVendor || ''))}
    ${field('加速频率',input('cpuFrequency',{value:p.cpuFrequency || '',placeholder:'例如 4.30-5.70GHz'}))}
    ${field('SSD 容量（GB）',input('ssd',{type:'number',value:p.ssd ?? 0,min:0,required:true}))}
    ${field('HDD 容量（GB）',input('hdd',{type:'number',value:p.hdd ?? 0,min:0,required:true}))}
    ${field('交付时间',input('deliveryTime',{value:p.deliveryTime || '',placeholder:'例如 一个工作日内交付'}))}
    ${field('计价方式',select('billingMode',[['fixed','固定规格'],['dynamic','自选规格']],mode))}
    ${field('基础月价（元）',input('monthlyPrice',{type:'number',value:(p.monthlyPrice || 0) / 100,min:0.01,step:0.01,required:true}))}
    ${field('可订购台数',input('stock',{type:'number',value:p.stock,min:0,required:true}))}
    <div data-product-legacy-images>${field('镜像版本（逗号分隔）',input('images',{value:p.images.join(','),required:true,placeholder:'Ubuntu-24.04,Debian-13'}))}</div>
    <div data-product-template-picker hidden></div>
  </div><fieldset class="config-field" data-product-disk-io><legend>磁盘 I/O 限制</legend>
    ${diskIoFields(p.diskIoLimits, DISK_IO_PRESET, '按网络模式跟随节点')}
    <p class="muted">${diskIoHelp}</p>
  </fieldset><div class="section-label">云服务器附加项单价（元 / 单位 / 月）</div><div class="modal-grid">
    ${field('数据盘（每 100GB）',input('addon-dataDisk',{type:'number',value:(p.addonPrices?.dataDisk ?? 0) / 100,min:0,step:0.01,required:true}))}
    ${field('额外 IPv4（每 1 个）',input('addon-ipv4',{type:'number',value:(p.addonPrices?.ipv4 ?? 0) / 100,min:0,step:0.01,required:true}))}
    ${field('额外 IPv6（每 1 个）',input('addon-ipv6',{type:'number',value:(p.addonPrices?.ipv6 ?? 0) / 100,min:0,step:0.01,required:true}))}
  </div><div class="section-label">默认规格</div>${resourceHelp}<div class="modal-grid">${resourceFields.map(([key,label,unit]) => field(`${label}（${unit}）`,input(key,{type:'number',value:p[key],min:key === 'traffic' ? 0 : 1,required:true}))).join('')}</div>
  <div class="section-label">升降级单价（元 / 单位 / 月）</div><div class="modal-grid">
    ${[['cpu','CPU（每核）'],['memory','内存（每 GB）'],['bandwidth','带宽（每 Mbps）'],['traffic','流量（每 GB）'],['unlimitedTraffic','无限流量（月价）']].map(([key,label]) => field(label,input(`upgradePrice-${key}`,{type:'number',value:p.upgradeUnitPrices?.[key] == null ? '' : p.upgradeUnitPrices[key] / 100,min:0,max:1000000,step:0.01,placeholder:'跟随默认'}))).join('')}
  </div>
  <fieldset data-dynamic-pricing ${mode === 'dynamic' ? '' : 'disabled hidden'}><legend>自选规格规则</legend><p class="muted">月价为基础月价加上各资源数量乘单价。未设置离散选项时，默认规格及最大值都要符合步长。库存填写当前可用量。</p>${resources}</fieldset>
  ${field('描述',area('description','描述商品能力',p.description,false))}<label class="check switch-check"><input type="checkbox" name="active" ${p.active?'checked':''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>已上架</span></label>`, existing ? '保存' : '创建', async values => {
    const { name, kind, region, family, billingMode, description } = values;
    const selectedImages = values.images.split(',').map(x=>x.trim()).filter(Boolean);
    if (loadingTemplates && kind === 'cloud') throw new Error('节点模板正在加载');
    if (kind === 'cloud' && !selectedImages.length) throw new Error('请至少选择一个系统模板');
    const body = { name, kind, region, family, billingMode, description, nodeId:values.nodeId || null, networkMode:values.networkMode || 'nat', allowDedicatedSwitch: values.allowDedicatedSwitch === 'true', maxNatRules: values.maxNatRules === '' ? null : Number(values.maxNatRules), maxSnapshots: values.maxSnapshots === '' ? null : Number(values.maxSnapshots), maxBackups: values.maxBackups === '' ? null : Number(values.maxBackups), monthlyPrice:Math.round(Number(values.monthlyPrice) * 100), stock:Number(values.stock), images: selectedImages,active:values.active==='on', cpuVendor:values.cpuVendor, cpuFrequency:values.cpuFrequency, ssd:Number(values.ssd), hdd:Number(values.hdd), deliveryTime:values.deliveryTime, addonPrices:{ dataDisk:Math.round(Number(values['addon-dataDisk']) * 100), ipv4:Math.round(Number(values['addon-ipv4']) * 100), ipv6:Math.round(Number(values['addon-ipv6'] || 0) * 100) } };
    for (const [key] of resourceFields) body[key] = Number(values[key]);
    body.ddosProtectionLevel = values.ddosProtectionLevel === '' ? null : Number(values.ddosProtectionLevel);
    if (kind === 'cloud') body.diskIoLimits = readDiskIoFields(values);
    body.upgradeUnitPrices = Object.fromEntries(['cpu','memory','bandwidth','traffic','unlimitedTraffic'].map(key => {
      const price = values[`upgradePrice-${key}`];
      return [key, price === '' ? null : Math.round(Number(price) * 100)];
    }));
    if (billingMode === 'dynamic') body.resources = Object.fromEntries(resourceFields.map(([key]) => [key, Object.fromEntries(['min','max','step','unitPrice','stock'].map(prop => {
      const value = values[`${key}-${prop}`];
      return [prop, prop === 'stock' && value === '' ? null : prop === 'unitPrice' ? Math.round(Number(value) * 100) : Number(value)];
    }).concat(values[`${key}-choices`] ? [['choices', values[`${key}-choices`].split(',').map(value => /^\d+$/.test(value.trim()) ? Number(value.trim()) : null)]] : []))]));
    if (existing) body.expectedRevision = p.revision ?? 0;
    const saved = await api(existing ? `/admin/products/${existing.id}` : '/admin/products', existing ? 'PATCH' : 'POST', body);
    dialog.close(); onSaved(saved); flash('商品已保存');
  }, { draftKey: existing ? `product:${existing.id}` : 'product:new' });
  const kind = dialog.querySelector('[name="kind"]'), billing = dialog.querySelector('[name="billingMode"]'), rules = dialog.querySelector('[data-dynamic-pricing]');
  const form = dialog.querySelector('form');
  const templateHolder = form.querySelector('[data-product-template-picker]');
  const legacyHolder = form.querySelector('[data-product-legacy-images]');
  const imageInput = form.elements.images;
  const systemKey = name => name.toLowerCase().replace(/[\s_.-]+/g, '-');
  const selectedImages = () => imageInput.value.split(',').map(name => name.trim()).filter(Boolean);
  let nodeTemplates = templateOptions?.templates || [];
  let managed = Boolean(templateOptions?.managed);
  let loadingTemplates = false;
  let pickerRequest = 0;
  let displayedOptions = [];
  const renderTemplatePicker = () => {
    const checked = new Map(selectedImages().map(name => [systemKey(name), name]));
    const selectedNode = (nodes.nodes || []).find(node => node.id === form.elements.nodeId.value);
    const usePicker = kind.value === 'cloud' && Boolean(selectedNode)
      && (selectedNode.driverType === 'pve' || managed || nodeTemplates.length > 0 || loadingTemplates);
    templateHolder.hidden = !usePicker;
    legacyHolder.hidden = usePicker;
    imageInput.required = !usePicker;
    if (!usePicker) return;
    const knownKeys = new Set(nodeTemplates.map(item => systemKey(item.alias)));
    displayedOptions = [...nodeTemplates, ...[...checked].filter(([key]) => !knownKeys.has(key))
      .map(([, alias]) => ({ alias, unavailable: true }))];
    const choices = displayedOptions.map(({ alias, unavailable }, index) => {
      const active = checked.has(systemKey(alias));
      return `<label class="check"><input type="checkbox" data-product-template="${index}" ${active ? 'checked' : ''} ${loadingTemplates ? 'disabled' : ''}><span>${e(alias)}${unavailable ? '（未绑定）' : ''}</span></label>`;
    }).join('');
    templateHolder.innerHTML = fieldGroup('系统模板', loadingTemplates
      ? '<span class="muted">正在加载节点模板…</span>'
      : choices || '<span class="muted">请先在节点模板管理中绑定系统模板</span>');
  };
  const loadNodeTemplates = async () => {
    const requested = ++pickerRequest;
    const nodeId = form.elements.nodeId.value;
    nodeTemplates = [];
    managed = false;
    loadingTemplates = Boolean(nodeId);
    renderTemplatePicker();
    if (!nodeId) return;
    try {
      const result = await api(`/admin/product-template-options?nodeId=${encodeURIComponent(nodeId)}`);
      if (requested !== pickerRequest || !form.isConnected) return;
      nodeTemplates = result.templates;
      managed = Boolean(result.managed);
    } catch (error) {
      if (requested === pickerRequest && form.isConnected) flash(error.message, true);
    } finally {
      if (requested === pickerRequest && form.isConnected) {
        loadingTemplates = false;
        renderTemplatePicker();
      }
    }
  };
  form.elements.nodeId.addEventListener('change', loadNodeTemplates);
  if (form.elements.nodeId.value && (!templateOptions || form.elements.nodeId.value !== (p.nodeId || ''))) void loadNodeTemplates();
  templateHolder.addEventListener('change', event => {
    const choice = event.target.closest('[data-product-template]');
    const item = choice && displayedOptions[Number(choice.dataset.productTemplate)];
    if (!item) return;
    const chosen = selectedImages().filter(name => systemKey(name) !== systemKey(item.alias));
    if (choice.checked && !item.unavailable) chosen.push(item.alias);
    imageInput.value = chosen.join(', ');
    imageInput.dispatchEvent(new Event('input', { bubbles: true }));
    if (item.unavailable) renderTemplatePicker();
  });
  const update = () => {
    const supported = kind.value === 'cloud';
    renderTemplatePicker();
    billing.querySelector('option[value="dynamic"]').disabled = !supported;
    if (!supported) billing.value = 'fixed';
    rules.hidden = rules.disabled = billing.value !== 'dynamic';
    form.querySelector('[data-product-disk-io]').hidden = !supported;
    syncDiskIoFields(form, supported);
  };
  update();
  for (const control of [kind,billing,form.elements.diskIoMode]) control.addEventListener('change',update);
}
function noticesAdminModal(existing, onSaved) {
  const row = existing ?? {};
  modal(existing ? '编辑公告' : '发布公告', field('标题',input('title',{value:row.title,required:true,placeholder:'公告标题'})) + field('分类',select('category',[['security','安全公告'],['service','服务公告']],row.category || 'security')) + field('内容',area('content','公告正文',row.content)) + `<label class="check switch-check"><input type="checkbox" name="pinned" ${row.pinned ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>置顶</span></label>`, existing ? '保存' : '发布', async values => {
    const saved = await api(existing ? `/admin/notices/${row.id}` : '/admin/notices', existing ? 'PATCH' : 'POST', { ...values, pinned:values.pinned === 'on' });
    dialog.close(); onSaved(saved); flash('公告已保存');
  });
}
async function statusPage() {
  const data = await api('/availability-status');
  if (!data.enabled) {
    return view('可用性监控', pageHead('可用性监控') + empty('可用性监控未启用', '管理员已在「站点与品牌 → 可用性监控设置」关闭该功能。', link('/', '返回首页', 'primary', 'home'), 'pulse'));
  }
  const nodeCards = (data.nodes || []).length
    ? '<div class="comp-list">' + data.nodes.map(n => `<div class="comp-row"><div class="comp-info"><div class="comp-title"><strong>${e(n.name)}</strong> ${statusBadge(n.ok ? 'active' : 'pending', n.ok ? '在线' : '异常')}</div><small>${e(n.id)} · ${e(n.driverType)} · 延迟 ${n.latencyMs} ms</small></div></div>`).join('') + '</div>'
    : '<p class="muted">当前未开启节点探测或暂无已启用的计算节点。</p>';
  return view('可用性监控', pageHead('可用性监控', btn('立即刷新', 'secondary', 'data-status-refresh', 'pulse')) + (data.note ? alertBox(e(data.note)) : '') + tile('控制台服务', info([['运行状态', statusBadge('active', '控制台在线')], ['最近检测', date(data.checkedAt)]])) + tile('计算节点状态', nodeCards), () => {
    document.querySelector('[data-status-refresh]')?.addEventListener('click', () => render());
  });
}
async function helpPage() {
  const data = await api('/help-docs');
  if (!data.enabled) {
    return view('帮助文档', pageHead('帮助文档') + empty('帮助文档暂未开放', '管理员已在后台关闭帮助文档展示。', link('/', '返回首页', 'primary', 'home'), 'book'));
  }
  const apiTile = data.showApiDocs
    ? tile('接口与开发文档', `<p class="muted">接口文档覆盖客户、管理员、鉴权、错误码与幂等请求。</p><div class="action-row"><a class="btn primary" href="${e(data.docsUrl || '/api-docs.md')}" target="_blank" rel="noopener">${icon('book')}查看接口文档</a>${link('/tickets/create', '提交工单咨询', 'secondary', 'tickets')}</div>`)
    : '';
  const docsCards = (data.docs || []).length
    ? `<div class="comp-list">${data.docs.map(doc => `<section class="tile"><div class="tile-head"><strong>${e(doc.icon || '📘')} ${e(doc.title)}</strong><span class="badge">${e(doc.category)}</span></div>${doc.summary ? `<p class="muted" style="margin-bottom:10px">${e(doc.summary)}</p>` : ''}<div class="prose">${e(doc.content)}</div></section>`).join('')}</div>`
    : empty('暂无帮助文档', '', '', 'book');
  return view('帮助文档', pageHead('帮助文档') + (data.intro ? alertBox(e(data.intro)) : '') + apiTile + docsCards);
}
async function render({ preserveScroll = false } = {}) {
  const scrollX = preserveScroll && typeof window !== 'undefined' ? (window.scrollX || 0) : 0;
  const scrollY = preserveScroll && typeof window !== 'undefined' ? (window.scrollY || 0) : 0;
  const version = ++routeVersion;
  let page;
  try {
    const path = location.pathname, params = new URLSearchParams(location.search);
    if (path !== '/login') loginStep = {};
    if (path === '/wallet' && params.has('recharge')) {
      // Gateway return fields are untrusted. Keep only the local order lookup key.
      const id = params.get('recharge');
      const search = /^[1-9][0-9]{0,15}$/.test(id) ? `?tab=recharges&recharge=${id}` : '?tab=recharges';
      if (location.search !== search || location.hash) history.replaceState(history.state, '', path + search);
    }
    if (session.user?.mustChangePassword) {
      if (path !== '/change-password' || location.search || location.hash) history.replaceState({}, '', '/change-password');
      page = changePasswordPage();
    } else if (path === '/change-password') {
      history.replaceState({}, '', isAdmin(session.user) ? '/admin' : session.user ? '/' : '/login');
      return render();
    } else if (path === '/login') page = await authPage(false);
    else if (path === '/register') page = await authPage(true);
      else if (/^\/oauth\/(github|discord|oidc|telegram|linuxdo|wechat)$/.test(path)) page = await oauthCallbackPage(path.slice('/oauth/'.length), params);
    else if (path === '/about') page = renderBrandPolicyCard('关于我们', brand().aboutHtml, '管理员尚未配置「关于我们」内容。');
    else if (path === '/agreement') page = renderBrandPolicyCard('用户协议', brand().userAgreement, '管理员尚未配置用户协议。');
    else if (path === '/privacy') page = renderBrandPolicyCard('隐私政策', brand().privacyPolicy, '管理员尚未配置隐私政策。');
    else if (path === '/products') page = await productsIndexPage();
    else if (['/products/cvm','/products/cloud-server'].includes(path)) page = await productPage('cloud');
    else if (path === '/products/dedicated-server') page = await dedicatedCatalog();
    else if (path === '/products/dedicated-server/configure') page = await productPage('dedicated');
    else {
      if (!session.user) {
        sessionStorage.setItem('idc-return', path + location.search);
        history.replaceState({}, '', '/login');
        return render();
      }

      if (path === '/') page = await homePage();
      else if (path === '/tickets') page = await ticketsPage();
      else if (path === '/tickets/create') page = await ticketCreatePage();
      else if (path === '/cloud-servers') page = await serviceList('cloud');
      else if (path === '/dedicated-servers') page = await serviceList('dedicated');
      else if (path === '/security/groups') page = await groupsPage();
      else if (path === '/security/groups/group' && params.get('id')) page = await groupDetail(Number(params.get('id')));
      else if (path === '/security/ssh-keys') page = await keysPage();
      else if (path === '/ip-changes') page = await ipChangesPage();
      else if (path === '/transfer') page = await transferPage();
      else if (path === '/account') page = await accountPage();
      else if (path === '/wallet') page = await walletPage();
      else if (path === '/orders') page = await ordersPage();
      else if (path === '/logbook') page = await logbookPage();
      else if (path === '/notices') page = await noticesPage();
      else if (path === '/about') page = renderBrandPolicyCard('关于我们', brand().aboutHtml, '管理员尚未配置「关于我们」内容。');
      else if (path === '/agreement') page = renderBrandPolicyCard('用户协议', brand().userAgreement, '管理员尚未配置用户协议。');
      else if (path === '/privacy') page = renderBrandPolicyCard('隐私政策', brand().privacyPolicy, '管理员尚未配置隐私政策。');
      else if (path === '/status') page = await statusPage();
      else if (path === '/help') page = await helpPage();
      else if (path === '/admin' || path.startsWith('/admin/')) {
        if (!isAdmin(session.user)) throw Object.assign(new Error('没有操作权限'),{status:403});
        const userVms = /^\/admin\/users\/([1-9]\d*)\/instances\/?$/.exec(path);
        if (userVms) page = await adminUserVmsPage(Number(userVms[1]));
        else if (/^\/admin\/pve-direct\/*$/.test(path)) {
          history.replaceState(history.state, '', '/admin/vms');
          page = await adminPage('vms');
        } else if (/^\/admin\/(?:system-config|config)\/*$/.test(path) && params.get('group') === 'smtp') {
          history.replaceState(history.state, '', '/admin/email');
          page = await adminPage('email');
        } else {
          const rawSection = path.slice('/admin'.length).replace(/^\//,'').replace(/\/+$/,'') || 'overview';
          const matched = adminSections.find(([key,,href]) => key === rawSection || href.slice('/admin'.length).replace(/^\//,'') === rawSection);
          page = await adminPage(matched ? matched[0] : rawSection);
        }
      } else if (/^\/orders\/order$/.test(path) && params.get('id')) page = await orderDetail(Number(params.get('id')));
      else if (/^\/(cloud|dedicated)-servers\/server$/.test(path) && params.get('id')) page = await serviceDetail(Number(params.get('id')));
      else if (path === '/cloud-servers/server' && params.get('nodeId') && params.get('vmid')) page = await unboundVmDetail(params.get('nodeId'), params.get('vmid'));
      else if (path === '/tickets/ticket' && params.get('id')) page = await ticketDetail(Number(params.get('id')));
      else if (path === '/notices/notice' && params.get('id')) page = await noticeDetail(Number(params.get('id')));
      else if (path === '/api-docs') { location.href = '/api-docs.md'; return; }
      else page = view('页面不存在',pageHead('页面不存在')+empty('找不到这个页面','',link('/','返回首页','btn primary','home')));
    }
    if (version !== routeVersion) return;
    shell(page.body, page.title, page.mode || (session.user ? 'console' : 'auth'));
    if (page.mount) await page.mount();
    if (preserveScroll && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
    }
  } catch (error) {
    if (version !== routeVersion) return;
    if (error.status === 401 && location.pathname !== '/login') { session = { user: null, csrf: null, branding: session.branding, authOptions: session.authOptions }; return navigate('/login'); }
    shell(pageHead('加载失败') + alertBox(e(error.message),'error') + link('/','返回首页','btn primary','home'), '加载失败', session.user ? 'console' : 'auth');
  }
}
async function navigate(url) {
  if (document.querySelector('#sidebar.open')) setDrawer(false);
  history.pushState({}, '', url);
  await render();
}
let drawerCloseTimer;
function setDrawer(open) {
  const sidebar = document.querySelector('#sidebar');
  const toggle = document.querySelector('button.nav-toggle');
  const backdrop = document.querySelector('.backdrop');
  if (!sidebar || !toggle || !backdrop) return;
  clearTimeout(drawerCloseTimer);
  sidebar.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', String(open));
  backdrop.hidden = false;
  requestAnimationFrame(() => backdrop.classList.toggle('open', open));
  if (open) sidebar.querySelector('.nav-item')?.focus();
  else {
    drawerCloseTimer = setTimeout(() => {
      if (!sidebar.classList.contains('open')) backdrop.hidden = true;
    }, 220);
    toggle.focus();
  }
}
function dialogEvents() {
  const guardAccidentalClose = () => Boolean(dialog.classList?.contains?.('wizard-dialog')) || modalHasFormFields();
  dialog.addEventListener('click', event => {
    const isBackdrop = event.target === dialog;
    if (isBackdrop && guardAccidentalClose()) return;
    if ((event.target.closest('[data-close-dialog]') || isBackdrop) && !dialog.querySelector('[type=submit]:disabled')) dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (dialog.querySelector('[type=submit]:disabled') || guardAccidentalClose()) event.preventDefault();
  });
  dialog.addEventListener('submit', async event => {
    const handler = formHandler;
    event.preventDefault();
    const form = event.target, submit = form.querySelector('[type="submit"]'), errorBox = form.querySelector('.form-error');
    if (!handler || !submit || submit.disabled) return;
    if (errorBox) errorBox.textContent = '';
    const cancelBtn = form.querySelector('[data-close-dialog]:not(.bare)');
    if (cancelBtn) cancelBtn.disabled = true;
    setBtnLoading(submit, true);
    let busyBar = null;
    const slowTimer = typeof setTimeout === 'function' ? setTimeout(() => {
      if (!form.isConnected || !dialog.open || typeof document.createElement !== 'function') return;
      busyBar = document.createElement('div');
      busyBar.className = 'dialog-busy-bar';
      busyBar.setAttribute('role', 'status');
      busyBar.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span><span>正在处理中，可能需要几秒钟，请勿关闭窗口…</span>';
      form.appendChild(busyBar);
    }, 180) : null;
    try {
      await handler(Object.fromEntries(new FormData(form)), form);
      clearModalDraft(activeModalDraftKey);
      activeModalIsDirty = false;
    }
    catch (error) { if (errorBox) errorBox.textContent = error.message; else flash(error.message,true); }
    finally {
      if (slowTimer && typeof clearTimeout === 'function') clearTimeout(slowTimer);
      busyBar?.remove?.();
      if (cancelBtn) cancelBtn.disabled = false;
      setBtnLoading(submit, false);
    }
  });
}
document.addEventListener('click', async event => {
  const anchor = event.target.closest('a[href]');
  if (event.defaultPrevented) return;
  if (anchor && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !anchor.target && anchor.origin === location.origin && !anchor.hasAttribute('download') && !anchor.pathname.endsWith('.md')) {
    if (anchor.hash && anchor.pathname === location.pathname && anchor.search === location.search) return;
    event.preventDefault();
    await navigate(anchor.pathname + anchor.search + anchor.hash);
    return;
  }
  if (event.target.closest('button[data-toggle-nav]')) {
    setDrawer(!document.querySelector('#sidebar')?.classList.contains('open'));
    return;
  }
  const groupToggle = event.target.closest('[data-nav-group-toggle]');
  if (groupToggle) {
    const group = groupToggle.closest('[data-nav-group]');
    const children = group.querySelector('[data-nav-children]');
    const open = !group.classList.contains('open');
    children.style.maxHeight = open ? '0px' : `${children.scrollHeight}px`;
    requestAnimationFrame(() => {
      group.classList.toggle('open', open);
      children.style.maxHeight = open ? `${children.scrollHeight}px` : '0px';
    });
    if (open) children.addEventListener('transitionend', transition => {
      if (transition.propertyName === 'max-height' && group.classList.contains('open')) children.style.maxHeight = 'none';
    }, { once: true });
    groupToggle.setAttribute('aria-expanded', String(open));
    return;
  }
  const genPwdBtn = event.target.closest('[data-fill-gen-pwd]');
  if (genPwdBtn) {
    const fieldName = genPwdBtn.dataset.fillGenPwd || 'password';
    const scope = genPwdBtn.closest('form') || document;
    const inp = scope.querySelector(`input[name="${fieldName}"]`);
    if (inp) {
      inp.value = zGenPassword();
      inp.type = 'text';
      const eyeBtn = inp.parentElement?.querySelector('[data-toggle-password]');
      if (eyeBtn) { eyeBtn.innerHTML = icon('eyeOff'); eyeBtn.setAttribute('aria-pressed', 'true'); }
      await copyTextSafe(inp.value, '已生成随机密码并复制到剪贴板');
    }
    return;
  }
  const themeButton = event.target.closest('button[data-theme-toggle]');
  if (themeButton) {
    switchTheme(themeButton);
    return;
  }
  const langButton = event.target.closest('[data-lang-toggle]');
  if (langButton) {
    // 切换语言后重新渲染，保证动态内容也按新语言显示。
    await setLanguage(language() === 'en' ? 'zh' : 'en');
    void render();
    return;
  }
  const logout = event.target.closest('button[data-logout]');
  if (logout) {
    if (logout.disabled) return;
    logout.disabled = true;
    try {
      await api('/logout', 'POST', {});
    } catch (error) {
      if (error.status !== 401) {
        flash(error.message, true);
        return;
      }
    } finally {
      logout.disabled = false;
    }
    session = { user: null, csrf: null, branding: session.branding, authOptions: session.authOptions };
    await navigate('/login');
    return;
  }
  const pwdToggle = event.target.closest('button[data-toggle-password]');
  if (pwdToggle) {
    const wrap = pwdToggle.closest('.password-input-wrap');
    const pwdInput = wrap?.querySelector('input');
    if (pwdInput) {
      const reveal = pwdInput.type === 'password';
      pwdInput.type = reveal ? 'text' : 'password';
      pwdToggle.innerHTML = icon(reveal ? 'eyeOff' : 'eye');
      pwdToggle.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
      pwdToggle.setAttribute('aria-pressed', String(reveal));
    }
    return;
  }
  const el = event.target.closest('button'); if (!el) return;
  try {
    if (el.matches('[data-new-group]')) modal('创建安全组',field('名称',input('name',{required:true}))+field('描述',input('description')), '创建',async v=>{await api('/security/groups','POST',v);dialog.close();await render();});
    if (el.matches('[data-start-transfer]')) modal(
      '转移实例',
      `<div class="z-modal-field"><span class="z-modal-label">待转移实例</span><div class="transfer-target-pill">#${e(el.dataset.startTransfer)} · ${e(el.dataset.transferName || '')}</div></div>`
      + `<div class="z-modal-field"><span class="z-modal-label">接收方转移码</span>${input('code',{required:true,minlength:24,maxlength:24,placeholder:'请输入接收方的 24 位转移码',autocomplete:'off'})}</div>`,
      '发起转移',
      async v=>{await api('/transfers','POST',{instanceId:Number(el.dataset.startTransfer),code:String(v.code || '').trim()});dialog.close();flash('转移申请已发起，等待对方确认接收');await navigate('/transfer?tab=history');},
      { draft: false }
    );
    if (el.matches('[data-decision]')) localAction('处理转移','确认提交当前转移操作。',async()=>{await api(`/transfers/${el.dataset.transferId}/decision`,'POST',{action:el.dataset.decision});dialog.close();await render();});
    if (el.matches('[data-realname-approve]')) localAction('通过实名认证','确认该用户提交的实名资料真实有效？',async()=>{await api(`/admin/realnames/${el.dataset.realnameApprove}`,'PATCH',{action:'approve'});dialog.close();flash('实名认证已通过');await render();});
    if (el.matches('[data-realname-reject]')) modal('拒绝实名认证',field('拒绝原因',area('reason','说明需要重新提交的原因')),'确认拒绝',async values=>{await api(`/admin/realnames/${el.dataset.realnameReject}`,'PATCH',{action:'reject',reason:values.reason});dialog.close();flash('实名认证已拒绝');await render();});
    if (el.matches('[data-notifications]')) await notifications();
    if (el.matches('[data-admin-ticket]')) {
      const [ticket, users] = await Promise.all([api('/admin/tickets/' + el.dataset.adminTicket), api('/admin/users')]);
      const admins = users.filter(user => ['admin', 'super_admin'].includes(user.role)).map(user => [String(user.id), `${user.name} #${user.id}`]);
      const thread = `<div class="thread">${ticket.messages.map(message=>`<article><strong>${message.author==='admin'?'平台运营':'客户'}${message.internal ? ' · 内部备注' : ''}</strong><small>${date(message.createdAt)}</small><p data-i18n-skip>${e(message.content)}</p></article>`).join('')}</div>`;
      const controls = info([['优先级', e(ticketPriorityLabel(ticket.priority))],['SLA 截止', date(ticket.slaDueAt)],['指派', ticket.assignedTo ? `#${ticket.assignedTo}` : '未指派']]) + field('优先级', select('priority', [['low','低'],['normal','普通'],['high','高'],['urgent','紧急']], ticket.priority || 'normal')) + field('指派给', select('assignedTo', [['','未指派'], ...admins], ticket.assignedTo ? String(ticket.assignedTo) : '')) + (ticket.status==='open' ? field('回复 / 内部备注', area('content','输入回复内容')) + `<label class="check switch-check"><input type="checkbox" name="internal"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>仅管理员可见的内部备注</span></label>` : '');
      modal(ticket.title, thread + controls, '保存', async values => {
        const patch = { priority: values.priority, assignedTo: values.assignedTo ? Number(values.assignedTo) : null };
        await api(`/admin/tickets/${ticket.id}`, 'PATCH', patch);
        if (ticket.status === 'open' && values.content?.trim()) await api(`/admin/tickets/${ticket.id}/replies`, 'POST', { content: values.content, internal: values.internal === 'on' });
        dialog.close(); flash('工单已更新'); await render();
      });
    }
    if (el.matches('[data-recharge-refresh],[data-pve-refresh]')) await render();
    if (el.matches('[data-recharge-checkout]') && !el.disabled) {
      el.disabled = true;
      try { await openEpay(await api(`/wallet/recharges/${el.dataset.rechargeCheckout}/checkout`, 'POST', {})); }
      finally { el.disabled = false; }
    }
    if (el.matches('[data-pve-provision]')) {
      const orders = await api('/admin/orders');
      const order = orders.find(row => row.id === Number(el.dataset.pveProvision));
      if (!order) throw new Error('订单已不存在，请刷新列表。');
      modal('节点开通 · 订单 #' + order.id, info([['商品', e(order.product.name)], ['数量', order.quantity], ['规格', order.product.cpu + ' vCPU / ' + order.product.memory + ' GB / ' + order.product.disk + ' GB']]) + alertBox('只排队尚未交付的虚拟机。请确认原节点的模板和网络配置可用。'), '确认开通', async () => {
        const result = await api('/admin/orders/' + order.id + '/pve-provision', 'POST', {});
        dialog.close();
        flash(result.order?.status === 'fulfilled' ? '订单已经开通' : `节点开通已排队（${result.jobs.length} 个任务）`);
        await render();
      });
    }
    if (el.matches('[data-binding-node]')) await runAction(el, () => bindingModal(el.dataset.bindingNode), '加载中...');
    if (el.matches('[data-control-node]')) await runAction(el, () => nodeControlModal(el.dataset.controlNode), '加载中...');
    if (el.matches('[data-components-node]')) await runAction(el, () => nodeComponentsModal(el.dataset.componentsNode), '加载中...');
    if (el.matches('[data-claim-node]')) await pveClaimModal(el.dataset.claimNode, el.dataset.claimVmid, el.dataset.claimName);
    if (el.matches('[data-unclaim-infra]')) localAction('解除基础设施认领', `确定解除基础设施「${el.dataset.infraName || ''}」的认领吗？解除后将移除其销毁保护标记。`, async () => {
      await api(`/admin/infra-vms/${el.dataset.unclaimInfra}`, 'DELETE');
      dialog.close();
      flash('已解除基础设施认领');
      await render();
    });
    if (el.matches('[data-vm-detail]')) { const [nodeId, vmid] = el.dataset.vmDetail.split(':'); const instId = el.dataset.vmInstance; await navigate(instId ? `/cloud-servers/server?id=${encodeURIComponent(instId)}&from=vms` : `/cloud-servers/server?nodeId=${encodeURIComponent(nodeId)}&vmid=${encodeURIComponent(vmid)}&from=vms`); }
    if (el.matches('[data-vm-delete]')) {
      const [nodeId, vmid] = el.dataset.vmDelete.split(':');
      vmDeletionModal({ nodeId, vmid, name: el.dataset.vmName, instanceId: el.dataset.vmInst, template: el.hasAttribute('data-vm-template') });
      return;
    }
    if (el.matches('[data-vm-power]')) {
      const [nodeId, vmid, action] = el.dataset.vmPower.split(':');
      const runPower = async () => { await api(`/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}/power`, 'POST', { action }); flash(`已对 VM #${vmid} 发送 ${action} 指令`); await render(); };
      if (action === 'start') await runPower();
      else localAction(action === 'stop' ? '确认关机' : '确认重启', action === 'stop' ? `确认强制关闭虚拟机 #${vmid} 吗？未保存数据可能丢失。` : `确认立即重启虚拟机 #${vmid} 吗？`, async () => { dialog.close(); await runPower(); });
    }
    if (el.matches('[data-new-node], [data-edit-node]')) {
      const data = await api('/admin/compute-nodes');
      const node = (data.nodes || []).find(item => item.id === el.dataset.editNode);
      if (node || !el.dataset.editNode) nodeModal(node, data.vmPreferencePreset);
    }
    if (el.matches('[data-discover-node]')) {
      const result = await api(`/admin/compute-nodes/${el.dataset.discoverNode}/discover`, 'POST', {});
      modal('节点探测结果', info([['PVE 节点', e(result.node)],['网卡', e((result.networks || []).map(row => row.iface + (row.bridge ? ` → ${row.bridge}` : '')).join('、') || '—')],['存储', e((result.storage || []).map(row => `${row.storage} ${Math.floor(row.avail / 1024 ** 3)}GB 可用`).join('、') || '—')]]) + alertBox('探测结果用于核对节点真实网桥和存储；修改网卡绑定后请重新检查。'), '关闭', async () => dialog.close(), { draft: false });
    }
    if (el.matches('[data-test-all]')) {
      const nodeId = el.dataset.testAll;
      const runSuite = async () => {
        modal(`节点综合测试 · ${nodeId}`, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在并发检测 PVE API、节点 SSH 与备份存储…</span></div>', '重新测试', async () => {}, { draft: false });
        dialog.classList.add('wizard-dialog');
        const [pveRes, sshRes, storeRes] = await Promise.all([
          api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/test`, 'POST', {}).catch(err => ({ ok: false, message: err.message })),
          api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/ssh/test`, 'POST', {}).catch(err => ({ ok: false, message: err.message })),
          api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/backup-storage/test`, 'POST', {}).catch(err => ({ ok: false, message: err.message })),
        ]);
        if (!dialog?.open) return;
        const pveBadge = pveRes.ok ? statusBadge('active', '连接正常') : statusBadge('pending', '连接失败');
        const pveDesc = pveRes.ok
          ? `节点 ${e(pveRes.nodeName || nodeId)} 在线${pveRes.nodeCount ? `（集群共 ${pveRes.nodeCount} 节点）` : ''}`
          : e(pveRes.message || 'PVE API 无法连接');
        const sshDisabled = !sshRes.ok && /未启用/.test(String(sshRes.message || ''));
        const sshBadge = sshRes.ok ? statusBadge('active', '连接正常') : sshDisabled ? statusBadge('info', '未启用') : statusBadge('pending', '连接失败');
        const sshDesc = sshRes.ok
          ? `${e(sshRes.platform || 'Linux')} · Python ${sshRes.python ? '可用' : '缺失'} · pvesm ${sshRes.pvesm ? '可用' : '缺失'}`
          : e(sshRes.message || 'SSH 无法连接');
        const storeBadge = storeRes.ok ? statusBadge('active', '存储可用') : statusBadge('pending', '检测失败');
        const storeDesc = storeRes.ok
          ? `${e(storeRes.message || '可用')}${storeRes.protocol ? ` (${e(storeRes.protocol)})` : ''}`
          : e(storeRes.message || '备份存储不可用');
        const allOk = Boolean(pveRes.ok && (sshRes.ok || sshDisabled) && storeRes.ok);
        modal(`节点综合测试 · ${nodeId}`,
          alertBox(allOk ? '当前节点各项基础链路检测通过。' : '部分检测项未通过，请根据下方提示检查对应配置。', allOk ? 'info' : 'warning')
          + zPanel([
            ['PVE API (:8006)', `<div class="node-ver-row">${pveBadge}<span>${pveDesc}</span></div>`],
            ['节点 SSH 直传', `<div class="node-ver-row">${sshBadge}<span>${sshDesc}</span></div>`],
            ['备份存储链路', `<div class="node-ver-row">${storeBadge}<span>${storeDesc}</span></div>`],
          ]),
          '重新测试', async () => { await runSuite(); }, { draft: false }
        );
        dialog.classList.add('wizard-dialog');
        const closeBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
        if (closeBtn) closeBtn.textContent = '关闭';
      };
      await runAction(el, runSuite, '测试中...');
    }
    if (el.matches('[data-sync-storage]')) localAction('同步备份存储', '将注册本节点专用的备份存储，或更新同一存储的凭据与备份权限。', async () => {
      const result = await api('/admin/compute-nodes/' + el.dataset.syncStorage + '/backup-storage/sync', 'POST', {});
      dialog.close(); flash(result.updated ? '节点备份存储已更新' : '节点备份存储已注册');
    });
    if (el.matches('[data-delete-node]')) localAction('删除计算节点', '仅未关联实例的节点可以删除。', async () => {
      await api('/admin/compute-nodes/' + el.dataset.deleteNode, 'DELETE');
      dialog.close(); flash('计算节点已删除'); await render();
    });
    if (el.matches('[data-admin-backup-retry]')) {
      const result = await api(`/admin/backups/${el.dataset.adminBackupRetry}/retry`, 'POST', {});
      flash(`备份已重新排队（任务 #${result.job?.id || '—'}）`); await render();
    }
    if (el.matches('[data-admin-backup-delete]')) localAction('删除备份', '将同步清理本地暂存和云端文件。', async () => {
      const result = await api(`/admin/backups/${el.dataset.adminBackupDelete}`, 'DELETE');
      dialog.close(); flash(result.job ? `删除任务已排队（任务 #${result.job.id}）` : '备份已删除'); await render();
    });
    if (el.matches('[data-job-lifecycle]')) { await api('/admin/jobs/enqueue-lifecycle', 'POST', {}); flash('生命周期任务已入队'); await render(); }
    if (el.matches('[data-job-traffic]')) { await api('/admin/jobs/enqueue-traffic', 'POST', {}); flash('流量采集任务已入队'); await render(); }
    if (el.matches('[data-retry-template], [data-clean-template], [data-cancel-template]')) {
      const id = el.dataset.retryTemplate || el.dataset.cleanTemplate || el.dataset.cancelTemplate;
      const operation = el.dataset.retryTemplate ? 'retry' : el.dataset.cleanTemplate ? 'template-cleanup' : 'cancel';
      const cleanup = operation === 'template-cleanup';
      if (cleanup && !confirm('清理此版本的暂存分卷与归档？重试时需要重新下载。')) return;
      if (operation === 'cancel' && !confirm('取消模板任务？已下载的分卷将保留。')) return;
      el.disabled = true;
      try {
        const result = await api('/admin/jobs/' + id + '/' + operation, 'POST', {});
        flash(cleanup ? `已清理 ${result.deleted} 个暂存文件` : operation === 'retry' ? '任务已重新入队' : result.status === 'cancelled' ? '任务已取消' : '已请求取消');
        if (!dialog?.open) await render();
      } finally { if (el.isConnected) el.disabled = false; }
    }
    if (el.matches('[data-retry-job]')) { await api('/admin/jobs/' + el.dataset.retryJob + '/retry', 'POST', {}); flash('任务已重新入队'); await render(); }
    if (el.matches('[data-cancel-admin-job]')) localAction('取消排队任务', `确定取消尚未执行的任务 #${el.dataset.cancelAdminJob} 吗？`, async () => { await api('/admin/jobs/' + el.dataset.cancelAdminJob + '/cancel', 'POST', {}); dialog.close(); flash('任务已取消'); await render(); });
    if (el.matches('[data-export-products-json]')) {
      const products = (await api('/admin/products')).filter(row => !legacyUpstreamProduct(row));
      const jsonStr = JSON.stringify({ products }, null, 2);
      const url = URL.createObjectURL(new Blob([jsonStr], { type: 'application/json;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'products-export.json';
      a.click();
      URL.revokeObjectURL(url);
      flash(`已导出 ${products.length} 个商品 JSON`);
    }
    if (el.matches('[data-reconcile-hardware]')) {
      const orderId = el.dataset.reconcileHardware;
      localAction('核对节点配置', '读取节点配置。目标配置匹配时确认原订单并结算费用。', async () => {
        await api('/admin/orders/' + orderId + '/reconcile-hardware', 'POST', { confirmed: true });
        dialog.close(); flash('节点配置已核对，订单已结算'); await render();
      });
    }
    if (el.matches('[data-deployment-failure]')) localAction('登记部署失败','订单会保留为待处理，不会自动退款或释放库存。可继续交付或按现有退款流程处理；客户和运营会在通知启用时收到邮件。',async()=>{await api(`/admin/orders/${el.dataset.deploymentFailure}/deployment-failure`,'POST',{});dialog.close();flash('已登记部署失败');await render();});
    if (el.matches('[data-email-refresh]')) await render();
    if (el.matches('[data-login-email-toggle]')) {
      const enabled = el.dataset.loginEmailToggle === 'true';
      modal(enabled ? '开启登录邮箱验证' : '关闭登录邮箱验证', alertBox(enabled ? '密码通过后，所有账户都必须输入发送到绑定邮箱的一次性验证码。' : '关闭后，密码通过即可直接建立登录会话。') + emailPasswordField(), enabled ? '开启验证' : '关闭验证', async values => {
        const settings = await api('/admin/login-email-verification', 'PATCH', { enabled, currentPassword: values.currentPassword });
        if (el.isConnected) {
          const on = settings.enabled;
          el.outerHTML = pillToggle(on, on ? '已开启' : '已关闭', `data-login-email-toggle="${!on}" aria-label="切换登录邮箱验证开关"`);
        }
        dialog.close(); flash(enabled ? '登录邮箱验证已开启' : '登录邮箱验证已关闭');
      });
    }
    if (el.matches('[data-smtp-test]')) {
      const { testRecipients } = await api('/admin/smtp/status');
      if (!el.isConnected) return;
      if (!testRecipients.length) throw new Error('没有可授权的测试收件人');
      modal('发送 SMTP 测试邮件', field('收件人', select('to', testRecipients.map(address => [address,address]), testRecipients[0])) + alertBox('测试邮件会进入真实 SMTP 投递队列。'), '发送测试', async ({to}) => {
        await api('/admin/smtp/test','POST',{to}); dialog.close(); flash('测试邮件已进入队列，可在邮件投递日志查看');
      });
    }
    if (el.matches('[data-retry-email]')) {
      const uncertain = el.dataset.emailState === 'uncertain';
      localAction(uncertain ? '确认重试邮件' : '重试邮件', uncertain ? '上次发送结果未知。请先确认 SMTP 服务商没有接收该邮件，再手动重试，避免重复投递。' : '将此邮件重新加入发送队列。收件人邮箱和通知授权状态会重新检查。', async () => {
        await api(`/admin/email-logs/${el.dataset.retryEmail}/retry`, 'POST', uncertain ? {confirmUncertain:true} : {});
        dialog.close(); flash('邮件已重新排队'); await render();
      });
    }
    if (el.matches('[data-fulfill],[data-refund]')) { const action=el.dataset.fulfill?'fulfill':'refund'; localAction(action==='fulfill'?'确认交付':'确认退款',action==='fulfill'?'仅登记已人工交付的服务，不在计算节点创建虚拟机。':'退款会增加用户钱包余额并恢复库存。',async()=>{await api(`/admin/orders/${el.dataset[action]}/decision`,'POST',{action});dialog.close();flash(action==='fulfill'?'已登记交付':'已退款至用户钱包');await render();}); }
    if (el.matches('[data-manual-ddos-refund]')) {
      const orders = await api('/admin/orders');
      const order = orders.find(row => row.id === Number(el.dataset.manualDdosRefund));
      if (!order?.canRefundLegacyDdos) { flash('订单状态已变化，请刷新后重试', true); return; }
      const maximum = Number(order.legacyDdosRefundMax || 0);
      const fields = alertBox('仅退回历史防护费用，不会停止或删除实例。请核对成交快照和金额；提交后将记录到原订单及钱包流水。')
        + field('退款金额（元）', input('amountYuan', { type: 'number', min: 0.01, max: (maximum / 100).toFixed(2), step: 0.01, required: true, value: (maximum / 100).toFixed(2) }))
        + field('退款备注', input('note', { required: true, maxlength: 200, value: `历史防护费用人工退款（订单 #${order.id}）` }));
      const refundRequestIds = new Map();
      modal(`历史防护费用 · 订单 #${order.id}`, fields, '确认退款到余额', async values => {
        const amount = Math.round(Number(values.amountYuan) * 100);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > maximum) throw new Error('金额超过当前可退款上限，请刷新订单');
        const payloadKey = JSON.stringify([amount, values.note]);
        if (!refundRequestIds.has(payloadKey)) refundRequestIds.set(payloadKey, requestId());
        const result = await api(`/admin/orders/${order.id}/manual-ddos-refund`, 'POST', { amount, note: values.note, requestId: refundRequestIds.get(payloadKey) });
        dialog.close();
        flash(`已退回 ${formatMoney(result.transaction.amount)}，关联订单 #${order.id}`);
        await render();
      }, { draft: false });
      return;
    }
    if (el.matches('[data-new-user]')) userAdminModal();
    if (el.matches('[data-disk-io-instance]')) {
      await runAction(el, () => adminDiskIoModal(el.dataset.diskIoInstance, el), '读取磁盘…');
      return;
    }
    if (el.matches('[data-user-vm-edit]')) {
      await runAction(el, async () => {
        const path = el.dataset.userVmEdit;
        const instance = await api(path);
        if (el.isConnected) adminInstanceEditModal(instance, path, { userScoped: true });
      });
      return;
    }
    if (el.matches('[data-user-vm-transfer]')) {
      await runAction(el, () => adminUserVmTransferModal(el.dataset.userVmTransfer, el));
      return;
    }
    if (el.matches('[data-user-detail]')) {
      await userDetailModal(Number(el.dataset.userDetail));
      return;
    }
    if (el.matches('[data-adjust-balance]')) {
      const users = await api('/admin/users');
      const target = users.find(u => u.id === Number(el.dataset.adjustBalance));
      if (target) adjustBalanceModal(target);
      return;
    }
    if (el.matches('[data-edit-user]')) {
      const users = await api('/admin/users');
      const target = users.find(u => u.id === Number(el.dataset.editUser));
      if (target) userAdminModal(target);
    }
    if (el.matches('[data-credit]')) modal('人工充值',field('金额（元）',input('amount',{type:'number',min:0.01,step:0.01,required:true}))+field('备注',input('note',{required:true}))+field('请求编号',input('requestId',{value:requestId(),required:true,minlength:12})), '入账',async v=>{await api(`/admin/users/${el.dataset.credit}/credit`,'POST',{...v,amount:Math.round(Number(v.amount) * 100)});dialog.close();flash('已入账');await render();});
    if (el.matches('[data-withdrawal-action]')) {
      const { withdrawalId,withdrawalAction:action } = el.dataset;
      localAction(action === 'reject' ? '拒绝提现' : '登记已付款',action === 'reject' ? '拒绝后将释放本地预留金额。' : '确认已经通过平台外部流程完成付款。',async()=>{await api(`/admin/withdrawals/${withdrawalId}/decision`,'POST',{action});dialog.close();await render();});
    }
    if (el.matches('[data-ip-change]')) {
      const { ipChange, ipAction } = el.dataset;
      const complete = async values => {
        await api(`/admin/ip-changes/${ipChange}/decision`, 'POST', { action: ipAction, ...values });
        dialog.close(); flash('申请已处理'); await render();
      };
      if (ipAction === 'approve') {
        await runAction(el, async () => {
          const { addresses } = await api(`/admin/ip-changes/${ipChange}/addresses`);
          if (!el.isConnected) return;
          const poolLabels = { public: '公网 IPv4', nat: 'NAT 私网 IPv4', ipv6: 'IPv6' };
          const addressField = addresses.length
            ? select('ipEntryId', addresses.map(({ id, ip, poolType }) => [id, `${ip} · ${poolLabels[poolType]}`]), '', '从节点 IP 库选择')
            : input('ip', { required: true, maxlength: 45, placeholder: '节点 IP 库无可用地址，可手动填写' });
          modal('登记 IP 更换', alertBox('请先完成实际网络变更，再登记新地址。') +
            field('新 IPv4 或 IPv6 地址', addressField), '保存', complete, { draft: false });
          const picker = dialog.querySelector('select[name="ipEntryId"]');
          if (picker) picker.required = true;
        }, '加载地址…');
      } else {
        localAction('拒绝 IP 更换', '客户可在更换记录中看到处理结果。', () => complete({}));
      }
    }
    if (el.matches('[data-register-ip]')) {
      const instance = (await api('/admin/instances')).find(row => row.id === Number(el.dataset.registerIp));
      if (!el.isConnected) return;
      if (!instance) throw new Error('该实例已不存在');
      adminInstanceEditModal(instance, `/admin/instances/${instance.id}`);
    }
    if (el.matches('[data-new-operation]')) {
      const users = await api('/admin/users');
      if (!el.isConnected) return;
      modal('发布运维通知', field('标题',input('title',{required:true})) + field('通知范围',select('userId', [['all','全部用户'], ...users.map(row => [row.id,`${row.name} #${row.id}`])], 'all')) + field('内容',area('content','通知正文')), '发布', async values => {
        await api('/admin/operations-notices', 'POST', { ...values, userId:values.userId === 'all' ? null : Number(values.userId) });
        dialog.close(); flash('运维通知已发布'); await render();
      });
    }
    if (el.matches('[data-view-operation]')) {
      const notice = (await api('/admin/operations-notices')).find(row => row.id === Number(el.dataset.viewOperation));
      if (!el.isConnected || !notice) return;
      modal(notice.title, `<div class="thread"><article><small>${notice.userId ? `用户 #${notice.userId}` : '全部用户'} · ${date(notice.createdAt)}</small><p>${e(notice.content)}</p></article></div>`,'关闭',async () => dialog.close());
    }
    if (el.matches('[data-withdraw-operation]')) localAction('撤回运维通知','撤回后客户不再看到该通知，已确认记录保留在后台。', async () => {
      await api(`/admin/operations-notices/${el.dataset.withdrawOperation}/withdraw`, 'POST', {});
      dialog.close(); flash('通知已撤回'); await render();
    });
  } catch (error) { flash(error.status === 404 && error.endpoint ? `${error.message} (${error.endpoint})` : error.message, true); }
});
window.addEventListener('popstate', () => transitionView(render));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !dialog.open && document.querySelector('#sidebar.open')) setDrawer(false);
});
applyTheme(initialTheme()); dialogEvents();
function readInjectedBranding() {
  try {
    const raw = document.querySelector('meta[name="idc-branding"]')?.getAttribute('content');
    return raw ? { ...defaultBranding, ...JSON.parse(raw) } : { ...defaultBranding };
  } catch { return { ...defaultBranding }; }
}
(async () => {
  const branding = readInjectedBranding();
  try { const s = await api('/session'); session = { ...s, branding: s.branding || branding, authOptions: s.authOptions || session.authOptions }; } catch { session = { user: null, csrf: null, branding, authOptions: session.authOptions }; }
  session.branding = session.branding || branding;
  session.authOptions = session.authOptions || readInjectedAuthOptions();
  await render();
})();


























