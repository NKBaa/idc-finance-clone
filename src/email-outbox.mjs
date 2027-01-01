import { createHash } from 'node:crypto';
import { addRow, now } from './store.mjs';
import { mailbox } from './email.mjs';
import { reconcileSummary } from './daily-reconcile.mjs';

// 邮件标题与正文按收件人的界面语言选择；没有记录语言的收件人（例如运营邮箱）用中文。
const titles = {
  service_notice: ['实例服务提醒', 'Service reminder'], operations_alert: ['运营告警', 'Operations alert'],
  ticket_reply: ['工单有新回复', 'New reply on your ticket'], recharge_credited: ['钱包充值已到账', 'Wallet top-up credited'],
  instance_opened: ['实例已开通', 'Your server is ready'], deployment_failed: ['部署失败', 'Provisioning failed'],
  smtp_test: ['SMTP 测试', 'SMTP test'], auto_renewed: ['自动续费成功', 'Auto-renewal completed'],
  auto_renew_skipped: ['自动续费未执行', 'Auto-renewal skipped'], login_locked: ['登录已临时锁定', 'Sign-in temporarily locked'],
  node_offline: ['计算节点掉线', 'Compute node offline'], node_recovery: ['计算节点已恢复', 'Compute node back online'],
  daily_reconcile: ['每日资金对账', 'Daily financial reconciliation'],
};
const brandName = (lang) => (lang === 'en' ? 'IDC Console' : 'IDC 控制台');
const footer = (lang) => (lang === 'en'
  ? 'This message was sent automatically. Please do not reply. If you did not expect this, sign in to the console and check your account.'
  : '此邮件由系统自动发送，请勿直接回复。如非本人操作，请登录控制台检查账户。');

function userRecipient(user) {
  const email = mailbox(user?.email);
  return email && user.emailVerifiedAt && user.emailNotifications !== false ? email : '';
}

const eventDigest = key => createHash('sha256').update(key).digest('hex');

export function rememberCleanedEmail(db, row) {
  // Keep event deduplication intact when old delivery details are removed.
  if (row.type === 'smtp_test' || !row.eventKey) return;
  db.emailDeliveryKeys ||= {};
  db.emailDeliveryKeys[eventDigest(row.eventKey)] = true;
}

export function enqueueEmail(db, email, { type, eventId, userId, orderId, ticketId, transactionId, noticeId, alertId, operatorCopy = false, testRecipient }) {
  if (!email.enabled) return;
  const targets = new Map();
  const owner = db.users.find(user => user.id === userId);
  const address = userRecipient(owner);
  if (address) targets.set(address, { recipientSource: 'account', recipientUserId: userId });
  if (operatorCopy) {
    for (const user of db.users) {
      const adminAddress = user.role === 'admin' && userRecipient(user);
      if (adminAddress && !targets.has(adminAddress)) targets.set(adminAddress, { recipientSource: 'admin', recipientUserId: user.id });
    }
    for (const address of email.operatorAddresses ?? []) if (address) targets.set(address, { recipientSource: 'operator' });
  }
  if (testRecipient) targets.set(testRecipient.address, testRecipient.adminId
    ? { recipientSource: 'test-admin', recipientUserId: testRecipient.adminId }
    : { recipientSource: 'operator' });
  let first;
  for (const [to, target] of targets) {
    const eventKey = `${type}:${eventId}:${to}`;
    if (db.emailDeliveryKeys?.[eventDigest(eventKey)]) continue;
    const existing = db.emailOutbox.find(row => row.eventKey === eventKey);
    const row = existing ?? addRow(db, 'emailOutbox', {
      eventKey, type, to, ...target, ...(userId && { userId }), ...(orderId && { orderId }), ...(ticketId && { ticketId }),
      ...(noticeId && { noticeId }), ...(alertId && { alertId }), ...(transactionId && { transactionId }), status: 'queued', attempts: 0, updatedAt: now(), sentAt: null, errorCode: null
    });
    first ??= row;
  }
  return first;
}

export function emailSummary(row) {
  const { eventKey, recipientSource, recipientUserId, ...result } = row;
  return result;
}

function skipReason(db, service, row) {
  if (row.type === 'service_notice') {
    const notice = db.operationsNotices.find(n => n.id === row.noticeId && !n.withdrawnAt);
    const vm = notice && db.instances.find(v => v.id === notice.instanceId && v.userId === row.userId);
    if (!vm || ['deleted','unclaimed'].includes(vm.status) || (notice.traffic ? (vm.trafficResetAt || '') : vm.expiresAt) !== notice.deadline) return 'NOTICE_RESOLVED';
  }
  if (row.recipientSource === 'account' || row.recipientSource === 'admin') {
    const user = db.users.find(user => user.id === row.recipientUserId);
    if (userRecipient(user) !== row.to || (row.recipientSource === 'admin' && user?.role !== 'admin')) return 'RECIPIENT_CHANGED';
  }
  if (row.recipientSource === 'operator' && !service.operatorAddresses?.includes(row.to)) return 'RECIPIENT_CHANGED';
  if (row.recipientSource === 'test-admin') {
    const admin = db.users.find(user => user.id === row.recipientUserId);
    if (admin?.role !== 'admin' || !admin.emailVerifiedAt || mailbox(admin.email) !== row.to) return 'RECIPIENT_CHANGED';
  }
  if (row.type === 'deployment_failed' && !db.orders.some(order => order.id === row.orderId && order.status === 'pending' && order.deploymentFailedAt)) return 'ORDER_RESOLVED';
  if (row.type === 'instance_opened' && !db.instances.some(instance => instance.orderId === row.orderId && instance.userId === row.userId)) return 'ORDER_RESOLVED';
  return null;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function messageFor(db, row) {
  const recipient = db.users.find(user => user.id === row.recipientUserId);
  const lang = recipient?.language === 'en' ? 'en' : 'zh';
  const L = (zh, en) => (lang === 'en' ? en : zh);
  const money = (cents) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;
  // 面向国内用户，邮件中的时间统一按北京时间显示。
  const beijing = (value) => new Date(Date.parse(typeof value === 'number' ? new Date(value).toISOString() : value) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  const title = titles[row.type][lang === 'en' ? 1 : 0];
  let body;
  switch (row.type) {
    case 'ticket_reply':
      body = L(`工单 #${row.ticketId} 收到管理员回复。请打开控制台的工单详情查看。`, `Ticket #${row.ticketId} has a new reply from support. Open the ticket in the console to read it.`);
      break;
    case 'instance_opened':
      body = L(`订单 #${row.orderId} 的实例已登记开通。请打开控制台的订单或服务列表查看。`, `The server for order #${row.orderId} has been provisioned. Open the order or your server list in the console to view it.`);
      break;
    case 'deployment_failed':
      body = L(`订单 #${row.orderId} 的部署失败。请登录控制台查看订单的当前处理状态。`, `Provisioning for order #${row.orderId} failed. Sign in to the console to check the order status.`);
      break;
    case 'smtp_test':
      body = L('SMTP 测试邮件。收到此邮件表示邮件服务已接收测试通知。', 'SMTP test message. Receiving it means the mail service accepted the test notification.');
      break;
    case 'login_locked':
      body = L('由于连续多次输入错误密码，该账号的密码登录已被临时锁定，并会在设定的时间后自动解除。如非本人操作，说明有人正在尝试登录该账号；建议确认密码足够复杂，并开启两步验证。',
        'Password sign-in for this account was temporarily locked after repeated wrong passwords and unlocks automatically after the configured time. If this was not you, someone is trying to sign in to this account; use a strong password and enable two-factor authentication.');
      break;
    case 'recharge_credited': {
      const transaction = db.transactions.find(transaction => transaction.id === row.transactionId);
      if (!transaction) return null;
      body = L(`人民币 ${money(transaction.amount)} 元已记入钱包。钱包流水 #${row.transactionId}${row.orderId ? `，充值订单 #${row.orderId}` : ''}。`,
        `¥${money(transaction.amount)} was credited to your wallet. Wallet ledger #${row.transactionId}${row.orderId ? `, top-up order #${row.orderId}` : ''}.`);
      break;
    }
    case 'auto_renewed':
    case 'auto_renew_skipped': {
      // 事件号形如「<实例编号>@<原到期时间戳>」；实例已不存在或到期时间已变化时不再补发旧通知。
      const [id, expires] = String(row.eventKey).split(':')[1].split('@').map(Number);
      const instance = db.instances.find(instance => instance.id === id);
      if (!instance) return null;
      const product = typeof instance.product === 'object' ? instance.product?.name : instance.product;
      const label = L(`实例 #${id}${product ? `（${product}）` : ''}`, `Server #${id}${product ? ` (${product})` : ''}`);
      if (row.type === 'auto_renewed') {
        const order = db.orders.find(order => order.id === row.orderId);
        if (!order) return null;
        body = L(`${label}已自动续费：已从钱包扣除人民币 ${money(order.total)} 元，服务期延长至 ${beijing(Date.parse(instance.expiresAt))}（北京时间）。如不希望继续自动续费，请在实例的「计费与续费」中关闭自动续费开关。`,
          `${label} was renewed automatically: ¥${money(order.total)} was charged from your wallet and the service period now runs until ${beijing(Date.parse(instance.expiresAt))} (Beijing time). To stop auto-renewal, turn it off under Billing & renewal on the server page.`);
      } else {
        if (Date.parse(instance.expiresAt) !== expires || !instance.autoRenewError) return null;
        // 自动续费未执行的原因是后端生成的中文说明，英文邮件保留原文并在前面说明。
        body = L(`${label}将于 ${beijing(expires)}（北京时间）到期，但自动续费没有执行。原因：${instance.autoRenewError}。请及时处理，余额不足请先为钱包充值；否则实例到期后将停机，宽限期结束后会被销毁。`,
          `${label} expires on ${beijing(expires)} (Beijing time), but auto-renewal did not run. Reason: ${instance.autoRenewError}. Please act now — top up your wallet if the balance is insufficient. Otherwise the server will be stopped at expiry and destroyed after the grace period.`);
      }
      break;
    }
    case 'node_offline':
    case 'node_recovery': {
      // 事件号形如「节点编号@状态切换时间」，发信时反查节点。
      const [id, changedAt] = String(row.eventKey).split(':')[1].split('@');
      const node = (db.computeNodes || []).find(node => node.id === id);
      if (!node) return null;
      const driver = node.driverType === 'pve' ? 'PVE' : node.driverType;
      const label = L(`计算节点「${node.name}」（${node.id}，${node.driverType === 'pve' ? 'PVE 直连' : node.driverType}）`, `Compute node "${node.name}" (${node.id}, ${driver})`);
      const changedTime = beijing(new Date(Number(changedAt)).toISOString());
      if (row.type === 'node_offline' && node.monitorStatus !== 'offline') {
        // 发信前节点已恢复：按历史事件描述，不引用已经失效的失败次数和错误。
        body = L(`${label}曾于 ${changedTime}（北京时间）因连续探测失败被判定为离线，目前状态为${node.monitorStatus === 'online' ? '已恢复在线' : '未知'}。如该节点频繁掉线，请检查节点与网络。`,
          `${label} was marked offline at ${changedTime} (Beijing time) after repeated failed probes and is now ${node.monitorStatus === 'online' ? 'back online' : 'in an unknown state'}. If this node goes offline often, check the node and its network.`);
      } else if (row.type === 'node_offline') {
        body = L(`${label}自 ${changedTime}（北京时间）起探测失败，目前已连续失败 ${node.monitorFailures} 次，判定为离线。最近一次错误：${node.monitorError || '未知错误'}。离线期间该节点无法开通或管理实例，请尽快检查节点与网络。`,
          `${label} has failed probes since ${changedTime} (Beijing time), ${node.monitorFailures} in a row, and is considered offline. Last error: ${node.monitorError || 'unknown'}. Servers cannot be provisioned or managed on this node while it is offline. Check the node and its network as soon as possible.`);
      } else {
        body = L(`${label}已恢复在线，最近一次探测耗时 ${node.monitorLatencyMs} 毫秒，恢复时间 ${changedTime}（北京时间）。`,
          `${label} is back online. The last probe took ${node.monitorLatencyMs} ms. Recovered at ${changedTime} (Beijing time).`);
      }
      break;
    }
    case 'service_notice': {
      const notice = db.operationsNotices.find(n => n.id === row.noticeId);
      if (!notice) return null;
      body = notice.title + '\n' + notice.content + L('\n请登录控制台，在实例详情中办理。','\nOpen the instance in your console.');
      break;
    }
    case 'operations_alert': {
      body = db.alerts.find(a => a.id === row.alertId)?.content;
      if (!body) return null;
      break;
    }
    case 'daily_reconcile': {
      const report = (db.reconcileReports || []).find((item) => item.day === String(row.eventKey).split(':')[1]);
      if (!report) return null;
      body = reconcileEmail(report, lang);
      break;
    }
    default:
      return null;
  }
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;background:#f4f6f8;font-family:Arial,'Microsoft YaHei',sans-serif;color:#1f2937"><div style="max-width:560px;margin:32px auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden"><div style="padding:20px 24px;background:#111827;color:#fff;font-weight:700">${escapeHtml(brandName(lang))}</div><div style="padding:24px"><h2 style="margin:0 0 12px;font-size:20px">${escapeHtml(title)}</h2><p style="line-height:1.7;margin:0 0 18px">${escapeHtml(body).replace(/\n/g, '<br>')}</p><p style="line-height:1.7;color:#6b7280;font-size:13px;margin:0">${escapeHtml(footer(lang))}</p></div></div></body></html>`;
  return { to: row.to, subject: `${brandName(lang)} · ${title}`, text: body, html };
}

// 对账报告邮件：汇总行和「需要关注」按语言生成。报告里存的 attention 是生成时的中文，
// 英文邮件根据 checks 里的计数重新组织，不回译中文。
function reconcileEmail(report, lang) {
  if (lang !== 'en') return `${report.day} 资金对账报告（北京时间）\n${reconcileSummary(report).join('\n')}\n${report.attention.length ? `需要关注：\n${report.attention.map((item) => `- ${item}`).join('\n')}` : '各项核对均一致。'}`;
  const yuan = (cents) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;
  const list = (items) => items.map((id) => `#${id}`).join(', ');
  const lines = [];
  if (report.backfilledDays?.length) lines.push(`This run also backfilled ${report.backfilledDays.length} day(s): ${report.backfilledDays[0]} to ${report.backfilledDays[report.backfilledDays.length - 1]}`);
  lines.push(`Orders: ${report.orders.count}, total ¥${yuan(report.orders.total)}`);
  lines.push(`Wallet in ¥${yuan(report.wallet.inflow.total)}, out ¥${yuan(Math.abs(report.wallet.outflow.total))}`);
  lines.push(`Pending withdrawals: ${report.withdrawals.pendingCount}, total ¥${yuan(report.withdrawals.pendingTotal)}`);
  lines.push(report.channelEnabled ? `Checked ${report.checks.channelChecked} online top-ups against the payment gateway, ${report.checks.channelMatched} matched` : 'Payment gateway queries are not enabled; online top-ups were not checked against the gateway');
  const c = report.checks;
  const attention = [];
  if (c.channelFailed?.length) attention.push('Gateway query failed for ' + list(c.channelFailed));
  if (c.channelPending) attention.push(c.channelPending + ' top-ups awaiting verification');
  if (c.ledgerBreaks) attention.push(`${c.ledgerBreaks} wallet ledger entries with a broken running balance`);
  if (c.balanceMismatches) attention.push(`${c.balanceMismatches} accounts whose balance does not match their ledger total`);
  if (c.unmatchedWalletOrders?.length) attention.push(`${c.unmatchedWalletOrders.length} wallet-paid orders without a matching ledger entry (${list(c.unmatchedWalletOrders)})`);
  if (c.creditedWithoutLedger?.length) attention.push(`${c.creditedWithoutLedger.length} credited top-ups without a wallet ledger entry (${list(c.creditedWithoutLedger)})`);
  if (c.staleAwaiting) attention.push(`${c.staleAwaiting} online top-ups still unpaid after 24 hours; check the payment gateway`);
  if (c.channelMismatched?.length) attention.push(`${c.channelMismatched.length} online top-ups whose amount or trade number differs from the gateway (${list(c.channelMismatched)})`);
  return `${report.day} financial reconciliation report (Beijing time)\n${lines.join('\n')}\n${attention.length ? `Needs attention:\n${attention.map((item) => `- ${item}`).join('\n')}` : 'All checks passed.'}`;
}

function failureCode(error) {
  const response = Number(error?.responseCode);
  if (response >= 400 && response < 600) return 'SMTP_REJECTED';
  if (['EAUTH', 'ECONNECTION', 'EDNS', 'ESOCKET'].includes(error?.code) && (!error.command || ['CONN','EHLO','STARTTLS','AUTH','API'].includes(error.command))) return 'SMTP_CONNECTION_FAILED';
  return 'SMTP_DELIVERY_UNKNOWN';
}

export function createEmailWorker(store, service) {
  let running = false;
  function update(id, fields) {
    store.write(db => Object.assign(db.emailOutbox.find(row => row.id === id), fields, { updatedAt: now() }));
  }
  function recover() {
    if (running || !store.read().emailOutbox.some(row => row.status === 'sending')) return;
    store.write(db => {
      for (const row of db.emailOutbox) if (row.status === 'sending') {
        Object.assign(row, { status: 'uncertain', errorCode: 'SMTP_DELIVERY_UNKNOWN', updatedAt: now() });
      }
    });
  }
  async function drain() {
    if (!service.configured || running) return;
    running = true;
    try {
      for (let count = 0; count < 20; count++) {
        const db = store.read();
        const row = db.emailOutbox.findLast(row => row.status === 'queued');
        if (!row) break;
        const reason = skipReason(db, service, row);
        const message = reason ? null : messageFor(db, row);
        if (!message) {
          update(row.id, { status: 'skipped', errorCode: reason || 'EVENT_MISSING' });
          continue;
        }
        update(row.id, { status: 'sending', attempts: row.attempts + 1, errorCode: null });
        await store.persist?.();
        let errorCode = null;
        try { await service.send(message); }
        catch (error) { errorCode = failureCode(error); }
        const status = errorCode === 'SMTP_DELIVERY_UNKNOWN' ? 'uncertain' : errorCode ? 'failed' : 'sent';
        update(row.id, { status, errorCode, sentAt: errorCode ? null : now() });
        await store.persist?.();
      }
    } finally { running = false; }
  }
  return { recover, drain };
}
