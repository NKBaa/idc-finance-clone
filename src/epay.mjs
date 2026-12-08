import { createHash, timingSafeEqual } from 'node:crypto';

const channelLabels = { alipay: '支付宝', wxpay: '微信支付', qqpay: 'QQ 钱包', cloudpay: '云闪付' };
export const rechargeLimits = Object.freeze({ minAmount: 100, maxAmount: 1000000, currency: 'CNY' });
export const notifyPath = '/api/v1/payments/epay/notify';

export function parseEpayMoney(value) {
  const match = typeof value === 'string' && /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match || match[0] !== value) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function formatEpayMoney(amount) {
  return `${Math.trunc(amount / 100)}.${String(amount % 100).padStart(2, '0')}`;
}

export function signEpay(params, key) {
  const canonical = Object.keys(params).sort()
    .filter((name) => name !== 'sign' && name !== 'sign_type' && params[name] !== '')
    .map((name) => `${name}=${params[name]}`).join('&');
  return createHash('md5').update(canonical + key, 'utf8').digest('hex');
}

function configUrl(value, name, protocols) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} 配置无效`); }
  if (!protocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`${name} 配置无效`);
  return url;
}

function buildState(env) {
  const disabled = { ...rechargeLimits, enabled: false, channels: [] };
  if (env.EPAY_ENABLED !== '1') return { enabled: false, options: disabled, account: '', endpoint: null, queryEndpoint: null, pid: '', key: '', publicUrl: null };
  const endpoint = configUrl(env.EPAY_URL, 'EPAY_URL', ['https:']);
  const publicUrl = configUrl(env.EPAY_PUBLIC_URL, 'EPAY_PUBLIC_URL', ['https:', 'http:']);
  if (publicUrl.pathname !== '/') throw new Error('EPAY_PUBLIC_URL 必须为站点根地址');
  const pid = env.EPAY_PID?.trim();
  const key = env.EPAY_KEY;
  if (!pid || !/^[A-Za-z0-9_-]{1,64}$/.test(pid) || !key || !key.trim()) throw new Error('EPAY_PID 或 EPAY_KEY 配置无效');
  const types = [...new Set((env.EPAY_TYPES ?? 'alipay').split(',').map((value) => value.trim()))];
  if (types.some((type) => !Object.hasOwn(channelLabels, type))) throw new Error('EPAY_TYPES 配置无效');
  const options = { ...rechargeLimits, enabled: true, channels: types.map((id) => ({ id, label: channelLabels[id] || id })) };
  const account = createHash('sha256').update(JSON.stringify([endpoint.href, pid])).digest('hex');
  const queryEndpoint = env.EPAY_QUERY_URL ? configUrl(env.EPAY_QUERY_URL, 'EPAY_QUERY_URL', ['https:']) : null;
  return { enabled: true, options, account, endpoint, queryEndpoint, pid, key, publicUrl };
}

export function createEpay(env = process.env) {
  let state = buildState(env);
  return {
    get options() { return state.options; },
    get account() { return state.account; },
    get configured() { return state.enabled && Boolean(state.pid && state.key && state.endpoint); },
    get queryConfigured() { return Boolean(state.queryEndpoint); },
    reconfigure(nextEnv = process.env) { state = buildState(nextEnv); return this; },
    checkout(order) {
      if (!state.enabled) throw new Error('EPAY_DISABLED');
      const returnUrl = new URL('/wallet', state.publicUrl);
      returnUrl.searchParams.set('recharge', String(order.id));
      const fields = {
        pid: state.pid, type: order.channel, out_trade_no: order.outTradeNo,
        notify_url: new URL(notifyPath, state.publicUrl).href, return_url: returnUrl.href,
        name: '钱包充值', money: formatEpayMoney(order.payAmount ?? order.amount),
      };
      const url = new URL(state.endpoint);
      url.search = new URLSearchParams({ ...fields, sign: signEpay(fields, state.key), sign_type: 'MD5' });
      return url.href;
    },
    verify(params) {
      if (!state.enabled) return false;
      if (params.pid !== state.pid || params.sign_type?.toUpperCase() !== 'MD5' || !/^[a-f0-9]{32}$/i.test(params.sign ?? '')) return false;
      const expected = Buffer.from(signEpay(params, state.key), 'hex');
      return timingSafeEqual(expected, Buffer.from(params.sign, 'hex'));
    },
    async query(orderNo) {
      if (!state.queryEndpoint) throw new Error('EPAY_QUERY_URL 未配置');
      const url = new URL(state.queryEndpoint);
      url.searchParams.set('act', 'order');
      url.searchParams.set('pid', state.pid);
      url.searchParams.set('key', state.key);
      url.searchParams.set('out_trade_no', String(orderNo));
      const response = await fetch(url, { signal: AbortSignal.timeout(Number(env.EPAY_TIMEOUT_MS) || 10000), redirect: 'error' });
      if (!response.ok) throw new Error(`易支付查单失败（HTTP ${response.status}）`);
      return response.json();
    },
  };
}
