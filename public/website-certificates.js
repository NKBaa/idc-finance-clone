import { api, dialog, flash, localAction, modal, record, submitBackgroundTask } from './app-core.js';
import { alertBox, area, btn, date, e, field, input, link, select } from './ui.js';
import { t } from './i18n.js';

const providers = { dns: [['aliyun','阿里云'],['cloudflare','Cloudflare']], acme: [['letsencrypt',"Let's Encrypt"],['zerossl','ZeroSSL']] };
const titles = { acme: 'ACME 账户', dns: 'DNS 账户' };
const modes = { dns: '申请证书', self: '自签证书', upload: '上传证书', auto: '网关自动签发', off: '关闭 HTTPS', notes: '编辑备注' };
const modeName = (site, domain) => {
  const mode = site.tls?.[domain]?.mode || 'auto';
  if (mode === 'dns') return 'DNS-01';
  if (mode === 'auto') return site.gatewayMode === 'public' ? 'Caddy · ACME' : t('本地证书');
  return t(modes[mode]);
};

export function httpsOff(site, domain) {
  const item = site?.tls?.[domain];
  return item?.mode === 'off' || Boolean(item?.disabled);
}

export function certificateInfo(site, domain) {
  const item = site.tls?.[domain] || {};
  const expiry = Date.parse(site.certificates?.[domain] || item.expires);
  if (item.pending) return { label: '申请中', tone: 'warn', expiry };
  if (httpsOff(site, domain)) return { label: '已关闭', tone: 'muted', expiry };
  if (item.issueError) return { label: '申请失败', tone: 'bad', expiry };
  if (site.status !== 'active') return { label: '待部署', tone: 'muted', expiry };
  if (site.certificateErrors?.[domain]) return { label: '验证失败', tone: 'bad', expiry };
  if (Number.isFinite(expiry) && expiry <= Date.now()) return { label: '已过期', tone: 'bad', expiry };
  if (site.certificates?.[domain] && expiry > Date.now()) return { label: '有效', tone: 'ok', expiry };
  return { label: '待确认', tone: 'warn', expiry };
}

function save(path, body, success) {
  submitBackgroundTask(() => api(path, 'POST', body), { success });
}

function editAccount(path, kind, row) {
  const dns = kind === 'dns';
  const title = (row ? t('编辑') : t('创建')) + ' ' + t(titles[kind]);
  const provider = row?.provider || providers[kind][0][0];
  const options = row ? providers[kind].filter(([id]) => id === provider) : providers[kind];
  modal(title, `<div class="site-account">
    ${field('名称', input('name', { required: true, value: row?.name, maxlength: 64 }))}
    ${field('类型', select('provider', options, provider))}
    ${dns ? field('托管域名', input('zone', { required: true, value: row?.zone, placeholder: 'example.com', maxlength: 253 }))
      : field('邮箱', input('email', { type: 'email', required: true, value: row?.email, maxlength: 254 }))}
    <div data-credentials></div>
    ${dns ? '' : '<label class="site-terms"><input type="checkbox" name="agreed" required>我已阅读并同意<a target="_blank" rel="noopener noreferrer" data-terms>证书服务条款</a></label>'}
  </div>`, '保存', (values, form) => {
    save(path + '/accounts', { action: 'save', id: row?.id, kind, ...values, agreed: Boolean(form.elements.agreed?.checked) }, '账户已保存');
  }, { draft: false });
  const form = dialog.querySelector('form');
  if (row && dns) form.elements.zone.readOnly = true;
  function renderCredentials() {
    const type = form.elements.provider.value;
    const labels = { aliyun: ['Access Key ID','Access Key Secret'], cloudflare: ['Zone ID','API Token'], zerossl: ['EAB Key ID','EAB HMAC Key'] };
    form.querySelector('[data-credentials]').innerHTML = (labels[type] || []).map((label, index) => field(label,
      input(index ? 'secret' : 'access', { required: !row, type: index ? 'password' : 'text', maxlength: 512,
        autocomplete: 'new-password', placeholder: row ? '留空保留原密钥' : '' }))).join('');
    if (!dns) form.querySelector('[data-terms]').href = type === 'zerossl' ? 'https://zerossl.com/terms/' : 'https://letsencrypt.org/repository/';
  }
  form.elements.provider.onchange = renderCredentials;
  renderCredentials();
}

export function accountRows(data, kind) {
  return data.accounts.filter(row => row.kind === kind).map(row => {
    const provider = providers[kind].find(([id]) => id === row.provider)?.[1] || row.provider;
    return record({ ...row, provider }, [e(row.name), e(provider), e(row.zone || row.email), date(row.createdAt),
      btn('编辑','text-btn', 'data-account="edit" data-id="' + row.id + '"') + btn('删除','text-btn danger', 'data-account="delete" data-id="' + row.id + '"')]);
  });
}

export function certificateToolbar(section, url) {
  if (titles[section]) return btn(t('创建') + ' ' + titles[section], 'primary', 'data-account="new"', 'plus') + link(url('certificates'), '返回证书', 'secondary');
  return ['dns','upload'].map(mode => btn(modes[mode], mode === 'dns' ? 'primary' : 'secondary', 'data-cert="' + mode + '"', mode === 'dns' ? 'plus' : '')).join('')
    + link(url('acme'), titles.acme, 'secondary') + link(url('dns'), titles.dns, 'secondary');
}

export function certificateRows(site) {
  return site.domains.map(domain => {
    const item = site.tls?.[domain] || {};
    const info = certificateInfo(site, domain);
    const issuer = item.issuer?.match(/(?:^|\n)(?:O|CN)=([^\n]+)/)?.[1] || item.issuer;
    const target = site.certificateId ? `data-certificate-id="${site.certificateId}"` : `data-site="${site.id}"`;
    const action = (id, label) => btn(label, 'text-btn', `data-cert="${id}" data-domain="${e(domain)}" ${target}`);
    const state = `<span class="site-state is-${info.tone}">${e(t(info.label))}</span>`;
    const actions = site.certificateId ? action('details', '详情')
      : action('details', '详情') + action('logs', '日志') + (site.status === 'removing' ? '' : action('notes', '备注'));
    return record({ id: (site.certificateId ? 'certificate-' + site.certificateId : site.id) + '-' + domain, siteId: site.certificateId ? undefined : site.id, certificateId: site.certificateId, generation: site.generation, domain, issuer, notes: item.notes, mode: modeName(site, domain), status: info.label },
      [e(domain), e(modeName(site, domain)), state, info.expiry ? date(info.expiry).slice(0,10) : '—', e(issuer || '—'),
        `<span class="site-notes" title="${e(item.notes)}">${e(item.notes || '—')}</span>`, actions]);
  });
}

export function standaloneCertificateRows(certificates) {
  return certificates.flatMap(certificate => certificateRows({
    id: 'certificate-' + certificate.id, certificateId: certificate.id, domains: [certificate.domain], status: 'active', gatewayMode: 'public',
    tls: { [certificate.domain]: certificate.tls }, certificates: { [certificate.domain]: certificate.tls.expires },
  }));
}

export function removeCertificates(path, rows) {
  if (!rows.length) return flash(t('请先选择证书'), true);
  const targets = rows.map(({ siteId, certificateId, domain, generation }) => ({ siteId, certificateId, domain, generation }));
  const standaloneOnly = rows.every(row => row.certificateId && !row.siteId);
  const title = standaloneOnly ? '删除未关联证书' : '删除证书并关闭 HTTPS';
  const description = standaloneOnly ? '将从证书列表移除这些尚未关联网站的证书。' : t('将移除已配置的证书并仅保留 HTTP 访问。');
  localAction(title, description + ' ' + targets.map(row => row.domain).join('、'),
    () => save(path + '/certificates', { mode: 'off', targets }, '删除任务已提交'));
}

function configureCertificate(path, data, mode, selected, domain, url) {
  const accounts = kind => data.accounts.filter(row => row.kind === kind);
  const acme = accounts('acme');
  const dns = accounts('dns');
  const item = selected?.tls?.[domain];
  const fields = {
    upload: field('单域名 PEM 证书链', area('cert','-----BEGIN CERTIFICATE-----'))
      + '<input type="file" data-pem="cert" accept=".pem,.crt,.cer" aria-label="选择证书文件">'
      + field('PEM 私钥', area('privateKey','-----BEGIN PRIVATE KEY-----'))
      + '<input type="file" data-pem="privateKey" accept=".pem,.key" aria-label="选择私钥文件">',
    notes: field('备注', input('notes', { maxlength: 200, value: item?.notes })),
    dns: field('ACME 账户', select('acmeId', acme.map(row => [row.id, row.name + ' · ' + row.email]), item?.acmeId))
      + field('DNS 账户', select('dnsId', [])) + '<small>通过 DNS-01 验证，证书到期前 30 天自动续签。</small>'
      + '<div class="site-account-links">' + link(url('acme'), titles.acme) + link(url('dns'), titles.dns) + '</div>',
    auto: alertBox(t('将替换当前配置，由网关自动管理此域名的证书。'), 'warning'),
  };
  modal(modes[mode], `<div class="site-cert-form">
    ${field('域名', input('domain', { required: true, value: domain, placeholder: 'example.com', maxlength: 253 }))}
    <div data-cert-notice></div>${fields[mode]}
  </div>`, '确认', values => {
    const site = !selected?.certificateId && selected?.domains.includes(values.domain) ? selected : null;
    save(path + '/certificates', { ...values, mode, ...(site && { siteId: site.id, generation: site.generation }) },
      mode === 'notes' ? '备注已保存' : mode === 'dns' ? '已提交证书申请' : site ? '已提交网关同步任务' : '证书已保存，可在创建网站后关联');
  }, { draft: false });
  const form = dialog.querySelector('form');
  function update() {
    const name = form.elements.domain.value.trim().toLowerCase();
    const site = data.websites.find(row => row.status !== 'removing' && row.domains.includes(name));
    let message = '';
    if (mode === 'dns') {
      const matches = dns.filter(row => name === row.zone || name.endsWith('.' + row.zone));
      form.elements.dnsId.replaceChildren(...matches.map(row => new Option(row.name + ' · ' + row.zone, row.id, false, item?.dnsId === row.id)));
      if (!matches.length || !acme.length) message = '请先创建 ACME 账户和匹配此域名的 DNS 账户。';
    }
    form.querySelector('[data-cert-notice]').innerHTML = message ? alertBox(e(t(message)), 'warning') : '';
    form.querySelector('[type=submit]').disabled = Boolean(message);
  }
  form.elements.domain.onchange = update;
  for (const anchor of form.querySelectorAll('.site-account-links a')) anchor.onclick = () => dialog.close();
  for (const picker of form.querySelectorAll('[data-pem]')) picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    const control = form.elements[picker.dataset.pem];
    control.value = '';
    try {
      if (file.size > (picker.dataset.pem === 'cert' ? 24576 : 8192)) throw new Error();
      const pem = await file.text();
      if (file === picker.files[0]) control.value = pem;
    } catch { flash(t('请提供有效的单域名 PEM 证书链及匹配的私钥'), true); }
  };
  update();
}

export function certificateAction(target, { path, data, section, url, rootCertificate }) {
  const kind = target.dataset.account;
  if (kind) {
    const row = data.accounts.find(row => row.id === Number(target.dataset.id) && row.kind === section);
    if (kind === 'new' || (kind === 'edit' && row)) return editAccount(path, section, row);
    if (row && kind === 'delete') localAction('删除账户', row.name, () => save(path + '/accounts', { action: 'delete', id: row.id, kind: section }, '账户已删除'));
    return;
  }
  const { cert: action, domain } = target.dataset;
  const certificate = data.standaloneCertificates?.find(row => row.id === Number(target.dataset.certificateId));
  const site = data.websites.find(row => row.id === Number(target.dataset.site)) || (certificate ? {
    id: 'certificate-' + certificate.id, certificateId: certificate.id, domains: [certificate.domain], status: 'active', gatewayMode: 'public',
    tls: { [certificate.domain]: certificate.tls }, certificates: { [certificate.domain]: certificate.tls.expires },
  } : null);
  if (domain && !site?.domains.includes(domain)) return flash(t('网站配置已更新，请刷新后重试'), true);
  const configure = mode => configureCertificate(path, data, mode, site, domain, url);
  if (modes[action]) return configure(action);
  const item = site.tls?.[domain] || {};
  const info = certificateInfo(site, domain);
  const error = item.issueError || site.certificateErrors?.[domain];
  const lines = (item.events || []).map(row => `<p>${date(row.at)} · ${e(row.message)}</p>`).join('');
  const detail = action === 'details';
  const options = certificate ? ['dns','upload','delete-certificate'] : ['dns','upload','auto'];
  if (!certificate && site.gatewayMode === 'isolated' && site.status === 'active') options.push('root');
  if (!certificate && item.mode !== 'off') options.push('off');
  modal(detail ? '证书详情' : '证书日志', `<div class="site-info">
    ${field('域名', e(domain))}
    ${field('状态', e(t(info.label)) + ' · ' + e(modeName(site, domain)))}
    ${error ? alertBox(e(error),'error') : ''}
    ${detail ? field('有效期至', date(info.expiry)) + field('颁发组织', e(item.issuer || '—'))
      + field('SHA-256', e(item.fingerprint || '—')) + field('备注', e(item.notes || '—')) : lines || e(t('暂无记录'))}
    ${detail && site.status !== 'removing' ? '<div class="site-cert-actions">' + options.map(mode => btn(mode === 'root' ? '本地根证书' : mode === 'delete-certificate' ? '删除证书' : modes[mode],
      mode === 'off' ? 'secondary danger' : 'secondary', 'data-mode="' + mode + '"')).join('') + '</div>' : ''}
  </div>`, '关闭', () => dialog.close(), { draft: false });
  for (const button of dialog.querySelectorAll('[data-mode]')) button.onclick = () => {
    const mode = button.dataset.mode;
    if (mode === 'root') return rootCertificate(site, button);
    if (mode === 'delete-certificate') return removeCertificates(path, [{ certificateId: certificate.id, domain }]);
    if (mode === 'off') return removeCertificates(path, [{ siteId: site.id, domain, generation: site.generation }]);
    configure(mode);
  };
}
