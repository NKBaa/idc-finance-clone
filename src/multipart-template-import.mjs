import { readFileSync } from 'node:fs';
import { runSshCommand } from './node-ssh.mjs';
import { nodeSshCredentials } from './node-management.mjs';
import { normalizeMultipartAsset, registeredMultipartAsset } from './windows-release-templates.mjs';

const script = readFileSync(new URL('./node-template-import.py', import.meta.url)).toString('base64');
const command = `python3 -u -c "import base64;exec(base64.b64decode('${script}'))"`;
const messages = {
  manifest: '分卷清单', downloading: '下载分卷', verifying: '校验模板',
  merging: '合并分卷', importing: '恢复到 PVE', confirming: '确认模板',
};
const terminalErrors = new Set(['TEMPLATE_IMPORT_UNCERTAIN', 'TEMPLATE_WRONG_NODE', 'TEMPLATE_CANCEL_TOO_LATE']);

export async function runMultipartTemplate(node, vault, payload, { op = 'import', runId, sshRunner = runSshCommand, onProgress } = {}) {
  const asset = normalizeMultipartAsset(payload);
  const registered = asset && registeredMultipartAsset(asset.id, asset.url);
  if (!registered || asset.key !== registered.key || asset.key !== payload.key || !/^[a-f0-9]{64}$/.test(payload.cacheKey || '')
    || !/^[1-9]\d{0,15}$/.test(String(runId || ''))) {
    throw Object.assign(new Error('固定模板版本或校验字段无效'), { code: 'TEMPLATE_METADATA_INVALID', retryable: false, status: 400 });
  }
  if (node.driverType !== 'pve') throw Object.assign(new Error('分卷模板仅支持 PVE 计算节点'), { retryable: false, status: 409 });
  const credentials = nodeSshCredentials(node, vault);
  let phase = op === 'import' ? 'manifest' : '';
  let result;
  try {
    await sshRunner(credentials, command, {
      input: JSON.stringify({ ...asset, op, runId, cacheKey: payload.cacheKey, vmid: payload.vmid,
        nodeName: node.pve.nodeName, storage: node.pve.storage || 'local-lvm' }),
      deadlineMs: (op === 'import' ? 360 : 1) * 60 * 1000,
      onLine(event) {
        if (event?.type === 'result') result = event.result;
        if (event?.type === 'progress' && messages[event.phase]) {
          phase = event.phase;
          onProgress?.(event.phase, event.bytes, event.total, event.part ? { part: event.part, parts: event.parts } : {});
        }
      },
    });
  } catch (error) {
    const label = messages[error.state?.phase] || messages[phase];
    if (op === 'import' && label) error.message = label + '：' + error.message;
    if (terminalErrors.has(error.code)) Object.assign(error, { retryable: false, status: 409 });
    if (error.code === 'TEMPLATE_CACHE_BUSY') error.status = 409;
    throw error;
  }
  if (!result || (op === 'import' && (!/^[1-9]\d{2,8}$/.test(String(result.vmid))
      || (payload.vmid && result.vmid !== payload.vmid) || result.sha256 !== asset.sha256 || result.sizeBytes !== asset.sizeBytes))) {
    throw new Error('确认模板：节点未返回与固定版本匹配的校验结果');
  }
  return result;
}

