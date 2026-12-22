import { randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { addRow, log, now } from './store.mjs';
import { addPendingJob, queueWebsites } from './jobs.mjs';
import { createNodeDriver, resolveInstanceNode } from './node-management.mjs';
import { confirmedTemplate, prepareDeliveryTemplate, resolveDeliveryTemplate } from './template-delivery.mjs';
import { extractPveVmSpecs, hasPveCloudInit, pveBandwidthNicSlots, pveVmDisks } from './compute/pve-driver.mjs';
import { guestFamily, guestUsername } from './windows-release-templates.mjs';
import { cleanupInstanceBackups, instanceBusy, withInstanceLock } from './snapshot-backup.mjs';
import { sameVmBinding, verifyVmBinding } from './instance-guard.mjs';
import { applyPveSecurityGroup } from './firewall.mjs';
import { instanceDiskIoLimits } from './disk-io.mjs';
import { EXHAUSTED_TRAFFIC_MBPS, trafficExhausted, trafficNicLimits } from './traffic-policy.mjs';
import { canonicalIpAddress } from './ipam.mjs';
import { isLegacyUpstreamInstance } from './refunds.mjs';

export const INSTANCE_TRANSFER_JOB = 'instance_transfer_reprovision';
export const TRANSFER_LIFECYCLE = 'transfer_reprovision';
const fail = (code, message) => Object.assign(new Error(message), { status: 409, code, retryable: false });
const busy = () => fail('INSTANCE_BUSY', '实例还有操作正在处理，请等待完成后再转移');
const unsafe = () => fail('TRANSFER_VM_UNCONFIRMED', '无法确认虚拟机身份、配置或运行状态');
const reviewMessage = '节点操作结果待核对，请联系管理员';
const powerState = (driver, vmid) => driver.status(vmid).then(result => result?.status);
const activeTransfer = row => ['processing', 'review'].includes(row.status);
export const canConfirmTransfer = row => row?.status === 'review'
  && Boolean(row.work?.createSubmitted || row.work?.cleanupStarted || row.work?.destroySubmitted || row.work?.rollbackPending);
const vmIdText = value => String(value || '');
const supportedStatus = status => ['active', 'running', 'stopped'].includes(status);

export function transferBlocker(db, instance, ownJob = false) {
  if (instance.productId === 0 && instance.pve?.vmid) {
    return fail('TRANSFER_PRODUCTLESS', '独立管理虚拟机只能由管理员撤销归属后重新认领');
  }
  if (!(instance.productId > 0) || instance.kind !== 'cloud' || isLegacyUpstreamInstance(instance)
    || !instance.pve?.vmid || !instance.pve.identity || !instance.image) {
    return fail('TRANSFER_PVE_REQUIRED', '仅已核验节点身份并关联商品和系统镜像的 PVE 实例支持转移');
  }
  if (!supportedStatus(instance.status) || instance.recordRemovedAt || instance.deletionLocked === true
    || (instance.expiresAt && Date.parse(instance.expiresAt) <= Date.now())) {
    return fail('TRANSFER_INSTANCE_UNAVAILABLE', '当前实例状态或销毁保护设置不允许转移');
  }
  if (instance.options?.dataDisk > 0 || instance.pve.dataDiskSlot) {
    return fail('TRANSFER_DATA_DISK_UNSUPPORTED', '带数据盘的实例暂不支持转移，请先移除数据盘');
  }
  if ((instance.lifecycleAction && !(ownJob && instance.lifecycleAction === TRANSFER_LIFECYCLE))
    || instance.pendingBillingChange || instance.pendingNetworkChange || instance.rescueMode || instance.rescuePlan
    || db.orders.some(order => (order.instanceIds?.includes(instance.id) || order.id === instance.orderId)
      && ['unpaid', 'pending', 'provisioning'].includes(order.status)
      || order.refundStatus === 'processing' && (order.instanceIds?.includes(instance.id) || order.refundPlan?.instanceIds?.includes(instance.id)))
    || db.asyncJobs.some(job => job.type === 'instance_nat_sync' && Number(job.targetId) === instance.id
      && ['pending', 'running'].includes(job.status))) return busy();
  return null;
}

export function assertTransferEligible(store, db, instance) {
  const blocker = transferBlocker(db, instance);
  if (blocker) throw blocker;
  if (instanceBusy(store, instance.id)) throw busy();
}

export function publicTransfer(row) {
  const { id, userId, recipientId, instanceId, name, mode, status, phase, error, createdAt, updatedAt, processedAt } = row;
  return { id, userId, recipientId, instanceId, name, mode: mode || 'legacy', status, phase, error, createdAt, updatedAt, processedAt };
}

export function transferReservesVm(db, nodeId, vmid) {
  return db.transfers.some(row => activeTransfer(row) && row.work?.nodeId === nodeId
    && [row.work.newVmid, row.work.cloneTemplateVmid].includes(String(vmid)));
}

export function transferBlocksNode(db, nodeId) {
  return db.transfers.some(row => activeTransfer(row) && row.nodeId === nodeId);
}

export function queueInstanceTransfer(db, instance, recipient, actorId, existing) {
  const row = existing || addRow(db, 'transfers', {
    userId: instance.userId, recipientId: recipient.id, instanceId: instance.id, name: instance.name,
  });
  Object.assign(row, {
    mode: 'rebuild', status: 'processing', phase: 'queued', actorId, updatedAt: now(),
    source: { ...instance.pve },
    nodeId: resolveInstanceNode(db, instance)?.id || instance.pve.nodeId || 'direct',
  });
  Object.assign(instance, { lifecycleAction: TRANSFER_LIFECYCLE, lifecycleActionAt: now(), lifecycleError: '', lifecycleAttempts: 0 });
  for (const site of db.websites || []) {
    if (site.instanceId !== instance.id) continue;
    site.generation++;
    site.status = 'pending';
    queueWebsites(db, site.gatewayId);
  }
  const job = addPendingJob(db, {
    type: INSTANCE_TRANSFER_JOB, targetType: 'instance', targetId: String(instance.id),
    payload: { transferId: row.id, instanceId: instance.id },
  });
  row.jobId = job.id;
  return row;
}

function assertSingleSystemDisk(config) {
  const disks = pveVmDisks(config);
  if (disks.length !== 1 || Object.keys(config).some(key => /^(?:unused|virtiofs|hostpci|usb)\d+$/.test(key))) {
    throw fail('TRANSFER_DATA_DISK_UNSUPPORTED', '带数据盘或额外挂载的实例暂不支持转移');
  }
}

function replacementOptions(instance, config, template, node, work, password) {
  const live = extractPveVmSpecs(config);
  const product = instance.product || {};
  const [first, second] = live.nics;
  const cloudAddresses = new Set([config.ipconfig0, config.ipconfig1].flatMap(value => String(value || '').split(','))
    .filter(value => /^ip6?=/.test(value)).map(value => canonicalIpAddress(value.split('=')[1].split('/')[0])));
  const assigned = [...(instance.ipv4Addresses || []), ...(instance.ipv6Addresses || []), instance.ipv4, instance.ipv6, instance.ip]
    .filter(isIP).map(canonicalIpAddress);
  if (!first?.bridge || first.slot !== 'net0' || live.nics.length > 2 || (second && (second.slot !== 'net1' || !second.bridge))
    || assigned.some(ip => !cloudAddresses.has(ip)) || /(?:^|,)network=/.test(config.cicustom || '')) {
    throw fail('TRANSFER_NETWORK_UNSUPPORTED', '现有网络地址无法从节点配置完整重建，请联系管理员');
  }
  const family = guestFamily(template);
  const plan = product.bandwidth ?? live.bandwidthMbps ?? 0;
  return {
    vmid: work.newVmid, vmIdentity: work.newIdentity, name: config.name || instance.pve.name || 'cloud-' + work.newVmid,
    templateVmid: work.cloneTemplateVmid, guestOsFamily: family, password, cleanTemplateClone: true,
    cores: Number(config.cores || instance.spec?.cpu || product.cpu || live.cpus), sockets: Number(config.sockets || 1),
    memoryMB: Number(config.memory || Number(instance.spec?.memory || product.memory || live.memoryGB) * 1024),
    diskGB: Math.ceil(Math.max(Number(instance.spec?.disk || product.disk || 0), live.diskGB)),
    diskIoLimits: instanceDiskIoLimits(instance),
    cpuUnits: config.cpuunits, cpuLimit: config.cpulimit,
    networkConfig: config.net0, ipconfig0: config.ipconfig0,
    ...(second && { networkConfig1: config.net1, ipconfig1: config.ipconfig1 }),
    nameserver: config.nameserver || node?.pve?.nameserver, searchdomain: config.searchdomain,
    bandwidthMbps: trafficExhausted(instance) ? EXHAUSTED_TRAFFIC_MBPS : plan,
    nicBandwidthAllocation: trafficNicLimits(instance, pveBandwidthNicSlots(config), null, plan),
  };
}

function assertReplacementNetwork(source, replacement) {
  const properties = (value, ignored = '') => String(value || '').split(',')
    .filter(part => part && (!ignored || !part.startsWith(ignored))).sort().join(',');
  const network = config => Object.keys(config).filter(key => /^(?:net|ipconfig)\d+$/.test(key) && config[key])
    .sort().map(key => [key, properties(config[key], key.startsWith('net') ? 'rate=' : '')]);
  if (JSON.stringify(network(source)) !== JSON.stringify(network(replacement))) throw unsafe();
}

function completeTransfer(db, transfer, instance, recipient, work) {
  const timestamp = now();
  for (const change of db.ipChanges) {
    if (change.instanceId === instance.id && change.status === 'pending') Object.assign(change, { status: 'cancelled', processedAt: timestamp });
  }
  const group = db.groups.find(row => row.id === instance.securityGroupId && row.userId === transfer.userId);
  if (group) {
    const replacement = addRow(db, 'groups', {
      userId: recipient.id, name: group.name, description: group.description || '', rules: structuredClone(group.rules || []),
    });
    instance.securityGroupId = replacement.id;
    if (instance.options?.securityGroupId) instance.options.securityGroupId = replacement.id;
  }
  for (const rule of db.natRules) if (rule.instanceId === instance.id) rule.userId = recipient.id;
  db.websites = (db.websites || []).filter(site => site.instanceId !== instance.id);
  db.instanceSnapshots = db.instanceSnapshots.filter(row => row.instanceId !== instance.id);
  db.instanceBackups = db.instanceBackups.filter(row => row.instanceId !== instance.id);
  Object.assign(instance, {
    userId: recipient.id, autoRenew: false, autoTrafficPurchase: false, trafficPurchaseError: '',
    status: 'running', lifecycleAction: '', lifecycleActionAt: '', lifecycleError: '', lifecycleAttempts: 0,
    pve: { ...instance.pve, vmid: work.newVmid, nodeId: work.nodeId, identity: work.newIdentity, checkedAt: timestamp, startedAt: timestamp },
    externalId: work.newVmid, initialUser: guestUsername(work.family), guestOsFamily: work.family,
    initialPasswordEnc: work.passwordEnc, rootPasswordSet: true, lastRawIn: 0, lastRawOut: 0, updatedAt: timestamp,
    ...(work.firewall || {}),
  });
  const details = { instanceId: instance.id, transferId: transfer.id, previousOwnerId: transfer.userId, recipientId: recipient.id };
  log(db, { id: transfer.userId }, `实例 #${instance.id} 已重建并转出`, details);
  log(db, recipient, `实例 #${instance.id} 已重建并转入您的账户`, { ...details, customerCopy: true });
  Object.assign(transfer, { status: 'accepted', phase: 'completed', processedAt: timestamp, updatedAt: timestamp, result: { oldVmid: transfer.source.vmid, newVmid: work.newVmid, nodeId: work.nodeId } });
  delete transfer.work;
  delete transfer.recheckRequested;
}

export function createInstanceTransferJobHandlers({ store, directPve, vault, driverFactory = createNodeDriver, revokeConsole, transferFactory } = {}) {
  const find = id => store.read().transfers.find(row => row.id === id);

  async function run(job) {
    const id = job.payload.transferId;
    const initial = find(id);
    if (initial?.status !== 'processing' || initial.jobId !== job.id) return { skipped: true };
    return withInstanceLock(store, initial.instanceId, () => execute(job, id), { ignoreJobId: job.id });
  }

  async function execute(job, id) {
    const transfer = find(id);
    if (transfer?.status !== 'processing') return { skipped: true };
    let work = transfer.work || {};
    const state = store.read();
    const instance = state.instances.find(row => row.id === transfer.instanceId);
    const recipient = state.users.find(row => row.id === transfer.recipientId);
    const node = instance && resolveInstanceNode(state, instance);
    const oldVmid = String(transfer.source?.vmid || '');
    let driver;

    async function save(phase, fields = {}) {
      work = { ...work, ...fields };
      store.write(db => Object.assign(db.transfers.find(row => row.id === id), { phase, work, updatedAt: now() }));
      await store.persist?.();
    }
    const old = allowMissing => verifyVmBinding(store.read(), instance, driver, { allowMissing });
    const replacement = allowMissing => verifyVmBinding(store.read(), {
      id: -id, pve: { vmid: work.newVmid, identity: work.newIdentity, nodeId: work.nodeId, node: instance.pve.node },
    }, driver, { allowMissing });

    try {
      if (!instance || instance.userId !== transfer.userId || !sameVmBinding(instance, { node: instance.node, pve: transfer.source })
        || instance.lifecycleAction !== TRANSFER_LIFECYCLE || !recipient) throw unsafe();
      const blocker = transferBlocker(state, instance, true);
      if (!vault) throw fail('VAULT_UNAVAILABLE', '无法安全保存新登录凭据');
      if (node?.enabled === false || (!node && instance.pve.nodeId && instance.pve.nodeId !== 'direct')) throw unsafe();
      driver = node ? driverFactory(node, vault) : typeof directPve === 'function' ? directPve() : directPve;
      if (!driver?.confirmVmAbsent || !driver?.configure || !driver?.agentSetPassword) throw fail('TRANSFER_DRIVER_UNAVAILABLE', '节点驱动不支持安全重建');
      const nodeId = node?.id || 'direct';
      if (transfer.nodeId !== nodeId || (work.nodeId && work.nodeId !== nodeId)) throw unsafe();

      if (work.rollbackPending || (work.createSubmitted && !work.created)) {
        // Do not adopt or delete a potentially incomplete clone. The
        // administrator first checks PVE and removes it if necessary.
        if (!transfer.recheckRequested) throw unsafe();
        await old(false);
        if (await replacement(true)) throw unsafe();
        await driver.confirmVmAbsent(work.newVmid);
        if (work.switchStarted) await restoreSource();
        work = {};
        throw fail('TRANSFER_REBUILD_CANCELLED', '已确认新机不存在，实例转移已结束，可重新发起');
      }
      if (!work.switchStarted && blocker) throw blocker;
      if (recipient.disabled && !work.cleanupStarted && !work.destroySubmitted) throw fail('TRANSFER_RECIPIENT_INVALID', '接收账户不可用');
      // The replacement reuses the source IP. Wait for a confirmed snapshot without the old owner's routes.
      const pending = (state.websites || []).filter(site => site.instanceId === instance.id
        && !['offline', 'blocked', 'stopped'].includes(site.status));
      if (pending.length || state.ipAddresses.some(entry => entry.instanceId === instance.id && entry.websiteGatewayId)) {
        if (!pending.some(site => state.asyncJobs.some(row => row.type === 'website_sync' && row.targetId === String(site.gatewayId)
            && ['pending', 'running'].includes(row.status)))) throw fail('TRANSFER_GATEWAY_UNCONFIRMED', '旧网站路由清理未确认，请检查网关后重试');
        return { deferred: true, retryAfterMs: 5000, message: '等待旧网站路由下线' };
      }
      if (!work.created) {
        const config = await old(false);
        assertSingleSystemDisk(config);
        if (config.lock) throw busy();
        const product = instance.product || {};
        const order = state.orders.find(row => row.id === instance.orderId);
        const pinned = order?.image === instance.image ? order.templateSelection : undefined;
        const source = resolveDeliveryTemplate(state, { image: instance.image, product, node, pinned, pinnedAt: order?.createdAt });
        const prepared = node ? await prepareDeliveryTemplate(store, job, node, driver, source) : source;
        if (prepared.deferred) {
          await save('preparing_template');
          return prepared;
        }
        const cloneTemplateVmid = vmIdText(prepared.templateVmid);
        if (!cloneTemplateVmid || cloneTemplateVmid === oldVmid || !await confirmedTemplate(driver, cloneTemplateVmid)) {
          throw fail('TRANSFER_TEMPLATE_UNAVAILABLE', '所选系统没有可用于重建的节点模板');
        }
        const template = await driver.config(cloneTemplateVmid);
        if (Number(template.template) !== 1 || !hasPveCloudInit(template) || template.lock || Number(template.onboot) || template.hookscript || template.args
          || (instance.guestOsFamily && guestFamily(template) !== instance.guestOsFamily)
          || (config.ostype && guestFamily(template) !== guestFamily(config))) throw unsafe();
        assertSingleSystemDisk(template);
        const newVmid = vmIdText(await driver.nextVmId());
        if (!/^[1-9]\d{2,8}$/.test(newVmid) || [oldVmid, cloneTemplateVmid].includes(newVmid)) throw unsafe();
        const password = 'Idc#' + randomBytes(18).toString('base64url') + '9a';
        await save('creating', { nodeId, newVmid, newIdentity: randomUUID(), cloneTemplateVmid, family: guestFamily(template), passwordEnc: vault.encrypt(password) });
        if (await replacement(true)) throw unsafe();
        await driver.confirmVmAbsent(newVmid);
        if (!await confirmedTemplate(driver, cloneTemplateVmid)) throw unsafe();
        const options = replacementOptions(instance, config, template, node, work, password);
        await save('creating', { createSubmitted: true });
        let created;
        try { created = await driver.create(options); }
        catch { throw fail('TRANSFER_CREATE_FAILED', '节点未确认新虚拟机创建完成'); }
        if (vmIdText(created?.vmid) !== newVmid) throw unsafe();
        const newConfig = await replacement(false);
        assertReplacementNetwork(config, newConfig);
        assertSingleSystemDisk(newConfig);
        if (!hasPveCloudInit(newConfig) || !newConfig.cipassword || newConfig.sshkeys || newConfig.cicustom || Number(newConfig.onboot)
          || await powerState(driver, newVmid) !== 'stopped') throw unsafe();
        await save('creating', { created: true, cloneTemplateVmid: '' });
      }

      if (!work.switchStarted) {
        const config = await old(false);
        const status = await driver.status(oldVmid);
        const oldPower = status?.status;
        if (Number(status?.ha?.managed)) throw fail('TRANSFER_HA_UNSUPPORTED', '高可用托管的虚拟机暂不支持转移');
        if (!['running', 'stopped'].includes(oldPower) || config.lock || await powerState(driver, work.newVmid) !== 'stopped') throw unsafe();
        const group = state.groups.find(row => row.id === instance.securityGroupId && row.userId === instance.userId);
        if (instance.securityGroupId && !group) throw unsafe();
        assertReplacementNetwork(config, await replacement(false));
        const firewall = group ? await applyPveSecurityGroup(driver, work.newVmid, group, { preserveNicSettings: true }) : null;
        await save('switching', { switchStarted: true, oldWasRunning: oldPower === 'running', oldOnboot: config.onboot, firewall });
      }

      if (!work.destroySubmitted) {
        const config = await old(false);
        assertReplacementNetwork(config, await replacement(false));
        revokeConsole?.(instance.id);
        if (Number(config.onboot)) await driver.configure(oldVmid, { onboot: 0, ...(config.digest && { digest: config.digest }) });
        const status = await powerState(driver, oldVmid);
        if (status === 'running' && !work.newStarted) {
          await old(false);
          await driver.stop(oldVmid);
        }
        if (await powerState(driver, oldVmid) !== 'stopped' || Number((await old(false)).onboot)) throw unsafe();
        await replacement(false);
        if (await powerState(driver, work.newVmid) !== 'running') await driver.start(work.newVmid);
        if (await powerState(driver, work.newVmid) !== 'running') throw unsafe();
        if (!work.newStarted) await save('switching', { newStarted: true });

        if (!work.passwordConfirmed) {
          const password = vault.decrypt(work.passwordEnc);
          try { await driver.agentSetPassword(work.newVmid, guestUsername(work.family), password); }
          catch {
            const deadline = work.passwordDeadline || Date.now() + 300000;
            if (Date.now() >= deadline) throw fail('TRANSFER_PASSWORD_UNCONFIRMED', '未确认新系统密码已生效');
            if (!work.passwordDeadline) await save('switching', { passwordDeadline: deadline });
            return { deferred: true, retryAfterMs: 15000, message: '等待新系统确认登录密码' };
          }
          await save('switching', { passwordConfirmed: true });
        }
        assertReplacementNetwork(await old(false), await replacement(false));
        if (!work.cleanupStarted) await save('cleaning', { cleanupStarted: true });
        for (const snapshot of await driver.listSnapshots(oldVmid)) {
          await old(false);
          await driver.deleteSnapshot(oldVmid, snapshot.name);
          store.write(db => { db.instanceSnapshots = db.instanceSnapshots.filter(row => row.instanceId !== instance.id || row.snapName !== snapshot.name); });
        }
        if ((await driver.listSnapshots(oldVmid)).length) throw fail('TRANSFER_SNAPSHOT_CLEANUP_FAILED', '旧虚拟机快照未清理完成');
        const cleanup = await cleanupInstanceBackups({ store, vault, directPve, driverFactory, transferFactory }, instance.id,
          { reason: 'transfer', forceDelete: true, lockHeld: true });
        if (cleanup.errors.length) throw fail('TRANSFER_BACKUP_CLEANUP_FAILED', '旧备份清理未完成');
        assertReplacementNetwork(await old(false), await replacement(false));
        if (await powerState(driver, work.newVmid) !== 'running' || await powerState(driver, oldVmid) !== 'stopped') throw unsafe();
        await old(false);
        await save('deleting', { destroySubmitted: true });
        await old(false);
        await driver.destroy(oldVmid);
      }

      if (await old(true)) throw unsafe();
      await driver.confirmVmAbsent(oldVmid);
      const config = await replacement(false);
      if (await powerState(driver, work.newVmid) === 'stopped') await driver.start(work.newVmid);
      if (await powerState(driver, work.newVmid) !== 'running') throw unsafe();
      if (Number(work.oldOnboot) && !Number(config.onboot)) {
        await driver.configure(work.newVmid, { onboot: 1, ...(config.digest && { digest: config.digest }) });
      }
      return store.write(db => {
        const current = db.transfers.find(row => row.id === id);
        const target = db.instances.find(row => row.id === instance.id);
        const owner = db.users.find(row => row.id === transfer.recipientId);
        if (!owner || current.status !== 'processing' || target?.userId !== transfer.userId
          || !sameVmBinding(target, instance) || target.lifecycleAction !== TRANSFER_LIFECYCLE) throw unsafe();
        completeTransfer(db, current, target, owner, work);
        return current.result;
      });
    } catch (error) {
      let review = Boolean(work.destroySubmitted || work.cleanupStarted || work.rollbackPending || (work.createSubmitted && !work.created));
      if (!review && work.created) {
        try {
          await save('rolling_back', { rollbackPending: true });
          if (await replacement(true)) {
            if (await powerState(driver, work.newVmid) === 'running') await driver.stop(work.newVmid);
            if (await powerState(driver, work.newVmid) !== 'stopped') throw unsafe();
            await replacement(false);
            await driver.destroy(work.newVmid);
          }
          await driver.confirmVmAbsent(work.newVmid);
          if (work.switchStarted) await restoreSource();
        } catch { review = true; }
      }
      const message = review ? reviewMessage : error.retryable === false ? error.message : '实例重建失败，请联系管理员';
      store.write(db => {
        const row = db.transfers.find(item => item.id === id);
        const target = db.instances.find(item => item.id === transfer.instanceId);
        Object.assign(row, { status: review ? 'review' : 'failed', error: message, updatedAt: now() });
        delete row.recheckRequested;
        if (!review) {
          delete row.work;
          row.phase = 'failed';
          if (target?.lifecycleAction === TRANSFER_LIFECYCLE) Object.assign(target, { lifecycleAction: '', lifecycleActionAt: '', lifecycleError: message, updatedAt: now() });
          for (const site of db.websites || []) if (site.instanceId === transfer.instanceId) queueWebsites(db, site.gatewayId);
        }
      });
      throw fail('TRANSFER_FAILED', message);
    }

    async function restoreSource() {
      const config = await old(false);
      if (Number(work.oldOnboot) && !Number(config.onboot)) {
        await driver.configure(oldVmid, { onboot: 1, ...(config.digest && { digest: config.digest }) });
      }
      if (work.oldWasRunning && await powerState(driver, oldVmid) !== 'running') {
        await old(false);
        await driver.start(oldVmid);
        if (await powerState(driver, oldVmid) !== 'running') throw unsafe();
      }
    }
  }

  return { [INSTANCE_TRANSFER_JOB]: run };
}
