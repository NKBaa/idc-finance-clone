function maskRealName(value) {
  const name = String(value || '').trim();
  return name.length <= 1 ? (name ? '*' : '') : `${name[0]}${'*'.repeat(Math.min(3, Math.max(1, name.length - 1)))}`;
}
function maskRealnameId(value) {
  const id = String(value || '').trim();
  return id.length <= 6 ? '*'.repeat(id.length) : `${id.slice(0, 3)}********${id.slice(-4)}`;
}

export function realnameView(user, vault) {
  let data = null;
  if (vault && user.realnameDataEnc) {
    try { data = vault.decryptJson(user.realnameDataEnc); } catch { data = null; }
  }
  return {
    status: user.realnameStatus || 'none', override: user.realnameOverride || null,
    type: data?.type || '', maskedName: maskRealName(data?.name), maskedIdNumber: maskRealnameId(data?.idNumber),
    submittedAt: user.realnameSubmittedAt || null, reviewedAt: user.realnameReviewedAt || null,
    rejectReason: user.realnameRejectReason || '',
  };
}

export function registerIdentityRoutes(addRoute, { fail, invalid, conflict, text, choose, integer, get, now, log }) {
  addRoute('GET', '/account/realname', 'customer', '无 → RealnameStatus', c => ({ ...realnameView(c.user, c.vault), identity: c.identity?.safeInfo?.() || { enabled: false, configured: false } }));
  addRoute('POST', '/account/realname', 'customer', '{ name, idNumber, type } → RealnameStatus', c => c.write(db => {
    if (!c.vault) throw fail(503, 'VAULT_NOT_CONFIGURED', '实名认证加密未配置');
    const type = choose(c.body.type ?? 'id_card', 'type', ['id_card', 'passport', 'business']);
    const name = text(c.body.name, 'name', 2, 80);
    const idNumber = text(c.body.idNumber, 'idNumber', 5, 64).toUpperCase();
    if (type === 'id_card' && !/^\d{17}[\dX]$/.test(idNumber)) invalid('idNumber');
    if (type === 'passport' && !/^[A-Z0-9]{5,32}$/.test(idNumber)) invalid('idNumber');
    if (type === 'business' && !/^[A-Z0-9]{8,32}$/.test(idNumber)) invalid('idNumber');
    const user = get(db, 'users', c.user.id);
    if (user.realnameStatus === 'approved') conflict('实名认证已通过');
    user.realnameStatus = 'pending';
    user.realnameDataEnc = c.vault.encryptJson({ name, idNumber, type, submittedAt: now() });
    user.realnameSubmittedAt = now();
    user.realnameReviewedAt = null;
    user.realnameRejectReason = '';
    user.realnameOverride = null;
    log(db, user, '提交实名认证资料');
    return realnameView(user, c.vault);
  }));
  addRoute('POST', '/account/realname/verify', 'customer', '{ name, idNumber, returnUrl? } → IdentityTask', async c => {
    if (!c.identity?.enabled) throw fail(503, 'IDENTITY_NOT_CONFIGURED', '实名认证渠道未启用');
    if (!c.vault) throw fail(503, 'VAULT_NOT_CONFIGURED', '实名认证加密未配置');
    const result = await c.identity.initialize({ realName: c.body.name, idCard: c.body.idNumber, returnUrl: c.body.returnUrl });
    c.write(db => {
      const user = get(db, 'users', c.user.id);
      user.realnameStatus = 'pending';
      user.realnameCertifyId = result.certifyId;
      user.realnameProvider = result.provider;
      user.realnameDataEnc = c.vault.encryptJson({ name: c.body.name, idNumber: String(c.body.idNumber || '').toUpperCase(), type: 'id_card', submittedAt: now() });
      user.realnameSubmittedAt = now();
      log(db, user, `发起 ${result.provider} 实名认证`);
    });
    return result;
  });
  addRoute('POST', '/account/realname/verify/query', 'customer', '{} → IdentityTask', async c => {
    if (!c.identity?.enabled) throw fail(503, 'IDENTITY_NOT_CONFIGURED', '实名认证渠道未启用');
    const user = get(c.db, 'users', c.user.id);
    if (!user.realnameCertifyId) throw fail(409, 'IDENTITY_TASK_REQUIRED', '没有待查询的实名认证任务');
    const result = await c.identity.query(user.realnameCertifyId);
    return c.write(db => {
      const row = get(db, 'users', c.user.id);
      if (result.status === 'passed') {
        row.realnameStatus = 'approved';
        row.realnameReviewedAt = now();
        row.realnameRejectReason = '';
      } else if (result.status === 'failed') {
        row.realnameStatus = 'rejected';
        row.realnameReviewedAt = now();
        row.realnameRejectReason = result.message || '渠道认证未通过';
      }
      log(db, row, `查询实名认证结果：${result.status}`);
      return result;
    });
  });
  addRoute('GET', '/admin/identity', 'admin', '无 → IdentityProviderStatus', c => c.identity?.safeInfo?.() || { enabled: false, required: false, provider: '', configured: false });
}
