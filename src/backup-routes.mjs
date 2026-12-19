import { templateJobInUse, templateNodeScope } from './template-delivery.mjs';
import { VM_CREATE_JOB } from './admin-vm-creation.mjs';
import { INSTANCE_TRANSFER_JOB, TRANSFER_LIFECYCLE } from './instance-transfer.mjs';
import { runMultipartTemplate } from './multipart-template-import.mjs';
import { createNodeTransfer, readSshHostFingerprint, testSshConnection } from './node-ssh.mjs';
import { createIkuaiClient, createNodeDriver, nodeBackupCredentials, normalizeComputeNode, normalizeIkuaiEndpoint } from './node-management.mjs';
import { IKuaiClient } from './ikuai.mjs';
import {
  cancelInstanceTask, createAndEnqueueBackup, createSnapshot, deleteSnapshot, enqueueBackup, enqueueSnapshotOperation,
  forcePauseBackupUpload, instanceBusy, listInstanceTasks, listSnapshots, publicBackup,
  recordInstanceTaskCancellation, resolveBackupLimit, resolveInstanceNode, resolveSnapshotLimit, rollbackSnapshot,
} from './snapshot-backup.mjs';
import { cancelJob } from './jobs.mjs';
import { handleProvisionCancellation, isProvisionJob } from './provisioning.mjs';

export function registerBackupRoutes(addRoute, helpers) {
  const { notFound, fail, text, log, now, instanceForActor, canManageInstanceAsOperator, adminCheckoutOwner } = helpers;

  const instanceFor = (c) => instanceForActor(c.db, c.params.id, c.user);
  const instanceBackups = (c, instance) => (c.db.instanceBackups || []).filter(row =>
    row.instanceId === instance.id && (canManageInstanceAsOperator(instance, c.user) || row.userId === c.user.id));
  const backupList = (c, instance) => {
    const node = resolveInstanceNode(c.db, instance);
    return {
      maxBackups: resolveBackupLimit(node, instance, c.db),
      storageMode: node?.backup?.storageMode || 'local',
      backups: instanceBackups(c, instance).map(publicBackup),
    };
  };
  const backupFor = (c) => {
    const instance = instanceFor(c);
    if (c.req.method !== 'GET') requireTransferIdle(instance);
    const row = instanceBackups(c, instance).find(item => item.id === c.params.backupId);
    if (!row) notFound();
    return row;
  };
  const backupContext = (c) => ({ store: c.store, vault: c.vault, directPve: c.directPve });
  const backupAdmin = (c) => {
    const row = (c.db.instanceBackups || []).find((item) => item.id === c.params.id);
    if (!row) notFound();
    if (c.req.method !== 'GET') requireTransferIdle(c.db.instances.find(instance => instance.id === row.instanceId));
    return row;
  };
  const requireTransferIdle = instance => {
    if (instance?.lifecycleAction === TRANSFER_LIFECYCLE) throw fail(409, 'INSTANCE_BUSY', '实例转移正在处理或待核对');
  };
  const retryBackup = (c, backup) => {
    if (!['failed', 'paused'].includes(backup.status)) throw fail(409, 'BACKUP_NOT_RETRYABLE', '仅失败或已暂停的备份可以重试');
    const type = ['backup_restore', 'backup_delete'].includes(backup.lastOperation) ? backup.lastOperation
      : backup.storageMode === 'local_staging_cloud' && backup.localVolid ? 'backup_upload' : 'backup_create';
    const job = enqueueBackup(c.store, backup.id, type);
    return { backup: publicBackup(c.store.read().instanceBackups.find(row => row.id === backup.id)), job };
  };

  addRoute('GET', '/instances/:id/snapshots', 'customer', '无 → { snapshots }', async (c) => {
    const instance = instanceFor(c);
    const node = resolveInstanceNode(c.db, instance);
    const maxSnapshots = resolveSnapshotLimit(node, instance, c.db);
    return { maxSnapshots, snapshots: await listSnapshots(backupContext(c), instance) };
  });
  addRoute('POST', '/instances/:id/snapshots', 'customer', '{ name, description?, vmstate? } → Snapshot|{ queued, job }', async (c) => {
    const instance = instanceFor(c);
    requireTransferIdle(instance);
    const payload = {
      name: text(c.body.name, 'name', 1, 40),
      description: text(c.body.description ?? '', 'description', 0, 300),
      vmstate: c.body.vmstate === true,
    };
    if (instanceBusy(c.store, instance.id)) {
      const job = enqueueSnapshotOperation(c.store, { type: 'snapshot_create', instance, user: c.user, payload });
      c.write(db => log(db, c.user, `实例 #${instance.id} 快照创建已自动加入队列 (任务 #${job.id})`, { instanceId: instance.id }));
      return { queued: true, job };
    }
    return createSnapshot({ ...backupContext(c), user: c.user }, instance, payload);
  });
  addRoute('POST', '/instances/:id/snapshots/:snapName/rollback', 'customer', '{} → { rolledBack }|{ queued, job }', async (c) => {
    const instance = instanceFor(c);
    requireTransferIdle(instance);
    if (instanceBusy(c.store, instance.id)) {
      const job = enqueueSnapshotOperation(c.store, { type: 'snapshot_rollback', instance, user: c.user, payload: { snapName: c.params.snapName } });
      c.write(db => log(db, c.user, `实例 #${instance.id} 快照回滚已自动加入队列 (任务 #${job.id})`, { instanceId: instance.id }));
      return { queued: true, job };
    }
    return rollbackSnapshot({ ...backupContext(c), user: c.user }, instance, c.params.snapName);
  });
  addRoute('DELETE', '/instances/:id/snapshots/:snapName', 'customer', '路径 snapName → { deleted }|{ queued, job }', async (c) => {
    const instance = instanceFor(c);
    requireTransferIdle(instance);
    if (instanceBusy(c.store, instance.id)) {
      const job = enqueueSnapshotOperation(c.store, { type: 'snapshot_delete', instance, user: c.user, payload: { snapName: c.params.snapName } });
      c.write(db => log(db, c.user, `实例 #${instance.id} 快照删除已自动加入队列 (任务 #${job.id})`, { instanceId: instance.id }));
      return { queued: true, job };
    }
    return deleteSnapshot({ ...backupContext(c), user: c.user }, instance, c.params.snapName);
  });

  addRoute('GET', '/instances/:id/tasks', 'customer', 'includeBackups?, page?, pageSize? → { tasks, pagination?, activeTasks?, backups?, maxBackups?, storageMode? }', (c) => {
    const instance = instanceFor(c);
    const params = c.url.searchParams;
    const includeBackups = params.get('includeBackups') === '1';
    const paged = params.has('page') || params.has('pageSize');
    const result = listInstanceTasks(c.store, instance.id, {
      db: c.db, includeAllActive: includeBackups,
      paginate: paged ? jobs => helpers.historyPage(jobs, params) : null,
    });
    return { ...(paged ? result : { tasks: result }), ...(includeBackups && backupList(c, instance)) };
  });
  addRoute('POST', '/instances/:id/tasks/:jobId/cancel', 'customer', '{} → { task }', (c) => {
    const instance = instanceFor(c);
    const task = cancelInstanceTask(c.store, instance.id, c.params.jobId, c.user);
    return { task };
  });

  addRoute('GET', '/instances/:id/backups', 'customer', '无 → { backups }', (c) => backupList(c, instanceFor(c)));
  addRoute('POST', '/instances/:id/backups', 'customer', '{ name? } → { backup, job }', async (c) => {
    const instance = instanceFor(c);
    if (instance.status === 'deleted' || instance.lifecycleAction) throw fail(409, 'INSTANCE_NOT_OPERABLE', '实例正在销毁或已删除，不能创建备份');
    if (!instance.pve?.vmid) throw fail(409, 'PVE_VM_REQUIRED', '实例没有可用的 PVE 虚拟机');
    const node = resolveInstanceNode(c.db, instance);
    if (!node) throw fail(503, 'COMPUTE_NODE_NOT_CONFIGURED', '实例所属计算节点未配置');
    const { backup, job, queued } = await createAndEnqueueBackup(c.store, { instance, node, user: c.user, name: c.body.name });
    c.write(db => log(db, c.user, `创建实例 #${instance.id} 备份任务 ${backup.name}${queued ? '（已自动排队）' : ''}`, { instanceId: instance.id }));
    return { backup, job, queued };
  });
  addRoute('POST', '/instances/:id/backups/:backupId/retry', 'customer', '{} → { backup, job }', (c) => retryBackup(c, backupFor(c)));
  addRoute('POST', '/instances/:id/backups/:backupId/pause', 'customer', '{} → { backup }', (c) => ({ backup: forcePauseBackupUpload(c.store, backupFor(c).id) }));
  addRoute('POST', '/instances/:id/backups/:backupId/restore', 'customer', '{} → { backup, job }', (c) => {
    const backup = backupFor(c);
    if (backup.status !== 'completed') throw fail(409, 'BACKUP_NOT_READY', '备份尚未完成，不能恢复');
    const job = enqueueBackup(c.store, backup.id, 'backup_restore');
    return { backup: publicBackup(backup), job };
  });
  addRoute('DELETE', '/instances/:id/backups/:backupId', 'customer', '路径 backupId → { backup, job }', (c) => {
    const backup = backupFor(c);
    if (backup.status === 'deleted') return { backup: publicBackup(backup), job: null };
    const job = enqueueBackup(c.store, backup.id, 'backup_delete');
    return { backup: publicBackup(backup), job };
  });

  addRoute('GET', '/admin/backups', 'admin', '无 → Backup[]', (c) => (c.db.instanceBackups || []).map((row) => ({
    ...publicBackup(row),
    ownerName: c.db.users.find((user) => user.id === row.userId)?.name || '',
    instanceName: c.db.instances.find((instance) => instance.id === row.instanceId)?.name || '',
  })));

  addRoute('POST', '/admin/backups/:id/retry', 'admin', '{} → { backup, job }', (c) => retryBackup(c, backupAdmin(c)));
  addRoute('POST', '/admin/backups/:id/pause', 'admin', '{} → { backup }', (c) => ({ backup: forcePauseBackupUpload(c.store, backupAdmin(c).id) }));
  addRoute('DELETE', '/admin/backups/:id', 'admin', '路径 id → { backup, job }', (c) => {
    const backup = backupAdmin(c);
    if (backup.status === 'deleted') return { backup: publicBackup(backup), job: null };
    const job = enqueueBackup(c.store, backup.id, 'backup_delete');
    return { backup: publicBackup(backup), job };
  });
  addRoute('POST', '/admin/jobs/:id/cancel', 'admin', '{} → AsyncJob', async (c) => {
    const current = c.db.asyncJobs.find(row => row.id === c.params.id);
    if (current?.type === INSTANCE_TRANSFER_JOB) throw fail(409, 'JOB_NOT_CANCELLABLE', '转移任务不能从任务列表取消');
    if (current?.type === VM_CREATE_JOB && current.submissionStarted) {
      throw fail(409, 'JOB_NOT_CANCELLABLE', 'PVE 已接收创建请求，请在 PVE 中管理任务');
    }
    if (current && (current.status === 'running' || (current.status === 'pending' && current.attempts > 0)) && current.type === 'node_template_import' && current.payload?.archiveKind === 'multipart') {
      if (templateJobInUse(c.db, current.id)) throw fail(409, 'TEMPLATE_JOB_IN_USE', '请先取消等待此模板的开通任务');
      const node = c.db.computeNodes.find(row => row.id === current.targetId);
      if (!node || templateNodeScope(node) !== current.payload.nodeScope) throw fail(409, 'TEMPLATE_WRONG_NODE', '计算节点连接已变更');
      await runMultipartTemplate(node, c.vault, current.payload, { op: 'cancel', runId: current.id });
      return c.write(db => {
        const row = db.asyncJobs.find(item => item.id === current.id);
        if (!row) notFound();
        if (row.status === 'pending') Object.assign(row, { status: 'cancelled', error: '管理员取消', updatedAt: now() });
        if (row.status === 'running') row.cancelRequested = true;
        log(db, c.user, `取消异步任务 #${row.id}（${row.type}）`);
        return row;
      });
    }
    const job = cancelJob(c.store, c.params.id, { reason: '管理员取消', onCancel: (db, row) => {
      if (row.type === VM_CREATE_JOB) delete row.adminVmPasswordEnc;
      if (isProvisionJob(row)) {
        const order = db.orders.find(item => item.id === Number(row.targetId));
        if (order?.createdByAdmin) adminCheckoutOwner(db, c.user, order.userId, { existingOrder: true });
      }
      if (row.type === 'instance_nat_sync') {
        const instance = db.instances.find(item => item.id === Number(row.targetId));
        if (instance && instance.natSyncStatus !== 'active') instance.natSyncStatus = 'cancelled';
      }
      if (row.targetType === 'order_refund') throw fail(409, 'JOB_NOT_CANCELLABLE', '退款已受理，不能从任务列表取消');
      if (row.type === 'node_template_import' && templateJobInUse(db, row.id)) {
        throw fail(409, 'TEMPLATE_JOB_IN_USE', '有开通订单正在等待此模板，请先取消相关开通任务');
      }
      handleProvisionCancellation(db, row);
      recordInstanceTaskCancellation(db, row, c.user);
      log(db, c.user, `取消异步任务 #${row.id}（${row.type}）`);
    } });
    if (!job) notFound();
    return job;
  });
  addRoute('POST', '/admin/compute-nodes/ikuai/wan-interfaces', 'admin', '{ endpoint, authMethod, mode, username, password, apiToken, tlsInsecure, nodeId?, proxyViaSsh?, ssh?, sshAuth? } → { interfaces }', async (c) => {
    const body = c.body || {};
    // 向导发送 authMethod；mode 是旧写法，仍然接受，便于其他调用方继续使用。
    const method = body.authMethod === 'token' ? 'token' : body.authMethod === 'mock' ? 'mock' : body.authMethod === 'password' ? 'password'
      : body.mode === 'v4' ? 'token' : body.mode === 'legacy' ? 'password' : '';
    if (!method) throw fail(400, 'IKUAI_MODE_UNSUPPORTED', '请选择爱快的认证方式');
    if (method === 'mock') throw fail(400, 'IKUAI_MODE_MOCK', '模拟模式不连接真实爱快，无需获取 WAN 口');
    const address = normalizeIkuaiEndpoint(body.endpoint);
    if (!address) throw fail(400, 'IKUAI_ENDPOINT_REQUIRED', '请先填写爱快地址');
    const existing = body.nodeId ? (c.db.computeNodes || []).find(row => row.id === body.nodeId) : null;
    if (body.nodeId && !existing) notFound();
    const proxyViaSsh = body.proxyViaSsh ?? existing?.ikuai?.proxyViaSsh;
    const config = {
      mode: method === 'token' ? 'v4' : 'legacy',
      baseUrl: address,
      username: String(body.username || 'admin'),
      apiToken: String(body.apiToken || '').trim(),
      password: String(body.password || '').trim(),
      timeoutMs: 8000,
      tlsInsecure: body.tlsInsecure === true,
    };
    const client = existing || proxyViaSsh === true
      ? createIkuaiClient(normalizeComputeNode({
        id: existing?.id || 'ikuai-probe',
        ikuai: { endpoint: address, tlsInsecure: config.tlsInsecure, proxyViaSsh },
        ikuaiAuthMethod: method, ikuaiToken: body.apiToken, ikuaiPassword: body.password, ikuaiUsername: body.username,
        ...(proxyViaSsh === true ? { ssh: body.ssh, sshAuth: body.sshAuth, sshPassword: body.sshPassword,
          sshPrivateKey: body.sshPrivateKey, sshPassphrase: body.sshPassphrase } : {}),
      }, existing && { id: existing.id, ikuai: existing.ikuai, ikuaiAuthEnc: existing.ikuaiAuthEnc, ssh: existing.ssh, sshAuthEnc: existing.sshAuthEnc },
      { vault: c.vault, preview: true }), c.vault)
      : new IKuaiClient(config);
    if (!client.configured) throw fail(400, 'IKUAI_CREDENTIALS_REQUIRED', method === 'token' ? '请先填写爱快 API Token' : '请先填写爱快登录密码');
    const interfaces = await client.getWanInterfaces();
    if (!interfaces.length) throw fail(409, 'IKUAI_WAN_NOT_FOUND', '未从爱快读取到 WAN 口，请确认登录账号有读取权限，或手动填写 WAN 接口');
    return { interfaces };
    });

  addRoute('POST', '/admin/compute-nodes/ssh/host-key', 'admin', '{ host, port } → { fingerprint }', async (c) => ({
    fingerprint: await readSshHostFingerprint(c.body?.host, c.body?.port),
  }));
  addRoute('POST', '/admin/compute-nodes/:id/ssh/test', 'admin', '{} → NodeSshTest', async (c) => {
    const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
    if (!node) notFound();
    try {
      return { ok: true, ...(await testSshConnection(node, c.vault)) };
    } catch (error) {
      return { ok: false, code: error.code || 'SSH_ERROR', message: error.message };
    }
  });

  async function checkNodeBackupStorage(node, vault) {
    const config = node.backup || {};
    const mode = config.storageMode || 'local';
    const storageId = mode === 'cloud' ? config.cloudStorageId : config.localStorage || 'local';
    const driver = createNodeDriver(node, vault);
    const rows = await driver.listNodeStorages();
    const found = rows.find(row => row.storage === storageId);
    if (!found || ![true, 1, '1'].includes(found.active) || [false, 0, '0'].includes(found.enabled) || [true, 1, '1'].includes(found.disable)) {
      throw fail(409, 'BACKUP_STORAGE_INACTIVE', `节点存储 ${storageId || '（未配置）'} 不存在或未启用`);
    }
    if (!String(found.content || '').split(',').map(kind => kind.trim()).includes('backup')) {
      throw fail(409, 'BACKUP_STORAGE_CONTENT_UNSUPPORTED', `节点存储 ${storageId} 未启用「备份」内容类型`);
    }
    if (mode === 'cloud' && found.type !== config.cloudProtocol) throw fail(409, 'BACKUP_STORAGE_PROTOCOL_MISMATCH', `节点存储 ${storageId} 的类型与所选协议不一致`);
    return { storage: found.storage, type: found.type, active: true };
  }

  addRoute('POST', '/admin/compute-nodes/:id/backup-storage/test', 'admin', '{} → StorageTest', async (c) => {
    const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
    if (!node) notFound();
    const mode = node.backup?.storageMode || 'local';
    try {
      const storage = await checkNodeBackupStorage(node, c.vault);
      const simulated = node.driverType === 'mock';
      if (mode !== 'local_staging_cloud') return { ok: true, mode, ...(mode === 'cloud' && { protocol: node.backup.cloudProtocol }), storage,
        message: simulated ? '模拟节点：备份存储可用' : '节点已启用该备份存储' };
      const transfer = createNodeTransfer(node, c.vault);
      const result = await transfer.test();
      return { ok: true, mode, storage, protocol: transfer.protocol, message: '节点暂存与直连云存储均可用', result };
    } catch (error) {
      return { ok: false, code: error.code || 'STORAGE_TEST_FAILED', message: error.message };
    }
  });

  // Test the values currently in the node wizard without saving or replacing node settings.
  addRoute('POST', '/admin/compute-nodes/backup-storage/test-config', 'admin', 'ComputeNodeBackupDraft → StorageTest', async (c) => {
    const body = c.body || {};
    const existing = body.nodeId ? (c.db.computeNodes || []).find(row => row.id === String(body.nodeId)) : null;
    if (body.nodeId && !existing) notFound();
    try {
      const node = normalizeComputeNode({
        id: existing?.id || 'backup-test', name: existing?.name || 'Backup connection test', driverType: body.driverType || existing?.driverType || 'pve',
        pve: body.pve || {}, pveAuthMethod: body.pveAuthMethod, pveToken: body.pveToken, pvePassword: body.pvePassword,
        ssh: body.ssh || {}, sshPassword: body.sshPassword,
        sshPrivateKey: body.sshPrivateKey, sshPassphrase: body.sshPassphrase,
        backup: body.backup || {}, backupAccessKey: body.backupAccessKey, backupSecretKey: body.backupSecretKey,
        backupUsername: body.backupUsername, backupPassword: body.backupPassword,
        backupPrivateKey: body.backupPrivateKey, backupPassphrase: body.backupPassphrase,
      }, existing && { ...existing, ikuai: undefined, ikuaiAuthEnc: undefined }, { vault: c.vault, preview: true });
      const { storageMode: mode, cloudProtocol: protocol } = node.backup;
      if (mode === 'local_staging_cloud') {
        await createNodeTransfer(node, c.vault).test();
        return { ok: true, mode, protocol, message: '云端连接成功' };
      }
      if (mode !== 'cloud') throw fail(400, 'BACKUP_STORAGE_TEST_UNSUPPORTED', '请选择云端存储后再测试');
      if (node.driverType === 'pve') node.pve.timeoutMs = Math.min(node.pve.timeoutMs, 10000);
      const storage = await checkNodeBackupStorage(node, c.vault);
      return { ok: true, mode, protocol, storage, message: node.driverType === 'mock' ? '模拟节点：备份存储可用' : 'PVE 已挂载的备份存储可用' };
    } catch (error) {
      return { ok: false, code: error.code || 'STORAGE_TEST_FAILED', message: error.message };
    }
  });

  addRoute('POST', '/admin/compute-nodes/:id/backup-storage/sync', 'admin', '{} → { storage, updated }', async (c) => {
    const node = (c.db.computeNodes || []).find((row) => row.id === c.params.id);
    if (!node) notFound();
    const config = node.backup || {};
    if (config.storageMode !== 'cloud' || !['pbs', 'nfs', 'cifs'].includes(config.cloudProtocol)) throw fail(409, 'PVE_STORAGE_SYNC_UNSUPPORTED', '仅云端直写支持同步 PBS / NFS / CIFS 存储');
    const driver = createNodeDriver(node, c.vault);
    const auth = nodeBackupCredentials(node, c.vault).auth;
    const storage = config.cloudStorageId, type = config.cloudProtocol, server = config.cloudConfig?.server;
    const targetKey = { pbs: 'datastore', nfs: 'export', cifs: 'share' }[type];
    const target = config.cloudConfig?.[targetKey];
    if (!storage || !server || !target || (type === 'pbs' && (!auth.username || !auth.password))) {
      throw fail(400, 'PVE_STORAGE_CONFIG_INCOMPLETE', '请填写存储 ID、服务端地址、存储路径及协议要求的凭据');
    }
    const nodeName = node.pve.nodeName;
    const creds = type === 'nfs' ? {} : { username: auth.username || undefined, password: auth.password || undefined,
      ...(type === 'pbs' && config.cloudConfig?.fingerprint && { fingerprint: config.cloudConfig.fingerprint }) };
    const configs = await driver.listStorageConfigs();
    if (!Array.isArray(configs)) throw fail(502, 'PVE_STORAGE_RESPONSE_INVALID', '存储配置响应无效');
    const found = configs.find(row => row.storage === storage);
    if (!found) {
      await driver.registerStorage({ storage, type, server, [targetKey]: target, nodes: nodeName, content: 'backup', ...creds });
    } else {
      const scope = String(found.nodes || '').split(',').map(value => value.trim()).filter(Boolean);
      if (scope.length !== 1 || scope[0] !== nodeName) throw fail(409, 'PVE_STORAGE_SCOPE_CONFLICT', '该存储 ID 已用于其他节点或集群，请使用本节点独立的存储 ID');
      if (found.type !== type || found.server !== server || found[targetKey] !== target) {
        throw fail(409, 'PVE_STORAGE_TARGET_CONFLICT', '同名存储已指向另一处，请使用新的存储 ID');
      }
      const content = [...new Set([...String(found.content || '').split(',').map(kind => kind.trim()).filter(Boolean), 'backup'])].join(',');
      await driver.updateStorageConfig(storage, { content, disable: 0, ...creds, ...(found.digest && { digest: found.digest }) });
    }
    c.write(db => log(db, c.user, `节点 ${node.id} ${found ? '更新' : '注册'}备份存储 ${storage}`));
    return { storage: { storage, type }, updated: Boolean(found) };
  });
}




