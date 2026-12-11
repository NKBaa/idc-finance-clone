import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { buildNodeTransferScript } from './node-transfer-script.mjs';
import { nodeBackupCredentials, nodeSshCredentials } from './node-management.mjs';

const DEFAULT_TIMEOUT = 30 * 60 * 1000;

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\"'\"'") + "'";
}

function normalizedFingerprint(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('SHA256:')) return raw.replace(/=+$/, '');
  return raw.toLowerCase().replace(/^md5:/, '');
}

function keyFingerprints(key) {
  const buffer = Buffer.isBuffer(key) ? key : Buffer.from(key || []);
  const sha = createHash('sha256').update(buffer).digest();
  return {
    sha256: 'SHA256:' + sha.toString('base64').replace(/=+$/, ''),
    md5: createHash('md5').update(buffer).digest('hex').match(/.{2}/g).join(':'),
  };
}

function connectOptions(credentials, { timeoutMs = 30000 } = {}) {
  const config = credentials.config || {};
  const auth = credentials.auth || {};
  const expected = normalizedFingerprint(config.hostKeyFingerprint);
  if (!expected) throw transferError('请先在计算节点设置可信的 SSH 主机指纹', 'SSH_HOST_KEY_REQUIRED');
  const options = {
    host: config.host,
    port: Number(config.port || 22),
    username: config.username,
    readyTimeout: timeoutMs,
    keepaliveInterval: 10000,
    keepaliveCountMax: 3,
    tryKeyboard: true,
    hostVerifier: (key) => {
      const actual = keyFingerprints(key);
      return expected === actual.sha256 || expected === actual.md5;
    },
  };
  if (config.authType === 'key') {
    if (!auth.privateKey) throw Object.assign(new Error('SSH 私钥未配置'), { code: 'SSH_KEY_MISSING' });
    options.privateKey = auth.privateKey;
    if (auth.passphrase) options.passphrase = auth.passphrase;
  } else {
    if (!auth.password) throw Object.assign(new Error('SSH 密码未配置'), { code: 'SSH_PASSWORD_MISSING' });
    options.password = auth.password;
  }
  return { options, expected };
}

function transferError(message, code = 'SSH_ERROR', details = {}) {
  return Object.assign(new Error(message), { code, ...details });
}

export async function openNodeSshForward(credentials, host, port, { signal, timeoutMs, target = 'ikuai' }) {
  const { options } = connectOptions(credentials, { timeoutMs });
  const { default: { Client } } = await import('ssh2');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const connection = new Client();
    let channel;
    const close = () => connection.destroy();
    const fail = error => {
      if (channel) channel.destroy(error);
      else reject(error);
      close();
    };
    signal.addEventListener('abort', close, { once: true });
    connection.once('close', () => {
      signal.removeEventListener('abort', close);
      if (!channel) reject(signal.reason || transferError('SSH 连接已关闭', 'SSH_CLOSED'));
    });
    connection.on('error', fail);
    connection.on('keyboard-interactive', (_name, _instructions, _lang, prompts, reply) => reply(prompts.map(() => credentials.auth?.password || '')));
    connection.once('ready', () => {
      connection.forwardOut('127.0.0.1', 0, host, port, (error, stream) => {
        if (error) return fail(target === 'pve'
          ? transferError('SSH 无法转发到 PVE，请检查 API 地址和 SSH 转发权限', 'PVE_SSH_FORWARD_FAILED', { cause: error })
          : transferError('PVE 无法转发到爱快，请检查管理地址和 SSH 转发权限', 'IKUAI_SSH_FORWARD_FAILED', { cause: error }));
        if (signal.aborted) {
          stream.destroy();
          return fail(signal.reason);
        }
        channel = stream;
        channel.once('close', close);
        resolve(channel);
      });
    });
    try { connection.connect(options); } catch (error) {
      signal.removeEventListener('abort', close);
      fail(error);
    }
  });
}

export function runSshCommand(credentials, command, options = {}) {
  return runSshCommandWithInput(credentials, command, options.input || '', options);
}
async function runSshCommandWithInput(credentials, command, input, options = {}) {
  const prepared = connectOptions(credentials, { timeoutMs: Math.min(options.timeoutMs || DEFAULT_TIMEOUT, 30000) });
  const { default: { Client } } = await import('ssh2');
  return new Promise((resolve, reject) => {
      const connection = new Client();
      let settled = false;
      let stdout = '';
      let stderr = '';
      let buffer = '';
      let lastError = null;
      let deadline = null;
      let channel;
      let heartbeat;
      let pauseDeadline;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(pauseDeadline);
        clearInterval(heartbeat);
        options.signal?.removeEventListener('abort', abort);
        error = options.signal?.aborted ? options.signal.reason : error;
        try { if (error && (options.deadlineMs || options.signal?.aborted)) connection.destroy(); else connection.end(); } catch { /* already closed */ }
        if (error) reject(error); else resolve(result);
      };
      const abort = () => {
        if (!channel) return finish(options.signal.reason);
        clearInterval(heartbeat);
        // The node stops the upload on EOF or when its input heartbeat expires.
        pauseDeadline = setTimeout(() => finish(options.signal.reason), 14000);
        channel.end();
      };
      if (options.signal?.aborted) return abort();
      options.signal?.addEventListener('abort', abort, { once: true });
      deadline = options.deadlineMs ? setTimeout(() => finish(transferError('SSH 命令超时', 'SSH_COMMAND_TIMEOUT')), options.deadlineMs) : null;
      connection.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finishPrompt) => finishPrompt(prompts.map(() => credentials.auth?.password || '')));
      connection.on('ready', () => {
        connection.exec(command, { env: { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } }, (error, stream) => {
          if (error) return finish(transferError(error.message, 'SSH_EXEC_FAILED'));
          if (settled) { stream.destroy(); return; }
          channel = stream;
          stream.on('error', finish);
          stream.on('data', (chunk) => {
            if (settled) return;
            const text = chunk.toString('utf8');
            stdout += text;
            buffer += text;
            let newline;
            while ((newline = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, newline).replace(/\r$/, '');
              buffer = buffer.slice(newline + 1);
              if (!line) continue;
              try {
                const event = JSON.parse(line);
                if (event?.type === 'error') lastError = event;
                options.onLine?.(event, line);
              } catch { /* diagnostics */ }
            }
          });
          stream.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
          stream.on('close', (code) => {
            if (settled) return;
            if (buffer.trim()) {
              try {
                const event = JSON.parse(buffer.trim());
                if (event?.type === 'error') lastError = event;
                options.onLine?.(event, buffer.trim());
              } catch { /* ignore */ }
            }
            if (code !== 0 || lastError) finish(transferError(lastError?.message || stderr.trim() || `SSH 命令失败（退出码 ${code}）`, lastError?.code || 'SSH_COMMAND_FAILED', { state: lastError?.state || null, stdout, stderr, exitCode: code }));
            else finish(null, { stdout, stderr, exitCode: code });
          });
          if (options.signal) {
            stream.write(input + '\n');
            heartbeat = setInterval(() => { if (!stream.writableNeedDrain) stream.write('\n'); }, 2000);
          } else stream.end(input);
        });
      });
      // ssh2 的握手错误没有 code，只带 level 和 message；保留 level 供调用方区分失败原因。
      connection.on('error', (error) => finish(transferError(error.message || 'SSH 连接失败', error.code || 'SSH_CONNECT_FAILED', { level: error.level })));
      connection.on('close', () => { if (!settled) finish(transferError('SSH 连接已关闭', 'SSH_CLOSED')); });
      try { connection.connect(prepared.options); } catch (error) { finish(error); }
  });
}

// 只完成 SSH 握手并读取宿主机公钥，不发送用户名或密码；用于在保存节点前取得可信主机指纹。
export async function readSshHostFingerprint(host, port, { timeoutMs = 10000 } = {}) {
  const address = String(host || '').trim();
  if (!address || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/.test(address) || /[\/\\\s]/.test(address)) throw transferError('请先填写 SSH 地址', 'SSH_HOST_INVALID');
  const tcpPort = Number(port || 22);
  if (!Number.isInteger(tcpPort) || tcpPort < 1 || tcpPort > 65535) throw transferError('SSH 端口须为 1–65535', 'SSH_PORT_INVALID');
  const { default: { Client } } = await import('ssh2');
  return new Promise((resolve, reject) => {
    const connection = new Client();
    let fingerprint = '';
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { connection.destroy(); } catch { /* not connected */ }
      // 拒绝公钥后 ssh2 以 Host denied 结束握手，这正是预期结果，此时指纹已经拿到。
      // ssh2 的握手错误只有 message 和 level，没有 code；它固定的消息是 "Host denied (verification failed)"。
      const denied = error?.level === 'handshake' && /^Host denied \(verification failed\)/.test(error?.message || '');
      if (fingerprint && denied) return resolve(fingerprint);
      reject(error || transferError('未能读取宿主机公钥', 'SSH_HOST_KEY_MISSING'));
    };
    const timer = setTimeout(() => finish(transferError('连接宿主机超时，请检查 SSH 地址、端口和防火墙', 'SSH_COMMAND_TIMEOUT')), timeoutMs);
    timer.unref?.();
    try {
      connection.on('ready', () => finish(transferError('宿主机未提供公钥', 'SSH_HOST_KEY_MISSING')));
      // ssh2 的握手错误没有 code，只带 level 和 message，这里把 level 一并保留。
      connection.on('error', error => finish(transferError(error.message || 'SSH 连接失败', error.code || 'SSH_CONNECT_FAILED', { level: error.level })));
      connection.on('close', () => finish(transferError('SSH 连接已关闭，未能读取主机指纹', 'SSH_CLOSED')));
      connection.connect({
        host: address, port: tcpPort, username: 'idc-host-key-probe', readyTimeout: timeoutMs,
        // ssh2 约定：不返回布尔值时才采用回调参数。用回调拒绝公钥会让它终止握手，不进入登录。
        // 这里不能直接返回 false，那样 ssh2 仍会继续握手并尝试登录。
        hostVerifier: (key, deny) => { fingerprint = keyFingerprints(key).sha256; deny(false); },
      });
    } catch (error) { finish(transferError(error.message || 'SSH 连接失败', error.code || 'SSH_CONNECT_FAILED')); }
  });
}

export async function testSshConnection(node, vault, { timeoutMs = 30000 } = {}) {
  const credentials = nodeSshCredentials(node, vault);
  const result = await runSshCommand(credentials, "printf 'IDC_SSH_OK\\n'; command -v python3 >/dev/null && printf 'PYTHON_OK\\n'; command -v pvesm >/dev/null && printf 'PVESM_OK\\n'; uname -s", { timeoutMs });
  return { ok: result.stdout.includes('IDC_SSH_OK'), host: credentials.config.host, port: credentials.config.port, username: credentials.config.username, python: result.stdout.includes('PYTHON_OK'), pvesm: result.stdout.includes('PVESM_OK'), platform: result.stdout.trim().split(/\r?\n/).pop() || '' };
}

export async function resolveStorageVolumePath(node, vault, storage, volid, { timeoutMs = 60000 } = {}) {
  const safeStorage = String(storage || '').trim();
  const safeVolume = String(volid || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(safeStorage)) throw transferError('存储 ID 不合法', 'STORAGE_INVALID');
  if (!safeVolume || safeVolume.length > 500 || /[\r\n\0]/.test(safeVolume)) throw transferError('存储卷 ID 不合法', 'VOLUME_INVALID');
  const target = safeVolume.includes(':') ? safeVolume : `${safeStorage}:${safeVolume}`;
  const credentials = nodeSshCredentials(node, vault);
  const result = await runSshCommand(credentials, `pvesm path ${shellQuote(target)}`, { timeoutMs });
  const path = result.stdout.trim().split(/\r?\n/).pop() || '';
  if (!path || !path.startsWith('/')) throw transferError('pvesm 未返回可访问路径', 'PVESM_PATH_INVALID');
  return path;
}

export async function removeNodeFile(node, vault, targetPath, { timeoutMs = 60000 } = {}) {
  const path = String(targetPath || '').trim();
  if (!path.startsWith('/') || /[\r\n\0]/.test(path)) throw transferError('节点文件路径不合法', 'NODE_PATH_INVALID');
  const credentials = nodeSshCredentials(node, vault);
  return runSshCommand(credentials, `rm -f -- ${shellQuote(path)}`, { timeoutMs });
}
export async function runNodeTransfer(node, vault, payload, { timeoutMs = DEFAULT_TIMEOUT, deadlineMs, onEvent = null, signal } = {}) {
  const credentials = nodeSshCredentials(node, vault);
  const script = buildNodeTransferScript();
  // An SSH exec request must fit in one packet.
  const encoded = gzipSync(script).toString('base64');
  const command = `exec python3 -u -c ${shellQuote(`import base64,gzip;exec(gzip.decompress(base64.b64decode('${encoded}')))`)}`;
  const input = JSON.stringify(signal ? { ...payload, watchInput: true } : payload);
  const result = await runSshCommandWithInput(credentials, command, input, { timeoutMs, deadlineMs, onLine: onEvent, signal });
  let final = null;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') final = event.result;
    } catch { /* ignore diagnostics */ }
  }
  if (!final) throw transferError('节点传输未返回结果', 'TRANSFER_RESULT_MISSING');
  return final;
}

export function createNodeTransfer(node, vault, { onEvent = null, timeoutMs = DEFAULT_TIMEOUT } = {}) {
  const { config, auth } = nodeBackupCredentials(node, vault);
  const protocol = config.cloudProtocol;
  if (!['s3', 'webdav', 'sftp', 'ftp'].includes(protocol)) throw transferError('当前节点未配置通用云存储协议', 'BACKUP_PROTOCOL_INVALID');
  const request = (op, values = {}, signal) => runNodeTransfer(node, vault, {
    op, protocol, config: config.cloudConfig || {}, auth, chunkSizeMB: config.chunkSizeMB || 16, ...values,
  }, { timeoutMs, deadlineMs: op === 'test' ? 30000 : undefined, onEvent, signal });
  return {
    protocol,
    config,
    test: () => request('test', { target: '/' }),
    upload: ({ source, target, state = {}, signal }) => request('upload', { source, target, state }, signal),
    download: ({ source, target, state = {} }) => request('download', { source, target, state }),
    remove: ({ target, state = {} }) => request('remove', { target, state }),
    stat: ({ source }) => request('stat', { source }),
  };
}



