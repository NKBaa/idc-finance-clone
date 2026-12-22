import { t } from './i18n.js';

// Derive the visible target and the API path from the same validated parameters.
export function remoteTarget(params) {
  const instance = params.get('instance');
  const node = params.get('node') || '';
  const vmid = params.get('vmid');
  if (/^[1-9]\d*$/.test(instance)) {
    return { path: '/instances/' + instance, label: '#' + instance };
  }
  if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(node) && /^[1-9]\d{2,8}$/.test(vmid)) {
    return { path: '/admin/pve/vms/' + node + '/' + vmid, label: 'VM ' + vmid + ' / ' + node };
  }
  return { path: '', label: '' };
}

export function initRemoteBar(target, focusScreen) {
  const label = document.querySelector('#remote-target');
  label.textContent = target.label;
  label.title = target.label;
  label.hidden = !target.label;

  const button = document.querySelector('#btn-fullscreen');
  button.hidden = !document.fullscreenEnabled;
  function updateFullscreen() {
    const active = Boolean(document.fullscreenElement);
    button.setAttribute('aria-pressed', String(active));
    button.title = t(active ? '退出全屏' : '全屏显示');
    button.setAttribute('aria-label', button.title);
  }
  updateFullscreen();
  window.addEventListener('idc-language-change', updateFullscreen);
  document.addEventListener('fullscreenchange', updateFullscreen);
  button.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      focusScreen();
    } catch {
      updateFullscreen();
    }
  });
}
