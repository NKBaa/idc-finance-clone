// Executed on the selected node. The request travels over stdin, not shell arguments.
export const NODE_IMAGE_SCRIPT = String.raw`
import errno, fcntl, hashlib, http.client, ipaddress, json, os, re, socket, ssl, stat, subprocess, sys, tempfile, time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

MEDIA = {
    'library': ('/var/lib/vz/template/idc-images', r'\.(?:qcow2|img|raw|vma(?:\.zst|\.gz|\.lzo)?)$'),
    'legacy-iso': ('/var/lib/vz/template/iso', r'\.(?:qcow2|img|raw)$'),
    'legacy-dump': ('/var/lib/vz/dump', r'\.vma(?:\.zst|\.gz|\.lzo)?$'),
}
LIMIT = 64 * 1024**3
DEADLINE = time.monotonic() + 85 * 60

def emit(**event):
    print(json.dumps(event), flush=True)

class ImageError(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message

def reject(code, message):
    raise ImageError(code, message)

def safe_name(name):
    return bool(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._+\-]{0,199}', name))

def source_name(group, name):
    return safe_name(name) and not (group == 'legacy-dump' and name.lower().startswith('vzdump-')) and re.search(MEDIA[group][1], name, re.I)

def check_node(node):
    local = Path('/etc/pve/local')
    if not local.is_dir() or local.resolve().name != node:
        reject('IMAGE_WRONG_HOST', 'SSH 主机与当前计算节点不匹配')

def source_files():
    rows = []
    for group, (directory, _) in MEDIA.items():
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    if not source_name(group, entry.name) or not entry.is_file(follow_symlinks=False):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                        rows.append(dict(group=group, filename=entry.name, size=info.st_size, modifiedAt=int(info.st_mtime)))
                    except FileNotFoundError:
                        continue
        except FileNotFoundError:
            continue
    return rows

def media_path(group, name):
    if group not in MEDIA or not source_name(group, name):
        reject('IMAGE_INVALID', '不允许操作此文件')
    return os.path.join(MEDIA[group][0], name)

def iso_path(volid):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}:iso/[A-Za-z0-9][A-Za-z0-9._+\-]{0,199}', volid):
        reject('IMAGE_INVALID', '镜像卷标识无效')
    target = subprocess.check_output(['pvesm', 'path', volid], text=True, timeout=20).strip()
    if not target.startswith('/') or '\n' in target or os.path.basename(target) != volid.split('/')[-1]:
        reject('IMAGE_STORAGE_PATH', '无法解析 ISO 的实际存储位置')
    if not os.path.isdir(os.path.dirname(target)):
        reject('IMAGE_STORAGE_PATH', 'ISO 存储目录不可用')
    return target

def ensure_unused(node, shared, *keys):
    root = Path('/etc/pve/nodes')
    if not root.is_dir():
        reject('IMAGE_USAGE_UNKNOWN', '无法核验虚拟机镜像引用')
    pattern = re.compile(r'(?<![\w./:+\-])(?:' + '|'.join(re.escape(key) for key in keys if key) + r')(?![\w./:+\-])')
    # pmxcfs includes pending config and snapshots in the same config file.
    nodes = list(root.iterdir()) if shared else [root / node]
    if not shared and not nodes[0].is_dir():
        reject('IMAGE_USAGE_UNKNOWN', '无法核验本地虚拟机镜像引用')
    for node_dir in nodes:
        configs = node_dir / 'qemu-server'
        if not configs.is_dir():
            continue
        for config in configs.iterdir():
            if not re.fullmatch(r'\d+\.conf', config.name):
                continue
            try:
                if pattern.search(config.read_text(encoding='utf-8', errors='replace')):
                    reject('IMAGE_IN_USE', '镜像仍被虚拟机或快照引用（VM #' + config.stem + '）')
            except FileNotFoundError:
                continue

def public_ip(ip):
    address = ipaddress.ip_address(ip)
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    if address.version == 6:
        return address in ipaddress.ip_network('2000::/3') and not any(
            address in ipaddress.ip_network(network) for network in ('2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'))
    return address not in ipaddress.ip_network('192.0.0.0/24')

class PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        addresses = socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)
        if not addresses or any(not public_ip(entry[4][0]) for entry in addresses):
            reject('IMAGE_URL_BLOCKED', '下载地址指向非公网网络')
        for family, kind, proto, _, addr in addresses:
            raw = socket.socket(family, kind, proto)
            raw.settimeout(self.timeout)
            try:
                raw.connect(addr)
                self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
                return
            except ssl.SSLError:
                raw.close()
                raise
            except OSError:
                raw.close()
        reject('IMAGE_NETWORK', '无法连接下载站点')

def download_response(url):
    context = ssl.create_default_context()
    for _ in range(7):
        uri = urlsplit(url)
        if (uri.scheme != 'https' or uri.port not in (443, None) or uri.username is not None
                or not re.fullmatch(r'[A-Za-z0-9.-]+\.[A-Za-z]{2,63}', uri.hostname or '')
                or re.search(r'[\x00-\x20\x7f\\]', url)):
            reject('IMAGE_URL_BLOCKED', '仅支持公网 HTTPS 直链及安全跳转')
        conn = PinnedHTTPS(uri.hostname, 443, timeout=25, context=context)
        try:
            request_path = uri.path or '/'
            if uri.query:
                request_path += '?' + uri.query
            conn.request('GET', request_path, headers={'User-Agent': 'idc-node-image/1.0', 'Accept-Encoding': 'identity'})
            response = conn.getresponse()
            if response.status == 200:
                return conn, response
            if response.status in (301, 302, 303, 307, 308) and response.getheader('Location'):
                url = urljoin(url, response.getheader('Location'))
                conn.close()
                continue
            reject('IMAGE_HTTP_STATUS', '下载站点返回 HTTP ' + str(response.status))
        except Exception:
            conn.close()
            raise
    reject('IMAGE_REDIRECT_LIMIT', '下载链接跳转次数过多')

def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    except OSError as exc:
        # Some network filesystems do not support directory fsync.
        if exc.errno not in (errno.EINVAL, errno.EOPNOTSUPP):
            raise
    finally:
        os.close(fd)

def remove_partial(path):
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass

def publication_record(operation_id, info):
    # Do not use st_dev: the same shared volume or a remount may have a different device number.
    return [operation_id, info.st_ino, info.st_mtime_ns, info.st_size]

def download(url, target, operation_id=''):
    if not operation_id:
        return transfer(url, target)
    if not re.fullmatch(r'[a-f0-9]{64}', operation_id):
        reject('IMAGE_INVALID', '下载任务发布标识无效')
    parent = os.path.dirname(target)
    marker = os.path.join(parent, '.idc-image-publish-' + hashlib.sha256(os.fsencode(os.path.basename(target))).hexdigest())
    temporary = marker + '.part'
    # The small receipt also serves as a per-target lock across retrying SSH processes.
    fd = os.open(marker, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+b') as state:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            reject('IMAGE_INVALID', '镜像发布记录无效')
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > DEADLINE:
                    reject('IMAGE_TIMEOUT', '等待同名下载任务结束超时')
                time.sleep(0.5)
        remove_partial(temporary)
        try:
            info = os.lstat(target)
        except FileNotFoundError:
            return transfer(url, target, temporary, state, operation_id)
        try:
            published = json.loads(state.read(1024))
        except ValueError:
            published = None
        if stat.S_ISREG(info.st_mode) and info.st_size > 0 and published == publication_record(operation_id, info):
            sync_directory(parent)
            return dict(size=info.st_size, recovered=True)
        reject('IMAGE_ALREADY_EXISTS', '目标已存在且无法证明由当前任务发布，未覆盖')

def transfer(url, target, temporary=None, state=None, operation_id=''):
    if os.path.lexists(target):
        reject('IMAGE_ALREADY_EXISTS', '目标已存在同名文件，未覆盖')
    parent = os.path.dirname(target)
    conn, response = download_response(url)
    created = False
    try:
        if response.getheader('Content-Type', '').split(';')[0].strip().lower() in ('text/html', 'application/xhtml+xml'):
            reject('IMAGE_NOT_DIRECT', '链接返回的是网页，请使用镜像文件直链')
        length = response.getheader('Content-Length')
        total = int(length) if length and length.isdecimal() else 0
        if total > LIMIT:
            reject('IMAGE_TOO_LARGE', '单个镜像上限为 64 GiB')
        usage = os.statvfs(parent)
        reserve = max(512 * 1024**2, min(2 * 1024**3, usage.f_blocks * usage.f_frsize // 50))
        available = usage.f_bavail * usage.f_frsize
        if available < total + reserve:
            reject('IMAGE_STORAGE_FULL', '节点存储空间不足：需为镜像及至少 ' + str(reserve // 1024**2) + ' MiB 安全余量预留空间')
        written = 0
        last_report = 0
        out = (open(temporary, 'xb', opener=lambda path, flags: os.open(path, flags, 0o600))
               if temporary else tempfile.NamedTemporaryFile(dir=parent, prefix='.idc-image-', suffix='.part', delete=False))
        created = True
        with out:
            temporary = out.name
            while True:
                if time.monotonic() > DEADLINE:
                    reject('IMAGE_TIMEOUT', '下载超时')
                data = response.read1(1024 * 1024)
                if not data:
                    break
                written += len(data)
                if written > LIMIT:
                    reject('IMAGE_TOO_LARGE', '单个镜像上限为 64 GiB')
                usage = os.statvfs(parent)
                if usage.f_bavail * usage.f_frsize < reserve + len(data):
                    reject('IMAGE_STORAGE_FULL', '节点存储空间不足，已停止下载并清理临时文件')
                out.write(data)
                if time.monotonic() - last_report >= 0.75:
                    emit(type='progress', phase='downloading', bytes=written, total=total)
                    last_report = time.monotonic()
            if not written or (total and written != total):
                reject('IMAGE_INCOMPLETE', '镜像为空或传输不完整')
            os.fchmod(out.fileno(), 0o644)
            out.flush()
            os.fsync(out.fileno())
        if state is not None:
            # Persist the new file's identity before publication. A receipt is not proof unless
            # the actual final path refers to that file.
            state.seek(0)
            state.write(json.dumps(publication_record(operation_id, os.lstat(temporary))).encode())
            state.truncate()
            state.flush()
            os.fsync(state.fileno())
            sync_directory(parent)
        # Never replace concurrent/manual uploads.
        try:
            os.link(temporary, target)
        except FileExistsError:
            reject('IMAGE_ALREADY_EXISTS', '目标已存在同名文件，未覆盖')
        sync_directory(parent)
        return dict(size=written)
    finally:
        conn.close()
        if created:
            remove_partial(temporary)

def run(req):
    check_node(req['node'])
    action = req['action']
    if action == 'list':
        return dict(files=source_files())
    group, name = req['group'], req['filename']
    volid = req.get('volid', '')
    path = iso_path(volid) if group == 'iso' else media_path(group, name)
    if action == 'download':
        if group not in ('iso', 'library'):
            reject('IMAGE_INVALID', '不允许下载到此目录')
        if group == 'library':
            os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
        return download(req['url'], path, req.get('publicationId', ''))
    if action == 'check' or (action == 'delete' and group != 'iso'):
        info = os.lstat(path)
        if not stat.S_ISREG(info.st_mode):
            reject('IMAGE_INVALID', '不是可管理的普通镜像文件')
        ensure_unused(req['node'], group == 'iso' and req.get('shared') is not False, volid, path)
        if action == 'delete':
            os.unlink(path)
        return dict(ok=True)
    reject('IMAGE_INVALID', '不支持的镜像操作')

try:
    emit(type='result', result=run(json.load(sys.stdin)))
except ImageError as exc:
    emit(type='error', code=exc.code, message=exc.message)
    sys.exit(1)
except FileNotFoundError:
    emit(type='error', code='IMAGE_NOT_FOUND', message='找不到镜像文件或节点工具，请刷新后重试')
    sys.exit(1)
except (ValueError, http.client.HTTPException, OSError, subprocess.SubprocessError) as exc:
    message = '节点无法完成镜像操作，请检查网络、存储权限和剩余空间'
    if getattr(exc, 'errno', None) in (errno.ENOSPC, errno.EDQUOT):
        emit(type='error', code='IMAGE_STORAGE_FULL', message='节点存储空间或存储配额不足')
        sys.exit(1)
    emit(type='error', code='IMAGE_NODE_ERROR', message=message)
    sys.exit(1)
`;
