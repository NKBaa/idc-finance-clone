import { X509Certificate } from 'node:crypto';
import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';
import { templateNodeScope } from './template-delivery.mjs';
import { checkGatewayNetwork, supportedGatewayVersion } from './web-gateway.mjs';

// All requests originate inside the isolated gateway. Never follow redirects or resolve an origin by name.
const probe = String.raw`import http.client, json, random, signal, socket, ssl, sys
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit

class Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.links = set()
    def handle_starttag(self, tag, attrs):
        if tag != 'a':
            return
        href = dict(attrs).get('href')
        if not href or href.startswith('#') or '\\' in href:
            return
        try:
            link = urlsplit(urljoin(base, href))
        except ValueError:
            return
        proxy_path = request.get('path') or '/'
        modifier = request.get('modifier') or 'prefix'
        matches_proxy = proxy_path == '/' or link.path == proxy_path or (modifier == 'prefix' and link.path.startswith(proxy_path))
        if (link.scheme == scheme and link.netloc.lower() == domain and not link.query and matches_proxy
                and 1 < len(link.path) <= 512 and not link.path.startswith('//')):
            self.links.add(quote(link.path, safe='/%-._~'))
    def handle_data(self, data):
        self.parts.append(data.strip())

def read_page(path):
    with socket.create_connection((request['address'],request['port']),3) as conn:
        stream = ssl.create_default_context().wrap_socket(conn,server_hostname=request.get('sni') or domain) if request['https'] else conn
        with stream:
            target = (request.get('folder') or '') + path + ((request.get('index') or '') if path == '/' else '')
            stream.sendall(('GET '+target+' HTTP/1.1\r\nHost: '+(request.get('host') or domain)+'\r\nAccept: text/html,text/plain,application/json\r\nConnection: close\r\n\r\n').encode('ascii'))
            response = http.client.HTTPResponse(stream)
            response.begin()
            kind = response.headers.get_content_type()
            text, links = '', set()
            if response.status == 200:
                body = response.read(65536).decode('utf-8','replace')
                if kind == 'text/html':
                    html = Text()
                    html.feed(body)
                    html.close()
                    text, links = ' '.join(html.parts), html.links
                elif kind in ('text/plain','application/json') or kind.endswith('+json'):
                    text = body
            return {'path':path, 'status':response.status, 'text':text.strip()[:5000 if path == '/' else 2000]}, links

def timeout(*args):
    raise TimeoutError('Sampling deadline exceeded')

def sample(path, seconds):
    # Bound slow reads within the guest exec deadline, even when data keeps trickling in.
    if not hasattr(signal, 'alarm'):
        return read_page(path)
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(seconds)
    try:
        return read_page(path)
    finally:
        signal.alarm(0)

request = json.load(sys.stdin)
if request['mode'] == 'logs':
    import pathlib
    path = pathlib.Path('/var/lib/caddy/idc-site-' + str(int(request['siteId'])) + '.log')
    entries = []
    if path.is_file() and not path.is_symlink():
        with path.open('rb') as stream:
            stream.seek(max(0, path.stat().st_size - 524288))
            for line in reversed(stream.read(524288).splitlines()):
                try:
                    row = json.loads(line)
                    req = row['request']
                    entries.append(dict(at=row['ts'], domain=req['host'].split(':')[0].lower(), method=req['method'][:16],
                        path=req['uri'].split('?')[0][:240], ip=req['remote_ip'], status=row['status'], bytes=row['size']))
                except (KeyError, ValueError, TypeError, AttributeError):
                    continue
                if len(entries) == 100: break
    print(json.dumps(dict(entries=entries)))
    sys.exit(0)
root = '/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt'
if request['mode'] == 'root':
    with open(root, encoding='ascii') as cert:
        print(json.dumps({'pem':cert.read(16384)}))
    sys.exit(0)
domain = request['domain']
probe_path = request.get('path') or '/'
if not probe_path.startswith('/') or '\x00' in probe_path:
    raise ValueError('Invalid probe path')
if request['mode'] == 'certificate':
    if request.get('fingerprint'):
        ca = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ca.check_hostname = False
        ca.verify_mode = ssl.CERT_NONE
    else:
        ca = ssl.create_default_context(cafile=root) if request.get('tlsMode') == 'internal' else ssl.create_default_context()
    with socket.create_connection(('127.0.0.1',443),3) as conn, ca.wrap_socket(conn,server_hostname=domain) as secure:
        if request.get('fingerprint'):
            print(json.dumps({'pem':ssl.DER_cert_to_PEM_cert(secure.getpeercert(binary_form=True))}))
            sys.exit(0)
        print(json.dumps({'expires':ssl.cert_time_to_seconds(secure.getpeercert()['notAfter']),
            'pem':ssl.DER_cert_to_PEM_cert(secure.getpeercert(binary_form=True))}))
else:
    scheme = 'https' if request['https'] else 'http'
    base = scheme + '://' + domain + probe_path
    homepage, links = sample(probe_path, 8)
    pages = [homepage]
    for path in random.sample(sorted(links), min(2, len(links))):
        try:
            page, _ = sample(path, 4)
            pages.append(page)
        except (OSError, http.client.HTTPException, ValueError):
            continue
    print(json.dumps({'pages':pages},ensure_ascii=False))`;

// Run alongside the agent so installed 0.1.0 images also attest the live Caddy config.
const attest = String.raw`import fcntl, grp, hashlib, http.client, json, os, pathlib, pwd, subprocess, sys
operation = sys.argv[1]
env = {**os.environ, 'HOME': '/root', 'XDG_CONFIG_HOME': '/root/.config'}
maintenance = open('/run/idc-gateway-maintenance.lock', 'a')
fcntl.flock(maintenance, fcntl.LOCK_EX)
journal = pathlib.Path('/usr/local/bin/.idc-gateway-upgrade.json')
if journal.exists() and json.loads(journal.read_text()).get('phase') == 'installing':
    sys.exit('Gateway upgrade recovery required')
caddy_uid = pwd.getpwnam('caddy').pw_uid
caddy_gid = grp.getgrnam('caddy').gr_gid
for directory in ('/var/lib/caddy', '/var/lib/caddy/.local', '/var/lib/caddy/.local/share', '/var/lib/caddy/.local/share/caddy'):
    os.makedirs(directory, mode=0o750, exist_ok=True)
    os.chown(directory, caddy_uid, caddy_gid)
    os.chmod(directory, 0o750)
try:
    result = json.loads(subprocess.check_output(
        ['/usr/local/bin/idc-gateway', operation], stdin=sys.stdin, env=env, stderr=subprocess.PIPE))
except subprocess.CalledProcessError as error:
    detail = (error.stderr or b'').decode('utf-8', 'replace').strip().replace('\n', ' ')[:700]
    sys.exit('Gateway agent failed (exitcode ' + str(error.returncode) + '): ' + (detail or 'no error output'))
path = '/etc/caddy/Caddyfile'
disk = pathlib.Path(path).read_bytes()
conn = http.client.HTTPConnection('127.0.0.1', 2019, timeout=3)
conn.request('GET', '/config/')
response = conn.getresponse()
if response.status != 200:
    sys.exit('Caddy runtime unavailable')
live = json.load(response)
if operation == 'apply' or sys.argv[2:] == ['verify']:
    try:
        expected = json.loads(subprocess.check_output(
            ['/usr/bin/caddy','adapt','--config',path,'--adapter','caddyfile'],
            timeout=4, env=env, stderr=subprocess.PIPE))
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or b'').decode('utf-8', 'replace').strip().replace('\n', ' ')[:700]
        sys.exit('Caddy configuration validation failed (exitcode ' + str(error.returncode) + '): ' + (detail or 'no error output'))
    except subprocess.TimeoutExpired:
        sys.exit('Caddy configuration validation timed out')
    if live != expected:
        sys.exit('Caddy runtime differs from applied configuration')
result['configDigest'] = hashlib.sha256(disk + b'\0' + json.dumps(live,sort_keys=True).encode()).hexdigest()
print(json.dumps(result))`;

const nodeCommand = String.raw`import json, socket, subprocess, sys
${checkGatewayNetwork}
request = json.load(sys.stdin)
node, vmid = request['node'], request['vmid']
if socket.gethostname().split('.')[0] != node:
    sys.exit('Gateway node changed')
config = json.loads(subprocess.check_output(['pvesh','get','/nodes/'+node+'/qemu/'+vmid+'/config','--current','1','--output-format','json']))
if (config.get('name') != 'idc-web-gateway-' + vmid or config.get('description','').strip() != 'idc-infrastructure:' + request['identity']
        or config.get('template') or not config.get('protection') or not matches_network(config, request.get('network'))):
    sys.exit('Gateway identity or isolation mismatch')
if request.get('network'):
    check_network(node, request['network'])
if request['data'].get('recover'):
    disk = config.get('scsi0','')
    if (config.get('lock') or not config.get('onboot') or 'cloudinit' not in config.get('ide2','')
            or not disk.startswith(request['data']['storage'] + ':') or 'size=8G' not in disk.split(',')):
        sys.exit('Gateway deployment incomplete')
operation = request['operation']
cmd = ['/usr/bin/python3','-c',request['program'],operation]
if operation == 'status' and request['data'].get('verify'):
    cmd.append('verify')
result = json.loads(subprocess.check_output(['qm','guest','exec',vmid,'--timeout','22','--pass-stdin','1','--',*cmd],
                    input=json.dumps(request['data']).encode(),timeout=27))
if result.get('exitcode') != 0 or result.get('out-truncated'):
    detail = str(result.get('err-data') or '').strip().replace('\n', ' ').replace('\r', ' ')[-600:]
    code = result.get('exitcode', 'unknown')
    suffix = ': ' + detail if detail else ''
    if result.get('out-truncated'):
        suffix += ' (guest output truncated)'
    sys.exit('Gateway operation failed (exitcode ' + str(code) + ')' + suffix)
print(result['out-data'])`;

export function websiteAgent(node, gateway, vault, sshRunner = runSshCommand) {
  if (!['isolated', 'public'].includes(gateway.gatewayMode) || gateway.gatewayScope !== templateNodeScope(node)
      || !node.enabled || gateway.nodeId !== node.id || !/^[1-9]\d{2,8}$/.test(gateway.vmid)
      || !/^[a-f0-9]{64}$/.test(gateway.gatewayIdentity)) throw new Error('隔离网关身份待核对');
  const command = 'python3 -c "import base64;exec(base64.b64decode(\'' + Buffer.from(nodeCommand).toString('base64') + '\'))"';
  async function request(operation, data) {
    const input = JSON.stringify({ node: node.pve.nodeName, vmid: String(gateway.vmid), identity: gateway.gatewayIdentity,
      operation, data: operation === 'probe' ? { ...data, tlsMode: gateway.gatewayMode === 'isolated' ? 'internal' : 'public' } : data,
      network: gateway.gatewayNetwork, program: operation === 'probe' ? probe : attest });
    if (Buffer.byteLength(input) > 900000) throw new Error('网关配置超出容量');
    const result = await sshRunner(nodeSshCredentials(node, vault), command, { input, timeoutMs: 35000, deadlineMs: 40000 });
    const report = JSON.parse(result.stdout);
    if (operation !== 'probe' && (!report.active || !supportedGatewayVersion(report.version)
        || !Number.isSafeInteger(report.revision))) throw new Error('网关服务状态异常');
    return report;
  }
  return {
    status: async ({ recover = false, verify = false } = {}) => {
      const report = await request('status', { verify: verify || recover, ...(recover && { recover, storage: node.pve.storage }) });
      if (!/^[a-f0-9]{64}$/.test(report.configDigest)) throw new Error('网关配置尚未确认');
      return report;
    },
    async apply(snapshot) {
      const routes = snapshot.routes.map(route => {
        if (!route.certificate) return route;
        const { pem, keyEnc } = route.certificate;
        return { ...route, certificate: { pem, key: vault.decrypt(keyEnc) } };
      });
      const report = await request('apply', { ...snapshot, routes });
      if (report.revision !== snapshot.revision || report.routes !== snapshot.routes.length
          || !/^[a-f0-9]{64}$/.test(report.configDigest)) throw new Error('网关配置尚未确认');
      return report;
    },
    inspect: route => request('probe', { ...route, mode: 'inspect' }),
    accessLogs: siteId => request('probe', { siteId, mode: 'logs' }),
    async rootCertificate() {
      const { pem } = await request('probe', { mode: 'root' });
      const cert = new X509Certificate(pem);
      if (!cert.ca || !cert.checkIssued(cert) || !cert.verify(cert.publicKey)
          || !(Date.parse(cert.validFrom) <= Date.now() && Date.now() < Date.parse(cert.validTo))) {
        throw new Error('本地根证书无效');
      }
      return { pem: cert.toString(), fingerprint: cert.fingerprint256 };
    },
    async certificate(domain, fingerprint, observed) {
      const { expires, pem } = await request('probe', { domain, mode: 'certificate', fingerprint });
      if (pem || fingerprint) {
        const cert = new X509Certificate(pem);
        if ((fingerprint && cert.fingerprint256 !== fingerprint) || !cert.checkHost(domain)) throw new Error('部署的证书与预期不一致');
        if (observed) observed[domain] = { issuer: cert.issuer, fingerprint: cert.fingerprint256 };
        return new Date(cert.validTo).toISOString();
      }
      return new Date(expires * 1000).toISOString();
    },
  };
}
