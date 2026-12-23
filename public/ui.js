// 纯展示层的辅助函数：HTML 转义、金额与日期格式化、图标、表单控件和表格片段。
// 这里不读写全局状态，页面主体仍在 app.js。
import { t } from './i18n.js';

export const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const formatMoney = (value = 0) => `￥${value < 0 ? '-' : ''}${Math.trunc(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`;
export const ddosGradeFromSnapshot = row => row.options?.ddosProtectionLevel ?? row.product?.ddosProtectionLevel ?? (row.ddosPricingMode === 'label-only' ? null : row.options?.ddos);
export const ddosGradeRow = (level, historical = false) => Number.isInteger(level) && level > 0 ? [['DDoS 防护等级', `${level} Gbps${historical ? '（历史收费）' : ''}`]] : [];
export const date = value => value ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Hong_Kong', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(value)) : '—';
export const expiryDate = value => value === '' ? e(t('无限期')) : Number.isFinite(Date.parse(value)) ? date(value) : '—';
export const formatBytes = value => { const size=Number(value||0); if (!size) return '0 B'; const units=['B','KiB','MiB','GiB','TiB']; const index=Math.min(units.length-1,Math.floor(Math.log(size)/Math.log(1024))); return `${(size/1024**index).toFixed(index ? 1 : 0)} ${units[index]}`; };
export const labels = { pending: '待处理', unpaid: '待支付', provisioning: '开通中', cancelled: '已取消', fulfilled: '已开通', refunded: '已退款', active: '已开通', expired: '已逾期', open: '待回复', closed: '已关闭', accepted: '已接收', rejected: '已拒绝', paid: '已登记付款', awaiting_payment: '待支付', credited: '已到账', queued: '排队中', running: '执行中', stopped: '已停止', uploading: '上传中', restoring: '恢复中', deleting: '删除中', deleted: '已删除', completed: '已完成', failed: '失败', creating: '创建中' };
export const statusBadge = (value, custom) => `<span class="badge ${['active','fulfilled','paid','accepted','credited'].includes(value) ? 'success' : ['pending','open','awaiting_payment'].includes(value) ? 'warning' : ''}">${e(custom || labels[value] || value)}</span>`;
export const natEndpoint = (ip, port, end) => `${ip}:${port}${end ? `-${end}` : ''}`;
export function progressBar({ bytes = 0, total = 0, percent = null, stage = '', tone = '', indeterminate = false, note = '', showTransfer = true } = {}) {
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
export function backupProgressHtml(backup, task) {
  const parts = backup.transferState?.completedParts ?? backup.transferState?.completedChunks;
  const note = parts != null ? `已完成分片 ${parts}` : '';
  if (task) return jobProgressHtml(task, { note: ['uploading', 'backup_pausing'].includes(task.progress?.phase) ? note : '' });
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
    pausing: '正在暂停上传',
    paused: '上传已暂停',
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
export const templateJobPhases = {
  manifest: '校验分卷清单', downloading: '下载分卷', verifying: '校验模板',
  merging: '合并分卷', importing: '恢复到 PVE', confirming: '确认模板',
};
export const jobStateLabel = job => {
  const status = job.status ?? job;
  if (status === 'pending' && job.error && job.payload?.componentId === 'idc-web-gateway') return t('等待重试');
  return ({ pending: '排队中', running: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消' })[status] || status;
};
export function jobErrorText(job) {
  const error = String(job.error || '');
  if (job.payload?.componentId !== 'idc-web-gateway') return error;
  if (error.includes('found no device mapping information')) return t('网关模板缺少系统盘映射，请重试原部署任务');
  if (error.includes('Traceback (most recent call last)')) return t('网关部署失败，请查看 PVE 节点任务日志');
  return error;
}
export function multipartJobActions(job) {
  if (job.payload?.archiveKind !== 'multipart') return '';
  if (job.cancelRequested && ['pending', 'running'].includes(job.status)) return '<span class="muted">正在取消</span>';
  if (['failed', 'cancelled'].includes(job.status)) return (job.payload.manual ? btn('重试', 'text-btn', `data-retry-template="${job.id}"`) : '')
    + btn('清理暂存', 'text-btn', `data-clean-template="${job.id}"`);
  if (job.status === 'pending' || (job.status === 'running' && !['importing', 'confirming', 'completed'].includes(job.progress?.phase))) {
    return btn('取消', 'text-btn danger', `data-cancel-template="${job.id}"`);
  }
  return '';
}
export function jobProgressHtml(job, { note = '' } = {}) {
  const p = job.progress;
  if (job.payload?.componentId === 'idc-web-gateway') {
    const operation = job.type === 'node_gateway_upgrade' ? '升级反向代理网关' : '部署反向代理网关';
    const stage = job.status === 'running' ? operation : jobStateLabel(job);
    return progressBar({ stage, percent: p?.percent, showTransfer: false, indeterminate: !p && job.status !== 'failed',
      tone: job.status === 'completed' ? 'done' : job.status === 'failed' ? 'failed' : '' });
  }
  if (!p && !['pending', 'running'].includes(job.status)) return '';
  if (job.status === 'completed') {
    const size = Number(p?.total || p?.bytes || job.result?.sizeBytes || 0);
    return size ? progressBar({ bytes: size, total: size, percent: 100, stage: '已完成', tone: 'done' }) : '';
  }
  const backup = job.type?.startsWith('backup_');
  const phaseMap = {
    backup_preparing: job.type === 'backup_restore' ? '准备恢复' : '准备执行备份',
    backup_generating: '备份卷生成中',
    backup_cleanup: '清理本地暂存',
    backup_deleting: '清理备份中',
    backup_pausing: '正在暂停上传',
    downloading: backup ? '从云端下载归档' : '正在下载',
    uploading: '正在上传云端',
    restoring: '正在恢复虚拟机',
    downloaded: '下载完成',
    importing: '正在导入为 PVE 模板',
    completed: '已完成',
  };
  const phase = p?.phase || (backup || job.type?.startsWith('snapshot_') ? '' : 'downloading');
  const failureMap = { downloading: '下载失败', uploading: '上传失败', restoring: '恢复失败', importing: '导入失败' };
  const multipart = job.payload?.archiveKind === 'multipart';
  const part = p?.part ? `（${p.part}/${p.parts}）` : '';
  const stage = job.status === 'cancelled' ? '已取消' : job.cancelRequested ? '正在取消'
    : job.status === 'failed' ? (multipart ? `${templateJobPhases[phase] || '模板任务'}失败` : failureMap[phase] || '任务失败')
    : job.status === 'pending' ? '排队等待执行'
    : multipart ? `${templateJobPhases[phase] || '执行中'}${part}` : phaseMap[phase] || '执行中';
  const bytes = Number(p?.bytes || 0);
  const total = Number(p?.total || job.payload?.sizeBytes || 0);
  const showTransfer = !backup || (job.status !== 'pending' && ['downloading', 'downloaded', 'uploading', 'backup_pausing'].includes(phase));
  const indeterminate = ['pending', 'running'].includes(job.status) && (job.status === 'pending' || !showTransfer || phase === 'importing' || (multipart && phase !== 'downloading') || total === 0);
  return progressBar({
    bytes: showTransfer ? bytes : 0,
    total: showTransfer ? total : 0,
    percent: showTransfer ? p?.percent ?? null : null,
    stage,
    tone: job.status === 'failed' ? 'failed' : '',
    indeterminate,
    note,
    showTransfer,
  });
}
export const categories = ['售前咨询', '技术支持', '订单财务', '服务投诉'];
export const iconPaths = {
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  network: '<rect x="9" y="2.5" width="6" height="6" rx="1"/><rect x="2" y="15" width="7" height="6" rx="1"/><rect x="15" y="15" width="7" height="6" rx="1"/><path d="M12 9v3M5.5 15v-3h13v3"/>',
  database: '<ellipse cx="12" cy="5" rx="8.5" ry="3"/><path d="M3.5 5v14c0 4 17 4 17 0V5M3.5 12c0 4 17 4 17 0"/>',
  tag: '<path d="M3 4v7l10 10 8-8L11 3H4Z"/><circle cx="8" cy="8" r="1"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m3 6 9 7 9-7"/>',
  home: '<path d="m3 10 9-7 9 7M5 9v11h5v-6h4v6h5V9"/>', menu: '<path d="M4 6h16M4 12h16M4 18h16"/>', tickets: '<path d="M4 13v-1a8 8 0 0 1 16 0v1M4 12h3v6H4zM17 12h3v6h-3z"/>', cart: '<path d="M3 4h2l3 11h10l3-8H6m3 12h.01m8 0h.01"/>', server: '<rect x="3" y="4" width="18" height="7" rx="1"/><rect x="3" y="13" width="18" height="7" rx="1"/><path d="M7 7.5h.01m0 9h.01m4-9h6m-6 9h6"/>', shield: '<path d="m12 3 8 3v5c0 5-3 8-8 10-5-2-8-5-8-10V6z"/>', transfer: '<path d="M3 8h16l-4-4M21 16H5l4 4"/>', user: '<circle cx="12" cy="7" r="3"/><path d="M4 21v-2a8 6 0 0 1 16 0v2"/>', wallet: '<path d="M20 8H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h15V8zM3 10V6l14-3v5m3 4h-4v4h4"/>', order: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2m-6 6h6m-6 5h6"/>', file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>', pulse: '<path d="M3 13h4l3-8 4 14 3-6h4"/>', book: '<path d="M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h8"/>', notice: '<path d="M4 9h5l10-5v16l-10-5H4zM7 15l2 5"/>', bell: '<path d="M5 17h14l-2-4V9a5 5 0 0 0-10 0v4zm5 3h4"/>', moon: '<path d="M20 15a9 9 0 0 1-11-11A9 9 0 1 0 20 15Z"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>', next: '<path d="m9 5 7 7-7 7"/>', cloud: '<path d="M6 18h11a4 4 0 0 0 0-8 6 6 0 0 0-11-2 5 5 0 0 0 0 10Z"/>', firstPage: '<path d="M18 6l-6 6 6 6M6 6v12"/>', back: '<path d="M19 12H5m6-6-6 6 6 6"/>', prevPage: '<path d="m15 6-6 6 6 6"/>', nextPage: '<path d="m9 6 6 6-6 6"/>', lastPage: '<path d="m6 6 6 6-6 6M18 6v12"/>', plus: '<path d="M12 5v14M5 12h14"/>', search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>', clear: '<path d="m4 15 9-10 7 6-7 9H8zM8 11l7 6m-2 3h8"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>', key: '<circle cx="8" cy="9" r="4"/><path d="m11 12 9 9m-4-4 3-3"/>', copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 10v6m0-9h.01"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  desktop: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 4v7m4-7v7"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  hammer: '<path d="m15 12-8.5 8.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L12 9"/><path d="M17.64 15 22 10.64"/><path d="m20.91 11.7-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>'
};
export const icon = (name, cls = '') => `<svg class="icon ${cls}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] || ''}</svg>`;
export const link = (url, title, type = '', i = '') => `<a class="${type ? `btn ${type}` : ''}" href="${e(url)}">${i ? icon(i) : ''}${e(title)}</a>`;
export const feedLink = (url, title, detail) => `<a href="${e(url)}"><span>${e(title)}</span><small>${detail}</small></a>`;
export const btn = (title, type = '', attrs = '', i = '') => `<button class="btn ${type}" type="button" ${attrs}>${i ? icon(i) : ''}${e(title)}</button>`;
export const pillToggle = (checked, label, attrs = '') => `<button type="button" role="switch" aria-checked="${checked ? 'true' : 'false'}" class="pill-switch${checked ? ' is-on' : ''}" ${attrs}><span class="pill-switch-track"><span class="pill-switch-thumb"></span></span><span class="pill-switch-label">${e(label)}</span></button>`;
export const field = (label, input) => `<label class="field"><span>${e(label)}</span>${input}</label>`;
export const fieldGroup = (label, content) => `<fieldset class="config-field"><legend>${e(label)}</legend>${content}</fieldset>`;
export const overrideSelect = (name, value, inherited) => select(name, [['', inherited], ['true', '启用'], ['false', '关闭']], value == null ? '' : String(value));
export const optionalBoolean = (value) => value == null || value === '' ? null : value === 'true';
export const input = (name, options = {}) => {
  const description = options['aria-describedby'] ? ` aria-describedby="${e(options['aria-describedby'])}"` : '';
  const html = `<input ${options.id ? `id="${e(options.id)}" ` : ''}name="${e(name)}" type="${options.type || 'text'}" value="${e(options.value)}" placeholder="${e(options.placeholder)}" ${options.title ? `title="${e(options.title)}"` : ''} ${options.required ? 'required' : ''} ${options.min != null ? `min="${options.min}"` : ''} ${options.max != null ? `max="${options.max}"` : ''} ${options.minlength ? `minlength="${options.minlength}"` : ''} ${options.maxlength ? `maxlength="${options.maxlength}"` : ''} ${options.pattern ? `pattern="${e(options.pattern)}"` : ''} ${options.inputmode ? `inputmode="${e(options.inputmode)}"` : ''} ${options.autocomplete ? `autocomplete="${e(options.autocomplete)}"` : ''} ${options.type === 'number' ? `step="${options.step || 1}"` : ''}${description}>`;
  return options.type === 'password'
    ? `<div class="password-input-wrap">${html}<button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div>`
    : html;
};
export const select = (name, options, value, placeholder = '', { id, ariaLabel, selectedContent = false } = {}) => {
  const labelAttr = id ? `id="${e(id)}"` : `aria-label="${e(ariaLabel || placeholder || name)}"`;
  const preview = selectedContent && globalThis.CSS?.supports?.('appearance', 'base-select')
    ? '<button type="button"><selectedcontent></selectedcontent></button>' : '';
  const emptyOption = placeholder ? `<option value="">${e(placeholder)}</option>` : '';
  const choices = options.map(option => {
    const [val, label] = Array.isArray(option) ? option : [option, option];
    return `<option value="${e(val)}" ${String(val) === String(value) ? 'selected' : ''}>${e(label)}</option>`;
  }).join('');
  return `<select name="${e(name)}" ${labelAttr}>${preview}${emptyOption}${choices}</select>`;
};
export const area = (name, placeholder, value = '', required = true) => `<textarea name="${e(name)}" placeholder="${e(placeholder)}" ${required ? 'required' : ''} rows="6">${e(value)}</textarea>`;
export const tile = (title, content, classes = '', more = '') => `<section class="tile ${classes}"><div class="tile-head"><strong>${e(title)}</strong>${more ? `<a href="${e(more)}" aria-label="查看${e(title)}">${icon('next')}</a>` : ''}</div>${content}</section>`;
export const pageHead = (title, action = '') => `<div class="page-head"><h1>${e(title)}</h1>${action ? `<div class="page-head-actions">${action}</div>` : ''}</div>`;
// 自动续费文案：开关开启即授权到期前从钱包扣款；站点全局关闭（AUTO_RENEW_ENABLED=0）时只记录偏好。
// 策略来自 /branding 的 autoRenew 字段，缺失时按默认值（启用、到期前 3 天）展示。
export const alertBox = (message, type = '') => `<div class="alert ${type}" role="note">${icon('info')}<div class="notice-content">${message}</div></div>`;
export const zNoticeCard = (title, items, tone = 'info', extraHtml = '') => `<div class="z-modal-notice is-${tone}" role="note">${icon('info')}<div class="notice-content"><div class="z-modal-notice-title">${e(title)}</div>${items.length ? `<ol class="z-modal-notice-list">${items.map(t => `<li>${e(t)}</li>`).join('')}</ol>` : ''}${extraHtml}</div></div>`;
export const ipv6RemovalNotice = () => zNoticeCard('删除 IPv6 地址的重启提醒', [
  '运行中的服务器会自动关机，移除所选地址配置后重新开机，期间服务会短暂中断。',
  '只有确认重新开机后，地址才会从地址池释放并结算退款。重启未确认时地址会保留，重试可继续完成操作。',
  '系统只移除所选 IPv6 地址。其他 IPv6、IPv4 与内网通信不受影响。',
  '按所选地址的剩余有效期退回对应费用。无限期实例不产生按剩余期限退款。',
  '移除前的快照和备份不能恢复到此实例。',
], 'warning');
export const zTipIcon = (text) => `<span class="z-help-dot" title="${e(text)}" aria-label="${e(text)}">?</span>`;
export const zGenPassword = () => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower = 'abcdefghijkmnopqrstuvwxyz', digits = '23456789', sym = '!@#$%^&*';
  const all = upper + lower + digits + sym;
  const pick = s => s[Math.floor(Math.random() * s.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(sym)];
  while (chars.length < 16) chars.push(pick(all));
  return chars.sort(() => Math.random() - 0.5).join('');
};
export const zPwdInputGroup = (name = 'password', placeholder = '输入密码') => `<div class="z-pwd-gen-group"><div class="password-input-wrap"><input name="${e(name)}" type="password" placeholder="${e(placeholder)}" minlength="10" maxlength="128" autocomplete="new-password" required><button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div><button type="button" class="btn primary z-pwd-gen-btn" data-fill-gen-pwd="${e(name)}">${icon('copy')}<span>自动生成密码</span></button></div>`;
export const empty = (name = '暂无数据', desc = '', action = '', i = 'file') => `<div class="empty">${icon(i)}<h3>${e(name)}</h3>${desc ? `<p>${e(desc)}</p>` : ''}${action}</div>`;
export const zSettingRow = (label, rightHtml, desc = '') => `<div class="z-setting-row"><div class="z-setting-label"><strong>${e(label)}</strong></div><div class="z-setting-content">${rightHtml}${desc ? `<small class="muted z-setting-desc">${desc}</small>` : ''}</div></div>`;
export const zPanel = (pairs, suffix = '') => `<div class="z-setting-panel">${pairs.map(([k, v, d]) => zSettingRow(k, v, d || '')).join('')}${suffix}</div>`;
export const info = pairs => `<dl class="info-grid">${pairs.map(([key, value]) => `<dt>${e(key)}</dt><dd>${value}</dd>`).join('')}</dl>`;
export const tabs = (options, active) => `<nav class="tabs" aria-label="栏目">${options.map(([key, label, href]) => `<a href="${e(href)}" ${key === active ? 'aria-current="page"' : ''}>${e(label)}</a>`).join('')}</nav>`;
export const aId = (href, id) => link(href, `#${id}`);
export const openVncConsole = (target) => window.open('/console.html?' + new URLSearchParams(target), '_blank', 'noopener');
export const openSerialTerminal = (target) => window.open('/terminal.html?' + new URLSearchParams(target), '_blank', 'noopener');
// 幂等用的请求编号：UUID → 随机字节 → 时间戳 + 计数，保证至少 12 位且在当前页面内唯一。
let requestSeq = 0;
export const requestId = () => {
  try { if (crypto.randomUUID) return crypto.randomUUID(); if (crypto.getRandomValues) return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''); } catch { /* 回退到下面的实现 */ }
  return Date.now().toString(36) + '-' + (requestSeq++).toString(36) + '-' + Math.random().toString(36).slice(2, 10);
};
