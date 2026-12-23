import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { appSource } from './app-source.mjs';
import { pageSource as fullPageSource } from './page-source.mjs';

// 只取出与备份字段显隐有关的源码，不依赖浏览器 DOM。
const start = appSource.indexOf('// cloudField 与 field 的参数相同');
const end = appSource.indexOf('function nodeModal(');
const helper = appSource.slice(start, end).replace(/^export (?=(?:const|let|function|async function))/gm, '');
assert.ok(start > 0 && end > start, 'backup visibility helpers should sit before nodeModal');
const { syncNodeBackupFields, switchValue, uploadRequiresSsh } = runInNewContext(helper + '\n({ syncNodeBackupFields, switchValue, uploadRequiresSsh })');

const SERVICE_FIELDS = ['cloudStorageId', 'cloudEndpoint', 'cloudHost', 'cloudPort', 'cloudServer', 'cloudBucket', 'cloudRegion', 'cloudPrefix', 'cloudBasePath', 'cloudExport', 'cloudDatastore', 'cloudPbsFingerprint',
  'backupAccessKey', 'backupSecretKey', 'backupUsername', 'backupPassword', 'backupPrivateKey', 'backupPassphrase'];
const SCOPES = {
  cloudStorageId: 'pbs nfs cifs', cloudEndpoint: 's3 webdav', cloudHost: 'sftp ftp', cloudPort: 'sftp ftp', cloudServer: 'pbs nfs cifs', cloudBucket: 's3', cloudRegion: 's3', cloudPrefix: 's3',
  cloudBasePath: 'webdav sftp ftp', cloudExport: 'nfs cifs', cloudDatastore: 'pbs', cloudPbsFingerprint: 'pbs', backupAccessKey: 's3', backupSecretKey: 's3', backupUsername: 'pbs cifs webdav sftp ftp',
  backupPassword: 'pbs cifs webdav sftp ftp', backupPrivateKey: 'sftp', backupPassphrase: 'sftp',
};
const SWITCH_NAMES = ['cloudForcePathStyle', 'cloudSecure', 'cloudInsecure', 'keepLocalAfterUpload'];

function fixture() {
  const elements = {};
  const add = (name, scope) => {
    // A field with a scope is wrapped in [data-cloud]; a plain control is only inside .check.
    const label = scope ? { hidden: false, dataset: { cloud: scope } } : { hidden: false };
    const matches = selector => selector === '[data-cloud]' ? Boolean(scope) : selector === '.check' ? !scope : false;
    const control = { name, value: 'kept', disabled: false, closest: selector => matches(selector) ? label : null, label };
    elements[name] = control;
  };
  for (const [name, scope] of Object.entries(SCOPES)) add(name, scope);
  for (const name of SWITCH_NAMES) add(name, '');
  const storageMode = { value: 'local' };
  const cloudProtocol = { value: 'none', options: ['none', 'pbs', 'nfs', 'cifs', 's3', 'webdav', 'sftp', 'ftp'].map(value => ({ value, disabled: false })) };
  // Two fieldsets group the cloud fields; each one lists the labels of the fields it contains.
  // Same membership as the real pane: the connection group, the credentials group; port/region/prefix live in the advanced section.
  const groupOf = name => ['cloudEndpoint', 'cloudHost', 'cloudServer', 'cloudBucket', 'cloudBasePath', 'cloudExport', 'cloudDatastore', 'cloudPbsFingerprint'].includes(name) ? 0
    : ['backupAccessKey', 'backupSecretKey', 'backupUsername', 'backupPassword', 'backupPrivateKey', 'backupPassphrase'].includes(name) ? 1 : -1;
  const groups = [0, 1].map(index => ({ hidden: false, querySelectorAll: () => Object.values(elements).filter(control => control.label.dataset && groupOf(control.name) === index).map(control => control.label) }));
  const storageTest = { hidden: false };
  const form = { elements, querySelectorAll: selector => selector === 'fieldset' ? groups : [] };
  const storageHint = { textContent: '' }, storageCloud = { hidden: false }, cloudFields = { hidden: false };
  const switches = {};
  const sync = () => syncNodeBackupFields(form, { storageMode, cloudProtocol, storageHint, storageCloud, cloudFields, storageTest, onSwitches: value => Object.assign(switches, value) });
  return { elements, groups, storageMode, cloudProtocol, storageHint, storageCloud, cloudFields, storageTest, switches, sync };
}
const visible = f => SERVICE_FIELDS.filter(name => !f.elements[name].label.hidden);
const enabled = f => SERVICE_FIELDS.filter(name => !f.elements[name].disabled);

test('local backups hide every cloud field and only offer "none" as the service type', () => {
  const f = fixture();
  f.sync();
  assert.deepEqual(visible(f), []);
  assert.deepEqual(enabled(f), []);
  assert.deepEqual(f.cloudProtocol.options.filter(o => !o.disabled).map(o => o.value), ['none']);
  assert.equal(f.storageCloud.hidden, true);
  assert.equal(f.storageTest.hidden, true);
  assert.equal(f.storageHint.textContent.includes('节点本地'), true);
});

test('direct PVE storage offers PBS / NFS / CIFS and shows only the fields of the chosen one', () => {
  const f = fixture();
  f.storageMode.value = 'cloud';
  f.sync();
  assert.equal(f.storageTest.hidden, false, 'cloud configuration provides a connection test');
  assert.deepEqual(f.cloudProtocol.options.filter(o => !o.disabled).map(o => o.value), ['pbs', 'nfs', 'cifs']);
  assert.equal(f.cloudProtocol.value, 'pbs', 'a service type from another location is replaced');
  assert.deepEqual(visible(f).sort(), ['backupPassword', 'backupUsername', 'cloudDatastore', 'cloudPbsFingerprint', 'cloudServer', 'cloudStorageId'].sort());

  f.cloudProtocol.value = 'nfs';
  f.sync();
  assert.deepEqual(visible(f).sort(), ['cloudExport', 'cloudServer', 'cloudStorageId'].sort());
});

test('S3 shows only the S3 fields and leaves out the values of other service types', () => {
  const f = fixture();
  f.storageMode.value = 'local_staging_cloud';
  f.cloudProtocol.value = 'webdav';
  f.sync();
  f.elements.backupPassword.value = 'typed-for-webdav';
  f.cloudProtocol.value = 's3';
  f.sync();
  assert.deepEqual(visible(f).sort(), ['backupAccessKey', 'backupSecretKey', 'cloudBucket', 'cloudEndpoint', 'cloudPrefix', 'cloudRegion'].sort());
  assert.equal(f.elements.backupPassword.value, 'typed-for-webdav', 'the typed value is kept in the form');
  assert.equal(f.elements.backupPassword.disabled, true, 'hidden fields are disabled, so FormData leaves them out');

  f.cloudProtocol.value = 'webdav';
  f.sync();
  assert.equal(f.elements.backupPassword.disabled, false);
  assert.equal(f.elements.backupPassword.value, 'typed-for-webdav', 'switching back restores what was typed');
  assert.equal(f.elements.cloudEndpoint.value, 'kept', 'a field shared by both service types keeps its value');
});

test('the advanced switches follow the service type and the backup location', () => {
  const f = fixture();
  f.storageMode.value = 'local_staging_cloud';
  f.cloudProtocol.value = 's3';
  f.sync();
  assert.deepEqual(Object.entries(f.switches).filter(([, shown]) => shown).map(([name]) => name).sort(), ['cloudForcePathStyle', 'cloudInsecure', 'keepLocalAfterUpload']);
  assert.equal(f.elements.cloudSecure.label.hidden, true);

  f.cloudProtocol.value = 'ftp';
  f.sync();
  assert.deepEqual(Object.entries(f.switches).filter(([, shown]) => shown).map(([name]) => name).sort(), ['cloudSecure', 'keepLocalAfterUpload']);
});

test('WebDAV and FTP keep the remote directory field, which older configurations rely on', () => {
  const f = fixture();
  f.storageMode.value = 'local_staging_cloud';
  for (const protocol of ['webdav', 'ftp']) {
    f.cloudProtocol.value = protocol;
    f.sync();
    assert.equal(f.elements.cloudBasePath.disabled, false, protocol + ' can edit the remote directory');
  }
});

test('a hidden switch is left out of the payload so the saved value is kept', () => {
  const applicable = { cloudForcePathStyle: false, cloudSecure: true };
  assert.equal(switchValue({}, 'cloudForcePathStyle', applicable), undefined);
  assert.equal(switchValue({ cloudSecure: 'on' }, 'cloudSecure', applicable), true);
  assert.equal(switchValue({}, 'cloudSecure', applicable), false, 'a visible but unchecked switch is saved as off');
});
test('a group whose fields are all hidden is hidden together with its title', () => {
  const f = fixture();
  f.storageMode.value = 'local';
  f.sync();
  assert.deepEqual(f.groups.map(group => group.hidden), [true, true]);

  f.storageMode.value = 'cloud';
  f.cloudProtocol.value = 'nfs';
  f.sync();
  // NFS only needs the server and the export, so the credentials group is empty.
  assert.deepEqual(f.groups.map(group => group.hidden), [false, true]);

  f.cloudProtocol.value = 'cifs';
  f.sync();
  assert.deepEqual(f.groups.map(group => group.hidden), [false, false]);
});

test('an invalid control inside the collapsed Advanced section opens it before the browser reports the control', () => {
  // A control inside a closed <details> cannot be focused, so the browser blocks the submit silently.
  // The wizard's capture-phase "invalid" handler has to open that section first.
  const show = appSource.slice(appSource.indexOf('function showConfigError('), appSource.indexOf('function bindConfigErrors('));
  const handler = appSource.slice(appSource.indexOf('function bindConfigErrors('), appSource.indexOf('async function adminUserVmsPage('));
  assert.match(show, /if \(el\.tagName === 'DETAILS'\) el\.open = true/);
  assert.match(show, /control\.focus\(/);
  assert.match(show, /control\.scrollIntoView\(/);
  assert.match(handler, /addEventListener\('invalid',[\s\S]*?\}, true\);/);
});
test('uploading from the node requires node SSH, matching the server-side rule', () => {
  assert.equal(uploadRequiresSsh('local_staging_cloud', false), true);
  assert.equal(uploadRequiresSsh('local_staging_cloud', true), false);
  assert.equal(uploadRequiresSsh('local', false), false, 'local backups never need SSH');
  assert.equal(uploadRequiresSsh('cloud', false), false, 'PVE writes directly, no upload from the node');
  // The wizard checks this before leaving the backup step and sends the admin back to the SSH step.
  const source = appSource.slice(appSource.indexOf('function nodeModal('));
  const validatePane = source.slice(source.indexOf('const validatePane = idx => {'), source.indexOf('const draftKeyId'));
  assert.ok(validatePane.includes("uploadRequiresSsh(storageMode.value, sshEnabled.checked)"), 'the backup step is checked');
  assert.ok(validatePane.includes("showConfigError(sshEnabled, t('通用协议上传需要启用节点 SSH'), revealStep)"), 'the admin is sent back to the SSH step');
  assert.match(source, /\['ssh', '节点 SSH'\],\s*\['network', '爱快与网络'\]/);
  const panes = [...source.matchAll(/<section class="wizard-pane" data-wizard-pane="(\d)"(?: hidden)?>([\s\S]*?)<\/section>/g)];
  assert.deepEqual(panes.map(match => Number(match[1])), [0, 1, 2, 3, 4, 5]);
  assert.match(panes[2][2], /name="sshEnabled"/, 'step 3 renders SSH settings');
  assert.match(panes[3][2], /select\('ikuaiAccessMethod'/, 'step 4 renders iKuai settings');
  assert.match(panes[4][2], /select\('storageMode'/);
  assert.match(panes[5][2], /input\('cpuBase'/);
});

test('the backup wizard tests current cloud settings without requiring an initial save', () => {
  assert.match(fullPageSource, /data-test-backup-storage-config/);
  assert.match(fullPageSource, /\/admin\/compute-nodes\/backup-storage\/test-config/);
  assert.match(fullPageSource, /正在测试连接/);
  assert.match(fullPageSource, /value !== SAVED_SECRET_MASK \? value : undefined/);
});

test('missing backup credentials reveal the storage step and locate the corresponding input', () => {
  const start = appSource.indexOf('const showBackupCredentialError =');
  const end = appSource.indexOf('bindConfigErrors(form, revealStep);', start);
  const form = { elements: { backupPassword: { disabled: false }, backupUsername: { disabled: false } } };
  const revealed = [];
  const showError = runInNewContext(appSource.slice(start, end) + '\nshowBackupCredentialError', {
    form, t: String,
    showConfigError(control, message, reveal) { reveal(control); revealed.push(message); },
    revealStep(control) { revealed.push(control); },
  });
  assert.equal(showError({ code: 'SFTP_BACKUP_CREDENTIALS_REQUIRED', message: 'SFTP' }), true);
  assert.equal(showError({ code: 'SFTP_BACKUP_USERNAME_REQUIRED', message: 'SFTP username' }), true);
  assert.equal(showError({ code: 'FTP_BACKUP_CREDENTIALS_REQUIRED', message: 'FTP' }), true);
  assert.equal(showError({ code: 'OTHER_ERROR' }), false);
  assert.deepEqual(revealed, [
    form.elements.backupPassword, 'SFTP',
    form.elements.backupUsername, 'SFTP username',
    form.elements.backupUsername, 'FTP',
  ]);
});

test('the host control dialog explains why physical ports could not be read, and SSH requires a host key', () => {
  const source = appSource;
  const pick = source.slice(source.indexOf('const message = network.status'), source.indexOf('const ports = network.interfaces'));
  assert.ok(pick.includes('networkNotice[network.reason] || networkNotice.unavailable'), 'the specific reason is preferred over the generic notice');
  for (const reason of ['host_key_missing', 'host_key_rejected', 'auth_failed', 'timeout', 'unreachable', 'python_missing']) {
    assert.ok(source.includes("    " + reason + ": '"), 'a notice exists for ' + reason);
  }
  // ssh2 refuses to connect without a trusted host key, so the wizard must collect one when SSH is enabled,
  // and it offers to read the key from the host so the administrator does not have to look it up by hand.
  const hostKeyInput = source.match(/input\('sshHostKeyFingerprint', \{[^}]*\}\)/)?.[0] || '';
  assert.ok(hostKeyInput.includes('required: ssh.enabled'), 'the host key is required once SSH is enabled');
  assert.ok(source.includes('data-ssh-host-key'), 'a button reads the host key from the host');
});
// A credential that is already saved is shown as a fixed mask instead of an empty field. The browser check covers
// the full flow; here the source is checked for the two things that flow depends on.
test('a saved credential is shown as a fixed mask, and an untouched mask is left out of the submitted values', () => {
  // This file trims appSource to the backup helpers above, so read the complete page source here.
  const source = fullPageSource;
  // The page source is joined without its `export` keywords, so the definition starts with `const`.
  const definition = source.split(/\r?\n/).find(line => /^(?:export )?const SAVED_SECRET_MASK = /.test(line));
  assert.ok(definition && definition.length >= 'export const SAVED_SECRET_MASK = '.length + 14, 'a fixed mask is defined');
  assert.match(source, /const mask = name => saved\[name\] \? SAVED_SECRET_MASK : ''/);
  const fields = ['pveToken', 'pvePassword', 'ikuaiUsername', 'ikuaiPassword', 'ikuaiToken', 'sshPassword', 'sshPrivateKey', 'sshPassphrase',
    'backupAccessKey', 'backupSecretKey', 'backupUsername', 'backupPassword', 'backupPrivateKey', 'backupPassphrase'];
  for (const name of fields) {
    const opening = source.indexOf("('" + name + "',");
    const call = source.slice(opening, opening + 260);
    assert.ok(opening >= 0 && call.includes(`mask('${name}')`), name + ' shows the mask only when that field was saved');
  }
  const mask = runInNewContext(definition.replace(/^export /, '') + '\nSAVED_SECRET_MASK');
  const masked = Object.fromEntries(fields.map(key => [key, mask]));
  const body = nodePayload(masked);
  for (const key of fields) assert.ok(!Object.hasOwn(body, key), key + ' must not submit the mask');
  assert.match(source, /keepPveAuth = existing\?\.hasPveAuth && !pveAuthMethod/);
  assert.match(source, /values\.pveAuthMethod === 'keep' \? undefined : values\.pveAuthMethod/);
});

function nodePayload(values, section) {
  const read = runInNewContext(helper + '\nreadNodeSettings', {
    SAVED_SECRET_MASK: '••••••••••••••••',
    optionalBoolean: value => value === 'true', readExplicitLimit: () => null,
    readDiskIoFields: () => null, readNodeVmPreferences: () => ({ machine: 'q35' }),
  });
  return JSON.parse(JSON.stringify(read(values, {}, {}, section)));
}

test('node section patches separate PVE connection, VM defaults, secrets and quotas', () => {
  const values = {
    name: 'Node', driverType: 'pve', pveAccessMethod: 'ssh', pvePassword: 'pve-draft', pveAuthMethod: 'password',
    pveEndpoint: 'https://example.test:8006', sshEnabled: 'on', sshPassword: 'ssh-draft',
    ikuaiToken: 'router-draft', ikuaiAuthMethod: 'token', ikuaiWanInterface: '__manual__', ikuaiWanInterfaceManual: ' wan3 ',
    bandwidthMaxMbps: '300', ipCooldownMinutes: '0', backupAccessKey: 'storage-draft', storageMode: 'local_staging_cloud',
    enabled: 'on', cpuBase: '16', availabilityProbe: 'false',
  };
  const expected = {
    basic: ['name', 'driverType', 'pve', 'pveAuthMethod', 'pvePassword'],
    'vm-prefs': ['pve'],
    ssh: ['ssh', 'sshPassword'],
    network: ['ikuai', 'ikuaiAuthMethod', 'ikuaiToken', 'bandwidth', 'ipCooldownMinutes', 'maxNatRulesPerInstance', 'maxWebsitesPerInstance'],
    backup: ['backup', 'backupAccessKey'],
    capacity: ['enabled', 'availabilityProbe', 'capacity'],
  };
  const patches = {};
  for (const [key, fields] of Object.entries(expected)) {
    patches[key] = nodePayload(values, key);
    assert.deepEqual(Object.keys(patches[key]).sort(), fields.sort(), key);
  }
  assert.equal(patches.basic.pve.proxyViaSsh, true);
  assert.equal(patches.basic.pve.vmPreferences, undefined);
  assert.deepEqual(patches['vm-prefs'].pve, { vmPreferences: { machine: 'q35' }, natDiskIoLimits: null, dedicatedDiskIoLimits: null });
  assert.equal(patches.network.ikuai.wanInterface, 'wan3');
  assert.equal(patches.network.ipCooldownMinutes, 0);
  assert.equal(patches.capacity.capacity.cpuBase, 16);
  assert.deepEqual(nodePayload(values), {
    ...patches.basic, ...patches.ssh, ...patches.network, ...patches.backup, ...patches.capacity,
    pve: { ...patches.basic.pve, ...patches['vm-prefs'].pve },
  });
});

test('node drafts retain changes in other sections after one section is saved and exclude secrets', () => {
  const start = appSource.indexOf('  const snapshot = idx =>');
  const end = appSource.indexOf('  const resetDraftBtn =', start);
  const controlsByPane = [
    [{ name: 'name', value: 'original' }, { name: 'pvePassword', value: 'new-secret' }],
    [{ name: 'vpMachine', value: 'q35' }],
    [{ name: 'sshEnabled', type: 'checkbox', checked: false }],
    [],
  ];
  const baseline = [{ name: 'original' }, { vpMachine: 'auto' }, { sshEnabled: false }, {}];
  const markers = controlsByPane.map(() => new Set());
  const steps = controlsByPane.map((_, idx) => ({
    classList: {
      toggle: (name, active) => active ? markers[idx].add(name) : markers[idx].delete(name),
      contains: name => markers[idx].has(name),
    },
  }));
  let stored;
  const persist = runInNewContext(appSource.slice(start, end) + '\npersistDraft', {
    controlsByPane, baseline, stepBtns: steps, currentStep: 1, steps: [['basic'], ['vm-prefs'], ['ssh'], ['network']],
    NODE_SECRET_KEYS: new Set(['pvePassword']), SAVED_SECRET_MASK: '••••••••••••••••', resetDraftBtn: {},
    form: { querySelector: () => null }, t: String,
    draftKeyId: 'node-1', explicitWan: true, autoPublicHost: '',
    saveNodeWizardDraft(_id, value) { stored = JSON.parse(JSON.stringify(value)); },
    clearNodeWizardDraft() { stored = null; },
  });
  persist();
  assert.deepEqual(stored.values, { vpMachine: 'q35' });
  assert.equal(markers[0].has('is-dirty'), true, 'an unsaved password marks its section');
  baseline[1].vpMachine = 'q35';
  controlsByPane[2][0].checked = true;
  persist();
  assert.deepEqual(stored.values, { sshEnabled: true }, 'saved section values leave the draft');
  assert.equal(markers[1].has('is-dirty'), false);
  baseline[2].sshEnabled = true;
  controlsByPane[0][1].value = '••••••••••••••••';
  persist();
  assert.equal(stored, null);
  assert.ok(markers.every(marker => !marker.has('is-dirty')));
});

test('section validation ignores unfinished fields in other sections and checks saved node enablement', () => {
  const start = appSource.indexOf('  const validatePane = idx => {');
  const end = appSource.indexOf('  const draftKeyId =', start);
  const errors = [];
  const valid = { willValidate: true, closest: () => null, validity: { valid: true }, name: 'vpMachine' };
  const endpoint = {
    ...valid, name: 'pveEndpoint', value: '', validity: { valid: false, valueMissing: true },
  };
  const existing = { enabled: false };
  const form = { elements: { driverType: { value: 'pve' }, pveAccessMethod: { value: 'direct' } } };
  const validate = runInNewContext(appSource.slice(start, end) + '\nvalidatePane', {
    existing, form, controlsByPane: [[endpoint], [valid]],
    t: String, revealStep() {}, showConfigError: input => errors.push(input),
  });
  assert.equal(validate(1), true);
  assert.equal(validate(0), true, 'disabled PVE nodes can save an empty address');
  existing.enabled = true;
  assert.equal(validate(0), false);
  endpoint.validity = { valid: true };
  assert.equal(validate(0), false, 'a draft disable toggle cannot bypass address validation');
  assert.deepEqual(errors, [endpoint, endpoint]);
});
