import crypto from 'node:crypto';

export class IdentityError extends Error {
  constructor(message, { status = 400, code = 'IDENTITY_FAILED' } = {}) {
    super(message);
    this.name = 'IdentityError';
    this.status = status;
    this.code = code;
  }
}

export const IDENTITY_PROVIDERS = {
  baidu_face: { label: '百度人脸', fields: ['apiKey', 'apiSecret', 'planId'] },
  leaf_face: { label: 'LeafFace', fields: ['appId', 'appSecret', 'apiUrl'] },
  smapi: { label: 'Smapi', fields: ['appKey', 'appSecret', 'productCode', 'apiUrl'] },
  stay33: { label: 'Stay33', fields: ['apiKey', 'apiSecret', 'bizCode', 'apiUrl'] },
};

function httpsUrl(value, fallback, label = '接口地址') {
  try {
    const url = new URL(String(value || fallback));
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid');
    return url.toString().replace(/\/+$/, '');
  } catch {
    throw new IdentityError(`${label}必须是有效的 HTTPS 地址`, { code: 'IDENTITY_CONFIG_INVALID' });
  }
}

function maskName(value) {
  const name = String(value || '').trim();
  if (name.length <= 1) return name ? '*' : '';
  return `${name.slice(0, 1)}${'*'.repeat(Math.min(3, Math.max(1, name.length - 1)))}`;
}

function maskIdCard(value) {
  const id = String(value || '').trim();
  return id.length >= 8 ? `${id.slice(0, 3)}********${id.slice(-4)}` : '*'.repeat(id.length);
}

function validateIdentityInput(realName, idCard) {
  const name = String(realName || '').trim();
  const card = String(idCard || '').trim().toUpperCase();
  if (!/^[\u3400-\u9fff·]{2,30}$/.test(name)) throw new IdentityError('请输入有效的真实姓名', { code: 'IDENTITY_NAME_INVALID' });
  if (!/^\d{17}[\dX]$/.test(card)) throw new IdentityError('请输入有效的 18 位身份证号码', { code: 'IDENTITY_CARD_INVALID' });
  return { name, card };
}

function verificationUrl(value, base = '') {
  try {
    const url = new URL(String(value || ''), base || undefined);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
  } catch {
    return '';
  }
}

function providerConfigured(config) {
  const provider = config.provider;
  if (!Object.hasOwn(IDENTITY_PROVIDERS, provider)) return false;
  if (provider === 'baidu_face') return Boolean(config.apiKey && config.apiSecret && config.planId);
  if (provider === 'leaf_face') return Boolean(config.appId && config.appSecret);
  if (provider === 'smapi') return Boolean(config.appKey && config.appSecret && config.productCode);
  if (provider === 'stay33') return Boolean(config.apiKey && config.apiSecret && config.bizCode);
  return false;
}

export class IdentityService {
  constructor(config = {}, { fetchImpl = globalThis.fetch } = {}) {
    this.fetch = fetchImpl;
    this.baiduToken = null;
    this.baiduTokenExpiresAt = 0;
    this.reconfigure(config);
  }

  reconfigure(config = {}) {
    this.config = config;
    this.baiduToken = null;
    this.baiduTokenExpiresAt = 0;
  }

  get configured() {
    return providerConfigured(this.config);
  }

  get enabled() {
    return this.config.enabled === true && this.configured;
  }

  safeInfo() {
    return {
      enabled: this.enabled,
      required: this.config.required === true,
      provider: this.config.provider || '',
      providerLabel: IDENTITY_PROVIDERS[this.config.provider]?.label || '',
      configured: this.configured,
    };
  }

  async initialize({ realName, idCard, returnUrl }) {
    if (!this.enabled) throw new IdentityError('实名认证服务未启用', { status: 503, code: 'IDENTITY_NOT_CONFIGURED' });
    const identity = validateIdentityInput(realName, idCard);
    const result = await this.#initializeProvider(identity, returnUrl);
    if (!result.certifyId) throw new IdentityError('实名认证服务未返回认证标识', { status: 502, code: 'IDENTITY_RESPONSE_INVALID' });
    return {
      ...result,
      provider: this.config.provider,
      maskedName: maskName(identity.name),
      maskedIdCard: maskIdCard(identity.card),
    };
  }

  async query(certifyId) {
    if (!this.enabled) throw new IdentityError('实名认证服务未启用', { status: 503, code: 'IDENTITY_NOT_CONFIGURED' });
    const id = String(certifyId || '').trim();
    if (!id) throw new IdentityError('没有待查询的实名认证任务', { code: 'IDENTITY_TASK_REQUIRED' });
    if (this.config.provider === 'baidu_face') return this.#queryBaidu(id);
    if (this.config.provider === 'leaf_face') return this.#queryLeaf(id);
    if (this.config.provider === 'smapi') return this.#querySmapi(id);
    if (this.config.provider === 'stay33') return this.#queryStay33(id);
    throw new IdentityError('实名认证服务未配置', { status: 503, code: 'IDENTITY_NOT_CONFIGURED' });
  }

  async #initializeProvider(identity, returnUrl) {
    if (this.config.provider === 'baidu_face') return this.#initializeBaidu(identity, returnUrl);
    if (this.config.provider === 'leaf_face') return this.#initializeLeaf(identity, returnUrl);
    if (this.config.provider === 'smapi') return this.#initializeSmapi(identity, returnUrl);
    if (this.config.provider === 'stay33') return this.#initializeStay33(identity, returnUrl);
    throw new IdentityError('实名认证服务未配置', { status: 503, code: 'IDENTITY_NOT_CONFIGURED' });
  }

  async #request(url, options = {}) {
    let response;
    try {
      response = await this.fetch(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1000, Number(this.config.timeoutMs) || 15000)),
      });
    } catch {
      throw new IdentityError('实名认证服务暂时不可用，请稍后重试', { status: 502, code: 'IDENTITY_UPSTREAM_ERROR' });
    }
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!response.ok || !data || typeof data !== 'object') {
      throw new IdentityError('实名认证服务返回异常，请稍后重试', { status: 502, code: 'IDENTITY_UPSTREAM_RESPONSE' });
    }
    return data;
  }

  async #baiduAccessToken() {
    if (this.baiduToken && this.baiduTokenExpiresAt > Date.now() + 60000) return this.baiduToken;
    const url = new URL('https://aip.baidubce.com/oauth/2.0/token');
    url.searchParams.set('grant_type', 'client_credentials');
    url.searchParams.set('client_id', this.config.apiKey);
    url.searchParams.set('client_secret', this.config.apiSecret);
    const data = await this.#request(url, { method: 'POST' });
    if (!data.access_token) throw new IdentityError('百度实名认证凭据无效', { status: 502, code: 'IDENTITY_CREDENTIALS_INVALID' });
    this.baiduToken = data.access_token;
    this.baiduTokenExpiresAt = Date.now() + Math.max(60, Number(data.expires_in) || 2592000) * 1000;
    return this.baiduToken;
  }

  async #baiduPost(endpoint, payload) {
    const token = await this.#baiduAccessToken();
    const url = new URL(endpoint);
    url.searchParams.set('access_token', token);
    return this.#request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  }

  async #initializeBaidu(identity, returnUrl) {
    const callback = String(returnUrl || '').trim();
    const redirectConfig = callback ? { success_url: callback, failed_url: callback } : undefined;
    const tokenData = await this.#baiduPost('https://aip.baidubce.com/rpc/2.0/brain/solution/faceprint/verifyToken/generate', {
      plan_id: Number(this.config.planId), ...(redirectConfig && { redirect_config: redirectConfig }),
    });
    const verifyToken = tokenData.result?.verify_token || tokenData.result?.token || tokenData.verify_token || tokenData.token || '';
    if (!verifyToken) throw new IdentityError('百度实名认证初始化失败，请检查 H5 方案 ID', { status: 502, code: 'IDENTITY_INIT_FAILED' });
    const submit = await this.#baiduPost('https://aip.baidubce.com/rpc/2.0/brain/solution/faceprint/idcard/submit', {
      verify_token: verifyToken, id_name: identity.name, id_no: identity.card, certificate_type: 0,
    });
    if (submit.error_code && Number(submit.error_code) !== 0) throw new IdentityError('实名资料提交失败，请核对后重试', { code: 'IDENTITY_REJECTED' });
    const url = new URL('https://brain.baidu.com/face/print/');
    url.searchParams.set('token', verifyToken);
    if (callback) { url.searchParams.set('successUrl', callback); url.searchParams.set('failedUrl', callback); }
    return { certifyId: verifyToken, verifyUrl: url.toString(), message: '请完成人脸实名认证' };
  }

  async #queryBaidu(certifyId) {
    const data = await this.#baiduPost('https://aip.baidubce.com/rpc/2.0/brain/solution/faceprint/result/detail', { verify_token: certifyId });
    const result = data.result || {};
    const status = String(result.status || result.verify_status || result.auth_status || data.status || '').toLowerCase();
    const passed = Boolean(result.verify_result) || ['success', 'passed', 'pass', '0', 'true'].includes(status);
    if (passed) return { status: 'passed', message: '实名认证已通过' };
    if (['pending', 'processing', 'waiting', '认证中', '处理中'].some((word) => status.includes(word))) return { status: 'pending', message: '实名认证处理中' };
    return { status: 'failed', message: '实名认证未通过，请核对信息后重试' };
  }

  #leafHeaders(method, endpoint, body) {
    const timestamp = new Date().toISOString();
    const nonce = crypto.randomBytes(16).toString('hex');
    const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
    const source = [method, new URL(endpoint).pathname, timestamp, nonce, bodyHash].join('\n');
    const signature = crypto.createHmac('sha256', this.config.appSecret).update(source).digest('hex');
    return { 'X-App-Id': this.config.appId, 'X-Timestamp': timestamp, 'X-Nonce': nonce, 'X-Body-Sha256': bodyHash, 'X-Signature': signature };
  }

  async #leafRequest(method, path, payload = {}) {
    const base = httpsUrl(this.config.apiUrl, 'https://face.ly-y.cn');
    const endpoint = `${base}${path}`;
    const body = method === 'GET' ? '' : JSON.stringify(payload);
    const data = await this.#request(endpoint, {
      method,
      headers: { ...this.#leafHeaders(method, endpoint, body), ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body }),
    });
    return data;
  }

  async #initializeLeaf(identity, returnUrl) {
    const data = await this.#leafRequest('POST', '/api/merchant/verify/tasks', {
      type: 'h5_face', real_name: identity.name, card_no: identity.card,
      out_trade_no: `IDC${Date.now()}${crypto.randomInt(1000, 9999)}`,
      ...(returnUrl && { return_url: returnUrl }),
    });
    const taskNo = data.task_no || data.task?.task_no || '';
    const verifyUrl = data.verify_url || data.task?.verify_url || '';
    if (!taskNo) throw new IdentityError('LeafFace 实名任务创建失败', { status: 502, code: 'IDENTITY_INIT_FAILED' });
    return { certifyId: taskNo, verifyUrl: verificationUrl(verifyUrl, httpsUrl(this.config.apiUrl, 'https://face.ly-y.cn')), message: '请打开实名认证页面继续认证' };
  }

  async #queryLeaf(certifyId) {
    const data = await this.#leafRequest('GET', `/api/merchant/verify/tasks/${encodeURIComponent(certifyId)}`);
    const status = String(data.task?.status || '').toLowerCase();
    if (status === 'completed') return { status: 'passed', message: '实名认证已通过' };
    if (['created', 'processing', 'pending'].includes(status)) return { status: 'pending', message: '等待完成实名认证' };
    return { status: 'failed', message: '实名认证未通过或已过期，请重新发起' };
  }

  async #smapiRequest(method, path, payload = {}) {
    const base = httpsUrl(this.config.apiUrl, 'https://smapi.x1m1.cn');
    const url = new URL(`${base}${path}`);
    const options = {
      method,
      headers: { 'X-App-Key': this.config.appKey, 'X-App-Secret': this.config.appSecret, Accept: 'application/json' },
    };
    if (method === 'GET') Object.entries(payload).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    else { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(payload); }
    return this.#request(url, options);
  }

  async #initializeSmapi(identity, returnUrl) {
    const data = await this.#smapiRequest('POST', '/api/realname/initialize', {
      product_code: this.config.productCode, cert_name: identity.name, cert_no: identity.card, return_url: returnUrl,
    });
    const certifyId = data.data?.id || data.id || '';
    if (!certifyId) throw new IdentityError('Smapi 实名任务创建失败', { status: 502, code: 'IDENTITY_INIT_FAILED' });
    const query = await this.#smapiRequest('GET', `/api/realname/certifications/${encodeURIComponent(certifyId)}/query`);
    const payload = query.data || {};
    return { certifyId, verifyUrl: verificationUrl(payload.certify_page_url || payload.certify_url || payload.url || payload.qrcode_url || ''), message: '请打开实名认证页面继续认证' };
  }

  async #querySmapi(certifyId) {
    const data = await this.#smapiRequest('GET', `/api/realname/certifications/${encodeURIComponent(certifyId)}/query`);
    const payload = data.data || {};
    const status = String(payload.status || '').toLowerCase();
    if (status === 'passed') return { status: 'passed', message: '实名认证已通过' };
    if (['failed', 'updated'].includes(status)) return { status: 'failed', message: '实名认证未通过，请重新发起' };
    return { status: 'pending', message: '等待完成实名认证', verifyUrl: verificationUrl(payload.certify_page_url || payload.certify_url || payload.url || payload.qrcode_url || '') };
  }

  async #stay33Request(action, payload = {}) {
    const endpoint = httpsUrl(this.config.apiUrl, 'https://idc.stay33.cn/realname/certapi.php');
    const url = new URL(endpoint);
    url.searchParams.set('action', action);
    return this.#request(url, {
      method: 'POST',
      headers: { api: this.config.apiKey, key: this.config.apiSecret, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(payload).toString(),
    });
  }

  async #initializeStay33(identity, returnUrl) {
    const data = await this.#stay33Request('initialize', {
      outer_order_no: `IDC${Date.now()}${crypto.randomInt(1000, 9999)}`, biz_code: this.config.bizCode,
      cert_type: 'IDENTITY_CARD', cert_name: identity.name, cert_no: identity.card, return_url: returnUrl,
    });
    if (Number(data.status) !== 200 || !data.certify_id) throw new IdentityError('Stay33 实名任务创建失败', { status: 502, code: 'IDENTITY_INIT_FAILED' });
    const certify = await this.#stay33Request('certify', { certify_id: data.certify_id });
    return { certifyId: String(data.certify_id), verifyUrl: verificationUrl(certify.url, httpsUrl(this.config.apiUrl, 'https://idc.stay33.cn/realname/certapi.php')), message: '请打开实名认证页面继续认证' };
  }

  async #queryStay33(certifyId) {
    const data = await this.#stay33Request('query', { certify_id: certifyId });
    if (Number(data.status) === 200) return { status: 'passed', message: '实名认证已通过' };
    const message = String(data.msg || '实名认证处理中');
    if (/等待|认证中|待认证|处理中|审核中/.test(message)) return { status: 'pending', message };
    return { status: 'failed', message: '实名认证未通过，请核对后重试' };
  }
}


export function createIdentityService(env = process.env) {
  const provider = String(env.IDENTITY_PROVIDER || '').trim();
  const common = {
    enabled: env.IDENTITY_ENABLED === '1',
    required: env.IDENTITY_REQUIRED === '1',
    provider,
  };
  const configs = {
    baidu_face: { apiKey: env.IDENTITY_BAIDU_API_KEY || '', apiSecret: env.IDENTITY_BAIDU_API_SECRET || '', planId: env.IDENTITY_BAIDU_PLAN_ID || '' },
    leaf_face: { appId: env.IDENTITY_LEAF_APP_ID || '', appSecret: env.IDENTITY_LEAF_APP_SECRET || '', apiUrl: env.IDENTITY_LEAF_API_URL || '' },
    smapi: { appKey: env.IDENTITY_SMAPI_APP_KEY || '', appSecret: env.IDENTITY_SMAPI_APP_SECRET || '', productCode: env.IDENTITY_SMAPI_PRODUCT_CODE || '', apiUrl: env.IDENTITY_SMAPI_API_URL || '' },
    stay33: { apiKey: env.IDENTITY_STAY33_API_KEY || '', apiSecret: env.IDENTITY_STAY33_API_SECRET || '', bizCode: env.IDENTITY_STAY33_BIZ_CODE || '', apiUrl: env.IDENTITY_STAY33_API_URL || '' },
  };
  return new IdentityService({ ...common, ...(configs[provider] || {}) });
}
