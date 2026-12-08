CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(64) UNIQUE,
  email VARCHAR(254) UNIQUE,
  name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'customer',
  balance_milli BIGINT NOT NULL DEFAULT 0,
  totp_secret_enc TEXT,
  realname_status VARCHAR(20) NOT NULL DEFAULT 'none',
  realname_override VARCHAR(20),
  realname_data_enc TEXT,
  must_change_password TINYINT NOT NULL DEFAULT 0,
  email_verified_at VARCHAR(40),
  email_notifications TINYINT NOT NULL DEFAULT 1,
  transfer_code VARCHAR(64) UNIQUE,
  organization VARCHAR(120) NOT NULL DEFAULT '',
  country VARCHAR(60) NOT NULL DEFAULT '',
  address VARCHAR(250) NOT NULL DEFAULT '',
  telegram VARCHAR(64) NOT NULL DEFAULT '',
  enabled TINYINT NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_users_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id BIGINT NOT NULL,
  csrf_token CHAR(64) NOT NULL,
  expires_at VARCHAR(40) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expiry (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wallet_ledgers (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  type VARCHAR(40) NOT NULL,
  amount_milli BIGINT NOT NULL,
  before_milli BIGINT NOT NULL,
  after_milli BIGINT NOT NULL,
  ref_type VARCHAR(40) NOT NULL DEFAULT '',
  ref_id VARCHAR(80) NOT NULL DEFAULT '',
  actor_id BIGINT,
  remark VARCHAR(500) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_wallet_ledgers_user (user_id, created_at),
  INDEX idx_wallet_ledgers_ref (ref_type, ref_id),
  CONSTRAINT fk_wallet_ledgers_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_wallet_ledgers_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_orders (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_no VARCHAR(80) NOT NULL UNIQUE,
  out_trade_no VARCHAR(80) UNIQUE,
  user_id BIGINT NOT NULL,
  channel VARCHAR(20) NOT NULL,
  gateway_account VARCHAR(120) NOT NULL DEFAULT '',
  amount_milli BIGINT NOT NULL,
  currency VARCHAR(8) NOT NULL DEFAULT 'CNY',
  status VARCHAR(30) NOT NULL DEFAULT 'awaiting_payment',
  trade_no VARCHAR(120),
  request_id VARCHAR(100),
  merchant_snapshot_json JSON,
  expire_at VARCHAR(40),
  paid_at VARCHAR(40),
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_payment_user_request (user_id, request_id),
  INDEX idx_payment_orders_status (status, expire_at),
  CONSTRAINT fk_payment_orders_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS compute_nodes (
  id VARCHAR(64) PRIMARY KEY,
  pool_id VARCHAR(64) NOT NULL DEFAULT '',
  name VARCHAR(120) NOT NULL,
  driver_type VARCHAR(20) NOT NULL DEFAULT 'pve',
  enabled TINYINT NOT NULL DEFAULT 1,
  pve_endpoint VARCHAR(255) NOT NULL DEFAULT '',
  pve_node_name VARCHAR(64) NOT NULL DEFAULT '',
  pve_auth_enc TEXT,
  pve_tls_verify TINYINT NOT NULL DEFAULT 1,
  pve_storage VARCHAR(64) NOT NULL DEFAULT 'local-lvm',
  pve_default_bridge VARCHAR(64) NOT NULL DEFAULT 'vmbr0',
  pve_rescue_iso VARCHAR(255) NOT NULL DEFAULT '',
  pve_cloud_init TINYINT NOT NULL DEFAULT 1,
  ikuai_mode VARCHAR(20) NOT NULL DEFAULT 'mock',
  ikuai_endpoint VARCHAR(255) NOT NULL DEFAULT '',
  ikuai_auth_enc TEXT,
  ikuai_wan_interface VARCHAR(64) NOT NULL DEFAULT 'wan1',
  ikuai_src_addr VARCHAR(255) NOT NULL DEFAULT '',
  ikuai_tls_verify TINYINT NOT NULL DEFAULT 1,
  public_host VARCHAR(255) NOT NULL DEFAULT '',
  port_ranges VARCHAR(500) NOT NULL DEFAULT '',
  cpu_base INT NOT NULL DEFAULT 0,
  cpu_overcommit DECIMAL(6,2) NOT NULL DEFAULT 1,
  mem_mb_base BIGINT NOT NULL DEFAULT 0,
  mem_overcommit DECIMAL(6,2) NOT NULL DEFAULT 1,
  disk_gb_base BIGINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_compute_nodes_pool (pool_id, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS node_network_bindings (
  node_id VARCHAR(64) PRIMARY KEY,
  dedicated_bridge VARCHAR(64) NOT NULL DEFAULT '',
  dedicated_type VARCHAR(32) NOT NULL DEFAULT 'linux-bridge',
  dedicated_vlan_tag INT,
  nat_bridge VARCHAR(64) NOT NULL DEFAULT '',
  nat_type VARCHAR(32) NOT NULL DEFAULT 'linux-bridge',
  nat_vlan_tag INT,
  updated_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_network_binding_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  region VARCHAR(80) NOT NULL,
  family VARCHAR(80) NOT NULL,
  billing_mode VARCHAR(20) NOT NULL DEFAULT 'fixed',
  monthly_price_milli BIGINT NOT NULL,
  setup_fee_milli BIGINT NOT NULL DEFAULT 0,
  stock INT NOT NULL DEFAULT 0,
  cpu INT NOT NULL,
  memory_mb INT NOT NULL,
  disk_gb INT NOT NULL,
  bandwidth_mbps INT NOT NULL,
  traffic_gb INT NOT NULL,
  images_json JSON NOT NULL,
  resources_json JSON,
  addon_prices_json JSON,
  node_id VARCHAR(64),
  pool_id VARCHAR(64) NOT NULL DEFAULT '',
  driver_type VARCHAR(20) NOT NULL DEFAULT 'pve',
  template_vmid INT,
  active TINYINT NOT NULL DEFAULT 0,
  revision INT NOT NULL DEFAULT 0,
  description VARCHAR(1000) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_products_catalog (active, kind, node_id),
  CONSTRAINT fk_products_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupons (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  code VARCHAR(32) NOT NULL UNIQUE,
  discount_type VARCHAR(20) NOT NULL,
  discount_value BIGINT NOT NULL,
  min_amount_milli BIGINT NOT NULL DEFAULT 0,
  valid_from VARCHAR(40),
  valid_until VARCHAR(40),
  max_uses INT,
  used_count INT NOT NULL DEFAULT 0,
  enabled TINYINT NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS coupon_usages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  coupon_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  order_id BIGINT,
  amount_milli BIGINT NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_coupon_order (coupon_id, order_id),
  CONSTRAINT fk_coupon_usages_coupon FOREIGN KEY (coupon_id) REFERENCES coupons(id),
  CONSTRAINT fk_coupon_usages_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS orders (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_no VARCHAR(80) UNIQUE,
  user_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  type VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  total_milli BIGINT NOT NULL,
  product_snapshot_json JSON NOT NULL,
  config_json JSON,
  options_json JSON,
  coupon_id BIGINT,
  node_id VARCHAR(64),
  external_request_id VARCHAR(100),
  locked_until VARCHAR(40),
  expires_at VARCHAR(40),
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_orders_user_request (user_id, external_request_id),
  INDEX idx_orders_user (user_id, created_at),
  INDEX idx_orders_status (status, locked_until),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_orders_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_orders_coupon FOREIGN KEY (coupon_id) REFERENCES coupons(id),
  CONSTRAINT fk_orders_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS instances (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  order_id BIGINT,
  product_id BIGINT NOT NULL,
  node_id VARCHAR(64),
  driver_type VARCHAR(20) NOT NULL DEFAULT 'pve',
  external_id VARCHAR(80),
  name VARCHAR(120) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  region VARCHAR(80) NOT NULL DEFAULT '',
  image VARCHAR(120) NOT NULL DEFAULT '',
  monthly_price_milli BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(30) NOT NULL,
  ipv4 VARCHAR(45) NOT NULL DEFAULT '',
  ipv6 VARCHAR(120) NOT NULL DEFAULT '',
  bridge VARCHAR(64) NOT NULL DEFAULT '',
  network_profile_json JSON,
  spec_json JSON,
  options_json JSON,
  expires_at VARCHAR(40),
  grace_until VARCHAR(40),
  auto_renew TINYINT NOT NULL DEFAULT 0,
  traffic_used_bytes BIGINT NOT NULL DEFAULT 0,
  traffic_limit_bytes BIGINT NOT NULL DEFAULT 0,
  last_raw_in BIGINT NOT NULL DEFAULT 0,
  last_raw_out BIGINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_instances_node_external (node_id, external_id),
  INDEX idx_instances_user (user_id, created_at),
  INDEX idx_instances_status (status, expires_at),
  CONSTRAINT fk_instances_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_instances_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_instances_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_instances_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ip_addresses (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  node_id VARCHAR(64) NOT NULL,
  pool_type VARCHAR(20) NOT NULL,
  ip_cidr VARCHAR(80) NOT NULL,
  gateway VARCHAR(45) NOT NULL DEFAULT '',
  prefix INT NOT NULL DEFAULT 24,
  bridge_override VARCHAR(64) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'available',
  instance_id BIGINT,
  order_id BIGINT,
  cooldown_until VARCHAR(40),
  ikuai_occupied TINYINT NOT NULL DEFAULT 0,
  last_assignment_json JSON,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_ip_node_pool_address (node_id, pool_type, ip_cidr),
  INDEX idx_ip_addresses_pool (node_id, pool_type, status),
  CONSTRAINT fk_ip_addresses_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id),
  CONSTRAINT fk_ip_addresses_instance FOREIGN KEY (instance_id) REFERENCES instances(id),
  CONSTRAINT fk_ip_addresses_order FOREIGN KEY (order_id) REFERENCES orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS nat_rules (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  node_id VARCHAR(64) NOT NULL,
  instance_id BIGINT,
  user_id BIGINT,
  wan_interface VARCHAR(64) NOT NULL,
  public_ip VARCHAR(45) NOT NULL,
  public_port INT NOT NULL,
  private_ip VARCHAR(45) NOT NULL,
  private_port INT NOT NULL,
  protocol VARCHAR(8) NOT NULL,
  ikuai_rule_id VARCHAR(120),
  automatic_ssh TINYINT NOT NULL DEFAULT 0,
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_nat_rule (node_id, wan_interface, public_ip, public_port, protocol),
  INDEX idx_nat_rules_instance (instance_id),
  CONSTRAINT fk_nat_rules_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id),
  CONSTRAINT fk_nat_rules_instance FOREIGN KEY (instance_id) REFERENCES instances(id),
  CONSTRAINT fk_nat_rules_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS security_groups (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(300) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_security_groups_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS security_rules (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  group_id BIGINT NOT NULL,
  direction VARCHAR(8) NOT NULL,
  protocol VARCHAR(12) NOT NULL,
  port VARCHAR(30) NOT NULL DEFAULT '',
  source VARCHAR(120) NOT NULL,
  action VARCHAR(12) NOT NULL,
  position INT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_security_rules_group FOREIGN KEY (group_id) REFERENCES security_groups(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS async_jobs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  job_type VARCHAR(64) NOT NULL,
  target_type VARCHAR(40) NOT NULL DEFAULT '',
  target_id VARCHAR(80) NOT NULL DEFAULT '',
  payload_json JSON NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  next_run_at VARCHAR(40) NOT NULL,
  locked_by VARCHAR(128),
  locked_at VARCHAR(40),
  error_code VARCHAR(80),
  error_message TEXT,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_async_jobs_ready (status, next_run_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tickets (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  instance_id BIGINT,
  order_id BIGINT,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(40) NOT NULL,
  priority VARCHAR(20) NOT NULL DEFAULT 'normal',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  assigned_to BIGINT,
  sla_due_at VARCHAR(40),
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_tickets_status (status, priority, created_at),
  CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_tickets_instance FOREIGN KEY (instance_id) REFERENCES instances(id),
  CONSTRAINT fk_tickets_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_tickets_assignee FOREIGN KEY (assigned_to) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ticket_messages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  author_id BIGINT,
  author_role VARCHAR(20) NOT NULL,
  content TEXT NOT NULL,
  internal TINYINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_ticket_messages_ticket (ticket_id, created_at),
  CONSTRAINT fk_ticket_messages_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_messages_author FOREIGN KEY (author_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS announcements (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'service',
  pinned TINYINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS operations_notices (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  user_id BIGINT,
  actor_id BIGINT,
  withdrawn_at VARCHAR(40),
  created_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_operations_notices_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_operations_notices_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notice_receipts (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  notice_id BIGINT NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_notice_receipt (user_id, notice_id),
  CONSTRAINT fk_notice_receipts_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_notice_receipts_notice FOREIGN KEY (notice_id) REFERENCES operations_notices(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_outbox (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  event_key VARCHAR(255) NOT NULL UNIQUE,
  type VARCHAR(40) NOT NULL,
  recipient VARCHAR(254) NOT NULL,
  user_id BIGINT,
  order_id BIGINT,
  ticket_id BIGINT,
  transaction_id BIGINT,
  status VARCHAR(20) NOT NULL DEFAULT 'queued',
  attempts INT NOT NULL DEFAULT 0,
  error_code VARCHAR(80),
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  sent_at VARCHAR(40),
  INDEX idx_email_outbox_status (status, created_at),
  CONSTRAINT fk_email_outbox_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_email_outbox_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_email_outbox_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_email_outbox_transaction FOREIGN KEY (transaction_id) REFERENCES wallet_ledgers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  actor_id BIGINT,
  actor_name VARCHAR(120) NOT NULL DEFAULT '',
  source VARCHAR(40) NOT NULL DEFAULT '',
  action VARCHAR(80) NOT NULL,
  description VARCHAR(1000) NOT NULL,
  target_type VARCHAR(40) NOT NULL DEFAULT '',
  target_id VARCHAR(80) NOT NULL DEFAULT '',
  instance_id BIGINT,
  order_id BIGINT,
  ticket_id BIGINT,
  transaction_id BIGINT,
  ip VARCHAR(64) NOT NULL DEFAULT '',
  meta_json JSON,
  customer_copy TINYINT NOT NULL DEFAULT 0,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_audit_logs_created (created_at),
  INDEX idx_audit_logs_instance (instance_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ssh_keys (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  public_key TEXT NOT NULL,
  fingerprint VARCHAR(120) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_ssh_keys_user_fingerprint (user_id, fingerprint),
  CONSTRAINT fk_ssh_keys_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS transfers (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  recipient_id BIGINT NOT NULL,
  instance_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_transfers_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_transfers_recipient FOREIGN KEY (recipient_id) REFERENCES users(id),
  CONSTRAINT fk_transfers_instance FOREIGN KEY (instance_id) REFERENCES instances(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ip_changes (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  request_id VARCHAR(100) NOT NULL,
  instance_id BIGINT NOT NULL,
  instance_name VARCHAR(120) NOT NULL,
  order_id BIGINT,
  request_number VARCHAR(40),
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ip VARCHAR(45),
  processed_at VARCHAR(40),
  processed_by BIGINT,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_ip_changes_user_request (user_id, request_id),
  CONSTRAINT fk_ip_changes_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_ip_changes_instance FOREIGN KEY (instance_id) REFERENCES instances(id),
  CONSTRAINT fk_ip_changes_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_ip_changes_processor FOREIGN KEY (processed_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS withdrawals (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  amount_milli BIGINT NOT NULL,
  destination VARCHAR(255) NOT NULL,
  request_id VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_withdrawals_user_request (user_id, request_id),
  CONSTRAINT fk_withdrawals_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS idempotency (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  payload TEXT NOT NULL,
  order_id BIGINT,
  transaction_id BIGINT,
  created_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_idempotency_user_key (user_id, idempotency_key),
  CONSTRAINT fk_idempotency_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS system_configs (
  config_key VARCHAR(120) PRIMARY KEY,
  group_name VARCHAR(60) NOT NULL DEFAULT 'general',
  encrypted_value TEXT,
  is_secret TINYINT NOT NULL DEFAULT 1,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
