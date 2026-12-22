import { api, createPollingRefresh, flash, list, localAction, modal, record, refreshableTable, submitBackgroundTask } from './app-core.js';
import { adminNav } from './admin-nav.js';
import { alertBox, area, btn, date, e, empty, field, input, link, select, statusBadge, tabs } from './ui.js';
import { t } from './i18n.js';

const states = {
  pending: '等待同步', dns: '待验证域名', network: '检查回源网络和限速', review: '等待审核', review_failed: '审核失败', active: '运行中',
  stopped: '已停用', offline: '回源不可用', blocked: '已暂停', removing: '清理中', migrating: '等待旧网关清理', error: '同步失败',
};
const actions = { start: '启动', stop: '停用', delete: '删除网站', block: '强制暂停', recheck: '重新审核', check: '验证域名' };
const stateBadge = site => statusBadge(site.status === 'active' ? 'active' : 'pending', t(states[site.status]));
const reviewText = review => e((review.manual ? t('复审通过') : review.score) + ' · ' + review.reason);

function failureNotice(site) {
  const failure = site.reviewFailure;
  if (!failure || !['active', 'review_failed', 'review'].includes(site.status)) return '';
  const cause = failure.cause === 'origin' ? '回源采样失败' : '审核接口调用失败';
  const retry = Date.parse(failure.retryAt) > Date.now() ? t('下次重试') + ' ' + date(failure.retryAt) : t('等待重试');
  return '<br><small class="negative">' + e(t(cause)) + ' · ' + retry + '</small>';
}

function editWebsite(site, instances, selectedId, submit) {
  const choices = instances.filter(vm => vm.used < vm.limit).map(vm => [vm.id, '#' + vm.id + ' ' + vm.name + ' · ' + vm.ip + ' · '
    + (vm.gatewayMode === 'public' ? '生产网关' : '测试网关') + ' · ' + vm.used + '/' + vm.limit]);
  const proxy = site?.proxy || {};
  const headerText = rows => (rows || []).map(row => row.name + ': ' + row.value).join('\n');
  const fields = (site ? '' : field('关联服务器', select('instanceId', choices, selectedId)))
    + field('域名（最多 5 个，每行一个）', area('domains', 'example.com', site?.domains.join('\n')))
    + '<div class="form-grid">' + field('回源协议', select('protocol', [['http','HTTP'],['https','HTTPS']], site?.protocol || 'http'))
    + field('回源端口', input('port', { type: 'number', value: site?.port || 80, min: 1, max: 65535, required: true }))
    + field('分组', input('group', { value: site?.group, maxlength: 40 })) + field('备注', input('notes', { value: site?.notes, maxlength: 200 })) + '</div>'
    + '<details class="website-proxy-editor"' + (site?.proxy ? ' open' : '') + '><summary>高级代理设置</summary>'
    + '<p class="muted">这些选项会写入网关 Caddy 配置。WebSocket 默认由反向代理支持。</p>'
    + '<div class="form-grid">'
    + field('压缩响应', select('proxyCompression', [['off','关闭'],['gzip','Gzip'],['zstd','Zstandard'],['gzip zstd','Gzip + Zstandard']], proxy.compression || 'off'))
    + field('上游 Host', input('proxyUpstreamHost', { value: proxy.upstreamHost || '', placeholder: '保留原始 Host' }))
    + field('上游 TLS SNI', input('proxyUpstreamSni', { value: proxy.upstreamSni || '', placeholder: 'HTTPS 回源时可覆盖' }))
    + '</div>'
    + '<div class="form-grid">'
    + field('请求头（每行 Name: value）', area('proxyRequestHeaders', 'X-Forwarded-Proto: https', headerText(proxy.requestHeaders)))
    + field('响应头（每行 Name: value）', area('proxyResponseHeaders', 'X-Frame-Options: SAMEORIGIN', headerText(proxy.responseHeaders)))
    + '</div>'
    + '<div class="website-proxy-switches">'
    + '<label class="check"><input type="checkbox" name="proxyForceHttps"' + (proxy.forceHttps ? ' checked' : '') + '><span>HTTP 自动跳转 HTTPS</span></label>'
    + '<label class="check"><input type="checkbox" name="proxyAccessLog"' + (proxy.accessLog ? ' checked' : '') + '><span>记录访问日志</span></label>'
    + '<label class="check"><input type="checkbox" name="proxyWebsocket"' + (proxy.websocket !== false ? ' checked' : '') + '><span>允许 WebSocket 升级</span></label>'
    + '</div></details>'
    + alertBox(t('生产网关填写正式域名并指向公网入口，开放 TCP 80/443 后自动申请 HTTPS 证书。测试网关仅填写 .test 域名。两种模式都需要配置验证 TXT 记录。'), 'info');
  modal(site ? '编辑网站' : '创建网站', fields, '保存', (values, form) => {
    const parseHeaders = value => String(value || '').split(/\r?\n/).map(line => {
      const index = line.indexOf(':');
      return index > 0 ? { name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() } : null;
    }).filter(Boolean);
    submit({ ...values,
      action: site ? 'edit' : 'create', ids: site ? [site.id] : [], instanceId: Number(values.instanceId),
      domains: values.domains.trim().split(/[\s,，]+/), port: Number(values.port),
      proxy: { forceHttps: form.elements.proxyForceHttps.checked, compression: values.proxyCompression,
        upstreamHost: values.proxyUpstreamHost, upstreamSni: values.proxyUpstreamSni,
        requestHeaders: parseHeaders(values.proxyRequestHeaders), responseHeaders: parseHeaders(values.proxyResponseHeaders),
        accessLog: form.elements.proxyAccessLog.checked, websocket: form.elements.proxyWebsocket.checked },
    });
  },
  !site && selectedId !== null ? { draftKey: 'website-create:' + selectedId, draftExclude: ['instanceId'] } : {});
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
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, { draft: false });
  } catch (error) { flash(error.message, true); }
  finally { button.disabled = false; }
}

function siteSummary(websites) {
  const count = state => websites.filter(site => site.status === state).length;
  const metrics = [['total', '网站总数', websites.length], ['active', '运行中', count('active')], ['review', '等待审核', count('review')], ['blocked', '已暂停', count('blocked')]];
  return metrics.map(([state, label, value]) => '<section class="website-stat website-stat-' + state + '">'
    + '<span class="website-stat-label"><i aria-hidden="true"></i>' + e(t(label)) + '</span>'
    + '<strong>' + value + '</strong></section>').join('');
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
  const sections = [['sites', '网站列表'], ['certificates','SSL 证书'], ['reviews','审核与申诉']];
  if (admin) sections.push(['gateways','代理网关']);
  const section = sections.find(([key]) => key === params.get('tab'))?.[0] || 'sites';
  const sites = section === 'sites';
  const listPath = selected === null ? path : path + '?instance=' + encodeURIComponent(selected);
  let data = await api(listPath);
  function creationState() {
    if (selected === null) return { enabled: data.instances.some(vm => vm.used < vm.limit) };
    const instance = data.instances.find(vm => String(vm.id) === selected);
    if (!instance) return { enabled: false, reason: '当前服务器暂不可用' };
    if (instance.used >= instance.limit) return { enabled: false, reason: '当前服务器的网站数量已达上限' };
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
  const columns = {
    sites: ['域名', ...(admin ? ['用户'] : []), '关联服务器', '回源', '状态', '分组', '操作'],
    certificates: ['域名','证书类型','有效期至','状态','操作'],
    reviews: ['域名','审核时间','审核结果','申诉','操作'],
    gateways: ['网关','节点','VMID','网关 IP','公网入口','版本','部署时入口检查','上次同步','状态'],
  };
  function rows() {
    if (section === 'gateways') return data.gateways.map(vm => record(vm, [e(vm.name), e(vm.nodeId), e(vm.vmid), e(vm.ip || '—'), e(vm.publicIngress || '未配置'), e(vm.gatewayVersion),
      vm.ip ? e(t(vm.gatewayIngress === 'node' ? '节点访问通过' : vm.gatewayIngress === 'recovered' ? '接管时服务核验通过' : '仅来宾机自检通过')) : '—',
      vm.gatewayCheckedAt ? date(vm.gatewayCheckedAt) : '—', e(t(vm.gatewayError || (vm.ip ? vm.gatewayMode === 'public' ? '生产模式' : '测试隔离模式' : '需重新部署网关')))]));
    return data.websites.flatMap(site => {
      const names = site.domains.map(e).join('<br>');
      const row = { ...site, domain: site.domains.join(' ') };
      if (section === 'certificates') return site.domains.map(domain => {
        const expires = site.status === 'active' ? site.certificates[domain] : '';
        const valid = Date.parse(expires) > Date.now();
        const certificateError = site.certificateErrors?.[domain];
        return record({ ...row, domain }, [e(domain), 'Caddy · ' + e(t(site.gatewayMode === 'public' ? '公网证书' : '本地证书')), expires ? date(expires) : '—',
          valid ? statusBadge('active', t('有效')) : site.status === 'active' && certificateError ? statusBadge('pending', t('申请失败')) + '<br><small class="negative">' + e(certificateError) + '</small>' : site.status === 'active' ? statusBadge('pending', t('待确认')) : stateBadge(site),
          operation(site, 'dns', 'DNS 验证') + (site.status === 'active' && site.gatewayIp && site.gatewayMode === 'isolated' ? operation(site, 'root', '本地根证书') : '')]);
      });
      if (section === 'reviews') return record(row, [names, site.review ? date(site.review.at) : '—',
        (site.review ? reviewText(site.review) : stateBadge(site)) + failureNotice(site), e(site.appeal || '—'),
        admin ? operation(site, 'history', '审核记录') + operation(site, 'recheck')
          + (site.blocked && site.review ? operation(site, 'approve', '复审通过') : '') : site.blocked ? operation(site, 'appeal', '申诉') : '—']);
      const buttons = operation(site, 'dns', 'DNS 验证') + operation(site, 'edit', '配置')
        + (site.blocked ? operation(site, admin ? 'recheck' : 'appeal', admin ? '重新审核' : '申诉') : operation(site, site.enabled ? 'stop' : 'start'))
        + (admin && !site.blocked ? operation(site, 'block', '', true) : '') + operation(site, 'delete', '', true);
      return record(row, [names, ...(admin ? ['#' + site.userId] : []), '#' + site.instanceId + ' ' + e(site.name),
        e(site.protocol.toUpperCase() + ' · ' + site.port), stateBadge(site) + failureNotice(site), e(site.group || '—'),
        site.status === 'removing' ? '—' : '<div class="action-row">' + buttons + '</div>']);
    });
  }
  let creation = creationState();
  function creationNote() {
    if (!sites) return '';
    if (creation.reason) return alertBox(t(creation.reason), 'warning');
    if (!data.instances.length) return alertBox(t('需要已部署的反向代理网关和已分配 NAT 地址的实例。'), 'info');
    return alertBox(t(data.instances.some(instance => instance.gatewayMode === 'public')
      ? '生产网关支持正式域名并自动申请 HTTPS 证书。请将域名解析到公网入口，开放 TCP 80/443，并配置验证 TXT 记录。'
      : '测试网关仅支持 .test 域名和本地证书。'), 'info');
  }
  const instanceQuery = selected === null ? '' : '&instance=' + encodeURIComponent(selected);
  const nav = tabs(sections.map(([key, label]) => [key, label, path + '?tab=' + key + instanceQuery]), section);
  return list({ title: '网站管理', tableClass: 'website-list', navigation: (admin ? adminNav('websites') : '') + nav,
    afterNavigation: (sites ? '<div class="website-summary" data-site-summary>' + siteSummary(data.websites) + '</div>' : '')
      + '<div data-site-note>' + creationNote() + '</div>' + (sites && admin && !data.settings.enabled ? alertBox(t('请在审核与申诉中配置 AI 内容审核接口。'), 'warning') : ''),
    columns: columns[section], rows: rows(), patchCells: section !== 'certificates',
    action: (sites ? btn('创建网站', 'primary', 'data-site-new' + (creation.enabled ? '' : ' disabled'), 'plus') : '')
      + (admin && section === 'reviews' ? btn('AI 内容审核', 'primary', 'data-site-settings', 'cog') : '')
      + (section === 'gateways' ? link('/admin/compute-nodes', '计算节点', 'secondary') : '')
      + btn('刷新', 'secondary', 'data-site-refresh', 'refresh'),
    filters: sites ? [{ name: 'status', label: '全部状态', options: Object.entries(states) }] : [],
    orderBy: { 0: row => row.domain || row.name }, selectable: sites, bulkActions: ['start','stop'].map(value => ({ value, label: actions[value] })),
    onBulk: confirm, emptyMarkup: empty(section === 'gateways' ? '暂无反向代理网关' : '暂无记录', '', '', 'network'),
    afterMount(root, replaceRows) {
      const summary = document.querySelector('[data-site-summary]');
      const refresh = createPollingRefresh(root, async () => {
        if (document.hidden) return true;
        const latest = await api(listPath);
        if (!root.isConnected) return false;
        data = latest;
        replaceRows(rows());
        if (summary) {
          const next = siteSummary(data.websites);
          if (summary.innerHTML !== next) summary.innerHTML = next;
        }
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
          if (creation.enabled) editWebsite(null, data.instances, selected, submit);
          return;
        }
        if (target.hasAttribute('data-site-refresh')) return void refresh().catch(error => flash(error.message, true));
        if (target.hasAttribute('data-site-settings')) return reviewSettings(data.settings);
        const site = data.websites.find(row => row.id === Number(target.dataset.site));
        if (!site) return;
        const action = target.dataset.operation;
        if (action === 'root') return void rootCertificate(path, site, target, root);
        if (action === 'edit') return editWebsite(site, data.instances, selected, submit);
        if (action === 'dns') {
          const ingress = site.gatewayMode === 'public' ? site.publicIngress : site.gatewayIp;
          const recordType = ingress && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ingress) ? 'A' : 'CNAME';
          return modal('DNS 验证', (ingress ? field(recordType + ' · ' + site.domains.join(' / '), '<code>' + e(ingress) + '</code>') : '') + site.domains.map(name => field('TXT · _idc-verify.' + name,
          '<code style="overflow-wrap:anywhere">' + e(site.token) + '</code>')).join(''), '验证域名', () => submit({ action: 'check', ids: [site.id] }));
        }
        if (action === 'history') return modal('审核记录', site.history.map(item => '<p>' + date(item.at) + ' · ' + reviewText(item) + '</p>').join('') || t('暂无记录'), '关闭', () => {});
        if (action === 'approve') return modal('复审通过', '<p>' + e(site.domains.join(' · ')) + '</p>' + field('复审意见', area('reason', '')), '确认',
          values => submit({ action, ids: [site.id], reviewedAt: site.review.at, reason: values.reason }), { draft: false });
        if (action === 'appeal') return modal('申诉', field('整改说明', area('appeal', '', site.appeal)), '提交',
          values => submit({ action, ids: [site.id], appeal: values.appeal }));
        confirm(action, [site]);
      });
    },
  });
}
