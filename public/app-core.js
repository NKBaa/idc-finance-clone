import { brand, goTo, isAdmin, rerender, session } from './context.js';
import { adminGroupFor, adminGroups, adminSearchEntries, adminSections, adminSidebarGroups, resolveAdminEntry } from './admin-nav.js';
import { language, t } from './i18n.js';
import { alertBox, btn, date, e, empty, field, icon, input, link, pageHead, progressBar, select, statusBadge, templateJobPhases, zNoticeCard, zSettingRow } from './ui.js';
export const app = document.querySelector('#app');
export const dialog = document.querySelector('#dialog');
export const status = document.querySelector('#status');
// 登录流程的当前步骤。用对象包装：其他模块通过 .current 修改，避免给只读的导入绑定赋值。
export const loginStep = { current: {} };
// 路由版本号：每次 render 递增，用于丢弃过期的异步渲染结果。
// 用对象包装，render 在 app-router.js 里修改它，避免给只读的导入绑定赋值。
export const routeVersion = { value: 0 };
let statusTimer;
export let formHandler;
export const autoRenewPolicy = () => {
  const policy = brand().autoRenew;
  const days = Number.isSafeInteger(policy?.daysBefore) && policy.daysBefore >= 0 ? policy.daysBefore : 3;
  return { enabled: !policy || policy.enabled !== false, days };
};
export const autoRenewLabel = () => (autoRenewPolicy().enabled ? '自动续费（到期前从钱包扣款）' : '自动续费（站点未启用）');
export const autoRenewHint = () => {
  const { enabled, days } = autoRenewPolicy();
  if (!enabled) return '站点当前未启用自动续费，此开关仅作记录，不会扣款。';
  // 用 {days} 占位，交给 t() 按当前语言替换，切换语言后重新渲染即可得到对应译文。
  return t(days > 0
    ? '开启即授权扣款：到期前 {days} 天内自动从钱包余额扣除续费费用并延长一个账期（30 天），余额不足则不续费。'
    : '开启即授权扣款：到期时自动从钱包余额扣除续费费用并延长一个账期（30 天），余额不足则不续费。', { days });
};
export function snapshotSection({ managed = false } = {}) {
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
export function snapshotTable(snapshots, { managed = false } = {}) {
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
export function instanceTraffic(item) {
  return {
    totalGB: Math.max(0, Number(item.trafficLimitBytes ?? Number(item.product?.traffic || 0) * 1024 ** 3) / 1024 ** 3),
    usedGB: Math.max(0, Number(item.trafficUsedBytes ?? Number(item.trafficUsedGB || 0) * 1024 ** 3) / 1024 ** 3),
  };
}
export function listTrafficHtml(usedGB, totalGB) {
  const used = Math.max(0, Number(usedGB || 0));
  const total = Math.max(0, Number(totalGB || 0));
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const usage = total > 0 ? `${pct}%` : t('不限');
  const label = `${t('已用流量')} ${used.toFixed(2)}GB (${usage})`;
  return `<div class="list-traffic-cell"><div class="list-traffic-bar"><span style="width:${pct}%"></span></div><div class="list-traffic-label">${icon('transfer')}<span>${e(label)}</span></div></div>`;
}
export const accountTabs = [['profile','资料','/account'],['password','密码','/account?tab=password'],['email','邮箱','/account?tab=email'],['realname','实名认证','/account?tab=realname'],['totp','两步验证','/account?tab=totp']];
export const deploymentFailed = row => row.provisionStatus === 'failed' || (row.status === 'pending' && Boolean(row.deploymentFailedAt));
export const templateStage = row => ({
  ...templateJobPhases,
  queued: '等待模板下载', downloading: '下载系统模板', downloaded: '准备导入系统模板',
  importing: '导入系统模板', completed: '准备启动实例',
})[row.templateProgress?.phase];
export const deliveredCount = order => (order.instanceIds || []).filter(Boolean).length;
export const deliveryIsActive = order => order.type === '新订单' && order.status === 'provisioning'
  && !order.legacyUpstreamOrder && order.deliveryActive === true
  && order.refundStatus !== 'processing' && !deploymentFailed(order);
export const deliveryAwaitsScheduling = order => order.type === '新订单' && order.status === 'pending'
  && !order.legacyUpstreamOrder && !order.provisionStatus && !deploymentFailed(order) && order.refundStatus !== 'processing';
export function deliveryProgressHtml(order) {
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
export const ticketPriorityLabel = priority => ({ low:'低', normal:'普通', high:'高', urgent:'紧急' }[priority] || '普通');
export const passwordChangeMessage = method => method === 'cloud-init' ? '已写入引导配置，尚未确认系统密码生效'
  : '密码已重置';
export const legacyUpstreamProduct = row => Boolean(row?.providerId || row?.providerProductCode || row?.driverType === 'zmf');
export const orderBadge = row => {
  if (row.refundStatus === 'processing') return statusBadge('warning', '退款处理中');
  if (row.status === 'refunded') return statusBadge('refunded', row.refundedAmount > 0 && row.refundedAmount < row.total ? '已按比例退款' : '已退款');
  if (row.refundedAmount > 0) return statusBadge('warning', '部分已退款');
  if (row.legacyUpstreamOrder && ['unpaid', 'pending', 'provisioning'].includes(row.status)) return statusBadge('pending', '历史订单 · 待人工处理');
  if (row.provisionStatus === 'cancelled') return statusBadge('pending', '开通已暂停');
  if (row.provisionStatus === 'reconciliation_required') return statusBadge('pending', '节点结果待核对');
  if (row.type === '升降级订单' && row.upgradeQuote && row.status === 'provisioning') return statusBadge('pending', '等待节点确认');
  if (row.type === '升降级订单' && row.upgradeQuote && row.status === 'fulfilled') return statusBadge('fulfilled', '配置已应用');
  if (deploymentFailed(row)) return statusBadge('pending', '部署失败 · 待处理');
  if (templateStage(row)) return statusBadge('warning', templateStage(row));
  if (row.provisionStatus === 'waiting_guest') return statusBadge('warning', '正在配置 Windows 登录');
  if (row.provisionStatus === 'retrying') return statusBadge('warning', '等待自动重试');
  if (row.provisionStatus === 'partial') return statusBadge('warning', '部分已开通');
  return statusBadge(row.status);
};
export const upstreamSystemLabel = '供应商默认系统（以实际交付为准）';
export const instancesLink = instance => `${instance.kind === 'cloud' ? '/cloud-servers' : '/dedicated-servers'}/server?id=${instance.id}`;
function localErrorForm(context) {
  const element = context && typeof context.closest === 'function' ? context : null;
  if (!element) return null;
  const form = element.matches?.('form') ? element
    : element.closest('form') || element.closest('dialog')?.querySelector('form');
  if (!form || form.isConnected === false) return null;
  const ownerDialog = form.closest?.('dialog');
  if (ownerDialog?.open === false) return null;
  return form?.querySelector('.form-error') ? form : null;
}

function showLocalError(context, message) {
  const form = localErrorForm(context);
  if (!form) return false;
  showFormError(form, { message: String(message ?? '操作失败，请稍后重试') });
  return true;
}

function showLocalFeedback(context, message, err) {
  if (!context || context.isConnected === false) return false;
  const form = localErrorForm(context);
  const owner = form?.closest('dialog') || (context.matches?.('dialog') ? context : context.closest?.('dialog'));
  if (owner?.open === false) return false;
  const box = (owner || form)?.querySelector('.dialog-feedback');
  if (box) {
    clearTimeout(box.feedbackTimer);
    box.textContent = '';
  }
  if (err && showLocalError(context, message)) return true;
  if (!box) return false;
  if (form) {
    clearConfigError(form);
    form.querySelector('.form-error').textContent = '';
  }
  box.className = err ? 'dialog-feedback error' : 'dialog-feedback';
  box.setAttribute('role', err ? 'alert' : 'status');
  box.setAttribute('aria-live', err ? 'assertive' : 'polite');
  box.textContent = t(message);
  if (!err) box.feedbackTimer = setTimeout(() => { box.textContent = ''; }, 4200);
  return true;
}

export function flash(message, err = false, context = undefined) {
  const openDialogs = typeof document !== 'undefined' ? document.querySelectorAll?.('dialog[open]') : null;
  const activeDialog = openDialogs?.length ? openDialogs[openDialogs.length - 1] : dialog?.open ? dialog : null;
  const active = typeof context === 'function' ? context()
    : context === undefined ? (activeDialog ? activeDialog.querySelector('.modal-content') || activeDialog
      : typeof document !== 'undefined' ? document.activeElement : null) : context;
  if (showLocalFeedback(active, message, err)) {
    status.textContent = '';
    status.className = '';
    clearTimeout(statusTimer);
    return;
  }
  status.className = err ? 'toast error' : 'toast';
  status.textContent = t(message);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ''; status.className = ''; }, 4200);
}
export function submitBackgroundTask(task, { pending = '任务已提交，正在后台执行', success = '任务已完成', failure = '任务执行失败，请检查实例状态', refresh = rerender, closeDialog = true, context = null } = {}) {
  const feedbackContext = context || (closeDialog ? null : dialog.querySelector('form') || dialog.querySelector('.modal-content'));
  if (closeDialog) dialog.close();
  flash(pending, false, feedbackContext);
  void Promise.resolve().then(task).then(async result => {
    try {
      if (refresh) await refresh(result);
      flash(typeof success === 'function' ? success(result) : success, false, feedbackContext);
    } catch (error) {
      flash(error?.message || failure, true, feedbackContext);
    }
  }, error => flash(error?.message || failure, true, feedbackContext));
}
export function fallbackExecCopy(str) {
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
export async function copyTextSafe(value, okMsg = '已复制到剪贴板') {
  const context = dialog?.open ? dialog.querySelector('.modal-content') : null;
  const str = String(value ?? '');
  if (!str) { flash('暂无可复制内容', true, context); return false; }
  // Preserve synchronous user gesture for HTTP origins (where navigator.clipboard is disabled/blocked)
  const canUseAsyncClipboard = typeof navigator !== 'undefined' && navigator.clipboard?.writeText && (typeof window === 'undefined' || window.isSecureContext !== false);
  if (!canUseAsyncClipboard && fallbackExecCopy(str)) {
    flash(okMsg, false, context);
    return true;
  }
  if (canUseAsyncClipboard) {
    try {
      await navigator.clipboard.writeText(str);
      flash(okMsg, false, context);
      return true;
    } catch { /* fallback below */ }
  }
  if (fallbackExecCopy(str)) {
    flash(okMsg, false, context);
    return true;
  }
  flash('当前环境限制自动复制，请手动复制：' + str, true, context);
  return false;
}
export function setBtnLoading(button, loading, loadingText = '') {
  if (!button || !('disabled' in button)) return;
  if (loading) {
    if (button.dataset.prevHtml === undefined) button.dataset.prevHtml = button.innerHTML;
    button.disabled = true;
    button.classList?.add('is-loading');
    button.setAttribute?.('aria-busy', 'true');
    const buttonText = (button.textContent || '').trim();
    const label = loadingText || button.dataset.loadingText || (buttonText ? `${buttonText}中...` : '');
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${label ? `<span>${e(label)}</span>` : ''}`;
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
export async function runAction(button, fn, loadingText = '', context = button?.closest?.('form') || button) {
  if (button?.disabled) return;
  setBtnLoading(button, true, loadingText);
  try {
    return await fn();
  } catch (error) {
    flash(error?.message || '操作失败，请稍后重试', true, context);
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
export async function api(path, method = 'GET', body, signal) {
  const headers = {};
  if (session.csrf) headers['X-CSRF-Token'] = session.csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/v1' + path, { method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error?.message || '服务暂时不可用，请刷新后重试。'), {
      code: result?.error?.code, field: result?.error?.field, status: response.status,
    });
  }
  return result.data;
}
const configErrorOptions = new WeakMap();
const activeConfigErrors = new WeakMap();
let configErrorId = 0;

export function clearConfigError(form) {
  activeConfigErrors.get(form)?.();
  activeConfigErrors.delete(form);
}

export function showConfigError(control, message, reveal) {
  const form = control.closest('form');
  clearConfigError(form);
  const formError = form.querySelector('.form-error');
  if (formError) formError.textContent = '';
  const revealField = reveal || configErrorOptions.get(form)?.reveal;
  revealField?.(control);
  for (let el = control.parentElement; el && el !== form; el = el.parentElement) {
    if (el.tagName === 'DETAILS') el.open = true;
  }
  const error = document.createElement('small');
  error.id = `config-field-error-${++configErrorId}`;
  error.className = 'config-field-error';
  error.setAttribute('role', 'alert');
  error.textContent = message;
  const wrapper = control.closest('.field');
  if (wrapper) wrapper.append(error);
  else (control.closest('label') || control).after(error);
  const invalid = control.getAttribute('aria-invalid');
  const describedBy = control.getAttribute('aria-describedby');
  control.setAttribute('aria-invalid', 'true');
  control.setAttribute('aria-describedby', [describedBy, error.id].filter(Boolean).join(' '));
  control.setAttribute('data-field-invalid', '');
  const dismiss = () => clearConfigError(form);
  for (const event of ['input', 'change']) control.addEventListener(event, dismiss);
  activeConfigErrors.set(form, () => {
    error.remove();
    for (const [attribute, previous] of [['aria-invalid', invalid], ['aria-describedby', describedBy]]) {
      if (previous === null) control.removeAttribute(attribute);
      else control.setAttribute(attribute, previous);
    }
    control.removeAttribute('data-field-invalid');
    for (const event of ['input', 'change']) control.removeEventListener(event, dismiss);
  });
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'center' });
}

export function bindConfigErrors(form, reveal, resolveField) {
  const previous = configErrorOptions.get(form);
  configErrorOptions.set(form, { reveal: reveal || previous?.reveal, resolveField: resolveField || previous?.resolveField });
  if (previous) return;
  form.addEventListener('invalid', event => {
    event.preventDefault();
    const control = event.target;
    const invalidControls = [...form.querySelectorAll(':is(input, select, textarea):invalid')];
    const firstField = invalidControls.find(field => canLocateConfigField(form, field));
    if (firstField === control) showConfigError(control, control.validity.valueMissing ? t('请填写此配置项') : control.validationMessage);
    else if (!firstField && invalidControls[0] === control) showFormError(form, { message: control.validationMessage });
  }, true);
}

function canLocateConfigField(form, control) {
  return control?.matches(':is(input, select, textarea):not([type="hidden"]):not(:disabled)')
    && !control.closest('[hidden]:not([data-wizard-pane])')
    && (configErrorOptions.get(form)?.reveal || !control.closest('[data-wizard-pane][hidden]'));
}

export function showFormError(form, error) {
  const inline = error.code === 'INVALID_INPUT' && /^字段\s+(\S+)\s+无效$/.exec(error.message);
  const field = error.field || inline?.[1];
  if (field) {
    const options = configErrorOptions.get(form);
    const name = field.replace(/^resources\./, '').replace(/\./g, '-');
    const names = new Set([field, name, `${name}Value`, `${name}Mode`]);
    const usable = candidate => canLocateConfigField(form, candidate);
    const control = options?.resolveField?.(field)?.find(usable)
      || [...names].flatMap(candidate => [...form.elements].filter(el => el.name === candidate)).find(usable);
    if (control) {
      showConfigError(control, t(inline ? '请检查此项的值' : error.message));
      return;
    }
  }
  const target = form.querySelector('.form-error');
  if (target) target.textContent = t(error.message);
  else flash(error.message, true);
}
export function initialTheme() {
  try {
    const saved = localStorage.getItem('idc-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* Storage can be blocked by browser settings. */ }
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
export const theme = () => document.documentElement.dataset.theme;
export function applyTheme(value) {
  document.documentElement.dataset.theme = value;
  const toggle = document.querySelector('button[data-theme-toggle]');
  if (toggle) {
    toggle.innerHTML = icon(value === 'dark' ? 'sun' : 'moon');
    toggle.setAttribute('aria-pressed', String(value === 'dark'));
  }
}
export function switchTheme(button) {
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
const adminSidebarItems = new Map(adminGroups.map(([id, title, glyph, keys, countKey]) =>
  [id, { title, glyph, countKey, href: resolveAdminEntry(keys[0])[2] }]));

function activeAdminPath() {
  if (!isAdmin(session.user)) return '';
  const path = location.pathname.replace(/\/+$/, '');
  if (path === '/admin') return path;
  let section;
  if (path.startsWith('/admin/')) {
    const slug = path.split('/')[2];
    section = slug === 'vm-purchase' ? 'vms' : adminSections.find(([key, , href]) => key === slug || href === '/admin/' + slug)?.[0];
  } else if (path === '/cloud-servers/server' || path === '/dedicated-servers/server') {
    const params = new URLSearchParams(location.search);
    if (params.has('owner')) section = 'users';
    else if (params.get('from') === 'vms' || params.has('vmid')) section = 'vms';
    else return '';
  } else return '';
  const group = adminGroupFor(section);
  return adminSidebarItems.get(group?.[0])?.href || '/admin';
}

const navMatches = url => {
  if (url.startsWith('/admin')) return activeAdminPath() === url;
  if (url.includes('?')) return location.pathname + location.search === url;
  return location.pathname === url || location.pathname.startsWith(url + '/');
};
let navCounts;
// 侧边栏角标：待处理数量。每次渲染时若数据超过 60 秒就在后台刷新，不阻塞页面。
export async function refreshNavCounts(force = false) {
  if (!session.user || session.user.mustChangePassword) return;
  if (navCounts?.user !== session.user) navCounts = { user: session.user, value: null, at: 0, loading: null };
  const cache = navCounts;
  if (cache.loading) return cache.loading;
  if (!force && Date.now() - cache.at < 60000) return cache.value;
  cache.loading = api('/nav-counts').then(counts => { cache.value = counts; paintNavCounts(); return counts; })
    .catch(() => {})
    .finally(() => { cache.at = Date.now(); cache.loading = null; });
  return cache.loading;
}
// 只更新角标文字，不重建导航，避免打断正在展开的分组。
function paintNavCounts() {
  const counts = navCounts?.user === session.user ? navCounts?.value : null;
  for (const badge of document.querySelectorAll?.('[data-nav-count]') || []) {
    const key = badge.dataset.navCount;
    const count = key === 'admin'
      ? ['orders', 'tickets', 'withdrawals', 'ipChanges', 'realnames'].reduce((sum, type) => sum + (counts?.[type] || 0), 0)
      : key === 'finance'
        ? (counts?.orders || 0) + (counts?.withdrawals || 0)
      : counts?.[key] || 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = !count;
  }
}
const navBadge = key => `<span class="nav-badge" data-nav-count="${key}" hidden></span>`;
export function menuLink(url, title, glyph, child = false, countKey = '') {
  const active = navMatches(url);
  return `<a href="${e(url)}" class="nav-item${child ? ' nav-child' : ''}${active ? ' current' : ''}" ${active ? 'aria-current="page"' : ''}>${glyph ? `<span class="nav-icon">${icon(glyph)}</span>` : ''}<span class="nav-text">${e(title)}</span>${countKey ? navBadge(countKey) : ''}</a>`;
}
function navGroup(title, glyph, children, activePaths = children.map(([url]) => url)) {
  const open = activePaths.some(navMatches);
  return `<div class="nav-group${open ? ' open' : ''}" data-nav-group><button type="button" class="nav-item nav-group-toggle" data-nav-group-toggle aria-expanded="${open}"><span class="nav-icon">${icon(glyph)}</span><span class="nav-text">${e(title)}</span>${icon('next', 'chevron')}</button><div class="nav-children" data-nav-children style="max-height:${open ? 'none' : '0px'}"><div class="nav-children-inner">${children.map(([url, label]) => menuLink(url, label, '', true)).join('')}</div></div></div>`;
}
export const navSection = (label, content) => `<div class="nav-section"><div class="nav-label">${e(label)}</div><div class="nav-list">${content}</div></div>`;
function operationsMenu() {
  const item = id => {
    const { href, title, glyph, countKey } = adminSidebarItems.get(id);
    return menuLink(href, title, glyph, false, countKey);
  };
  return '<div class="nav-list">' + menuLink('/admin', '平台管理', 'grid') + item('dashboard') + '</div>'
    + adminSidebarGroups.map(([label, ids]) => navSection(label, ids.map(item).join(''))).join('');
}
export function sidebar() {
  const operations = Boolean(activeAdminPath());
  const heading = operations ? '运营管理' : '客户控制台';
  return `<aside class="sidebar" id="sidebar" data-workspace="${operations ? 'operations' : 'console'}"><nav aria-label="${operations ? '运营导航' : '控制台导航'}">
    <div class="ops-sidebar-title">${heading}</div>${operations ? operationsMenu() : consoleMenu()}
  </nav></aside>`;
}
function consoleMenu() {
  return `<div class="nav-list">${menuLink('/console', '首页', 'home')}${menuLink('/tickets', '工单', 'tickets', false, 'tickets')}</div>
    ${navSection('产品与服务', navGroup('订购产品', 'cart', [['/products/cloud-server', '云服务器'], ['/products/dedicated-server', '物理服务器']])
      + navGroup('服务器', 'server', [['/cloud-servers', '云服务器'], ['/dedicated-servers', '物理服务器']])
      + navGroup('安全', 'shield', [['/security/groups', '安全组'], ['/security/ssh-keys', 'SSH 密钥']])
      + navGroup('服务变更', 'transfer', [['/ip-changes', 'IP 更换记录'], ['/transfer', '实例转移']]))}
    ${navSection('账户', menuLink('/account', '账户', 'user') + menuLink('/wallet', '钱包', 'wallet') + menuLink('/statements', '账单与发票', 'file') + menuLink('/orders', '订单', 'order', false, 'orders') + menuLink('/logbook', '日志', 'file'))}
    ${navSection('支持', (brand().availabilityEnabled !== false ? menuLink('/status', '可用性监控', 'pulse') : '') + (brand().helpEnabled !== false ? menuLink('/help', '帮助文档', 'book') : '') + menuLink('/notices', '公告', 'notice'))}
  `;
}
export function brandMarkHtml(b) {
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
function workspaceNavigation(b, siteTitle, operations, withNav) {
  const mark = b.logoUrl ? brandMarkHtml(b) : `<svg class="ops-mark" viewBox="0 0 32 32" aria-hidden="true">
    <path fill="#ff585d" d="M16 1 31 9 16 17 1 9Z"/><path fill="#ec242f" d="m1 12 15 8 15-8v5l-15 8-15-8Z"/><path fill="#c71f2a" d="m1 20 15 8 15-8v4l-15 8-15-8Z"/>
  </svg>`;
  const home = withNav ? (operations ? '/admin' : '/console') : '/products';
  const brandLink = `<a class="brand" href="${home}">${mark}<span data-i18n-skip>${e(siteTitle)}</span></a>`;
  if (!withNav) return brandLink + (location.pathname === '/products' ? '' : link('/products', '产品与服务', 'text-btn public-catalog'));
  const searchLabel = operations ? '搜索管理功能' : '搜索控制台功能';
  return `
    ${btn('', 'bare nav-toggle', 'data-toggle-nav aria-label="切换导航" aria-controls="sidebar" aria-expanded="false"', 'menu')}
    ${btn('', 'bare ops-collapse', 'data-ops-collapse aria-label="切换导航" aria-controls="sidebar" aria-expanded="true"', 'menu')}
    ${brandLink}
    ${operations ? `<a class="ops-console" href="/console" aria-label="客户控制台">${icon('transfer')}客户控制台</a>`
      : withNav && isAdmin(session.user) ? `<a class="ops-console" href="/admin" aria-label="运营管理">${icon('transfer')}运营管理${navBadge('admin')}</a>`
        : `<a class="ops-console" href="/products" aria-label="产品与服务">${icon('grid')}产品与服务</a>`}
    <button type="button" class="ops-find" popovertarget="ops-search" aria-label="${searchLabel}" aria-keyshortcuts="Control+k Meta+k">
      ${icon('search')}<span>${searchLabel}</span><kbd>Ctrl K</kbd>
    </button>
    <div id="ops-search" popover role="search" aria-label="${searchLabel}">
      <label>${icon('search')}<input type="search" autofocus placeholder="${searchLabel}" aria-label="${searchLabel}" autocomplete="off"></label>
      <div class="ops-results"></div>
    </div>`;
}

function operationsTrail(title) {
  const path = activeAdminPath();
  if (path === '/admin' && title === '平台管理') return '';
  const group = [...adminSidebarItems.values()].find(item => item.href === path);
  const parent = group && group.title !== title ? `<a href="${e(path)}">${e(group.title)}</a>${icon('next')}` : '';
  return `<nav class="ops-trail" aria-label="面包屑"><a href="/admin">平台管理</a>${icon('next')}${parent}<span aria-current="page">${e(title)}</span></nav>`;
}

function customerTrail(title, withNav, mode) {
  const path = location.pathname;
  if (withNav ? path === '/console' : mode !== 'product' || path === '/products') return '';
  const parents = [
    ['/cloud-servers', '云服务器'], ['/dedicated-servers', '物理服务器'],
    ['/orders', '订单'], ['/tickets', '工单'], ['/notices', '公告'], ['/security/groups', '安全组'],
  ];
  const links = withNav ? [link('/console', '控制台')] : [];
  if (path.startsWith('/products/')) links.push(link('/products', '产品与服务'));
  if (path === '/products/dedicated-server/configure') links.push(link('/products/dedicated-server', '物理服务器'));
  const parent = parents.find(([href]) => path.startsWith(href + '/'));
  if (parent) links.push(link(...parent));
  links.push(`<span aria-current="page">${e(title)}</span>`);
  return `<nav class="ops-trail" aria-label="面包屑">${links.join(icon('next'))}</nav>`;
}

function customerSearchEntries(sidebar, value) {
  const query = value.trim().toLowerCase();
  return Array.from(sidebar.querySelectorAll('a.nav-item'), item => {
    const group = item.closest('.nav-group')?.querySelector('.nav-text')?.textContent
      || item.closest('.nav-section')?.querySelector('.nav-label')?.textContent || '客户控制台';
    return { href: item.getAttribute('href'), name: item.querySelector('.nav-text').textContent, group, glyph: 'next' };
  }).filter(({ href, name, group }) => [name, group, href].some(text => text.toLowerCase().includes(query)))
    .sort((a, b) => Number(a.href.startsWith('/products/')) - Number(b.href.startsWith('/products/')));
}

function bindWorkspaceHeader(operations) {
  const sidebar = document.querySelector('#sidebar');
  const collapse = document.querySelector('[data-ops-collapse]');
  if (!sidebar || !collapse) return;
  const storageKey = operations ? 'idc-ops-compact' : 'idc-console-compact';
  const setCompact = value => {
    sidebar.classList.toggle('ops-compact', value);
    collapse.setAttribute('aria-expanded', String(!value));
  };
  for (const item of sidebar.querySelectorAll('.nav-item')) item.title = item.querySelector('.nav-text').textContent;
  try { setCompact(localStorage.getItem(storageKey) === '1'); } catch { /* 当前页面仍可切换 */ }
  collapse.onclick = () => {
    const compact = !sidebar.classList.contains('ops-compact');
    setCompact(compact);
    try { localStorage.setItem(storageKey, compact ? '1' : '0'); } catch { /* 当前页面仍可切换 */ }
  };
  const search = document.querySelector('#ops-search');
  const input = search.querySelector('input');
  const results = search.querySelector('.ops-results');
  function updateResults() {
    const matches = operations ? adminSearchEntries(input.value) : customerSearchEntries(sidebar, input.value);
    const entries = matches.map(({ href, name, group, glyph }) =>
      `<a href="${e(href)}">${icon(glyph)}<span>${e(name)}</span><small>${e(group)}</small></a>`).join('');
    results.innerHTML = entries || '<p role="status">未找到匹配的功能</p>';
    results.scrollTop = 0;
  }
  search.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') { input.value = ''; updateResults(); }
  });
  input.oninput = updateResults;
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.target === input) results.querySelector('a')?.click();
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const items = [input, ...results.querySelectorAll('a')];
    const next = items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  };
}

export function shell(content, title, mode = 'console') {
  const b = brand();
  const siteTitle = b.siteName || 'IDC 控制台';
  document.title = t(title) + ' - ' + siteTitle;
  const activeUser = session.user && !session.user.mustChangePassword;
  const withNav = activeUser && mode === 'console';
  const operations = withNav && Boolean(activeAdminPath());
  const navigation = workspaceNavigation(b, siteTitle, operations, withNav);
  const userLabel = activeUser ? `<span data-i18n-skip>${e(session.user.name)}</span>${icon('next')}` : '';
  const actions = '<div class="top-actions">' + (activeUser ? btn('', 'bare', 'data-notifications aria-label="打开事件通知"', 'bell') : '') + '<button type="button" class="btn bare lang-toggle" data-lang-toggle data-i18n-skip aria-label="' + (language() === 'en' ? '切换到中文' : 'Switch to English') + '" aria-pressed="' + (language() === 'en') + '"><span>' + (language() === 'en' ? '中文' : 'EN') + '</span></button>' + btn('', 'bare', 'data-theme-toggle aria-label="切换深色模式" aria-pressed="' + (theme() === 'dark') + '"', theme() === 'dark' ? 'sun' : 'moon')
  + (activeUser ? '<details class="user-menu"><summary aria-label="用户菜单">' + icon('user') + userLabel + '</summary><div class="menu-panel"><strong>' + e(session.user.name) + '</strong>' + (operations ? link('/console', '客户控制台') : '') + link('/account', '账户') + link('/wallet', '钱包') + (isAdmin(session.user) ? link('/admin', '平台管理') : '') + btn('退出登录', 'secondary', 'data-logout') + '</div></details>' : mode !== 'auth' ? link('/login', '登录', 'secondary', 'user') : '')
  + (activeUser && mode === 'product' ? link('/console', '控制台', 'primary console-shortcut', 'home') : '') + '</div>';
  const topbarHtml = `<header class="topbar ops-topbar${operations ? '' : withNav ? ' customer-topbar' : ' public-topbar'}"><div class="topbar-inner">${navigation}${actions}</div></header>`;
  const trail = operations ? operationsTrail(title) : customerTrail(title, withNav, mode);
  const mainHtml = trail + content + siteFooterHtml(b);
  const existingMain = app.querySelector?.(':scope > .shell > main');
  const existingSidebar = app.querySelector?.(':scope > .shell > #sidebar');
  const workspace = operations ? 'operations' : 'console';
  if (withNav && existingMain && existingSidebar?.dataset.workspace === workspace && existingMain.className === 'console') {
    const existingHeader = app.querySelector(':scope > header.topbar');
    if (existingHeader) existingHeader.outerHTML = topbarHtml;
    for (const a of existingSidebar.querySelectorAll('a.nav-item')) {
      const href = a.getAttribute('href') || '';
      const active = navMatches(href);
      a.classList.toggle('current', active);
      if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      const group = active && a.closest?.('[data-nav-group]');
      if (group) {
        group.classList.add('open');
        group.querySelector('[data-nav-group-toggle]').setAttribute('aria-expanded', 'true');
        group.querySelector('[data-nav-children]').style.maxHeight = 'none';
      }
    }
    existingMain.innerHTML = mainHtml;
  } else {
    app.innerHTML = topbarHtml
    + '<div class="shell ' + (withNav ? 'has-nav' : '') + '">' + (withNav ? sidebar() + '<button class="backdrop" data-toggle-nav aria-label="关闭导航" hidden></button>' : '') + '<main class="' + mode + '">' + mainHtml + '</main></div>';
  }
  if (withNav) bindWorkspaceHeader(operations);
  document.querySelector('.tabs [aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  // 侧边栏渲染完后刷新角标：有缓存就先画出来，再按需在后台更新。
  if (withNav) { paintNavCounts(); void refreshNavCounts(); }
}
export const MODAL_SECRET_NAMES = new Set(['password','currentPassword','newPassword','code','pveToken','pvePassword','sshPassword','sshPrivateKey','sshPassphrase','backupAccessKey','backupSecretKey','backupUsername','backupPassword','backupPrivateKey','backupPassphrase','ikuaiToken','ikuaiUsername','ikuaiPassword','defaultPassword']);
export let activeModalDraftKey = '';
export function modalHasFormFields() {
  return Boolean(dialog?.querySelector?.('.modal-content input, .modal-content select, .modal-content textarea'));
}
export function loadModalDraft(key) {
  if (!key) return null;
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function saveModalDraft(key, data) {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
}
export function clearModalDraft(key) {
  if (!key) return;
  try { localStorage.removeItem(key); } catch {}
}

export function modal(title, fields, submitTitle, onSubmit, options = {}) {
  formHandler = onSubmit;
  const replacing = dialog.open;
  const previousFeedback = replacing && options.preserveFeedback ? dialog.querySelector('.dialog-feedback') : null;
  dialog.classList.remove('notifications-dialog', 'wizard-dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.innerHTML = `<form><div class="modal-head"><h2 id="dialog-title" tabindex="-1">${e(title)}</h2>${btn('', 'bare', 'data-close-dialog aria-label="关闭"', 'close')}</div><div class="modal-content">${fields}</div><p class="dialog-feedback" role="status" aria-live="polite" aria-atomic="true"></p><div class="modal-footer">${btn('取消', 'secondary', 'data-close-dialog')}<button class="btn primary" type="submit">${e(submitTitle)}</button></div><p class="form-error" role="alert"></p></form>`;
  const form = dialog.querySelector('form');
  if (previousFeedback) form.querySelector('.dialog-feedback').replaceWith(previousFeedback);
  bindConfigErrors(form);
  if (replacing) dialog.querySelector('#dialog-title')?.focus();
  else dialog.showModal();

  const isFormModal = modalHasFormFields();
  const skipDraft = options.draft === false || Boolean(dialog.classList?.contains?.('wizard-dialog'));
  const draftKey = isFormModal && !skipDraft ? `idc-modal-draft:${session.user?.id || 'guest'}:${options.draftKey || title}` : '';
  activeModalDraftKey = draftKey;
  if (!draftKey) return;

  const footer = form.querySelector('.modal-footer');
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'btn text-btn';
  clearBtn.textContent = '清空草稿';
  clearBtn.hidden = true;
  footer.insertBefore(clearBtn, footer.firstChild);

  const saved = loadModalDraft(draftKey);
  const excluded = new Set(options.draftExclude);
  const canDraft = el => el.name && !excluded.has(el.name) && !MODAL_SECRET_NAMES.has(el.name) && el.type !== 'password';
  if (saved && saved.values) {
    let restoredAny = false;
    for (const el of form.elements) {
      if (!canDraft(el) || !Object.hasOwn(saved.values, el.name)) continue;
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
      if (!canDraft(el)) continue;
      values[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    saveModalDraft(draftKey, { values, updatedAt: Date.now() });
    clearBtn.hidden = false;
  };
  form.addEventListener('input', persist);
  form.addEventListener('change', persist);
  clearBtn.addEventListener('click', () => {
    clearModalDraft(draftKey);
    dialog.close();
    flash('已清空未保存草稿');
  });
}
export async function notifications() {
  formHandler = null;
  dialog.classList.add('notifications-dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.innerHTML = `<div class="modal-head"><h2 id="dialog-title">运维通知</h2>${btn('', 'bare', 'data-close-dialog aria-label="关闭"', 'close')}</div><div class="modal-content" aria-live="polite">${empty('加载中')}</div><p class="dialog-feedback" role="status" aria-live="polite" aria-atomic="true"></p>`;
  if (!dialog.open) dialog.showModal();
  const content = dialog.querySelector('.modal-content');
  let state = 'pending', rows;
  const current = () => dialog.open && content.isConnected;
  const stateButton = () => content.querySelector(`[data-notice-state="${state}"]`);
  const show = () => {
    const visible = rows.filter(row => Boolean(row.acknowledgedAt) === (state === 'acknowledged'));
    const stateTabs = rows.length ? `<div class="action-row">${[['pending','待确认'],['acknowledged','已确认']].map(([key,label]) => btn(label, `option ${key === state ? 'selected' : ''}`, `data-notice-state="${key}" aria-pressed="${key === state}"`)).join('')}</div>` : '';
    content.innerHTML = `${stateTabs}${visible.length ? `<div class="thread">${visible.map(row => `<article><strong>${e(row.title)}</strong><small>${date(row.createdAt)}</small><p>${e(row.content)}</p>${row.instanceId ? link(instancesLink({ id: row.instanceId, kind: row.instanceKind }) + '&tab=billing', row.traffic ? '查看流量' : '查看续费', 'secondary') : ''}${row.acknowledgedAt ? `<small>确认于 ${date(row.acknowledgedAt)}</small>` : btn('确认收到','secondary',`data-acknowledge="${row.id}"`)}</article>`).join('')}</div>` : empty(rows.length && state === 'acknowledged' ? '暂无已确认通知' : '暂无运维通知', rows.length ? '' : '目前没有任何待确认的运维通知', '', 'bell')}`;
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
// A separate dialog preserves the editor beneath confirmations opened from node tools.
export function confirmAction(message, { title = '确认操作', confirmTitle = '确认', cancelTitle = '取消', tone = 'warning', requireDelete = false } = {}) {
  const confirmation = document.createElement('dialog');
  confirmation.className = 'confirmation-dialog';
  confirmation.setAttribute('aria-label', title);
  confirmation.innerHTML = `<form method="dialog"><div class="modal-head"><h2>${e(title)}</h2><button type="submit" class="btn bare" value="cancel" aria-label="关闭">${icon('close')}</button></div><div class="modal-content">${zNoticeCard(message, [], tone)}</div><p class="dialog-feedback" role="status" aria-live="polite" aria-atomic="true"></p><div class="modal-footer"><button type="submit" class="btn secondary" value="cancel" autofocus>${e(cancelTitle)}</button><button type="submit" class="btn primary${tone === 'danger' ? ' danger' : ''}" value="confirm">${e(confirmTitle)}</button></div></form>`;
  return new Promise(resolve => {
    const controller = new AbortController();
    if (requireDelete) {
      const content = confirmation.querySelector('.modal-content');
      content.insertAdjacentHTML('beforeend', deleteConfirmationField());
      const text = content.querySelector('[name="confirmText"]');
      for (const button of confirmation.querySelectorAll('[value="cancel"]')) {
        button.type = 'button';
        button.autofocus = false;
        button.addEventListener('click', () => confirmation.close('cancel'));
      }
      text.autofocus = true;
      text.addEventListener('input', () => text.setCustomValidity(''));
      confirmation.addEventListener('submit', event => {
        if (text.value.trim().toUpperCase() === 'DELETE') return;
        event.preventDefault();
        text.setCustomValidity(t('请输入 DELETE 以确认销毁'));
        text.reportValidity();
      });
    }
    confirmation.addEventListener('close', () => {
      controller.abort();
      const accepted = confirmation.returnValue === 'confirm';
      confirmation.remove();
      resolve(accepted);
    }, { once: true });
    if (dialog.open) dialog.addEventListener('close', () => confirmation.close(), { signal: controller.signal });
    document.body.append(confirmation);
    confirmation.showModal();
  });
}
export function localAction(title, description, fn) { modal(title, zNoticeCard(description, [], 'warning'), '确认', fn); }
function deleteConfirmationField() {
  return field('请输入 DELETE 以确认销毁', input('confirmText', { required: true, autocomplete: 'off', placeholder: '输入 DELETE 确认' }));
}
export function vmDeletionDetails({ nodeId, vmid, name, instanceId, template = false }) {
  const target = `「${name || ('#' + vmid)}」 (#${vmid})`;
  const warning = template
    ? `将永久删除模板 ${target} 及其磁盘与快照，并清除该节点的关联镜像映射和默认模板引用。依赖此模板的开通或重装需要重新绑定。`
    : `将永久删除虚拟机 ${target} 及其磁盘与快照。${instanceId ? `关联实例 #${instanceId} 将同步注销，并释放其 NAT 端口映射与 IP 地址。` : ''}`;
  const remove = (values = {}) => {
    const path = `/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}`;
    const query = new URLSearchParams();
    if (template) query.set('templateOnly', '1');
    if (instanceId && values.forcePendingChanges === '1') query.set('forcePendingChanges', '1');
    const queryString = query.toString();
    const suffix = queryString ? `?${queryString}` : '';
    return api(path + suffix, 'DELETE');
  };
  return { warning, remove };
}
export function vmDeletionModal(options) {
  const { warning, remove } = vmDeletionDetails(options);
  modal('删除虚拟机（高危操作）', alertBox(e(warning), 'warning')
    + (options.instanceId ? field('强制删除', `<label><input type="checkbox" name="forcePendingChanges" value="1"> 放弃待核对的计费或网络配置并继续销毁</label>`) : '')
    + deleteConfirmationField(),
  '确认删除', async values => {
    if (String(values.confirmText || '').trim().toUpperCase() !== 'DELETE') throw new Error('请输入 DELETE 确认删除虚拟机');
    submitBackgroundTask(() => remove(values), {
      success: `虚拟机 #${options.vmid} 已删除`,
      failure: '虚拟机删除失败，请检查节点任务与虚拟机状态',
    });
  }, { draft: false });
  const submit = dialog.querySelector('[type="submit"]');
  submit.classList.replace('primary', 'danger-solid');
  submit.dataset.loadingText = '正在删除虚拟机…';
  dialog.querySelector('[name="confirmText"]')?.focus();
}
export function setupForm(selector, handler) {
  const form = document.querySelector(selector);
  if (!form) return;
  bindConfigErrors(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    const logout = form.querySelector('[data-logout]');
    if (submit?.disabled || submit?.matches?.(':disabled') || logout?.disabled) return;
    clearConfigError(form);
    const errorBox = form.querySelector('.form-error');
    if (errorBox) errorBox.textContent = '';
    if (submit) setBtnLoading(submit, true);
    if (logout) logout.disabled = true;
    try { await handler(Object.fromEntries(new FormData(form)), form); }
    catch (error) { if (form.isConnected) showFormError(form, error); }
    finally {
      if (submit) setBtnLoading(submit, false);
      if (logout) logout.disabled = false;
    }
  });
}
const tableListenerControllers = new WeakMap();
export const detailPageSize = 5;

function tablePager(total, page, size, pageSize, simple) {
  if (!total) return '';
  const pages = Math.ceil(total / size);
  const sizes = [...new Set([pageSize, 10, 15, 25, 50])];
  const canResize = total > Math.min(...sizes);
  if (!simple && pages === 1 && (size === pageSize || !canResize)) return '';
  const controls = pages === 1 ? '' : [
    btn('', 'bare', `aria-label="第一页" data-page="1" ${page === 1 ? 'disabled' : ''}`, 'firstPage'),
    btn('', 'bare', `aria-label="上一页" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}`, 'prevPage'),
    btn(String(page), 'page-current', `aria-label="第${page}页，共${pages}页" aria-current="page" disabled`),
    `<span class="page-total">/ ${pages}</span>`,
    btn('', 'bare', `aria-label="下一页" data-page="${page + 1}" ${page === pages ? 'disabled' : ''}`, 'nextPage'),
    btn('', 'bare', `aria-label="最后一页" data-page="${pages}" ${page === pages ? 'disabled' : ''}`, 'lastPage'),
  ].join('');
  if (!simple) return controls + select('size', sizes, size, '每页行数');
  const count = `<span class="page-count">共 ${total} 条</span>`;
  if (!canResize) return count;
  const options = sizes.map(n => `<option value="${n}"${size === n ? ' selected' : ''}>${n} 条/页</option>`);
  const navigation = controls ? `<span class="page-controls">${controls}</span>` : '';
  return `${count}${navigation}
    <select aria-label="每页行数" data-page-size>${options.join('')}</select>`;
}

// Device tables already have their own headers, column widths and formatted cells.
export function paginateDeviceTables() {
  for (const wrap of document.querySelectorAll('.z-tab-content .z-setting-content > .table-wrap')) {
    const body = wrap.querySelector('tbody');
    const rows = Array.from(body.rows);
    if (rows.length <= detailPageSize) continue;
    const pager = document.createElement('nav');
    pager.className = 'pager detail-pager';
    pager.setAttribute('aria-label', '分页');
    wrap.after(pager);
    let size = detailPageSize;
    function show(page) {
      const start = (page - 1) * size;
      body.replaceChildren(...rows.slice(start, start + size));
      pager.innerHTML = tablePager(rows.length, page, size, detailPageSize, true);
    }
    pager.addEventListener('click', event => {
      const button = event.target.closest('[data-page]');
      if (button) show(Number(button.dataset.page));
    });
    pager.addEventListener('change', event => {
      size = Number(event.target.value);
      show(1);
    });
    show(1);
  }
}

export function attachTable(root, spec) {
  tableListenerControllers.get(root)?.abort();
  const listenerController = new AbortController();
  tableListenerControllers.set(root, listenerController);
  const { columns, filters = [], choices = [], defaultChoice = '', emptyMarkup = '暂无数据', simple = false,
    pageSize = simple ? detailPageSize : 15, tabsClass = '', orderBy = {}, selectable = false, bulkActions = [], onBulk } = spec;
  let rows = spec.rows;
  let pagination = spec.pagination;
  let choice = defaultChoice, page = 1, size = pageSize, sortKey = null, sortDirection = 1, currentRows = [];
  let previousBody, previousPager, previousRows = [];
  const selected = new Set();
  const offset = selectable ? 1 : 0;
  const cellAttributes = spec.compactColumns?.map((field, index) =>
    ` data-field="${field}" data-label="${e(columns[index])}"`);
  const detailToggle = cellAttributes
    ? `<td class="row-toggle"><button type="button" data-row-details aria-expanded="false">详情${icon('next')}</button></td>`
    : '';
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
  const navigation = `<nav class="pager${simple ? ' detail-pager' : ''}" aria-label="分页"></nav>`;
  const pagerMarkup = pagination
    ? `<div class="pager-region">${navigation}<span class="pager-loading" role="status"><span class="btn-spinner" aria-hidden="true"></span>加载中...</span></div>`
    : navigation;
  root.innerHTML = `${simple ? '' : `<div class="toolbar">${choices.length ? `<div class="segments ${tabsClass}" role="group">${choices.map(([value, label]) => `<button class="btn segment" type="button" data-choice="${e(value)}" aria-pressed="${value === choice}"><span>${e(label)}</span></button>`).join('')}</div>` : ''}<form class="filters" role="search"><label class="search-field">${icon('search')}<input name="q" aria-label="输入关键字" placeholder="${e(spec.placeholder || '输入关键字')}"></label>${filterMarkup}${btn('清除筛选', 'secondary', 'data-clear', 'clear')}</form>${extraItems ? `<div class="toolbar-extra">${extraItems}</div>` : ''}</div>`}<div class="z-box" style="margin-bottom:16px"><div class="z-box-body"><div class="table-wrap" tabindex="0"><table><thead><tr>${headings.join('')}</tr></thead><tbody></tbody></table></div></div></div>${pagerMarkup}`;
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
    if (pagination) {
      page = pagination.page;
      size = pagination.pageSize;
      currentRows = filtered;
    } else {
      const pages = Math.max(1, Math.ceil(filtered.length / size));
      page = Math.min(page, pages);
      currentRows = filtered.slice((page - 1) * size, page * size);
    }
    const body = currentRows.length ? currentRows.map(row => {
      const checkbox = selectable ? `<td class="select-cell"><input type="checkbox" data-select-row="${row.id}" aria-label="选择第 ${row.id} 项" ${selected.has(String(row.id)) ? 'checked' : ''}></td>` : '';
      const cells = row.cells.map((cell, index) => `<td${cellAttributes?.[index] || ''}>${cell}</td>`).join('');
      const rowHref = typeof spec.rowLink === 'function' ? spec.rowLink(row) : '';
      const rowNavigation = rowHref ? ` data-row-href="${e(rowHref)}" tabindex="0" role="link"` : '';
      return `<tr${rowNavigation}>${checkbox}${cells}${detailToggle}</tr>`;
    }).join('') : `<tr><td class="empty-cell" colspan="${columns.length + offset}">${emptyMarkup}</td></tr>`;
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
    const markup = tablePager(pagination?.total ?? filtered.length, page, size, pageSize, simple);
    if (markup !== previousPager) pager.innerHTML = previousPager = markup;
    updateSelection();
  }
  async function changePage(nextPage, nextSize = size) {
    if (!pagination) {
      page = nextPage;
      size = nextSize;
      update();
      return;
    }
    if (pager.inert) return;
    pager.inert = true;
    pager.setAttribute('aria-busy', 'true');
    try {
      await spec.onPage({ page: nextPage, pageSize: nextSize });
    } catch (error) {
      if (!listenerController.signal.aborted && root.isConnected) {
        pager.innerHTML = previousPager;
        flash(error.message, true);
      }
    } finally {
      pager.inert = false;
      pager.removeAttribute('aria-busy');
    }
  }
  const listenerOptions = { signal: listenerController.signal };
  root.addEventListener('click', async event => {
    const row = event.target.closest('tr[data-row-href]');
    if (row && !event.target.closest('a,button,input,select,textarea,summary,[role="button"]')) {
      void goTo(row.dataset.rowHref);
      return;
    }
    const control = event.target.closest('button,summary');
    if (!control) return;
    if ('rowDetails' in control.dataset) {
      control.setAttribute('aria-expanded', String(control.getAttribute('aria-expanded') !== 'true'));
      return;
    }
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
    if ('page' in control.dataset) await changePage(Number(control.dataset.page));
    if ('bulk' in control.dataset) {
      control.closest('details')?.removeAttribute('open');
      const picked = rows.filter(row => selected.has(String(row.id)));
      if (onBulk) await onBulk(control.dataset.bulk, picked);
    }
  }, listenerOptions);
  root.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !event.target.matches('tr[data-row-href]')) return;
    event.preventDefault();
    void goTo(event.target.dataset.rowHref);
  }, listenerOptions);
  root.addEventListener('input', event => { if (form?.contains(event.target)) { page = 1; update(); } }, listenerOptions);
  root.addEventListener('change', event => {
    if (event.target.name === 'size' || event.target.matches('[data-page-size]')) {
      void changePage(1, Number(event.target.value) || pageSize);
    }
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
  return (nextRows, options = {}) => {
    rows = nextRows;
    pagination = options.pagination;
    if (options.showLastPage) page = Math.max(1, Math.ceil(rows.length / size));
    update();
  };
}
export function refreshableTable(root) {
  let replaceRows;
  return spec => {
    if (replaceRows) replaceRows(spec.rows, spec);
    else replaceRows = attachTable(root, spec);
  };
}
export function createPollingRefresh(root, readAndRender, delay = 1000, initiallyActive = false) {
  let timer = null, pending = null, active = initiallyActive;
  let inViewport = typeof IntersectionObserver !== 'function', observer = null, watching = false;
  const canPoll = () => Boolean(root?.isConnected && inViewport && !globalThis.document?.hidden);
  function schedule() {
    if (!active || pending || timer !== null) return;
    startWatching();
    if (!canPoll()) return;
    timer = setTimeout(() => {
      timer = null;
      if (!canPoll()) return;
      // Keep the last result visible through a transient polling failure.
      void refresh().catch(() => {});
    }, typeof delay === 'function' ? delay() : delay);
  }
  const stopScheduledPoll = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const stopWatching = () => {
    if (!watching) return;
    watching = false;
    globalThis.document?.removeEventListener?.('visibilitychange', onVisibilityChange);
    observer?.disconnect?.();
    observer = null;
  };
  const onVisibilityChange = () => {
    if (!root?.isConnected) {
      stopScheduledPoll();
      stopWatching();
      return;
    }
    if (!active) { stopScheduledPoll(); stopWatching(); return; }
    if (canPoll()) schedule();
    else stopScheduledPoll();
  };
  function startWatching() {
    if (watching) return;
    watching = true;
    inViewport = typeof IntersectionObserver !== 'function';
    if (typeof IntersectionObserver === 'function' && root) observer = new IntersectionObserver(entries => {
      inViewport = Boolean(entries.some(entry => entry.target === root && entry.isIntersecting));
      onVisibilityChange();
    });
    observer?.observe(root);
    globalThis.document?.addEventListener?.('visibilitychange', onVisibilityChange);
  }
  if (active) startWatching();
  function refresh(request) {
    if (!root?.isConnected) return Promise.resolve();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    // A user action needs a fresh result, not a response already in flight.
    const next = (pending || Promise.resolve()).catch(() => {}).then(async () => {
      if (root.isConnected) active = Boolean(await readAndRender(request));
    }).finally(() => {
      if (pending === next) {
        pending = null;
        if (active) schedule();
        else stopWatching();
      }
    });
    pending = next;
    return next;
  }
  return refresh;
}
export const record = (row, cells, extra = {}) => ({ ...row, search: Object.values(row).filter(value => typeof value !== 'object').join(' '), cells, ...extra });
export const list = spec => {
  const inlineAction = spec.action && !spec.actionInHead;
  const headAction = inlineAction ? '' : spec.action;
  const tableSpec = inlineAction
    ? { ...spec, toolbarRight: [spec.toolbarRight, spec.action].filter(Boolean).join('') }
    : spec;
  return {
    body: (spec.intro || '') + pageHead(spec.title, headAction) + (spec.navigation || '') + (spec.afterNavigation || '') + `<div id="list" class="${spec.tableClass || ''}${spec.compactColumns ? ' compact-table' : ''}"></div>`,
    title: spec.title,
    mount: () => {
      const root = document.querySelector('#list');
      const replaceRows = attachTable(root, tableSpec);
      spec.afterMount?.(root, replaceRows);
    }
  };
};
export const view = (title, body, mount, mode) => ({ title, body, mount, mode });
export const filters = (name, label, options, value = '') => ({ name, label, options, value });
