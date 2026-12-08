// 实例串口终端：向后端申请一次性票据，再经控制台代理连接 PVE 的串口 WebSocket。
import { t } from './i18n.js';

const statusEl = document.querySelector('#terminal-status');
const hintEl = document.querySelector('#terminal-hint');
const container = document.querySelector('#terminal');
const btnReconnect = document.querySelector('#btn-reconnect');
const btnClear = document.querySelector('#btn-clear');

const params = new URLSearchParams(location.search);
const instance = params.get('instance') || '';
const node = params.get('node') || '';
const vmid = params.get('vmid') || '';
const endpoint = /^[1-9]\d*$/.test(instance) ? '/instances/' + instance + '/serial'
  : /^[a-z0-9][a-z0-9-]{0,63}$/.test(node) && /^[1-9]\d{2,8}$/.test(vmid) ? '/admin/pve/vms/' + node + '/' + vmid + '/serial'
  : '';

const FitAddonClass = window.FitAddon?.FitAddon || window.FitAddon;
const term = new window.Terminal({ cursorBlink: true, fontSize: 14, fontFamily: "Consolas, 'Courier New', 'Noto Sans Mono CJK SC', 'Microsoft YaHei', monospace", scrollback: 10000, allowTransparency: false });
const fit = new FitAddonClass();
term.loadAddon(fit);
term.open(container);
fit.fit();
window.addEventListener('resize', () => { try { fit.fit(); } catch { /* 窗口不可见时忽略 */ } });

let socket = null;
let retryTimer;
let retryCount = 0;
let stopped = false;

function setStatus(text, tone = '') {
  statusEl.textContent = text;
  statusEl.dataset.tone = tone;
}

// 与 console.js 相同：先取登录会话里的请求令牌，再申请一次性票据。
async function requestTicket() {
  const sessionResponse = await fetch('/api/v1/session', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!sessionResponse.ok) throw new Error('暂时无法获取登录状态');
  const { data: session } = await sessionResponse.json();
  if (!session?.csrf) throw Object.assign(new Error('登录已失效，请登录后重新打开终端'), { terminal: true });
  const response = await fetch('/api/v1' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
    body: '{}', signal: AbortSignal.timeout(25000),
  });
  const result = await response.json();
  if (!response.ok || !result.data?.token) {
    const terminal = [400, 401, 403, 404].includes(response.status) || result.error?.code === 'INSTANCE_SERIAL_UNAVAILABLE';
    throw Object.assign(new Error(terminal ? '当前会话无法打开此终端' : (result.error?.message || '获取终端连接失败')), { terminal });
  }
  return result.data;
}

function scheduleReconnect() {
  if (stopped) return;
  retryCount += 1;
  btnReconnect.hidden = false;
  if (retryCount > 5) { setStatus(t('连接已断开'), 'error'); return; }
  const delay = Math.min(15000, 1000 * 2 ** retryCount);
  setStatus(t('{seconds} 秒后重连…', { seconds: Math.round(delay / 1000) }));
  retryTimer = setTimeout(() => void connect(), delay);
}

async function connect() {
  if (!endpoint) { setStatus(t('缺少实例参数'), 'error'); hintEl.textContent = t('请从实例详情页打开串口终端。'); return; }
  clearTimeout(retryTimer);
  setStatus(t('正在连接…'));
  let ticket;
  try { ticket = await requestTicket(); }
  catch (error) {
    setStatus(t('连接失败'), 'error');
    hintEl.textContent = t(error.message);
    if (!error.terminal) scheduleReconnect();
    return;
  }
  socket = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + ticket.wsUrl);
  // 串口数据是原始字节流，按 UTF-8 解码；跨帧的多字节字符用流式解码处理。
  socket.binaryType = 'arraybuffer';
  const decoder = new TextDecoder();
  const timeout = setTimeout(() => { if (socket?.readyState === WebSocket.CONNECTING) socket.close(); }, 25000);
  socket.onopen = () => {
    clearTimeout(timeout);
    retryCount = 0;
    btnReconnect.hidden = true;
    setStatus(t('已连接'));
    hintEl.hidden = true;
    fit.fit();
    term.focus();
  };
  socket.onmessage = (event) => {
    term.write(typeof event.data === 'string' ? event.data : decoder.decode(new Uint8Array(event.data), { stream: true }));
  };
  socket.onclose = () => { clearTimeout(timeout); setStatus(t('连接已断开'), 'error'); scheduleReconnect(); };
  socket.onerror = () => { try { socket?.close(); } catch { /* 由 onclose 统一处理 */ } };
}

const encoder = new TextEncoder();
term.onData((data) => { if (socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(data)); });
term.writeln('\x1b[90m' + t('正在连接串口终端…') + '\x1b[0m');
btnReconnect.addEventListener('click', () => { stopped = false; retryCount = 0; void connect(); });
btnClear.addEventListener('click', () => term.clear());
window.addEventListener('beforeunload', () => { stopped = true; clearTimeout(retryTimer); try { socket?.close(); } catch { /* 页面正在关闭 */ } });
void connect();
