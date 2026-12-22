import { api, createPollingRefresh, flash, list, localAction, modal, record, submitBackgroundTask } from './app-core.js';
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
  const choices = instances.filter(vm => vm.used < vm.limit).map(vm => [vm.id, '#' + vm.id + ' ' + vm.name + ' · ' + vm.ip + ' · ' + vm.used + '/' + vm.limit]);
  const fields = (site ? '' : field('关联服务器', select('instanceId', choices, selectedId)))
    + field('测试域名（最多 5 个，每行一个）', area('domains', 'example.test', site?.domains.join('\n')))
    + '<div class="form-grid">' + field('回源协议', select('protocol', [['http','HTTP'],['https','HTTPS']], site?.protocol || 'http'))
    + field('回源端口', input('port', { type: 'number', value: site?.port || 80, min: 1, max: 65535, required: true }))
    + field('分组', input('group', { value: site?.group, maxlength: 40 })) + field('备注', input('notes', { value: site?.notes, maxlength: 200 })) + '</div>'
    + alertBox(t('提交后请配置本地 DNS TXT 记录。通过域名验证、限速检查和内容审核后，网关会自动签发本地证书。'), 'info');
  modal(site ? '编辑网站' : '创建网站', fields, '保存', values => submit({ ...values,
    action: site ? 'edit' : 'create', ids: site ? [site.id] : [], instanceId: Number(values.instanceId),
    domains: values.domains.trim().split(/[\s,，]+/), port: Number(values.port) }),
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
  modal('AI 内容审核', field('OpenAI 兼容接口', input('baseUrl', { type: 'url', required: true, value: settings.baseUrl }))
    + field('模型', input('model', { required: true, value: settings.model }))
    + field('API Key', input('apiKey', { type: 'password', autocomplete: 'new-password', required: !settings.hasApiKey,
      placeholder: settings.hasApiKey ? '留空保留原密钥' : '' }))
    + categoryFields
    + alertBox(t('审核接口接收域名、首页和最多两个同站子页面的文本或 JSON 样本。首次通过后启用，每 3 至 6 小时复查。'), 'info'), '保存',
  (values, form) => {
    const blockedCategories = [...form.querySelectorAll('[data-review-category]:checked')].map(input => input.dataset.reviewCategory);
    const { baseUrl, model, apiKey } = values;
    submitBackgroundTask(() => api('/admin/websites/review', 'PATCH', { baseUrl, model, apiKey, blockedCategories }), { success: '审核接口已保存' });
  }, { draft: false });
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

export async function websitesPage(admin = false) {
  const path = admin ? '/admin/websites' : '/websites';
  const params = new URLSearchParams(location.search);
  const selected = params.get('instance');
  const sections = [['sites', '网站列表'], ['certificates','SSL 证书'], ['reviews','审核与申诉']];
  if (admin) sections.push(['gateways','代理网关']);
  const section = sections.find(([key]) => key === params.get('tab'))?.[0] || 'sites';
  const sites = section === 'sites';
  let data = await api(path);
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
    gateways: ['网关','节点','VMID','IP','版本','部署时入口检查','上次同步','状态'],
  };
  function rows() {
    if (section === 'gateways') return data.gateways.map(vm => record(vm, [e(vm.name), e(vm.nodeId), e(vm.vmid), e(vm.ip || '—'), e(vm.gatewayVersion),
      vm.ip ? e(t(vm.gatewayIngress === 'node' ? '节点访问通过' : vm.gatewayIngress === 'recovered' ? '接管时服务核验通过' : '仅来宾机自检通过')) : '—',
      vm.gatewayCheckedAt ? date(vm.gatewayCheckedAt) : '—', e(t(vm.gatewayError || (vm.ip ? '隔离模式' : '需重新部署网关')))]));
    return data.websites.flatMap(site => {
      const names = site.domains.map(e).join('<br>');
      const row = { ...site, domain: site.domains.join(' ') };
      if (section === 'certificates') return site.domains.map(domain => {
        const expires = site.status === 'active' ? site.certificates[domain] : '';
        const valid = Date.parse(expires) > Date.now();
        return record({ ...row, domain }, [e(domain), 'Caddy · ' + e(t('本地证书')), expires ? date(expires) : '—',
          valid ? statusBadge('active', t('有效')) : site.status === 'active' ? statusBadge('pending', t('待确认')) : stateBadge(site),
          operation(site, 'dns', 'DNS 验证') + (site.status === 'active' && site.gatewayIp ? operation(site, 'root', '本地根证书') : '')]);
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
    return alertBox(t(data.instances.length ? '隔离模式仅支持 .test 域名和本地证书。' : '需要已部署的隔离网关和已分配 NAT 地址的实例。'), 'info');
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
    onBulk: confirm, emptyMarkup: empty(section === 'gateways' ? '暂无隔离网关' : '暂无记录', '', '', 'network'),
    afterMount(root, replaceRows) {
      const summary = document.querySelector('[data-site-summary]');
      const refresh = createPollingRefresh(root, async () => {
        if (document.hidden) return true;
        const latest = await api(path);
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
        if (action === 'dns') return modal('DNS 验证', (site.gatewayIp ? field('A · ' + site.domains.join(' / '), '<code>' + e(site.gatewayIp) + '</code>') : '') + site.domains.map(name => field('TXT · _idc-verify.' + name,
          '<code style="overflow-wrap:anywhere">' + e(site.token) + '</code>')).join(''), '验证域名', () => submit({ action: 'check', ids: [site.id] }));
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
