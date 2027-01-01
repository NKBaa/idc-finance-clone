import { api, flash, view, setupForm } from './app-core.js';
import { goTo, rerender, session } from './context.js';
import { e, date, formatMoney as money, link, pageHead } from './ui.js';
import { adminNav } from './admin-nav.js';

export const opsTitles = { insights: '经营分析', watch: '告警与调度', 'mapping-history': '端口归属历史', plans: '备份计划',
  'finance-review': '财务复核与开票', permissions: '岗位与配额', integrations: '开放接口', support: '客服工作台' };
const roles = { support: '客服', operator: '运维', finance: '财务', viewer: '只读', none: '撤销岗位' };
const pages = { support: ['support'], operator: ['watch','plans','mapping-history'], viewer: ['insights','watch'], finance: ['finance-review','insights'] };
const states = { queued:'待投递', cancelled:'已取消', failed:'失败', sent:'已发送', pending:'待审核', approved:'已通过', credited:'已入账', issued:'已交付', rejected:'已驳回', active:'生效', disabled:'停用' };
const state = s => e(states[s] || s);
const when = t => t ? date(new Date(t).toISOString()) : '—';
const localDay = (offset = 0) => new Date(Date.now() + 28800000 + offset * 86400000).toISOString().slice(0,10);
const card = (title,body,hint = '') => `<section class='tile'><h2>${e(title)}</h2>${hint ? `<p class='muted'>${e(hint)}</p>` : ''}${body}</section>`;
const table = (heads,rows) => `<div class='table-wrap'><table><thead><tr>${heads.map(h => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr>${row.map(cell => `<td>${cell ?? '—'}</td>`).join('')}</tr>`).join('') : `<tr><td colspan='${heads.length}' class='muted'>暂无记录</td></tr>`}</tbody></table></div>`;
const field = (name,label,value = '',type = 'number',attrs = '') => `<label>${e(label)}<input name='${name}' type='${type}' value='${e(value)}' ${attrs} ${type === 'number' ? 'min=0' : ''}></label>`;
const options = (name,label,items,current) => `<label>${label}<select name='${name}'>${items.map(([k,v])=>`<option value='${e(k)}' ${String(k) === current ? 'selected' : ''}>${e(v)}</option>`).join('')}</select></label>`;
const form = (path,body,submit='保存') => `<form class='ops-input' data-ops='${path}'>${body}<button type='submit' class='btn primary'>${submit}</button><p class='form-error' role='alert'></p></form>`;
const act = (path, label, data = {}) => `<button class='btn text-btn' type='button' data-do='${e(path)}' data-payload='${e(JSON.stringify(data))}'>${label}</button>`;
const review = path => act(path,'通过',{ approve:true }) + act(path,'驳回',{ approve:false });
const metrics = pairs => `<div class='metric-grid'>${pairs.map(([name,value]) => `<div class='metric'><span>${name}</span><strong>${value}</strong></div>`).join('')}</div>`;
export const imageUpload = (presets=false) => (presets ? options('preset','快捷回复',[['','选择常用回复'],['已收到您的反馈，我们正在核实。','已受理'],['请补充发生时间、实例编号和截图。','补充信息'],['问题已处理，请您再次确认。','已处理']]) : '') + `<label>附图（PNG / JPEG，最多 300 KB）<input type='file' accept='image/png,image/jpeg' data-ticket-image></label>`;
export const ticketImage = msg => msg.attachment ? `<img class='ticket-picture' loading='lazy' alt='工单附图' src='${e(msg.attachment)}'>` : '';
export async function readAttachment(form) {
  const file = form.querySelector('[data-ticket-image]')?.files?.[0];
  if (!file) return;
  if (file.size > 307200 || !['image/jpeg','image/png'].includes(file.type)) throw new Error('请上传 300 KB 以内的 PNG 或 JPEG 图片');
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}
export function bindPresets(root) {
  root?.querySelectorAll('select[name=preset]').forEach(el => el.onchange = () => {
    const input = el.closest('form')?.querySelector('[name=content]');
    if (input && el.value) input.value += (input.value ? '\n' : '') + el.value;
    el.value = '';
  });
}
function mount() {
  const root = document.querySelector('#ops-page');
  bindPresets(root);
  root.querySelectorAll('[data-ops]').forEach((f,i) => {
    f.id = 'ops-form-' + i;
    setupForm('#' + f.id, async values => {
      if (!f.dataset.ops) {
        const url = new URL(location.href);
        url.searchParams.delete('offset');
        for (const [k,v] of Object.entries(values)) v ? url.searchParams.set(k,v) : url.searchParams.delete(k);
        return goTo(url.pathname + url.search);
      }
      for (const n of f.querySelectorAll('input[type=number]')) values[n.name] = n.value ? Number(n.value) : null;
      for (const n of f.querySelectorAll('input[type=checkbox]')) values[n.name] = n.checked;
      if (f.querySelector('[data-ticket-image]')) values.attachment = await readAttachment(f);
      if (f.dataset.ops === '/ops/plans' && !confirm('已核对 PVE 现有计划？超过保留份数的计划副本将自动删除。')) return;
      const result = await api(f.dataset.ops,'POST',values);
      if (result.token) {
        const output = root.querySelector('pre');
        output.hidden = false;
        output.textContent = '仅显示一次，请安全保存。\nBearer ' + result.token + (result.signing ? '\nWebhook HMAC ' + result.signing : '');
        return;
      }
      flash(f.dataset.ops === '/ops/nat-verify' ? '核对 ' + result.checked + ' 条，差异 ' + result.changed + ' 条' : '已保存'); await rerender();
    });
  });
  root.querySelectorAll('[data-do]').forEach(b => b.onclick = async () => {
    if (!confirm('确认' + b.textContent + '这条记录？')) return;
    b.disabled = true;
    try { await api(b.dataset.do,'POST',JSON.parse(b.dataset.payload)); flash('操作成功'); await rerender(); }
    catch (error) { flash(error.message,true); b.disabled = false; }
  });
}
async function insights(q) {
  const from = q.from || localDay(-6), until = q.until || localDay();
  const r = await api('/ops/revenue?' + new URLSearchParams({ from, until, product:q.product || '' }));
  const sum = k => r.days.reduce((n,d) => n + d[k],0);
  const peak = Math.max(1,...r.days.map(d => d.consumed));
  return card('经营概览',form('',field('from','开始',from,'date') + field('until','结束',until,'date') + options('product','商品',[['','全部商品'],...r.products.map(p => [p.id,p.name])],q.product),'查询'), '按北京时间统计。充值归属账户，筛选商品时不分摊实收。') +
    metrics([['渠道实收',q.product ? '—' : money(sum('received'))],['订单消费',money(sum('consumed'))],['退款',money(sum('refunded'))],['新购台数',sum('sales')],['到期实例续费率',r.due ? (100*r.renewed/r.due).toFixed(1) + '% · ' + r.renewed + '/' + r.due : '—']]) +
    card('每日收支',table(['日期','实收','钱包充值','订单消费','退款','新购 / 续费单','明细'],r.days.map(d => [e(d.day),q.product ? '—' : money(d.received),q.product ? '—' : money(d.credited),`<div>${money(d.consumed)}</div><progress max='${peak}' value='${d.consumed}'></progress>`,money(d.refunded),d.sales + ' / ' + d.renewed,`<details><summary>${d.details.length} 笔</summary>${d.details.map(t => `<p>${e(t.label)} · 用户 #${t.userId} · ${e(t.product || '')} ${money(t.amount)}</p>`).join('')}</details>`])));
}
async function historyPage(q) {
  const search = new URLSearchParams(q);
  if (q.at) search.set('at',new Date(q.at).toISOString());
  const r = await api('/ops/nat-history?' + search);
  const port = (n,last) => last ? n + '-' + last : n;
  const offset = Number(q.offset || 0);
  const jump = n => location.pathname + '?' + new URLSearchParams({ ...q, offset:n });
  return card('入站端口追溯',form('',field('ip','公网 IPv4',q.ip,'text') + field('port','外部端口',q.port) + options('protocol','协议',[['','全部'],['tcp','TCP'],['udp','UDP']],q.protocol) + field('node','节点 ID',q.node,'text') + field('gateway','网关标识',q.gateway,'text') + field('at','查询时间（本地）',q.at,'datetime-local','step=1'),'查询') + form('/ops/nat-verify',field('nodeId','核对节点 ID',q.node,'text','required'),'只读核对爱快'), '按面板记录的生效区间查询。首次观察前的归属未知，不能据此推断出站连接来源。') +
    card('匹配 ' + r.total + ' 条记录',table(['公网地址','协议','内网目标','用户 / 实例','节点 / 网关','状态','开始 / 结束','来源','最近核对'],r.rows.map(m => [e(m.publicIp + ':' + port(m.publicPort,m.publicPortEnd)),e(m.protocol),e(m.privateIp + ':' + port(m.privatePort,m.privatePortEnd)),e((m.userId || '—') + ' / ' + (m.instanceId || '—')),e(m.nodeId) + '<br>' + e(m.gateway),state(m.status),when(m.since) + '<br>' + (m.until ? when(m.until) : '至今'),e(m.source),m.verifiedAt ? e(m.verification) + '<br>' + when(m.verifiedAt) : '未核对'])) + (offset ? link(jump(offset-100),'上一页','secondary') : '') + (r.total > offset+100 ? link(jump(offset+100),'下一页','secondary') : ''));
}
async function watch(role) {
  const { watches,tasks,alerts,settings:s } = await api('/ops/health');
  const bad = watches.filter(r => r.state !== '正常');
  return metrics([['最近采样',watches.length],['高负载',bad.filter(r => r.state === '高负载').length],['缺采样',bad.filter(r => r.state === '缺采样').length],['未解除告警',watches.filter(r => r.active).length]]) +
    (role === 'viewer' ? '' : card('告警策略',form('/ops/monitor',field('loadThreshold','CPU 或内存上限 %',s.loadThreshold) + field('loadMinutes','持续分钟',s.loadMinutes) + field('netMbps','收发上限 Mbps · 0 关闭',s.netMbps) + field('mute','静默分钟 · 0 解除')),Date.parse(s.mutedUntil)>Date.now() ? '邮件静默至 ' + when(s.mutedUntil) : '每分钟采样，持续异常与恢复时通知运营邮箱。静默只影响本页告警邮件。')) +
    card('需要关注',table(['节点 / VMID','状态','CPU','内存','较高方向速率 Mbps','开始时间'],bad.map(r => [e(r.key),e(r.state),r.cpu == null ? '—' : r.cpu+'%',r.memory == null ? '—' : r.memory+'%',r.mbps,when(r.since)]))) +
    card('任务调度',table(['任务','状态','最近启动','上次成功','预计下次'],Object.entries(tasks).map(([name,t]) => [e(name),Date.now() > t.next + Math.max(t.interval,120000) ? '延迟' : t.running ? '执行中' : t.failed ? '失败' : t.skipped ? '已跳过' : '正常',when(t.start),when(t.success),when(t.next)]))) +
    card('告警记录',table(['时间','事件'],alerts.map(a=>[when(a.createdAt),e(a.content)])));
}
async function plans() {
  const rows = await api('/ops/plans');
  return card('每日备份',form('/ops/plans',field('instanceId','实例编号') + field('hour','北京时间 · 0 至 23 时',2) + field('keep','保留成功副本',3),'保存并启用'),'按实例编号新增或修改。请先核对 PVE 与 PBS 的现有计划。手动副本不参与轮换。') +
    card('备份计划',table(['计划','实例','每天','保留','上次入队','状态','操作'],rows.map(p => [p.id,p.instanceId,p.hour + ':00',p.keep,e(p.lastDay || '—'),p.enabled ? e(p.error || '已启用') : '已停用',p.enabled ? act('/ops/plans','停用',{instanceId:p.instanceId,enabled:false}) : '—'])));
}
const quotaLabels = {cpu:'CPU 核',memory:'内存 GB',disk:'磁盘 GB',bandwidth:'带宽 Mbps',traffic:'流量 GB',ports:'NAT 端口'};
async function permissions() {
  const { settings:s,staff,limits } = await api('/admin/ops/settings');
  return card('岗位授权',form('/admin/ops/staff',field('userId','独立账号 ID') + options('role','岗位',Object.entries(roles),'viewer')) +
    table(['账号 ID','岗位','操作'],staff.map(r => [r.userId,roles[r.role],act('/admin/ops/staff','撤销',{userId:r.userId,role:'none'})])), '请使用专用员工账号。授权后可从客户首页进入岗位工作台。只读岗位可查看经营和监控数据。') +
    card('账号资源上限',form('/admin/ops/limits',field('userId','账号 ID') + Object.entries(quotaLabels).map(([k,l])=>field(k,l,0)).join('')) +
    table(['账号 ID',...Object.values(quotaLabels)],limits.map(l => [l.userId,...Object.keys(quotaLabels).map(k=>l.used[k] + ' / ' + (l[k] || '不限'))])), '按账号覆盖全部上限，0 表示不限制。用量包含预留中的新购订单。') +
    card('财务与推广',form('/admin/ops/settings',field('approvalCents','双人复核门槛（分）',s.approvalCents) + field('referralPercent','推广首单奖励 %',s.referralPercent)),'0 表示关闭。调账和登记提现达到门槛时需其他财务或管理员复核。请预先设置复核人。');
}
async function finance(admin) {
  const { approvals,invoices,referrals } = await api('/ops/finance');
  return card('待复核与历史记录',table(['编号','类型','用户','提交人','金额','说明','复核'],approvals.map(a => [a.id,a.kind === 'adjust' ? '调账' : '登记提现 #' + a.target,a.userId,a.actor,money(a.amount),e(a.note),a.status === 'pending' && ![a.actor,a.userId].includes(session.user.id) ? review('/ops/approvals/' + a.id) : state(a.status)])),'确认提现前请核对外部打款记录。驳回复核不会自动退回提现。') +
    card('开票申请',table(['月份','用户','抬头 / 税号','申请金额','处理'],invoices.map(i => [e(i.month),i.userId,e(i.title) + '<br>' + e(i.taxId),money(i.amount),i.status === 'pending' ? form('/ops/invoices/'+i.id,options('status','处理结果',[['issued','已开票并交付'],['rejected','退回']])+field('note','交付记录或原因','','text'),'确认') : state(i.status) + ' · ' + e(i.note)])), '请先核对跨月退款和线下交付情况。本页仅登记开票结果。') +
    (admin ? card('推广结算',table(['推荐人','受邀人','有效首单','比例','奖励','审核'],referrals.map(r=>[r.userId,r.invited,money(r.base),r.percent+'%',money(r.amount ?? Math.floor(r.base*r.percent/100)),r.status === 'pending' ? review('/admin/ops/referrals/' + r.id) : state(r.status)])),'审核通过后奖励直接进入钱包。请在退款期结束后确认。') : '');
}
async function keys() {
  const { keys, events } = await api('/admin/ops/keys');
  return card('只读实例接口',form('/admin/ops/keys',field('userId','用户 ID') + field('instanceId','实例 ID · 留空为该用户全部') + `<label><input type='checkbox' name='webhook'> 推送至平台事件接收地址</label>`,'签发密钥') + '<pre hidden></pre>' +
    table(['密钥 ID','用户','实例','事件','操作'],keys.map(k=>[k.id,k.userId,k.instanceId || '全部',k.webhook ? '开启' : '关闭',k.revokedAt ? '已撤销' : act('/admin/ops/keys/'+k.id+'/revoke','撤销')])), 'GET /api/v1/open/instances · Authorization Bearer · 凭据仅在签发时显示一次。') +
    card('最近事件',table(['编号','密钥 ID','实例','事件','尝试次数','状态','操作'],events.map(r=>[r.id,r.keyId,r.instanceId,e(r.event),r.attempts,state(r.state),r.state === 'failed' ? act('/admin/ops/events/'+r.id+'/retry','重新投递') : '—'])));
}
async function support() {
  const tickets = await api('/ops/support');
  return tickets.map(t=>card('#' + t.id + ' ' + t.title,`<div class='thread'>${t.messages.map(m=>`<article>${m.internal ? '内部备注' : m.author === 'admin' ? '客服' : '客户'}<p>${e(m.content)}</p>${ticketImage(m)}</article>`).join('')}</div>` + form('/ops/support/'+t.id,imageUpload(true) + `<label>回复<textarea name='content' required></textarea></label>`,'回复'), '首次回复截止 ' + when(t.slaDueAt))).join('') || card('待回复工单','暂无工单');
}
export async function opsPage(section,admin=false) {
  const role = admin ? 'admin' : (await api('/ops/access')).role;
  const allowed = role === 'admin' ? Object.keys(opsTitles) : pages[role];
  if (!allowed?.length) return view('岗位工作台',pageHead('未分配岗位'));
  if (!allowed.includes(section)) section = allowed[0];
  const title = opsTitles[section];
  const nav = admin ? adminNav(section) : `<div class='action-row'>${allowed.map(k => link('/workbench?page='+k,opsTitles[k],k===section?'primary':'secondary')).join('')}</div>`;
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const body = await ({ insights: () => insights(params), watch: () => watch(role), 'mapping-history': () => historyPage(params), plans, permissions, 'finance-review': () => finance(role==='admin'), integrations:keys, support })[section]();
  return view(title,pageHead(title,link(location.pathname + location.search,'刷新','secondary')) + nav + `<div id='ops-page'>${body}</div>`,mount);
}
export async function statementPage() {
  const month = new URLSearchParams(location.search).get('month') || localDay().slice(0,7);
  const { statement:s, invoices, referralPercent, rewards } = await api('/billing/statement?month=' + encodeURIComponent(month));
  const rows = s.rows.map(r=>[r.id,when(r.createdAt),r.type,r.orderId || '—',money(r.amount),money(r.balance)]);
  const heads = ['流水','时间','类型','订单','金额','余额'];
  const bill = card('月度明细',form('',field('month','账期',month,'month'),'查询') + table(heads,rows.map(row => row.map(e))),s.name + ' · ' + s.organization + ' · 当月订单净消费 ' + money(s.billable));
  const request = s.billable && month < localDay().slice(0,7) && !invoices.some(i => i.month === month && i.status !== 'rejected') ? form('/billing/invoices',field('month','账期',month,'text','readonly') + field('title','发票抬头',s.organization || s.name,'text') + field('taxId','税号（选填）','','text'),'申请开票') : '';
  const invoice = card('开票记录',request + table(['账期','抬头','金额','状态','说明'],invoices.map(i=>[e(i.month),e(i.title),money(i.amount),state(i.status),e(i.note)])),'请切换至已结束的月份申请开票。');
  const promo = referralPercent || rewards.length ? card('推广奖励',(referralPercent ? `<p>首笔符合条件的新购订单奖励 ${referralPercent}%，审核后计入钱包。</p><input readonly value='${e(location.origin)}/register?ref=${session.user.id}'>` : '') + table(['邀请时间','状态','已入账'],rewards.map(r=>[when(r.createdAt),state(r.status),money(r.amount || 0)]))) : '';
  return view('账单与发票',pageHead('账单与发票',`<button class='btn secondary' id='export-month'>下载明细</button>`) + `<div id='ops-page'>${bill}${invoice}${promo}</div>`,() => {
    mount();
    document.querySelector('#export-month').onclick = () => {
      const csv = [heads,...rows].map(row=>row.map(v=>'"' + String(v).replace(/^[=+@-]/, "'$&").replaceAll('"','""') + '"').join(',')).join('\r\n');
      const a = document.createElement('a');
      a.download = 'statement-' + month + '.csv';
      a.href = URL.createObjectURL(new Blob(['\ufeff',csv],{ type:'text/csv;charset=utf-8' }));
      a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    };
  });
}
