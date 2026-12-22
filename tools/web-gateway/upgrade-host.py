import base64
import fcntl
import json
import pathlib
import signal
import socket
import subprocess
import sys

spec = json.loads(base64.b64decode(sys.argv[1]))
exec(spec.pop("networkProgram"))
if socket.gethostname().split(".")[0] != spec["node"]:
    sys.exit("Gateway node changed")
folder = pathlib.Path("/var/lib/vz/idc-gateway")
folder.mkdir(parents=True, exist_ok=True)
lock = (folder / ".deployment.lock").open("a")
fcntl.flock(lock, fcntl.LOCK_EX)
row = json.loads(subprocess.check_output(["pvesh", "get", "/nodes/" + spec["node"] + "/qemu/" + spec["vmid"] + "/config", "--current", "1", "--output-format", "json"]))
if (row.get("description", "").strip() != "idc-infrastructure:" + spec["identity"]
        or row.get("name") != "idc-web-gateway-" + spec["vmid"] or row.get("template") or row.get("lock")
        or not row.get("protection") or not matches_network(row, spec.get("network"))):
    print(json.dumps({"type": "error", "code": "GATEWAY_VM_UNCONFIRMED", "message": "Gateway VM identity mismatch"}), flush=True)
    sys.exit(1)
if spec.get("network"):
    check_network(spec["node"], spec["network"])
signal.signal(signal.SIGHUP, signal.SIG_IGN)
program = spec.pop("guestProgram")
command = ["qm", "guest", "exec", spec["vmid"], "--timeout", "150", "--pass-stdin", "1", "--", "/usr/bin/python3", "-c", program, json.dumps(spec)]
result = json.loads(subprocess.check_output(command, input=sys.stdin.buffer.read(), timeout=170))
if result.get("out-truncated"):
    sys.exit("Gateway upgrade response truncated")
output = result.get("out-data", "").strip()
if output:
    print(output, flush=True)
if result.get("exitcode") != 0:
    sys.exit("Gateway upgrade failed")
