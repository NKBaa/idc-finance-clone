import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { isAddressAvailable, releaseAddress } from './ipam.mjs';
import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';
import { addRow, log } from './store.mjs';
import { templateNodeScope } from './template-delivery.mjs';

export const gatewayComponent = Object.freeze({
  id: 'idc-web-gateway', version: '0.1.0',
  path: '/var/lib/vz/idc-gateway/idc-web-gateway-0.1.0.vma.zst',
  sha256: '38709e046c63fbddd5a6ea0e0651a3848bc852b8ac0f2f1fac5a29f0e830a8d7',
  size: 249692372,
});

export function privateGatewayIp(ip) {
  return isIPv4(ip || '') && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}

export function gatewaySubnetContains(network, ip) {
  if (!privateGatewayIp(ip) || !privateGatewayIp(network.ip)) return false;
  const number = value => value.split('.').reduce((total, octet) => total * 256 + Number(octet), 0);
  const size = 2 ** (32 - network.prefix);
  const start = Math.floor(number(network.ip) / size) * size;
  return number(ip) > start && number(ip) < start + size - 1;
}

// Never fall back to the node's public or default bridge.
export function gatewayNetwork(db, node, { reservation, interfaces, addressId } = {}) {
  const binding = db.nodeNetworkBindings?.find(row => row.nodeId === node.id);
  const bridge = binding?.natBridge;
  if (!bridge || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/.test(bridge)
      || bridge === binding.dedicatedBridge || bridge === binding.ipv6Bridge
      || !['linux-bridge', 'vlan-aware'].includes(binding.natType || 'linux-bridge')) return null;
  const device = interfaces?.find(row => row.iface === bridge);
  if (interfaces && (!device?.active || device.type !== 'bridge' || (device.bridgePorts && device.bridgePorts !== 'none'))) return null;
  const entries = db.ipAddresses.filter(entry => entry.nodeId === node.id);
  const excluded = new Set([device?.address, node.ssh?.host, URL.parse(node.pve?.endpoint)?.hostname, URL.parse(node.ikuai?.endpoint)?.hostname,
    ...db.infraVms.filter(vm => vm.nodeId === node.id).map(vm => vm.managementIp), ...entries.map(entry => entry.gateway),
    ...db.instances.filter(vm => vm.status !== 'deleted' && vm.pve?.nodeId === node.id).map(vm => vm.ip || vm.ipv4)]);
  const seen = new Set();
  for (const { ip } of entries) {
    if (seen.has(ip)) excluded.add(ip);
    seen.add(ip);
  }
  const entry = entries.find(row => row.poolType === 'nat' && !row.instanceId && !row.orderId && !excluded.has(row.ip)
    && (!addressId || row.id === addressId) && !row.ikuaiOccupied && !row.websiteGatewayId
    && (!row.bridgeOverride || row.bridgeOverride === bridge) && Number.isInteger(row.prefix) && row.prefix <= 30
    && row.prefix >= (row.ip.startsWith('10.') ? 8 : row.ip.startsWith('172.') ? 12 : 16) && gatewaySubnetContains(row, row.ip)
    && (reservation ? row.gatewayReservation === reservation && row.status === 'reserved' : isAddressAvailable(row)));
  return entry && { bridge, vlanTag: binding.natVlanTag ?? null, addressId: entry.id, ip: entry.ip, prefix: entry.prefix };
}

export const checkGatewayNetwork = String.raw`def check_network(node, network):
    bridge = network['bridge']
    info = json.loads(subprocess.check_output(['pvesh','get','/nodes/'+node+'/network/'+bridge,'--output-format','json']))
    if (info.get('type') != 'bridge' or not info.get('active') or info.get('bridge_ports','') not in ('', 'none', None)
            or info.get('address') == network['ip']
            or (network.get('vlanTag') and not (info.get('bridge_vlan_aware') or info.get('vlan-aware')))):
        sys.exit('Expected an active isolated Linux bridge without physical ports: ' + bridge)

def matches_network(row, network):
    nic = row.get('net0','').split(',')
    if not nic[0].startswith('virtio=') or row.get('args') or row.get('cicustom'):
        return False
    if any(k.startswith('net') and k[3:].isdigit() and k != 'net0' for k in row):
        return False
    if not network:
        return len(nic) == 1 and row.get('ipconfig0') == 'ip=dhcp'
    expected = ['bridge='+network['bridge']]
    if network.get('vlanTag'):
        expected.append('tag='+str(network['vlanTag']))
    return sorted(nic[1:]) == sorted(expected) and row.get('ipconfig0') == 'ip='+network['ip']+'/'+str(network['prefix'])`;

// A job always retries the same VMID. Only the VM carrying its own receipt may resume.
export function gatewayDeploymentCommand({ nodeName, storage, vmid, identity, network }) {
  const settings = { nodeName, storage, vmid, identity, network, ...gatewayComponent };
  const encoded = Buffer.from(JSON.stringify(settings)).toString('base64');
  return String.raw`python3 - ${encoded} <<'PY'
import base64, fcntl, hashlib, http.client, json, os, pathlib, signal, socket, subprocess, sys, tempfile, time

${checkGatewayNetwork}

spec = json.loads(base64.b64decode(sys.argv[1]))
vmid, storage = spec['vmid'], spec['storage']
name = 'idc-web-gateway-' + vmid
marker = 'idc-infrastructure:' + spec['identity']
network = spec['network']
nic = 'virtio,bridge=' + network['bridge']
if network.get('vlanTag'):
    nic += ',tag=' + str(network['vlanTag'])
ipconfig = 'ip=' + network['ip'] + '/' + str(network['prefix'])

def run(*args):
    return subprocess.check_output(args, text=True).strip()

def config():
    return json.loads(run('pvesh', 'get', '/nodes/' + spec['nodeName'] + '/qemu/' + vmid + '/config', '--current', '1', '--output-format', 'json'))

def progress(percent):
    print(json.dumps({'type':'progress','percent':percent}), flush=True)

def checked_config():
    row = config()
    if (row.get('description','').strip() != marker or row.get('name') != name or row.get('template')
            or row.get('protection') != 1 or row.get('onboot') != 1 or row.get('lock')):
        message = 'VM ' + vmid + ' identity mismatch. Inspect the previous restore before retrying.'
        print(json.dumps({'type':'error','code':'GATEWAY_VM_UNCONFIRMED','message':message}), flush=True)
        sys.exit(message)
    if (not matches_network(row, network)
            or 'cloudinit' not in row.get('ide2','') or not row.get('scsi0','').startswith(storage + ':')):
        sys.exit('Gateway isolation or disk configuration changed. Check VM ' + vmid)
    return row

def check_boot_disk(row):
    if 'size=8G' not in row['scsi0'].split(','):
        sys.exit('Gateway boot disk must be 8 GiB. Check VM ' + vmid)

def check_ingress():
    # An unnumbered private bridge may have no route from the host. Never probe via its default route.
    device = network['bridge'] + ('.' + str(network['vlanTag']) if network.get('vlanTag') else '')
    try:
        routes = json.loads(run('ip','-j','route','get',network['ip']))
    except subprocess.CalledProcessError:
        routes = []
    if routes and routes[0].get('dev') == device and not routes[0].get('gateway'):
        client = http.client.HTTPConnection(network['ip'],80,timeout=3)
        try:
            client.request('GET','/')
            if client.getresponse().status != 404:
                raise ValueError('Unexpected gateway response')
        finally:
            client.close()
        return 'node'
    probe = "import http.client; c=http.client.HTTPConnection('" + network['ip'] + "',80,timeout=3); c.request('GET','/'); print(c.getresponse().status)"
    result = json.loads(run('qm','guest','exec',vmid,'--timeout','6','--','/usr/bin/python3','-c',probe))
    if result.get('exitcode') != 0 or result.get('out-data','').strip() != '404':
        raise ValueError('Gateway not listening on its private address')
    return 'guest'

if socket.gethostname().split('.')[0] != spec['nodeName']:
    sys.exit('SSH host does not match the selected PVE node')
archive = pathlib.Path(spec['path'])
receipt = archive.with_name('.restore-' + vmid + '-' + spec['identity'])
vmfile = pathlib.Path('/etc/pve/qemu-server/' + vmid + '.conf')

def restored_identity():
    return hashlib.sha256(vmfile.read_bytes() + json.dumps(spec, sort_keys=True).encode()).hexdigest()

with archive.with_name('.deployment.lock').open('a') as lock, archive.open('rb') as stream:
    fcntl.flock(lock, fcntl.LOCK_EX)
    fcntl.flock(stream, fcntl.LOCK_EX)
    if archive.with_name('.released-' + spec['identity']).exists():
        sys.exit('Gateway reservation released')
    digest = hashlib.sha256()
    for data in iter(lambda:stream.read(1024*1024), b''):
        digest.update(data)
    if digest.hexdigest() != spec['sha256']:
        sys.exit('Gateway image SHA-256 mismatch')
    check_network(spec['nodeName'], network)
    progress(20)
    machines = json.loads(run('pvesh','get','/cluster/resources','--type','vm','--output-format','json'))
    if not any(str(vm['vmid']) == vmid for vm in machines):
        # Finish the local receipt even if the SSH client disconnects during restore.
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        # PVE selects the archive format from a vzdump-qemu-* basename.
        # Keep the downloaded release and its existing recovery receipts in place.
        with tempfile.TemporaryDirectory(prefix='.restore-' + vmid + '-', dir=str(archive.parent)) as restore_dir:
            restore_archive = pathlib.Path(restore_dir) / ('vzdump-qemu-' + vmid + '-' + time.strftime('%Y_%m_%d-%H_%M_%S') + '.vma.zst')
            os.link(archive, restore_archive)
            run('qmrestore',str(restore_archive),vmid,'--storage',storage,'--unique','1')
        temporary = receipt.with_name(receipt.name + '.tmp')
        with temporary.open('w') as output:
            output.write(restored_identity())
            output.flush()
            os.fsync(output.fileno())
        temporary.replace(receipt)
    if receipt.is_file() and receipt.read_text() == restored_identity():
        row = config()
        if (row.get('name') != 'idc-web-gateway' or row.get('template') or row.get('net0') or row.get('description')
                or row.get('lock') or receipt.read_text() != restored_identity() or run('qm','status',vmid) != 'status: stopped'):
            sys.exit('Unexpected gateway image configuration')
        run('qm','set',vmid,'--digest',row['digest'],'--description',marker,'--name',name,
            '--net0',nic,'--ide2',storage+':cloudinit','--ipconfig0',ipconfig,
            '--onboot','1','--protection','1')
    row = checked_config()
    receipt.unlink(missing_ok=True)
    progress(65)
    if run('qm','status',vmid) == 'status: stopped':
        if 'size=3G' in row['scsi0'].split(','):
            run('qm','resize',vmid,'scsi0','8G','--digest',row['digest'])
        check_boot_disk(checked_config())
        run('qm','start',vmid)
    check_boot_disk(checked_config())
    progress(85)
    for _ in range(30):
        try:
            result = json.loads(subprocess.check_output(['qm','guest','exec',vmid,'--timeout','6','--',
                '/usr/local/bin/idc-gateway','status'],text=True,stderr=subprocess.DEVNULL))
            status = json.loads(result.get('out-data') or '{}')
            if (result.get('exitcode') == 0 and status.get('active') is True and status.get('version') == spec['version']
                    and status.get('routes') == 0 and run('qm','status',vmid) == 'status: running'):
                check_boot_disk(checked_config())
                ingress = check_ingress()
                print(json.dumps({'vmid':vmid,'name':name,'version':status['version'],'identity':spec['identity'],'ingress':ingress}))
                break
        except (subprocess.CalledProcessError, ValueError, OSError, http.client.HTTPException):
            pass
        time.sleep(3)
    else:
        sys.exit('Gateway guest service not ready. Check VM ' + vmid)
PY`;
}

function checkNode(node, job) {
  if (node?.driverType !== 'pve' || !node.enabled || !node.ssh?.enabled || node.id !== job.payload.nodeId
      || templateNodeScope(node) !== job.payload.nodeScope || node.pve.storage !== job.payload.storage
      || job.payload.sha256 !== gatewayComponent.sha256) {
    throw Object.assign(new Error('网关部署目标已变更或停用'), { retryable: false });
  }
}

function checkBinding(db, node, vmid, identity) {
  const infra = db.infraVms.find(row => row.nodeId === node.id && String(row.vmid) === vmid);
  const bound = db.instances.some(instance => instance.status !== 'deleted' && String(instance.pve?.vmid) === vmid
    && ((instance.pve?.nodeId || instance.node) === node.id || (!instance.pve?.nodeId && instance.pve?.node === node.pve.nodeName)));
  if (bound || (infra && infra.gatewayIdentity !== identity)) {
    throw Object.assign(new Error('网关 VMID 已被占用，请核对节点'), { status: 409, code: 'GATEWAY_VM_BOUND', retryable: false });
  }
  return infra;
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

function registerGateway(db, node, report, network, actorId) {
  const { vmid, name, identity, version, ingress } = report;
  return addRow(db, 'infraVms', {
    nodeId: node.id, pveNode: node.pve.nodeName, vmid, name, role: 'gateway',
    gatewayIdentity: identity, gatewayVersion: version, gatewayScope: templateNodeScope(node),
    gatewayMode: 'isolated', protected: true, claimedBy: actorId,
    gatewayNetwork: network, gatewayIngress: ingress, managementIp: network.ip, managementUrl: '', notes: '', boundNodeId: node.id,
    cpus: 2, memoryGB: 1, diskGB: 8, bridge: network.bridge,
  });
}

// Recover a lost acknowledgement using only the saved reservation and a live guest check.
// No restore, power operation or configuration write is needed on PVE.
export async function recoverGateway({ store, addressId, reservation, actor, verify }) {
  const unavailable = () => Object.assign(new Error('网关接管未确认，请核对原节点、虚拟机和网络'), { status: 409, code: 'GATEWAY_UNCONFIRMED' });
  function readTarget(db) {
    const entry = db.ipAddresses.find(row => row.id === addressId);
    const target = gatewayReleaseTarget(db, entry);
    if (!target || entry.gatewayReservation !== reservation || checkBinding(db, target.node, target.vmid, target.identity)) throw unavailable();
    const network = gatewayNetwork(db, target.node, { reservation, addressId });
    const job = db.asyncJobs.find(row => row.id === reservation);
    if (!network || (job && Object.keys(network).some(key => network[key] !== job.payload.network[key]))) throw unavailable();
    return { ...target, network, job };
  }
  const { node, vmid, identity, scope, network } = readTarget(store.read());
  const gateway = { nodeId: node.id, vmid, gatewayIdentity: identity, gatewayScope: scope, gatewayMode: 'isolated', gatewayNetwork: network };
  const status = await verify(node, gateway).catch(() => null);
  if (!status?.active || status.version !== gatewayComponent.version || status.routes !== 0 || !status.configDigest) throw unavailable();
  return store.write(db => {
    const latest = readTarget(db);
    if (latest.identity !== identity || latest.scope !== scope || latest.vmid !== vmid || latest.node.pve.storage !== node.pve.storage
        || Object.keys(network).some(key => network[key] !== latest.network[key])) throw unavailable();
    const result = { vmid, name: 'idc-web-gateway-' + vmid, version: status.version };
    const row = registerGateway(db, latest.node, { ...result, identity, ingress: 'recovered' }, network, actor.id);
    if (latest.job) {
      Object.assign(latest.job, { status: 'completed', result, error: '', updatedAt: row.createdAt,
        progress: { phase: 'completed', percent: 100, bytes: 100, total: 100 } });
    }
    log(db, actor, '核验并接管隔离反向代理网关 ' + node.id + '/' + vmid);
    return { id: row.id, vmid };
  });
}

export async function deployGateway({ store, vault, node, job, driverFactory, sshRunner, onProgress }) {
  checkNode(node, job);
  const vmid = String(job.payload.vmid || await driverFactory(node, vault).nextVmId());
  if (!/^[1-9]\d{2,8}$/.test(vmid) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(node.pve.storage)) {
    throw Object.assign(new Error('网关部署参数无效'), { retryable: false });
  }
  const identity = deploymentIdentity(job);
  const network = store.write(db => {
    if (checkBinding(db, node, vmid, identity)) return null;
    const payload = db.asyncJobs.find(row => row.id === job.id).payload;
    const selected = gatewayNetwork(db, node, { reservation: payload.vmid ? job.id : null, addressId: payload.network?.addressId });
    if (!selected || !payload.network || Object.keys(selected).some(key => selected[key] !== payload.network[key])) {
      throw Object.assign(new Error('请核对隔离 NAT 网桥和可用内网地址'), { retryable: false });
    }
    const entry = db.ipAddresses.find(row => row.id === selected.addressId);
    Object.assign(entry, { status: 'reserved', gatewayReservation: job.id, cooldownUntil: '',
      gatewayTarget: { vmid, scope: job.payload.nodeScope, identity } });
    payload.vmid = vmid;
    return selected;
  });
  if (!network) return { vmid, name: 'idc-web-gateway-' + vmid, version: gatewayComponent.version };
  await store.persist?.();
  checkNode(store.read().computeNodes.find(row => row.id === node.id), job);
  const command = gatewayDeploymentCommand({ nodeName: node.pve.nodeName, storage: node.pve.storage, vmid, identity, network });
  const result = await sshRunner(nodeSshCredentials(node, vault), command, {
    timeoutMs: 600000, deadlineMs: 900000,
    onLine(event) {
      if (event?.type === 'progress') onProgress({ phase: 'importing', bytes: event.percent, total: 100 });
    },
  }).catch(error => {
    if (error.code === 'GATEWAY_VM_UNCONFIRMED') {
      throw Object.assign(new Error('网关虚拟机身份未确认，请先核对上次恢复结果'), { code: error.code, retryable: false, cause: error });
    }
    throw error;
  });
  const report = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
  if (report.vmid !== vmid || report.identity !== identity || report.version !== gatewayComponent.version
      || report.name !== 'idc-web-gateway-' + vmid || !['node', 'guest'].includes(report.ingress)) {
    throw new Error('网关部署结果尚未确认');
  }
  store.write(db => {
    checkNode(db.computeNodes.find(row => row.id === node.id), job);
    if (checkBinding(db, node, vmid, identity)) return;
    registerGateway(db, node, report, network, job.payload.actorId);
    log(db, { id: job.payload.actorId }, '部署隔离反向代理网关 ' + node.id + '/' + vmid);
  });
  onProgress({ phase: 'completed', bytes: 100, total: 100 });
  return { vmid, name: report.name, version: report.version };
}
