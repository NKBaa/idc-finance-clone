import { activeModalDraftKey, api, attachTable, bindConfigErrors, clearConfigError, clearModalDraft, confirmAction, copyTextSafe, createPollingRefresh, dialog, filters, flash, instancesLink, legacyUpstreamProduct, list, loadModalDraft, localAction, menuLink, modal, orderBadge, record, refreshableTable, refreshNavCounts, runAction, setBtnLoading, setupForm, showConfigError, submitBackgroundTask, ticketPriorityLabel, view, vmDeletionDetails } from './app-core.js';
import { adminIpPoolPage, adminTab, instanceBillingBadge, ipChangeBadge, ipChangeStates, rechargeChannel, selectedIpPoolNode, serviceState, transferPhaseLabel, userVmsPath, vmAccountLabel } from './app-customer.js';
import { alertBox, area, backupProgressHtml, btn, date, e, empty, expiryDate, field, fieldGroup, formatBytes, formatMoney, icon, info, ipv6RemovalNotice, input, jobErrorText, jobProgressHtml, jobStateLabel, link, multipartJobActions, natEndpoint, optionalBoolean, overrideSelect, pageHead, pillToggle, select, statusBadge, tile, zNoticeCard, zPanel, zTipIcon } from './ui.js';
import { adminNav, adminSections, periods, resolveAdminEntry } from './admin-nav.js';
import { websitesPage } from './websites.js';
import { imageGroup, resourceFields, templateMappingSuggestion, templateOsLabel } from './catalog.js';
import { t } from './i18n.js';
import { nicAllocationMessages, nicAllocationProblem, nicBandwidthTotal, NIC_BANDWIDTH_MAX_MBPS } from './nic-allocation.js';
import { defaultBranding, goTo, rerender, session } from './context.js';
const infrastructureRoles = new Map([
  ['ikuai', '爱快软路由'], ['router', '路由器'], ['gateway', '网关 / 防火墙'], ['dns', 'DNS / 内网服务'],
  ['storage', '存储 / 备份节点'], ['monitor', '监控 / 探针节点'], ['control', '控制台 / 管控节点'], ['other', '其他基础设施'],
]);
export const infraRoleLabel = role => infrastructureRoles.get(role) || '其他基础设施';

function explicitLimitField(name, label, value, { inherit = false, min = 1, max = 1000000, step = 1, inheritLabel = '跟随上级设置' } = {}) {
  const mode = value == null ? (inherit ? 'inherit' : 'unlimited') : Number(value) === 0 ? 'unlimited' : 'limited';
  const choices = [...(inherit ? [['inherit', inheritLabel]] : []), ['unlimited', '无限制'], ['limited', '自定义数值']];
  return field(label, `<div class="explicit-limit-control" data-explicit-limit="${e(name)}">
    ${select(`${name}Mode`, choices, mode)}
    <span data-explicit-limit-value>${input(`${name}Value`, { type: 'number', min, max, step, value: value > 0 ? value : '', placeholder: '输入上限' })}</span>
  </div>`);
}
function bindExplicitLimitFields(root) {
  for (const wrapper of root.querySelectorAll('[data-explicit-limit]')) {
    const name = wrapper.dataset.explicitLimit;
    const mode = wrapper.querySelector(`[name="${name}Mode"]`);
    const value = wrapper.querySelector(`[name="${name}Value"]`);
    const valueWrap = wrapper.querySelector('[data-explicit-limit-value]');
    const sync = () => {
      const custom = mode.value === 'limited';
      valueWrap.hidden = !custom;
      value.disabled = !custom;
      value.required = custom;
    };
    mode.addEventListener('change', sync);
    sync();
  }
}
function readExplicitLimit(values, name) {
  if (values[`${name}Mode`] === 'inherit') return null;
  if (values[`${name}Mode`] === 'unlimited') return 0;
  const value = values[`${name}Value`];
  return value == null || value === '' ? NaN : Number(value);
}
function instanceManageMenu(id, actions) {
  return `<button type="button" class="btn text-btn instance-manage-trigger" data-instance-manage popovertarget="${e(id)}" aria-expanded="false">${e(t('管理'))}${icon('next')}</button><div id="${e(id)}" class="z-more-dropdown instance-manage-dropdown" popover="auto">${actions}</div>`;
}
function bindInstanceManageMenus(root) {
  let anchorPosition;
  root.addEventListener('beforetoggle', event => {
    if (!event.target.matches('.instance-manage-dropdown')) return;
    root.querySelector(`[popovertarget="${event.target.id}"]`)?.setAttribute('aria-expanded', String(event.newState === 'open'));
  }, true);
  root.addEventListener('scroll', event => {
    if (event.target.closest?.('.instance-manage-dropdown')) return;
    const menu = root.querySelector('.instance-manage-dropdown:popover-open');
    if (!menu || !anchorPosition) return;
    const bounds = anchorPosition.trigger.getBoundingClientRect();
    // Ignore queued scroll events from bringing the trigger into view before opening.
    if (bounds.left !== anchorPosition.left || bounds.top !== anchorPosition.top) menu.hidePopover();
  }, true);
  root.addEventListener('click', event => {
    const manage = event.target.closest('[data-instance-manage]');
    if (!manage) {
      event.target.closest('.instance-manage-dropdown :is(button:not(:disabled), a[href])')
        ?.closest('.instance-manage-dropdown').hidePopover();
      return;
    }
    event.preventDefault();
    const menu = manage.popoverTargetElement;
    if (menu.matches(':popover-open')) {
      menu.hidePopover();
      return;
    }
    menu.showPopover({ source: manage });
    const anchor = manage.getBoundingClientRect();
    anchorPosition = { trigger: manage, left: anchor.left, top: anchor.top };
    const bounds = menu.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const below = anchor.bottom + 6;
    const top = below + bounds.height <= height - 8 ? below : anchor.top - bounds.height - 6;
    menu.style.left = `${Math.max(8, Math.min(anchor.right - bounds.width, width - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(top, height - bounds.height - 8))}px`;
    menu.querySelector('button:not(:disabled), a[href]')?.focus({ preventScroll: true });
  });
}
export async function adminUserVmsPage(userId) {
  const { owner, instances } = await api(userVmsPath(userId));
  const base = userVmsPath(owner.id);
  return adminTab('users', {
    title: `虚拟机 · ${vmAccountLabel(owner)}`,
    action: link('/admin/users', '返回用户列表', 'secondary', 'back'),
    actionInHead: true,
    afterMount: bindInstanceManageMenus,
    placeholder: '搜索实例 ID、VMID、名称、节点或 IP',
    columns: ['实例', '节点 / VMID', '规格', 'IP 地址', '状态', '到期时间', '操作'],
    orderBy: { 0: r => r.id, 5: r => Date.parse(r.expiresAt) },
    rows: instances.map(row => {
      const path = `${base}/${row.id}`;
      const detail = `${instancesLink(row)}&owner=${owner.id}`;
      return record(row, [
        `<strong>${e(row.name)}</strong><small>#${row.id}</small>`,
        e([row.nodeName, row.vmid ? '#' + row.vmid : ''].filter(Boolean).join(' / ') || '—'),
        row.cpu ? `${e(row.cpu)} vCPU / ${e(row.memory)} GB / ${e(row.disk)} GB` : '—',
        [row.ip, row.ipv6].filter(Boolean).map(e).join('<br>') || '—',
        statusBadge(serviceState(row)),
        expiryDate(row.expiresAt),
        instanceManageMenu(`user-vm-manage-${row.id}`, link(detail, '查看详情', 'text-btn')
          + btn(row.canEditClaim ? '编辑认领资料' : '修改', 'text-btn', `data-user-vm-edit="${e(path)}"`)
          + (row.resourceLimitsTarget ? resourceLimitsButton(row.resourceLimitsTarget, row.vmid, row.name, row.diskIoAvailable ? row.id : '') : '')
          + (row.canRevokeOwnership ? btn('撤销归属', 'text-btn danger', `data-user-vm-unclaim="${e(path)}"`) : '')),
      ]);
    }),
    emptyMarkup: empty('该用户名下暂无虚拟机', '', '', 'server'),
  });
}
export async function adminPage(section = 'overview') {
  if (section === 'websites') return websitesPage(true);
  if (!adminSections.some(([key]) => key === section)) return view('页面不存在',pageHead('页面不存在')+empty('找不到这个栏目','',link('/admin','返回平台管理','primary', 'back')));
  if (section === 'vms') {
    const inventory = await api('/admin/pve/inventory');
    const nodes = inventory.nodes || [];
    const allVms = inventory.vms || [];
    const isTemplateVm = vm => Boolean(vm.template || (Array.isArray(vm.templateAliases) && vm.templateAliases.length > 0));
    const vms = allVms.filter(vm => !isTemplateVm(vm));
    const failed = nodes.filter(node => !node.ok).map(node => `${node.nodeName}: ${node.error}`).join('；');
    const nodeFilters = [...new Set(vms.map(vm => vm.nodeName).filter(Boolean))].map(n => [n, n]);
    return adminTab(section, {
      title: '虚拟机列表',
      selectable: true,
      tableClass: 'admin-records vm-list',
      compactColumns: ['detail','id','title','status','detail','time','detail','detail','actions'],
      bulkActions: [
        { value: 'start', label: '批量开机' },
        { value: 'shutdown', label: '批量正常关机' },
        { value: 'stop', label: '批量强制断电' },
        { value: 'reboot', label: '批量重启' },
        { value: 'delete', label: '批量销毁删除' },
      ],
      onBulk: async (action, picked) => {
        if (!picked.length) { flash('请先勾选要操作的虚拟机', true); return; }
        const targets = picked.filter(v => action !== 'delete' || (!v.deletionLocked && !v.infraId))
          .map(v => ({ nodeId: v.nodeId, vmid: String(v.vmid), name: v.name }));
        if (action === 'delete') {
          const skipped = picked.length - targets.length;
          if (!targets.length) { flash('所选虚拟机均受销毁保护或已认领为基础设施', true); return; }
          modal('批量销毁虚拟机（高危操作）', alertBox(`即将永久销毁 ${targets.length} 台虚拟机（${targets.map(t => '#' + t.vmid).join('、')}）及其磁盘、快照、绑定实例和 NAT/IP，无法恢复！`, 'warning') + field('请输入 DELETE 以确认', input('confirmText', { required: true, placeholder: '输入 DELETE 确认批量删除' })), '确认销毁', async (values, form) => {
            const sub = form?.querySelector?.('[type="submit"]');
            if (sub) sub.dataset.loadingText = '正在批量销毁...';
            if (String(values.confirmText || '').trim().toUpperCase() !== 'DELETE') throw new Error('请输入 DELETE 确认批量删除');
            submitBackgroundTask(async () => {
              const res = await api('/admin/pve/vms/batch-delete', 'POST', { targets });
              const errors = res.results.filter(row => !row.ok).map(row => `#${row.vmid} ${row.error}`);
              if (errors.length) throw new Error([`已销毁 ${res.count} / ${targets.length} 台虚拟机`, skipped ? `已跳过 ${skipped} 台受保护或基础设施虚拟机` : '', ...errors].filter(Boolean).join(' · '));
              return res;
            }, { success: res => [`已销毁 ${res.count} / ${targets.length} 台虚拟机`, skipped ? `已跳过 ${skipped} 台受保护或基础设施虚拟机` : ''].filter(Boolean).join(' · '), failure: '批量销毁失败，请检查节点任务与虚拟机状态' });
          }, { draft: false });
          return;
        }
        const res = await api('/admin/pve/vms/batch-power', 'POST', { action, targets });
        flash(`已对 ${res.count} / ${targets.length} 台虚拟机执行 ${action}`);
        await rerender();
      },
      action: link('/admin/vms', '刷新列表', 'secondary', 'pulse')
        + (nodes.some(node => node.canCreate) ? `<details class="z-more-menu"><summary class="btn primary">${icon('plus')}<span>创建虚拟机</span>${icon('next', 'admin-create-chevron')}</summary><div class="z-more-dropdown">${link('/admin/vm-purchase', '按购买流程创建', 'text-btn', 'cart')}${btn('高级创建', 'text-btn', 'data-create-admin-vm', 'cog')}</div></details>` : ''),
      afterMount: root => {
        bindInstanceManageMenus(root);
        root.addEventListener('click', event => {
          const advanced = event.target.closest('[data-create-admin-vm]');
          if (!advanced) return;
          advanced.closest('details').open = false;
          adminVmCreationModal(nodes.filter(node => node.canCreate));
        });
      },
      afterNavigation: failed ? alertBox(e(`部分节点扫描失败：${failed}`), 'warning') : '',
      placeholder: '搜索 VMID、名称、节点、IP 或客户',
      filters: [
        filters('claimStatus', '全部认领状态', [['claimed', '已认领'], ['unclaimed', '未认领']]),
        filters('status', '运行状态', [['running', '运行中'], ['stopped', '已停止']]),
        ...(nodeFilters.length ? [filters('nodeName', '所属节点', nodeFilters)] : []),
      ],
      columns: ['节点', 'VMID', '名称', '状态', '规格 (CPU / 内存 / 磁盘)', '运行时长', '网络 / IP', '归属用户 / 实例', '操作'],
      orderBy: { 0: r => r.nodeName, 1: r => Number(r.vmid), 2: r => r.name, 3: r => r.status, 5: r => Number(r.uptime || 0) },
      rows: vms.map((vm, index) => {
        const claimed = Boolean(vm.instanceId || vm.infraId);
        const up = vm.uptime ? `${Math.floor(vm.uptime / 3600)}h ${Math.floor((vm.uptime % 3600) / 60)}m` : '—';
        const addresses = [...new Set([...(vm.ip || '').split(/\s+/), vm.ipv6].filter(Boolean))];
        if (vm.sshEndpoint && vm.sshEndpoint !== vm.ip + ':22') addresses.push(vm.sshEndpoint);
        const networkCell = [addresses.length ? addresses.map(e).join('<br>') : e(vm.bridge || '—'),
          vm.planBandwidthMbps != null ? e(t('套餐带宽（Mbps）')) + ' · ' + e(vm.planBandwidthMbps) : ''].filter(Boolean).join('<br>');
        const ownerCell = vm.instanceId
          ? `${e(vm.userId ? `${vm.ownerName ? vm.ownerName + ' · ' : '用户 '}#${vm.userId}` : '账户未登记')}<small>实例 #${e(vm.instanceId)}</small>`
          : vm.infraId
            ? statusBadge('active', infraRoleLabel(vm.infraRole))
            : '未认领';
        const actions = [
          btn('查看详情', 'text-btn', `data-vm-detail="${e(vm.nodeId)}:${e(vm.vmid)}" data-vm-instance="${e(vm.instanceId || '')}"`),
          vm.canEditClaim ? btn('编辑认领资料', 'text-btn', `data-register-ip="${e(vm.instanceId)}"`) : '',
          vm.infraId ? btn('编辑认领资料', 'text-btn', `data-edit-infra="${e(vm.infraId)}"`) : '',
          vm.status === 'running'
            ? btn('关机', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:stop"`) + btn('重启', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:reboot"`)
            : btn('开机', 'text-btn', `data-vm-power="${e(vm.nodeId)}:${e(vm.vmid)}:start"`),
          vm.resourceLimitsAvailable ? resourceLimitsButton(vm.nodeId, vm.vmid, vm.name, vm.diskIoAvailable ? vm.instanceId : '') : '',
          claimed ? '' : btn('认领', 'text-btn', `data-claim-node="${e(vm.nodeId)}" data-claim-vmid="${e(vm.vmid)}" data-claim-name="${e(vm.name)}"`),
          vm.canSetDeletionLock ? btn(vm.deletionLocked ? '解除销毁保护' : '开启销毁保护', 'text-btn', `data-vm-deletion-lock="${e(vm.deletionLockTargetId ?? vm.instanceId)}" data-locked="${vm.deletionLocked}"`) : '',
          vm.infraId ? btn('解除设施', 'text-btn', `data-unclaim-infra="${e(vm.infraId)}" data-infra-name="${e(vm.infraName || vm.name)}"`) : '',
          vm.canRevokeOwnership ? btn('撤销归属', 'text-btn danger', `data-user-vm-unclaim="${e(`${userVmsPath(vm.userId)}/${vm.instanceId}`)}"`) : '',
          vm.infraId || vm.deletionLocked ? '' : btn('删除', 'text-btn danger', `data-vm-delete="${e(vm.nodeId)}:${e(vm.vmid)}" data-vm-name="${e(vm.name)}" data-vm-inst="${e(vm.instanceId || '')}"`),
        ].filter(Boolean).join('');
        return record({ ...vm, id: `${vm.nodeId}:${vm.vmid}` }, [
          e(vm.nodeName),
          '#' + e(vm.vmid),
          e(vm.name),
          pvePowerBadge(vm.status) + (vm.deletionLocked || vm.infraProtected ? ' ' + statusBadge('', '已开启销毁保护') : ''),
          `${vm.cpus} vCPU / ${pveGiB(vm.maxmem)} GiB / ${pveGiB(vm.maxdisk)} GiB`,
          e(up),
          `<div>${networkCell}</div>`,
          `<div>${ownerCell}</div>`,
          instanceManageMenu(`pve-vm-manage-${index}`, actions),
        ], {
          claimStatus: claimed ? 'claimed' : 'unclaimed',
          status: vm.status === 'running' ? 'running' : 'stopped',
          nodeName: vm.nodeName,
          search: `${vm.vmid} ${vm.name} ${vm.nodeName} ${vm.nodeId} ${vm.ip || ''} ${vm.ownerName || ''} ${vm.userId ? '#' + vm.userId : ''} ${vm.instanceName || ''}`,
        });
      }),
      emptyMarkup: empty('暂无虚拟机', '', '', 'server'),
    });
  }
  if (section === 'nodes') {
    const [data, capacities] = await Promise.all([api('/admin/compute-nodes'), api('/admin/capacity')]);
    const capacityMap = new Map((capacities || []).map(row => [row.nodeId, row]));
    const rows = (data.nodes || []).map((node, index) => {
      const nodeId = e(node.id);
      const cap = capacityMap.get(node.id);
      return record(node, [
        e(node.id), e(node.name), e(node.driverType), e(node.pve?.endpoint || '—'),
        e(node.pve?.nodeName || '—'), e(node.ikuai?.publicHost || '—'),
        cap ? (cap.available.cpu + '/' + cap.capacity.cpu + ' vCPU · ' + Math.floor(cap.available.memoryMB / 1024) + '/' + Math.floor(cap.capacity.memoryMB / 1024) + ' GB') : '未配置',
        `<div class="node-tpl-summary"><small>模板: <code>${e(node.pve?.templateVmid ? '#' + node.pve.templateVmid : '未设')}</code> · 映射 ${Object.keys(node.pve?.imageSources || {}).length} 项</small><small>救援: ${node.pve?.rescueIso ? `<code>${e(String(node.pve.rescueIso).replace(/^[^:]+:iso\//, ''))}</code>` : '未设'} / ${node.pve?.winRescueIso ? `<code>${e(String(node.pve.winRescueIso).replace(/^[^:]+:iso\//, ''))}</code>` : '未设'}</small></div>`,
        `<div class="node-monitor-cell">${statusBadge(node.enabled ? 'active' : 'pending', node.enabled ? '已启用' : '已停用')}${monitorBadge(node)}</div>`,
        instanceManageMenu(`compute-node-manage-${index}`,
          btn('编辑', 'text-btn', `data-edit-node="${nodeId}"`)
          + btn('网卡绑定', 'text-btn', `data-binding-node="${nodeId}"`)
          + btn('节点信息', 'text-btn', `data-control-node="${nodeId}"`)
          + btn('模板与组件', 'text-btn', `data-components-node="${nodeId}"`)
          + btn('节点综合测试', 'text-btn', `data-test-all="${nodeId}"`)
          + (['pbs', 'nfs', 'cifs'].includes(node.backup?.cloudProtocol) ? btn('同步存储', 'text-btn', `data-sync-storage="${nodeId}"`) : '')
          + btn('删除', 'text-btn danger', `data-delete-node="${nodeId}"`)),
      ]);
    });
    return adminTab(section, {
      title: '计算节点',
      action: btn('添加节点', 'primary', 'data-new-node', 'plus'),
      columns: ['节点 ID', '名称', '驱动', 'PVE 地址', 'PVE 节点名', '公网入口', '剩余容量', '模板与救援摘要', '状态', '操作'],
      rows,
      emptyMarkup: empty('暂无计算节点', '', '', 'server'),
      afterMount: bindInstanceManageMenus,
    });
  }
  if (section === 'ipam') return adminIpPoolPage(section);
  if (section === 'ipv6-pool') return adminIpPoolPage(section);
  if (section === 'nat') {
    const data = await api('/admin/nat-rules');
    const natRow = row => record(row, [e(row.nodeId), e(row.wanInterface), e(natEndpoint(row.publicIp, row.publicPort, row.publicPortEnd)), e(natEndpoint(row.privateIp, row.privatePort, row.privatePortEnd)), e(row.protocol.toUpperCase()), row.instanceId ? '实例 #' + row.instanceId : '—', statusBadge(row.status, ({ active: '已生效', disabled: '已停用', failed: '失败 · 待核对' })[row.status] || '待同步'), btn('删除', 'text-btn danger', `data-delete-nat="${e(row.id)}"`)]);
    let rows = (data.rules || []).map(natRow);
    return adminTab(section, {
      title: 'NAT 规则', action: btn('添加规则', 'primary', 'data-new-nat', 'plus'), columns: ['节点', 'WAN', '公网入口', '私网目标', '协议', '实例', '状态', '操作'],
      rows, emptyMarkup: empty('暂无 NAT 规则', '', '', 'network'),
      afterMount(root, replaceRows) {
        const refresh = async () => {
          const latest = await api('/admin/nat-rules');
          if (root.isConnected) replaceRows(rows = (latest.rules || []).map(natRow));
        };
        root.addEventListener('click', event => {
          const add = event.target.closest('[data-new-nat]');
          if (add) void runAction(add, () => natRuleModal(add, created => {
            if (root.isConnected) replaceRows(rows = [...rows, natRow(created)]);
          }, refresh), '加载中…');
          const button = event.target.closest('[data-delete-nat]');
          if (!button) return;
          localAction('删除 NAT 规则', '将同步清理节点上的端口映射。', () => submitBackgroundTask(() => api('/admin/nat-rules/' + button.dataset.deleteNat, 'DELETE'), {
            success: 'NAT 规则已删除', failure: 'NAT 规则删除失败，请检查节点状态', refresh: async () => {
              if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== button.dataset.deleteNat));
            },
          }));
        });
      },
    });
  }
  if (section === 'instances') {
    let rows = (await api('/admin/instances')).map(row => {
      const natMax = row.effectiveLimits?.maxNatRules;
      const natLabel = row.networkMode === 'dedicated' ? '独立 IP' : (natMax === 0 ? 'NAT 不限' : `NAT ${natMax ?? '—'} 条`);
      const bwLabel = `${row.product?.bandwidth ?? '—'} Mbps · ${natLabel}`;
      const actions = row.status === 'deleted'
        ? (row.canRemoveRecord ? btn('删除记录', 'text-btn danger', `data-remove-instance-record="${row.id}"`) : '—')
        : instanceManageMenu(`instance-manage-${row.id}`,
          btn(row.canEditClaim ? '编辑认领资料' : '实例设置', 'text-btn', `data-register-ip="${row.id}"`)
          + (row.resourceLimitsTarget ? resourceLimitsButton(row.resourceLimitsTarget, row.pve.vmid, row.name, row.diskIoAvailable ? row.id : '') : '')
          + (row.canRemoveIpv6 ? btn('删除 IPv6', 'text-btn danger', `data-admin-remove-ipv6="${row.id}"`) : '')
          + (row.canDestroy ? btn('删除', 'text-btn danger', `data-destroy-instance="${row.id}"`) : ''));
      const asset = row.pve ? `${row.pve.node} / ${row.pve.vmid}` : '—';
      const assetCell = row.resourceLimitsTarget
        ? btn(asset, 'text-btn', `data-vm-detail="${e(row.resourceLimitsTarget)}:${e(row.pve.vmid)}" data-vm-instance="${e(row.id)}"`) : e(asset);
      return record(row, [`#${row.id}`, e(row.name), `${e(row.ownerName)} #${row.userId}`, e(Number(row.productId) > 0 ? (row.region || '—') : '—'), e(row.ip || '待登记'), e(bwLabel), expiryDate(row.expiresAt), instanceBillingBadge(row), assetCell, actions]);
    });
    return adminTab(section, {
      title:'实例台账', columns:['ID','名称','客户','区域','地址','套餐带宽 / 配额','到期时间','计费状态','PVE 资产','操作'],
      rows,
      emptyMarkup:empty('暂无实例','','','server'),
      afterMount: (root, replaceRows) => {
        bindInstanceManageMenus(root);
        root.addEventListener('click', event => {
          const destroyInstance = event.target.closest('[data-destroy-instance]');
          if (destroyInstance) {
            const row = rows.find(item => item.id === Number(destroyInstance.dataset.destroyInstance));
            if (!row?.canDestroy) return;
            const target = row.pve?.vmid ? t('关联虚拟机 #{vmid} 将关机并永久删除，磁盘与快照无法恢复。', { vmid: row.pve.vmid }) : '';
            modal('删除实例（高危操作）', zNoticeCard(t('将删除「{name}」并从台账移除。{target}同步释放 NAT 端口映射与 IP 地址，备份按节点策略处理。', { name: row.name || ('#' + row.id), target }), [], 'danger')
              + field('强制删除', '<label><input type="checkbox" name="force" value="1"> 解除销毁锁并放弃待核对配置，虚拟机已确认不存在时清理残留记录</label>')
              + field('请输入 DELETE 以确认销毁', input('confirmText', { required: true, autocomplete: 'off', placeholder: '输入 DELETE 确认' })),
            '确认删除', async values => {
              if (String(values.confirmText || '').trim().toUpperCase() !== 'DELETE') throw new Error('请输入 DELETE 确认删除实例');
              submitBackgroundTask(() => api(`/admin/instances/${row.id}/destroy`, 'POST', { force: values.force === '1' }), {
                pending: '实例删除已提交，正在后台执行',
                success: t('实例 #{id} 及关联资源已删除', { id: row.id }),
                failure: '实例删除失败，请检查节点任务与虚拟机状态',
                refresh: () => rerender({ preserveScroll: true }),
              });
            }, { draft: false });
            dialog.querySelector('[type="submit"]')?.classList.add('danger-solid');
            dialog.querySelector('[name="confirmText"]')?.focus();
            return;
          }
          const removeIpv6 = event.target.closest('[data-admin-remove-ipv6]');
          if (removeIpv6) {
            const row = rows.find(item => item.id === Number(removeIpv6.dataset.adminRemoveIpv6));
            if (!row) return;
            const addresses = [...new Set([...(row.ipv6Addresses || []), row.ipv6].filter(address => address && address.includes(':')))];
            if (!addresses.length) return flash('没有可单独删除的 IPv6 地址', true);
            modal('删除 IPv6 地址', ipv6RemovalNotice() + `<p>${e(t('选择要从 {name} 删除的 IPv6 地址。', { name: row.name }))}</p>${field('选择要删除的 IPv6', select('address', addresses.map(address => [address, address]), addresses[0]))}`, '删除所选地址', async values => {
              submitBackgroundTask(() => api(`/admin/instances/${row.id}/ipv6?address=${encodeURIComponent(values.address)}`, 'DELETE'), {
                pending: 'IPv6 删除任务已提交，正在后台执行',
                success: result => {
                  let message = result.refundCents > 0
                    ? t('IPv6 已移除，已退回 {amount}', { amount: formatMoney(result.refundCents) }) : t('IPv6 已移除');
                  if (result.restartRequired) message += ' ' + t('自动开机未能确认，请检查电源状态。');
                  return message;
                },
                failure: 'IPv6 删除失败，请检查实例状态',
                refresh: () => rerender({ preserveScroll: true }),
              });
            }, { draft: false });
            dialog.querySelector('button[type="submit"]')?.classList.add('danger');
            return;
          }
          const button = event.target.closest('[data-remove-instance-record]');
          if (!button) return;
          const row = rows.find(item => item.id === Number(button.dataset.removeInstanceRecord));
          if (!row) return;
          const message = t('确定从实例列表删除「{name}」（#{id}）吗？', { name: row.name, id: row.id });
          modal('删除实例记录', `<p>${e(message)}</p>`, '确认删除', async () => {
            const { id } = await api(`/admin/instances/${row.id}`, 'DELETE');
            dialog.close();
            rows = rows.filter(item => item.id !== id);
            if (root.isConnected) replaceRows(rows);
            flash('实例记录已删除');
          }, { draft: false });
        });
      },
    });
  }
  if (section === 'backups') {
    const readBackups = () => api('/admin/backups');
    const backups = await readBackups();
    const hasActiveBackup = rows => rows.some(row => ['queued', 'running', 'uploading', 'pausing', 'restoring', 'deleting'].includes(row.status));
    const backupRow = row => {
      const pause = row.status === 'uploading' ? btn('强制暂停', 'text-btn danger', `data-admin-backup-pause="${row.id}"`) : '';
      const retry = ['failed', 'paused'].includes(row.status)
        ? btn(row.status === 'paused' ? '继续上传' : '重试', 'text-btn', `data-admin-backup-retry="${row.id}"`) : '';
      const remove = ['deleted', 'uploading', 'pausing'].includes(row.status) ? '' : btn('删除', 'text-btn danger', `data-admin-backup-delete="${row.id}"`);
      const badge = statusBadge(row.status, row.status === 'pausing' ? '正在暂停上传' : row.status === 'paused' ? '上传已暂停' : undefined);
      return record(row, [`#${row.id}`, e(row.instanceName || `实例 #${row.instanceId}`), e(row.ownerName || `用户 #${row.userId}`), e(row.storageMode), e(row.cloudProtocol), badge, backupProgressHtml(row), e(row.cloudLocation || '—'), e(row.errorMessage || '—'), date(row.createdAt), `<span class="action-row">${pause}${retry}${remove}</span>`]);
    };
    return adminTab(section, {
      title: '云端备份', columns: ['ID', '实例', '客户', '模式', '协议', '状态', '进度', '云端位置', '错误', '创建时间', '操作'],
      patchCells: true,
      rows: backups.map(backupRow),
      emptyMarkup: empty('暂无备份', '', '', 'cloud'),
      afterMount: (root, replaceRows) => {
        if (!hasActiveBackup(backups)) return;
        const refresh = createPollingRefresh(root, async () => {
          const latest = await readBackups();
          if (!root.isConnected) return false;
          replaceRows(latest.map(backupRow));
          return hasActiveBackup(latest);
        }, 2500, true);
        void refresh().catch(() => {});
      },
    });
  }
  if (section === 'help-docs') return adminHelpDocsPage(section);
  if (section === 'assistant') return adminAssistantPage(section);
  if (section === 'billing-settings') return adminBillingSettingsPage(section);
  if (section === 'reconcile') return adminReconcilePage(section);
  if (section === 'auth-settings') return adminAuthSettingsPage(section);
  if (section === 'branding') return adminBrandingPage(section);
  if (section === 'config') return adminConfigPage(section);
  if (section === 'log-cleanup') return adminLogCleanupPage(section);
  if (section === 'jobs') {
    const data = await api('/admin/jobs');
    const jobs = data.jobs || [];
    const hasActiveJob = jobs.some(j => ['pending', 'running'].includes(j.status));
    const jobRow = job => {
      const legacy = job.type === 'provision_upstream_order';
      const refund = job.targetType === 'order_refund';
      const vmCreation = job.type === 'admin_vm_create';
      const transfer = job.type === 'instance_transfer_reprovision';
      const label = legacy ? '历史供应商任务' : refund ? '订单退款' : vmCreation ? '创建虚拟机'
        : transfer ? '实例转移'
        : job.type === 'instance_nat_sync' ? '同步实例 NAT 映射'
        : job.payload?.archiveKind === 'multipart' ? job.payload.alias : job.type;
      let action = '—';
      if (!legacy && !transfer && job.status === 'failed' && (!vmCreation || !job.submissionStarted || job.remoteUpid)) {
        action = btn('重试', 'text-btn', 'data-retry-job="' + job.id + '"');
      }
      if (transfer && job.transfer?.canConfirm && job.status === 'failed') {
        const reviewLabels = { check_destroy: '复核销毁结果', resume_cleanup: '继续清理', check_clone: '复核新机' };
        action = btn(reviewLabels[job.transfer.reviewAction], 'text-btn',
          `data-retry-job="${job.id}" data-transfer-review="${e(job.transfer.reviewAction)}"`);
      }
      if (!legacy && !refund && !transfer && job.status === 'pending' && (!vmCreation || !job.submissionStarted)) {
        action = btn('取消', 'text-btn danger', 'data-cancel-admin-job="' + job.id + '"');
      }
      if (vmCreation && job.status === 'completed' && job.result?.nodeId && job.result?.vmid) {
        action = btn('查看详情', 'text-btn', `data-vm-detail="${e(job.result.nodeId)}:${e(job.result.vmid)}"`);
      }
      if (job.payload?.archiveKind === 'multipart') action = multipartJobActions(job) || '—';
      const waitingForPve = vmCreation && job.status === 'pending' && job.result?.deferred && job.error === job.result.message;
      const templateName = job.payload?.template?.bindingAlias;
      const destination = job.payload?.vmid ? ' / #' + e(job.payload.vmid) : '';
      const progress = job.templatePreparation ? jobProgressHtml(job.templatePreparation)
        : transfer ? e(transferPhaseLabel(job.transfer?.phase)) : waitingForPve ? e(job.result.message)
        : vmCreation ? (job.status === 'running' ? e('创建中') : '—') : jobProgressHtml(job) || '—';
      const vmIds = transfer && job.transfer?.oldVmid ? `<small>${e(job.transfer.nodeId)} / #${e(job.transfer.oldVmid)}${job.transfer.newVmid ? ` → #${e(job.transfer.newVmid)}` : ''}</small>` : '';
      return record(job, ['#' + job.id, e(label) + (vmCreation ? `<small>${e(job.targetId)}${destination} · ${e(job.payload?.name)}${templateName ? ' · ' + e(templateName) : ''}</small>` : vmIds),
        statusBadge(job.status === 'completed' ? 'active' : job.status === 'failed' ? 'pending' : job.status === 'cancelled' ? 'cancelled' : 'warning', job.transfer?.status === 'review' ? '待核对' : jobStateLabel(job)),
        progress, job.attempts || 0, e(waitingForPve ? '—' : jobErrorText(job) || '—'), date(job.createdAt), action]);
    };
    return adminTab(section, {
      title: '异步任务',
      action: btn('生命周期巡检', 'secondary', 'data-job-lifecycle') + btn('流量采集', 'secondary', 'data-job-traffic'),
      columns: ['ID', '类型', '状态', '进度', '次数', '错误', '创建时间', '操作'],
      patchCells: true,
      rows: jobs.map(jobRow),
      emptyMarkup: empty('暂无异步任务', '', '', 'pulse'),
      afterMount: (root, replaceRows) => {
        if (!hasActiveJob || typeof setTimeout !== 'function') return;
        const refresh = createPollingRefresh(root, async () => {
          if (dialog?.open) return true;
          const latest = await api('/admin/jobs');
          if (!root.isConnected) return false;
          const nextJobs = latest.jobs || [];
          replaceRows(nextJobs.map(jobRow));
          return nextJobs.some(job => ['pending', 'running'].includes(job.status));
        }, 2500, true);
        void refresh().catch(() => {});
      },
    });
  }
  if (section === 'email') return adminEmailSettingsPage(section);
  if (section === 'email-logs') return adminEmailLogsPage(section);
  if (section === 'audit') {
    const rows = await api('/admin/audit');
    return adminTab(section, {
      title:'操作审计', columns:['时间','账户','操作','关联记录'],
      rows:rows.map(row=>record(row,[date(row.createdAt),row.source === 'epay' ? `易支付 · #${row.userId}` : `#${row.actorId ?? row.userId}`,e(row.description),e([row.instanceId && `实例 #${row.instanceId}`,row.orderId && `订单 #${row.orderId}`,row.ipChangeId && `IP 更换 #${row.ipChangeId}`,row.noticeId && `通知 #${row.noticeId}`,row.ticketId && `工单 #${row.ticketId}`,row.emailJobId && `邮件 #${row.emailJobId}`,row.transactionId && `钱包流水 #${row.transactionId}`].filter(Boolean).join(' · ') || '—')])),
      emptyMarkup:empty('暂无审计记录')
    });
  }
  if (section === 'operations') {
    const rows = await api('/admin/operations-notices');
    return adminTab(section, {
      title:'运维通知', action:btn('发布通知','primary','data-new-operation','plus'), columns:['标题','范围','发布时间','已确认人数','状态','操作'],
      rows:rows.map(row=>record(row,[btn(row.title,'text-btn',`data-view-operation="${row.id}"`),row.userId ? `用户 #${row.userId}` : '全部用户',date(row.createdAt),row.acknowledgedCount,row.withdrawnAt ? statusBadge('cancelled','已撤回') : statusBadge('active','发布中'),row.withdrawnAt ? '—' : btn('撤回','text-btn danger',`data-withdraw-operation="${row.id}"`)])),
      emptyMarkup:empty('暂无运维通知','','','bell')
    });
  }
  if (section === 'withdrawals') {
    const withdrawals = await api('/admin/withdrawals');
    return adminTab(section, { title:'提现审核',
      columns:['申请时间','ID','客户','收款信息','金额','状态','操作'],
      rows:withdrawals.map(row=>record(row,[date(row.createdAt),`#${row.id}`,`#${row.userId}`,e(row.destination),formatMoney(row.amount),statusBadge(row.status),row.status==='pending'?btn('登记已付款','text-btn',`data-withdrawal-id="${row.id}" data-withdrawal-action="record_paid"`)+btn('拒绝','text-btn danger',`data-withdrawal-id="${row.id}" data-withdrawal-action="reject"`):'—'])),
      emptyMarkup:empty('暂无提现记录')
    });
  }
  if (section === 'ip-changes') {
    const changes = await api('/admin/ip-changes');
    const rows = changes.map(row => {
      const actions = [];
      if (row.canApprove) actions.push(btn('登记更换', 'text-btn', `data-ip-change="${row.id}" data-ip-action="approve"`));
      if (row.status === 'pending') actions.push(btn('拒绝', 'text-btn danger', `data-ip-change="${row.id}" data-ip-action="reject"`));
      return record(row, [date(row.createdAt), e(row.requestNumber), e(`${row.ownerName} #${row.userId}`),
        e(`${row.instanceName} #${row.instanceId}`), e(row.ip || '—'), ipChangeBadge(row), actions.join(' ') || '—']);
    });
    return adminTab(section, { title:'IP 更换申请', columns:['申请时间','申请编号','客户','实例','新地址','状态','处理'],
      filters:[filters('status', '申请状态', Object.entries(ipChangeStates))], rows, emptyMarkup:empty('暂无 IP 更换申请') });
  }
  if (section === 'products') {
    const products = await api('/admin/products');
    const productRow = row => {
      const legacy = legacyUpstreamProduct(row);
      const listingAction = row.active ? btn('下架', 'text-btn', `data-unlist-product="${row.id}"`)
        : legacy ? '' : btn('重新上架', 'text-btn', `data-relist-product="${row.id}"`);
      return record({ ...row, billingMode: row.billingMode || 'fixed' }, [
        `#${row.id}`,
        e(row.name),
        row.kind === 'cloud' ? '云服务器' : '物理服务器',
        e(row.region),
        row.billingMode === 'dynamic' ? '自选规格' : '固定规格',
        formatMoney(row.monthlyPrice) + (row.billingMode === 'dynamic' ? ' 起算' : ''),
        row.stock,
        legacy ? statusBadge('pending', '历史商品') : row.active ? statusBadge('active', '已上架') : statusBadge('pending', '已下架'),
        (legacy ? '' : btn('编辑', 'text-btn', `data-edit-product="${row.id}"`))
          + listingAction + btn(row.active ? '删除' : '强制删除', 'text-btn danger', `data-delete-product="${row.id}"`),
      ]);
    };
    let rows = products.map(productRow);
    return adminTab(section, {
      title: '商品管理',
      toolbarRight: btn('JSON 导入', 'secondary', 'data-import-products-json', 'plus') + btn('导出 JSON', 'secondary', 'data-export-products-json') + btn('新增商品', 'primary', 'data-new-product', 'plus'),
      columns: ['ID', '商品', '类型', '线路', '计价', '月价', '库存', '状态', '操作'],
      filters: [filters('billingMode', '计价方式', [['fixed', '固定规格'], ['dynamic', '自选规格']])],
      rows,
      emptyMarkup: empty('暂无商品'),
      afterMount: (root, replaceRows) => {
        const saveRows = changes => {
          if (!root.isConnected) return;
          const byId = new Map(changes.map(row => [row.id, productRow(row)]));
          rows = rows.map(row => {
            const updated = byId.get(row.id);
            byId.delete(row.id);
            return updated || row;
          });
          rows = [...[...byId.values()].sort((a, b) => b.id - a.id), ...rows];
          replaceRows(rows);
        };
        const deleteProduct = product => {
          const force = !product.active;
          const message = force
            ? '强制删除「{name}」后，商品将从列表移除。已有订单、实例和账务记录会保留。'
            : '确定永久删除商品「{name}」吗？';
          modal(force ? '强制删除商品' : '删除商品',
            `<p>${e(t(message, { name: product.name }))}</p>`,
            force ? '确认强制删除' : '确认删除', async () => {
              let deleted;
              try {
                deleted = await api(`/admin/products/${product.id}${force ? '?force=1' : ''}`, 'DELETE');
              } catch (error) {
                if (!force && error.code === 'PRODUCT_IN_USE' && root.isConnected) {
                  changeProductListing(product, false, error.message);
                  return false;
                }
                throw error;
              }
              dialog.close();
              if (root.isConnected) {
                rows = rows.filter(row => row.id !== deleted.id);
                replaceRows(rows);
              }
              flash(force ? '商品已强制删除' : '商品已删除');
            }, { draft: false });
          if (force) dialog.querySelector('[type=submit]')?.classList.replace('primary', 'danger-solid');
        };
        const changeProductListing = (product, active, reason) => {
          const message = active ? '重新上架「{name}」后，商品将恢复在用户端展示。'
            : '下架「{name}」后将停止接受新订单，已有订单和实例仍可正常管理。';
          modal(active ? '重新上架商品' : reason ? '强制下架商品' : '下架商品',
            (reason ? alertBox(e(t(reason)), 'warning') : '')
              + `<p>${e(t(message, { name: product.name }))}</p>`,
            active ? '确认重新上架' : reason ? '确认强制下架' : '确认下架', async () => {
              const updated = await api(`/admin/products/${product.id}`, 'PATCH', { active });
              dialog.close();
              saveRows([updated]);
              flash(active ? '商品已重新上架' : '商品已下架');
            }, { draft: false });
        };
        root.addEventListener('click', event => {
          const action = event.target.closest('[data-unlist-product], [data-relist-product], [data-delete-product]');
          if (action) {
            event.stopPropagation();
            const { unlistProduct: unlistId, relistProduct: relistId, deleteProduct: deleteId } = action.dataset;
            const product = rows.find(row => row.id === Number(unlistId ?? relistId ?? deleteId));
            if (!product) return;
            if (unlistId || relistId) return changeProductListing(product, Boolean(relistId));
            deleteProduct(product);
            return;
          }
          if (event.target.closest('[data-import-products-json]')) productJsonImportModal(saveRows);
          const button = event.target.closest('[data-new-product], [data-edit-product]');
          if (!button) return;
          event.stopPropagation();
          const existing = rows.find(row => row.id === Number(button.dataset.editProduct));
          void runAction(button, () => productModal(existing, saved => saveRows([saved]), button), '加载中…');
        });
      },
    });
  }
  if (section === 'coupons') {
    const data = await api('/admin/coupons');
    const couponRow = coupon => record(coupon, [
      e(coupon.code), coupon.discountType === 'percent' ? coupon.discountValue + '%' : formatMoney(coupon.discountValue),
      formatMoney(coupon.minAmount || 0), e(coupon.validUntil || '长期'), (coupon.usedCount || 0) + '/' + (coupon.maxUses ?? '不限'),
      statusBadge(coupon.enabled ? 'active' : 'pending', coupon.enabled ? '已启用' : '已停用'),
      btn('编辑', 'text-btn', 'data-edit-coupon="' + coupon.id + '"') + btn('删除', 'text-btn danger', 'data-delete-coupon="' + coupon.id + '"')
    ]);
    let rows = (data.coupons || []).map(couponRow);
    return adminTab(section, { title: '优惠码', action: btn('创建优惠码', 'primary', 'data-new-coupon', 'plus'), columns: ['代码', '折扣', '最低消费', '有效期至', '已用/上限', '状态', '操作'], rows, emptyMarkup: empty('暂无优惠码'),
      afterMount: (root, replaceRows) => {
        const save = coupon => {
          if (!root.isConnected) return;
          const updated = couponRow(coupon);
          rows = rows.some(row => row.id === updated.id)
            ? rows.map(row => row.id === updated.id ? updated : row) : [...rows, updated];
          replaceRows(rows);
        };
        root.addEventListener('click', event => {
          if (event.target.closest('[data-new-coupon]')) couponModal(null, save);
          const edit = event.target.closest('[data-edit-coupon]');
          if (edit) {
            const coupon = rows.find(row => row.id === edit.dataset.editCoupon);
            if (coupon) couponModal(coupon, save);
          }
          const button = event.target.closest('[data-delete-coupon]');
          if (button) localAction('删除优惠码', '已有使用记录的优惠码不能删除。', () => submitBackgroundTask(async () => {
            const { id } = await api(`/admin/coupons/${button.dataset.deleteCoupon}`, 'DELETE');
            if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
          }, { success: '优惠码已删除', failure: '优惠码删除失败，请检查使用记录', refresh: null }));
        });
      },
    });
  }
  if (section === 'orders') {
    const orders = await api('/admin/orders');
    const rows = orders.map(row => {
      const review = row.type === '升降级订单' && row.status === 'provisioning' && row.canReconcileHardware;
      const newOrder = row.type === '新订单' && ['pending', 'provisioning'].includes(row.status);
      const allowDelivery = newOrder && !row.legacyUpstreamOrder && !row.provisionJobActive && !row.legacyDdosRefundRequired && !row.pveProvisionNeedsReview;
      const refund = newOrder && row.canRefundProvision;
      const manualDdosRefund = row.canRefundLegacyDdos && btn('退历史防护费', 'text-btn danger', `data-manual-ddos-refund="${row.id}"`);
      const actions = [
        review && btn('核对节点配置', 'text-btn', `data-reconcile-hardware="${row.id}"`),
        row.canViewAdminCheckout && link(`/admin/vm-purchase/order?id=${row.id}`, '查看开通进度', 'text-btn'),
        !row.createdByAdmin && allowDelivery && row.product.kind === 'cloud' && btn(row.status === 'pending' ? '节点开通' : '继续节点开通', 'text-btn', `data-pve-provision="${row.id}"`),
        !row.createdByAdmin && allowDelivery && row.status === 'pending' && btn('手工交付', 'text-btn', `data-fulfill="${row.id}"`),
        !row.createdByAdmin && allowDelivery && row.status === 'pending' && !row.deploymentFailedAt && btn('登记部署失败', 'text-btn', `data-deployment-failure="${row.id}"`),
        refund && btn('退款', 'text-btn danger', `data-refund="${row.id}"`),
        manualDdosRefund,
      ].filter(Boolean).join(' ') || '—';
      const ddosRefunded = Number(row.legacyDdosRefundedAmount || 0);
      const note = row.legacyDdosRefundRequired
        ? (ddosRefunded > 0 ? `已退防护费 ${formatMoney(ddosRefunded)}` : row.canRefundLegacyDdos ? '' : '历史防护费需人工核对')
        : row.pveProvisionNeedsReview && newOrder ? '节点开通结果不明，请在计算节点核对原虚拟机' : row.provisionError;
      return record(row,[date(row.createdAt),`#${row.id}`,`#${row.userId}`,e(row.product.name),e(row.type),formatMoney(row.total),
        orderBadge(row) + (note ? `<small class="muted" title="${e(note)}">${e(note)}</small>` : ''),
        row.deliveryMode === 'pve' ? 'PVE' : row.deliveryMode === 'upstream' ? '上游' : '—',actions]);
    });
    return adminTab(section, {
      title: '订单交付',
      tableClass: 'admin-records',
      columns: ['时间','ID','客户','商品','类型','金额','状态','交付方式','操作'],
      compactColumns: ['time','id','detail','title','detail','amount','status','detail','actions'],
      rows,
      emptyMarkup: empty('暂无订单'),
    });
  }
  if (section === 'recharges') {
    const rows = await api('/admin/recharges');
    return adminTab(section, {
      title: '充值记录', placeholder: '搜索订单号、流水号或客户', columns: ['创建时间','订单 ID','客户','金额','渠道','状态','商户订单号','网关流水号','钱包流水','到账时间'],
      filters: [filters('status','选择状态',[['awaiting_payment','待支付'],['credited','已到账']])],
      rows: rows.map(row => record(row, [date(row.createdAt),`#${row.id}`,e(`${row.userName} #${row.userId}`),formatMoney(row.amount),e(rechargeChannel(row.channel)),statusBadge(row.status),e(row.outTradeNo),e(row.tradeNo ?? '—'),row.transactionId ? `#${row.transactionId}` : '—',date(row.paidAt)], {
        search: `${row.id} ${row.userId} ${row.userName} ${row.outTradeNo} ${row.tradeNo ?? ''} ${row.transactionId ?? ''}`
      })), emptyMarkup: empty('暂无充值记录')
    });
  }
  if (section === 'users') {
    const users = await api('/admin/users');
    const roleLabel = role => role === 'admin' ? '管理员' : '普通用户';
    return adminTab(section, {
      title: '用户管理',
      selectable: true,
      tableClass: 'admin-records user-list', actionInHead: true,
      compactColumns: ['id','title','detail','status','amount','detail','detail','time','actions'],
      bulkActions: [
        { value: 'credit', label: '批量赠送余额' },
        { value: 'enable', label: '批量启用账户' },
        { value: 'disable', label: '批量禁用账户' },
      ],
      onBulk: async (action, picked) => {
        if (!picked.length) { flash('请先勾选目标用户', true); return; }
        const userIds = picked.map(u => Number(u.id));
        if (action === 'enable' || action === 'disable') {
          const res = await api('/admin/users/batch', 'POST', { userIds, disabled: action === 'disable' });
          flash(`已${action === 'disable' ? '禁用' : '启用'} ${res.count} 位用户`);
          await rerender();
          return;
        }
        if (action === 'credit') {
          modal(`批量赠送余额（已选 ${userIds.length} 人）`, field('赠送金额（元 / 每人）', input('creditYuan', { type: 'number', min: 0.01, step: 0.01, required: true, placeholder: '10.00' })) + field('备注说明', input('note', { value: '管理员批量赠送余额', required: true })), '确认发放', async values => {
            const res = await api('/admin/users/batch', 'POST', { userIds, creditYuan: Number(values.creditYuan), note: values.note });
            dialog.close(); flash(`已为 ${res.count} 位用户赠送余额`); await rerender();
          }, { draft: false });
        }
      },
      action: btn('添加用户', 'primary', 'data-new-user', 'plus'),
      placeholder: '按用户名、姓名或邮箱筛选...',
      filters: [
        filters('accountState', '状态', [['enabled', '已启用'], ['disabled', '已禁用']]),
        filters('role', '角色', [['customer', '普通用户'], ['admin', '管理员']]),
      ],
      columns: ['ID', '用户名 / 姓名', '邮箱', '状态', '可用余额', '角色', '虚拟机', '时间', '操作'],
      orderBy: { 0: r => r.id, 1: r => r.username || r.name, 4: r => r.balance, 6: r => r.vmCount || 0, 7: r => Date.parse(r.createdAt || 0) },
      rows: users.map(row => {
        const accountState = row.disabled ? 'disabled' : 'enabled';
        const actions = [
          btn('资料', 'text-btn', `data-user-detail="${row.id}"`),
          btn('编辑', 'text-btn', `data-edit-user="${row.id}"`),
          btn('调整额度', 'text-btn', `data-adjust-balance="${row.id}"`),
        ].filter(Boolean).join('');
        return record(row, [
          `#${row.id}`,
          `<button type="button" class="btn text-btn" style="padding:0;min-height:auto;font-weight:700" data-user-detail="${row.id}">${e(row.username || row.name)}</button>${row.username && row.name !== row.username ? `<small>${e(row.name)}</small>` : ''}`,
          `<div>${e(row.email || '—')}${row.email ? ' ' + statusBadge(row.emailVerifiedAt ? 'active' : 'pending', row.emailVerifiedAt ? '已验证' : '待验证') : ''}</div>`,
          statusBadge(row.disabled ? 'cancelled' : 'active', row.disabled ? '已禁用' : '已启用'),
          formatMoney(row.balance),
          e(roleLabel(row.role)),
          link(userVmsPath(row.id), `${row.vmCount || 0} 台`, 'text-btn'),
          date(row.createdAt),
          actions,
        ], {
          accountState,
          role: row.role,
          search: `${row.id} ${row.username || ''} ${row.name || ''} ${row.email || ''}`,
        });
      }),
      emptyMarkup: empty('暂无用户', '', '', 'user'),
    });
  }
  if (section === 'realname') {
    const records = await api('/admin/realnames');
    return view('实名认证', `${pageHead('实名认证')}${adminNav('realname')}<div id="admin-list"></div>`, () => attachTable(document.querySelector('#admin-list'), {columns:['用户','姓名','类型','证件号','状态','提交时间','操作'],rows:records.map(row=>record(row,[`#${row.userId} ${e(row.name)}`,e(row.maskedName),e({id_card:'身份证',passport:'护照',business:'企业'}[row.type]||row.type),e(row.maskedIdNumber),statusBadge(row.status==='approved'?'active':row.status==='pending'?'pending':'failed',row.status==='approved'?'已通过':row.status==='pending'?'待审核':'未通过'),date(row.submittedAt),row.status==='pending'?btn('通过','text-btn','data-realname-approve="'+row.userId+'"')+btn('拒绝','text-btn danger','data-realname-reject="'+row.userId+'"'):'—'])),emptyMarkup:empty('暂无实名记录')}));
  }
  if (section === 'tickets') {
    const [tickets, users] = await Promise.all([api('/admin/tickets'), api('/admin/users')]);
    const names = new Map(users.map(user => [user.id, user.name]));
    return adminTab(section, {
      title: '工单处理', tableClass: 'admin-records',
      columns: ['ID','标题','用户','类型','优先级','SLA 截止','指派','更新时间','状态','操作'],
      compactColumns: ['id','title','detail','detail','detail','detail','detail','time','status','actions'],
      rows: tickets.map(row => record(row, [
        `#${row.id}`, e(row.title), `#${row.userId}`, e(row.category), e(ticketPriorityLabel(row.priority)),
        date(row.slaDueAt), e(row.assignedTo ? (names.get(row.assignedTo) || `#${row.assignedTo}`) : '未指派'),
        date(row.updatedAt), statusBadge(row.status), btn('打开工单', 'text-btn', `data-admin-ticket="${row.id}"`),
      ])),
      emptyMarkup: empty('暂无工单'),
    });
  }
  if (section === 'lifecycle') {
    const logs = await api('/admin/lifecycle-logs');
    return view('生命周期日志', `${pageHead('生命周期日志')}${adminNav('lifecycle')}<div id="admin-list"></div>`, () => attachTable(document.querySelector('#admin-list'), {columns:['时间','用户','说明','关联实例'],rows:logs.map(row=>record(row,[date(row.createdAt),`#${row.userId}`,e(row.description),row.instanceId?`#${row.instanceId}`:'—'])),emptyMarkup:empty('暂无生命周期记录')}));
  }
  if (section === 'notices') {
    const noticeRow = row => record(row, [
      `#${row.id}`, link(`/notices/notice?id=${row.id}`, row.title) + (row.pinned ? statusBadge('active', '置顶') : ''),
      row.category === 'service' ? '服务公告' : '安全公告', date(row.createdAt),
      btn('编辑', 'text-btn', `data-edit-notice="${row.id}"`) + btn('删除', 'text-btn danger', `data-delete-notice="${row.id}"`),
    ]);
    let rows = (await api('/notices')).map(noticeRow);
    return adminTab(section, { title: '公告管理', action: btn('发布公告', 'primary', 'data-new-notice', 'plus'), columns: ['ID','标题','分类','发布时间','操作'], rows, emptyMarkup: empty('暂无公告'),
      afterMount: (root, replaceRows) => {
        const save = notice => {
          if (!root.isConnected) return;
          rows = [...rows.filter(row => row.id !== notice.id), noticeRow(notice)]
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.id - a.id);
          replaceRows(rows);
        };
        root.addEventListener('click', event => {
          if (event.target.closest('[data-new-notice]')) noticesAdminModal(null, save);
          const edit = event.target.closest('[data-edit-notice]');
          if (edit) {
            const notice = rows.find(row => row.id === Number(edit.dataset.editNotice));
            if (notice) noticesAdminModal(notice, save);
          }
          const button = event.target.closest('[data-delete-notice]');
          if (button) localAction('删除公告', '公告会从客户入口隐藏。', () => submitBackgroundTask(async () => {
            const { id } = await api(`/admin/notices/${button.dataset.deleteNotice}`, 'DELETE');
            if (root.isConnected) replaceRows(rows = rows.filter(row => row.id !== id));
          }, { success: '公告已删除', failure: '公告删除失败，请检查公告状态', refresh: null }));
        });
      },
    });
  }
  if (!location.pathname.match(/^\/admin\/overview\/*$/)) return platformManagementPage();
  const [products,orders,users,tickets,withdrawals,ipChanges,sysStatus,sysConfig] = await Promise.all([
    api('/admin/products'),
    api('/admin/orders'),
    api('/admin/users'),
    api('/admin/tickets'),
    api('/admin/withdrawals'),
    api('/admin/ip-changes'),
    api('/admin/system-status'),
    api('/admin/config-center'),
  ]);
  const summaryGrid = `<div class="admin-overview-grid">
    ${tile('运行底座', info([['数据库', e(sysStatus.database)], ['监听地址', e(`${sysConfig.runtime?.host || '127.0.0.1'}:${sysConfig.runtime?.port || 4180}`)], ['配置加密', sysStatus.vault ? '已启用' : '未启用'], ['密钥来源', e(sysConfig.runtime?.vaultSource || '—')], ['实例 / 逾期', `${sysStatus.instances} / ${sysStatus.expiredInstances}`]]))}
    ${tile('节点与网络', info([['计算节点', `${sysStatus.enabledNodes} / ${sysStatus.nodes} 启用`], ['IP 地址', `${sysStatus.availableIps} / ${sysStatus.ipAddresses} 可用`], ['NAT 规则', sysStatus.natRules], ['优惠码 / 异步任务', `${sysStatus.coupons} / ${sysStatus.asyncJobs}`]]))}
  </div>`;
  const overviewTitle = '数据看板';
  const liveNodes = `<section class="node-overview" id="node-overview" aria-labelledby="node-overview-title">
    <div class="node-overview-head"><h2 id="node-overview-title">服务器实时情况</h2>${btn('刷新', 'secondary', 'data-refresh-nodes', 'refresh')}</div>
    <div data-node-overview-error role="status"></div>
    <div class="admin-overview-grid" data-node-overview-grid><div class="node-overview-loading" role="status" aria-label="${e(t('读取节点状态'))}"><span class="btn-spinner" aria-hidden="true"></span></div></div>
  </section>`;
  return view(overviewTitle, `${pageHead(overviewTitle)}<div class="metric-grid dashboard-metrics">${[['商品',products.length,'/admin/products'],['待交付订单',orders.filter(x=>x.status==='pending').length,'/admin/orders'],['客户',users.filter(x=>x.role==='customer').length,'/admin/users'],['待处理工单',tickets.filter(x=>x.status==='open').length,'/admin/tickets'],['待审提现',withdrawals.filter(x=>x.status==='pending').length,'/admin/withdrawals'],['待处理 IP 更换',ipChanges.filter(x=>x.status==='pending').length,'/admin/ip-changes']].map(([label,value,href])=>`<a class="metric" href="${href}"><span>${label}</span><strong>${value}</strong>${icon('next')}</a>`).join('')}</div>${liveNodes}${summaryGrid}`, () => mountNodeOverview(document.querySelector('#node-overview')));
}

const platformShortcuts = [
  ['业务运营', [
    ['orders', 'order'], ['users', 'user'], ['tickets', 'tickets'], ['products', 'cart'],
    ['recharges', 'wallet'], ['withdrawals', 'transfer'], ['reconcile', 'file'], ['coupons', 'tag'],
  ]],
  ['资源管理', [
    ['instances', 'server'], ['vms', 'desktop'], ['nodes', 'database'], ['backups', 'cloud'],
    ['ipam', 'network'], ['ipv6-pool', 'grid'], ['nat', 'transfer'], ['ip-changes', 'refresh'],
    ['websites', 'globe'],
  ]],
  ['平台设置', [
    ['branding', 'desktop'], ['notices', 'notice'], ['help-docs', 'book'], ['operations', 'bell'],
    ['config:runtime', 'cog', '系统设置'], ['auth-settings', 'shield'], ['email', 'mail'], ['audit', 'file'],
  ]],
];

function platformDirectory() {
  return platformShortcuts.map(([title, items]) => `<section class="platform-group">
    <h2>${title}</h2><div class="platform-links">${items.map(([key, glyph, label]) => {
      const [, name, href] = resolveAdminEntry(key);
      return `<a href="${e(href)}">${icon(glyph)}<span>${e(label || name)}</span></a>`;
    }).join('')}</div>
  </section>`).join('');
}

function pendingWork(counts) {
  const tasks = [
    ['orders', '待交付订单', 'order', counts?.orders],
    ['tickets', '待处理工单', 'tickets', counts?.tickets],
    ['withdrawals', '待审提现', 'wallet', counts?.withdrawals],
    ['realname', '待审实名', 'shield', counts?.realnames],
    ['ip-changes', '待处理 IP 更换', 'transfer', counts?.ipChanges],
  ];
  return `<section class="platform-tasks" aria-label="待办事项">${tasks.map(([key, label, glyph, count]) =>
    `<a href="${e(resolveAdminEntry(key)[2])}" class="platform-task${count > 0 ? ' has-work' : ''}">
      <span class="task-icon">${icon(glyph)}</span><span class="task-label">${label}</span>
      <strong>${count ?? '—'}</strong>${icon('next')}
    </a>`).join('')}</section>`;
}

function platformResources(status, products, customers) {
  const metric = (key, label, count) => `<a href="${e(resolveAdminEntry(key)[2])}"><span>${label}</span><strong>${count ?? '—'}</strong></a>`;
  const capacity = (key, label, current, total) => `<a class="platform-capacity" href="${e(resolveAdminEntry(key)[2])}">
    <span>${label}</span><strong>${current ?? '—'} / ${total ?? '—'}</strong>
    <meter min="0" max="${total || 1}" value="${current || 0}" aria-label="${label}"></meter>
  </a>`;
  return `<section class="platform-panel platform-resources">
    <header><h2>资源概况</h2>${link('/admin/overview', '数据看板', 'platform-more', 'pulse')}</header>
    <div class="platform-totals">
      ${metric('products', '商品', products)}${metric('users', '客户', customers)}
      ${metric('instances', '实例', status.instances)}${metric('instances', '逾期', status.expiredInstances)}
    </div>
    ${capacity('nodes', '已启用节点', status.enabledNodes, status.nodes)}
    ${capacity('ipam', '可用 IP 地址', status.availableIps, status.ipAddresses)}
    <div class="platform-counts">
      ${metric('nat', 'NAT 规则', status.natRules)}${metric('coupons', '优惠码', status.coupons)}${metric('jobs', '异步任务', status.asyncJobs)}
    </div>
  </section>`;
}

async function platformManagementPage() {
  const [counts, products, users, status, config] = await Promise.all([
    refreshNavCounts(true), api('/admin/products'), api('/admin/users'), api('/admin/system-status'), api('/admin/config-center'),
  ]);
  const runtime = config.runtime || {};
  const environment = `<section class="platform-panel platform-runtime">
    <header><h2>运行环境</h2>${link(resolveAdminEntry('config:runtime')[2], '运行参数', 'platform-more', 'cog')}</header>
    ${info([
      ['数据库', e(status.database || '—')],
      ['监听地址', e(`${runtime.host || '127.0.0.1'}:${runtime.port || 4180}`)],
      ['配置加密', `<span class="vault-state${status.vault ? ' enabled' : ''}">${status.vault ? '已启用' : '未启用'}</span>`],
      ['密钥来源', e(runtime.vaultSource || '—')],
    ])}
  </section>`;
  const title = '平台管理';
  return view(title, `<div class="platform-home">
    ${pageHead(title, btn('刷新', 'secondary', 'data-platform-refresh', 'refresh'))}
    ${pendingWork(counts)}
    <div class="platform-layout">
      <div class="platform-panel platform-directory">${platformDirectory()}</div>
      <div class="platform-status">${platformResources(status, products.length, users.filter(user => user.role === 'customer').length)}${environment}</div>
    </div>
  </div>`, () => {
    document.querySelector('[data-platform-refresh]')?.addEventListener('click', event =>
      runAction(event.currentTarget, () => rerender({ preserveScroll: true })));
  });
}

function nodeMetricNumber(value) {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function nodeCapacityMetric(value) {
  const used = nodeMetricNumber(value?.used), total = nodeMetricNumber(value?.total);
  if (!(total > 0)) return { text: '—', percent: null };
  return {
    text: `${used == null ? '—' : formatBytes(used)} / ${formatBytes(total)}`,
    percent: used == null ? null : used / total * 100,
  };
}

function nodeOverviewCard(node, sample = {}) {
  const title = `<h3 data-i18n-skip>${e(node.name || node.id)}</h3>`;
  if (!node.enabled || sample.enabled === false) {
    return `<div class="tile-head">${title}${statusBadge('stopped', t('已停用'))}</div>`;
  }
  if (!node.metricsSupported || sample.metricsSupported === false) {
    return `<div class="tile-head">${title}${statusBadge('stopped', t('不支持采集'))}</div>`;
  }
  const status = sample.status || {};
  const metricHeading = (label, text) => `<div class="node-res-bar-head"><span>${e(label)}</span><strong>${e(text)}</strong></div>`;
  const metric = (label, text, percent) => {
    const value = percent == null ? null : Math.min(100, Math.max(0, percent));
    return `<div class="node-res-grid">${metricHeading(label, text)}
      <div class="progress-track"${value == null ? ' aria-hidden="true"' : ` role="meter" aria-label="${e(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value.toFixed(1)}"`}><div class="progress-fill" style="width:${value ?? 0}%"></div></div></div>`;
  };
  const capacity = (label, value) => {
    const { text, percent } = nodeCapacityMetric(value);
    return metric(label, text, percent);
  };
  const bandwidth = (label, rate, total, partial) => {
    if (rate == null) return metricHeading(label, '—');
    const text = rate > 0 && rate < 0.005 ? '< 0.01' : rate.toFixed(2);
    if (partial) return metricHeading(t('{label}（部分网口）', { label }), `${text} Mbps`);
    if (!(total > 0)) return metricHeading(label, `${text} Mbps`);
    return metric(label, `${text} / ${total} Mbps`, rate / total * 100);
  };
  const network = sample.network || {};
  const rx = nodeMetricNumber(network.rxMbps), tx = nodeMetricNumber(network.txMbps);
  const networkState = {
    pending: '正在读取带宽', waiting: '等待采样', ok: '等待采样',
    ssh_disabled: 'SSH 未启用', disconnected: '链路断开', no_interfaces: '未检测到物理网口',
    host_mismatch: '节点名称不匹配', unavailable: '带宽采集失败',
  }[network.status];
  const networkMetrics = rx == null && tx == null
    ? metricHeading(t('带宽'), networkState ? t(networkState) : '—')
    : bandwidth(t('入口带宽'), rx, nodeMetricNumber(network.totalInMbps), network.rxPartial)
      + bandwidth(t('出口带宽'), tx, nodeMetricNumber(network.totalMbps), network.txPartial);
  const cpu = nodeMetricNumber(status.cpu);
  const cpuPercent = cpu == null ? null : Math.min(100, cpu * 100);
  const uptime = nodeMetricNumber(status.uptime);
  const uptimeText = uptime == null ? '—' : t('{days} 天 {hours} 小时 {minutes} 分钟', {
    days: Math.floor(uptime / 86400), hours: Math.floor(uptime % 86400 / 3600), minutes: Math.floor(uptime % 3600 / 60),
  });
  const load = Array.isArray(status.loadavg) && status.loadavg.length
    ? status.loadavg.slice(0, 3).map(value => nodeMetricNumber(value)?.toFixed(2) ?? '—').join(' / ') : '—';
  const pools = (sample.storage || []).filter(row => row.total > 0 || (row.active && row.total == null))
    .sort((a, b) => String(a.storage).localeCompare(String(b.storage), 'en'));
  const storageIncomplete = pools.some(pool => pool.total == null || pool.used == null);
  const networkIncomplete = ['partial', 'unavailable', 'host_mismatch'].includes(network.status);
  const badge = sample.error ? statusBadge('pending', t('采集失败'))
    : sample.storageUnavailable || storageIncomplete || networkIncomplete ? statusBadge('pending', t('部分采集失败'))
    : sample.status ? statusBadge('active', t(node.driverType === 'mock' ? '模拟数据' : '在线'))
    : `<span class="btn-spinner" role="status" aria-label="${e(t('读取节点状态'))}"></span>`;
  const storageNote = sample.storageUnavailable
    ? (sample.storageSampledAt ? '存储池采集失败，保留上次数据' : '暂时无法读取存储池')
    : storageIncomplete ? '部分存储池用量不可用' : '';
  return `<div class="tile-head">${title}${badge}</div>
    <div class="node-overview-metrics">
      ${metric(t('CPU 使用率'), cpuPercent == null ? '—' : `${cpuPercent.toFixed(1)}%`, cpuPercent)}
      ${capacity(t('内存'), status.memory)}${capacity(t('根分区'), status.rootfs)}
      ${pools.map(pool => capacity(t('存储池 · {name}', { name: pool.storage }), pool)).join('')}
      ${networkMetrics}
    </div>
    <dl class="node-overview-details"><div><dt>${e(t('系统负载'))}</dt><dd>${e(load)}</dd></div><div><dt>${e(t('运行时间'))}</dt><dd>${e(uptimeText)}</dd></div></dl>
    ${sample.error ? `<p class="node-overview-error" role="status" title="${e(t(sample.error))}">${e(t(sample.sampledAt ? '采集失败，保留上次数据' : '暂时无法读取节点状态'))}</p>` : ''}
    ${storageNote ? `<p class="node-overview-error" role="status">${e(t(storageNote))}${sample.storageUnavailable && sample.storageSampledAt ? ` · <time datetime="${e(sample.storageSampledAt)}">${date(sample.storageSampledAt)}</time>` : ''}</p>` : ''}
    ${sample.sampledAt ? `<div class="node-overview-updated"><span>${e(t('上次采集'))}</span><time datetime="${e(sample.sampledAt)}">${date(sample.sampledAt)}</time></div>` : ''}`;
}

function mountNodeOverview(root) {
  if (!root) return;
  const grid = root.querySelector('[data-node-overview-grid]');
  const errorBox = root.querySelector('[data-node-overview-error]');
  const button = root.querySelector('[data-refresh-nodes]');
  let entries = new Map();
  let listVersion;
  let listError;
  const paint = entry => {
    const sample = listError ? { ...entry.sample, error: listError } : entry.sample;
    entry.card.innerHTML = nodeOverviewCard(entry.node, sample);
  };
  async function collectNetwork(entry) {
    const { node } = entry;
    if (entry.networkRequest || !root.isConnected || entries.get(node.id) !== entry) return;
    const request = api(`/admin/compute-nodes/metrics?nodeId=${encodeURIComponent(node.id)}&view=network`);
    entry.networkRequest = request;
    let network;
    try {
      const result = await request;
      if (result.configVersion === node.configVersion) network = result.network;
    } catch (error) {
      if (error.code !== 'NODE_METRICS_CONFIG_CHANGED' && error.code !== 'NOT_FOUND') network = { status: 'unavailable' };
    }
    if (entry.networkRequest !== request || !root.isConnected || entries.get(node.id) !== entry) return;
    entry.networkRequest = null;
    if (network && entry.sample) entry.sample.network = network;
    if (entry.sample) paint(entry);
  }
  async function collect(entry) {
    const { node, sample: previous } = entry;
    if (!node.enabled || !node.metricsSupported || entry.pending) return;
    entry.pending = true;
    try {
      const sample = await api(`/admin/compute-nodes/metrics?nodeId=${encodeURIComponent(node.id)}`);
      if (sample.configVersion !== node.configVersion) entry.sample = undefined;
      else {
        const network = sample.network?.status === 'pending' && previous?.network
          ? previous.network
          : sample.network;
        entry.sample = sample.storageUnavailable
          ? { ...sample, storage: previous?.storage, storageSampledAt: previous?.storageSampledAt, network }
          : { ...sample, storageSampledAt: sample.sampledAt, network };
        if (sample.network?.status === 'pending') {
          void collectNetwork(entry);
        } else entry.networkRequest = null;
      }
    } catch (error) {
      // A deleted or replaced node has no valid last sample. A PVE HTTP 404 is a probe failure.
      if (error.code === 'NODE_METRICS_CONFIG_CHANGED' || error.code === 'NOT_FOUND') entry.sample = undefined;
      else entry.sample = { ...previous, error: error.message };
    } finally {
      if (!entry.sample) entry.networkRequest = null;
      entry.pending = false;
    }
    if (root.isConnected && entries.get(node.id) === entry) paint(entry);
  }
  const refresh = createPollingRefresh(root, async ({ manual = false } = {}) => {
    if (document.hidden) return false;
    if (manual) button.disabled = true;
    try {
      const { nodes } = await api('/admin/compute-nodes?view=metrics');
      if (!root.isConnected) return false;
      listError = undefined;
      errorBox.innerHTML = '';
      const nextVersion = JSON.stringify(nodes.map(({ id, configVersion }) => [id, configVersion]));
      if (listVersion !== nextVersion) {
        const nextEntries = nodes.map(node => {
          const entry = entries.get(node.id);
          return entry && entry.node.configVersion === node.configVersion ? entry : { node };
        });
        grid.innerHTML = nextEntries.length ? nextEntries.map(({ node, sample }) => `<article class="tile node-overview-card" data-node-live-card>${nodeOverviewCard(node, sample)}</article>`).join('') : empty('暂无计算节点', '', '', 'server');
        grid.querySelectorAll('[data-node-live-card]').forEach((card, index) => { nextEntries[index].card = card; });
        entries = new Map(nextEntries.map(entry => [entry.node.id, entry]));
        listVersion = nextVersion;
      }
      // A slow node keeps its own request in flight while the other cards continue to refresh.
      for (const entry of entries.values()) void collect(entry);
    } catch (error) {
      if (root.isConnected) {
        listError = error.message;
        if (listVersion === undefined) grid.innerHTML = '';
        else for (const entry of entries.values()) paint(entry);
        errorBox.innerHTML = alertBox(e(t(listError)), 'error');
      }
    } finally {
      if (manual && root.isConnected) button.disabled = false;
    }
    return true;
  }, 500);
  button.addEventListener('click', () => {
    if (button.disabled) return;
    button.disabled = true;
    void refresh({ manual: true });
  });
  const onVisibilityChange = () => {
    if (!root.isConnected) {
      document.removeEventListener?.('visibilitychange', onVisibilityChange);
      return;
    }
    if (!document.hidden) void refresh();
  };
  document.addEventListener?.('visibilitychange', onVisibilityChange);
  void refresh();
}
export const emailTypes = { ticket_reply: '工单回复', recharge_credited: '充值到账', instance_opened: '实例开通', deployment_failed: '部署失败', smtp_test: 'SMTP 测试', auto_renewed: '自动续费成功', auto_renew_skipped: '自动续费未执行', login_locked: '登录锁定', node_offline: '节点掉线', node_recovery: '节点恢复', daily_reconcile: '每日对账' };
export async function adminLogCleanupPage(section) {
  const path = '/admin/log-cleanup';
  let preview = await api(path);
  const rows = () => preview.categories.map(({ id, label, count, scopeBlocked }) => `<div class="setting-switch-row log-cleanup-row">
    <strong>${e(label)}</strong><span class="log-cleanup-count${count ? '' : ' muted'}">${scopeBlocked ? '全局记录' : `${count.toLocaleString('zh-CN')} 条可清理`}</span>
    ${btn('清理', 'secondary danger', `data-log-cleanup-category="${e(id)}" aria-label="清理${e(label)}" ${count && !scopeBlocked ? '' : 'disabled'}`, 'clear')}
  </div>`).join('');
  const controls = `<div class="log-cleanup-controls">
    ${field('保留期限', select('keepDays', [[0,'不限清理时间'],[1,'保留最近 1 天'],[7,'保留最近 7 天'],[30,'保留最近 30 天'],[90,'保留最近 90 天'],[365,'保留最近 365 天']], preview.keepDays, '', { id: 'log-cleanup-days' }))}
    ${field('清理范围', select('nodeId', [['','全部节点与全局记录'], ...preview.nodes.map(node => [node.id, node.name && node.name !== node.id ? `${node.name}（${node.id}）` : node.id])], preview.nodeId, '', { id: 'log-cleanup-node' }))}
    <label class="check switch-check"><input type="checkbox" name="includeFailed"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>包含失败记录</span></label>
    <button class="btn secondary" type="submit">${icon('refresh')}刷新预览</button>
  </div>`;
  const body = `<div class="config-page"><section class="form-card config-card log-cleanup-card">
    <form id="log-cleanup-filters">${controls}<p class="form-error" role="alert"></p></form>
    <div class="setting-switch-list" data-log-cleanup-counts>${rows()}</div>
    <p class="muted log-cleanup-note">排队中、执行中和待核对的任务会保留。</p>
    <p class="muted log-cleanup-note" role="status" data-log-cleanup-status></p>
  </section></div>`;
  return view('日志清理', pageHead('日志清理') + adminNav(section) + body, () => {
    const form = document.querySelector('#log-cleanup-filters');
    const list = document.querySelector('[data-log-cleanup-counts]');
    const note = document.querySelector('[data-log-cleanup-status]');
    const refresh = form.querySelector('[type=submit]');
    const errorBox = form.querySelector('.form-error');
    let requestId = 0;
    const load = async () => {
      const current = ++requestId;
      const { keepDays, nodeId, includeFailed } = form.elements;
      const query = new URLSearchParams({ keepDays: keepDays.value, nodeId: nodeId.value, includeFailed: String(includeFailed.checked) });
      errorBox.textContent = '';
      for (const button of list.querySelectorAll('button')) button.disabled = true;
      list.setAttribute('aria-busy', 'true');
      setBtnLoading(refresh, true, '刷新中…');
      try {
        const result = await api(path + '?' + query);
        if (current !== requestId || !form.isConnected) return;
        preview = result;
        list.innerHTML = rows();
      } catch (error) {
        if (current === requestId && form.isConnected) errorBox.textContent = error.message;
      } finally {
        if (current === requestId) {
          list.removeAttribute('aria-busy');
          setBtnLoading(refresh, false);
        }
      }
    };
    form.addEventListener('change', load);
    form.addEventListener('submit', event => { event.preventDefault(); void load(); });
    list.addEventListener('click', event => {
      const button = event.target.closest('[data-log-cleanup-category]');
      if (!button || button.disabled) return;
      const { keepDays, nodeId, includeFailed, before, categories, nodes } = preview;
      const category = categories.find(row => row.id === button.dataset.logCleanupCategory);
      if (!category?.count) return;
      const scope = category.nodeScoped
        ? ` · ${nodes.find(node => node.id === nodeId)?.name || nodeId || '全部节点'}`
        : '';
      const warnings = [
        `将永久删除 ${category.count.toLocaleString('zh-CN')} 条${keepDays ? `超过 ${keepDays} 天的` : ''}记录。`,
        ...(includeFailed && category.id !== 'lifecycle' ? ['清理后，这些失败任务将从原任务列表移除，无法在该列表中重试。'] : []),
        ...(category.id === 'lifecycle' ? ['对应事件也会从操作审计和用户活动中移除。'] : []),
      ];
      modal(`清理${category.label}${scope}`, zNoticeCard('确认清理', warnings, 'danger'), '确认清理', async () => {
        const result = await api(path, 'POST', { category: category.id, keepDays, nodeId, includeFailed, before, revision: category.revision, confirm: true });
        dialog.close();
        const message = `${category.label}已清理 ${result.deleted.toLocaleString('zh-CN')} 条。`;
        note.textContent = message;
        flash(message);
        await load();
        list.querySelector(`[data-log-cleanup-category="${category.id}"]:not(:disabled)`)?.focus();
        if (!list.contains(document.activeElement)) refresh.focus();
      });
      dialog.querySelector('[type=submit]')?.classList.add('danger-solid');
    });
  });
}

export const emailStates = { queued: '排队中', sending: '发送中', sent: 'SMTP 已接收', failed: '发送失败', uncertain: '需确认投递', skipped: '已跳过' };
export const emailErrors = { SMTP_REJECTED: 'SMTP 已拒绝', SMTP_CONNECTION_FAILED: 'SMTP 连接或认证失败', SMTP_DELIVERY_UNKNOWN: '投递结果未知', RECIPIENT_CHANGED: '收件人或通知偏好已变更', ORDER_RESOLVED: '订单已处理或服务已转移', EVENT_MISSING: '关联事件已不存在' };
export function emailRelations(row) { return [row.orderId && `订单 #${row.orderId}`, row.ticketId && `工单 #${row.ticketId}`, row.transactionId && `流水 #${row.transactionId}`].filter(Boolean).join(' · ') || '—'; }
async function adminEmailSettingsPage(section) {
  const [smtp, loginEmail, config] = await Promise.all([
    api('/admin/smtp/status'),
    api('/admin/login-email-verification'),
    api('/admin/config-center').catch(error => {
      if (error.code === 'CONFIG_CENTER_NOT_CONFIGURED') return null;
      throw error;
    }),
  ]);
  const smtpFields = (config?.fields || []).filter(item => item.group === 'smtp');
  const hint = !smtp.configured ? '请先配置并启用 SMTP 发信服务。' : !smtp.testRecipients.length ? '配置运营收件人或先验证当前管理员的邮箱，即可发送测试邮件。' : '';
  const actions = link('/admin/email-logs', '查看投递日志', 'secondary')
    + (smtp.configured && smtp.testRecipients.length ? btn('发送测试邮件', 'secondary', 'data-smtp-test') : '');
  const status = info([
    ['SMTP 状态', statusBadge(smtp.configured ? 'active' : 'pending', smtp.configured ? '已配置' : smtp.enabled ? '配置未完成' : '未启用')],
    ['测试收件人', e(smtp.testRecipients.join('、') || '—')],
  ]);
  const smtpForm = smtpFields.length ? `<form class="form-card config-card" id="smtp-settings-form" method="post">
    <div class="config-card-head">
      <div><h2>SMTP 邮件服务</h2>${hint ? `<p class="muted">${e(hint)}</p>` : ''}</div>
      <button class="btn primary" type="submit">保存设置</button>
    </div>
    ${status}
    <div class="setting-switch-list">${smtpFields.filter(item => item.type === 'boolean').map(renderConfigField).join('')}</div>
    <div class="config-grid">${smtpFields.filter(item => item.type !== 'boolean').map(renderConfigField).join('')}</div>
    <p class="form-error" role="alert"></p>
  </form>` : `<div class="form-card config-card"><div class="config-card-head"><h2>SMTP 邮件服务</h2></div>${status}${alertBox('配置中心未启用，请通过服务端环境变量配置 SMTP。')}</div>`;
  const verification = `<div class="form-card config-card">
    <div class="config-card-head"><h2>登录邮箱验证</h2></div>
    <div class="setting-switch-list">
      <div class="setting-switch-row">
        <div class="setting-switch-meta">
          <strong>登录邮箱验证码</strong>
          <small>开启前，所有账户需绑定有效邮箱，当前管理员需完成邮箱验证。未绑定有效邮箱：${e(loginEmail.missingEmailCount)} 个账户。</small>
        </div>
        ${pillToggle(loginEmail.enabled, loginEmail.enabled ? '已开启' : '已关闭', `data-login-email-toggle="${!loginEmail.enabled}" aria-label="切换登录邮箱验证开关"`)}
      </div>
    </div>
  </div>`;
  return view('邮件服务与验证', pageHead('邮件服务与验证', actions) + adminNav(section) + `<div class="config-page">${smtpForm}${verification}</div>`, () => {
    setupForm('#smtp-settings-form', async (values, form) => {
      await api('/admin/config-center', 'PUT', { values: configFormValues(smtpFields, values, form) });
      flash('SMTP 设置已保存并生效');
      await rerender({ preserveScroll: true });
    });
  });
}
async function adminEmailLogsPage(section) {
  const [smtp, rows] = await Promise.all([api('/admin/smtp/status'), api('/admin/email-logs')]);
  return adminTab(section, { title: '邮件投递日志', action: btn('刷新记录', 'secondary', 'data-email-refresh', 'refresh'), placeholder: '搜索邮件 ID、收件人或业务编号', columns: ['邮件 ID','事件','收件人','关联记录','状态','尝试次数','更新时间','操作'], filters: [filters('status', '选择状态', Object.entries(emailStates))], rows: rows.map(row => record(row, [`#${row.id}`, e(emailTypes[row.type] ?? row.type), e(row.to), e(emailRelations(row)), statusBadge(row.status === 'sent' ? 'active' : row.status === 'skipped' ? 'cancelled' : 'pending', emailStates[row.status] ?? row.status) + (row.errorCode ? `<div class="muted">${e(emailErrors[row.errorCode] ?? row.errorCode)}</div>` : ''), e(row.attempts), date(row.updatedAt), smtp.configured && ['failed','uncertain'].includes(row.status) ? btn('重试', 'text-btn', `data-retry-email="${row.id}" data-email-state="${row.status}"`) : '—'])), emptyMarkup: empty('暂无邮件记录', '', '', 'bell') });
}
export const pvePowerBadge = status => status === 'running' ? statusBadge('active','运行中') : statusBadge('stopped','已停止');
export const pveGiB = bytes => (bytes / 2 ** 30).toFixed(1);
function adminVmCreationModal(nodes) {
  modal('高级创建', `
    <div class="modal-grid">
      ${field('计算节点', select('nodeId', nodes.map(node => [node.nodeId, node.nodeId === node.nodeName ? node.nodeName : `${node.nodeName} · ${node.nodeId}`]), nodes[0].nodeId, '', { id: 'create-vm-node' }))}
      ${field('归属用户', select('userId', [], '', '', { id: 'create-vm-user' }))}
      ${field('关联商品', select('productId', [], '', '', { id: 'create-vm-product' }))}
      ${field('有效期', select('expiryMode', [['fixed','设置到期日'],['permanent','永久有效']], 'permanent'))}
      <div data-create-vm-expiry hidden>${field('到期日', input('expiresAt', { type: 'date' }))}</div>
      ${field('创建方式', select('mode', [['custom', '自定义'], ['template', '从模板创建']], 'custom', '', { id: 'create-vm-mode' }))}
      ${field('虚拟机名称', input('name', { required: true, maxlength: 63, placeholder: 'vm-01', pattern: '[A-Za-z0-9](?:[A-Za-z0-9\\-]*[A-Za-z0-9])?' }))}
      ${field('VMID', input('vmid', { type: 'number', min: 100, max: 999999999, required: true }))}
    </div>
    <fieldset class="config-field" data-create-vm-template hidden disabled>
      <legend>系统模板</legend>
      <div class="modal-grid">
        ${field('模板来源', select('templateSource', [['local', '节点本地模板'], ['cloud', '云端模板']], 'local', '', { id: 'create-vm-template-source' }))}
        ${field('系统系列', select('templateGroup', [], '', '', { id: 'create-vm-template-group' }))}
      </div>
      <div class="modal-grid">${field('源模板', select('templateChoice', [], '', '', { id: 'create-vm-source' }))}</div>
      <div data-create-vm-template-preview></div>
    </fieldset>
    <fieldset class="config-field">
      <legend>虚拟机规格</legend>
      <div class="modal-grid">
        ${field('CPU 核心数', input('cores', { type: 'number', min: 1, max: 128 }))}
        ${field('内存 (MiB)', input('memoryMB', { type: 'number', min: 256, max: 1048576 }))}
        ${field('系统盘 (GiB)', input('diskGB', { type: 'number', min: 1, max: 4096 }))}
        ${field('磁盘存储', select('storage', [], '', '', { id: 'create-vm-storage' }))}
        ${field('附加数据盘 (GiB)', input('dataDiskGB', { type: 'number', min: 1, max: 4096, placeholder: '不添加' }))}
        <div data-create-vm-data-storage hidden>${field('数据盘存储', select('dataDiskStorage', [], '', '', { id: 'create-vm-data-storage' }))}</div>
        <div data-create-vm-iso>${field('安装 ISO', select('iso', [], '', '', { id: 'create-vm-iso' }))}</div>
      </div>
    </fieldset>
    <fieldset class="config-field">
      <legend>网络与 IP</legend>
      <div class="modal-grid">
        ${field('网络模式', select('networkMode', [], '', '', { id: 'create-vm-network-mode' }))}
        <div data-create-vm-bridge>${field('网桥', select('bridge', [], '', '', { id: 'create-vm-bridge' }))}</div>
        <div data-create-vm-ipv4 hidden>${field('IPv4 地址', select('ipv4Id', [], '', '', { id: 'create-vm-ipv4' }))}</div>
        <div data-create-vm-ipv6 hidden>${field('IPv6 地址', select('ipv6Id', [], '', '', { id: 'create-vm-ipv6' }))}</div>
        <div data-create-vm-bandwidth>${explicitLimitField('bandwidth', '带宽上限（Mbps）', null, { inherit: true, inheritLabel: '沿用商品或模板' })}</div>
        ${explicitLimitField('traffic', '流量配额（GiB）', null, { inherit: true, max: 100000000, inheritLabel: '沿用商品设置' })}
        <div data-create-vm-security-group hidden>${field('安全组', select('securityGroupId', [], '', '', { id: 'create-vm-security-group' }))}</div>
      </div>
    </fieldset>
    <fieldset class="config-field">
      <legend>登录与启动</legend>
      <div class="modal-grid">
        <div data-create-vm-password hidden>${field('Cloud-Init 登录密码', input('initialPassword', {
          type: 'password', minlength: 12, maxlength: 64, pattern: '[!-~]{12,64}', autocomplete: 'new-password',
          placeholder: '留空沿用模板', title: '仅支持已配置 Cloud-Init 且未覆盖用户数据的模板',
        }))}</div>
        ${field('创建完成后', select('startAfterCreate', [['stopped', '保持关机'], ['start', '启动虚拟机']], 'stopped'))}
      </div>
    </fieldset>
    <details>
      <summary>${e('CPU 与磁盘 I/O 限制')}</summary>
      <fieldset class="config-field">
        <div class="modal-grid">
          ${field('CPU 权重', input('cpuUnits', { type: 'number', min: 1, max: 10000, placeholder: '沿用 PVE 或模板' }))}
          ${explicitLimitField('cpuLimit', 'CPU 性能上限（核心）', null, { inherit: true, min: 0.01, max: 128, step: 0.01, inheritLabel: '沿用 PVE 或模板' })}
        </div>
        ${diskIoFields(null, null, '沿用商品与节点设置', 'diskIo', true)}
      </fieldset>
    </details>
    <details data-create-vm-hardware>
      <summary>${e('高级硬件')}</summary>
      <fieldset class="config-field">
        <div class="modal-grid">
          ${field('操作系统类型', select('osType', [['other', '其他'], ['l26', 'Linux'], ['win10', 'Windows 10 / Server 2019'], ['win11', 'Windows 11 / Server 2022 及以上']], 'other'))}
          ${field('固件', select('bios', [['seabios', 'SeaBIOS'], ['ovmf', 'OVMF (UEFI)']], 'seabios'))}
          ${field('机器类型', select('machine', [['pc', 'i440fx'], ['q35', 'q35']], 'pc'))}
          ${field('CPU 型号', select('cpuType', [['', 'PVE 默认'], 'host', 'x86-64-v2-AES', 'x86-64-v3', 'kvm64'], ''))}
          ${field('网卡型号', select('netModel', ['virtio', 'e1000', 'e1000e', 'vmxnet3', 'rtl8139'], 'virtio'))}
          ${field('TPM 2.0', select('tpm', [['', '不添加'], ['on', '启用']], ''))}
        </div>
      </fieldset>
    </details>
    <p class="muted" role="status" data-create-vm-status hidden></p>
  `, '提交创建', async values => {
    const { nodeId, mode, vmid, name } = values;
    const useCloud = mode === 'template' && values.templateSource === 'cloud';
    const spec = mode === 'template'
      ? (useCloud ? { cloudTemplateKey: values.templateChoice } : { templateVmid: values.templateChoice })
      : { bridge: values.bridge, iso: values.iso };
    for (const key of ['cores', 'memoryMB', 'diskGB', 'dataDiskGB', 'cpuUnits']) {
      if (values[key]) spec[key] = Number(values[key]);
    }
    for (const key of ['dataDiskStorage', 'initialPassword', 'osType', 'bios', 'machine', 'cpuType', 'netModel']) {
      if (values[key]) spec[key] = values[key];
    }
    if (values.bandwidthMode && values.bandwidthMode !== 'inherit') spec.bandwidthMbps = readExplicitLimit(values, 'bandwidth');
    const traffic = readExplicitLimit(values, 'traffic');
    if (traffic != null && values.trafficMode !== 'inherit') spec.trafficGB = traffic;
    const cpuLimit = readExplicitLimit(values, 'cpuLimit');
    if (cpuLimit != null) spec.cpuLimit = cpuLimit;
    if (values.diskIoMode === 'inherit') spec.useDefaultDiskIo = true;
    else {
      const diskIo = readDiskIoFields(values);
      if (diskIo) spec.diskIoLimits = diskIo;
    }
    if (values.securityGroupId) spec.securityGroupId = Number(values.securityGroupId);
    if (values.tpm === 'on') spec.tpm = true;
    spec.startAfterCreate = values.startAfterCreate === 'start';
    if (values.storage) spec.storage = values.storage;
    if (['nat', 'dedicated'].includes(values.networkMode)) {
      Object.assign(spec, { networkMode: values.networkMode, ipv4Id: values.ipv4Id, ipv6Id: values.ipv6Id });
    }
    await api('/admin/pve/vms', 'POST', { nodeId, mode, vmid, name, userId: Number(values.userId), productId: Number(values.productId), expiresAt: values.expiryMode === 'permanent' ? '' : values.expiresAt, ...spec });
    dialog.close();
    flash('虚拟机创建任务已提交');
    await goTo('/admin/jobs');
  }, { draft: false });

  const form = dialog.querySelector('form');
  const { nodeId, mode, vmid, storage, bridge, iso, templateSource, templateGroup, templateChoice, userId, productId,
    networkMode, ipv4Id, ipv6Id, dataDiskGB, dataDiskStorage, initialPassword, bandwidthMode, bandwidthValue,
    securityGroupId } = form.elements;
  bindExplicitLimitFields(form);
  form.elements.diskIoMode.addEventListener('change', () => syncDiskIoFields(form));
  form.addEventListener('invalid', event => {
    const section = event.target.closest('details');
    if (section) section.open = true;
  }, true);
  const submit = form.querySelector('[type=submit]');
  const statusBox = form.querySelector('[data-create-vm-status]');
  const isoField = form.querySelector('[data-create-vm-iso]');
  const bridgeField = form.querySelector('[data-create-vm-bridge]');
  const ipv4Field = form.querySelector('[data-create-vm-ipv4]');
  const ipv6Field = form.querySelector('[data-create-vm-ipv6]');
  const dataStorageField = form.querySelector('[data-create-vm-data-storage]');
  const passwordField = form.querySelector('[data-create-vm-password]');
  const hardware = form.querySelector('[data-create-vm-hardware]');
  const bandwidthField = form.querySelector('[data-create-vm-bandwidth]');
  const securityGroupField = form.querySelector('[data-create-vm-security-group]');
  userId.required = productId.required = true;
  const expiryFields = form.querySelector('[data-create-vm-expiry]');
  const expiryInput = form.elements.expiresAt;
  const syncExpiry = () => {
    const permanent = form.elements.expiryMode.value === 'permanent';
    expiryFields.hidden = permanent;
    expiryInput.disabled = permanent;
    expiryInput.required = !permanent;
  };
  form.elements.expiryMode.addEventListener('change', syncExpiry);
  syncExpiry();
  const templateFields = form.querySelector('[data-create-vm-template]');
  const preview = form.querySelector('[data-create-vm-template-preview]');
  let revision = 0;
  let options;
  let loadError = '';
  let groupRequest = 0;
  let previousNetwork;
  let networkOverride = '';
  const sizesByMode = { custom: { cores: '2', memoryMB: '2048', diskGB: '32' }, template: {} };
  let previousMode;
  const setOptions = (control, rows, selected = control.value) => {
    control.replaceChildren(...rows.map(([value, label, unavailable]) => {
      const option = new Option(label, value);
      option.disabled = Boolean(unavailable);
      return option;
    }));
    const available = rows.filter(([, , unavailable]) => !unavailable);
    control.value = available.some(([value]) => String(value) === String(selected)) ? selected : available[0]?.[0] || '';
  };
  const sources = () => templateSource.value === 'cloud'
    ? (options?.cloudTemplates || []).map(row => ({ ...row, value: row.key, family: imageGroup(row.alias || row.name) }))
    : (options?.templates || []).map(row => ({ ...row, value: row.vmid, family: imageGroup(templateMappingSuggestion(row)), available: true }));
  const groupRows = () => sources().filter(row => !templateGroup.value || row.family === templateGroup.value);
  const syncNetwork = () => {
    const managed = ['nat', 'dedicated'].includes(networkMode.value);
    const nat = networkMode.value === 'nat';
    const networkChanged = previousNetwork !== networkMode.value;
    previousNetwork = networkMode.value;
    bridgeField.hidden = bridge.disabled = networkMode.value !== 'bridge';
    ipv4Field.hidden = ipv4Id.disabled = !managed;
    ipv6Field.hidden = ipv6Id.disabled = !managed;
    const addressRows = pool => (options?.ipAddresses || []).filter(row => row.poolType === pool)
      .map(row => [row.id, `${row.ip}/${row.prefix}`]);
    if (managed) {
      const ipv4 = addressRows(nat ? 'nat' : 'public');
      const ipv6 = addressRows('ipv6');
      setOptions(ipv4Id, [['auto', t('自动分配 IPv4'), !ipv4.length], ...ipv4, ...(!nat ? [['', t('不分配 IPv4')]] : [])],
        networkChanged ? (ipv4.length ? 'auto' : '') : ipv4Id.value);
      setOptions(ipv6Id, [['', t('不分配 IPv6')], ['auto', t('自动分配 IPv6'), !ipv6.length], ...ipv6],
        networkChanged ? (ipv4.length ? '' : 'auto') : ipv6Id.value);
    }
    ipv4Id.required = managed && nat;
    bandwidthField.hidden = (networkMode.value === 'bridge' && !bridge.value);
    bandwidthMode.disabled = bandwidthField.hidden;
    bandwidthValue.disabled = bandwidthField.hidden || bandwidthMode.value !== 'limited';
    bandwidthValue.required = !bandwidthValue.disabled;
    bandwidthMode.options[0].textContent = t(networkMode.value === 'inherit' ? '沿用模板' : '沿用商品设置');
  };
  const syncMode = () => {
    const useTemplate = mode.value === 'template';
    const useCloud = useTemplate && templateSource.value === 'cloud';
    const modeChanged = mode.value !== previousMode;
    if (modeChanged) {
      for (const key of ['cores', 'memoryMB', 'diskGB']) {
        const control = form.elements[key];
        if (previousMode) sizesByMode[previousMode][key] = control.value;
        control.value = sizesByMode[mode.value][key] ?? '';
        control.required = !useTemplate;
        control.placeholder = useTemplate ? t('沿用模板') : '';
      }
      previousMode = mode.value;
    }
    isoField.hidden = iso.disabled = useTemplate;
    storage.required = !useTemplate;
    const storages = (options?.storages || []).map(id => [id, id]);
    setOptions(dataDiskStorage, [['', t('默认存储')], ...storages], dataDiskStorage.value);
    dataStorageField.hidden = dataDiskStorage.disabled = !dataDiskGB.value;
    hardware.hidden = hardware.querySelector('fieldset').disabled = useTemplate;
    if (useTemplate) storages.unshift(['', t('沿用模板')]);
    setOptions(storage, storages, modeChanged || storage.selectedIndex < 0
      ? (useTemplate ? '' : options?.defaultStorage) : storage.value);
    const pools = new Set(options?.ipAddresses?.map(row => row.poolType));
    const managedModes = options?.ipAddresses ? [
      ['nat', t('NAT 内网映射（爱快）'), !pools.has('nat')],
      ['dedicated', t('独立公网 IPv4 / IPv6'), !pools.has('public') && !pools.has('ipv6')],
    ] : [];
    const fallback = useTemplate ? ['inherit', t('沿用模板网络')] : ['bridge', t('仅连接网桥')];
    const availableModes = managedModes.filter(([, , unavailable]) => !unavailable);
    const productNetwork = options?.products?.find(row => String(row.id) === productId.value)?.networkMode;
    const preferred = productNetwork ? availableModes.find(([value]) => value === productNetwork)?.[0] : availableModes[0]?.[0];
    if (!availableModes.some(([value]) => value === networkOverride) && networkOverride !== fallback[0]) networkOverride = '';
    const productPoolEmpty = !networkOverride && managedModes.some(([value, , unavailable]) => value === productNetwork && unavailable);
    setOptions(networkMode, [...managedModes, fallback], networkOverride || preferred || fallback[0]);
    if (productPoolEmpty) {
      const placeholder = new Option(t('请选择网络模式'), '');
      placeholder.disabled = true;
      networkMode.prepend(placeholder);
      networkMode.value = '';
    }
    syncNetwork();
    templateFields.disabled = templateFields.hidden = !useTemplate;
    if (useCloud && vmid.dataset.suggested === vmid.value) vmid.value = '';
    else if (!useCloud && !vmid.value && options) vmid.value = options.vmid;
    vmid.required = !useCloud;
    vmid.placeholder = useCloud ? t('自动分配 VMID') : '';
    const selected = groupRows().find(row => row.value === templateChoice.value && row.available);
    passwordField.hidden = initialPassword.disabled = !useTemplate || !selected || !options?.canSetTemplatePassword;
    preview.innerHTML = useTemplate && selected ? templateOsLabel(selected.name, [selected.alias].filter(Boolean)) : '';
    const hasAssignment = Boolean(options && userId.value && productId.value);
    const needsIp = (networkMode.value === 'nat' && !ipv4Id.value)
      || (networkMode.value === 'dedicated' && !ipv4Id.value && !ipv6Id.value);
    const available = Boolean(options && hasAssignment && (useTemplate ? selected : options.storages.length));
    if (!submit.classList.contains('is-loading')) submit.disabled = !available || needsIp || productPoolEmpty;
    const message = loadError || (!options ? '正在读取节点配置…'
      : !hasAssignment ? '此节点没有可用的归属用户或商品'
      : !available ? (useCloud ? '此节点没有可用的云端模板，请检查节点 SSH 配置'
        : useTemplate ? '此节点没有可用的 PVE 模板' : '此节点没有可用的磁盘存储')
      : needsIp ? '请选择该网络模式下的 IP 地址'
      : productPoolEmpty ? '商品对应的地址池暂无可用 IP，请选择其他网络模式'
      : useCloud && !selected.cached ? '提交后自动下载、校验和导入模板，再创建虚拟机'
      : !useTemplate && options.isoListIncomplete ? '部分 ISO 存储读取失败' : '');
    statusBox.textContent = message ? t(message) : '';
    statusBox.hidden = !message;
    securityGroupField.hidden = securityGroupId.disabled = !hasAssignment;
  };
  const loadGroups = async () => {
    const request = ++groupRequest;
    setOptions(securityGroupId, [], '');
    if (!userId.value) return;
    try {
      const result = await api('/admin/pve/checkout-options?userId=' + encodeURIComponent(userId.value));
      if (request !== groupRequest || !form.isConnected || !dialog.open) return;
      setOptions(securityGroupId, [['', ''], ...(result.groups || []).map(row =>
        [row.id, `${row.name} · ${row.ruleCount} 条规则`])]);
    } catch {
      if (request !== groupRequest || !form.isConnected || !dialog.open) return;
      setOptions(securityGroupId, [['', t('无法读取安全组')]], '');
    }
  };
  const syncChoices = () => {
    const cloud = templateSource.value === 'cloud';
    setOptions(templateChoice, groupRows().map(row => [row.value, cloud
      ? [row.name, row.tag, t(row.cached ? '已缓存' : row.available ? '按需下载' : '节点 SSH 未配置')].filter(Boolean).join(' · ')
      : `#${row.vmid} · ${row.name}`, !row.available]));
    syncMode();
  };
  const syncSource = () => {
    const families = [...new Set(sources().map(row => row.family).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    setOptions(templateGroup, [['', t('全部系统')], ...families.map(family => [family, family])], '');
    syncChoices();
  };
  const loadOptions = async () => {
    const request = ++revision;
    options = undefined;
    ++groupRequest;
    setOptions(securityGroupId, [], '');
    previousNetwork = undefined;
    networkOverride = '';
    loadError = '';
    vmid.value = '';
    delete vmid.dataset.suggested;
    for (const control of [storage, bridge, iso, templateGroup, templateChoice, ipv4Id, ipv6Id, dataDiskStorage]) control.replaceChildren();
    syncMode();
    try {
      const result = await api('/admin/pve/create-options?nodeId=' + encodeURIComponent(nodeId.value));
      if (request !== revision || !form.isConnected || !dialog.open) return;
      options = result;
      vmid.value = options.vmid;
      vmid.dataset.suggested = options.vmid;
      setOptions(userId, (options.users || []).map(row => [row.id, `${row.name}${row.email ? ` · ${row.email}` : ''}`]));
      setOptions(productId, (options.products || []).map(row => [row.id, row.name]));
      setOptions(bridge, [['', t('不添加网卡')], ...options.bridges.map(id => [id, id])], options.defaultBridge);
      setOptions(iso, [['', t('不挂载 ISO')], ...options.isos.map(id => [id, id])]);
      const cloud = options.cloudTemplates?.some(row => row.available);
      if (!options.templates.length && cloud) templateSource.value = 'cloud';
      else if (!cloud && options.templates.length) templateSource.value = 'local';
      void loadGroups();
    } catch (cause) {
      if (request !== revision || !form.isConnected || !dialog.open) return;
      loadError = cause.message || '无法读取节点配置';
    }
    syncSource();
  };
  mode.addEventListener('change', syncMode);
  networkMode.addEventListener('change', () => { networkOverride = networkMode.value; syncMode(); });
  for (const control of [bridge, ipv4Id, ipv6Id, bandwidthMode]) control.addEventListener('change', syncMode);
  dataDiskGB.addEventListener('input', syncMode);
  userId.addEventListener('change', syncMode);
  productId.addEventListener('change', () => { networkOverride = ''; syncMode(); });
  userId.addEventListener('change', loadGroups);
  vmid.addEventListener('input', () => { delete vmid.dataset.suggested; });
  templateSource.addEventListener('change', syncSource);
  templateGroup.addEventListener('change', syncChoices);
  templateChoice.addEventListener('change', syncMode);
  nodeId.addEventListener('change', loadOptions);
  void loadOptions();
}

export async function pveClaimModal(nodeId, vmid, name) {
  const [users, products, nodesData, ikuaiOpts] = await Promise.all([
    api('/admin/users'),
    api('/admin/products'),
    api('/admin/compute-nodes').catch(() => ({ nodes: [] })),
    api(`/admin/pve/claim-options?nodeId=${encodeURIComponent(nodeId || '')}&vmid=${encodeURIComponent(vmid || '')}`).catch(() => ({ addresses: [], dnatRules: [], detectedSpecs: null })),
  ]);
  const eligibleUsers = users.filter(user => !user.disabled && ['customer', 'admin'].includes(user.role));
  const cloudProducts = products.filter(product => product.kind === 'cloud');
  const allNodes = nodesData.nodes || [];
  const d = ikuaiOpts.detectedSpecs || {};
  const roleTag = role => role === 'admin' ? '管理员' : '客户';
  const ipChoices = [['', '手动输入或留空'], ...(ikuaiOpts.addresses || []).map(a => [a.ip, `${a.ip}（${a.label}${a.mac ? ' · ' + a.mac : ''}）`])];
  const dnatRules = (ikuaiOpts.dnatRules || []).filter(rule => Number.isSafeInteger(rule.id) && rule.id > 0 && rule.lanAddr);
  const ruleChoices = dnatRules.map(rule => `<label><input type="checkbox" name="ikuaiRuleIds" value="${e(rule.id)}" data-lan-addr="${e(rule.lanAddr)}">
    <span>${e(`#${rule.id} ${rule.interfaceName}:${rule.wanPort} → ${rule.lanAddr}:${rule.lanPort} (${String(rule.protocol).toUpperCase()})`)}${rule.enabled === 'no' ? ` · ${e('已停用')}` : ''}</span></label>`).join('');
  const publicNic = d.nics?.find(nic => nic.ip && nic.ip === d.publicIpv4);
  const claimNetworkDefaults = {
    nat: { ip: d.ip || '', gateway: d.gateway || '' },
    dedicated: { ip: d.publicIpv4 || '', gateway: publicNic?.gateway || '' },
  };
  const defaultNetworkMode = d.networkMode === 'dedicated' ? 'dedicated' : 'nat';
  const defaultNetwork = claimNetworkDefaults[defaultNetworkMode];
  const detectedSummary = [
    ['识别规格', d.cpus ? `${d.cpus} vCPU · ${d.memoryGB} GB · ${d.diskGB} GB${d.dataDiskGB ? ` (+${d.dataDiskGB} GB)` : ''}` : '未识别'],
    ['网桥', [d.bridge && `net0: ${d.bridge}`, d.bridge1 && `net1: ${d.bridge1}`].filter(Boolean).join(' · ') || '未识别'],
    ['网卡限速', d.bandwidthMbps ? `${d.bandwidthMbps} Mbps` : d.bridge ? '未限速' : '未识别'],
    ['爱快状态', ikuaiOpts.ikuaiMode && ikuaiOpts.ikuaiMode !== 'none'
      ? t('{mode} · 在线 {online} / DNAT {rules}', { mode: ikuaiOpts.ikuaiMode, online: ipChoices.length - 1, rules: dnatRules.length }) : '未绑定节点'],
  ];
  const guessInfraRole = /ikuai|爱快/i.test(d.name || name || '') ? 'ikuai' : /ros|router|openwrt|vyos|opnsense|pfsense/i.test(d.name || name || '') ? 'router' : 'gateway';
  const choice = (label, key, options, value, placeholder = '') => field(label, select(key, options, value, placeholder, { id: `claim-${key}` }));
  const grid = content => `<div class="claim-grid">${content}</div>`;
  const section = (title, content) => `<fieldset class="claim-section"><legend>${e(title)}</legend>${content}</fieldset>`;
  const disclosure = (title, content, attrs = '') => `<details class="claim-disclosure" ${attrs}><summary>${e(title)}</summary>${content}</details>`;
  const toggle = (key, label, checked = false) => `<label class="check switch-check"><input type="checkbox" name="${key}"${checked ? ' checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(label)}</span></label>`;
  const infraRoleChoices = [['ikuai', '爱快软路由'], ['router', '路由器 / 旁路由'], ['gateway', '网关 / 防火墙'], ['dns', 'DNS / 内网服务'], ['storage', '存储 / 备份节点'], ['monitor', '监控 / 探针节点'], ['control', '控制台 / 管控节点'], ['other', '其他基础设施']];

  const instancePane = section('归属与有效期', grid(`
        ${choice('归属账户（含管理员）', 'userId', eligibleUsers.map(user => [String(user.id), `${user.name} #${user.id} [${roleTag(user.role)}]`]), String(eligibleUsers[0]?.id || ''), eligibleUsers.length ? '' : '没有可用的归属账户')}
        ${choice('关联商品', 'productId', [['0', '不关联商品'], ...cloudProducts.map(product => [String(product.id), product.name])], '0')}
        ${choice('有效期', 'expiryMode', [['fixed', '固定期限'], ['unlimited', '无限期']], 'unlimited')}
        <fieldset class="claim-fields" data-claim-term hidden disabled>${choice('服务周期', 'months', periods, '1')}</fieldset>
        <fieldset class="claim-fields" data-claim-billing hidden disabled>${field('续费月价（元）', input('monthlyPrice', { type: 'number', min: 0, step: 0.01, value: '0.00' }))}</fieldset>`))
      + section('网络地址', grid(`
        ${choice('网络模式', 'networkMode', [['nat', 'NAT 内网映射（爱快）'], ['dedicated', '独立公网直连']], defaultNetworkMode)}
        ${field('实例 IP', input('ip', { value: defaultNetwork.ip, placeholder: '192.168.x.x 或公网 IP' }))}
        ${field('网关（选填）', input('gateway', { value: defaultNetwork.gateway, placeholder: '例如 192.168.9.1' }))}
        ${field('IPv6 地址（选填）', input('ipv6', { value: d.ipv6 || '', placeholder: '例如 240e::10' }))}
        <fieldset class="claim-fields claim-wide" data-claim-ikuai-ip-wrap hidden disabled>${choice('从爱快选择在线 IP', 'ikuaiIpPick', ipChoices, '')}</fieldset>`))
      + disclosure('爱快 NAT 联动', grid(`
        ${choice('联动方式', 'ikuaiAction', [['none', '暂不操作爱快'], ...(dnatRules.length ? [['bind_existing', '绑定爱快已有 DNAT 规则']] : []), ['create_nat', '在爱快新建端口映射']], 'none')}
        <fieldset class="claim-fields claim-wide" data-claim-bind-wrap hidden disabled>
          <legend>${e('爱快已有 DNAT 规则（可多选）')}</legend>
          <div class="claim-dnat-rules">${ruleChoices}</div>
          <p class="muted" data-claim-no-dnat role="status" hidden>${e('没有匹配实例 IPv4 的 DNAT 规则')}</p>
        </fieldset>
        <fieldset class="claim-fields claim-wide" data-claim-create-wrap hidden disabled>${grid(`
          ${field('公网端口（留空自动分配）', input('publicPort', { type: 'number', min: 1, max: 65535, placeholder: '自动' }))}
          ${field('内网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22 }))}
          ${field('协议', select('protocol', [['tcp', 'TCP'], ['udp', 'UDP'], ['tcp+udp', 'TCP+UDP']], 'tcp'))}`)}</fieldset>`), 'data-claim-nat-link hidden')
      + disclosure('规格与配额', grid(`
        ${field('CPU（核）', input('cpu', { type: 'number', min: 1, max: 1024, value: d.cpus || 1 }))}
        ${field('内存（GB）', input('memory', { type: 'number', min: 1, max: 1048576, value: d.memoryGB || 1 }))}
        ${field('系统盘（GB）', input('disk', { type: 'number', min: 1, max: 1048576, value: d.diskGB || 10 }))}
        ${field('带宽上限（Mbps，选填）', input('bandwidth', { type: 'number', min: 1, max: 1000000, value: d.bandwidthMbps || '', placeholder: '留空沿用识别值或所选商品的带宽' }))}
        ${explicitLimitField('traffic', '流量配额（GB）', 0, { max: 100000000 })}
        ${field('数据盘与系统盘扩容单价（元 / 100 GB）', input('dataDiskUnitPrice', { type: 'number', min: 0, max: 1000000, step: 0.01, placeholder: '沿用商品价格' }))}
        <fieldset class="claim-fields" data-claim-nat-limit>${explicitLimitField('maxNatRules', '端口映射上限', null, { inherit: true, max: 1000, inheritLabel: '跟随商品或节点' })}</fieldset>
        ${explicitLimitField('maxWebsites', '网站数量上限', null, { inherit: true, max: 1000, inheritLabel: '跟随商品或节点' })}
        ${explicitLimitField('maxSnapshots', '快照上限', null, { inherit: true, max: 1000 })}
        ${explicitLimitField('maxBackups', '备份上限', null, { inherit: true, max: 1000 })}
        <div class="claim-wide">${toggle('applyPveBandwidth', '同步带宽上限到 PVE 网卡')}</div>`), d.cpus ? '' : 'open')
      + disclosure('系统与登录凭据', grid(`
        ${field('操作系统名称（选填）', input('image', { placeholder: '例如 Debian-13 / Ubuntu-22.04' }))}
        ${field('当前虚拟机密码（选填）', input('currentPassword', { type: 'password', maxlength: 1024, autocomplete: 'new-password', title: '填写后将加密保存，供用户查看登录凭据' }))}`))
      + `<div class="claim-protection">${toggle('deletionLocked', '开启销毁保护')}</div>`;

  const infraPane = section('基础设施资料', grid(`
      ${choice('基础设施角色', 'infraRole', infraRoleChoices, guessInfraRole)}
      ${field('基础设施名称', input('infraName', { value: d.name || name || `infra-${vmid}`, maxlength: 120, placeholder: '例如 主路由爱快' }))}
      <div class="claim-wide">${choice('关联服务节点', 'boundNodeId', [['', '不绑定特定节点'], ...allNodes.map(n => [n.id, `${n.name} (${n.id})`])], nodeId !== 'direct' ? nodeId : (allNodes[0]?.id || ''))}</div>`))
    + section('管理入口', grid(`
      <label class="field claim-wide"><span>管理内网 / 入口 IP ${zTipIcon('支持 IPv4 和 IPv6，用空格、逗号或换行分隔，最多 20 个。同步到爱快时使用第一个地址。')}</span><textarea name="infraIp" rows="2" maxlength="500" placeholder="192.168.9.1&#10;2001:db8::1">${e([d.ip, d.ipv6].filter(Boolean).join('\n'))}</textarea></label>
      ${field('管理后台地址（选填）', input('managementUrl', { maxlength: 300, placeholder: '例如 https://192.168.9.1' }))}
      ${field('备注说明（选填）', input('infraNotes', { maxlength: 500 }))}
      <fieldset class="claim-fields claim-wide" data-claim-sync hidden disabled>${toggle('syncToNode', '同步爱快接入地址到所选节点', guessInfraRole === 'ikuai')}</fieldset>`))
    + `<div class="claim-protection">${toggle('infraProtected', '开启销毁保护', true)}</div>`;

  const defaultClaimType = !ikuaiOpts.reclaiming && guessInfraRole === 'ikuai' ? 'infra' : 'instance';
  const claimTypes = ikuaiOpts.reclaiming ? [['instance', '业务实例']] : [['instance', '业务实例'], ['infra', '基础设施']];
  modal('认领 PVE 虚拟机', `<div class="claim-editor">
    <div class="claim-overview">
      <div class="claim-identity"><strong>${e(d.name || name || '—')}</strong><span>${e(nodeId || '—')} · #${e(vmid)}</span></div>
      <dl class="claim-facts">${detectedSummary.map(([label, value]) => `<div><dt>${e(label)}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>
    </div>
    ${ikuaiOpts.reclaiming ? alertBox('重新认领会保留原 IP、NAT 映射、快照与备份，不承接原账户的订单或退款。') : ''}
    <fieldset class="claim-type claim-fields"><legend>认领类型</legend><div class="claim-type-options">${claimTypes.map(([type, label]) =>
      `<label><input type="radio" name="claimType" value="${type}"${type === defaultClaimType ? ' checked' : ''}><span>${e(label)}</span></label>`).join('')}</div></fieldset>
    <fieldset class="claim-pane claim-fields" aria-label="业务实例" data-claim-pane="instance"${defaultClaimType === 'instance' ? '' : ' hidden disabled'}>${instancePane}</fieldset>
    <fieldset class="claim-pane claim-fields" aria-label="基础设施" data-claim-pane="infra"${defaultClaimType === 'infra' ? '' : ' hidden disabled'}>${infraPane}</fieldset>
  </div>`,
  '确认认领', async values => {
    if (values.claimType === 'infra') {
      const result = await api('/admin/pve/claim', 'POST', {
        claimType: 'infra',
        nodeId,
        vmid,
        role: values.infraRole,
        name: values.infraName || d.name || name,
        boundNodeId: values.boundNodeId || '',
        managementIp: values.infraIp || '',
        managementUrl: values.managementUrl || '',
        notes: values.infraNotes || '',
        protected: values.infraProtected === 'on',
        syncToNode: values.syncToNode === 'on',
      });
      dialog.close();
      flash(`已认领为基础设施：${result.infra.name}`);
      await rerender();
      return;
    }
    if (!eligibleUsers.length) throw new Error('没有可用的归属账户');
    const selectedRules = values.ikuaiAction === 'bind_existing'
      ? [...dialog.querySelectorAll('[name="ikuaiRuleIds"]:checked:not(:disabled)')].map(rule => Number(rule.value)) : [];
    if (values.ikuaiAction === 'bind_existing' && !selectedRules.length) throw new Error(t('请至少勾选一条爱快 DNAT 规则'));
    const productId = Number(values.productId || 0);
    const result = await api('/admin/pve/claim', 'POST', {
      claimType: 'instance',
      nodeId,
      vmid,
      userId: Number(values.userId),
      productId,
      expiryMode: values.expiryMode,
      ...(values.expiryMode === 'fixed' ? { months: Number(values.months) } : {}),
      ...(values.currentPassword ? { currentPassword: values.currentPassword } : {}),
      ...(productId && values.expiryMode === 'fixed' ? { monthlyPrice: Math.round(Number(values.monthlyPrice || 0) * 100) } : {}),
      ...(values.dataDiskUnitPrice ? { dataDiskUnitPrice: Math.round(Number(values.dataDiskUnitPrice) * 100) } : {}),
      deletionLocked: values.deletionLocked === 'on',
      name: d.name || name,
      networkMode: values.networkMode,
      ip: values.ip || '',
      gateway: values.gateway || '',
      ipv6: values.ipv6 || '',
      cpu: Number(values.cpu),
      memory: Number(values.memory),
      disk: Number(values.disk),
      ...(values.bandwidth ? { bandwidth: Number(values.bandwidth) } : {}),
      traffic: readExplicitLimit(values, 'traffic'),
      image: values.image || '',
      ...(values.networkMode === 'nat' && values.maxNatRulesMode !== 'inherit'
        ? { maxNatRules: readExplicitLimit(values, 'maxNatRules') } : {}),
      ...(values.maxWebsitesMode !== 'inherit' ? { maxWebsites: readExplicitLimit(values, 'maxWebsites') } : {}),
      ...(values.maxSnapshotsMode !== 'inherit' ? { maxSnapshots: readExplicitLimit(values, 'maxSnapshots') } : {}),
      ...(values.maxBackupsMode !== 'inherit' ? { maxBackups: readExplicitLimit(values, 'maxBackups') } : {}),
      applyPveBandwidth: values.applyPveBandwidth === 'on',
      ikuaiAction: values.ikuaiAction || 'none',
      ...(selectedRules.length ? { ikuaiRuleIds: selectedRules } : {}),
      ...(values.ikuaiAction === 'create_nat' ? { ...(values.publicPort ? { publicPort: Number(values.publicPort) } : {}), privatePort: Number(values.privatePort || 22), protocol: values.protocol } : {}),
    });
    dialog.close();
    flash(result.natJobId && result.natRule?.status !== 'active'
      ? t('已认领为实例 #{instanceId}，NAT 映射尚未确认。请查看任务 #{jobId}', { instanceId: result.instance.id, jobId: result.natJobId })
      : `已认领为实例 #${result.instance.id}`);
    await rerender();
  }, { draft: false });
  bindExplicitLimitFields(dialog);
  dialog.classList.add('wizard-dialog');

  const paneInst = dialog.querySelector('[data-claim-pane="instance"]');
  const paneInfra = dialog.querySelector('[data-claim-pane="infra"]');
  const syncClaimType = ({ target }) => {
    const isInfra = target.value === 'infra';
    if (paneInst) paneInst.disabled = paneInst.hidden = isInfra;
    if (paneInfra) paneInfra.disabled = paneInfra.hidden = !isInfra;
  };
  for (const control of dialog.querySelectorAll('[name="claimType"]')) control.addEventListener('change', syncClaimType);
  const form = dialog.querySelector('form');
  if (form) bindConfigErrors(form, null, key => ({
    managementIp: ['infraIp'], name: ['infraName'], role: ['infraRole'],
  }[key] || []).map(name => form.elements.namedItem(name)));

  const infraRole = dialog.querySelector('[name="infraRole"]');
  const boundNode = dialog.querySelector('[name="boundNodeId"]');
  const syncWrap = dialog.querySelector('[data-claim-sync]');
  const syncInfraOptions = () => {
    if (syncWrap) syncWrap.hidden = syncWrap.disabled = infraRole.value !== 'ikuai' || !boundNode.value;
  };
  infraRole?.addEventListener('change', syncInfraOptions);
  boundNode?.addEventListener('change', syncInfraOptions);
  syncInfraOptions();

  const productSelect = dialog.querySelector('[name="productId"]');
  const expiryModeSelect = dialog.querySelector('[name="expiryMode"]');
  const termWrap = dialog.querySelector('[data-claim-term]');
  const billingWrap = dialog.querySelector('[data-claim-billing]');
  let expiryModeChosen = false;
  const syncClaimTerm = () => {
    const fixed = expiryModeSelect.value === 'fixed';
    termWrap.hidden = termWrap.disabled = !fixed;
    billingWrap.hidden = billingWrap.disabled = !fixed || productSelect.value === '0';
  };
  expiryModeSelect.addEventListener('change', () => {
    expiryModeChosen = true;
    syncClaimTerm();
  });
  syncClaimTerm();
  const networkModeSelect = dialog.querySelector('[name="networkMode"]');
  const ikuaiIpWrap = dialog.querySelector('[data-claim-ikuai-ip-wrap]');
  const natLimitWrap = dialog.querySelector('[data-claim-nat-limit]');
  const ipSelect = dialog.querySelector('[name="ikuaiIpPick"]');
  const ipInput = dialog.querySelector('[name="ip"]');
  const gatewayInput = dialog.querySelector('[name="gateway"]');
  const actionSelect = dialog.querySelector('[name="ikuaiAction"]');
  const natLink = dialog.querySelector('[data-claim-nat-link]');
  const bindWrap = dialog.querySelector('[data-claim-bind-wrap]');
  const createWrap = dialog.querySelector('[data-claim-create-wrap]');
  const ruleInputs = [...dialog.querySelectorAll('[name="ikuaiRuleIds"]')];
  const noDnat = dialog.querySelector('[data-claim-no-dnat]');
  let lastNetwork = defaultNetwork;
  const syncNetworkMode = () => {
    const mode = networkModeSelect?.value || defaultNetworkMode;
    const isNat = mode === 'nat';
    const nextNetwork = claimNetworkDefaults[mode] || defaultNetwork;
    if (ipInput?.value === lastNetwork.ip) ipInput.value = nextNetwork.ip;
    if (gatewayInput?.value === lastNetwork.gateway) gatewayInput.value = nextNetwork.gateway;
    lastNetwork = nextNetwork;
    if (ikuaiIpWrap) ikuaiIpWrap.disabled = ikuaiIpWrap.hidden = !isNat || ipChoices.length < 2;
    if (natLimitWrap) natLimitWrap.disabled = natLimitWrap.hidden = !isNat;
    if (natLink) {
      natLink.hidden = !isNat || !(ikuaiOpts.ikuaiConfigured || dnatRules.length);
      actionSelect.disabled = natLink.hidden;
      if (natLink.hidden) {
        natLink.open = false;
        actionSelect.value = 'none';
      }
      syncIkuaiAction();
    }
  };
  productSelect?.addEventListener('change', () => {
    const selProd = cloudProducts.find(p => String(p.id) === productSelect.value);
    if (!expiryModeChosen) expiryModeSelect.value = selProd ? 'fixed' : 'unlimited';
    syncClaimTerm();
    if (!selProd) return;
    if (networkModeSelect && !d.networkMode) networkModeSelect.value = selProd.networkMode || 'nat';
    syncNetworkMode();
    const trafficMode = dialog.querySelector('[name="trafficMode"]');
    const trafficValue = dialog.querySelector('[name="trafficValue"]');
    if (trafficMode && trafficValue) {
      trafficValue.value = selProd.traffic > 0 ? String(selProd.traffic) : '';
      trafficMode.value = selProd.traffic > 0 ? 'limited' : 'unlimited';
      trafficMode.dispatchEvent(new Event('change'));
    }
    const mpEl = dialog.querySelector('[name="monthlyPrice"]');
    if (mpEl) mpEl.value = ((selProd.monthlyPrice || 0) / 100).toFixed(2);
    const imgEl = dialog.querySelector('[name="image"]');
    if (imgEl && !imgEl.value) imgEl.value = selProd.images?.[0] || '';
  });
  const syncRuleChoices = () => {
    const ip = ipInput?.value.trim() || '';
    const target = ip.includes(':') ? ruleInputs.find(rule => rule.checked)?.dataset.lanAddr : ip;
    let hasMatch = false;
    for (const rule of ruleInputs) {
      const matches = !target || rule.dataset.lanAddr === target;
      rule.parentElement.hidden = rule.disabled = !matches;
      if (!matches) rule.checked = false;
      hasMatch ||= matches;
    }
    if (noDnat) noDnat.hidden = hasMatch;
  };
  ipInput?.addEventListener('input', syncRuleChoices);
  ipSelect?.addEventListener('change', () => {
    if (ipSelect.value) ipInput.value = ipSelect.value;
    syncRuleChoices();
  });
  for (const rule of ruleInputs) rule.addEventListener('change', () => {
    if (rule.checked && !ipInput.value.trim()) ipInput.value = rule.dataset.lanAddr;
    syncRuleChoices();
  });
  const syncIkuaiAction = () => {
    const act = natLink?.hidden ? 'none' : actionSelect?.value;
    if (bindWrap) bindWrap.hidden = bindWrap.disabled = act !== 'bind_existing';
    if (createWrap) createWrap.hidden = createWrap.disabled = act !== 'create_nat';
    if (act !== 'bind_existing') for (const rule of ruleInputs) rule.checked = false;
    syncRuleChoices();
  };
  networkModeSelect?.addEventListener('change', syncNetworkMode);
  syncNetworkMode();
  actionSelect?.addEventListener('change', syncIkuaiAction);
  syncIkuaiAction();
}
export const nodeWizardDraftKey = id => `idc-node-wizard-draft:${id || 'new'}`;
export function loadNodeWizardDraft(id) {
  try {
    const raw = localStorage.getItem(nodeWizardDraftKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
export function saveNodeWizardDraft(id, draft) {
  try { localStorage.setItem(nodeWizardDraftKey(id), JSON.stringify(draft)); } catch {}
}
export function clearNodeWizardDraft(id) {
  try { localStorage.removeItem(nodeWizardDraftKey(id)); } catch {}
}
// 已保存凭据的输入框里显示这段固定掩码，而不是空白。提交时内容仍是这段掩码的框视为「未修改」，不会发送。
export const SAVED_SECRET_MASK = '••••••••••••••••';
export const NODE_SECRET_KEYS = new Set(['pveToken','pvePassword','sshPassword','sshPrivateKey','sshPassphrase','backupAccessKey','backupSecretKey','backupUsername','backupPassword','backupPrivateKey','backupPassphrase','ikuaiToken','ikuaiUsername','ikuaiPassword']);

export const DISK_IO_FORM_FIELDS = [
  ['readMiB', '读取速率（MiB/s）', 100000], ['writeMiB', '写入速率（MiB/s）', 100000],
  ['readIops', '读取 IOPS', 1000000], ['writeIops', '写入 IOPS', 1000000],
];
const DEFAULT_DISK_IO_LIMITS = { readMiB: 100, writeMiB: 50, readIops: 3000, writeIops: 1500 };
const DISK_IO_PRESETS = [
  { mode: 'low', label: '低档', limits: { readMiB: 50, writeMiB: 25, readIops: 1500, writeIops: 750 } },
  { mode: 'medium', label: '中档', limits: DEFAULT_DISK_IO_LIMITS },
  { mode: 'high', label: '高档', limits: { readMiB: 200, writeMiB: 100, readIops: 6000, writeIops: 3000 } },
];
export const diskIoHelp = '系统盘和数据盘分别限速，多块盘的上限可叠加。每项可单独选择不限速。';
export const diskIoSummary = limits => limits ? DISK_IO_FORM_FIELDS.map(([key]) => limits[key] || '不限') : [];
export function diskIoFields(custom, inherited, inheritLabel, scope = 'diskIo', keepCurrent = false) {
  const preset = custom && DISK_IO_PRESETS.find(({ limits }) => DISK_IO_FORM_FIELDS.every(([key]) => custom[key] === limits[key]));
  const customMode = DISK_IO_FORM_FIELDS.some(([key]) => custom?.[key] > 0) ? 'custom' : 'unlimited';
  const mode = keepCurrent ? 'keep' : custom ? preset?.mode ?? customMode : 'inherit';
  const presetChoices = DISK_IO_PRESETS.map(({ mode, label, limits }) => {
    const [read, write, readIops, writeIops] = diskIoSummary(limits);
    return [mode, `${label} · ${read} / ${write} MiB/s · ${readIops} / ${writeIops} IOPS`];
  });
  const choices = [['inherit', inheritLabel], ...presetChoices, ['custom', '自定义'], ['unlimited', '不限速']];
  if (keepCurrent) choices.unshift(['keep', '保持当前设置']);
  return field('限速策略', select(scope + 'Mode', choices, mode))
    + `<fieldset class="config-field" aria-label="读写上限" data-disk-io-values="${scope}" ${mode === 'custom' ? '' : 'disabled hidden'}>${
      DISK_IO_FORM_FIELDS.map(([key, title, max]) => explicitLimitField(`${scope}-${key}`, title,
        custom?.[key] ?? inherited?.[key] ?? 0, { min: 1, max })).join('')
    }</fieldset>`;
}
export function syncDiskIoFields(form, available = true, scope = 'diskIo') {
  const mode = form.elements[scope + 'Mode'];
  if (!mode) return;
  mode.disabled = !available;
  const fields = form.querySelector(`[data-disk-io-values="${scope}"]`);
  fields.hidden = fields.disabled = !available || mode.value !== 'custom';
}
export function readDiskIoFields(values, scope = 'diskIo') {
  const mode = values[scope + 'Mode'];
  const preset = DISK_IO_PRESETS.find(preset => preset.mode === mode);
  if (preset) return { ...preset.limits };
  if (mode !== 'custom' && mode !== 'unlimited') return null;
  return Object.fromEntries(DISK_IO_FORM_FIELDS.map(([key]) => [key, mode === 'unlimited' ? 0 : readExplicitLimit(values, `${scope}-${key}`)]));
}

export const VM_PREFERENCE_FIELDS = {
  onboot: 'vpOnboot', startupOrder: 'vpStartupOrder', startupUpDelay: 'vpStartupUp', startupDownDelay: 'vpStartupDown',
  machine: 'vpMachine', bios: 'vpBios', cpuType: 'vpCpuType', cpuUnits: 'vpCpuUnits', osType: 'vpOsType',
  scsihw: 'vpScsihw', vga: 'vpVga', acpi: 'vpAcpi', rtc: 'vpRtc', tpm: 'vpTpm', secureBoot: 'vpSecureBoot',
  balloon: 'vpBalloon', balloonMinMB: 'vpBalloonMin', numa: 'vpNuma', kvm: 'vpKvm', tablet: 'vpTablet',
  netModel: 'vpNetModel', netQueues: 'vpNetQueues', cache: 'vpCache', diskAio: 'vpDiskAio', ssd: 'vpSsd',
  discard: 'vpDiscard', iothread: 'vpIothread', backupOnCreate: 'vpBackupOnCreate',
};
export const VM_HOTPLUG_FIELDS = [
  ['network', 'vpHotplugNetwork', '网卡'], ['disk', 'vpHotplugDisk', '磁盘'], ['usb', 'vpHotplugUsb', 'USB'],
];
// Fallback for a cached frontend paired with a response without vmPreferencePreset.
export const MODERN_VM_PREFERENCES = Object.freeze({
  onboot: false, machine: 'auto', bios: 'auto', cpuType: 'x86-64-v2-AES',
  scsihw: 'auto', vga: 'auto', osType: 'inherit', netModel: 'virtio',
  balloon: true, numa: false, kvm: true, tablet: true, tpm: false,
  secureBoot: false, ssd: true, discard: true, iothread: true, cache: 'none', backupOnCreate: true,
  cpuUnits: 100, balloonMinMB: null, acpi: 'on', rtc: 'inherit', hotplug: 'network,disk,usb',
  startupOrder: null, startupUpDelay: null, startupDownDelay: null, diskAio: 'auto', netQueues: 0,
});

export function nodeVmPreferenceFields() {
  const labeledSelect = (name, label, options) => field(label, select(name, options, undefined, '', { id: name }));
  const choice = (key, label, options) => labeledSelect(VM_PREFERENCE_FIELDS[key], label, options);
  const number = (key, label, min, max, placeholder) => field(label, input(VM_PREFERENCE_FIELDS[key], { type: 'number', min, max, placeholder }));
  const toggle = (name, label, title) => `<label class="check switch-check"${title ? ` title="${e(title)}"` : ''}><input type="checkbox" name="${name}"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(label)}</span></label>`;
  const prefToggle = (key, label, title) => toggle(VM_PREFERENCE_FIELDS[key], label, title);
  const inherit = ['inherit', '跟随模板'];
  return `<div class="node-vm-preset">
    ${btn('应用现代预设', 'secondary', 'data-vm-pref-preset', 'refresh')}
  </div>
  ${fieldGroup('主板与启动', `<div class="modal-grid">
    ${choice('machine', '机型', [['auto','自动（无模板用 q35）'], inherit, ['q35','q35（PCIe）'], ['pc','i440fx（传统兼容）']])}
    ${choice('bios', '引导固件', [['auto','自动（无模板用 UEFI）'], inherit, ['ovmf','OVMF（UEFI）'], ['seabios','SeaBIOS（传统 BIOS）']])}
    ${choice('acpi', 'ACPI 电源管理', [inherit, ['on','启用'], ['off','关闭']])}
    ${choice('rtc', '硬件时钟', [inherit, ['utc','UTC'], ['local','本地时间']])}
  </div><div class="wizard-checks">
    ${prefToggle('tpm', '添加 TPM 2.0')}
    ${prefToggle('secureBoot', '预置安全启动密钥', '仅在显式选择 OVMF 且新建 EFI 变量盘时生效；模板已有 EFI 盘时保留其固件设置')}
    ${prefToggle('onboot', '随宿主机开机启动')}
  </div><div class="modal-grid" data-vp-startup>
    ${number('startupOrder', '启动顺序（数值越小越先启动）', 0, 999999, '跟随模板')}
    ${number('startupUpDelay', '启动后等待（秒）', 0, 86400, '跟随模板')}
    ${number('startupDownDelay', '关机超时（秒）', 0, 86400, '跟随模板')}
  </div>`)}
  ${fieldGroup('处理器、内存与显示', `<div class="modal-grid">
    ${choice('cpuType', 'CPU 类型', [inherit, ['x86-64-v2','x86-64-v2'], ['x86-64-v2-AES','x86-64-v2-AES（推荐）'], ['x86-64-v3','x86-64-v3'], ['x86-64-v4','x86-64-v4'], ['host','host（透传宿主机指令集）'], ['kvm64','kvm64'], ['qemu64','qemu64']])}
    ${number('cpuUnits', '新建虚拟机默认 CPU 权重', 1, 10000, '跟随模板')}
    ${choice('osType', '系统类型', [inherit, ['l26','Linux（现代内核）'], ['l24','Linux 2.4'], ['win11','Windows 11 / Server 2022、2025'], ['win10','Windows 10 / Server 2016、2019'], ['win8','Windows 8 / Server 2012'], ['win7','Windows 7 / Server 2008 R2'], ['w2k8','Windows Server 2008'], ['wvista','Windows Vista'], ['w2k3','Windows Server 2003'], ['w2k','Windows 2000'], ['wxp','Windows XP'], ['solaris','Solaris'], ['other','其他']])}
    ${choice('vga', '显示模式', [['auto','自动（无模板用标准 VGA）'], inherit, ['std','标准 VGA（VNC）'], ['virtio','VirtIO GPU'], ['qxl','QXL（SPICE）'], ['serial0','串口终端'], ['vmware','VMware 兼容'], ['none','无显示设备']])}
  </div><div class="wizard-checks">
    ${prefToggle('kvm', 'KVM 硬件虚拟化')}
    ${prefToggle('numa', '启用 NUMA')}
    ${prefToggle('tablet', 'USB 指针定位')}
    ${prefToggle('balloon', '启用内存气球')}
  </div><div class="modal-grid">
    ${number('balloonMinMB', '气球内存下限（MiB）', 16, 1048576, '留空等于商品内存')}
  </div>`)}
  ${fieldGroup('磁盘与网络', `<div class="modal-grid">
    ${choice('scsihw', 'SCSI 控制器', [['auto','自动（无模板用 VirtIO SCSI single）'], inherit, ['virtio-scsi-single','VirtIO SCSI single'], ['virtio-scsi-pci','VirtIO SCSI'], ['lsi','LSI 53C895A'], ['lsi53c810','LSI 53C810'], ['megasas','MegaRAID SAS'], ['pvscsi','VMware PVSCSI']])}
    ${choice('cache', '磁盘缓存', [['none','无缓存（推荐）'], ['writeback','Write back'], ['writethrough','Write through'], ['directsync','Direct sync'], ['unsafe','Write back（不安全）']])}
    ${choice('diskAio', '磁盘异步 I/O', [inherit, ['auto','自动（按存储后端选择）'], ['native','Native'], ['threads','Threads'], ['io_uring','io_uring']])}
    ${choice('netModel', '虚拟网卡模型', [['virtio','VirtIO（推荐）'], ['e1000','Intel E1000'], ['e1000e','Intel E1000e'], ['vmxnet3','VMware vmxnet3'], ['rtl8139','Realtek RTL8139']])}
    ${number('netQueues', 'VirtIO 网卡队列（0 自动）', 0, 64, '留空使用单队列')}
  </div><div class="wizard-checks">
    ${prefToggle('ssd', 'SSD 仿真')}
    ${prefToggle('discard', '丢弃 / TRIM')}
    ${prefToggle('iothread', '磁盘 I/O 线程', '仅对 VirtIO Block 或使用 VirtIO SCSI single 控制器的磁盘生效')}
    ${prefToggle('backupOnCreate', '磁盘纳入备份')}
  </div>`)}
  ${fieldGroup('设备热插拔', `<div class="modal-grid">
    ${labeledSelect('vpHotplugMode', '策略', [inherit, ['custom','自定义（不选则关闭）']])}
  </div><div class="wizard-checks" data-vp-hotplug>
    ${VM_HOTPLUG_FIELDS.map(([, name, label]) => toggle(name, label)).join('')}
  </div>`)}`;
}

export function setNodeVmPreferences(form, prefs) {
  for (const [key, name] of Object.entries(VM_PREFERENCE_FIELDS)) {
    const control = form.elements[name];
    if (control.type === 'checkbox') control.checked = prefs[key] === true;
    else control.value = prefs[key] == null ? '' : String(prefs[key]);
  }
  form.elements.vpHotplugMode.value = prefs.hotplug === 'inherit' ? 'inherit' : 'custom';
  const devices = String(prefs.hotplug || '').split(',');
  for (const [device, name] of VM_HOTPLUG_FIELDS) form.elements[name].checked = devices.includes(device);
}

export function readNodeVmPreferences(form) {
  const prefs = Object.fromEntries(Object.entries(VM_PREFERENCE_FIELDS).map(([key, name]) => {
    const control = form.elements[name];
    if (control.type === 'checkbox') return [key, control.checked && !control.disabled];
    if (control.type === 'number') return [key, control.disabled || control.value === '' ? null : Number(control.value)];
    return [key, control.value];
  }));
  prefs.hotplug = form.elements.vpHotplugMode.value === 'inherit' ? 'inherit' : VM_HOTPLUG_FIELDS
    .filter(([, name]) => form.elements[name].checked && !form.elements[name].disabled).map(([device]) => device).join(',') || '0';
  return prefs;
}

export function syncNodeVmPreferenceFields(form) {
  const { vpBios, vpSecureBoot, vpKvm, vpCpuType, vpVga, vpTablet, vpScsihw, vpIothread, vpCache, vpDiskAio, vpNetModel, vpNetQueues, vpBalloon, vpBalloonMin, vpOnboot, vpHotplugMode } = form.elements;
  const syncControl = (control, available) => {
    control.closest('label').hidden = !available;
    control.disabled = !available;
    if (!available && control.type === 'checkbox') control.checked = false;
  };
  syncControl(vpSecureBoot, vpBios.value === 'ovmf');
  syncControl(vpTablet, !['serial0', 'none'].includes(vpVga.value));
  syncControl(vpIothread, ['auto', 'inherit', 'virtio-scsi-single'].includes(vpScsihw.value));
  syncControl(vpNetQueues, vpNetModel.value === 'virtio');
  syncControl(vpBalloonMin, vpBalloon.checked);
  form.querySelector('[data-vp-startup]').hidden = !vpOnboot.checked;
  for (const name of ['vpStartupOrder', 'vpStartupUp', 'vpStartupDown']) form.elements[name].disabled = !vpOnboot.checked;
  const customHotplug = vpHotplugMode.value === 'custom';
  form.querySelector('[data-vp-hotplug]').hidden = !customHotplug;
  for (const [, name] of VM_HOTPLUG_FIELDS) form.elements[name].disabled = !customHotplug;
  const nativeAio = vpDiskAio.querySelector('option[value="native"]');
  const nativeAvailable = ['none', 'directsync'].includes(vpCache.value);
  if (!nativeAvailable && vpDiskAio.value === 'native') vpDiskAio.value = 'auto';
  nativeAio.hidden = nativeAio.disabled = !nativeAvailable;
  const hostCpu = vpCpuType.querySelector('option[value="host"]');
  if (!vpKvm.checked && vpCpuType.value === 'host') vpCpuType.value = 'qemu64';
  hostCpu.hidden = hostCpu.disabled = !vpKvm.checked;
}

// cloudField 与 field 的参数相同，只是在字段上标记它适用于哪些云端服务类型，
// 由 syncNodeBackupFields 按当前选择显示或隐藏。
const cloudField = (scope, label, input) => `<label class="field" data-cloud="${e(scope)}"><span>${e(label)}</span>${input}</label>`;

// 备份与快照：按「备份位置 + 云端服务类型」只显示相关字段。
// 不相关的字段会被隐藏并禁用：禁用的字段不会进入表单数据，提交时按空值处理，
// 所以 S3 的地址不会残留成其他服务的配置；输入框里的内容则保留，切回原服务类型时不用重填。
// 凭据输入框默认为空、留空表示不修改。
const BACKUP_MODE_HINTS = {
  local: '备份保存在节点本地的 PVE 存储中，不经过网络传输。',
  local_staging_cloud: '先在节点本地生成备份，再上传到云端。上传需要启用「节点 SSH」一步的 SSH 连接。',
  cloud: '由 PVE 直接写入已挂载的 PBS / NFS / CIFS 存储，请先在 PVE 中挂载好存储。',
};
const BACKUP_PROTOCOL_HINTS = {
  pbs: '需要节点已挂载 Proxmox Backup Server。',
  nfs: '需要节点已挂载 NFS。',
  cifs: '需要节点已挂载 CIFS / SMB。',
  s3: '兼容 S3 协议的对象存储，例如 AWS S3、MinIO、阿里云 OSS。',
  webdav: '通过 HTTP 访问的 WebDAV 目录。',
  sftp: '通过 SSH 上传到远端服务器。',
  ftp: '通过 FTP 上传到远端服务器；FTPS 请在高级选项中开启。',
};

// 复选框未勾选时不会出现在表单数据里，与「因不适用而隐藏」无法区分。
// applicable 由显隐函数给出：开关不适用时返回 undefined，后端因此保留已保存的值。
const switchValue = (values, name, applicable) => applicable[name] ? values[name] === 'on' : undefined;

// 本地暂存后上传到云端需要通过节点 SSH 执行上传，与后端 validateBackup 的要求一致。
// 在向导里提前提示，而不是等到提交后才被接口拒绝。
export const uploadRequiresSsh = (storageMode, sshEnabled) => storageMode === 'local_staging_cloud' && !sshEnabled;

export function syncNodeBackupFields(form, { storageMode, cloudProtocol, storageHint, storageCloud, cloudFields, storageTest, onSwitches, translate = value => value }) {
  const mode = storageMode.value;
  const allowed = mode === 'local' ? ['none'] : mode === 'cloud' ? ['pbs', 'nfs', 'cifs'] : ['s3', 'webdav', 'sftp', 'ftp'];
  [...cloudProtocol.options].forEach(option => { option.disabled = !allowed.includes(option.value); });
  if (!allowed.includes(cloudProtocol.value)) cloudProtocol.value = allowed[0];
  const protocol = cloudProtocol.value;
  const showCloud = mode !== 'local';

  // 字段上标记了适用的服务类型（空格分隔）；只在列表中时才显示。
  // 这里只改显隐和禁用状态，不清空输入值。
  for (const control of Object.values(form.elements)) {
    const label = control.closest?.('[data-cloud]');
    if (!label) continue;
    const show = showCloud && String(label.dataset.cloud || '').split(' ').includes(protocol);
    label.hidden = !show;
    control.disabled = !show;
  }
  for (const name of ['cloudStorageId', 'cloudEndpoint', 'cloudBucket', 'cloudHost']) {
    const control = form.elements[name];
    if (control) control.required = !control.disabled;
  }
  // 分组内所有字段都隐藏时，连同分组标题一起隐藏，避免留下空标题。
  for (const group of form.querySelectorAll('fieldset')) {
    const scoped = [...group.querySelectorAll('[data-cloud]')];
    if (scoped.length) group.hidden = scoped.every(label => label.hidden);
  }
  // 开关与备份位置相关，按当前的服务类型和位置显示。
  const switches = {
    cloudForcePathStyle: protocol === 's3',
    cloudSecure: protocol === 'ftp',
    cloudInsecure: ['s3', 'webdav', 'sftp'].includes(protocol),
    keepLocalAfterUpload: mode === 'local_staging_cloud',
  };
  onSwitches?.(switches);
  for (const [name, show] of Object.entries(switches)) {
    const label = form.elements[name]?.closest('.check');
    if (!label) continue;
    label.hidden = !show;
    form.elements[name].disabled = !show;
  }
  // 高级选项里只剩分片大小和压缩时（仅本地备份）也保留，因为这两项对所有位置都适用。
  if (cloudFields) cloudFields.hidden = !showCloud;
  if (storageCloud) storageCloud.hidden = !showCloud;
  if (storageTest) storageTest.hidden = !showCloud;
  // 每句话单独翻译后再拼接；拼接后的整句无法对应任何词条。
  if (storageHint) storageHint.textContent = [BACKUP_MODE_HINTS[mode], BACKUP_PROTOCOL_HINTS[protocol]].filter(Boolean).map(translate).join(' ');
}

function backupTestMessage(result, protocol) {
  if (result.ok) return t(result.message || '云端连接成功');
  if (/^HTTP 401(?:[：:]|$)/i.test(result.message || '')) {
    if (protocol === 'webdav') return t('认证失败（HTTP 401），请核对 WebDAV 地址、用户名和密码。');
    if (protocol === 's3') return t('认证失败（HTTP 401），请核对 S3 服务地址和访问密钥。');
    return t('认证失败（HTTP 401），请核对服务地址和访问凭据。');
  }
  return t(result.message || '云端连接失败');
}

function readNodeBackup(values, switches) {
  return {
    storageMode: values.storageMode, localStorage: values.localStorage, localDumpDir: values.localDumpDir,
    cloudProtocol: values.cloudProtocol, cloudStorageId: values.cloudStorageId, compression: values.compression,
    chunkSizeMB: Number(values.chunkSizeMB),
    maxSnapshotsPerInstance: readExplicitLimit(values, 'maxSnapshotsPerInstance'),
    maxBackupsPerInstance: readExplicitLimit(values, 'maxBackupsPerInstance'),
    keepLocalAfterUpload: values.keepLocalAfterUpload === 'on',
    deleteCloudBackupsOnDestroy: optionalBoolean(values.deleteCloudBackupsOnDestroy),
    cloudConfig: {
      endpoint: values.cloudEndpoint ?? '', host: values.cloudHost ?? '', port: Number(values.cloudPort || 0),
      bucket: values.cloudBucket ?? '', region: values.cloudRegion ?? '', prefix: values.cloudPrefix ?? '', basePath: values.cloudBasePath ?? '',
      server: values.cloudServer ?? '', export: values.cloudExport ?? '',
      share: values.cloudProtocol === 'cifs' ? (values.cloudExport ?? '') : '', datastore: values.cloudDatastore ?? '', fingerprint: values.cloudPbsFingerprint ?? '',
      forcePathStyle: switchValue(values, 'cloudForcePathStyle', switches), secure: switchValue(values, 'cloudSecure', switches), insecure: switchValue(values, 'cloudInsecure', switches),
    },
  };
}

function readNodeSsh(values) {
  return {
    enabled: values.sshEnabled === 'on', host: values.sshHost, port: Number(values.sshPort || 22), username: values.sshUsername,
    authType: values.sshAuthType, hostKeyFingerprint: values.sshHostKeyFingerprint,
  };
}

const nodeAccessMethods = [['direct', '直接连接'], ['ssh', '通过节点 SSH 转发']];

function nodeWizardCredential(values, name) {
  const value = values[name];
  return value && value !== SAVED_SECRET_MASK ? value : undefined;
}

function readNodeSshConnection(values) {
  return {
    ssh: readNodeSsh(values),
    sshPassword: nodeWizardCredential(values, 'sshPassword'),
    sshPrivateKey: nodeWizardCredential(values, 'sshPrivateKey'),
    sshPassphrase: nodeWizardCredential(values, 'sshPassphrase'),
  };
}

function readNodePveSettings(values) {
  return {
    pve: {
      endpoint: values.pveEndpoint, username: values.pveUsername, nodeName: values.pveNodeName,
      storage: values.pveStorage, bridge: values.pveBridge,
      timeoutMs: Number(values.pveTimeoutMs || 30000), tlsVerify: values.pveTlsVerify === 'on',
      proxyViaSsh: values.pveAccessMethod === 'ssh',
    },
    pveAuthMethod: values.pveAuthMethod === 'keep' ? undefined : values.pveAuthMethod,
    pveToken: nodeWizardCredential(values, 'pveToken'),
    pvePassword: nodeWizardCredential(values, 'pvePassword'),
  };
}

function readNodePveConnection(values) {
  const settings = readNodePveSettings(values);
  return { ...settings, ...(settings.pve.proxyViaSsh ? readNodeSshConnection(values) : {}) };
}

// 分区保存只构造该区的字段。PVE 连接和虚拟机偏好共用 pve，探测用的 SSH 凭据不随连接设置提交。
function readNodeSettings(values, form, backupSwitches, section) {
  const body = {};
  const include = key => !section || section === key;
  if (include('basic')) {
    Object.assign(body, readNodePveSettings(values), { name: values.name, driverType: values.driverType });
    Object.assign(body.pve, { cloudUser: values.pveCloudUser, nameserver: values.pveNameserver, cicustom: values.pveCicustom });
  }
  if (include('vm-prefs')) {
    body.pve ??= {};
    body.pve.vmPreferences = readNodeVmPreferences(form);
    if (values.driverType === 'pve' || (section && values.diskIoMode)) {
      body.pve.natDiskIoLimits = readDiskIoFields(values);
      body.pve.dedicatedDiskIoLimits = readDiskIoFields(values, 'dedicatedDiskIo');
    }
  }
  if (include('ssh')) Object.assign(body, readNodeSshConnection(values));
  if (include('network')) {
    body.bandwidth = { maxMbps: values.bandwidthMaxMbps === '' ? null : Number(values.bandwidthMaxMbps) };
    body.maxNatRulesPerInstance = readExplicitLimit(values, 'maxNatRulesPerInstance');
    body.maxWebsitesPerInstance = readExplicitLimit(values, 'maxWebsitesPerInstance');
    body.ipCooldownMinutes = values.ipCooldownMinutes === '' ? null : Number(values.ipCooldownMinutes);
    body.ikuai = {
      endpoint: values.ikuaiEndpoint,
      wanInterface: values.ikuaiWanInterface === '__manual__' ? (values.ikuaiWanInterfaceManual || '').trim() : values.ikuaiWanInterface,
      srcAddr: values.ikuaiSrcAddr, tlsInsecure: values.ikuaiTlsInsecure === 'on',
      proxyViaSsh: values.ikuaiAccessMethod === 'ssh',
      publicHost: values.ikuaiPublicHost, portRanges: values.ikuaiPortRanges,
    };
    body.ikuaiAuthMethod = values.ikuaiAuthMethod;
    for (const key of ['ikuaiToken', 'ikuaiUsername', 'ikuaiPassword']) body[key] = nodeWizardCredential(values, key);
  }
  if (include('backup')) {
    body.backup = readNodeBackup(values, backupSwitches);
    for (const key of ['backupAccessKey', 'backupSecretKey', 'backupUsername', 'backupPassword', 'backupPrivateKey', 'backupPassphrase']) {
      body[key] = nodeWizardCredential(values, key);
    }
  }
  if (include('capacity')) {
    body.enabled = values.enabled === 'on';
    body.availabilityProbe = optionalBoolean(values.availabilityProbe);
    body.capacity = {
      cpuBase: Number(values.cpuBase), cpuOvercommit: Number(values.cpuOvercommit),
      memMbBase: Number(values.memMbBase), memOvercommit: Number(values.memOvercommit),
      diskGbBase: Number(values.diskGbBase),
    };
  }
  return body;
}

export function nodeModal(existing, modernPreset) {
  const preset = { ...MODERN_VM_PREFERENCES, ...modernPreset };
  const draft = loadNodeWizardDraft(existing?.id);
  const p = existing?.pve || {};
  let saved = existing?.savedCredentials || {};
  const pveAuthMethod = p.authMethod || (saved.pveToken ? 'token' : saved.pvePassword ? 'password' : '');
  const keepPveAuth = existing?.hasPveAuth && !pveAuthMethod;
  const mask = name => saved[name] ? SAVED_SECRET_MASK : '';
  const pveAuthOptions = [['token', 'API Token'], ['password', '密码']];
  if (keepPveAuth) pveAuthOptions.unshift(['keep', '保留现有认证方式']);
  const ssh = existing?.ssh || {};
  const backup = existing?.backup || {};
  const cloud = backup.cloudConfig || {};
  // 记录各云端开关是否适用于当前选择，提交时据此决定是否沿用已保存的值。
  const backupSwitches = {};
  const k = existing?.ikuai || {};
  let savedWanInterface = k.wanInterface || 'wan1';
  let explicitWan = draft?.explicitWan ?? Boolean(k.wanInterface || draft?.values?.ikuaiWanInterface);
  let autoPublicHost = draft?.autoPublicHost || '';
  const cap = existing?.capacity || {};
  const steps = [
    ['basic', '基础与 PVE'],
    ['vm-prefs', '虚拟机偏好'],
    ['ssh', '节点 SSH'],
    ['network', '爱快与网络'],
    ['backup', '备份与快照'],
    ['capacity', '容量与启用'],
  ];
  let currentStep = 0;
  let autoLoadWanInterfaces = null;
  const idField = existing ? '' : field('节点编号', input('id', { value: '', required: true, pattern: '[a-z0-9][a-z0-9-]{0,63}', placeholder: 'hk-1' }));

  modal(existing ? t('编辑计算节点 · {id}', { id: existing.id }) : '添加计算节点（向导）', `
    <div class="wizard-steps" role="tablist">${steps.map(([, label], idx) => `<button type="button" class="wizard-step${idx === 0 ? ' is-active' : ''}" data-wizard-step="${idx}" role="tab" aria-selected="${idx === 0}">${e(existing ? label : (idx + 1) + '. ' + label)}</button>`).join('')}</div>

    <section class="wizard-pane" data-wizard-pane="0">
      <div class="modal-grid">${idField}
        ${field('节点名称', input('name', { value: existing?.name || '', required: true, placeholder: '香港节点 1' }))}
        ${field('驱动类型', select('driverType', [['pve','PVE'],['mock','Mock'],['manual','人工'],['zmf','ZMF']], existing?.driverType || 'pve'))}
      </div>
      ${fieldGroup('PVE 连接与默认参数', `<div class="modal-grid" data-pve-fields>
        ${field('PVE 地址', input('pveEndpoint', { value: p.endpoint || '', placeholder: 'https://192.168.9.100:8006' }))}
        ${field('PVE 连接方式', select('pveAccessMethod', nodeAccessMethods, p.proxyViaSsh ? 'ssh' : 'direct'))}
        ${field('PVE 用户名', input('pveUsername', { value: p.username || 'root@pam', placeholder: 'root@pam' }))}
        ${field('PVE 节点名', input('pveNodeName', { value: p.nodeName || 'pve', required: true }))}
        ${field('存储池', input('pveStorage', { value: p.storage || 'local-lvm', required: true }))}
        ${field('默认网桥', input('pveBridge', { value: p.bridge || 'vmbr0', required: true }))}
  <label class="field"><span>认证方式</span>${select('pveAuthMethod', pveAuthOptions, keepPveAuth ? 'keep' : pveAuthMethod || 'token')}</label>
  <label class="field" data-auth="pve" data-auth-value="token"><span>API Token</span>${input('pveToken', { type: 'password', value: mask('pveToken'), placeholder: 'user@realm!tokenid=uuid' })}</label>
  <label class="field" data-auth="pve" data-auth-value="password"><span>PVE 密码</span>${input('pvePassword', { type: 'password', value: mask('pvePassword') })}</label>
        ${field('cloud-init 用户', input('pveCloudUser', { value: p.cloudUser || 'root', placeholder: 'root' }))}
        <label class="field"><span>默认 DNS</span>${input('pveNameserver', { value: p.nameserver || '', placeholder: '223.5.5.5 8.8.8.8' })}<small class="muted">多个地址用空格或逗号分隔，最多 3 个，会写入虚拟机的 cloud-init。</small></label>
        ${field('cloud-init snippet', input('pveCicustom', { value: p.cicustom || '', placeholder: 'user=local:snippets/user.yaml' }))}
        ${field('请求超时 (ms)', input('pveTimeoutMs', { type: 'number', value: p.timeoutMs || 30000, min: 1000, max: 600000 }))}
      </div>
      <label class="check switch-check"><input type="checkbox" name="pveTlsVerify" ${p.tlsVerify !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>校验 PVE 证书</span></label>`)}
      ${btn('从节点自动获取配置', 'secondary', 'data-node-autofill', 'refresh')}
    </section>

    <section class="wizard-pane" data-wizard-pane="1" hidden>
      ${nodeVmPreferenceFields()}
      <div data-node-disk-io>
        <fieldset class="config-field"><legend>NAT 磁盘 I/O 默认限制</legend>
          ${diskIoFields(p.natDiskIoLimits, p.effectiveNatDiskIoLimits || DEFAULT_DISK_IO_LIMITS, '使用系统默认')}
        </fieldset>
        <fieldset class="config-field"><legend>独立 IP 磁盘 I/O 默认限制</legend>
          ${diskIoFields(p.dedicatedDiskIoLimits, p.effectiveDedicatedDiskIoLimits || DEFAULT_DISK_IO_LIMITS, '使用系统默认', 'dedicatedDiskIo')}
        </fieldset>
        <p class="muted">按盘限速，数值按读取 / 写入排列。修改仅影响之后的交付。</p>
      </div>
    </section>

    <section class="wizard-pane" data-wizard-pane="2" hidden>
      ${fieldGroup('节点 SSH 直传', `<label class="check switch-check"><input type="checkbox" name="sshEnabled" ${ssh.enabled ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用节点 SSH（镜像传输、服务维护与物理网卡实时采样）</span></label><div class="modal-grid" data-ssh-fields>
        ${field('SSH 地址', input('sshHost', { value: ssh.host || '', placeholder: '192.168.9.100' }))}
        ${field('SSH 端口', input('sshPort', { type: 'number', value: ssh.port || 22, min: 1, max: 65535 }))}
        ${field('SSH 用户名', input('sshUsername', { value: ssh.username || '', placeholder: 'root' }))}
        ${field('认证方式', select('sshAuthType', [['password','密码'],['key','私钥']], ssh.authType || 'password'))}
        <label class="field"><span>SSH 主机指纹</span><div class="ssh-host-key-row">${input('sshHostKeyFingerprint', { value: ssh.hostKeyFingerprint || '', placeholder: 'SHA256:...', required: ssh.enabled })}${btn('自动获取', 'text-btn', 'data-ssh-host-key', 'refresh')}</div></label>
  <p class="muted ssh-host-key-help">填写 SSH 地址和端口后点击「自动获取」，程序会连接宿主机读取它的公钥指纹。</p>
  <label class="field" data-auth="ssh" data-auth-value="password"><span>SSH 密码</span>${input('sshPassword', { type: 'password', value: mask('sshPassword') })}</label>
  <label class="field" data-auth="ssh" data-auth-value="key"><span>SSH 私钥</span>${area('sshPrivateKey', '', mask('sshPrivateKey'), false)}</label>
  <label class="field" data-auth="ssh" data-auth-value="key"><span>私钥口令</span>${input('sshPassphrase', { type: 'password', value: mask('sshPassphrase') })}</label>
      </div>`)}
    </section>

    <section class="wizard-pane" data-wizard-pane="3" hidden>
  <div class="modal-grid">
  ${field('爱快管理地址', input('ikuaiEndpoint', { value: k.endpoint || '', placeholder: '192.168.9.1 或 http://192.168.9.1' }))}
  ${field('爱快连接方式', select('ikuaiAccessMethod', nodeAccessMethods, k.proxyViaSsh ? 'ssh' : 'direct'))}
  ${field('认证方式', select('ikuaiAuthMethod', [['password','用户名和密码'], ['token','API Token（爱快 4.0）'], ['mock','模拟（测试用）']], k.mode === 'v4' ? 'token' : k.mode === 'legacy' ? 'password' : 'mock'))}
  <label class="field" data-auth="ikuai" data-auth-value="password"><span>登录用户名</span>${input('ikuaiUsername', { value: mask('ikuaiUsername'), placeholder: 'admin' })}</label>
  <label class="field" data-auth="ikuai" data-auth-value="password"><span>登录密码</span>${input('ikuaiPassword', { type: 'password', value: mask('ikuaiPassword') })}</label>
  <label class="field" data-auth="ikuai" data-auth-value="token"><span>API Token</span>${input('ikuaiToken', { type: 'password', value: mask('ikuaiToken') })}</label>
  </div>
  <div style="margin-bottom:12px">${btn('自动获取 WAN 口', 'secondary', 'data-ikuai-wan', 'refresh')}</div>
  ${fieldGroup('爱快（iKuai）联动配置', `<div class="modal-grid">
  ${field('WAN 接口', select('ikuaiWanInterface', [[savedWanInterface, `${savedWanInterface}（当前保存的接口）`], ['__manual__', '手动填写接口名…']], savedWanInterface))}
  <label class="field" data-ikuai-wan-manual hidden><span>WAN 接口名称</span>${input('ikuaiWanInterfaceManual', { value: '', placeholder: '例如 wan2' })}</label>
  ${field('公网入口', input('ikuaiPublicHost', { value: k.publicHost || '', placeholder: '自动填入所选 WAN 的地址' }))}
  </div>
  <div class="alert warning" data-ikuai-wan-status role="status" hidden></div>
  <details class="wizard-advanced" data-ikuai-advanced>
  <summary>高级选项</summary>
  <div class="modal-grid">
  ${field('端口范围', input('ikuaiPortRanges', { value: k.portRanges || '', placeholder: '30000-30100,32000-32200' }))}
  ${field('来源地址限制', input('ikuaiSrcAddr', { value: k.srcAddr || '', placeholder: '留空允许任意来源' }))}
  </div>
  <label class="check switch-check"><input type="checkbox" name="ikuaiTlsInsecure" ${k.tlsInsecure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>跳过爱快证书校验</span></label>
  </details>`)}
      ${fieldGroup('网络配额', `<div class="modal-grid">
        ${explicitLimitField('maxNatRulesPerInstance', '单机 NAT 映射上限', existing?.maxNatRulesPerInstance, { inherit: true, max: 1000, inheritLabel: '不提供默认配额' })}
        ${explicitLimitField('maxWebsitesPerInstance', '单机网站数量上限', existing?.maxWebsitesPerInstance, { inherit: true, max: 1000, inheritLabel: '不提供默认配额' })}
        ${field('单机升降级带宽上限（Mbps）', input('bandwidthMaxMbps', { type: 'number', min: 1, max: 1000000, value: existing?.bandwidth?.maxMbps ?? '', placeholder: '未设置' }))}
        ${field('IP 回收冷却（分钟，0 立即释放）', input('ipCooldownMinutes', { type: 'number', min: 0, max: 525600, value: existing?.ipCooldownMinutes ?? '', placeholder: '跟随全局' }))}
      </div>`)}
    </section>

    <section class="wizard-pane" data-wizard-pane="4" hidden>
      <div class="modal-grid">
        ${field('备份位置', select('storageMode', [['local','仅保存在节点本地'],['local_staging_cloud','本地暂存后上传到云端'],['cloud','直接写入 PVE 已挂载的存储']], backup.storageMode || 'local'))}
        ${field('本地存储', input('localStorage', { value: backup.localStorage || 'local', placeholder: 'local' }))}
        ${field('本地备份目录', input('localDumpDir', { value: backup.localDumpDir || '', placeholder: '/var/lib/vz/dump' }))}
      </div>
      <p class="muted" data-storage-hint></p>
      <div class="modal-grid" data-storage-cloud>
        ${field('云端服务类型', select('cloudProtocol', [['none','无'],['pbs','PBS 备份服务器'],['nfs','NFS'],['cifs','CIFS / SMB'],['s3','S3 对象存储'],['webdav','WebDAV'],['sftp','SFTP'],['ftp','FTP']], backup.cloudProtocol || 'none'))}
        ${cloudField('pbs nfs cifs', 'PVE 存储 ID', input('cloudStorageId', { value: backup.cloudStorageId || '', placeholder: 'pbs-backup / nfs-backup' }))}
      </div>
      <div data-cloud-fields>
        ${fieldGroup('连接与存储位置', `<div class="modal-grid">
        ${cloudField('s3 webdav', '服务地址', input('cloudEndpoint', { value: cloud.endpoint || '', placeholder: 'https://s3.example.com' }))}
        ${cloudField('sftp ftp', '主机名', input('cloudHost', { value: cloud.host || '', placeholder: 'sftp.example.com' }))}
        ${cloudField('pbs nfs cifs', '服务端', input('cloudServer', { value: cloud.server || '' }))}
        ${cloudField('s3', 'Bucket', input('cloudBucket', { value: cloud.bucket || '' }))}
        ${cloudField('webdav sftp ftp', '目录', input('cloudBasePath', { value: cloud.basePath || '', placeholder: '/backups' }))}
        ${cloudField('nfs cifs', '导出 / 共享', input('cloudExport', { value: cloud.export || cloud.share || '' }))}
        ${cloudField('pbs', 'Datastore', input('cloudDatastore', { value: cloud.datastore || '' }))}
        ${cloudField('pbs', 'PBS 证书指纹', input('cloudPbsFingerprint', { value: cloud.fingerprint || '', maxlength: 95 }))}
        </div>`)}
        ${fieldGroup('访问凭据', `<div class="modal-grid" data-cred-note="留空表示不修改已保存的凭据">
        ${cloudField('s3', 'Access Key', input('backupAccessKey', { value: mask('backupAccessKey') }))}
        ${cloudField('s3', 'Secret Key', input('backupSecretKey', { type: 'password', value: mask('backupSecretKey') }))}
        ${cloudField('pbs cifs webdav sftp ftp', '用户名', input('backupUsername', { value: mask('backupUsername'), placeholder: 'WebDAV / SFTP / FTP' }))}
        ${cloudField('pbs cifs webdav sftp ftp', '密码', input('backupPassword', { type: 'password', value: mask('backupPassword') }))}
        ${cloudField('sftp', '私钥', area('backupPrivateKey', '', mask('backupPrivateKey'), false))}
        ${cloudField('sftp', '私钥口令', input('backupPassphrase', { type: 'password', value: mask('backupPassphrase') }))}
        </div>`)}
      </div>
      <details class="wizard-advanced" data-cloud-advanced>
        <summary>高级选项</summary>
        <div class="modal-grid">
        ${cloudField('sftp ftp', '端口', input('cloudPort', { type: 'number', value: cloud.port || 0, min: 0, max: 65535 }))}
        ${cloudField('s3', '区域', input('cloudRegion', { value: cloud.region || 'us-east-1' }))}
        ${cloudField('s3', '对象前缀', input('cloudPrefix', { value: cloud.prefix || '', placeholder: 'idc/backups' }))}
        ${field('分片大小 (MB)', input('chunkSizeMB', { type: 'number', value: backup.chunkSizeMB || 16, min: 1, max: 1024 }))}
        ${field('压缩算法', select('compression', [['zstd','zstd'],['lzo','lzo'],['gzip','gzip']], backup.compression || 'zstd'))}
        </div>
        <div class="wizard-checks">
        <label class="check switch-check"><input type="checkbox" name="cloudForcePathStyle" ${cloud.forcePathStyle !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>S3 使用路径风格</span></label>
        <label class="check switch-check"><input type="checkbox" name="cloudInsecure" ${cloud.insecure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>跳过 TLS / SSH 证书校验</span></label>
        <label class="check switch-check"><input type="checkbox" name="cloudSecure" ${cloud.secure ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>FTP 使用 FTPS</span></label>
        <label class="check switch-check"><input type="checkbox" name="keepLocalAfterUpload" ${backup.keepLocalAfterUpload ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>上传后保留本地副本</span></label>
        </div>
      </details>
      <div class="storage-test" data-storage-test hidden>
        ${btn('测试连接', 'secondary', 'data-test-backup-storage-config', 'pulse')}
        <div data-storage-test-result role="status" aria-atomic="true" hidden></div>
      </div>
      <div class="modal-grid">
        ${explicitLimitField('maxSnapshotsPerInstance', '快照上限', backup.maxSnapshotsPerInstance, { inherit: true, max: 1000, inheritLabel: '不提供默认配额' })}
        ${explicitLimitField('maxBackupsPerInstance', '备份上限', backup.maxBackupsPerInstance, { inherit: true, max: 1000, inheritLabel: '不提供默认配额' })}
        ${field('实例销毁后的备份', select('deleteCloudBackupsOnDestroy', [['','跟随全局'],['true','删除'],['false','保留']], backup.deleteCloudBackupsOnDestroy == null ? '' : String(backup.deleteCloudBackupsOnDestroy)))}
      </div>
    </section>

    <section class="wizard-pane" data-wizard-pane="5" hidden>
      ${fieldGroup('资源容量与超开配置', `<div class="modal-grid">
        ${field('CPU 基数', input('cpuBase', { type: 'number', value: cap.cpuBase ?? 0, min: 0 }))}
        ${field('CPU 超开比', input('cpuOvercommit', { type: 'number', value: cap.cpuOvercommit ?? 1, min: 1, max: 10, step: 0.1 }))}
        ${field('内存基数 (MB)', input('memMbBase', { type: 'number', value: cap.memMbBase ?? 0, min: 0 }))}
        ${field('内存超开比', input('memOvercommit', { type: 'number', value: cap.memOvercommit ?? 1, min: 1, max: 10, step: 0.1 }))}
        ${field('磁盘基数 (GB)', input('diskGbBase', { type: 'number', value: cap.diskGbBase ?? 0, min: 0 }))}
      </div>`)}
      ${fieldGroup('可用性监控', `<div class="modal-grid">
        ${field('公开可用性监控', overrideSelect('availabilityProbe', existing?.availabilityProbe, '跟随全局'))}
      </div>`)}
      <label class="check switch-check"><input type="checkbox" name="enabled" ${existing?.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用此计算节点</span></label>
    </section>
  `, existing ? '保存当前分区' : '完成创建', async (values, form, submitter) => {
    const section = existing && submitter !== saveAllBtn ? steps[currentStep][0] : null;
    saveStatus.textContent = '';
    if (section) {
      if (section === 'capacity' && values.enabled === 'on' && existing.driverType === 'pve' && !existing.pve?.endpoint) {
        throw new Error(t('请先在「基础与 PVE」保存 PVE 地址，或保存全部分区。'));
      }
      if (!validatePane(currentStep)) return false;
    } else {
      const throughSsh = values.pveAccessMethod === 'ssh' || values.ikuaiAccessMethod === 'ssh';
      if (!sshEnabled.checked && (throughSsh || uploadRequiresSsh(values.storageMode, false))) {
        showConfigError(sshEnabled, t('请先启用节点 SSH'), revealStep);
        return false;
      }
    }
    const body = readNodeSettings(values, form, backupSwitches, section);
    if (!existing) body.id = values.id;
    if (section && !existing.ssh?.enabled && (body.pve?.proxyViaSsh || body.ikuai?.proxyViaSsh || body.backup?.storageMode === 'local_staging_cloud')) {
      throw new Error(t('请先在「节点 SSH」启用并保存，或保存全部分区。'));
    }
    const submitted = section && snapshot(currentStep);
    let savedNode;
    form.inert = true;
    try {
      savedNode = await api(existing ? '/admin/compute-nodes/' + existing.id : '/admin/compute-nodes', existing ? 'PATCH' : 'POST', body);
    } catch (error) {
      form.inert = false;
      if ((!section || section === 'backup') && showBackupCredentialError(error)) return false;
      throw error;
    }
    form.inert = false;
    if (section) {
      existing = savedNode;
      saved = existing.savedCredentials || {};
      if (section === 'network') {
        savedWanInterface = existing.ikuai.wanInterface;
        explicitWan = true;
      }
      for (const el of controlsByPane[currentStep]) {
        if (NODE_SECRET_KEYS.has(el.name)) el.value = mask(el.name);
      }
      syncConditional();
      baseline[currentStep] = submitted;
      persistDraft();
      saveStatus.textContent = t('当前分区已保存');
      await rerender({ preserveScroll: true });
      return;
    }
    clearNodeWizardDraft(existing?.id);
    dialog.close();
    flash(existing ? '计算节点已保存' : '计算节点已创建');
    await rerender();
    if (!existing && savedNode?.id) {
      const createdId = savedNode.id;
      modal(`节点 ${createdId} 已创建`, alertBox(`计算节点「${e(savedNode.name || createdId)}」创建成功。建议立即进入「模板与组件」导入系统模板、设定默认模板并启用救援镜像。`) + zPanel([
        ['节点编号', `<code>${e(createdId)}</code>`],
        ['PVE 地址', e(savedNode.pve?.endpoint || '—')],
        ['默认网桥 / 存储', e(`${savedNode.pve?.bridge || 'vmbr0'} / ${savedNode.pve?.storage || 'local-lvm'}`)],
      ]), '进入模板与组件', async () => {
        dialog.close();
        await nodeComponentsModal(createdId);
      }, { draft: false });
      const skipBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
      if (skipBtn) skipBtn.textContent = '稍后配置';
    }
  }, { draft: false });

  dialog.classList.add('wizard-dialog');
  const form = dialog.querySelector('form');
  form.classList.add('node-editor');
  const content = form.querySelector('.modal-content');
  content.before(form.querySelector('.wizard-steps'));
  const footer = form.querySelector('.modal-footer');
  setNodeVmPreferences(form, p.vmPreferences || preset);
  const submitBtn = footer.querySelector('[type="submit"]');
  const cancelBtn = footer.querySelector('[data-close-dialog]');
  const saveStatus = document.createElement('span');
  saveStatus.className = 'node-save-status positive';
  saveStatus.setAttribute('role', 'status');
  let saveAllBtn, prevBtn, nextBtn;
  if (existing) {
    cancelBtn.textContent = t('关闭窗口');
    submitBtn.formNoValidate = true;
    saveAllBtn = document.createElement('button');
    saveAllBtn.type = 'submit';
    saveAllBtn.className = 'btn secondary node-save-all';
    saveAllBtn.textContent = t('保存全部并关闭');
    footer.prepend(saveStatus);
    // 默认提交（包括回车）只保存当前分区。
    footer.append(saveAllBtn);
  } else {
    prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'btn secondary';
    prevBtn.textContent = '上一步';
    nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'btn primary';
    nextBtn.textContent = '下一步';
    footer.insertBefore(prevBtn, submitBtn);
    footer.insertBefore(nextBtn, submitBtn);
  }

  const panes = [...form.querySelectorAll('[data-wizard-pane]')];
  const stepBtns = [...form.querySelectorAll('[data-wizard-step]')];

  const validatePane = idx => {
    if (!existing && steps[idx][0] === 'backup' && uploadRequiresSsh(storageMode.value, sshEnabled.checked)) {
      showConfigError(sshEnabled, t('通用协议上传需要启用节点 SSH'), revealStep);
      return false;
    }
    for (const inputEl of controlsByPane[idx]) {
      if (!inputEl.willValidate || inputEl.closest('[hidden]')) continue;
      if (existing && inputEl.name === 'pveEndpoint') {
        // 单独保存连接时，容量分区尚未提交的启用开关不能改变地址校验。
        if (form.elements.driverType.value !== 'pve' || (!existing.enabled && form.elements.pveAccessMethod.value !== 'ssh')) continue;
        if (!inputEl.value.trim()) {
          showConfigError(inputEl, t('请填写此配置项'), revealStep);
          return false;
        }
      }
      if (!inputEl.validity.valid) {
        showConfigError(inputEl, inputEl.validity.valueMissing ? t('请填写此配置项') : inputEl.validationMessage, revealStep);
        return false;
      }
    }
    return true;
  };

  const draftKeyId = existing?.id;
  const controlsByPane = panes.map(pane => [...pane.querySelectorAll('[name]')]);
  const snapshot = idx => Object.fromEntries(controlsByPane[idx]
    .filter(el => !NODE_SECRET_KEYS.has(el.name))
    .map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
  const persistDraft = () => {
    const values = {};
    let dirty = false;
    for (const [idx, controls] of controlsByPane.entries()) {
      const changes = Object.entries(snapshot(idx)).filter(([key, value]) => baseline[idx][key] !== value);
      const changed = changes.length > 0 || controls.some(el => NODE_SECRET_KEYS.has(el.name) && el.value && el.value !== SAVED_SECRET_MASK);
      stepBtns[idx].classList.toggle('is-dirty', changed);
      stepBtns[idx].title = changed ? t('未保存') : '';
      dirty ||= changed;
      Object.assign(values, Object.fromEntries(changes));
    }
    resetDraftBtn.hidden = !dirty;
    if (!Object.keys(values).length) {
      clearNodeWizardDraft(draftKeyId);
      form.querySelector('.node-draft-notice')?.remove();
      return;
    }
    const wan = stepBtns[3].classList.contains('is-dirty') ? { explicitWan, autoPublicHost } : {};
    saveNodeWizardDraft(draftKeyId, { step: steps[currentStep][0], values, ...wan });
  };

  const resetDraftBtn = document.createElement('button');
  resetDraftBtn.type = 'button';
  resetDraftBtn.className = 'btn text-btn';
  resetDraftBtn.textContent = '清空草稿';
  resetDraftBtn.hidden = !draft;
  resetDraftBtn.addEventListener('click', () => {
    clearNodeWizardDraft(draftKeyId);
    dialog.close();
    nodeModal(existing, modernPreset);
    flash('已清空未保存草稿');
  });
  footer.insertBefore(resetDraftBtn, footer.firstChild);

  const setStep = (idx, save = true) => {
    clearConfigError(form);
    saveStatus.textContent = '';
    form.querySelector('.form-error').textContent = '';
    currentStep = Math.max(0, Math.min(steps.length - 1, idx));
    panes.forEach((pane, i) => { pane.hidden = i !== currentStep; });
    stepBtns.forEach((btnEl, i) => {
      btnEl.classList.toggle('is-active', i === currentStep);
      btnEl.setAttribute('aria-selected', String(i === currentStep));
    });
    content.scrollTop = 0;
    if (!existing) {
      prevBtn.hidden = currentStep === 0;
      nextBtn.hidden = currentStep === steps.length - 1;
      submitBtn.hidden = currentStep < steps.length - 1;
    }
    if (save) persistDraft();
    if (currentStep === 3) queueMicrotask(() => autoLoadWanInterfaces?.());
  };

  stepBtns.forEach(btnEl => btnEl.addEventListener('click', () => {
    const target = Number(btnEl.dataset.wizardStep);
    if (!existing && target > currentStep && !validatePane(currentStep)) return;
    setStep(target);
  }));
  prevBtn?.addEventListener('click', () => setStep(currentStep - 1));
  nextBtn?.addEventListener('click', () => { if (validatePane(currentStep)) setStep(currentStep + 1); });
  const revealStep = control => {
    const step = panes.indexOf(control.closest('[data-wizard-pane]'));
    if (step >= 0 && step !== currentStep) setStep(step, false);
  };
  const showBackupCredentialError = error => {
    const field = {
      SFTP_BACKUP_USERNAME_REQUIRED: 'backupUsername',
      SFTP_BACKUP_CREDENTIALS_REQUIRED: 'backupPassword',
      FTP_BACKUP_CREDENTIALS_REQUIRED: 'backupUsername',
    }[error.code];
    if (!field || form.elements[field]?.disabled !== false) return false;
    showConfigError(form.elements[field], t(error.message), revealStep);
    return true;
  };
  bindConfigErrors(form, revealStep);

  const storageMode = dialog.querySelector('[name="storageMode"]');
  const cloudProtocol = dialog.querySelector('[name="cloudProtocol"]');
  const storageTest = dialog.querySelector('[data-storage-test]');
  const storageTestResult = storageTest.querySelector('[data-storage-test-result]');
  const sshEnabled = dialog.querySelector('[name="sshEnabled"]');
  const sshFields = dialog.querySelector('[data-ssh-fields]');
  // 按所选的认证方式只显示对应的凭据输入框；隐藏的会被禁用，不会进入提交内容。
  const syncAuthFields = () => {
    const selected = { pve: form.elements.pveAuthMethod.value, ssh: form.elements.sshAuthType.value, ikuai: form.elements.ikuaiAuthMethod.value };
    for (const label of form.querySelectorAll('[data-auth]')) {
      const show = selected[label.dataset.auth] === label.dataset.authValue;
      label.hidden = !show;
      const control = label.querySelector('input, textarea');
      control.disabled = !show;
      if (label.dataset.auth === 'ssh') {
        control.disabled ||= !sshEnabled.checked;
        control.required = !control.disabled && control.name !== 'sshPassphrase' && !saved[control.name];
      } else if (control.name !== 'ikuaiUsername') {
        const hasAuth = label.dataset.auth === 'pve' ? existing?.hasPveAuth : existing?.hasIkuaiAuth;
        control.required = Boolean(hasAuth && !saved[control.name]);
      }
    }
    // 模拟模式不连接真实爱快，不需要任何凭据。
    const ikuaiMock = form.elements.ikuaiAuthMethod.value === 'mock';
    form.querySelector('[data-ikuai-wan]').disabled = ikuaiMock;
    form.elements.ikuaiAccessMethod.disabled = ikuaiMock;
    form.elements.pveAccessMethod.disabled = form.elements.driverType.value !== 'pve';
  };

  const syncConditional = () => {
    syncNodeVmPreferenceFields(form);
    const pveDriver = form.elements.driverType.value === 'pve';
    const managesDisks = pveDriver || existing?.driverType === 'pve';
    form.querySelector('[data-node-disk-io]').hidden = !managesDisks;
    syncDiskIoFields(form, managesDisks);
    syncDiskIoFields(form, managesDisks, 'dedicatedDiskIo');
    const storageHint = dialog.querySelector('[data-storage-hint]');
    const storageCloud = dialog.querySelector('[data-storage-cloud]');
    const cloudFields = dialog.querySelector('[data-cloud-fields]');
    if (storageMode && cloudProtocol) {
      syncNodeBackupFields(form, { storageMode, cloudProtocol, storageHint, storageCloud, cloudFields, storageTest, onSwitches: value => Object.assign(backupSwitches, value), translate: t });
    }
    syncAuthFields();
    const controls = form.elements;
    controls.pveEndpoint.required = pveDriver && (controls.enabled.checked || controls.pveAccessMethod.value === 'ssh');
    controls.ikuaiEndpoint.required = controls.ikuaiAuthMethod.value !== 'mock';
    if (sshEnabled && sshFields) {
      sshFields.hidden = !sshEnabled.checked;
      // 没有可信主机指纹时 SSH 连接会被直接拒绝，所以启用 SSH 后必须填写。
      for (const name of ['sshHost', 'sshUsername', 'sshHostKeyFingerprint']) form.elements[name].required = sshEnabled.checked;
    }
  };

  const ikuaiWanSelect = form.elements.ikuaiWanInterface;
  const ikuaiWanManual = form.querySelector('[data-ikuai-wan-manual]');
  const ikuaiWanName = form.elements.ikuaiWanInterfaceManual;
  const syncWanManual = () => {
    const manual = ikuaiWanSelect.value === '__manual__';
    ikuaiWanManual.hidden = !manual;
    ikuaiWanName.disabled = !manual;
    ikuaiWanName.required = manual;
  };
  // 先记录服务端初值。草稿只保存改动过的非凭据字段，单区保存后仅替换对应的基准。
  syncConditional();
  syncWanManual();
  const baseline = panes.map((_, idx) => snapshot(idx));
  if (draft?.values) {
    for (const el of form.elements) {
      if (!el.name || NODE_SECRET_KEYS.has(el.name) || !Object.hasOwn(draft.values, el.name)) continue;
      if (el.type === 'checkbox') el.checked = Boolean(draft.values[el.name]);
      // 草稿不保留凭据，旧版节点的认证方式也需要重新确认，避免恢复「Token」默认值时清掉旧密码。
      else if (el.name !== 'pveAuthMethod' || !keepPveAuth) el.value = String(draft.values[el.name] ?? '');
    }
    if (!Object.hasOwn(draft.values, 'ikuaiAccessMethod') && Object.hasOwn(draft.values, 'ikuaiProxyViaSsh')) {
      form.elements.ikuaiAccessMethod.value = draft.values.ikuaiProxyViaSsh ? 'ssh' : 'direct';
    }
    if (!ikuaiWanSelect.value && draft.values.ikuaiWanInterface) {
      ikuaiWanSelect.value = '__manual__';
      ikuaiWanName.value = draft.values.ikuaiWanInterface;
    }
    const tip = document.createElement('span');
    tip.className = 'badge warning node-draft-notice';
    tip.textContent = '已恢复草稿，密码和密钥需重新确认';
    content.prepend(tip);
  }
  bindExplicitLimitFields(form);

  let storageTestRevision = 0;
  const onWizardInput = () => {
    saveStatus.textContent = '';
    persistDraft();
    storageTestRevision++;
    storageTestResult.hidden = true;
    storageTestResult.textContent = '';
  };
  form.addEventListener('input', onWizardInput);
  form.addEventListener('change', onWizardInput);

  form.querySelector('[data-test-backup-storage-config]')?.addEventListener('click', ev => runAction(ev.currentTarget, async () => {
    storageTestResult.hidden = true;
    storageTestResult.textContent = '';
    if (!validatePane(currentStep)) return;
    const revision = storageTestRevision;
    const values = Object.fromEntries(new FormData(form));
    const credential = name => nodeWizardCredential(values, name);
    const staged = values.storageMode === 'local_staging_cloud';
    const result = await api('/admin/compute-nodes/backup-storage/test-config', 'POST', {
      nodeId: existing?.id, driverType: values.driverType,
      backup: readNodeBackup(values, backupSwitches),
      ...(staged ? {
        ...readNodeSshConnection(values),
        backupAccessKey: credential('backupAccessKey'), backupSecretKey: credential('backupSecretKey'),
        backupUsername: credential('backupUsername'), backupPassword: credential('backupPassword'),
        backupPrivateKey: credential('backupPrivateKey'), backupPassphrase: credential('backupPassphrase'),
      } : readNodePveConnection(values)),
    }).catch(error => ({ ok: false, code: error.code, message: error.message }));
    if (storageTestRevision !== revision) return;
    if (!result.ok && showBackupCredentialError(result)) return;
    storageTestResult.className = result.ok ? 'alert positive' : 'alert error';
    storageTestResult.innerHTML = icon(result.ok ? 'check' : 'info')
      + '<span class="notice-content">' + e(backupTestMessage(result, values.cloudProtocol)) + '</span>';
    storageTestResult.hidden = false;
  }, t('正在测试连接…')));

  storageMode?.addEventListener('change', syncConditional);
  cloudProtocol?.addEventListener('change', syncConditional);
  sshEnabled?.addEventListener('change', syncConditional);
  for (const name of ['driverType', 'enabled', 'pveAccessMethod', 'pveAuthMethod', 'sshAuthType', 'ikuaiAuthMethod']) {
    form.elements[name].addEventListener('change', syncConditional);
  }
  form.elements.diskIoMode.addEventListener('change', syncConditional);
  form.elements.dedicatedDiskIoMode.addEventListener('change', syncConditional);
  for (const name of ['vpBios', 'vpKvm', 'vpCpuType', 'vpVga', 'vpScsihw', 'vpOnboot', 'vpBalloon', 'vpHotplugMode', 'vpNetModel', 'vpCache']) {
    form.elements[name].addEventListener('change', syncConditional);
  }
  form.querySelector('[data-vm-pref-preset]').addEventListener('click', () => {
    setNodeVmPreferences(form, preset);
    syncConditional();
    onWizardInput();
    flash('已应用现代预设，安全启动默认关闭');
  });
  syncConditional();
  syncWanManual();
  // Older drafts stored the tab index before the SSH and network steps were swapped.
  const draftStep = Number.isInteger(draft?.step)
    ? (draft.step === 2 ? 3 : draft.step === 3 ? 2 : draft.step)
    : steps.findIndex(([key]) => key === draft?.step);
  setStep(draftStep, Boolean(draft));

  let ikuaiWanInterfaces = [];
  let wanProbeRevision = 0;
  let wanProbeAttempted = -1;
  const wanProbeButton = form.querySelector('[data-ikuai-wan]');
  const wanStatus = form.querySelector('[data-ikuai-wan-status]');
  const publicHost = form.elements.ikuaiPublicHost;
  const currentWan = () => ikuaiWanSelect.value === '__manual__' ? ikuaiWanName.value : ikuaiWanSelect.value;
  const replaceWanOptions = options => {
    const manualOption = ['__manual__', '手动填写接口名…'];
    ikuaiWanSelect.replaceChildren(...[...options, manualOption].map(([value, label]) => new Option(t(label), value)));
  };
  const syncWanStatus = () => {
    const missing = ikuaiWanInterfaces.length > 0 && !publicHost.value.trim();
    wanStatus.hidden = !missing;
    wanStatus.textContent = missing ? t('所选 WAN 未返回公网 IPv4，请手动填写公网入口。') : '';
  };
  publicHost.addEventListener('input', () => {
    autoPublicHost = '';
    syncWanStatus();
  });
  const syncWanSelection = () => {
    syncWanManual();
    const picked = ikuaiWanInterfaces.find(item => item.name === ikuaiWanSelect.value);
    if (!publicHost.value || publicHost.value === autoPublicHost) {
      autoPublicHost = picked?.enabled ? picked.publicAddress || '' : '';
      publicHost.value = autoPublicHost;
    }
    syncWanStatus();
    persistDraft();
  };
  const resetWanProbe = () => {
    const current = currentWan();
    wanProbeRevision++;
    ikuaiWanInterfaces = [];
    replaceWanOptions([[savedWanInterface, `${savedWanInterface}（当前保存的接口）`]]);
    if (explicitWan && current !== savedWanInterface) {
      ikuaiWanSelect.value = '__manual__';
      ikuaiWanName.value = current;
    } else {
      ikuaiWanSelect.value = savedWanInterface;
    }
    syncWanSelection();
  };
  ikuaiWanSelect.addEventListener('change', () => { explicitWan = true; syncWanSelection(); });
  wanProbeButton.addEventListener('click', (ev) => runAction(ev.currentTarget, async () => {
    const revision = wanProbeRevision;
    wanProbeAttempted = revision;
    const values = Object.fromEntries(new FormData(form));
    const credential = name => nodeWizardCredential(values, name);
    const authMethod = values.ikuaiAuthMethod;
    const proxyViaSsh = values.ikuaiAccessMethod === 'ssh';
    const stillCurrent = () => revision === wanProbeRevision && form.isConnected && dialog.open;
    const result = await api('/admin/compute-nodes/ikuai/wan-interfaces', 'POST', {
      endpoint: form.elements.ikuaiEndpoint.value.trim(),
      authMethod,
      ...(authMethod === 'token' ? { apiToken: credential('ikuaiToken') }
        : { username: credential('ikuaiUsername'), password: credential('ikuaiPassword') }),
      tlsInsecure: form.elements.ikuaiTlsInsecure.checked,
      proxyViaSsh,
      ...(existing ? { nodeId: existing.id } : {}),
      ...(proxyViaSsh ? readNodeSshConnection(values) : {}),
    }).catch(error => {
      if (stillCurrent()) throw error;
    });
    if (!stillCurrent()) return;
    const { interfaces } = result;
    const current = currentWan();
    const picked = (explicitWan && interfaces.find(item => item.name === current))
      || interfaces.find(item => item.enabled && item.publicAddress) || interfaces.find(item => item.enabled) || interfaces[0];
    ikuaiWanInterfaces = interfaces;
    const options = interfaces.map(item => [item.name, `${item.name}${item.address ? ' · ' + item.address : ''}${item.enabled ? '' : '（未启用）'}`]);
    replaceWanOptions(options);
    const manual = explicitWan && !interfaces.some(item => item.name === current);
    ikuaiWanSelect.value = manual ? '__manual__' : picked.name;
    if (manual) ikuaiWanName.value = current;
    syncWanSelection();
    flash(`已读取 ${interfaces.length} 个 WAN 口，已选择 ${(manual ? current : picked.name) || t('手动填写接口名…')}`);
  }, '正在读取…').finally(() => autoLoadWanInterfaces()));
  autoLoadWanInterfaces = () => {
    if (!form.isConnected || !dialog.open || wanProbeAttempted === wanProbeRevision || wanProbeButton.disabled || currentStep !== 3) return;
    const values = Object.fromEntries(new FormData(form));
    const method = values.ikuaiAuthMethod;
    const credentialReady = method === 'token'
      ? Boolean(existing?.savedCredentials?.ikuaiToken || nodeWizardCredential(values, 'ikuaiToken'))
      : method === 'password'
        ? Boolean(existing?.savedCredentials?.ikuaiPassword || nodeWizardCredential(values, 'ikuaiPassword'))
        : false;
    if (!form.elements.ikuaiEndpoint.value.trim() || !credentialReady) return;
    wanProbeButton.click();
  };
  form.addEventListener('change', event => {
    const name = event.target?.name;
    if (!['ikuaiEndpoint', 'ikuaiAccessMethod', 'ikuaiAuthMethod', 'ikuaiToken', 'ikuaiUsername', 'ikuaiPassword', 'ikuaiTlsInsecure'].includes(name)
      && !(name?.startsWith('ssh') && form.elements.ikuaiAccessMethod.value === 'ssh')) return;
    resetWanProbe();
    autoLoadWanInterfaces();
  });
  if (draftStep === 3) autoLoadWanInterfaces();
  form.querySelector('[data-ssh-host-key]')?.addEventListener('click', (ev) => runAction(ev.currentTarget, async () => {
    const { fingerprint } = await api('/admin/compute-nodes/ssh/host-key', 'POST', {
      host: form.elements.sshHost.value.trim(), port: Number(form.elements.sshPort.value || 22),
    });
    form.elements.sshHostKeyFingerprint.value = fingerprint;
    if (form.elements.ikuaiAccessMethod.value === 'ssh') resetWanProbe();
    persistDraft();
    flash('已读取宿主机 SSH 主机指纹');
  }, '正在读取…'));

  form.querySelector('[data-node-autofill]')?.addEventListener('click', (ev) => runAction(ev.currentTarget, async () => {
    const values = Object.fromEntries(new FormData(form));
    const d = await api('/admin/compute-nodes/discover', 'POST', {
      ...(existing ? { nodeId: existing.id } : { id: values.id?.trim() || 'probe-preview' }),
      name: values.name?.trim() || existing?.name || 'probe',
      driverType: values.driverType || existing?.driverType || 'pve',
      ...readNodePveConnection(values),
    });
    const nets = (d.networks || []).filter(n => ['bridge', 'OVSBridge', 'vnet'].includes(String(n.type || '')) || /^vmbr\d+/i.test(String(n.iface || '')));
    const stores = (d.storage || []).filter(s => s.active !== false);
    const cpuCount = Number(d.status?.cpuinfo?.cpus || 0);
    const memMB = Math.floor(Number(d.status?.memory?.total || 0) / 1024 ** 2);
    const curStore = form.elements.pveStorage?.value || '';
    const matchedStore = stores.find(s => s.storage === curStore) || stores.find(s => /lvm|zfs|ceph|rbd/i.test(s.type)) || stores[0];
    const diskGB = Math.floor(Number(matchedStore?.total || 0) / 1024 ** 3);
    if (d.node && form.elements.pveNodeName) form.elements.pveNodeName.value = d.node;
    if (matchedStore?.storage && form.elements.pveStorage && (!curStore || !existing)) form.elements.pveStorage.value = matchedStore.storage;
    if (nets[0]?.iface && form.elements.pveBridge && (!form.elements.pveBridge.value || !existing)) form.elements.pveBridge.value = nets[0].iface;
    if (cpuCount > 0 && form.elements.cpuBase) form.elements.cpuBase.value = String(cpuCount);
    if (memMB > 0 && form.elements.memMbBase) form.elements.memMbBase.value = String(memMB);
    if (diskGB > 0 && form.elements.diskGbBase) form.elements.diskGbBase.value = String(diskGB);
    if (nets.length && form.elements.pveBridge) form.elements.pveBridge.setAttribute('title', '可用网桥: ' + nets.map(n => n.iface).join(', '));
    if (stores.length && form.elements.pveStorage) form.elements.pveStorage.setAttribute('title', '可用存储: ' + stores.map(s => s.storage).join(', '));
    persistDraft();
    flash('已获取：节点 ' + d.node + ' · 网桥 ' + (nets.map(n => n.iface).join('/') || '—') + ' · 存储 ' + (stores.map(s => s.storage).join('/') || '—') + ' · ' + cpuCount + 'C/' + Math.round(memMB / 1024) + 'G/' + diskGB + 'G');
  }, '探测中...'));
}
export async function ipImportModalWithPool(defaultPool, onSaved, nodes = []) {
  if (!nodes.length) throw new Error('请先添加计算节点');
  const currentNode = selectedIpPoolNode();
  const importNode = nodes.find(node => node.id === currentNode) || nodes[0];
  modal(defaultPool === 'ipv6' ? '导入 IPv6 地址库' : '导入 IP 地址', `
    <div class="modal-grid">
      ${field('节点', select('nodeId', nodes.map(node => [node.id, node.id + ' · ' + node.name]), importNode.id))}
      ${field('池类型', select('poolType', [['nat','NAT 私网 (IPv4)'],['public','独立公网 (IPv4)'],['ipv6','IPv6 公网地址库']], defaultPool))}
      ${field('网关', input('gateway', { placeholder: '192.168.9.1 或 240e::1' }))}
      ${field('前缀长度', input('prefix', { type: 'number', value: defaultPool === 'ipv6' ? 64 : 24, min: 1, max: 128 }))}
      ${field('网桥覆盖', input('bridgeOverride', { placeholder: '留空使用节点绑定网桥' }))}
    </div>
    ${field('地址列表', area('addresses', '每行一个地址、范围或 CIDR，例如 192.168.9.200-192.168.9.220 或 240e::10-240e::50 或 240e:100::/120', '', true))}
  `, '导入', values => {
    const payload = { ...values, prefix: Number(values.prefix) };
    submitBackgroundTask(() => api('/admin/ip-addresses', 'POST', payload), {
      success: created => `已导入 ${created.length} 个 IP 地址`,
      failure: 'IP 地址导入失败，请检查地址池', refresh: onSaved,
    });
  });
  const poolSel = dialog.querySelector?.('[name="poolType"]');
  const prefixEl = dialog.querySelector?.('[name="prefix"]');
  poolSel?.addEventListener('change', () => {
    if (!prefixEl) return;
    if (poolSel.value === 'ipv6' && prefixEl.value === '24') prefixEl.value = '64';
    else if (poolSel.value !== 'ipv6' && prefixEl.value === '64') prefixEl.value = '24';
  });
}

export async function natRuleModal(trigger, onSaved, refresh) {
  const data = await api('/admin/compute-nodes');
  if (!trigger.isConnected) return;
  const nodes = data.nodes || [];
  if (!nodes.length) throw new Error('请先添加计算节点');
  modal('添加 NAT 规则', `
    <div class="nat-rule-editor">
      <div class="nat-rule-connection">
        ${field('节点', select('nodeId', nodes.map(node => [node.id, node.id + ' · ' + node.name]), nodes[0].id))}
        ${field('WAN 接口', input('wanInterface', { value: 'wan1', required: true }))}
        ${field('协议', select('protocol', [['tcp','TCP'],['udp','UDP'],['tcp+udp','TCP+UDP']], 'tcp'))}
      </div>
      <div class="nat-rule-mapping">
        <fieldset class="nat-rule-endpoint">
          <legend>公网入口</legend>
          ${field('公网 IP', input('publicIp', { required: true, placeholder: '203.0.113.1' }))}
          ${field('公网端口', input('publicPort', { type: 'number', min: 1, max: 65535, required: true, placeholder: '10022' }))}
        </fieldset>
        <span class="nat-rule-direction" aria-hidden="true">→</span>
        <fieldset class="nat-rule-endpoint">
          <legend>内网目标</legend>
          ${field('私网 IP', input('privateIp', { required: true, placeholder: '192.168.9.200' }))}
          ${field('私网端口', input('privatePort', { type: 'number', min: 1, max: 65535, value: 22, required: true }))}
        </fieldset>
      </div>
    </div>
  `, '创建', values => {
    const payload = { ...values, publicPort: Number(values.publicPort), privatePort: Number(values.privatePort) };
    submitBackgroundTask(async () => {
      try {
        return await api('/admin/nat-rules', 'POST', payload);
      } catch (error) {
        if (error.status >= 500) void refresh().catch(() => {});
        throw error;
      }
    }, { success: 'NAT 规则已创建', failure: 'NAT 规则创建失败，请检查节点状态', refresh: onSaved });
  });
}

export function userAdminModal(existing) {
  const u = existing || { name: '', username: '', email: '', role: 'customer', balance: 0, disabled: false, mustChangePassword: false };
  const roleOptions = [['customer', '普通用户'], ['admin', '管理员']];
  modal(existing ? `编辑用户 · #${u.id}` : '添加用户', `<div class="modal-grid">
    ${field('姓名', input('name', { value: u.name, required: true, maxlength: 60, placeholder: '张三' }))}
    ${field('用户名', input('username', { value: u.username || '', minlength: 3, maxlength: 32, placeholder: '3-32位字母数字或._-' }))}
    ${field('邮箱', input('email', { type: 'email', value: u.email || '', maxlength: 254, placeholder: 'user@example.com' }))}
    ${field(existing ? '重置密码（留空不改）' : '登录密码（至少 12 位）', input('password', { type: 'password', minlength: 12, maxlength: 128, required: !existing, placeholder: existing ? '留空不修改' : '至少 12 位字符' }))}
    ${field('角色', select('role', roleOptions, u.role || 'customer'))}
    ${field('可用余额（元）', input('balanceYuan', { type: 'number', min: 0, step: 0.01, value: ((u.balance || 0) / 100).toFixed(2), placeholder: '0.00' }))}
  </div>
  <div class="wizard-checks">
    <label class="check switch-check"><input type="checkbox" name="disabled" ${u.disabled ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>禁用账户</span></label>
    <label class="check switch-check"><input type="checkbox" name="mustChangePassword" ${u.mustChangePassword ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>首次登录强制改密</span></label>
  </div>`, existing ? '保存' : '创建用户', async values => {
    const payload = {
      name: values.name,
      username: values.username || '',
      email: values.email || '',
      role: values.role,
      balance: values.balanceYuan === '' ? undefined : Math.round(Number(values.balanceYuan) * 100),
      disabled: values.disabled === 'on',
      mustChangePassword: values.mustChangePassword === 'on',
    };
    if (values.password) payload.password = values.password;
    await api(existing ? `/admin/users/${u.id}` : '/admin/users', existing ? 'PATCH' : 'POST', payload);
    dialog.close();
    flash(existing ? '用户信息已更新' : '用户已创建');
    await rerender();
  });
}
export function adjustBalanceModal(u) {
  let mode = 'add';
  const curCents = Number(u.balance || 0);
  const fmtCny = c => `¥${(Number(c || 0) / 100).toFixed(2)}`;
  const body = `
    <p class="muted" style="margin-bottom:8px">选择操作模式并输入金额</p>
    <p id="adj-preview" style="margin-bottom:14px;font-variant-numeric:tabular-nums">当前额度: <strong>${fmtCny(curCents)}</strong> +¥0.00 = <strong>${fmtCny(curCents)}</strong></p>
    <div class="z-modal-field">
      <span class="z-modal-label">模式</span>
      <div class="option-row" role="group" aria-label="调账模式">
        ${btn('添加', 'option selected', 'data-adj-mode="add"')}
        ${btn('减少', 'option', 'data-adj-mode="subtract"')}
        ${btn('覆盖', 'option', 'data-adj-mode="set"')}
      </div>
    </div>
    ${field('金额 (CNY)', input('amountYuan', { type: 'number', min: 0, step: 0.01, required: true, placeholder: '输入金额（CNY）' }))}
    ${field('备注说明（选填）', input('note', { maxlength: 200, placeholder: '例如：线下转账调账 / 活动赠送' }))}
  `;
  modal(`调整额度 · ${u.username || u.name} (#${u.id})`, body, '确认', async values => {
    const rawAmt = Number(values.amountYuan);
    if (!Number.isFinite(rawAmt) || rawAmt < 0 || (mode !== 'set' && rawAmt <= 0)) {
      throw new Error(mode === 'set' ? '请输入有效的非负金额' : '请输入大于 0 的金额');
    }
    const amountCents = Math.round(rawAmt * 100);
    await api(`/admin/users/${u.id}/adjust-balance`, 'POST', { mode, amount: amountCents, note: values.note || '' });
    dialog.close();
    flash('用户额度已更新');
    await rerender();
  }, { draft: false });

  const amtInput = dialog.querySelector('[name="amountYuan"]');
  const preview = dialog.querySelector('#adj-preview');
  const updatePreview = () => {
    const raw = Number(amtInput?.value || 0);
    const cents = Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) : 0;
    const next = mode === 'add' ? curCents + cents : mode === 'subtract' ? Math.max(0, curCents - cents) : cents;
    const opSign = mode === 'add' ? `+${fmtCny(cents)}` : mode === 'subtract' ? `-${fmtCny(cents)}` : `→ ${fmtCny(cents)}`;
    if (preview) preview.innerHTML = `当前额度: <strong>${fmtCny(curCents)}</strong> ${opSign} = <strong>${fmtCny(next)}</strong>`;
  };
  dialog.querySelectorAll('[data-adj-mode]').forEach(b => b.addEventListener('click', () => {
    mode = b.dataset.adjMode;
    dialog.querySelectorAll('[data-adj-mode]').forEach(x => x.classList.toggle('selected', x.dataset.adjMode === mode));
    updatePreview();
  }));
  amtInput?.addEventListener('input', updatePreview);
}

export async function userDetailModal(userId) {
  const u = await api(`/admin/users/${userId}`);
  const bindings = u.oauthBindings || {};
  const roField = (label, val) => `<div class="z-ro-field"><span>${e(label)}</span><div class="z-ro-box">${e(val || '-')}</div></div>`;
  const bindText = (provider, fallback = '') => {
    const b = bindings[provider];
    if (b?.id) return b.username ? `${b.id} (${b.username})` : String(b.id);
    return fallback || '-';
  };
  const roleLabel = role => role === 'admin' ? '管理员' : '普通用户';
  const body = `
    <div class="z-user-detail-head">
      <div>
        <strong>${e(u.username || u.name)}</strong> <span class="muted">#${u.id}</span>
        <div class="muted" style="margin-top:2px">${e(roleLabel(u.role))} · ${u.disabled ? '已禁用' : '已启用'} · 实例 ${u.stats?.instances ?? 0} · 订单 ${u.stats?.orders ?? 0}</div>
      </div>
      <div class="action-row" style="margin-top:0">
        ${btn('名下虚拟机', 'secondary', 'data-ud-vms', 'server')}
        ${btn('调整额度', 'primary', 'data-ud-adjust')}
        ${btn('编辑资料', 'secondary', 'data-ud-edit')}
      </div>
    </div>
    <div class="z-ro-grid">
      ${roField('可用余额', formatMoney(u.balance))}
      ${roField('姓名', u.name)}
      ${roField('用户名', u.username || '-')}
      ${roField('注册时间', date(u.createdAt))}
    </div>
    <div class="section-label">绑定信息</div>
    <p class="muted" style="margin-bottom:10px">第三方账户绑定（只读，由用户在“安全与访问”中管理）</p>
    <div class="z-ro-stack">
      ${roField('GitHub ID', bindText('github'))}
      ${roField('Discord ID', bindText('discord'))}
      ${roField('OIDC ID', bindText('oidc'))}
      ${roField('WeChat ID', bindText('wechat'))}
      ${roField('LinuxDO ID', bindText('linuxdo'))}
      ${roField('邮箱', u.email || '-')}
      ${roField('Telegram ID', bindText('telegram', u.telegram))}
    </div>
    ${u.transactions?.length ? '<div class="section-label" style="margin-top:16px">近期余额变动</div><div id="user-transactions"></div>' : ''}
  `;
  modal(`用户详情 · ${u.username || u.name}`, body, '关闭', async () => dialog.close(), { draft: false });
  dialog.classList.add('wizard-dialog');
  const transactions = dialog.querySelector('#user-transactions');
  if (transactions) attachTable(transactions, {
    simple: true,
    columns: ['时间', '类型', '金额', '余额', '说明'],
    rows: u.transactions.map(tx => record(tx, [
      date(tx.createdAt), e(tx.type), (tx.amount >= 0 ? '+' : '') + formatMoney(tx.amount),
      formatMoney(tx.balance), e(tx.note || '—'),
    ])),
  });
  dialog.querySelector('[data-ud-vms]')?.addEventListener('click', async () => {
    dialog.close();
    await goTo(userVmsPath(u.id));
  });
  dialog.querySelector('[data-ud-adjust]')?.addEventListener('click', () => adjustBalanceModal(u));
  dialog.querySelector('[data-ud-edit]')?.addEventListener('click', () => userAdminModal(u));
}

export function resourceLimitsButton(nodeId, vmid, name, instanceId = '', style = 'text-btn', title = '资源限制') {
  return btn(title, style, `data-resource-limits="${e(nodeId)}:${e(vmid)}" data-resource-limits-name="${e(name)}" data-resource-limits-instance="${e(instanceId)}"`);
}

export async function adminResourceLimitsModal(nodeId, vmid, name, trigger, instanceId) {
  const path = `/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}/resource-limits`;
  const diskPath = instanceId ? `/admin/instances/${encodeURIComponent(instanceId)}/disk-io` : null;
  const [state, disk] = await Promise.all([
    api(path),
    diskPath ? api(diskPath).then(state => ({ state }), error => ({ error })) : null,
  ]);
  if (trigger && !trigger.isConnected) return;

  const sources = { product: '商品', node: '节点', override: '实例覆盖', plan: '套餐', preset: '系统预设', default: 'PVE 默认', unset: '未配置' };
  const source = key => sources[key] || sources.override;
  const label = (name, origin) => `${name}（${source(origin)}）`;
  const editPlan = Object.hasOwn(state, 'planBandwidthMbps') && state.nics.length > 0;
  let savedPlan = state.planBandwidthMbps;
  let savedNics = Object.fromEntries(state.nics.map(nic => [nic.slot, nic.bandwidthMbps]));
  let savedCpu = { cpuUnits: state.cpuUnits, cpuLimit: state.cpuLimit };
  const planField = editPlan ? field(label('套餐带宽（Mbps）', state.sources?.planBandwidth), input('planBandwidthMbps', {
    type: 'number', min: 1, max: NIC_BANDWIDTH_MAX_MBPS, step: 1, value: savedPlan ?? '',
  })) : '';
  const network = state.nics.length
    ? planField + `<div class="modal-grid">${state.nics.map(nic =>
      explicitLimitField(`bandwidth_${nic.slot}`, label(`${nic.slot}（Mbps）`, state.sources?.nics?.[nic.slot]),
        nic.bandwidthMbps, { min: 0.001, max: NIC_BANDWIDTH_MAX_MBPS, step: 0.001 })).join('')}</div>
      <div class="resource-bandwidth-summary">
        <output class="nic-bandwidth-total" data-resource-bandwidth-total></output>
        ${editPlan ? `<div class="resource-bandwidth-actions">
          ${state.nics.length > 1 ? btn('一键均分', 'secondary', 'data-resource-bandwidth-split') : ''}
          <label class="switch-check"><span>解除套餐上限</span><input type="checkbox" role="switch" name="exceedPlan"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
        </div>` : ''}
      </div>`
    : alertBox('虚拟机没有可设置带宽的网卡');
  const diskFields = disk?.state ? instanceDiskIoFields(disk.state, true)
    : disk?.error ? alertBox(e(t(disk.error.message)), 'warning') : alertBox('该实例没有可设置磁盘 I/O 的节点');
  const cpuFields = `<div class="modal-grid">
    ${field(label('CPU 权重', state.sources?.cpuUnits), input('cpuUnits', { type: 'number', min: 1, max: 10000, value: state.cpuUnits, required: true }))}
    ${explicitLimitField('cpuLimit', label('CPU 性能上限（核心）', state.sources?.cpuLimit), state.cpuLimit, { min: 0.01, max: 128, step: 0.01 })}
  </div>`;
  modal(t('资源限制 · {name}', { name }), fieldGroup('网络', network)
    + fieldGroup('CPU', cpuFields) + fieldGroup(label('磁盘 I/O', disk?.state?.source || 'unset'), diskFields),
  '保存', async values => {
    const plan = editPlan && values.planBandwidthMbps !== '' ? Number(values.planBandwidthMbps) : savedPlan;
    const allocation = Object.fromEntries(state.nics.map(({ slot }) => [slot, readExplicitLimit(values, `bandwidth_${slot}`)]));
    const planChanged = plan !== savedPlan;
    const nicsChanged = state.nics.some(({ slot }) => allocation[slot] !== savedNics[slot]);
    const exceedPlan = form.elements.exceedPlan?.checked === true;
    if (planChanged || nicsChanged) {
      if (state.planRequired && !(plan > 0)) {
        showConfigError(form.elements.planBandwidthMbps, t('请先填写套餐带宽'));
        return false;
      }
      const bounded = !exceedPlan && plan > 0;
      const problem = nicAllocationProblem(allocation, bounded ? plan : Infinity, { requirePositive: bounded });
      if (problem) {
        const first = state.nics.find(({ slot }) => allocation[slot] === 0) || state.nics[0];
        const key = `bandwidth_${first.slot}`;
        const control = form.elements[`${key}Mode`].value === 'unlimited' ? form.elements[`${key}Mode`] : form.elements[`${key}Value`];
        showConfigError(control, t(nicAllocationMessages[problem]));
        return false;
      }
    }
    const cpu = { cpuUnits: Number(values.cpuUnits), cpuLimit: readExplicitLimit(values, 'cpuLimit') };
    const patch = Object.fromEntries(Object.entries(cpu).filter(([key, value]) => value !== savedCpu[key]));
    if (planChanged) patch.planBandwidthMbps = plan;
    if (nicsChanged || planChanged) {
      patch.nics = Object.entries(allocation).filter(([slot, value]) => planChanged || value !== savedNics[slot])
        .map(([slot, bandwidthMbps]) => ({ slot, bandwidthMbps }));
      if (exceedPlan) patch.exceedPlan = true;
    }
    const result = Object.keys(patch).length ? await api(path, 'PATCH', patch) : null;
    if (result) {
      savedPlan = result.planBandwidthMbps;
      savedNics = Object.fromEntries(result.nics.map(nic => [nic.slot, nic.bandwidthMbps]));
      savedCpu = { cpuUnits: result.cpuUnits, cpuLimit: result.cpuLimit };
    }
    const diskLimits = disk?.state ? readDiskIoFields(values) : null;
    let diskResult;
    if (disk?.state && (diskLimits || values.diskIoMode === 'inherit')) {
      try {
        diskResult = await api(diskPath, 'PATCH', { limits: diskLimits });
      } catch (error) {
        if (!result) throw error;
        throw new Error(t('CPU 或带宽更改已保存。磁盘 I/O 保存失败：{error}', { error: t(error.message) }));
      }
    }
    dialog.close();
    if (diskResult) flashDiskIoResult(diskResult);
    else if (result) flash('资源限制已保存');
    if (result || diskResult) await rerender({ preserveScroll: true });
  }, { draft: false });
  const form = dialog.querySelector('form');
  bindExplicitLimitFields(form);
  bindConfigErrors(form);
  if (disk?.state) form.elements.diskIoMode.addEventListener('change', () => syncDiskIoFields(form));

  const bandwidthTotal = form.querySelector('[data-resource-bandwidth-total]');
  if (!bandwidthTotal) return;
  const planInput = form.elements.planBandwidthMbps;
  const fields = state.nics.map(({ slot }) => [slot, form.elements[`bandwidth_${slot}Mode`], form.elements[`bandwidth_${slot}Value`]]);
  const readAllocation = () => Object.fromEntries(fields.map(([slot, mode, value]) => [slot, mode.value === 'unlimited' ? 0 : Number(value.value)]));
  const updateTotal = () => {
    const allocation = readAllocation();
    const plan = Number(planInput?.value);
    const total = nicBandwidthTotal(allocation) / 1000;
    bandwidthTotal.textContent = plan > 0
      ? t('已分配 {total} / {plan} Mbps', { total, plan })
      : t('合计 {total} Mbps', { total });
    bandwidthTotal.classList.toggle('is-over-limit',
      plan > 0 && !form.elements.exceedPlan?.checked && Boolean(nicAllocationProblem(allocation, plan, { requirePositive: true })));
  };
  const splitEvenly = () => {
    const share = Math.floor(Number(planInput?.value) * 1000 / fields.length) / 1000;
    if (!planInput?.checkValidity() || share <= 0) {
      if (planInput) showConfigError(planInput, t('请先填写套餐带宽'));
      return;
    }
    for (const [, mode, value] of fields) {
      mode.value = 'limited';
      mode.dispatchEvent(new Event('change'));
      value.value = share;
    }
    updateTotal();
  };
  form.querySelector('[data-resource-bandwidth-split]')?.addEventListener('click', splitEvenly);
  planInput?.addEventListener('change', () => {
    const plan = Number(planInput.value);
    const current = readAllocation();
    if (plan > 0 && (Object.values(current).every(value => value === Math.floor(savedPlan * 1000 / fields.length) / 1000)
      || (!form.elements.exceedPlan.checked && nicAllocationProblem(current, plan, { requirePositive: true })))) splitEvenly();
  });
  form.addEventListener('input', updateTotal);
  updateTotal();
}

function instanceDiskIoFields(state, keepCurrent = false) {
  const label = { unmanaged: '平台未设置', applied: '节点已应用', pending: '待生效', unconfirmed: '未确认' };
  const describe = limits => {
    const [read, write, rd, wr] = diskIoSummary(limits);
    return limits ? `${read} / ${write} MiB/s · ${rd} / ${wr} IOPS` : '—';
  };
  return info([
    ['状态', e(label[state.status] || '未确认')], ['磁盘槽位', e(state.disks.join('、') || '—')],
    ['已保存策略（读 / 写）', e(describe(state.limits))],
    ['节点 / 商品当前默认（读 / 写）', e(describe(state.defaults))],
  ]) + diskIoFields(state.override, state.limits || state.defaults, '应用当前默认', 'diskIo', keepCurrent)
    + (state.status === 'pending' ? alertBox('配置已保存，完整关机再开机后生效') : '');
}

function flashDiskIoResult(result) {
  if (result.status === 'applied') flash('磁盘 I/O 限制已应用');
  else if (result.status === 'pending') flash('配置已保存，完整关机再开机后生效');
  else flash('策略已保存，但节点结果未确认，请重新打开核对', true);
}

export function adminInstanceEditModal(instance, path, { userScoped = false, products = [] } = {}) {
  if (instance.canEditClaim) return claimedInstanceEditModal(instance, path, products);
  const limitField = name => explicitLimitField(name, name === 'maxNatRules' ? '端口映射上限' : name === 'maxWebsites' ? '网站数量上限' : name === 'maxSnapshots' ? '快照上限' : '备份上限', instance[name], { inherit: true, max: 1000, inheritLabel: '跟随商品或节点' });
  const nat = (instance.networkMode || instance.product?.networkMode) !== 'dedicated';
  const canExtend = (instance.kind === 'cloud' || instance.pve?.vmid) && Number.isFinite(Date.parse(instance.expiresAt));
  const fields = [
    ...(userScoped ? [field('名称', input('name', { value: instance.name, required: true, maxlength: 120 })),
      field('备注', input('remark', { value: instance.remark || '', maxlength: 120 }))] : []),
    field('登记 IP（留空清除）', input('ip', { value: instance.ip, maxlength: 45 })),
    ...(nat ? [limitField('maxNatRules')] : []),
    limitField('maxWebsites'),
    limitField('maxSnapshots'),
    limitField('maxBackups'),
    ...(canExtend ? [field('延长有效期（天）', input('extendDays', { type: 'number', min: 1, max: 36500, step: 1, placeholder: '留空则不延期' }))] : []),
  ];
  modal(userScoped ? `修改虚拟机 · #${instance.id}` : '实例设置',
    info([['实例', e(instance.name)], ['模式', nat ? 'NAT 映射' : '独立公网'], ['当前有效期', expiryDate(instance.expiresAt)]])
      + `<div class="modal-grid">${fields.join('')}</div>`,
    '保存', async (values, form) => {
      const patch = { ...values };
      for (const key of ['maxNatRules', 'maxWebsites', 'maxSnapshots', 'maxBackups']) {
        if (Object.hasOwn(values, `${key}Mode`)) patch[key] = readExplicitLimit(values, key);
        delete patch[`${key}Mode`];
        delete patch[`${key}Value`];
      }
      for (const key of ['maxNatRules', 'maxWebsites', 'maxSnapshots', 'maxBackups']) {
        if (Object.hasOwn(values, key)) patch[key] = values[key] === '' ? null : Number(values[key]);
      }
      if (!instance.ip && !patch.ip) delete patch.ip;
      if (values.extendDays) patch.extendDays = Number(values.extendDays);
      else delete patch.extendDays;
      try {
        await api(path, 'PATCH', patch);
      } catch (error) {
        const field = {
          NAT_LIMIT_NOT_CONFIGURED: 'maxNatRulesMode',
          SNAPSHOT_LIMIT_NOT_CONFIGURED: 'maxSnapshotsMode',
          BACKUP_LIMIT_NOT_CONFIGURED: 'maxBackupsMode',
        }[error.code];
        if (!field || !form.elements[field]) throw error;
        showConfigError(form.elements[field], t(error.message));
        return false;
      }
      dialog.close();
      flash('虚拟机设置已保存');
      await rerender({ preserveScroll: true });
    }, { draftKey: path, draftExclude: ['extendDays'] });
  const form = dialog.querySelector('form');
  bindExplicitLimitFields(form);
  bindConfigErrors(form);
}

function claimEditSection(title, fields) {
  return `<fieldset class="claim-section"><legend>${e(title)}</legend><div class="claim-grid">${fields}</div></fieldset>`;
}

function claimEditToggle(name, label, checked) {
  return `<label class="check switch-check"><input type="checkbox" name="${name}"${checked ? ' checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>${e(label)}</span></label>`;
}

function claimedInstanceEditModal(instance, path, products) {
  const product = instance.product || {};
  const productChoices = products.filter(row => row.kind === 'cloud' && !legacyUpstreamProduct(row));
  if (instance.productId && !productChoices.some(row => row.id === instance.productId)) {
    productChoices.push({ id: instance.productId, name: product.name || '#' + instance.productId });
  }
  const dateValue = new Date(instance.expiresAt);
  const localExpiry = Number.isFinite(dateValue.getTime())
    ? new Date(+dateValue - dateValue.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  const moneyInput = (name, cents) => input(name, { type: 'number', min: 0, max: 1000000, step: 0.01, value: ((cents || 0) / 100).toFixed(2), required: true });
  const quotaFields = [
    ...((instance.networkMode || product.networkMode) !== 'dedicated' ? [['maxNatRules', '端口映射上限']] : []),
    ['maxWebsites', '网站数量上限'],
    ['maxSnapshots', '快照上限'], ['maxBackups', '备份上限'],
  ];
  const password = instance.hasInitialPassword ? '••••••••••••••••' : '';
  const trafficMax = Math.floor((Number.MAX_SAFE_INTEGER - (Number(instance.autoTrafficAddedBytes) || 0)) / 1024 ** 3);
  const detailPath = `${instancesLink(instance)}&owner=${instance.userId}`;
  modal('编辑认领资料', `<div class="claim-editor">
    ${info([['实例', e(`#${instance.id} · ${instance.name}`)], ['IPv4 / IPv6', e([instance.ipv4 || instance.ip, instance.ipv6].filter(Boolean).join(' / ') || '—')]])}
    ${claimEditSection('实例资料', field('名称', input('name', { value: instance.name, required: true, maxlength: 120 }))
      + field('备注', input('remark', { value: instance.remark, maxlength: 120 }))
      + claimEditToggle('deletionLocked', '开启销毁保护', instance.deletionLocked))}
    ${claimEditSection('商品与有效期', field('关联商品', select('productId', [['0', '不关联商品'], ...productChoices.map(row => [row.id, row.name])], instance.productId || 0))
      + field('续费月价（元）', moneyInput('monthlyPrice', instance.monthlyPrice))
      + field('有效期', select('expiryMode', [['fixed', '固定期限'], ['unlimited', '无限期']], localExpiry ? 'fixed' : 'unlimited'))
      + field('到期时间', input('expiresAt', { type: 'datetime-local', value: localExpiry })))}
    ${claimEditSection('配额与价格', explicitLimitField('traffic', '流量配额（GB）', product.traffic, { max: Math.max(trafficMax, Number(product.traffic) || 0) })
      + field('数据盘与系统盘扩容单价（元 / 100 GB）', moneyInput('dataDiskUnitPrice', product.addonPrices?.dataDisk))
      + quotaFields.map(([name, label]) => explicitLimitField(name, label, instance[name], { inherit: true, max: 1000, inheritLabel: '跟随商品或节点' })).join(''))}
    ${claimEditSection('系统与登录凭据', field('操作系统名称（选填）', input('image', { value: instance.image, maxlength: 80 }))
      + field('登录用户名', input('initialUser', { value: instance.initialUser || 'root', maxlength: 64, required: true }))
      + field('当前虚拟机密码（选填）', input('currentPassword', { type: 'password', value: password, maxlength: 1024, autocomplete: 'new-password',
        title: '更新平台保存的登录凭据' })))}
    <div class="action-row">
      ${instance.resourceLimitsTarget ? btn('编辑资源限制', 'secondary', 'data-claim-edit-resources', 'cog') : ''}
      ${link(detailPath + '&tab=network', '网络与安全', 'secondary', 'transfer')}
      ${link(detailPath + '&tab=disks', '硬盘', 'secondary', 'server')}
    </div>
  </div>`, '保存', async (values, form) => {
    const claim = {};
    const patch = {};
    const productId = Number(values.productId);
    const monthlyPrice = productId ? Math.round(Number(values.monthlyPrice) * 100) : 0;
    const traffic = readExplicitLimit(values, 'traffic');
    const dataDiskUnitPrice = Math.round(Number(values.dataDiskUnitPrice) * 100);
    if (productId !== Number(instance.productId || 0)) claim.productId = productId;
    if (monthlyPrice !== Number(instance.monthlyPrice || 0)) claim.monthlyPrice = monthlyPrice;
    if (traffic !== Number(product.traffic || 0)) claim.traffic = traffic;
    if (dataDiskUnitPrice !== Number(product.addonPrices?.dataDisk || 0)) claim.dataDiskUnitPrice = dataDiskUnitPrice;
    if (values.expiryMode === 'unlimited' && localExpiry) claim.expiryMode = 'unlimited';
    if (values.expiryMode === 'fixed' && values.expiresAt !== localExpiry) {
      claim.expiryMode = 'fixed';
      claim.expiresAt = new Date(values.expiresAt).toISOString();
    }
    if (values.image.trim() !== (instance.image || '')) claim.image = values.image;
    if (values.initialUser.trim() !== (instance.initialUser || 'root')) claim.initialUser = values.initialUser;
    if (values.currentPassword && values.currentPassword !== password) claim.currentPassword = values.currentPassword;
    if (Object.keys(claim).length) patch.claim = claim;
    if (values.name.trim() !== instance.name) patch.name = values.name;
    if (values.remark.trim() !== (instance.remark || '')) patch.remark = values.remark;
    const deletionLocked = values.deletionLocked === 'on';
    if (deletionLocked !== Boolean(instance.deletionLocked)) patch.deletionLocked = deletionLocked;
    for (const [name] of quotaFields) {
      if (!Object.hasOwn(values, `${name}Mode`)) continue;
      const limit = readExplicitLimit(values, name);
      if (limit !== (instance[name] ?? null)) patch[name] = limit;
    }
    if (Object.keys(patch).length) {
      try { await api(path, 'PATCH', patch); }
      catch (error) {
        const quota = { NAT_LIMIT_NOT_CONFIGURED: 'maxNatRulesMode', SNAPSHOT_LIMIT_NOT_CONFIGURED: 'maxSnapshotsMode',
          BACKUP_LIMIT_NOT_CONFIGURED: 'maxBackupsMode' }[error.code];
        if (!quota || !form.elements[quota]) throw error;
        showConfigError(form.elements[quota], t(error.message));
        return false;
      }
      flash('虚拟机设置已保存');
    }
    dialog.close();
    if (Object.keys(patch).length) await rerender({ preserveScroll: true });
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  const form = dialog.querySelector('form');
  const { expiryMode, expiresAt, monthlyPrice, productId } = form.elements;
  form.elements.currentPassword.addEventListener('focus', event => {
    if (password && event.currentTarget.value === password) event.currentTarget.select();
  });
  const updateTerm = () => {
    const fixed = expiryMode.value === 'fixed';
    expiresAt.closest('.field').hidden = !fixed;
    expiresAt.disabled = !fixed;
    expiresAt.required = fixed;
  };
  const updateBilling = () => {
    const billable = productId.value !== '0';
    monthlyPrice.closest('.field').hidden = !billable;
    monthlyPrice.disabled = !billable;
  };
  expiryMode.addEventListener('change', updateTerm);
  productId.addEventListener('change', updateBilling);
  updateTerm();
  updateBilling();
  bindExplicitLimitFields(form);
  bindConfigErrors(form);
  form.querySelector('[data-claim-edit-resources]')?.addEventListener('click', event => {
    dialog.close();
    void runAction(event.currentTarget, () => adminResourceLimitsModal(instance.resourceLimitsTarget, instance.pve?.vmid || instance.resourceLimitsVmid,
      instance.name, null, instance.diskIoAvailable ? instance.id : ''));
  });
  for (const anchor of form.querySelectorAll('a[href]')) anchor.addEventListener('click', () => dialog.close());
}

export async function infraVmEditModal(trigger) {
  const path = `/admin/infra-vms/${encodeURIComponent(trigger.dataset.editInfra)}`;
  const [infra, { nodes }] = await Promise.all([api(path), api('/admin/compute-nodes')]);
  if (!trigger.isConnected) return;
  const nodeChoices = nodes.map(node => [node.id, node.name]);
  if (infra.boundNodeId && !nodes.some(node => node.id === infra.boundNodeId)) nodeChoices.push([infra.boundNodeId, infra.boundNodeId]);
  modal('编辑基础设施认领资料', `<div class="claim-editor">
    ${info([['虚拟机', e(`#${infra.vmid} · ${infra.name}`)], ['节点', e(infra.nodeId)]])}
    ${claimEditSection('基础设施资料', field('基础设施名称', input('name', { value: infra.name, maxlength: 120, required: true }))
      + field('基础设施角色', select('role', [...infrastructureRoles], infra.role))
      + field('关联服务节点', select('boundNodeId', [['', '不绑定特定节点'], ...nodeChoices], infra.boundNodeId))
      + field('备注说明（选填）', input('notes', { value: infra.notes, maxlength: 500 })))}
    ${claimEditSection('管理入口', field('管理内网 / 入口 IP', `<textarea name="managementIp" rows="2" maxlength="500">${e((infra.managementIp || '').split(/\s+/).join('\n'))}</textarea>`)
      + field('管理后台地址（选填）', input('managementUrl', { value: infra.managementUrl, maxlength: 300 }))
      + claimEditToggle('syncToNode', '同步爱快接入地址到所选节点', infra.syncToNode)
      + claimEditToggle('protected', '开启销毁保护', infra.protected !== false))}
  </div>`, '保存', async values => {
    const patch = {};
    for (const key of ['name', 'role', 'boundNodeId', 'notes', 'managementUrl']) {
      if (values[key].trim() !== (infra[key] || '')) patch[key] = values[key];
    }
    const managementIp = values.managementIp.trim().split(/[\s,]+/).join(' ');
    if (managementIp !== (infra.managementIp || '')) patch.managementIp = managementIp;
    const syncToNode = values.syncToNode === 'on';
    if (syncToNode !== infra.syncToNode) patch.syncToNode = syncToNode;
    const protectedFlag = values.protected === 'on';
    if (protectedFlag !== (infra.protected !== false)) patch.protected = protectedFlag;
    if (Object.keys(patch).length) await api(path, 'PATCH', patch);
    dialog.close();
    if (Object.keys(patch).length) {
      flash('基础设施认领资料已保存');
      await rerender({ preserveScroll: true });
    }
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  const { role, boundNodeId, syncToNode } = dialog.querySelector('form').elements;
  const updateSync = () => {
    const available = role.value === 'ikuai' && nodes.some(node => node.id === boundNodeId.value);
    syncToNode.disabled = !available;
    syncToNode.closest('label').hidden = !available;
  };
  role.addEventListener('change', updateSync);
  boundNodeId.addEventListener('change', updateSync);
  updateSync();
}

export async function adminUserVmUnclaimModal(path, trigger) {
  const [instance, users] = await Promise.all([api(path), api('/admin/users')]);
  if (!trigger.isConnected) return;
  const owner = users.find(user => user.id === instance.userId);
  modal('确认撤销归属', info([
    ['虚拟机', e(`#${instance.id} · ${instance.name}`)],
    ['当前账户', e(owner ? vmAccountLabel(owner) : `#${instance.userId}`)],
    ['操作结果', e('解除账户绑定，回到未认领列表')],
  ]) + alertBox('原账户将失去平台控制权限，现有远程控制连接会断开。虚拟机保持当前电源状态，磁盘、网络和带宽配置不变。自动续费与自动购流关闭；不会退款或修改历史订单，退款由管理员另行处理。', 'warning')
    + alertBox('原账户已知的系统密码和 SSH 密钥仍然有效，请管理员自行更换。'),
  '确认撤销归属', async () => {
    await api(`${path}/unclaim`, 'POST', {});
    dialog.close();
    flash('归属已撤销，虚拟机已回到未认领列表');
    await rerender({ preserveScroll: true });
  }, { draft: false });
}

export function couponModal(existing, onSaved) {
  const c = existing || {};
  modal(existing ? '编辑优惠码' : '创建优惠码', `
    <div class="modal-grid">
      ${field('优惠码', input('code', { value: c.code || '', required: true, pattern: '[A-Za-z0-9]{4,32}', placeholder: 'SAVE10' }))}
      ${field('折扣类型', select('discountType', [['percent','百分比折扣'],['fixed','固定立减']], c.discountType || 'percent'))}
      ${field('折扣值', input('discountValue', { type: 'number', value: c.discountType === 'fixed' ? (c.discountValue || 0) / 100 : (c.discountValue || 10), min: 1, step: 0.01, required: true }))}
      ${field('最低消费（元）', input('minAmount', { type: 'number', value: (c.minAmount || 0) / 100, min: 0, step: 0.01 }))}
      ${field('生效时间', input('validFrom', { type: 'datetime-local', value: (c.validFrom || '').slice(0, 16) }))}
      ${field('失效时间', `<div class="explicit-limit-control" data-explicit-limit="validUntil">${select('validUntilMode', [['unlimited','永久有效'],['limited','设置失效时间']], c.validUntil ? 'limited' : 'unlimited')}<span data-explicit-limit-value>${input('validUntilValue', { type: 'datetime-local', value: (c.validUntil || '').slice(0, 16) })}</span></div>`)}
      ${field('最大使用次数', `<div class="explicit-limit-control" data-explicit-limit="maxUses">${select('maxUsesMode', [['unlimited','不限次数'],['limited','设置次数']], c.maxUses == null ? 'unlimited' : 'limited')}<span data-explicit-limit-value>${input('maxUsesValue', { type: 'number', value: c.maxUses ?? '', min: 1, placeholder: '最大次数' })}</span></div>`)}
    </div>
    <label class="check switch-check"><input type="checkbox" name="enabled" ${c.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用优惠码</span></label>
  `, existing ? '保存' : '创建', async values => {
    const discountValue = values.discountType === 'fixed' ? Math.round(Number(values.discountValue) * 100) : Number(values.discountValue);
    const saved = await api(existing ? '/admin/coupons/' + existing.id : '/admin/coupons', existing ? 'PATCH' : 'POST', {
      code: values.code,
      discountType: values.discountType,
      discountValue,
      minAmount: Math.round(Number(values.minAmount || 0) * 100),
      validFrom: values.validFrom,
      validUntil: values.validUntilMode === 'unlimited' ? '' : values.validUntilValue,
      maxUses: values.maxUsesMode === 'unlimited' ? null : Number(values.maxUsesValue),
      enabled: values.enabled === 'on'
    });
    dialog.close(); onSaved(saved); flash('优惠码已保存');
  }, { draftKey: existing ? `coupon:${existing.id}` : 'coupon:new' });
  bindExplicitLimitFields(dialog);
}

export async function nodeControlModal(nodeId) {
  let ctrlTimer = null;
  let ctrlBusy = false;
  let ctrlNetwork = null;
  const clearCtrlPoll = () => { if (ctrlTimer) { clearInterval(ctrlTimer); ctrlTimer = null; } };
  modal(`节点信息 · ${nodeId}`, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在读取节点运行状态与更新信息…</span></div>', '刷新状态', async () => {
    await refreshControl({ live: false });
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  const controlContent = dialog.querySelector('.modal-content');
  const isCurrentControl = () => dialog.open && dialog.querySelector('.modal-content') === controlContent;
  const isControlVisible = () => isCurrentControl() && !document.hidden;
  const onVisibilityChange = () => {
    if (!isCurrentControl()) {
      cleanupControlPoll();
      return;
    }
    if (document.hidden) {
      clearCtrlPoll();
      return;
    }
    void refreshControl({ live: true }).catch(() => {});
    startCtrlPoll();
  };
  const cleanupControlPoll = () => {
    clearCtrlPoll();
    document.removeEventListener?.('visibilitychange', onVisibilityChange);
  };
  const startCtrlPoll = () => {
    if (!isControlVisible() || ctrlTimer || typeof setInterval !== 'function') return;
    ctrlTimer = setInterval(async () => {
      if (!isControlVisible()) {
        clearCtrlPoll();
        return;
      }
      try { await refreshControl({ live: true }); } catch {}
    }, 500);
  };
  const initCloseBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
  if (initCloseBtn) initCloseBtn.textContent = '关闭';
  dialog?.addEventListener?.('close', cleanupControlPoll, { once: true });
  document.addEventListener?.('visibilitychange', onVisibilityChange);

  const meterRow = (label, usedText, pct) => {
    const safePct = pct == null ? null : Math.max(0, Math.min(100, Number(pct)));
    return `<div class="node-res-grid">
      <div class="node-res-bar-head"><strong>${e(label)}</strong><span class="node-res-meta">${e(usedText)}${safePct != null ? ` (${safePct.toFixed(1)}%)` : ''}</span></div>
      ${safePct != null ? `<div class="progress-track"><div class="progress-fill" style="width:${safePct.toFixed(1)}%"></div></div>` : ''}
    </div>`;
  };

  const buildLiveMetrics = (data) => {
    const st = data.status || {};
    const cpuInfo = st.cpuinfo || {};
    const cpuCores = Number(cpuInfo.cpus || 0);
    const cpuSockets = Number(cpuInfo.sockets || 1);
    const cpuModel = String(cpuInfo.model || '').trim();
    const cpuMhz = cpuInfo.mhz ? `${Number(cpuInfo.mhz).toFixed(0)} MHz` : '';
    const cpu = nodeMetricNumber(st.cpu);
    const cpuPct = cpu == null ? null : Math.min(100, cpu * 100);
    const loadAvg = Array.isArray(st.loadavg) && st.loadavg.length ? st.loadavg.slice(0, 3).join(' / ') : '';
    const cpuSummaryText = [cpuModel, cpuCores ? `${cpuCores} 核${cpuSockets > 1 ? ` (${cpuSockets} 路)` : ''}` : '', cpuMhz, loadAvg ? `负载 ${loadAvg}` : ''].filter(Boolean).join(' · ') || '—';
    const { text: memText, percent: memPct } = nodeCapacityMetric(st.memory);
    const storageRows = Array.isArray(data.storage)
      ? data.storage.filter(s => s.total > 0).sort((a, b) => String(a.storage).localeCompare(String(b.storage), 'en'))
      : [];
    if (!storageRows.length && nodeMetricNumber(st.rootfs?.total) > 0) {
      storageRows.push({ ...st.rootfs, storage: 'rootfs (宿主机根分区)' });
    }
    const storageHtml = storageRows.length
      ? storageRows.map(s => {
        const { text, percent } = nodeCapacityMetric(s);
        return meterRow(s.storage + (s.type ? ` (${s.type})` : ''), text, percent);
      }).join('')
      : '<span class="muted">未读取到存储池容量信息</span>';
    const uptime = nodeMetricNumber(st.uptime);
    const upText = uptime == null ? '—' : `${Math.floor(uptime / 3600)} 小时 ${Math.floor((uptime % 3600) / 60)} 分钟`;
    return { cpuSummaryText, cpuPct, memText, memPct, storageHtml, upText };
  };

  const networkNotice = {
    ssh_disabled: '启用节点 SSH 后可读取物理网卡。',
    unavailable: '暂无法读取物理网卡，请检查节点 SSH 连接和 Python 3。',
    host_key_missing: '尚未设置 SSH 主机指纹，请在节点设置中填写后重试。',
    host_key_rejected: 'SSH 主机指纹与宿主机不一致，请核对节点设置中的主机指纹。',
    auth_missing: '节点 SSH 尚未保存登录凭据，请在节点设置中填写密码或私钥。',
    auth_failed: '节点 SSH 登录失败，请核对 SSH 用户名和密码或私钥。',
    timeout: '读取物理网卡超时，请检查节点 SSH 连接是否畅通。',
    unreachable: '无法连接节点 SSH，请检查 SSH 地址、端口和防火墙。',
    python_missing: '宿主机未安装 Python 3，请安装后重试。',
    host_mismatch: 'SSH 主机名与计算节点不一致，请检查节点 SSH 地址。',
    no_interfaces: '此节点未检测到物理网卡。',
    simulated: '模拟数据',
  };
  const portCards = new Map();
  const activeSaves = new Set();
  const portVisibilityKey = `idc-node-hidden-ports:${session.user?.id || 'guest'}:${nodeId}`;
  const hiddenPorts = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(portVisibilityKey));
    if (Array.isArray(saved)) {
      for (const name of saved) if (typeof name === 'string') hiddenPorts.add(name);
    }
  } catch { /* Continue with all ports visible if browser storage is unavailable. */ }
  const savePortVisibility = () => {
    try {
      if (hiddenPorts.size) localStorage.setItem(portVisibilityKey, JSON.stringify([...hiddenPorts]));
      else localStorage.removeItem(portVisibilityKey);
    } catch { /* Keep the selection for this dialog even without browser storage. */ }
  };
  const applyPortVisibility = (wrap) => {
    let visible = 0;
    for (const [name, card] of portCards) {
      card.hidden = hiddenPorts.has(name);
      if (!card.hidden) visible++;
    }
    const total = portCards.size;
    const count = wrap.querySelector('[data-port-count]');
    const label = `${visible} / ${total}`;
    if (count.textContent !== label) count.textContent = label;
    wrap.querySelector('[data-node-nic-filter]').hidden = !total;
    wrap.querySelector('[data-no-visible-ports]').hidden = !total || visible > 0;
    wrap.querySelector('[data-port-cards]').hidden = visible === 0;
    wrap.querySelector('[data-show-all-ports]').disabled = !hiddenPorts.size;
  };
  const asInputValue = (value) => value == null ? '' : String(value);
  const updatePortMeter = (meter, rate, total) => {
    const pct = rate != null && total > 0 ? rate / total * 100 : null;
    meter.querySelector('[data-rate]').textContent = rate == null ? '—' : `${rate.toFixed(2)}${total > 0 ? ` / ${total}` : ''} Mbps`;
    meter.querySelector('[data-percent]').textContent = pct == null ? '—' : `${pct.toFixed(1)}%`;
    meter.querySelector('.progress-fill').style.width = `${Math.min(100, pct ?? 0)}%`;
  };
  const paintPort = (card, port, status) => {
    const link = card.querySelector('[data-link]');
    const linkLabel = status === 'unavailable' ? '暂不可用' : port.link === 'down' ? '链路断开'
      : port.rxMbps == null && port.txMbps == null ? '等待采样' : port.link === 'up' ? '链路已连接' : '链路状态未知';
    if (link.textContent !== linkLabel) link.textContent = linkLabel;
    link.className = `badge ${port.link === 'up' && linkLabel === '链路已连接' ? 'active' : 'info'}`;
    updatePortMeter(card.querySelector('[data-port-meter="rx"]'), port.rxMbps, port.totalInMbps ?? port.totalMbps);
    updatePortMeter(card.querySelector('[data-port-meter="tx"]'), port.txMbps, port.totalMbps);
    if (activeSaves.has(port.name)) return;
    card.querySelector('[data-save-port]').disabled = status === 'unavailable';
    card.querySelectorAll('input').forEach((input) => {
      if (document.activeElement !== input && input.value === input.defaultValue) {
        const value = asInputValue(port[input.name]);
        if (input.value !== value) input.defaultValue = input.value = value;
      }
    });
  };
  const createPortCard = (port) => {
    const card = document.createElement('section');
    card.className = 'node-nic-card';
    card.dataset.port = port.name;
    const metric = (key, label) => `<div class="node-nic-metric" data-port-meter="${key}"><div class="node-nic-metric-label"><strong>${label}</strong><span data-percent>—</span></div><div class="progress-track" aria-hidden="true"><div class="progress-fill"></div></div><span class="node-res-meta" data-rate>—</span></div>`;
    card.innerHTML = `<div class="node-nic-head"><strong>${e(port.name)}</strong><span class="badge info" data-link></span></div>
      <div class="node-nic-meters">${metric('rx', '入口 RX')}${metric('tx', '出口 TX')}</div>
      <div class="node-nic-totals"><div class="node-nic-total-label"><span class="muted">总带宽（Mbps）</span><span class="muted" data-port-saved role="status"></span></div>
        <label><span>出口</span><input type="number" name="totalMbps" min="1" max="1000000" value="${e(asInputValue(port.totalMbps))}" placeholder="未设置" aria-label="${e(port.name)} 出口总带宽（Mbps）"></label>
        <label><span>入口</span><input type="number" name="totalInMbps" min="1" max="1000000" value="${e(asInputValue(port.totalInMbps))}" placeholder="同出口" aria-label="${e(port.name)} 入口总带宽（Mbps）"></label>
        ${btn('保存', 'secondary', `data-save-port aria-label="保存 ${e(port.name)} 总带宽"`)}</div><small class="negative" data-port-error role="alert" hidden></small>`;
    const button = card.querySelector('[data-save-port]');
    const inputs = [...card.querySelectorAll('input')];
    const savedNote = card.querySelector('[data-port-saved]');
    const errorNote = card.querySelector('[data-port-error]');
    inputs.forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); button.click(); }
      });
      input.addEventListener('input', () => { savedNote.textContent = ''; errorNote.hidden = true; });
    });
    button.addEventListener('click', async () => {
      if (inputs.some((input) => !input.reportValidity())) return;
      const submitted = Object.fromEntries(inputs.map((input) => [input.name, input.value]));
      const payload = Object.fromEntries(inputs.map((input) => [input.name, input.value === '' ? null : input.valueAsNumber]));
      await runAction(button, async () => {
        savedNote.textContent = '';
        errorNote.hidden = true;
        activeSaves.add(port.name);
        try {
          const saved = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/network-interfaces/${encodeURIComponent(port.name)}/bandwidth`, 'PATCH', payload);
          inputs.forEach((input) => {
            const draft = input.value;
            input.defaultValue = asInputValue(saved[input.name]);
            input.value = draft === submitted[input.name] ? input.defaultValue : draft;
          });
          const latest = ctrlNetwork?.interfaces.find((item) => item.name === port.name);
          if (latest) {
            Object.assign(latest, saved);
            paintPort(card, latest, ctrlNetwork.status);
          }
          if (inputs.every(input => input.value === input.defaultValue)) savedNote.textContent = '已保存';
        } catch (error) {
          errorNote.textContent = error.message || '保存失败，请重试。';
          errorNote.hidden = false;
        } finally { activeSaves.delete(port.name); }
      }, '保存中');
      if (ctrlNetwork?.status === 'unavailable') button.disabled = true;
    });
    return card;
  };
  const patchNetwork = (content, network = {}) => {
    const wrap = content.querySelector('[data-ctrl-network]');
    if (!wrap) return;
    const summary = wrap.querySelector('[data-network-summary]');
    if (summary) {
      const formatRate = value => value == null ? '—' : `${value > 0 && value < 0.005 ? '< 0.01' : value.toFixed(2)} Mbps`;
      const text = network.source === 'pve' && (network.rxMbps != null || network.txMbps != null)
        ? `PVE 汇总 · 入口 ${formatRate(network.rxMbps)} · 出口 ${formatRate(network.txMbps)}` : '';
      summary.textContent = text;
      summary.hidden = !text;
    }
    const notice = wrap.querySelector('[data-network-notice]');
    // 读取失败时优先按接口给出的原因提示，处理方法更具体。
    const message = network.status === 'unavailable' && network.reason ? (networkNotice[network.reason] || networkNotice.unavailable) : (networkNotice[network.status] || '');
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
    const ports = network.interfaces || [];
    const list = wrap.querySelector('[data-port-cards]');
    const options = wrap.querySelector('[data-port-options]');
    const present = new Set(ports.map(({ name }) => name));
    const inventory = JSON.stringify([...present]);
    if (options.dataset.inventory !== inventory) {
      options.dataset.inventory = inventory;
      options.innerHTML = [...present].map(name => `<label><input type="checkbox" value="${e(name)}" data-port-visible ${hiddenPorts.has(name) ? '' : 'checked'}><span>${e(name)}</span></label>`).join('');
    }
    for (const [name, card] of portCards) {
      if (!present.has(name)) { card.remove(); portCards.delete(name); }
    }
    for (const port of ports) {
      let card = portCards.get(port.name);
      if (!card) {
        card = createPortCard(port);
        portCards.set(port.name, card);
      }
      if (card.parentNode !== list) list.append(card);
      paintPort(card, port, network.status);
    }
    applyPortVisibility(wrap);
  };

  const maintenanceJobsHtml = data => {
    const jobsHtml = (data.jobs || []).slice(0, 5).map(j => `<div class="comp-job"><span>#${j.id} · ${e(j.payload?.action)}</span>${statusBadge(j.status === 'completed' ? 'active' : j.status === 'failed' ? 'pending' : 'warning', j.status)}${j.result?.pveVersion ? `<small>${e(j.result.pveVersion)}</small>` : ''}${j.error ? `<small class="negative">${e(j.error)}</small>` : ''}</div>`).join('');
    return jobsHtml ? `<div class="section-label">最近维护任务</div><div class="comp-jobs">${jobsHtml}</div>` : '';
  };

  const patchLiveDom = (content, data) => {
    const m = buildLiveMetrics(data);
    const cpuCell = content.querySelector('[data-ctrl-cpu]');
    if (cpuCell) cpuCell.innerHTML = `<div>${e(m.cpuSummaryText)}</div>` + (m.cpuPct != null ? meterRow('CPU 实时占用', `${m.cpuPct.toFixed(1)}%`, m.cpuPct) : '');
    const memCell = content.querySelector('[data-ctrl-mem]');
    if (memCell) memCell.innerHTML = meterRow('物理内存', m.memText, m.memPct);
    const storageCell = content.querySelector('[data-ctrl-storage]');
    if (storageCell) storageCell.innerHTML = m.storageHtml;
    patchNetwork(content, data.network);
    const uptimeCell = content.querySelector('[data-ctrl-uptime]');
    if (uptimeCell) uptimeCell.textContent = m.upText;
    const jobsWrap = content.querySelector('[data-ctrl-jobs-wrap]');
    if (jobsWrap) {
      const jobsHtml = maintenanceJobsHtml(data);
      jobsWrap.innerHTML = jobsHtml;
      jobsWrap.hidden = !jobsHtml;
    }
  };

  const mountControl = (content, data) => {
    const filterOpen = content.querySelector('[data-node-nic-filter]')?.open;
    const st = data.status || {};
    const ver = data.version || {};
    const m = buildLiveMetrics(data);
    const updates = data.updates || [];
    const services = (data.services || []).filter(s => ['pveproxy', 'pvedaemon', 'pvestatd', 'corosync', 'pve-cluster'].includes(s.name));
    const svcBadges = services.length
      ? `<div class="node-svc-pills">${services.map(s => {
        const isSingleCorosync = s.name === 'corosync' && s.state !== 'running';
        return statusBadge(s.state === 'running' ? 'active' : isSingleCorosync ? 'info' : 'pending', isSingleCorosync ? 'corosync: 单机未组集群' : `${s.name}: ${s.state || 'unknown'}`);
      }).join('')}</div>`
      : '—';
    const updateRows = updates.slice(0, 20).map(u => `<div class="comp-row"><div class="comp-info"><div class="comp-title"><strong>${e(u.Package || u.Title)}</strong></div><small>${e(u.OldVersion || '—')} → ${e(u.Version || '—')}</small></div></div>`).join('');
    const updateBox = updates.length
      ? `<div class="node-pkg-scroll"><div class="comp-list" style="margin:0">${updateRows}</div></div>` + (updates.length > 20 ? `<small class="muted" style="margin-top:8px">仅显示前 20 项，共 ${updates.length} 个可更新软件包</small>` : '')
      : '<p class="muted">当前软件源无待更新软件包（可点「刷新更新列表」重新检查）。</p>';
    const jobsHtml = maintenanceJobsHtml(data);

    content.innerHTML = `<div class="node-ctrl-body">
      ${zPanel([
        ['PVE / 内核', `<div class="node-ver-row"><span class="badge info">PVE ${e(ver.release || st.pveversion || ver.version || '—')}</span><span class="node-kver">${e(st.kversion || '—')}</span></div>`],
        ['CPU 信息', `<div data-ctrl-cpu style="display:grid;gap:8px;width:100%"><div>${e(m.cpuSummaryText)}</div>${m.cpuPct != null ? meterRow('CPU 实时占用', `${m.cpuPct.toFixed(1)}%`, m.cpuPct) : ''}</div>`],
        ['内存占用', `<div data-ctrl-mem style="width:100%">${meterRow('物理内存', m.memText, m.memPct)}</div>`],
        ['存储占用', `<div data-ctrl-storage style="display:grid;gap:10px;width:100%">${m.storageHtml}</div>`],
        ['物理网卡带宽', `<div class="node-nic-list" data-ctrl-network>
          <details class="node-nic-filter" data-node-nic-filter ${filterOpen ? 'open' : ''} hidden>
            <summary class="btn secondary">${icon('eye')}<span>显示网卡</span><span class="muted" data-port-count></span>${icon('next', 'node-nic-chevron')}</summary>
            <div class="node-nic-filter-body">
              <div class="node-nic-options" data-port-options role="group" aria-label="选择显示的网卡"></div>
              ${btn('显示全部', 'text-btn', 'data-show-all-ports')}
            </div>
          </details>
          <small class="muted" data-network-summary hidden></small>
          <small class="muted" data-network-notice role="status" hidden></small>
          <p class="node-nic-empty muted" data-no-visible-ports hidden>未选择显示的网卡</p>
          <div class="node-nic-list" data-port-cards hidden></div>
        </div>`],
        ['运行时长', `<span data-ctrl-uptime>${e(m.upText)}</span>`],
        ['核心服务', svcBadges],
      ])}
      <div class="node-ctrl-toolbar">
        <div class="node-ctrl-actions">
          ${btn('刷新更新列表', 'secondary', 'data-node-action="apt_refresh"', 'refresh')}
          ${btn('升级 PVE 版本', data.sshEnabled ? 'primary' : 'secondary', 'data-node-action="pve_upgrade"' + (data.sshEnabled ? '' : ' disabled aria-disabled="true"'))}
          ${btn('重启 PVE 服务', 'secondary', 'data-node-action="restart_pve_services"' + (data.sshEnabled ? '' : ' disabled aria-disabled="true"'))}
        </div>
        <div class="node-ctrl-actions">
          ${btn('重启物理机', 'secondary danger', 'data-node-action="reboot"', 'power')}
          ${btn('关闭物理机', 'secondary danger', 'data-node-action="shutdown"', 'power')}
        </div>
      </div>
      ${data.sshEnabled ? '' : alertBox('当前节点未开启「节点 SSH 直传」，「升级 PVE 版本 / 重启 PVE 服务」需启用 SSH 后方可执行。')}
      <div class="node-ctrl-section" data-ctrl-updates-wrap>
        <div class="section-label">待更新软件包（${updates.length}）</div>
        ${updateBox}
      </div>
      <div class="node-ctrl-section" data-ctrl-jobs-wrap ${jobsHtml ? '' : 'hidden'}>${jobsHtml}</div>
    </div>`;

    // Refresh is independent of the per-port bandwidth fields and must not validate them.
    dialog.querySelector('.modal-footer [type="submit"]').formNoValidate = true;
    patchNetwork(content, data.network);
    const networkWrap = content.querySelector('[data-ctrl-network]');
    networkWrap.addEventListener('change', event => {
      const checkbox = event.target;
      if (!checkbox.matches('[data-port-visible]')) return;
      if (checkbox.checked) hiddenPorts.delete(checkbox.value);
      else hiddenPorts.add(checkbox.value);
      savePortVisibility();
      applyPortVisibility(networkWrap);
    });
    networkWrap.querySelector('[data-show-all-ports]').addEventListener('click', () => {
      hiddenPorts.clear();
      savePortVisibility();
      for (const checkbox of networkWrap.querySelectorAll('[data-port-visible]')) checkbox.checked = true;
      networkWrap.querySelector('summary').focus();
      applyPortVisibility(networkWrap);
    });

    content.querySelectorAll('[data-node-action]').forEach(button => button.addEventListener('click', async () => {
      const action = button.dataset.nodeAction;
      if (['reboot', 'shutdown', 'pve_upgrade'].includes(action)) {
        const label = action === 'reboot' ? '重启该物理机节点' : action === 'shutdown' ? '关闭该物理机节点（关机后需物理/IPMI唤醒）' : '执行 apt-get dist-upgrade 升级 PVE 系统';
        if (!await confirmAction(`确认要${label}吗？`)) return;
      }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/control`, 'POST', { action });
        flash(res.job ? `升级任务 #${res.job.id} 已入队，后台执行完成后可在列表刷新查看` : `已执行节点操作：${action}`);
        await refreshControl({ live: false });
      } catch (err) {
        flash(err.message, true, button);
        button.disabled = false;
      }
    }));
  };

  const refreshControl = async ({ live = false } = {}) => {
    if (ctrlBusy || !isControlVisible()) return;
    ctrlBusy = true;
    try {
      const data = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/control${live ? '?live=1' : ''}`);
      if (!isCurrentControl()) return;
      ctrlNetwork = data.network;
      if (live) {
        patchLiveDom(controlContent, data);
      } else {
        const prevScroll = controlContent.scrollTop;
        mountControl(controlContent, data);
        controlContent.scrollTop = prevScroll;
      }
    } catch (error) {
      if (isCurrentControl() && ctrlNetwork) {
        ctrlNetwork = { ...ctrlNetwork, status: 'unavailable', interfaces: ctrlNetwork.interfaces.map(port => ({ ...port, rxMbps: null, txMbps: null })) };
        patchNetwork(controlContent, ctrlNetwork);
      }
      throw error;
    } finally {
      ctrlBusy = false;
    }
  };

  await refreshControl({ live: false });
  startCtrlPoll();
}
export async function nodeComponentsModal(nodeId) {
  let ghRepo = 'NKBaa/pve-vm-templates';
  let ghData = null;
  let ghError = '';
  let ghLoading = true;
  let compData = null;
  let componentsVersion = 0;
  let componentsDirty = false;
  let activeTab = 'templates';
  let imageData = null;
  let imageError = '';
  let imageLoading = false;
  let imageConfirm = null;
  let imageAction = false;
  let imageDeleteVersion = 0;
  let imageInventoryDirty = false;
  const imageDraft = { url: '', filename: '', storage: '' };
  const imageUrl = `/admin/compute-nodes/${encodeURIComponent(nodeId)}/images`;
  let pollTimer = null;
  let pollingBusy = false;
  let confirmingTemplateDeletion = false;
  let gatewayRemovalPending = false;
  const deletions = templateDeletesByNode.get(nodeId) || { vmids: new Set() };
  let templateDeleteFeedback = null;
  const clearPoll = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  };

  modal(`节点模板与组件 · ${nodeId}`, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在检测节点模板、组件与 GitHub 仓库…</span></div>', '刷新状态', async () => {}, { draft: false });
  dialog.classList.add('wizard-dialog');
  let componentContent = dialog.querySelector('.modal-content');
  const isCurrent = () => dialog.open && dialog.querySelector('.modal-content') === componentContent;
  const componentFeedbackContext = () => isCurrent() ? componentContent : null;
  const showTemplateFeedback = feedback => {
    templateDeleteFeedback = feedback;
    const status = isCurrent() && dialog.querySelector('[data-template-feedback]');
    if (!status) return flash(feedback.message, feedback.error, componentFeedbackContext);
    status.textContent = feedback.message;
    status.classList.toggle('negative', Boolean(feedback.error));
  };
  // A reopened panel takes over completion feedback for this node's pending requests.
  deletions.finish = async (vmid, error) => {
    if (error) {
      showTemplateFeedback({ message: `模板 #${vmid} 删除失败：${error.message || '请稍后重试'}`, error: true });
    } else {
      // Invalidate inventory reads that started before deletion, including the initial load.
      componentsVersion++;
      if (compData) {
        compData.templates = (compData.templates || []).filter(row => String(row.vmid) !== vmid);
        if (String(compData.defaults?.templateVmid) === vmid) compData.defaults.templateVmid = '';
        for (const asset of compData.cloudBindings || []) {
          if (String(asset.cachedVmid) === vmid) asset.cachedVmid = '';
        }
      }
      showTemplateFeedback({ message: `模板 #${vmid} 已删除，关联的镜像映射与默认模板引用已清理。` });
    }
    if (!compData || !isCurrent() || activeTab !== 'templates') return;
    const scrollTop = componentContent.scrollTop;
    await renderModal({ refreshComponents: false });
    componentContent.scrollTop = scrollTop;
  };

  const loadGithubCatalog = async (repoInput) => {
    ghRepo = (repoInput || ghRepo || 'NKBaa/pve-vm-templates').trim();
    ghLoading = true;
    ghError = '';
    try {
      ghData = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/github-templates?repo=${encodeURIComponent(ghRepo)}`);
    } catch (err) {
      ghError = err.message || '获取 GitHub 模板列表失败';
      ghData = null;
    } finally {
      ghLoading = false;
    }
  };

  const fetchComponents = async () => {
    const version = ++componentsVersion;
    const result = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components`);
    if (version !== componentsVersion) return;
    compData = result;
    componentsDirty = false;
  };
  const fetchImages = async (canApply = () => true) => {
    imageLoading = true;
    try {
      const result = await api(imageUrl);
      if (!canApply()) return false;
      imageData = result;
      imageError = '';
    } catch (err) {
      if (!canApply()) return false;
      imageError = err.message || '读取节点镜像失败';
    } finally { imageLoading = false; }
    return true;
  };

  const imageListHtml = () => {
    const images = imageData?.images || [];
    const groupLabels = { iso: 'ISO 镜像', library: '已下载磁盘镜像', 'legacy-iso': '模板磁盘文件', 'legacy-dump': '模板归档' };
    return images.length ? `<div class="comp-list">${images.map(image => {
      const description = [image.storage || '节点文件', image.modifiedAt ? date(new Date(image.modifiedAt * 1000).toISOString()) : ''].filter(Boolean).join(' · ');
      const deleteAction = image.blocked
        ? statusBadge('pending', image.blocked)
        : imageData?.sshEnabled ? btn('删除', 'text-btn danger', `data-delete-node-image aria-label="删除镜像 ${e(image.filename)}"`) : '';
      return `<div class="comp-row nc-image-row" data-image-group="${e(image.group)}" data-image-name="${e(image.filename)}" data-image-storage="${e(image.storage || '')}">
        <div class="comp-info">
          <div class="comp-title"><strong class="nc-image-filename" title="${e(image.filename)}">${icon('file')} <span>${e(image.filename)}</span></strong> ${statusBadge('', groupLabels[image.group] || image.group)} ${statusBadge('', formatBytes(image.size))}</div>
          <small>${e(description || image.storage || '节点本地镜像')}</small>
        </div>
        ${deleteAction ? `<div class="comp-actions">${deleteAction}</div>` : ''}
        ${imageData?.sshEnabled && !image.blocked ? `<div class="nc-image-confirm" role="group" aria-label="确认删除镜像 ${e(image.filename)}" hidden></div>` : ''}
      </div>`;
    }).join('')}</div>` : !imageData ? '' : '<p class="muted">暂无已下载镜像。</p>';
  };
  const imageNoticesHtml = () => `
    ${imageError ? alertBox(e(imageError), 'error') : ''}
    ${imageData?.warnings?.length ? alertBox(e(imageData.warnings.join('；')), 'warning') : ''}
    ${imageData && !imageData.sshEnabled ? alertBox('启用节点 SSH 后可查看模板源文件、远程添加和删除。', 'warning') : ''}`;
  const imageJobsHtml = (jobs) => {
    const rows = jobs.filter(job => job.type === 'node_image_download').slice(0, 5);
    if (!rows.length) return '';
    return `<div class="nc-card-block"><div class="nc-block-head"><h3>最近镜像下载</h3></div><div class="comp-jobs">${rows.map(job => `<div class="comp-job"><div class="comp-job-head"><span>${e(job.payload?.filename || '')}</span>${statusBadge(job.status, job.status === 'running' ? '下载中' : job.status === 'pending' ? '排队中' : '')}</div>${jobProgressHtml(job)}${job.error ? `<small class="negative">${e(job.error)}</small>` : ''}</div>`).join('')}</div></div>`;
  };
  const patchJobProgress = (content, jobs) => {
    const byId = new Map(jobs.map(job => [String(job.id), job]));
    content.querySelectorAll('[data-node-job-progress]').forEach(slot => {
      const job = byId.get(slot.dataset.nodeJobProgress);
      if (!job) return;
      const html = jobProgressHtml(job) + (job.error ? `<small class="negative">${e(jobErrorText(job))}</small>` : '');
      if (slot.innerHTML !== html) slot.innerHTML = html;
    });
  };
  const imageTabLabel = (count) => `镜像列表${count ? ` (${count})` : ''}`;
  const jobsTabLabel = (count, active) => `下载任务${active ? ` (${active} 进行中)` : count ? ` (${count})` : ''}`;
  const patchImageCount = (content) => {
    const count = imageData?.images?.length || 0;
    content.querySelector('[data-node-image-count]').textContent = `节点镜像（${count}）`;
    content.querySelector('[data-nc-tab="images"]').textContent = imageTabLabel(count);
  };

  const renderModal = async ({ refreshComponents = true, resetGateway = false } = {}) => {
    if (imageConfirm) return;
    if (refreshComponents || !compData || (componentsDirty && activeTab !== 'images')) await fetchComponents();
    if (!isCurrent() || imageConfirm) return;
    const data = compData;
    const toolsList = Object.entries(data.ssh?.tools || {}).map(([name, ok]) => statusBadge(ok ? 'active' : 'pending', `${name}: ${ok ? '可用' : '缺失'}`)).join(' ');
    const statusSummary = `<div class="nc-status-card">
      <div class="nc-status-grid">
        <div class="nc-status-item"><span>PVE API</span><div>${data.pve?.ok ? statusBadge('active', '已连接') : statusBadge('pending', data.pve?.error || '未连接')}</div></div>
        <div class="nc-status-item"><span>节点 SSH</span><div>${!data.ssh?.enabled ? statusBadge('pending', '未启用') : data.ssh?.ok ? statusBadge('active', '已连接') : statusBadge('pending', data.ssh?.error || '连接失败')}</div></div>
        <div class="nc-status-item"><span>Snippets 存储</span><div>${data.ssh?.snippetsEnabled ? statusBadge('active', 'local 已启用') : statusBadge('pending', '未启用或待检测')}</div></div>
      </div>
      <div class="nc-tools-bar"><span class="nc-tools-label">宿主机工具</span>${toolsList || '<span class="muted">未检测</span>'}</div>
      <div class="nc-summary-grid">
        <div class="nc-status-item"><span>默认模板 VMID</span><div>${data.defaults?.templateVmid ? `<code>#${e(data.defaults.templateVmid)}</code>` : '<span class="muted">未设置</span>'}</div></div>
        <div class="nc-status-item"><span>Linux 救援 ISO</span><div>${data.rescue?.linuxIso ? `<code>${e(data.rescue.linuxIso)}</code>` : '<span class="muted">未设置</span>'}</div></div>
        <div class="nc-status-item"><span>Windows PE 救援 ISO</span><div>${data.rescue?.winIso ? `<code>${e(data.rescue.winIso)}</code>` : '<span class="muted">未设置</span>'}</div></div>
      </div>
    </div>`;

    const cloudBindings = data.cloudBindings || [];
    const cloudName = asset => asset.bindingAlias || asset.alias;
    const templates = data.templates || [];
    const tplRows = templates.length
      ? `<div class="comp-list">${templates.map(tpl => `<div class="comp-row">
          <div class="comp-info">
            <div class="comp-title">${templateOsLabel("#" + tpl.vmid + " · " + (tpl.cachedAlias || tpl.name), [...tpl.aliases, tpl.cachedAlias, tpl.name])} ${tpl.isDefault ? statusBadge('active', '默认模板') : ''} ${tpl.cachedAlias ? statusBadge('active', '按需缓存') : ''}</div>
            ${tpl.aliases.length ? `<div class="tpl-alias-list">${tpl.aliases.map(a => `<span class="badge success tpl-alias-chip">映射: ${e(a)} <button type="button" class="tpl-alias-remove" data-unbind-alias="${e(a)}" aria-label="解除映射 ${e(a)}" title="解除此系统映射">×</button></span>`).join('')}</div>` : ''}
            ${cloudBindings.filter(asset => asset.cachedVmid === tpl.vmid).map(asset => `<small>${e(t('云端映射：{name}', { name: cloudName(asset) }))}</small>`).join('')}
            <small>${tpl.cpus} vCPU / ${pveGiB(tpl.maxmem)} GiB / ${pveGiB(tpl.maxdisk)} GiB</small>
          </div>
          <div class="action-row tpl-row-actions" style="margin-top:0">
            ${cloudBindings.some(asset => asset.cachedVmid === tpl.vmid) ? '' : btn(tpl.aliases.length ? '重新绑定' : '一键绑定系统映射', 'primary', `data-bind-template="${e(tpl.vmid)}" data-bind-name="${e(templateMappingSuggestion(tpl))}"`)}
            ${tpl.isDefault ? '' : btn('设为默认', 'secondary', `data-default-template="${e(tpl.vmid)}"`)}
            ${btn('删除模板', 'text-btn danger', `data-delete-node-template="${e(tpl.vmid)}"`)}
          </div>
        </div>`).join('')}</div>`
      : '<p class="muted">节点尚无模板。使用仓库中已发布的系统开通时，节点会自动下载并导入。</p>';

    const systemKey = name => String(name || '').trim().toLowerCase().replace(/[\s_.-]+/g, '-');
    const ghList = ghData?.templates || [];
    const boundRows = cloudBindings.map((asset, idx) => {
      const job = (data.jobs || []).find(j => j.type === 'node_template_import' && j.payload?.cacheKey === asset.cacheKey);
      const downloading = job && ['pending', 'running'].includes(job.status);
      let downloadState = '开通时自动下载';
      if (asset.cachedVmid) downloadState = t('已下载 · #{vmid}', { vmid: asset.cachedVmid });
      else if (downloading) downloadState = jobStateLabel(job.status);
      else if (!data.canPrefetchCloud) downloadState = '需启用节点并配置可信 SSH 凭据';
      else if (job?.status === 'failed' || job?.status === 'cancelled') downloadState = jobStateLabel(job.status);
      return `<div class="comp-row">
      <div class="comp-info">
        <div class="comp-title">${templateOsLabel(cloudName(asset), [asset.alias])} ${statusBadge('', asset.tag)}</div>
        <small>${e(downloadState)}</small>
        ${downloading ? `<div data-node-job-progress="${job.id}">${jobProgressHtml(job)}</div>` : ''}
      </div>
      <div class="comp-actions">
        ${!asset.cachedVmid && !downloading && data.canPrefetchCloud ? btn('提前下载', 'secondary', `data-prefetch-cloud="${idx}"`) : ''}
        ${btn('改名', 'secondary', `data-rename-cloud="${idx}"`)}
        ${btn('解除绑定', 'text-btn danger', `data-unbind-cloud="${idx}"`)}
      </div>
    </div>`;
    }).join('');
    const ghRows = ghLoading
      ? '<p class="muted">正在从 GitHub 获取模板清单与 Release 资产…</p>'
      : ghError
        ? alertBox(e(ghError))
        : ghData === null
          ? '<p class="muted">点击「获取模板列表」拉取仓库中的 <code>.vma.zst</code> / <code>.qcow2</code> 模板资源。</p>'
          : ghList.length
            ? `<div class="comp-list">${ghList.map((item, idx) => {
                const activeJob = (data.jobs || []).find(j => j.type === 'node_template_import' && j.payload?.url === item.url && ['pending', 'running'].includes(j.status));
                const binding = cloudBindings.find(row => systemKey(row.alias) === systemKey(item.alias));
                const sizeText = item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : '';
                const actionHtml = activeJob
                  ? statusBadge('warning', activeJob.progress?.phase === 'importing' ? '导入 PVE 模板中...' : activeJob.status === 'running' ? '下载中...' : '排队中...')
                  : data.ssh?.enabled
                    ? btn('提前下载', 'secondary', `data-import-gh="${idx}"`)
                    : '<span class="muted">需启用 SSH</span>';
                const cloudActions = item.bindingKey ? (binding?.key === item.bindingKey
                  ? statusBadge('active', '已绑定')
                  : btn(binding ? '重新绑定' : '绑定系统映射', 'primary', `data-bind-cloud="${idx}"`)) : '';
                const progressHtml = activeJob ? jobProgressHtml({ ...activeJob, payload: { ...activeJob.payload, sizeBytes: activeJob.payload?.sizeBytes || item.sizeBytes || 0 } }) : '';
                return `<div class="comp-row">
                  <div class="comp-info">
                    <div class="comp-title">${templateOsLabel(item.name, [item.alias, item.filename, item.ostype])} ${statusBadge('', item.format.toUpperCase())} ${item.tag ? statusBadge('', item.tag) : ''}</div>
                    <small>${e(item.description || '支持断点续传下载并自动转换为 PVE 模板')}${e(sizeText)}</small>
                    <small>推荐映射名：<code>${e(item.alias)}</code>${item.recommendedVmid ? ` · 推荐 VMID: <code>${e(item.recommendedVmid)}</code>` : ''}</small>
                    ${activeJob ? `<div data-node-job-progress="${activeJob.id}">${progressHtml}</div>` : ''}
                  </div>
                  <div class="comp-actions">${cloudActions || actionHtml}</div>
                </div>`;
              }).join('')}</div>`
            : `<p class="muted">仓库 <a href="${e(ghData.repoUrl)}" target="_blank" rel="noopener">${e(ghData.repo)}</a> 暂未上传模板文件（请将 <code>.vma.zst</code> 或 <code>.qcow2</code> 上传到 GitHub Releases 或写入 <code>templates.json</code>）。</p>`;

    const renderCompRows = (items) => items.map(item => {
      const stateBadge = item.installed ? statusBadge('active', `已就绪 · ${formatBytes(item.sizeBytes)}`) : statusBadge('pending', '缺失');
      const applyTag = item.configured ? statusBadge('active', '当前已启用') : '';
      const activeJob = (data.jobs || []).find(j => j.payload?.componentId === item.id && ['pending', 'running'].includes(j.status));
      const useBtn = item.installed && item.storageVolume
        ? (item.configured
            ? btn('已启用', 'secondary', 'disabled aria-disabled="true"')
            : btn('设为启用', 'primary', `data-activate-rescue="${e(item.osFamily || 'linux')}" data-rescue-vol="${e(item.storageVolume)}"`))
        : '';
      const dlBtn = item.canDownload
        ? btn(item.installed ? '重新下载' : '自动安装', item.installed ? 'secondary' : 'primary', `data-install-comp="${e(item.id)}"`)
        : '<span class="muted">需启用 SSH</span>';
      const actionBtn = activeJob
        ? statusBadge('warning', activeJob.status === 'running' ? '下载中...' : '排队中...')
        : `<div class="action-row" style="margin-top:0">${useBtn}${dlBtn}</div>`;
      const progressHtml = activeJob ? jobProgressHtml(activeJob) : '';
      return `<div class="comp-row">
        <div class="comp-info">
          <div class="comp-title"><strong>${e(item.name)}</strong> ${stateBadge} ${applyTag}</div>
          <small>${e(item.description || '')}</small>
          <small><code>${e(item.path)}</code></small>
          ${activeJob ? `<div data-node-job-progress="${activeJob.id}">${progressHtml}</div>` : ''}
        </div>
        <div class="comp-actions">${actionBtn}</div>
      </div>`;
    }).join('');
    const isoVolumes = Array.isArray(data.isoVolumes) ? data.isoVolumes : [];
    const isoSwitchBar = (osKey, curIso) => {
      if (!isoVolumes.length) return '';
      const opts = isoVolumes.map(v => [v.volid, `${v.filename} (${formatBytes(v.size)})`]);
      return `<div class="comp-custom" style="margin-bottom:8px;padding-top:0;border-top:0"><div class="nc-iso-pick-row"><span class="muted">从节点已有 ISO 切换启用：</span>${select(`pickIso-${osKey}`, opts, curIso || opts[0][0])}${btn('设为启用', 'primary', `data-pick-rescue-iso="${osKey}"`)}</div></div>`;
    };
    const linuxCompRows = renderCompRows((data.components || []).filter(item => item.osFamily !== 'windows'));
    const winCompRows = renderCompRows((data.components || []).filter(item => item.osFamily === 'windows'));
    const gateway = data.gateway;
    const successfulGatewayJobs = (data.jobs || []).filter(job => job.status === 'completed'
      && (job.type === 'node_gateway_upgrade' || (job.type === 'node_component_install' && job.payload?.componentId === gateway?.id)));
    const jobsList = (data.jobs || []).filter(job => {
      if (job.status !== 'failed' || !(job.type === 'node_gateway_upgrade'
          || (job.type === 'node_component_install' && job.payload?.componentId === gateway?.id))) return true;
      const vmid = job.payload?.vmid;
      const retiredUpgrade = job.type === 'node_gateway_upgrade' && Array.isArray(gateway?.instances)
        && !gateway.instances.some(vm => String(vm.id) === String(job.payload?.gatewayId) || String(vm.vmid) === String(vmid));
      return !successfulGatewayJobs.some(success => {
        const completedAt = Date.parse(success.updatedAt || success.createdAt);
        const failedAt = Date.parse(job.updatedAt || job.createdAt);
        const newer = Number.isFinite(completedAt) && Number.isFinite(failedAt)
          ? completedAt > failedAt : Number(success.id) > Number(job.id);
        const sameGateway = vmid && String(vmid) === String(success.payload?.vmid || success.result?.vmid);
        return newer && (sameGateway || retiredUpgrade || (job.type === 'node_component_install' && !vmid));
      });
    });
    const gatewayNetworkOptions = gateway?.networkOptions?.length ? gateway.networkOptions : gateway?.network ? [gateway.network] : [];
    const gatewayAddressOptions = gatewayNetworkOptions.map(network => [network.addressId, `${network.bridge} · ${network.ip}/${network.prefix}${network.vlanTag ? ` · VLAN ${network.vlanTag}` : ''}`]);
    const gatewayJob = gateway && jobsList.find(job => job.type === 'node_component_install' && job.payload?.componentId === gateway.id);
    const gatewayDownloadJob = gateway && jobsList.find(job => job.type === 'node_component_install' && job.payload?.componentId === gateway.downloadId);
    const gatewayUpgradeJob = gateway && jobsList.find(job => job.type === 'node_gateway_upgrade');
    const gatewayRemovals = jobsList.filter(job => job.type === 'node_component_delete');
    const visibleGatewayJob = job => job && !['completed', 'cancelled'].includes(job.status) ? job : null;
    const visibleJobs = jobsList.filter(job => !['completed', 'cancelled'].includes(job.status));
    const removingGateway = gatewayRemovalPending || gatewayRemovals.some(job => ['pending', 'running'].includes(job.status));
    const downloadingGateway = ['pending', 'running'].includes(gatewayDownloadJob?.status);
    const deploying = ['pending', 'running'].includes(gatewayJob?.status);
    const upgrading = ['pending', 'running'].includes(gatewayUpgradeJob?.status);
    const activeJobCount = jobsList.filter(j => ['pending', 'running'].includes(j.status)).length;
    const jobsHtml = visibleJobs.slice(0, 12).map(j => {
      const title = j.type === 'node_component_delete' ? t(j.payload?.gateway ? '删除已部署网关' : '删除网关模板')
        : j.type === 'node_gateway_upgrade' ? t('升级网关')
        : j.type === 'node_template_import'
        ? `GitHub 模板导入 · ${e(j.payload?.alias || j.payload?.filename || '')}${j.result?.vmid ? ` (#${e(j.result.vmid)})` : ''}`
        : j.type === 'node_image_download'
          ? `远程镜像 · ${e(j.payload?.filename || '')}`
        : j.payload?.componentId === 'idc-web-gateway' ? t('部署反向代理网关')
        : j.payload?.componentId === 'idc-web-gateway-image' ? t('下载网关模板') : e(j.payload?.componentId || j.type);
      const bar = jobProgressHtml(j);
      const retryGateway = j.status === 'failed' && j.type === 'node_component_install' && j.payload?.componentId === gateway?.id
        ? btn('继续任务', 'text-btn', `data-retry-node-job="${j.id}"`) : '';
      return `<div class="comp-job"><div class="comp-job-head"><span>#${j.id} · ${title}</span>${statusBadge(j.status === 'completed' ? 'active' : j.status === 'failed' ? 'pending' : 'warning', jobStateLabel(j))}</div><div data-node-job-progress="${j.id}">${bar}${j.error ? `<small class="negative">${e(jobErrorText(j))}</small>` : ''}</div><div class="comp-actions">${retryGateway}${multipartJobActions(j)}</div></div>`;
    }).join('');
    const gatewayDeploymentFields = `<div class="nc-gateway-deployment-fields">
      <fieldset>
        <legend>${icon('network')}网络配置</legend>
        <div class="nc-gateway-network">
          ${field('网关内网地址', select('gatewayAddressId', gatewayAddressOptions, gatewayAddressOptions[0]?.[0] || ''))}
          ${field('默认网关', input('gatewayDefaultGateway', { inputmode: 'decimal', required: true, placeholder: '192.168.9.1' }))}
          ${field('DNS 服务器', input('gatewayDnsServers', { required: true, placeholder: '1.1.1.1, 8.8.8.8' }))}
          ${field('公网入口（自动获取）', input('gatewayPublicIngress', { value: gateway?.publicIngress || '', placeholder: '从 iKuai 所选 WAN 自动获取' }))}
        </div>
        <p class="nc-gateway-hint">${icon('info')}<span>公网 IPv4 将从节点 iKuai 所选 WAN 自动获取，也可填入域名。部署时自动映射 TCP 80、443 到网关内网地址。</span></p>
      </fieldset>
      <fieldset>
        <legend>${icon('server')}虚拟机资源</legend>
        <div class="nc-gateway-resources">
          ${field('CPU 核心', input('gatewayCpus', { type: 'number', min: 1, max: 16, required: true, placeholder: '1–16' }))}
          ${field('内存（GiB）', input('gatewayMemoryGB', { type: 'number', min: 1, max: 64, required: true, placeholder: '1–64' }))}
          ${field('系统盘（GiB）', input('gatewayDiskGB', { type: 'number', min: 8, max: 512, required: true, placeholder: '8–512' }))}
        </div>
      </fieldset>
    </div>`;

    const templatesPanel = `<div class="nc-panel" ${activeTab === 'templates' ? '' : 'hidden'}>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>已有 PVE 模板虚拟机（${templates.length}）</h3><span class="muted">将已转为模板的 VM 绑定为系统镜像</span></div>
        ${tplRows}
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>已绑定云端模板（${cloudBindings.length}）</h3></div>
        ${boundRows ? `<div class="comp-list">${boundRows}</div>` : '<p class="muted">暂无云端系统映射</p>'}
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>GitHub 模板目录</h3><a class="btn secondary" href="https://github.com/${encodeURIComponent(ghRepo.split('/')[0] || 'NKBaa')}/${encodeURIComponent(ghRepo.split('/')[1] || 'pve-vm-templates')}" target="_blank" rel="noopener">打开仓库</a></div>
        <div class="gh-repo-bar">
          <input id="gh-template-repo" class="gh-repo-input" type="text" value="${e(ghRepo)}" placeholder="owner/repo，例如 NKBaa/pve-vm-templates" />
          ${btn('获取模板列表', 'secondary', 'data-fetch-gh')}
          <a class="btn secondary" href="/admin/system-config?group=templates" target="_blank" rel="noopener">API 令牌设置</a>
        </div>
        ${ghData?.warnings?.length ? `<p class="muted">${e(ghData.warnings.join('；'))}</p>` : ''}
        ${ghRows}
      </div>
    </div>`;

    const rescuePanel = `<div class="nc-panel" ${activeTab === 'rescue' ? '' : 'hidden'}>
      ${data.ssh?.enabled ? '' : alertBox('如需自动下载救援 ISO，请先编辑节点开启「节点 SSH 直传」。')}
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>Linux 救援镜像</h3><span><code>${e(data.rescue?.linuxIso || '未配置')}</code> ${data.rescue?.linuxInstalled ? statusBadge('active', `已就绪 · ${formatBytes(data.rescue.linuxSizeBytes)}`) : (data.rescue?.linuxIso ? statusBadge('pending', '文件缺失') : '')}</span></div>
        ${isoSwitchBar('linux', data.rescue?.linuxIso)}
        <div class="comp-list">${linuxCompRows}</div>
        <div class="comp-custom">
          <div class="nc-winpe-grid">
            <input id="linux-rescue-url" type="url" placeholder="或填入自定义 Linux 救援 ISO 直链 (https://.../rescue.iso)" />
            <input id="linux-rescue-filename" type="text" value="linux-rescue.iso" placeholder="保存文件名" />
            ${btn('下载并设为 Linux 救援镜像', 'secondary', 'data-install-linux-rescue', 'plus')}
          </div>
        </div>
      </div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>Windows PE 救援镜像</h3><span><code>${e(data.rescue?.winIso || '未配置')}</code> ${data.rescue?.winInstalled ? statusBadge('active', `已就绪 · ${formatBytes(data.rescue.winSizeBytes)}`) : (data.rescue?.winIso ? statusBadge('pending', '文件缺失') : '')}</span></div>
        ${isoSwitchBar('windows', data.rescue?.winIso)}
        ${winCompRows ? `<div class="comp-list">${winCompRows}</div>` : ''}
        <div class="comp-custom">
          <div class="nc-winpe-grid">
            <input id="win-pe-url" type="url" placeholder="或填入自定义 Windows PE ISO 直链 (https://.../winpe.iso)" />
            <input id="win-pe-filename" type="text" value="winpe-rescue.iso" placeholder="保存文件名" />
            ${btn('下载并设为 Win 救援镜像', 'secondary', 'data-install-winpe', 'plus')}
          </div>
        </div>
      </div>
    </div>`;

    const gatewayBusy = removingGateway || downloadingGateway || deploying || upgrading;
    const downloadGateway = gateway && btn(downloadingGateway ? '下载中...' : gateway.installed ? '重新下载网关模板' : '下载网关模板', gateway.installed ? 'secondary' : 'primary', 'data-download-gateway' + (gatewayBusy || !gateway.canDownload ? ' disabled' : ''), 'cloud');
    const gatewayPanel = gateway ? `<div class="nc-panel" ${activeTab === 'services' ? '' : 'hidden'}>
      <section class="nc-gateway">
        <header class="nc-gateway-head">
          <details class="nc-gateway-details">
            <summary>
              <span class="nc-gateway-title"><strong>反向代理网关</strong> v${e(gateway.version)}</span>
              ${downloadingGateway ? statusBadge('warning', '下载中...') : gateway.installed ? statusBadge('active', '网关模板已就绪') : statusBadge('pending', '未下载网关模板')}
              <span class="nc-gateway-more">模板与节点详情${icon('next')}</span>
            </summary>
            <p>Debian 13 · Caddy · Cloud-Init</p>
            <dl class="nc-gateway-config">
              <dt>存储</dt><dd>${e(gateway.storage)}</dd>
              <dt>模板路径</dt><dd><code>${e(gateway.path)}</code></dd>
            </dl>
            ${gateway.installed || gateway.present ? `<div class="nc-gateway-actions">
              ${gateway.installed ? downloadGateway : ''}
              ${btn('删除网关模板', 'secondary danger', 'data-delete-gateway-template' + (gatewayBusy || !data.ssh?.ok ? ' disabled' : ''))}
            </div>` : ''}
            ${activeTab === 'services' ? statusSummary : ''}
          </details>
          ${gateway.installed ? '' : `<div class="nc-gateway-download"><span>模板下载并校验完成后即可部署。</span>${downloadGateway}</div>`}
        </header>
        ${!gatewayNetworkOptions.length ? alertBox(t('请先配置可用的网关内网地址'), 'warning') : ''}
        ${!gateway.canDownload ? alertBox(t('请先启用节点并确认 SSH 连接、curl 和 python3 可用。'), 'warning') : ''}
        ${!gateway.ready && gateway.installed ? alertBox(t('请检查节点 SSH、PVE 连接和恢复工具。'), 'warning') : ''}
        ${visibleGatewayJob(gatewayDownloadJob) ? `<div class="comp-job" role="status">${t('下载网关模板')} · #${e(gatewayDownloadJob.id)} · ${e(jobStateLabel(gatewayDownloadJob.status))}
          ${jobProgressHtml(gatewayDownloadJob)}${gatewayDownloadJob.error ? `<small class="negative">${e(gatewayDownloadJob.error)}</small>` : ''}</div>` : ''}
        ${visibleGatewayJob(gatewayUpgradeJob) ? `<div class="comp-job" role="status">升级网关 · #${e(gatewayUpgradeJob.id)} · ${e(jobStateLabel(gatewayUpgradeJob))}
          ${jobProgressHtml(gatewayUpgradeJob)}${gatewayUpgradeJob.error ? `<small class="negative">${e(jobErrorText(gatewayUpgradeJob))}</small>` : ''}</div>` : ''}
        ${visibleGatewayJob(gatewayJob) ? `<div class="comp-job" role="status">#${e(gatewayJob.id)} · ${e(jobStateLabel(gatewayJob))}
          ${jobProgressHtml(gatewayJob)}${gatewayJob.error ? `<small class="negative">${e(jobErrorText(gatewayJob))}</small>` : ''}
          ${gatewayJob.status === 'failed' && gatewayJob.payload?.vmid ? `<div class="comp-actions">${btn('查看虚拟机', 'secondary', 'data-inspect-gateway')}</div>` : ''}</div>` : ''}
        ${gatewayRemovals.filter(job => !['completed', 'cancelled'].includes(job.status)).slice(0, 3).map(job => `<div class="comp-job" role="status"><span>${e(t(job.payload?.force ? '强制删除网关' : job.payload?.gateway ? '删除已部署网关' : '删除网关模板'))} · #${e(job.id)} · ${e(jobStateLabel(job.status))}</span>${job.error ? `<small class="negative">${e(job.error)}</small>` : ''}</div>`).join('')}
        ${(gateway.instances || []).map(vm => `<div class="comp-row nc-gateway-instance"><div class="comp-info"><strong>#${e(vm.vmid)} · ${e(vm.name)}</strong><small>${e(vm.ip || '—')} · v${e(vm.version)}${vm.needsUpgrade ? ' · 有可用升级' : ''}${vm.upgradeRecovery === 'verified' ? ' · 旧版本恢复校验通过' : vm.upgradeRecovery === 'unconfirmed' ? ' · 上次升级未确认，请查看任务' : ''}</small></div><div class="comp-actions">${vm.needsUpgrade ? btn(upgrading ? '升级中...' : '升级网关', 'secondary', `data-upgrade-gateway="${e(vm.id)}"` + (gatewayBusy ? ' disabled' : ''), 'refresh') : ''}${btn('删除已部署网关', 'secondary danger', `data-delete-gateway="${e(vm.id)}"` + (gatewayBusy ? ' disabled' : ''))}${btn('强制删除', 'text-btn danger', `data-force-delete-gateway="${e(vm.id)}"` + (gatewayBusy ? ' disabled' : ''))}</div></div>`).join('')}
        ${gatewayDeploymentFields}
        ${btn(deploying ? '部署中' : '部署生产网关', gateway.installed ? 'primary' : 'secondary', 'data-deploy-gateway' + (gatewayBusy || !gateway.ready || !gatewayNetworkOptions.length ? ' disabled' : ''), 'plus')}
      </section>
    </div>` : '';
    const jobsPanel = `<div class="nc-panel" ${activeTab === 'jobs' ? '' : 'hidden'}>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3>最近下载与导入任务（${visibleJobs.length}）</h3></div>
        ${jobsHtml ? `<div class="comp-jobs">${jobsHtml}</div>` : '<p class="muted">暂无下载或导入任务记录。</p>'}
      </div>
    </div>`;

    const images = imageData?.images || [];
    const writableImages = Boolean(imageData?.sshEnabled);
    const storageChoices = (imageData?.storages || []).map(storage => [storage.id, `${storage.id}${storage.available ? ` · 可用 ${formatBytes(storage.available)}` : ''}`]);
    const imagePanel = `<div class="nc-panel" data-node-image-panel ${activeTab === 'images' ? '' : 'hidden'}>
      <div data-node-image-notices ${imageError || imageData?.warnings?.length || (imageData && !writableImages) ? '' : 'hidden'}>${imageNoticesHtml()}</div>
      <div class="nc-card-block">
        <div class="nc-block-head"><h3 data-node-image-count>节点镜像（${images.length}）</h3>${btn('刷新列表', 'secondary', 'data-refresh-node-images', 'refresh')}</div>
        <div data-node-image-list>${imageListHtml()}</div>
      </div>
      ${writableImages ? `<div class="nc-card-block">
        <div class="nc-block-head"><h3>远程添加镜像</h3></div>
        <div class="nc-image-add-grid">
          ${field('HTTPS 镜像直链', input('node-image-url', { type: 'text', inputmode: 'url', maxlength: 4096, value: imageDraft.url, placeholder: 'https://example.com/image.iso' }))}
          ${field('保存名称', input('node-image-filename', { maxlength: 200, value: imageDraft.filename, placeholder: '留空时从链接提取' }))}
          <label class="field" data-node-image-storage hidden><span>ISO 存储</span>${select('node-image-storage', storageChoices, imageDraft.storage || storageChoices[0]?.[0], storageChoices.length ? '' : '没有可用的 ISO 存储')}</label>
        </div>
        <div class="nc-image-add-actions">${btn('开始下载', 'primary', 'data-download-node-image', 'cloud')}</div>
        <small class="muted">支持 ISO、QCOW2、IMG、RAW 和 VMA 归档，单个文件上限 64 GiB。</small>
      </div>` : ''}
      <div data-node-image-jobs ${jobsList.some(job => job.type === 'node_image_download') ? '' : 'hidden'}>${imageJobsHtml(jobsList)}</div>
    </div>`;

    const subTabs = `<div class="nc-subtabs" role="tablist">
      <button type="button" class="nc-subtab${activeTab === 'templates' ? ' is-active' : ''}" data-nc-tab="templates">系统模板 (${templates.length})</button>
      <button type="button" class="nc-subtab${activeTab === 'rescue' ? ' is-active' : ''}" data-nc-tab="rescue">救援镜像</button>
      <button type="button" class="nc-subtab${activeTab === 'images' ? ' is-active' : ''}" data-nc-tab="images">${imageTabLabel(images.length)}</button>
      ${gateway ? `<button type="button" class="nc-subtab${activeTab === 'services' ? ' is-active' : ''}" data-nc-tab="services">服务组件</button>` : ''}
      <button type="button" class="nc-subtab${activeTab === 'jobs' ? ' is-active' : ''}" data-nc-tab="jobs">${jobsTabLabel(jobsList.length, activeJobCount)}</button>
    </div>`;

    // Only carry the draft across renders of this node's component dialog.
    const previousFields = componentContent.querySelector('.nc-gateway-deployment-fields');
    const gatewayDetailsOpen = componentContent.querySelector('.nc-gateway-details')?.open;
    const previousError = isCurrent() ? dialog.querySelector('.form-error')?.textContent : '';
    const showGateway = gateway && activeTab === 'services';
    modal(`节点模板与组件 · ${nodeId}`,
      `<div class="nc-modal-body">${showGateway ? '' : statusSummary}${subTabs}${templatesPanel}${rescuePanel}${imagePanel}${gatewayPanel}${jobsPanel}</div>`,
      '刷新状态', async () => {
        if (imageAction) return;
        if (activeTab === 'images') await refreshImages();
        else await renderModal();
      }, { draft: false, preserveFeedback: true });
    dialog.classList.add('wizard-dialog');
    const closeBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
    if (closeBtn) closeBtn.textContent = showGateway ? t('关闭窗口') : '关闭';
    const content = dialog.querySelector('.modal-content');
    componentContent = content;
    const errorBox = dialog.querySelector('.form-error');
    if (errorBox && previousError) errorBox.textContent = previousError;
    const deployButton = content.querySelector('[data-deploy-gateway]');
    const refreshButton = dialog.querySelector('.modal-footer [type="submit"]');
    if (refreshButton && gateway) refreshButton.formNoValidate = true;
    if (showGateway) {
      refreshButton.className = 'btn text-btn';
      closeBtn.before(refreshButton);
      closeBtn.after(deployButton);
      content.querySelector('.nc-gateway-details').open = Boolean(gatewayDetailsOpen);
    }
    if (gateway && previousFields && !resetGateway) {
      for (const control of previousFields.querySelectorAll('[name]')) {
        if (control.name === 'gatewayAddressId' && !control.options.length) continue;
        content.querySelector(`[name="${control.name}"]`).value = control.value;
      }
    }
    if (activeTab === 'templates') {
      closeBtn?.insertAdjacentHTML('beforebegin', '<p class="nc-image-delete-feedback" data-template-feedback role="status"></p>');
      if (templateDeleteFeedback) showTemplateFeedback(templateDeleteFeedback);
    }
    if (activeTab === 'images') closeBtn?.insertAdjacentHTML('beforebegin', '<p class="nc-image-delete-feedback" role="status"></p>');
    const feedback = dialog.querySelector('.nc-image-delete-feedback');
    const closeImageConfirm = ({ restoreFocus = false } = {}) => {
      if (!imageConfirm) return;
      const row = imageConfirm;
      imageConfirm = null;
      row.classList.remove('is-confirming');
      const confirmation = row.querySelector('.nc-image-confirm');
      confirmation.hidden = true;
      confirmation.replaceChildren();
      if (restoreFocus) row.querySelector('[data-delete-node-image]').focus({ preventScroll: true });
    };
    content.querySelectorAll('[data-nc-tab]').forEach(tabBtn => tabBtn.addEventListener('click', () => runAction(tabBtn, async () => {
      if (imageAction) return;
      closeImageConfirm();
      activeTab = tabBtn.dataset.ncTab;
      if (activeTab === 'images' && (!imageData || imageInventoryDirty) && !imageLoading) {
        await fetchImages();
        imageInventoryDirty = false;
      }
      if (activeTab === 'rescue') await fetchComponents();
      await renderModal({ refreshComponents: false });
    }, '加载中...')));
    content.querySelector('[data-refresh-node-images]')?.addEventListener('click', ev => runAction(ev.currentTarget, async () => {
      if (imageAction) return;
      await refreshImages();
    }, '刷新中...'));
    const renderImagesAtScroll = async () => {
      const scrollTop = content.scrollTop;
      await renderModal({ refreshComponents: false });
      const next = dialog.querySelector('.modal-content');
      if (next) next.scrollTop = scrollTop;
    };
    const refreshImages = async () => {
      closeImageConfirm();
      imageAction = true;
      try {
        await fetchImages();
        imageInventoryDirty = false;
        if (content.isConnected) await renderImagesAtScroll();
      } finally { imageAction = false; }
    };
    const imageList = content.querySelector('[data-node-image-list]');
    imageList?.addEventListener('click', async event => {
      if (imageAction) return;
      const row = event.target.closest('.nc-image-row');
      if (!row) return;
      if (event.target.closest('[data-delete-node-image]')) {
        closeImageConfirm();
        if (feedback) feedback.textContent = '';
        imageConfirm = row;
        row.classList.add('is-confirming');
        const confirmation = row.querySelector('.nc-image-confirm');
        confirmation.innerHTML = `<div class="nc-image-confirm-main">
          <div id="node-image-delete-warning">${zNoticeCard('永久删除此镜像？此操作无法撤销。', [], 'danger')}</div>
          <div class="nc-image-confirm-actions">${btn('取消', 'secondary', 'data-cancel-node-image')}${btn('确认删除', 'danger-solid', 'data-confirm-node-image aria-describedby="node-image-delete-warning"')}</div>
        </div><p class="nc-image-delete-error" role="alert"></p>`;
        confirmation.hidden = false;
        const cancel = confirmation.querySelector('[data-cancel-node-image]');
        cancel.focus({ preventScroll: true });
        cancel.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (row !== imageConfirm) return;
      if (event.target.closest('[data-cancel-node-image]')) {
        closeImageConfirm({ restoreFocus: true });
        return;
      }
      const confirm = event.target.closest('[data-confirm-node-image]');
      if (!confirm) return;
      const cancel = row.querySelector('[data-cancel-node-image]');
      const errorBox = row.querySelector('.nc-image-delete-error');
      const { imageGroup: group, imageName: filename, imageStorage: storage } = row.dataset;
      const refresh = content.querySelector('[data-refresh-node-images]');
      const temporarilyDisabled = [cancel, refresh, ...dialog.querySelectorAll(
        '[data-close-dialog], .modal-footer [type="submit"], [data-nc-tab], [data-delete-node-image], [data-download-node-image]',
      )]
        .filter(button => button && !button.disabled);
      errorBox.textContent = '';
      imageDeleteVersion++;
      imageAction = true;
      for (const button of temporarilyDisabled) button.disabled = true;
      setBtnLoading(confirm, true, '删除中…');
      let nextFocus = confirm;
      try {
        await api(imageUrl + '?' + new URLSearchParams({ group, filename, storage }), 'DELETE');
        imageConfirm = null;
        imageData.images = imageData.images.filter(item => item.group !== group || item.filename !== filename || (item.storage || '') !== storage);
        if (!dialog.open || !content.isConnected) return;
        nextFocus = row.nextElementSibling?.querySelector('[data-delete-node-image]')
          || row.previousElementSibling?.querySelector('[data-delete-node-image]') || refresh;
        row.remove();
        if (!imageData.images.length) imageList.innerHTML = imageListHtml();
        patchImageCount(content);
        if (feedback) feedback.textContent = `已删除镜像 ${filename}`;
      } catch (error) {
        errorBox.textContent = error?.message || '删除失败，请重试';
        setBtnLoading(confirm, false);
      } finally {
        imageAction = false;
        for (const button of temporarilyDisabled) button.disabled = false;
        if (dialog.open && content.isConnected) nextFocus?.focus({ preventScroll: true });
      }
    });
    const imageInputs = Object.fromEntries(Object.keys(imageDraft).map(key => [key, content.querySelector(`[name="node-image-${key}"]`)]));
    const looksLikeIso = () => {
      try { return /\.iso$/i.test(imageDraft.filename.trim() || decodeURIComponent(new URL(imageDraft.url).pathname)); }
      catch { return /\.iso$/i.test(imageDraft.filename.trim()); }
    };
    const updateStorage = () => {
      const field = content.querySelector('[data-node-image-storage]');
      if (field) field.hidden = !looksLikeIso();
    };
    for (const [key, element] of Object.entries(imageInputs)) {
      element?.addEventListener('input', () => { imageDraft[key] = element.value; updateStorage(); });
      element?.addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); content.querySelector('[data-download-node-image]')?.click(); }
      });
    }
    updateStorage();
    content.querySelector('[data-download-node-image]')?.addEventListener('click', ev => runAction(ev.currentTarget, async () => {
      if (imageAction) return;
      const url = imageDraft.url.trim();
      const filename = imageDraft.filename.trim();
      const storage = looksLikeIso() ? imageInputs.storage?.value || '' : '';
      if (!url) throw new Error('请填写镜像 HTTPS 直链');
      if (looksLikeIso() && !storage) throw new Error('请选择 ISO 存储');
      closeImageConfirm();
      imageAction = true;
      try {
        const res = await api(imageUrl, 'POST', { url, filename, storage });
        flash(`镜像下载任务已提交 #${res.job.id}`, false, componentFeedbackContext);
        compData.jobs = [res.job, ...(compData.jobs || []).filter(job => job.id !== res.job.id)];
        Object.assign(imageDraft, { url: '', filename: '', storage });
        if (content.isConnected) await renderImagesAtScroll();
      } finally { imageAction = false; }
    }, '提交中...', componentFeedbackContext));
    const repoEl = content.querySelector('#gh-template-repo');
    if (repoEl) repoEl.addEventListener('input', () => { ghRepo = repoEl.value.trim(); });
    const fetchBtn = content.querySelector('[data-fetch-gh]');
    if (fetchBtn) fetchBtn.addEventListener('click', async () => {
      fetchBtn.disabled = true;
      await loadGithubCatalog(repoEl ? repoEl.value : ghRepo);
      await renderModal({ refreshComponents: false });
    });
    content.querySelectorAll('[data-bind-cloud], [data-rename-cloud], [data-unbind-cloud], [data-prefetch-cloud]').forEach(button => button.addEventListener('click', async () => {
      const fromCatalog = button.hasAttribute('data-bind-cloud');
      const renaming = button.hasAttribute('data-rename-cloud');
      const op = fromCatalog || renaming ? 'bind-cloud' : button.hasAttribute('data-unbind-cloud') ? 'unbind-cloud' : 'prefetch';
      const idx = Number(button.dataset.bindCloud ?? button.dataset.renameCloud ?? button.dataset.unbindCloud ?? button.dataset.prefetchCloud);
      const item = fromCatalog ? ghList[idx] : cloudBindings[idx];
      const key = fromCatalog ? item?.bindingKey : item?.key;
      if (!key) return;
      const alias = cloudName(item);
      if (op === 'unbind-cloud' && !await confirmAction(t('解除「{name}」的云端映射？', { name: alias }))) return;
      const previous = fromCatalog ? cloudBindings.find(row => systemKey(row.alias) === systemKey(item.alias)) : item;
      const body = { key, alias };
      if (op === 'bind-cloud') {
        if (fromCatalog && previous && !await confirmAction(t('将「{name}」切换到 {tag}？', { name: cloudName(previous), tag: item.tag }))) return;
        const name = prompt(t('设置云端模板的自定义名称（用于商品系统选项）'), previous ? cloudName(previous) : alias)?.trim();
        if (name === undefined) return;
        if (!name || name.length > 80) { flash('自定义名称须为 1–80 个字符', true, componentFeedbackContext); return; }
        if (renaming && name === alias) return;
        body.bindingAlias = name;
        if (previous) body.previousKey = previous.key;
      }
      button.disabled = true;
      try {
        const path = `/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/${op}`;
        const result = await api(path, 'POST', body);
        if (op === 'prefetch') {
          activeTab = 'jobs';
          flash(`已提交节点模板下载任务 #${result.job.id}`, false, componentFeedbackContext);
        } else if (renaming) {
          flash(t('云端模板已改名为「{name}」', { name: cloudName(result.binding) }), false, componentFeedbackContext);
        } else if (op === 'bind-cloud') {
          if (result.job) flash(t('已绑定「{name}」，下载任务 #{id}', { name: cloudName(result.binding), id: result.job.id }), false, componentFeedbackContext);
          else flash(t('已绑定「{name}」', { name: cloudName(result.binding) }), false, componentFeedbackContext);
        } else {
          flash(t('已解除「{name}」的云端映射', { name: alias }), false, componentFeedbackContext);
        }
        await renderModal();
      } catch (error) { flash(error.message, true, componentFeedbackContext); }
      finally { button.disabled = false; }
    }));
    content.querySelectorAll('[data-import-gh]').forEach(button => button.addEventListener('click', async () => {
      const idx = Number(button.dataset.importGh);
      const item = ghList[idx];
      if (!item) return;
      const alias = item.archiveKind === 'multipart' ? item.alias : prompt('请确认系统映射名称（用于匹配商品可选系统，例如 Ubuntu-22.04）：', item.alias || '');
      if (alias === null) return;
      const cleanAlias = alias.trim();
      if (!cleanAlias) { flash('请输入系统映射名称', true, componentFeedbackContext); return; }
      const vmidInput = prompt('目标模板 VMID（留空则自动从 PVE 分配可用 ID）：', item.recommendedVmid || '');
      if (vmidInput === null) return;
      const asDefault = await confirmAction('是否同时将导入后的模板设为本节点默认模板？', {
        confirmTitle: '设为默认', cancelTitle: '仅加入系统映射', tone: 'info',
      });
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/import-github`, 'POST', {
          url: item.url,
          ...(item.archiveKind === 'multipart' ? { assetId: item.id } : {}),
          filename: item.filename,
          alias: cleanAlias,
          vmid: vmidInput.trim(),
          asDefault,
          ostype: item.ostype || 'l26',
          sizeBytes: Number(item.sizeBytes || 0),
          async: true,
        });
        activeTab = 'jobs';
        flash(`已提交 GitHub 模板下载导入任务 #${res.job?.id || ''}`, false, componentFeedbackContext);
        await renderModal();
      } catch (err) {
        flash(err.message, true, componentFeedbackContext);
        button.disabled = false;
      }
    }));
    content.querySelectorAll('[data-retry-template], [data-clean-template], [data-cancel-template]').forEach(button => button.addEventListener('click', async event => {
      event.stopPropagation();
      const id = button.dataset.retryTemplate || button.dataset.cleanTemplate || button.dataset.cancelTemplate;
      const op = button.dataset.retryTemplate ? 'retry' : button.dataset.cleanTemplate ? 'template-cleanup' : 'cancel';
      if (op === 'template-cleanup' && !await confirmAction('清理此版本的暂存分卷与归档？重试时需重新下载。')) return;
      if (op === 'cancel' && !await confirmAction('取消模板任务？已下载的分卷将保留。')) return;
      button.disabled = true;
      try {
        const result = await api('/admin/jobs/' + id + '/' + op, 'POST', {});
        flash(op === 'template-cleanup' ? `已清理 ${result.deleted} 个暂存文件` : op === 'retry' ? '任务已重新入队' : result.status === 'cancelled' ? '任务已取消' : '已请求取消', false, componentFeedbackContext);
        await renderModal();
      } catch (error) { flash(error.message, true, componentFeedbackContext); }
      finally { button.disabled = false; }
    }));
    content.querySelectorAll('[data-bind-template]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const vmid = button.dataset.bindTemplate;
      const suggested = button.dataset.bindName || '';
      const alias = prompt(`为模板 #${vmid} 指定商品系统名称（例如 Ubuntu 24.04 LTS、Debian 13）：`, suggested);
      if (alias === null) return;
      const clean = alias.trim();
      if (!clean) { flash('请输入系统映射名称', true, componentFeedbackContext); return; }
      const previous = templates.find(template => template.vmid !== vmid && template.aliases.includes(clean));
      if (previous && !await confirmAction(`「${clean}」已绑定到模板 #${previous.vmid}，确定改绑到 #${vmid}？`)) return;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/bind`, 'POST', { vmid, alias: clean });
      flash(`已绑定 ${clean} → template:${vmid}`, false, componentFeedbackContext);
      await renderModal();
    }, '', componentFeedbackContext)));
    content.querySelectorAll('[data-default-template]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const vmid = button.dataset.defaultTemplate;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/bind`, 'POST', { vmid, asDefault: true });
      flash(`已将 #${vmid} 设为节点默认模板`, false, componentFeedbackContext);
      await renderModal();
    }, '', componentFeedbackContext)));
    content.querySelectorAll('[data-unbind-alias]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const alias = button.dataset.unbindAlias;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/templates/unbind`, 'POST', { alias });
      flash(`已解除映射 ${alias}`, false, componentFeedbackContext);
      await renderModal();
    }, '', componentFeedbackContext)));
    content.querySelectorAll('[data-delete-node-template]').forEach(button => {
      const vmid = button.dataset.deleteNodeTemplate;
      const tpl = templates.find(row => String(row.vmid) === vmid);
      if (!tpl) return;
      if (deletions.vmids.has(vmid)) setBtnLoading(button, true, '删除中…');
      button.addEventListener('click', async () => {
        if (confirmingTemplateDeletion || deletions.vmids.has(vmid)) return;
        const { warning, remove } = vmDeletionDetails({ nodeId, vmid: tpl.vmid, name: tpl.name, template: true });
        confirmingTemplateDeletion = true;
        try {
          const confirmed = await confirmAction(warning, {
            title: '删除模板（高危操作）', confirmTitle: '确认删除', tone: 'danger', requireDelete: true,
          });
          if (!confirmed || !isCurrent()) return;
        } finally {
          confirmingTemplateDeletion = false;
        }
        deletions.vmids.add(vmid);
        templateDeletesByNode.set(nodeId, deletions);
        setBtnLoading(button, true, '删除中…');
        showTemplateFeedback({ message: `正在删除模板 #${vmid}…` });
        let failure;
        try {
          await remove();
        } catch (error) {
          failure = error;
        } finally {
          deletions.vmids.delete(vmid);
          if (!deletions.vmids.size) templateDeletesByNode.delete(nodeId);
        }
        await deletions.finish(vmid, failure);
      });
    });
    content.querySelector('[data-install-linux-rescue]')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget;
      const url = content.querySelector('#linux-rescue-url')?.value?.trim() || '';
      const filename = content.querySelector('#linux-rescue-filename')?.value?.trim() || 'linux-rescue.iso';
      if (!url) { flash('请填写 Linux 救援 ISO 直链地址', true, componentFeedbackContext); return; }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
          componentId: 'rescue-linux-custom',
          customUrl: url,
          filename,
          kind: 'rescue_iso',
          applyToNode: true,
          async: true,
        });
        flash(res.result ? 'Linux 救援镜像已就绪并配置到节点' : `已入队 Linux 救援镜像下载任务 #${res.job?.id || ''}`, false, componentFeedbackContext);
        await renderModal();
      } catch (err) { flash(err.message, true, componentFeedbackContext); button.disabled = false; }
    });
    content.querySelector('[data-install-winpe]')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget;
      const url = content.querySelector('#win-pe-url')?.value?.trim() || '';
      const filename = content.querySelector('#win-pe-filename')?.value?.trim() || 'winpe-rescue.iso';
      if (!url) { flash('请填写 Windows PE ISO 直链地址', true, componentFeedbackContext); return; }
      button.disabled = true;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
          componentId: 'rescue-winpe',
          customUrl: url,
          filename,
          kind: 'win_rescue_iso',
          applyToNode: true,
          async: true,
        });
        flash(res.result ? 'Windows PE 救援镜像已就绪并配置到节点' : `已入队 Windows PE 下载任务 #${res.job?.id || ''}`, false, componentFeedbackContext);
        await renderModal();
      } catch (err) { flash(err.message, true, componentFeedbackContext); button.disabled = false; }
    });
    content.querySelectorAll('[data-activate-rescue]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const osType = button.dataset.activateRescue;
      const volid = button.dataset.rescueVol;
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/rescue-iso`, 'POST', { osType, volid });
      flash(`已切换启用 ${osType === 'windows' ? 'Windows PE' : 'Linux'} 救援镜像：${volid}`, false, componentFeedbackContext);
      await renderModal();
    }, '切换中...', componentFeedbackContext)));
    content.querySelectorAll('[data-pick-rescue-iso]').forEach(button => button.addEventListener('click', () => runAction(button, async () => {
      const osType = button.dataset.pickRescueIso;
      const volid = content.querySelector(`[name="pickIso-${osType}"]`)?.value || '';
      if (!volid) { flash('请先选择镜像', true, componentFeedbackContext); return; }
      await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/rescue-iso`, 'POST', { osType, volid });
      flash(`已切换启用 ${osType === 'windows' ? 'Windows PE' : 'Linux'} 救援镜像：${volid}`, false, componentFeedbackContext);
      await renderModal();
    }, '切换中...', componentFeedbackContext)));
    const removeGateway = async (button, vm, force = false) => {
      if (confirmingTemplateDeletion || gatewayRemovalPending || removingGateway) return;
      confirmingTemplateDeletion = true;
      let confirmed;
      try {
        confirmed = await confirmAction(vm
          ? t(force
            ? '将关闭并永久删除此网关虚拟机及其磁盘，一并删除关联网站配置、证书配置及待执行的网站任务，清除网关登记并释放预留地址。关联网站将无法访问，请确认已完成备份。'
            : '将关闭并永久删除此网关虚拟机及其磁盘，清除网关登记并释放预留地址。请先清理关联网站。') + ` #${vm.vmid} · ${vm.name}`
          : t('将删除节点上的网关模板文件及未完成的下载文件，后续部署需要重新下载。'), {
          title: vm ? (force ? '强制删除网关' : '删除已部署网关') : '删除网关模板', confirmTitle: force ? '确认强制删除' : '确认删除', tone: 'danger', requireDelete: true,
        });
      } finally { confirmingTemplateDeletion = false; }
      if (!confirmed || !isCurrent()) return;
      gatewayRemovalPending = true;
      button.disabled = true;
      submitBackgroundTask(async () => {
        try {
          const componentId = vm ? gateway.id : gateway.downloadId;
          const query = vm ? '?gatewayId=' + encodeURIComponent(vm.id) + (force ? '&force=1' : '') : '';
          const result = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/${encodeURIComponent(componentId)}${query}`, 'DELETE');
          if (isCurrent()) await renderModal();
          while (true) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const { jobs } = await api('/admin/compute-nodes/' + encodeURIComponent(nodeId) + '/jobs');
            const job = jobs.find(row => row.id === result.job.id);
            if (!job) throw new Error('网关删除任务状态暂不可用，请查看任务列表');
            if (job.status === 'completed') return;
            if (['failed', 'cancelled'].includes(job.status)) throw new Error(job.error || '网关删除失败，请查看任务列表');
          }
        } catch (error) {
          gatewayRemovalPending = false;
          if (isCurrent()) await renderModal();
          throw error;
        } finally {
          gatewayRemovalPending = false;
          if (button.isConnected !== false) button.disabled = false;
        }
      }, { pending: '正在提交服务组件删除任务', success: vm ? (force ? '网关及关联网站配置已删除' : '网关已删除') : '网关模板已删除',
        failure: '网关删除状态暂不可用，请查看任务列表', closeDialog: false,
        context: componentFeedbackContext,
        refresh: async () => { if (isCurrent()) await renderModal(); } });
    };
    content.querySelector('[data-delete-gateway-template]')?.addEventListener('click', event => removeGateway(event.currentTarget));
    content.querySelectorAll('[data-delete-gateway]').forEach(button => button.addEventListener('click', () => {
      const vm = gateway.instances?.find(row => String(row.id) === button.dataset.deleteGateway);
      if (vm) return removeGateway(button, vm);
    }));
    content.querySelectorAll('[data-force-delete-gateway]').forEach(button => button.addEventListener('click', () => {
      const vm = gateway.instances?.find(row => String(row.id) === button.dataset.forceDeleteGateway);
      if (vm) return removeGateway(button, vm, true);
    }));
    content.querySelectorAll('[data-upgrade-gateway]').forEach(button => button.addEventListener('click', async () => {
      const vm = gateway.instances?.find(row => String(row.id) === button.dataset.upgradeGateway);
      if (!vm) return;
      if (!await confirmAction(`将升级网关虚拟机 #${vm.vmid}，保留当前路由、证书和配置。升级失败会自动恢复旧版本并校验服务状态。`, { title: '升级反向代理网关', confirmTitle: '确认升级' })) return;
      submitBackgroundTask(async () => {
        const result = await api('/admin/compute-nodes/' + encodeURIComponent(nodeId) + '/gateways/' + encodeURIComponent(vm.id) + '/upgrade', 'POST', {});
        if (result.upToDate) return;
        const jobId = result.job.id;
        flash('网关升级任务已提交 #' + jobId, false, componentFeedbackContext);
        while (true) {
          await new Promise(resolve => setTimeout(resolve, 2000));
          const { jobs } = await api('/admin/compute-nodes/' + encodeURIComponent(nodeId) + '/jobs');
          const job = jobs.find(row => row.id === jobId);
          if (!job) throw new Error('网关升级任务状态暂不可用，请查看任务列表');
          if (job.status === 'completed') return;
          if (['failed', 'cancelled'].includes(job.status)) throw new Error(job.error || '网关升级失败，请查看恢复结果');
        }
      }, { pending: '正在提交网关升级任务', success: '网关升级已完成，服务校验通过',
        failure: '网关升级状态暂不可用，请查看任务列表', closeDialog: false,
        context: componentFeedbackContext,
        refresh: async () => { if (isCurrent()) await renderModal(); } });
    }));
    content.querySelector('[data-download-gateway]')?.addEventListener('click', event => runAction(event.currentTarget, async () => {
      const result = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
        componentId: gateway.downloadId, applyToNode: false, async: true,
      });
      flash(t('网关模板下载任务已提交') + ' #' + result.job.id, false, componentFeedbackContext);
      if (content.isConnected && dialog.open) await renderModal();
    }, '', componentFeedbackContext));
    content.querySelector('[data-inspect-gateway]')?.addEventListener('click', () => {
      dialog.close();
      goTo(`/cloud-servers/server?nodeId=${encodeURIComponent(nodeId)}&vmid=${encodeURIComponent(gatewayJob.payload.vmid)}&from=vms`);
    });
    deployButton?.addEventListener('click', event => runAction(event.currentTarget, async () => {
      const fields = {
        'network.addressId': content.querySelector('[name="gatewayAddressId"]'),
        'network.gateway': content.querySelector('[name="gatewayDefaultGateway"]'),
        'network.dnsServers': content.querySelector('[name="gatewayDnsServers"]'),
        'network.publicIngress': content.querySelector('[name="gatewayPublicIngress"]'),
        'resources.cpus': content.querySelector('[name="gatewayCpus"]'),
        'resources.memoryGB': content.querySelector('[name="gatewayMemoryGB"]'),
        'resources.diskGB': content.querySelector('[name="gatewayDiskGB"]'),
      };
      const address = fields['network.addressId'];
      const selectedNetwork = gatewayNetworkOptions.find(network => String(network.addressId) === address.value);
      if (!selectedNetwork) return showConfigError(address, t('请先配置可用的网关内网地址'));
      for (const control of Object.values(fields)) {
        if (!control.value.trim()) return showConfigError(control, t('请填写此配置项'));
        if (control.validity && !control.validity.valid) return showConfigError(control, control.validationMessage);
      }
      const dnsInput = fields['network.dnsServers'];
      // Remove spacing inside an IPv4 address before splitting on spaces between addresses.
      const addresses = dnsInput.value.split('.').map(part => part.trim()).join('.').split(/[\s,，;；]+/).filter(Boolean);
      const dnsServers = [...new Set(addresses)];
      const validDns = value => {
        if (value.includes(':')) return /^[a-f0-9:.]+$/i.test(value) && URL.canParse('http://[' + value + ']/');
        const octets = value.split('.');
        return octets.length === 4 && octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
      };
      if (!dnsServers.length || dnsServers.length > 3 || !dnsServers.every(validDns)) {
        return showConfigError(dnsInput, t('请填写 1 至 3 个有效的 DNS 服务器 IP 地址，多个地址用逗号或空格分隔'));
      }
      dnsInput.value = dnsServers.join(', ');
      const network = {
        ...selectedNetwork, gateway: fields['network.gateway'].value.trim(), dnsServers,
        publicIngress: fields['network.publicIngress'].value.trim(),
      };
      const resources = {
        cpus: Number(fields['resources.cpus'].value),
        memoryGB: Number(fields['resources.memoryGB'].value),
        diskGB: Number(fields['resources.diskGB'].value),
      };
      if (!await confirmAction(t('将新建一台生产反向代理网关虚拟机，并启用销毁保护。请确认公网入口、DNS 和资源配置正确。') + ' '
          + `${network.bridge} · ${network.ip}/${network.prefix} · DNS ${dnsServers.join(', ')} · ${network.publicIngress} · ${resources.cpus} vCPU · ${resources.memoryGB} GiB · ${resources.diskGB} GiB`, {
        title: '部署反向代理网关', confirmTitle: '确认部署',
      })) return;
      let result;
      try {
        result = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', {
          componentId: gateway.id, mode: 'public', sha256: gateway.sha256, network, resources,
        });
      } catch (error) {
        if (!content.isConnected || !Object.hasOwn(fields, error.field)) throw error;
        return showConfigError(fields[error.field], t(error.message));
      }
      flash(t('网关部署任务已提交') + ' #' + result.job.id, false, componentFeedbackContext);
      if (content.isConnected && dialog.open) await renderModal({ resetGateway: true });
    }, '', componentFeedbackContext));
    content.querySelectorAll('[data-install-comp]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true;
      const cid = button.dataset.installComp;
      try {
        const res = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/components/install`, 'POST', { componentId: cid, applyToNode: true, async: true });
        flash(res.result ? '组件已就绪并应用到节点' : `已入队下载任务 #${res.job?.id || ''}`, false, componentFeedbackContext);
        await renderModal();
      } catch (err) { flash(err.message, true, componentFeedbackContext); button.disabled = false; }
    }));
    content.querySelectorAll('[data-retry-node-job]').forEach(button => button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const result = await api(`/admin/jobs/${button.dataset.retryNodeJob}/retry`, 'POST', {});
        flash(`网关任务已继续 #${result.id}`, false, componentFeedbackContext);
        await renderModal();
      } catch (error) {
        flash(error.message, true, componentFeedbackContext);
        button.disabled = false;
      }
    }));

    const hasActiveNodeJobs = (data.jobs || []).some(j => ['pending', 'running'].includes(j.status));
    if (hasActiveNodeJobs && !pollTimer && typeof setInterval === 'function') {
      pollTimer = setInterval(async () => {
        if (!isCurrent()) { clearPoll(); return; }
        if (pollingBusy || confirmingTemplateDeletion || imageAction || imageConfirm || imageLoading) return;
        const currentContent = dialog.querySelector('.modal-content');
        if (!currentContent?.querySelector('.nc-modal-body')) { clearPoll(); return; }
        pollingBusy = true;
        try {
          const jobsRes = await api(`/admin/compute-nodes/${encodeURIComponent(nodeId)}/jobs`);
          if (!dialog.open || !currentContent.isConnected || confirmingTemplateDeletion || imageAction || imageConfirm) return;
          const nextJobs = jobsRes.jobs || [];
          const previousJobs = compData?.jobs || [];
          for (const job of nextJobs) {
            if (job.type === 'node_component_delete' && ['completed', 'failed'].includes(job.status)
                && previousJobs.some(previous => previous.id === job.id && ['pending', 'running'].includes(previous.status))) {
              flash(job.status === 'completed' ? '服务组件已删除' : job.error || '服务组件删除失败', job.status === 'failed', componentFeedbackContext);
            }
            if (job.type === 'node_gateway_upgrade' && ['completed', 'failed'].includes(job.status)
                && previousJobs.some(previous => previous.id === job.id && ['pending', 'running'].includes(previous.status))) {
              flash(job.status === 'completed' ? '网关升级已完成，服务校验通过' : job.error || '网关升级失败，已反馈恢复结果', job.status === 'failed', componentFeedbackContext);
            }
          }
          const prevActive = previousJobs.some(j => ['pending', 'running'].includes(j.status));
          const nextActiveCount = nextJobs.filter(j => ['pending', 'running'].includes(j.status)).length;
          const nextActive = nextActiveCount > 0;
          const newDownloads = nextJobs.some(j => j.status === 'completed' && j.type !== 'node_maintenance'
            && previousJobs.some(prev => prev.id === j.id && prev.status !== 'completed'));
          // Keep the image form intact and refresh component readiness on leaving that tab.
          if (newDownloads || (prevActive && !nextActive)) componentsDirty = true;
          if (compData) compData.jobs = nextJobs;
          if (activeTab === 'images') {
            const jobSection = currentContent.querySelector('[data-node-image-jobs]');
            const jobsMarkup = imageJobsHtml(nextJobs);
            if (jobSection.innerHTML !== jobsMarkup) jobSection.innerHTML = jobsMarkup;
            jobSection.hidden = !jobsMarkup;
            currentContent.querySelector('[data-nc-tab="jobs"]').textContent = jobsTabLabel(nextJobs.length, nextActiveCount);
            if (newDownloads) imageInventoryDirty = true;
            if (imageInventoryDirty) {
              const version = imageDeleteVersion;
              const canApplyInventory = () => dialog.open && currentContent.isConnected && activeTab === 'images'
                && !imageConfirm && !imageAction && version === imageDeleteVersion;
              if (!(await fetchImages(canApplyInventory)) || !canApplyInventory()) return;
              imageInventoryDirty = false;
              const notices = currentContent.querySelector('[data-node-image-notices]');
              notices.innerHTML = imageNoticesHtml();
              notices.hidden = !notices.innerHTML.trim();
              patchImageCount(currentContent);
              currentContent.querySelector('[data-node-image-list]').innerHTML = imageListHtml();
            }
            if (!nextActive) clearPoll();
            return;
          }
          if (newDownloads) imageData = null;
          if (componentsDirty) await fetchComponents();
          const activeEl = document.activeElement;
          if (activeEl && currentContent.contains(activeEl) && activeEl.matches('input, textarea, select')) {
            patchJobProgress(currentContent, nextJobs);
            if (!nextActive) activeEl.addEventListener('blur', () => {
              if (currentContent.isConnected && !imageAction && !imageConfirm) void renderModal({ refreshComponents: false });
            }, { once: true });
            return;
          }
          const scrollTop = currentContent.scrollTop;
          await renderModal({ refreshComponents: false });
          const newContent = dialog.querySelector('.modal-content');
          if (newContent) newContent.scrollTop = scrollTop;
        } catch { /* Retry polling on the next tick. */ }
        finally { pollingBusy = false; }
      }, 1200);
    } else if (!hasActiveNodeJobs) {
      clearPoll();
    }
  };
  dialog?.addEventListener?.('close', clearPoll, { once: true });
  const ghPromise = loadGithubCatalog(ghRepo).then(() => { if (dialog?.open && compData && activeTab === 'templates') return renderModal({ refreshComponents: false }); }).catch(() => {});
  await fetchComponents();
  await renderModal({ refreshComponents: false });
  await ghPromise;
}
const templateDeletesByNode = new Map();

export async function bindingModal(nodeId) {
  modal('节点网卡绑定 · ' + nodeId, '<div class="network-binding-form"><div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在读取节点网桥…</span></div></div>', '保存', async () => {}, { draft: false });
  dialog.classList.add('wizard-dialog');
  const loadingContent = dialog.querySelector('.modal-content');
  const [data, discovery] = await Promise.all([
    api('/admin/network-bindings'),
    api('/admin/compute-nodes/' + encodeURIComponent(nodeId) + '/discover', 'POST', {}).catch(err => ({ _error: err.message })),
  ]);
  if (!dialog.open || dialog.querySelector('.modal-content') !== loadingContent) return;
  const binding = (data.bindings || []).find(row => row.nodeId === nodeId) || {};
  const rawNets = Array.isArray(discovery?.networks) ? discovery.networks : [];
  const bridgeNets = rawNets.filter(n => ['bridge', 'OVSBridge', 'vnet'].includes(String(n.type || '')) || /^vmbr\d+/i.test(String(n.iface || '')));
  const inferBridgeType = (net) => {
    if (!net) return 'linux-bridge';
    if (String(net.type) === 'OVSBridge') return 'ovs-bridge';
    if (String(net.type) === 'vnet') return 'sdn';
    return net.vlanAware ? 'vlan-aware' : 'linux-bridge';
  };
  const bridgeLabel = (net) => {
    const tags = [];
    if (net.type === 'OVSBridge') tags.push('OVS');
    else if (net.vlanAware) tags.push('VLAN-aware');
    if (net.cidr || net.address) tags.push(net.cidr || net.address);
    if (net.bridgePorts) tags.push('端口 ' + net.bridgePorts);
    if (net.comments) tags.push(net.comments);
    if (!net.active) tags.push('未激活');
    return tags.length ? `${net.iface} (${tags.join(' · ')})` : net.iface;
  };
  const fieldId = name => 'network-binding-' + name;
  const selectControl = (name, options, value) => select(name, options, value, '', { id: fieldId(name), selectedContent: true });
  const bridgeControl = (name, curVal, emptyLabel) => {
    const cleanVal = String(curVal || '').trim();
    const hasCustom = cleanVal && !bridgeNets.some(n => n.iface === cleanVal);
    if (!bridgeNets.length) {
      return input(name, { id: fieldId(name), value: cleanVal, placeholder: name === 'ipv6Bridge' ? emptyLabel : name === 'natBridge' ? '如 vmbr1' : '如 vmbr0' });
    }
    const opts = [
      ['', emptyLabel],
      ...bridgeNets.map(n => [n.iface, bridgeLabel(n)]),
      ...(hasCustom ? [[cleanVal, `${cleanVal} (当前配置 · 节点未返回)`]] : []),
      ['__custom__', '手动输入其他网桥名称…'],
    ];
    return `<div class="bridge-select-wrap">
      ${selectControl(name, opts, cleanVal)}
      <input type="text" name="${e(name)}_custom" aria-label="手动网桥名称" placeholder="如 vmbr2" hidden>
    </div>`;
  };
  const discoveryBanner = bridgeNets.length ? '' : alertBox('未读取到节点网桥，请手动填写。' + (discovery?._error ? `（${e(discovery._error)}）` : ''), 'warning');
  const defaultDedBridge = binding.dedicatedBridge || bridgeNets[0]?.iface || '';
  const defaultNatBridge = binding.natBridge || (bridgeNets[1]?.iface || '');
  const row = (name, label, control) => `<div class="z-setting-row">
    <label class="z-setting-label" for="${e(fieldId(name))}">${e(label)}</label>
    <div class="z-setting-content">${control}</div>
  </div>`;
  const group = (key, title, rows, nic = '') => `<section class="z-box" aria-labelledby="network-binding-${key}">
    <div class="z-box-head"><h3 id="network-binding-${key}">${e(title)}</h3>${nic ? `<code class="badge">${e(nic)}</code>` : ''}</div>
    <div>${rows}</div>
  </section>`;
  const bridgeTypes = [['linux-bridge', 'Linux Bridge'], ['vlan-aware', 'VLAN-aware'], ['ovs-bridge', 'Open vSwitch'], ['sdn', 'SDN']];
  const typeRow = (name, value) => row(name, '网桥类型', selectControl(name, bridgeTypes, value));
  const vlanRow = (name, value) => row(name, 'VLAN', input(name, { id: fieldId(name), type: 'number', value: value ?? '', min: 1, max: 4094 }));
  const ipv6Modes = [['pool', '地址池静态分配'], ['slaac', 'SLAAC / DHCPv6 自动获取'], ['none', '不启用 IPv6']];
  const bodyHtml = `<div class="network-binding-form">
    ${discoveryBanner}
    ${group('public', '独立公网 IPv4',
      row('dedicatedBridge', '网桥', bridgeControl('dedicatedBridge', defaultDedBridge, '不配置'))
      + typeRow('dedicatedType', binding.dedicatedType || inferBridgeType(bridgeNets[0]))
      + vlanRow('dedicatedVlanTag', binding.dedicatedVlanTag))}
    ${group('nat', 'NAT 内网',
      row('natBridge', '网桥', bridgeControl('natBridge', defaultNatBridge, '不配置'))
      + typeRow('natType', binding.natType || inferBridgeType(bridgeNets[1] || bridgeNets[0]))
      + vlanRow('natVlanTag', binding.natVlanTag), 'net0')}
    ${group('ipv6', 'NAT 公网 IPv6',
      row('ipv6Mode', '分配方式', selectControl('ipv6Mode', ipv6Modes, binding.ipv6Mode || 'pool'))
      + row('ipv6Bridge', '网桥', bridgeControl('ipv6Bridge', binding.ipv6Bridge, '复用 IPv4 公网网桥'))
      + typeRow('ipv6Type', binding.ipv6Type || 'linux-bridge')
      + vlanRow('ipv6VlanTag', binding.ipv6VlanTag), 'net1')}
  </div>`;
  modal('节点网卡绑定 · ' + nodeId, bodyHtml, '保存', values => {
    const pickBridge = (name) => values[name] === '__custom__' ? (values[name + '_custom'] || '').trim() : (values[name] || '').trim();
    const payload = {
      nodeId,
      dedicatedBridge: pickBridge('dedicatedBridge'),
      dedicatedType: values.dedicatedType,
      dedicatedVlanTag: values.dedicatedVlanTag === '' ? null : Number(values.dedicatedVlanTag),
      natBridge: pickBridge('natBridge'),
      natType: values.natType,
      natVlanTag: values.natVlanTag === '' ? null : Number(values.natVlanTag),
      ipv6Bridge: pickBridge('ipv6Bridge'),
      ipv6Mode: values.ipv6Mode,
      ipv6Type: values.ipv6Type,
      ipv6VlanTag: values.ipv6VlanTag === '' ? null : Number(values.ipv6VlanTag),
    };
    submitBackgroundTask(() => api('/admin/network-bindings', 'PUT', payload), {
      success: '节点网卡绑定已保存', failure: '节点网卡绑定保存失败，请检查网桥设置',
    });
  });
  dialog.classList.add('wizard-dialog');

  const bindBridgeSync = (bridgeField, typeField) => {
    const sel = dialog.querySelector('[name="' + bridgeField + '"]');
    const customInput = dialog.querySelector('[name="' + bridgeField + '_custom"]');
    const typeSel = dialog.querySelector('[name="' + typeField + '"]');
    if (!sel || sel.tagName !== 'SELECT') return;
    if (customInput) customInput.hidden = sel.value !== '__custom__';
    sel.addEventListener('change', () => {
      const isCustom = sel.value === '__custom__';
      if (customInput) {
        customInput.hidden = !isCustom;
        if (isCustom) customInput.focus();
      }
      const found = bridgeNets.find(n => n.iface === sel.value);
      if (found && typeSel) typeSel.value = inferBridgeType(found);
    });
  };
  bindBridgeSync('dedicatedBridge', 'dedicatedType');
  bindBridgeSync('natBridge', 'natType');
  bindBridgeSync('ipv6Bridge', 'ipv6Type');
}
export function renderConfigField(item) {
  const tags = [
    item.requiresRestart ? statusBadge('warning', '重启生效') : statusBadge('active', '热重载'),
    item.source === 'config-center' ? statusBadge('', '已保存') : item.source === 'env' ? statusBadge('', '环境变量') : ''
  ].filter(Boolean).join('');
  if (item.type === 'boolean') {
    return `<div class="setting-switch-row">
      <div class="setting-switch-meta">
        <strong>${e(item.label)}</strong>
        <small><code>${e(item.key)}</code> · ${tags}</small>
      </div>
      <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(item.key)}" aria-label="${e(item.label)}" ${item.value === '1' ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
    </div>`;
  }
  let control;
  if (item.type === 'select') {
    control = field(item.label, select(item.key, item.options || [], item.value || ''));
  } else if (item.secret) {
    control = field(item.label, input(item.key, { type: 'password', value: '', placeholder: item.hasValue ? '已配置（留空不修改）' : (item.placeholder || '未配置') }))
      + (item.hasValue ? `<div class="config-secret-row"><small class="muted">已加密保存</small><label class="check switch-check"><input type="checkbox" data-clear-secret="${e(item.key)}"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>清空当前值</span></label></div>` : '');
  } else if (item.type === 'number') {
    const isYuan = item.unit === 'yuan';
    const displayVal = isYuan && item.value !== '' && item.value != null
      ? String(Math.round(Number(item.value)) / 100)
      : (item.value || '');
    control = field(item.label, input(item.key, {
      type: 'number', value: displayVal, placeholder: item.placeholder || '',
      min: item.min, max: isYuan && item.max != null ? item.max / 100 : item.max, step: item.step,
    }));
  } else {
    control = field(item.label, input(item.key, { value: item.value || '', placeholder: item.placeholder || '' }));
  }
  return `<div class="brand-field-cell">${control}<small class="muted"><code>${e(item.key)}</code> · ${tags}</small></div>`;
}
export function renderBrandPolicyCard(title, content, emptyDesc) {
  return view(title, pageHead(title, link('/', '返回首页', 'secondary', 'home')) + tile(title, content ? '<div class="prose">' + e(content) + '</div>' : empty('暂未配置内容', emptyDesc)), null, session.user ? 'console' : 'auth');
}

export function helpDocModal(existing, onSaved) {
  const row = existing || { category: '操作指南', icon: '📘', title: '', summary: '', content: '', sortOrder: 10, published: true };
  modal(existing ? `编辑帮助文档 · #${row.id}` : '新增帮助文档', `<div class="modal-grid">
    ${field('分类', select('category', [['产品指南', '产品指南'], ['用户指南', '用户指南'], ['操作指南', '操作指南'], ['疑难解答', '疑难解答']], row.category || '操作指南'))}
    ${field('图标 Emoji', input('icon', { value: row.icon || '📘', required: true, maxlength: 8, placeholder: '📘' }))}
    ${field('标题', input('title', { value: row.title || '', required: true, maxlength: 120, placeholder: '例如：如何重置服务器密码' }))}
    ${field('排序（数字越小越靠前）', input('sortOrder', { type: 'number', value: row.sortOrder ?? 10, min: 0, max: 9999 }))}
  </div>
  ${field('摘要（选填）', input('summary', { value: row.summary || '', maxlength: 240, placeholder: '一句话简介' }))}
  ${field('正文内容', area('content', '输入详细帮助说明...', row.content || '', true))}
  <label class="check switch-check"><input type="checkbox" name="published" ${row.published !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>立即发布（对客户可见）</span></label>`,
  existing ? '保存' : '创建文档', async values => {
    const payload = {
      category: values.category,
      icon: values.icon || '📘',
      title: values.title,
      summary: values.summary || '',
      content: values.content,
      sortOrder: Number(values.sortOrder || 10),
      published: values.published === 'on',
    };
    const saved = await api(existing ? `/admin/help-docs/${row.id}` : '/admin/help-docs', existing ? 'PATCH' : 'POST', payload);
    dialog.close(); onSaved(saved); flash(existing ? '帮助文档已更新' : '帮助文档已创建');
  }, { draftKey: existing ? `helpdoc:${row.id}` : 'helpdoc:new' });
}

export async function adminHelpDocsPage(section) {
  const data = await api('/admin/help-docs');
  const settingsCard = `<form class="form-card config-card" id="help-settings-form" method="post">
    <div class="config-card-head">
      <div><h2>帮助文档设置</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存设置</button></div>
    </div>
    <div class="setting-switch-list">
      <div class="setting-switch-row">
        <div class="setting-switch-meta"><strong>启用帮助文档</strong><small>开启后客户可通过侧栏和首页访问帮助文档中心</small></div>
        <label class="check switch-check" style="margin:0"><input type="checkbox" name="helpEnabled" ${data.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
      </div>
      <div class="setting-switch-row">
        <div class="setting-switch-meta"><strong>显示接口文档入口</strong><small>在帮助文档页顶部展示 API 接口文档跳转卡片</small></div>
        <label class="check switch-check" style="margin:0"><input type="checkbox" name="helpShowApiDocs" ${data.showApiDocs !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
      </div>
    </div>
    <div class="config-grid">
      <div class="brand-field-cell">${field('页面导语（选填）', input('helpIntro', { value: data.intro || '', maxlength: 1000, placeholder: '欢迎查阅使用指南与常见问题...' }))}<small class="muted">展示在客户帮助中心顶部的欢迎说明</small></div>
      <div class="brand-field-cell">${field('接口文档链接', input('docsUrl', { value: data.docsUrl || '', maxlength: 240, placeholder: '/api-docs.md 或 https://docs.example.com' }))}<small class="muted">点击「接口文档入口」时跳转的目标地址</small></div>
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const docRow = row => record(row, [
    `#${row.id}`,
    `${e(row.icon || '📘')} ${e(row.category)}`,
    `<strong>${e(row.title)}</strong>${row.summary ? `<small>${e(row.summary)}</small>` : ''}`,
    String(row.sortOrder ?? 10),
    statusBadge(row.published !== false ? 'active' : 'pending', row.published !== false ? '已发布' : '草稿'),
    btn('编辑', 'text-btn', `data-edit-help-doc="${row.id}"`) + btn('删除', 'text-btn danger', `data-delete-help-doc="${row.id}"`),
  ], {
    search: `${row.title} ${row.category} ${row.summary || ''} ${row.content || ''}`,
  });
  let rows = (data.docs || []).map(docRow);
  return adminTab(section, {
    title: '帮助文档',
    action: btn('新增文档', 'primary', 'data-new-help-doc', 'plus'),
    afterNavigation: settingsCard,
    placeholder: '搜索文档标题、分类或摘要',
    columns: ['ID', '分类', '标题', '排序', '状态', '操作'],
    orderBy: { 0: r => r.id, 3: r => Number(r.sortOrder || 0) },
    rows,
    emptyMarkup: empty('暂无帮助文档', '', '', 'book'),
    afterMount: (root, replaceRows) => {
      const save = doc => {
        if (!root.isConnected) return;
        rows = [...rows.filter(row => row.id !== doc.id), docRow(doc)]
          .sort((a, b) => (a.sortOrder ?? 10) - (b.sortOrder ?? 10) || a.id - b.id);
        replaceRows(rows);
      };
      root.addEventListener('click', event => {
        if (event.target.closest('[data-new-help-doc]')) helpDocModal(null, save);
        const edit = event.target.closest('[data-edit-help-doc]');
        if (edit) {
          const doc = rows.find(row => row.id === Number(edit.dataset.editHelpDoc));
          if (doc) helpDocModal(doc, save);
        }
        const button = event.target.closest('[data-delete-help-doc]');
        if (!button) return;
        const doc = rows.find(row => row.id === Number(button.dataset.deleteHelpDoc));
        if (!doc) return;
        localAction('删除帮助文档', '删除后客户将无法在帮助中心看到此文章。', () => {
          dialog.close();
          replaceRows(rows = rows.filter(row => row.id !== doc.id));
          flash('正在删除帮助文档…');
          void api(`/admin/help-docs/${doc.id}`, 'DELETE').then(() => {
            flash('帮助文档已删除');
          }).catch(error => {
            if (error.status === 404) return flash('帮助文档已删除');
            save(doc);
            flash(`删除未确认，已恢复列表记录。${error.message}`, true);
          });
        });
      });
      setupForm('#help-settings-form', async (values, form) => {
        const saved = await api('/admin/branding', 'PUT', {
          helpEnabled: form.elements.helpEnabled?.checked ?? true,
          helpShowApiDocs: form.elements.helpShowApiDocs?.checked ?? true,
          helpIntro: values.helpIntro || '',
          docsUrl: values.docsUrl || '',
        });
        session.branding = saved;
        if (form.isConnected) {
          form.elements.helpEnabled.checked = saved.helpEnabled !== false;
          form.elements.helpShowApiDocs.checked = saved.helpShowApiDocs !== false;
          form.elements.helpIntro.value = saved.helpIntro || '';
          form.elements.docsUrl.value = saved.docsUrl || '';
          const helpLink = document.querySelector('#sidebar a[href="/help"]');
          if (saved.helpEnabled === false) helpLink?.remove();
          else if (!helpLink) document.querySelector('#sidebar a[href="/notices"]')
            ?.insertAdjacentHTML('beforebegin', menuLink('/help', '帮助文档', 'book'));
        }
        flash('帮助文档设置已保存');
      });
    },
  });
}

export async function adminBrandingPage(section) {
  const data = await api('/admin/branding');
  let logoDataUrl = data.logoUrl || '';
  let logoLinkMode = Boolean(logoDataUrl && !logoDataUrl.startsWith('data:'));

  const logoPreviewHtml = () => {
    const thumb = logoDataUrl
      ? '<img class="brand-logo-preview-img" src="' + e(logoDataUrl) + '" alt="徽标预览">'
      : '<span class="brand-mark">' + e((data.siteName || 'I').slice(0, 1).toUpperCase()) + '</span>';
    const meta = !logoDataUrl
      ? '<strong>未设置自定义徽标</strong><small>当前使用站点首字母默认徽标</small>'
      : logoDataUrl.startsWith('data:')
        ? '<strong>本地已上传图片</strong><small>Base64 Data URL</small>'
        : '<strong>网络图片链接</strong><small>' + e(logoDataUrl) + '</small>';
    return '<div class="brand-logo-preview">' + thumb + '<div class="brand-logo-meta">' + meta + '</div></div>';
  };

  const formBody = '<form class="form-card config-card" id="branding-form" method="post">'
    + '<div class="config-card-head"><div><h2>系统信息</h2></div><div class="action-row">' + btn('重置', 'secondary', 'data-brand-reset') + '<button class="btn primary" type="submit">保存更改</button></div></div>'
    + '<div class="config-grid">'
    + '<div class="brand-field-cell">' + field('系统名称', input('siteName', { value: data.siteName || 'IDC 控制台', required: true, maxlength: 80, placeholder: 'IDC 控制台' })) + '<small class="muted">在整个应用程序中显示的名称</small></div>'
    + '<div class="brand-field-cell">' + field('服务器地址', input('serverUrl', { value: data.serverUrl || '', maxlength: 240, placeholder: 'https://idc.example.com' })) + '<small class="muted">服务器的公开 URL，用于回调、Webhook 和其他外部集成</small></div>'
    + '<div class="brand-field-cell">' + field('异步任务对外地址', input('asyncTaskUrl', { value: data.asyncTaskUrl || '', maxlength: 240, placeholder: 'https://media.example.com/tasks' })) + '<small class="muted">异步任务与备份传输的公开基础地址；留空时回退到服务器地址</small></div>'
    + '<div class="brand-field-cell">' + field('文档链接', input('docsUrl', { value: data.docsUrl || '', maxlength: 240, placeholder: '/api-docs.md 或 https://docs.example.com' })) + '<small class="muted">您的帮助文档与接口文档站点链接</small></div>'
    + '</div>'
    + '<div class="brand-logo-block">'
    + '<div class="brand-logo-head"><span class="brand-block-title">徽标</span>' + btn(logoLinkMode ? '切换为本地上传图片' : '切换为填入网络图片链接', 'text-btn', 'data-brand-logo-mode') + '</div>'
    + '<div class="brand-logo-box" id="brand-logo-box"><div id="brand-logo-preview-wrap">' + logoPreviewHtml() + '</div><div class="brand-logo-actions">'
    + '<input type="file" id="brand-logo-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden>'
    + '<span id="brand-logo-url-wrap" ' + (logoLinkMode ? '' : 'hidden') + '>' + input('logoUrlInput', { value: logoLinkMode ? logoDataUrl : '', placeholder: 'https://example.com/logo.png 或 /logo.png' }) + '</span>'
    + btn(logoDataUrl ? '更换图片' : '上传图片', 'secondary', 'data-brand-logo-upload')
    + btn('移除图片', 'secondary danger', 'data-brand-logo-remove')
    + '</div></div>'
    + '<small class="muted">系统徽标图片（本地上传将自动内嵌保存，无需第三方图床；亦可填入网络图片链接）</small>'
    + '</div>'
    + '<div class="brand-field-cell">' + field('页脚', area('footerText', '© 2026 您的公司。保留所有权利。', data.footerText || '', false)) + '<small class="muted">显示在页面底部的页脚文本</small></div>'
    + '<div class="brand-field-cell">' + field('关于', area('aboutHtml', '输入说明内容（例如关于我们的介绍）', data.aboutHtml || '', false)) + '<small class="muted">用于站点「关于我们」页面展示</small></div>'
    + '<div class="brand-field-cell">' + field('首页内容', area('homeContent', '欢迎使用我们的控制台...', data.homeContent || '', false)) + '<small class="muted">控制台首页展示的欢迎内容与公告说明（留空则不显示额外卡片）</small></div>'
    + '<div class="brand-field-cell">' + field('用户协议', area('userAgreement', '输入用户协议内容，留空以禁用协议展示', data.userAgreement || '', false)) + '<small class="muted">留空以禁用用户协议入口；支持长文本协议条款</small></div>'
    + '<div class="brand-field-cell">' + field('隐私政策', area('privacyPolicy', '输入隐私政策内容，留空以禁用隐私政策展示', data.privacyPolicy || '', false)) + '<small class="muted">留空以禁用隐私政策入口</small></div>'
    + '<div class="section-label social-label">可用性监控设置</div>'
    + '<div class="wizard-checks">'
    + '<label class="check switch-check"><input type="checkbox" name="availabilityEnabled" ' + (data.availabilityEnabled !== false ? 'checked' : '') + '><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用可用性监控</span></label>'
    + '<label class="check switch-check"><input type="checkbox" name="availabilityProbeNodes" ' + (data.availabilityProbeNodes !== false ? 'checked' : '') + '><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>实时探测已启用计算节点</span></label>'
    + '</div>'
    + '<div class="brand-field-cell">' + field('监控页公告备注（选填）', input('availabilityNote', { value: data.availabilityNote || '', maxlength: 1000, placeholder: '例如：所有节点运行正常，每周日凌晨例行维护' })) + '<small class="muted">展示在可用性监控页顶部的说明文字</small></div>'
    + '<p class="form-error" role="alert"></p>'
    + '</form>';

  return view('站点与品牌', pageHead('站点与品牌') + adminNav(section) + '<div class="config-page">' + formBody + '</div>', () => {
    const form = document.querySelector('#branding-form');
    const previewWrap = document.querySelector('#brand-logo-preview-wrap');
    const fileInput = document.querySelector('#brand-logo-file');
    const urlWrap = document.querySelector('#brand-logo-url-wrap');
    const urlInput = form.elements.logoUrlInput;
    const modeBtn = form.querySelector('[data-brand-logo-mode]');
    const refreshLogo = () => { previewWrap.innerHTML = logoPreviewHtml(); };

    modeBtn?.addEventListener('click', () => {
      logoLinkMode = !logoLinkMode;
      urlWrap.hidden = !logoLinkMode;
      modeBtn.textContent = logoLinkMode ? '切换为本地上传图片' : '切换为填入网络图片链接';
      if (logoLinkMode && !logoDataUrl.startsWith('data:')) urlInput.value = logoDataUrl;
    });
    urlInput?.addEventListener('input', () => {
      logoDataUrl = urlInput.value.trim();
      refreshLogo();
    });
    form.querySelector('[data-brand-logo-upload]')?.addEventListener('click', () => fileInput?.click());
    form.querySelector('[data-brand-logo-remove]')?.addEventListener('click', () => {
      logoDataUrl = '';
      if (urlInput) urlInput.value = '';
      if (fileInput) fileInput.value = '';
      refreshLogo();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > 300 * 1024) { flash('徽标图片大小请控制在 300 KiB 以内', true); return; }
      const reader = new FileReader();
      reader.onload = () => {
        logoDataUrl = String(reader.result || '');
        logoLinkMode = false;
        urlWrap.hidden = true;
        modeBtn.textContent = '切换为填入网络图片链接';
        refreshLogo();
      };
      reader.readAsDataURL(file);
    });
    form.querySelector('[data-brand-reset]')?.addEventListener('click', () => localAction('恢复默认品牌配置', '确定将站点名称、徽标、页脚与协议文案全部恢复为默认设置吗？', () => submitBackgroundTask(async () => {
      session.branding = await api('/admin/branding', 'PUT', defaultBranding);
    }, { success: '已重置为默认站点与品牌配置', failure: '品牌配置重置失败，请检查站点设置' })));
    setupForm('#branding-form', async values => {
      const payload = {
        siteName: values.siteName,
        serverUrl: values.serverUrl,
        asyncTaskUrl: values.asyncTaskUrl,
        docsUrl: values.docsUrl,
        logoUrl: logoLinkMode ? (values.logoUrlInput || '') : logoDataUrl,
        footerText: values.footerText,
        aboutHtml: values.aboutHtml,
        homeContent: values.homeContent,
        userAgreement: values.userAgreement,
        privacyPolicy: values.privacyPolicy,
        availabilityEnabled: form.elements.availabilityEnabled?.checked ?? true,
        availabilityProbeNodes: form.elements.availabilityProbeNodes?.checked ?? true,
        availabilityNote: values.availabilityNote || '',
      };
      const saved = await api('/admin/branding', 'PUT', payload);
      session.branding = saved;
      flash('站点与品牌配置已保存并立即生效');
      await rerender();
    });
  });
}
export const assistantHistory = [];
async function adminAssistantPage(section) {
  const llm = await api('/admin/llm-settings');
  if (!assistantHistory.length) {
    assistantHistory.push({
      role: 'assistant',
      content: '您好！我是平台大模型配置助手。您可以通过自然语言问答让我帮您：\n1) 创建/上架或修改商品（支持规格、节点、网络模式、月价、库存）\n2) 批量管理用户（改分组、启用/禁用、批量赠送余额）\n3) 批量操作虚拟机（开机/关机/重启）\n\n所有写操作都会先生成待确认方案，您点击「确认执行」后才会生效。',
      actions: [],
      mode: llm.enabled && llm.hasApiKey ? 'llm' : 'local-guided',
    });
  }

  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta"><strong>${e(title)}</strong><small>${e(desc)}</small></div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;

  const llmConfigCard = `<details class="form-card config-card" ${llm.enabled && llm.hasApiKey ? '' : 'open'}>
    <summary class="config-card-head" style="cursor:pointer;list-style:none">
      <div><h2>大模型接入设置 ${statusBadge(llm.enabled && llm.hasApiKey ? 'active' : 'pending', llm.enabled && llm.hasApiKey ? `已启用 · ${llm.model}` : '未配置（当前使用本地引导模式）')}</h2><p class="muted">支持 OpenAI 兼容接口（OpenAI / DeepSeek / OpenRouter / OneAPI / vLLM）及 Anthropic Claude；未配置时自动降级为内置本地问答引导。</p></div>
    </summary>
    <form id="llm-settings-form" method="post" style="display:grid;gap:14px;margin-top:12px">
      <div class="setting-switch-list">${switchRow('enabled', '启用外部大模型推理', '开启后优先调用下方配置的大模型 API 理解复杂多轮意图', llm.enabled)}</div>
      <div class="config-grid">
        ${field('接口协议', select('provider', [['openai_compatible', 'OpenAI 兼容 (/v1/chat/completions)'], ['anthropic', 'Anthropic (/v1/messages)']], llm.provider || 'openai_compatible'))}
        ${field('API Base URL', input('baseUrl', { value: llm.baseUrl || 'https://api.openai.com/v1', placeholder: 'https://api.openai.com/v1 或 https://api.deepseek.com/v1' }))}
        ${field('模型名称 (Model)', input('model', { value: llm.model || 'gpt-4o-mini', placeholder: 'gpt-4o-mini / deepseek-chat / claude-3-5-sonnet' }))}
        ${field('API Key', input('apiKey', { type: 'password', value: '', placeholder: llm.hasApiKey ? '已加密保存（留空不修改）' : 'sk-...' }))}
        ${field('Temperature', input('temperature', { type: 'number', step: '0.1', min: 0, max: 2, value: llm.temperature ?? 0.2 }))}
        ${field('Max Tokens', input('maxTokens', { type: 'number', step: 64, min: 256, max: 16384, value: llm.maxTokens ?? 2048 }))}
      </div>
      <div class="llm-settings-actions">
        <span class="llm-test-status muted" data-llm-test-status role="status" aria-live="polite">填写后可直接测试接口连通性</span>
        <div class="action-row" style="margin-top:0;justify-content:flex-end">
          ${llm.hasApiKey ? btn('清除 API Key', 'secondary danger', 'data-clear-llm-key') : ''}
          <button class="btn secondary" type="button" data-test-llm>测试连接</button>
          <button class="btn primary" type="submit">保存设置</button>
        </div>
      </div>
      <p class="form-error" role="alert"></p>
    </form>
  </details>`;

  const actionSummary = (act) => {
    if (act.type === 'create_products') {
      const items = act.items || [];
      return items.map(it => `创建商品「${e(it.name)}」 · ${e(it.cpu)}C${e(it.memory)}G/${e(it.disk)}G · ￥${e(it.monthlyPriceYuan)}/月 · 库存 ${e(it.stock)} · ${it.networkMode === 'dedicated' ? '独立IP' : 'NAT'}`).join('<br>');
    }
    if (act.type === 'update_products') {
      return (act.items || []).map(it => `更新商品 #${e(it.id)}：${e(JSON.stringify(it))}`).join('<br>');
    }
    if (act.type === 'batch_users') {
      const parts = [`目标用户 ${(act.userIds || []).length} 人`];
      if (act.set?.disabled !== undefined) parts.push(act.set.disabled ? '批量禁用' : '批量启用');
      if (act.creditYuan) parts.push(`每人赠送 ￥${e(act.creditYuan)}`);
      return parts.join(' · ');
    }
    if (act.type === 'batch_vms_power') {
      return `操作：${e(act.action)} · 目标：${(act.targets || []).map(t => `#${e(t.vmid)} ${e(t.name || '')}`).join('、')}`;
    }
    return e(JSON.stringify(act));
  };

  const renderMessages = () => assistantHistory.map((msg, idx) => {
    const proposals = Array.isArray(msg.actions) && msg.actions.length
      ? `<div class="assistant-proposals">
          ${msg.actions.map(act => `<div class="assistant-action-card">
            <strong>${e(act.title || act.type)}</strong>
            <div class="muted" style="margin-top:4px;font-size:12px">${actionSummary(act)}</div>
          </div>`).join('')}
          <div class="action-row" style="margin-top:8px">
            ${msg.executed ? statusBadge('active', '已执行') : btn('确认执行以上动作', 'primary', `data-exec-proposal="${idx}"`)}
          </div>
        </div>`
      : '';
    return `<article class="assistant-msg assistant-${msg.role}">
      <div class="assistant-msg-head"><strong>${msg.role === 'user' ? '管理员' : 'AI 配置助手'}</strong>${msg.model ? statusBadge('', msg.mode === 'llm' ? msg.model : '本地引导') : ''}</div>
      <div class="prose">${e(msg.content)}</div>
      ${proposals}
    </article>`;
  }).join('');

  const quickPrompts = [
    '帮我创建一个 香港 2核 2G 20G盘 100M带宽 月付29.9元 NAT 商品',
    '给所有客户赠送 10 元余额并启用账户',
    '把所有已停止的虚拟机开机',
  ];

  const chatCard = `<div class="form-card config-card">
    <div class="config-card-head">
      <div><h2>智能运维对话台</h2></div>
      <div class="action-row" style="margin-top:0">${btn('清空对话', 'secondary', 'data-clear-chat')}</div>
    </div>
    <div class="assistant-quick-row">${quickPrompts.map(q => btn(q, 'option', `data-quick-prompt="${e(q)}"`)).join('')}</div>
    <div class="assistant-thread" id="assistant-thread">${renderMessages()}</div>
    <form id="assistant-chat-form" method="post" class="assistant-input-bar">
      <textarea name="prompt" rows="2" required placeholder="输入需求，例如：新增一个 香港 4核4G 月付59元 独立IP 商品 / 禁用某个分组用户 / 重启 #100 和 #101…"></textarea>
      <button class="btn primary" type="submit">发送</button>
    </form>
  </div>`;

  const body = pageHead('AI 配置助手') + adminNav(section) + `<div class="config-page">${llmConfigCard}${chatCard}</div>`;
  return view('AI 配置助手', body, () => {
    const threadEl = document.querySelector('#assistant-thread');
    if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;

    setupForm('#llm-settings-form', async (values, form) => {
      await api('/admin/llm-settings', 'PUT', {
        enabled: form.elements.enabled.checked,
        provider: values.provider,
        baseUrl: values.baseUrl,
        model: values.model,
        temperature: Number(values.temperature ?? 0.2),
        maxTokens: Number(values.maxTokens ?? 2048),
        ...(values.apiKey ? { apiKey: values.apiKey } : {}),
      });
      flash('大模型接入设置已保存');
      await rerender();
    });
    document.querySelector('[data-test-llm]')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      const form = document.querySelector('#llm-settings-form');
      const status = document.querySelector('[data-llm-test-status]');
      if (!form || !status || button.disabled) return;
      button.disabled = true;
      status.textContent = '正在连接接口…';
      status.className = 'llm-test-status muted';
      try {
        const payload = {
          enabled: true, provider: form.elements.provider.value, baseUrl: form.elements.baseUrl.value,
          model: form.elements.model.value, temperature: Number(form.elements.temperature.value),
          maxTokens: Number(form.elements.maxTokens.value), ...(form.elements.apiKey.value ? { apiKey: form.elements.apiKey.value } : {}),
        };
        const result = await api('/admin/llm-settings/test', 'POST', payload);
        status.textContent = '连接成功 · ' + result.model + ' · ' + result.latencyMs + 'ms';
        status.className = 'llm-test-status positive';
      } catch (error) {
        status.textContent = error.message || '连接失败';
        status.className = 'llm-test-status negative';
      } finally { button.disabled = false; }
    });
    document.querySelector('[data-clear-llm-key]')?.addEventListener('click', () => localAction('清除大模型 API Key', '确定清除已保存的大模型 API Key 并关闭 AI 配置助手吗？', () => submitBackgroundTask(() => api('/admin/llm-settings', 'PUT', { clearApiKey: true, enabled: false }), {
      success: '已清除大模型 API Key', failure: '大模型 API Key 清除失败，请检查配置'
    })));
    document.querySelector('[data-clear-chat]')?.addEventListener('click', async () => {
      assistantHistory.length = 0;
      await rerender();
    });
    document.querySelectorAll('[data-quick-prompt]').forEach(b => b.addEventListener('click', () => {
      const box = document.querySelector('#assistant-chat-form [name="prompt"]');
      if (box) { box.value = b.dataset.quickPrompt; box.focus(); }
    }));
    document.querySelectorAll('[data-exec-proposal]').forEach(button => button.addEventListener('click', async () => {
      const idx = Number(button.dataset.execProposal);
      const item = assistantHistory[idx];
      if (!item?.actions?.length || item.executed) return;
      button.disabled = true;
      try {
        const res = await api('/admin/assistant/execute', 'POST', { actions: item.actions });
        item.executed = true;
        const summary = (res.results || []).map(r => `${r.type}: 成功处理 ${r.count ?? 0} 项`).join('；');
        assistantHistory.push({ role: 'assistant', content: `执行完成：${summary || '已生效'}`, actions: [] });
        flash('配置助手操作已执行');
        await rerender();
      } catch (err) {
        flash(err.message, true, button);
        button.disabled = false;
      }
    }));
    const chatForm = document.querySelector('#assistant-chat-form');
    chatForm?.addEventListener('submit', async ev => {
      ev.preventDefault();
      const inputEl = chatForm.elements.prompt;
      const msg = inputEl.value.trim();
      if (!msg) return;
      const sendBtn = chatForm.querySelector('[type="submit"]');
      sendBtn.disabled = true;
      assistantHistory.push({ role: 'user', content: msg });
      inputEl.value = '';
      try {
        const res = await api('/admin/assistant/chat', 'POST', {
          messages: assistantHistory.map(m => ({ role: m.role, content: m.content })),
        });
        assistantHistory.push({ role: 'assistant', content: res.reply, actions: res.actions || [], mode: res.mode, model: res.model });
        await rerender();
      } catch (err) {
        assistantHistory.push({ role: 'assistant', content: '请求失败：' + err.message, actions: [] });
        flash(err.message, true, sendBtn);
        await rerender();
      } finally {
        sendBtn.disabled = false;
      }
    });
  });
}
async function adminBillingSettingsPage(section) {
  const data = await api('/admin/billing-settings');
  let payMethods = (data.payMethods || []).map(m => ({ ...m }));
  let presetAmounts = [...(data.presetAmounts || [10, 50, 100, 200, 500])];
  let amountDiscounts = (data.amountDiscounts || []).map(d => ({ ...d }));
  let activeGateway = new URLSearchParams(location.search).get('gw') || 'general';
  const gwTabs = [
    ['general', '常规'],
    ['epay', 'Epay (易支付)'],
    ['stripe', 'Stripe'],
    ['creem', 'Creem'],
    ['waffoPancake', 'Waffo Pancake'],
    ['waffo', 'Waffo'],
  ];
  if (!gwTabs.some(([k]) => k === activeGateway)) activeGateway = 'general';

  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta">
      <strong>${e(title)}</strong>
      <small>${e(desc)}</small>
    </div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;



  const gwPanesHtml = () => {
    const ep = data.gateways?.epay || {};
    const st = data.gateways?.stripe || {};
    const cr = data.gateways?.creem || {};
    const wp = data.gateways?.waffoPancake || {};
    const wf = data.gateways?.waffo || {};
    return `
      <div class="oauth-pane" data-gw-pane="general" ${activeGateway === 'general' ? '' : 'hidden'}>
        <div class="section-label">通用设置</div>
        
        <div class="config-grid">
          <div class="brand-field-cell">
            ${field('最低充值（元）', input('minTopupYuan', { type: 'number', step: '0.01', min: 0.01, max: 100000, value: data.minTopupYuan ?? 1 }))}
            <small class="muted">用户可以发起在线充值的最小金额</small>
          </div>
          <div class="brand-field-cell">
            ${field('最高充值（元）', input('maxTopupYuan', { type: 'number', step: '1', min: 1, max: 1000000, value: data.maxTopupYuan ?? 10000 }))}
            <small class="muted">单笔充值订单允许的最大金额</small>
          </div>
        </div>
        <div class="section-heading" style="margin-top:8px">
          <div class="section-label">付款方式</div>
          <div class="action-row" style="margin-top:0">
            ${btn('JSON 编辑', 'secondary', 'data-edit-methods-json')}
            ${btn('恢复模板', 'secondary', 'data-reset-methods-tpl')}
            ${btn('添加方法', 'primary', 'data-add-pay-method', 'plus')}
          </div>
        </div>
        <div id="pay-methods-table-wrap"></div>
        <small class="muted">保存为付款方式列表；<code>type</code> 值决定提交给 Epay 的支付渠道或网关标识（如 <code>alipay</code>、<code>wxpay</code>、<code>cloudpay</code>）。</small>

        <div class="billing-bottom-grid">
          <div class="billing-subcard">
            <div class="section-heading">
              <div class="section-label">充值金额选项</div>
              <div class="action-row" style="margin-top:0">${btn('JSON 编辑', 'secondary', 'data-edit-presets-json')}${btn('添加金额', 'secondary', 'data-add-preset', 'plus')}</div>
            </div>
            <div class="preset-chips" id="preset-chips-wrap"></div>
            <small class="muted">向用户弹窗展示的预设快捷充值金额（元）。</small>
          </div>
          <div class="billing-subcard">
            <div class="section-heading">
              <div class="section-label">金额折扣</div>
              <div class="action-row" style="margin-top:0">${btn('JSON 编辑', 'secondary', 'data-edit-discounts-json')}${btn('添加折扣等级', 'primary', 'data-add-discount', 'plus')}</div>
            </div>
            <div id="discounts-wrap"></div>
            <small class="muted">配置基于充值金额的阶梯折扣率（如满 100 元享 95 折，实付 95 元到账 100 元）。</small>
          </div>
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="epay" ${activeGateway === 'epay' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_epay_enabled', '启用易支付 (Epay)', '开启后客户可在钱包发起在线充值，回调路径 /api/v1/payments/epay/notify', ep.enabled)}</div>
        <div class="config-grid">
          ${field('支付网关地址 (EPAY_URL)', input('gw_epay_url', { value: ep.url || '', placeholder: 'https://pay.example.com/submit.php' }))}
          ${field('主动查单地址 (EPAY_QUERY_URL)', input('gw_epay_queryUrl', { value: ep.queryUrl || '', placeholder: 'https://pay.example.com/api.php' }))}
          ${field('站点公网地址 (EPAY_PUBLIC_URL)', input('gw_epay_publicUrl', { value: ep.publicUrl || '', placeholder: 'https://idc.example.com' }))}
          ${field('商户 ID (EPAY_PID)', input('gw_epay_pid', { value: ep.pid || '', placeholder: '商户数字 PID' }))}
          ${field('商户密钥 (EPAY_KEY)', input('gw_epay_key', { type: 'password', value: '', placeholder: ep.hasKey ? '已配置（留空不修改）' : '商户签名密钥' }))}
          ${field('启用支付渠道 (EPAY_TYPES)', input('gw_epay_types', { value: ep.types || 'alipay,wxpay', placeholder: 'alipay,wxpay,cloudpay' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="stripe" ${activeGateway === 'stripe' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_stripe_enabled', '启用 Stripe', '支持国际信用卡 / Apple Pay / Google Pay 收款（凭据加密存储）', st.enabled)}</div>
        <div class="config-grid">
          ${field('Publishable Key', input('gw_stripe_pk', { value: st.publishableKey || '', placeholder: 'pk_live_...' }))}
          ${field('Secret Key', input('gw_stripe_sk', { type: 'password', value: '', placeholder: st.hasSecret ? '已配置（留空不修改）' : 'sk_live_...' }))}
          ${field('Webhook Signing Secret', input('gw_stripe_wh', { type: 'password', value: '', placeholder: st.hasWebhookSecret ? '已配置（留空不修改）' : 'whsec_...' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="creem" ${activeGateway === 'creem' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_creem_enabled', '启用 Creem', 'Creem 全球 SaaS 支付网关凭据管理', cr.enabled)}</div>
        <div class="config-grid">
          ${field('Product ID', input('gw_creem_productId', { value: cr.productId || '', placeholder: 'prod_...' }))}
          ${field('API Key', input('gw_creem_apiKey', { type: 'password', value: '', placeholder: cr.hasSecret ? '已配置（留空不修改）' : 'creem_...' }))}
          ${field('Webhook Secret', input('gw_creem_wh', { type: 'password', value: '', placeholder: cr.hasWebhookSecret ? '已配置（留空不修改）' : 'whsec_...' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="waffoPancake" ${activeGateway === 'waffoPancake' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_wp_enabled', '启用 Waffo Pancake', 'Waffo Pancake 收银台通道配置', wp.enabled)}</div>
        <div class="config-grid">
          ${field('网关地址', input('gw_wp_endpoint', { value: wp.endpoint || '', placeholder: 'https://pancake.waffo.com' }))}
          ${field('Merchant ID', input('gw_wp_merchantId', { value: wp.merchantId || '' }))}
          ${field('Secret Key', input('gw_wp_secret', { type: 'password', value: '', placeholder: wp.hasSecret ? '已配置（留空不修改）' : '' }))}
        </div>
      </div>

      <div class="oauth-pane" data-gw-pane="waffo" ${activeGateway === 'waffo' ? '' : 'hidden'}>
        <div class="setting-switch-list">${switchRow('gw_wf_enabled', '启用 Waffo', 'Waffo 聚合支付通道配置', wf.enabled)}</div>
        <div class="config-grid">
          ${field('网关地址', input('gw_wf_endpoint', { value: wf.endpoint || '', placeholder: 'https://api.waffo.com' }))}
          ${field('Merchant ID', input('gw_wf_merchantId', { value: wf.merchantId || '' }))}
          ${field('Secret Key', input('gw_wf_secret', { type: 'password', value: '', placeholder: wf.hasSecret ? '已配置（留空不修改）' : '' }))}
        </div>
      </div>
    `;
  };

  const gatewayCard = `<div class="form-card config-card">
    <div class="config-card-head">
      <div><h2>支付与计费（人民币 ￥）</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存所有设置</button></div>
    </div>
    <div class="oauth-subtabs" role="tablist">
      ${gwTabs.map(([id, label]) => `<button type="button" class="oauth-subtab${id === activeGateway ? ' is-active' : ''}" data-gw-tab="${id}">${e(label)}${id !== 'general' && data.gateways?.[id]?.enabled ? '<span class="oauth-dot"></span>' : ''}</button>`).join('')}
    </div>
    ${gwPanesHtml()}
    <p class="form-error" role="alert"></p>
  </div>`;

  const body = pageHead('货币与支付网关') + adminNav(section) + `<form id="billing-settings-form" class="config-page" method="post">${gatewayCard}</form>`;
  return view('货币与支付网关', body, () => {
    const methodList = document.querySelector('#pay-methods-table-wrap');
    const updateMethods = refreshableTable(methodList);
    const renderPayMethods = (showLastPage = false) => {
      if (!methodList) return;
      updateMethods({
        showLastPage,
        simple: true,
        columns: ['名称', '支付处理标识', '图标', '最低充值', '状态', '操作'],
        rows: payMethods.map((m, idx) => record(m, [
          `<strong>${e(m.name)}</strong>`, `<code>${e(m.type)}</code>`, `<code>${e(m.icon || 'LuCreditCard')}</code>`,
          m.minAmount ? `￥${e(m.minAmount)}` : '—',
          statusBadge(m.enabled !== false ? 'active' : 'pending', m.enabled !== false ? '启用' : '停用'),
          btn('编辑', 'text-btn', `data-edit-method="${idx}"`) + btn('删除', 'text-btn danger', `data-del-method="${idx}"`),
        ])),
        emptyMarkup: '暂无付款方式',
      });
    };
    methodList?.addEventListener('click', event => {
      const edit = event.target.closest('[data-edit-method]');
      if (edit) openMethodModal(Number(edit.dataset.editMethod));
      const remove = event.target.closest('[data-del-method]');
      if (remove) {
        payMethods.splice(Number(remove.dataset.delMethod), 1);
        renderPayMethods();
      }
    });

    const renderPresets = () => {
      const wrap = document.querySelector('#preset-chips-wrap');
      if (!wrap) return;
      wrap.innerHTML = presetAmounts.length
        ? presetAmounts.map((amt, idx) => `<span class="preset-chip">￥${amt} <button type="button" class="btn bare" data-del-preset="${idx}" aria-label="删除">×</button></span>`).join('')
        : '<span class="muted">暂无预设金额</span>';
      wrap.querySelectorAll('[data-del-preset]').forEach(b => b.addEventListener('click', () => { presetAmounts.splice(Number(b.dataset.delPreset), 1); renderPresets(); }));
    };

    const renderDiscounts = () => {
      const wrap = document.querySelector('#discounts-wrap');
      if (!wrap) return;
      wrap.innerHTML = amountDiscounts.length
        ? `<div class="comp-list" style="margin:8px 0">${amountDiscounts.map((d, idx) => `<div class="comp-row"><span>满 <strong>￥${d.minAmountYuan}</strong> 享 <strong>${(d.discountPercent / 10).toFixed(1).replace(/\.0$/, '')} 折</strong>（支付 ${d.discountPercent}%）</span>${btn('删除', 'text-btn danger', `data-del-discount="${idx}"`)}</div>`).join('')}</div>`
        : '<p class="muted" style="margin:8px 0">暂未配置金额折扣阶梯。</p>';
      wrap.querySelectorAll('[data-del-discount]').forEach(b => b.addEventListener('click', () => { amountDiscounts.splice(Number(b.dataset.delDiscount), 1); renderDiscounts(); }));
    };

    const openMethodModal = (editIdx = -1) => {
      const cur = editIdx >= 0 ? payMethods[editIdx] : { name: '', type: '', icon: 'LuCreditCard', minAmount: '', enabled: true };
      modal(editIdx >= 0 ? '编辑付款方式' : '添加付款方式', `<div class="modal-grid">
        ${field('名称', input('name', { value: cur.name, required: true, placeholder: '例如 支付宝' }))}
        ${field('支付处理标识 (type)', input('type', { value: cur.type, required: true, placeholder: 'alipay / wxpay / cloudpay' }))}
        ${field('图标标识', input('icon', { value: cur.icon || 'LuCreditCard', placeholder: 'SiAlipay / SiWechat / LuCreditCard' }))}
        ${field('最低充值（元，选填）', input('minAmount', { type: 'number', step: '0.01', min: 0.01, value: cur.minAmount ?? '' }))}
      </div>
      <label class="check switch-check"><input type="checkbox" name="enabled" ${cur.enabled !== false ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>启用此付款方式</span></label>`, '确定', async (values, formEl) => {
        const next = { id: values.type.trim(), name: values.name.trim(), type: values.type.trim(), icon: values.icon.trim() || 'LuCreditCard', minAmount: values.minAmount ? Number(values.minAmount) : null, enabled: formEl.elements.enabled.checked };
        if (editIdx >= 0) payMethods[editIdx] = next; else payMethods.push(next);
        dialog.close();
        renderPayMethods(editIdx < 0);
      }, { draft: false });
    };

    renderPayMethods();
    renderPresets();
    renderDiscounts();

    const gwTabEls = document.querySelectorAll('[data-gw-tab]');
    const gwPaneEls = document.querySelectorAll('[data-gw-pane]');
    gwTabEls.forEach(t => t.addEventListener('click', () => {
      activeGateway = t.dataset.gwTab;
      gwTabEls.forEach(x => x.classList.toggle('is-active', x.dataset.gwTab === activeGateway));
      gwPaneEls.forEach(p => { p.hidden = p.dataset.gwPane !== activeGateway; });
    }));

    document.querySelector('[data-add-pay-method]')?.addEventListener('click', () => openMethodModal(-1));
    document.querySelector('[data-reset-methods-tpl]')?.addEventListener('click', () => {
      payMethods = [
        { id: 'alipay', name: '支付宝', type: 'alipay', icon: 'SiAlipay', minAmount: null, enabled: true },
        { id: 'wxpay', name: '微信支付', type: 'wxpay', icon: 'SiWechat', minAmount: null, enabled: true },
        { id: 'cloudpay', name: '云闪付', type: 'cloudpay', icon: 'LuCreditCard', minAmount: null, enabled: true },
      ];
      renderPayMethods();
      flash('已填入默认付款方式模板（记得点右上角保存）');
    });
    document.querySelector('[data-edit-methods-json]')?.addEventListener('click', () => modal('编辑付款方式 JSON', field('PayMethods JSON', area('json', '', JSON.stringify(payMethods, null, 2), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数组');
      payMethods = parsed;
      dialog.close();
      renderPayMethods();
    }, { draft: false }));
    document.querySelector('[data-add-preset]')?.addEventListener('click', () => modal('添加快捷充值金额', field('金额（元）', input('amt', { type: 'number', min: 1, step: 1, required: true, placeholder: '例如 100' })), '添加', async v => {
      const n = Number(v.amt);
      if (!presetAmounts.includes(n)) presetAmounts.push(n);
      presetAmounts.sort((a, b) => a - b);
      dialog.close();
      renderPresets();
    }, { draft: false }));
    document.querySelector('[data-edit-presets-json]')?.addEventListener('click', () => modal('编辑充值金额选项 JSON', field('JSON 数组', area('json', '', JSON.stringify(presetAmounts), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数字数组');
      presetAmounts = parsed.map(Number).filter(n => Number.isFinite(n) && n >= 1);
      dialog.close();
      renderPresets();
    }, { draft: false }));
    document.querySelector('[data-add-discount]')?.addEventListener('click', () => modal('添加金额折扣等级', `<div class="modal-grid">${field('满额（元）', input('minAmountYuan', { type: 'number', min: 1, step: 1, required: true, placeholder: '100' }))}${field('折扣百分比（如 95 表示 95 折）', input('discountPercent', { type: 'number', min: 1, max: 100, step: 1, required: true, value: 95 }))}</div>`, '添加', async v => {
      amountDiscounts.push({ minAmountYuan: Number(v.minAmountYuan), discountPercent: Number(v.discountPercent) });
      amountDiscounts.sort((a, b) => a.minAmountYuan - b.minAmountYuan);
      dialog.close();
      renderDiscounts();
    }, { draft: false }));
    document.querySelector('[data-edit-discounts-json]')?.addEventListener('click', () => modal('编辑金额折扣 JSON', field('JSON 数组', area('json', '', JSON.stringify(amountDiscounts, null, 2), true)), '应用', async v => {
      const parsed = JSON.parse(v.json);
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是数组');
      amountDiscounts = parsed;
      dialog.close();
      renderDiscounts();
    }, { draft: false }));

    setupForm('#billing-settings-form', async (values, form) => {
      await api('/admin/billing-settings', 'PUT', {
        displayCurrency: 'CNY',
        minTopupYuan: Number(values.minTopupYuan || 1),
        maxTopupYuan: Number(values.maxTopupYuan || 10000),
        presetAmounts,
        amountDiscounts,
        payMethods,
        gateways: {
          epay: {
            enabled: form.elements.gw_epay_enabled.checked,
            url: values.gw_epay_url || '',
            queryUrl: values.gw_epay_queryUrl || '',
            publicUrl: values.gw_epay_publicUrl || '',
            pid: values.gw_epay_pid || '',
            types: values.gw_epay_types || 'alipay,wxpay',
            ...(values.gw_epay_key ? { key: values.gw_epay_key } : {}),
          },
          stripe: {
            enabled: form.elements.gw_stripe_enabled.checked,
            publishableKey: values.gw_stripe_pk || '',
            ...(values.gw_stripe_sk ? { secretKey: values.gw_stripe_sk } : {}),
            ...(values.gw_stripe_wh ? { webhookSecret: values.gw_stripe_wh } : {}),
          },
          creem: {
            enabled: form.elements.gw_creem_enabled.checked,
            productId: values.gw_creem_productId || '',
            ...(values.gw_creem_apiKey ? { apiKey: values.gw_creem_apiKey } : {}),
            ...(values.gw_creem_wh ? { webhookSecret: values.gw_creem_wh } : {}),
          },
          waffoPancake: {
            enabled: form.elements.gw_wp_enabled.checked,
            endpoint: values.gw_wp_endpoint || '',
            merchantId: values.gw_wp_merchantId || '',
            ...(values.gw_wp_secret ? { secretKey: values.gw_wp_secret } : {}),
          },
          waffo: {
            enabled: form.elements.gw_wf_enabled.checked,
            endpoint: values.gw_wf_endpoint || '',
            merchantId: values.gw_wf_merchantId || '',
            ...(values.gw_wf_secret ? { secretKey: values.gw_wf_secret } : {}),
          },
        },
      });
      flash('货币与支付网关设置已保存并立即生效');
      await rerender();
    });
  });
}
// 节点定时监控的结果；未探测过的节点不显示标签。
export function monitorBadge(node) {
  if (!node.monitorCheckedAt) return '';
  const checked = new Date(node.monitorCheckedAt).toLocaleString();
  if (node.monitorStatus === 'offline') {
    const since = node.monitorSince ? new Date(node.monitorSince).toLocaleString() : '';
    return `<span class="badge danger" title="${e(`自 ${since} 起离线，已连续失败 ${node.monitorFailures || 0} 次：${node.monitorError || '未知错误'}`)}">监控离线</span>`;
  }
  return `<span class="badge info" title="${e(`最近探测：${checked}`)}">在线 · ${Number(node.monitorLatencyMs) || 0} ms</span>`;
}
// 与服务端 daily-reconcile 的摘要保持一致，金额单位为分。
export function reconcileSummaryText(report) {
  const money = cents => `¥${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, '0')}`;
  const parts = [`当日订单 ${report.orders.count} 笔，合计 ${money(report.orders.total)}`,
    `钱包收入 ${money(report.wallet.inflow.total)}、支出 ${money(Math.abs(report.wallet.outflow.total))}`,
    `待处理提现 ${report.withdrawals.pendingCount} 笔，合计 ${money(report.withdrawals.pendingTotal)}`];
  parts.push(report.channelEnabled ? `已向支付网关核对 ${report.checks.channelChecked} 笔在线充值，其中 ${report.checks.channelMatched} 笔一致` : '未启用支付网关查单，在线充值未与网关核对');
  return parts;
}

// 每日资金对账报告列表；可手动对账昨天或指定日期。
async function adminReconcilePage(section) {
  const run = async (day) => {
    await api('/admin/reconcile-reports/run', 'POST', day ? { day } : {});
    flash(`已完成 ${day || '昨天'} 的资金对账`);
    await rerender();
  };
  const cell = (report) => {
    const pending = report.attention.length;
    return `<div class="reconcile-cell">
      <strong>${e(report.day)}</strong>
      <small class="muted">${e(new Date(report.generatedAt).toLocaleString())} 生成</small>
      ${report.caughtUp ? '<small><span class="badge">停机补跑</span></small>' : ''}
      ${report.backfilledDays?.length ? `<small class="muted">${e(t('一并补跑 {count} 天：{from} 至 {to}', { count: report.backfilledDays.length, from: report.backfilledDays[0], to: report.backfilledDays[report.backfilledDays.length - 1] }))}</small>` : ''}
      <small>${pending ? `<span class="badge danger">${pending} 项需要关注</span>` : '<span class="badge success">核对一致</span>'}</small>
      ${report.attention.map((item) => `<small class="form-error">${e(item)}</small>`).join('')}
      <small class="muted">${e(reconcileSummaryText(report).join('；'))}</small>
      <button class="btn bare text-btn" type="button" data-reconcile-day="${e(report.day)}">重新对账该日</button>
    </div>`;
  };
  const data = await api('/admin/reconcile-reports');
  return list({
    title: '资金对账',
    action: btn('立即对账昨天', 'primary', 'data-reconcile-now', 'check'),
    columns: ['对账日', '核对结果与汇总'],
    rows: (data.reports || []).map(report => [e(report.day), cell(report)]),
    emptyMarkup: empty('暂无对账报告', '每天会自动生成前一天的报告，也可以点击右上角按钮立即对账。', '', 'wallet'),
    navigation: adminNav(section),
    afterMount(root) {
      root.addEventListener('click', event => {
        if (event.target.closest('[data-reconcile-now]')) void runAction(event.target.closest('[data-reconcile-now]'), () => run());
        const again = event.target.closest('[data-reconcile-day]');
        if (again) void runAction(again, () => run(again.dataset.reconcileDay));
      });
    },
  });
}

async function adminAuthSettingsPage(section) {
  const data = await api('/admin/auth-settings');
  const providers = data.providers || [
    { id: 'github', name: 'GitHub', callbackPath: '/oauth/github' },
    { id: 'discord', name: 'Discord', callbackPath: '/oauth/discord' },
    { id: 'oidc', name: 'OIDC', callbackPath: '/oauth/oidc' },
    { id: 'telegram', name: 'Telegram', callbackPath: '/oauth/telegram' },
    { id: 'linuxdo', name: 'LinuxDO', callbackPath: '/oauth/linuxdo' },
    { id: 'wechat', name: '微信', callbackPath: '/oauth/wechat' },
  ];
  const baseUrl = (data.baseUrl || location.origin).replace(/\/+$/, '');
  const switchRow = (name, title, desc, checked) => `<div class="setting-switch-row">
    <div class="setting-switch-meta">
      <strong>${e(title)}</strong>
      <small>${e(desc)}</small>
    </div>
    <label class="check switch-check" style="margin:0"><input type="checkbox" name="${e(name)}" ${checked ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span></label>
  </div>`;
  const copyRow = (label, value) => `<div class="oauth-guide-row">
    <span class="muted">${e(label)}</span>
    <div class="oauth-copy-box"><code>${e(value)}</code><button type="button" class="btn bare" data-copy-text="${e(value)}" title="复制" aria-label="复制">${icon('copy')}</button></div>
  </div>`;

  let activeProvider = new URLSearchParams(location.search).get('provider');
  if (!providers.some(p => p.id === activeProvider)) activeProvider = providers[0].id;

  const basicForm = `<form class="form-card config-card" id="auth-basic-form" method="post">
    <div class="config-card-head">
      <div><h2>基本身份验证</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="setting-switch-list">
      ${switchRow('passwordLoginEnabled', '密码登录', '允许普通用户使用用户名或邮箱+密码登录（管理员账户始终保留密码登录）', data.passwordLoginEnabled)}
      ${switchRow('registrationEnabled', '注册已启用', '允许新用户注册账户（包含密码注册与 OAuth 首次自动注册）', data.registrationEnabled)}
      ${switchRow('passwordRegistrationEnabled', '密码注册', '允许使用密码方式直接注册新账户', data.passwordRegistrationEnabled)}
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${explicitLimitField('ipRegistrationLimit24h', '单 IP 注册上限（24小时）', data.ipRegistrationLimit24h ?? 0, { max: 10000 })}
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${explicitLimitField('loginMaxFailures', '登录失败锁定次数', data.loginMaxFailures ?? 5, { max: 1000, inheritLabel: '关闭账号锁定' })}
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${explicitLimitField('loginIpMaxFailures', '单 IP 登录失败上限', data.loginIpMaxFailures ?? 20, { max: 10000 })}
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('失败次数统计窗口（分钟）', input('loginWindowMinutes', { type: 'number', min: 1, max: 1440, value: data.loginWindowMinutes ?? 15 }))}
      <small class="muted">密码错误次数在该时间范围内累计</small>
    </div>
    <div class="brand-field-cell" style="max-width:460px">
      ${field('锁定时长（分钟）', input('loginLockMinutes', { type: 'number', min: 1, max: 10080, value: data.loginLockMinutes ?? 10 }))}
      <small class="muted">锁定期间该账号无法用密码登录，并邮件通知账号已验证的邮箱；服务重启会清除锁定状态</small>
    </div>
    <div class="setting-switch-list">
      ${switchRow('requireEmailVerificationOnRegister', '电子邮件验证', '要求新注册账户先绑定/验证有效邮箱后再登录', data.requireEmailVerificationOnRegister)}
      ${switchRow('emailDomainRestrictionEnabled', '电子邮件域限制', '仅允许下表白名单中的特定电子邮件域名注册', data.emailDomainRestrictionEnabled)}
      ${switchRow('emailAliasRestrictionEnabled', '电子邮件别名限制', '阻止电子邮件别名（例如 user+alias@domain.com）', data.emailAliasRestrictionEnabled)}
    </div>
    <div class="brand-field-cell">
      ${field('电子邮件域白名单', area('emailDomainWhitelist', 'qq.com\n163.com\ngmail.com', data.emailDomainWhitelist || '', false))}
      <small class="muted">每行一个域名（仅在启用电子邮件域限制时使用）</small>
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const oauthTabContent = (p) => {
    const cfg = data.oauth?.[p.id] || {};
    const callbackUrl = `${baseUrl}${p.callbackPath}`;
    const guide = `<div class="oauth-guide-box">
      <div class="oauth-guide-head"><strong>设置引导</strong><small class="muted">${e(p.docHint || '启用登录前，请先在提供商应用中设置这些值。')}</small></div>
      ${copyRow('主页 URL', baseUrl)}
      ${copyRow('授权回调 URL', callbackUrl)}
    </div>`;
    let fieldsHtml = '';
    if (p.id === 'telegram') {
      fieldsHtml = `<div class="config-grid">
        ${field('Bot 用户名', input('oauth_telegram_botUsername', { value: cfg.botUsername || '', placeholder: '例如 my_idc_bot' }))}
        ${field('Bot Token', input('oauth_telegram_botToken', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的 Telegram Bot Token' }))}
      </div>`;
    } else if (p.id === 'wechat') {
      fieldsHtml = `<div class="config-grid">
        ${field('App ID', input('oauth_wechat_appId', { value: cfg.appId || '', placeholder: '您的微信开放平台 AppID' }))}
        ${field('App Secret', input('oauth_wechat_appSecret', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的微信开放平台 AppSecret' }))}
      </div>`;
    } else if (p.id === 'oidc') {
      fieldsHtml = `<div class="config-grid">
        ${field('Client ID', input('oauth_oidc_clientId', { value: cfg.clientId || '', placeholder: '您的 OIDC Client ID' }))}
        ${field('Client Secret', input('oauth_oidc_clientSecret', { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : '您的 OIDC Client Secret' }))}
        ${field('授权端点 (Authorization URL)', input('oauth_oidc_authorizationEndpoint', { value: cfg.authorizationEndpoint || '', placeholder: 'https://sso.example.com/application/o/authorize/' }))}
        ${field('令牌端点 (Token URL)', input('oauth_oidc_tokenEndpoint', { value: cfg.tokenEndpoint || '', placeholder: 'https://sso.example.com/application/o/token/' }))}
        ${field('用户信息端点 (UserInfo URL)', input('oauth_oidc_userinfoEndpoint', { value: cfg.userinfoEndpoint || '', placeholder: 'https://sso.example.com/application/o/userinfo/' }))}
        ${field('Scope', input('oauth_oidc_scope', { value: cfg.scope || 'openid profile email', placeholder: 'openid profile email' }))}
      </div>`;
    } else {
      fieldsHtml = `<div class="config-grid">
        ${field('Client ID', input(`oauth_${p.id}_clientId`, { value: cfg.clientId || '', placeholder: `您的 ${p.name} OAuth Client ID` }))}
        ${field('Client Secret', input(`oauth_${p.id}_clientSecret`, { type: 'password', value: '', placeholder: cfg.hasSecret ? '已配置（留空不修改）' : `您的 ${p.name} OAuth 客户端密钥` }))}
      </div>`;
    }
    return `<div class="oauth-pane" data-oauth-pane="${e(p.id)}" ${p.id === activeProvider ? '' : 'hidden'}>
      ${guide}
      <div class="setting-switch-list">
        ${switchRow(`oauth_${p.id}_enabled`, `启用 ${p.name} OAuth`, `允许用户使用 ${p.name} 账号登录${p.id === 'oidc' ? '（通用 OpenID Connect）' : ''}`, cfg.enabled)}
      </div>
      ${fieldsHtml}
    </div>`;
  };

  const oauthForm = `<form class="form-card config-card" id="auth-oauth-form" method="post">
    <div class="config-card-head">
      <div><h2>OAuth 集成</h2></div>
      <div class="action-row">${btn('重置当前渠道', 'secondary', 'data-oauth-reset')}<button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="oauth-subtabs" role="tablist">
      ${providers.map(p => `<button type="button" class="oauth-subtab${p.id === activeProvider ? ' is-active' : ''}" data-oauth-tab="${e(p.id)}" role="tab" aria-selected="${p.id === activeProvider}">${e(p.name)}${data.oauth?.[p.id]?.enabled ? '<span class="oauth-dot"></span>' : ''}</button>`).join('')}
    </div>
    ${providers.map(oauthTabContent).join('')}
    <p class="form-error" role="alert"></p>
  </form>`;

  const botForm = `<form class="form-card config-card" id="auth-bot-form" method="post">
    <div class="config-card-head">
      <div><h2>机器人保护</h2></div>
      <div class="action-row"><button class="btn primary" type="submit">保存更改</button></div>
    </div>
    <div class="setting-switch-list">
      ${switchRow('turnstileEnabled', '启用 Turnstile', '使用 Cloudflare Turnstile 保护登录和注册', data.turnstileEnabled)}
    </div>
    <div class="config-grid">
      ${field('站点密钥 (Site Key)', input('turnstileSiteKey', { value: data.turnstileSiteKey || '', placeholder: '您的 Turnstile 站点密钥' }))}
      ${field('密钥 (Secret Key)', input('turnstileSecretKey', { type: 'password', value: '', placeholder: data.hasTurnstileSecret ? '已配置（留空不修改）' : '您的 Turnstile 密钥' }))}
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;

  const body = pageHead('身份验证与安全') + adminNav(section) + `<div class="config-page">${basicForm}${oauthForm}${botForm}</div>`;
  return view('身份验证与安全', body, () => {
    document.querySelectorAll('[data-copy-text]').forEach(button => button.addEventListener('click', async () => {
      await copyTextSafe(button.dataset.copyText || '', '已复制到剪贴板');
    }));
    const tabsEl = document.querySelectorAll('[data-oauth-tab]');
    const panesEl = document.querySelectorAll('[data-oauth-pane]');
    tabsEl.forEach(tab => tab.addEventListener('click', () => {
      activeProvider = tab.dataset.oauthTab;
      tabsEl.forEach(t => { const on = t.dataset.oauthTab === activeProvider; t.classList.toggle('is-active', on); t.setAttribute('aria-selected', String(on)); });
      panesEl.forEach(p => { p.hidden = p.dataset.oauthPane !== activeProvider; });
    }));
    document.querySelector('[data-oauth-reset]')?.addEventListener('click', () => localAction('重置 OAuth 配置', `确定清空并停用 ${activeProvider.toUpperCase()} 的 OAuth 配置和密钥吗？`, () => submitBackgroundTask(() => {
      const clearPayload = { oauth: { [activeProvider]: { enabled: false, clientId: '', appId: '', botUsername: '', authorizationEndpoint: '', tokenEndpoint: '', userinfoEndpoint: '', clearSecret: true } } };
      return api('/admin/auth-settings', 'PUT', clearPayload);
    }, { success: () => t('已重置 {provider} OAuth 配置', { provider: activeProvider.toUpperCase() }), failure: 'OAuth 配置重置失败，请检查配置' })));
    setupForm('#auth-basic-form', async (values, form) => {
      await api('/admin/auth-settings', 'PUT', {
        passwordLoginEnabled: form.elements.passwordLoginEnabled.checked,
        registrationEnabled: form.elements.registrationEnabled.checked,
        passwordRegistrationEnabled: form.elements.passwordRegistrationEnabled.checked,
        ipRegistrationLimit24h: readExplicitLimit(values, 'ipRegistrationLimit24h'),
        loginMaxFailures: readExplicitLimit(values, 'loginMaxFailures'),
        loginIpMaxFailures: readExplicitLimit(values, 'loginIpMaxFailures'),
        loginWindowMinutes: Number(values.loginWindowMinutes || 15),
        loginLockMinutes: Number(values.loginLockMinutes || 10),
        requireEmailVerificationOnRegister: form.elements.requireEmailVerificationOnRegister.checked,
        emailDomainRestrictionEnabled: form.elements.emailDomainRestrictionEnabled.checked,
        emailAliasRestrictionEnabled: form.elements.emailAliasRestrictionEnabled.checked,
        emailDomainWhitelist: values.emailDomainWhitelist || '',
      });
      flash('基本身份验证设置已保存');
      await rerender();
    });
    bindExplicitLimitFields(document.querySelector('#auth-basic-form'));
    setupForm('#auth-oauth-form', async (values, form) => {
      const oauth = {
        github: { enabled: form.elements.oauth_github_enabled.checked, clientId: values.oauth_github_clientId, ...(values.oauth_github_clientSecret ? { clientSecret: values.oauth_github_clientSecret } : {}) },
        discord: { enabled: form.elements.oauth_discord_enabled.checked, clientId: values.oauth_discord_clientId, ...(values.oauth_discord_clientSecret ? { clientSecret: values.oauth_discord_clientSecret } : {}) },
        oidc: {
          enabled: form.elements.oauth_oidc_enabled.checked,
          clientId: values.oauth_oidc_clientId,
          authorizationEndpoint: values.oauth_oidc_authorizationEndpoint,
          tokenEndpoint: values.oauth_oidc_tokenEndpoint,
          userinfoEndpoint: values.oauth_oidc_userinfoEndpoint,
          scope: values.oauth_oidc_scope,
          ...(values.oauth_oidc_clientSecret ? { clientSecret: values.oauth_oidc_clientSecret } : {}),
        },
        telegram: { enabled: form.elements.oauth_telegram_enabled.checked, botUsername: values.oauth_telegram_botUsername, ...(values.oauth_telegram_botToken ? { botToken: values.oauth_telegram_botToken } : {}) },
        linuxdo: { enabled: form.elements.oauth_linuxdo_enabled.checked, clientId: values.oauth_linuxdo_clientId, ...(values.oauth_linuxdo_clientSecret ? { clientSecret: values.oauth_linuxdo_clientSecret } : {}) },
        wechat: { enabled: form.elements.oauth_wechat_enabled.checked, appId: values.oauth_wechat_appId, ...(values.oauth_wechat_appSecret ? { appSecret: values.oauth_wechat_appSecret } : {}) },
      };
      await api('/admin/auth-settings', 'PUT', { oauth });
      flash('OAuth 集成设置已保存');
      await rerender();
    });
    setupForm('#auth-bot-form', async (values, form) => {
      await api('/admin/auth-settings', 'PUT', {
        turnstileEnabled: form.elements.turnstileEnabled.checked,
        turnstileSiteKey: values.turnstileSiteKey || '',
        ...(values.turnstileSecretKey ? { turnstileSecretKey: values.turnstileSecretKey } : {}),
      });
      flash('机器人保护设置已保存');
      await rerender();
    });
  });
}
export async function editDeliveryOverrides(button) {
  await runAction(button, async () => {
    const [{ nodes }, products] = await Promise.all([api('/admin/compute-nodes'), api('/admin/products')]);
    if (!button.isConnected) return;
    const targets = new Map([
      ...nodes.map(node => [`node:${node.id}`, {
        row: node, label: `节点 · ${node.name} #${node.id}`, path: `/admin/compute-nodes/${encodeURIComponent(node.id)}`,
        inheritLabel: '跟随全局',
      }]),
      ...products.filter(product => product.kind === 'cloud' && !legacyUpstreamProduct(product)).map(product => [`product:${product.id}`, {
        row: product, label: `商品 · ${product.name} #${product.id}`, path: `/admin/products/${product.id}`,
        inheritLabel: '跟随节点或全局', revision: product.revision ?? 0,
      }]),
    ]);
    if (!targets.size) return flash('暂无可设置的节点或云服务器商品');
    const choices = [...targets].sort(([, a], [, b]) => Number(b.row.autoProvision != null) - Number(a.row.autoProvision != null))
      .map(([id, { row, label }]) => [id, row.autoProvision == null ? label : `${label}（${row.autoProvision ? '单独启用' : '单独关闭'}）`]);
    modal('节点与商品自动开通', `<div class="modal-grid">
      ${field('选择节点或商品', select('deliveryTarget', choices, '', '请选择节点或商品'))}
      <div data-delivery-override-field></div>
    </div>`, '保存设置', async values => {
      const target = targets.get(values.deliveryTarget);
      if (!target) throw new Error('请选择节点或商品');
      const autoProvision = optionalBoolean(values.autoProvision);
      if (autoProvision !== (target.row.autoProvision ?? null)) {
        await api(target.path, 'PATCH', {
          autoProvision,
          ...(target.revision != null ? { expectedRevision: target.revision } : {}),
        });
      }
      dialog.close();
      flash('自动开通设置已保存');
    }, { draft: false });
    const picker = dialog.querySelector('[name="deliveryTarget"]');
    const editor = dialog.querySelector('[data-delivery-override-field]');
    const submit = dialog.querySelector('[type="submit"]');
    const syncTarget = () => {
      const target = targets.get(picker.value);
      editor.innerHTML = target ? field('支付后自动开通', overrideSelect('autoProvision', target.row.autoProvision, target.inheritLabel)) : '';
      submit.disabled = !target;
    };
    picker.addEventListener('change', syncTarget);
    syncTarget();
  }, '正在加载…');
}

export function configFormValues(fields, values, form) {
  const payload = {};
  for (const item of fields) {
    if (item.type === 'boolean') payload[item.key] = form.elements[item.key]?.checked ? '1' : '0';
    else if (item.secret) {
      const shouldClear = form.querySelector(`[data-clear-secret="${item.key}"]`)?.checked;
      payload[item.key] = shouldClear ? '__CLEAR__' : (values[item.key] ? values[item.key] : '__KEEP__');
    } else if (item.unit === 'yuan') {
      const raw = String(values[item.key] ?? '').trim();
      payload[item.key] = raw === '' ? '' : String(Math.round(Number(raw) * 100));
    } else {
      payload[item.key] = values[item.key] ?? '';
    }
  }
  return payload;
}
export async function adminConfigPage(section) {
  const [status, config] = await Promise.all([api('/admin/system-status'), api('/admin/config-center')]);
  const groups = config.groups || [];
  const fields = config.fields || [];
  const requested = new URLSearchParams(location.search).get('group') || '';
  const activeGroup = groups.some(group => group.id === requested) ? requested : 'runtime';
  const currentGroup = groups.find(group => group.id === activeGroup) || groups[0];
  const groupFields = fields.filter(item => item.group === activeGroup);
  const overrideButton = activeGroup === 'delivery' ? btn('节点与商品例外', 'secondary', 'data-delivery-overrides') : '';
  const runtimeCard = activeGroup === 'runtime'
    ? tile('运行底座', info([['数据库', e(status.database)], ['监听地址', e(`${config.runtime?.host || '127.0.0.1'}:${config.runtime?.port || 4180}`)], ['配置加密', status.vault ? '已启用' : '未启用'], ['密钥来源', e(config.runtime?.vaultSource || '—')], ['实例 / 逾期', `${status.instances} / ${status.expiredInstances}`]]))
    : '';
  const formBody = `<form class="form-card config-card" id="system-config-form" method="post">
    ${currentGroup?.description ? `<p class="muted">${e(currentGroup.description)}</p>` : ''}
    ${currentGroup?.id === 'runtime' ? alertBox('此分组中标记「重启生效」的监听地址与端口在服务启动前读取；数据库配置已固定由服务端环境变量读取（未设置时默认使用 SQLite）。') : ''}
    ${groupFields.some(i => i.type === 'boolean') ? `<div class="setting-switch-list">${groupFields.filter(i => i.type === 'boolean').map(renderConfigField).join('')}</div>` : ''}
    <div class="config-grid">${groupFields.filter(i => i.type !== 'boolean').map(renderConfigField).join('')}</div>
    <div class="form-actions">
      ${overrideButton}${btn('导出 .env 模板', 'secondary', 'data-export-env', 'copy')}
      <button class="btn primary" type="submit">保存当前分组</button>
    </div>
    <p class="form-error" role="alert"></p>
  </form>`;
  const backupBtn = activeGroup === 'runtime' && status.database === 'sqlite' ? btn('创建 SQLite 备份', 'secondary', 'data-backup', 'copy') : '';
  const body = pageHead(currentGroup?.name || '系统配置', backupBtn)
    + adminNav(section)
    + `<div class="config-page system-settings">${formBody}${runtimeCard}</div>`;
  return view(currentGroup?.name || '系统配置', body, () => {
    document.querySelector('[data-delivery-overrides]')?.addEventListener('click', event => editDeliveryOverrides(event.currentTarget));
    setupForm('#system-config-form', async (values, form) => {
      await api('/admin/config-center', 'PUT', { values: configFormValues(groupFields, values, form) });
      flash(currentGroup?.id === 'runtime' ? '配置已保存（如需生效请导出 .env 并重启服务）' : '系统配置已保存并热重载');
      await rerender();
    });
    document.querySelectorAll('[data-export-env]').forEach(button => button.addEventListener('click', async () => {
      const result = await api('/admin/config-center/env-export');
      modal('导出 .env 环境变量', alertBox('以下内容包含当前配置中心及进程环境中的敏感密钥，请妥善保管并写入服务端环境文件后重启。') + `<pre class="config-env-pre">${e(result.env)}</pre>`, '复制到剪贴板', async () => {
        await copyTextSafe(result.env, '已复制到剪贴板');
      });
    }));
    document.querySelector('[data-backup]')?.addEventListener('click', async () => {
      const result = await api('/admin/backup', 'POST', {});
      flash('备份已创建：' + result.file);
    });
  });
}
export function productJsonImportModal(updateTable) {
  const sample = JSON.stringify([
    {
      name: '香港 BGP 标准型',
      kind: 'cloud',
      region: '香港',
      family: '通用型',
      nodeId: 'pve-main',
      networkMode: 'nat',
      monthlyPrice: 1990,
      stock: 20,
      cpu: 1,
      memory: 1,
      disk: 15,
      bandwidth: 100,
      traffic: 1024,
      images: ['Ubuntu-24.04'],
      maxNatRules: 10,
      maxSnapshots: 5,
      maxBackups: 3,
      active: true,
    },
  ], null, 2);
  const body = `
    ${zNoticeCard('JSON 导入说明', [], 'info', `
      <ol class="z-modal-notice-list">
        <li>支持粘贴单个商品对象 <code>{...}</code>、商品数组 <code>[...]</code> 或 <code>{"products":[...]}</code>，也可直接上传 <code>.json</code> 文件。</li>
        <li>金额字段（如 <code>monthlyPrice</code>、<code>addonPrices</code>、<code>upgradeUnitPrices</code>）单位为<strong>分</strong>（例如 <code>1990</code> 表示 ￥19.90）。</li>
      </ol>
    `)}
    ${field('导入模式', select('mode', [['create', '仅新增商品（忽略原 ID）'], ['upsert', '匹配更新 / 不存在则新增（按 ID 或 名称+区域）']], 'create'))}
    <div class="z-modal-field">
      <span class="z-modal-label">选择 JSON 文件（可选）</span>
      <div class="action-row" style="margin-top:0">
        <input type="file" accept=".json,application/json" data-import-json-file>
        ${btn('填入示例模板', 'secondary', 'data-fill-sample-json')}
      </div>
    </div>
    ${field('商品 JSON 内容', area('jsonText', '粘贴商品 JSON 数组或对象…', '', true))}
  `;
  modal('JSON 批量导入商品', body, '导入', async values => {
    let parsed;
    try { parsed = JSON.parse(String(values.jsonText || '').trim()); }
    catch (err) { throw new Error('JSON 解析失败：' + err.message); }
    const products = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.products) ? parsed.products : (parsed && typeof parsed === 'object' ? [parsed] : null));
    if (!products || !products.length) throw new Error('JSON 中未找到有效的商品对象或数组');
    if (products.length > 200) throw new Error('每批最多导入 200 个商品');
    const res = await api('/admin/products/import', 'POST', { products, mode: values.mode || 'create' });
    dialog.close();
    updateTable(res.products);
    flash(`JSON 导入完成：新增 ${res.created} 条，更新 ${res.updated} 条`);
  }, { draft: false });
  dialog.classList.add('wizard-dialog');
  dialog.querySelector('[type="submit"]').dataset.loadingText = '正在校验并导入…';
  const ta = dialog.querySelector('[name="jsonText"]');
  dialog.querySelector('[data-fill-sample-json]')?.addEventListener('click', () => {
    if (ta) ta.value = sample;
  });
  dialog.querySelector('[data-import-json-file]')?.addEventListener('change', async ev => {
    const file = ev.target.files?.[0];
    if (!file || !ta) return;
    ta.value = await file.text();
  });
}

export async function productModal(existing, onSaved, trigger) {
  const [nodes, templateOptions] = await Promise.all([
    api('/admin/compute-nodes'),
    existing?.nodeId ? api(`/admin/product-template-options?nodeId=${encodeURIComponent(existing.nodeId)}`).catch(() => null) : null,
  ]);
  if (!trigger.isConnected) return;
  const p = existing || { name:'',kind:'cloud',region:'',family:'',description:'',monthlyPrice:'',stock:0,cpu:'',memory:'',disk:'',bandwidth:'',traffic:0,images:[],active:false };
  const mode = p.billingMode || 'fixed';
  const upgradeResources = [['cpu', 'CPU（每核）'], ['memory', '内存（每 GB）'], ['bandwidth', '带宽（每 Mbps）'], ['traffic', '流量（每 GB）']];
  const upgradePriceField = (key, label) => field(label, input(`upgradePrice-${key}`, {
    type: 'number', value: p.upgradeUnitPrices?.[key] == null ? '' : p.upgradeUnitPrices[key] / 100,
    min: 0, max: 1000000, step: 0.01, placeholder: '留空则不开放',
  }));
  const sections = [['details', '商品资料'], ['pricing', '规格与价格'], ['advanced', '高级设置']];
  const firstSection = existing ? 'pricing' : 'details';
  const pane = key => `id="product-panel-${key}" data-wizard-pane="${key}" role="region" aria-labelledby="product-section-${key}"${key === firstSection ? '' : ' hidden'}`;
  const priceInput = name => input(name, { type: 'number', value: p.monthlyPrice ? (p.monthlyPrice / 100).toFixed(2) : '', min: 0.01, max: 1000000, step: 0.01, required: true });
  const resourceInput = (key, name = key) => input(name, { type: 'number', value: key === 'traffic' && p[key] === 0 ? '' : p[key], min: 1, required: true });
  const trafficMode = field('流量配额', select('trafficMode', [['limited', '限额'], ['unlimited', '无限']], p.traffic === 0 ? 'unlimited' : 'limited'));
  const dynamicResources = resourceFields.map(([key, label, unit]) => {
    const minimum = key === 'traffic' ? 0 : 1;
    const initial = Math.max(minimum, Number(p[key]) || 0);
    const rule = p.resources?.[key] ?? { min: initial, max: initial, step: 1, unitPrice: 0, stock: null };
    return `<div class="product-resource" role="group" aria-labelledby="product-resource-${key}">
      <div class="product-resource-name" id="product-resource-${key}"><strong>${e(label)}</strong> <small>${e(unit)}</small></div>
      <div class="product-resource-grid">
      ${field('最小值', input(`${key}-min`, { type: 'number', value: rule.min, min: minimum, required: true }))}
      ${field('最大值', input(`${key}-max`, { type: 'number', value: rule.max, min: minimum, required: true }))}
      ${key === 'traffic' ? field('下单默认流量', select('trafficDefaultMode', [['limited','有限流量'],['unlimited','无限流量']], Number(p.traffic) === 0 ? 'unlimited' : 'limited', '', { id: 'product-traffic-default-mode' })) : field('下单默认值', resourceInput(key, `${key}-default`))}
      ${field('超出单价（元）', input(`${key}-unitPrice`, { type: 'number', value: (rule.unitPrice ?? 0) / 100, min: 0, max: 1000000, step: 0.01, required: true, 'aria-describedby': 'product-price-note' }))}
      ${key === 'traffic' ? `<div data-dynamic-traffic-default>${field('默认配额（GB）', resourceInput(key, `${key}-default`))}</div>` : ''}
    </div><details class="product-price-details">
      <summary>${e('步长、选项与库存')}</summary><div class="modal-grid">
      ${field('步长', input(`${key}-step`, { type: 'number', value: rule.step, min: 1, required: true }))}
      ${field('可用资源库存', `<div class="explicit-limit-control" data-explicit-limit="${key}-stock">${select(`${key}-stockMode`, [['unlimited','不限库存'],['limited','设置库存']], rule.stock == null ? 'unlimited' : 'limited')}<span data-explicit-limit-value>${input(`${key}-stockValue`, { type: 'number', value: rule.stock ?? '', min: 0, placeholder: '可用数量' })}</span></div>`)}
      <div class="product-editor-wide">${field('离散选项（逗号分隔，可选）', input(`${key}-choices`, { value: (rule.choices || []).join(','), title: '填写离散选项时，必须包含最小值和最大值。留空时，默认值和最大值必须符合步长。' }))}</div>
      </div></details>
      ${key === 'traffic' ? `<label class="check switch-check product-traffic-option"><input type="checkbox" role="switch" name="traffic-allowUnlimited" ${rule.allowUnlimited ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>允许用户选择无限流量</span></label>` : ''}
    </div>`;
  }).join('');
  modal(existing ? '编辑商品' : '新增商品', `<div class="product-editor">
  <div class="product-editor-nav" role="group" aria-label="${e('商品设置分组')}">
    ${sections.map(([key, label]) => btn(label, '', `id="product-section-${key}" data-product-section="${key}" aria-controls="product-panel-${key}" aria-pressed="${key === firstSection}"`)).join('')}
  </div>
  <section ${pane('details')}><div class="modal-grid">
    ${field('名称',input('name',{value:p.name,required:true}))}
    ${field('类型',select('kind',[['cloud','云服务器'],['dedicated','物理服务器']],p.kind))}
    ${field('区域',input('region',{value:p.region,required:true}))}
    ${field('产品系列',input('family',{value:p.family,required:true}))}
    ${field('计算节点',select('nodeId',[['','未绑定'],...(nodes.nodes||[]).map(node=>[node.id,`${node.name} #${node.id}`])],p.nodeId||''))}
    ${field('网络模式',select('networkMode',[['nat','NAT 内网映射（爱快）'],['dedicated','独立公网直连']],p.networkMode||'nat'))}
    ${field('可订购台数',input('stock',{type:'number',value:p.stock,min:0,required:true}))}
    ${field('CPU 型号', input('cpuModel', { value: p.cpuModel, maxlength: 120, placeholder: '例如 AMD EPYC 9654' }))}
    <div class="product-editor-wide" data-product-legacy-images>${field('镜像版本（逗号分隔）',input('images',{value:p.images.join(','),required:true,placeholder:'Ubuntu-24.04,Debian-13'}))}</div>
    <div class="product-editor-wide" data-product-template-picker hidden></div>
  </div>
  ${field('描述',area('description','描述商品能力',p.description,false))}
  <label class="check switch-check"><input type="checkbox" name="active" ${p.active?'checked':''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>已上架</span></label>
  </section>
  <section ${pane('pricing')}>
  <div class="product-billing-mode">${field('计价方式', select('billingMode', [['fixed', '固定规格'], ['dynamic', '自选规格']], mode, '', { id: 'product-billing-mode' }))}</div>
  <fieldset class="config-field product-pricing" data-product-billing="fixed" ${mode === 'fixed' ? '' : 'hidden disabled'}>
    <legend>固定规格</legend>
    <div class="product-base-price">${field('固定月价（元）', priceInput('monthlyPrice'))}</div>
    <div class="modal-grid">
      ${resourceFields.map(([key, label, unit]) => key === 'traffic'
        ? `<div>${trafficMode}<div data-fixed-traffic-limit>${field('配额（GB）', input('traffic', { type: 'number', value: p.traffic || '', min: 1, max: 100000000, required: true }))}</div></div>`
        : field(`${label}（${unit}）`, resourceInput(key))).join('')}
    </div>
  </fieldset>
  <fieldset class="config-field product-pricing" data-product-billing="dynamic" aria-label="自选规格" ${mode === 'dynamic' ? '' : 'hidden disabled'}>
    <div class="product-base-price">
      ${field('最低配置月价（元）', priceInput('dynamicMonthlyPrice'))}
      <div class="product-price-preview"><span>默认配置月价</span><output data-product-default-price>—</output></div>
    </div>
    <p class="product-price-note muted" id="product-price-note">最低月价包含各项资源的最小值。超出部分按每单位每月计费。</p>
    <div class="product-resources">${dynamicResources}</div>
  </fieldset>
  <details class="product-price-details product-extra-prices" data-product-extra-prices>
    <summary>${e('附加项与升降级价格')}</summary>
    <fieldset class="product-extra-price-fields" data-product-extra-price-fields>
    <div class="section-label">云服务器附加项单价（元 / 单位 / 月）</div><div class="modal-grid">
      ${field('数据盘与系统盘扩容（每 100GB）',input('addon-dataDisk',{type:'number',value:(p.addonPrices?.dataDisk ?? 0) / 100,min:0,step:0.01,required:true}))}
      ${field('额外 IPv4（每 1 个）',input('addon-ipv4',{type:'number',value:(p.addonPrices?.ipv4 ?? 0) / 100,min:0,step:0.01,required:true}))}
      ${field('额外 IPv6（每 1 个）',input('addon-ipv6',{type:'number',value:(p.addonPrices?.ipv6 ?? 0) / 100,min:0,step:0.01,required:true}))}
    </div><fieldset class="config-field"><legend>升降级单价（元 / 单位 / 月）</legend>
      <div class="modal-grid">
        <div data-upgrade-price-mode>${field('升降级计价方式', select('upgradePriceMode', [['inherit', '沿用超出单价'], ['custom', '单独设置升降级单价']], 'inherit', '', { id: 'product-upgrade-price-mode' }))}</div>
        ${upgradePriceField('unlimitedTraffic', '无限流量（月价）')}
      </div>
      <fieldset class="config-field modal-grid" data-upgrade-price-overrides>
        ${upgradeResources.map(([key, label]) => upgradePriceField(key, label)).join('')}
      </fieldset>
    </fieldset>
    </fieldset>
  </details>
  </section>
  <section ${pane('advanced')} class="product-options"><div class="section-label">网络与服务限制</div><div class="modal-grid">
    ${field('允许 NAT 切换独立 IP',select('allowDedicatedSwitch',[[false,'不允许（仅 NAT）'],[true,'允许用户切换为独立公网 IP']],Boolean(p.allowDedicatedSwitch)))}
    ${explicitLimitField('maxNatRules', '端口映射上限', p.maxNatRules, { inherit: true, max: 1000, inheritLabel: '跟随节点' })}
    ${explicitLimitField('maxWebsites', '允许创建网站数量', p.maxWebsites, { inherit: true, max: 1000, inheritLabel: '跟随节点' })}
    ${explicitLimitField('maxSnapshots', '快照上限', p.maxSnapshots, { inherit: true, max: 1000 })}
    ${explicitLimitField('maxBackups', '备份上限', p.maxBackups, { inherit: true, max: 1000 })}
    ${field('DDoS 防护等级（仅标注）',select('ddosProtectionLevel',[['','不标注'], ...[10,20,50,100].map(level => [String(level), `${level} Gbps`])],String(p.ddosProtectionLevel ?? '')))}
  </div><div class="section-label">硬件与交付</div><div class="modal-grid">
    ${field('CPU 厂商',select('cpuVendor',[['','未指定'],['AMD','AMD'],['Intel','Intel'],['Other','其他']],p.cpuVendor || ''))}
    ${field('加速频率',input('cpuFrequency',{value:p.cpuFrequency || '',placeholder:'例如 4.30-5.70GHz'}))}
    ${field('SSD 容量（GB）',input('ssd',{type:'number',value:p.ssd ?? 0,min:0,required:true}))}
    ${field('HDD 容量（GB）',input('hdd',{type:'number',value:p.hdd ?? 0,min:0,required:true}))}
    ${field('交付时间',input('deliveryTime',{value:p.deliveryTime || '',placeholder:'例如 一个工作日内交付'}))}
  </div><fieldset class="config-field" data-product-disk-io><legend>磁盘 I/O 限制</legend>
    ${diskIoFields(p.diskIoLimits, DEFAULT_DISK_IO_LIMITS, '按网络模式跟随节点')}
    <p class="muted">${diskIoHelp}</p>
  </fieldset></section></div>`, existing ? '保存' : '创建', async values => {
    const { name, kind, region, family, billingMode, description } = values;
    const dynamic = billingMode === 'dynamic';
    const monthlyPrice = Math.round(Number(dynamic ? values.dynamicMonthlyPrice : values.monthlyPrice) * 100);
    const selectedImages = values.images.split(',').map(x=>x.trim()).filter(Boolean);
    if (loadingTemplates && kind === 'cloud') throw new Error('节点模板正在加载');
    if (kind === 'cloud' && !selectedImages.length) {
      const control = form.querySelector('[data-product-template]:enabled') || form.elements.nodeId;
      showConfigError(control, t('请至少选择一个系统模板'));
      return false;
    }
    const body = { name, kind, region, family, billingMode, description, nodeId:values.nodeId || null, networkMode:values.networkMode || 'nat', allowDedicatedSwitch: values.allowDedicatedSwitch === 'true', maxNatRules: readExplicitLimit(values, 'maxNatRules'), maxWebsites: readExplicitLimit(values, 'maxWebsites'), maxSnapshots: readExplicitLimit(values, 'maxSnapshots'), maxBackups: readExplicitLimit(values, 'maxBackups'), monthlyPrice, stock:Number(values.stock), images: selectedImages,active:values.active==='on', cpuVendor:values.cpuVendor, cpuFrequency:values.cpuFrequency, ssd:Number(values.ssd), hdd:Number(values.hdd), deliveryTime:values.deliveryTime };
    for (const [key] of resourceFields) body[key] = key === 'traffic' && (dynamic ? values.trafficDefaultMode === 'unlimited' : values.trafficMode === 'unlimited') ? 0 : Number(values[dynamic ? `${key}-default` : key]);
    body.cpuModel = values.cpuModel;
    body.ddosProtectionLevel = values.ddosProtectionLevel === '' ? null : Number(values.ddosProtectionLevel);
    if (kind === 'cloud') {
      body.diskIoLimits = readDiskIoFields(values);
      body.addonPrices = Object.fromEntries(['dataDisk', 'ipv4', 'ipv6'].map(key => [key, Math.round(Number(values[`addon-${key}`]) * 100)]));
      body.upgradeUnitPrices = Object.fromEntries([...upgradeResources.map(([key]) => key), 'unlimitedTraffic'].map(key => {
        const price = dynamic && values.upgradePriceMode === 'inherit' && key !== 'unlimitedTraffic'
          ? null : values[`upgradePrice-${key}`];
        return [key, price == null || price === '' ? null : Math.round(Number(price) * 100)];
      }));
    }
    if (dynamic) body.resources = Object.fromEntries(resourceFields.map(([key]) => [key, Object.fromEntries(['min','max','step','unitPrice','stock'].map(prop => {
      const value = values[`${key}-${prop}`];
      return [prop, prop === 'stock' ? (values[`${key}-stockMode`] === 'unlimited' ? null : Number(values[`${key}-stockValue`])) : prop === 'unitPrice' ? Math.round(Number(value) * 100) : Number(value)];
    }).concat(values[`${key}-choices`] ? [['choices', values[`${key}-choices`].split(',').map(value => /^\d+$/.test(value.trim()) ? Number(value.trim()) : null)]] : []))]));
    if (dynamic && (values.trafficDefaultMode === 'unlimited' || values['traffic-allowUnlimited'] === 'on')) body.resources.traffic.allowUnlimited = true;
    if (existing) body.expectedRevision = p.revision ?? 0;
    const saved = await api(existing ? `/admin/products/${existing.id}` : '/admin/products', existing ? 'PATCH' : 'POST', body);
    dialog.close(); onSaved(saved); flash('商品已保存');
  }, { draftKey: existing ? `product:${existing.id}` : 'product:new' });
  dialog.classList.add('wizard-dialog');
  const form = dialog.querySelector('form');
  const content = form.querySelector('.modal-content');
  const sectionButtons = form.querySelectorAll('[data-product-section]');
  const sectionPanes = form.querySelectorAll('[data-wizard-pane]');
  const showSection = key => {
    for (const button of sectionButtons) button.setAttribute('aria-pressed', String(button.dataset.productSection === key));
    for (const panel of sectionPanes) panel.hidden = panel.dataset.wizardPane !== key;
    content.scrollTop = 0;
  };
  for (const button of sectionButtons) button.addEventListener('click', () => showSection(button.dataset.productSection));
  bindExplicitLimitFields(form);
  const productErrorField = fieldName => {
    const controls = form.elements;
    if (['maxNatRules', 'maxWebsites', 'maxSnapshots', 'maxBackups'].includes(fieldName)) {
      return [controls[`${fieldName}Mode`]];
    }
    if (fieldName === 'images') {
      return [controls.images, form.querySelector('[data-product-template]:checked'), form.querySelector('[data-product-template]'), controls.nodeId];
    }
    if (fieldName === 'monthlyPrice') return [controls.dynamicMonthlyPrice, controls.monthlyPrice];
    const [scope, key] = fieldName.split('.');
    if (scope === 'addonPrices') return [controls[`addon-${key}`]];
    if (scope === 'upgradeUnitPrices') return [controls[`upgradePrice-${key}`]];
    const resource = scope === 'config' ? key : fieldName;
    if (resourceFields.some(([name]) => name === resource)) {
      const candidates = [controls[`${resource}-default`], controls[resource]];
      if (resource === 'traffic') candidates.push(controls.trafficDefaultMode, controls.trafficMode);
      return candidates;
    }
    return [];
  };
  const { kind, billingMode: billing } = form.elements;
  const { upgradePriceMode } = form.elements;
  const pricingPanels = form.querySelectorAll('[data-product-billing]');
  const upgradeModeField = form.querySelector('[data-upgrade-price-mode]');
  const upgradeOverrides = form.querySelector('[data-upgrade-price-overrides]');
  const draft = loadModalDraft(activeModalDraftKey)?.values;
  const upgradePriceInputs = [...upgradeOverrides.querySelectorAll('input')];
  if (!Object.hasOwn(draft ?? {}, 'upgradePriceMode') && upgradePriceInputs.some(control => control.value !== '')) {
    upgradePriceMode.value = 'custom';
  }
  // Older dynamic drafts stored the base price and defaults under the fixed field names.
  if (draft?.billingMode === 'dynamic' && !Object.hasOwn(draft, 'dynamicMonthlyPrice')) {
    for (const [legacyName, name] of [['monthlyPrice', 'dynamicMonthlyPrice'], ...resourceFields.map(([key]) => [key, `${key}-default`])]) {
      if (Object.hasOwn(draft, legacyName)) form.elements[name].value = draft[legacyName];
    }
  }
  if (draft?.billingMode === 'dynamic' && !Object.hasOwn(draft, 'trafficDefaultMode')) {
    const savedTraffic = draft['traffic-default'] ?? draft.traffic;
    if (savedTraffic === '0') {
      form.elements.trafficDefaultMode.value = 'unlimited';
      form.elements['traffic-default'].value = '';
    } else if (Number(savedTraffic) > 0) form.elements.trafficDefaultMode.value = 'limited';
  }
  const { traffic, trafficMode: fixedTrafficMode } = form.elements;
  if (draft?.billingMode !== 'dynamic' && draft && Object.hasOwn(draft, 'traffic') && !Object.hasOwn(draft, 'trafficMode')) {
    fixedTrafficMode.value = draft.traffic === '0' ? 'unlimited' : 'limited';
    if (draft.traffic === '0') traffic.value = '';
  }
  const fixedTrafficLimit = form.querySelector('[data-fixed-traffic-limit]');
  const updateTrafficMode = () => {
    fixedTrafficLimit.hidden = traffic.disabled = fixedTrafficMode.value === 'unlimited';
  };
  updateTrafficMode();
  fixedTrafficMode.addEventListener('change', updateTrafficMode);
  const dynamicTrafficMode = form.elements.trafficDefaultMode;
  const dynamicTrafficLimit = form.querySelector('[data-dynamic-traffic-default]');
  const allowUnlimited = form.elements['traffic-allowUnlimited'];
  const updateDynamicTrafficMode = () => {
    const unlimited = dynamicTrafficMode.value === 'unlimited';
    dynamicTrafficLimit.hidden = unlimited;
    form.elements['traffic-default'].disabled = unlimited;
    allowUnlimited.closest('label').hidden = allowUnlimited.disabled = unlimited;
  };
  dynamicTrafficMode.addEventListener('change', updateDynamicTrafficMode);
  updateDynamicTrafficMode();
  bindConfigErrors(form, control => {
    const panel = control.closest('[data-wizard-pane]');
    if (panel?.hidden) showSection(panel.dataset.wizardPane);
  }, productErrorField);
  const preview = form.querySelector('[data-product-default-price]');
  const updatePricePreview = () => {
    if (billing.value !== 'dynamic') return;
    const controls = form.elements;
    let cents = Math.round(controls.dynamicMonthlyPrice.valueAsNumber * 100);
    for (const [key] of resourceFields) {
      if (key === 'traffic' && dynamicTrafficMode.value === 'unlimited') continue;
      const min = controls[`${key}-min`].valueAsNumber;
      const max = controls[`${key}-max`].valueAsNumber;
      const amount = controls[`${key}-default`].valueAsNumber;
      const price = Math.round(controls[`${key}-unitPrice`].valueAsNumber * 100);
      const step = controls[`${key}-step`].valueAsNumber;
      const choices = controls[`${key}-choices`].value;
      if (!(min <= amount && amount <= max) || (choices
        ? !choices.split(',').some(value => value.trim() !== '' && Number(value) === amount)
        : (amount - min) % step !== 0)) {
        cents = NaN;
        break;
      }
      cents += (amount - min) * price;
    }
    const value = Number.isSafeInteger(cents) && cents > 0 ? formatMoney(cents) : '—';
    if (preview.value !== value) preview.value = value;
  };
  for (const event of ['input', 'change']) form.addEventListener(event, updatePricePreview);
  const templateHolder = form.querySelector('[data-product-template-picker]');
  const legacyHolder = form.querySelector('[data-product-legacy-images]');
  const imageInput = form.elements.images;
  const systemKey = name => name.toLowerCase().replace(/[\s_.-]+/g, '-');
  const selectedImages = () => imageInput.value.split(',').map(name => name.trim()).filter(Boolean);
  let nodeTemplates = templateOptions?.templates || [];
  let managed = Boolean(templateOptions?.managed);
  let loadingTemplates = false;
  let pickerRequest = 0;
  let displayedOptions = [];
  const renderTemplatePicker = () => {
    const checked = new Map(selectedImages().map(name => [systemKey(name), name]));
    const selectedNode = (nodes.nodes || []).find(node => node.id === form.elements.nodeId.value);
    const usePicker = kind.value === 'cloud' && Boolean(selectedNode)
      && (selectedNode.driverType === 'pve' || managed || nodeTemplates.length > 0 || loadingTemplates);
    templateHolder.hidden = !usePicker;
    legacyHolder.hidden = usePicker;
    imageInput.required = !usePicker;
    if (!usePicker) return;
    const knownKeys = new Set(nodeTemplates.map(item => systemKey(item.alias)));
    displayedOptions = [...nodeTemplates, ...[...checked].filter(([key]) => !knownKeys.has(key))
      .map(([, alias]) => ({ alias, unavailable: true }))];
    const choices = displayedOptions.map(({ alias, unavailable }, index) => {
      const active = checked.has(systemKey(alias));
      return `<label class="check"><input type="checkbox" data-product-template="${index}" ${active ? 'checked' : ''} ${loadingTemplates ? 'disabled' : ''}><span>${e(alias)}${unavailable ? '（未绑定）' : ''}</span></label>`;
    }).join('');
    templateHolder.innerHTML = fieldGroup('系统模板', loadingTemplates
      ? '<span class="muted">正在加载节点模板…</span>'
      : choices || '<span class="muted">请先在节点模板管理中绑定系统模板</span>');
  };
  const loadNodeTemplates = async () => {
    const requested = ++pickerRequest;
    const nodeId = form.elements.nodeId.value;
    nodeTemplates = [];
    managed = false;
    loadingTemplates = Boolean(nodeId);
    renderTemplatePicker();
    if (!nodeId) return;
    try {
      const result = await api(`/admin/product-template-options?nodeId=${encodeURIComponent(nodeId)}`);
      if (requested !== pickerRequest || !form.isConnected) return;
      nodeTemplates = result.templates;
      managed = Boolean(result.managed);
    } catch (error) {
      if (requested === pickerRequest && form.isConnected) flash(error.message, true, form);
    } finally {
      if (requested === pickerRequest && form.isConnected) {
        loadingTemplates = false;
        renderTemplatePicker();
      }
    }
  };
  form.elements.nodeId.addEventListener('change', loadNodeTemplates);
  if (form.elements.nodeId.value && (!templateOptions || form.elements.nodeId.value !== (p.nodeId || ''))) void loadNodeTemplates();
  templateHolder.addEventListener('change', event => {
    const choice = event.target.closest('[data-product-template]');
    const item = choice && displayedOptions[Number(choice.dataset.productTemplate)];
    if (!item) return;
    const chosen = selectedImages().filter(name => systemKey(name) !== systemKey(item.alias));
    if (choice.checked && !item.unavailable) chosen.push(item.alias);
    imageInput.value = chosen.join(', ');
    imageInput.dispatchEvent(new Event('input', { bubbles: true }));
    if (item.unavailable) renderTemplatePicker();
  });
  const update = () => {
    const supported = kind.value === 'cloud';
    renderTemplatePicker();
    billing.querySelector('option[value="dynamic"]').disabled = !supported;
    if (!supported) billing.value = 'fixed';
    for (const panel of pricingPanels) panel.hidden = panel.disabled = panel.dataset.productBilling !== billing.value;
    form.querySelector('[data-product-extra-prices]').hidden = !supported;
    form.querySelector('[data-product-extra-price-fields]').disabled = !supported;
    form.querySelector('[data-product-disk-io]').hidden = !supported;
    const dynamic = billing.value === 'dynamic';
    upgradeModeField.hidden = upgradePriceMode.disabled = !dynamic;
    upgradeOverrides.hidden = upgradeOverrides.disabled = dynamic && upgradePriceMode.value === 'inherit';
    for (const control of upgradePriceInputs) control.placeholder = t(dynamic ? '沿用超出单价' : '留空则不开放');
    syncDiskIoFields(form, supported);
    updatePricePreview();
  };
  update();
  for (const control of [kind, billing, upgradePriceMode, form.elements.diskIoMode]) control.addEventListener('change', update);
}
export function noticesAdminModal(existing, onSaved) {
  const row = existing ?? {};
  modal(existing ? '编辑公告' : '发布公告', field('标题',input('title',{value:row.title,required:true,placeholder:'公告标题'})) + field('分类',select('category',[['security','安全公告'],['service','服务公告']],row.category || 'security')) + field('内容',area('content','公告正文',row.content)) + `<label class="check switch-check"><input type="checkbox" name="pinned" ${row.pinned ? 'checked' : ''}><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>置顶</span></label>`, existing ? '保存' : '发布', async values => {
    const saved = await api(existing ? `/admin/notices/${row.id}` : '/admin/notices', existing ? 'PATCH' : 'POST', { ...values, pinned:values.pinned === 'on' });
    dialog.close(); onSaved(saved); flash('公告已保存');
  });
}
export async function statusPage() {
  const data = await api('/availability-status');
  if (!data.enabled) {
    return view('可用性监控', pageHead('可用性监控') + empty('可用性监控未启用', '管理员已在「站点与品牌 → 可用性监控设置」关闭该功能。', link('/', '返回首页', 'primary', 'home'), 'pulse'));
  }
  const nodeCards = (data.nodes || []).length
    ? '<div class="comp-list">' + data.nodes.map(n => `<div class="comp-row"><div class="comp-info"><div class="comp-title"><strong>${e(n.name)}</strong> ${statusBadge(n.ok ? 'active' : 'pending', n.ok ? '在线' : '异常')}</div><small>${e(n.id)} · ${e(n.driverType)} · 延迟 ${n.latencyMs} ms</small></div></div>`).join('') + '</div>'
    : '<p class="muted">当前未开启节点探测或暂无已启用的计算节点。</p>';
  return view('可用性监控', pageHead('可用性监控', btn('立即刷新', 'secondary', 'data-status-refresh', 'pulse')) + (data.note ? alertBox(e(data.note)) : '') + tile('控制台服务', info([['运行状态', statusBadge('active', '控制台在线')], ['最近检测', date(data.checkedAt)]])) + tile('计算节点状态', nodeCards), () => {
    document.querySelector('[data-status-refresh]')?.addEventListener('click', () => rerender());
  });
}
export async function helpPage() {
  const data = await api('/help-docs');
  if (!data.enabled) {
    return view('帮助文档', pageHead('帮助文档') + empty('帮助文档暂未开放', '管理员已在后台关闭帮助文档展示。', link('/', '返回首页', 'primary', 'home'), 'book'));
  }
  const apiTile = data.showApiDocs
    ? tile('接口与开发文档', `<p class="muted">接口文档覆盖客户、管理员、鉴权、错误码与幂等请求。</p><div class="action-row"><a class="btn primary" href="${e(data.docsUrl || '/api-docs.md')}" target="_blank" rel="noopener">${icon('book')}查看接口文档</a>${link('/tickets/create', '提交工单咨询', 'secondary', 'tickets')}</div>`)
    : '';
  const docsCards = (data.docs || []).length
    ? `<div class="comp-list">${data.docs.map(doc => `<section class="tile help-doc-entry" id="help-doc-${e(doc.id)}"><div class="tile-head"><strong>${e(doc.icon || '📘')} ${e(doc.title)}</strong><span class="badge">${e(doc.category)}</span></div>${doc.summary ? `<p class="muted" style="margin-bottom:10px">${e(doc.summary)}</p>` : ''}<div class="prose">${e(doc.content)}</div></section>`).join('')}</div>`
    : empty('暂无帮助文档', '', '', 'book');
  return view('帮助文档', pageHead('帮助文档') + (data.intro ? alertBox(e(data.intro)) : '') + apiTile + docsCards, () => {
    if (!location.hash.startsWith('#help-doc-')) return;
    requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });
}
