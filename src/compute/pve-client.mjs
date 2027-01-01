import http from 'node:http';
import https from 'node:https';
import { connect as connectTls } from 'node:tls';
import { isIP } from 'node:net';
import { URL } from 'node:url';

const LOCAL_PVE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class PveError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'PveError';
    this.status = options.status || 502;
    this.code = options.code || 'PVE_ERROR';
  }
}

export function validatePveEndpoint(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new PveError('PVE 地址格式不正确', { status: 400, code: 'PVE_URL_INVALID' }); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_PVE_HOSTS.has(url.hostname))) {
    throw new PveError('PVE 地址必须使用 HTTPS', { status: 400, code: 'PVE_URL_INSECURE' });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new PveError('PVE 地址不得包含凭据、查询参数或片段', { status: 400, code: 'PVE_URL_INVALID' });
  }
  return url.href.replace(/\/+$/, '');
}

function formEncode(body = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, Array.isArray(value) || typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return params.toString();
}

function parsePayload(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function parseError(payload, fallback) {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload;
  if (payload.errors && typeof payload.errors === 'object') {
    return Object.values(payload.errors).filter(Boolean).join('；') || fallback;
  }
  return payload.message || payload.error || fallback;
}

function safeNode(value) {
  const node = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(node)) throw new PveError('PVE 节点名不合法', { status: 400, code: 'PVE_NODE_INVALID' });
  return node;
}

function safeVmid(value) {
  const vmid = String(value || '').trim();
  if (!/^[1-9]\d{1,8}$/.test(vmid)) throw new PveError('VMID 不合法', { status: 400, code: 'PVE_VMID_INVALID' });
  return vmid;
}

function safeSnapshot(value) {
  const name = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) throw new PveError('快照名称不合法', { status: 400, code: 'PVE_SNAPSHOT_INVALID' });
  return name;
}

function safeStorage(value) {
  const storage = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(storage)) throw new PveError('存储 ID 不合法', { status: 400, code: 'PVE_STORAGE_INVALID' });
  return storage;
}

function safeVolume(value) {
  const volume = String(value || '').trim();
  if (!volume || volume.length > 500 || /[\r\n\0]/.test(volume)) throw new PveError('存储卷 ID 不合法', { status: 400, code: 'PVE_VOLUME_INVALID' });
  return volume;
}

function requestTimeout() {
  return new PveError('PVE 请求超时', { status: 504, code: 'PVE_TIMEOUT' });
}

export class PveClient {
  #ticketRequest = null;

  constructor(config = {}) {
    this.config = config;
    const endpoint = String(config.endpoint || config.baseUrl || '').trim();
    this.endpoint = endpoint ? validatePveEndpoint(endpoint).replace(/\/api2\/json$/i, '') : '';
    this.username = String(config.username || 'root@pam');
    this.password = String(config.password || '');
    this.apiToken = String(config.apiToken || '');
    this.tlsVerify = config.tlsVerify !== false;
    this.timeoutMs = Math.max(1000, Number(config.timeoutMs || 15000));
    this.ticket = '';
    this.csrf = '';
    this.ticketAt = 0;
  }

  get configured() {
    return Boolean(this.endpoint && (this.apiToken || this.password));
  }

  safeInfo() {
    return {
      endpoint: this.endpoint,
      username: this.username,
      authType: this.apiToken ? 'api-token' : this.password ? 'password-ticket' : 'none',
      tlsVerify: this.tlsVerify,
      proxyViaSsh: Boolean(this.config.openForward),
      configured: this.configured,
    };
  }

  async #ensureAuth() {
    if (this.apiToken) return;
    if (!this.password) throw new PveError('PVE 未配置认证凭据', { status: 503, code: 'PVE_NOT_CONFIGURED' });
    if (this.ticket && Date.now() - this.ticketAt < 55 * 60 * 1000) return;
    this.#ticketRequest ??= this.#request('/access/ticket', {
      method: 'POST',
      body: { username: this.username, password: this.password },
      auth: false,
    }).then(data => {
      if (!data?.ticket) throw new PveError('PVE 登录失败：未返回票据', { code: 'PVE_AUTH_FAILED' });
      this.ticket = data.ticket;
      this.csrf = data.CSRFPreventionToken || '';
      this.ticketAt = Date.now();
    }).finally(() => {
      this.#ticketRequest = null;
    });
    await this.#ticketRequest;
  }

  async #headers(method, auth) {
    const headers = { Accept: 'application/json' };
    if (auth) {
      await this.#ensureAuth();
      if (this.apiToken) headers.Authorization = `PVEAPIToken=${this.apiToken}`;
      else {
        headers.Cookie = `PVEAuthCookie=${this.ticket}`;
        if (method !== 'GET' && this.csrf) headers.CSRFPreventionToken = this.csrf;
      }
    }
    return headers;
  }

  #forwardOptions(url, signal, timeoutMs = this.timeoutMs) {
    if (!this.config.openForward) return {};
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const secure = url.protocol === 'https:' || url.protocol === 'wss:';
    const port = Number(url.port || (secure ? 443 : 80));
    return {
      createConnection: (_options, callback) => {
        const deadline = new AbortController();
        const timeout = setTimeout(() => deadline.abort(requestTimeout()), timeoutMs);
        const forwardSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
        this.config.openForward(hostname, port, { signal: forwardSignal, timeoutMs })
          .then(socket => {
            try {
              forwardSignal.throwIfAborted();
              return secure ? connectTls({
                socket, host: hostname, servername: isIP(hostname) ? undefined : hostname,
                rejectUnauthorized: this.tlsVerify,
              }) : socket;
            } catch (error) {
              socket.destroy();
              throw error;
            }
          })
          .then(socket => callback(null, socket), error => callback(forwardSignal.reason || error))
          .finally(() => clearTimeout(timeout));
      },
    };
  }

  async #request(pathname, { method = 'GET', body, auth = true, retry = true } = {}) {
    if (!this.endpoint) throw new PveError('PVE 地址未配置', { status: 503, code: 'PVE_NOT_CONFIGURED' });
    let url;
    try { url = new URL(`${this.endpoint}/api2/json${pathname.startsWith('/') ? pathname : `/${pathname}`}`); } catch { throw new PveError('PVE 地址格式不正确', { code: 'PVE_URL_INVALID' }); }
    const payload = body === undefined ? null : formEncode(body);
    const headers = await this.#headers(method, auth);
    if (payload !== null) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const transport = url.protocol === 'https:' ? https : http;
    const proxy = this.config.openForward ? new AbortController() : null;
    let deadline;
    const response = await new Promise((resolve, reject) => {
      const req = transport.request(url, {
        method,
        headers,
        ...(proxy ? {} : { timeout: this.timeoutMs }),
        rejectUnauthorized: this.tlsVerify,
        ...this.#forwardOptions(url, proxy?.signal),
      }, (res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', error => reject(new PveError(error.message || 'PVE 响应中断', { status: 502, code: 'PVE_RESPONSE_INTERRUPTED' })));
        res.on('end', () => resolve({ statusCode: res.statusCode || 500, statusMessage: res.statusMessage, text: Buffer.concat(chunks).toString('utf8') }));
      });
      if (proxy) deadline = setTimeout(() => {
        const error = requestTimeout();
        proxy.abort(error);
        req.destroy(error);
        reject(error);
      }, this.timeoutMs);
      else req.on('timeout', () => req.destroy(requestTimeout()));
      req.on('error', (error) => reject(error instanceof PveError ? error
        : new PveError(error.message || '无法连接 PVE', { code: error.code === 'PVE_SSH_FORWARD_FAILED' ? error.code : 'PVE_CONNECT_FAILED' })));
      if (payload !== null) req.write(payload);
      req.end();
    }).finally(() => {
      clearTimeout(deadline);
      proxy?.abort();
    });
    const parsed = parsePayload(response.text);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      if (retry && auth && !this.apiToken && response.statusCode === 401) {
        if (headers.Cookie === `PVEAuthCookie=${this.ticket}`) {
          this.ticket = '';
          this.csrf = '';
        }
        return this.#request(pathname, { method, body, auth, retry: false });
      }
      throw new PveError(parseError(parsed, response.statusMessage || `PVE 请求失败（HTTP ${response.statusCode}）`), {
        status: response.statusCode >= 400 ? response.statusCode : 502,
        code: 'PVE_HTTP_ERROR',
      });
    }
    return parsed?.data ?? parsed;
  }

  request(pathname, options) { return this.#request(pathname, options); }

  async testConnection() {
    const nodes = await this.nodes();
    return { ok: true, message: 'PVE API 连接成功', nodeCount: nodes.length, ...this.safeInfo() };
  }

  nodes() { return this.#request('/nodes'); }
  qemu(node, { full = false } = {}) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu${full ? '?full=1' : ''}`); }
  nodeStatus(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/status`); }
  nodeVersion(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/version`); }
  nodePower(node, command) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/status`, { method: 'POST', body: { command } }); }
  aptUpdate(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/apt/update`, { method: 'POST' }); }
  aptUpdates(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/apt/update`); }
  nodeServices(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/services`); }
  nodeNetwork(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/network`); }
  storage(node) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/storage`); }
  nextVmId(vmid) { return this.#request(vmid == null ? '/cluster/nextid' : '/cluster/nextid?vmid=' + safeVmid(vmid)); }
  taskStatus(node, upid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/tasks/${encodeURIComponent(upid)}/status`); }
  vmStatus(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/status/current`); }
  vmConfig(node, vmid, { current = false } = {}) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/config${current ? '?current=1' : ''}`); }
  listSnapshots(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/snapshot`); }
  rrdData(node, vmid, timeframe = 'hour') { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/rrddata?timeframe=${encodeURIComponent(timeframe)}&cf=AVERAGE`); }
  nodeRrdData(node, timeframe = 'hour') { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/rrddata?timeframe=${encodeURIComponent(timeframe)}&cf=AVERAGE`); }

  cloneVm(node, templateVmid, options = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(templateVmid)}/clone`, {
      method: 'POST',
      body: {
        newid: options.vmid, name: options.name, full: options.full === false ? 0 : 1,
        storage: options.storage, target: options.target, description: options.description,
      },
    });
  }

  configureVm(node, vmid, config = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/config`, { method: 'POST', body: config });
  }

  resizeDisk(node, vmid, disk, size, { digest } = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/resize`, { method: 'PUT', body: { disk, size, digest } });
  }

  startVm(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/status/start`, { method: 'POST' }); }
  stopVm(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/status/stop`, { method: 'POST' }); }
  shutdownVm(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/status/shutdown`, { method: 'POST' }); }
  rebootVm(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/status/reboot`, { method: 'POST' }); }
  deleteVm(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}?purge=1&destroy-unreferenced-disks=1`, { method: 'DELETE' }); }

  agentPing(node, vmid) { return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/agent/ping`, { method: 'POST' }); }
  agentSetPassword(node, vmid, username, password) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/agent/set-user-password`, { method: 'POST', body: { username, password } });
  }
  agentExec(node, vmid, command) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/agent/exec`, { method: 'POST', body: { command } });
  }
  agentExecStatus(node, vmid, pid) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/agent/exec-status?pid=${encodeURIComponent(pid)}`);
  }

  // 串口终端代理：与 VNC 共用 vncwebsocket 端点，返回的 port/ticket 用法相同。
  createTermProxy(node, vmid) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/termproxy`, { method: 'POST', body: {} });
  }

  createVncProxy(node, vmid) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/vncproxy`, { method: 'POST', body: { websocket: 1 } });
  }

  firewallOptions(node, vmid) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/firewall/options`);
  }
  updateFirewallOptions(node, vmid, options) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/firewall/options`, { method: 'PUT', body: options });
  }
  firewallRules(node, vmid) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/firewall/rules`);
  }
  addFirewallRule(node, vmid, rule) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/firewall/rules`, { method: 'POST', body: rule });
  }
  deleteFirewallRule(node, vmid, pos) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/firewall/rules/${encodeURIComponent(pos)}`, { method: 'DELETE' });
  }

  storageConfigs() { return this.#request('/storage'); }
  createStorage(config = {}) { return this.#request('/storage', { method: 'POST', body: config }); }
  updateStorage(storage, config = {}) { return this.#request(`/storage/${encodeURIComponent(safeStorage(storage))}`, { method: 'PUT', body: config }); }
  storageContent(node, storage, content = 'backup') {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/storage/${encodeURIComponent(safeStorage(storage))}/content?content=${encodeURIComponent(content)}`);
  }
  deleteStorageVolume(node, storage, volume) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/storage/${encodeURIComponent(safeStorage(storage))}/content/${encodeURIComponent(safeVolume(volume))}`, { method: 'DELETE' });
  }
  createSnapshot(node, vmid, { name, description = '', vmstate = false } = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/snapshot`, { method: 'POST', body: { snapname: safeSnapshot(name), description, vmstate: vmstate ? 1 : 0 } });
  }
  rollbackSnapshot(node, vmid, name) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/snapshot/${encodeURIComponent(safeSnapshot(name))}/rollback`, { method: 'POST' });
  }
  snapshotConfig(node, vmid, name) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/snapshot/${encodeURIComponent(safeSnapshot(name))}/config`);
  }
  deleteSnapshot(node, vmid, name) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu/${safeVmid(vmid)}/snapshot/${encodeURIComponent(safeSnapshot(name))}`, { method: 'DELETE' });
  }
  vzdump(node, options = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/vzdump`, { method: 'POST', body: options });
  }
  restoreVm(node, options = {}) {
    return this.#request(`/nodes/${encodeURIComponent(safeNode(node))}/qemu`, { method: 'POST', body: options });
  }
  websocketInfo(proxy, { signal, handshakeTimeout = 20000 } = {}) {
    if (!proxy?.node || !proxy?.vmid || !proxy?.port || !proxy?.ticket) throw new PveError('VNC 代理信息不完整', { status: 400, code: 'PVE_VNC_INVALID' });
    const url = new URL(this.endpoint);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `/api2/json/nodes/${encodeURIComponent(proxy.node)}/qemu/${encodeURIComponent(proxy.vmid)}/vncwebsocket`;
    url.search = new URLSearchParams({ port: String(proxy.port), vncticket: String(proxy.ticket) }).toString();
    const headers = this.apiToken ? { Authorization: `PVEAPIToken=${this.apiToken}` } : { Cookie: `PVEAuthCookie=${this.ticket}` };
    return { url: url.toString(), options: {
      rejectUnauthorized: this.tlsVerify, headers, origin: this.endpoint, perMessageDeflate: false, handshakeTimeout,
      ...(this.config?.openForward ? this.#forwardOptions(url, signal, Math.min(this.timeoutMs, handshakeTimeout)) : {}),
    } };
  }

  async waitForTask(node, upid, { timeoutMs = 300000, intervalMs = 1500 } = {}) {
    if (!upid) return { status: 'stopped', exitstatus: 'OK' };
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const task = await this.taskStatus(node, upid);
      if (task?.status === 'stopped') {
        if (task.exitstatus !== 'OK') throw new PveError(`PVE 任务失败：${task.exitstatus || '缺少退出状态'}`, { code: 'PVE_TASK_FAILED' });
        return task;
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new PveError('PVE 任务等待超时', { status: 504, code: 'PVE_TASK_TIMEOUT' });
  }
}


