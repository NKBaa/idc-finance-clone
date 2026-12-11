import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import ssh2 from 'ssh2';
import { buildNodeTransferScript } from '../src/node-transfer-script.mjs';
import { readSshHostFingerprint, runNodeTransfer } from '../src/node-ssh.mjs';
import { normalizeComputeNode } from '../src/node-management.mjs';
import { SecretVault } from '../src/vault.mjs';

test('a paused upload sends EOF to the running SSH command and retains acknowledged progress', { timeout: 8000 }, async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
  const sessions = new Set();
  let receivedPayload, receivedEof = false;
  const sshServer = new ssh2.Server({ hostKeys: [privateKey] }, client => {
    sessions.add(client);
    client.once('close', () => sessions.delete(client));
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.username === 'backup-test' && ctx.password === 'upload-test-password') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('session', accept => accept().on('exec', acceptCommand => {
      const channel = acceptCommand();
      let input = '';
      channel.on('data', data => {
        if (receivedPayload) return;
        input += data.toString('utf8');
        const newline = input.indexOf('\n');
        if (newline < 0) return;
        receivedPayload = JSON.parse(input.slice(0, newline));
        channel.write(JSON.stringify({ type: 'progress', bytes: 1024, total: 2048 }) + '\n');
      });
      channel.on('end', () => {
        receivedEof = true;
        channel.exit(2);
        channel.end();
      });
    }));
  });
  sshServer.listen(0, '127.0.0.1');
  await once(sshServer, 'listening');
  t.after(() => {
    for (const client of sessions) client.end();
    sshServer.close();
  });
  const host = '127.0.0.1';
  const port = sshServer.address().port;
  const vault = new SecretVault('local-backup-ssh-test-key');
  const node = normalizeComputeNode({
    id: 'backup-ssh-test', driverType: 'mock',
    ssh: { enabled: true, host, port, username: 'backup-test', hostKeyFingerprint: await readSshHostFingerprint(host, port) },
    sshPassword: 'upload-test-password',
  }, null, { vault });
  const controller = new AbortController();
  const reason = new Error('upload paused');
  const events = [];
  await assert.rejects(runNodeTransfer(node, vault, { op: 'upload', protocol: 's3' }, {
    signal: controller.signal,
    onEvent: event => {
      events.push(event);
      controller.abort(reason);
    },
  }), error => error === reason);
  assert.equal(receivedPayload.watchInput, true);
  assert.equal(receivedEof, true);
  assert.equal(events[0]?.bytes, 1024);
});

test('node-side protocol cleanup requires confirmation and leaves a retryable manifest on failure', t => {
  const interpreter = ['python3', 'python'].find(command => spawnSync(command, ['-c', 'import sys; sys.exit(0)'], { timeout: 5000 }).status === 0);
  if (!interpreter) return t.skip('Python 3 is required to exercise the node-side script');
  const checks = String.raw`
from ftplib import error_perm
from types import SimpleNamespace
import io
import os
import tempfile
import urllib.error
class FakeFtp:
    def __init__(self, names): self.names = names
    def delete(self, path): raise error_perm('550 action not performed')
    def mlsd(self, directory): return [(name, {}) for name in self.names]
    def quit(self): pass
class FakeResponse:
    status = 204
    headers = {}
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def read(self): return b''

def expect_failure(run, error_type, code=None):
    try:
        run()
    except error_type as error:
        if code: assert error.code == code, error
    else:
        raise AssertionError('unsafe remote result was accepted')

original_s3_request = s3_request
s3_request = lambda *args, **kwargs: (404, {}, b'')
expect_failure(lambda: test_connection('s3', {'endpoint': 'https://backup.invalid', 'bucket': 'bucket'}, {}), TransferError, 'S3_TEST_FAILED')
s3_request = original_s3_request
original_http_request = http_request

part_pages = []
def list_parts(method, url, body, auth, region, config):
    query = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    marker = int(query.get('part-number-marker', ['0'])[0])
    part_pages.append(marker)
    start, end = (1, 1000) if marker == 0 else (1001, 1002)
    items = ''.join('<Part><PartNumber>%d</PartNumber><ETag>"e%d"</ETag><Size>1048576</Size></Part>' % (i, i) for i in range(start, end + 1))
    page = '<ListPartsResult><IsTruncated>%s</IsTruncated>%s<NextPartNumberMarker>%d</NextPartNumberMarker></ListPartsResult>' % ('true' if marker == 0 else 'false', items, end)
    return 200, {}, page.encode()
s3_request = list_parts
recovered = s3_list_parts('https://backup.invalid/object?uploadId=id', {}, 'us-east-1', {}, 1002 * 1048576, 1048576)
assert part_pages == [0, 1000], part_pages
assert len(recovered) == 1002 and recovered[1002] == '"e1002"'
s3_request = original_s3_request

with tempfile.NamedTemporaryFile(delete=False) as source_file:
    source_file.write(b'abcdef')
    source_path = source_file.name
class ResumeFtp:
    def __init__(self): self.binary = False; self.commands = []; self.saved = b''
    def cwd(self, directory): pass
    def voidcmd(self, command): self.commands.append(command); self.binary = command == 'TYPE I'
    def size(self, path): assert self.binary; return 2
    def storbinary(self, command, handle, blocksize, rest=None):
        assert self.binary; self.commands.append(('REST', rest)); self.saved = handle.read()
    def rename(self, source, target): self.commands.append(('RENAME', source, target))
    def close(self): pass
ftp_client = ResumeFtp()
ftp_connect = lambda *_: ftp_client
try:
    ftp_upload(source_path, 'archive', {'host': 'backup.invalid'}, {}, 1024 * 1024, {})
    assert ftp_client.commands[0] == 'TYPE I', ftp_client.commands
    assert ('REST', 2) in ftp_client.commands and ftp_client.saved == b'cdef', ftp_client.commands
finally:
    os.unlink(source_path)

def missing_dav(method, url, headers, **kwargs):
    assert method == 'PROPFIND' and url == 'https://backup.invalid/archive'
    assert headers['Depth'] == '0'
    return 404, {}, b''
http_request = missing_dav
dav_config = {'endpoint': 'https://backup.invalid', 'basePath': '/archive'}
expect_failure(lambda: test_connection('webdav', dav_config, {}), TransferError, 'WEBDAV_TEST_FAILED')
http_request = lambda *args, **kwargs: (207, {}, b'')
assert test_connection('webdav', dav_config, {})['ok']
http_request = original_http_request

seen = []
allow = False
def dav(method, url, **kwargs):
    name = url.rsplit('/', 1)[-1]
    seen.append((method, name))
    if method == 'GET': return 200, {}, b'{"name":"test.vma","completed":[0],"pending":1}'
    if name.endswith('000001') and not allow: return 202, {}, b''
    return (404 if name.endswith('000000') else 204), {}, b''
http_request = dav
remove_dav = lambda: remove_generic('webdav', 'test.vma', {'endpoint': 'https://backup.invalid'}, {}, {'completed': [2]})
expect_failure(remove_dav, TransferError, 'REMOTE_DELETE_UNCONFIRMED')
assert ('DELETE', 'test.vma.manifest.json') not in seen
allow = True
seen.clear()
assert remove_dav()['removed']
assert [name for method,name in seen if method == 'DELETE'] == ['test.vma.part-000000','test.vma.part-000001','test.vma.part-000002','test.vma.manifest.json']
expect_failure(lambda: webdav_put('https://backup.invalid/test.vma.part-000000', b'raw', {}, {}), TransferError, 'WEBDAV_UPLOAD_UNCONFIRMED')

http_request = original_http_request
original_urlopen = urllib.request.urlopen
original_sleep = time.sleep
attempts = []
def locked_once(request, **kwargs):
    attempts.append(request.get_method())
    if len(attempts) == 1:
        raise urllib.error.HTTPError(request.full_url, 423, 'Locked', {'Retry-After': '0'}, io.BytesIO(b'Locked'))
    return FakeResponse()
urllib.request.urlopen = locked_once
time.sleep = lambda _delay: None
assert http_request('PUT', 'https://backup.invalid/archive/part', data=b'part')[0] == 204
assert attempts == ['PUT', 'PUT'], attempts
attempts.clear()
def locked_post(request, **kwargs):
    attempts.append(request.get_method())
    raise urllib.error.HTTPError(request.full_url, 423, 'Locked', {}, io.BytesIO(b'Locked'))
urllib.request.urlopen = locked_post
expect_failure(lambda: http_request('POST', 'https://backup.invalid/archive?uploads'), TransferError, 'HTTP_ERROR')
assert attempts == ['POST']
attempts.clear()
try:
    http_request('PUT', 'https://backup.invalid/archive/part')
except TransferError as error:
    assert 'PUT /archive/part' in str(error), error
else:
    raise AssertionError('persistent resource lock was accepted')
urllib.request.urlopen = original_urlopen
time.sleep = original_sleep

ftp_connect = lambda *_: FakeFtp(['test.vma'])
expect_failure(lambda: remove_generic('ftp', 'test.vma', {}, {}), error_perm)
ftp_connect = lambda *_: FakeFtp([])
assert remove_generic('ftp', 'test.vma', {}, {})['removed']

sftp_batch = lambda *_: SimpleNamespace(stdout=b'sftp> ls -1a\n./test.vma.part\n')
expect_failure(lambda: remove_generic('sftp', 'test.vma', {}, {}), TransferError, 'REMOTE_DELETE_UNCONFIRMED')
sftp_batch = lambda *_: SimpleNamespace(stdout=b'.\n..\nother.vma\n')
assert remove_generic('sftp', 'test.vma', {}, {})['removed']

s3_request = lambda *args: (202, {}, b'')
expect_failure(lambda: remove_generic('s3', 'test.vma', {'endpoint': 'https://backup.invalid', 'bucket': 'test'}, {}, {'uploadId': 'known'}), TransferError, 'REMOTE_DELETE_UNCONFIRMED')
`;
  const result = spawnSync(interpreter, ['-c', 'import sys; exec(sys.stdin.buffer.read(), {"__name__": "node_protocol_test"})'], {
    input: buildNodeTransferScript() + '\n' + checks, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr || String(result.error || ''));
});
