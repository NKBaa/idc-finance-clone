import { api, bindConfigErrors, copyTextSafe, createPollingRefresh, dialog, flash, list, localAction, modal, record, refreshableTable, showConfigError, submitBackgroundTask } from './app-core.js';
import { adminNav } from './admin-nav.js';
import { alertBox, area, btn, date, e, empty, field, icon, input, link, select } from './ui.js';
import { t } from './i18n.js';
import { accountRows, certificateAction, certificateInfo, certificateRows, certificateToolbar, httpsOff, removeCertificates, standaloneCertificateRows } from './website-certificates.js';

const states = {
  pending: '等待同步', dns: '待验证域名', network: '检查回源网络和限速', review: '等待审核', review_failed: '审核失败', active: '运行中',
  stopped: '已停用', offline: '回源不可用', blocked: '已暂停', removing: '清理中', migrating: '等待旧网关清理', error: '同步失败',
};
const actions = { start: '启动', stop: '停用', delete: '删除网站', block: '强制暂停', recheck: '重新审核', check: '验证域名' };
function stateBadge(site) {
  const tone = { active: 'ok', stopped: 'muted', removing: 'muted', blocked: 'bad', error: 'bad', offline: 'bad', review_failed: 'bad' };
  return '<span class="site-state is-' + (tone[site.status] || 'warn') + '">' + e(t(states[site.status] || site.status)) + '</span>';
}
const reviewText = review => e((review.manual ? t('复审通过') : review.score) + ' · ' + review.reason);

function reviewState(site) {
  if (site.blocked) return ['待复审', 'bad'];
  if (site.reviewFailure) return ['审核失败', 'bad'];
  if (site.status === 'review') return ['等待审核', 'warn'];
  if (site.review) return [site.review.manual ? '复审通过' : '审核通过', 'ok'];
  return ['尚未审核', 'muted'];
}

function gatewayBadge(site) {
  if (['review', 'review_failed'].includes(site.status)) return `<span class="site-state is-muted">${e(t('待发布'))}</span>`;
  return stateBadge(site);
}

function reviewDetails(site) {
  const result = site.review ? date(site.review.at) + ' · ' + reviewText(site.review) : e(t(reviewState(site)[0]));
  modal('审核详情', `<div class="site-info">
    ${field('域名', e(site.domains.join(' · ')))}
    ${field('网关状态', gatewayBadge(site))}
    ${field('审核结果', result + failureNotice(site))}
    ${field('申诉', e(site.appeal || t('暂无申诉')))}
    ${(site.history || []).length ? field('审核记录', site.history.map(item => '<div>' + date(item.at) + ' · ' + reviewText(item) + '</div>').join('')) : ''}
  </div>`, '关闭', () => dialog.close(), { draft: false });
}

function failureNotice(site) {
  const failure = site.reviewFailure;
  if (!failure || !['active', 'review_failed', 'review'].includes(site.status)) return '';
  const cause = failure.cause === 'origin' ? '回源采样失败' : '审核接口调用失败';
  const retry = Date.parse(failure.retryAt) > Date.now() ? t('下次重试') + ' ' + date(failure.retryAt) : t('等待重试');
  return '<br><small class="negative">' + e(t(cause)) + ' · ' + retry + '</small>';
}

function editWebsite(site, instances, selectedId, submit, path, agentVersion) {
  const choices = instances.filter(vm => vm.limit === 0 || vm.used < vm.limit).map(vm => [vm.id, '#' + vm.id + ' ' + vm.name + ' · ' + vm.ip + ' · ' + vm.used + '/' + (vm.limit === 0 ? '∞' : vm.limit)]);
  const proxy = site?.proxy || {};
  const headerText = rows => (rows || []).map(row => row.name + ': ' + row.value).join('\n');
  const toggle = (name, label, checked) => `<label class="site-switch switch-check"><span>${e(t(label))}</span>
    <input type="checkbox" role="switch" name="${name}" ${checked ? 'checked' : ''}>
    <span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>`;
  const server = site
    ? `<div class="site-bound-server">${icon('server')}<strong>#${e(site.instanceId)} ${e(site.name)}</strong>${stateBadge(site)}</div>`
    : field('关联服务器', select('instanceId', choices, selectedId, '', { ariaLabel: '关联服务器' }))
      + (!choices.length ? `<div data-no-site-server>${alertBox(t('当前没有可创建网站的服务器，请检查网关状态、实例 NAT 地址和网站数量限制。'), 'info')}</div>` : '');
  const policy = site?.policy || {};
  const names = site?.domains.slice() || [];
  const disabled = new Set(names.filter(name => httpsOff(site, name)));
  const text = (label, name, placeholder, maxlength = 160) => field(label, input(name, { value: policy[name], placeholder, maxlength }));
  const limit = (label, name, max) => field(label, input(name, { type: 'number', value: policy[name], placeholder: '0', min: 0, max }));
  const panels = [
    ['basic', '域名设置', 'globe', `
      ${server}
      <div class="site-domain-entry">${field('绑定域名（最多 5 个）', input('domains', { placeholder: 'example.com, www.example.com' }))}
        ${btn('添加', 'secondary', 'data-add-domain', 'plus')}</div>
      <small data-domain-help></small>
      <input type="hidden" name="boundDomains" value="${e(names.join(','))}">
      <input type="hidden" name="disabledDomains" value="${e([...disabled].join(','))}">
      <div class="site-bindings" data-domains></div>
      <div class="site-pair">
        ${field('回源协议', select('protocol', [['http','HTTP'],['https','HTTPS']], site?.protocol || 'http', '', { ariaLabel: '回源协议' }))}
        ${field('回源端口', input('port', { type: 'number', value: site?.port || 80, min: 1, max: 65535, required: true }))}
      </div>
      <div class="site-origin-preview">${icon('transfer')}<span>回源地址</span><code data-origin-preview></code></div>
      <div class="site-pair">${field('分组', input('group', { value: site?.group, maxlength: 40 }))}
        ${field('备注', input('notes', { value: site?.notes, maxlength: 200 }))}</div>`],
    ['folder', '网站目录', 'file', text('源站路径前缀', 'folder', '/app') + '<small>填写源站 URL 路径。例如 /app 会将 /news 转发至 /app/news。留空使用根目录。</small>'],
    ['index', '默认文档', 'file', text('默认文档', 'index', 'index.html', 96) + '<small>访问首页时请求此文件，留空由源站处理。</small>'],
    ['limits', '流量限制', 'transfer', limit('单次请求体上限（MiB）', 'maxBodyMB', 10240) + limit('每个上游最大并发请求数', 'maxConcurrent', 10000)
      + '<small>填 0 取消限制。带宽上限沿用服务器配置。</small>'],
    ['proxy', '反向代理', 'network', `
      ${field('匹配路径', input('proxyPath', { value: proxy.path, placeholder: '留空代理整个网站，例如 /api' }))}
      ${field('路径匹配方式', select('proxyModifier', [['prefix','前缀匹配'],['exact','精确匹配']], proxy.modifier || 'prefix', '', { ariaLabel: '路径匹配方式' }))}
      ${field('压缩响应', select('proxyCompression', [['off','关闭'],['gzip','Gzip'],['zstd','Zstandard'],['gzip zstd','Gzip + Zstandard']], proxy.compression || 'off', '', { ariaLabel: '压缩响应' }))}
      ${field('上游 Host', input('proxyUpstreamHost', { value: proxy.upstreamHost, placeholder: '保留原始 Host', maxlength: 253 }))}
      ${field('上游 TLS SNI', input('proxyUpstreamSni', { value: proxy.upstreamSni, placeholder: 'HTTPS 回源时可覆盖', maxlength: 253 }))}
      ${toggle('proxyTlsVerify', '验证上游 TLS 证书', proxy.tlsVerify !== false)}
      <small>上游使用 HTTPS 时生效。关闭校验只适合使用自签证书的回源服务。</small>
      ${field('浏览器缓存', select('proxyBrowserCache', [['noModify','跟随源站'],['enable','启用缓存'],['disable','禁止缓存']], proxy.browserCache || 'noModify', '', { ariaLabel: '浏览器缓存' }))}
      ${field('缓存时间', input('proxyBrowserCacheTime', { type: 'number', value: proxy.browserCacheTime || 0, min: 0, max: 3650, placeholder: '0' }))}
      ${field('缓存时间单位', select('proxyBrowserCacheUnit', [['s','秒'],['m','分钟'],['h','小时'],['d','天'],['w','周']], proxy.browserCacheUnit || 'h', '', { ariaLabel: '缓存时间单位' }))}
      <div class="site-switches">
        ${toggle('proxyAccessLog', '记录访问日志', proxy.accessLog)}
        ${toggle('proxyWebsocket', '允许 WebSocket 升级', proxy.websocket !== false)}
      </div>`],
    ['headers', 'HTTP 头', 'file', `
      ${field('请求头（每行 Name: value）', area('proxyRequestHeaders', 'X-Forwarded-Proto: https', headerText(proxy.requestHeaders), false))}
      ${field('响应头（每行 Name: value）', area('proxyResponseHeaders', 'X-Frame-Options: SAMEORIGIN', headerText(proxy.responseHeaders), false))}`],

    ['balance', '负载均衡', 'network', field('额外回源端口', input('ports', { value: policy.ports?.join(', '), placeholder: '8081, 8082' }))
      + '<small>与主端口共用关联服务器，最多添加 4 个端口。保存后将逐一审核。</small>'
      + field('均衡策略', select('balance', [['round_robin','轮询'],['least_conn','最少连接'],['ip_hash','按 IP 分配'],['random','随机']], policy.balance))],
    ['auth', '密码访问', 'shield', text('访问用户名', 'username', '留空关闭密码访问', 48)
      + field('访问密码', input('password', { type: 'password', autocomplete: 'new-password', minlength: 10, maxlength: 72,
        placeholder: policy.hasPassword ? '留空保留原密码' : '至少 10 个字符' }))
      + '<small>开启后自动启用 HTTPS 跳转。所有域名都需要开启 HTTPS。</small>'],
    ['cors', '跨域访问', 'globe', `
      ${toggle('proxyCors', '启用跨域访问', proxy.cors || Boolean(site?.policy?.cors))}
      ${field('允许来源', input('allowOrigins', { value: proxy.allowOrigins || site?.policy?.cors || '*', placeholder: '* 或 https://app.example.com', maxlength: 512 }))}
      ${field('允许方法', input('allowMethods', { value: proxy.allowMethods || 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS', maxlength: 256 }))}
      ${field('允许请求头', input('allowHeaders', { value: proxy.allowHeaders || 'Authorization, Content-Type', maxlength: 512 }))}
      ${toggle('allowCredentials', '允许携带凭据', proxy.allowCredentials)}
      ${toggle('proxyPreflight', '自动响应 OPTIONS 预检', proxy.preflight !== false)}
      <small>来源填写单个完整来源或 *。启用后网关会统一返回 CORS 响应头。</small>`],
    ['https', 'HTTPS', 'shield', `<div class="site-switches">
      ${toggle('proxyForceHttps', 'HTTP 自动跳转 HTTPS', proxy.forceHttps)}
      ${toggle('hsts', '启用 HSTS（180 天）', policy.hsts)}</div>
      <small>HSTS 生效后，浏览器将在有效期内强制使用 HTTPS。请先确认所有证书有效。</small>
      ${site ? link(path + '?tab=certificates&instance=' + site.instanceId, '管理域名证书', 'secondary') : '<small>创建后可在 SSL 证书中管理各域名的 HTTPS。</small>'}`],
    ['realIp', '真实 IP', 'network', toggle('realIp', '向源站发送 X-Real-IP', policy.realIp) + '<small>使用直连网关的客户端地址。</small>'],
    ['rewrite', '伪静态', 'file', text('匹配路径', 'rewriteFrom', '/news') + text('重写到', 'rewriteTo', '/news.html')
      + '<small>精确匹配 URL 路径，先执行重写，再拼接网站目录。</small>'],
  ];
  const tabs = [['basic','基本设置','cog']];
  if (site) tabs.push(['logs','日志','file'], ['config','配置文件','file']);
  const navButtons = items => items.map(([id, label, glyph]) => btn(label, '', `data-site-panel="${id}" aria-pressed="${id === 'basic'}"`, glyph)).join('');
  const fields = `<div class="site-editor">
    <div class="site-editor-nav" role="group" aria-label="网站配置">${navButtons(tabs)}</div>
    <div class="site-editor-body">
      <div class="site-editor-menu">${navButtons(panels)}</div>
      <div class="site-editor-picker">${select('panel', panels.map(([id, label]) => [id, t(label)]), 'basic', '', { ariaLabel: '网站配置' })}</div>
      <div class="site-editor-main">
        <div data-upgrade-note hidden>${alertBox(e(t('高级设置需要升级网站网关至') + ' ' + agentVersion), 'info')}</div>
        ${panels.map(([id, label, , content]) => `<section data-wizard-pane="${id}" ${id === 'basic' ? '' : 'hidden'}><strong>${e(t(label))}</strong>${content}</section>`).join('')}
        <section data-wizard-pane="logs" hidden>
          <div class="site-log-head"><strong>最近 100 条访问日志</strong>${btn('刷新', 'secondary', 'data-log-refresh', 'refresh')}</div>
          <div data-log-table></div>
        </section>
        <section data-wizard-pane="config" hidden>
          <div class="site-log-head"><strong>已保存的配置（只读）</strong>${btn('复制', 'secondary', 'data-copy-config', 'copy')}</div>
          <pre data-site-config></pre>
        </section>
      </div>
    </div>
  </div>`;
  modal(site ? t('网站配置') + ' · ' + names[0] : '创建网站', fields, site ? '保存' : '创建网站', (values, form) => {
    if (!addDomains()) return false;
    for (const control of [form.elements.proxyRequestHeaders, form.elements.proxyResponseHeaders]) {
      if (control.value.split(/\r?\n/).some(line => line.trim() && !/^\s*[^:\s]+:\s*\S/.test(line))) {
        showConfigError(control, t('请按 Name: value 格式填写，每行一条'));
        return false;
      }
    }
    const parseHeaders = value => String(value || '').split(/\r?\n/).map(line => {
      const index = line.indexOf(':');
      return index > 0 ? { name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() } : null;
    }).filter(Boolean);
    const ports = (values.ports || '').split(/[\s,，]+/).filter(Boolean).map(Number);
    if (ports.length > 4 || ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535)
      || new Set([Number(values.port), ...ports]).size !== ports.length + 1) {
      showConfigError(form.elements.ports, t('最多添加 4 个不同的回源端口'));
      return false;
    }
    if (values.username && !values.password && values.username !== policy.username) {
      showConfigError(form.elements.password, t('请填写访问密码'));
      return false;
    }
    const hsts = form.elements.hsts.checked;
    if ((hsts || values.username) && names.some(name => disabled.has(name))) {
      showConfigError(form.elements.domains, t('密码访问和 HSTS 需要所有域名开启 HTTPS 并强制跳转'));
      return false;
    }
    submit({ action: site ? 'edit' : 'create', ids: site ? [site.id] : [], instanceId: site?.instanceId ?? Number(values.instanceId),
      generation: site?.generation, domains: names, httpOnlyDomains: names.filter(name => disabled.has(name)),
      port: Number(values.port), protocol: values.protocol, group: values.group, notes: values.notes,
      policy: { folder: values.folder, index: values.index, rewriteFrom: values.rewriteFrom, rewriteTo: values.rewriteTo,
        maxBodyMB: values.maxBodyMB, maxConcurrent: values.maxConcurrent, ports, balance: values.balance, username: values.username,
        password: values.password, cors: form.elements.proxyCors.checked ? values.allowOrigins : '', realIp: form.elements.realIp.checked, hsts },
      proxy: { forceHttps: Boolean(values.username || hsts || form.elements.proxyForceHttps.checked), compression: values.proxyCompression,
        path: values.proxyPath, modifier: values.proxyModifier, tlsVerify: form.elements.proxyTlsVerify.checked,
        upstreamHost: values.proxyUpstreamHost, upstreamSni: values.proxyUpstreamSni,
        requestHeaders: parseHeaders(values.proxyRequestHeaders), responseHeaders: parseHeaders(values.proxyResponseHeaders),
        accessLog: form.elements.proxyAccessLog.checked, websocket: form.elements.proxyWebsocket.checked,
        cors: form.elements.proxyCors.checked, allowOrigins: values.allowOrigins, allowMethods: values.allowMethods,
        allowHeaders: values.allowHeaders, allowCredentials: form.elements.allowCredentials.checked,
        preflight: form.elements.proxyPreflight.checked, browserCache: values.proxyBrowserCache,
        browserCacheTime: Number(values.proxyBrowserCacheTime || 0), browserCacheUnit: values.proxyBrowserCacheUnit },
    });
  }, {
    draftKey: site ? 'website-edit:' + site.id + ':' + site.generation : 'website-create:' + (selectedId || 'all'),
    draftExclude: ['proxyRequestHeaders', 'proxyResponseHeaders', 'panel', ...(selectedId !== null ? ['instanceId'] : [])],
  });
  const form = dialog.querySelector('form');
  if (!site && form.elements.instanceId) {
    form.elements.instanceId.required = true;
    form.elements.instanceId.disabled = choices.length === 0;
  }
  const menu = form.querySelector('.site-editor-menu');
  names.splice(0, names.length, ...form.elements.boundDomains.value.split(',').filter(Boolean));
  disabled.clear();
  for (const name of form.elements.disabledDomains.value.split(',').filter(Boolean)) disabled.add(name);
  const logTable = form.querySelector('[data-log-table]');
  const logRefresh = form.querySelector('[data-log-refresh]');
  const config = form.querySelector('[data-site-config]');
  if (site) {
    const { domains, protocol, port, group, notes, instanceId } = site;
    const masked = rows => rows?.map(({ name }) => ({ name, value: '••••••' }));
    config.textContent = JSON.stringify({ instanceId, domains, protocol, port, group, notes, policy,
      proxy: { ...proxy, requestHeaders: masked(proxy.requestHeaders), responseHeaders: masked(proxy.responseHeaders) },
      https: Object.fromEntries(domains.map(name => [name, httpsOff(site, name) ? 'off' : site.tls?.[name]?.mode || 'auto'])) }, null, 2);
  }
  async function loadLogs() {
    if (logRefresh.disabled) return;
    if (!site.proxy?.accessLog) {
      logTable.textContent = t('请在反向代理中开启访问日志并保存。');
      return;
    }
    logRefresh.disabled = true;
    logTable.textContent = t('加载中...');
    try {
      const { entries } = await api(path + '/' + site.id + '/logs');
      refreshableTable(logTable)({ simple: true, pageSize: 10, columns: ['时间','域名','请求','来源 IP','状态码','字节'],
        rows: entries.map(row => record(row, [date(row.at * 1000), e(row.domain), e(row.method + ' ' + row.path), e(row.ip), e(row.status), e(row.bytes)])) });
    } catch (error) { logTable.textContent = error.message; }
    finally { logRefresh.disabled = false; }
  }
  function showPanel(id) {
    const basic = !['logs','config'].includes(id);
    menu.hidden = !basic;
    form.elements.panel.value = basic ? id : 'basic';
    for (const button of form.querySelectorAll('[data-site-panel]')) {
      const selected = button.closest('.site-editor-nav') && basic ? 'basic' : id;
      button.setAttribute('aria-pressed', String(button.dataset.sitePanel === selected));
    }
    for (const pane of form.querySelectorAll('[data-wizard-pane]')) pane.hidden = pane.dataset.wizardPane !== id;
    form.querySelector('.site-editor-main').scrollTop = 0;
    menu.scrollTop = 0;
    if (id === 'logs') void loadLogs();
  }
  form.addEventListener('click', event => {
    if (event.target.closest('a[href]') && !event.ctrlKey && !event.metaKey) dialog.close();
    const button = event.target.closest('[data-site-panel]');
    if (button) showPanel(button.dataset.sitePanel);
  });
  form.querySelector('[data-copy-config]').onclick = () => copyTextSafe(config.textContent);
  form.elements.panel.onchange = () => showPanel(form.elements.panel.value);
  logRefresh.onclick = loadLogs;
  bindConfigErrors(form, control => showPanel(control.closest('[data-wizard-pane]').dataset.wizardPane));
  const domains = form.elements.domains;
  const bindings = form.querySelector('[data-domains]');
  function saveBindings() {
    form.elements.boundDomains.value = names.join(',');
    form.elements.disabledDomains.value = names.filter(name => disabled.has(name)).join(',');
    domains.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function renderDomains() {
    bindings.hidden = !names.length;
    bindings.innerHTML = `<div><span>域名</span><span>端口</span><span>SSL</span><span>操作</span></div>` + names.map((name, i) => {
      const off = disabled.has(name);
      return `<div><span>${e(name)}</span><span>${off ? '80' : '80 / 443'}</span>
        <label class="switch-check"><input type="checkbox" role="switch" data-https="${i}" aria-label="${e(name)} HTTPS" ${off ? '' : 'checked'}>
          <span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
        ${btn('移除', 'text-btn danger', 'data-unbind="' + i + '"')}</div>`;
    }).join('');
    updateOrigin();
  }
  bindings.onchange = event => {
    const control = event.target;
    const name = names[Number(control.dataset.https)];
    if (control.checked) disabled.delete(name);
    else disabled.add(name);
    saveBindings();
    control.closest('label').previousElementSibling.textContent = control.checked ? '80 / 443' : '80';
  };
  function addDomains() {
    const extra = domains.value.toLowerCase().split(/[\s,，]+/).filter(Boolean);
    const all = [...names, ...extra];
    if (!all.length || all.length > 5 || new Set(all).size !== all.length || extra.some(name => !name.includes('.') || /[/:?#]/.test(name))) {
      showConfigError(domains, t('请填写 1 至 5 个不重复的域名'));
      return false;
    }
    names.push(...extra);
    domains.value = '';
    if (extra.length) saveBindings();
    renderDomains();
    return true;
  }
  form.querySelector('[data-add-domain]').onclick = addDomains;
  domains.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); addDomains(); }
  };
  bindings.onclick = event => {
    const target = event.target.closest('[data-unbind]');
    if (!target) return;
    names.splice(Number(target.dataset.unbind), 1);
    saveBindings();
    renderDomains();
  };
  function updateOrigin() {
    const { instanceId, protocol, port } = form.elements;
    const id = site?.instanceId ?? Number(instanceId.value);
    const vm = instances.find(row => row.id === id);
    const ip = site?.originIp || vm?.ip;
    form.querySelector('[data-origin-preview]').textContent = ip && port.value ? `${protocol.value}://${ip}:${port.value}` : '—';
    form.querySelector('[data-domain-help]').textContent = t((site?.gatewayMode || vm?.gatewayMode) === 'isolated'
      ? '测试网关仅支持 .test 域名和本地证书。' : '域名变更后需要重新配置 TXT 验证记录。');
    const hasGateway = Boolean(site || vm);
    const advanced = site?.advanced ?? vm?.advanced;
    form.querySelector('[data-upgrade-note]').hidden = !hasGateway || Boolean(advanced);
    for (const [i, button] of [...menu.children].entries()) {
      button.disabled = hasGateway && !advanced && !['basic','proxy','headers','https'].includes(button.dataset.sitePanel);
      form.elements.panel.options[i].disabled = button.disabled;
    }
    form.elements.hsts.disabled = hasGateway && !advanced;
    for (const control of bindings.querySelectorAll('[data-https]')) control.disabled = hasGateway && !advanced;
  }
  form.addEventListener('input', updateOrigin);
  renderDomains();
}

function createWebsiteFlow(instances, selectedId, submit) {
  const choices = instances.filter(vm => vm.limit === 0 || vm.used < vm.limit)
    .map(vm => [vm.id, '#' + vm.id + ' ' + vm.name + ' · ' + vm.ip + ' · ' + vm.used + '/' + (vm.limit === 0 ? '∞' : vm.limit)]);
  const steps = [
    ['server', '服务器与域名'],
    ['origin', '回源服务'],
    ['publish', '发布设置'],
  ];
  const stepMarkup = steps.map(([id, label], index) => `<div class="site-deploy-step${index === 0 ? ' is-current' : ''}" data-deploy-step="${id}"><span>${index + 1}</span><strong>${e(t(label))}</strong></div>`).join('');
  const fields = `<div class="site-deploy-flow">
    <div class="site-deploy-progress" aria-label="网站部署步骤">${stepMarkup}</div>
    <section data-deploy-panel="server">
      <h3>${e(t('选择服务器和域名'))}</h3>
      ${field('关联服务器', select('instanceId', choices, selectedId, '', { ariaLabel: '关联服务器' }))}
      ${field('网站域名', input('domains', { placeholder: 'example.com, www.example.com', autocomplete: 'url' }))}
      <small>${e(t('可绑定最多 5 个域名。域名需要解析到网关公网入口，稍后可完成 DNS 验证。'))}</small>
      ${!choices.length ? alertBox(t('当前没有可创建网站的服务器，请检查网关状态、实例 NAT 地址和网站数量限制。'), 'info') : ''}
    </section>
    <section data-deploy-panel="origin" hidden>
      <h3>${e(t('配置回源服务'))}</h3>
      <p class="muted">${e(t('请求将通过网关转发到所选服务器的 NAT 地址。'))}</p>
      <div class="site-pair">
        ${field('回源协议', select('protocol', [['http','HTTP'],['https','HTTPS']], 'http', '', { ariaLabel: '回源协议' }))}
        ${field('回源端口', input('port', { type: 'number', value: 80, min: 1, max: 65535, inputmode: 'numeric' }))}
      </div>
      <div class="site-origin-preview">${icon('transfer')}<span>${e(t('回源地址'))}</span><code data-deploy-origin>—</code></div>
      ${field('分组', input('group', { maxlength: 40, placeholder: '例如：官网' }))}
      ${field('备注', input('notes', { maxlength: 200 }))}
      ${btn('上一步', 'text-btn', 'data-deploy-back')}
    </section>
    <section data-deploy-panel="publish" hidden>
      <h3>${e(t('发布设置'))}</h3>
      <div class="site-deploy-summary" data-deploy-summary></div>
      <div class="site-switches">
        <label class="site-switch switch-check"><span>${e(t('HTTP 自动跳转 HTTPS'))}</span><input type="checkbox" role="switch" name="forceHttps"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
        <label class="site-switch switch-check"><span>${e(t('允许 WebSocket 升级'))}</span><input type="checkbox" role="switch" name="websocket" checked><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
      </div>
      <div class="site-deploy-next">${icon('info')}<p>${e(t('提交后系统会检查回源网络并进行内容审核。域名解析和 TXT 验证可在网站列表中继续完成，通过审核后网关自动发布配置。'))}</p></div>
      ${btn('上一步', 'text-btn', 'data-deploy-back')}
    </section>
  </div>`;
  let activeStep = 0;
  modal('创建网站', fields, '下一步', (values, form, button) => {
    if (activeStep === 0) {
      const vm = instances.find(row => String(row.id) === String(values.instanceId));
      const domains = String(values.domains || '').toLowerCase().split(/[\s,，]+/).filter(Boolean);
      if (!vm) { showConfigError(form.elements.instanceId, t('请选择关联服务器')); return false; }
      if (!domains.length || domains.length > 5 || new Set(domains).size !== domains.length || domains.some(name => !name.includes('.') || /[/:?#]/.test(name))) {
        showConfigError(form.elements.domains, t('请填写 1 至 5 个不重复的域名')); return false;
      }
      activeStep = 1;
    } else if (activeStep === 1) {
      const port = Number(values.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        showConfigError(form.elements.port, t('回源端口须为 1 至 65535 的整数')); return false;
      }
      activeStep = 2;
    } else {
      const domains = String(values.domains || '').toLowerCase().split(/[\s,，]+/).filter(Boolean);
      const forceHttps = form.elements.forceHttps.checked;
      submit({ action: 'create', ids: [], instanceId: Number(values.instanceId), domains, protocol: values.protocol, port: Number(values.port),
        group: values.group, notes: values.notes, policy: { ports: [], balance: 'round_robin', realIp: true },
        proxy: { forceHttps, websocket: form.elements.websocket.checked } });
      return;
    }
    form.querySelectorAll('[data-deploy-panel]').forEach(panel => { panel.hidden = panel.dataset.deployPanel !== steps[activeStep][0]; });
    form.querySelectorAll('[data-deploy-step]').forEach((step, index) => {
      step.classList.toggle('is-current', index === activeStep);
      step.classList.toggle('is-complete', index < activeStep);
    });
    const nextLabel = activeStep === steps.length - 1 ? t('开始部署') : t('下一步');
    setTimeout(() => { if (button.isConnected) button.textContent = nextLabel; }, 0);
    if (activeStep === 2) {
      const instanceId = form.elements.instanceId.value;
      const vm = instances.find(row => String(row.id) === String(instanceId));
      const domains = String(form.elements.domains.value || '').toLowerCase().split(/[\s,，]+/).filter(Boolean);
      form.querySelector('[data-deploy-summary]').innerHTML = `<div><span>${e(t('关联服务器'))}</span><strong>#${e(instanceId)} ${e(vm?.name || '')}</strong></div><div><span>${e(t('网站域名'))}</span><strong>${domains.map(e).join('<br>')}</strong></div><div><span>${e(t('回源地址'))}</span><strong>${e(form.elements.protocol.value)}://${e(vm?.ip || '—')}:${e(form.elements.port.value)}</strong></div>`;
    }
    return false;
  }, { draftKey: 'website-create-flow:' + (selectedId || 'all') });
  const form = dialog.querySelector('form');
  form.elements.instanceId.required = choices.length > 0;
  form.querySelectorAll('[data-deploy-back]').forEach(back => back.addEventListener('click', () => {
    activeStep = Math.max(0, activeStep - 1);
    form.querySelectorAll('[data-deploy-panel]').forEach(panel => { panel.hidden = panel.dataset.deployPanel !== steps[activeStep][0]; });
    form.querySelectorAll('[data-deploy-step]').forEach((step, index) => {
      step.classList.toggle('is-current', index === activeStep);
      step.classList.toggle('is-complete', index < activeStep);
    });
    const next = form.querySelector('[type=submit]');
    if (next) next.textContent = t('下一步');
  }));
  const refreshOrigin = () => {
    const vm = instances.find(row => String(row.id) === String(form.elements.instanceId.value));
    form.querySelector('[data-deploy-origin]').textContent = vm?.ip && form.elements.port.value
      ? `${form.elements.protocol.value}://${vm.ip}:${form.elements.port.value}` : '—';
  };
  form.addEventListener('input', refreshOrigin);
  form.addEventListener('change', refreshOrigin);
  refreshOrigin();
}

function reviewSettings(settings) {
  const categories = [
    ['adult', '色情内容'], ['gambling', '赌博博彩'], ['phishing', '钓鱼诈骗'], ['malware', '恶意软件'],
    ['impersonation', '仿冒欺诈'], ['illegal_trade', '非法交易'], ['spam', '垃圾广告'],
  ];
  const selected = new Set(settings.blockedCategories || categories.map(([id]) => id));
  const categoryFields = '<fieldset class="review-category-field"><legend>' + e(t('禁止的网站类型')) + '</legend>'
    + '<p class="muted">' + e(t('仅勾选的类型会作为网站禁止内容参与审核。')) + '</p>'
    + '<div class="review-category-grid">' + categories.map(([id, label]) => '<label class="review-category">'
      + '<input type="checkbox" name="blockedCategory-' + id + '" value="' + id + '" data-review-category="' + id + '"'
      + (selected.has(id) ? ' checked' : '') + '><span>' + e(t(label)) + '</span></label>').join('') + '</div></fieldset>';
  const providerSelect = '<select name="provider"><option value="openai_compatible"' + (settings.provider !== 'anthropic' ? ' selected' : '') + '>OpenAI 兼容（/v1/chat/completions）</option><option value="anthropic"' + (settings.provider === 'anthropic' ? ' selected' : '') + '>Anthropic Claude（/v1/messages）</option></select>';
  modal('AI 内容审核', field('接口协议', providerSelect)
    + field('接口地址', input('baseUrl', { type: 'url', required: true, value: settings.baseUrl, placeholder: 'https://api.openai.com/v1' }))
    + field('模型', input('model', { required: true, value: settings.model }))
    + field('API Key', input('apiKey', { type: 'password', autocomplete: 'new-password', required: !settings.hasApiKey,
      placeholder: settings.hasApiKey ? '留空保留原密钥' : '' }))
    + categoryFields
    + '<div class="llm-settings-actions review-test-actions"><span class="llm-test-status muted" data-review-test-status role="status" aria-live="polite">填写后可直接测试审核接口</span>'
    + '<button class="btn secondary" type="button" data-review-test>测试连接</button></div>'
    + alertBox(t('审核接口接收域名、首页和最多两个同站子页面的文本或 JSON 样本。首次通过后启用，每 3 至 6 小时复查。'), 'info'), '保存',
  (values, form) => {
    const blockedCategories = [...form.querySelectorAll('[data-review-category]:checked')].map(input => input.dataset.reviewCategory);
    const { provider, baseUrl, model, apiKey } = values;
    submitBackgroundTask(() => api('/admin/websites/review', 'PATCH', { provider, baseUrl, model, apiKey, blockedCategories }), { success: '审核接口已保存' });
  }, { draft: false });
  const reviewDialog = globalThis.document?.querySelector('#dialog');
  const testButton = reviewDialog?.querySelector('[data-review-test]');
  const testStatus = reviewDialog?.querySelector('[data-review-test-status]');
  testButton?.addEventListener('click', async () => {
    const form = reviewDialog.querySelector('form');
    if (!form || !testStatus || testButton.disabled) return;
    testButton.disabled = true;
    testStatus.textContent = '正在连接接口…';
    testStatus.className = 'llm-test-status muted';
    try {
      const payload = {
        provider: form.elements.provider.value, baseUrl: form.elements.baseUrl.value, model: form.elements.model.value,
        ...(form.elements.apiKey.value ? { apiKey: form.elements.apiKey.value } : {}),
      };
      const result = await api('/admin/websites/review/test', 'POST', payload);
      testStatus.textContent = '连接成功 · ' + result.model + ' · ' + result.latencyMs + 'ms';
      testStatus.className = 'llm-test-status positive';
    } catch (error) {
      testStatus.textContent = error.message || '连接失败';
      testStatus.className = 'llm-test-status negative';
    } finally { testButton.disabled = false; }
  });
}

async function rootCertificate(path, site, button, root) {
  button.disabled = true;
  try {
    const { pem, fingerprint } = await api(path + '/' + site.id + '/root-certificate');
    if (!root.isConnected) return;
    modal('本地根证书', field('SHA-256', '<code style="overflow-wrap:anywhere">' + e(fingerprint) + '</code>')
      + alertBox(t('核对指纹后，仅在隔离测试环境的浏览器中导入此根证书并信任网站证书。测试结束后请移除。'), 'warning'),
    '下载根证书', () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([pem], { type: 'application/x-x509-ca-cert' }));
      link.download = site.domains[0] + '-root.crt';
      link.click();
      dialog.close();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, { draft: false });
  } catch (error) { flash(error.message, true, button); }
  finally { button.disabled = false; }
}

function dnsSettings(site, submit) {
  const ingress = site.gatewayMode === 'public' ? site.publicIngress : site.gatewayIp;
  const type = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ingress) ? 'A' : 'CNAME';
  const copyCell = (label, value) => `<div class="site-dns-value" data-label="${e(t(label))}"><code>${e(value)}</code>
    ${btn('', 'bare', 'data-dns-copy aria-label="复制" title="复制"', 'copy')}</div>`;
  const row = (kind, host, value) => `<div class="site-dns-row"><b>${kind}</b>${copyCell('主机记录', host)}${copyCell('记录值', value)}</div>`;
  const rows = site.domains.map(domain => (ingress ? row(type, domain, ingress) : '') + row('TXT', '_idc-verify.' + domain, site.token));
  modal('DNS 验证', `<div class="site-dns">
    <div class="site-dns-row site-dns-head"><span>类型</span><span>主机记录</span><span>记录值</span></div>
    ${rows.join('')}</div>`, '验证域名', () => submit({ action: 'check', ids: [site.id] }));
  dialog.querySelector('.site-dns').addEventListener('click', event => {
    const button = event.target.closest('[data-dns-copy]');
    if (button) void copyTextSafe(button.previousElementSibling.textContent);
  });
}



function certificateSummary(site) {
  const entries = site.domains.map(domain => certificateInfo(site, domain));
  const issue = entries.find(item => item.tone === 'bad') || entries.find(item => item.tone !== 'ok');
  const label = issue ? t(issue.label) : date(Math.min(...entries.map(item => item.expiry))).slice(0, 10);
  return `<span class="site-ssl is-${issue?.tone || 'ok'}">${icon('shield')}${e(label)}</span>`;
}

function siteName(site) {
  const [domain, ...aliases] = site.domains;
  const title = site.removing || site.status === 'removing' ? e(domain) : btn(domain, 'site-domain', `data-site="${site.id}" data-operation="edit"`);
  const scheme = httpsOff(site, domain) ? 'http' : 'https';
  const visit = site.status === 'active' ? `<a href="${scheme}://${e(domain)}/" target="_blank" rel="noopener noreferrer" aria-label="访问网站" title="访问网站">${icon('external')}</a>` : '';
  return `<div class="site-name">${icon('globe')}<div><div>${title}${visit}</div>
    ${aliases.length ? '<small>' + aliases.map(e).join('<br>') + '</small>' : ''}
    ${site.notes ? `<small class="site-inline-notes" data-i18n-skip>${e(site.notes)}</small>` : ''}</div></div>`;
}

export function mountInstanceWebsites(root, path, instanceId) {
  const feedback = root.querySelector('[data-sites-feedback]');
  const table = root.querySelector('[data-sites-table]');
  const render = refreshableTable(table);
  const columns = ['域名', '代理网关', '回源地址', '证书到期日', '状态'];
  const refresh = createPollingRefresh(root, async () => {
    if (document.hidden) return true;
    let data;
    try {
      data = await api(path);
    } catch {
      if (!root.isConnected) return false;
      feedback.hidden = false;
      feedback.innerHTML = alertBox(e(t('网站信息加载失败')), 'error') + btn('重试', 'secondary', 'data-sites-retry', 'refresh');
      return false;
    }
    if (!root.isConnected) return false;
    const rows = data.websites.filter(site => String(site.instanceId) === String(instanceId)).flatMap(site => {
      const origin = site.originIp ? site.protocol + '://' + site.originIp + ':' + site.port : '—';
      return site.domains.map(domain => {
        const expiry = site.status === 'active' && site.certificates?.[domain];
        const cells = [e(domain), e(site.gatewayIp || '—'), e(origin),
          expiry && Number.isFinite(Date.parse(expiry)) ? date(expiry).slice(0, 10) : '—', stateBadge(site)];
        return record({ domain }, cells.map((value, index) =>
          '<span class="site-field-label" aria-hidden="true">' + e(t(columns[index])) + '</span>' + value));
      });
    });
    feedback.hidden = true;
    table.hidden = false;
    render({ simple: true, columns, rows, emptyMarkup: e(t('当前服务器暂无绑定域名')) });
    return rows.length > 0;
  }, 5000);
  feedback.addEventListener('click', event => {
    const retry = event.target.closest('[data-sites-retry]');
    if (!retry) return;
    retry.disabled = true;
    void refresh();
  });
  void refresh();
}

export async function websitesPage(admin = false) {
  const path = admin ? '/admin/websites' : '/websites';
  const params = new URLSearchParams(location.search);
  const selected = params.get('instance');
  const sections = [['sites', '网站列表'], ['reviews','审核与申诉']];
  if (!admin) sections.splice(1, 0, ['certificates', 'SSL 证书']);
  if (admin) sections.push(['gateways','代理网关']);
  const accounts = !admin && ['dns', 'acme'].includes(params.get('tab'));
  const section = accounts ? params.get('tab') : sections.find(([key]) => key === params.get('tab'))?.[0] || 'sites';
  const certificates = section === 'certificates';
  const sites = section === 'sites';
  const listPath = selected === null ? path : path + '?instance=' + encodeURIComponent(selected);
  let data = await api(listPath);
  function creationState() {
    if (selected === null) return { enabled: data.instances.some(vm => vm.limit === 0 || vm.used < vm.limit) };
    const instance = data.instances.find(vm => String(vm.id) === selected);
    if (!instance) return { enabled: false, reason: '当前服务器暂不可用' };
    if (instance.limit > 0 && instance.used >= instance.limit) return { enabled: false, reason: '当前服务器的网站数量已达上限' };
    return { enabled: true };
  }
  const submit = body => submitBackgroundTask(() => api(path, 'POST', body), { success: '已提交网关同步任务' });
  function confirm(action, rows) {
    if (!rows.length) return flash(t('请先选择网站'), true);
    localAction(actions[action], rows.map(row => row.domains.join(' · ')).join('、'), () => submit({ action, ids: rows.map(row => row.id) }));
  }
  function operation(site, action, label, danger = false) {
    return btn(label || actions[action], 'text-btn' + (danger ? ' danger' : ''), 'data-site="' + site.id + '" data-operation="' + action + '"');
  }
  function siteActions(site) {
    if (!admin && site.removing) return '<div class="site-actions">' + operation(site, 'delete', '重试清理', true) + '</div>';
    if (site.status === 'removing') return '—';
    if (admin) {
      const reviewActions = site.blocked
        ? operation(site, 'recheck', '重新审核') + (site.review ? operation(site, 'approve', '复审通过') : '')
        : operation(site, 'block', '暂停网站', true);
      return '<div class="site-actions">' + operation(site, 'history', '审核详情') + reviewActions + '</div>';
    }
    const lifecycle = site.blocked ? operation(site, admin ? 'recheck' : 'appeal', admin ? '重新审核' : '申诉')
      : operation(site, site.enabled ? 'stop' : 'start');
    const items = lifecycle + (admin && !site.blocked ? operation(site, 'block', '', true) : '') + operation(site, 'delete', '', true);
    const menuId = 'site-actions-' + site.id;
    return `<div class="site-actions">
      ${operation(site, 'edit', '配置')}
      ${operation(site, 'dns', 'DNS 验证')}
      <button type="button" class="btn text-btn" popovertarget="${menuId}">更多${icon('next')}</button>
      <div class="site-more" id="${menuId}" popover>${items}</div>
    </div>`;
  }
  const columns = {
    sites: admin ? ['网站名称', '状态', '关联服务器', '反向代理', '分组', '备注', '操作']
      : ['网站名称', '状态', '关联服务器', '反向代理', 'HTTPS 到期日', '分组', '备注', '操作'],
    certificates: ['域名','申请方式','状态','有效期至','颁发组织','备注','操作'],
    dns: ['DNS 账户','类型','托管域名','创建时间','操作'],
    acme: ['ACME 账户','类型','邮箱','创建时间','操作'],
    reviews: ['域名','审核结果','审核时间','网关状态','申诉','操作'],
    gateways: ['网关','节点','VMID','网关 IP','公网入口','版本','部署时入口检查','上次同步','状态'],
  };
  const layout = {
    sites: admin ? ['title','status','detail','time','detail','detail','actions']
      : ['title','status','detail','time','detail','detail','detail','actions'],
    certificates: ['title','detail','status','time','detail','detail','actions'],
    dns: ['title','status','detail','time','actions'],
    acme: ['title','status','detail','time','actions'],
    reviews: ['title','status','time','detail','detail','actions'],
    gateways: ['title','detail','detail','detail','detail','detail','detail','time','status'],
  };
  function rows() {
    if (accounts) return accountRows(data, section);
    if (section === 'gateways') return data.gateways.map(vm => record(vm, [e(vm.name), e(vm.nodeId), e(vm.vmid), e(vm.ip || '—'), e(vm.publicIngress || '未配置'), e(vm.gatewayVersion),
      vm.ip ? e(t(vm.gatewayIngress === 'node' ? '节点访问通过' : vm.gatewayIngress === 'recovered' ? '接管时服务核验通过' : '仅来宾机自检通过')) : '—',
      vm.gatewayCheckedAt ? date(vm.gatewayCheckedAt) : '—', e(t(vm.gatewayError || (vm.ip ? vm.gatewayMode === 'public' ? '生产模式' : '测试隔离模式' : '需重新部署网关')))]));
    const origins = new Map(data.instances.map(vm => [vm.id, vm.ip]));
    return data.websites.flatMap(site => {
      const row = { ...site, domain: site.domains.join(' ') };
      if (section === 'certificates') return certificateRows(site);
      if (section === 'reviews') {
        const [result, tone] = reviewState(site);
        const options = admin ? operation(site, 'recheck') + (site.blocked && site.review ? operation(site, 'approve', '复审通过') : '')
          : site.blocked ? operation(site, 'appeal', '申诉') : '';
        return record({ ...row, result }, [site.domains.map(e).join('<br>'),
          `<span class="site-state is-${tone}">${e(t(result))}</span>`,
          site.review ? date(site.review.at) : '—', gatewayBadge(site),
          site.appeal ? `<span class="site-notes" title="${e(site.appeal)}">${e(site.appeal)}</span>` : e(t('暂无申诉')),
          operation(site, 'history', '审核详情') + (site.status === 'removing' ? '' : options)]);
      }
      const ip = site.originIp || origins.get(site.instanceId);
      const origin = ip ? `${site.protocol}://${ip}:${site.port}` : site.protocol.toUpperCase() + ' · ' + site.port;
      const server = `<div>#${e(site.instanceId)} ${e(site.name)}
        <small class="site-inline-origin">${e(origin)}</small>
        ${admin ? '<small>' + e(t('用户')) + ' #' + e(site.userId) + '</small>' : ''}</div>`;
      const group = site.group ? `<span class="site-group" data-i18n-skip>${e(site.group)}</span>` : '—';
      const notes = site.notes ? `<span class="site-notes" data-i18n-skip title="${e(site.notes)}">${e(site.notes)}</span>` : '—';
      const cells = [siteName(site), stateBadge(site) + failureNotice(site), server, e(origin)];
      if (!admin) cells.push(certificateSummary(site));
      cells.push(group, notes, siteActions(site));
      return record({ ...row, origin }, cells);
    }).concat(section === 'certificates' ? standaloneCertificateRows(data.standaloneCertificates || []) : []);
  }
  let creation = creationState();
  function creationNote() {
    if (!sites) return '';
    if (creation.reason) return alertBox(t(creation.reason), 'warning');
    if (!data.instances.length) return alertBox(t('需要已部署的反向代理网关和已分配 NAT 地址的实例。'), 'info');
    if (data.instances.some(instance => instance.gatewayMode === 'public')) return '';
    return alertBox(t('测试网关仅支持 .test 域名和本地证书。'), 'info');
  }
  const instanceQuery = selected === null ? '' : '&instance=' + encodeURIComponent(selected);
  const url = key => path + '?tab=' + key + instanceQuery;
  const glyphs = { sites: 'globe', certificates: 'shield', reviews: 'file', gateways: 'network', acme: 'shield', dns: 'network' };
  const nav = `<nav class="site-nav" aria-label="网站管理">${sections.map(([key, label]) =>
    `<a href="${e(url(key))}" ${(accounts ? 'certificates' : section) === key ? 'aria-current="page"' : ''}>
      ${icon(glyphs[key])}<span>${e(t(label))}</span>${key === 'sites' ? '<b data-site-total>' + data.websites.length + '</b>' : ''}</a>`).join('')}</nav>`;
  function siteFilters() {
    const groups = new Set();
    const counts = new Map();
    for (const site of data.websites) {
      if (site.group) groups.add(site.group);
      counts.set(site.status, (counts.get(site.status) || 0) + 1);
    }
    return [
      { name: 'group', label: '全部分组', options: [...groups].sort().map(group => [group, group]) },
      { name: 'status', label: '全部状态', options: Object.entries(states).map(([key, label]) => [key, t(label) + ' (' + (counts.get(key) || 0) + ')']) },
    ];
  }
  let filters = sites ? siteFilters() : section === 'reviews' ? [{ name: 'result', label: '全部审核结果',
    options: ['尚未审核','等待审核','审核通过','待复审','复审通过','审核失败'].map(label => [label,t(label)]) }] : [];
  return list({ title: '网站管理', tableClass: 'website-list site-' + (section === 'dns' ? 'dns-accounts' : section), navigation: (admin ? adminNav('websites') : '') + nav,
    afterNavigation: '<div data-site-note>' + creationNote() + '</div>' + (sites && admin && !data.settings.enabled ? alertBox(t('请在审核与申诉中配置 AI 内容审核接口。'), 'warning') : ''),
    columns: columns[section], compactColumns: layout[section], rows: rows(), patchCells: true,
    action: (sites && !admin ? btn('创建网站', 'primary', 'data-site-new' + (creation.enabled ? '' : ' disabled'), 'plus') : '')
      + (certificates || accounts ? certificateToolbar(section, url) : '')
      + (admin && section === 'reviews' ? btn('AI 内容审核', 'primary', 'data-site-settings', 'cog') : '')
      + (section === 'gateways' ? link('/admin/compute-nodes', '计算节点', 'secondary') : '')
      + btn('', 'secondary', 'data-site-refresh title="刷新" aria-label="刷新"', 'refresh'),
    filters, placeholder: sites ? '搜索域名、服务器或备注' : section === 'reviews' ? '搜索域名或申诉内容' : '输入关键字',
    orderBy: { 0: row => row.domain || row.name }, selectable: !admin && (sites || certificates),
    bulkActions: certificates ? [{ value: 'off', label: '删除证书并关闭 HTTPS' }] : admin ? [] : ['start','stop'].map(value => ({ value, label: actions[value] })),
    onBulk: certificates ? (_, rows) => removeCertificates(path, rows) : confirm,
    emptyMarkup: empty(section === 'gateways' ? '暂无反向代理网关' : '暂无记录', '', '', glyphs[section]),
    afterMount(root, replaceRows) {
      const total = document.querySelector('[data-site-total]');
      const clear = root.querySelector('[data-clear]');
      clear.title = t('清除筛选');
      clear.setAttribute('aria-label', clear.title);
      clear.replaceChildren(clear.querySelector('svg'));
      function refreshFilters() {
        const next = siteFilters();
        for (const [index, filter] of next.entries()) {
          if (JSON.stringify(filter.options) === JSON.stringify(filters[index].options)) continue;
          const control = root.querySelector(`select[name="${filter.name}"]`);
          const value = control.value;
          control.replaceChildren(control.options[0], ...filter.options.map(([id, label]) => new Option(label, id, false, id === value)));
        }
        filters = next;
      }
      const refresh = createPollingRefresh(root, async () => {
        if (document.hidden) return true;
        const latest = await api(listPath);
        if (!root.isConnected) return false;
        data = latest;
        if (sites) refreshFilters();
        replaceRows(rows());
        if (total && total.textContent !== String(data.websites.length)) total.textContent = String(data.websites.length);
        creation = creationState();
        const add = root.querySelector('[data-site-new]');
        if (add) add.disabled = !creation.enabled;
        const notice = document.querySelector('[data-site-note]');
        const markup = creationNote();
        if (notice && notice.innerHTML !== markup) notice.innerHTML = markup;
        return true;
      }, 5000, true);
      void refresh().catch(() => {});
      root.addEventListener('click', event => {
        const target = event.target.closest('button');
        if (!target) return;
        if (target.hasAttribute('data-site-new')) {
          if (creation.enabled) createWebsiteFlow(data.instances, selected, submit);
          return;
        }
        if (target.hasAttribute('data-site-refresh')) return void refresh().catch(error => flash(error.message, true));
        if (target.hasAttribute('data-site-settings')) return reviewSettings(data.settings);
        if (target.matches('[data-cert],[data-account]')) return certificateAction(target, { path, data, section, url,
          rootCertificate: (site, button) => rootCertificate(path, site, button, root) });
        target.closest('.site-more')?.hidePopover?.();
        const site = data.websites.find(row => row.id === Number(target.dataset.site));
        if (!site) return;
        const action = target.dataset.operation;
        if (action === 'edit') return editWebsite(site, data.instances, selected, submit, path, data.agentVersion);
        if (action === 'dns') return dnsSettings(site, submit);
        if (action === 'history') return reviewDetails(site);
        if (action === 'approve') return modal('复审通过', '<p>' + e(site.domains.join(' · ')) + '</p>' + field('复审意见', area('reason', '')), '确认',
          values => submit({ action, ids: [site.id], reviewedAt: site.review.at, reason: values.reason }), { draft: false });
        if (action === 'appeal') return modal('申诉', field('整改说明', area('appeal', '', site.appeal)), '提交',
          values => submit({ action, ids: [site.id], appeal: values.appeal }));
        confirm(action, [site]);
      });
    },
  });
}
