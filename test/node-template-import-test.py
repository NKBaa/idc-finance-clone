"""Exercise the actual node worker with small fixtures and stubbed PVE commands."""
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

if sys.platform == "win32":
    sys.modules["fcntl"] = types.SimpleNamespace(LOCK_EX=2, LOCK_NB=4, flock=lambda *_: None)
path = Path(__file__).resolve().parents[1] / "src" / "node-template-import.py"
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("node_import", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class Response(io.BytesIO):
    def __init__(self, data, status=200, headers=None):
        super().__init__(data)
        self.status = status
        self.headers = headers or {}


class ImportTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.name = "fixture-windows.vma.zst"
        self.parts = [b"first data", b"second volume"]
        self.archive_hash = worker.digest(b"".join(self.parts))
        self.base = "https://github.com/NKBaa/pve-vm-templates/releases/download/fixed/"
        self.calls = []
        self.events = []
        self.config = {}
        self.response_hook = None
        for name, value in {
            "pve_config": lambda *_: self.config,
            "vmid_taken": lambda *_: bool(self.config),
            "command": self.command,
            "open_asset": self.open_asset,
            "emit": lambda kind, **event: self.events.append((kind, event)),
        }.items():
            patcher = patch.object(worker, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def task(self, archive_hash=None, manifest_hash=None, task_id=17):
        archive_hash = archive_hash or self.archive_hash
        self.manifest = json.dumps({
            "version": 1, "archive": {"name": self.name, "size": sum(map(len, self.parts)), "sha256": archive_hash},
            "parts": [{"name": self.name + f".part-{i:03d}", "size": len(part), "sha256": worker.digest(part)}
                      for i, part in enumerate(self.parts, 1)],
        }).encode()
        payload = {
            "filename": self.name, "sizeBytes": sum(map(len, self.parts)), "sha256": archive_hash,
            "manifestSha256": manifest_hash or worker.digest(self.manifest), "tag": "fixed",
            "manifestUrl": self.base + self.name + ".parts.json", "nodeName": "pve", "runId": task_id,
            "cacheKey": "1" * 64, "vmid": "9501", "storage": "local-lvm", "ostype": "win11",
        }
        task = worker.TemplateImport(payload, self.root)
        task.folder.mkdir(exist_ok=True)
        return task

    def open_asset(self, url, offset=0):
        name = url.rsplit("/", 1)[1]
        self.calls.append(("download", name, offset))
        if name.endswith(".parts.json"):
            return Response(self.manifest)
        data = self.parts[int(name.rsplit("-", 1)[1]) - 1]
        if self.response_hook:
            alternate = self.response_hook(name, data, offset)
            if alternate:
                return alternate
        if not offset:
            return Response(data)
        return Response(data[offset:], 206, {"Content-Range": f"bytes {offset}-{len(data) - 1}/{len(data)}"})

    def command(self, *args):
        self.calls.append(args)
        if args[0] == "qmrestore":
            assert Path(args[1]).read_bytes() == b"".join(self.parts)
            self.config = {"ostype": "win11", "citype": "configdrive2", "ide2": "local-lvm:vm-9501-cloudinit"}
        elif args[1] == "set":
            self.config["name"] = args[-1]
        elif args[1] == "template":
            self.config["template"] = "1"

    def assert_no_restore(self):
        self.assertFalse(any(call[0] == "qmrestore" for call in self.calls))

    def test_interruption_resume_progress_cleanup_and_journal(self):
        task = self.task()
        self.response_hook = lambda name, data, _: Response(data[:4]) if name.endswith("002") else None
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "下载中断"):
            task.execute("import")
        self.assert_no_restore()
        self.response_hook = None
        self.calls.clear()
        self.assertEqual(task.execute("import")["sha256"], self.archive_hash)
        self.assertIn(("download", self.name + ".part-002", 4), self.calls)
        self.assertNotIn(("download", self.name + ".part-001", 0), self.calls)
        self.assertTrue({"manifest", "downloading", "verifying", "merging", "importing", "confirming"}
                        <= {item["phase"] for _, item in self.events})
        self.assertEqual(task.execute("cleanup")["deleted"], 3)
        self.calls.clear()
        self.assertEqual(task.execute("import")["vmid"], "9501")
        self.assert_no_restore()
        self.assertFalse(any(call[0] == "download" for call in self.calls))

    def test_corruption_and_manifest_hash_and_final_hash_prevent_restore(self):
        task = self.task(manifest_hash="0" * 64)
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "分卷清单 SHA-256"):
            task.execute("import")
        task = self.task()
        damaged = task.folder / (self.name + ".part-002")
        damaged.write_bytes(b"X" * len(self.parts[1]))
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "分卷大小或 SHA-256"):
            task.execute("import")
        self.assertFalse(damaged.exists())
        self.assertTrue((task.folder / (self.name + ".part-001")).exists())
        task = self.task(archive_hash="0" * 64)
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "合并归档大小或 SHA-256"):
            task.execute("import")
        self.assertFalse(task.archive.exists())
        self.assertFalse(task.assembling.exists())
        self.assertFalse(task.journal_file.exists())
        self.assert_no_restore()

    def test_cancel_stops_before_restore_and_new_task_can_reuse_parts(self):
        task = self.task()
        (task.folder / (self.name + ".part-001")).write_bytes(self.parts[0][:3])
        self.assertTrue(task.execute("cancel")["requested"])
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "任务已取消"):
            task.execute("import")
        self.assert_no_restore()
        retry = self.task(task_id=18)
        self.assertEqual(retry.execute("import")["vmid"], "9501")
        self.assertIn(("download", self.name + ".part-001", 3), self.calls)
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "已经开始恢复"):
            retry.execute("cancel")

    def test_wrong_node_refuses_before_creating_any_state(self):
        task = self.task()
        with patch.object(worker.Path, "resolve", return_value=Path("/etc/pve/nodes/wrong")), \
             patch.object(worker.TemplateImport, "execute") as run, \
             patch.object(sys, "stdin", io.StringIO(json.dumps({**task.payload, "op": "import"}))):
            self.assertEqual(worker.main(), 1)
        run.assert_not_called()
        self.assertEqual(self.events[-1][1]["code"], "TEMPLATE_WRONG_NODE")

    def test_restore_failure_does_not_overwrite_unconfirmed_vmid(self):
        task = self.task()
        def failed_restore(*args):
            self.config = {"name": "incomplete"}
            raise subprocess.CalledProcessError(1, args)
        with patch.object(worker, "command", failed_restore):
            with self.assertRaises(subprocess.CalledProcessError):
                task.execute("import")
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "状态待核对"):
            task.execute("import")
        self.assertEqual(task.journal()["state"], "restoring")

    def test_invalid_range_cannot_append_unexpected_bytes(self):
        task = self.task()
        partial = task.folder / (self.name + ".part-001")
        partial.write_bytes(self.parts[0][:3])
        self.response_hook = lambda *_: Response(b"abc", 206, {"Content-Range": "bytes 0-2/10"})
        with self.assertRaisesRegex(worker.ImportErrorAtStage, "续传范围不匹配"):
            task.execute("import")
        self.assertEqual(partial.read_bytes(), self.parts[0][:3])
        self.assert_no_restore()


if __name__ == "__main__":
    unittest.main()
