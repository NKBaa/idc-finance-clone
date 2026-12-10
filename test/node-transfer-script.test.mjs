import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildNodeTransferScript } from '../src/node-transfer-script.mjs';

test('node-side protocol cleanup requires confirmation and leaves a retryable manifest on failure', t => {
  const interpreter = ['python3', 'python'].find(command => spawnSync(command, ['-c', 'import sys; sys.exit(0)'], { timeout: 5000 }).status === 0);
  if (!interpreter) return t.skip('Python 3 is required to exercise the node-side script');
  const checks = String.raw`
from ftplib import error_perm
from types import SimpleNamespace
import io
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
