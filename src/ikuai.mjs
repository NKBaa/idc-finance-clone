import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { isIP } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { isPublicIpv4, normalizeDnatProtocol } from './ipam.mjs';
function isIPv4(value) {
  const input = String(value || '').trim();
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(input)) return false;
  return input.split('.').every((part) => {
    if (part.length > 1 && part.startsWith('0')) return false;
    const number = Number(part);
    return Number.isInteger(number) && number >= 0 && number <= 255;
  });
}

function normalizeMac(value) {
  const raw = String(value || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (!raw) return '';
  if (!/^[0-9a-f]{12}$/.test(raw)) throw new IKuaiError('MAC 地址格式不正确', { status: 400, code: 'IKUAI_MAC_INVALID' });
  return raw.match(/.{2}/g).join(':');
}

const V4_API_PREFIX = '/api/v4.0';
const V4_PAGE_SIZE = 500;
const V4_MAX_PAGES = 20;

export class IKuaiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'IKuaiError';
    this.status = options.status || 502;
    this.code = options.code || 'IKUAI_ERROR';
    this.detail = options.detail || '';
  }
}

function md5(value) {
  return crypto.createHash('md5').update(String(value)).digest('hex');
}

function isWordChar(char) {
  return Boolean(char && /[A-Za-z0-9_]/.test(char));
}

// Some iKuai 4.0 firmware emits bare `nil` where valid JSON requires `null`.
export function sanitizeIKuaiJson(raw) {
  const text = String(raw ?? '');
  let output = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString && char === '\\' && index + 1 < text.length) {
      output += char + text[index + 1];
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      output += char;
      continue;
    }
    if (!inString && text.startsWith('nil', index)
      && !isWordChar(text[index - 1])
      && !isWordChar(text[index + 3])) {
      output += 'null';
      index += 2;
      continue;
    }
    output += char;
  }
  return output;
}

function parseJson(raw) {
  return JSON.parse(sanitizeIKuaiJson(raw));
}

function normalizeAddress(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(normalizeAddress).filter(Boolean).join(',');
  if (typeof value === 'object') {
    if (Array.isArray(value.custom) || Array.isArray(value.object)) {
      return [...(Array.isArray(value.custom) ? value.custom : []), ...(Array.isArray(value.object) ? value.object : [])]
        .map(normalizeAddress).filter(Boolean).join(',');
    }
    return value.address || value.name || value.ip || '';
  }
  return '';
}

function normalizeEnabled(value) {
  if (value === undefined || value === null || value === '') return 'yes';
  if (value === false || value === 0 || value === '0' || value === 'no' || value === 'false') return 'no';
  return String(value);
}

function normalizeRule(rule) {
  return {
    id: Number(rule.id ?? rule.rowid),
    interfaceName: rule.interface || rule.interface_name || '',
    srcAddr: normalizeAddress(rule.src_addr),
    lanAddr: rule.lan_addr || '',
    lanPort: String(rule.lan_port ?? ''),
    wanPort: String(rule.wan_port ?? ''),
    protocol: rule.protocol || '',
    enabled: normalizeEnabled(rule.enabled),
    comment: rule.comment || rule.tagname || '',
    raw: rule,
  };
}

function firstValue(record, keys) {
  for (const key of keys) {
    if (record?.[key] !== undefined && record?.[key] !== null && record?.[key] !== '') {
      return String(record[key]);
    }
  }
  return '';
}

function isDisabled(record) {
  const value = record?.enabled;
  return value === false || value === 0 || value === '0' || value === 'no' || value === 'false';
}

function normalizeWanInterface(row) {
  const name = firstValue(row, ['interface', 'interface_name', 'ifname', 'wan_interface', 'name']).trim();
  const addresses = ['pppoe_ip_addr', 'dhcp_ip_addr', 'wan_ipv4', 'ipv4_addr', 'pppoe_ip', 'dhcp_ip', 'current_ip',
    'wan_ip', 'ip_addr', 'ipaddr', 'ip', 'address', 'inet']
    .map(key => firstValue(row, [key]).split('/')[0].trim());
  const publicAddress = addresses.find(isPublicIpv4) || '';
  const address = publicAddress || addresses.find(ip => isIP(ip) && ip !== '0.0.0.0' && ip !== '::') || '';
  const gateway = ['pppoe_gateway', 'dhcp_gateway', 'gateway', 'gw', 'next_hop']
    .map(key => firstValue(row, [key]).trim()).find(ip => ip !== '0.0.0.0' && isIPv4(ip)) || '';
  return { name, enabled: !isDisabled(row), address, ...(publicAddress && { publicAddress }), gateway };
}

function findIKuaiRows(payload, depth = 0) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object' || depth > 4) return null;
  const arrayKeys = ['data', 'results', 'rows', 'list', 'items', 'rules', 'terminal', 'clients', 'leases'];
  for (const key of arrayKeys) if (Array.isArray(payload[key])) return payload[key];
  for (const key of arrayKeys) {
    const rowList = findIKuaiRows(payload[key], depth + 1);
    if (rowList) return rowList;
  }
  return null;
}

function payloadFromEnvelope(envelope) {
  const hasData = envelope?.data !== undefined && envelope?.data !== null;
  if (hasData) return envelope.data;
  if (envelope?.results !== undefined && envelope?.results !== null) return envelope.results;
  return {
    message: envelope?.message || '',
    rowid: envelope?.rowid ?? null,
  };
}

function createdRowId(envelope) {
  const payload = payloadFromEnvelope(envelope);
  return envelope?.rowid
    ?? payload?.rowid
    ?? payload?.id
    ?? payload?.data?.rowid
    ?? payload?.data?.id
    ?? null;
}

function v4RuleName(value) {
  const safe = String(value || '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 15);
  return safe || 'NATP-RULE';
}

function v4Body({ interfaceName, srcAddr, lanAddr, lanPort, wanPort, protocol, comment }) {
  const ruleName = v4RuleName(comment);
  return {
    tagname: ruleName,
    enabled: 'yes',
    lan_addr: lanAddr,
    lan_port: String(lanPort),
    wan_port: String(wanPort),
    protocol,
    interface: interfaceName,
    src_addr: {
      custom: srcAddr ? String(srcAddr).split(',').map((item) => item.trim()).filter(Boolean) : [],
      object: [],
    },
    comment: ruleName,
  };
}

export class IKuaiClient {
  constructor(config) {
    this.config = config;
    this.mode = config.mode;
    this.baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
    this.cookies = new Map();
    this.loggedIn = false;
    this.loginPromise = null;
    this.mockRules = [];
    this.mockNextId = 1000;
  }

  reconfigure(config) {
    this.config = config;
    this.mode = config.mode;
    this.baseUrl = String(config.baseUrl || '').replace(/\/+$/, '');
    this.cookies.clear();
    this.loggedIn = false;
    this.loginPromise = null;
  }

  get configured() {
    if (this.mode === 'mock') return true;
    if (this.mode === 'v4') return Boolean(this.config.baseUrl && this.config.apiToken);
    return Boolean(this.config.baseUrl && this.config.username && this.config.password);
  }

  safeInfo() {
    const authType = this.mode === 'v4' ? 'token' : this.mode === 'legacy' ? 'password' : 'none';
    return {
      mode: this.mode,
      baseUrl: this.config.baseUrl,
      interface: this.config.interface,
      configured: this.configured,
      credentialConfigured: this.mode === 'mock' || Boolean(
        this.mode === 'v4' ? this.config.apiToken : this.config.username && this.config.password,
      ),
      authType,
      apiBase: this.mode === 'v4' ? `${this.baseUrl}${V4_API_PREFIX}` : '',
    };
  }

  seedMock(mappings = []) {
    this.mockRules = mappings
      .filter((mapping) => ['active', 'delete_failed', 'deleting'].includes(mapping.status) && mapping.ikuaiRuleId)
      .map((mapping) => ({
        id: Number(mapping.ikuaiRuleId),
        interface: mapping.interfaceName || this.config.interface,
        src_addr: this.config.srcAddr,
        lan_addr: mapping.lanIp,
        lan_port: String(mapping.lanPort),
        wan_port: String(mapping.wanPort),
        protocol: mapping.protocol,
        enabled: 'yes',
        comment: mapping.routerComment || `NATP-${mapping.id.slice(0, 8)}`,
      }));
    this.mockNextId = this.mockRules.reduce((max, rule) => Math.max(max, Number(rule.id) || 0), 999) + 1;
  }

  async #http(method, pathname, payload, extraHeaders = {}) {
    const url = new URL(pathname, this.baseUrl);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const secure = url.protocol === 'https:';
    const body = payload === undefined || payload === null ? '' : JSON.stringify(payload);
    const transport = url.protocol === 'https:' ? https : http;
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json;charset=UTF-8',
      ...extraHeaders,
    };
    if (body) headers['Content-Length'] = Buffer.byteLength(body);
    const options = {
      method,
      hostname,
      port: Number(url.port || (secure ? 443 : 80)),
      path: `${url.pathname}${url.search}`,
      headers,
      timeout: this.config.timeoutMs,
    };
    if (url.protocol === 'https:' && this.config.tlsInsecure) {
      options.rejectUnauthorized = false;
    }
    if (this.mode === 'legacy' && this.cookies.size) {
      options.headers.Cookie = [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
    }

    const controller = this.config.openForward ? new AbortController() : null;
    if (controller) {
      delete options.timeout;
      headers.Connection = 'close';
      options.createConnection = (_options, callback) => {
        this.config.openForward(hostname, options.port, { signal: controller.signal, timeoutMs: this.config.timeoutMs })
          .then(socket => secure ? connectTls({
            socket, host: hostname, servername: isIP(hostname) ? undefined : hostname,
            rejectUnauthorized: options.rejectUnauthorized,
          }) : socket)
          .then(socket => callback(null, socket), callback);
      };
    }
    return new Promise((resolve, reject) => {
      const timeoutError = () => new IKuaiError('连接爱快超时', { status: 504, code: 'IKUAI_TIMEOUT' });
      const deadline = controller ? setTimeout(() => {
        const error = timeoutError();
        controller.abort(error);
        req.destroy(error);
        reject(error);
      }, this.config.timeoutMs) : null;
      const cleanup = () => {
        clearTimeout(deadline);
        controller?.abort();
      };
      const req = transport.request(options, (res) => {
        const setCookies = res.headers['set-cookie'] || [];
        for (const cookie of Array.isArray(setCookies) ? setCookies : [setCookies]) {
          const pair = String(cookie).split(';')[0];
          const index = pair.indexOf('=');
          if (index > 0) {
            this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
          }
        }

        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('error', error => {
          cleanup();
          reject(new IKuaiError(`爱快响应中断：${error.message}`, { status: 502, code: 'IKUAI_BAD_RESPONSE' }));
        });
        res.on('end', () => {
          cleanup();
          let parsed;
          try {
            parsed = parseJson(raw);
          } catch {
            reject(new IKuaiError(
              res.statusCode >= 200 && res.statusCode < 300
                ? '爱快接口返回了非 JSON 内容'
                : `爱快接口返回 HTTP ${res.statusCode}`,
              {
                status: 502,
                code: 'IKUAI_BAD_RESPONSE',
                detail: raw.slice(0, 300),
              },
            ));
            return;
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new IKuaiError(`爱快接口返回 HTTP ${res.statusCode}`, {
              status: 502,
              code: 'IKUAI_HTTP_ERROR',
              detail: String(parsed?.message || parsed?.ErrMsg || raw).slice(0, 300),
            }));
            return;
          }
          resolve(parsed);
        });
      });

      req.on('timeout', () => req.destroy(timeoutError()));
      req.on('error', (error) => {
        cleanup();
        if (error instanceof IKuaiError) reject(error);
        else if (error.code === 'IKUAI_SSH_FORWARD_FAILED') {
          reject(new IKuaiError(error.message, { status: 502, code: error.code }));
        }
        else reject(new IKuaiError(`连接爱快失败：${error.message}`, {
          status: 502,
          code: 'IKUAI_UNREACHABLE',
        }));
      });
      if (body) req.write(body);
      req.end();
    });
  }

  async #v4Request(method, pathname, payload) {
    if (!this.config.apiToken) {
      throw new IKuaiError('未配置 IKUAI_API_TOKEN', {
        status: 503,
        code: 'IKUAI_NOT_CONFIGURED',
      });
    }
    const path = pathname.startsWith(V4_API_PREFIX)
      ? pathname
      : `${V4_API_PREFIX}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const envelope = await this.#http(method, path, payload, {
      Authorization: `Bearer ${this.config.apiToken}`,
    });
    const code = Number(envelope?.code);
    if (code !== 0 && code !== 20000) {
      const hints = {
        3007: '（Token 无效或已过期）',
        1008: '（会话/Tokens 已失效）',
        3001: '（请求参数不正确）',
      };
      throw new IKuaiError(`爱快 API 返回错误：${envelope?.message || `code ${envelope?.code ?? 'unknown'}`}${hints[code] || ''}`, {
        status: 502,
        code: 'IKUAI_API_FAILED',
        detail: JSON.stringify(envelope).slice(0, 500),
      });
    }
    return envelope;
  }

  async #v4Get(pathname, params = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
    }
    const suffix = search.size ? `?${search.toString()}` : '';
    const envelope = await this.#v4Request('GET', `${pathname}${suffix}`);
    return payloadFromEnvelope(envelope);
  }

  async #v4List(pathname) {
    const allRows = [];
    let previousSignature;
    const strict = pathname === '/network/dnat/rules';
    for (let page = 1; page <= V4_MAX_PAGES; page += 1) {
      const payload = await this.#v4Get(pathname, { page, limit: V4_PAGE_SIZE });
      const rows = findIKuaiRows(payload);
      if (!rows && strict) break;
      const total = Number(payload?.total ?? payload?.countTotal ?? payload?.pagination?.total);
      if (!rows?.length) {
        if (strict && Number.isFinite(total) && allRows.length < total) break;
        return allRows;
      }
      const signature = JSON.stringify(rows[0]);
      if (signature === previousSignature) break;
      previousSignature = signature;
      allRows.push(...rows);
      if (Number.isFinite(total) ? allRows.length >= total : rows.length < V4_PAGE_SIZE) return allRows;
    }
    throw new IKuaiError('爱快返回的分页不完整，无法确认列表', { code: 'IKUAI_LIST_INCOMPLETE' });
  }

  async login() {
    if (this.mode === 'mock') {
      this.loggedIn = true;
      return;
    }
    if (this.mode === 'v4') {
      if (!this.config.apiToken) {
        throw new IKuaiError('未配置爱快 4.0 API Token', {
          status: 503,
          code: 'IKUAI_NOT_CONFIGURED',
        });
      }
      this.loggedIn = true;
      return;
    }
    if (this.loginPromise) return this.loginPromise;
    this.loginPromise = (async () => {
      if (!this.config.username || !this.config.password) {
        throw new IKuaiError('未配置爱快管理员账号或密码', {
          status: 503,
          code: 'IKUAI_NOT_CONFIGURED',
        });
      }
      const pass = md5(this.config.password);
      const saltedPass = Buffer.from(`salt_11${this.config.password}`, 'utf8').toString('base64');
      const result = await this.#http('POST', '/Action/login', {
        username: this.config.username,
        passwd: pass,
        pass: saltedPass,
        remember_password: true,
      });
      const code = Number(result?.Result ?? result?.code);
      if (code === 10000 || code === 30000 || result?.ErrMsg === 'Success') {
        this.loggedIn = true;
        return;
      }
      throw new IKuaiError(`爱快登录失败：${result?.ErrMsg || result?.message || `Result ${result?.Result ?? result?.code ?? 'unknown'}`}`, {
        status: 502,
        code: 'IKUAI_LOGIN_FAILED',
        detail: JSON.stringify(result).slice(0, 300),
      });
    })().finally(() => {
      this.loginPromise = null;
    });
    return this.loginPromise;
  }

  async ensureLogin() {
    if (this.mode === 'mock' || this.mode === 'v4') {
      this.loggedIn = true;
      return;
    }
    if (!this.loggedIn) await this.login();
  }

  async call(funcName, action, param = {}, retried = false) {
    if (this.mode === 'mock') {
      return this.#mockCall(funcName, action, param);
    }
    if (this.mode !== 'legacy') {
      throw new IKuaiError('当前为爱快 4.0 Token 模式，不能调用旧版 Action 接口', {
        status: 500,
        code: 'IKUAI_MODE_MISMATCH',
      });
    }
    await this.ensureLogin();
    const result = await this.#http('POST', '/Action/call', {
      func_name: funcName,
      action,
      param,
    });
    const code = Number(result?.Result ?? result?.code);
    if (code === 10014 && !retried) {
      this.loggedIn = false;
      this.cookies.clear();
      return this.call(funcName, action, param, true);
    }
    if (code !== 30000 && code !== 0 && result?.ErrMsg !== 'Success') {
      throw new IKuaiError(`${funcName}.${action} 失败：${result?.ErrMsg || result?.message || `Result ${result?.Result ?? result?.code ?? 'unknown'}`}`, {
        status: 502,
        code: 'IKUAI_CALL_FAILED',
        detail: JSON.stringify(result).slice(0, 300),
      });
    }
    return result;
  }

  #mockCall(funcName, action, param) {
    if (funcName === 'dnat' && action === 'show') {
      return {
        Result: 30000,
        ErrMsg: 'Success',
        Data: { data: this.mockRules.map((rule) => ({ ...rule })), total: this.mockRules.length },
      };
    }
    if (funcName === 'dnat' && action === 'add') {
      const id = this.mockNextId++;
      const rule = {
        id,
        interface: param.interface,
        src_addr: param.src_addr || '',
        lan_addr: param.lan_addr,
        lan_port: String(param.lan_port),
        wan_port: String(param.wan_port),
        protocol: param.protocol,
        enabled: param.enabled || 'yes',
        comment: param.comment || '',
      };
      this.mockRules.push(rule);
      return { Result: 30000, ErrMsg: 'Success', RowId: id, Data: { id } };
    }
    if (funcName === 'dnat' && action === 'del') {
      this.mockRules = this.mockRules.filter((rule) => String(rule.id) !== String(param.id));
      return { Result: 30000, ErrMsg: 'Success' };
    }
    if (funcName === 'dnat' && action === 'edit') {
      const rule = this.mockRules.find((item) => String(item.id) === String(param.id));
      if (rule) Object.assign(rule, param);
      return { Result: 30000, ErrMsg: 'Success' };
    }
    if (['dhcp_static', 'dhcp_lease', 'arp', 'monitor_lanip'].includes(funcName) && action === 'show') {
      return { Result: 30000, ErrMsg: 'Success', Data: { data: [], total: 0 } };
    }
    return { Result: 30000, ErrMsg: 'Success', Data: {} };
  }

  async list(funcName, limit = '0,500') {
    const result = await this.call(funcName, 'show', {
      TYPE: 'data,total',
      limit,
      ORDER_BY: '',
      ORDER: '',
    });
    const data = result?.Data?.data ?? result?.data?.data ?? result?.results?.data ?? result?.results ?? result?.Data ?? result?.data;
    return Array.isArray(data) ? data : [];
  }

  async getDnatRules() {
    if (this.mode === 'mock') {
      return this.mockRules.map(normalizeRule);
    }
    if (this.mode === 'v4') {
      const rules = await this.#v4List('/network/dnat/rules');
      return rules.map(normalizeRule);
    }
    const rules = [];
    let previousSignature;
    for (let offset = 0; offset < 50000; offset += 500) {
      const result = await this.call('dnat', 'show', { TYPE: 'data,total', limit: String(offset) + ',500', ORDER_BY: 'id', ORDER: 'asc' });
      const payload = result.Data ?? result.data ?? result.results;
      const rows = Array.isArray(payload) ? payload : payload?.data;
      if (!Array.isArray(rows)) break;
      const signature = JSON.stringify(rows[0]);
      if (rows.length && signature === previousSignature) break;
      previousSignature = signature;
      rules.push(...rows);
      const total = Number(payload?.total ?? result.total);
      if (Number.isFinite(total) ? rules.length >= total : rows.length < 500) return rules.map(normalizeRule);
      if (!rows.length) break;
    }
    throw new IKuaiError('爱快未返回完整 NAT 规则列表', { code: 'IKUAI_LIST_INCOMPLETE' });
  }

  async #findCreatedDnat(fields) {
    const rules = await this.getDnatRules();
    const matches = rules.filter((rule) => (
      rule.comment === fields.comment
      && rule.interfaceName === fields.interfaceName
      && rule.lanAddr === fields.lanAddr
      && rule.lanPort === String(fields.lanPort)
      && rule.wanPort === String(fields.wanPort)
      && normalizeDnatProtocol(rule.protocol) === fields.protocol
    ));
    matches.sort((left, right) => Number(right.id) - Number(left.id));
    return matches[0] || null;
  }

  ruleComment(comment) {
    return this.mode === 'v4' ? v4RuleName(comment) : comment;
  }

  async addDnat({ interfaceName, srcAddr, lanAddr, lanPort, wanPort, protocol, comment }) {
    const routerComment = this.ruleComment(comment);
    const fields = { interfaceName, srcAddr, lanAddr, lanPort, wanPort, protocol, comment: routerComment };
    if (this.mode === 'mock') {
      const result = this.#mockCall('dnat', 'add', {
        interface: interfaceName,
        src_addr: srcAddr || '',
        lan_addr: lanAddr,
        lan_port: lanPort,
        wan_port: wanPort,
        protocol,
        enabled: 'yes',
        comment,
      });
      return { id: result.RowId };
    }
    if (this.mode === 'v4') {
      const envelope = await this.#v4Request('POST', '/network/dnat/rules', v4Body(fields));
      let id = createdRowId(envelope);
      if (id === null || id === undefined || id === '') {
        const created = await this.#findCreatedDnat(fields);
        id = created?.id ?? null;
      }
      if (id === null || id === undefined || id === '') {
        throw new IKuaiError('爱快已返回成功，但没有拿到新 DNAT 规则 ID', {
          status: 502,
          code: 'IKUAI_MISSING_RULE_ID',
        });
      }
      return { id };
    }
    const result = await this.call('dnat', 'add', {
      tagname: v4RuleName(comment),
      comment,
      interface: interfaceName,
      src_addr: { custom: srcAddr ? String(srcAddr).split(',').map((item) => item.trim()).filter(Boolean) : [], object: [] },
      lan_addr: lanAddr,
      wan_port: String(wanPort),
      lan_port: String(lanPort),
      protocol,
      enabled: 'yes',
    });
    const id = result?.RowId ?? result?.Data?.id ?? result?.Data?.RowId ?? result?.rowid ?? result?.data?.id;
    if (id === undefined || id === null || id === '') {
      throw new IKuaiError('爱快已返回成功，但没有拿到新规则 ID', {
        status: 502,
        code: 'IKUAI_MISSING_RULE_ID',
      });
    }
    return { id };
  }

  async deleteDnat(id) {
    if (this.mode === 'mock') {
      this.#mockCall('dnat', 'del', { id });
      return;
    }
    if (this.mode === 'v4') {
      await this.#v4Request('DELETE', `/network/dnat/rules/${encodeURIComponent(String(id))}`);
      return;
    }
    await this.call('dnat', 'del', { id });
  }

  async getDeviceEvidence(boundIp, boundMac = '') {
    if (this.mode === 'mock') {
      return {
        matched: true,
        sources: [{ source: 'mock', ip: boundIp, mac: boundMac || '' }],
        checked: ['mock'],
        errors: [],
      };
    }

    const sources = this.mode === 'v4'
      ? [
        { source: 'dhcp_static', label: 'DHCP 静态绑定', load: () => this.#v4List('/network/dhcp/static') },
        { source: 'dhcp_lease', label: 'DHCP 租约', load: () => this.#v4List('/network/dhcp/clients') },
        { source: 'online_clients', label: '在线终端', load: () => this.#v4List('/monitoring/clients-online') },
      ]
      : [
        { source: 'dhcp_static', label: 'DHCP 静态绑定', load: () => this.list('dhcp_static', '0,500') },
        { source: 'dhcp_lease', label: 'DHCP 租约', load: () => this.list('dhcp_lease', '0,500') },
        { source: 'arp', label: 'ARP 表', load: () => this.list('arp', '0,500') },
        { source: 'monitor_lanip', label: '在线终端', load: () => this.list('monitor_lanip', '0,500') },
      ];
    const settled = await Promise.allSettled(sources.map((source) => source.load()));

    const matches = [];
    const errors = [];
    for (let index = 0; index < settled.length; index += 1) {
      const item = settled[index];
      const source = sources[index];
      if (item.status === 'rejected') {
        errors.push({ source: source.source, label: source.label, message: item.reason?.message || '查询失败' });
        continue;
      }
      for (const row of item.value) {
        if (isDisabled(row)) continue;
        const ip = firstValue(row, ['ip_addr', 'ip', 'lan_addr', 'address', 'client_ip', 'ipaddr']);
        const macRaw = firstValue(row, ['mac', 'mac_addr', 'client_mac', 'mac_address']);
        let mac = '';
        try {
          mac = normalizeMac(macRaw);
        } catch {
          mac = '';
        }
        if (ip !== boundIp) continue;
        if (boundMac && mac !== boundMac) continue;
        matches.push({
          source: source.source,
          label: source.label,
          ip,
          mac,
          state: firstValue(row, ['status', 'state', 'online']) || '',
        });
      }
    }

    return {
      matched: matches.length > 0,
      sources: matches,
      checked: sources.map((source) => source.label),
      errors,
    };
  }

  // 只返回线路元数据。原始爱快响应可能包含 PPPoE 凭据。
  async getWanInterfaces() {
    if (this.mode === 'mock') {
      return [{ name: this.config.interface || 'wan1', enabled: true, address: '', gateway: '' }];
    }
    if (this.mode === 'v4') {
      return (await this.#v4List('/network/wan')).map(normalizeWanInterface).filter(item => item.name);
    }

    let listError;
    const rows = await this.list('wan').catch(error => {
      if (error.code !== 'IKUAI_CALL_FAILED') throw error;
      listError = error;
      return [];
    });
    const interfaces = rows.map(normalizeWanInterface).filter(item => item.name);
    const status = await this.call('monitor_iface', 'show', { TYPE: 'iface_check' }).catch(error => {
      if (!interfaces.length) throw listError || error;
      return null;
    });
    const statusRows = status?.Data?.iface_check ?? status?.data?.iface_check ?? status?.results?.iface_check;
    const byName = new Map(interfaces.map(item => [item.name, item]));
    for (const row of Array.isArray(statusRows) ? statusRows : []) {
      const line = normalizeWanInterface(row);
      const saved = byName.get(line.name);
      if (!saved) {
        if (/^wan\d/i.test(line.name)) byName.set(line.name, line);
      } else if (saved.enabled && line.enabled && line.address) {
        byName.set(line.name, { ...line, gateway: line.gateway || (saved.address === line.address ? saved.gateway : '') });
      }
    }
    if (!byName.size && listError) throw listError;
    return [...byName.values()];
  }

  async getNetworkAddressUsage() {
    const sources = this.mode === 'v4'
      ? [
        { source: 'dhcp_static', label: 'DHCP 静态绑定', load: () => this.#v4List('/network/dhcp/static') },
        { source: 'dhcp_lease', label: 'DHCP 租约', load: () => this.#v4List('/network/dhcp/clients') },
        { source: 'online_clients', label: '在线终端', load: () => this.#v4List('/monitoring/clients-online') },
      ]
      : [
        { source: 'dhcp_static', label: 'DHCP 静态绑定', load: () => this.list('dhcp_static', '0,500') },
        { source: 'dhcp_lease', label: 'DHCP 租约', load: () => this.list('dhcp_lease', '0,500') },
        { source: 'arp', label: 'ARP 表', load: () => this.list('arp', '0,500') },
        { source: 'online_clients', label: '在线终端', load: () => this.list('monitor_lanip', '0,500') },
      ];
    if (this.mode === 'mock') {
      return { addresses: [], sources: sources.map(({ source, label }) => ({ source, label })), errors: [] };
    }
    const settled = await Promise.allSettled(sources.map((source) => source.load()));
    const addresses = [];
    const errors = [];
    for (let index = 0; index < settled.length; index += 1) {
      const result = settled[index];
      const source = sources[index];
      if (result.status === 'rejected') {
        errors.push({ source: source.source, label: source.label, message: result.reason?.message || '查询失败' });
        continue;
      }
      for (const row of result.value) {
        if (isDisabled(row)) continue;
        const ip = firstValue(row, ['ip_addr', 'ip', 'lan_addr', 'address', 'client_ip', 'ipaddr']);
        if (!isIPv4(ip)) continue;
        const macRaw = firstValue(row, ['mac', 'mac_addr', 'client_mac', 'mac_address']);
        let mac = '';
        try {
          mac = normalizeMac(macRaw);
        } catch {
          mac = '';
        }
        addresses.push({
          ip,
          mac,
          source: source.source,
          label: source.label,
          state: firstValue(row, ['status', 'state', 'online']) || '',
        });
      }
    }
    const unique = new Map();
    for (const item of addresses) unique.set(`${item.ip}|${item.mac}|${item.source}`, item);
    return {
      addresses: [...unique.values()],
      sources: sources.map(({ source, label }) => ({ source, label })),
      errors,
    };
  }

  async testConnection() {
    if (this.mode === 'mock') {
      return {
        ok: true,
        mode: 'mock',
        message: '模拟模式运行中，不会写入真实爱快',
        ruleCount: this.mockRules.length,
      };
    }
    const started = Date.now();
    const rules = await this.getDnatRules();
    return {
      ok: true,
      mode: this.mode,
      message: this.mode === 'v4' ? '爱快 4.0 API Token 连接成功' : '爱快旧版 API 连接成功',
      latencyMs: Date.now() - started,
      ruleCount: rules.length,
    };
  }
}
