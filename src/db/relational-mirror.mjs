const now = () => new Date().toISOString();
const milli = (value) => Math.round(Number(value || 0) * 100);
const asBool = (value, fallback = false) => value === undefined ? fallback : Boolean(value);
const json = (value, fallback = null) => value === undefined || value === null ? fallback : JSON.stringify(value);
const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value);
const moneyKeys = new Set(['amount', 'balance', 'monthlyPrice', 'unitPrice', 'setupFee', 'total', 'minAmount', 'maxAmount', 'dataDisk', 'ipv4', 'ddos']);

function scaleMoneyDeep(value, key = '') {
  if (Array.isArray(value)) return value.map((item) => scaleMoneyDeep(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, scaleMoneyDeep(childValue, childKey)]));
  }
  if (typeof value === 'number' && moneyKeys.has(key)) return milli(value);
  return value;
}

function insertSql(table, columns, driver) {
  const prefix = driver === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE';
  return `${prefix} INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
}

async function insertRow(tx, table, row, driver) {
  const columns = Object.keys(row).filter((column) => row[column] !== undefined);
  if (!columns.length) return;
  await tx.run(insertSql(table, columns, driver), columns.map((column) => row[column]));
}

async function upsertUser(tx, row, driver) {
  const columns = Object.keys(row);
  const updates = columns.filter((column) => column !== 'id').map((column) => `${column} = excluded.${column}`).join(', ');
  const sql = driver === 'mysql'
    ? `INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON DUPLICATE KEY UPDATE ${columns.filter((column) => column !== 'id').map((column) => `${column} = VALUES(${column})`).join(', ')}`
    : `INSERT INTO users (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT(id) DO UPDATE SET ${updates}`;
  await tx.run(sql, columns.map((column) => row[column]));
}

function userRole(role) {
  return role === 'super_admin' || role === 'admin' ? role : 'customer';
}

function announcementContent(row) {
  return row.content ?? row.body ?? '';
}

export async function syncRelationalState(db, state) {
  const { driver } = db;
  const users = Array.isArray(state.users) ? state.users : [];
  const products = Array.isArray(state.products) ? state.products : [];
  const orders = Array.isArray(state.orders) ? state.orders : [];
  const instances = Array.isArray(state.instances) ? state.instances : [];
  const transactions = Array.isArray(state.transactions) ? state.transactions : [];
  const rechargeOrders = Array.isArray(state.rechargeOrders) ? state.rechargeOrders : [];
  const tickets = Array.isArray(state.tickets) ? state.tickets : [];
  const groups = Array.isArray(state.groups) ? state.groups : [];
  const keys = Array.isArray(state.keys) ? state.keys : [];

  await db.transaction(async (tx) => {
    const tables = ['instance_backups', 'instance_snapshots', 'providers', 'nat_rules', 'ip_addresses', 'coupon_usages', 'async_jobs', 'email_outbox', 'ticket_messages', 'tickets', 'security_rules', 'security_groups', 'transfers', 'ip_changes', 'instances', 'orders', 'coupons', 'products', 'node_network_bindings', 'compute_nodes', 'payment_orders', 'wallet_ledgers', 'audit_logs', 'withdrawals', 'idempotency', 'announcements', 'operations_notices', 'notice_receipts', 'ssh_keys'];
    for (const table of tables) await tx.run('DELETE FROM ' + table);

    for (const user of users) {
      await upsertUser(tx, {
        id: user.id, username: user.username || null, email: user.email || null, name: text(user.name, user.username || `用户 ${user.id}`),
        password_hash: text(user.passwordHash), role: userRole(user.role), balance_milli: milli(user.balance),
        realname_status: text(user.realnameStatus, 'none'), realname_override: user.realnameOverride || null, realname_data_enc: user.realnameDataEnc || null,
        must_change_password: asBool(user.mustChangePassword) ? 1 : 0, email_verified_at: user.emailVerifiedAt || null,
        email_notifications: asBool(user.emailNotifications, true) ? 1 : 0, transfer_code: user.transferCode || null,
        organization: text(user.organization), country: text(user.country), address: text(user.address), telegram: text(user.telegram),
        enabled: user.enabled === false ? 0 : 1, created_at: user.createdAt || now(), updated_at: user.updatedAt || now(),
      }, driver);
    }

    for (const provider of (state.providers || [])) {
      await insertRow(tx, 'providers', {
        id: provider.id, name: text(provider.name, '上游供应商'), provider_type: text(provider.type, 'zjmf_finance'),
        enabled: provider.enabled === false ? 0 : 1, config_json: json(provider.config || null), auth_enc: provider.authEnc || null,
        created_at: provider.createdAt || now(), updated_at: provider.updatedAt || now(),
      }, driver);
    }

    for (const node of (state.computeNodes || [])) {
      await insertRow(tx, 'compute_nodes', {
        id: node.id, pool_id: text(node.poolId), name: text(node.name, node.id), driver_type: text(node.driverType, 'pve'),
        enabled: node.enabled === false ? 0 : 1, pve_endpoint: text(node.pve?.endpoint), pve_node_name: text(node.pve?.nodeName, 'pve'),
        pve_auth_enc: node.pveAuthEnc || null, pve_tls_verify: node.pve?.tlsVerify === false ? 0 : 1,
        pve_storage: text(node.pve?.storage, 'local-lvm'), pve_default_bridge: text(node.pve?.bridge, 'vmbr0'),
        pve_rescue_iso: text(node.pve?.rescueIso), pve_cloud_init: node.pve?.cloudInit === false ? 0 : 1,
        ssh_config_json: json(node.ssh || null), ssh_auth_enc: node.sshAuthEnc || null,
        backup_config_json: json(node.backup || null), backup_auth_enc: node.backupAuthEnc || null,
        ikuai_mode: text(node.ikuai?.mode, 'mock'), ikuai_endpoint: text(node.ikuai?.endpoint), ikuai_auth_enc: node.ikuaiAuthEnc || null,
        ikuai_wan_interface: text(node.ikuai?.wanInterface, 'wan1'), ikuai_src_addr: text(node.ikuai?.srcAddr),
        ikuai_tls_verify: node.ikuai?.tlsInsecure ? 0 : 1, public_host: text(node.ikuai?.publicHost), port_ranges: text(node.ikuai?.portRanges),
        cpu_base: Number(node.capacity?.cpuBase || 0), cpu_overcommit: Number(node.capacity?.cpuOvercommit || 1),
        mem_mb_base: Number(node.capacity?.memMbBase || 0), mem_overcommit: Number(node.capacity?.memOvercommit || 1),
        disk_gb_base: Number(node.capacity?.diskGbBase || 0), created_at: node.createdAt || now(), updated_at: node.updatedAt || now(),
      }, driver);
    }
    for (const binding of (state.nodeNetworkBindings || [])) {
      await insertRow(tx, 'node_network_bindings', {
        node_id: binding.nodeId, dedicated_bridge: text(binding.dedicatedBridge), dedicated_type: text(binding.dedicatedType, 'linux-bridge'),
        dedicated_vlan_tag: binding.dedicatedVlanTag ?? null, nat_bridge: text(binding.natBridge), nat_type: text(binding.natType, 'linux-bridge'),
        nat_vlan_tag: binding.natVlanTag ?? null, updated_at: binding.updatedAt || now(),
      }, driver);
    }
    const productIds = new Set(products.map((product) => product.id));
    for (const product of products) {
      await insertRow(tx, 'products', {
        id: product.id, name: text(product.name, `商品 ${product.id}`), kind: product.kind === 'dedicated' ? 'dedicated' : 'cloud',
        region: text(product.region, '默认'), family: text(product.family, '通用'), billing_mode: product.billingMode === 'dynamic' ? 'dynamic' : 'fixed',
        monthly_price_milli: milli(product.monthlyPrice), setup_fee_milli: milli(product.setupFee), stock: Number(product.stock || 0),
        cpu: Number(product.cpu || 1), memory_mb: Number(product.memory || 1) * 1024, disk_gb: Number(product.disk || 1),
        bandwidth_mbps: Number(product.bandwidth || 1), traffic_gb: Number(product.traffic || 0), images_json: json(product.images, '[]'),
        resources_json: json(scaleMoneyDeep(product.resources || null)), addon_prices_json: json(scaleMoneyDeep(product.addonPrices || null)),
        node_id: product.nodeId || null, provider_id: product.providerId || null, provider_product_code: product.providerProductCode || null, pool_id: text(product.poolId), driver_type: text(product.driverType, 'pve'), template_vmid: product.templateVmid || null,
        active: asBool(product.active) ? 1 : 0, revision: Number(product.revision || 0), description: text(product.description),
        created_at: product.createdAt || now(), updated_at: product.updatedAt || now(),
      }, driver);
    }

    const ensureProduct = async (id) => {
      if (productIds.has(id)) return;
      await insertRow(tx, 'products', {
        id, name: `历史商品 ${id}`, kind: 'cloud', region: '历史', family: '历史', billing_mode: 'fixed', monthly_price_milli: 0,
        setup_fee_milli: 0, stock: 0, cpu: 1, memory_mb: 1024, disk_gb: 1, bandwidth_mbps: 1, traffic_gb: 0,
        images_json: '[]', active: 0, revision: 0, description: '旧数据兼容占位', created_at: now(), updated_at: now(),
      }, driver);
      productIds.add(id);
    };

    const orderIds = new Set(orders.map((order) => order.id));
    for (const order of orders) {
      const productId = order.productId ?? order.product?.id ?? order.id;
      await ensureProduct(productId);
      await insertRow(tx, 'orders', {
        id: order.id, order_no: order.orderNo || `LEGACY-${order.id}`, user_id: order.userId, product_id: productId,
        type: text(order.type, '新订单'), status: text(order.status, 'pending'), total_milli: milli(order.total),
        product_snapshot_json: json(scaleMoneyDeep(order.product || {}), '{}'), config_json: json(order.config || null),
        options_json: json(order.options || null), coupon_id: null, node_id: order.nodeId || order.product?.nodeId || null, external_request_id: order.requestId || null,
        locked_until: null, expires_at: order.expiresAt || null, created_at: order.createdAt || now(), updated_at: order.updatedAt || order.createdAt || now(),
      }, driver);
    }

    for (const instance of instances) {
      const rawProductId = instance.productId ?? instance.product?.id ?? null;
      const productId = Number(rawProductId) > 0 ? Number(rawProductId) : null;
      if (productId !== null) await ensureProduct(productId);
      const orderId = instance.orderId && orderIds.has(instance.orderId) ? instance.orderId : null;
      await insertRow(tx, 'instances', {
        id: instance.id, user_id: instance.userId, order_id: orderId, product_id: productId, node_id: instance.node || instance.pve?.nodeId || null,
        driver_type: instance.pve ? 'pve' : text(instance.driverType, 'mock'), external_id: instance.pve?.vmid ? String(instance.pve.vmid) : null,
        name: text(instance.name, `实例 ${instance.id}`), kind: instance.kind === 'dedicated' ? 'dedicated' : 'cloud',
        region: text(instance.region), image: text(instance.image), monthly_price_milli: milli(instance.monthlyPrice),
        status: text(instance.status, 'active'), ipv4: text(instance.ip), ipv6: text(instance.ipv6), bridge: text(instance.bridge),
        network_profile_json: json(instance.networkProfile || null), spec_json: json(instance.product || null), options_json: json(instance.options || null),
        expires_at: instance.expiresAt || null, grace_until: instance.graceUntil || null, auto_renew: asBool(instance.autoRenew) ? 1 : 0,
        traffic_used_bytes: Number(instance.trafficUsedBytes || 0), traffic_limit_bytes: Number(instance.trafficLimitBytes || 0),
        last_raw_in: Number(instance.lastRawIn || 0), last_raw_out: Number(instance.lastRawOut || 0),
        created_at: instance.createdAt || now(), updated_at: instance.updatedAt || instance.createdAt || now(),
      }, driver);
    }

    for (const address of (state.ipAddresses || [])) {
      await insertRow(tx, 'ip_addresses', {
        id: address.id, node_id: address.nodeId, pool_type: text(address.poolType, 'nat'), ip_cidr: text(address.ip),
        gateway: text(address.gateway), prefix: Number(address.prefix || 24), bridge_override: text(address.bridgeOverride),
        status: text(address.status, 'available'), instance_id: address.instanceId || null, order_id: address.orderId || null,
        cooldown_until: address.cooldownUntil || null, ikuai_occupied: address.ikuaiOccupied ? 1 : 0,
        last_assignment_json: json(address.lastAssignment || null), created_at: address.createdAt || now(), updated_at: address.updatedAt || now(),
      }, driver);
    }
    for (const rule of (state.natRules || [])) {
      await insertRow(tx, 'nat_rules', {
        id: rule.id, node_id: rule.nodeId, instance_id: rule.instanceId || null, user_id: rule.userId || null,
        wan_interface: text(rule.wanInterface, 'wan1'), public_ip: text(rule.publicIp), public_port: Number(rule.publicPort),
        private_ip: text(rule.privateIp), private_port: Number(rule.privatePort), protocol: text(rule.protocol, 'tcp'),
        ikuai_rule_id: rule.ikuaiRuleId || null, automatic_ssh: rule.automaticSsh ? 1 : 0, status: text(rule.status, 'pending'),
        created_at: rule.createdAt || now(), updated_at: rule.updatedAt || now(),
      }, driver);
    }
    for (const coupon of (state.coupons || [])) {
      await insertRow(tx, 'coupons', {
        id: coupon.id, code: text(coupon.code), discount_type: text(coupon.discountType, 'percent'),
        discount_value: Number(coupon.discountValue || 0), min_amount_milli: milli(coupon.minAmount),
        valid_from: coupon.validFrom || null, valid_until: coupon.validUntil || null, max_uses: coupon.maxUses ?? null,
        used_count: Number(coupon.usedCount || 0), enabled: coupon.enabled === false ? 0 : 1,
        created_at: coupon.createdAt || now(), updated_at: coupon.updatedAt || now(),
      }, driver);
    }
    for (const usage of (state.couponUsages || [])) {
      await insertRow(tx, 'coupon_usages', {
        id: usage.id, coupon_id: usage.couponId, user_id: usage.userId, order_id: usage.orderId || null,
        amount_milli: milli(usage.amount), created_at: usage.createdAt || now(),
      }, driver);
    }
    for (const job of (state.asyncJobs || [])) {
      await insertRow(tx, 'async_jobs', {
        id: job.id, job_type: text(job.type), target_type: text(job.targetType), target_id: text(job.targetId),
        payload_json: json(job.payload || {}), status: text(job.status, 'pending'), attempts: Number(job.attempts || 0),
        max_attempts: Number(job.maxAttempts || 3), next_run_at: job.nextRunAt || now(), locked_by: job.lockedBy || null,
        locked_at: job.lockedAt || null, error_code: job.errorCode || null, error_message: job.error || null,
        created_at: job.createdAt || now(), updated_at: job.updatedAt || now(),
      }, driver);
    }

    for (const transaction of [...transactions].sort((a, b) => a.id - b.id)) {
      const amount = milli(transaction.amount);
      const after = transaction.balance === undefined ? null : milli(transaction.balance);
      await insertRow(tx, 'wallet_ledgers', {
        id: transaction.id, user_id: transaction.userId, type: text(transaction.type, 'adjustment'), amount_milli: amount,
        before_milli: after === null ? 0 : after - amount, after_milli: after ?? amount, ref_type: transaction.orderId ? 'order' : '',
        ref_id: transaction.orderId ? String(transaction.orderId) : '', actor_id: transaction.actorId || null, remark: text(transaction.note),
        created_at: transaction.createdAt || now(),
      }, driver);
    }

    for (const order of rechargeOrders) {
      await insertRow(tx, 'payment_orders', {
        id: order.id, order_no: order.orderNo || `RECHARGE-${order.id}`, out_trade_no: order.outTradeNo || null, user_id: order.userId,
        channel: text(order.channel, 'alipay'), gateway_account: text(order.gatewayAccount), amount_milli: milli(order.amount),
        currency: text(order.currency, 'CNY'), status: text(order.status, 'awaiting_payment'), trade_no: order.tradeNo || null,
        request_id: order.requestId || null, merchant_snapshot_json: json(order.merchantSnapshot || null), expire_at: order.expireAt || null,
        paid_at: order.paidAt || null, created_at: order.createdAt || now(), updated_at: order.updatedAt || order.createdAt || now(),
      }, driver);
    }

    for (const ticket of tickets) {
      await insertRow(tx, 'tickets', {
        id: ticket.id, user_id: ticket.userId, instance_id: ticket.instanceId || null, order_id: ticket.orderId || null,
        title: text(ticket.title), category: text(ticket.category, '技术支持'), priority: text(ticket.priority, 'normal'),
        status: text(ticket.status, 'open'), assigned_to: ticket.assignedTo || null, sla_due_at: ticket.slaDueAt || null,
        created_at: ticket.createdAt || now(), updated_at: ticket.updatedAt || ticket.createdAt || now(),
      }, driver);
      for (const [index, message] of (ticket.messages || []).entries()) {
        await insertRow(tx, 'ticket_messages', {
          ticket_id: ticket.id, author_id: message.authorId || null, author_role: text(message.author, message.author === 'admin' ? 'admin' : 'customer'),
          content: text(message.content), internal: asBool(message.internal) ? 1 : 0, created_at: message.createdAt || ticket.createdAt || now(),
        }, driver);
      }
    }

    for (const group of groups) {
      await insertRow(tx, 'security_groups', {
        id: group.id, user_id: group.userId, name: text(group.name), description: text(group.description),
        created_at: group.createdAt || now(), updated_at: group.updatedAt || group.createdAt || now(),
      }, driver);
      for (const [position, rule] of (group.rules || []).entries()) {
        await insertRow(tx, 'security_rules', {
          group_id: group.id, direction: text(rule.direction, 'in'), protocol: text(rule.protocol, 'tcp'), port: text(rule.port),
          source: text(rule.source, '0.0.0.0/0'), action: text(rule.action, 'allow'), position, created_at: group.createdAt || now(),
        }, driver);
      }
    }

    for (const key of keys) {
      await insertRow(tx, 'ssh_keys', {
        id: key.id, user_id: key.userId, name: text(key.name), public_key: text(key.publicKey), fingerprint: text(key.fingerprint),
        created_at: key.createdAt || now(),
      }, driver);
    }

    for (const notice of (state.notices || [])) {
      await insertRow(tx, 'announcements', {
        id: notice.id, title: text(notice.title), content: text(announcementContent(notice)), category: text(notice.category, 'service'),
        pinned: asBool(notice.pinned) ? 1 : 0, created_at: notice.createdAt || now(), updated_at: notice.updatedAt || notice.createdAt || now(),
      }, driver);
    }

    for (const log of (state.logs || [])) {
      await insertRow(tx, 'audit_logs', {
        id: log.id, actor_id: log.actorId || null, actor_name: text(log.actorName), source: text(log.source), action: text(log.action, 'legacy.log'),
        description: text(log.description), target_type: text(log.targetType), target_id: text(log.targetId), instance_id: log.instanceId || null,
        order_id: log.orderId || null, ticket_id: log.ticketId || null, transaction_id: log.transactionId || null, ip: text(log.ip),
        meta_json: json(log.meta || null), customer_copy: asBool(log.customerCopy) ? 1 : 0, created_at: log.createdAt || now(),
      }, driver);
    }

    for (const snapshot of (state.instanceSnapshots || [])) {
      await insertRow(tx, 'instance_snapshots', {
        id: snapshot.id, instance_id: snapshot.instanceId, user_id: snapshot.userId, node_id: snapshot.nodeId || null,
        vmid: text(snapshot.vmid), snap_name: text(snapshot.snapName || snapshot.snap_name), description: text(snapshot.description),
        vmstate: snapshot.vmstate ? 1 : 0, status: text(snapshot.status, 'creating'), error_message: text(snapshot.errorMessage),
        created_at: snapshot.createdAt || now(), updated_at: snapshot.updatedAt || snapshot.createdAt || now(),
      }, driver);
    }

    for (const backup of (state.instanceBackups || [])) {
      await insertRow(tx, 'instance_backups', {
        id: backup.id, instance_id: backup.instanceId, user_id: backup.userId, node_id: backup.nodeId || null, vmid: text(backup.vmid),
        name: text(backup.name), storage_mode: text(backup.storageMode, 'local'), cloud_protocol: text(backup.cloudProtocol, 'none'),
        local_storage: text(backup.localStorage), local_volid: text(backup.localVolid), local_path: text(backup.localPath),
        cloud_location: text(backup.cloudLocation), size_bytes: Number(backup.sizeBytes || 0), progress_bytes: Number(backup.progressBytes || 0),
        sha256: text(backup.sha256), transfer_state_json: json(backup.transferState || null), status: text(backup.status, 'queued'),
        local_deleted_at: backup.localDeletedAt || null, error_message: text(backup.errorMessage),
        created_at: backup.createdAt || now(), updated_at: backup.updatedAt || backup.createdAt || now(),
      }, driver);
    }

    for (const row of (state.transfers || [])) {
      await insertRow(tx, 'transfers', {
        id: row.id, user_id: row.userId, recipient_id: row.recipientId, instance_id: row.instanceId, name: text(row.name),
        status: text(row.status, 'pending'), created_at: row.createdAt || now(),
      }, driver);
    }

    for (const row of (state.ipChanges || [])) {
      await insertRow(tx, 'ip_changes', {
        id: row.id, user_id: row.userId, request_id: text(row.requestId), instance_id: row.instanceId, instance_name: text(row.instanceName),
        order_id: row.orderId || null, request_number: row.requestNumber || null, status: text(row.status, 'pending'), ip: row.ip || null,
        processed_at: row.processedAt || null, processed_by: row.processedBy || null, created_at: row.createdAt || now(),
      }, driver);
    }

    for (const row of (state.withdrawals || [])) {
      await insertRow(tx, 'withdrawals', {
        id: row.id, user_id: row.userId, amount_milli: milli(row.amount), destination: text(row.destination), request_id: text(row.requestId),
        status: text(row.status, 'pending'), created_at: row.createdAt || now(), updated_at: row.updatedAt || row.createdAt || now(),
      }, driver);
    }

    for (const row of (state.emailOutbox || [])) {
      await insertRow(tx, 'email_outbox', {
        id: row.id, event_key: text(row.eventKey), type: text(row.type), recipient: text(row.to), user_id: row.userId || null,
        order_id: row.orderId || null, ticket_id: row.ticketId || null, transaction_id: row.transactionId || null,
        status: text(row.status, 'queued'), attempts: Number(row.attempts || 0), error_code: row.errorCode || null,
        created_at: row.createdAt || now(), updated_at: row.updatedAt || row.createdAt || now(), sent_at: row.sentAt || null,
      }, driver);
    }

    for (const row of (state.operationsNotices || [])) {
      await insertRow(tx, 'operations_notices', {
        id: row.id, title: text(row.title), content: text(row.content), user_id: row.userId || null, actor_id: row.actorId || null,
        withdrawn_at: row.withdrawnAt || null, created_at: row.createdAt || now(),
      }, driver);
    }

    for (const row of (state.noticeReceipts || [])) {
      await insertRow(tx, 'notice_receipts', {
        id: row.id, user_id: row.userId, notice_id: row.noticeId, created_at: row.createdAt || now(),
      }, driver);
    }

    for (const row of (state.idempotency || [])) {
      await insertRow(tx, 'idempotency', {
        ...(row.id ? { id: row.id } : {}), user_id: row.userId, idempotency_key: text(row.key), payload: text(row.payload), order_id: row.orderId || null,
        transaction_id: row.transactionId || null, created_at: row.createdAt || now(),
      }, driver);
    }

  });
}
