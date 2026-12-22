import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gatewayComponent } from '../src/web-gateway.mjs';

const result = spawnSync('go', ['build', '-trimpath', '-ldflags=-s -w -X main.version=' + gatewayComponent.version,
  '-o', 'idc-gateway-linux-amd64', '.'], {
  cwd: fileURLToPath(new URL('../tools/web-gateway', import.meta.url)),
  env: { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64' },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
