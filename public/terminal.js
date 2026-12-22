// 实例串口终端：向后端申请一次性票据，再经控制台代理连接 PVE 的串口 WebSocket。
import { language, setLanguage, t } from './i18n.js';
import { remoteTarget, initRemoteBar } from './remote-ui.js';

const statusEl = document.querySelector('#terminal-status');
const hintEl = document.querySelector('#terminal-hint');
const container = document.querySelector('#terminal');
const btnReconnect = document.querySelector('#btn-reconnect');
const btnClear = document.querySelector('#btn-clear');

const dimensions = document.querySelector('#terminal-res');
const target = remoteTarget(new URLSearchParams(location.search));
const endpoint = target.path && target.path + '/serial';

const FitAddonClass = window.FitAddon?.FitAddon || window.FitAddon;
const term = new window.Terminal({
  cursorBlink: true, fontSize: 14, lineHeight: 1.18,
  fontFamily: "Consolas, 'Courier New', 'Noto Sans Mono CJK SC', 'Microsoft YaHei', monospace",
  scrollback: 10000,
  theme: { background: '#0a0e15', foreground: '#e2e8f0', cursor: '#86bcff', selectionBackground: '#27446a' },
});
initRemoteBar(target, () => term.focus());
const fit = new FitAddonClass();
term.loadAddon(fit);
term.open(container);
new ResizeObserver(() => fit.fit()).observe(container);

let socket = null;
let retryTimer;
let retryCount = 0;
let stopped = false;

// 状态和提示在连接过程中会动态写入；记住中文原文，切换语言后按新语言重新显示。
let statusSource = '';
let statusParams;
const defaultHint = '请确认系统已启用串口登录。如果没有输出，请按一次回车。';
let hintSource = defaultHint;
function renderTexts() {
  statusEl.textContent = t(statusSource, statusParams);
  if (hintSource) hintEl.textContent = t(hintSource);
}
function setStatus(text, tone = '', params) {
  statusSource = text;
  statusParams = params;
  statusEl.dataset.tone = ready ? 'ok' : tone;
  statusEl.parentElement.classList.toggle('compact', ready);
  renderTexts();
}
function setHint(text) {
  hintSource = text;
  renderTexts();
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
  if (retryCount > 5) { setStatus('连接已断开', 'error'); return; }
  const delay = Math.min(15000, 1000 * 2 ** retryCount);
  setStatus('{seconds} 秒后重连…', '', { seconds: Math.round(delay / 1000) });
  retryTimer = setTimeout(() => void connect(), delay);
}

async function connect() {
  if (connecting || (socket && socket.readyState < WebSocket.CLOSING)) return;
  if (!endpoint) { setStatus('缺少实例参数', 'error'); setHint('请从实例详情页打开串口终端。'); return; }
  clearTimeout(retryTimer);
  btnReconnect.hidden = true;
  setHint(defaultHint);
  setStatus('正在连接…');
  let ticket;
  connecting = true;
  try { ticket = await requestTicket(); }
  catch (error) {
    setStatus('连接失败', 'error');
    hintEl.hidden = false;
    setHint(error.message);
    if (!error.terminal) scheduleReconnect();
    return;
  } finally { connecting = false; }
  if (stopped) return;
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + ticket.wsUrl);
  socket = ws;
  ready = false;
  // 串口数据是原始字节流，按 UTF-8 解码；跨帧的多字节字符用流式解码处理。
  socket.binaryType = 'arraybuffer';
  const decoder = new TextDecoder();
  const timeout = setTimeout(() => ws.close(), 25000);
  ws.onmessage = (event) => {
    if (event.data !== 'ready' || ready) {
      if (ready && typeof event.data !== 'string') term.write(decoder.decode(new Uint8Array(event.data), { stream: true }));
      return;
    }
    clearTimeout(timeout);
    retryCount = 0;
    btnReconnect.hidden = true;
    statusEl.parentElement.classList.add('has-session');
    hintEl.hidden = true;
    fit.fit();
    ready = true;
    setStatus('已连接');
    dimensions.hidden = false;
    sendSize(term);
    term.focus();
  };
  ws.onclose = (event) => {
    clearTimeout(timeout);
    if (socket !== ws) return;
    socket = null;
    ready = false;
    setStatus('连接已断开', 'error');
    if (event.reason === 'PVE serial terminal unavailable') {
      hintEl.hidden = false;
      setHint('PVE 串口终端连接失败，请检查节点与虚拟机串口配置。');
    }
    scheduleReconnect();
  };
  ws.onerror = () => ws.close();
}

let connecting = false;
let ready = false;
function sendSize({ cols, rows }) {
  dimensions.textContent = cols + '×' + rows;
  if (ready && socket?.readyState === WebSocket.OPEN) socket.send(cols + ':' + rows);
}
const encoder = new TextEncoder();
term.onResize(sendSize);
term.onData((data) => { if (ready && socket?.readyState === WebSocket.OPEN) socket.send(encoder.encode(data)); });
btnReconnect.addEventListener('click', () => { stopped = false; retryCount = 0; void connect(); });
btnClear.addEventListener('click', () => {
  term.clear();
  term.focus();
});
// 页面上有语言切换入口；i18n.js 会改写标题栏、状态和按钮文字，终端屏幕区域标记为跳过，不会被翻译。
document.querySelector('#btn-language').addEventListener('click', () => void setLanguage(language() === 'en' ? 'zh' : 'en'));
// i18n.js 遍历文档时只认识「先出现中文、再被翻译」的节点；这里按保存的原文重写，切换后动态状态也是新语言。
window.addEventListener('idc-language-change', renderTexts);
window.addEventListener('beforeunload', () => { stopped = true; clearTimeout(retryTimer); try { socket?.close(); } catch { /* 页面正在关闭 */ } });
void connect();
