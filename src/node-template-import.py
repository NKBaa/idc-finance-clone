"""Run on the destination PVE host. Input and events are JSON over SSH."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlsplit

ROOT = Path("/var/lib/vz/idc-template-cache")
CHUNK = 1024 * 1024
MANIFEST_LIMIT = 256 * 1024
ASSET_HOSTS = {"github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"}


class ImportErrorAtStage(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def require(condition, message, code="TEMPLATE_VALIDATION_FAILED"):
    if not condition:
        raise ImportErrorAtStage(code, message)


def emit(event_type, **data):
    try:
        print(json.dumps(dict(type=event_type, **data)), flush=True)
    except BrokenPipeError:
        # A restore already in flight must finish and leave a journal even if SSH drops.
        pass


def safe_https(url):
    url = urlsplit(url)
    require(url.scheme == "https" and url.hostname in ASSET_HOSTS and not url.username
            and not url.password and url.port in (None, 443), "分卷下载重定向不属于 GitHub HTTPS")


class GitHubRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        safe_https(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_asset(url, offset=0):
    safe_https(url)
    headers = {"User-Agent": "idc-pve-node/1.0", "Accept-Encoding": "identity"}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    return urllib.request.build_opener(GitHubRedirect()).open(urllib.request.Request(url, headers=headers), timeout=25)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def hex_sha(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value)


def file_size(path):
    try:
        return path.stat().st_size
    except FileNotFoundError:
        return 0


def atomic_write(path, value):
    temp = path.with_suffix(".new")
    with temp.open("w", encoding="utf-8") as out:
        json.dump(value, out)
        out.flush()
        os.fsync(out.fileno())
    temp.replace(path)


@contextlib.contextmanager
def lock(path, blocking=False):
    with path.open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        except BlockingIOError as error:
            raise ImportErrorAtStage("TEMPLATE_CACHE_BUSY", "此节点正在处理同一版本模板") from error
        yield


def command(*args):
    # Send CLI logs to stderr and keep stdout for machine-readable progress.
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, errors="replace") as process:
        last = ""
        for line in process.stdout:
            if line.strip():
                last = line.strip()
        require(process.wait() == 0, f"{args[0]} 执行失败：{last[:360]}", "PVE_TEMPLATE_RESTORE_FAILED")


def pve_config(node, vmid):
    conf = Path(f"/etc/pve/nodes/{node}/qemu-server/{vmid}.conf")
    if not conf.is_file():
        return {}
    # Snapshot sections can contain old names and template flags.
    entries = {}
    for line in conf.read_text(encoding="utf-8").splitlines():
        if line.startswith("["):
            break
        if ": " in line:
            key, value = line.split(": ", 1)
            entries[key] = value
    return entries


def vmid_taken(vmid):
    return any(Path("/etc/pve/nodes").glob(f"*/qemu-server/{vmid}.conf")) or any(
        Path("/etc/pve/nodes").glob(f"*/lxc/{vmid}.conf"))


class TemplateImport:
    def __init__(self, payload, root=ROOT):
        self.payload = payload
        self.phase = "manifest"
        self.total = payload["sizeBytes"]
        self.filename = payload["filename"]
        self.url = payload["manifestUrl"]
        self.node = payload["nodeName"]
        self.key = payload["cacheKey"]
        self.run_id = str(payload["runId"])
        tag = payload["tag"]
        require(hex_sha(self.key) and hex_sha(payload["sha256"]) and hex_sha(payload["manifestSha256"])
                and type(self.total) is int and self.total > 0, "模板归档元数据不合法")
        require(re.fullmatch(r"[A-Za-z0-9][\w.-]{0,63}", self.node)
                and re.fullmatch(r"[A-Za-z0-9][\w.-]{0,63}", payload["storage"])
                and re.fullmatch(r"[1-9]\d{0,15}", self.run_id), "目标节点、存储或任务编号不合法")
        require(re.fullmatch(r"[\w.-]{1,175}\.vma\.(zst|gz|lzo)", self.filename)
                and re.fullmatch(r"[\w.-]{1,80}", tag) and tag not in (".", ".."), "归档名或版本不合法")
        self.base = f"https://github.com/NKBaa/pve-vm-templates/releases/download/{tag}/"
        require(self.url == self.base + self.filename + ".parts.json", "分卷清单不属于指定 Release")
        self.folder = root / self.key
        self.archive = self.folder / self.filename
        self.assembling = self.folder / (self.filename + ".assembling")
        self.journal_file = self.folder / "restore.json"
        self.gate = self.folder / "restore.lock"
        self.cancel_marker = self.folder / ("cancel-" + self.run_id)

    def progress(self, phase, count=0, **details):
        self.phase = phase
        emit("progress", phase=phase, bytes=count, total=self.total, **details)

    def check_cancel(self):
        require(not self.cancel_marker.exists(), "模板任务已取消，有效分卷已保留", "TEMPLATE_CANCELLED")

    def journal(self):
        if self.journal_file.is_file():
            data = json.loads(self.journal_file.read_text(encoding="utf-8"))
            require(data.get("key") == self.key and data.get("sha256") == self.payload["sha256"]
                    and re.fullmatch(r"[1-9]\d{2,8}", str(data.get("vmid", "")))
                    and data.get("state") in ("restoring", "ready"), "无法核对恢复记录", "TEMPLATE_IMPORT_UNCERTAIN")
            return data
        return {}

    def cancel(self):
        with lock(self.gate, blocking=True):
            record = self.journal()
            # The irreversible step is guarded by the same lock on the node.
            if record.get("runId") == self.run_id:
                require(False, "任务已经开始恢复或确认模板", "TEMPLATE_CANCEL_TOO_LATE")
            self.cancel_marker.touch()
        return {"requested": True}

    def manifest(self):
        self.progress("manifest")
        with open_asset(self.url) as response:
            data = response.read(MANIFEST_LIMIT + 1)
        require(len(data) <= MANIFEST_LIMIT and digest(data) == self.payload["manifestSha256"],
                "分卷清单 SHA-256 校验失败")
        manifest = json.loads(data)
        require(isinstance(manifest, dict) and manifest.get("version") == 1, "不支持的分卷清单版本")
        require(manifest.get("archive") == {"name": self.filename, "size": self.total,
                                          "sha256": self.payload["sha256"]}, "清单归档与固定版本不匹配")
        parts = manifest.get("parts")
        require(isinstance(parts, list) and 2 <= len(parts) <= 128, "清单分卷数量不合法")
        for index, part in enumerate(parts, 1):
            require(isinstance(part, dict) and part.get("name") == f"{self.filename}.part-{index:03d}"
                    and type(part.get("size")) is int and 0 < part["size"] < 2**31
                    and hex_sha(part.get("sha256")), f"分卷 {index} 的文件名、顺序、大小或哈希不合法")
        require(sum(part["size"] for part in parts) == self.total, "分卷大小之和与归档不匹配")
        return parts

    def hash_file(self, path):
        value = hashlib.sha256()
        with path.open("rb") as data:
            while chunk := data.read(CHUNK):
                self.check_cancel()
                value.update(chunk)
        return value.hexdigest()

    def download(self, part, verified_bytes, index, part_count):
        name, size = part["name"], part["size"]
        path = self.folder / name
        offset = file_size(path)
        if offset > size:
            path.unlink()
            offset = 0
        details = {"part": index, "parts": part_count}
        self.progress("downloading", verified_bytes + offset, **details)
        if offset < size:
            with open_asset(self.base + name, offset) as response:
                if offset and response.status == 200:
                    # A host that ignores Range must restart this part; never append its full response.
                    offset = 0
                if offset:
                    require(response.status == 206 and response.headers.get("Content-Range")
                            == f"bytes {offset}-{size - 1}/{size}", f"{name} 的续传范围不匹配",
                            "TEMPLATE_DOWNLOAD_RANGE_INVALID")
                else:
                    require(response.status == 200, f"{name} 下载响应无效", "TEMPLATE_DOWNLOAD_RANGE_INVALID")
                received, last_update = offset, 0
                with path.open("ab" if offset else "wb") as output:
                    while received < size:
                        self.check_cancel()
                        chunk = response.read1(min(CHUNK, size - received + 1))
                        if not chunk:
                            break
                        require(received + len(chunk) <= size, f"{name} 超出声明大小")
                        output.write(chunk)
                        received += len(chunk)
                        if time.monotonic() - last_update >= 0.6:
                            output.flush()
                            self.progress("downloading", verified_bytes + received, **details)
                            last_update = time.monotonic()
                    require(received == size, f"{name} 下载中断，已保留 {received} 字节",
                            "TEMPLATE_DOWNLOAD_INTERRUPTED")
                    require(not response.read(1), f"{name} 超出声明大小")
        self.progress("verifying", verified_bytes + size, **details)
        if file_size(path) != size or self.hash_file(path) != part["sha256"]:
            path.unlink(missing_ok=True)
            require(False, f"{name} 分卷大小或 SHA-256 校验失败")
        return path

    def assemble(self, paths):
        self.progress("merging", self.total)
        value = hashlib.sha256()
        size = 0
        try:
            with self.assembling.open("wb") as target:
                for path in paths:
                    with path.open("rb") as source:
                        while chunk := source.read(CHUNK):
                            self.check_cancel()
                            target.write(chunk)
                            value.update(chunk)
                            size += len(chunk)
            self.progress("verifying", size)
            require(size == self.total and value.hexdigest() == self.payload["sha256"],
                    "合并归档大小或 SHA-256 校验失败")
            self.assembling.replace(self.archive)
        finally:
            self.assembling.unlink(missing_ok=True)

    def cleanup(self):
        files = [self.archive, self.assembling]
        pattern = re.compile(re.escape(self.filename) + r"\.part-\d{3}")
        files += [path for path in self.folder.iterdir() if pattern.fullmatch(path.name)]
        deleted = 0
        for path in files:
            if path.is_file():
                path.unlink()
                deleted += 1
        return {"deleted": deleted}

    def confirm(self, vmid):
        self.progress("confirming", self.total)
        config = pve_config(self.node, vmid)
        return (config.get("name") == "tpl-idc-" + self.key[:40] and config.get("template") == "1"
                and config.get("ostype") == self.payload["ostype"] and config.get("citype") == "configdrive2"
                and any(re.fullmatch(r"(ide|sata|scsi|virtio)\d+", k) and "cloudinit" in v
                        for k, v in config.items()))

    def run(self):
        self.check_cancel()
        previous = self.journal()
        explicit = str(self.payload.get("vmid") or "")
        require(not explicit or re.fullmatch(r"[1-9]\d{2,8}", explicit), "目标模板 VMID 不合法")
        if previous:
            vmid = previous["vmid"]
            if self.confirm(vmid):
                require(not explicit or explicit == vmid, f"此版本已恢复为模板 #{vmid}，请直接使用该模板",
                        "TEMPLATE_IMPORT_UNCERTAIN")
                previous.update(state="ready", runId=self.run_id)
                with lock(self.gate, blocking=True):
                    self.check_cancel()
                    atomic_write(self.journal_file, previous)
                return {"vmid": vmid, "sha256": previous["sha256"], "sizeBytes": self.total}
            require(previous["state"] != "restoring" or not vmid_taken(vmid),
                    f"上次恢复的 VM #{vmid} 状态待核对，请先检查节点配置", "TEMPLATE_IMPORT_UNCERTAIN")
        require(not explicit or not vmid_taken(explicit), f"目标 VMID #{explicit} 已被占用", "TEMPLATE_IMPORT_UNCERTAIN")
        parts = self.manifest()
        verified_bytes, paths = 0, []
        for index, part in enumerate(parts, 1):
            self.check_cancel()
            paths.append(self.download(part, verified_bytes, index, len(parts)))
            verified_bytes += part["size"]
        self.assemble(paths)
        vmid = explicit or str(json.loads(subprocess.check_output(
            ["pvesh", "get", "/cluster/nextid", "--output-format", "json"], text=True)))
        require(re.fullmatch(r"[1-9]\d{2,8}", vmid) and not vmid_taken(vmid),
                "分配的模板 VMID 已被占用", "TEMPLATE_VMID_BUSY")
        record = {"vmid": vmid, "state": "restoring", "sha256": self.payload["sha256"],
                  "key": self.key, "runId": self.run_id}
        with lock(self.gate, blocking=True):
            self.check_cancel()
            atomic_write(self.journal_file, record)
        self.progress("importing", self.total)
        command("qmrestore", str(self.archive), vmid, "--storage", self.payload["storage"], "--unique", "1")
        require(bool(pve_config(self.node, vmid)), "恢复后目标节点没有该虚拟机配置", "TEMPLATE_IMPORT_UNCERTAIN")
        command("qm", "set", vmid, "--name", "tpl-idc-" + self.key[:40])
        if pve_config(self.node, vmid).get("template") != "1":
            command("qm", "template", vmid)
        require(self.confirm(vmid), "无法确认 VM 名称、模板标记、Windows 类型或 ConfigDrive2",
                "TEMPLATE_IMPORT_UNCERTAIN")
        record["state"] = "ready"
        with lock(self.gate, blocking=True):
            atomic_write(self.journal_file, record)
        return {"vmid": vmid, "sha256": record["sha256"], "sizeBytes": self.total}

    def execute(self, op):
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if op == "cancel":
            return self.cancel()
        with lock(self.folder / "import.lock"):
            if op == "cleanup":
                return self.cleanup()
            require(op == "import", "模板操作不合法")
            return self.run()


def main():
    task = None
    try:
        payload = json.load(sys.stdin)
        task = TemplateImport(payload)
        node = Path("/etc/pve/local").resolve(strict=True).name
        require(node == task.node, "SSH 宿主机与任务指定的计算节点不一致", "TEMPLATE_WRONG_NODE")
        emit("result", result=task.execute(payload["op"]))
    except Exception as error:
        emit("error", code=getattr(error, "code", "TEMPLATE_NODE_ERROR"),
             message=str(error)[:380], state={"phase": task.phase if task else "manifest"})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
