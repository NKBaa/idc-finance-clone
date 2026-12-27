import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isIP, isIPv4 } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { domainToASCII } from 'node:url';
import { isAddressAvailable, normalizeNatRule, releaseAddress } from './ipam.mjs';
import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';
import { addRow, log, now } from './store.mjs';
import { templateNodeScope } from './template-delivery.mjs';
import { natPortInUse, natRulesOverlap, normalizeImportedDnat, removeNatMapping, sameNatRouter } from './nat-service.mjs';

export const gatewayComponent = Object.freeze({
  id: 'idc-web-gateway', version: '0.3.2',
  path: '/var/lib/vz/idc-gateway/idc-web-gateway-0.3.2.vma.zst',
  sha256: 'cc282b85bcd3a1e9ba074d667d42598cfe59269d4e82d31e40b70dfcf9303cf2',
  size: 228552691,
});

// The downloadable VM image and the in-place agent have independent release cycles.
export const gatewayAgentVersion = '0.3.3';
const gatewayVersions = ['0.1.0', '0.1.1', '0.3.0', '0.3.1', '0.3.2', gatewayComponent.version, gatewayAgentVersion];
export function supportedGatewayVersion(value) {
  return gatewayVersions.includes(value);
}

const gatewayBinaryPath = fileURLToPath(new URL('../tools/web-gateway/idc-gateway-linux-amd64', import.meta.url));

async function gatewayUpgradeBinary() {
  try {
    return await readFile(gatewayBinaryPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw Object.assign(new Error('请先执行 npm run gateway:build 构建网关升级程序'), { retryable: false });
  }
}

const operationLocks = new WeakMap();
export function gatewayOperationLocks(store) {
  if (!operationLocks.has(store)) operationLocks.set(store, new Set());
  return operationLocks.get(store);
}

export function gatewayUpgradeCommand({ nodeName, vmid, identity, version, binarySha256, network, jobId }) {
  const guestProgram = readFileSync(new URL("../tools/web-gateway/upgrade.py", import.meta.url), "utf8");
  const hostProgram = readFileSync(new URL("../tools/web-gateway/upgrade-host.py", import.meta.url), "utf8");
  const spec = Buffer.from(JSON.stringify({ node: nodeName, vmid: String(vmid), identity, version, binarySha256,
    network, jobId: String(jobId), supportedVersions: gatewayVersions,
    networkProgram: checkGatewayNetwork, guestProgram })).toString("base64");
  const encodedHost = Buffer.from(hostProgram).toString("base64");
  return `python3 -c "import base64;exec(base64.b64decode('${encodedHost}'))" ${spec}`;
}

export async function upgradeGateway({ node, gateway, vault, sshRunner = runSshCommand, binary = null, onProgress = null, jobId }) {
  if (!node?.enabled || node.driverType !== 'pve' || !node.ssh?.enabled || gateway?.nodeId !== node.id
      || gateway.gatewayScope !== templateNodeScope(node) || !/^[1-9]\d{2,8}$/.test(String(gateway.vmid))
      || !/^[a-f0-9]{64}$/.test(gateway.gatewayIdentity)) {
    throw Object.assign(new Error('网关升级目标未确认'), { code: 'GATEWAY_UPGRADE_TARGET_INVALID', retryable: false });
  }
  const payload = binary || await gatewayUpgradeBinary();
  const digest = createHash('sha256').update(payload).digest('hex');
  onProgress?.({ phase: 'uploading', bytes: 0, total: payload.length });
  const result = await sshRunner(nodeSshCredentials(node, vault), gatewayUpgradeCommand({
    nodeName: node.pve.nodeName, vmid: gateway.vmid, identity: gateway.gatewayIdentity,
    version: gatewayAgentVersion, binarySha256: digest, network: gateway.gatewayNetwork, jobId,
  }), { input: payload.toString('base64'), timeoutMs: 180000, deadlineMs: 240000, onLine: event => {
    if (event?.type === 'progress') onProgress?.(event);
  } }).catch(error => {
    const messages = {
      GATEWAY_VM_UNCONFIRMED: '网关虚拟机身份未确认，请先核对上次恢复结果',
      GATEWAY_BINARY_MISMATCH: '网关升级程序校验失败，请重新发布模板',
      GATEWAY_UPGRADE_RECOVERY_FAILED: '网关升级失败且自动恢复未通过，请立即核对网关虚拟机',
      GATEWAY_UPGRADE_FAILED: '网关升级失败，旧版本已恢复',
      GATEWAY_UPGRADE_PRECONDITION_FAILED: '网关升级前检查未通过，请检查已安装版本和服务状态',
      GATEWAY_UPGRADE_UNCONFIRMED: '网关升级结果尚未确认',
    };
    if (messages[error.code]) throw Object.assign(new Error(messages[error.code]), { code: error.code, retryable: false, cause: error });
    throw error;
  });
  const report = JSON.parse(String(result.stdout || '').trim().split(/\r?\n/).pop());
  if (report.version !== gatewayAgentVersion || report.active !== true || !supportedGatewayVersion(report.oldVersion)
      || !Number.isSafeInteger(report.revision) || !Number.isSafeInteger(report.routes)
      || !/^[a-f0-9]{64}$/.test(report.configDigest)) {
    throw Object.assign(new Error('网关升级结果尚未确认'), { code: 'GATEWAY_UPGRADE_UNCONFIRMED', retryable: false });
  }
  onProgress?.({ phase: 'completed', bytes: payload.length, total: payload.length });
  return report;
}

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

export function gatewayNetworkChoices(db, node, options = {}) {
  return db.ipAddresses.filter(entry => entry.nodeId === node.id && entry.poolType === 'nat')
    .map(entry => gatewayNetwork(db, node, { ...options, addressId: entry.id })).filter(Boolean);
}

const invalidGatewaySetting = () => null;

export function productionGatewayNetwork(db, node, input, { invalid = invalidGatewaySetting, ...options } = {}) {
  const base = gatewayNetwork(db, node, { ...options, addressId: input?.addressId });
  if (!base || input?.addressId !== base.addressId || input.bridge !== base.bridge || input.ip !== base.ip
      || input.prefix !== base.prefix || (input.vlanTag ?? null) !== base.vlanTag) {
    return invalid('network.addressId', '所选内网地址已不可用或网桥配置已变更，请刷新后重新选择');
  }
  const gateway = String(input.gateway || '').trim();
  if (!gatewaySubnetContains(base, gateway) || gateway === base.ip) {
    return invalid('network.gateway', '默认网关须与所选内网地址在同一子网，且不能使用网关虚拟机自身的地址');
  }
  const addresses = Array.isArray(input.dnsServers) ? input.dnsServers : [];
  const dnsServers = [...new Set(addresses.map(value => String(value).split('.').map(part => part.trim()).join('.')))];
  if (dnsServers.length < 1 || dnsServers.length > 3 || dnsServers.some(address => !isIP(address))) {
    return invalid('network.dnsServers', '请填写 1 至 3 个有效的 DNS 服务器 IP 地址，多个地址用逗号或空格分隔');
  }
  const publicIngress = String(input.publicIngress || '').trim().toLowerCase();
  const ingressDomain = domainToASCII(publicIngress);
  const validIngressDomain = ingressDomain && !isIP(publicIngress) && ingressDomain.length <= 253 && !ingressDomain.endsWith('.test')
    && ingressDomain.split('.').length >= 2
    && ingressDomain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  if (!(isIPv4(publicIngress) && !privateGatewayIp(publicIngress) || validIngressDomain)) {
    return invalid('network.publicIngress', '请填写公网 IPv4 地址或域名，例如 gateway.example.com');
  }
  return { ...base, gateway, dnsServers, publicIngress: ingressDomain || publicIngress };
}

export function productionGatewayResources(input, invalid = invalidGatewaySetting) {
  const cpus = Number(input?.cpus);
  const memoryGB = Number(input?.memoryGB);
  const diskGB = Number(input?.diskGB);
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 16) return invalid('resources.cpus', 'CPU 核心数须为 1 至 16 的整数');
  if (!Number.isInteger(memoryGB) || memoryGB < 1 || memoryGB > 64) return invalid('resources.memoryGB', '内存须为 1 至 64 GiB 的整数');
  if (!Number.isInteger(diskGB) || diskGB < 8 || diskGB > 512) return invalid('resources.diskGB', '系统盘须为 8 至 512 GiB 的整数');
  return { cpus, memoryGB, diskGB };
}

export const checkGatewayNetwork = String.raw`def check_network(node, network):
    bridge = network['bridge']
    info = json.loads(subprocess.check_output(['pvesh','get','/nodes/'+node+'/network/'+bridge,'--output-format','json']))
    if (info.get('type') != 'bridge' or not info.get('active') or info.get('bridge_ports','') not in ('', 'none', None)
            or info.get('address') == network['ip']
            or (network.get('vlanTag') and not (info.get('bridge_vlan_aware') or info.get('vlan-aware')))):
        sys.exit('Expected an active Linux bridge without physical ports: ' + bridge)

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
    ipconfig = 'ip=' + network['ip'] + '/' + str(network['prefix'])
    if network.get('gateway'):
        ipconfig += ',gw=' + network['gateway']
    nameservers = ' '.join(network.get('dnsServers') or [])
    return (sorted(nic[1:]) == sorted(expected) and row.get('ipconfig0') == ipconfig
            and row.get('nameserver','') == nameservers)`;

// A job always retries the same VMID. Only the VM carrying its own receipt may resume.
export function gatewayDeploymentCommand({ nodeName, storage, vmid, identity, network, resources = { cpus: 2, memoryGB: 1, diskGB: 8 } }) {
  const settings = { nodeName, storage, vmid, identity, network, resources, ...gatewayComponent };
  const encoded = Buffer.from(JSON.stringify(settings)).toString('base64');
  return String.raw`python3 - ${encoded} <<'PY'
import base64, fcntl, hashlib, http.client, json, os, pathlib, signal, socket, struct, subprocess, sys, tempfile, time

${checkGatewayNetwork}

spec = json.loads(base64.b64decode(sys.argv[1]))
vmid, storage = spec['vmid'], spec['storage']
name = 'idc-web-gateway-' + vmid
marker = 'idc-infrastructure:' + spec['identity']
network = spec['network']
resources = spec.get('resources') or {'cpus': 2, 'memoryGB': 1, 'diskGB': 8}
nic = 'virtio,bridge=' + network['bridge']
if network.get('vlanTag'):
    nic += ',tag=' + str(network['vlanTag'])
ipconfig = 'ip=' + network['ip'] + '/' + str(network['prefix'])
if network.get('gateway'):
    ipconfig += ',gw=' + network['gateway']
nameservers = ' '.join(network.get('dnsServers') or [])

def run(*args):
    return subprocess.check_output(args, text=True).strip()

def config():
    return json.loads(run('pvesh', 'get', '/nodes/' + spec['nodeName'] + '/qemu/' + vmid + '/config', '--current', '1', '--output-format', 'json'))

def progress(percent):
    print(json.dumps({'type':'progress','percent':percent}), flush=True)

def restore_error(code):
    print(json.dumps({'type':'error','code':code,'message':code}), flush=True)
    sys.exit(code)

def prepare_restore(source, target):
    # The pinned 0.1.0 VMA lacks the vzdump mapping required by qmrestore.
    # Make a private sparse copy from the file verified under the deployment lock.
    source.seek(0)
    try:
        subprocess.check_output(['zstd','-q','-d','--sparse','-o',str(target),'-'], stdin=source)
        with target.open('r+b') as image:
            prefix = image.read(64)
            if len(prefix) != 64 or prefix[:8] != b'VMA' + bytes([0, 0, 0, 0, 1]):
                restore_error('GATEWAY_VMA_INVALID')
            header_size = struct.unpack_from('>I', prefix, 56)[0]
            if header_size < 12288 or header_size > 1048576:
                restore_error('GATEWAY_VMA_INVALID')
            header = bytearray(prefix + image.read(header_size - 64))
            original_checksum = bytes(header[32:48])
            header[32:48] = bytes(16)
            if len(header) != header_size or hashlib.md5(header, usedforsecurity=False).digest() != original_checksum:
                restore_error('GATEWAY_VMA_INVALID')
            header[32:48] = original_checksum
            # Append a replacement config in the VMA header padding. Device offsets stay valid.
            base, used = struct.unpack_from('>II', header, 48)
            config_offset = base + struct.unpack_from('>I', header, 3068)[0]
            length = struct.unpack_from('<H', header, config_offset)[0]
            config = header[config_offset+2:config_offset+2+length]
            if b'#qmdump#map:scsi0:drive-scsi0:' in config:
                return
            if hashlib.sha256(header).hexdigest() != '61267d9e71e578646d11b12b9fba01652328ae96c1e05a1b0705a2ea34090fe3':
                restore_error('GATEWAY_VMA_INVALID')
            config += b'#qmdump#map:scsi0:drive-scsi0:local-lvm:raw:\n'
            blob = struct.pack('<H', len(config)) + config
            if base + used + len(blob) > len(header):
                restore_error('GATEWAY_VMA_INVALID')
            header[base+used:base+used+len(blob)] = blob
            struct.pack_into('>I', header, 3068, used)
            struct.pack_into('>I', header, 52, used + len(blob))
            header[32:48] = bytes(16)
            header[32:48] = hashlib.md5(header, usedforsecurity=False).digest()
            image.seek(0)
            image.write(header)
    except (OSError, subprocess.CalledProcessError):
        restore_error('GATEWAY_UNPACK_FAILED')

def checked_config():
    row = config()
    if (row.get('description','').strip() != marker or row.get('name') != name or row.get('template')
            or row.get('protection') != 1 or row.get('onboot') != 1 or row.get('lock')):
        message = 'VM ' + vmid + ' identity mismatch. Inspect the previous restore before retrying.'
        print(json.dumps({'type':'error','code':'GATEWAY_VM_UNCONFIRMED','message':message}), flush=True)
        sys.exit(message)
    if (not matches_network(row, network)
            or 'cloudinit' not in row.get('ide2','') or not row.get('scsi0','').startswith(storage + ':')
            or int(row.get('cores', 0)) != resources['cpus'] or int(row.get('memory', 0)) != resources['memoryGB'] * 1024):
        sys.exit('Gateway network or resource configuration changed. Check VM ' + vmid)
    return row

def check_boot_disk(row):
    if 'size=' + str(resources['diskGB']) + 'G' not in row['scsi0'].split(','):
        sys.exit('Gateway boot disk size differs from deployment settings. Check VM ' + vmid)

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
        restore_error('GATEWAY_IMAGE_MISMATCH')
    check_network(spec['nodeName'], network)
    progress(20)
    machines = json.loads(run('pvesh','get','/cluster/resources','--type','vm','--output-format','json'))
    if not any(str(vm['vmid']) == vmid for vm in machines):
        # Finish the local receipt even if the SSH client disconnects during restore.
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        with tempfile.TemporaryDirectory(prefix='.restore-' + vmid + '-', dir=str(archive.parent)) as restore_dir:
            restore_archive = pathlib.Path(restore_dir) / ('vzdump-qemu-' + vmid + '-' + time.strftime('%Y_%m_%d-%H_%M_%S') + '.vma')
            prepare_restore(stream, restore_archive)
            try:
                run('qmrestore',str(restore_archive),vmid,'--storage',storage,'--unique','1')
            except subprocess.CalledProcessError:
                restore_error('GATEWAY_RESTORE_FAILED')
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
            '--nameserver',nameservers,'--cores',str(resources['cpus']),'--memory',str(resources['memoryGB']*1024),
            '--onboot','1','--protection','1')
    row = checked_config()
    receipt.unlink(missing_ok=True)
    progress(65)
    if run('qm','status',vmid) == 'status: stopped':
        if 'size=3G' in row['scsi0'].split(','):
            run('qm','resize',vmid,'scsi0','8G','--digest',row['digest'])
        row = checked_config()
        if resources['diskGB'] > 8 and 'size=8G' in row['scsi0'].split(','):
            run('qm','resize',vmid,'scsi0',str(resources['diskGB'])+'G','--digest',row['digest'])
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

function registerGateway(db, node, report, network, actorId, mode = 'isolated', resources = { cpus: 2, memoryGB: 1, diskGB: 8 }) {
  const { vmid, name, identity, version, ingress } = report;
  return addRow(db, 'infraVms', {
    nodeId: node.id, pveNode: node.pve.nodeName, vmid, name, role: 'gateway',
    gatewayIdentity: identity, gatewayVersion: version, gatewayScope: templateNodeScope(node),
    gatewayMode: mode, protected: true, claimedBy: actorId,
    gatewayNetwork: network, gatewayIngress: ingress, managementIp: network.ip, managementUrl: '', notes: '', boundNodeId: node.id,
    cpus: resources.cpus, memoryGB: resources.memoryGB, diskGB: resources.diskGB, bridge: network.bridge,
  });
}

async function ensureGatewayPortMappings({ store, ikuaiFactory, node, network, gatewayIdentity }) {
  if (!node.ikuai || !ikuaiFactory || !['mock', 'v4', 'legacy'].includes(node.ikuai.mode)) {
    throw Object.assign(new Error('请先配置节点 iKuai 连接，才能自动映射网关 80、443 端口'), { retryable: false });
  }
  const client = ikuaiFactory(node);
  if (client.configured === false) throw Object.assign(new Error('iKuai 连接尚未配置，无法自动映射网关端口'), { retryable: false });
  const wanInterface = node.ikuai.wanInterface || 'wan1';
  let publicIp = '';
  if (typeof client.getWanInterfaces === 'function') {
    const wan = (await client.getWanInterfaces()).find(row => row.name === wanInterface && row.enabled);
    publicIp = wan?.publicAddress || '';
  }
  publicIp ||= node.ikuai.publicHost;
  if (!isIPv4(publicIp)) throw Object.assign(new Error('未能从所选 iKuai WAN 获取公网 IPv4 地址，请检查 WAN 连接和配置'), { retryable: false });
  for (const port of [80, 443]) {
    // iKuai limits rule names to 15 characters. Keep the port within that limit.
    const routerComment = 'GW' + gatewayIdentity.slice(0, 9) + '-' + port;
    let rule = store.write(db => {
      db.natRules ||= [];
      const existing = db.natRules.find(row => row.gatewayIdentity === gatewayIdentity && row.publicPort === port && row.protocol === 'tcp');
      if (existing) {
        if (existing.nodeId !== node.id || existing.wanInterface !== wanInterface || existing.publicIp !== publicIp
            || existing.privateIp !== network.ip || existing.privatePort !== port) {
          throw Object.assign(new Error('网关端口映射与当前节点配置不一致，请核对 iKuai 规则'), { retryable: false });
        }
        return existing;
      }
      const routerNodes = new Set(db.computeNodes.filter(target => sameNatRouter(node, target)).map(target => target.id));
      routerNodes.add(node.id);
      if (db.natRules.some(row => routerNodes.has(row.nodeId) && (row.wanInterface || 'wan1') === wanInterface && natPortInUse(row, port, 'tcp'))) {
        throw Object.assign(new Error('iKuai 公网端口已被占用，无法映射到网关'), { retryable: false });
      }
      const created = normalizeNatRule({ nodeId: node.id, wanInterface, publicIp, publicPort: port, privateIp: network.ip, privatePort: port, protocol: 'tcp', status: 'pending' });
      Object.assign(created, { gatewayIdentity, routerComment });
      db.natRules.push(created);
      return created;
    });
    if (rule.status === 'active' && rule.ikuaiRuleId) continue;
    try {
      await store.persist?.();
      const remoteRules = await client.getDnatRules();
      const expectedComment = client.ruleComment?.(rule.routerComment) ?? rule.routerComment;
      const owned = remoteRules.filter(remote => String(remote.comment || '').toLowerCase() === String(expectedComment).toLowerCase()
        && remote.interfaceName === wanInterface && Number(remote.wanPort) === port);
      let remote;
      if (owned.length) {
        if (owned.length !== 1 || !owned[0].id) throw new Error('无法确认网关映射归属');
        const actual = normalizeImportedDnat(owned[0], node, publicIp);
        if (actual.wanInterface !== wanInterface || actual.publicPort !== port || actual.privatePort !== port
            || actual.privateIp !== network.ip || actual.protocol !== 'tcp' || owned[0].enabled === 'no') throw new Error('现有网关映射目标不一致');
        remote = owned[0];
      } else {
        const conflict = remoteRules.some(item => {
          try { const actual = normalizeImportedDnat(item, node, publicIp); return actual.wanInterface === wanInterface && natRulesOverlap(actual, rule); }
          catch { return false; }
        });
        if (conflict) throw new Error('iKuai 公网端口已被占用，无法映射到网关');
        // Retain old comments when adopting existing rules, and persist the new name
        // before creation so retries can reconcile a lost router acknowledgement.
        store.write(db => { db.natRules.find(row => row.id === rule.id).routerComment = routerComment; });
        await store.persist?.();
        remote = await client.addDnat({ interfaceName: wanInterface, srcAddr: node.ikuai.srcAddr || '', lanAddr: network.ip,
          lanPort: port, wanPort: port, protocol: 'tcp', comment: routerComment });
      }
      if (!remote?.id) throw new Error('iKuai 未确认网关映射结果');
      store.write(db => { const current = db.natRules.find(row => row.id === rule.id); if (current) Object.assign(current, { ikuaiRuleId: remote.id, status: 'active', error: '', updatedAt: now() }); });
      await store.persist?.();
    } catch (error) {
      store.write(db => { const current = db.natRules.find(row => row.id === rule.id); if (current) Object.assign(current, { status: 'failed', error: String(error.message).slice(0, 1000), updatedAt: now() }); });
      await store.persist?.();
      throw Object.assign(new Error('网关 ' + port + ' 端口自动映射失败：' + error.message), { retryable: false, cause: error });
    }
  }
}

function matchesGatewayNetwork(network, saved) {
  return network && saved && Object.keys(network).every(key => isDeepStrictEqual(network[key], saved[key]));
}

// Recover a lost acknowledgement using only the saved reservation and a live guest check.
// No restore, power operation or configuration write is needed on PVE.
export async function recoverGateway({ store, addressId, reservation, actor, verify }) {
  const unavailable = () => Object.assign(new Error('网关接管未确认，请核对原节点、虚拟机和网络'), { status: 409, code: 'GATEWAY_UNCONFIRMED' });
  function readTarget(db) {
    const entry = db.ipAddresses.find(row => row.id === addressId);
    const target = gatewayReleaseTarget(db, entry);
    if (!target || entry.gatewayReservation !== reservation || checkBinding(db, target.node, target.vmid, target.identity)) throw unavailable();
    const job = db.asyncJobs.find(row => row.id === reservation);
    const mode = job?.payload?.gatewayMode || 'isolated';
    const network = mode === 'public'
      ? productionGatewayNetwork(db, target.node, job.payload.network, { reservation })
      : gatewayNetwork(db, target.node, { reservation, addressId });
    const resources = mode === 'public' ? productionGatewayResources(job?.payload?.resources) : { cpus: 2, memoryGB: 1, diskGB: 8 };
    if (!resources) throw unavailable();
    if (!network || (job && !matchesGatewayNetwork(network, job.payload.network))) throw unavailable();
    return { ...target, network, job, mode, resources };
  }
  const { node, vmid, identity, scope, network, mode, resources } = readTarget(store.read());
  const gateway = { nodeId: node.id, vmid, gatewayIdentity: identity, gatewayScope: scope, gatewayMode: mode,
    gatewayNetwork: network, ...resources };
  const status = await verify(node, gateway).catch(() => null);
  if (!status?.active || !supportedGatewayVersion(status.version) || status.routes !== 0 || !status.configDigest) throw unavailable();
  return store.write(db => {
    const latest = readTarget(db);
    if (latest.identity !== identity || latest.scope !== scope || latest.vmid !== vmid || latest.node.pve.storage !== node.pve.storage
        || !matchesGatewayNetwork(network, latest.network)) throw unavailable();
    const result = { vmid, name: 'idc-web-gateway-' + vmid, version: status.version };
    const row = registerGateway(db, latest.node, { ...result, identity, ingress: 'recovered' }, network, actor.id, mode, resources);
    if (latest.job) {
      Object.assign(latest.job, { status: 'completed', result, error: '', updatedAt: row.createdAt,
        progress: { phase: 'completed', percent: 100, bytes: 100, total: 100 } });
    }
    log(db, actor, '核验并接管反向代理网关 ' + node.id + '/' + vmid);
    return { id: row.id, vmid };
  });
}

async function cleanupFailedGatewayVm({ node, vault, vmid, identity, sshRunner }) {
  const gateway = { vmid, gatewayIdentity: identity, name: 'idc-web-gateway-' + vmid };
  await sshRunner(nodeSshCredentials(node, vault), gatewayRemovalCommand(node, gateway, { keepTemplate: true, allowUnconfigured: true, allowRetry: true }), {
    timeoutMs: 600000, deadlineMs: 900000,
  });
}

function gatewayDeploymentWasInterrupted(error) {
  return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'SSH_CONNECTION_CLOSED', 'SSH_TIMEOUT'].includes(error?.code)
    || /connection lost|timed? out|socket|disconnected/i.test(String(error?.message || ''));
}

export async function deployGateway({ store, vault, node, job, driverFactory, sshRunner, ikuaiFactory, onProgress }) {
  checkNode(node, job);
  const vmid = String(job.payload.vmid || await driverFactory(node, vault).nextVmId());
  if (!/^[1-9]\d{2,8}$/.test(vmid) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(node.pve.storage)) {
    throw Object.assign(new Error('网关部署参数无效'), { retryable: false });
  }
  const identity = deploymentIdentity(job);
  const mode = job.payload.gatewayMode || 'isolated';
  const resources = mode === 'public' ? productionGatewayResources(job.payload.resources) : { cpus: 2, memoryGB: 1, diskGB: 8 };
  if (!resources) throw Object.assign(new Error('生产网关资源配置无效'), { retryable: false });
  let alreadyRegistered = false;
  const network = store.write(db => {
    const existingGateway = checkBinding(db, node, vmid, identity);
    alreadyRegistered = Boolean(existingGateway);
    const payload = db.asyncJobs.find(row => row.id === job.id).payload;
    const selected = existingGateway?.gatewayNetwork || (mode === 'public'
      ? productionGatewayNetwork(db, node, payload.network, { reservation: payload.vmid ? job.id : null })
      : gatewayNetwork(db, node, { reservation: payload.vmid ? job.id : null, addressId: payload.network?.addressId }));
    if (!matchesGatewayNetwork(selected, payload.network)) {
      throw Object.assign(new Error(mode === 'public'
        ? '请核对生产网关网络、默认网关、DNS 和公网入口配置'
        : '请核对隔离 NAT 网桥和可用内网地址'), { retryable: false });
    }
    if (!existingGateway) {
      const entry = db.ipAddresses.find(row => row.id === selected.addressId);
      Object.assign(entry, { status: 'reserved', gatewayReservation: job.id, cooldownUntil: '',
        gatewayTarget: { vmid, scope: job.payload.nodeScope, identity } });
    }
    payload.vmid = vmid;
    return selected;
  });
  if (alreadyRegistered) {
    if (mode === 'public') await ensureGatewayPortMappings({ store, ikuaiFactory, node, network, gatewayIdentity: identity });
    return { vmid, name: 'idc-web-gateway-' + vmid, version: gatewayComponent.version };
  }
  await store.persist?.();
  checkNode(store.read().computeNodes.find(row => row.id === node.id), job);
  const command = gatewayDeploymentCommand({ nodeName: node.pve.nodeName, storage: node.pve.storage, vmid, identity, network, resources });
  const result = await sshRunner(nodeSshCredentials(node, vault), command, {
    timeoutMs: 600000, deadlineMs: 900000,
    onLine(event) {
      if (event?.type === 'progress') onProgress({ phase: 'importing', bytes: event.percent, total: 100 });
    },
  }).catch(error => {
    const message = {
      GATEWAY_VM_UNCONFIRMED: '网关虚拟机身份未确认，请先核对上次恢复结果',
      GATEWAY_IMAGE_MISMATCH: '网关模板校验失败，请重新下载网关模板',
      GATEWAY_VMA_INVALID: '网关模板的系统盘映射异常，请核对模板版本',
      GATEWAY_UNPACK_FAILED: '网关模板解压失败，请检查节点的 zstd 和临时磁盘空间',
      GATEWAY_RESTORE_FAILED: 'PVE 恢复网关失败，请在节点任务日志中查看 VM ' + vmid + ' 的恢复记录',
    }[error.code];
    if (message) {
      if (['GATEWAY_RESTORE_FAILED', 'GATEWAY_VMA_INVALID', 'GATEWAY_UNPACK_FAILED'].includes(error.code)) {
        return cleanupFailedGatewayVm({ node, vault, vmid, identity, sshRunner }).then(() => { throw Object.assign(new Error(message), { code: error.code, retryable: false, cause: error }); }, cleanupError => {
          throw Object.assign(new Error(message + '；自动清理未确认，请重试任务并核对虚拟机'), { code: error.code, retryable: false, cause: cleanupError });
        });
      }
      throw Object.assign(new Error(message), { code: error.code, retryable: false, cause: error });
    }
    if (!gatewayDeploymentWasInterrupted(error)) {
      return cleanupFailedGatewayVm({ node, vault, vmid, identity, sshRunner }).then(() => { throw error; }, cleanupError => {
        throw Object.assign(error, { message: error.message + '；自动清理未确认，请重试任务并核对虚拟机', cleanupError });
      });
    }
    throw error;
  });
  let report;
  try {
    report = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
  } catch {
    const error = new Error('网关部署结果尚未确认');
    await cleanupFailedGatewayVm({ node, vault, vmid, identity, sshRunner }).catch(() => {
      error.message += '；自动清理未确认，请重试任务并核对虚拟机';
    });
    throw error;
  }
  if (report.vmid !== vmid || report.identity !== identity || report.version !== gatewayComponent.version
      || report.name !== 'idc-web-gateway-' + vmid || !['node', 'guest'].includes(report.ingress)) {
    const error = new Error('网关部署结果尚未确认');
    await cleanupFailedGatewayVm({ node, vault, vmid, identity, sshRunner }).catch(cleanupError => {
      error.message += '；自动清理未确认，请重试任务并核对虚拟机';
    });
    throw error;
  }
  if (mode === 'public') await ensureGatewayPortMappings({ store, ikuaiFactory, node, network, gatewayIdentity: identity });
  store.write(db => {
    checkNode(db.computeNodes.find(row => row.id === node.id), job);
    if (checkBinding(db, node, vmid, identity)) return;
    registerGateway(db, node, report, network, job.payload.actorId, mode, resources);
    log(db, { id: job.payload.actorId }, '部署反向代理网关 ' + node.id + '/' + vmid);
  });
  onProgress({ phase: 'completed', bytes: 100, total: 100 });
  return { vmid, name: report.name, version: report.version };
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
  if (!force && (db.websites?.some(site => site.gatewayId === gateway.id)
      || db.ipAddresses.some(entry => entry.websiteGatewayId === gateway.id))) blocked('请先清理网关上的网站');
  const bound = db.instances.some(instance => instance.status !== 'deleted' && String(instance.pve?.vmid) === String(gateway.vmid)
    && ((instance.pve?.nodeId || instance.node) === node.id || (!instance.pve?.nodeId && instance.pve?.node === node.pve.nodeName)));
  if (bound || db.infraVms.some(row => row.id !== gateway.id && row.nodeId === node.id && String(row.vmid) === String(gateway.vmid))) {
    blocked('网关 VMID 已被占用，请核对节点');
  }
}

export function gatewayRemovalCommand(node, gateway, { keepTemplate = true, allowUnconfigured = false, allowRetry = false } = {}) {
  const spec = { node: node.pve.nodeName, path: gatewayComponent.path,
    ...(gateway && { vmid: String(gateway.vmid), identity: gateway.gatewayIdentity, name: gateway.name,
      storage: node.pve.storage, keepTemplate, allowUnconfigured, allowRetry }) };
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
            pristine = (spec.get('allowUnconfigured') and row.get('name') == 'idc-web-gateway'
                    and not row.get('description','').strip() and not row.get('template') and not row.get('lock')
                    and not row.get('net0') and 'cloudinit' in row.get('ide2','')
                    and row.get('scsi0','').startswith(spec.get('storage','') + ':'))
            if not (identified or pristine):
                message = 'Gateway VM identity changed. Inspect VM ' + vmid
                print(json.dumps({'type':'error','code':'GATEWAY_VM_UNCONFIRMED','message':message}), flush=True)
                sys.exit(message)
            if not spec.get('allowRetry'):
                archive.with_name('.released-' + spec['identity']).touch()
            run('qm','set',vmid,'--digest',row['digest'],'--protection','0')
            if run('qm','status',vmid) != 'status: stopped':
                run('qm','stop',vmid)
            if run('qm','status',vmid) != 'status: stopped':
                sys.exit('Gateway stop unconfirmed')
            run('qm','destroy',vmid,'--purge','1','--destroy-unreferenced-disks','1')
        if not absent():
            sys.exit('Gateway removal unconfirmed')
        if not spec.get('allowRetry'):
            archive.with_name('.released-' + spec['identity']).touch()
        archive.with_name('.restore-' + vmid + '-' + spec['identity']).unlink(missing_ok=True)
        if not spec.get('keepTemplate'):
            archive.unlink(missing_ok=True)
            archive.with_name(archive.name + '.part').unlink(missing_ok=True)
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
  if (gateway?.gatewayIdentity && ikuaiFactory) {
    const rules = (store.read().natRules || []).filter(row => row.gatewayIdentity === gateway.gatewayIdentity);
    for (const rule of rules) await removeNatMapping(store, ikuaiFactory, rule);
  }
  store.write(db => {
    const currentNode = db.computeNodes.find(row => row.id === node.id);
    if (templateNodeScope(currentNode) !== job.payload.nodeScope) throw new Error('网关部署目标已变更或停用');
    checkGatewayRemoval(db, currentNode, gateway, job.id, { force });
    if (gateway) {
      if (force) {
        const siteIds = new Set((db.websites || []).filter(site => site.gatewayId === gateway.id).map(site => String(site.id)));
        db.websites = (db.websites || []).filter(site => site.gatewayId !== gateway.id);
        for (const entry of db.ipAddresses) {
          if (entry.websiteGatewayId === gateway.id) delete entry.websiteGatewayId;
        }
        for (const pending of db.asyncJobs) {
          if (pending.status !== 'pending') continue;
          if ((pending.type === 'website_sync' && pending.targetId === String(gateway.id))
              || (['website_issue', 'website_review'].includes(pending.type) && siteIds.has(pending.targetId))) {
            Object.assign(pending, { status: 'cancelled', error: '网关已强制删除', lockedBy: '', lockedAt: '', updatedAt: now() });
          }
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
    log(db, { id: job.payload.actorId }, gateway ? (force ? '强制删除反向代理网关及关联网站配置 ' : '删除反向代理网关 ') + node.id + '/' + gateway.vmid : '删除网关模板 ' + node.id);
  });
  return { deleted: true, ...(gateway && { vmid: gateway.vmid }) };
}
