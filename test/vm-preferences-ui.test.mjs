import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEFAULT_VM_PREFERENCES, MODERN_VM_PREFERENCES } from '../src/vm-preferences.mjs';

const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const helper = source.slice(source.indexOf('const VM_PREFERENCE_FIELDS'), source.indexOf('function nodeModal('));
const { fields, hotplugFields, modernPreset, sync, set, read } = runInNewContext(helper + `\n({
  fields: VM_PREFERENCE_FIELDS, hotplugFields: VM_HOTPLUG_FIELDS, modernPreset: MODERN_VM_PREFERENCES, sync: syncNodeVmPreferenceFields,
  set: setNodeVmPreferences, read: readNodeVmPreferences,
})`);

function formFixture() {
  const control = type => {
    const label = { hidden: false };
    const option = {};
    return { type, label, option, checked: false, value: '', disabled: false, closest: () => label, querySelector: () => option };
  };
  const groups = { '[data-vp-startup]': {}, '[data-vp-hotplug]': {} };
  return {
    querySelector: selector => groups[selector],
    elements: {
      vpHotplugMode: control('select-one'),
      ...Object.fromEntries(hotplugFields.map(([, name]) => [name, control('checkbox')])),
      ...Object.fromEntries(Object.entries(fields).map(([key, name]) => [name, control(
        typeof DEFAULT_VM_PREFERENCES[key] === 'boolean' ? 'checkbox'
          : DEFAULT_VM_PREFERENCES[key] === null ? 'number' : 'select-one',
      )])),
    },
  };
}

test('switching node hardware hides and clears unavailable controls', () => {
  const form = formFixture();
  const { elements } = form;
  const hostOption = elements.vpCpuType.option;
  set(form, { ...MODERN_VM_PREFERENCES, bios: 'ovmf', secureBoot: true, cpuType: 'host' });
  sync(form);
  assert.equal(elements.vpSecureBoot.checked, true);

  elements.vpBios.value = 'seabios';
  elements.vpVga.value = 'serial0';
  elements.vpScsihw.value = 'virtio-scsi-pci';
  elements.vpKvm.checked = false;
  sync(form);
  for (const control of [elements.vpSecureBoot, elements.vpTablet, elements.vpIothread]) {
    assert.deepEqual([control.label.hidden, control.disabled, control.checked], [true, true, false]);
  }
  assert.deepEqual([hostOption.hidden, hostOption.disabled], [true, true]);
  assert.equal(elements.vpCpuType.value, 'qemu64');

  elements.vpBios.value = 'inherit';
  sync(form);
  assert.equal(elements.vpSecureBoot.label.hidden, true);
  elements.vpBios.value = 'ovmf';
  sync(form);
  assert.deepEqual([elements.vpSecureBoot.label.hidden, elements.vpSecureBoot.disabled, elements.vpSecureBoot.checked], [false, false, false]);
});

test('modern preset matches the backend, keeps secure boot off and offers only safe hotplug controls', () => {
  assert.deepEqual({ ...modernPreset }, MODERN_VM_PREFERENCES);
  assert.equal(modernPreset.secureBoot, false);
  assert.equal(modernPreset.tpm, false);
  assert.deepEqual(Array.from(hotplugFields, ([device]) => device), ['network', 'disk', 'usb']);
});

test('modern preset round-trips and dependent preference controls match the saved payload', () => {
  const form = formFixture();
  const { elements } = form;
  set(form, MODERN_VM_PREFERENCES);
  sync(form);
  assert.deepEqual({ ...read(form) }, MODERN_VM_PREFERENCES);
  assert.equal(form.querySelector('[data-vp-startup]').hidden, true);
  assert.equal(elements.vpSecureBoot.disabled, true);
  assert.equal(elements.vpTpm.disabled, false);

  elements.vpOnboot.checked = true;
  elements.vpStartupOrder.value = '0';
  elements.vpStartupUp.value = '30';
  elements.vpNuma.checked = true;
  elements.vpBalloon.checked = false;
  elements.vpBalloonMin.value = '256';
  elements.vpNetModel.value = 'e1000';
  elements.vpDiskAio.value = 'native';
  elements.vpCache.value = 'writeback';
  sync(form);
  const prefs = read(form);
  assert.equal(form.querySelector('[data-vp-startup]').hidden, false);
  assert.deepEqual([prefs.startupOrder, prefs.startupUpDelay, prefs.startupDownDelay], [0, 30, null]);
  assert.equal(prefs.hotplug, 'network,disk,usb');
  for (const control of [elements.vpBalloonMin, elements.vpNetQueues]) assert.equal(control.disabled, true);
  assert.deepEqual([prefs.balloonMinMB, prefs.netQueues, prefs.diskAio], [null, null, 'auto']);
});
