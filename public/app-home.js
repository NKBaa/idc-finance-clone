import { imageUpload, readAttachment } from './operations.js';
import { api, attachTable, copyTextSafe, createPollingRefresh, deliveredCount, deliveryAwaitsScheduling, deliveryIsActive, deliveryProgressHtml, deploymentFailed, dialog, filters, flash, instanceTraffic, instancesLink, list, listTrafficHtml, localAction, modal, orderBadge, paginateDeviceTables, passwordChangeMessage, record, refreshableTable, runAction, setupForm, snapshotSection, snapshotTable, submitBackgroundTask, templateStage, ticketPriorityLabel, upstreamSystemLabel, view } from './app-core.js';
import { aId, alertBox, area, btn, categories, date, e, empty, expiryDate, feedLink, field, formatMoney, icon, input, labels, link, openSerialTerminal, openVncConsole, pageHead, requestId, select, statusBadge, tabs, tile, zSettingRow } from './ui.js';
import { brand, goTo, rerender } from './context.js';
import { instanceBillingBadge, mountVmMonitorCharts, rechargeModal, renderDonutSvg, renderSparklineSvg, renderVmMonitorCharts, serviceDetail, serviceState } from './app-customer.js';
import { matchOsIcon, osIconImage, osLogoHtml, osSelectHtml } from './catalog.js';
import { infraRoleLabel, pvePowerBadge, resourceLimitsButton } from './app-admin.js';
function serviceOrderBadge(order) {
  const waiting = order.status === 'pending' && !order.provisionStatus && !order.legacyUpstreamOrder
    && !deploymentFailed(order) && !order.refundedAmount && order.refundStatus !== 'processing';
  return waiting ? statusBadge('pending', '等待开通') : orderBadge(order);
}

export async function homePage() {
  const data = await api('/dashboard');
  const instances = data.instances;
  const pendingOrders = (data.pendingOrders || []);
  const homeServers = [
    ...pendingOrders.map(order => ({
      href: `/orders/order?id=${order.id}`,
      title: order.product?.name || '云服务器',
      sub: `订单 #${order.id}`,
      dateText: '—',
      badge: serviceOrderBadge(order),
    })),
    ...instances.map(instance => ({
      href: instancesLink(instance),
      title: instance.name || instance.product?.name || (instance.kind === 'cloud' ? '云服务器' : '物理服务器'),
      sub: `#${instance.id} / ${instance.ip || '待分配'}`,
      dateText: expiryDate(instance.expiresAt),
      badge: instanceBillingBadge(instance),
    })),
  ].slice(0, 5);
  const serviceRows = homeServers.length ? `<div class="mini-table">
    <div class="mini-row mini-head"><span>名称</span><span>到期时间</span><span>状态</span></div>
    ${homeServers.map(item => `<a class="mini-row" href="${e(item.href)}">
      <span><strong>${e(item.title)}</strong><small>${e(item.sub)}</small></span>
      <span>${item.dateText === '—' ? '—' : `<span class="expiry-label">到期时间</span> ${item.dateText}`}</span><span>${item.badge}</span>
    </a>`).join('')}
  </div>` : empty('暂无服务器', '', link('/products/cloud-server', '订购云服务器', 'btn primary', 'plus'), 'server');
  const noticeRows = data.notices.length ? `<div class="notice-list">${data.notices.map(row =>
    `<a class="notice-item" href="/notices/notice?id=${e(row.id)}">
      <div><span class="badge">${row.category === 'service' ? '服务公告' : '安全公告'}</span><strong>${e(row.title)}</strong></div>
      <small>${date(row.createdAt)}</small>
    </a>`).join('')}</div>` : empty('暂无公告', '', '', 'notice');
  const ticketRows = data.tickets.length ? `<div class="notice-list">${data.tickets.map(row =>
    feedLink(`/tickets/ticket?id=${row.id}`, row.title, statusBadge(row.status))).join('')}</div>` : empty('暂无工单', '', '', 'tickets');
  const expiring = data.expiringInstances || [];
  const counts = data.counts || {};
  const metrics = [
    ['/cloud-servers', '云服务器', 'cloud', counts.cloud],
    ['/dedicated-servers', '物理服务器', 'server', counts.dedicated],
    ['/orders', '待处理订单', 'order', counts.pendingOrders],
    ['/tickets', '未关闭工单', 'tickets', counts.openTickets],
    [expiring.length ? '#renewals' : '/cloud-servers', '7 天内到期', 'bell', expiring.length],
  ];
  const overview = `<section class="tile resource-strip">
    <div class="tile-head"><strong>资源概览</strong></div>
    <div class="resource-metrics">${metrics.map(([href,label,glyph,count]) => `<a href="${href}" class="resource-link"><span>${icon(glyph)}${label}</span><strong>${count ?? '—'}</strong></a>`).join('')}</div>
  </section>`;
  const wallet = `<section class="tile customer-balance">
    <div class="tile-head"><strong>账户余额</strong>${link('/statements','账单与发票','text-btn')}</div>
    <a class="wallet-summary" href="/wallet"><div><small>可用余额</small><strong>${formatMoney(data.user.balance)}</strong></div>${icon('next')}</a>
    <div class="wallet-actions">${btn('充值', 'primary', 'data-home-topup')}${btn('提现', 'secondary', 'data-wallet-withdraw')}</div>
    <div class="account-meta"><a href="/account">${e(data.user.email || '未绑定')}</a><button type="button" data-copy-account aria-label="复制账户编号">#${e(data.user.id)} ${icon('copy')}</button></div>
  </section>`;
  const shortcuts = [
    ['/products/cloud-server','订购云服务器','cart'], ['/security/groups','安全组','shield'],
    ['/security/ssh-keys','SSH 密钥','key'], ['/transfer','实例转移','transfer'],
    ['/tickets/create','提交工单','tickets'],
    ...(brand().helpEnabled !== false ? [['/help','帮助文档','book']] : []),
    ...(brand().availabilityEnabled !== false ? [['/status','可用性监控','pulse']] : []),
    ['/logbook','日志','file'],
  ];
  const quick = tile('常用功能', `<div class="customer-shortcuts">${shortcuts.map(([href,label,glyph]) => link(href,label,'',glyph)).join('')}</div>`);
  const serverCard = `<section class="tile server-card">
    <div class="tile-head"><strong>服务器</strong><div class="server-links">
      ${link('/cloud-servers', '云服务器')}${link('/dedicated-servers', '物理服务器')}${link('/orders', '订单')}
    </div></div>${serviceRows}
  </section>`;
  const reminders = expiring.length ? tile('7 天内到期', `<div class="expiry-list" id="renewals">${expiring.map(instance =>
    `<a href="${e(instancesLink(instance))}&amp;tab=billing">
      <span><strong>${e(instance.name || (instance.kind === 'cloud' ? '云服务器' : '物理服务器'))}</strong> <small>#${e(instance.id)}</small></span>
      <time datetime="${e(instance.expiresAt)}">${expiryDate(instance.expiresAt)}</time>${icon('next')}
    </a>`).join('')}</div>`, 'expiry-card') : '';
  const customHome = brand().homeContent ? tile('站点公告与介绍', '<div class="prose">' + e(brand().homeContent) + '</div>', 'home-custom-card') : '';
  const body = `<div class="customer-home">
    <div class="customer-welcome">${pageHead(`欢迎回来，${data.user.name}`)}
      <div class="action-row">${data.staffRole ? link('/workbench','岗位工作台','secondary') : ''}${link('/products', '订购产品', 'primary', 'plus')}</div>
    </div>
    ${data.serviceReminders?.length ? `<button type="button" class="btn secondary" data-notifications>${icon('bell')}${e(data.serviceReminders[0].title)} · ${data.serviceReminders.length} 条待确认提醒</button>` : ''}
    ${customHome}${overview}
    <div class="home-grid">
      <div class="home-main">${quick}${serverCard}${tile('工单处理', ticketRows, 'tickets-card', '/tickets')}</div>
      <div class="home-side">${wallet}${reminders}${tile('公告板', noticeRows, 'notices-card', '/notices')}</div>
    </div>
  </div>`;
  return view('控制台首页', body, () => {
    document.querySelector('[data-wallet-withdraw]')?.addEventListener('click', () => withdrawModal());
    document.querySelector('[data-home-topup]')?.addEventListener('click', async event => {
      try {
        const [opts, bcfg] = await Promise.all([api('/wallet/recharge-options'), api('/wallet/billing-config').catch(() => null)]);
        const merged = bcfg ? { ...opts, ...bcfg, channels: (bcfg.channels?.length ? bcfg.channels : opts.channels), enabled: opts.enabled } : opts;
        if (merged.enabled) rechargeModal(merged);
        else { flash('在线充值暂未开放，请前往钱包查看或联系管理员。'); await goTo('/wallet'); }
    } catch (err) { flash(err.message, true, event.currentTarget); }
    });
    document.querySelector('[data-copy-account]')?.addEventListener('click', async () => {
      await copyTextSafe(String(data.user.id), '账户编号已复制');
    });
  });
}
export async function withdrawModal() {
  modal('提现', `${alertBox('提现金额以元为单位。平台审核后会按你提交的收款信息处理。')} ${field('金额（元）', input('amount', { type: 'number', min: 0.01, step: 0.01, required: true, placeholder: '例如 10.00' }))}${field('收款信息', input('destination', { required: true, placeholder: '支付宝账号或银行账户' }))}${input('requestId', { type: 'hidden', required: true, value: requestId(), minlength: 12 })}`, '提交申请', async values => {
    // 请求编号只用于重试时去重，不让客户填写；缺失时补一个。
    await api('/wallet/withdrawals', 'POST', { ...values, amount: Math.round(Number(values.amount) * 100), requestId: values.requestId || requestId() }); dialog.close(); flash('提现申请已提交'); await rerender();
  });
}
export async function ticketsPage() {
  const rows = await api('/tickets');
  return list({ afterNavigation: '<p class="ticket-guidance">提交工单时，请注明关联产品、问题发生时间和具体表现。</p>',
    title: '工单', tableClass: 'tickets-table', actionInHead: true, action: link('/tickets/create', '创建工单', 'primary', 'plus'), columns: ['ID','标题','工单类型','优先级','SLA 截止','提交时间','最近回复时间','状态'],
    compactColumns: ['id','title','detail','detail','detail','detail','time','status'],
    filters: [filters('category','选择工单类型',categories),filters('status','选择工单状态',[['open','待回复'],['closed','已关闭']])],
    rows: rows.map(row => record(row, [aId(`/tickets/ticket?id=${row.id}`, row.id), link(`/tickets/ticket?id=${row.id}`, row.title), e(row.category), e(ticketPriorityLabel(row.priority)), date(row.slaDueAt), date(row.createdAt), date(row.updatedAt), statusBadge(row.status)])), emptyMarkup: empty('暂无工单', '', '', 'tickets') });
}
export async function ticketCreatePage() {
  const instances = await api('/instances');
  const body = pageHead('创建工单') + `<form class="form-card narrow" id="ticket-form">
    <fieldset class="config-field"><legend>工单类型</legend>
      <div class="radio-row">${categories.map(category =>
        `<label><input type="radio" name="category" value="${e(category)}" required> ${e(category)}</label>`).join('')}</div>
    </fieldset>
    ${field('工单标题', input('title', { placeholder: '输入工单标题', required: true }))}
    <div class="ticket-fields">
      ${field('优先级', select('priority', [['low','低'],['normal','普通'],['high','高'],['urgent','紧急']], 'normal'))}
      ${field('关联产品', select('instanceId', instances.map(x => [x.id, `${x.name} #${x.id}`]), new URLSearchParams(location.search).get('instance'), '选择关联产品'))}
    </div>
    ${imageUpload()}
    ${field('工单内容', area('content', '请尽可能详细地描述问题'))}
    <div class="form-actions">${link('/tickets', '取消', 'secondary')}<button class="btn primary" type="submit">提交工单</button></div>
    <p class="form-error" role="alert"></p>
  </form>`;
  return view('创建工单', body, () => setupForm('#ticket-form', async (values, form) => { values.attachment = await readAttachment(form); const ticket = await api('/tickets', 'POST', { ...values, instanceId: values.instanceId ? Number(values.instanceId) : null }); flash('工单已提交'); await goTo(`/tickets/ticket?id=${ticket.id}`); }));
}
export async function serviceList(kind) {
  const readInstances = () => api(`/instances?kind=${kind}`);
  const readOrders = () => api(`/orders?deliveryKind=${kind}`);
  let { pendingOrders, instances } = await api(`/instances?kind=${kind}&includeDelivery=1`);
  let powerStatuses = new Map();
  const showsVmPower = (item, state = serviceState(item)) => kind === 'cloud' && item.deliveryMode === 'pve'
    && item.provisionMode !== 'upstream' && !item.lifecycleAction && ['active', 'running', 'stopped'].includes(state);
  const powerLabels = { running: '运行中', stopped: '已停止', unknown: '电源状态未知' };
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
    const showPower = showsVmPower(item, state);
    const displayStatus = showPower ? powerStatuses.get(item.id) || 'unknown' : state;
    const dotState = displayStatus === 'running' ? 'active' : displayStatus;
    const statusLabel = (showPower && powerLabels[displayStatus]) || labels[state] || state;
    const ipText = item.sshEndpoint || item.ipv4 || item.ip || '待分配';
    const prodCode = productCodeOf(item, item.productId);
    const displayName = item.name || item.product?.name;
    const productName = item.product?.name;
    const { totalGB: totalTrafficGB, usedGB: usedTrafficGB } = instanceTraffic(item);
    return record(item, [
      `<span class="status-dot ${e(dotState)}" title="${e(statusLabel)}"></span>`,
      aId(instancesLink(item), item.id),
      e(ipText),
      e(prodCode),
      link(instancesLink(item), displayName) + (productName && productName !== displayName ? `<small>${e(productName)}</small>` : ''),
      listTrafficHtml(usedTrafficGB, totalTrafficGB),
      expiryDate(item.expiresAt),
      osLogoHtml(item.provisionMode === 'upstream' ? upstreamSystemLabel : item.image),
      item.lifecycleAction === 'refund_destroy' ? statusBadge('warning', '退款处理中') : statusBadge(dotState, statusLabel),
    ], {
      status: showPower ? 'active' : state,
      displayStatus,
      href: instancesLink(item),
      choice: state,
      trafficGB: totalTrafficGB,
      tags: Date.parse(item.expiresAt) - Date.now() <= 604800000 && (showPower || state === 'active') ? ['soon'] : [],
      search: `${displayName} ${productName || ''} ${ipText} ${prodCode} ${item.id}`,
    });
  };
  const orderRow = order => {
    const state = order.status === 'unpaid' ? 'unpaid' : 'provisioning';
    const orderUrl = `/orders/order?id=${order.id}`;
    const progress = deliveryProgressHtml(order);
    const badge = serviceOrderBadge(order);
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
      href: orderUrl,
      choice: state,
      trafficGB,
      search: `${order.id} ${prodCode} ${order.product?.name || ''} ${order.image || ''} ${labels[order.status] || ''} ${templateStage(order) || ''}`,
    });
  };
  const buildRows = () => [...pendingOrders.map(orderRow), ...instances.map(instanceRow)];
  return list({
    title, action, selectable: true, pageSize: 10, patchCells: true,
    tableClass: 'server-list', actionInHead: true,
    compactColumns: ['indicator','id','address','detail','title','traffic','time','detail','status'],
    columns:['','ID','IP','产品编号','名称','流量','到期时间','镜像','状态'], rows: buildRows(),
    rowLink: row => row.href,
    filters:[
      filters('status','全部状态',[['active','使用中'],['provisioning','等待开通 / 开通中'],['unpaid','未支付'],['soon','即将到期'],['expired','已逾期'],['deleted','已删除'],['suspended','已暂停']], ''),
      filters('region','选择区域',[...new Set([...instances.map(row=>row.region), ...pendingOrders.map(o=>o.product?.region)].filter(Boolean))])
    ],
    orderBy:{1:row=>row.id,2:row=>row.ip || '',3:row=>row.productId,4:row=>row.name,5:row=>row.trafficGB,6:row=>Date.parse(row.expiresAt) || 0,8:row=>row.displayStatus || row.status},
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
      const refreshPower = createPollingRefresh(root, async () => {
        if (!instances.some(item => showsVmPower(item))) {
          replaceRows(buildRows());
          return false;
        }
        const statuses = await api('/instances/power-status');
        if (!root.isConnected) return false;
        powerStatuses = new Map(statuses.map(row => [row.id, row.powerStatus]));
        replaceRows(buildRows());
        return true;
      }, 30000, true);
      const refreshVmPower = () => {
        if (instances.some(item => showsVmPower(item))) void refreshPower().catch(() => {});
      };
      refreshVmPower();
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
          refreshVmPower();
        }
        pendingOrders = latest;
        replaceRows(buildRows());
        return shouldPoll();
      }, () => active() ? 3500 : 15000, true);
      void refresh().catch(() => {});
    },
  });
}
export async function adminVmDetail(nodeId, vmid) {
  const vmBase = `/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}`;
  const baseUrl = `/cloud-servers/server?nodeId=${encodeURIComponent(nodeId)}&vmid=${encodeURIComponent(vmid)}&from=vms`;
  const sections = [['overview', '概要'], ['monitor', '监控'], ['access', '访问控制'], ['disks', '硬盘'], ['network', '网络与安全'], ['backups', '备份与快照']];
  const periods = [['hour', '1小时'], ['day', '24小时'], ['week', '7天'], ['month', '1个月'], ['year', '1年']];
  const search = new URLSearchParams(location.search);
  const active = sections.find(([value]) => value === search.get('tab'))?.[0] || 'overview';
  const timeframe = periods.find(([value]) => value === search.get('tf'))?.[0] || 'hour';
  const detail = await api(vmBase + (active === 'monitor' || active === 'overview' ? `?timeframe=${active === 'monitor' ? timeframe : 'hour'}` : ''));
  if (detail.instance?.id) return serviceDetail(detail.instance.id);
  const st = detail.status || {};
  const cfg = detail.config || {};
  const sum = detail.summary || {};
  const vmName = cfg.name || sum.name || `VM ${vmid}`;
  const infra = detail.infra;
  const displayName = infra?.name || vmName;
  let managementUrl = '';
  if (infra?.managementUrl) {
    try {
      const url = new URL(infra.managementUrl);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) managementUrl = url.href;
    } catch { /* Older records may contain a hostname or an invalid URL. */ }
  }
  const vmOsIcon = matchOsIcon(vmName, cfg.ostype);
  const vmStatus = st.status || sum.status || 'stopped';
  const isRunning = vmStatus === 'running';
  const vcpus = Number(sum.cpus || st.maxcpu) || Number(cfg.cores || 1) * Number(cfg.sockets || 1);
  const memGB = bytes => Number((bytes / 1024 ** 3).toFixed(2));
  const totalMemBytes = st.maxmem || sum.maxmem || (Number(cfg.memory) || 0) * 1024 ** 2;
  const totalMemGB = memGB(totalMemBytes);
  const cpuPct = st.cpu == null ? null : Math.round(Number(st.cpu) * 100);
  const usedMemGB = st.mem == null ? null : memGB(st.mem);
  const memPct = totalMemBytes && usedMemGB !== null ? Math.round(st.mem / totalMemBytes * 100) : null;
  const diskRows = detail.disks || [];
  const systemDisk = diskRows.find(disk => disk.system);
  const currentDiskGB = systemDisk?.sizeGB ?? (sum.maxdisk > 0 ? sum.maxdisk / 1024 ** 3 : null);
  const diskCapacity = size => size == null ? '—' : size < 1 ? `${Number((size * 1024).toFixed(2))} MiB` : `${Number(size.toFixed(2))} GB`;
  const canResize = Boolean(systemDisk && (currentDiskGB ?? 0) < 4096);
  const networkInterfaces = detail.networkInterfaces || [];
  const metrics = detail.metrics || [];
  const recentCpu = metrics.map(point => point.cpu).filter(Number.isFinite).slice(-24);
  const recentMemory = metrics.map(point => point.memUsedGB).filter(Number.isFinite).slice(-24);
  const nicPurpose = { public: '公网', nat: 'NAT IPv4', 'nat-public-v6': 'NAT IPv4 + IPv6', private: '内网通信', routed: '已配置路由' };
  const configuredAddress = (address, prefix, automatic) => address
    ? address + (Number.isInteger(prefix) ? `/${prefix}` : '')
    : automatic || '—';
  const nicRows = networkInterfaces.map(nic => `<tr>
    <td><strong>${e(nic.slot)}</strong><br><code>${e(nic.bridge || '—')}${nic.vlanTag ? ` · VLAN ${e(nic.vlanTag)}` : ''}</code></td>
    <td>${e(nicPurpose[nic.purpose] || '未记录')}</td>
    <td><code>${e(configuredAddress(nic.ip, nic.prefix, nic.ipv4Auto && 'DHCP'))}</code></td>
    <td><code>${e(configuredAddress(nic.ipv6, nic.ipv6Prefix, nic.ipv6Auto && 'SLAAC / DHCPv6'))}</code></td>
    <td>${[nic.gateway, nic.ipv6Gateway].filter(Boolean).map(ip => `<div><code>${e(ip)}</code></div>`).join('') || '—'}</td>
  </tr>`).join('');
  const rawNetworkRows = Object.keys(cfg).filter(key => /^(net|ipconfig)\d+$/.test(key) || key === 'cicustom')
    .map(key => zSettingRow(key === 'cicustom' ? 'Snippet' : key, `<code>${e(cfg[key])}</code>`));
  const dns = [...new Set([cfg.nameserver, ...networkInterfaces.map(nic => nic.dns)].flatMap(value => String(value || '').split(/[\s,]+/).filter(Boolean)))];
  const remoteControlMenu = `<details class="z-more-menu">
    <summary class="btn primary">${icon('desktop')}<span>远程控制</span></summary>
    <div class="z-more-dropdown">
      ${btn('VNC 控制台', 'text-btn', 'data-vm-op-vnc', 'desktop')}
      ${detail.capabilities?.serial ? btn('串口终端', 'text-btn', 'data-vm-op-serial', 'desktop') : ''}
    </div>
  </details>`;

  const heroHeader = `<div class="z-detail-topbar">${link('/admin/vms', '返回虚拟机列表', 'secondary', 'back')}</div>
  <header class="z-detail-hero">
    <div class="z-hero-left">
      <div class="z-hero-icon-wrap"><div class="z-hero-icon">${vmOsIcon ? osIconImage(vmOsIcon, 56) : icon('server')}</div><span class="z-hero-pulse ${isRunning ? 'is-online' : 'is-offline'}"><span class="z-hero-pulse-ring"></span><span class="z-hero-pulse-dot"></span></span></div>
      <div class="z-hero-main">
        <div class="z-hero-title-row"><h1 data-i18n-skip>${e(displayName)}</h1><span class="z-hero-id">#${e(vmid)}</span>${infra && infra.protected !== false ? statusBadge('', '已开启销毁保护') : ''}</div>
      </div>
    </div>
    <div class="z-hero-facts">
      <div class="z-fact"><span>所属节点</span><strong data-i18n-skip>${e(detail.nodeName)}</strong></div>
      <div class="z-fact"><span>系统配置</span><strong>${vcpus}vCPU | ${totalMemGB ? totalMemGB + ' GB' : '—'} | ${diskCapacity(currentDiskGB)}</strong></div>
      <div class="z-fact"><span>实时状态</span><div>${pvePowerBadge(vmStatus)}</div></div>
      <div class="z-fact"><span>认领状态</span><div>${infra ? statusBadge('active', '基础设施') : statusBadge('pending', '未认领')}</div></div>
    </div>
    <div class="z-hero-actions">
      ${isRunning ? btn('关机', 'danger-solid', 'data-vm-op-power="stop"', 'power') : btn('开机', 'primary', 'data-vm-op-power="start"', 'power')}
      ${btn('重启', 'secondary', 'data-vm-op-power="reboot"', 'refresh')}
      ${remoteControlMenu}
      <details class="z-more-menu">
        <summary class="btn secondary">${icon('plus')}<span>更多</span></summary>
        <div class="z-more-dropdown">
          ${btn('重置系统密码', 'text-btn', 'data-vm-op-password')}
          ${canResize ? btn('扩容系统盘', 'text-btn', 'data-vm-op-resize') : ''}
          ${btn(detail.rescueMode ? '退出救援模式' : '救援模式', 'text-btn', 'data-vm-op-rescue')}
          ${detail.capabilities?.reinstall ? btn('重装系统', 'text-btn danger', 'data-vm-op-reinstall') : ''}
        </div>
      </details>
      <details class="z-more-menu" data-admin-options>
        <summary class="btn secondary">${icon('cog')}<span>管理员选项</span></summary>
        <div class="z-more-dropdown">
          ${infra ? btn('编辑认领资料', 'text-btn', `data-edit-infra="${e(infra.id)}"`) : btn('认领虚拟机', 'text-btn', `data-claim-node="${e(nodeId)}" data-claim-vmid="${e(vmid)}" data-claim-name="${e(vmName)}"`)}
          ${detail.resourceLimitsAvailable ? resourceLimitsButton(nodeId, vmid, displayName) : ''}
          ${infra ? btn('解除基础设施认领', 'text-btn danger', `data-unclaim-infra="${e(infra.id)}" data-infra-name="${e(displayName)}"`) : ''}
        </div>
      </details>
    </div>
  </header>`;
  const navTabs = `<div class="z-server-tabs">${tabs(sections.map(([value, label]) => [value, label, baseUrl + (value === 'overview' ? '' : `&tab=${value}`)]), active)}</div>`;

  const pane = {
    overview: `<div class="z-bento-grid z-vm-overview">
      <section class="tile z-card">
        <div class="z-card-head"><strong>资源</strong><a class="z-card-jump" href="${e(baseUrl)}&tab=monitor" aria-label="监控">${icon('next')}</a></div>
        <div class="z-card-body">
          <div>
            <div class="z-res-chip"><span>${icon('pulse')} CPU</span><strong>${vcpus} vCPU</strong></div>
            <div class="z-res-row">${cpuPct !== null ? renderDonutSvg(cpuPct, 'CPU') : ''}
              ${recentCpu.length >= 2 ? renderSparklineSvg(recentCpu, '#60a5fa', '%') : '<span class="muted">暂无采样数据</span>'}
            </div>
            <div class="z-divider"></div>
            <div class="z-res-chip"><span>${icon('server')} 内存</span><strong>${totalMemGB ? totalMemGB + ' GB' : '—'}</strong></div>
            <div class="z-res-row">${memPct !== null ? renderDonutSvg(memPct, 'RAM', `${usedMemGB}/${totalMemGB}G`) : ''}
              ${recentMemory.length >= 2 ? renderSparklineSvg(recentMemory, '#4ade80', ' GB') : '<span class="muted">暂无采样数据</span>'}
            </div>
          </div>
        </div>
      </section>
      <section class="tile z-card">
        <div class="z-card-head"><strong>系统与引导</strong></div>
        <div class="z-card-body">
          <div class="z-kv-list">
            <div class="z-kv"><span>实时状态</span><div>${pvePowerBadge(vmStatus)}</div></div>
            <div class="z-kv"><span>系统类型 / BIOS</span><div>${e(`${cfg.ostype || 'l26'} / ${cfg.bios || 'seabios'}`)}</div></div>
            <div class="z-kv"><span>启动顺序</span><div>${e(cfg.boot || '—')}</div></div>
            <div class="z-kv"><span>QEMU Agent</span><div>${e(cfg.agent ? '已启用' : '未配置')}</div></div>
            <div class="z-kv"><span>默认用户</span><div><code>${e(detail.cloudUser || cfg.ciuser || 'root')}</code></div></div>
          </div>
        </div>
      </section>
      <section class="tile z-card">
        <div class="z-card-head"><strong>硬盘</strong><a class="z-card-jump" href="${e(baseUrl)}&tab=disks" aria-label="硬盘管理">${icon('next')}</a></div>
        <div class="z-card-body">
          <div class="z-disk-list">${diskRows.map(({ slot, sizeGB, system }) => `<div class="z-res-chip"><span>${icon('server')} ${e(slot)} <span>${system ? '系统盘' : '数据盘'}</span></span><strong>${diskCapacity(sizeGB)}</strong></div>`).join('') || '<span class="muted">暂无磁盘记录</span>'}</div>
          ${link(`${baseUrl}&tab=disks`, '硬盘管理', 'secondary w-full', 'next')}
        </div>
      </section>
    </div>`,
    monitor: `<div class="z-tf-bar"><div class="segments">${periods.map(([value, label]) => `<a class="btn segment${timeframe === value ? ' is-selected' : ''}" href="${e(baseUrl)}&tab=monitor&tf=${value}" aria-pressed="${timeframe === value}">${label}</a>`).join('')}</div></div>
      ${renderVmMonitorCharts(metrics)}`,
    access: `<div class="z-section-stack">
      <section class="z-section-block">
        <div class="z-section-head"><h2>访问信息</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('节点 / VMID', `<span class="z-value-text">${e(detail.nodeName)} (#${e(vmid)})</span>`)}
          ${zSettingRow('远程控制', remoteControlMenu)}
          ${zSettingRow('默认系统用户', `<code>${e(cfg.ciuser || detail.cloudUser || 'root')}</code>`)}
          ${zSettingRow('密码管理', btn('重置系统密码', 'primary', 'data-vm-op-password', 'key'))}
        </div>
      </section>
      ${infra ? `<section class="z-section-block">
        <div class="z-section-head"><h2>基础设施管理</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('基础设施角色', e(infraRoleLabel(infra.role)))}
          ${zSettingRow('销毁保护', statusBadge(infra.protected === false ? 'pending' : 'active', infra.protected === false ? '未启用' : '已启用'))}
          ${displayName !== vmName ? zSettingRow('PVE 虚拟机名称', `<span data-i18n-skip>${e(vmName)}</span>`) : ''}
          ${infra.boundNodeId ? zSettingRow('关联计算节点', `<code>${e(infra.boundNodeId)}</code>`) : ''}
          ${infra.managementIp ? zSettingRow('管理地址', infra.managementIp.split(/\s+/).filter(Boolean).map(ip => `<code>${e(ip)}</code>`).join('')) : ''}
          ${managementUrl ? zSettingRow('管理入口', `<a class="btn secondary" href="${e(managementUrl)}" target="_blank" rel="noopener noreferrer">${infra.role === 'ikuai' ? '打开爱快管理界面' : '打开管理界面'} ${icon('external')}</a>`) : ''}
          ${infra.notes ? zSettingRow('备注', `<span data-i18n-skip>${e(infra.notes)}</span>`) : ''}
        </div>
      </section>` : ''}
      <section class="z-section-block">
        <div class="z-section-head"><h2>系统修复</h2></div>
        <div class="z-setting-panel">
          ${zSettingRow('救援模式', `<div class="action-row" style="margin-top:0">${btn(detail.rescueMode ? '退出救援模式' : '进入救援模式', 'primary', 'data-vm-op-rescue', 'next')}</div>`)}
          ${detail.capabilities?.reinstall ? zSettingRow('重装系统', btn('重装系统', 'primary', 'data-vm-op-reinstall', 'hammer'), '重装会清除系统盘上的数据，附加数据盘会在 PVE 中保留并重新挂载。') : ''}
        </div>
      </section>
    </div>`,
    disks: `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>硬盘</h2></div><div class="z-setting-panel">
      ${zSettingRow('磁盘设备', `<div class="table-wrap"><table><thead><tr><th scope="col">设备</th><th scope="col">用途</th><th scope="col">容量</th></tr></thead><tbody>
        ${diskRows.map(({ slot, sizeGB, system }) => `<tr><td><strong>${e(slot)}</strong></td><td>${system ? '系统盘' : '数据盘'}</td><td>${diskCapacity(sizeGB)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty-cell muted">暂无磁盘记录</td></tr>'}
      </tbody></table></div>`)}
      ${canResize ? zSettingRow('系统盘', btn('扩容系统盘', 'primary', 'data-vm-op-resize', 'plus')) : ''}
    </div>
    ${diskRows.length ? `<details class="z-vm-config"><summary>查看 PVE 磁盘配置</summary><div class="z-setting-panel">${diskRows.map(({ slot }) => zSettingRow(slot, `<code>${e(cfg[slot])}</code>`)).join('')}</div></details>` : ''}
    </section></div>`,
    network: `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>网络与安全</h2></div><div class="z-setting-panel">
      ${nicRows ? zSettingRow('网卡', `<div class="table-wrap"><table><thead><tr><th scope="col">网卡 / 网桥</th><th scope="col">用途</th><th scope="col">IPv4 地址</th><th scope="col">IPv6 地址</th><th scope="col">网关</th></tr></thead><tbody>${nicRows}</tbody></table></div>`)
        : zSettingRow('网卡', `<span class="muted">${detail.config ? '未配置网卡' : '无法读取 PVE 配置'}</span>`)}
      ${dns.length ? zSettingRow('DNS', dns.map(ip => `<span class="z-value-text">${e(ip)}</span>`).join('')) : ''}
    </div>
    ${rawNetworkRows.length ? `<details class="z-vm-config"><summary>查看 Cloud-Init 与 PVE 原始配置</summary><div class="z-setting-panel">${rawNetworkRows.join('')}</div></details>` : ''}
    </section></div>`,
    backups: `<div class="z-section-stack">${snapshotSection()}</div>`,
  };

  const body = heroHeader + navTabs + `<div class="z-tab-content">${pane[active]}</div>`;

  return view(`#${vmid} · ${displayName}`, body, async () => {
    if (active === 'monitor') mountVmMonitorCharts(metrics);
    paginateDeviceTables();
    document.querySelectorAll('[data-vm-op-vnc]').forEach(button => button.addEventListener('click', () => openVncConsole({ node: nodeId, vmid })));
    document.querySelectorAll('[data-vm-op-serial]').forEach(button => button.addEventListener('click', () => openSerialTerminal({ node: nodeId, vmid })));
    document.querySelectorAll('[data-vm-op-power]').forEach(button => button.addEventListener('click', () => {
      const act = button.dataset.vmOpPower;
      const execPower = () => runAction(button, async () => {
        await api(`${vmBase}/power`, 'POST', { action: act });
        flash('电源操作已完成'); await rerender();
      });
      if (act === 'start') void execPower();
      else localAction(act === 'stop' ? '确认关机' : '确认重启', act === 'stop' ? `确认对虚拟机 #${vmid} 执行强制关机吗？未保存的数据可能会丢失。` : `确认立即重启虚拟机 #${vmid} 吗？`, () => submitBackgroundTask(() => api(`${vmBase}/power`, 'POST', { action: act }), {
        pending: act === 'stop' ? '关机任务已提交，正在后台执行' : '重启任务已提交，正在后台执行',
        success: '电源操作已完成',
        failure: '电源操作失败，请检查虚拟机状态',
      }));
    }));
    document.querySelectorAll('[data-vm-op-password]').forEach(btnEl => btnEl.addEventListener('click', () => modal('重置系统密码', alertBox('请先启动虚拟机并确认来宾代理可用。') + field('用户名', input('username', { value: cfg.ciuser || detail.cloudUser || 'root', required: true })) + field('新密码（至少 10 位）', input('password', { type: 'password', required: true, minlength: 10, maxlength: 128 })), '确认重置', async values => {
      submitBackgroundTask(() => api(`${vmBase}/password`, 'POST', { username: values.username, password: values.password }), {
        pending: '密码重置任务已提交，正在后台执行',
        success: result => passwordChangeMessage(result.method),
        failure: '密码重置失败，请检查虚拟机状态',
      });
    }, { draft: false })));
    const minDiskGB = Math.floor(currentDiskGB ?? 0) + 1;
    document.querySelectorAll('[data-vm-op-resize]').forEach(btnEl => btnEl.addEventListener('click', () => modal('扩容系统盘', alertBox('系统盘扩容后容量不可缩减，请确认目标容量无误。', 'warning') + field('目标容量（GB）', input('sizeGB', { type: 'number', min: minDiskGB, max: 4096, value: currentDiskGB == null ? '' : Math.min(minDiskGB + 9, 4096), required: true })), '确认扩容', async values => {
      submitBackgroundTask(() => api(`${vmBase}/resize-disk`, 'POST', { sizeGB: Number(values.sizeGB) }), {
        pending: '系统盘扩容任务已提交，正在后台执行',
        success: '系统盘扩容已完成',
        failure: '系统盘扩容失败，请检查虚拟机状态',
      });
    }, { draft: false })));
    document.querySelectorAll('[data-vm-op-rescue]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const mode = detail.rescueMode ? 'exit' : 'enter';
      const title = mode === 'exit' ? '退出救援模式' : '进入救援模式';
      const notice = detail.rescueRecoveryPending ? '上次切换未完成，将尝试恢复原引导并启动。' : '此操作将改变引导顺序并自动重启虚拟机。';
      modal(title, alertBox(notice, 'warning') + (mode === 'enter' ? field('救援镜像', select('osType', [['auto','自动识别'],['linux','Linux'],['windows','Windows PE']], 'auto')) : ''), '确认并重启', async values => {
        submitBackgroundTask(() => api(`${vmBase}/rescue`, 'POST', { mode, ...(values.osType && { osType: values.osType }) }), {
          pending: mode === 'enter' ? '进入救援模式任务已提交，正在后台挂载镜像并重启' : '退出救援模式任务已提交，正在后台执行',
          success: mode === 'enter' ? '已挂载救援镜像并重启' : '已恢复原引导并重启',
          failure: mode === 'enter' ? '进入救援模式失败，请检查虚拟机状态' : '退出救援模式失败，请检查虚拟机状态',
        });
      }, { draft: false });
    }));
    document.querySelectorAll('[data-vm-op-reinstall]').forEach(btnEl => btnEl.addEventListener('click', () => {
      const choices = detail.imageChoices || [];
      modal('重装系统（高危操作）', alertBox('高危警告：重装系统将彻底清空系统盘所有数据，附加数据盘会保留并重新挂载，无法撤销！', 'warning') + (choices.length ? field('目标模板系统', osSelectHtml('image', choices, choices[0])) : '') + field('请输入 REINSTALL 以确认', input('confirmText', { required: true, placeholder: '输入 REINSTALL 确认重装' })), '确认重装', async values => {
        if (String(values.confirmText || '').trim().toUpperCase() !== 'REINSTALL') throw new Error('请输入 REINSTALL 确认重装系统');
        const request = api(`${vmBase}/reinstall`, 'POST', { image: values.image || '' });
        dialog.close();
        flash('重装任务已提交，正在后台执行');
        void request.then(async () => {
          flash('系统重装已完成');
          try { await rerender(); }
          catch { flash('重装已完成，但页面刷新失败，请手动刷新', true); }
        }, error => flash(error.message || '系统重装失败，请检查节点任务与实例状态', true));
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
          submitBackgroundTask(() => api(`${vmBase}/snapshots/${encodeURIComponent(rollback)}/rollback`, 'POST', {}), {
            pending: '快照回滚任务已提交，正在后台执行',
            success: '快照回滚已完成',
            failure: '快照回滚失败，请检查虚拟机状态',
            refresh: refreshSnapshots,
          });
        });
        if (remove) localAction('删除快照', `确认删除快照 ${remove}？删除后无法恢复。`, async () => {
          submitBackgroundTask(() => api(`${vmBase}/snapshots/${encodeURIComponent(remove)}`, 'DELETE'), {
            pending: '快照删除任务已提交，正在后台执行',
            success: '快照已删除',
            failure: '快照删除失败，请检查虚拟机状态',
            refresh: refreshSnapshots,
          });
        });
      });
    }
  });
}
export async function groupsPage() {
  const [groups, instances] = await Promise.all([api('/security/groups'), api('/instances')]);
  const counts = new Map();
  for (const instance of instances) if (instance.securityGroupId) counts.set(instance.securityGroupId, (counts.get(instance.securityGroupId) || 0) + 1);
  return list({ title: '安全组', actionInHead: true, compactColumns: ['id','title','detail','time','detail','detail'], action: btn('创建安全组', 'primary', 'data-new-group', 'plus'), placeholder: '输入关键字', columns: ['ID','名称','描述','创建时间','实例数量','规则数量'], rows: groups.map(row => record(row, [row.id, link(`/security/groups/group?id=${row.id}`,row.name), e(row.description || '—'), date(row.createdAt), counts.get(row.id) || 0, row.rules.length])), emptyMarkup: empty('暂无安全组', '', '', 'shield') });
}
export async function groupDetail(id) {
  const group = await api(`/security/groups/${id}`);
  const actions = `<div class="action-row" style="margin-top:0">${btn('新增规则','primary','data-rule','plus')}${btn('删除安全组','secondary danger','data-delete-group')}</div>`;
  return view('安全组详情', pageHead(group.name) + `<div class="z-section-stack"><section class="z-section-block"><div class="z-section-head"><h2>安全组规则</h2><p class="muted">${e(group.description || '安全组规则同步到已绑定的 PVE 实例防火墙。')}</p></div><div class="z-box"><div class="z-box-head"><span>规则列表（${group.rules.length}）</span>${actions}</div><div class="z-box-body" id="group-rules"></div></div></section></div>`, () => {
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
        await rerender();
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
    document.querySelector('[data-delete-group]').addEventListener('click', () => localAction('删除安全组', '该安全组及其本地规则将被删除。', () => submitBackgroundTask(() => api(`/security/groups/${id}`, 'DELETE'), {
      success: '安全组已删除', failure: '安全组删除失败，请检查关联实例状态', refresh: () => goTo('/security/groups'),
    })));
  });
}
export async function keysPage() {
  const keyRow = row => record(row, [row.id, e(row.name), e(row.fingerprint), btn('删除', 'text-btn danger', `data-delete-key="${row.id}"`)]);
  let rows = (await api('/security/ssh-keys')).map(keyRow);
  return list({ title: 'SSH 密钥', tableClass: 'key-list', actionInHead: true, compactColumns: ['id','title','detail','actions'], action: btn('创建密钥', 'primary', 'data-new-key', 'plus'), placeholder: '输入关键字', columns: ['ID','名称','指纹',''], rows,
    emptyMarkup: empty('暂无密钥', '', '', 'key'),
    afterMount: (root, replaceRows) => {
      document.querySelector('[data-new-key]').addEventListener('click', () => {
        modal('创建 SSH 密钥', field('名称', input('name', { required: true })) + field('公钥', area('publicKey', '粘贴 OpenSSH 公钥')), '创建', async values => {
          const saved = await api('/security/ssh-keys', 'POST', values);
          dialog.close();
          if (root.isConnected) replaceRows(rows = [keyRow(saved), ...rows]);
          flash('SSH 密钥已创建');
        });
      });
      root.addEventListener('click', event => {
        const button = event.target.closest('[data-delete-key]');
        if (button) localAction('删除密钥', '删除后将无法使用该密钥关联新实例。', () => submitBackgroundTask(async () => {
          const { id } = await api(`/security/ssh-keys/${button.dataset.deleteKey}`, 'DELETE');
          if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
        }, { success: 'SSH 密钥已删除', failure: 'SSH 密钥删除失败，请检查关联实例状态', refresh: null }));
      });
    },
  });
}
