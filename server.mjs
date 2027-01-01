import { monitorFleet, scheduleBackups, tracked, deliverEvents } from './src/operations-worker.mjs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi, createInstanceReinstallJobHandlers } from './src/api.mjs';
import { publicAuthOptions } from './src/auth-settings.mjs';
import { createEpay } from './src/epay.mjs';
import { createEmailService } from './src/email.mjs';
import { runNodeMonitor } from './src/node-monitor.mjs';
import { runDailyReconcile } from './src/daily-reconcile.mjs';
import { createEmailWorker } from './src/email-outbox.mjs';
import { initializeAdmin } from './src/store.mjs';
import { openApplicationStore } from './src/db/state-store.mjs';
import { createDatabaseSessionStore } from './src/db/session-store.mjs';
import { createDirectPveDriver } from './src/pve-direct.mjs';
import { createRuntimeVault } from './src/vault-key.mjs';
import { runLifecycle, collectPveTraffic, processLifecycleActions } from './src/lifecycle.mjs';
import { runAutoRenew, autoRenewEnabled } from './src/auto-renew.mjs';
import { VncSessionBroker, attachVncWebSocket } from './src/vnc-proxy.mjs';
import { createConfigCenter } from './src/config-center.mjs';
import { migrateResourceSettings } from './src/resource-settings-migration.mjs';
import { startJobWorker } from './src/jobs.mjs';
import { reconcilePendingPayments } from './src/payment-reconcile.mjs';
import { createProvisionJobHandlers, retireUpstreamJobs } from './src/provisioning.mjs';
import { createIdentityService } from './src/identity.mjs';
import { createNodeDriver, createIkuaiClient, resolveInstanceNode } from './src/node-management.mjs';
import { createSnapshotBackupJobHandlers, cleanupInstanceBackups } from './src/snapshot-backup.mjs';
import { createNodeComponentJobHandlers, refreshDeliveryTemplateCatalog } from './src/node-components.mjs';
import { createAdminVmJobHandlers } from './src/admin-vm-creation.mjs';
import { NODE_DOWNLOAD_TYPES } from './src/node-images.mjs';
import { createStaticAssets } from './src/static-assets.mjs';
import { createInstanceTransferJobHandlers } from './src/instance-transfer.mjs';

const publicRoot = fileURLToPath(new URL('./public/', import.meta.url));
const assets = new Map([
  ['/admin.css', 'text/css'], ['/admin-cloud.svg', 'image/svg+xml'],
  ['/operations.js', 'text/javascript'], ['/app.js', 'text/javascript'], ['/app-core.js', 'text/javascript'], ['/app-home.js', 'text/javascript'], ['/app-customer.js', 'text/javascript'], ['/app-admin.js', 'text/javascript'], ['/app-router.js', 'text/javascript'], ['/style.css', 'text/css'], ['/api-docs.md', 'text/plain'],
  ['/console.html', 'text/html'], ['/console.js', 'text/javascript'], ['/console.css', 'text/css'],
  ['/terminal.html', 'text/html'], ['/terminal.js', 'text/javascript'], ['/remote-ui.js', 'text/javascript'],
  ['/disk-pricing.js', 'text/javascript'],
  ['/ui.js', 'text/javascript'], ['/catalog.js', 'text/javascript'], ['/nic-allocation.js', 'text/javascript'], ['/admin-nav.js', 'text/javascript'], ['/context.js', 'text/javascript'], ['/i18n.js', 'text/javascript'], ['/i18n-core.js', 'text/javascript'], ['/i18n-en.js', 'text/javascript'], ['/i18n-auto.js', 'text/javascript'],
]);
for (const name of [
  'AlmaLinux', 'Alpine', 'Arch', 'CentOS', 'Debian', 'Deepin', 'Fedora', 'FreeBSD', 'Kali', 'Linux',
  'LinuxMint', 'openSUSE', 'RedHat', 'Rocky', 'TencentOS-Server', 'Ubuntu', 'Windows',
]) {
  assets.set(`/cvm-os/${name}.png`, 'image/png');
}
const novncRoot = fileURLToPath(new URL('./node_modules/@novnc/novnc/', import.meta.url));
// 串口终端组件随项目依赖一起提供，不从外部网络加载。
const xtermAssets = new Map([
  ['/vendor/xterm/xterm.js', ['@xterm/xterm/lib/xterm.js', 'text/javascript']],
  ['/vendor/xterm/xterm.css', ['@xterm/xterm/css/xterm.css', 'text/css']],
  ['/vendor/xterm/addon-fit.js', ['@xterm/addon-fit/lib/addon-fit.js', 'text/javascript']],
]);
const apiDocs = fileURLToPath(new URL('./docs/api.md', import.meta.url));
const indexPath = resolve(publicRoot, 'index.html');
const escapeMeta = value => JSON.stringify(value).replace(/[&"<]/g, char => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;' })[char]);
export function createApp({
  secureCookie = process.env.IDC_SECURE_COOKIE === '1',
  trustProxy = process.env.TRUST_PROXY === '1',
  bootstrapAdmin = false,
  epay = createEpay(),
  email = createEmailService(),
  store,
  sessionStore = null,
  directPve = null,
  vault = null,
  vncBroker = new VncSessionBroker(),
  configCenter = null,
  reloadConfig = null,
  identity = createIdentityService(process.env)
} = {}) {
  if (!store) throw new Error('应用需要数据库状态存储');
  if (bootstrapAdmin) store.write(initializeAdmin);
  retireUpstreamJobs(store);
  const resolveDirectPve = () => typeof directPve === 'function' ? directPve() : directPve;
  const api = createApi(store, { secureCookie, trustProxy, epay, email, sessionStore, directPve: resolveDirectPve, vault, vncBroker, configCenter, reloadConfig, identity });
  const jobHandlers = {
    ...createInstanceReinstallJobHandlers({ store, directPve: resolveDirectPve, vault }),
    ...createProvisionJobHandlers({ store, directPve: resolveDirectPve, vault, email }),
    ...createSnapshotBackupJobHandlers({ store, directPve: resolveDirectPve, vault }),
    ...createNodeComponentJobHandlers({ store, vault, ikuaiFactory: node => createIkuaiClient(node, vault) }),
    ...createAdminVmJobHandlers({ store, vault, directPve: resolveDirectPve }),
    ...createInstanceTransferJobHandlers({ store, vault, directPve: resolveDirectPve, revokeConsole: id => vncBroker.revokeInstance(id) }),
  };
  const mail = createEmailWorker(store, email);
  mail.recover();
  const staticAssets = createStaticAssets();
  const handler = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' https://challenges.cloudflare.com https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-src 'self' https://challenges.cloudflare.com https://oauth.telegram.org; connect-src 'self' ws: wss: https://challenges.cloudflare.com; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { res.writeHead(400).end(); return; }
    if (url.pathname.startsWith('/api/')) return api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (xtermAssets.has(url.pathname)) {
      const [relative, type] = xtermAssets.get(url.pathname);
      try {
        await staticAssets.send(req, res, fileURLToPath(new URL('./node_modules/' + relative, import.meta.url)), type);
      } catch { res.writeHead(404).end(); }
      return;
    }
    if (url.pathname.startsWith('/vendor/novnc/')) {
      const path = url.pathname.slice('/vendor/novnc/'.length);
      if (!/^(?:core|vendor)\/(?:[\w-]+\/)*[\w.-]+\.js$/.test(path)) { res.writeHead(404).end(); return; }
      try {
        await staticAssets.send(req, res, resolve(novncRoot, path), 'text/javascript');
      } catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(); }
      return;
    }
    const asset = assets.get(url.pathname);
    try {
      if (asset) return await staticAssets.send(req, res, url.pathname === '/api-docs.md' ? apiDocs : resolve(publicRoot, url.pathname.slice(1)), asset);
      const shell = await staticAssets.read(indexPath);
      const { branding, authSettings } = store.read() || {};
      const authMeta = `<meta name="idc-auth-options" content="${escapeMeta(publicAuthOptions(authSettings))}">\n`;
      const brandMeta = branding ? `<meta name="idc-branding" content="${escapeMeta(branding)}">\n` : '';
      const data = shell.toString('utf8').replace('</head>', () => authMeta + brandMeta + '</head>');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(data) });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(500).end();
    }
  };
  return Object.assign(handler, { drainEmail: mail.drain, store, sessionStore, directPve: resolveDirectPve(), getDirectPve: resolveDirectPve, vault, vncBroker, epay, email, configCenter, reloadConfig, identity, jobHandlers, flush: () => store.flush?.() ?? Promise.resolve() });
}

export async function createProductionApp({ bootstrapAdmin = process.env.IDC_BOOTSTRAP_ADMIN !== '0', ...options } = {}) {
  const store = await openApplicationStore({ initializeFreshState: bootstrapAdmin ? initializeAdmin : undefined });
  const db = store.database;
  const sessionStore = createDatabaseSessionStore(db, { readState: store.read });
  const vault = createRuntimeVault();
  const configCenter = createConfigCenter(db, vault);
  await configCenter.applyToEnv();
  await migrateResourceSettings(store);
  const identity = createIdentityService(process.env);
  let directPve = createDirectPveDriver(process.env);
  const epay = createEpay(process.env);
  const email = createEmailService(process.env);
  const reloadConfig = async () => {
    await configCenter.applyToEnv();
    epay.reconfigure(process.env);
    email.reconfigure(process.env);
    identity.reconfigure(createIdentityService(process.env).config);
    directPve = createDirectPveDriver(process.env);
  };
  const app = createApp({ ...options, store, sessionStore, directPve: () => directPve, vault, epay, email, configCenter, reloadConfig, identity, trustProxy: () => process.env.TRUST_PROXY === '1' });
  app.database = db;
  app.store = store;
  app.sessionStore = sessionStore;
  app.vault = vault;
  app.configCenter = configCenter;
  app.reloadConfig = reloadConfig;
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4180);
  const host = process.env.HOST || '127.0.0.1';
  const app = await createProductionApp();
  const instanceDriver = (instance) => {
    const node = resolveInstanceNode(app.store.read(), instance);
    if (node) return createNodeDriver(node, app.vault);
    if (instance?.pve?.nodeId && instance.pve.nodeId !== 'direct') return null;
    return app.getDirectPve?.() ?? app.directPve;
  };
  const ikuaiFor = (nodeId) => {
    const node = (app.store.read().computeNodes || []).find((row) => row.id === nodeId);
    return node ? createIkuaiClient(node, app.vault) : null;
  };
  const singleFlight = fn => {
    let active;
    return () => active ||= Promise.resolve().then(fn).finally(() => { active = null; });
  };
  const lifecycleTick = singleFlight(tracked(app.store, '实例生命周期', 60000, async () => {
    runLifecycle(app.store, { email: app.email });
    await app.store.persist?.();
    return processLifecycleActions(app.store, {
      driverFor: instanceDriver, ikuaiFor,
      cleanupBackups: (instanceId, reason) => cleanupInstanceBackups({ store: app.store, directPve: app.getDirectPve?.() ?? app.directPve, vault: app.vault }, instanceId, { reason, lockHeld: true }),
      revokeConsole: instanceId => app.vncBroker.revokeInstance(instanceId),
    });
  }));
  // 到期自动续费：仅在实例显式开启 autoRenew 且进入续费窗口时从钱包扣款展期。
  const renewInterval = Math.max(60000, Number(process.env.AUTO_RENEW_INTERVAL_MS) || 21600000);
  const autoRenewTick = singleFlight(tracked(app.store, '自动续费', renewInterval, async () => {
    if (!autoRenewEnabled()) return { skipped: true };
    const summary = runAutoRenew(app.store, { email: app.email });
    if (summary.renewed) await app.store.persist?.();
    return summary;
  }));
  const running = new Map();
  let closing = false;
  const runInBackground = (fn, label) => {
    if (closing || running.has(fn)) return;
    const work = Promise.resolve().then(fn)
      .catch((error) => console.error(label, error.message))
      .finally(() => running.delete(fn));
    running.set(fn, work);
  };
  const drain = () => runInBackground(app.drainEmail, '[email]');
  const reconcile = singleFlight(() => reconcilePendingPayments(app.store, app.epay, { email: app.email }));
  const collectTraffic = singleFlight(tracked(app.store, '流量采集', 300000, () => collectPveTraffic(app.store, instanceDriver).then(lifecycleTick)));
  const refreshTemplates = async () => {
    await refreshDeliveryTemplateCatalog(app.store);
    await app.store.persist?.();
  };
  const syncTemplates = () => runInBackground(refreshTemplates, '[template catalog]');
  const timer = setInterval(drain, 3000).unref();
  const lifecycleTimer = setInterval(() => runInBackground(lifecycleTick, '[lifecycle]'), 60000).unref();
  // 节点监控：固定每 30 秒检查一次，各节点按自己的探测间隔决定是否到期。
  const nodeMonitorTick = singleFlight(() => runNodeMonitor(app.store, { email: app.email, vault: app.vault }));
  const nodeMonitorTimer = setInterval(() => runInBackground(nodeMonitorTick, '[node-monitor]'), 30000).unref();
  const dailyReconcileTick = singleFlight(tracked(app.store, '资金对账检查', 300000, () => runDailyReconcile(app.store, { email: app.email, epay: app.epay })));
  const dailyReconcileTimer = setInterval(() => runInBackground(dailyReconcileTick, '[daily-reconcile]'), 300000).unref();
  const autoRenewTimer = setInterval(() => runInBackground(autoRenewTick, '[auto-renew]'),
    renewInterval).unref();
  const opsTimers = [['虚拟机负载', monitorFleet], ['计划备份', scheduleBackups], ['事件投递', deliverEvents]].map(([name, fn]) => {
    const task = tracked(app.store, name, 60000, () => fn(app));
    runInBackground(task, name);
    return setInterval(() => runInBackground(task, name), 60000).unref();
  });
  const trafficTimer = setInterval(() => runInBackground(collectTraffic, '[traffic]'), 300000).unref();
  const jobWorker = startJobWorker(app.store, {
    ...app.jobHandlers,
    lifecycle_tick: async job => {
      const results = await lifecycleTick();
      if (job.targetType === 'order_refund' && app.store.read().orders.some(order =>
        order.id === Number(job.targetId) && order.refundStatus === 'processing')) {
        return { deferred: true, retryAfterMs: 60000, message: '等待退款销毁或钱包入账确认' };
      }
      return results;
    },
    traffic_collect: collectTraffic,
    epay_reconcile: reconcile,
  }, { matches: job => !NODE_DOWNLOAD_TYPES.has(job.type) });
  const downloadWorker = startJobWorker(app.store, app.jobHandlers, {
    workerId: `node-download-${process.pid}`,
    matches: job => NODE_DOWNLOAD_TYPES.has(job.type),
  });
  const epayTimer = setInterval(() => runInBackground(reconcile, '[epay reconcile]'), 300000).unref();
  const templateCatalogTimer = setInterval(syncTemplates, 15 * 60000).unref();
  syncTemplates();
  runInBackground(lifecycleTick, '[lifecycle]');
  runInBackground(autoRenewTick, '[auto-renew]');
  runInBackground(nodeMonitorTick, '[node-monitor]');
  runInBackground(dailyReconcileTick, '[daily-reconcile]');
  const server = createServer(app);
  const vncServer = attachVncWebSocket(server, { broker: app.vncBroker, sessionStore: app.sessionStore });
  server.listen(port, host, () => {
    console.log(`IDC 财务控制台 http://${host}:${port}`);
    console.log(`数据库：${app.database.driver}`);
    void drain();
  });

  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`收到 ${signal}，正在关闭...`);
    opsTimers.forEach(clearInterval);
    clearInterval(timer);
    clearInterval(lifecycleTimer);
    clearInterval(trafficTimer);
    clearInterval(epayTimer);
    clearInterval(templateCatalogTimer);
    clearInterval(autoRenewTimer);
    clearInterval(nodeMonitorTimer);
    clearInterval(dailyReconcileTimer);
    const httpClosed = new Promise((resolveClose) => server.close(resolveClose));
    vncServer.close();
    for (const client of vncServer.clients) client.terminate();
    try {
      await Promise.all([httpClosed, jobWorker.stop(), downloadWorker.stop(), ...running.values()]);
      await app.store.close();
    } catch (error) {
      console.error('[shutdown]', error.code || error.message);
      process.exitCode = 1;
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

