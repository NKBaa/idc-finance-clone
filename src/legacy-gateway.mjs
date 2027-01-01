import { createHash } from 'node:crypto';
import { releaseAddress } from './ipam.mjs';
import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';
import { log } from './store.mjs';
import { templateNodeScope } from './template-delivery.mjs';
import { removeNatMapping } from './nat-service.mjs';

export const gatewayComponent = Object.freeze({
  id: 'idc-web-gateway',
  path: '/var/lib/vz/idc-gateway/idc-web-gateway-0.3.3.vma.zst',
});

const operationLocks = new WeakMap();
export function gatewayOperationLocks(store) {
  if (!operationLocks.has(store)) operationLocks.set(store, new Set());
  return operationLocks.get(store);
}

function deploymentIdentity(job) {
  return createHash('sha256').update(JSON.stringify([job.payload.nodeScope, job.id, job.createdAt])).digest('hex');
}

export function gatewayReleaseTarget(db, entry) {
  if (!entry?.gatewayReservation || entry.instanceId || entry.orderId || entry.websiteGatewayId
      || db.infraVms.some(vm => vm.nodeId === entry.nodeId && (vm.gatewayNetwork?.addressId === entry.id || vm.managementIp === entry.ip))) return null;
  const job = db.asyncJobs.find(row => row.id === entry.gatewayReservation);
  if (job && (!['failed', 'cancelled', 'completed'].includes(job.status) || job.payload?.componentId !== gatewayComponent.id
      || job.payload.nodeId !== entry.nodeId || job.payload.network?.addressId !== entry.id || job.payload.network.ip !== entry.ip)) return null;
  const target = entry.gatewayTarget || (job && { vmid: job.payload.vmid, scope: job.payload.nodeScope, identity: deploymentIdentity(job) });
  if (job && (target.vmid !== job.payload.vmid || target.identity !== deploymentIdentity(job))) return null;
  const node = db.computeNodes.find(row => row.id === entry.nodeId);
  if (!node?.enabled || !node.ssh?.enabled || node.driverType !== 'pve' || target?.scope !== templateNodeScope(node)
      || !/^[1-9]\d{2,8}$/.test(target.vmid) || !/^[a-f0-9]{64}$/.test(target.identity)) return null;
  return { node, vmid: target.vmid, scope: target.scope, identity: target.identity };
}

// Share the restore lock. A delayed SSH restore must also see the release before it can start.
export async function confirmGatewayAbsent(target, vault, sshRunner = runSshCommand) {
  const { node, vmid, identity } = target;
  const encoded = Buffer.from(JSON.stringify({ node: node.pve.nodeName, vmid, identity, path: gatewayComponent.path })).toString('base64');
  const command = String.raw`python3 - ${encoded} <<'PY'
import base64, contextlib, fcntl, json, pathlib, socket, subprocess, sys
spec = json.loads(base64.b64decode(sys.argv[1]))
if socket.gethostname().split('.')[0] != spec['node']:
    sys.exit('Gateway node changed')
archive = pathlib.Path(spec['path'])
archive.parent.mkdir(exist_ok=True)
with contextlib.ExitStack() as stack:
    lock = stack.enter_context(archive.with_name('.deployment.lock').open('a'))
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    # Earlier deployments only locked the archive itself.
    if archive.exists():
        stream = stack.enter_context(archive.open('rb'))
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
    machines = json.loads(subprocess.check_output(['pvesh','get','/cluster/resources','--type','vm','--output-format','json']))
    if (not isinstance(machines, list) or any(str(vm['vmid']) == str(spec['vmid']) for vm in machines)
            or list(pathlib.Path('/etc/pve/nodes').glob('*/qemu-server/' + str(spec['vmid']) + '.conf'))):
        sys.exit('Gateway VM still present')
    archive.with_name('.released-' + spec['identity']).touch()
    print(spec['identity'])
PY`;
  const result = await sshRunner(nodeSshCredentials(node, vault), command, { timeoutMs: 15000, deadlineMs: 20000 });
  return result.stdout.trim() === identity;
}

export function releaseGatewayAddress(db, entry) {
  delete entry.gatewayReservation;
  delete entry.gatewayTarget;
  releaseAddress(db, entry);
}

export function checkGatewayRemoval(db, node, gateway, jobId, { force = false } = {}) {
  const blocked = message => { throw Object.assign(new Error(message), { status: 409, code: 'GATEWAY_DELETE_BLOCKED', retryable: false }); };
  if (!node?.enabled || node.driverType !== 'pve' || !node.ssh?.enabled) blocked('请先启用节点并确认 SSH 连接、curl 和 python3 可用。');
  if (db.asyncJobs.some(job => job.id !== jobId && job.targetId === node.id && ['pending', 'running'].includes(job.status)
      && job.payload?.componentId?.startsWith('idc-web-gateway'))) blocked('请等待网关任务结束后再删除');
  if (!gateway) return;
  if (gateway.nodeId !== node.id || gateway.gatewayScope !== templateNodeScope(node)
      || !/^[a-f0-9]{64}$/.test(gateway.gatewayIdentity) || !/^[1-9]\d{2,8}$/.test(String(gateway.vmid))) {
    blocked('网关虚拟机身份未确认，请先核对上次恢复结果');
  }
  const current = db.infraVms.find(row => row.id === gateway.id);
  if (current && (current.gatewayIdentity !== gateway.gatewayIdentity || current.nodeId !== node.id
      || String(current.vmid) !== String(gateway.vmid))) blocked('网关虚拟机身份未确认，请先核对上次恢复结果');
  if (!force && db.ipAddresses.some(entry => entry.websiteGatewayId === gateway.id)) blocked('旧托管地址尚未释放，请重新提交退役任务');
  const bound = db.instances.some(instance => instance.status !== 'deleted' && String(instance.pve?.vmid) === String(gateway.vmid)
    && ((instance.pve?.nodeId || instance.node) === node.id || (!instance.pve?.nodeId && instance.pve?.node === node.pve.nodeName)));
  if (bound || db.infraVms.some(row => row.id !== gateway.id && row.nodeId === node.id && String(row.vmid) === String(gateway.vmid))) {
    blocked('网关 VMID 已被占用，请核对节点');
  }
}

function gatewayRemovalCommand(node, gateway) {
  const spec = { node: node.pve.nodeName, path: gatewayComponent.path,
    ...(gateway && { vmid: String(gateway.vmid), identity: gateway.gatewayIdentity, name: gateway.name }) };
  return `python3 - ${Buffer.from(JSON.stringify(spec)).toString('base64')} <<'PY'
import base64, contextlib, fcntl, json, pathlib, signal, socket, subprocess, sys
spec = json.loads(base64.b64decode(sys.argv[1]))
def run(*args):
    return subprocess.check_output(args, text=True).strip()
def absent():
    machines = json.loads(run('pvesh','get','/cluster/resources','--type','vm','--output-format','json'))
    return (isinstance(machines, list) and not any(str(vm['vmid']) == spec['vmid'] for vm in machines)
            and not list(pathlib.Path('/etc/pve/nodes').glob('*/qemu-server/' + spec['vmid'] + '.conf')))
if socket.gethostname().split('.')[0] != spec['node']:
    sys.exit('Gateway node changed')
signal.signal(signal.SIGHUP, signal.SIG_IGN)
archive = pathlib.Path(spec['path'])
archive.parent.mkdir(parents=True, exist_ok=True)
with contextlib.ExitStack() as stack:
    for lockname in ('.deployment.lock', '.download.lock'):
        lock = stack.enter_context(archive.with_name(lockname).open('a'))
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if archive.exists():
        stream = stack.enter_context(archive.open('rb'))
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if 'vmid' not in spec:
        archive.unlink(missing_ok=True)
        archive.with_name(archive.name + '.part').unlink(missing_ok=True)
    else:
        vmid = spec['vmid']
        if not absent():
            row = json.loads(run('pvesh','get','/nodes/'+spec['node']+'/qemu/'+vmid+'/config','--current','1','--output-format','json'))
            identified = (row.get('description','').strip() == 'idc-infrastructure:' + spec['identity']
                    and row.get('name') == spec['name'] and not row.get('template') and not row.get('lock'))
            if not identified:
                message = 'Gateway VM identity changed. Inspect VM ' + vmid
                print(json.dumps({'type':'error','code':'GATEWAY_VM_UNCONFIRMED','message':message}), flush=True)
                sys.exit(message)
            archive.with_name('.released-' + spec['identity']).touch()
            run('qm','set',vmid,'--digest',row['digest'],'--protection','0')
            if run('qm','status',vmid) != 'status: stopped':
                run('qm','stop',vmid)
            if run('qm','status',vmid) != 'status: stopped':
                sys.exit('Gateway stop unconfirmed')
            run('qm','destroy',vmid,'--purge','1','--destroy-unreferenced-disks','1')
        if not absent():
            sys.exit('Gateway removal unconfirmed')
        archive.with_name('.released-' + spec['identity']).touch()
        archive.with_name('.restore-' + vmid + '-' + spec['identity']).unlink(missing_ok=True)
    print(json.dumps({'deleted':True, 'identity':spec.get('identity','')}))
PY`;
}

export async function removeGatewayComponent({ store, vault, node, job, sshRunner, ikuaiFactory }) {
  const gateway = job.payload.gateway;
  const force = job.payload.force === true;
  if (templateNodeScope(node) !== job.payload.nodeScope) {
    throw Object.assign(new Error('网关部署目标已变更或停用'), { retryable: false });
  }
  checkGatewayRemoval(store.read(), node, gateway, job.id, { force });
  const result = await sshRunner(nodeSshCredentials(node, vault), gatewayRemovalCommand(node, gateway), {
    timeoutMs: 600000, deadlineMs: 900000,
  }).catch(error => {
    if (error.code === 'GATEWAY_VM_UNCONFIRMED') {
      throw Object.assign(new Error('网关虚拟机身份未确认，请先核对上次恢复结果'), { code: error.code, retryable: false, cause: error });
    }
    throw error;
  });
  const report = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
  if (report.deleted !== true || report.identity !== (gateway?.gatewayIdentity || '')) throw new Error('网关删除结果尚未确认');
  if (gateway?.gatewayIdentity) {
    const rules = (store.read().natRules || []).filter(row => row.gatewayIdentity === gateway.gatewayIdentity);
    if (rules.length && !ikuaiFactory) throw new Error('无法核对节点路由映射');
    for (const rule of rules) await removeNatMapping(store, ikuaiFactory, rule);
  }
  store.write(db => {
    const currentNode = db.computeNodes.find(row => row.id === node.id);
    if (templateNodeScope(currentNode) !== job.payload.nodeScope) throw new Error('网关部署目标已变更或停用');
    checkGatewayRemoval(db, currentNode, gateway, job.id, { force });
    if (gateway) {
      if (force) {
        for (const entry of db.ipAddresses) {
          if (entry.websiteGatewayId === gateway.id) delete entry.websiteGatewayId;
        }
      }
      db.infraVms = db.infraVms.filter(row => row.id !== gateway.id);
      const entry = db.ipAddresses.find(row => row.id === gateway.gatewayNetwork?.addressId);
      const reservation = entry && db.asyncJobs.find(row => row.id === entry.gatewayReservation);
      const ownsAddress = entry?.gatewayTarget?.identity === gateway.gatewayIdentity
        || (!entry?.gatewayTarget && reservation?.payload?.vmid === String(gateway.vmid) && deploymentIdentity(reservation) === gateway.gatewayIdentity);
      if (entry?.gatewayReservation && ownsAddress && !entry.instanceId && !entry.orderId) {
        releaseGatewayAddress(db, entry);
      }
    }
    log(db, { id: job.payload.actorId }, gateway ? (force ? '退役旧托管网关 ' : '删除反向代理网关 ') + node.id + '/' + gateway.vmid : '删除网关模板 ' + node.id);
  });
  return { deleted: true, ...(gateway && { vmid: gateway.vmid }) };
}
