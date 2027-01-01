import { createHash } from 'node:crypto';
import { addRow, log, now, secret } from './store.mjs';
import { lookupMappings, resources, usage } from './operations-state.mjs';
import { beijingDay } from './daily-reconcile.mjs';
import { normalizeDnatProtocol } from './ipam.mjs';
import { createIkuaiClient, resolveInstanceNode } from './node-management.mjs';
import { resolveBackupLimit } from './snapshot-backup.mjs';

const digest = key => createHash('sha256').update(key).digest('hex');
const dateOf = stamp => stamp && Number.isFinite(Date.parse(stamp)) ? beijingDay(Date.parse(stamp)) : '';
const amount = rows => rows.reduce((s,r) => s + r.amount,0);
// 降配退回的差价沿用升降级订单类型，正数表示退回钱包。
const isOrderMovement = tx => tx.orderId && (tx.amount < 0 ||
  (tx.amount > 0 && (tx.type === '升降级订单' || /退款|退还/.test(tx.type))));
const safeKey = ({ id, userId, instanceId, createdAt, revokedAt, webhook }) => ({ id, userId, instanceId, createdAt, revokedAt, webhook: !!webhook });
const publicSettings = s => ({ loadMinutes: s.loadMinutes || 5, loadThreshold: s.loadThreshold || 80, netMbps: s.netMbps || 0, mutedUntil: s.mutedUntil,
  approvalCents: s.approvalCents || 0, referralPercent: s.referralPercent || 0 });

export function revenue(db, from, until, productId) {
  const orders = new Map(db.orders.map(o => [o.id, o]));
  const rows = new Map();
  const bucket = date => {
    if (date < from || date > until) return;
    if (!rows.has(date)) rows.set(date, { day: date, received: 0, credited: 0, consumed: 0, refunded: 0, sales: 0, renewed: 0, details: [] });
    return rows.get(date);
  };
  if (!productId) for (const r of db.rechargeOrders) if (r.status === 'credited') {
    const day = bucket(dateOf(r.paidAt || r.createdAt));
    if (!day) continue;
    day.received += r.payAmount ?? r.amount;
    day.credited += r.amount;
    day.details.push({ label: '充值 #' + r.id, userId: r.userId, amount: r.payAmount ?? r.amount });
  }
  for (const tx of db.transactions) {
    const order = orders.get(tx.orderId);
    if (!order || (productId && String(order.productId) !== productId) || !isOrderMovement(tx)) continue;
    const day = bucket(dateOf(tx.createdAt));
    if (!day) continue;
    if (tx.amount < 0) day.consumed -= tx.amount;
    else day.refunded += tx.amount;
    if (tx.amount < 0 && order.type === '新订单' && tx.type === order.type) day.sales += order.quantity || 1;
    if (tx.amount < 0 && order.type === '续费订单' && tx.type === order.type) day.renewed++;
    day.details.push({ label: tx.type + ' #' + order.id, userId: tx.userId, product: order.product?.name, amount: tx.amount });
  }
  const due = new Set(), renewed = new Set();
  for (const v of db.instances) {
    if (productId && String(v.productId) !== productId) continue;
    const day = dateOf(v.expiresAt);
    if (day >= from && day <= until) due.add(v.id);
  }
  for (const order of db.orders) if (order.type === '续费订单' && order.status === 'fulfilled' && (!productId || String(order.productId) === productId)) {
    const day = dateOf(order.previousExpiry || order.servicePeriod?.startAt);
    if (day >= from && day <= until) for (const id of order.instanceIds || []) { due.add(id); renewed.add(id); }
  }
  return { days: [...rows.values()].sort((a,b) => b.day.localeCompare(a.day)), due: due.size, renewed: renewed.size,
    products: db.products.map(({ id,name }) => ({ id,name })) };
}

function statement(db, user, month) {
  const rows = db.transactions.filter(r => r.userId === user.id && dateOf(r.createdAt).startsWith(month))
    .map(({ id, type, createdAt, amount, balance, orderId }) => ({ id, type, createdAt, amount, balance, orderId }));
  const billable = -amount(rows.filter(isOrderMovement));
  return { month, name: user.name, organization: user.organization || '', rows, billable: Math.max(0, billable) };
}

export function pendingReview(db, actor, action) {
  const duplicate = db.approvals.find(a => a.status === 'pending' && a.kind === action.kind && a.target === action.target);
  if (duplicate) {
    if (duplicate.actor === actor.id && Object.entries(action).every(([key,value]) => duplicate[key] === value)) return duplicate;
    throw Object.assign(new Error('已有待复核申请 #' + duplicate.id + '，请先处理后再提交'), { status: 409, code: 'APPROVAL_PENDING' });
  }
  if (!db.settings?.approvalCents || Math.abs(action.amount) < db.settings.approvalCents) return null;
  const row = addRow(db, 'approvals', { ...action, actor: actor.id, status: 'pending' });
  log(db,actor,'提交财务复核 #' + row.id);
  return row;
}

export function registerOperations(add, { invalid, integer, text, get, choose, forbidden, conflict, money, reply, attachment, customerTicket }) {
  function staff(c, ...roles) {
    if (c.user.role === 'admin') return 'admin';
    const role = c.db.staff.find(r => r.userId === c.user.id)?.role;
    if (!roles.includes(role)) forbidden();
    return role;
  }
  add('GET','/ops/access','customer','当前岗位', c => ({ role: c.user.role === 'admin' ? 'admin' : c.db.staff.find(r => r.userId === c.user.id)?.role || null }));
  add('GET','/ops/revenue','customer','按北京时间统计经营数据', c => {
    staff(c,'finance','viewer');
    const { from = beijingDay(Date.now()-6*86400000), until = beijingDay(Date.now()), product } = Object.fromEntries(c.url.searchParams);
    if (![from,until].every(d => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d) && Number.isFinite(Date.parse(d))) || from > until || Date.parse(until)-Date.parse(from)>366*86400000) invalid('from');
    return revenue(c.db,from,until,product);
  });
  add('GET','/ops/nat-history','customer','IP、端口、协议、节点及时间查询', c => {
    staff(c,'operator');
    const q = Object.fromEntries(c.url.searchParams);
    if (q.at && !Number.isFinite(Date.parse(q.at))) invalid('at');
    if (q.port) integer(Number(q.port),'port',1,65535);
    if (q.protocol) choose(q.protocol,'protocol',['tcp','udp']);
    const results = lookupMappings(c.db,q);
    c.write(db => log(db,c.user,'查询入站映射历史 ' + [q.ip,q.port,q.protocol,q.at,q.node].map(v => String(v || '').slice(0,64)).join(' ')));
    const start = integer(Number(q.offset || 0),'offset',0);
    return { total: results.length, rows: results.slice(start,start+100) };
  });
  add('POST','/ops/nat-verify','customer','从爱快只读核对当前节点已绑定的入站规则', async c => {
    staff(c,'operator');
    const node = c.db.computeNodes.find(n => String(n.id) === c.body.nodeId);
    if (!node) invalid('nodeId');
    const client = createIkuaiClient(node,c.vault);
    if (!client?.getDnatRules) conflict('请先配置爱快路由器');
    const rules = await client.getDnatRules();
    const byId = new Map(rules.map(r=>[String(r.id),r]));
    const at = now();
    const span = (port,end) => end && port !== end ? port + '-' + end : String(port);
    return c.write(db => {
      let checked = 0, changed = 0;
      for (const row of db.natHistory) {
        if (row.nodeId !== node.id || row.until || !row.ikuaiRuleId || row.since > at) continue;
        const r = byId.get(String(row.ikuaiRuleId));
        row.verifiedAt = at;
        const match = r && r.interfaceName === row.wanInterface && r.lanAddr === row.privateIp
          && normalizeDnatProtocol(r.protocol) === row.protocol && (r.enabled !== 'no') === (row.status === 'active')
          && String(r.wanPort).replaceAll(' ','') === span(row.publicPort,row.publicPortEnd)
          && String(r.lanPort).replaceAll(' ','') === span(row.privatePort,row.privatePortEnd);
        row.verification = match ? '一致' : r ? '配置不同' : '未找到';
        checked++;
        if (!match) changed++;
      }
      log(db,c.user,'核对爱快规则 ' + node.id + ' · 差异 ' + changed + '/' + checked);
      return { checked, changed };
    });
  });
  add('GET','/ops/health','customer','采样、运行状态与告警', c => {
    staff(c,'operator','viewer');
    const { vmWatch, taskHealth, alerts, settings } = c.db;
    return { watches: vmWatch || [], tasks: taskHealth || {}, alerts, settings: publicSettings(settings) };
  });
  add('POST','/ops/monitor','customer','负载告警配置', c => {
    staff(c,'operator');
    return c.write(db => {
      const s = db.settings;
      s.loadThreshold = integer(c.body.loadThreshold,'loadThreshold',1,100);
      s.loadMinutes = integer(c.body.loadMinutes,'loadMinutes',1,1440);
      s.netMbps = integer(c.body.netMbps,'netMbps',0);
      if (c.body.mute != null) s.mutedUntil = new Date(Date.now()+integer(c.body.mute,'mute',0,1440)*60000).toISOString();
      log(db,c.user,'更新负载告警与维护静默'); return publicSettings(s);
    });
  });
  add('GET','/ops/plans','customer','实例计划备份列表', c => { staff(c,'operator'); return c.db.backupPlans; });
  add('POST','/ops/plans','customer','每日备份时段与保留份数', c => {
    staff(c,'operator');
    return c.write(db => {
      const vm = get(db,'instances',c.body.instanceId);
      let plan = db.backupPlans.find(p => p.instanceId === vm.id && p.userId === vm.userId);
      if (c.body.enabled === false && plan) { plan.enabled = false; log(db,c.user,'停用备份计划 #' + plan.id); return plan; }
      const node = resolveInstanceNode(db, vm);
      if (!node || !vm.pve?.vmid || !vm.userId || ['deleted','unclaimed'].includes(vm.status)) conflict('请选择已绑定的 PVE 实例');
      const limit = resolveBackupLimit(node, vm, db);
      const keep = integer(c.body.keep,'keep',1,365);
      const manual = db.instanceBackups.filter(r => r.instanceId === vm.id && r.status !== 'deleted' && !(plan && r.requestId?.startsWith('plan-' + plan.id + '-'))).length;
      if (limit == null || (limit > 0 && keep + manual >= limit)) conflict('备份配额需容纳手动副本、保留份数及一个新副本');
      const hour = integer(c.body.hour,'hour',0,23);
      if (!plan) plan = addRow(db,'backupPlans',{ instanceId: vm.id, userId: vm.userId });
      log(db,c.user,'配置计划备份 #' + plan.id + ' 保留 ' + keep + ' 份');
      return Object.assign(plan,{ enabled: true, hour, keep });
    });
  });
  add('GET','/admin/ops/settings','admin','岗位、资源限制与财务规则', c => ({ settings: publicSettings(c.db.settings), staff: c.db.staff,
    limits: c.db.accountLimits.map(l => ({ ...l, used: usage(c.db,l.userId) })) }));
  add('POST','/admin/ops/settings','admin','财务规则', c => c.write(db => {
    db.settings.approvalCents = integer(c.body.approvalCents,'approvalCents');
    db.settings.referralPercent = integer(c.body.referralPercent,'referralPercent',0,100);
    log(db,c.user,'更新复核门槛及推广比例 ' + db.settings.approvalCents + ' / ' + db.settings.referralPercent);
    return publicSettings(db.settings);
  }));
  add('POST','/admin/ops/staff','admin','为独立普通账号授予或撤销岗位', c => c.write(db => {
    const u = get(db,'users',c.body.userId);
    if (u.role !== 'customer') conflict('请使用独立普通账号，管理员已有完整权限');
    const role = choose(c.body.role,'role',['support','operator','finance','viewer','none']);
    db.staff = db.staff.filter(r => r.userId !== u.id);
    if (role !== 'none') db.staff.push({ userId: u.id, role });
    log(db,c.user,'更新岗位 #' + u.id + ' ' + role); return { role };
  }));
  add('POST','/admin/ops/limits','admin','账号合计资源上限，0 不限', c => c.write(db => {
    const u = get(db,'users',c.body.userId);
    const limits = Object.fromEntries(resources.map(k => [k,integer(c.body[k],k)]));
    db.accountLimits = db.accountLimits.filter(r => r.userId !== u.id);
    db.accountLimits.push({ userId: u.id, ...limits });
    log(db,c.user,'设置账号资源配额 #' + u.id); return limits;
  }));
  add('GET','/ops/support','customer','待处理工单', c => {
    staff(c,'support');
    return c.db.tickets.filter(t => t.status === 'open' && t.userId !== c.user.id).map(customerTicket);
  });
  add('POST','/ops/support/:id','customer','客服回复', c => {
    staff(c,'support');
    if (get(c.db,'tickets',c.params.id).userId === c.user.id) forbidden();
    return c.write(db => customerTicket(reply(db,c.params.id,undefined,{ ...c.user,role: 'admin' },c.body.content,c.email,false,attachment(c.body.attachment))));
  });
  add('GET','/ops/finance','customer','复核、开票与推广结算', c => {
    staff(c,'finance');
    const { approvals, invoices, referrals } = c.db;
    return { approvals, invoices, referrals: referrals.map(r => ({ ...r, base: referralBase(c.db,r) })) };
  });
  add('POST','/ops/approvals/:id','customer','独立复核', c => {
    staff(c,'finance');
    return c.write(db => {
      const a = get(db,'approvals',c.params.id);
      if (a.actor === c.user.id || a.userId === c.user.id) forbidden();
      if (a.status !== 'pending') conflict('已处理');
      const approved = choose(c.body.approve,'approve',[true,false]);
      if (approved && a.kind === 'adjust') {
        const user = get(db,'users',a.userId);
        if (user.balance !== a.balance) conflict('余额已变动，请驳回并重新提交');
        money(db,user,a.amount,'管理员调账',a.note,null,c.user.id);
      } else if (approved && a.kind === 'withdraw') {
        const w = get(db,'withdrawals',a.target);
        if (w.status !== 'pending' || w.amount !== a.amount || w.userId !== a.userId) conflict('提现已变更');
        w.status = 'paid';
      }
      log(db,c.user,'财务复核 #' + a.id + (approved ? ' 通过' : ' 驳回'));
      return Object.assign(a,{ reviewer: c.user.id, reviewedAt: now(), status: approved ? 'approved' : 'rejected' });
    });
  });
  add('GET','/billing/statement','customer','北京时间月度账单', c => {
    const month = c.url.searchParams.get('month') || beijingDay(Date.now()).slice(0,7);
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) invalid('month');
    const billed = c.db.invoices.find(i => i.userId === c.user.id && i.month === month && i.status !== 'rejected');
    const saved = billed && c.db.statements.find(s => s.id === billed.statementId && s.userId === c.user.id);
    return { statement: saved || statement(c.db,c.user,month), invoices: c.db.invoices.filter(i => i.userId === c.user.id),
      referralPercent: c.db.settings.referralPercent || 0, rewards: c.db.referrals.filter(r => r.userId === c.user.id).map(({ createdAt, amount, status }) => ({ createdAt,amount,status })) };
  });
  add('POST','/billing/invoices','customer','上月及以前的消费开票申请', c => c.write(db => {
    const month = text(c.body.month,'month');
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month) || month >= beijingDay(Date.now()).slice(0,7)) invalid('month');
    if (db.invoices.some(i => i.userId === c.user.id && i.month === month && i.status !== 'rejected')) conflict('该月份已申请开票');
    const s = statement(db,c.user,month);
    if (!s.billable) conflict('当月没有可申请的消费');
    const snapshot = addRow(db,'statements',{ ...s, userId: c.user.id });
    return addRow(db,'invoices',{ userId: c.user.id, month, statementId: snapshot.id, amount: s.billable, title: text(c.body.title,'title'), taxId: text(c.body.taxId || '','taxId',0,40), status: 'pending' });
  }));
  add('POST','/ops/invoices/:id','customer','开票交付记录或退回原因', c => {
    staff(c,'finance');
    return c.write(db => {
      const i = get(db,'invoices',c.params.id);
      if (i.status !== 'pending') conflict('已处理');
      if (i.userId === c.user.id) forbidden();
      i.status = choose(c.body.status,'status',['issued','rejected']);
      i.note = text(c.body.note,'note',1,300);
      log(db,c.user,'更新开票申请 #' + i.id + ' ' + i.status); return i;
    });
  });
  function referralBase(db,r) {
    const order = db.orders.filter(o => o.userId === r.invited && o.type === '新订单' && o.payment === '钱包' && o.status === 'fulfilled' && o.total > 0 && !o.refundedAmount).sort((a,b) => a.id-b.id)[0];
    if (!order || !db.transactions.some(t => t.orderId === order.id && t.userId === r.invited && t.amount === -order.total)) return 0;
    return order.total;
  }
  add('POST','/admin/ops/referrals/:id','admin','首单奖励审核入钱包', c => c.write(db => {
    const r = get(db,'referrals',c.params.id);
    if (r.status !== 'pending' || r.userId === c.user.id) conflict('无法处理此申请');
    if (choose(c.body.approve,'approve',[true,false])) {
      r.amount = Math.floor(referralBase(db,r) * r.percent / 100);
      if (!r.amount) conflict('尚无可结算的有效订单');
      money(db,get(db,'users',r.userId),r.amount,'推广奖励','推广奖励 #' + r.id,null,c.user.id);
      r.status = 'credited';
    } else r.status = 'rejected';
    log(db,c.user,'处理推广奖励 #' + r.id); return r;
  }));
  add('GET','/admin/ops/keys','admin','接口凭据和事件状态', c => ({ keys: c.db.apiKeys.map(safeKey), events: c.db.webhookEvents.slice(0,200) }));
  add('POST','/admin/ops/keys','admin','签发仅可读取实例状态的密钥', c => c.write(db => {
    const u = get(db,'users',c.body.userId);
    const instanceId = c.body.instanceId ? get(db,'instances',c.body.instanceId,u.id).id : null;
    const token = secret(), signing = secret();
    const webhook = c.body.webhook ? process.env.IDC_EVENT_WEBHOOK_URL : '';
    if (c.body.webhook && (!webhook || !webhook.startsWith('https://') || !c.vault)) conflict('请先配置平台 HTTPS 事件接收地址与密钥存储');
    const key = addRow(db,'apiKeys',{ userId: u.id, instanceId, digest: digest(token), webhook, signingEnc: webhook ? c.vault.encrypt(signing) : '' });
    log(db,c.user,'签发只读接口密钥 #' + key.id);
    return { ...safeKey(key), token, signing: webhook ? signing : undefined };
  }));
  add('POST','/admin/ops/keys/:id/revoke','admin','撤销接口凭据', c => c.write(db => {
    const key = get(db,'apiKeys',c.params.id);
    key.revokedAt = now(); key.signingEnc = '';
    for (const e of db.webhookEvents) if (e.keyId === key.id && e.state === 'queued') e.state = 'cancelled';
    log(db,c.user,'撤销接口密钥 #' + key.id); return safeKey(key);
  }));
  add('POST','/admin/ops/events/:id/retry','admin','重投失败事件', c => c.write(db => {
    const event = get(db,'webhookEvents',c.params.id);
    if (event.state !== 'failed' || get(db,'apiKeys',event.keyId).revokedAt) conflict('事件无法重试');
    log(db,c.user,'重投事件 #' + event.id);
    return Object.assign(event,{ state: 'queued', attempts: 0, next: 0 });
  }));
  add('GET','/open/instances','public','需 Bearer 只读密钥，仅返回授权实例', c => {
    const header = c.req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) forbidden();
    const hash = digest(header.slice(7));
    const key = c.db.apiKeys.find(k => !k.revokedAt && k.digest === hash);
    if (!key || !c.db.users.some(u => u.id === key.userId && !u.disabled)) forbidden();
    return c.db.instances.filter(v => v.userId === key.userId && (!key.instanceId || key.instanceId === v.id) && !['unclaimed','deleted'].includes(v.status))
      .map(({ id, name, status, expiresAt, trafficUsedBytes }) => ({ id, name, status, expiresAt, trafficUsedBytes }));
  });
}
