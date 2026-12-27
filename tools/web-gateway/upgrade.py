import base64
import fcntl
import hashlib
import http.client
import json
import os
import pathlib
import subprocess
import sys


def atomic_write(path, data, mode=0o600):
    temporary = path.with_name(path.name + '.new')
    with temporary.open('wb') as stream:
        os.fchmod(stream.fileno(), mode)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    descriptor = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def fail(code, message):
    print(json.dumps({'type': 'error', 'code': code, 'message': message}), flush=True)
    sys.exit(1)


def attest(program):
    env = {**os.environ, 'HOME': '/root', 'XDG_CONFIG_HOME': '/root/.config'}
    result = json.loads(subprocess.check_output([str(program), 'status'], timeout=20, env=env))
    if not result.get('active'):
        raise RuntimeError('Caddy service is inactive')
    config = pathlib.Path('/etc/caddy/Caddyfile').read_bytes()
    expected = json.loads(subprocess.check_output(
        ['/usr/bin/caddy', 'adapt', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], timeout=10, env=env))
    connection = http.client.HTTPConnection('127.0.0.1', 2019, timeout=5)
    try:
        connection.request('GET', '/config/')
        response = connection.getresponse()
        if response.status != 200 or json.load(response) != expected:
            raise RuntimeError('Caddy runtime configuration mismatch')
    finally:
        connection.close()
    result['configDigest'] = hashlib.sha256(config + b'\0' + json.dumps(expected, sort_keys=True).encode()).hexdigest()
    return result


def same_service(current, baseline):
    return all(current.get(key) == baseline.get(key) for key in ('revision', 'routes', 'configDigest'))


def main():
    spec = json.loads(sys.argv[1])
    binary = base64.b64decode(sys.stdin.buffer.read(), validate=True)
    if hashlib.sha256(binary).hexdigest() != spec['binarySha256']:
        fail('GATEWAY_BINARY_MISMATCH', 'Gateway binary checksum mismatch')
    # The apply wrapper uses this lock too. The binary has its own independent status lock.
    lock = open('/run/idc-gateway-maintenance.lock', 'a')
    fcntl.flock(lock, fcntl.LOCK_EX)
    path = pathlib.Path('/usr/local/bin/idc-gateway')
    backup = path.with_name('.idc-gateway.rollback')
    state = path.with_name('.idc-gateway-upgrade.json')
    candidate = path.with_name('.idc-gateway.candidate')

    def save(journal):
        atomic_write(state, json.dumps(journal).encode())

    def restore(journal):
        try:
            old = backup.read_bytes()
            if hashlib.sha256(old).hexdigest() != journal['oldSha256']:
                raise RuntimeError('Rollback binary checksum mismatch')
            atomic_write(path, old, 0o755)
            restored = attest(path)
            if restored['version'] != journal['baseline']['version'] or not same_service(restored, journal['baseline']):
                raise RuntimeError('Restored service differs from baseline')
            journal['phase'] = 'rolled_back'
            save(journal)
        except Exception:
            fail('GATEWAY_UPGRADE_RECOVERY_FAILED', 'Gateway rollback service verification failed')

    if state.exists():
        journal = json.loads(state.read_text())
        if journal['phase'] == 'installing':
            restore(journal)
        if journal['jobId'] == spec['jobId']:
            if journal['phase'] == 'rolled_back':
                current = attest(path)
                if (current['version'] != journal['baseline']['version']
                        or hashlib.sha256(path.read_bytes()).hexdigest() != journal['oldSha256']):
                    fail('GATEWAY_UPGRADE_RECOVERY_FAILED', 'Restored gateway binary could not be verified')
                fail('GATEWAY_UPGRADE_FAILED', 'Gateway upgrade failed. Previous service restored and verified')
            current = attest(path)
            if (current['version'] != spec['version']
                    or hashlib.sha256(path.read_bytes()).hexdigest() != spec['binarySha256']):
                fail('GATEWAY_UPGRADE_UNCONFIRMED', 'Gateway upgrade acknowledgement could not be verified')
            print(json.dumps({**current, 'oldVersion': journal['baseline']['version'], 'replayed': True}))
            return

    baseline = attest(path)
    if baseline['version'] not in spec['supportedVersions']:
        fail('GATEWAY_UPGRADE_PRECONDITION_FAILED', 'Unsupported installed gateway version')
    old = path.read_bytes()
    journal = {'jobId': spec['jobId'], 'phase': 'installing', 'baseline': baseline,
               'oldSha256': hashlib.sha256(old).hexdigest()}
    atomic_write(candidate, binary, 0o755)
    atomic_write(backup, old, 0o755)
    save(journal)
    try:
        checked = attest(candidate)
        if checked['version'] != spec['version'] or not same_service(checked, baseline):
            raise RuntimeError('Candidate service verification failed')
        atomic_write(path, binary, 0o755)
        current = attest(path)
        if current['version'] != spec['version'] or not same_service(current, baseline):
            raise RuntimeError('Installed service verification failed')
        journal['phase'] = 'completed'
        save(journal)
        print(json.dumps({**current, 'oldVersion': baseline['version']}), flush=True)
    except Exception:
        restore(journal)
        fail('GATEWAY_UPGRADE_FAILED', 'Gateway upgrade failed. Previous service restored and verified')
    finally:
        candidate.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
