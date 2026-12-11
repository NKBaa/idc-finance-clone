const TRANSFER_SCRIPT = String.raw`#!/usr/bin/env python3
import base64
import hashlib
import hmac
import json
import os
import re
import select
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from ftplib import FTP, FTP_TLS, error_perm

class TransferError(Exception):
    def __init__(self, message, code='TRANSFER_FAILED', state=None):
        super().__init__(message)
        self.code = code
        self.state = state or {}

def emit(kind, **values):
    payload = {'type': kind}
    payload.update(values)
    print(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), flush=True)

def fail(message, code='TRANSFER_FAILED', state=None):
    raise TransferError(message, code, state)

def watch_upload_input():
    def stop_upload(_signum, _frame):
        # Let subprocess.run and the SFTP key-file cleanup unwind.
        raise SystemExit(2)

    def watch():
        fd = sys.stdin.fileno()
        while select.select([fd], [], [], 10)[0] and os.read(fd, 4096):
            pass
        os.killpg(os.getpgrp(), signal.SIGTERM)
        time.sleep(2)
        os.killpg(os.getpgrp(), signal.SIGKILL)

    if os.getpgrp() != os.getpid():
        os.setpgrp()
    signal.signal(signal.SIGTERM, stop_upload)
    threading.Thread(target=watch, daemon=True).start()

def size_of(path):
    try:
        return os.path.getsize(path)
    except OSError as error:
        fail('无法读取源文件：' + str(error), 'SOURCE_NOT_FOUND')

def sha256_file(path, block=1024 * 1024):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        while True:
            chunk = handle.read(block)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()

def auth_header(auth):
    username = str(auth.get('username') or '')
    password = str(auth.get('password') or '')
    if not username and not password:
        return {}
    token = base64.b64encode((username + ':' + password).encode('utf-8')).decode('ascii')
    return {'Authorization': 'Basic ' + token}

def ssl_context(config):
    verify = config.get('tlsVerify', config.get('verifyTLS', True))
    if verify is False or config.get('insecure') is True:
        return ssl._create_unverified_context()
    return ssl.create_default_context()

def http_request(method, url, headers=None, data=None, timeout=180, config=None):
    request_headers = dict(headers or {})
    request = urllib.request.Request(url, data=data, headers=request_headers, method=method)
    retryable = method.upper() in ('GET', 'HEAD', 'PUT', 'DELETE', 'PROPFIND')
    attempts = 4 if retryable else 1
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(request, timeout=timeout, context=ssl_context(config or {})) as response:
                body = response.read()
                return response.status, dict(response.headers), body
        except urllib.error.HTTPError as error:
            body = error.read()
            if error.code == 404:
                return error.code, dict(error.headers), body
            if error.code == 423 and attempt + 1 < attempts:
                try:
                    delay = min(5, max(0, int(error.headers.get('Retry-After', '1'))))
                except (TypeError, ValueError):
                    delay = 1
                time.sleep(delay if delay else min(0.5 * (2 ** attempt), 4))
                continue
            detail = body.decode('utf-8', 'replace')[:300]
            if error.code == 423:
                path = urllib.parse.urlsplit(url).path
                detail = '远端资源仍被锁定；请求 ' + method.upper() + ' ' + path + (('：' + detail) if detail else '')
            fail('HTTP ' + str(error.code) + '：' + (detail or error.reason), 'HTTP_ERROR')

def xml_text(root, name):
    for item in root.iter():
        if item.tag.split('}')[-1] == name:
            return item.text or ''
    return ''

def xml_items(root, name):
    return [item for item in root.iter() if item.tag.split('}')[-1] == name]

def encode_path(value):
    return urllib.parse.quote(str(value), safe='/-_.~')

def s3_base(config):
    endpoint = str(config.get('endpoint') or '').rstrip('/')
    bucket = str(config.get('bucket') or '')
    if not endpoint or not bucket:
        fail('S3 配置缺少 endpoint 或 bucket', 'S3_CONFIG_INVALID')
    force = config.get('forcePathStyle', True) is not False
    if force:
        return endpoint + '/' + urllib.parse.quote(bucket, safe=''), bucket
    parsed = urllib.parse.urlsplit(endpoint)
    host = bucket + '.' + parsed.netloc
    path = parsed.path.rstrip('/')
    return urllib.parse.urlunsplit((parsed.scheme, host, path, '', '')), bucket

def s3_sign(method, url, headers, payload_hash, auth, region):
    parsed = urllib.parse.urlsplit(url)
    now = time.gmtime()
    amz_date = time.strftime('%Y%m%dT%H%M%SZ', now)
    date_stamp = time.strftime('%Y%m%d', now)
    host = parsed.netloc
    canonical_uri = urllib.parse.quote(parsed.path or '/', safe='/-_.~')
    query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    canonical_query = '&'.join(
        urllib.parse.quote(key, safe='-_.~') + '=' + urllib.parse.quote(value, safe='-_.~')
        for key, value in sorted(query_pairs)
    )
    signed = {'host': host, 'x-amz-content-sha256': payload_hash, 'x-amz-date': amz_date}
    if auth.get('sessionToken'):
        signed['x-amz-security-token'] = str(auth['sessionToken'])
    for key, value in headers.items():
        lower = key.lower()
        if lower in ('content-type', 'content-md5') or lower.startswith('x-amz-'):
            signed[lower] = str(value)
    signed_headers = ';'.join(sorted(signed))
    canonical_headers = ''.join(key + ':' + signed[key].strip() + '\n' for key in sorted(signed))
    canonical_request = '\n'.join([method, canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash])
    scope = date_stamp + '/' + region + '/s3/aws4_request'
    string_to_sign = '\n'.join(['AWS4-HMAC-SHA256', amz_date, scope, hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()])
    secret = str(auth.get('secretKey') or '')
    access = str(auth.get('accessKey') or '')
    if not access or not secret:
        fail('S3 缺少 Access Key / Secret Key', 'S3_AUTH_INVALID')
    date_key = hmac.new(('AWS4' + secret).encode('utf-8'), date_stamp.encode('utf-8'), hashlib.sha256).digest()
    region_key = hmac.new(date_key, region.encode('utf-8'), hashlib.sha256).digest()
    service_key = hmac.new(region_key, b's3', hashlib.sha256).digest()
    signing_key = hmac.new(service_key, b'aws4_request', hashlib.sha256).digest()
    signature = hmac.new(signing_key, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()
    headers.update(signed)
    headers['Authorization'] = 'AWS4-HMAC-SHA256 Credential=' + access + '/' + scope + ', SignedHeaders=' + signed_headers + ', Signature=' + signature
    return headers

def s3_request(method, url, body, auth, region, config, headers=None):
    headers = dict(headers or {})
    payload_hash = hashlib.sha256(body or b'').hexdigest()
    headers['x-amz-content-sha256'] = payload_hash
    if body is not None:
        headers.setdefault('Content-Length', str(len(body)))
    s3_sign(method, url, headers, payload_hash, auth, region)
    return http_request(method, url, headers=headers, data=body, timeout=600, config=config)

def s3_object_key(config, target):
    prefix = str(config.get('prefix') or '').strip('/')
    name = str(target or '').strip('/')
    return (prefix + '/' + name).strip('/')

def s3_list_parts(upload_url, auth, region, config, total, chunk_size):
    parts = {}
    marker = 0
    while True:
        page_url = upload_url + ('&part-number-marker=' + str(marker) if marker else '')
        status, _, body = s3_request('GET', page_url, b'', auth, region, config)
        if status == 404:
            return None
        if status != 200:
            fail('S3 未确认分片列表', 'S3_PART_LIST_UNCONFIRMED')
        root = ET.fromstring(body)
        if root.tag.split('}')[-1] != 'ListPartsResult':
            fail('S3 未确认分片列表', 'S3_PART_LIST_UNCONFIRMED')
        for item in xml_items(root, 'Part'):
            number = int(xml_text(item, 'PartNumber'))
            expected = min(chunk_size, total - (number - 1) * chunk_size)
            etag = xml_text(item, 'ETag')
            if number > 0 and expected > 0 and etag and int(xml_text(item, 'Size') or -1) == expected:
                parts[number] = etag
        if xml_text(root, 'IsTruncated').strip().lower() != 'true':
            return parts
        next_marker = int(xml_text(root, 'NextPartNumberMarker') or 0)
        if not marker < next_marker <= 10000:
            fail('S3 分片列表分页标记无效', 'S3_PART_LIST_UNCONFIRMED')
        marker = next_marker

def s3_upload(source, target, config, auth, chunk_size, state):
    total = size_of(source)
    base, _ = s3_base(config)
    key = s3_object_key(config, target)
    region = str(config.get('region') or 'us-east-1')
    object_url = base + '/' + encode_path(key)
    upload_id = str(state.get('uploadId') or '')
    parts = None
    if upload_id:
        upload_url = object_url + '?uploadId=' + urllib.parse.quote(upload_id, safe='')
        parts = s3_list_parts(upload_url, auth, region, config, total, chunk_size)
    if parts is None:
        _, _, body = s3_request('POST', object_url + '?uploads', b'', auth, region, config)
        upload_id = xml_text(ET.fromstring(body), 'UploadId')
        if not upload_id:
            fail('S3 未返回 UploadId', 'S3_UPLOAD_INIT_FAILED')
        upload_url = object_url + '?uploadId=' + urllib.parse.quote(upload_id, safe='')
        parts = {}
    def checkpoint():
        return {'uploadId': upload_id, 'completedParts': len(parts)}

    confirmed = sum(min(chunk_size, total - (number - 1) * chunk_size) for number in parts)
    emit('progress', bytes=confirmed, total=total, state=checkpoint())
    with open(source, 'rb') as handle:
        for part_number, offset in enumerate(range(0, total, chunk_size), 1):
            if part_number in parts:
                continue
            handle.seek(offset)
            expected = min(chunk_size, total - offset)
            data = handle.read(expected)
            if len(data) != expected:
                fail('本地备份文件大小已变化', 'BACKUP_SOURCE_SIZE_CHANGED')
            status, headers, _ = s3_request('PUT', upload_url + '&partNumber=' + str(part_number), data, auth, region, config)
            etag = headers.get('ETag') or headers.get('etag') or ''
            if status != 200 or not etag:
                fail('S3 未确认分片写入', 'S3_PART_UNCONFIRMED')
            parts[part_number] = etag
            confirmed += len(data)
            emit('progress', bytes=confirmed, total=total, state=checkpoint())
    complete = ET.Element('CompleteMultipartUpload')
    for number, etag in sorted(parts.items()):
        part = ET.SubElement(complete, 'Part')
        ET.SubElement(part, 'PartNumber').text = str(number)
        ET.SubElement(part, 'ETag').text = etag
    digest = sha256_file(source)
    status, _, response = s3_request('POST', upload_url, ET.tostring(complete), auth, region, config, {'Content-Type': 'application/xml'})
    try:
        completed = ET.fromstring(response)
    except ET.ParseError:
        completed = None
    if status != 200 or completed is None or completed.tag.split('}')[-1] != 'CompleteMultipartUploadResult':
        fail('S3 未确认完成分片合并', 'S3_COMPLETE_UNCONFIRMED', checkpoint())
    return object_url, total, digest, {**checkpoint(), 'completed': True}

def webdav_base(config, auth):
    endpoint = str(config.get('endpoint') or '').rstrip('/')
    base_path = str(config.get('basePath') or '').strip('/')
    if not endpoint:
        fail('WebDAV 缺少 endpoint', 'WEBDAV_CONFIG_INVALID')
    return endpoint + ('/' + encode_path(base_path) if base_path else ''), auth_header(auth)

def webdav_put(url, data, headers, config):
    status, _, _ = http_request('PUT', url, headers=headers, data=data, timeout=600, config=config)
    if status not in (200, 201, 204):
        fail('WebDAV 未确认写入：HTTP ' + str(status), 'WEBDAV_UPLOAD_UNCONFIRMED')

def webdav_upload(source, target, config, auth, chunk_size, state):
    total = size_of(source)
    base, headers = webdav_base(config, auth)
    name = urllib.parse.quote(str(target).strip('/'), safe='-_.~')
    manifest_url = base + '/' + name + '.manifest.json'
    status, _, body = http_request('GET', manifest_url, headers=headers, timeout=60, config=config)
    manifest = {}
    manifest_needs_write = status != 200
    if status == 200:
        try:
            manifest = json.loads(body.decode('utf-8'))
        except Exception:
            manifest = {}
    if int(manifest.get('size') or 0) != total or int(manifest.get('chunkSize') or 0) != chunk_size or str(manifest.get('name') or '') != str(target):
        manifest = {}
        manifest_needs_write = True
    chunk_count = (total + chunk_size - 1) // chunk_size
    completed = {i for i in (manifest.get('completed') or []) if type(i) is int and 0 <= i < chunk_count}
    confirmed = sum(min(chunk_size, total - i * chunk_size) for i in completed)
    manifest.update({'name': str(target), 'size': total, 'chunkSize': chunk_size, 'completed': sorted(completed)})
    emit('progress', bytes=confirmed, total=total, state={'manifest': manifest_url, 'completed': sorted(completed)})
    if manifest_needs_write:
        webdav_put(manifest_url, json.dumps(manifest, ensure_ascii=False).encode('utf-8'), headers, config)
    with open(source, 'rb') as handle:
        index = 0
        offset = 0
        while offset < total:
            handle.seek(offset)
            data = handle.read(chunk_size)
            if not data:
                break
            if index not in completed:
                chunk_url = base + '/' + name + '.part-' + str(index).zfill(6)
                manifest['pending'] = index
                webdav_put(manifest_url, json.dumps(manifest, ensure_ascii=False).encode('utf-8'), headers, config)
                webdav_put(chunk_url, data, headers, config)
                completed.add(index)
                manifest.pop('pending', None)
                manifest['completed'] = sorted(completed)
                webdav_put(manifest_url, json.dumps(manifest, ensure_ascii=False).encode('utf-8'), headers, config)
                confirmed += len(data)
                emit('progress', bytes=confirmed, total=total, state={'manifest': manifest_url, 'completed': sorted(completed)})
            offset += len(data)
            index += 1
    manifest['sha256'] = sha256_file(source)
    webdav_put(manifest_url, json.dumps(manifest, ensure_ascii=False).encode('utf-8'), headers, config)
    return manifest_url, total, manifest['sha256'], {'manifest': manifest_url, 'completed': sorted(completed), 'completedAll': True}

def curl_config(url, auth, source=None, target=None, upload=False, config=None):
    config = config or {}
    lines = ['url = "' + str(url).replace('"', '\\"') + '"', 'fail', 'silent', 'show-error', 'connect-timeout = 30']
    if config.get('insecure') is True:
        lines.append('insecure')
    username = str(auth.get('username') or '')
    password = str(auth.get('password') or '')
    if username or password:
        lines.append('user = "' + (username + ':' + password).replace('"', '\\"') + '"')
    key_path = None
    if auth.get('privateKey'):
        key_file = tempfile.NamedTemporaryFile('w', delete=False, prefix='idc-curl-key-')
        key_file.write(str(auth.get('privateKey')))
        key_file.close()
        os.chmod(key_file.name, 0o600)
        key_path = key_file.name
        lines.append('key = "' + key_path.replace('"', '\\"') + '"')
    if upload:
        lines.append('upload-file = "' + str(source).replace('"', '\\"') + '"')
        lines.append('continue-at = -')
        lines.append('ftp-create-dirs')
        lines.append('create-dirs')
    else:
        lines.append('output = "' + str(target).replace('"', '\\"') + '"')
        lines.append('continue-at = -')
        lines.append('create-dirs')
    return '\n'.join(lines) + '\n', key_path

def run_curl(config_text, key_path=None):
    result = None
    try:
        result = subprocess.run(['curl', '--config', '-'], input=config_text.encode('utf-8'), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=6 * 60 * 60)
    except Exception as error:
        fail('curl 传输失败：' + str(error), 'CURL_FAILED')
    finally:
        if key_path:
            try: os.unlink(key_path)
            except OSError: pass
    if result is None or result.returncode != 0:
        detail = result.stderr.decode('utf-8', 'replace')[:300] if result is not None else 'unknown'
        fail('curl 传输失败：' + detail, 'CURL_FAILED')
def sftp_batch(config, auth, batch):
    host = str(config.get('host') or '')
    port = int(config.get('port') or 22)
    username = str(auth.get('username') or '')
    password = str(auth.get('password') or '')
    args = ['sftp', '-b', '-', '-P', str(port)]
    if config.get('insecure') is True:
        args.extend(['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null'])
    if auth.get('privateKey'):
        args.extend(['-o', 'PreferredAuthentications=publickey', '-o', 'PubkeyAuthentication=yes'])
    else:
        args.extend(['-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no', '-o', 'NumberOfPasswordPrompts=1', '-o', 'BatchMode=no'])
    env = os.environ.copy()
    temp_key = None
    if auth.get('privateKey'):
        temp_key = tempfile.NamedTemporaryFile('w', delete=False, prefix='idc-sftp-key-')
        temp_key.write(str(auth.get('privateKey')))
        temp_key.close()
        os.chmod(temp_key.name, 0o600)
        args.extend(['-i', temp_key.name, '-o', 'BatchMode=yes'])
    else:
        if not password:
            fail('SFTP 缺少密码或私钥', 'SFTP_AUTH_INVALID')
        if not shutil.which('sshpass'):
            fail('节点缺少 sshpass，无法安全执行 SFTP 认证', 'SFTP_SSHPASS_MISSING')
        env['SSHPASS'] = password
        args = ['sshpass', '-e'] + args
    args.append(username + '@' + host)
    try:
        result = subprocess.run(args, input=batch.encode('utf-8'), stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=180)
    finally:
        if temp_key:
            try: os.unlink(temp_key.name)
            except OSError: pass
    if result.returncode != 0:
        fail('SFTP 文件操作失败：' + result.stderr.decode('utf-8', 'replace')[:300], 'SFTP_COMMAND_FAILED')
    return result

def sftp_batch_paths(config, target):
    base_path = str(config.get('basePath') or '').strip()
    base = base_path.rstrip('/') or ('/' if base_path.startswith('/') else '')
    name = str(target or '').strip('/')
    return base, name

def ftp_remote_path(config, target):
    base_path = str(config.get('basePath') or '').strip()
    name = str(target or '').strip('/')
    combined = (base_path.strip('/') + '/' + name).strip('/')
    return ('/' + combined) if combined else ''

def join_remote_path(base, name):
    base = str(base or '')
    name = str(name or '').strip('/')
    return (base.rstrip('/') + '/' + name) if base else name
def remote_url(protocol, config, target):
    host = str(config.get('host') or '')
    port = int(config.get('port') or (22 if protocol == 'sftp' else 21))
    raw_base = str(config.get('basePath') or '').strip()
    is_abs = raw_base.startswith('/')
    base = raw_base.strip('/')
    path = (base + '/' + str(target).strip('/')).strip('/')
    if not host:
        fail(protocol.upper() + ' 缺少 host', protocol.upper() + '_CONFIG_INVALID')
    prefix = '//' if (protocol == 'sftp' and is_abs) else '/'
    return protocol + '://' + host + ':' + str(port) + prefix + encode_path(path)

def test_connection(protocol, config, auth):
    if protocol == 's3':
        base, bucket = s3_base(config)
        region = str(config.get('region') or 'us-east-1')
        status, _, _ = s3_request('GET', base + '/?list-type=2&max-keys=1', b'', auth, region, config)
        if status != 200:
            fail('S3 探测失败：HTTP ' + str(status), 'S3_TEST_FAILED')
        return {'ok': True, 'protocol': protocol, 'bucket': bucket}
    if protocol == 'webdav':
        base, headers = webdav_base(config, auth)
        headers.update({'Depth': '0', 'Content-Type': 'application/xml; charset=utf-8'})
        body = b'<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
        status, _, _ = http_request('PROPFIND', base, headers=headers, data=body, timeout=30, config=config)
        if status not in (200, 207):
            fail('WebDAV 探测失败：HTTP ' + str(status), 'WEBDAV_TEST_FAILED')
        return {'ok': True, 'protocol': protocol, 'status': status}
    if protocol == 'sftp':
        sftp_batch(config, auth, 'pwd\n')
        return {'ok': True, 'protocol': protocol}
    if protocol == 'ftp':
        client = ftp_connect(config, auth)
        directory = client.pwd()
        client.quit()
        return {'ok': True, 'protocol': protocol, 'directory': directory}
    fail('不支持的协议：' + protocol, 'PROTOCOL_UNSUPPORTED')
def ftp_connect(config, auth):
    host = str(config.get('host') or '')
    port = int(config.get('port') or 21)
    secure = config.get('secure') is True
    client = FTP_TLS() if secure else FTP()
    client.connect(host, port, timeout=60)
    client.login(str(auth.get('username') or 'anonymous'), str(auth.get('password') or ''))
    if secure:
        client.prot_p()
    return client

def ftp_mkdirs(client, path):
    current = ''
    for item in str(path).split('/'):
        if not item:
            continue
        current += '/' + item
        try:
            client.cwd(current)
        except Exception:
            try:
                client.mkd(current)
            except Exception:
                pass

def ftp_upload(source, target, config, auth, chunk_size, state):
    total = size_of(source)
    remote = ftp_remote_path(config, target)
    if not remote:
        fail('FTP 目标路径为空', 'FTP_TARGET_INVALID')
    part = remote + '.part'
    client = ftp_connect(config, auth)
    try:
        ftp_mkdirs(client, os.path.dirname(part))
        client.voidcmd('TYPE I')
        offset = 0
        try:
            offset = client.size(part) or 0
        except Exception:
            offset = 0
        if not 0 <= offset <= total:
            offset = 0
        emit('progress', bytes=offset, total=total, state={'remote': remote, 'completed': False})
        if offset < total or offset == 0:
            with open(source, 'rb') as handle:
                handle.seek(offset)
                client.storbinary('STOR ' + part, handle, blocksize=chunk_size, rest=offset or None)
        try:
            client.rename(part, remote)
        except Exception as rename_error:
            try:
                client.delete(remote)
            except Exception:
                pass
            try:
                client.rename(part, remote)
            except Exception:
                fail('FTP 重命名失败：' + str(rename_error), 'FTP_RENAME_FAILED')
    finally:
        client.close()
    emit('progress', bytes=total, total=total, state={'remote': remote, 'completed': True})
    return 'ftp://' + str(config.get('host')) + '/' + encode_path(remote), total, sha256_file(source), {'remote': remote, 'completed': True}

def sftp_upload(source, target, config, auth, chunk_size, state):
    total = size_of(source)
    emit('progress', bytes=0, total=total, state={'remote': str(target), 'completed': False})
    part_url = remote_url('sftp', config, str(target) + '.part')
    run_curl(*curl_config(part_url, auth, source=source, upload=True, config=config))
    final_url = remote_url('sftp', config, target)
    base, name = sftp_batch_paths(config, target)
    remote = join_remote_path(base, name)
    batch = '-rm ' + sftp_path_arg(remote) + '\nrename ' + sftp_path_arg(remote + '.part') + ' ' + sftp_path_arg(remote) + '\n'
    location = final_url
    renamed = True
    try:
        sftp_batch(config, auth, batch)
    except TransferError:
        location = part_url
        remote = remote + '.part'
        renamed = False
    emit('progress', bytes=total, total=total, state={'remote': remote, 'renamed': renamed, 'completed': True})
    return location, total, sha256_file(source), {'remote': remote, 'renamed': renamed, 'completed': True}
def generic_upload(protocol, source, target, config, auth, chunk_size, state):
    if protocol == 'ftp':
        return ftp_upload(source, target, config, auth, chunk_size, state)
    return sftp_upload(source, target, config, auth, chunk_size, state)

def s3_download(source, target, config, auth, chunk_size, state):
    base, bucket = s3_base(config)
    key = s3_object_key(config, source)
    region = str(config.get('region') or 'us-east-1')
    url = base + '/' + encode_path(key)
    part = target + '.part'
    offset = os.path.getsize(part) if os.path.exists(part) else 0
    headers = {'x-amz-content-sha256': hashlib.sha256(b'').hexdigest()}
    if offset:
        headers['Range'] = 'bytes=' + str(offset) + '-'
    s3_sign('GET', url, headers, headers['x-amz-content-sha256'], auth, region)
    request = urllib.request.Request(url, headers=headers, method='GET')
    try:
        with urllib.request.urlopen(request, timeout=600, context=ssl_context(config)) as response:
            if offset and response.status != 206:
                offset = 0
                mode = 'wb'
            else:
                mode = 'ab'
            content_length = int(response.headers.get('Content-Length') or 0)
            total = offset + content_length if content_length else int(state.get('total') or 0)
            written = offset
            with open(part, mode) as handle:
                while True:
                    chunk = response.read(min(chunk_size, 1024 * 1024))
                    if not chunk:
                        break
                    handle.write(chunk)
                    written += len(chunk)
                    emit('progress', bytes=written, total=total or written, state={'offset': written, 'completed': False})
    except urllib.error.HTTPError as error:
        if error.code == 416 and offset:
            os.replace(part, target)
            return target, os.path.getsize(target), sha256_file(target), {'offset': offset, 'completed': True}
        fail('S3 下载失败：HTTP ' + str(error.code), 'S3_DOWNLOAD_FAILED')
    if total and os.path.getsize(part) != total:
        fail('S3 下载大小不完整', 'S3_DOWNLOAD_INCOMPLETE', {'offset': os.path.getsize(part), 'total': total})
    os.replace(part, target)
    return target, os.path.getsize(target), sha256_file(target), {'offset': offset, 'completed': True}
def webdav_download(source, target, config, auth, chunk_size, state):
    base, headers = webdav_base(config, auth)
    name = urllib.parse.quote(str(source).strip('/'), safe='-_.~')
    manifest_url = base + '/' + name + '.manifest.json'
    status, _, body = http_request('GET', manifest_url, headers=headers, timeout=60, config=config)
    if status != 200:
        fail('WebDAV 清单不存在', 'WEBDAV_MANIFEST_NOT_FOUND')
    manifest = json.loads(body.decode('utf-8'))
    remote_size = int(manifest.get('size') or 0)
    remote_chunk = int(manifest.get('chunkSize') or chunk_size)
    completed = manifest.get('completed') or []
    part = target + '.part'
    existing = os.path.getsize(part) if os.path.exists(part) else 0
    complete_chunks = existing // remote_chunk if remote_chunk else 0
    if remote_chunk and existing % remote_chunk:
        with open(part, 'r+b') as handle:
            handle.truncate(complete_chunks * remote_chunk)
        existing = complete_chunks * remote_chunk
    emit('progress', bytes=existing, total=remote_size or existing, state={'offset': existing, 'completed': False})
    with open(part, 'ab') as output:
        for index in completed:
            if index < complete_chunks:
                continue
            chunk_url = base + '/' + name + '.part-' + str(index).zfill(6)
            status, _, chunk = http_request('GET', chunk_url, headers=headers, timeout=600, config=config)
            if status != 200:
                fail('WebDAV 分片下载失败：' + str(index), 'WEBDAV_CHUNK_FAILED')
            output.write(chunk)
            existing += len(chunk)
            emit('progress', bytes=existing, total=remote_size or existing, state={'offset': existing, 'completed': False})
    if remote_size and os.path.getsize(part) != remote_size:
        fail('WebDAV 下载大小不完整', 'WEBDAV_DOWNLOAD_INCOMPLETE')
    os.replace(part, target)
    return target, os.path.getsize(target), sha256_file(target), {'manifest': manifest_url, 'completed': True}
def generic_download(protocol, source, target, config, auth, chunk_size, state):
    if protocol in ('sftp', 'ftp'):
        url = remote_url(protocol, config, source)
        try:
            run_curl(*curl_config(url, auth, target=target, upload=False, config=config))
        except TransferError:
            if protocol != 'sftp':
                raise
            part_url = remote_url(protocol, config, str(source) + '.part')
            run_curl(*curl_config(part_url, auth, target=target, upload=False, config=config))
        emit('progress', bytes=os.path.getsize(target), total=os.path.getsize(target), state={'remote': str(source), 'completed': True})
        return target, os.path.getsize(target), sha256_file(target), {'remote': str(source), 'completed': True}
    if protocol == 's3':
        return s3_download(source, target, config, auth, chunk_size, state)
    if protocol == 'webdav':
        return webdav_download(source, target, config, auth, chunk_size, state)
    fail('不支持的协议：' + protocol, 'PROTOCOL_UNSUPPORTED')

def require_deleted(status, protocol):
    # 207 may contain individual failures, and 202 only acknowledges scheduling.
    if status not in (200, 204, 404):
        fail(protocol + ' 未确认删除：HTTP ' + str(status), 'REMOTE_DELETE_UNCONFIRMED')

def webdav_chunk_indices(manifest, expected_name=None):
    if not isinstance(manifest, dict):
        fail('WebDAV 分片清单格式错误', 'WEBDAV_MANIFEST_INVALID')
    if expected_name is not None and str(manifest.get('name') or '') != str(expected_name):
        fail('WebDAV 分片清单目标不匹配', 'WEBDAV_MANIFEST_INVALID')
    completed = manifest.get('completed', [])
    if not isinstance(completed, list):
        fail('WebDAV 分片清单格式错误', 'WEBDAV_MANIFEST_INVALID')
    indices = completed + ([manifest['pending']] if 'pending' in manifest else [])
    if any(type(index) is not int or index < 0 for index in indices):
        fail('WebDAV 分片编号无效', 'WEBDAV_MANIFEST_INVALID')
    return set(indices)

def remove_ftp_file(client, path):
    try:
        client.delete(path)
    except error_perm as error:
        if not str(error).startswith('550'):
            raise
        directory, name = os.path.split(path)
        try:
            entries = [entry for entry, _ in client.mlsd(directory or '/')]
        except error_perm as list_error:
            if str(list_error)[:3] not in ('500', '501', '502', '504'):
                raise
            entries = client.nlst(directory or '/')
        if any(os.path.basename(entry.rstrip('/')) == name for entry in entries):
            raise error

def sftp_path_arg(path):
    if any(char in path for char in ('\r', '\n', '\x00')):
        fail('SFTP 路径包含无效字符', 'SFTP_TARGET_INVALID')
    if not path.startswith('/'):
        path = './' + path
    path = path.replace('\\', '\\\\').replace('"', '\\"')
    return '"' + re.sub(r'([*?\[\]])', r'\\\1', path) + '"'

def remove_generic(protocol, target, config, auth, state=None):
    if protocol == 's3':
        base, _ = s3_base(config)
        key = s3_object_key(config, target)
        region = str(config.get('region') or 'us-east-1')
        object_url = base + '/' + encode_path(key)
        if state and state.get('uploadId') and not state.get('completed'):
            abort_url = object_url + '?uploadId=' + urllib.parse.quote(str(state['uploadId']), safe='')
            status, _, _ = s3_request('DELETE', abort_url, b'', auth, region, config)
            require_deleted(status, 'S3')
        status, _, _ = s3_request('DELETE', object_url, b'', auth, region, config)
        require_deleted(status, 'S3')
    elif protocol == 'webdav':
        base, headers = webdav_base(config, auth)
        name = urllib.parse.quote(str(target).strip('/'), safe='-_.~')
        manifest_url = base + '/' + name + '.manifest.json'
        status, _, body = http_request('GET', manifest_url, headers=headers, timeout=60, config=config)
        completed = webdav_chunk_indices(state or {})
        if status == 200:
            try:
                manifest = json.loads(body.decode('utf-8'))
            except (ValueError, UnicodeError):
                fail('WebDAV 分片清单无法读取', 'WEBDAV_MANIFEST_INVALID')
            completed.update(webdav_chunk_indices(manifest, target))
        elif status != 404:
            fail('WebDAV 未确认清单状态：HTTP ' + str(status), 'REMOTE_DELETE_UNCONFIRMED')
        for index in sorted(completed):
            url = base + '/' + name + '.part-' + str(index).zfill(6)
            status, _, _ = http_request('DELETE', url, headers=headers, timeout=60, config=config)
            require_deleted(status, 'WebDAV')
        status, _, _ = http_request('DELETE', manifest_url, headers=headers, timeout=60, config=config)
        require_deleted(status, 'WebDAV')
    elif protocol == 'ftp':
        remote = ftp_remote_path(config, target)
        client = ftp_connect(config, auth)
        try:
            remove_ftp_file(client, remote)
            remove_ftp_file(client, remote + '.part')
        finally:
            try: client.quit()
            except Exception: pass
    elif protocol == 'sftp':
        base, name = sftp_batch_paths(config, target)
        remote = join_remote_path(base, name)
        directory, filename = os.path.split(remote)
        names = {filename, filename + '.part'}
        batch = '-rm ' + sftp_path_arg(remote) + '\n-rm ' + sftp_path_arg(remote + '.part') + '\n'
        result = sftp_batch(config, auth, batch + 'ls -1a ' + sftp_path_arg(directory or '.') + '\n')
        listed = {os.path.basename(line) for line in result.stdout.decode('utf-8', 'replace').splitlines()}
        if names & listed:
            fail('SFTP 未确认备份文件删除', 'REMOTE_DELETE_UNCONFIRMED')
    else:
        fail('不支持的协议：' + protocol, 'PROTOCOL_UNSUPPORTED')
    return {'removed': True, 'target': str(target)}

def main():
    try:
        payload = json.loads(sys.stdin.buffer.readline())
    except Exception as error:
        fail('无法解析传输参数：' + str(error), 'PAYLOAD_INVALID')
    operation = str(payload.get('op') or '')
    protocol = str(payload.get('protocol') or '').lower()
    config = payload.get('config') or {}
    auth = payload.get('auth') or {}
    source = str(payload.get('source') or '')
    target = str(payload.get('target') or '')
    chunk_size = max(1024 * 1024, int(payload.get('chunkSizeMB') or 16) * 1024 * 1024)
    state = payload.get('state') or {}
    if operation == 'upload' and payload.get('watchInput') is True:
        watch_upload_input()
    try:
        if operation == 'test':
            emit('result', result=test_connection(protocol, config, auth))
            return
        if operation == 'stat':
            emit('result', result={'size': size_of(source), 'path': source})
            return
        if operation == 'upload':
            if protocol in ('s3', 'webdav'):
                location, total, digest, next_state = (s3_upload if protocol == 's3' else webdav_upload)(source, target, config, auth, chunk_size, state)
            else:
                location, total, digest, next_state = generic_upload(protocol, source, target, config, auth, chunk_size, state)
            emit('result', result={'location': location, 'size': total, 'sha256': digest, 'state': next_state})
            return
        if operation == 'download':
            location, total, digest, next_state = generic_download(protocol, source, target, config, auth, chunk_size, state)
            emit('result', result={'location': location, 'size': total, 'sha256': digest, 'state': next_state})
            return
        if operation == 'remove':
            emit('result', result=remove_generic(protocol, target, config, auth, state))
            return
        fail('不支持的传输操作：' + operation, 'OPERATION_UNSUPPORTED')
    except TransferError as error:
        emit('error', code=error.code, message=str(error), state=error.state)
        sys.exit(2)
    except Exception as error:
        emit('error', code='TRANSFER_FAILED', message=str(error))
        sys.exit(2)

if __name__ == '__main__':
    main()
`;

export function buildNodeTransferScript() {
  return TRANSFER_SCRIPT;
}














