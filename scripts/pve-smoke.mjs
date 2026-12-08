import process from 'node:process';
import { PveDriver } from '../src/compute/pve-driver.mjs';

const required = ['PVE_ENDPOINT', 'PVE_USER'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`缺少环境变量：${missing.join(', ')}`);
  console.error('示例：PVE_ENDPOINT=https://pve.example.com:8006 PVE_USER=root@pam PVE_PASSWORD=... npm run pve:smoke');
  process.exit(2);
}
if (process.env.PVE_E2E !== '1') {
  console.error('默认只做配置检查。确认创建并销毁一次性 VM 时设置 PVE_E2E=1。');
  process.exit(2);
}
const nodeName = process.env.PVE_NODE || 'pve';
const storage = process.env.PVE_STORAGE || 'local-lvm';
const bridge = process.env.PVE_BRIDGE || 'vmbr0';
const importFrom = process.env.PVE_IMPORT_FROM || '/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img';
const ipconfig0 = process.env.PVE_TEST_IPCONFIG0 || 'ip=dhcp';
const password = process.env.PVE_TEST_PASSWORD || `Idc-${Date.now().toString(36)}-Temp!`;
const driver = new PveDriver({
  nodeId: 'pve-smoke', nodeName, storage, defaultBridge: bridge,
  endpoint: process.env.PVE_ENDPOINT,
  username: process.env.PVE_USER,
  password: process.env.PVE_PASSWORD,
  apiToken: process.env.PVE_API_TOKEN,
  tlsVerify: process.env.PVE_TLS_VERIFY !== '0',
  timeoutMs: 30000,
});
let vmid = '';
try {
  const before = await driver.listVms();
  vmid = process.env.PVE_TEST_VMID || await driver.nextVmId();
  if (before.some((vm) => vm.vmid === vmid)) throw new Error(`VMID ${vmid} 已被占用`);
  console.log(`创建一次性 VM ${vmid} ...`);
  await driver.create({
    vmid, name: `idc-smoke-${Date.now().toString(36)}`, cores: 1, memoryMB: 1024, diskGB: 10,
    importFrom, cloudUser: 'ubuntu', password, ipconfig0,
    cloudInitCustom: process.env.PVE_CICUSTOM || undefined,
  });
  const config = await driver.config(vmid);
  console.log('配置摘要', { scsi0: config.scsi0, net0: config.net0, ide2: config.ide2, ipconfig0: config.ipconfig0, cicustom: config.cicustom });
  const started = await driver.start(vmid);
  console.log('启动状态', started.status);
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const status = await driver.status(vmid);
  console.log('运行状态', { status: status.status, qmpstatus: status.qmpstatus, uptime: status.uptime });
  const vnc = await driver.vnc(vmid);
  console.log('VNC 代理', { port: vnc.port, hasTicket: Boolean(vnc.ticket), hasCert: Boolean(vnc.cert) });
  await driver.stop(vmid);
  console.log('已停止');
} catch (error) {
  console.error('PVE smoke 失败：', error.code || error.message);
  process.exitCode = 1;
} finally {
  if (vmid) {
    try {
      const current = (await driver.listVms()).find((vm) => vm.vmid === vmid);
      if (current && current.status !== 'stopped') await driver.stop(vmid);
      if (current) await driver.destroy(vmid);
      console.log(`已清理 VM ${vmid}`);
    } catch (error) {
      console.error(`清理 VM ${vmid} 失败：`, error.code || error.message);
      process.exitCode = 1;
    }
  }
}
