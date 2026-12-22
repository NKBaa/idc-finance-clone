import RFB from '/vendor/novnc/core/rfb.js';
import { language, setLanguage, t } from './i18n.js';
import { remoteTarget, initRemoteBar } from './remote-ui.js';
import KeyTable from '/vendor/novnc/core/input/keysym.js';

const status = document.querySelector('#console-status');
const resBadge = document.querySelector('#console-res');
const screen = document.querySelector('#screen');
const btnReconnect = document.querySelector('#btn-reconnect');
const btnClipboard = document.querySelector('#btn-clipboard');
const btnKeys = document.querySelector('#btn-keys');
const btnCad = document.querySelector('#btn-cad');
const selDisplay = document.querySelector('#sel-display');
const displayFeedback = document.querySelector('#display-feedback');
const drawerClipboard = document.querySelector('#drawer-clipboard');
const drawerKeys = document.querySelector('#drawer-keys');
const clipText = document.querySelector('#clip-text');
const clipFeedback = document.querySelector('#clip-feedback');
const btnClipSend = document.querySelector('#btn-clip-send');
const btnClipType = document.querySelector('#btn-clip-type');
const btnClipCopy = document.querySelector('#btn-clip-copy');
const btnClipClear = document.querySelector('#btn-clip-clear');
const btnReleaseMods = document.querySelector('#btn-release-mods');

const params = new URLSearchParams(location.search);
const hashParams = new URLSearchParams(location.hash.startsWith('#') ? location.hash.slice(1) : location.hash);
const target = remoteTarget(params);
const endpoint = target.path && target.path + '/vnc';
let initialTicket = params.get('token') ? { token: params.get('token'), password: hashParams.get('password') || '' } : null;

if (location.hash) {
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
}

let rfb = null;
let connected = false;
let connecting = false;
let retryTimer;
let retryCount = 0;
const activeMods = new Set();
initRemoteBar(target, () => rfb?.focus());

const MOD_DEFS = {
  ControlLeft: { keysym: KeyTable.XK_Control_L, code: 'ControlLeft' },
  AltLeft: { keysym: KeyTable.XK_Alt_L, code: 'AltLeft' },
  ShiftLeft: { keysym: KeyTable.XK_Shift_L, code: 'ShiftLeft' },
  MetaLeft: { keysym: KeyTable.XK_Super_L, code: 'MetaLeft' },
};

const COMBOS = {
  cad: [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_Alt_L, 'AltLeft'], [KeyTable.XK_Delete, 'Delete']],
  'ctrl-shift-esc': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_Shift_L, 'ShiftLeft'], [KeyTable.XK_Escape, 'Escape']],
  'alt-tab': [[KeyTable.XK_Alt_L, 'AltLeft'], [KeyTable.XK_Tab, 'Tab']],
  'alt-f4': [[KeyTable.XK_Alt_L, 'AltLeft'], [KeyTable.XK_F4, 'F4']],
  win: [[KeyTable.XK_Super_L, 'MetaLeft']],
  'win-r': [[KeyTable.XK_Super_L, 'MetaLeft'], [KeyTable.XK_r, 'KeyR']],
  'win-e': [[KeyTable.XK_Super_L, 'MetaLeft'], [KeyTable.XK_e, 'KeyE']],
  'win-d': [[KeyTable.XK_Super_L, 'MetaLeft'], [KeyTable.XK_d, 'KeyD']],
  'win-l': [[KeyTable.XK_Super_L, 'MetaLeft'], [KeyTable.XK_l, 'KeyL']],
  'win-x': [[KeyTable.XK_Super_L, 'MetaLeft'], [KeyTable.XK_x, 'KeyX']],
  'ctrl-c': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_c, 'KeyC']],
  'ctrl-v': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_v, 'KeyV']],
  'ctrl-a': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_a, 'KeyA']],
  'ctrl-alt-f1': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_Alt_L, 'AltLeft'], [KeyTable.XK_F1, 'F1']],
  'ctrl-alt-f2': [[KeyTable.XK_Control_L, 'ControlLeft'], [KeyTable.XK_Alt_L, 'AltLeft'], [KeyTable.XK_F2, 'F2']],
  printscreen: [[KeyTable.XK_Print, 'PrintScreen']],
  f11: [[KeyTable.XK_F11, 'F11']],
  esc: [[KeyTable.XK_Escape, 'Escape']],
};

// 状态和剪贴板提示在连接过程中动态写入；记住中文原文，切换语言后按新语言重新显示。
// 传入的 text 是中文原文（或带 {name} 占位符的整句），params 用于替换占位符。
let statusSource = '', clipSource = '', clipParams, clipTimer, titleSource = '实例控制台', titleParams;
let displaySource = '', displayParams, displayTimer;
function setDisplayNote(text, params) {
  clearTimeout(displayTimer);
  displaySource = text;
  displayParams = params;
  displayFeedback.textContent = t(text, params);
  displayFeedback.hidden = !text;
  if (text) displayTimer = setTimeout(() => setDisplayNote(''), 5000);
}
function setStatus(text, tone = '') {
  statusSource = text;
  status.textContent = t(text);
  status.dataset.tone = tone === 'err' ? 'error' : tone;
  status.parentElement.classList.toggle('compact', connected);
  btnCad.disabled = !connected;
  btnKeys.disabled = !connected;
}
function setClipNote(text, params) {
  if (!clipFeedback) return;
  clipSource = text;
  clipParams = params;
  clipFeedback.textContent = t(text, params);
  clearTimeout(clipTimer);
  if (text) clipTimer = setTimeout(() => { if (clipSource === text) { clipSource = ''; clipFeedback.textContent = ''; } }, 3200);
}
document.querySelector('#btn-language')?.addEventListener('click', () => void setLanguage(language() === 'en' ? 'zh' : 'en'));
// i18n.js 遍历文档时只认识「先出现中文、再被翻译」的节点；这里按保存的原文重写，切换后动态状态也是新语言。
window.addEventListener('idc-language-change', () => {
  if (statusSource) status.textContent = t(statusSource);
  if (clipSource) clipFeedback.textContent = t(clipSource, clipParams);
  if (displaySource) displayFeedback.textContent = t(displaySource, displayParams);
  document.title = t(titleSource, titleParams);
});

function toggleDrawer(target) {
  const showClip = target === 'clip' && drawerClipboard.hidden;
  const showKeys = target === 'keys' && drawerKeys.hidden;
  drawerClipboard.hidden = !showClip;
  drawerKeys.hidden = !showKeys;
  btnClipboard.setAttribute('aria-expanded', String(showClip));
  btnKeys.setAttribute('aria-expanded', String(showKeys));
  if (showClip) {
    clipText.focus();
  } else if (showKeys) {
    drawerKeys.querySelector('[data-combo]').focus();
  } else if (connected) {
    rfb?.focus();
  } else {
    btnClipboard.focus();
  }
}

function releaseAllMods() {
  if (!rfb || !connected) {
    activeMods.clear();
  } else {
    for (const mod of [...activeMods]) {
      const def = MOD_DEFS[mod];
      if (def) rfb.sendKey(def.keysym, def.code, false);
      activeMods.delete(mod);
    }
  }
  document.querySelectorAll('.sticky-mod').forEach((btn) => btn.setAttribute('aria-pressed', 'false'));
}

function sendCombo(keys) {
  if (!rfb || !connected) {
    setClipNote('控制台尚未连接');
    return;
  }
  const client = rfb;
  for (const [ks, code] of keys) client.sendKey(ks, code, true);
  setTimeout(() => {
    if (rfb !== client || !connected) return;
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const [ks, code] = keys[i];
      client.sendKey(ks, code, false);
    }
    client.focus();
  }, 45);
}

const SHIFTED_CHARS = {
  '~': 'Backquote', '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6',
  '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0', '_': 'Minus', '+': 'Equal', '{': 'BracketLeft',
  '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote', '<': 'Comma', '>': 'Period', '?': 'Slash',
};
const PLAIN_CODES = {
  '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight',
  '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', ' ': 'Space',
};

function charToKeyEvent(ch) {
  if (ch === '\n') return { keysym: KeyTable.XK_Return, code: 'Enter', shift: false };
  if (ch === '\t') return { keysym: KeyTable.XK_Tab, code: 'Tab', shift: false };
  if (ch >= 'a' && ch <= 'z') return { keysym: ch.charCodeAt(0), code: 'Key' + ch.toUpperCase(), shift: false };
  if (ch >= 'A' && ch <= 'Z') return { keysym: ch.charCodeAt(0), code: 'Key' + ch, shift: true };
  if (ch >= '0' && ch <= '9') return { keysym: ch.charCodeAt(0), code: 'Digit' + ch, shift: false };
  if (PLAIN_CODES[ch]) return { keysym: ch.charCodeAt(0), code: PLAIN_CODES[ch], shift: false };
  if (SHIFTED_CHARS[ch]) return { keysym: ch.charCodeAt(0), code: SHIFTED_CHARS[ch], shift: true };
  const codePoint = ch.codePointAt(0);
  if (codePoint >= 0x20 && codePoint <= 0x7e) return { keysym: codePoint, code: null, shift: false };
  if (codePoint > 0xff) return { keysym: 0x01000000 | codePoint, code: null, shift: false };
  return { keysym: codePoint, code: null, shift: false };
}

function supportsRemoteClipboard() {
  const caps = rfb?._clipboardServerCapabilitiesActions;
  const fmts = rfb?._clipboardServerCapabilitiesFormats;
  return Boolean(caps && fmts && fmts[1] && caps[1 << 27]);
}

function normalizedText(text) {
  return String(text || '').replace(/\r\n?/g, '\n');
}

async function typeTextToRemote(text) {
  if (!rfb || !connected) return setClipNote('控制台尚未连接');
  if (btnClipType.disabled) return;
  const normalized = normalizedText(text);
  if (!normalized) return setClipNote('请输入要发送的文本');
  if (!/^[\x09\x0a\x20-\x7e]+$/.test(normalized)) return setClipNote('键入文本仅支持英文字符，请使用远端剪贴板');
  const client = rfb;
  btnClipType.disabled = true;
  btnClipSend.disabled = true;
  releaseAllMods();
  client.focus();
  try {
    for (const ch of normalized) {
      if (rfb !== client || !connected) return setClipNote('连接中断，部分字符可能已键入');
      const ev = charToKeyEvent(ch);
      if (ev.shift) client.sendKey(KeyTable.XK_Shift_L, 'ShiftLeft', true);
      client.sendKey(ev.keysym, ev.code, true);
      client.sendKey(ev.keysym, ev.code, false);
      if (ev.shift) client.sendKey(KeyTable.XK_Shift_L, 'ShiftLeft', false);
      await new Promise(resolve => setTimeout(resolve, 12));
    }
    setClipNote('已键入 {count} 个字符', { count: normalized.length });
  } finally {
    btnClipType.disabled = false;
    btnClipSend.disabled = false;
  }
}

async function smartSendToRemote(text) {
  if (!rfb || !connected) return setClipNote('控制台尚未连接');
  const normalized = normalizedText(text);
  if (!normalized) return setClipNote('请输入要发送的文本');
  if (!supportsRemoteClipboard()) {
    if (!/^[\x09\x0a\x20-\x7e]+$/.test(normalized)) return setClipNote('远端剪贴板不可用，键入文本仅支持英文字符');
    return typeTextToRemote(normalized);
  }
  rfb.clipboardPasteFrom(normalized);
  setClipNote('已发送到远端剪贴板，请在远端粘贴');
  rfb.focus();
}

function updateResolutionBadge() {
  if (!resBadge || !rfb?._display) return;
  const w = rfb._display.width;
  const h = rfb._display.height;
  if (w > 0 && h > 0) {
    resBadge.textContent = w + '×' + h;
    resBadge.hidden = false;
  }
}

let resizeNegotiationTimer;
function applyDisplayMode(mode) {
  clearTimeout(resizeNegotiationTimer);
  if (!rfb) return;
  setDisplayNote('');
  const size = /^(\d+)x(\d+)$/.exec(mode);
  screen.classList.toggle('is-1to1', mode === '1:1');
  if (mode === 'scale') {
    rfb.resizeSession = false;
    rfb.clipViewport = false;
    rfb.scaleViewport = true;
  } else if (mode === 'remote') {
    rfb.clipViewport = false;
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
  } else if (mode === '1:1') {
    rfb.resizeSession = false;
    rfb.scaleViewport = false;
    rfb.clipViewport = false;
  } else if (size) {
    rfb.resizeSession = false;
    rfb.clipViewport = false;
    rfb.scaleViewport = true;
  }
  if (connected && (size || mode === 'remote')) {
    const client = rfb;
    const started = Date.now();
    let notified = false;
    const negotiate = () => {
      if (rfb !== client || !connected) return;
      if (client._supportsSetDesktopSize) {
        if (size && client._sock) {
          const [, w, h] = size;
          RFB.messages.setDesktopSize(client._sock, Number(w), Number(h), client._screenID || 0, client._screenFlags || 0);
          setDisplayNote('已请求切换分辨率至 {size}', { size: w + '×' + h });
        } else setDisplayNote('');
        return;
      }
      if (!notified && Date.now() - started >= 3000) {
        notified = true;
        setDisplayNote('远端尚未确认支持分辨率切换，当前按比例缩放');
      }
      resizeNegotiationTimer = setTimeout(negotiate, notified ? 1000 : 100);
    };
    negotiate();
  }
  if (connected) rfb.focus();
}

window.addEventListener('paste', (event) => {
  if (!connected || !rfb) return;
  const active = document.activeElement;
  if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return;
  const pasted = event.clipboardData?.getData('text/plain');
  if (!pasted) return;
  if (clipText) clipText.value = pasted;
  void smartSendToRemote(pasted);
});

screen.addEventListener('keyup', (event) => {
  if (!activeMods.size) return;
  if (MOD_DEFS[event.code]) return;
  setTimeout(releaseAllMods, 30);
});

btnClipboard?.addEventListener('click', () => toggleDrawer('clip'));
btnKeys?.addEventListener('click', () => toggleDrawer('keys'));
btnCad?.addEventListener('click', () => sendCombo(COMBOS.cad));
document.querySelectorAll('.close-panel').forEach((button) => {
  button.addEventListener('click', () => toggleDrawer(null));
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && event.target.closest('.console-drawer')) toggleDrawer(null);
});
document.addEventListener('pointerdown', (event) => {
  if (drawerClipboard.hidden && drawerKeys.hidden) return;
  if (!event.target.closest('.console-drawer, [aria-controls]')) toggleDrawer(null);
});
selDisplay?.addEventListener('change', () => applyDisplayMode(selDisplay.value));

document.querySelectorAll('[data-combo]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const combo = COMBOS[btn.dataset.combo];
    if (combo) sendCombo(combo);
  });
});

document.querySelectorAll('.sticky-mod').forEach((btn) => {
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => {
    if (!rfb || !connected) return;
    const mod = btn.dataset.mod;
    const def = MOD_DEFS[mod];
    if (!def) return;
    if (activeMods.has(mod)) {
      rfb.sendKey(def.keysym, def.code, false);
      activeMods.delete(mod);
      btn.setAttribute('aria-pressed', 'false');
    } else {
      rfb.sendKey(def.keysym, def.code, true);
      activeMods.add(mod);
      btn.setAttribute('aria-pressed', 'true');
      rfb.focus();
    }
  });
});

btnReleaseMods?.addEventListener('click', releaseAllMods);

btnClipSend?.addEventListener('click', () => void smartSendToRemote(clipText?.value || ''));
btnClipType?.addEventListener('click', () => void typeTextToRemote(clipText?.value || ''));

btnClipCopy?.addEventListener('click', async () => {
  const val = clipText?.value || '';
  if (!val) return setClipNote('内容为空');
  let copied = false;
  if (navigator.clipboard?.writeText && window.isSecureContext !== false) {
    try { await navigator.clipboard.writeText(val); copied = true; } catch {}
  }
  if (!copied && clipText) {
    clipText.focus();
    clipText.select();
    copied = Boolean(document.execCommand && document.execCommand('copy'));
  }
  setClipNote(copied ? '已复制' : '请按 Ctrl+C 复制');
});

btnClipClear?.addEventListener('click', () => {
  if (clipText) clipText.value = '';
  setClipNote('');
});

async function requestTicket() {
  if (initialTicket) {
    const ticket = initialTicket;
    initialTicket = null;
    return ticket;
  }
  const sessionResponse = await fetch('/api/v1/session', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!sessionResponse.ok) throw new Error('暂时无法获取登录状态');
  const { data: session } = await sessionResponse.json();
  if (!session?.csrf) throw Object.assign(new Error('登录已失效，请登录后重新打开控制台'), { terminal: true });
  const response = await fetch('/api/v1' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
    body: '{}', signal: AbortSignal.timeout(25000),
  });
  const result = await response.json();
  if (!response.ok || !result.data?.token) {
    const terminal = [400, 401, 403, 404].includes(response.status) || result.error?.code === 'INSTANCE_CONSOLE_UNAVAILABLE';
    throw Object.assign(new Error(terminal ? '当前会话无法访问此控制台' : (result.error?.message || '获取控制台连接失败')), { terminal });
  }
  return result.data;
}

function scheduleReconnect() {
  if (!endpoint) {
    setStatus('连接已断开，请从实例页面重新打开控制台', 'err');
    return;
  }
  clearTimeout(retryTimer);
  const delay = Math.min(1000 * 2 ** retryCount, 15000);
  retryCount += 1;
  btnReconnect.hidden = false;
  setStatus('连接已断开，正在自动重连…', 'err');
  retryTimer = setTimeout(() => void connect(), delay);
}

async function connect() {
  if (connecting || connected || rfb) return;
  clearTimeout(retryTimer);
  connecting = true;
  btnReconnect.hidden = true;
  setStatus('正在连接…');
  try {
    const { token, password } = await requestTicket();
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = protocol + '//' + location.host + '/api/pve/ws?token=' + encodeURIComponent(token);
    const client = new RFB(screen, url, { shared: true, ...(password && { credentials: { password } }) });
    rfb = client;
    client.scaleViewport = true;
    client.focusOnClick = true;
    const timeout = setTimeout(() => client.disconnect(), 25000);

    client.addEventListener('connect', () => {
      clearTimeout(timeout);
      connected = true;
      retryCount = 0;
      btnReconnect.hidden = true;
      setStatus('已连接', 'ok');
      applyDisplayMode(selDisplay.value);
      if (!drawerClipboard.hidden) clipText.focus();
      updateResolutionBadge();
    });
    client.addEventListener('desktopname', (event) => {
      if (event.detail?.name) { titleSource = '{name} - 实例控制台'; titleParams = { name: event.detail.name }; document.title = t(titleSource, titleParams); }
      updateResolutionBadge();
    });
    client.addEventListener('clipboard', async (event) => {
      const text = event.detail?.text ?? '';
      clipText.value = text;
      if (text && navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); } catch {}
      }
      if (text) setClipNote('已从远端同步 {count} 个字符', { count: text.length });
    });
    client.addEventListener('credentialsrequired', () => {
      if (password) client.sendCredentials({ password });
      else client.disconnect();
    });
    client.addEventListener('disconnect', () => {
      clearTimeout(timeout);
      clearTimeout(resizeNegotiationTimer);
      connected = false;
      if (!drawerKeys.hidden) toggleDrawer(null);
      releaseAllMods();
      rfb = null;
      resBadge.hidden = true;
      setDisplayNote('');
      scheduleReconnect();
    });
  } catch (error) {
    if (error.terminal) {
      btnReconnect.hidden = true;
      setStatus(error.message, 'err');
    } else scheduleReconnect();
  } finally {
    connecting = false;
  }
}

btnReconnect.addEventListener('click', () => void connect());
window.addEventListener('online', () => { if (endpoint && !btnReconnect.hidden) void connect(); });
// noVNC updates the canvas dimensions when the guest changes its display mode.
// The outer screen can stay the same size throughout that change.
new MutationObserver(updateResolutionBadge).observe(screen, {
  childList: true, subtree: true, attributes: true, attributeFilter: ['width', 'height'],
});
if (endpoint || initialTicket) void connect();
else {
  setStatus('缺少控制台连接信息', 'err');
  document.querySelector('#console-hint').hidden = false;
}
