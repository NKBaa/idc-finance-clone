import { accountTabs, api, attachTable, autoRenewHint, autoRenewLabel, autoRenewPolicy, copyTextSafe, createPollingRefresh, deliveryAwaitsScheduling, deliveryIsActive, deliveryProgressHtml, deploymentFailed, detailPageSize, dialog, filters, flash, instanceTraffic, instancesLink, list, localAction, loginStep, modal, orderBadge, paginateDeviceTables, passwordChangeMessage, record, refreshableTable, routeVersion, runAction, setupForm, snapshotSection, snapshotTable, submitBackgroundTask, ticketPriorityLabel, upstreamSystemLabel, view } from './app-core.js';
import { aId, alertBox, area, backupProgressHtml, btn, date, ddosGradeFromSnapshot, ddosGradeRow, e, empty, expiryDate, feedLink, field, fieldGroup, formatMoney, icon, info, ipv6RemovalNotice, input, jobProgressHtml, link, natEndpoint, openSerialTerminal, openVncConsole, pageHead, requestId, select, statusBadge, tabs, tile, zNoticeCard, zPanel, zPwdInputGroup, zSettingRow, zTipIcon } from './ui.js';
import { brand, brandName, clearSession, goTo, isAdmin, rerender, session, setSession } from './context.js';
import { withdrawModal } from './app-home.js';
import { imageGroup, matchOsIcon, osFamily, osIconImage, osName, osSelectHtml, resourceFields } from './catalog.js';
import { adminNav, periods } from './admin-nav.js';
import { t } from './i18n.js';
import { systemDiskQuote } from './disk-pricing.js';
import { nicAllocationMessages, nicAllocationProblem, nicBandwidthTotal } from './nic-allocation.js';
import { ipImportModalWithPool, resourceLimitsButton } from './app-admin.js';
import { mountInstanceWebsites } from './websites.js';
export async function ordersPage() {
  let orders = await api('/orders');
  const orderRow = row => record(row, [date(row.createdAt), aId(`/orders/order?id=${row.id}`, row.id), e(row.type),
    e(row.product.name), e(row.payment), deliveryProgressHtml(row) || orderBadge(row), formatMoney(row.total)], {
    choice: ({ '新订单': 'new', '续费订单': 'renew', '升降级订单': 'upgrade', '流量包订单': 'traffic', '充值订单': 'recharge' }[row.type] || 'manual'),
    search: `${row.id} ${row.product.name} ${row.type}`,
  });
  const isTracking = row => deliveryIsActive(row) || deliveryAwaitsScheduling(row);
  return list({
    title: '订单', tableClass: 'orders-table', patchCells: true,
    orderBy: { 0: row => Date.parse(row.createdAt), 1: row => row.id, 6: row => row.total },
    columns: ['下单时间','ID','类型','商品','支付方式','状态','总价'],
    compactColumns: ['time','id','detail','title','detail','status','amount'],
    choices: [['all','全部'],['new','新订单'],['renew','续费订单'],['upgrade','升降级订单'],['traffic','流量包订单'],['manual','人工订单'],['recharge','充值订单']],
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
export const rechargeChannel = value => ({ alipay: '支付宝', wxpay: '微信支付', qqpay: 'QQ 钱包' }[value] ?? value);
export const rechargeOrderPath = id => `/orders/order?id=${id}`;
export const rechargeCheckoutButton = row => btn('继续支付', 'secondary', `data-recharge-checkout="${row.id}"`);

export function openEpay(result) {
  if (!result.checkoutUrl) return goTo(rechargeOrderPath(result.order.id));
  const url = new URL(result.checkoutUrl);
  if (url.protocol !== 'https:') throw new Error('支付网关地址无效');
  location.assign(url.href);
}

export function rechargeModal(options) {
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
export function rechargeResult(row) {
  const paid = row.status === 'credited';
  const message = paid ? `充值 ${formatMoney(row.amount)} 已到账。` : '充值单等待易支付确认。如果已付款，请稍后刷新到账状态。';
  return tile(`充值订单 #${row.id}`, alertBox(message) + `<div class="action-row">${link(rechargeOrderPath(row.id), '查看订单', 'secondary')}${paid ? '' : btn('刷新状态', 'secondary', 'data-recharge-refresh')}</div>`);
}

export async function walletPage() {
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
  const summary = `<section class="wallet-hero">
    <div class="wallet-balance">
      <span class="summary-icon">${icon('wallet')}</span>
      <div><span class="muted">可用余额</span><strong>${formatMoney(data.balance)}</strong></div>
    </div>
    <div class="wallet-hero-actions">
      ${btn('提现', 'secondary', 'data-wallet-withdraw')}${btn('充值', 'primary', 'data-wallet-topup', 'plus')}
    </div>
  </section>`;
  const resultMarkup = result ? rechargeResult(result) : result === false ? alertBox('未找到该充值单，请从充值记录查看本人订单。') : '';
  const nav = tabs([['bill','账单','/wallet'],['balance','余额变动','/wallet?tab=balance'],['recharges','充值记录','/wallet?tab=recharges'],['withdrawals','提现记录','/wallet?tab=withdrawals']], tab);
  return view('钱包', `${pageHead('钱包')}${summary}${resultMarkup}${nav}<div id="wallet-list" class="compact-table ledger-table"></div>`, () => {
    const root = document.querySelector('#wallet-list');
    if (tab === 'withdrawals') attachTable(root, {
      compactColumns: ['time','title','amount','detail','status'],
      columns: ['申请时间','ID','金额','收款信息','状态'],
      rows: data.withdrawals.map(row => record(row, [date(row.createdAt), `#${row.id}`, formatMoney(row.amount), e(row.destination), statusBadge(row.status)])),
      emptyMarkup: empty('暂无提现记录')
    });
    else if (tab === 'recharges') attachTable(root, {
      columns: ['创建时间','订单 ID','金额','渠道','状态','到账时间'],
      compactColumns: ['time','id','amount','title','status','detail'],
      rows: recharges.map(row => record(row, [date(row.createdAt), aId(rechargeOrderPath(row.id), row.id), formatMoney(row.amount), e(rechargeChannel(row.channel)), statusBadge(row.status), date(row.paidAt)])),
      emptyMarkup: empty('暂无充值记录')
    });
    else {
      const balanceTab = tab === 'balance';
      const amountCell = row => `<strong class="${row.amount < 0 ? 'negative' : 'positive'}">${row.amount < 0 ? '-' : '+'}${formatMoney(Math.abs(row.amount))}</strong>`;
      attachTable(root, {
        columns: balanceTab ? ['变动时间','ID','类型','说明','金额','余额'] : ['交易时间','交易 ID','订单 ID','类型','支付方式','交易流水号','金额'],
        compactColumns: balanceTab ? ['time','id','title','detail','amount','detail']
          : ['time','id','detail','title','detail','detail','amount'],
        choices: balanceTab ? [] : [['all','全部'],['新订单','新订单'],['续费订单','续费订单'],['升降级订单','升降级订单'],['流量包订单','流量包订单'],['充值','充值订单']],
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
export async function logbookPage() {
  const rows = await api('/logbook');
  return list({ title: '日志', compactColumns: ['time','id','title','detail'], columns: ['创建时间','ID','描述','IP 地址'], rows: rows.map(row => record(row, [date(row.createdAt), `#${row.id}`, e(row.description), e(row.ip || '本地会话')])), placeholder: '输入关键字', emptyMarkup: empty('暂无日志') });
}
export const ipChangeStates = { pending:'待处理', approved:'已更换', rejected:'已拒绝', cancelled:'已取消' };
export const ipChangeBadge = row => statusBadge(row.status, ipChangeStates[row.status] ?? row.status);
export async function ipChangesPage() {
  const [changes, allInstances] = await Promise.all([api('/ip-changes'), api('/instances?kind=cloud')]);
  const instances = allInstances.filter(item => !(item.productId === 0 && item.deliveryMode === 'pve'));
  const rows = changes.map(row => record(row, [date(row.createdAt), e(row.requestNumber || `IP${String(row.id).padStart(6,'0')}`), e(row.instanceName || `#${row.instanceId}`), row.orderAccessible ? aId(`/orders/order?id=${row.orderId}`, row.orderId) : '—', ipChangeBadge(row), e(row.refundProgress || '—'), formatMoney(row.amount || 0)], { status: row.status, search: `${row.requestNumber} ${row.instanceName} ${row.orderId} ${row.status}` }));
  return list({
    title: '我的更换记录', tableClass: 'ip-changes-table', pageSize: 15,
    action: btn('申请更换 IP', instances.length ? 'primary' : 'secondary', 'data-new-ip-change', 'plus'),
    columns: ['申请时间','申请编号','云服务器','付款订单','申请状态','退款进度','金额'], rows,
    filters: [filters('status','申请状态',Object.entries(ipChangeStates), '')],
    emptyMarkup: empty('暂无数据'),
    afterMount: () => document.querySelector('[data-new-ip-change]')?.addEventListener('click', () => {
      if (!instances.length) { flash('暂无可申请实例，请先订购云服务器', true); return; }
      modal('申请更换 IP', field('云服务器', select('instanceId', instances.map(item => [item.id, `${item.name} #${item.id}${item.ip ? ` · ${item.ip}` : ''}`]), instances[0].id)) + input('requestId', { type: 'hidden', value: requestId(), minlength: 12, required: true }), '提交申请', async values => {
        const payload = { instanceId: Number(values.instanceId), requestId: values.requestId };
        submitBackgroundTask(() => api('/ip-changes', 'POST', payload), {
          success: 'IP 更换申请已提交', failure: 'IP 更换申请提交失败，请检查申请记录',
        });
      });
    })
  });
}
export async function noticesPage() {
  const notices = await api('/notices');
  const active = new URLSearchParams(location.search).get('category') || 'security';
  const rows = notices.filter(row => row.category === active);
  return view('公告', `${pageHead('公告')}${tabs([['security','安全公告','/notices?category=security'],['service','服务公告','/notices?category=service']], active)}<div class="notice-feed">${rows.length ? rows.map(row => feedLink(`/notices/notice?id=${row.id}`, row.title, date(row.createdAt))).join('') : empty('暂无公告')}</div>`);
}
export async function transferPage() {
  const data = await api('/transfers');
  const active = new URLSearchParams(location.search).get('tab') || 'available';
  const available = active === 'available';
  const incoming = row => row.recipientId === session.user.id && row.status === 'pending';
  const rows = result => available ? result.availableInstances.map(row => record(row, [
    `#${row.id}`, e(row.name), e(row.ip || '待分配'), formatMoney(row.monthlyPrice), expiryDate(row.expiresAt),
    btn('转移', 'text-btn', `data-start-transfer="${row.id}" data-transfer-name="${e(row.name)}"`),
  ])) : result.transfers.filter(row => active !== 'incoming' || incoming(row)).map(row => {
    const decision = action => `data-transfer-id="${row.id}" data-decision="${action}"`;
    const label = row.status === 'processing' ? transferPhaseLabel(row.phase)
      : ({ review: '待核对', failed: '转移失败' })[row.status];
    const note = row.status === 'pending' && row.mode === 'legacy' ? '旧版申请，请取消或拒绝后重新发起' : row.error;
    return record(row, [
      `#${row.instanceId}`, e(row.name), statusBadge(row.status, label) + (note ? `<small>${e(note)}</small>` : ''), date(row.createdAt),
      incoming(row) ? (row.mode === 'rebuild' ? btn('接收', 'text-btn', decision('accept')) : '') + btn('拒绝', 'text-btn', decision('reject'))
        : row.status === 'pending' ? btn('取消', 'text-btn', decision('cancel')) : '—',
    ]);
  });
  const codeBanner = `<div class="transfer-code-bar"><div class="transfer-code-left">${icon('info')}<span class="muted">您的转移码</span><code class="transfer-code-pill">${e(data.code)}</code></div><div class="transfer-code-actions">${btn('复制转移码', 'secondary', 'data-copy-code', 'copy')}</div></div>`;
  return view('实例转移', `${pageHead('实例转移')}${tabs([['available','可转移实例','/transfer'],['incoming','待接收实例','/transfer?tab=incoming'],['history','转移记录','/transfer?tab=history']], active)}${codeBanner}<div id="transfer-list"></div>`, () => {
    const root = document.querySelector('#transfer-list');
    const replaceRows = attachTable(root, { columns: available ? ['ID','实例名称','IP地址','续费价格','到期时间','操作'] : ['ID','实例名称','状态','提交时间','操作'], rows: rows(data), emptyMarkup:empty(available?'暂无可转移实例':'暂无转移记录') });
    const processing = result => result.transfers.some(row => row.status === 'processing');
    if (active !== 'incoming' && processing(data)) {
      const refresh = createPollingRefresh(root, async () => {
        const next = await api('/transfers');
        if (root.isConnected) replaceRows(rows(next));
        return processing(next);
      }, 3000, true);
      void refresh().catch(() => {});
    }
    document.querySelector('[data-copy-code]').addEventListener('click', async () => {await copyTextSafe(data.code, '转移码已复制');});
  });
}
export function transferPhaseLabel(phase) {
  return ({ queued: '等待重建', preparing_template: '准备系统模板', creating: '创建新虚拟机', switching: '切换到新虚拟机',
    cleaning: '清理旧快照和备份', deleting: '确认旧虚拟机销毁', rolling_back: '恢复源虚拟机',
    completed: '已完成', failed: '转移失败' })[phase] || '转移中';
}
export function usernameField(value, optional = false) {
  return field(optional ? '用户名（选填）' : '用户名', input('username', {
    value, minlength: 3, maxlength: 32,
    placeholder: optional ? '3–32 位字母、数字或 . _ -' : '3–32 个字母、数字、点、下划线或连字符',
    autocomplete: 'username',
  }));
}
export async function loadTurnstileScript() {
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

export async function oauthCallbackPage(provider, params) {
  const errDesc = params.get('error_description') || params.get('error');
  if (errDesc) {
    return view('登录失败', `<div class="auth-card"><h1>第三方登录取消或失败</h1><p class="muted" style="margin:12px 0">${e(errDesc)}</p>${link('/login', '返回登录', 'primary', 'back')}</div>`, null, 'auth');
  }
  const payload = Object.fromEntries(params.entries());
  try {
    const result = await api(`/oauth/${encodeURIComponent(provider)}/callback`, 'POST', payload);
    if (result.requiresTotp) {
      loginStep.current = { totp: result };
      history.replaceState({}, '', '/login');
      return authPage(false);
    }
    setSession(result);
    const destination = sessionStorage.getItem('idc-return');
    sessionStorage.removeItem('idc-return');
    const target = destination?.startsWith('/') && !destination.startsWith('//') ? destination : (isAdmin(session.user) ? '/admin' : '/');
    history.replaceState({}, '', target);
    setTimeout(() => rerender(), 0);
    return view('登录成功', '<div class="auth-card"><p class="muted">正在跳转控制台…</p></div>', null, 'auth');
  } catch (err) {
    return view('登录失败', `<div class="auth-card"><h1>OAuth 登录失败</h1><p class="form-error" style="margin:12px 0">${e(err.message)}</p>${link('/login', '返回登录', 'primary', 'back')}</div>`, null, 'auth');
  }
}

export function readInjectedAuthOptions() {
  try {
    const raw = document.querySelector('meta[name="idc-auth-options"]')?.getAttribute?.('content');
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
export function authPage(register = false) {
  const authOpts = session.authOptions || readInjectedAuthOptions() || {
    passwordLoginEnabled: true, registrationEnabled: true, passwordRegistrationEnabled: true,
    turnstileEnabled: false, turnstileSiteKey: '', oauthProviders: [],
  };
  const { challenge, totp, account: previousAccount, message } = (register ? {} : loginStep.current);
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
        window.turnstile.rerender(widget, {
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
        flash(err.message, true, button);
        button.disabled = false;
      }
    }));
    if (step) {
      document.querySelector('#auth-form [name="code"]')?.focus();
      document.querySelector('[data-login-back]')?.addEventListener('click', async () => {
        if (document.querySelector('#auth-form [type="submit"]')?.disabled) return;
        loginStep.current = { account: previousAccount };
        await rerender();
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
          if (!['LOGIN_EMAIL_CODE_EXPIRED', 'TOTP_CHALLENGE_EXPIRED'].includes(error.code)) throw error;
          if (version !== routeVersion) return;
          loginStep.current = { account: previousAccount, message: error.message };
          return rerender();
        }
      } else {
        if (register && !values.username?.trim()) delete values.username;
        if (turnstileBox) values.turnstileToken = turnstileToken;
        result = await api(register ? '/register' : '/login', 'POST', values);
        if (result.requiresEmailVerification) {
          if (version !== routeVersion) return;
          loginStep.current = { challenge: result, account: values.account };
          return rerender();
        }
        if (result.requiresLogin) {
          if (version !== routeVersion) return;
          loginStep.current = { account: values.email };
          await goTo('/login');
          flash('账户已创建，请登录并完成邮箱验证');
          return;
        }
      }
      if (result.requiresTotp) {
        if (version !== routeVersion) return;
        loginStep.current = { totp: result, account: step ? previousAccount : values.account };
        return rerender();
      }
      loginStep.current = {};
      setSession(result);
      const destination = sessionStorage.getItem('idc-return');
      sessionStorage.removeItem('idc-return');
      if (session.user.mustChangePassword) return rerender();
      await goTo(destination?.startsWith('/') && !destination.startsWith('//') ? destination : '/');
    });
  }, 'auth');
}
export function changePasswordPage() {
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
      setSession(await api('/account/password', 'POST', { currentPassword: values.currentPassword, password: values.password }));
    } catch (error) {
      if (error.status !== 401) throw error;
      clearSession();
      return rerender();
    }
    history.replaceState({}, '', '/admin');
    await rerender();
  }), 'auth');
}
export async function accountPage() {
  const user = await api('/account');
  const active = new URLSearchParams(location.search).get('tab') || 'profile';
  if (active === 'email') return accountEmailPage(user);
  if (active === 'realname') return accountRealnamePage();
  if (active === 'totp') return accountTotpPage(user);
  const isPass = active === 'password';
  const title = isPass ? '密码' : '资料';
  const roleLabel = user.role === 'admin' ? '管理员' : '普通账户';
  const countries = [...new Set([user.country, '中国香港', '中国大陆', '中国台湾', '日本', '新加坡', '美国', '德国', '英国', '澳大利亚', '加拿大', '其他'].filter(Boolean))];
  const socialEnabled = user.features?.telegramLinking === true;
  const socialSection = socialEnabled || user.telegram
    ? `<div class="section-label social-label">社交账户（可选）</div><div class="social-account"><div><strong>Telegram</strong><small>${user.telegram ? `已关联 ${e(user.telegram)}` : '未关联'}</small></div>${socialEnabled || user.telegram ? btn(user.telegram ? '取消关联' : '关联', 'secondary', 'data-telegram') : ''}</div><p class="muted">${socialEnabled ? '可按需绑定 Telegram 用户名，用于联系与工单沟通备注。' : '当前平台已关闭新增社交账户关联，仅保留已有绑定供取消。'}</p>`
    : '';
  const profileControls = `<div class="profile-fields">
    ${field('姓名', input('name', { value: user.name, required: true }))}
    ${!user.email && user.username === 'admin' ? info([['用户名', e(user.username)]]) : usernameField(user.username)}
    ${field('组织机构名称', input('organization', { value: user.organization }))}
    ${field('国家/地区', select('country', countries, user.country, '选择国家/地区'))}
    ${field('地址', input('address', { value: user.address }))}
  </div>${socialSection}`;
  const controls = isPass ? `<div class="password-fields">
    ${field('当前密码', input('currentPassword', { type: 'password', autocomplete: 'current-password', required: true }))}
    ${field('新密码', input('password', { type: 'password', autocomplete: 'new-password', required: true, minlength: 12 }))}
    ${field('确认新密码', input('confirm', { type: 'password', autocomplete: 'new-password', required: true, minlength: 12 }))}
  </div>` : profileControls;
  return view('账户管理', `<div class="z-account-container">${pageHead('账户管理')}${tabs(accountTabs, active)}
    <form class="form-card" id="account-form" method="post">
      <div class="section-heading"><h2>${title}</h2><span class="badge">${roleLabel}</span></div>
      ${controls}
      <div class="form-actions">${link('/', '取消', 'secondary')}<button class="btn primary" type="submit">保存变更</button></div>
      <p class="form-error" role="alert"></p>
    </form></div>`, () => {
    setupForm('#account-form', async values => {
      if (isPass) {
        if (values.confirm !== values.password) throw new Error('两次输入的密码不一致');
        setSession(await api('/account/password', 'POST', { currentPassword: values.currentPassword, password: values.password }));
      } else {
        if (!values.username?.trim() && !user.username) delete values.username;
        session.user = await api('/account', 'PATCH', values);
      }
      flash('已保存'); await rerender();
    });
    document.querySelector('[data-telegram]')?.addEventListener('click', () => {
      if (user.telegram) {
        modal('取消 Telegram 关联', '<p>取消后需要重新关联才能使用快捷登录。</p>', '取消关联', () => submitBackgroundTask(async () => {
          session.user = await api('/account', 'PATCH', { telegram: '' });
        }, { success: 'Telegram 已取消关联', failure: 'Telegram 取消关联失败，请检查账户设置' }));
      } else {
        modal('关联 Telegram', field('Telegram 用户名', input('telegram', { placeholder: '@username', required: true, maxlength: 64 })), '保存', values => submitBackgroundTask(async () => {
          session.user = await api('/account', 'PATCH', { telegram: values.telegram });
        }, { success: 'Telegram 已关联', failure: 'Telegram 关联失败，请检查账户设置' }));
      }
    });
  });
}
export const emailPasswordField = () => field('当前密码', input('currentPassword', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }));
async function accountRealnamePage() {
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
  return view('账户管理', `<div class="z-account-container">${pageHead('账户管理')}${tabs(accountTabs, 'realname')}<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>实名认证</h2></div>${zPanel([['认证状态', status], ...detailsRows])}${form}</section></div></div>`, () => {
    setupForm('#realname-form', async values => { await api('/account/realname', 'POST', values); flash('实名资料已提交'); await rerender(); });
    document.querySelector('[data-realname-external]')?.addEventListener('click', () => modal('渠道实名认证', field('姓名', input('name',{required:true})) + field('身份证号', input('idNumber',{required:true,maxlength:18})), '发起认证', async values => { const task = await api('/account/realname/verify','POST',{...values,returnUrl:location.href}); dialog.close(); if (task.verifyUrl) window.open(task.verifyUrl,'_blank','noopener'); flash('认证任务已创建'); await rerender(); }));
    document.querySelector('[data-realname-query]')?.addEventListener('click', async () => { const result = await api('/account/realname/verify/query','POST',{}); flash(result.message || `认证状态：${result.status}`); await rerender(); });
  });
}
async function accountTotpPage(user) {
  const enabled = user.totpEnabled === true;
  const action = enabled ? btn('关闭两步验证', 'secondary danger', 'data-totp-disable') : btn('设置两步验证', 'primary', 'data-totp-setup');
  return view('账户管理', `<div class="z-account-container">${pageHead('账户管理')}${tabs(accountTabs, 'totp')}<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>两步验证</h2></div>${zPanel([['当前状态', statusBadge(enabled ? 'active' : 'pending', enabled ? '已启用' : '未启用')], ['操作', `<div class="action-row" style="margin-top:0">${action}</div>`]])}</section></div></div>`, () => {
    document.querySelector('[data-totp-setup]')?.addEventListener('click', async () => {
      const setup = await api('/account/totp/setup', 'POST', {});
      modal('设置两步验证', info([['密钥', `<code>${e(setup.secret)}</code>`],['配置地址', `<code class="break-all">${e(setup.otpauth)}</code>`]]) + alertBox('请将密钥或配置地址添加到身份验证器，然后输入当前 6 位验证码。') + field('验证码', input('code', { inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: 6, required: true })), '启用', async values => {
        await api('/account/totp/enable', 'POST', { code: values.code }); dialog.close(); flash('两步验证已启用'); await rerender();
      });
    });
    document.querySelector('[data-totp-disable]')?.addEventListener('click', () => modal('关闭两步验证', alertBox('关闭后登录将不再要求动态验证码。') + field('当前验证码', input('code', { inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: 6, required: true })), '确认关闭', async values => {
      await api('/account/totp/disable', 'POST', { code: values.code }); dialog.close(); flash('两步验证已关闭'); await rerender();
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
  return view('账户管理', `<div class="z-account-container">${pageHead('账户管理')}${tabs(accountTabs, 'email')}<form class="form-card narrow" id="email-preferences" method="post"><div class="section-heading"><div class="section-label">邮箱</div>${state}</div>${info([['邮箱地址', e(user.email || '—')]])}${notice}${actions}${unbindHint}<div class="section-label social-label">邮件通知</div><label class="check switch-check"><input type="checkbox" name="emailNotifications" ${user.emailNotifications !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>接收业务通知</span></label><div class="form-actions"><button class="btn primary" type="submit">保存通知偏好</button></div><p class="form-error" role="alert"></p></form></div>`, () => {
    setupForm('#email-preferences', async (_values, form) => {
      session.user = await api('/account', 'PATCH', { emailNotifications: form.elements.emailNotifications.checked });
      flash('通知偏好已保存'); await rerender();
    });
    document.querySelector('[data-manage-email]')?.addEventListener('click', () => accountEmailModal(user, { ...smtp, enabled: verificationRequired }));
    document.querySelector('[data-unbind-email]')?.addEventListener('click', () => modal('解绑邮箱', alertBox('解绑后请使用用户名登录，邮件通知将暂停。') + emailPasswordField(), '确认解绑', values => submitBackgroundTask(async () => {
      session.user = await api('/account', 'PATCH', { email: '', currentPassword: values.currentPassword });
    }, { success: '邮箱已解绑', failure: '邮箱解绑失败，请检查账户设置' })));
  });
}
function accountEmailModal(user, smtp) {
  const addressField = field('邮箱地址', input('email', { type: 'email', value: user.email || '', placeholder: 'name@example.com', required: true, maxlength: 254, autocomplete: 'email' }));
  modal(user.email ? '验证或更换邮箱' : '绑定邮箱', addressField + (smtp.enabled ? emailPasswordField() : ''), smtp.enabled ? '发送验证码' : '保存邮箱', async values => {
    if (!smtp.enabled) {
      session.user = await api('/account', 'PATCH', { email: values.email });
      dialog.close(); flash('邮箱已保存'); await rerender();
      return;
    }
    const email = values.email.trim().toLowerCase();
    const { resendAfter } = await api('/account/email/verification/request', 'POST', { email, currentPassword: values.currentPassword });
    modal('确认邮箱验证码', info([['邮箱地址', e(email)]]) + `<p class="muted">请在 10 分钟内输入验证码。${resendAfter} 秒后可重新获取。</p>` + field('六位验证码', input('code', { minlength: 6, maxlength: 6, autocomplete: 'one-time-code', required: true })), '验证邮箱', async ({ code }) => {
      session.user = await api('/account/email/verification/confirm', 'POST', { email, code: code.trim() });
      dialog.close(); flash('邮箱已验证'); await rerender();
    });
  });
}
export const productBlock = (title, body) => `<section class="product-block"><h2>${title}</h2>${body}</section>`;
export async function productsIndexPage() {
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
      return `<a class="featured-plan" href="${e(href)}"><div class="featured-plan-top"><strong>${e(p.name)}</strong><span class="badge">${e(p.region)}</span></div><small class="muted">${e(p.family)} · ${p.cpu} vCPU / ${p.memory}GB / ${p.disk}GB</small><div class="featured-plan-meta"><span>${p.bandwidth}Mbps · ${e(trafficText)}</span><b>${formatMoney(p.monthlyPrice)}<small>${p.billingMode === 'dynamic' ? ' / 月起' : '/月'}</small></b></div></a>`;
    }).join('')}</div></section>` : '',
  ].join('');
  return view('产品与服务', `<div class="product-container products-hub">${cardsHtml}</div>`, null, 'product');
}
export async function dedicatedCatalog() {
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
      summary.innerHTML = `<div class="dedicated-selected"><strong>${e(selected.name)}</strong><small>${e(selected.region)} · ${e(selected.family)}</small></div><dl class="info-grid"><dt>CPU</dt><dd>${e(selected.cpuModel || selected.cpuVendor || '未指定')} · ${selected.cpu} 核</dd><dt>加速频率</dt><dd>${e(selected.cpuFrequency || '—')}</dd><dt>内存</dt><dd>${selected.memory} GB</dd><dt>SSD</dt><dd>${selected.ssd ? `${selected.ssd} GB` : '—'}</dd><dt>HDD</dt><dd>${selected.hdd ? `${selected.hdd} GB` : '—'}</dd><dt>流量</dt><dd>${selected.traffic} GB</dd><dt>带宽</dt><dd>${selected.bandwidth} Mbps</dd><dt>交付</dt><dd>${e(selected.deliveryTime || '—')}</dd><dt>价格</dt><dd>${formatMoney(selected.monthlyPrice)} / 月</dd></dl>${selected.stock ? link(`/products/dedicated-server/configure?id=${selected.id}`, '立即订购', 'primary', 'cart') : statusBadge('pending','库存不足')}`;
    }
    function renderResults(matches) {
      results.querySelector('h2').textContent = `${matches.length} 款机型`;
      results.querySelector('.dedicated-items').innerHTML = matches.length ? matches.map(product => `<button class="dedicated-card ${selected?.id === product.id ? 'selected' : ''}" type="button" data-dedicated-product="${product.id}" ${product.stock ? '' : 'disabled'}><div class="dedicated-card-head"><strong>${e(product.name)}</strong>${product.stock ? statusBadge('active','可订购') : statusBadge('pending','库存不足')}</div><p class="muted">${e(product.description || '按需选择线路与配置。')}</p><div class="dedicated-card-specs"><span>${e(product.cpuModel || product.cpuVendor || 'CPU')} ${product.cpu} 核</span>${product.cpuFrequency ? `<span>${e(product.cpuFrequency)}</span>` : ''}<span>内存 ${product.memory} GB</span>${product.ssd ? `<span>SSD ${product.ssd} GB</span>` : ''}${product.hdd ? `<span>HDD ${product.hdd} GB</span>` : ''}<span>流量 ${product.traffic} GB</span></div><div class="dedicated-card-foot"><strong>${formatMoney(product.monthlyPrice)} / 月</strong><small>${e(product.deliveryTime || `${product.region} · ${product.family}`)}</small></div></button>`).join('') : empty('暂无可订购产品','','','server');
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
export const cvmFlag = (() => {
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
export async function productPage(kind, { adminCheckout = false } = {}) {
  const cloud = kind === 'cloud';
  const purchaseRoute = location.pathname + location.search;
  const [catalog, securityGroups] = adminCheckout
    ? [await api('/admin/pve/checkout-options'), null]
    : await Promise.all([api(`/products?kind=${kind}`), session.user ? api('/security/groups').catch(() => []) : Promise.resolve([])]);
  let sgList = adminCheckout ? catalog.groups || [] : Array.isArray(securityGroups) ? securityGroups : [];
  const checkoutUsers = adminCheckout ? catalog.users || [] : [];
  const selection = Number(new URLSearchParams(location.search).get('id'));
  const products = adminCheckout ? catalog.products || [] : cloud ? catalog : catalog.filter(product => product.id === selection);
  const title = adminCheckout ? '按购买流程创建虚拟机' : cloud ? '创建云服务器实例' : '物理服务器';
  const regions = [...new Set(products.map(p => p.region))];
  const families = [...new Set(products.map(p => p.family))];
  const restored = !adminCheckout && purchaseReturnDraft?.path === purchaseRoute ? purchaseReturnDraft : null;
  if (!adminCheckout) purchaseReturnDraft = undefined;
  const initialProduct = products.find(p => p.id === (restored?.productId ?? selection)) || products.find(p => p.stock > 0) || products[0];
  let region = initialProduct?.region || '', family = initialProduct?.family || '', chosen = null, image = '', months = 1, quantity = 1, hostname = '', agree = false, autoRenew = false;
  let accessPassword = '', passwordVisible = false, appliedCoupon = null, couponMessage = '', couponError = false;
  let couponOpen = !adminCheckout && cloud, couponDraft = '', dataDiskOpen = false, mobileOpen = false;
  let checkoutOwnerId = adminCheckout ? String(session.user?.id || checkoutUsers[0]?.id || '') : '';
  let expiryMode = 'fixed', groupRequest = 0, loadingGroups = false, groupError = '';
  const maxQuantity = adminCheckout ? 10 : 20;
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
    return { productId: chosen?.id, months: expiryMode === 'permanent' ? 1 : months, quantity, image, ...(dynamic() ? { config: { ...config } } : {}), options: { ...restOpts, ...(options.securityGroup && securityGroupId ? { securityGroupId: Number(securityGroupId) } : {}) } };
  };
  const quoteSignature = () => JSON.stringify(quoteInput());
  const checkoutOsName = image => {
    const names = chosen?.checkout?.imageOsNames;
    return names && Object.hasOwn(names, image) ? names[image] : image;
  };
  const checkoutImageGroup = image => imageGroup(checkoutOsName(image));
  const setProduct = product => {
    chosen = product;
    image = chosen?.images[0] || '';
    group = checkoutImageGroup(image);
    config = Object.fromEntries(resourceFields.map(([key]) => [key, chosen?.[key]]));
    options = { dataDisk: 0, ipv4: 1, ipv6: 0, securityGroup: false, securityGroupId: sgList[0]?.id ?? null, discountCode: options.discountCode };
    dataDiskOpen = false;
    accessPassword = '';
    passwordVisible = false;
  };
  const resourceText = key => {
    if (!chosen || !Number.isSafeInteger(config[key])) return '—';
    return key === 'traffic' && config.traffic === 0 ? '不限流量' : `${config[key]}${resourceFields.find(([id]) => id === key)[2]}`;
  };
  const specText = () => chosen && Number.isSafeInteger(config.cpu) && Number.isSafeInteger(config.memory) ? `${config.cpu}vCPU | ${config.memory}GB` : '—';
  const productTrafficText = product => {
    const rule = product.resources?.traffic;
    if (rule && (rule.min < rule.max || (rule.allowUnlimited && rule.max > 0))) return '流量可选';
    return product.traffic ? `含 ${product.traffic}GB 流量` : '不限流量';
  };
  const validResourceAmount = ({ min, max, step, choices }, amount) =>
    Number.isSafeInteger(amount) && amount >= min && amount <= max &&
    (choices ? choices.includes(amount) : (amount - min) % step === 0);
  const estimate = () => {
    if (!chosen || !Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) return '—';
    let price = chosen.monthlyPrice;
    if (chosen.billingMode === 'dynamic') for (const [key] of resourceFields) {
      const rule = chosen.resources[key], amount = config[key];
      if (key === 'traffic' && amount === 0 && rule.allowUnlimited) continue;
      if (!validResourceAmount(rule, amount)) return '—';
      price += (amount - rule.min) * rule.unitPrice;
    }
    price += optionMonthly();
    if (appliedCoupon?.signature === quoteSignature()) price = appliedCoupon.quote.monthlyPrice;
    return formatMoney(price * (expiryMode === 'permanent' ? 1 : months) * quantity);
  };
  const memoryChoicesPerRange = 1024;
  const resourceForm = fields => fields.map(([key,label,unit]) => {
    const { min, max, step, choices, allowUnlimited } = chosen.resources[key];
    const count = (max - min) / step + 1;
    if (key === 'cpu' || key === 'memory') {
      const name = `config-${key}`;
      const current = config[key];
      // Split unusually large ranges into blocks so every configured value stays selectable.
      const grouped = key === 'memory' && !choices && count > memoryChoicesPerRange;
      const blockSize = memoryChoicesPerRange * step;
      const start = grouped ? min + Math.floor((current - min) / blockSize) * blockSize : min;
      const size = grouped ? Math.min(memoryChoicesPerRange, (max - start) / step + 1) : count;
      const values = choices || Array.from({ length: size }, (_, i) => start + step * i);
      const buttons = values.map(value => {
        const selected = current === value;
        return btn(`${value}${unit}`, `option ${selected ? 'selected' : ''}`, `data-resource="${key}" data-resource-value="${value}" aria-pressed="${selected}"`);
      }).join('');
      const control = fieldGroup(label, `<div class="option-row cvm-compute-options">${buttons}</div>`);
      if (!grouped) return control;
      const ranges = Array.from({ length: Math.ceil(count / memoryChoicesPerRange) }, (_, i) => {
        const first = min + blockSize * i;
        const last = Math.min(max, first + blockSize - step);
        return [first, first === last ? `${first} ${unit}` : `${first}–${last} ${unit}`];
      });
      const rangeName = `${name}-range`;
      return field('内存范围', select(rangeName, ranges, start, '', { id: rangeName })) + control;
    }
    const values = choices || (key !== 'disk' && count <= 8 ? Array.from({length:count}, (_, i) => min + step * i) : null);
    if (values) {
      const trafficValues = key === 'traffic' && allowUnlimited && min > 0 ? [0, ...values] : values;
      const options = trafficValues.map(value => {
        const selected = config[key] === value;
        return btn(key === 'traffic' && value === 0 ? '无限' : `${value}${unit}`, `option ${selected ? 'selected' : ''}`, `data-resource="${key}" data-resource-value="${value}" aria-pressed="${selected}"`);
      }).join('');
      return fieldGroup(label, `<div class="option-row">${options}</div>`);
    }
    if (key === 'traffic') {
      const canChooseUnlimited = min === 0 || allowUnlimited;
      const unlimited = canChooseUnlimited && config.traffic === 0;
      const minimum = min || step;
      const current = unlimited ? minimum : config.traffic;
      return fieldGroup(label, `<div class="cvm-traffic-inputs">
        ${canChooseUnlimited ? field('配额类型', select('config-traffic-mode', [['limited', '限额'], ['unlimited', '无限']], unlimited ? 'unlimited' : 'limited', '', { id: 'config-traffic-mode' })) : ''}
        <fieldset data-traffic-limit ${unlimited ? 'hidden disabled' : ''}>
          ${field('配额（GB）', input('config-traffic', { type: 'number', value: current, min: minimum, max, step, required: true }))}
          ${max > minimum ? `<input type="range" aria-label="流量配额（GB）" data-resource-slider="traffic" min="${minimum}" max="${max}" step="${step}" value="${current}">` : ''}
        </fieldset></div>`);
    }
    const number = input(`config-${key}`, { type:'number', value:config[key], min, max, step, required:true });
    if (key !== 'disk') return fieldGroup(label, field(`${label}（${unit}）`, number));

    const slider = max > min ? `<input type="range" aria-label="调整系统盘" data-resource-slider="disk" min="${min}" max="${max}" step="${step}" value="${config.disk}">` : '';
    const size = `<label class="cvm-resource-size"><span class="sr-only">系统盘容量</span>${number}<span>${e(unit)}</span></label>`;
    return fieldGroup(label, `<div class="cvm-compute-resource"><div class="cvm-disk-head"><strong>系统盘存储</strong>${size}</div>${slider}</div>`);
  }).join('');
  const optionChoices = (key, values, unit = '', labels = {}) => values.map(value => {
    const selected = options[key] === value;
    return btn(labels[value] ?? `${value}${unit}`, `option ${selected ? 'selected' : ''}`, `data-option="${key}" data-option-value="${value}" aria-pressed="${selected}"`);
  }).join('');
  return view(title, `<div class="product-container${cloud ? ' cvm-purchase' : ''}">${pageHead(title, adminCheckout ? link('/admin/vms', '返回虚拟机列表', 'secondary', 'back') : '')}<div id="product-config"></div></div>`, () => {
    const root = document.querySelector('#product-config');
    let groups = [];
    function updateSummary() {
      root.querySelector('[data-summary-spec]').textContent = chosen && cloud ? `${familyTitle(chosen.family)} | ${specText()}` : specText();
      root.querySelector('[data-summary-disk]').textContent = chosen && cloud ? `SSD | ${resourceText('disk')}` : resourceText('disk');
      root.querySelector('[data-summary-bandwidth]').textContent = resourceText('bandwidth');
      root.querySelector('[data-summary-traffic]').textContent = resourceText('traffic');
      const billing = root.querySelector('[data-billing-mode]');
      if (billing) billing.textContent = config.traffic === 0 ? '不限流量' : config.traffic > 0 ? '按流量配额计费' : '—';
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
      root.querySelector('[data-quantity-step="1"]').disabled = quantity >= maxQuantity;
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
      const catalog = currentFilter.map(p => `<button type="button" class="product-option ${chosen?.id === p.id ? 'selected' : ''}" data-product="${p.id}" aria-pressed="${chosen?.id === p.id}" ${p.stock > 0 ? '' : 'disabled'}><span class="product-option-body">
        <strong class="product-option-heading">${e(p.name)}</strong>
        <span class="product-option-copy"><span>${e(p.description || `${regionLabel(p.region)} · ${familyTitle(p.family)}`)}</span><small>${icon('server')} ${e([p.cpuModel || p.cpuVendor, p.cpuFrequency].filter(Boolean).join(' ') || `${p.cpu} vCPU | ${p.memory} GB`)}</small></span>
        <span class="product-option-price"><strong>${formatMoney(p.monthlyPrice)}${p.billingMode === 'dynamic' ? '<small> 起</small>' : ''}</strong><small>${productTrafficText(p)}</small></span>
      </span>${p.stock > 0 ? '' : '<span class="product-sold-out">库存不足</span>'}</button>`).join('');
      groups = [...new Set((chosen?.images || []).map(checkoutImageGroup))];
      const images = (chosen?.images || []).filter(name => checkoutImageGroup(name) === group);
      const imageOptions = groups.map((name, i) => {
        const osIcon = matchOsIcon(name);
        const graphic = osIcon ? osIconImage(osIcon, 42, 'cvm-os') : `<span class="cvm-os cvm-os-fallback" aria-hidden="true">${icon('desktop')}</span>`;
        return card('image-group', name, i, name === group, graphic);
      }).join('');
      const imageControls = !groups.length ? '<p class="muted">该商品暂无可用系统模板</p>' :
        fieldGroup('镜像', `<div class="cvm-choice-grid image-options">${imageOptions}</div>`) + field('版本', select('image', images, image));
      const summaryValue = (key, value = '—') => `<span data-summary-${key}>${value}</span>`;
      const summary = info([
        ['线路', e(regionLabel(chosen?.region))], ['规格', summaryValue('spec')], ['镜像', summaryValue('image', e(image || '—'))],
        ...(chosen?.cpuModel ? [['CPU 型号', e(chosen.cpuModel)]] : []),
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
          <div class="cvm-sg-picker" data-sg-picker ${options.securityGroup || (session.user && !sgList.length) ? '' : 'hidden'}>
            ${!session.user
              ? '<small class="muted">请先 <a href="/login">登录</a> 后选择已有安全组，或在开通后于控制台绑定。</small>'
              : `<div class="cvm-sg-select-row">${select('securityGroupId', sgList.map(g => [String(g.id), `${g.name} (${g.ruleCount ?? g.rules?.length ?? 0} 条规则)`]), String(options.securityGroupId || sgList[0]?.id || ''), '', { ariaLabel: t('选择安全组') })}${adminCheckout || !sgList.length ? '' : link('/security/groups', '管理安全组', 'secondary', 'external')}</div>`}
          </div>
        </div>`);
      const passwordAvailable = chosen?.checkout?.passwordImages?.includes(image);
      if (passwordAvailable && !accessPassword) accessPassword = newPassword();
      const windowsImage = osFamily(osName(checkoutOsName(image)))?.asset === 'Windows';
      const passwordField = passwordAvailable ? `<div class="field"><label for="cvm-password">登录密码</label><div class="purchase-password"><input id="cvm-password" name="initialPassword" type="${passwordVisible ? 'text' : 'password'}" placeholder="输入密码" minlength="12" maxlength="64" autocomplete="new-password" required><button class="btn secondary" type="button" data-password-visibility aria-label="${passwordVisible ? '隐藏密码' : '显示密码'}">${icon('eye')}</button><button class="btn primary" type="button" data-password-generate>自动生成密码</button></div><small>${windowsImage ? 'Administrator · 12–64 位，至少含大写字母、小写字母、数字、符号中的三类' : 'root · 12–64 位可见 ASCII 字符'}</small></div>` : '';
      const resources = keys => dynamic() ? resourceForm(keys) : keys.map(([key,label]) => fieldGroup(label, `<div class="option-row"><span class="btn option selected cvm-static-option">${resourceText(key)}</span></div>`)).join('');
      const emptyCatalog = empty('暂无可订购产品', '', '', 'server');
      root.innerHTML = `<form class="product-grid" id="buy-form">
        <div class="product-main">
          ${adminCheckout ? productBlock('开通对象', field('归属用户', select('checkoutOwnerId', checkoutUsers.map(user => [String(user.id), `${user.name}${user.email ? ' · ' + user.email : ''}`]), checkoutOwnerId, '', { id: 'admin-checkout-owner', required: true }))) : ''}
          ${productBlock(cloud ? '选择线路' : '选择产品', products.length ? fieldGroup('区域', `<div class="cvm-route-options">${regionBtns}</div>`) +
            fieldGroup('类型', `<div class="cvm-route-options">${familyBtns}</div>`) +
            (cloud && chosen ? '<div class="billing-card"><span>计费方式</span><strong data-billing-mode></strong></div>' : '') +
            fieldGroup('产品', `<div class="catalog">${catalog}</div>`) : emptyCatalog)}
          ${chosen && cloud ? productBlock('计算资源', resources(resourceFields.slice(0, 3)) + fieldGroup('数据盘', dataDisk)) + productBlock('网络与安全', resources(resourceFields.slice(3).toReversed()) + networkOptions) : ''}
          ${chosen ? productBlock('选择镜像', imageControls) + productBlock('其他设置', field('主机名（选填）', input('hostname',{value:hostname,placeholder:'输入主机名',maxlength:63})) + passwordField) : ''}
        </div>
        <aside id="buy-summary" class="product-summary${mobileOpen ? ' cvm-summary-open' : ''}" tabindex="-1" aria-labelledby="buy-summary-title">
          <h2 id="buy-summary-title">所选配置</h2><div class="form-card product-summary-card">
            ${cloud ? '<div class="cvm-summary-details">' : ''}<h3>配置详情</h3>${summary}${cloud ? '</div><div class="cvm-summary-divider"></div><div class="cvm-summary-order">' : ''}
            ${adminCheckout ? field('有效期', select('expiryMode', [['fixed','固定期限'],['permanent','无限期']], expiryMode)) : ''}
            ${expiryMode === 'fixed' ? field(adminCheckout ? '开通周期' : '购买时长', select('months', periods, months)) : ''}
            <div class="field"><label for="buy-quantity">${adminCheckout ? '开通数量' : '购买数量'}</label><div class="quantity-stepper"><button class="btn secondary" type="button" data-quantity-step="-1" aria-label="减少数量">−</button><input id="buy-quantity" name="quantity" type="number" value="${quantity || ''}" min="1" max="${maxQuantity}" required><span class="cvm-quantity-unit">台</span><button class="btn secondary" type="button" data-quantity-step="1" aria-label="增加数量">+</button></div></div>
            ${adminCheckout ? '' : `<label class="check switch-check" title="${e(autoRenewHint())}"><input type="checkbox" name="autoRenew" ${autoRenew ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(autoRenewLabel())}</span></label>`}
            ${cloud ? '</div><div class="cvm-summary-divider"></div><div class="cvm-summary-price">' : ''}
            <div class="total"><strong>${adminCheckout ? '参考费用' : '配置费用'}</strong><b id="buy-total" aria-live="polite">${total}</b></div>
            ${adminCheckout ? '' : `<div class="coupon-box">${cloud ? '' : `<button class="btn text-btn" type="button" data-coupon-toggle aria-expanded="${couponOpen}" aria-controls="buy-coupon">${couponOpen ? '收起优惠码' : '我有优惠码，立即使用'}</button>`}<div id="buy-coupon" class="coupon-entry" ${couponOpen ? '' : 'hidden'}><input name="discountCode" value="${e(couponDraft)}" aria-label="优惠码" placeholder="输入优惠码" maxlength="32" autocomplete="off"><button class="btn secondary" type="button" data-coupon-apply>应用</button><small data-coupon-feedback role="status" data-error="${couponError}">${e(couponMessage)}</small></div></div>`}
            ${cloud ? '</div>' : ''}
            ${adminCheckout ? '' : `<label class="check purchase-agreement"><input type="checkbox" name="agree" ${agree ? 'checked' : ''} required><span>我已阅读并同意 <a href="/agreement" target="_blank" rel="noopener">《服务协议》</a></span></label>`}
            ${groupError ? `<p class="muted" role="status">${e(groupError)}</p>` : ''}
            <p class="form-error" role="alert"></p>
            <button class="btn primary" type="submit" ${!chosen || !image || loadingGroups || (adminCheckout && !checkoutOwnerId) ? 'disabled' : ''}>${chosen ? adminCheckout ? '创建并开通' : '立即购买' : currentFilter.length ? '库存不足' : '暂无产品'}</button>
          </div>
        </aside>
      </form>
      <div class="mobile-total">${cloud ? `<button type="button" data-summary-link aria-expanded="${mobileOpen}" aria-controls="buy-summary"><span>${adminCheckout ? '参考费用' : '总价'}<strong data-mobile-total>${total}</strong></span>${icon('next')}</button>` : `<a href="#buy-summary">总价 <strong data-mobile-total>${total}</strong> ${icon('next')}</a>`}</div>`;
      if (passwordAvailable) root.querySelector('[name="initialPassword"]').value = accessPassword;
      checkCoupon();
      setupForm('#buy-form', submitPurchase);
    }
    async function submitPurchase(values, form) {
      if (!session.user) {
        purchaseReturnDraft = { path: purchaseRoute, productId: chosen?.id, months, quantity, config: { ...config }, image, hostname, autoRenew, options: { ...options }, couponDraft };
        sessionStorage.setItem('idc-return', purchaseRoute);
        return goTo('/login');
      }
      if (!chosen || !image || estimate() === '—') throw new Error('请检查所选商品、规格、镜像和数量。');
      if (couponDraft.trim().toUpperCase() !== options.discountCode) throw new Error('请先应用优惠码，或清空输入框。');
      const source = quoteInput();
      const product = chosen;
      const owner = adminCheckout ? checkoutUsers.find(user => String(user.id) === checkoutOwnerId) : null;
      if (adminCheckout && (!owner || loadingGroups)) return;
      const payload = {
        ...source, hostname: values.hostname, ...(values.initialPassword ? { initialPassword: values.initialPassword } : {}),
        ...(adminCheckout ? { userId: owner.id, expiryMode } : { autoRenew: values.autoRenew === 'on' }),
      };
      const quote = await api('/quote', 'POST', source);
      if (!form.isConnected || location.pathname + location.search !== purchaseRoute || quoteSignature() !== JSON.stringify(source)) return;
      if (values.initialPassword !== form.elements.namedItem('initialPassword')?.value
        || (values.hostname ?? '') !== (form.elements.namedItem('hostname')?.value ?? '')) return;
      if (!quote.available) throw new Error('所选规格或数量超出可用库存');
      payload.quoteKey = quote.quoteKey;
      const sgLabel = quote.options.securityGroup ? (sgList.find(g => Number(g.id) === Number(quote.options.securityGroupId))?.name || '已启用') : '未启用';
      const netLabel = product.networkMode === 'dedicated' ? `独立 IP (${quote.options.ipv4} IPv4${quote.options.ipv6 ? ` / ${quote.options.ipv6} IPv6` : ''})` : `NAT${quote.options.ipv6 ? ` + ${quote.options.ipv6} IPv6` : ''}`;
      const specPairs = [
        ['CPU / 内存', `${quote.config.cpu} 核 / ${quote.config.memory} GB`],
        ...(product.cpuModel ? [['CPU 型号', product.cpuModel]] : []),
        ['系统盘', `SSD ${quote.config.disk} GB`],
        ...(cloud ? [['数据盘', quote.options.dataDisk ? `${quote.options.dataDisk} GB` : '未添加']] : []),
        ['带宽 / 流量', `${quote.config.bandwidth} Mbps · ${Number(quote.config.traffic) === 0 ? '不限流量' : `${quote.config.traffic} GB/月`}`],
        ...(cloud ? [['网络模式', netLabel], ['安全组', sgLabel]] : []),
        ...ddosGradeRow(quote.options.ddosProtectionLevel),
        ['每台月价', formatMoney(quote.monthlyPrice)],
        ...(adminCheckout ? [['归属用户', `${owner.name} #${owner.id}`]]
          : [['优惠折扣', quote.discount ? `−${formatMoney(quote.discount)} / 台 / 月` : '未使用']]),
      ];
      const details = `<div class="confirm-order-box">
        <div class="confirm-order-hero">
          <div><strong>${e(product.name)}</strong><small class="muted">${e(product.region)} · ${e(payload.image)}</small></div>
          <span class="badge info">${payload.expiryMode === 'permanent' ? '无限期' : `${quote.months} 个月`} × ${quote.quantity} 台</span>
        </div>
        <div class="confirm-order-specs">${specPairs.map(([k, v]) => `<div class="confirm-spec-item"><span>${e(k)}</span><strong>${e(v)}</strong></div>`).join('')}</div>
        <div class="confirm-order-total"><span>${adminCheckout ? '实付金额' : '配置费用'}</span><strong>${formatMoney(adminCheckout ? 0 : quote.total)}</strong></div>
      </div>`;
      const defer = '<label class="check switch-check confirm-defer-row"><input type="checkbox" name="deferPayment"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>稍后支付（库存短时保留）</span></label>';
      modal(adminCheckout ? '确认开通' : '确认购买', details + (adminCheckout ? '' : defer), adminCheckout ? '创建并开通' : '提交订单', async confirmed => {
        const request = adminCheckout ? payload : { ...payload, deferPayment: confirmed.deferPayment === 'on' };
        const signature = JSON.stringify(request);
        if (signature !== lastOrderPayload) {
          orderRequestId = requestId();
          lastOrderPayload = signature;
        }
        let order;
        try { order = await api(adminCheckout ? '/admin/pve/checkout' : '/orders', 'POST', { ...request, requestId: orderRequestId }); }
        catch (error) {
          if (error.code === 'QUOTE_CHANGED' && form.isConnected) {
            dialog.close(); form.querySelector('.form-error').textContent = error.message;
            form.querySelector('[type="submit"]').focus();
            return;
          }
          throw error;
        }
        accessPassword = ''; lastOrderPayload = '';
        dialog.close(); flash('订单已提交');
        await goTo(`${adminCheckout ? '/admin/vm-purchase/order' : '/orders/order'}?id=${order.id}`);
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
    }

    function changeImage(next) {
      if (!next || next === image) return;
      image = next; group = checkoutImageGroup(next);
      accessPassword = ''; passwordVisible = false;
      display();
    }
    async function changeCheckoutOwner(next) {
      checkoutOwnerId = next;
      sgList = [];
      Object.assign(options, { securityGroup: false, securityGroupId: null });
      loadingGroups = true;
      groupError = '';
      display();
      root.querySelector('[name="checkoutOwnerId"]')?.focus({ preventScroll: true });
      const request = ++groupRequest;
      try {
        const { groups } = await api(`/admin/pve/checkout-options?userId=${encodeURIComponent(next)}`);
        if (root.isConnected && request === groupRequest) {
          sgList = groups;
          options.securityGroupId = sgList[0]?.id ?? null;
        }
      } catch (error) {
        if (root.isConnected && request === groupRequest) groupError = error.message;
      } finally {
        if (root.isConnected && request === groupRequest) {
          loadingGroups = false;
          const ownerFocused = document.activeElement?.name === 'checkoutOwnerId';
          display();
          if (ownerFocused) root.querySelector('[name="checkoutOwnerId"]')?.focus({ preventScroll: true });
        }
      }
    }
    if (restored && initialProduct?.id === restored.productId && initialProduct.stock > 0) {
      setProduct(initialProduct);
      ({ months, quantity, hostname, autoRenew, couponDraft } = restored);
      if (dynamic()) {
        config = restored.config;
        for (const key of ['cpu', 'memory']) {
          if (!validResourceAmount(chosen.resources[key], config[key])) config[key] = chosen[key];
        }
      }
      for (const key of Object.keys(options)) if (Object.hasOwn(restored.options, key)) options[key] = restored.options[key];
      if (!sgList.some(g => Number(g.id) === Number(options.securityGroupId))) {
        options.securityGroup = false;
        options.securityGroupId = sgList[0]?.id ?? null;
      }
      image = initialProduct.images.includes(restored.image) ? restored.image : image;
      group = checkoutImageGroup(image);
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
        quantity = Math.max(1, Math.min(maxQuantity, (quantity || 1) + Number(d.quantityStep)));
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
        changeImage(chosen.images.find(name => checkoutImageGroup(name) === groups[Number(d.imageGroup)]));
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
      if (name === 'checkoutOwnerId') void changeCheckoutOwner(value);
      else if (name === 'expiryMode') {
        expiryMode = value;
        display();
        root.querySelector('[name="expiryMode"]')?.focus({ preventScroll: true });
      } else if (name === 'agree') agree = checked;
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
      } else if (name === 'config-memory-range') {
        config.memory = Number(value);
        display();
        root.querySelector('[name="config-memory-range"]')?.focus({ preventScroll: true });
      } else {
        if (name === 'months') months = Number(value);
        else if (name === 'quantity') quantity = Number(value);
        else if (name === 'securityGroup') {
          options.securityGroup = checked;
          if (checked && !options.securityGroupId && sgList[0]?.id) options.securityGroupId = sgList[0].id;
          const picker = root.querySelector('[data-sg-picker]');
          if (picker) picker.hidden = !checked && (!session.user || sgList.length > 0);
          const lbl = target.closest('.switch-check')?.querySelector('.switch-text');
          if (lbl) lbl.textContent = checked ? '开启（开通时自动绑定所选安全组）' : '关闭';
        }
        else if (name === 'securityGroupId') options.securityGroupId = value ? Number(value) : null;
        else if (target.matches('[data-resource-slider]')) {
          const key = target.dataset.resourceSlider;
          config[key] = Number(value);
          root.querySelector(`[name="config-${key}"]`).value = value;
        } else if (name === 'config-traffic-mode') {
          const limit = root.querySelector('[data-traffic-limit]');
          limit.hidden = limit.disabled = value === 'unlimited';
          const quota = limit.querySelector('[name="config-traffic"]');
          config.traffic = limit.disabled ? 0 : quota.value === '' ? null : quota.valueAsNumber;
        } else if (dynamic() && name?.startsWith('config-')) {
          const key = name.slice('config-'.length);
          config[key] = value === '' ? null : Number(value);
          const slider = root.querySelector(`[data-resource-slider="${key}"]`);
          if (slider && target.validity.valid) slider.value = value;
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
export async function orderDetail(id, { operator = false } = {}) {
  const endpoint = `${operator ? '/admin' : ''}/orders/${id}`;
  const order = await api(endpoint);
  if (order.recharge) {
    const row = order.recharge;
    const options = await api('/wallet/recharge-options');
    const pending = row.status === 'awaiting_payment';
    const actions = pending ? `<div class="action-row" style="margin-top:0">${btn('刷新状态','secondary','data-recharge-refresh')}${options.channels.some(channel => channel.id === row.channel) ? rechargeCheckoutButton(row) : ''}</div>` : '';
    return view('充值订单', pageHead(`充值订单 #${row.id}`, link('/orders','返回订单','secondary', 'back')) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>订单详情</h2></div>${zPanel([
      ['状态', statusBadge(row.status)], ['充值金额', `<strong>${formatMoney(row.amount)}</strong>`], ['币种', e(row.currency)], ['支付渠道', e(rechargeChannel(row.channel))],
      ['商户订单号', `<code>${e(row.outTradeNo)}</code>`], ['网关流水号', `<code>${e(row.tradeNo ?? '—')}</code>`], ['创建时间', date(row.createdAt)], ['到账时间', date(row.paidAt)],
      ['钱包流水', row.transactionId ? link('/wallet', `#${row.transactionId}`) : '—'],
      ...(actions ? [['操作', actions]] : [])
    ])}</section></div>`);
  }
  const instanceLinks = row => (row.visibleInstanceIds ?? row.instanceIds ?? [])
    .map(instanceId => aId(`/${row.product.kind === 'cloud' ? 'cloud' : 'dedicated'}-servers/server?id=${instanceId}${operator ? `&owner=${row.userId}` : ''}`, instanceId)).join('　') || '—';
  const deliveryStatus = row => deliveryIsActive(row) ? '<span class="badge info">开通中</span>' : orderBadge(row);
  const upgrade = order.type === '升降级订单' && Boolean(order.upgradeQuote);
  const trafficPackage = order.type === '流量包订单' && order.trafficPurchase;
  const restartRequired = upgrade && ['cpu', 'memory', 'bandwidth'].some(key =>
    order.upgradeQuote.current[key] !== order.upgradeQuote.target[key]);
  const deliveryNotice = row => deploymentFailed(row) || row.provisionStatus === 'reconciliation_required'
    ? alertBox(`${e(row.provisionError || '订单部署失败，仍待处理。')} ${operator ? '' : link('/tickets/create', '提交工单', 'text-btn')}`) : '';
  const refundRow = row => {
    if (operator) {
      const actions = [
        row.canRetryProvision && btn('继续节点开通', 'secondary', 'data-checkout-retry'),
        row.canCancelProvision && btn('取消开通', 'secondary danger', 'data-checkout-cancel'),
      ].filter(Boolean).join('');
      return actions ? zSettingRow('操作', `<div class="action-row">${actions}</div>`) : '';
    }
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
  const unpaidActions = order.status === 'unpaid' ? `<div class="action-row" style="margin-top:0">${order.legacyDdosRefundRequired || order.legacyUpstreamOrder ? '' : btn(upgrade && order.total === 0 ? '确认变更' : '立即支付','primary','data-pay-order', 'check')}${btn('取消订单','secondary danger','data-cancel-order')}</div>` : '';
  return view('订单详情', pageHead(`订单 #${order.id}`, operator ? link('/admin/vms', '返回虚拟机列表', 'secondary', 'back') : link('/orders','返回订单','secondary', 'back')) + `<div class="z-section-stack"><section class="z-section-block" data-order-delivery><div data-delivery-notice aria-live="polite">${deliveryNotice(order)}</div><div class="z-section-head"><h2>订单概览</h2></div>${zPanel([
    ['商品', `<strong>${e(order.product.name)}</strong>`],
    ...(trafficPackage ? [] : [['计价方式', order.product.billingMode === 'dynamic' ? '自选规格' : '固定规格']]),
    ...(operator ? [['归属用户', `${e(order.ownerName)} #${order.userId}`]] : []),
    ...(order.product.cpuModel ? [['CPU 型号', e(order.product.cpuModel)]] : []),
    ['订单类型', e(order.type)],
    ['订单状态', `<div class="order-delivery-state">
      <div data-delivery-status role="status">${deliveryStatus(order)}</div>
      <div data-template-progress>${deliveryProgressHtml(order)}</div>
    </div>`],
    ...(order.deliveryMode === 'pve' ? [['交付方式', '云节点自动开通']] : []), ['支付方式', e(order.payment)],
    ...(trafficPackage ? [['重置时间', trafficPackage.resetAt ? date(trafficPackage.resetAt) : '—']] : [
    ['镜像', e(order.product.providerId ? upstreamSystemLabel : order.image)],
    ...resourceFields.map(([key,label,unit]) => {
      const value = order.config?.[key] ?? order.product[key];
      return [label, key === 'traffic' && Number(value) === 0 ? '不限流量' : e(`${value} ${unit}`)];
    }),
    ...(order.options ? [['数据盘', order.options.dataDisk ? `${order.options.dataDisk}GB` : '未添加'], ['公网 IP', `${order.options.ipv4}IPv4`], ['IPv6', `${order.options.ipv6}IPv6`], ['安全组', order.options.securityGroup ? '已启用' : '未启用'], ...(operator ? [] : [['优惠码', order.options.discountCode || '未使用']])] : []),
    ...ddosGradeRow(ddosGradeFromSnapshot(order), order.legacyDdosRefundRequired),
    ...(upgrade ? [['当前月费', formatMoney(order.upgradeQuote.currentMonthlyPrice)], ['变更后月费', formatMoney(order.upgradeQuote.newMonthlyPrice)],
      [order.upgradeQuote.proratedCents < 0 ? '退回差价' : '应补差价', `<strong>${formatMoney(Math.abs(order.upgradeQuote.proratedCents))}</strong>`],
      ['配置应用', restartRequired ? '支付或确认变更后应用配置，运行中的虚拟机会自动重启。' : '流量配额即时生效，无需重启。']]
      : [[operator ? '有效期' : '购买时长', order.permanent || (order.type === '人工订单' && order.months === 0) ? t('无限期') : `${order.months}个月`], [operator ? '开通数量' : '购买数量', String(order.quantity)], ['每台月价', formatMoney(order.product.monthlyPrice)]]),
    ]),
    ['创建时间', date(order.createdAt)], ...(!upgrade ? [[operator ? '实付金额' : '总价', `<strong style="font-size:18px;color:var(--blue)">${formatMoney(order.total)}</strong>`]] : []),
    ['关联服务', `<span data-delivery-instances>${instanceLinks(order)}</span>`],
    ...(unpaidActions ? [['操作', unpaidActions]] : [])
  ], `<div data-refund-row aria-live="polite">${refundRow(order)}</div>`)}</section></div>`, () => {
    const section = document.querySelector('[data-order-delivery]');
    let processingRefund = order.refundStatus === 'processing';
    const shouldPoll = row => operator ? row.deliveryActive === true
      : row.refundStatus === 'processing' || deliveryIsActive(row) || deliveryAwaitsScheduling(row);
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
    const readOrder = () => api(endpoint);
    const refresh = createPollingRefresh(section, async () => {
      const latest = await readOrder();
      if (!section.isConnected) return false;
      updateDetail(latest);
      return shouldPoll(latest);
    }, () => deliveryAwaitsScheduling(currentOrder) ? 15000 : 3500, shouldPoll(order));
    if (shouldPoll(order)) void refresh().catch(() => {});
    if (operator) {
      section.addEventListener('click', event => {
        if (event.target.closest('[data-checkout-retry]')) localAction('继续节点开通', '只排队尚未交付的虚拟机。', () => submitBackgroundTask(() => api(`${endpoint}/pve-provision`, 'POST', {}), {
          success: '节点开通任务已重新排队', failure: '节点开通失败，请检查订单和节点状态',
        }));
        if (event.target.closest('[data-checkout-cancel]')) localAction('取消开通', '取消后会释放预留的商品库存。', () => submitBackgroundTask(() => api(`${endpoint}/decision`, 'POST', { action: 'cancel' }), {
          success: '开通任务已取消', failure: '取消开通失败，请检查订单状态',
        }));
      });
      return;
    }
    const payButton = section.querySelector('[data-pay-order]');
    const payOrder = () => runAction(payButton, async () => {
      try {
        const paid = await api(`/orders/${order.id}/pay`, 'POST', {});
        if (!upgrade) flash('订单已支付');
        else if (paid.status === 'fulfilled') flash('升降级订单已处理');
        else flash('升降级订单正在等待节点确认');
      } catch (error) {
        if (!upgrade || (error.status && error.status < 500)) throw error;
        flash(error.message, true, payButton);
      }
      await rerender();
    }, upgrade ? '正在应用配置…' : '支付中…');
    payButton?.addEventListener('click', () => {
      if (!restartRequired) return payOrder();
      const warning = zNoticeCard('配置变更将重启运行中的服务器', [
        '服务会短暂中断，请先保存工作。已关机的服务器保持关机。',
        t('关联服务') + ' #' + order.instanceIds.join(', #') + ' · ' + t(order.upgradeQuote.proratedCents < 0 ? '退回差价' : '应补差价') + ' ' + formatMoney(Math.abs(order.upgradeQuote.proratedCents)),
      ], 'warning');
      modal('确认配置变更', warning, order.total > 0 ? '确认支付并应用' : '确认应用配置', () => {
        dialog.close();
        void payOrder();
      });
    });
    document.querySelector('[data-cancel-order]')?.addEventListener('click', () => localAction('取消订单', upgrade ? '确认取消本次配置变更订单？' : '取消后会释放库存和优惠码占用。', () => submitBackgroundTask(() => api(`/orders/${order.id}/cancel`, 'POST', {}), {
      success: '订单已取消', failure: '取消订单失败，请检查订单状态',
    })));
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
        modal('退款至余额', details, prorated ? '确认销毁并退款' : '确认退款', () => submitBackgroundTask(() => api(`/orders/${order.id}/refund`, 'POST', prorated ? { quoteKey: quote.key } : {}), {
          success: result => result.refundStatus === 'processing' ? '退款已受理，正在终止服务' : '退款已退回余额',
          failure: '退款失败，请检查订单和实例状态',
          refresh: async () => { if (section.isConnected) { const latest = await readOrder(); updateDetail(latest); if (shouldPoll(latest)) void refresh().catch(() => {}); } },
        }), { draft: false });
        dialog.querySelector('button[type="submit"]')?.classList.add('danger');
      }, '查询中…');
    });
  });
}

export function renderDonutSvg(pct, label, sub = '') {
  const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
  const r = 42, c = 2 * Math.PI * r, dash = (clamped / 100) * c;
  return `<div class="z-donut"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--line)" stroke-width="8"></circle><circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--blue)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"></circle></svg><div class="z-donut-center"><strong>${Math.round(clamped)}%</strong><small>${e(label)}</small>${sub ? `<small>${e(sub)}</small>` : ''}</div></div>`;
}
export function renderSparklineSvg(values = [], color = 'var(--blue)', unit = '') {
  const pts = values.length >= 2 ? values : [0, 0, 0, 0, 0, 0];
  const min = Math.min(...pts), max = Math.max(...pts, min + 1), w = 240, h = 74, pad = 6;
  const coords = pts.map((v, i) => `${(pad + (i / (pts.length - 1)) * (w - pad * 2)).toFixed(1)},${(h - pad - ((v - min) / (max - min)) * (h - pad * 2)).toFixed(1)}`);
  const area = `${pad},${h - pad} ${coords.join(' ')} ${(w - pad).toFixed(1)},${h - pad}`;
  return `<div class="z-spark-wrap"><svg viewBox="0 0 ${w} ${h}" class="z-spark-svg" preserveAspectRatio="none" aria-hidden="true"><polygon points="${area}" fill="${color}" fill-opacity="0.14"></polygon><polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></polyline></svg><div class="z-spark-meta"><span>${e(String(Number(pts[pts.length - 1] || 0).toFixed(2)))}${e(unit)}</span></div></div>`;
}
const monitorPlot = { width: 720, height: 160, padding: 20 };
const vmMonitorCharts = [
  { id: 'cpu', title: 'CPU 占用率（%）', unit: '%', series: [{ label: 'CPU', color: '#60a5fa', field: 'cpu' }] },
  { id: 'memory', title: '内存使用量（GB）', unit: ' GB', series: [
    { label: '已用内存', color: '#4ade80', field: 'memUsedGB' },
    { label: '总内存', color: '#94a3b8', field: 'memTotalGB' },
  ] },
  { id: 'network', title: '网络上下行速率（Mbps）', unit: ' Mbps', precision: 3, series: [
    { label: '下行', color: '#38bdf8', field: 'netInMbps' },
    { label: '上行', color: '#fbbf24', field: 'netOutMbps' },
  ] },
  { id: 'disk', title: '磁盘 I/O 速率（MB/s）', unit: ' MB/s', series: [
    { label: '读取', color: '#a78bfa', field: 'diskReadMBps' },
    { label: '写入', color: '#fb7185', field: 'diskWriteMBps' },
  ] },
];

function monitorSamples(points) {
  const ordered = points.filter(point => Number.isFinite(point?.time) && Math.abs(point.time) <= 8.64e15)
    .sort((a, b) => a.time - b.time);
  const first = ordered[0]?.time;
  const duration = ordered.at(-1)?.time - first;
  const { width, padding } = monitorPlot;
  return ordered.map(point => ({ point, x: duration ? padding + (point.time - first) / duration * (width - 2 * padding) : width / 2 }));
}

function monitorValue(point, series, chart, precision = 2) {
  const value = point?.[series.field];
  return Number.isFinite(value) ? value.toFixed(precision) + chart.unit : '—';
}

function renderMonitorChart(chart, samples) {
  const { width, height, padding } = monitorPlot;
  const baseline = height - padding;
  const max = Math.max(1, ...chart.series.flatMap(({ field }) => samples.map(({ point }) => point[field] ?? 0)));
  const lines = chart.series.map(({ field, color }) => {
    let connected = false;
    const path = samples.map(({ point, x }) => {
      const value = point[field];
      if (!Number.isFinite(value)) {
        connected = false;
        return '';
      }
      const y = baseline - value / max * (height - 2 * padding);
      const coords = `${x.toFixed(1)},${y.toFixed(1)}`;
      const segment = connected ? `L${coords}` : `M${coords}h0`;
      connected = true;
      return segment;
    }).join('');
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>`;
  }).join('');
  const legend = chart.series.map(series => `<span class="z-legend-item"><i style="background:${series.color}"></i>${e(t(series.label))}：<strong>${e(monitorValue(samples.at(-1)?.point, series, chart))}</strong></span>`).join('');
  return `<section class="tile z-monitor-card">
    <div class="tile-head"><strong>${e(t(chart.title))}</strong><div class="z-legend">${legend}</div></div>
    <div class="z-monitor-plot" data-vm-monitor-chart="${chart.id}">
      <svg viewBox="0 0 ${width} ${height}" class="z-chart-svg" preserveAspectRatio="none" aria-hidden="true">
        <line x1="${padding}" y1="${baseline}" x2="${width - padding}" y2="${baseline}" stroke="var(--line)" stroke-width="1"></line>
        <line x1="${padding}" y1="${height / 2}" x2="${width - padding}" y2="${height / 2}" stroke="var(--line)" stroke-dasharray="4 4" stroke-width="1"></line>
        ${lines}
        <line data-monitor-guide y1="${padding}" y2="${baseline}" stroke="var(--muted)" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" visibility="hidden"></line>
      </svg>
      <div class="z-monitor-tooltip" data-monitor-tooltip hidden></div>
    </div>
  </section>`;
}

export function renderVmMonitorCharts(points) {
  const samples = monitorSamples(points);
  if (!samples.length) return empty('暂无采样数据');
  return `<div class="z-monitor-grid">${vmMonitorCharts.map(chart => renderMonitorChart(chart, samples)).join('')}</div>`;
}

export function mountVmMonitorCharts(points, root = document) {
  const plots = root.querySelectorAll('[data-vm-monitor-chart]');
  if (!plots.length) return;
  const samples = monitorSamples(points);
  if (!samples.length) return;
  for (const plot of plots) {
    const chart = vmMonitorCharts.find(chart => chart.id === plot.dataset.vmMonitorChart);
    const guide = plot.querySelector('[data-monitor-guide]');
    const tooltip = plot.querySelector('[data-monitor-tooltip]');
    let selected = null;
    plot.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      const rect = plot.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const position = x / rect.width * monitorPlot.width;
      const nearest = samples.reduce((best, sample) => Math.abs(sample.x - position) < Math.abs(best.x - position) ? sample : best);
      if (nearest !== selected) {
        selected = nearest;
        guide.setAttribute('x1', nearest.x);
        guide.setAttribute('x2', nearest.x);
        tooltip.innerHTML = `<time datetime="${new Date(nearest.point.time).toISOString()}">${e(date(nearest.point.time))} (UTC+8)</time><dl>
          ${chart.series.map(series => `<dt class="z-legend-item"><i style="background:${series.color}"></i>${e(t(series.label))}</dt><dd>${e(monitorValue(nearest.point, series, chart, chart.precision))}</dd>`).join('')}
        </dl>`;
      }
      guide.setAttribute('visibility', 'visible');
      tooltip.hidden = false;
      const gap = 12;
      const left = x + gap + tooltip.offsetWidth <= rect.width ? x + gap : x - tooltip.offsetWidth - gap;
      const top = y + gap + tooltip.offsetHeight <= rect.height ? y + gap : y - tooltip.offsetHeight - gap;
      tooltip.style.transform = `translate(${Math.max(0, left)}px, ${Math.max(0, top)}px)`;
    });
    const hide = () => {
      guide.setAttribute('visibility', 'hidden');
      tooltip.hidden = true;
    };
    plot.addEventListener('pointerleave', hide);
    plot.addEventListener('pointercancel', hide);
  }
}
export async function serviceDetail(id) {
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
  const canEditConfig = cap.config !== false;
  const canManageSecurityGroup = cap.securityGroup ?? (cap.nodeControls && canEditConfig);
  const showSecurityGroup = canManageSecurityGroup || Boolean(item.securityGroupId);
  const canManageNatRules = cap.natRules ?? canEditConfig;
  const unlimitedTerm = item.expiresAt === '';
  const fixedBilling = !item.productless && !unlimitedTerm;
  const [metricsData, securityGroupsList, helpData] = await Promise.all([
    api(`/instances/${id}/metrics?timeframe=${encodeURIComponent(timeframe)}`).catch(error => ({ source: 'none', points: [], error: error.message })),
    search.get('tab') === 'network' && showSecurityGroup
      ? api(`/instances/${id}/security-groups`).catch(error => ({ error: error.message })) : [],
    api('/help-docs').catch(() => ({ enabled: false, docs: [] })),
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
  const diskChangeMessage = (message, status) => {
    const powerMessage = {
      restarted: '服务器已重启', started: '服务器已开机', failed: '自动重启失败，请检查服务器',
    }[status] || '无法确认电源状态，请检查服务器';
    return message + ' · ' + t(powerMessage);
  };
  const { totalGB: totalTrafficGB, usedGB: usedTrafficGB } = instanceTraffic(item);
  const remainTrafficGB = Math.max(0, totalTrafficGB - usedTrafficGB);
  const trafficPct = totalTrafficGB > 0 ? Math.min(100, (usedTrafficGB / totalTrafficGB) * 100) : 0;
  const resetText = item.trafficResetAt ? date(item.trafficResetAt) : '—';
  const pts = Array.isArray(metricsData?.points) ? metricsData.points : [];
  const cpuPct = metricsData?.live?.cpu != null ? Math.round(Number(metricsData.live.cpu) * 100) : (pts.length ? Math.round(pts[pts.length - 1].cpu || 0) : 0);
  const totalMemGB = Number(item.product?.memory || 1);
  const usedMemGB = metricsData?.live?.mem != null ? Number((metricsData.live.mem / 1024 ** 3).toFixed(2)) : (pts.length ? Number(pts[pts.length - 1].memUsedGB || 0) : 0);
  const memPct = totalMemGB > 0 ? Math.min(100, Math.round((usedMemGB / totalMemGB) * 100)) : 0;
  const cpuSeries = pts.slice(-24).map(p => Number(p.cpu || 0));
  const memSeries = pts.slice(-24).map(p => Number(p.memUsedGB || 0));
  const netSeries = pts.slice(-24).map(p => Number(p.netInMbps || 0) + Number(p.netOutMbps || 0));
  const networkNics = item.networkNics || [];
  const isDedicated = item.networkMode === 'dedicated';
  const isNat = item.networkMode === 'nat';
  const primaryNic = networkNics[0];
  const primaryIpv4 = item.ipv4 || (/^\d+(?:\.\d+){3}$/.test(item.ip || '') ? item.ip : '') || primaryNic?.ip;
  const v4List = item.ipv4Addresses?.length ? item.ipv4Addresses : [primaryIpv4].filter(Boolean);
  const v6List = [...new Set([...(item.ipv6Addresses || []), item.ipv6,
    ...networkNics.filter(nic => nic.purpose !== 'private' && nic.publicIpv6).map(nic => nic.ipv6)].filter(Boolean))];
  const ipDisplay = primaryIpv4 || item.ip || v6List[0] || '待登记';
  const imageLabel = item.provisionMode === 'upstream' ? upstreamSystemLabel : (item.image || '—');
  const vmOsIcon = item.provisionMode === 'upstream' ? null : matchOsIcon(item.image);
  const loginUser = item.initialUser || (item.provisionMode === 'upstream' ? '' : 'root');
  const specText = `${item.product.cpu}vCPU | ${item.product.memory}GB`;
  const regionLabel = [item.region, item.product.name].filter(Boolean).join(' · ');
  const regionAndPlan = item.region && item.product.name?.startsWith(`${item.region} · `) ? item.product.name : regionLabel;
  const relatedOrder = item.orderId && item.orderAccessible !== false ? aId(`/orders/order?id=${item.orderId}`, item.orderId) : '—';
  const serialAvailable = cap.serial && !/^windows/i.test(item.image || '');
  const remoteControlMenu = cap.console || serialAvailable ? `<details class="z-more-menu">
    <summary class="btn primary">${icon('desktop')}<span>远程控制</span></summary>
    <div class="z-more-dropdown">
      ${cap.console ? btn('VNC 控制台', 'text-btn', 'data-vnc', 'desktop') : ''}
      ${serialAvailable ? btn('串口终端', 'text-btn', 'data-serial', 'desktop') : ''}
    </div>
  </details>` : '';
  const claimEdit = isAdmin(session.user) && item.canEditClaim && !isOwner
    ? btn('编辑认领资料', 'text-btn', `data-user-vm-edit="${e(`${userVmsPath(item.userId)}/${item.id}`)}"`, 'pencil') : '';
  const reinstallAction = (type = 'text-btn danger') => cap.reinstall
    ? btn('重装系统', type, 'data-reinstall', 'hammer')
    : cap.password
      ? btn('重装系统', type, 'disabled title="当前实例暂不支持安全重装"', 'hammer')
      : '';
  const moreActions = [
    item.hasInitialPassword && btn('查看登录凭据', 'text-btn', 'data-show-credentials', 'key'),
    cap.upgrade && btn('配置升降级', 'text-btn', 'data-upgrade-open', 'cog'),
    cap.resize && btn('扩容系统盘', 'text-btn', 'data-resize', 'plus'),
    cap.rescue && btn(item.rescueMode ? '退出救援模式' : '救援模式', 'text-btn', 'data-rescue', 'shield'),
    canEditConfig && !claimEdit && btn('编辑实例设置', 'text-btn', 'data-instance-edit', 'pencil'),
    reinstallAction(),
    cap.terminate && btn('删除实例', 'text-btn danger', 'data-terminate-instance', 'trash'),
  ].filter(Boolean).join('');
  const adminActions = isAdmin(session.user) && !isOwner ? claimEdit
    + (item.resourceLimitsTarget ? resourceLimitsButton(item.resourceLimitsTarget, item.resourceLimitsVmid, item.name, item.diskIoAvailable ? item.id : '', 'text-btn', '编辑资源限制') : '') : '';
  const adminOptionsMenu = adminActions ? `<details class="z-more-menu" data-admin-options>
    <summary class="btn secondary">${icon('cog')}<span>管理员选项</span></summary>
    <div class="z-more-dropdown">${adminActions}</div>
  </details>` : '';
  const heroHeader = `<div class="z-detail-topbar">${ownerId ? link(userVmsPath(ownerId), '返回用户虚拟机', 'secondary', 'back') : fromVms ? link('/admin/vms', '返回虚拟机列表', 'secondary', 'back') : link(back, '返回服务器列表', 'secondary', 'back')}</div>
  <header class="z-detail-hero">
    <div class="z-hero-left">
      <div class="z-hero-icon-wrap"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 56) : icon('server')}</div><span class="z-hero-pulse ${isRunning ? 'is-online' : 'is-offline'}" title="${isRunning ? '运行中' : '已停止'}"><span class="z-hero-pulse-ring"></span><span class="z-hero-pulse-dot"></span></span></div>
      <div class="z-hero-main">
        <div class="z-hero-title-row"><h1>${e(item.name)}</h1><span class="z-hero-id">#${e(item.id)} <button type="button" class="z-inline-icon-btn" data-copy-id="${e(item.id)}" title="复制实例编号" aria-label="复制实例编号">${icon('copy')}</button></span></div>
        <div class="z-hero-sub-row"><span>${e(item.product.family || 'KVM')} | ${e(item.remark || '备注')}</span>${canEditConfig ? `<button type="button" class="z-inline-icon-btn" data-instance-edit title="编辑名称与备注" aria-label="编辑名称与备注">${icon('pencil')}</button>` : ''}${item.deletionLocked ? statusBadge('', '已开启销毁保护') : ''}</div>
      </div>
    </div>
    <div class="z-hero-facts">
      <div class="z-fact"><span>地区线路</span><strong>${e(regionAndPlan)}</strong></div>
      <div class="z-fact"><span>IP 地址</span><strong>${e(ipDisplay)}${v6List[0] && v6List[0] !== ipDisplay ? ` · ${e(v6List[0])}` : ''}</strong></div>
      <div class="z-fact"><span>计算资源</span><strong>${e(specText)}</strong></div>
      <div class="z-fact"><span>计费状态</span><div>${instanceBillingBadge(item)}</div></div>
    </div>
    ${item.kind === 'cloud' ? `<div class="z-hero-actions">
      ${cap.power ? (isRunning ? btn('关机', 'danger-solid', 'data-power="stop"', 'power') + btn('重启', 'secondary', 'data-power="reboot"', 'refresh') : btn('开机', 'primary', 'data-power="start"', 'power')) : ''}
      ${remoteControlMenu}
      ${cap.renew ? btn('续费', 'secondary', 'data-renew', 'wallet') : ''}
      ${moreActions ? `<details class="z-more-menu">
        <summary class="btn secondary">${icon('plus')}<span>更多</span></summary>
        <div class="z-more-dropdown">${moreActions}</div>
      </details>` : ''}${adminOptionsMenu}
    </div>` : ''}
  </header>`;
  const navTabs = `<div class="z-server-tabs">${tabs(sections.map(([value, label]) => [value, label, instancesLink(item) + (value === 'overview' ? '' : `&tab=${value}`) + detailContext]), active)}</div>`;
  const rescueBanner = item.rescueMode
    ? `<div class="z-rescue-banner" role="status"><div class="z-rescue-banner-left">${icon('info')}<span>该实例当前处于救援模式中${item.rescueOs === 'windows' ? '（Windows PE）' : item.rescueOs === 'linux' ? '（Linux 救援）' : ''}，可通过 VNC 控制台进行系统修复。</span></div>${activeInstance ? btn('退出救援模式', 'secondary', 'data-rescue') : ''}</div>`
    : '';
  const helpDocsLinks = (helpData.enabled ? helpData.docs || [] : []).slice(0, 5)
    .map(doc => [doc.title, `/help#help-doc-${encodeURIComponent(doc.id)}`]);
  const overviewBento = `<div class="z-bento-grid">
    <section class="tile z-card"><div class="z-card-head"><strong>流量</strong><a class="z-card-jump" aria-label="流量" href="${e(instancesLink(item))}&tab=network${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-meter"><div class="z-meter-bar"><span style="width:${trafficPct.toFixed(1)}%"></span></div><div class="z-meter-label"><span>${icon('transfer')} 已用流量 ${usedTrafficGB.toFixed(2)}GB (${totalTrafficGB > 0 ? trafficPct.toFixed(0) + '%' : '不限'})</span></div></div><div class="z-kv-list"><div class="z-kv"><span>总流量</span><div>${totalTrafficGB > 0 ? totalTrafficGB + 'GB' : '不限'}</div></div><div class="z-kv"><span>剩余流量</span><div><strong>${totalTrafficGB > 0 ? remainTrafficGB.toFixed(2) + 'GB' : '不限'}</strong></div></div><div class="z-kv"><span>重置时间</span><div>${e(resetText)}</div></div><div class="z-kv"><span>自动购流</span><div>${item.autoTrafficPurchase ? '已开启' : '已关闭'}</div></div></div></div>${cap.buyTraffic ? btn('购买流量', 'primary w-full', 'data-buy-traffic', 'plus') : ''}</div></section>
    <section class="tile z-card"><div class="z-card-head"><strong>访问</strong><a class="z-card-jump" aria-label="访问控制" href="${e(instancesLink(item))}&tab=access${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-access-image"><div class="z-hero-icon-wrap compact"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 30) : icon('server')}</div></div><strong>${e(imageLabel)}</strong></div><div class="z-kv-list"><div class="z-kv"><span>IP 地址</span><div class="z-kv-inline"><span>${e(ipDisplay)}</span><button type="button" class="z-inline-icon-btn" data-copy-text="${e(ipDisplay)}" aria-label="复制 IP">${icon('copy')}</button></div></div><div class="z-kv"><span>用户名</span><div class="z-kv-inline"><span>${e(loginUser || '未同步')}</span>${loginUser ? `<button type="button" class="z-inline-icon-btn" data-copy-text="${e(loginUser)}" aria-label="复制用户名">${icon('copy')}</button>` : ''}</div></div><div class="z-kv"><span>密码</span><div class="z-kv-inline">${item.hasInitialPassword ? `<span data-ov-pwd>********</span><button type="button" class="z-inline-icon-btn" data-ov-toggle-pwd aria-label="显示或隐藏密码">${icon('eye')}</button><button type="button" class="z-inline-icon-btn" data-ov-copy-pwd aria-label="复制密码">${icon('copy')}</button>` : '未保存'}</div></div></div></div><div class="z-help-actions">${cap.rescue ? btn(item.rescueMode ? '退出救援模式' : '救援模式', item.rescueMode ? 'primary' : 'secondary', 'data-rescue') : ''}${reinstallAction('secondary danger')}</div></div></section>
    <section class="tile z-card"><div class="z-card-head"><strong>计费</strong><a class="z-card-jump" aria-label="计费" href="${e(instancesLink(item))}&tab=billing${detailContext}">${icon('next')}</a></div><div class="z-card-body">${!fixedBilling ? `<p>${expiryDate(item.expiresAt)}</p>` : `<div class="z-kv-list"><div class="z-kv"><span>计费方式</span><div>${totalTrafficGB > 0 ? '按流量配额计费' : '按月固定计费'}</div></div><div class="z-kv"><span>计费状态</span><div>${instanceBillingBadge(item)}</div></div><div class="z-kv"><span>续费金额</span><div><strong>${formatMoney(item.monthlyPrice)}</strong></div></div><div class="z-kv"><span>到期时间</span><div>${expiryDate(item.expiresAt)}</div></div><div class="z-kv"><span>自动续费</span><div><label class="check switch-check" style="margin:0;min-height:auto" title="${e(autoRenewHint())}"><input type="checkbox" data-toggle-auto-renew aria-label="${e(autoRenewLabel())}" ${item.autoRenew ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label></div></div></div>${cap.renew ? btn('续费', 'primary w-full', 'data-renew', 'wallet') : ''}`}</div></section>
    <section class="tile z-card"><div class="z-card-head"><strong>网络</strong><a class="z-card-jump" aria-label="网络与安全" href="${e(instancesLink(item))}&tab=network${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-kv-list"><div class="z-kv"><span>带宽上限</span><div>${item.product.bandwidth}Mbps</div></div><div class="z-kv"><span>${isDedicated ? (primaryIpv4 ? 'IPv4 地址' : 'IP 地址') : '内网 / 入口'}</span><div><span class="z-value-text">${e(ipDisplay)}</span></div></div>${item.sshEndpoint ? `<div class="z-kv"><span>SSH 入口</span><div><span class="z-value-text">${e(item.sshEndpoint)}</span></div></div>` : ''}${v6List[0] && v6List[0] !== ipDisplay ? `<div class="z-kv"><span>IPv6 地址</span><div><span class="z-value-text">${e(v6List[0])}</span></div></div>` : ''}</div><div class="z-divider"></div><div class="z-mini-chart-title"><span>实时网络吞吐</span><small class="muted">Mbps</small></div>${renderSparklineSvg(netSeries, '#38bdf8', ' Mbps')}</div>${link(`${instancesLink(item)}&tab=network${detailContext}`, '网络管理', 'secondary w-full', 'next')}</div></section>
    <section class="tile z-card"><div class="z-card-head"><strong>资源</strong><a class="z-card-jump" aria-label="监控" href="${e(instancesLink(item))}&tab=monitor${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-res-chip"><span>${icon('pulse')} CPU</span><strong>${item.product.cpu}核</strong></div><div class="z-res-row">${renderDonutSvg(cpuPct, 'CPU')}${renderSparklineSvg(cpuSeries, '#60a5fa', '%')}</div><div class="z-divider"></div><div class="z-res-chip"><span>${icon('server')} 内存</span><strong>${item.product.memory}GB</strong></div><div class="z-res-row">${renderDonutSvg(memPct, 'RAM', `${usedMemGB}/${totalMemGB}G`)}${renderSparklineSvg(memSeries, '#4ade80', ' GB')}</div></div>${cap.upgrade ? btn('配置升降级', 'primary w-full', 'data-upgrade-open') : ''}</div></section>
    <div class="z-side-cards">
      <section class="tile z-card"><div class="z-card-head"><strong>硬盘</strong><a class="z-card-jump" aria-label="硬盘" href="${e(instancesLink(item))}&tab=disks${detailContext}">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-res-chip"><span>${icon('server')} 系统盘</span><strong>${item.product.disk}GB</strong></div>${item.options?.dataDisk ? `<div class="z-res-chip" style="margin-top:8px"><span>${icon('server')} 数据盘</span><strong>${item.options.dataDisk}GB</strong></div>` : ''}</div>${link(`${instancesLink(item)}&tab=disks${detailContext}`, '硬盘管理', 'secondary w-full', 'next')}</div></section>
      <section class="tile z-card"><div class="z-card-head"><strong>帮助文档</strong><a class="z-card-jump" aria-label="帮助文档" href="/help">${icon('next')}</a></div><div class="z-card-body"><div><div class="z-help-links">${helpDocsLinks.map(([t, href]) => `<a href="${e(href)}">${e(t)} ${icon('external')}</a>`).join('')}</div><p class="muted" style="margin:10px 0">如果问题仍然存在，请通过提交工单与我们联系。</p></div><div class="z-help-actions">${link(`/tickets/create?instance=${id}`, '提交工单', 'secondary', 'tickets')}${link('/help', '浏览文档', 'primary', 'book')}</div></div></section>
    </div>
  </div>`;
  const tfBar = `<div class="z-tf-bar"><div class="segments">${[['hour','1小时'],['day','24小时'],['week','7天'],['month','1个月'],['year','1年']].map(([v, lbl]) => `<a class="btn segment${timeframe === v ? ' is-selected' : ''}" href="${e(instancesLink(item))}&tab=monitor&tf=${v}${detailContext}" aria-pressed="${timeframe === v}">${lbl}</a>`).join('')}</div>${statusBadge(metricsData?.source === 'pve' ? 'active' : 'pending', metricsData.error || (metricsData.source === 'pve' ? '历史监控数据' : metricsData.source === 'upstream' ? '上游仅提供实例状态' : '暂无采样数据'))}</div>`;
  const rawIpv4Prefix = item.networkProfile?.prefix ?? primaryNic?.prefix;
  const ipv4Prefix = /^\d{1,2}$/.test(String(rawIpv4Prefix)) ? Number(rawIpv4Prefix) : NaN;
  const ipv4Mask = ipv4Prefix >= 0 && ipv4Prefix <= 32
    ? `${Array.from({ length: 4 }, (_, index) => {
      const bits = Math.max(0, Math.min(8, ipv4Prefix - index * 8));
      return 256 - 2 ** (8 - bits);
    }).join('.')} /${ipv4Prefix}`
    : '—';
  const v4Rows = v4List.length
    ? v4List.map(ip4 => `<tr><td>${e(ip4)}</td><td>${ipv4Mask}</td><td>${e(item.networkProfile?.gateway || primaryNic?.gateway || '—')}</td></tr>`).join('')
    : `<tr><td colspan="3" class="empty-cell muted">暂未分配 IPv4 地址</td></tr>`;
  const ipv6Nics = networkNics.filter(nic => nic.purpose !== 'private' && nic.publicIpv6);
  const hasIpv6 = Boolean(v6List.length || ipv6Nics.length);
  const hasIpv4 = Boolean(v4List.length || primaryNic?.ipv4Auto);
  const publicFamily = hasIpv4 && hasIpv6 ? 'IPv4 + IPv6' : hasIpv6 ? 'IPv6' : hasIpv4 ? 'IPv4' : '';
  const privateLink = networkNics.some(nic => nic.purpose === 'private');
  let networkModeLabel = isDedicated ? '独立公网直连' : isNat ? 'NAT 内网映射' : '未记录';
  if (isDedicated && publicFamily) networkModeLabel = t('独立公网') + ' ' + publicFamily;
  if (item.dualNic) {
    if (isNat && hasIpv6 && (ipv6Nics.some(nic => nic !== primaryNic) || !networkNics.length)) networkModeLabel = '双网卡 (NAT IPv4 + IPv6)';
    else if (isDedicated && privateLink) networkModeLabel += ' + ' + t('内网通信');
    else networkModeLabel += ' · ' + t('多网卡');
  }
  const nicRows = networkNics.map(nic => `<tr><td>${e(nic.slot)}</td>
    <td>${e(t(({ nat: 'NAT IPv4', private: '内网通信', public: '公网' })[nic.purpose] || '未记录'))}</td>
    <td>${e([nic.ip || (nic.ipv4Auto ? 'DHCP' : ''), nic.ipv6 || (nic.ipv6Auto ? 'SLAAC / DHCPv6' : '')].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('');
  const v6Rows = v6List.length
    ? v6List.map(ip6 => {
      const nic = ipv6Nics.find(row => row.ipv6 === ip6);
      const prefix = nic?.ipv6Prefix ?? item.networkProfile?.ipv6Prefix;
      return `<tr><td>${e(ip6)}</td><td>${Number.isInteger(prefix) ? '/' + e(prefix) : '—'}</td><td>${e(nic?.ipv6Gateway || item.networkProfile?.ipv6Gateway || '—')}</td></tr>`;
    }).join('')
    : `<tr><td colspan="3" class="empty-cell muted">暂未配置 IPv6 地址</td></tr>`;
  const addressTable = (maskLabel, rows) => `<div class="table-wrap z-address-table"><table>
    <colgroup><col class="z-address-endpoint"><col><col class="z-address-endpoint"></colgroup>
    <thead><tr><th scope="col">IP 地址</th><th scope="col">${maskLabel}</th><th scope="col">网关</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  const sysDiskType = item.product?.ssd ? 'SSD' : 'NVMe / SSD';
  const websitePath = (!isOwner ? '/admin/websites' : '/websites') + '?instance=' + id;

  const zSettingRow = (label, rightHtml, desc = '', rowClass = '') => `<div class="z-setting-row${rowClass ? ' ' + e(rowClass) : ''}">
    <div class="z-setting-label"><strong>${e(label)}</strong>${desc ? zTipIcon(t(desc)) : ''}</div>
    <div class="z-setting-content">${rightHtml}</div>
  </div>`;
  let securityGroupPane = '';
  if (active === 'network' && showSecurityGroup) {
    const rows = [];
    if (item.securityGroupId) {
      const synced = item.firewallSyncStatus === 'synced';
      const syncLabel = synced ? '已同步' : item.firewallSyncStatus === 'failed' ? '同步失败' : '待同步';
      rows.push(zSettingRow('安全组', `
        <div class="z-sg-current">
          <strong>${e(currentSg?.name || `安全组 #${item.securityGroupId}`)}</strong>
          ${statusBadge(synced ? 'active' : 'pending', syncLabel)}
        </div>
        ${canManageSecurityGroup ? `<div class="action-row">
          ${btn('同步安全组', 'secondary', 'data-firewall-sync', 'refresh')}
          ${isOwner && currentSg ? link(`/security/groups/group?id=${currentSg.id}`, '管理此安全组', 'secondary', 'external') : ''}
          ${btn('解除关联', 'danger-solid', 'data-sg-unbind', 'close')}
        </div>` : ''}
      `));
    }
    if (!canManageSecurityGroup) {
      rows.push(zSettingRow('绑定状态', '<span class="muted">当前实例不支持安全组同步</span>'));
    } else if (groupLoadError) {
      rows.push(zSettingRow('可选安全组', `${alertBox(e(groupLoadError), 'warning')}
        <div class="action-row">${btn('重试', 'secondary', 'data-sg-refresh', 'refresh')}</div>`));
    } else {
      rows.push(zSettingRow(item.securityGroupId ? '修改安全组' : '加入安全组', `
        <div class="z-sg-join-row">
          ${select('sgSelectId', sgList.map(g => [String(g.id), g.name]), item.securityGroupId ?? '', sgList.length ? t('选择安全组') : '', { ariaLabel: t('选择安全组') })}
          <div class="z-sg-join-actions">
            ${btn('', 'secondary z-icon-square-btn', 'data-sg-refresh title="刷新安全组" aria-label="刷新安全组"', 'refresh')}
            ${btn('确认', 'primary', `data-sg-join${sgList.length ? '' : ' disabled'}`, 'check')}
          </div>
        </div>
        <p class="muted z-setting-desc">请确保所选安全组已放通 22 端口（Linux SSH 登录）或 3389 端口（Windows 远程登录），以便正常远程连接。</p>
      `));
    }
    securityGroupPane = `<section class="z-section-block">
      <div class="z-section-head"><h2>安全组</h2></div>
      <div class="z-setting-panel">${rows.join('')}</div>
    </section>`;
  }

  const pane = {
    overview: overviewBento,
    monitor: tfBar + (metricsData.error ? '' : renderVmMonitorCharts(pts)),
    access: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head">
          <h2>访问控制</h2>
          
        </div>
        <div class="z-setting-panel">
          ${remoteControlMenu ? zSettingRow('远程控制', remoteControlMenu, serialAvailable ? '命令行连接，需要系统已在串口上启用登录' : '') : ''}
          ${zSettingRow('系统登录用户', `<code>${e(loginUser || '未同步')}</code>`)}
          ${zSettingRow('登录凭据', `<div class="action-row" style="margin-top:0">${item.hasInitialPassword ? btn('查看初始密码', 'secondary', 'data-show-credentials') : '<span class="muted">未保存初始密码</span>'}</div>`)}
          ${zSettingRow('SSH 连接入口', `<div class="z-kv-inline"><span class="z-value-text">${e(item.sshEndpoint || item.ip || '待分配')}</span>${(item.sshEndpoint || item.ip) ? `<button type="button" class="z-inline-icon-btn" data-copy-text="${e(item.sshEndpoint || item.ip)}" aria-label="复制 SSH 入口">${icon('copy')}</button>` : ''}</div>`)}
          ${isOwner ? zSettingRow('SSH 公钥', `<div class="action-row" style="margin-top:0">${link('/security/ssh-keys', '管理 SSH 密钥', 'secondary', 'key')}</div>`) : ''}
          ${(cap.rescue || cap.reinstall || cap.password) ? zSettingRow('救援与重装', `<div class="action-row" style="margin-top:0">${cap.rescue ? btn(item.rescueMode ? '退出救援模式' : '进入救援模式', 'secondary', 'data-rescue', 'shield') : ''}${reinstallAction('secondary danger')}</div>`) : ''}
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
        </div>
        <div class="z-setting-panel">
          ${zSettingRow('带宽上限', `<strong>${item.product.bandwidth}Mbps</strong>`)}
          ${cap.nicBandwidth && !item.resourceLimitsTarget ? zSettingRow('多网卡带宽分配', btn('分配各网卡限速', 'secondary', 'data-nic-bandwidth', 'cog'),
            t('各网卡限额合计不超过套餐 {bandwidth} Mbps', { bandwidth: item.product.bandwidth }), 'z-nic-bandwidth-row') : ''}
          ${ddosGradeRow(ddosGradeFromSnapshot(item), item.legacyDdosRenewalReview).map(([label, value]) => zSettingRow(label, `<strong>${e(value)}</strong>`)).join('')}
          ${zSettingRow('网络模式', `<div class="action-row" style="margin-top:0;align-items:center"><strong>${e(t(networkModeLabel))}</strong>${canEditConfig && isNat && item.allowDedicatedSwitch && activeInstance ? btn('切换为独立 IP 模式', 'primary', 'data-switch-dedicated', 'transfer') : ''}</div>`)}
          ${nicRows ? zSettingRow('网卡', `<div class="table-wrap" style="margin:0"><table><thead><tr><th>网卡</th><th>用途</th><th>IP 地址</th></tr></thead><tbody>${nicRows}</tbody></table></div>`) : ''}
          ${isDedicated ? zSettingRow('IPv4 地址', `${addressTable('子网掩码', v4Rows)}${canEditConfig && cap.power && activeInstance && !v4List.length && (!unlimitedTerm || !(Number(item.product?.addonPrices?.ipv4) > 0)) ? `<div class="action-row" style="margin-top:0">${btn('添加 IPv4 地址', 'primary', 'data-add-ipv4', 'plus')}</div>` : ''}`) : ''}
          ${zSettingRow('IPv6 地址', `${addressTable('前缀', v6Rows)}${cap.removeIpv6 ? btn('删除 IPv6', 'secondary danger', 'data-remove-ipv6', 'trash') : canEditConfig && cap.power && activeInstance && !v6List.length && (!unlimitedTerm || !(Number(item.product?.addonPrices?.ipv6) > 0)) ? `<div class="action-row" style="margin-top:0">${btn('添加 IPv6 地址', 'primary', 'data-add-ipv6', 'plus')}</div>` : ''}`)}
        </div>
      </section>
      ${!isNat || !activeInstance ? '' : `<section class="z-section-block">
        <div class="z-section-head">
          <h2>NAT 端口映射</h2>
          ${item.natSyncStatus === 'pending' ? '<p class="muted">正在同步 NAT 映射</p>' : item.natSyncStatus === 'failed' ? '<p class="muted">NAT 映射尚未确认</p>' : ''}
        </div>
        <div class="z-setting-panel">
          ${zSettingRow('计数 / 上限', '<strong id="nat-quota-text">—</strong>')}
          ${zSettingRow('访问控制', `<div id="nat-load-status" aria-live="polite">加载端口映射…</div><div id="instance-nat" hidden></div>${canManageNatRules && !item.networkChangePending ? `<div class="action-row">${btn('新增端口映射', 'primary', 'data-nat-add disabled', 'plus')}</div>` : ''}`)}
        </div>
      </section>`}
      ${!isNat ? '' : `<section class="z-section-block" aria-labelledby="instance-websites-title">
        <div class="z-section-head z-websites-head">
          <h2 id="instance-websites-title">网站管理</h2>
          ${link(websitePath, '管理网站', 'secondary', 'network')}
        </div>
        <div id="instance-websites">
          <div data-sites-feedback role="status" class="muted">正在加载网站…</div>
          <div data-sites-table hidden></div>
        </div>
      </section>`}
      ${securityGroupPane}
      <section class="z-section-block">
        <div class="z-section-head"><h2>网络流量</h2><p class="muted">当前周期已用流量 <strong>${usedTrafficGB.toFixed(2)} GB</strong> / 总配额 <strong>${totalTrafficGB} GB</strong>（剩余 ${remainTrafficGB.toFixed(0)} GB）。</p></div>
        <div class="z-setting-panel">
          ${zSettingRow('流量进度', `<div class="z-meter" style="margin:0"><div class="z-meter-bar"><span style="width:${trafficPct.toFixed(1)}%"></span></div><div class="z-meter-label"><span>${totalTrafficGB > 0 ? `已用 ${trafficPct.toFixed(1)}%` : `已用流量 ${usedTrafficGB.toFixed(2)}GB (不限)`} · 重置时间：${e(resetText)}</span></div></div>`)}
          ${cap.buyTraffic ? zSettingRow('流量包', btn('购买流量', 'primary', 'data-buy-traffic', 'plus')) : ''}
          ${zSettingRow('超额处理', e(t('流量用尽后不停机，对外带宽合计限速 5 Mbps；额度恢复后还原带宽。')))}
          ${!item.productless ? `<form data-auto-traffic-form class="z-auto-traffic-form" aria-labelledby="auto-traffic-title">
            <div class="z-auto-traffic-head">
              <div>
                <h3 id="auto-traffic-title">自动购买流量包</h3>
                <p class="muted" id="auto-traffic-trigger">${e(t('用量达到 {threshold} 时从钱包扣款。', { threshold: `${Number(((item.autoTrafficThreshold ?? 0.8) * 100).toFixed(2))}%` }))}</p>
              </div>
              <label class="switch-check">
                <input type="checkbox" role="switch" name="enabled" aria-labelledby="auto-traffic-title" aria-describedby="auto-traffic-trigger" aria-controls="auto-traffic-options" ${item.autoTrafficPurchase ? 'checked' : ''}>
                <span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span>
              </label>
            </div>
            <fieldset id="auto-traffic-options" class="z-auto-traffic-options" aria-labelledby="auto-traffic-title" ${item.autoTrafficPurchase ? '' : 'hidden disabled'}>
              ${field('每包流量（GB）', input('packageGB', { type: 'number', min: 1, max: 10000, required: true, value: item.autoTrafficPackageGB ?? '', placeholder: '10' }))}
              ${field('周期消费上限（元）', input('cycleLimitYuan', { type: 'number', min: 0.01, max: 1000000, step: 0.01, required: true, value: item.autoTrafficCycleLimitCents ? (item.autoTrafficCycleLimitCents / 100).toFixed(2) : '', placeholder: '50' }))}
            </fieldset>
            <div class="z-auto-traffic-footer">
              <dl class="z-auto-traffic-totals">
                <div data-auto-traffic-estimate ${item.autoTrafficPurchase ? '' : 'hidden'}><dt>预计每包扣款</dt><dd><output data-traffic-package-price aria-live="polite">${item.autoTrafficPackageGB > 0 && item.autoTrafficPackagePriceCents != null ? formatMoney(item.autoTrafficPackagePriceCents) : '—'}</output></dd></div>
                <div><dt>本周期已消费</dt><dd>${formatMoney(item.trafficPurchaseSpentCents ?? 0)}</dd></div>
              </dl>
              <button class="btn primary" type="submit" ${item.autoTrafficPurchase ? '' : 'hidden'}>${icon('check')}保存设置</button>
            </div>
            <p class="form-error" data-auto-traffic-error role="alert" hidden></p>
            ${item.autoTrafficPurchase && item.trafficPurchaseError ? alertBox(e(item.trafficPurchaseError), 'warning') : ''}
          </form>` : ''}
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
          ${zSettingRow('队列任务', `<div id="instance-task-list" class="z-instance-task-list"></div>`)}
        </div>
      </section>
    </div>`,
    billing: !fixedBilling ? info([['到期时间', expiryDate(item.expiresAt)]]) : `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>计费与续费</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('购买订单', relatedOrder)}
          ${zSettingRow('计费方式', totalTrafficGB > 0 ? '按流量配额计费' : '按月固定计费')}
          ${zSettingRow('计费状态', instanceBillingBadge(item))}
          ${zSettingRow('续费单价', `<strong>${formatMoney(item.monthlyPrice)} / 月</strong>`)}
          ${zSettingRow('到期时间', expiryDate(item.expiresAt))}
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
        <div id="instance-activity"></div>
      </section>
    </div>`,
  };
  const body = heroHeader + navTabs + rescueBanner + `<div class="z-tab-content">${pane[active]}</div>`;
  return view(item.name, body, async () => {
    if (active === 'monitor') mountVmMonitorCharts(pts);
    const websiteRoot = document.querySelector('#instance-websites');
    if (websiteRoot) mountInstanceWebsites(websiteRoot, websitePath, id);
    paginateDeviceTables();
    const activityRoot = document.querySelector('#instance-activity');
    if (activityRoot) {
      const activity = item.activity || [];
      const activityRows = logs => logs.map(row => record(row, [date(row.createdAt), e(row.description)]));
      const paged = item.activityTotal > activity.length;
      const replaceActivity = attachTable(activityRoot, {
        simple: true,
        columns: ['时间', '事件说明'],
        rows: activityRows(paged ? activity.slice(0, detailPageSize) : activity),
        pagination: paged ? { page: 1, pageSize: detailPageSize, total: item.activityTotal } : null,
        async onPage({ page, pageSize }) {
          const data = await api(`/instances/${id}/activity?page=${page}&pageSize=${pageSize}`);
          if (activityRoot.isConnected) replaceActivity(activityRows(data.activity), data);
        },
        emptyMarkup: empty('暂无活动记录'),
      });
    }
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
    const trafficPurchaseForm = document.querySelector('[data-auto-traffic-form]');
    if (trafficPurchaseForm) {
      const { enabled, packageGB, cycleLimitYuan } = trafficPurchaseForm.elements;
      const settings = trafficPurchaseForm.querySelector('#auto-traffic-options');
      const estimate = trafficPurchaseForm.querySelector('[data-auto-traffic-estimate]');
      const price = trafficPurchaseForm.querySelector('[data-traffic-package-price]');
      const save = trafficPurchaseForm.querySelector('button[type="submit"]');
      const error = trafficPurchaseForm.querySelector('[data-auto-traffic-error]');
      const showError = message => {
        error.textContent = message;
        error.hidden = !message;
      };
      enabled.addEventListener('change', () => {
        settings.hidden = settings.disabled = estimate.hidden = !enabled.checked;
        save.hidden = !enabled.checked && !item.autoTrafficPurchase;
        showError('');
      });
      trafficPurchaseForm.addEventListener('input', () => showError(''));
      packageGB.addEventListener('input', () => {
        const amount = packageGB.validity.valid && item.autoTrafficUnitPriceCents != null
          ? item.autoTrafficUnitPriceCents * packageGB.valueAsNumber : null;
        price.textContent = Number.isSafeInteger(amount) ? formatMoney(amount) : '—';
      });
      trafficPurchaseForm.addEventListener('submit', ev => {
        ev.preventDefault();
        if (save.hidden || save.disabled) return;
        const active = enabled.checked;
        const payload = {
          autoTrafficPurchase: active,
          ...(active ? { autoTrafficPackageGB: packageGB.valueAsNumber, autoTrafficCycleLimitCents: Math.round(cycleLimitYuan.valueAsNumber * 100) } : {}),
        };
        showError('');
        void runAction(save, async () => {
          enabled.disabled = settings.disabled = true;
          try {
            await api(`/instances/${id}`, 'PATCH', payload);
          } catch (err) {
            showError(err.message);
            return;
          } finally {
            enabled.disabled = false;
            settings.disabled = !enabled.checked;
          }
          flash(active ? '自动购流设置已保存并启用' : '自动购流设置已关闭');
          await rerender();
        }, '保存中');
      });
    }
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
        dialog.close(); flash('续费完成'); await rerender();
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      dialog.querySelectorAll('[data-renew-months]').forEach(card => card.addEventListener('click', () => {
        renewMonths = Number(card.dataset.renewMonths);
        dialog.querySelectorAll('[data-renew-months]').forEach(c => c.classList.toggle('selected', Number(c.dataset.renewMonths) === renewMonths));
      }));
    }));
    document.querySelectorAll('[data-instance-edit]').forEach(elBtn => elBtn.addEventListener('click', () => modal('实例设置',field('名称',input('name',{value:item.name,required:true})) + field('备注', input('remark', { value: item.remark || '', maxlength: 120, placeholder: '可选备注' })) + (!fixedBilling ? '' : field('自动续费',select('autoRenew',[[false,'关闭'],[true,autoRenewLabel()]],item.autoRenew))),'保存',async values => {
      await api(`/instances/${id}`, 'PATCH', { name:values.name, remark: values.remark || '', ...(values.autoRenew !== undefined && { autoRenew: values.autoRenew === 'true' }) });
      dialog.close(); flash('实例设置已保存'); await rerender();
    })));
    document.querySelectorAll('[data-vnc]').forEach(button => button.addEventListener('click', () => openVncConsole({ instance: id })));
    document.querySelectorAll('[data-serial]').forEach(button => button.addEventListener('click', () => openSerialTerminal({ instance: id })));
    document.querySelectorAll('[data-power]').forEach(button => button.addEventListener('click', () => {
      const act = button.dataset.power;
      const performPowerAction = () => submitBackgroundTask(async () => {
        const result = await api(`/instances/${id}/power`, 'POST', { action: act });
        const expectedStatus = act === 'stop' ? 'stopped' : 'running';
        for (let attempt = 0; attempt < 10; attempt++) {
          const metrics = await api(`/instances/${id}/metrics?timeframe=hour`).catch(() => null);
          if (metrics?.live?.status === expectedStatus || !metrics?.live) break;
          if (attempt < 9) await new Promise(resolve => setTimeout(resolve, 500));
        }
        return result;
      }, {
        pending: act === 'stop' ? '关机任务已提交，正在后台执行' : act === 'start' ? '开机任务已提交，正在后台执行' : '重启任务已提交，正在后台执行',
        success: act === 'start' ? '已开机' : act === 'stop' ? '已关机' : '已发送重启指令',
        failure: '电源操作失败，请检查实例状态',
      });
      if (act === 'start') performPowerAction();
      else localAction(act === 'stop' ? '确认关机' : '确认重启', act === 'stop' ? `确认关闭服务器「${item.name}」吗？未保存的内存数据将会丢失。` : `确认立即重启服务器「${item.name}」吗？`, performPowerAction);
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
        submitBackgroundTask(() => api(`/instances/${id}/password`, 'POST', { password: values.password }), {
          pending: '密码重置任务已提交，正在后台执行',
          success: result => passwordChangeMessage(result.passwordMethod),
          failure: '密码重置失败，请检查实例状态',
        });
      }, { draft: false });
    }));
    document.querySelectorAll('[data-buy-traffic]').forEach(button => button.addEventListener('click', () => {
      const unitPrice = item.autoTrafficUnitPriceCents;
      if (!Number.isSafeInteger(unitPrice)) return flash('商品未配置流量单价，请联系管理员', true);
      if (!(Date.parse(item.trafficResetAt) > Date.now())) return flash('流量周期已变化，请刷新后重试', true);
      const reqKey = 'traffic-' + id + '-' + requestId();
      const body = zNoticeCard('本周期流量包', [
        '从钱包一次性扣款，立即生效，无需重启。',
        '剩余流量在重置时清零，续费月价不变。',
      ]) + field('购买流量（GB）', input('packageGB', { type: 'number', min: 1, max: 10000, step: 1, value: 10, required: true }))
        + zPanel([
          ['流量单价', formatMoney(unitPrice) + ' / GB'],
          ['重置时间', e(resetText)],
          ['钱包扣款', '<strong data-traffic-total aria-live="polite"></strong>'],
        ]);
      modal('购买流量', body, '确认购买', values => {
        const packageGB = Number(values.packageGB);
        const payload = { packageGB, totalCents: packageGB * unitPrice, resetAt: item.trafficResetAt, requestId: reqKey };
        submitBackgroundTask(() => api('/instances/' + id + '/traffic-packages', 'POST', payload), {
          pending: '正在购买流量包', success: '流量包已生效', failure: '购买流量包失败',
          refresh: () => rerender({ preserveScroll: true }),
        });
      }, { draft: false });
      const size = dialog.querySelector('[name="packageGB"]');
      const total = dialog.querySelector('[data-traffic-total]');
      const updatePrice = () => {
        total.textContent = size.validity.valid ? formatMoney(Number(size.value) * unitPrice) : '—';
      };
      size.addEventListener('input', updatePrice);
      updatePrice();
    }));
    document.querySelectorAll('[data-upgrade-open]').forEach(elBtn => elBtn.addEventListener('click', () => runAction(elBtn, async () => {
      const upData = await api(`/instances/${id}/upgrade-options`);
      const cur = upData.current;
      const opts = upData.options;
      const sel = { cpu: cur.cpu, memory: cur.memory, bandwidth: cur.bandwidth };
      const reqKey = `upg-${id}-${requestId()}`;
      const bwRule = opts.bandwidth || { type: 'step', min: 10, max: 1000, step: 10 };
      const bwMin = Number(bwRule.min);
      const bwMax = Number(bwRule.max);
      const bwStep = Math.max(1, Number(bwRule.step) || 1);
      const bwBase = Number(bwRule.base ?? bwMin);
      const bwLogScale = bwMin > 0 && bwMax / bwMin > 20;
      const bandwidthToSlider = value => {
        const bounded = Math.min(bwMax, Math.max(bwMin, Number(value)));
        if (bwLogScale) return Math.round(Math.log(bounded / bwMin) / Math.log(bwMax / bwMin) * 1000);
        return bounded;
      };
      const sliderToBandwidth = value => {
        const position = Number(value);
        const raw = bwLogScale
          ? bwMin * Math.pow(bwMax / bwMin, position / 1000)
          : position;
        const stepped = bwBase + Math.round((raw - bwBase) / bwStep) * bwStep;
        return Math.min(bwMax, Math.max(bwMin, stepped));
      };

      const changeTag = (oldV, newV, unit) => {
        if (newV === oldV) return '';
        const cls = newV > oldV ? 'success' : 'danger';
        return `<span class="badge ${cls}">${oldV}${unit} → ${newV}${unit}</span>`;
      };
      const optBtns = (key, list, unit) => list.map(v => btn(v + unit, `option ${sel[key] === v ? 'selected' : ''}`, `data-upg-key="${key}" data-upg-val="${v}"`)).join('');
      const bwControl = bwRule.choices
        ? `<div class="option-row">${optBtns('bandwidth', bwRule.choices, 'Mbps')}</div>`
        : `<div class="z-upg-bw-wrap"><div class="z-kv-inline"><input type="number" name="upgBandwidthNum" value="${sel.bandwidth}" step="1" style="width:130px"> <strong>Mbps</strong></div><input type="range" name="upgBandwidthRange" min="${bwLogScale ? 0 : bwMin}" max="${bwLogScale ? 1000 : bwMax}" step="${bwLogScale ? 1 : bwStep}" value="${bandwidthToSlider(sel.bandwidth)}" style="width:100%;accent-color:var(--blue)" aria-label="带宽上限"><small class="muted">可调整至 ${bwRule.min}–${bwRule.max} Mbps，每档 ${bwRule.step} Mbps</small></div>`;

      const bodyHtml = `
        ${zNoticeCard('升降级配置计费说明', [
          '先创建差价订单，支付或确认变更后应用配置。',
          '运行中的服务器将自动重启，服务会短暂中断。已关机的服务器保持关机。',
          '中途变更按当前计费周期剩余天数折算差价；降级差价在配置应用成功后退回钱包余额。',
        ], 'warning')}
        <div class="z-upg-body">
          <div class="z-upg-group"><div class="z-upg-head"><strong>CPU</strong><span data-upg-badge="cpu"></span></div><div class="option-row">${optBtns('cpu', opts.cpu, '核')}</div></div>
          <div class="z-upg-group"><div class="z-upg-head"><strong>内存</strong><span data-upg-badge="memory"></span></div><div class="option-row">${optBtns('memory', opts.memory, 'GB')}</div></div>
          <div class="z-upg-group"><div class="z-upg-head"><strong>带宽上限</strong><span data-upg-badge="bandwidth"></span></div>${bwControl}</div>
          <div class="z-setting-panel">
            ${zSettingRow('当前月费', `<strong>${formatMoney(upData.currentMonthlyPrice)} / 月</strong>`)}
            ${zSettingRow('变更后月费', '<strong id="upg-new-monthly">—</strong>')}
            ${zSettingRow('本次结算差价', '<strong id="upg-prorated" style="font-size:17px;color:var(--blue)">未变更</strong>', '按当前剩余周期自动折算；降级差价将自动退回钱包余额。')}
          </div>
        </div>
      `;

      modal('实例配置升降级', bodyHtml, '创建升降级订单', async () => {
        const res = await api(`/instances/${id}/upgrade`, 'POST', { ...sel, requestId: reqKey });
        dialog.close();
        await goTo(`/orders/order?id=${res.order.id}`);
      }, { draft: false });
      dialog.classList.add('wizard-dialog');

      let quoteVersion = 0;
      const refreshQuote = async () => {
        const version = ++quoteVersion;
        const unitMap = { cpu: '核', memory: 'GB', bandwidth: 'Mbps' };
        for (const k of Object.keys(unitMap)) {
          const b = dialog.querySelector(`[data-upg-badge="${k}"]`);
          if (b) b.innerHTML = changeTag(cur[k], sel[k], unitMap[k]);
        }
        const submitBtn = dialog.querySelector('.modal-footer [type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const q = await api(`/instances/${id}/upgrade/quote`, 'POST', { ...sel });
          if (version !== quoteVersion || !dialog.open || !submitBtn?.isConnected) return;
          const errBox = dialog.querySelector('.form-error');
          if (errBox) errBox.textContent = '';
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
          if (version !== quoteVersion || !dialog.open || !submitBtn?.isConnected) return;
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
        if (bwRange) bwRange.value = String(bandwidthToSlider(v));
        refreshQuote();
      });
      bwRange?.addEventListener('input', () => {
        const v = sliderToBandwidth(bwRange.value);
        sel.bandwidth = v;
        if (bwNum) bwNum.value = String(v);
        refreshQuote();
      });
      await refreshQuote();
    })));
    document.querySelectorAll('[data-resize]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const curDisk = Number(item.product.disk);
      if (curDisk >= 4096) { flash('系统盘已达容量上限 4096GB', true); return; }
      const unit = Number(item.product?.addonPrices?.dataDisk || 0);
      if (isOwner && !unit) { flash('未配置系统盘扩容单价，请联系管理员', true); return; }
      const reqKey = `sd-${id}-${requestId()}`;
      const quoteFor = sizeGB => systemDiskQuote(unit, sizeGB - curDisk, item.expiresAt);
      const notice = zNoticeCard('扩容说明', [
        '系统盘容量仅支持扩容，扩容后不可缩减。',
        ...(isOwner ? [t('每 100GB {price}，按新增 GB 比例计费。', { price: formatMoney(unit) }),
          fixedBilling ? '新增费用按当前计费周期剩余天数折算；下周期续费按调整后总月价计算。' : '系统盘扩容费用一次性收取。'] : []),
        '磁盘扩容完成后，运行中的服务器会自动重启，服务将短暂中断；已关机服务器会自动开机。',
        '部分系统仍需在重启后在线扩展分区。',
      ], 'warning');
      const body = notice
        + zNoticeCard('操作前请确认已做好重要数据快照或备份。', [], 'danger')
        + `<div class="z-box" style="margin:12px 0 4px"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>类型</th><th>当前容量</th><th>目标容量 (GB)</th></tr></thead><tbody><tr><td><strong>system (${e(sysDiskType)})</strong></td><td>${curDisk} GB</td><td><div class="z-kv-inline"><input name="sizeGB" type="number" min="${curDisk + 1}" max="4096" value="${Math.min(4096, curDisk + 10)}" required style="width:120px"> <span>GB</span></div></td></tr></tbody></table></div></div></div>`;
      const summary = isOwner ? `<div class="z-ip-price-line"><span>所需费用：<strong id="sd-charge-now">—</strong></span>${fixedBilling ? '<span class="muted">|</span><span>下周期续费：<strong id="sd-next-monthly">—</strong></span><span class="muted">|</span><span>较当前多付：<strong id="sd-monthly-delta">—</strong></span>' : ''}</div>` : '';
      modal('扩容系统盘', body + summary, isOwner ? '确认支付并扩容重启' : '确认扩容并重启', async values => {
        const sizeGB = Number(values.sizeGB);
        const quote = isOwner && quoteFor(sizeGB);
        if (isOwner && !quote) throw new Error(t('请先核对实例有效期和系统盘配置'));
        submitBackgroundTask(() => api(`/instances/${id}/resize-disk`, 'POST', {
          sizeGB, restartConfirmed: true, ...(quote && { requestId: reqKey, maxChargeCents: quote.chargedCents, monthlyDelta: quote.monthlyDelta }),
        }), {
          pending: '系统盘扩容任务已提交，正在后台执行',
          success: result => diskChangeMessage(t('系统盘扩容已完成'), result.restartStatus),
          failure: '系统盘扩容失败，请检查实例状态',
          refresh: () => rerender({ preserveScroll: true }),
        });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      if (!isOwner) return;
      const sizeInput = dialog.querySelector('[name="sizeGB"]');
      const updatePrice = () => {
        const quote = sizeInput.validity.valid && quoteFor(Number(sizeInput.value));
        dialog.querySelector('#sd-charge-now').textContent = quote ? formatMoney(quote.chargedCents) : '—';
        if (fixedBilling) {
          dialog.querySelector('#sd-next-monthly').textContent = quote ? formatMoney(Number(item.monthlyPrice || 0) + quote.monthlyDelta) + ' / 月' : '—';
          dialog.querySelector('#sd-monthly-delta').textContent = quote ? '+' + formatMoney(quote.monthlyDelta) + ' / 月' : '—';
        }
      };
      sizeInput.addEventListener('input', updatePrice);
      updatePrice();
    }));
    document.querySelectorAll('[data-data-disk]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const curData = Number(item.options?.dataDisk ?? 0);
      const minTarget = (Math.floor(curData / 100) + 1) * 100;
      if (minTarget > 4096) { flash('数据盘已达单盘最大容量上限 4096GB', true); return; }
      const unitPer100 = Number(item.product?.addonPrices?.dataDisk ?? 0);
      const remainMs = Math.max(0, Date.parse(item.expiresAt || '') - Date.now());
      const ratio = Math.min(1, Math.max(0.05, remainMs / (30 * 86400000)));
      const reqKey = `dd-${id}-${requestId()}`;
      const notice = zNoticeCard('添加 / 升级数据盘说明', [
        '数据盘以 100GB 为一档增购或扩容，支持挂载新盘及在线扩容已有数据盘。',
        !fixedBilling ? '数据盘按增购档位一次性收费。' : '新增费用按当前计费周期剩余天数折算；下周期续费按调整后总月价计算。',
        '磁盘操作完成后，运行中的服务器会自动重启，服务将短暂中断；已关机服务器会自动开机。',
      ], 'warning');
      const warn = zNoticeCard('扩容后容量不可缩减。新增数据盘挂载后需在系统内执行分区、格式化与挂载，操作前请做好重要数据备份。', [], 'danger');
      const tableHtml = `<div class="z-box" style="margin:12px 0 4px"><div class="z-box-body"><div class="table-wrap" style="margin:0"><table><thead><tr><th>磁盘</th><th>当前容量</th><th>目标容量 (GB)</th></tr></thead><tbody><tr><td><strong>data (${e(sysDiskType)})</strong></td><td>${curData ? `${curData} GB` : '未挂载'}</td><td><div class="quantity-stepper" style="width:190px"><button class="btn secondary" type="button" data-dd-step="-100">−</button><input name="sizeGB" type="number" min="${minTarget}" max="4096" step="100" value="${minTarget}" required><button class="btn secondary" type="button" data-dd-step="100">+</button></div></td></tr></tbody></table></div></div></div>`;
      const summaryHtml = `<div class="z-ip-price-line"><span>所需费用：<strong id="dd-charge-now">—</strong></span>${!fixedBilling ? '' : '<span class="muted">|</span><span>下周期续费：<strong id="dd-next-monthly">—</strong></span><span class="muted">|</span><span>较当前多付：<strong id="dd-monthly-delta">—</strong></span>'}</div>`;
      modal(curData > 0 ? '升级数据盘' : '添加数据盘', notice + warn + tableHtml + summaryHtml, '确认变更并重启', async values => {
        const sizeGB = Number(values.sizeGB);
        if (!Number.isInteger(sizeGB) || sizeGB < minTarget || sizeGB > 4096 || sizeGB % 100 !== 0) {
          throw new Error(`目标容量需为 100 的整数倍，且在 ${minTarget}–4096 GB 之间`);
        }
        submitBackgroundTask(() => api(`/instances/${id}/data-disk`, 'POST', { sizeGB, requestId: reqKey, restartConfirmed: true }), {
          pending: '数据盘任务已提交，正在后台执行',
          success: result => diskChangeMessage(result.action === 'resized'
            ? t('数据盘已扩容至 {size}GB', { size: sizeGB })
            : t('已挂载 {size}GB 数据盘（请在系统内初始化挂载）', { size: sizeGB }), result.restartStatus),
          failure: '数据盘操作失败，请检查实例状态',
          refresh: () => rerender({ preserveScroll: true }),
        });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
      const sizeInput = dialog.querySelector('[name="sizeGB"]');
      const updatePrice = () => {
        const raw = Number(sizeInput?.value || minTarget);
        const valid = Number.isFinite(raw) ? Math.min(4096, Math.max(minTarget, Math.round(raw / 100) * 100)) : minTarget;
        const diskCost = Math.ceil((valid - curData) / 100) * unitPer100;
        const deltaMonthly = fixedBilling ? diskCost : 0;
        const charge = !fixedBilling ? diskCost : diskCost > 0 ? Math.max(1, Math.round(diskCost * ratio)) : 0;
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
      const choices = (item.reinstallImages ?? item.product?.images)?.filter(Boolean) || [];
      if (!choices.length && !item.productless && item.image) choices.push(item.image);
      const sshKeys = await api('/security/ssh-keys').catch(() => []);
      const groupList = [...new Set(choices.map(imageGroup))];
      const currentImage = choices.includes(item.image) ? item.image : (choices[0] || '');
      const curGroup = imageGroup(currentImage);
      const notice = zNoticeCard('重装系统注意事项', [
        '重装会更换系统盘。原有操作系统、软件和数据将无法从实例访问，重装完成后旧系统盘会从节点删除。',
        '重装只替换系统盘，附加数据盘会在 PVE 中原样保留并重新挂载。',
      ], 'info');
      const snapWarn = zNoticeCard('请先备份重要数据。有快照的实例需要删除快照后才能重装。', [], 'danger');
      const versionsFor = grp => choices.filter(c => imageGroup(c) === grp);
      const body = notice + snapWarn
        + `<div class="image-fields">
            ${field('镜像', osSelectHtml('imgGroup', groupList, curGroup))}
            ${field('版本', select('image', versionsFor(curGroup), currentImage))}
          </div>`
        + `<div class="z-modal-field"><span class="z-modal-label">登录方式</span><div class="radio-row"><label><input type="radio" name="reinstallAuth" value="password" checked> 密码</label><label><input type="radio" name="reinstallAuth" value="ssh"${sshKeys.length ? '' : ' disabled'}> SSH 密钥${sshKeys.length ? '' : '（未配置）'}</label></div></div>`
        + `<div data-reinstall-pwd-wrap><div class="z-modal-field"><span class="z-modal-label">登录密码 ${zTipIcon('10-128 位；留空则沿用原密码或随机生成')}</span><div class="z-pwd-gen-group"><div class="password-input-wrap"><input name="reinstallPassword" type="password" placeholder="留空沿用当前密码" minlength="10" maxlength="128" autocomplete="new-password"><button type="button" class="password-eye-btn" data-toggle-password aria-label="显示密码" aria-pressed="false">${icon('eye')}</button></div><button type="button" class="btn primary z-pwd-gen-btn" data-fill-gen-pwd="reinstallPassword">${icon('copy')}<span>自动生成密码</span></button></div></div></div>`
        + `<div data-reinstall-ssh-wrap hidden>${field('选择 SSH 密钥', select('sshKeyId', sshKeys.map(k => [String(k.id), k.name]), sshKeys[0] ? String(sshKeys[0].id) : '', '请选择 SSH 密钥'))}</div>`
        + field('输入 REINSTALL 确认重装', input('confirmText', { required: true, placeholder: '输入 REINSTALL 确认' }));

      modal('重装系统', body, '确认', async values => {
        if (String(values.confirmText || '').trim().toUpperCase() !== 'REINSTALL') throw new Error('请输入 REINSTALL 确认重装系统');
        const payload = { image: values.image || item.image };
        if (values.reinstallAuth === 'ssh' && values.sshKeyId) payload.sshKeyId = Number(values.sshKeyId);
        else if (values.reinstallPassword) payload.password = values.reinstallPassword;
        submitBackgroundTask(() => api(`/instances/${id}/reinstall`, 'POST', payload), {
          pending: '重装任务已提交，正在后台执行',
          success: result => result?.queued ? `重装任务已排队，正在下载系统模板（任务 #${result.job?.id || '—'}）` : '系统重装已完成',
          failure: '系统重装失败，请检查节点任务与实例状态',
          refresh: result => result?.queued ? undefined : rerender(),
        });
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
    document.querySelector('[data-sg-refresh]')?.addEventListener('click', event =>
      runAction(event.currentTarget, () => rerender({ preserveScroll: true })));
    document.querySelector('[data-sg-join]')?.addEventListener('click', async () => {
      const sel = document.querySelector('[name="sgSelectId"]');
      const gid = Number(sel?.value || 0);
      if (!gid) { flash('请先选择要加入的安全组', true); return; }
      const targetName = sgList.find(g => Number(g.id) === gid)?.name || `#${gid}`;
      localAction('提示', `您确定将实例加入安全组 ${targetName} 吗？`, async () => {
        submitBackgroundTask(() => api(`/instances/${id}/security-group`, 'POST', { groupId: gid }), {
          pending: '安全组绑定任务已提交，正在后台同步',
          success: updated => {
            const synced = updated.firewallSyncStatus === 'synced';
            return synced ? '安全组已绑定并同步' : (updated.firewallSyncError || '安全组已绑定，等待节点同步');
          },
          failure: '安全组绑定失败，请检查实例状态',
          refresh: () => rerender({ preserveScroll: true }),
        });
      });
    });
    document.querySelector('[data-sg-unbind]')?.addEventListener('click', () => localAction(
      '提示', '确定从安全组中移除该实例吗？',
      async () => {
        submitBackgroundTask(() => api(`/instances/${id}/security-group`, 'POST', { groupId: null }), {
          pending: '安全组解绑任务已提交，正在后台执行',
          success: '已解除安全组关联',
          failure: '安全组解绑失败，请检查实例状态',
        });
      }
    ));
    document.querySelectorAll('[data-firewall-sync]').forEach(btnEl => btnEl.addEventListener('click', () => runAction(btnEl, async () => {
      try {
        await api(`/instances/${id}/firewall/sync`, 'POST', {});
        flash('安全组规则已同步');
      } finally { await rerender({ preserveScroll: true }); }
    })));
    const openAddIpModal = (ipKind) => {
      const isV6 = ipKind === 'ipv6';
      const unitMonthly = Number(item.product?.addonPrices?.[isV6 ? 'ipv6' : 'ipv4'] ?? 0);
      const remainMs = Math.max(0, Date.parse(item.expiresAt || '') - Date.now());
      const ratio = Math.min(1, Math.max(0.05, remainMs / (30 * 86400000)));
      const notice = zNoticeCard('新增 IP 计费与重启提醒', [
        `将自动从节点「${isV6 ? 'IPv6 地址库' : '独立公网 IPv4 地址池'}」分配地址并配置到实例网卡。`,
        '新增费用按当前计费周期剩余天数折算，下周期续费按新增后总月价计算。',
        '确认后自动完成地址分配，并根据当前电源状态重启或开机。重启期间服务会短暂中断。',
      ], 'warning');
      const summary = `<div class="z-ip-price-line"><span>所需费用：<strong id="ip-charge-now">—</strong></span><span class="muted">|</span><span>下周期续费：<strong id="ip-next-monthly">—</strong></span></div>`;
      modal('添加 IP 地址', notice + summary, '确认', async () => {
        const version = routeVersion.value;
        submitBackgroundTask(async () => {
          const result = await api(`/instances/${id}/${ipKind}`, 'POST', { count: 1 });
          const powerAction = result.powerStatus === 'stopped' ? 'start' : result.powerStatus === 'running' ? 'reboot' : null;
          if (powerAction && cap.power) {
            try {
              await api(`/instances/${id}/power`, 'POST', { action: powerAction });
            } catch {
              return { ...result, powerAction, restartError: true };
            }
          }
          return { ...result, powerAction, restartError: Boolean(powerAction && !cap.power) };
        }, {
          pending: 'IP 分配及重启任务已提交，正在后台执行',
          success: res => {
            let message = t('已自动分配 {kind}：{addresses}', { kind: isV6 ? 'IPv6' : 'IPv4', addresses: (res.added || []).join(', ') });
            if (res.restartError) message += ' ' + t('自动重启失败，请手动重启后使用此 IP。');
            else if (res.powerAction === 'start') message += ' ' + t('服务器已开机，网络配置已应用。');
            else if (res.powerAction === 'reboot') message += ' ' + t('服务器已重启，网络配置已应用。');
            else message += ' ' + t('未能确认电源状态，请检查网络配置是否已生效。');
            return message;
          },
          failure: 'IP 添加失败，请检查实例状态',
          refresh: async res => {
            if (version !== routeVersion.value) return;
            const rendering = rerender({ preserveScroll: true });
            const refreshVersion = routeVersion.value;
            await rendering;
            if (refreshVersion !== routeVersion.value) return;
          },
        });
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
    document.querySelector('[data-remove-ipv6]')?.addEventListener('click', event => runAction(event.currentTarget, async () => {
      const path = ownerId ? `/admin/instances/${id}/ipv6` : `/instances/${id}/ipv6`;
      const removableIpv6 = [...new Set([...(item.ipv6Addresses || []), item.ipv6,
        ...(item.networkNics || []).filter(nic => nic.purpose !== 'private' && nic.publicIpv6).map(nic => nic.ipv6)].filter(address => address?.includes(':')))];
      if (!removableIpv6.length) throw new Error('没有可单独删除的 IPv6 地址');
      modal('删除 IPv6 地址', ipv6RemovalNotice() + field('选择要删除的 IPv6', select('address', removableIpv6.map(address => [address, address]), removableIpv6[0])), '删除所选地址', async values => {
        submitBackgroundTask(() => api(`${path}?address=${encodeURIComponent(values.address)}`, 'DELETE'), {
          pending: 'IPv6 删除任务已提交，正在后台执行',
          success: result => {
            let message = result.refundCents > 0
              ? t('IPv6 已移除，已退回 {amount}', { amount: formatMoney(result.refundCents) }) : t('IPv6 已移除');
            if (result.restartRequired) message += ' ' + t('自动开机未能确认，请检查电源状态。');
            return message;
          },
          failure: 'IPv6 删除失败，请检查实例状态',
          refresh: () => rerender({ preserveScroll: true }),
        });
      }, { draft: false });
      dialog.querySelector('button[type="submit"]')?.classList.add('danger');
    }));
    document.querySelector('[data-terminate-instance]')?.addEventListener('click', event => runAction(event.currentTarget, async () => {
      const path = `/instances/${id}/termination`;
      const quote = await api(path);
      if (!quote.eligible) throw new Error(quote.reason);
      modal('删除实例', zNoticeCard('确认后将停机并销毁此实例，磁盘与快照无法恢复。备份按节点策略处理。', [], 'danger')
        + zPanel([['实例', e(item.name)], ['预计退回余额', `<strong>${formatMoney(quote.amount)}</strong>`]]),
      '确认销毁并退款', () => submitBackgroundTask(async () => {
        const order = await api(path, 'POST', { quoteKey: quote.key });
        await goTo(`/orders/order?id=${order.id}`);
      }, { pending: '删除请求已提交，正在后台终止服务', success: '删除请求已受理，正在终止服务', failure: '删除实例失败，请检查实例状态', refresh: null }), { draft: false });
      dialog.querySelector('button[type="submit"]')?.classList.add('danger');
    }, '查询中…'));
    document.querySelector('[data-nic-bandwidth]')?.addEventListener('click', event => runAction(event.currentTarget, async () => {
      const path = `/instances/${id}/network-bandwidth`;
      const { totalMbps, nics } = await api(path);
      const rows = nics.map(({ slot, bandwidthMbps }) => field(`${slot} 限速（Mbps）`,
        `<div class="nic-bandwidth-control"><input type="range" data-nic-bandwidth-slider="${e(slot)}" min="0.001" max="${totalMbps - (nics.length - 1) / 1000}" step="0.001" value="${bandwidthMbps}" aria-label="调整 ${e(slot)} 限速"><input type="number" name="${e(slot)}" min="0.001" max="${totalMbps}" step="0.001" value="${bandwidthMbps}" required><span>Mbps</span></div>`)).join('');
      modal('分配各网卡限速', `<p class="muted">${e(t('套餐总带宽 {bandwidth} Mbps。拖动滑块分配各网卡限速，合计不能超过套餐带宽。', { bandwidth: totalMbps }))}</p><div class="modal-grid">${rows}</div><div class="nic-bandwidth-total" data-nic-bandwidth-total></div>`, '保存分配', async values => {
        const allocation = Object.fromEntries(nics.map(({ slot }) => [slot, Number(values[slot])]));
        const problem = nicAllocationProblem(allocation, totalMbps, { requirePositive: true });
        if (problem) throw new Error(t(nicAllocationMessages[problem]));
        dialog.close();
        flash('网卡带宽配置任务已提交，正在后台执行');
        void api(path, 'PATCH', { allocation }).then(async () => {
          flash('网卡带宽分配已更新');
          try { await rerender({ preserveScroll: true }); }
          catch { flash('任务已完成，但页面刷新失败，请手动刷新', true); }
        }, error => flash(error?.message || '网卡带宽配置失败，请检查实例状态', true));
      }, { draft: false });
      const controls = nics.map(({ slot }) => ({ slot, slider: dialog.querySelector(`[data-nic-bandwidth-slider="${slot}"]`), number: dialog.querySelector(`[name="${slot}"]`) }));
      const totalLabel = dialog.querySelector('[data-nic-bandwidth-total]');
      const updateTotal = () => {
        const allocation = Object.fromEntries(controls.map(item => [item.slot, Number(item.number.value)]));
        const used = nicBandwidthTotal(allocation) / 1000;
        totalLabel.textContent = t('已分配 {total} / {plan} Mbps', { total: used, plan: totalMbps });
        totalLabel.classList.toggle('is-over-limit', Boolean(nicAllocationProblem(allocation, totalMbps, { requirePositive: true })));
      };
      const applySlider = item => {
        item.number.value = item.slider.value;
        const budget = Math.round(totalMbps * 1000);
        const rates = new Map(controls.map(control => [control, Math.max(1, Math.round(Number(control.slider.value) * 1000))]));
        let excess = [...rates.values()].reduce((sum, value) => sum + value, 0) - budget;
        for (const other of [...controls].reverse()) {
          if (other === item) continue;
          const rate = rates.get(other);
          const reduction = Math.min(Math.max(0, excess), rate - 1);
          other.slider.value = other.number.value = String((rate - reduction) / 1000);
          excess -= reduction;
        }
        updateTotal();
      };
      for (const item of controls) {
        item.slider.addEventListener('input', () => applySlider(item));
        item.number.addEventListener('input', () => {
          if (item.number.validity.valid) item.slider.value = item.number.value;
          updateTotal();
        });
      }
      updateTotal();
    }, '正在读取网卡…'));
    document.querySelector('[data-switch-dedicated]')?.addEventListener('click', () => localAction(
      '切换为独立公网 IP 模式',
      '切换后将从节点公网池自动分配独立 IPv4、切换网卡至公网直连，并自动清理该实例现有的 NAT 端口映射规则。是否确认切换？',
      () => submitBackgroundTask(() => api(`/instances/${id}/network-mode`, 'POST', { networkMode: 'dedicated' }), {
        success: res => `已切换为独立 IP 模式（${res.instance?.ipv4 || ''}）`,
        failure: '切换网络模式失败，请检查实例状态',
      })
    ));
    const natRoot = document.querySelector('#instance-nat');
    if (natRoot) {
      const updateNatTable = refreshableTable(natRoot);
      const natStatus = document.querySelector('#nat-load-status');
      const natQuotaEl = document.querySelector('#nat-quota-text');
      const natAddBtn = document.querySelector('[data-nat-add]');
      const renderNatTable = async () => {
        if (natAddBtn) natAddBtn.disabled = true;
        let nat;
        try {
          nat = await api(`/instances/${id}/nat-rules`);
        } catch (error) {
          if (error.status === 401) throw error;
          if (!natRoot.isConnected) return;
          natRoot.hidden = true;
          if (natQuotaEl) natQuotaEl.textContent = '—';
          natStatus.hidden = false;
          natStatus.innerHTML = alertBox(e('端口映射加载失败'), 'error') + btn('重试', 'secondary', 'data-nat-retry', 'refresh');
          return;
        }
        if (!natRoot.isConnected) return;
        if (natStatus) natStatus.hidden = true;
        natRoot.hidden = false;
        const natRules = nat.rules || [];
        const maxNatRules = nat.maxRules ?? null;
        if (natQuotaEl) natQuotaEl.textContent = `${natRules.length} / ${maxNatRules === 0 ? t('不限') : maxNatRules ?? t('未配置')}`;
        if (natAddBtn) {
          const full = maxNatRules > 0 && natRules.length >= maxNatRules;
          natAddBtn.disabled = full || maxNatRules === null;
          natAddBtn.innerHTML = full ? e('已达上限') : `${icon('plus')}${e('新增端口映射')}`;
        }
        updateNatTable({
          simple: true,
          columns: ['公网地址', '私网地址', '协议', '状态', ...(canManageNatRules ? ['操作'] : [])],
          rows: natRules.map(rule => record(rule, [e(natEndpoint(rule.publicIp, rule.publicPort, rule.publicPortEnd)), e(natEndpoint(rule.privateIp, rule.privatePort, rule.privatePortEnd)), e(rule.protocol.toUpperCase()), statusBadge(rule.status, rule.status === 'disabled' ? '已停用' : undefined), ...(canManageNatRules ? [btn('删除', 'text-btn danger', `data-nat-delete="${e(rule.id)}"`)] : [])])),
          emptyMarkup: '<span class="muted">暂无数据</span>',
        });
      };
      natStatus?.addEventListener('click', async event => {
        const retry = event.target.closest('[data-nat-retry]');
        if (!retry || retry.disabled) return;
        retry.disabled = true;
        await renderNatTable();
        if (!natRoot.isConnected) return;
        if (natRoot.hidden) natStatus.querySelector('[data-nat-retry]')?.focus();
        else natRoot.querySelector('.table-wrap')?.focus();
      });
      natRoot.addEventListener('click', event => {
        const delBtn = event.target.closest?.('[data-nat-delete]');
        if (!delBtn) return;
        localAction('删除端口映射', '删除后公网端口将立即释放。', () => submitBackgroundTask(() => api(`/instances/${id}/nat-rules/${delBtn.dataset.natDelete}`, 'DELETE'), {
          success: '端口映射已删除', failure: '端口映射删除失败，请检查实例状态', refresh: renderNatTable,
        }));
      });
      natAddBtn?.addEventListener('click', () => modal('新增端口映射', field('公网端口', input('publicPort', { type: 'number', min: 1, max: 65535, placeholder: '留空自动分配' })) + field('私网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22, required: true })) + field('协议', select('protocol', [['tcp', 'TCP'], ['udp', 'UDP'], ['tcp+udp', 'TCP+UDP']], 'tcp')), '保存', async values => {
        const payload = { publicPort: values.publicPort ? Number(values.publicPort) : null, privatePort: Number(values.privatePort), protocol: values.protocol };
        submitBackgroundTask(() => api(`/instances/${id}/nat-rules`, 'POST', payload), {
          success: '端口映射已创建', failure: '端口映射创建失败，请检查实例状态', refresh: renderNatTable,
        });
      }));
      await renderNatTable();
    }
    const taskRoot = document.querySelector('#instance-task-list');
    const backupRoot = document.querySelector('#backup-list');
    const taskTypeMap = {
      backup_create: '创建备份',
      backup_upload: '上传云端备份',
      backup_restore: '恢复备份',
      backup_delete: '删除备份',
      instance_reinstall: '重装系统',
      snapshot_create: '创建快照',
      snapshot_rollback: '回滚快照',
      snapshot_delete: '删除快照',
    };
    const snapshotRoot = document.querySelector('#snapshot-list');
    const updateSnapshotTable = refreshableTable(snapshotRoot);
    const updateTaskTable = refreshableTable(taskRoot);
    const updateBackupTable = refreshableTable(backupRoot);
    const renderSnapshotTable = createPollingRefresh(snapshotRoot, async () => {
      const snapshotData = await api(`/instances/${id}/snapshots`);
      if (!snapshotRoot.isConnected) return;
      const snaps = snapshotData.snapshots || [];
      const maxSnaps = snapshotData.maxSnapshots ?? null;
      const snapQuotaEl = document.querySelector('#snapshot-quota-text');
      if (snapQuotaEl) snapQuotaEl.textContent = `${snaps.length} / ${maxSnaps === 0 ? t('不限') : maxSnaps ?? t('未配置')}`;
      const snapSubmitControl = document.querySelector('#z-snapshot-submit-control');
      if (snapSubmitControl) snapSubmitControl.disabled = maxSnaps === null || maxSnaps > 0 && snaps.length >= maxSnaps;
      updateSnapshotTable(snapshotTable(snaps, { managed: true }));
    });
    let snapshotTaskRevision;
    let snapshotRefreshPending = null;
    const activeTask = task => task.status === 'pending' || task.status === 'running';
    let taskPage = { page: 1, pageSize: detailPageSize };
    const renderTaskTable = createPollingRefresh(taskRoot, async (request = taskPage) => {
      const params = new URLSearchParams({ page: request.page, pageSize: request.pageSize });
      if (backupRoot) params.set('includeBackups', '1');
      const data = await api(`/instances/${id}/tasks?${params}`);
      if (!taskRoot.isConnected) return;
      const tasks = data.tasks || [];
      if (data.pagination) taskPage = data.pagination;
      updateTaskTable({
        simple: true,
        pagination: data.pagination,
        onPage: renderTaskTable,
        columns: ['任务 ID', '类型', '对象', '状态', '进度 / 说明', '创建时间', '操作'],
        rows: tasks.map(t => {
          const badgeTone = t.status === 'completed' ? 'active' : t.status === 'failed' ? 'pending' : t.status === 'cancelled' ? 'cancelled' : t.status === 'running' ? 'warning' : 'pending';
          const statusLabel = t.status === 'pending' ? '排队中' : t.status === 'running' ? '执行中' : t.status === 'completed' ? '已完成' : t.status === 'cancelled' ? '已取消' : '失败';
          const progress = (!t.error || activeTask(t)) ? jobProgressHtml(t) : '';
          const error = t.error ? `<div class="negative">${e(t.error)}</div>` : '';
          const detailCell = progress + error || '<span class="muted">—</span>';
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
      const activeTasks = data.activeTasks ?? tasks.filter(activeTask);
      const backupActive = backupRoot?.isConnected && renderBackupTable(data, activeTasks);
      // Avoid calling the node's snapshot API while only backup uploads are progressing.
      const snapshotTasks = activeTasks.filter(t => t.type?.startsWith('snapshot_') || t.type === 'backup_restore');
      const revision = snapshotTasks.map(t => `${t.id}:${t.status}`).join(',');
      if (revision !== snapshotTaskRevision || (!snapshotRefreshPending && snapshotTasks.length)) {
        snapshotTaskRevision = revision;
        const refresh = renderSnapshotTable().catch(() => {
          if (snapshotRefreshPending === refresh) snapshotTaskRevision = undefined;
        }).finally(() => {
          if (snapshotRefreshPending === refresh) snapshotRefreshPending = null;
        });
        snapshotRefreshPending = refresh;
      }
      return activeTasks.length > 0 || backupActive;
    });
    if (snapshotRoot) {
      if (!taskRoot) await renderSnapshotTable();
      setupForm('#z-snapshot-inline-form', async (values, form) => {
        const res = await api(`/instances/${id}/snapshots`, 'POST', { name: values.name, description: values.description || '', vmstate: values.vmstate === 'on' });
        form.reset();
        if (res?.queued) {
          flash(`当前实例有任务进行中，快照创建已自动排队（任务 #${res.job?.id || '—'}）`);
          // A fast worker can finish before the next active-task query.
          snapshotTaskRevision = undefined;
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
            submitBackgroundTask(() => api(`/instances/${id}/snapshots/${encodeURIComponent(rbBtn.dataset.snapshotRollback)}/rollback`, 'POST', {}), {
              pending: '快照回滚任务已提交，正在后台执行',
              success: res => res?.queued ? `快照回滚已自动排队（任务 #${res.job?.id || '—'}）` : '快照回滚已完成',
              failure: '快照回滚失败，请检查实例状态',
              refresh: async () => { await renderSnapshotTable(); await renderTaskTable(); },
            });
          });
          return;
        }
        const delBtn = event.target.closest?.('[data-snapshot-delete]');
        if (delBtn) {
          localAction('提示', `确认要删除快照 ${delBtn.dataset.snapshotDelete} 吗？删除后，该快照将被永久移除且无法恢复，请谨慎操作。`, async () => {
            submitBackgroundTask(() => api(`/instances/${id}/snapshots/${encodeURIComponent(delBtn.dataset.snapshotDelete)}`, 'DELETE'), {
              pending: '快照删除任务已提交，正在后台执行',
              success: res => res?.queued ? `快照删除已自动排队（任务 #${res.job?.id || '—'}）` : '快照已删除',
              failure: '快照删除失败，请检查实例状态',
              refresh: async () => { await renderSnapshotTable(); await renderTaskTable(); },
            });
          });
        }
      });
    }
    if (taskRoot) {
      taskRoot.addEventListener('click', event => {
        const cancelBtn = event.target.closest?.('[data-cancel-task]');
        if (!cancelBtn) return;
        const jobId = cancelBtn.dataset.cancelTask;
        localAction('取消排队任务', `确定取消尚未执行的任务 #${jobId} 吗？`, () => submitBackgroundTask(() => api(`/instances/${id}/tasks/${jobId}/cancel`, 'POST', {}), {
          success: `任务 #${jobId} 已取消`, failure: `任务 #${jobId} 取消失败`, refresh: renderTaskTable,
        }));
      });
    }
    const renderBackupTable = (backupData, activeTasks) => {
      const modeLabel = mode => ({ local: '本地', cloud: '远程云端', local_staging_cloud: '暂存+云端' }[mode] || mode);
      const backups = backupData.backups || [];
      const backupCount = backups.filter(b => b.status !== 'deleted').length;
      const maxBackups = backupData.maxBackups ?? null;
      const bkQuotaEl = document.querySelector('#backup-quota-text');
      if (bkQuotaEl) bkQuotaEl.textContent = `${backupCount} / ${maxBackups === 0 ? t('不限') : maxBackups ?? t('未配置')}`;
      const bkSubmit = document.querySelector('#z-backup-submit');
      if (bkSubmit) {
        const full = maxBackups > 0 && backupCount >= maxBackups;
        bkSubmit.disabled = full || maxBackups === null;
        bkSubmit.textContent = full ? '已达上限' : '立即备份';
      }
      const taskByBackupId = new Map(activeTasks.filter(task => task.backupId).map(task => [task.backupId, task]));
      updateBackupTable({
        simple: true,
        columns: ['名称', '模式', '状态', '进度', '创建时间', '操作'],
        rows: backups.map(backup => {
          const task = taskByBackupId.get(backup.id);
          const uploadStatus = ['uploading', 'pausing'].includes(backup.status);
          const status = task && !uploadStatus ? (task.status === 'pending' ? 'queued' : 'running') : backup.status;
          const badge = statusBadge(status, status === 'pausing' ? '正在暂停上传' : status === 'paused' ? '上传已暂停' : undefined) + (backup.errorMessage ? `<div class="muted">${e(backup.errorMessage)}</div>` : '');
          const pause = status === 'uploading' ? btn('强制暂停', 'text-btn danger', `data-backup-pause="${backup.id}"`) : '';
          const retry = ['failed', 'paused'].includes(status)
            ? btn(status === 'paused' ? '继续上传' : '重试', 'text-btn', `data-backup-retry="${backup.id}"`) : '';
          const restore = status === 'completed' ? btn('恢复', 'text-btn', `data-backup-restore="${backup.id}"`, 'refresh') : '';
          const remove = task || uploadStatus || status === 'deleted' ? '' : btn('删除', 'text-btn danger', `data-backup-delete="${backup.id}"`);
          const actions = `<span class="action-row" style="margin-top:0">${pause + retry + restore + remove || '—'}</span>`;
          return record(backup, [e(backup.name), e(modeLabel(backup.storageMode)), badge, backupProgressHtml(backup, task), date(backup.createdAt), actions]);
        }),
        emptyMarkup: '<span class="muted">暂无数据</span>'
      });
      return backups.some(backup => ['queued', 'running', 'uploading', 'pausing', 'restoring', 'deleting'].includes(backup.status));
    };
    if (backupRoot) {
      backupRoot.addEventListener('click', async event => {
        const pauseBtn = event.target.closest?.('[data-backup-pause]');
        if (pauseBtn) {
          await runAction(pauseBtn, async () => {
            await api(`/instances/${id}/backups/${pauseBtn.dataset.backupPause}/pause`, 'POST', {});
            flash('已请求暂停上传');
            await renderTaskTable();
          });
          return;
        }
        const retryBtn = event.target.closest?.('[data-backup-retry]');
        if (retryBtn) {
          await runAction(retryBtn, async () => {
            const result = await api(`/instances/${id}/backups/${retryBtn.dataset.backupRetry}/retry`, 'POST', {});
            flash(`已重新排队（任务 #${result.job?.id || '—'}）`);
            await renderTaskTable();
          });
          return;
        }
        const restoreBtn = event.target.closest?.('[data-backup-restore]');
        if (restoreBtn) {
          localAction('提示', '确认恢复到选定的备份副本吗？恢复到选定的备份副本将会覆盖您云服务器上的现有数据和现有快照，无法恢复，请确保在操作前已经保存所有重要信息。', async () => {
            submitBackgroundTask(() => api(`/instances/${id}/backups/${restoreBtn.dataset.backupRestore}/restore`, 'POST', {}), {
              pending: '备份恢复任务已提交，正在后台执行',
              success: result => `恢复任务已排队（任务 #${result.job?.id || '—'}）`,
              failure: '备份恢复失败，请检查实例状态',
              refresh: async () => { snapshotTaskRevision = undefined; await renderTaskTable(); },
            });
          });
          return;
        }
        const delBtn = event.target.closest?.('[data-backup-delete]');
        if (delBtn) {
          localAction('提示', '确认要删除该备份副本吗？删除后，该备份将被永久移除（含本地暂存与云端文件）且无法恢复，请谨慎操作。', async () => {
            submitBackgroundTask(() => api(`/instances/${id}/backups/${delBtn.dataset.backupDelete}`, 'DELETE'), {
              pending: '备份删除任务已提交，正在后台执行',
              success: result => `删除任务已排队（任务 #${result.job?.id || '—'}）`,
              failure: '备份删除失败，请检查实例状态',
              refresh: renderTaskTable,
            });
          });
        }
      });
      setupForm('#z-backup-inline-form', async values => {
        const result = await api(`/instances/${id}/backups`, 'POST', { name: values.name || undefined });
        flash(result.queued ? `当前实例有任务进行中，备份已自动排队（任务 #${result.job?.id || '—'}）` : `备份任务已排队（任务 #${result.job?.id || '—'}）`);
        await renderTaskTable();
      });
    }
    if (taskRoot) await renderTaskTable();
    document.querySelectorAll('[data-rescue]').forEach(btnEl => btnEl.addEventListener('click', () => {
      if (item.rescueMode) {
        const exitNotice = zNoticeCard('退出救援模式说明', [
          ...(item.rescueRecoveryPending ? ['上次切换未完成，此操作会尝试恢复。'] : []),
          '将卸载救援光盘、恢复原引导设置并自动启动实例。',
        ], 'info');
        modal('退出救援模式', exitNotice, '确认退出并重启', async (_values, form) => {
          submitBackgroundTask(() => api(`/instances/${id}/rescue`, 'POST', { mode: 'exit' }), {
            pending: '退出救援模式任务已提交，正在后台执行',
            success: '已退出救援模式，实例已重启恢复正常引导',
            failure: '退出救援模式失败，请检查实例状态',
          });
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
        submitBackgroundTask(() => api(`/instances/${id}/rescue`, 'POST', { mode: 'enter', osType: values.osType || defaultOs }), {
          pending: '进入救援模式任务已提交，正在后台挂载镜像并重启',
          success: '已进入救援模式并自动重启，请通过 VNC 控制台连接',
          failure: '进入救援模式失败，请检查实例状态',
        });
      }, { draft: false });
      dialog.classList.add('wizard-dialog');
    }));
  });
}
export async function ticketDetail(id) {
  const item = await api(`/tickets/${id}`);
  return view('工单详情', pageHead(item.title, link('/tickets','返回工单','secondary', 'back')) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>工单信息</h2></div>${zPanel([
    ['工单编号', `#${item.id} / ${e(item.category)}`],
    ['当前状态', statusBadge(item.status)],
    ['优先级', e(ticketPriorityLabel(item.priority))],
    ['SLA 截止', date(item.slaDueAt)],
    ...(item.instanceId ? [['关联产品', aId(`/cloud-servers/server?id=${item.instanceId}`, item.instanceId)]] : [])
  ])}</section><section class="z-section-block"><div class="z-section-head"><h2>沟通记录</h2></div><div class="z-box" style="padding:16px"><div class="thread" style="margin-top:0">${item.messages.map(message => `<article><strong>${message.author === 'admin' ? '平台运营' : '客户'}</strong><small>${date(message.createdAt)}</small><p data-i18n-skip>${e(message.content)}</p></article>`).join('')}</div>${item.status === 'open' ? `<form id="reply-form" style="margin-top:16px">${field('回复',area('content','输入回复内容'))}<div class="form-actions">${btn('关闭工单','secondary','data-ticket-close')}<button class="btn primary" type="submit">回复</button></div><p class="form-error" role="alert"></p></form>` : ''}</div></section></div>`, () => {
    setupForm('#reply-form',async values=>{await api(`/tickets/${id}/replies`,'POST',values); await rerender();});
    document.querySelector('[data-ticket-close]')?.addEventListener('click', () => localAction('关闭工单', '关闭后的工单将停止接收回复。', () => submitBackgroundTask(() => api(`/tickets/${id}/close`, 'POST', {}), {
      success: '工单已关闭', failure: '关闭工单失败，请检查工单状态',
    })));
  });
}
export async function noticeDetail(id) {
  const item = await api(`/notices/${id}`);
  return view('公告详情', pageHead('公告详情',link('/notices','返回公告','secondary', 'back')) + tile(item.title,`<small>${date(item.createdAt)}</small><p class="prose">${e(item.content)}</p>`));
}
export const serviceState = row => ['active', 'running', 'stopped'].includes(row.status) && Date.parse(row.expiresAt) <= Date.now() ? 'expired' : row.status;
export function instanceBillingBadge(instance) {
  if (instance.lifecycleAction === 'refund_destroy') return statusBadge('pending', t('退款处理中'));
  const state = serviceState(instance);
  if (['active', 'running', 'stopped'].includes(state)) return statusBadge('active', t('服务有效'));
  return statusBadge(state, state === 'suspended' ? t('已暂停') : undefined);
}
export const adminTab = (section, spec) => list({ ...spec, navigation:adminNav(section) });
export const ipPoolStatuses = { available: '可用', reserved: '已预留', allocated: '已分配', cooldown: '冷却中', gateway: '等待网关释放', disabled: '已停用' };
export const selectedIpPoolNode = () => new URLSearchParams(location.search).get('node') || '';
export function setIpPoolNode(nodeId) {
  if (selectedIpPoolNode() === nodeId) return;
  const url = new URL(location.href);
  if (nodeId) url.searchParams.set('node', nodeId);
  else url.searchParams.delete('node');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}
export async function adminIpPoolPage(section) {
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
  // 库名随地址库变化：IPv4 页面同时包含 NAT 和独立公网两种池类型。
  const poolName = ipv6 ? 'IPv6' : 'IPv4 / NAT';
  // 写入中文原文，由页面的翻译机制处理英文显示，和页面上其他文字一致。
  const poolSummary = () => `全库 ${poolName} · 可用 ${addresses.filter(row => row.status === 'available').length} 个 · 已分配或预留 ${addresses.filter(row => ['allocated', 'reserved'].includes(row.status)).length} 个`;
  const makeRows = () => addresses.map(row => {
    const nodeName = nodes.get(row.nodeId);
    const ownership = row.gatewayOwner
      ? `<div>网关 #${e(row.gatewayOwner.vmid || '—')}${row.gatewayOwner.name ? `<small>${e(row.gatewayOwner.name)}</small>` : ''}</div>`
      : row.instanceId ? '实例 #' + row.instanceId : '—';
    return record({ ...row, nodeName }, [
      ipv6 ? `<span class="z-value-text">${e(row.ip)}</span>` : e(row.ip),
      e(nodeLabel(row.nodeId)),
      ipv6 ? `/${e(row.prefix || 64)}` : row.poolType === 'public' ? '独立公网' : 'NAT',
      e(row.gateway || '—'),
      ...(ipv6 ? [e(row.bridgeOverride || '跟随节点 IPv6 网桥')] : []),
      statusBadge(row.status === 'available' ? 'active' : row.status === 'disabled' ? 'pending' : 'warning', ipPoolStatuses[row.status] || row.status),
      ownership,
      row.canReleaseGateway ? btn('核验并接管', 'text-btn', `data-recover-gateway="${e(row.id)}"`)
        + btn('核验并释放', 'text-btn', `data-release-gateway="${e(row.id)}"`)
        : row.status === 'available' ? btn('删除', 'text-btn danger', `data-delete-ip="${e(row.id)}"`) : '—'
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
    if (summary) summary.textContent = poolSummary();
  };
  // 列表挂载后由 afterMount 填入，批量删除据此原地刷新列表。
  const mounted = { root: null, replaceRows: null };
  return adminTab(section, {
    title: ipv6 ? 'IPv6 地址库' : 'IP 地址池',
    selectable: true,
    bulkActions: [{ value: 'delete', label: '批量删除' }],
    onBulk: async (action, picked) => {
      if (action !== 'delete') return;
      if (!picked.length) { flash('请先勾选要删除的 IP 地址', true); return; }
      // 只有「可用」的地址可以删除，与每行的删除按钮一致；其余状态的地址会被跳过。
      const removable = picked.filter(row => row.status === 'available');
      if (!removable.length) { flash('所选地址都不是「可用」状态，不能删除', true); return; }
      const skippedNote = picked.length - removable.length ? `，另有 ${picked.length - removable.length} 个不是「可用」状态，将被跳过` : '';
      modal('批量删除 IP 地址', alertBox(`即将删除 ${removable.length} 个 IP 地址${skippedNote}。删除后无法恢复。`, 'warning'), '确认删除', async () => {
        const ids = removable.map(row => String(row.id));
        submitBackgroundTask(() => api('/admin/ip-addresses/batch-delete', 'POST', { ids }), {
          success: result => result.skipped ? `已删除 ${result.deleted} 个 IP 地址，${result.skipped} 个因状态已变化未删除` : `已删除 ${result.deleted} 个 IP 地址`,
          failure: 'IP 地址删除失败，请刷新地址池核对',
          refresh: result => {
            // 删除时地址状态可能并发变化，只移除服务端确认已删除的地址。
            const removed = new Set(result.deletedIds.map(String));
            replaceAddressRows(mounted.root, mounted.replaceRows, addresses.filter(row => !removed.has(String(row.id))));
          },
        });
      }, { draft: false });
    },
    action: ipv6 ? btn('批量导入 IPv6', 'primary', 'data-import-ipv6', 'plus') : btn('导入地址', 'primary', 'data-import-ip', 'plus'),
  afterNavigation: alertBox(`<span data-ip-pool-summary>${e(poolSummary())}</span>`),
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
  mounted.root = root; mounted.replaceRows = replaceRows;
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
        const gatewayAction = event.target.closest('[data-release-gateway], [data-recover-gateway]')?.dataset;
        const addressId = gatewayAction?.releaseGateway || gatewayAction?.recoverGateway;
        const reserved = addressId && addresses.find(row => row.id === addressId && row.canReleaseGateway);
        if (reserved) {
          if (gatewayAction.recoverGateway) {
            return localAction('核验并接管', reserved.ip + ' · ' + t('核对原虚拟机身份、网络和服务状态后，恢复网关登记。'), () =>
              submitBackgroundTask(() => api('/admin/ip-addresses/' + reserved.id + '/recover-gateway', 'POST', { reservation: reserved.gatewayReservation }), {
                success: '网关登记已恢复',
              }));
          }
          return localAction('核验并释放', reserved.ip + ' · ' + t('确认网关虚拟机不存在后，按节点冷却策略释放预留地址。'), () =>
            submitBackgroundTask(() => api('/admin/ip-addresses/' + reserved.id + '/release-gateway', 'POST', { reservation: reserved.gatewayReservation }), {
              success: '网关预留地址已释放',
              refresh: updated => replaceAddressRows(root, replaceRows, addresses.map(row => row.id === updated.id ? updated : row)),
            }));
        }
        const deleteButton = event.target.closest('[data-delete-ip]');
        if (!deleteButton) return;
        localAction('删除 IP 地址', '仅未分配地址可以删除。', () => submitBackgroundTask(async () => {
          const { id } = await api('/admin/ip-addresses/' + deleteButton.dataset.deleteIp, 'DELETE');
          replaceAddressRows(root, replaceRows, addresses.filter(row => row.id !== id));
        }, { success: 'IP 地址已删除', failure: 'IP 地址删除失败，请检查地址状态', refresh: null }));
      });
    }
  });
}
export const userVmsPath = userId => `/admin/users/${userId}/instances`;
export const vmAccountLabel = user => `${user.username || user.name} (#${user.id})`;
