import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

export class VncSessionBroker {
  constructor({ ttlMs = 60000 } = {}) {
    this.ttlMs = ttlMs;
    this.sessions = new Map();
    this.active = new Set();
  }

  issue({ userId, instanceId, driver, proxy }) {
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(token, { userId, instanceId, driver, proxy, expiresAt: Date.now() + this.ttlMs });
    this.cleanup();
    return token;
  }

  get(token) {
    const item = this.sessions.get(token);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) { this.sessions.delete(token); return null; }
    return item;
  }

  consume(token, userId) {
    const item = this.get(token);
    if (!item || item.userId !== userId) return null;
    this.sessions.delete(token);
    return item;
  }

  cleanup() {
    const time = Date.now();
    for (const [token, item] of this.sessions) if (item.expiresAt <= time) this.sessions.delete(token);
  }

  track(item, client, upstream) {
    if (item.instanceId == null) return;
    const connection = { userId: item.userId, instanceId: item.instanceId, client, upstream };
    this.active.add(connection);
    client.once('close', () => this.active.delete(connection));
  }

  revokeInstance(instanceId, userId) {
    const matches = item => item.instanceId === instanceId && (userId == null || item.userId === userId);
    for (const [token, item] of this.sessions) if (matches(item)) this.sessions.delete(token);
    for (const connection of this.active) {
      if (!matches(connection)) continue;
      this.active.delete(connection);
      connection.client.terminate();
      connection.upstream.terminate();
    }
  }
}

function rejectUpgrade(socket, status, message) {
  const body = message || 'Unauthorized';
  socket.write(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Error'}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  socket.destroy();
}

function sessionToken(req) {
  return /(?:^|;\s*)idc_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
}

export function attachVncWebSocket(server, { broker, sessionStore }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  server.on('upgrade', async (req, socket, head) => {
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { rejectUpgrade(socket, 400, 'Bad request'); return; }
    if (url.pathname !== '/api/pve/ws') { rejectUpgrade(socket, 404, 'Not found'); return; }
    const token = url.searchParams.get('token') || '';
    let session;
    try {
      session = await sessionStore?.get?.(sessionToken(req));
    } catch {
      if (!socket.destroyed) rejectUpgrade(socket, 503, 'Console unavailable');
      return;
    }
    if (socket.destroyed) return;
    const item = session && broker.consume(token, session.userId);
    if (!item) { rejectUpgrade(socket, 401, 'Console session expired'); return; }
    wss.handleUpgrade(req, socket, head, (client) => {
      let upstream;
      try {
        const info = item.driver.websocketInfo(item.proxy);
        upstream = new WebSocket(info.url, { ...info.options, handshakeTimeout: 20000 });
      } catch {
        client.close(1011, 'PVE console unavailable');
        return;
      }
      const queued = [];
      let queuedBytes = 0;
      let ready = false;
      const closeBoth = (code = 1000, reason = '') => {
        try { if (client.readyState === WebSocket.OPEN) client.close(code, reason); } catch { /* ignore */ }
        try { if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close(code, reason); } catch { /* ignore */ }
      };
      upstream.on('open', () => {
        ready = true;
        for (const [data, isBinary] of queued.splice(0)) upstream.send(data, { binary: isBinary });
      });
      upstream.on('message', (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }); });
      upstream.on('close', (code) => { if (client.readyState === WebSocket.OPEN) client.close(code === 1000 ? 1000 : 1011); });
      upstream.on('error', () => { if (client.readyState === WebSocket.OPEN) client.close(1011, 'PVE console unavailable'); });
      client.on('message', (data, isBinary) => {
        if (ready && upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        else if (upstream.readyState === WebSocket.CONNECTING) {
          queuedBytes += data.length;
          if (queuedBytes > 256 * 1024) closeBoth(1009, 'Console buffer limit');
          else queued.push([data, isBinary]);
        }
      });
      client.on('close', () => closeBoth(1000, 'client closed'));
      client.on('error', () => closeBoth(1011, 'client error'));
      broker.track(item, client, upstream);
    });
  });
  return wss;
}
