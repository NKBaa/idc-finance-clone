import { bindPresets, opsPage, statementPage, imageUpload, readAttachment, ticketImage } from './operations.js';
import { activeModalDraftKey, api, applyTheme, clearConfigError, clearModalDraft, confirmAction, copyTextSafe, dialog, flash, formHandler, initialTheme, legacyUpstreamProduct, localAction, loginStep, modal, modalHasFormFields, notifications, routeVersion, runAction, setBtnLoading, shell, showFormError, submitBackgroundTask, switchTheme, ticketPriorityLabel, view, vmDeletionModal } from './app-core.js';
import { brand, clearSession, defaultBranding, isAdmin, registerRouter, session, setSession } from './context.js';
import { accountPage, authPage, changePasswordPage, dedicatedCatalog, emailPasswordField, ipChangesPage, logbookPage, noticeDetail, noticesPage, oauthCallbackPage, openEpay, orderDetail, ordersPage, productPage, productsIndexPage, readInjectedAuthOptions, serviceDetail, ticketDetail, transferPage, walletPage } from './app-customer.js';
import { adjustBalanceModal, adminResourceLimitsModal, adminInstanceEditModal, adminPage, adminUserVmUnclaimModal, adminUserVmsPage, bindingModal, helpPage, infraVmEditModal, nodeComponentsModal, nodeControlModal, nodeModal, pveClaimModal, renderBrandPolicyCard, statusPage, userAdminModal, userDetailModal } from './app-admin.js';
import { adminVmDetail, groupDetail, groupsPage, homePage, keysPage, serviceList, ticketCreatePage, ticketsPage } from './app-home.js';
import { adminSections } from './admin-nav.js';
import { alertBox, area, date, e, empty, field, formatMoney, icon, info, input, link, pageHead, pillToggle, requestId, select, statusBadge, zGenPassword, zPanel } from './ui.js';
import { language, setLanguage, t } from './i18n.js';
export async function render({ preserveScroll = false, navigation = false } = {}) {
  const scrollX = preserveScroll && typeof window !== 'undefined' ? (window.scrollX || 0) : 0;
  const scrollY = preserveScroll && typeof window !== 'undefined' ? (window.scrollY || 0) : 0;
  routeVersion.cleanup?.();
  routeVersion.cleanup = null;
  const version = ++routeVersion.value;
  const loading = document.querySelector('#route-loading');
  if (navigation && loading) loading.hidden = false;
  let page;
  try {
    const path = location.pathname, params = new URLSearchParams(location.search);
    if (path !== '/login') loginStep.current = {};
    if (path === '/wallet' && params.has('recharge')) {
      // Gateway return fields are untrusted. Keep only the local order lookup key.
      const id = params.get('recharge');
      const search = /^[1-9][0-9]{0,15}$/.test(id) ? `?tab=recharges&recharge=${id}` : '?tab=recharges';
      if (location.search !== search || location.hash) history.replaceState(history.state, '', path + search);
    }
    if (session.user?.mustChangePassword) {
      if (path !== '/change-password' || location.search || location.hash) history.replaceState({}, '', '/change-password');
      page = changePasswordPage();
    } else if (path === '/change-password') {
      history.replaceState({}, '', isAdmin(session.user) ? '/admin' : session.user ? '/' : '/login');
      return render();
    } else if (path === '/') {
      history.replaceState({}, '', '/products');
      return render({ preserveScroll, navigation });
    } else if (path === '/login') page = await authPage(false);
    else if (path === '/register') page = await authPage(true);
      else if (/^\/oauth\/(github|discord|oidc|telegram|linuxdo|wechat)$/.test(path)) page = await oauthCallbackPage(path.slice('/oauth/'.length), params);
    else if (path === '/about') page = renderBrandPolicyCard('关于我们', brand().aboutHtml, '管理员尚未配置「关于我们」内容。');
    else if (path === '/agreement') page = renderBrandPolicyCard('用户协议', brand().userAgreement, '管理员尚未配置用户协议。');
    else if (path === '/privacy') page = renderBrandPolicyCard('隐私政策', brand().privacyPolicy, '管理员尚未配置隐私政策。');
    else if (path === '/products') page = await productsIndexPage();
    else if (['/products/cvm','/products/cloud-server'].includes(path)) page = await productPage('cloud');
    else if (path === '/products/dedicated-server') page = await dedicatedCatalog();
    else if (path === '/products/dedicated-server/configure') page = await productPage('dedicated');
    else {
      if (!session.user) {
        sessionStorage.setItem('idc-return', path + location.search);
        history.replaceState({}, '', '/login');
        return render();
      }

      if (path === '/console') page = await homePage();
      else if (path === '/tickets') page = await ticketsPage();
      else if (path === '/tickets/create') page = await ticketCreatePage();
      else if (path === '/cloud-servers') page = await serviceList('cloud');
      else if (path === '/dedicated-servers') page = await serviceList('dedicated');
      else if (path === '/security/groups') page = await groupsPage();
      else if (path === '/security/groups/group' && params.get('id')) page = await groupDetail(Number(params.get('id')));
      else if (path === '/security/ssh-keys') page = await keysPage();
      else if (path === '/ip-changes') page = await ipChangesPage();
      else if (path === '/transfer') page = await transferPage();
      else if (path === '/account') page = await accountPage();
      else if (path === '/workbench') page = await opsPage(params.get('page'));
      else if (path === '/statements') page = await statementPage();
      else if (path === '/wallet') page = await walletPage();
      else if (path === '/orders') page = await ordersPage();
      else if (path === '/logbook') page = await logbookPage();
      else if (path === '/notices') page = await noticesPage();
      else if (path === '/about') page = renderBrandPolicyCard('关于我们', brand().aboutHtml, '管理员尚未配置「关于我们」内容。');
      else if (path === '/agreement') page = renderBrandPolicyCard('用户协议', brand().userAgreement, '管理员尚未配置用户协议。');
      else if (path === '/privacy') page = renderBrandPolicyCard('隐私政策', brand().privacyPolicy, '管理员尚未配置隐私政策。');
      else if (path === '/status') page = await statusPage();
      else if (path === '/help') page = await helpPage();
      else if (path === '/admin' || path.startsWith('/admin/')) {
        if (!isAdmin(session.user)) throw Object.assign(new Error('没有操作权限'),{status:403});
        const userVms = /^\/admin\/users\/([1-9]\d*)\/instances\/?$/.exec(path);
        if (path === '/admin/vm-purchase') page = await productPage('cloud', { adminCheckout: true });
        else if (path === '/admin/vm-purchase/order' && params.get('id')) page = await orderDetail(Number(params.get('id')), { operator: true });
        else if (userVms) page = await adminUserVmsPage(Number(userVms[1]));
        else if (/^\/admin\/pve-direct\/*$/.test(path)) {
          history.replaceState(history.state, '', '/admin/vms');
          page = await adminPage('vms');
        } else if (/^\/admin\/(?:system-config|config)\/*$/.test(path) && params.get('group') === 'smtp') {
          history.replaceState(history.state, '', '/admin/email');
          page = await adminPage('email');
        } else {
          const rawSection = path.slice('/admin'.length).replace(/^\//,'').replace(/\/+$/,'') || 'overview';
          const matched = adminSections.find(([key,,href]) => key === rawSection || href.slice('/admin'.length).replace(/^\//,'') === rawSection);
          page = await adminPage(matched ? matched[0] : rawSection);
        }
      } else if (/^\/orders\/order$/.test(path) && params.get('id')) page = await orderDetail(Number(params.get('id')));
      else if (/^\/(cloud|dedicated)-servers\/server$/.test(path) && params.get('id')) page = await serviceDetail(Number(params.get('id')));
      else if (path === '/cloud-servers/server' && params.get('nodeId') && params.get('vmid')) page = await adminVmDetail(params.get('nodeId'), params.get('vmid'));
      else if (path === '/tickets/ticket' && params.get('id')) page = await ticketDetail(Number(params.get('id')));
      else if (path === '/notices/notice' && params.get('id')) page = await noticeDetail(Number(params.get('id')));
      else if (path === '/api-docs') { location.href = '/api-docs.md'; return; }
      else page = view('页面不存在',pageHead('页面不存在')+empty('找不到这个页面','',link('/','返回首页','btn primary','home')));
    }
    if (version !== routeVersion.value) return;
    shell(page.body, page.title, page.mode || (session.user ? 'console' : 'auth'));
    if (loading) loading.hidden = true;
    if (page.mount) await page.mount();
    if (preserveScroll && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      requestAnimationFrame(() => { if (version === routeVersion.value) window.scrollTo(scrollX, scrollY); });
    }
  } catch (error) {
    if (version !== routeVersion.value) return;
    if (error.status === 401 && location.pathname !== '/login') { clearSession(); return navigate('/login'); }
    shell(pageHead('加载失败') + alertBox(e(error.message),'error') + link('/','返回首页','btn primary','home'), '加载失败', session.user ? 'console' : 'auth');
  } finally {
    if (version === routeVersion.value && loading) loading.hidden = true;
  }
}
export async function navigate(url) {
  if (document.querySelector('#sidebar.open')) setDrawer(false);
  history.pushState({}, '', url);
  await render({ navigation: true });
}
let drawerCloseTimer;
function setDrawer(open) {
  const sidebar = document.querySelector('#sidebar');
  const toggle = document.querySelector('button.nav-toggle');
  const backdrop = document.querySelector('.backdrop');
  if (!sidebar || !toggle || !backdrop) return;
  clearTimeout(drawerCloseTimer);
  sidebar.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', String(open));
  backdrop.hidden = false;
  requestAnimationFrame(() => backdrop.classList.toggle('open', open));
  if (open) sidebar.querySelector('.nav-item')?.focus();
  else {
    drawerCloseTimer = setTimeout(() => {
      if (!sidebar.classList.contains('open')) backdrop.hidden = true;
    }, 220);
    toggle.focus();
  }
}
function dialogEvents() {
  const guardAccidentalClose = () => Boolean(dialog.classList?.contains?.('wizard-dialog')) || modalHasFormFields();
  dialog.addEventListener('click', event => {
    const isBackdrop = event.target === dialog;
    if (isBackdrop && guardAccidentalClose()) return;
    if ((event.target.closest('[data-close-dialog]') || isBackdrop) && !dialog.querySelector('[type=submit][aria-busy="true"]')) dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (dialog.querySelector('[type=submit][aria-busy="true"]') || guardAccidentalClose()) event.preventDefault();
  });
  dialog.addEventListener('submit', async event => {
    const handler = formHandler;
    event.preventDefault();
    const form = event.target, submit = event.submitter || form.querySelector('[type="submit"]'), errorBox = form.querySelector('.form-error');
    if (!handler || !submit || submit.disabled || form.querySelector('[type="submit"][aria-busy="true"]')) return;
    const draftKey = activeModalDraftKey;
    clearConfigError(form);
    if (errorBox) errorBox.textContent = '';
    const cancelBtn = form.querySelector('[data-close-dialog]:not(.bare)');
    if (cancelBtn) cancelBtn.disabled = true;
    setBtnLoading(submit, true);
    let busyBar = null;
    const slowTimer = typeof setTimeout === 'function' ? setTimeout(() => {
      if (!form.isConnected || !dialog.open || typeof document.createElement !== 'function') return;
      busyBar = document.createElement('div');
      busyBar.className = 'dialog-busy-bar';
      busyBar.setAttribute('role', 'status');
      busyBar.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span><span>正在处理中，可能需要几秒钟，请勿关闭窗口…</span>';
      form.appendChild(busyBar);
    }, 180) : null;
    try {
      if (await handler(Object.fromEntries(new FormData(form)), form, submit) === false) return;
      clearModalDraft(draftKey);
    }
    catch (error) { if (form.isConnected && dialog.open) showFormError(form, error); }
    finally {
      if (slowTimer && typeof clearTimeout === 'function') clearTimeout(slowTimer);
      busyBar?.remove?.();
      if (cancelBtn) cancelBtn.disabled = false;
      setBtnLoading(submit, false);
    }
  });
}
document.addEventListener('click', async event => {
  const openMenu = document.querySelector('.z-more-menu[open]');
  if (openMenu && (event.target.closest('.z-more-menu') !== openMenu
    || event.target.closest('.z-more-dropdown :is(button:not(:disabled), a[href])'))) {
    openMenu.open = false;
  }
  const anchor = event.target.closest('a[href]');
  if (event.defaultPrevented) return;
  if (anchor && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !anchor.target && anchor.origin === location.origin && !anchor.hasAttribute('download') && !anchor.pathname.endsWith('.md')) {
    if (anchor.hash && anchor.pathname === location.pathname && anchor.search === location.search) return;
    event.preventDefault();
    await navigate(anchor.pathname + anchor.search + anchor.hash);
    return;
  }
  if (event.target.closest('button[data-toggle-nav]')) {
    setDrawer(!document.querySelector('#sidebar')?.classList.contains('open'));
    return;
  }
  const groupToggle = event.target.closest('[data-nav-group-toggle]');
  if (groupToggle) {
    const group = groupToggle.closest('[data-nav-group]');
    const children = group.querySelector('[data-nav-children]');
    const compact = group.closest('.ops-compact') && matchMedia('(min-width:1024px)').matches;
    if (compact) document.querySelector('[data-ops-collapse]')?.click();
    const open = compact || !group.classList.contains('open');
    children.style.maxHeight = open ? '0px' : `${children.scrollHeight}px`;
    requestAnimationFrame(() => {
      group.classList.toggle('open', open);
      children.style.maxHeight = open ? `${children.scrollHeight}px` : '0px';
    });
    if (open) children.addEventListener('transitionend', transition => {
      if (transition.propertyName === 'max-height' && group.classList.contains('open')) children.style.maxHeight = 'none';
    }, { once: true });
    groupToggle.setAttribute('aria-expanded', String(open));
    return;
  }
  const genPwdBtn = event.target.closest('[data-fill-gen-pwd]');
  if (genPwdBtn) {
    const fieldName = genPwdBtn.dataset.fillGenPwd || 'password';
    const scope = genPwdBtn.closest('form') || document;
    const inp = scope.querySelector(`input[name="${fieldName}"]`);
    if (inp) {
      inp.value = zGenPassword();
      inp.type = 'text';
      const eyeBtn = inp.parentElement?.querySelector('[data-toggle-password]');
      if (eyeBtn) { eyeBtn.innerHTML = icon('eyeOff'); eyeBtn.setAttribute('aria-pressed', 'true'); }
      await copyTextSafe(inp.value, '已生成随机密码并复制到剪贴板');
    }
    return;
  }
  const themeButton = event.target.closest('button[data-theme-toggle]');
  if (themeButton) {
    switchTheme(themeButton);
    return;
  }
  const langButton = event.target.closest('[data-lang-toggle]');
  if (langButton) {
    // 切换语言后重新渲染，保证动态内容也按新语言显示。
    const next = language() === 'en' ? 'zh' : 'en';
    await setLanguage(next);
    // 已登录时把语言记到账户上，通知邮件按这个语言发送；失败不影响界面切换。
    if (session.user && !session.user.mustChangePassword) {
      api('/account', 'PATCH', { language: next }).then(() => { if (session.user) session.user.language = next; }).catch(() => {});
    }
    void render();
    return;
  }
  const logout = event.target.closest('button[data-logout]');
  if (logout) {
    if (logout.disabled) return;
    logout.disabled = true;
    try {
      await api('/logout', 'POST', {});
    } catch (error) {
      if (error.status !== 401) {
        flash(error.message, true, logout);
        return;
      }
    } finally {
      logout.disabled = false;
    }
    clearSession();
    await navigate('/login');
    return;
  }
  const pwdToggle = event.target.closest('button[data-toggle-password]');
  if (pwdToggle) {
    const wrap = pwdToggle.closest('.password-input-wrap');
    const pwdInput = wrap?.querySelector('input');
    if (pwdInput) {
      const reveal = pwdInput.type === 'password';
      pwdInput.type = reveal ? 'text' : 'password';
      pwdToggle.innerHTML = icon(reveal ? 'eyeOff' : 'eye');
      pwdToggle.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
      pwdToggle.setAttribute('aria-pressed', String(reveal));
    }
    return;
  }
  const el = event.target.closest('button'); if (!el) return;
  try {
    if (el.matches('[data-new-group]')) modal('创建安全组',field('名称',input('name',{required:true}))+field('描述',input('description')), '创建',async v=>{await api('/security/groups','POST',v);dialog.close();await render();});
    if (el.matches('[data-start-transfer]')) modal(
      '转移实例',
      `<div class="z-modal-field"><span class="z-modal-label">待转移实例</span><div class="transfer-target-pill">#${e(el.dataset.startTransfer)} · ${e(el.dataset.transferName || '')}</div></div>`
      + alertBox('接收方确认后，系统会重建虚拟机并永久删除原系统、快照和平台管理的备份。', 'warning')
      + `<div class="z-modal-field"><span class="z-modal-label">接收方转移码</span>${input('code',{required:true,minlength:24,maxlength:24,placeholder:'请输入接收方的 24 位转移码',autocomplete:'off'})}</div>`,
      '确认并发起转移',
      v => submitBackgroundTask(() => api('/transfers', 'POST', { instanceId: Number(el.dataset.startTransfer), code: String(v.code || '').trim(), confirmRebuild: true }), {
        pending: '转移任务已提交，正在后台执行', success: '转移申请已发起，等待对方确认接收', failure: '转移申请失败，请检查转移码和实例状态', refresh: () => navigate('/transfer?tab=history'),
      }),
      { draft: false }
    );
    if (el.matches('[data-decision]')) {
      const action = el.dataset.decision;
      localAction(action === 'accept' ? '接收实例套餐' : '处理转移', action === 'accept'
        ? '接收后会重建系统并生成新密码。原系统、快照和平台管理的备份会永久删除，套餐规格、有效期和已用流量随实例转移。'
        : '确认提交当前转移操作。', () => submitBackgroundTask(() => api(`/transfers/${el.dataset.transferId}/decision`, 'POST', { action, ...(action === 'accept' && { confirmRebuild: true }) }), {
          pending: '转移任务已提交，正在后台执行', success: action === 'accept' ? '已接受实例转移' : '转移操作已提交', failure: '转移操作失败，请检查转移状态', refresh: action === 'accept' ? () => navigate('/transfer?tab=history') : render,
        }));
    }
    if (el.matches('[data-realname-approve]')) localAction('通过实名认证', '确认该用户提交的实名资料真实有效？', () => submitBackgroundTask(() => api(`/admin/realnames/${el.dataset.realnameApprove}`, 'PATCH', { action: 'approve' }), { success: '实名认证已通过', failure: '实名认证通过失败，请检查资料状态' }));
    if (el.matches('[data-realname-reject]')) modal('拒绝实名认证', field('拒绝原因', area('reason', '说明需要重新提交的原因')), '确认拒绝', values => submitBackgroundTask(() => api(`/admin/realnames/${el.dataset.realnameReject}`, 'PATCH', { action: 'reject', reason: values.reason }), { success: '实名认证已拒绝', failure: '实名认证拒绝失败，请检查资料状态' }));
    if (el.matches('[data-notifications]')) await notifications();
    if (el.matches('[data-admin-ticket]')) {
      const [ticket, users] = await Promise.all([api('/admin/tickets/' + el.dataset.adminTicket), api('/admin/users')]);
      const admins = users.filter(user => user.role === 'admin').map(user => [String(user.id), `${user.name} #${user.id}`]);
      const thread = `<div class="thread">${ticket.messages.map(message=>`<article><strong>${message.author==='admin'?'平台运营':'客户'}${message.internal ? ' · 内部备注' : ''}</strong><small>${date(message.createdAt)}</small><p data-i18n-skip>${e(message.content)}</p>${ticketImage(message)}</article>`).join('')}</div>`;
      const controls = info([['优先级', e(ticketPriorityLabel(ticket.priority))],['SLA 截止', date(ticket.slaDueAt)],['指派', ticket.assignedTo ? `#${ticket.assignedTo}` : '未指派']]) + field('优先级', select('priority', [['low','低'],['normal','普通'],['high','高'],['urgent','紧急']], ticket.priority || 'normal')) + field('指派给', select('assignedTo', [['','未指派'], ...admins], ticket.assignedTo ? String(ticket.assignedTo) : '')) + (ticket.status==='open' ? imageUpload(true) + field('回复 / 内部备注', area('content','输入回复内容')) + `<label class="check switch-check"><input type="checkbox" name="internal"><span class="pill-switch-track" aria-hidden="true"><span class="pill-switch-thumb"></span></span><span>仅管理员可见的内部备注</span></label>` : '');
      modal(ticket.title, thread + controls, '保存', async values => {
        const patch = { priority: values.priority, assignedTo: values.assignedTo ? Number(values.assignedTo) : null };
        await api(`/admin/tickets/${ticket.id}`, 'PATCH', patch);
        if (ticket.status === 'open' && values.content?.trim()) await api(`/admin/tickets/${ticket.id}/replies`, 'POST', { attachment: await readAttachment(dialog), content: values.content, internal: values.internal === 'on' });
        dialog.close(); flash('工单已更新'); await render();
      });
      bindPresets(dialog);
    }
    if (el.matches('[data-recharge-refresh],[data-pve-refresh]')) await render();
    if (el.matches('[data-recharge-checkout]') && !el.disabled) {
      el.disabled = true;
      try { await openEpay(await api(`/wallet/recharges/${el.dataset.rechargeCheckout}/checkout`, 'POST', {})); }
      finally { el.disabled = false; }
    }
    if (el.matches('[data-pve-provision]')) {
      const orders = await api('/admin/orders');
      const order = orders.find(row => row.id === Number(el.dataset.pveProvision));
      if (!order) throw new Error('订单已不存在，请刷新列表。');
      modal('节点开通 · 订单 #' + order.id, info([['商品', e(order.product.name)], ['数量', order.quantity], ['规格', order.product.cpu + ' vCPU / ' + order.product.memory + ' GB / ' + order.product.disk + ' GB']]) + alertBox('只排队尚未交付的虚拟机。请确认原节点的模板和网络配置可用。'), '确认开通', async () => {
        const result = await api('/admin/orders/' + order.id + '/pve-provision', 'POST', {});
        dialog.close();
        flash(result.order?.status === 'fulfilled' ? '订单已经开通' : `节点开通已排队（${result.jobs.length} 个任务）`);
        await render();
      });
    }
    if (el.matches('[data-binding-node]')) await runAction(el, () => bindingModal(el.dataset.bindingNode), '加载中...');
    if (el.matches('[data-control-node]')) await runAction(el, () => nodeControlModal(el.dataset.controlNode), '加载中...');
    if (el.matches('[data-components-node]')) await runAction(el, () => nodeComponentsModal(el.dataset.componentsNode), '加载中...');
    if (el.matches('[data-claim-node]')) await pveClaimModal(el.dataset.claimNode, el.dataset.claimVmid, el.dataset.claimName);
    if (el.matches('[data-edit-infra]')) {
      await runAction(el, () => infraVmEditModal(el));
      return;
    }
    if (el.matches('[data-unclaim-infra]')) localAction('解除基础设施认领', `确定解除基础设施「${el.dataset.infraName || ''}」的认领吗？解除后将移除其销毁保护标记。`, async () => {
      await api(`/admin/infra-vms/${el.dataset.unclaimInfra}`, 'DELETE');
      dialog.close();
      flash('已解除基础设施认领');
      await render();
    });
    if (el.matches('[data-vm-detail]')) { const [nodeId, vmid] = el.dataset.vmDetail.split(':'); const instId = el.dataset.vmInstance; await navigate(instId ? `/cloud-servers/server?id=${encodeURIComponent(instId)}&from=vms` : `/cloud-servers/server?nodeId=${encodeURIComponent(nodeId)}&vmid=${encodeURIComponent(vmid)}&from=vms`); }
    if (el.matches('[data-vm-deletion-lock]')) {
      const deletionLocked = el.dataset.locked !== 'true';
      await runAction(el, async () => {
        await api(`/admin/instances/${encodeURIComponent(el.dataset.vmDeletionLock)}`, 'PATCH', { deletionLocked });
        flash(deletionLocked ? '已开启销毁保护' : '已解除销毁保护');
        await render();
      });
    }
    if (el.matches('[data-vm-delete]')) {
      const [nodeId, vmid] = el.dataset.vmDelete.split(':');
      vmDeletionModal({ nodeId, vmid, name: el.dataset.vmName, instanceId: el.dataset.vmInst });
      return;
    }
    if (el.matches('[data-vm-power]')) {
      const [nodeId, vmid, action] = el.dataset.vmPower.split(':');
      const runPower = async () => { await api(`/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}/power`, 'POST', { action }); flash(`已对 VM #${vmid} 发送 ${action} 指令`); await render(); };
      if (action === 'start') await runPower();
      else localAction(action === 'stop' ? '确认关机' : '确认重启', action === 'stop' ? `确认强制关闭虚拟机 #${vmid} 吗？未保存数据可能丢失。` : `确认立即重启虚拟机 #${vmid} 吗？`, () => submitBackgroundTask(() => api(`/admin/pve/vms/${encodeURIComponent(nodeId)}/${encodeURIComponent(vmid)}/power`, 'POST', { action }), {
        pending: action === 'stop' ? '关机任务已提交，正在后台执行' : '重启任务已提交，正在后台执行',
        success: `已对 VM #${vmid} 发送 ${action} 指令`,
        failure: '电源操作失败，请检查虚拟机状态',
        refresh: render,
      }));
    }
    if (el.matches('[data-new-node], [data-edit-node]')) {
      const data = await api('/admin/compute-nodes');
      const node = (data.nodes || []).find(item => item.id === el.dataset.editNode);
      if (node || !el.dataset.editNode) nodeModal(node, data.vmPreferencePreset);
    }
    if (el.matches('[data-test-all]')) {
      const nodeId = el.dataset.testAll;
      const path = `/admin/compute-nodes/${encodeURIComponent(nodeId)}`;
      const title = t('节点综合测试 · {node}', { node: nodeId });
      const runSuite = async () => {
        modal(title, '<div class="dialog-busy-bar" role="status"><span class="btn-spinner" aria-hidden="true"></span><span>正在检测连接并探测节点资源…</span></div>', '重新测试', runSuite, { draft: false });
        dialog.classList.add('wizard-dialog');
        dialog.querySelector('[type="submit"]').disabled = true;
        const pending = dialog.querySelector('.dialog-busy-bar');
        const check = suffix => api(path + suffix, 'POST', {}).catch(error => ({ ok: false, message: error.message }));
        const [pveRes, sshRes, storeRes, discovery] = await Promise.all([
          check('/test'), check('/ssh/test'), check('/backup-storage/test'), check('/discover'),
        ]);
        if (!dialog.open || !pending.isConnected) return;
        const pveBadge = pveRes.ok ? statusBadge('active', '连接正常') : statusBadge('pending', '连接失败');
        const pveDesc = pveRes.ok
          ? `节点 ${e(pveRes.nodeName || nodeId)} 在线${pveRes.nodeCount ? `（集群共 ${pveRes.nodeCount} 节点）` : ''}`
          : e(pveRes.message || 'PVE API 无法连接');
        const sshDisabled = !sshRes.ok && /未启用/.test(String(sshRes.message || ''));
        const sshBadge = sshRes.ok ? statusBadge('active', '连接正常') : sshDisabled ? statusBadge('info', '未启用') : statusBadge('pending', '连接失败');
        const sshDesc = sshRes.ok
          ? `${e(sshRes.platform || 'Linux')} · Python ${sshRes.python ? '可用' : '缺失'} · pvesm ${sshRes.pvesm ? '可用' : '缺失'}`
          : e(sshRes.message || 'SSH 无法连接');
        const storeBadge = storeRes.ok ? statusBadge('active', '存储可用') : statusBadge('pending', '检测失败');
        const storeDesc = storeRes.ok
          ? `${e(storeRes.message || '可用')}${storeRes.protocol ? ` (${e(storeRes.protocol)})` : ''}`
          : e(storeRes.message || '备份存储不可用');
        const discovered = discovery.ok !== false;
        const resourceRows = discovered ? [
          ['PVE 节点', e(discovery.node || nodeId)],
          ['网卡', e((discovery.networks || []).map(row => row.iface + (row.bridge ? ` → ${row.bridge}` : '')).join('、') || '—')],
          ['节点存储（可用空间）', e((discovery.storage || []).map(row => {
            const available = Number(row.avail ?? NaN);
            return `${row.storage} · ${Number.isFinite(available) && available >= 0 ? `${Math.floor(available / 1024 ** 3)} GB` : '—'}`;
          }).join('、') || '—')],
        ] : [['节点资源探测', e(discovery.message || '无法读取节点网卡和存储')]];
        const allOk = pveRes.ok && (sshRes.ok || sshDisabled) && storeRes.ok && discovered;
        modal(title,
          alertBox(allOk ? '节点连接测试和资源探测均已通过。' : '部分检测项未通过，请根据下方提示检查对应配置。', allOk ? 'info' : 'warning')
          + zPanel([
            ['PVE API', `<div class="node-ver-row">${pveBadge}<span>${pveDesc}</span></div>`],
            ['节点 SSH 直传', `<div class="node-ver-row">${sshBadge}<span>${sshDesc}</span></div>`],
            ['备份存储链路', `<div class="node-ver-row">${storeBadge}<span>${storeDesc}</span></div>`],
            ...resourceRows,
          ]),
          '重新测试', runSuite, { draft: false }
        );
        dialog.classList.add('wizard-dialog');
        const closeBtn = dialog.querySelector('.modal-footer [data-close-dialog]');
        if (closeBtn) closeBtn.textContent = '关闭';
      };
      await runAction(el, runSuite, '测试中...');
    }
    if (el.matches('[data-sync-storage]')) localAction('同步备份存储', '将注册本节点专用的备份存储，或更新同一存储的凭据与备份权限。', () => submitBackgroundTask(() => api('/admin/compute-nodes/' + el.dataset.syncStorage + '/backup-storage/sync', 'POST', {}), {
      success: result => result.updated ? '节点备份存储已更新' : '节点备份存储已注册', failure: '备份存储同步失败，请检查节点状态', refresh: null,
    }));
    if (el.matches('[data-delete-node]')) localAction('删除计算节点', '仅未关联实例的节点可以删除。', () => submitBackgroundTask(() => api('/admin/compute-nodes/' + el.dataset.deleteNode, 'DELETE'), {
      success: '计算节点已删除', failure: '计算节点删除失败，请检查关联实例',
    }));
    if (el.matches('[data-admin-backup-pause]')) {
      await api(`/admin/backups/${el.dataset.adminBackupPause}/pause`, 'POST', {});
      flash('已请求暂停上传'); await render();
    }
    if (el.matches('[data-admin-backup-retry]')) {
      const result = await api(`/admin/backups/${el.dataset.adminBackupRetry}/retry`, 'POST', {});
      flash(`备份已重新排队（任务 #${result.job?.id || '—'}）`); await render();
    }
    if (el.matches('[data-admin-backup-delete]')) localAction('删除备份', '将同步清理本地暂存和云端文件。', () => submitBackgroundTask(() => api(`/admin/backups/${el.dataset.adminBackupDelete}`, 'DELETE'), {
      success: result => result.job ? `删除任务已排队（任务 #${result.job.id}）` : '备份已删除', failure: '备份删除失败，请检查任务状态',
    }));
    if (el.matches('[data-job-lifecycle]')) { await api('/admin/jobs/enqueue-lifecycle', 'POST', {}); flash('生命周期任务已入队'); await render(); }
    if (el.matches('[data-job-traffic]')) { await api('/admin/jobs/enqueue-traffic', 'POST', {}); flash('流量采集任务已入队'); await render(); }
    if (el.matches('[data-retry-template], [data-clean-template], [data-cancel-template]')) {
      const id = el.dataset.retryTemplate || el.dataset.cleanTemplate || el.dataset.cancelTemplate;
      const operation = el.dataset.retryTemplate ? 'retry' : el.dataset.cleanTemplate ? 'template-cleanup' : 'cancel';
      const cleanup = operation === 'template-cleanup';
      if (cleanup && !await confirmAction('清理此版本的暂存分卷与归档？重试时需要重新下载。')) return;
      if (operation === 'cancel' && !await confirmAction('取消模板任务？已下载的分卷将保留。')) return;
      el.disabled = true;
      try {
        const result = await api('/admin/jobs/' + id + '/' + operation, 'POST', {});
        flash(cleanup ? `已清理 ${result.deleted} 个暂存文件` : operation === 'retry' ? '任务已重新入队' : result.status === 'cancelled' ? '任务已取消' : '已请求取消');
        if (!dialog?.open) await render();
      } finally { if (el.isConnected) el.disabled = false; }
    }
    if (el.matches('[data-retry-job]')) {
      const retry = async () => {
        await api('/admin/jobs/' + el.dataset.retryJob + '/retry', 'POST', {});
        if (el.dataset.transferReview) dialog.close();
        flash('任务已重新入队');
        await render();
      };
      const reviewMessage = {
        check_clone: '请先在 PVE 确认克隆任务已结束且临时新机已移除。平台会再次核对后解除锁定，不会自动删除新机。',
        resume_cleanup: '继续清理旧机的快照和平台管理的备份，清理完成后销毁旧机并交付新机。',
        check_destroy: '只核对旧机是否已经销毁，不会再次发送销毁请求。',
      }[el.dataset.transferReview];
      if (reviewMessage) localAction('复核实例转移', reviewMessage, retry);
      else await retry();
    }
    if (el.matches('[data-cancel-admin-job]')) localAction('取消排队任务', `确定取消尚未执行的任务 #${el.dataset.cancelAdminJob} 吗？`, () => submitBackgroundTask(() => api('/admin/jobs/' + el.dataset.cancelAdminJob + '/cancel', 'POST', {}), {
      success: '任务已取消', failure: '任务取消失败，请检查任务状态',
    }));
    if (el.matches('[data-export-products-json]')) {
      const products = (await api('/admin/products')).filter(row => !legacyUpstreamProduct(row));
      const jsonStr = JSON.stringify({ products }, null, 2);
      const url = URL.createObjectURL(new Blob([jsonStr], { type: 'application/json;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'products-export.json';
      a.click();
      URL.revokeObjectURL(url);
      flash(`已导出 ${products.length} 个商品 JSON`);
    }
    if (el.matches('[data-reconcile-hardware]')) {
      const orderId = el.dataset.reconcileHardware;
      localAction('核对节点配置', '核对节点配置后结算；待应用的升降级可在节点配置未被改动时继续执行，并按原电源状态恢复。', () => submitBackgroundTask(() => api('/admin/orders/' + orderId + '/reconcile-hardware', 'POST', { confirmed: true }), {
        success: '节点配置已核对，订单已结算', failure: '节点配置核对失败，请检查节点状态',
      }));
    }
    if (el.matches('[data-deployment-failure]')) localAction('登记部署失败', '订单会保留为待处理，不会自动退款或释放库存。可继续交付或按现有退款流程处理；客户和运营会在通知启用时收到邮件。', () => submitBackgroundTask(() => api(`/admin/orders/${el.dataset.deploymentFailure}/deployment-failure`, 'POST', {}), {
      success: '已登记部署失败', failure: '登记部署失败失败，请检查订单状态',
    }));
    if (el.matches('[data-email-refresh]')) await render();
    if (el.matches('[data-login-email-toggle]')) {
      const enabled = el.dataset.loginEmailToggle === 'true';
      modal(enabled ? '开启登录邮箱验证' : '关闭登录邮箱验证', alertBox(enabled ? '密码通过后，所有账户都必须输入发送到绑定邮箱的一次性验证码。' : '关闭后，密码通过即可直接建立登录会话。') + emailPasswordField(), enabled ? '开启验证' : '关闭验证', async values => {
        const settings = await api('/admin/login-email-verification', 'PATCH', { enabled, currentPassword: values.currentPassword });
        if (el.isConnected) {
          const on = settings.enabled;
          el.outerHTML = pillToggle(on, on ? '已开启' : '已关闭', `data-login-email-toggle="${!on}" aria-label="切换登录邮箱验证开关"`);
        }
        dialog.close(); flash(enabled ? '登录邮箱验证已开启' : '登录邮箱验证已关闭');
      });
    }
    if (el.matches('[data-smtp-test]')) {
      const { testRecipients } = await api('/admin/smtp/status');
      if (!el.isConnected) return;
      if (!testRecipients.length) throw new Error('没有可授权的测试收件人');
      modal('发送 SMTP 测试邮件', field('收件人', select('to', testRecipients.map(address => [address,address]), testRecipients[0])) + alertBox('测试邮件会进入真实 SMTP 投递队列。'), '发送测试', async ({to}) => {
        await api('/admin/smtp/test','POST',{to}); dialog.close(); flash('测试邮件已进入队列，可在邮件投递日志查看');
      });
    }
    if (el.matches('[data-retry-email]')) {
      const uncertain = el.dataset.emailState === 'uncertain';
      localAction(uncertain ? '确认重试邮件' : '重试邮件', uncertain ? '上次发送结果未知。请先确认 SMTP 服务商没有接收该邮件，再手动重试，避免重复投递。' : '将此邮件重新加入发送队列。收件人邮箱和通知授权状态会重新检查。', () => submitBackgroundTask(() => api(`/admin/email-logs/${el.dataset.retryEmail}/retry`, 'POST', uncertain ? { confirmUncertain: true } : {}), {
        success: '邮件已重新排队', failure: '邮件重试失败，请检查投递状态',
      }));
    }
    if (el.matches('[data-fulfill],[data-refund]')) { const action = el.dataset.fulfill ? 'fulfill' : 'refund'; localAction(action === 'fulfill' ? '确认交付' : '确认退款', action === 'fulfill' ? '仅登记已人工交付的服务，不在计算节点创建虚拟机。' : '退款会增加用户钱包余额并恢复库存。', () => submitBackgroundTask(() => api(`/admin/orders/${el.dataset[action]}/decision`, 'POST', { action }), {
      success: action === 'fulfill' ? '已登记交付' : '已退款至用户钱包', failure: action === 'fulfill' ? '登记交付失败，请检查订单状态' : '退款失败，请检查订单状态',
    })); }
    if (el.matches('[data-manual-ddos-refund]')) {
      const orders = await api('/admin/orders');
      const order = orders.find(row => row.id === Number(el.dataset.manualDdosRefund));
      if (!order?.canRefundLegacyDdos) { flash('订单状态已变化，请刷新后重试', true); return; }
      const maximum = Number(order.legacyDdosRefundMax || 0);
      const fields = alertBox('仅退回历史防护费用，不会停止或删除实例。请核对成交快照和金额；提交后将记录到原订单及钱包流水。')
        + field('退款金额（元）', input('amountYuan', { type: 'number', min: 0.01, max: (maximum / 100).toFixed(2), step: 0.01, required: true, value: (maximum / 100).toFixed(2) }))
        + field('退款备注', input('note', { required: true, maxlength: 200, value: `历史防护费用人工退款（订单 #${order.id}）` }));
      const refundRequestIds = new Map();
      modal(`历史防护费用 · 订单 #${order.id}`, fields, '确认退款到余额', values => {
        const amount = Math.round(Number(values.amountYuan) * 100);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > maximum) throw new Error('金额超过当前可退款上限，请刷新订单');
        const payloadKey = JSON.stringify([amount, values.note]);
        if (!refundRequestIds.has(payloadKey)) refundRequestIds.set(payloadKey, requestId());
        submitBackgroundTask(() => api(`/admin/orders/${order.id}/manual-ddos-refund`, 'POST', { amount, note: values.note, requestId: refundRequestIds.get(payloadKey) }), {
          success: result => `已退回 ${formatMoney(result.transaction.amount)}，关联订单 #${order.id}`,
          failure: '历史防护费用退款失败，请检查订单状态',
        });
      }, { draft: false });
      return;
    }
    if (el.matches('[data-new-user]')) userAdminModal();
    if (el.matches('[data-resource-limits]')) {
      const [nodeId, vmid] = el.dataset.resourceLimits.split(':');
      await runAction(el, () => adminResourceLimitsModal(nodeId, vmid, el.dataset.resourceLimitsName || vmid, el, el.dataset.resourceLimitsInstance), '读取配置…');
      return;
    }
    if (el.matches('[data-user-vm-edit]')) {
      await runAction(el, async () => {
        const path = el.dataset.userVmEdit;
        const instance = await api(path.replace(/^\/admin\/users\/\d+\/instances\//, '/admin/instances/'));
        const products = instance.canEditClaim ? await api('/admin/products') : [];
        if (el.isConnected) adminInstanceEditModal(instance, path, { userScoped: true, products });
      });
      return;
    }
    if (el.matches('[data-user-vm-unclaim]')) {
      await runAction(el, () => adminUserVmUnclaimModal(el.dataset.userVmUnclaim, el));
      return;
    }
    if (el.matches('[data-user-detail]')) {
      await userDetailModal(Number(el.dataset.userDetail));
      return;
    }
    if (el.matches('[data-adjust-balance]')) {
      const users = await api('/admin/users');
      const target = users.find(u => u.id === Number(el.dataset.adjustBalance));
      if (target) adjustBalanceModal(target);
      return;
    }
    if (el.matches('[data-edit-user]')) {
      const users = await api('/admin/users');
      const target = users.find(u => u.id === Number(el.dataset.editUser));
      if (target) userAdminModal(target);
    }
    if (el.matches('[data-credit]')) modal('人工充值', field('金额（元）', input('amount', { type: 'number', min: 0.01, step: 0.01, required: true })) + field('备注', input('note', { required: true })) + field('请求编号', input('requestId', { value: requestId(), required: true, minlength: 12 })), '入账', v => submitBackgroundTask(() => api(`/admin/users/${el.dataset.credit}/credit`, 'POST', { ...v, amount: Math.round(Number(v.amount) * 100) }), {
      success: '已入账', failure: '人工充值失败，请检查账户状态',
    }));
    if (el.matches('[data-withdrawal-action]')) {
      const { withdrawalId,withdrawalAction:action } = el.dataset;
      localAction(action === 'reject' ? '拒绝提现' : '登记已付款', action === 'reject' ? '拒绝后将释放本地预留金额。' : '确认已经通过平台外部流程完成付款。', () => submitBackgroundTask(() => api(`/admin/withdrawals/${withdrawalId}/decision`, 'POST', { action }), {
        success: result => result.approval ? '已提交复核，待另一人确认' : action === 'reject' ? '提现已拒绝' : '已登记付款', failure: '提现处理失败，请检查提现状态',
      }));
    }
    if (el.matches('[data-ip-change]')) {
      const { ipChange, ipAction } = el.dataset;
      const complete = values => submitBackgroundTask(() => api(`/admin/ip-changes/${ipChange}/decision`, 'POST', { action: ipAction, ...values }), {
        success: '申请已处理', failure: 'IP 更换申请处理失败，请检查申请状态',
      });
      if (ipAction === 'approve') {
        await runAction(el, async () => {
          const { addresses } = await api(`/admin/ip-changes/${ipChange}/addresses`);
          if (!el.isConnected) return;
          const poolLabels = { public: '公网 IPv4', nat: 'NAT 私网 IPv4', ipv6: 'IPv6' };
          const addressField = addresses.length
            ? select('ipEntryId', addresses.map(({ id, ip, poolType }) => [id, `${ip} · ${poolLabels[poolType]}`]), '', '从节点 IP 库选择')
            : input('ip', { required: true, maxlength: 45, placeholder: '节点 IP 库无可用地址，可手动填写' });
          modal('登记 IP 更换', alertBox('请先完成实际网络变更，再登记新地址。') +
            field('新 IPv4 或 IPv6 地址', addressField), '保存', complete, { draft: false });
          const picker = dialog.querySelector('select[name="ipEntryId"]');
          if (picker) picker.required = true;
        }, '加载地址…');
      } else {
        localAction('拒绝 IP 更换', '客户可在更换记录中看到处理结果。', () => complete({}));
      }
    }
    if (el.matches('[data-register-ip]')) {
      await runAction(el, async () => {
        const path = `/admin/instances/${encodeURIComponent(el.dataset.registerIp)}`;
        const instance = await api(path);
        const products = instance.canEditClaim ? await api('/admin/products') : [];
        if (el.isConnected) adminInstanceEditModal(instance, path, { products });
      });
      return;
    }
    if (el.matches('[data-new-operation]')) {
      const users = await api('/admin/users');
      if (!el.isConnected) return;
      modal('发布运维通知', field('标题',input('title',{required:true})) + field('通知范围',select('userId', [['all','全部用户'], ...users.map(row => [row.id,`${row.name} #${row.id}`])], 'all')) + field('内容',area('content','通知正文')), '发布', async values => {
        await api('/admin/operations-notices', 'POST', { ...values, userId:values.userId === 'all' ? null : Number(values.userId) });
        dialog.close(); flash('运维通知已发布'); await render();
      });
    }
    if (el.matches('[data-view-operation]')) {
      const notice = (await api('/admin/operations-notices')).find(row => row.id === Number(el.dataset.viewOperation));
      if (!el.isConnected || !notice) return;
      modal(notice.title, `<div class="thread"><article><small>${notice.userId ? `用户 #${notice.userId}` : '全部用户'} · ${date(notice.createdAt)}</small><p>${e(notice.content)}</p></article></div>`, '关闭', async () => dialog.close());
    }
    if (el.matches('[data-withdraw-operation]')) localAction('撤回运维通知', '撤回后客户不再看到该通知，已确认记录保留在后台。', () => submitBackgroundTask(() => api(`/admin/operations-notices/${el.dataset.withdrawOperation}/withdraw`, 'POST', {}), {
      success: '通知已撤回', failure: '通知撤回失败，请检查通知状态',
    }));
  } catch (error) { flash(error.status === 404 && error.endpoint ? `${error.message} (${error.endpoint})` : error.message, true); }
});
window.addEventListener('popstate', () => render({ navigation: true }));
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !dialog.open && !event.defaultPrevented) {
    const search = document.querySelector('#ops-search');
    if (search) {
      event.preventDefault();
      search.showPopover();
      search.querySelector('input').select();
    }
    return;
  }
  if (event.key !== 'Escape' || dialog.open || event.defaultPrevented) return;
  const openMenu = document.querySelector('.z-more-menu[open]');
  if (openMenu) {
    openMenu.open = false;
    openMenu.querySelector('summary')?.focus();
    return;
  }
  if (document.querySelector('#sidebar.open')) setDrawer(false);
});
applyTheme(initialTheme()); dialogEvents();
function readInjectedBranding() {
  try {
    const raw = document.querySelector('meta[name="idc-branding"]')?.getAttribute('content');
    return raw ? { ...defaultBranding, ...JSON.parse(raw) } : { ...defaultBranding };
  } catch { return { ...defaultBranding }; }
}
(async () => {
  const branding = readInjectedBranding();
  // 启动时恢复会话：服务端没有返回品牌时用页面注入的值；失败则按未登录处理。
  try { const loaded = await api('/session'); setSession({ ...loaded, branding: loaded.branding || branding }); } catch { clearSession(); session.branding = branding; }
  // 浏览器里保存的语言优先；账户记录的语言只在浏览器没有记录时采用，并在登录后同步回账户。
  if (session.user && !session.user.mustChangePassword) {
    const saved = (() => { try { return localStorage.getItem('idc-language'); } catch { return null; } })();
    if (saved === 'en' || saved === 'zh') {
      if (session.user.language && session.user.language !== saved) api('/account', 'PATCH', { language: saved }).catch(() => {});
    } else if (session.user.language === 'en' || session.user.language === 'zh') {
      await setLanguage(session.user.language);
    }
  }
  session.branding = session.branding || branding;
  session.authOptions = session.authOptions || readInjectedAuthOptions();
  // 页面模块通过 context.js 的 rerender/goTo 间接调用，注册后它们才生效。
  registerRouter({ render, navigate });
  await render();
})();



























