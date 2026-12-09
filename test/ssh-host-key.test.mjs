import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import ssh2 from 'ssh2';
const { Server, utils } = ssh2;
import { readSshHostFingerprint } from '../src/node-ssh.mjs';

// The fingerprint is the SHA-256 digest of the host public key in OpenSSH wire format.
const fingerprintOf = privateKey => 'SHA256:' + createHash('sha256')
  .update(utils.parseKey(privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()).getPublicSSH())
  .digest('base64').replace(/=+$/, '');

// A real SSH server that completes the handshake and then refuses every login attempt.
async function startSshServer() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const hostKey = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString();
  const logins = [];
  const server = new Server({ hostKeys: [hostKey] }, client => {
    // The client deliberately rejects the host key, so the server sees a failed handshake.
    client.on('error', () => {});
    client.on('authentication', context => { logins.push(context.method); context.reject(); });
  });
  server.on('error', () => {});
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const close = () => new Promise(resolve => server.close(resolve));
  return { close, port: server.address().port, logins, fingerprint: fingerprintOf(privateKey) };
}

test('the host key is read from the handshake and matches the server public key', async () => {
  const remote = await startSshServer();
  try {
    const fingerprint = await readSshHostFingerprint('127.0.0.1', remote.port);
    assert.equal(fingerprint, remote.fingerprint);
    assert.deepEqual(remote.logins, [], 'no credentials are sent: the connection ends once the host key is known');
  } finally { await remote.close(); }
});

test('the host key is refused without a valid address or port', async () => {
  await assert.rejects(readSshHostFingerprint('', 22), error => error.code === 'SSH_HOST_INVALID');
  await assert.rejects(readSshHostFingerprint('127.0.0.1', 70000), error => error.code === 'SSH_PORT_INVALID');
  await assert.rejects(readSshHostFingerprint('bad host', 22), error => error.code === 'SSH_HOST_INVALID');
});

test('a host that never completes the handshake times out instead of hanging', async () => {
  const silent = createServer(() => {});
  silent.listen(0, '127.0.0.1'); await once(silent, 'listening');
  try {
    await assert.rejects(readSshHostFingerprint('127.0.0.1', silent.address().port, { timeoutMs: 400 }), error => error.code === 'SSH_COMMAND_TIMEOUT');
  } finally { silent.close(); }
});
