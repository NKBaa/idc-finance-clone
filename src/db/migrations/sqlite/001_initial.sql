CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  email TEXT UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('super_admin','admin','customer')),
  balance_milli INTEGER NOT NULL DEFAULT 0,
  totp_secret_enc TEXT,
  realname_status TEXT NOT NULL DEFAULT 'none',
  realname_override TEXT,
  realname_data_enc TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  email_verified_at TEXT,
  email_notifications INTEGER NOT NULL DEFAULT 1,
  transfer_code TEXT UNIQUE,
  organization TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  telegram TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS wallet_ledgers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  amount_milli INTEGER NOT NULL,
  before_milli INTEGER NOT NULL,
  after_milli INTEGER NOT NULL,
  ref_type TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT '',
  actor_id INTEGER REFERENCES users(id),
  remark TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_ledgers_user ON wallet_ledgers(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wallet_ledgers_ref ON wallet_ledgers(ref_type, ref_id);

CREATE TABLE IF NOT EXISTS payment_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  out_trade_no TEXT UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL,
  gateway_account TEXT NOT NULL DEFAULT '',
  amount_milli INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL DEFAULT 'awaiting_payment',
  trade_no TEXT,
  request_id TEXT,
  merchant_snapshot_json TEXT,
  expire_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status, expire_at);

CREATE TABLE IF NOT EXISTS compute_nodes (
  id TEXT PRIMARY KEY,
  pool_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  driver_type TEXT NOT NULL DEFAULT 'pve' CHECK (driver_type IN ('pve','zmf','mock','manual')),
  enabled INTEGER NOT NULL DEFAULT 1,
  pve_endpoint TEXT NOT NULL DEFAULT '',
  pve_node_name TEXT NOT NULL DEFAULT '',
  pve_auth_enc TEXT,
  pve_tls_verify INTEGER NOT NULL DEFAULT 1,
  pve_storage TEXT NOT NULL DEFAULT 'local-lvm',
  pve_default_bridge TEXT NOT NULL DEFAULT 'vmbr0',
  pve_rescue_iso TEXT NOT NULL DEFAULT '',
  pve_cloud_init INTEGER NOT NULL DEFAULT 1,
  ikuai_mode TEXT NOT NULL DEFAULT 'mock' CHECK (ikuai_mode IN ('mock','v4','legacy')),
  ikuai_endpoint TEXT NOT NULL DEFAULT '',
  ikuai_auth_enc TEXT,
  ikuai_wan_interface TEXT NOT NULL DEFAULT 'wan1',
  ikuai_src_addr TEXT NOT NULL DEFAULT '',
  ikuai_tls_verify INTEGER NOT NULL DEFAULT 1,
  public_host TEXT NOT NULL DEFAULT '',
  port_ranges TEXT NOT NULL DEFAULT '',
  cpu_base INTEGER NOT NULL DEFAULT 0,
  cpu_overcommit REAL NOT NULL DEFAULT 1,
  mem_mb_base INTEGER NOT NULL DEFAULT 0,
  mem_overcommit REAL NOT NULL DEFAULT 1,
  disk_gb_base INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compute_nodes_pool ON compute_nodes(pool_id, enabled);

CREATE TABLE IF NOT EXISTS node_network_bindings (
  node_id TEXT PRIMARY KEY REFERENCES compute_nodes(id) ON DELETE CASCADE,
  dedicated_bridge TEXT NOT NULL DEFAULT '',
  dedicated_type TEXT NOT NULL DEFAULT 'linux-bridge',
  dedicated_vlan_tag INTEGER,
  nat_bridge TEXT NOT NULL DEFAULT '',
  nat_type TEXT NOT NULL DEFAULT 'linux-bridge',
  nat_vlan_tag INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cloud','dedicated')),
  region TEXT NOT NULL,
  family TEXT NOT NULL,
  billing_mode TEXT NOT NULL DEFAULT 'fixed' CHECK (billing_mode IN ('fixed','dynamic')),
  monthly_price_milli INTEGER NOT NULL,
  setup_fee_milli INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  cpu INTEGER NOT NULL,
  memory_mb INTEGER NOT NULL,
  disk_gb INTEGER NOT NULL,
  bandwidth_mbps INTEGER NOT NULL,
  traffic_gb INTEGER NOT NULL,
  images_json TEXT NOT NULL DEFAULT '[]',
  resources_json TEXT,
  addon_prices_json TEXT,
  node_id TEXT REFERENCES compute_nodes(id),
  pool_id TEXT NOT NULL DEFAULT '',
  driver_type TEXT NOT NULL DEFAULT 'pve',
  template_vmid INTEGER,
  active INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_catalog ON products(active, kind, node_id);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent','fixed')),
  discount_value INTEGER NOT NULL,
  min_amount_milli INTEGER NOT NULL DEFAULT 0,
  valid_from TEXT,
  valid_until TEXT,
  max_uses INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coupon_usages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  coupon_id INTEGER NOT NULL REFERENCES coupons(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  order_id INTEGER,
  amount_milli INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(coupon_id, order_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  total_milli INTEGER NOT NULL,
  product_snapshot_json TEXT NOT NULL,
  config_json TEXT,
  options_json TEXT,
  coupon_id INTEGER REFERENCES coupons(id),
  node_id TEXT REFERENCES compute_nodes(id),
  external_request_id TEXT,
  locked_until TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, external_request_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, locked_until);

CREATE TABLE IF NOT EXISTS instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  order_id INTEGER REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  node_id TEXT REFERENCES compute_nodes(id),
  driver_type TEXT NOT NULL DEFAULT 'pve',
  external_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  monthly_price_milli INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  ipv4 TEXT NOT NULL DEFAULT '',
  ipv6 TEXT NOT NULL DEFAULT '',
  bridge TEXT NOT NULL DEFAULT '',
  network_profile_json TEXT,
  spec_json TEXT,
  options_json TEXT,
  expires_at TEXT,
  grace_until TEXT,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  traffic_used_bytes INTEGER NOT NULL DEFAULT 0,
  traffic_limit_bytes INTEGER NOT NULL DEFAULT 0,
  last_raw_in INTEGER NOT NULL DEFAULT 0,
  last_raw_out INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(node_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_instances_user ON instances(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_instances_status ON instances(status, expires_at);

CREATE TABLE IF NOT EXISTS ip_addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id),
  pool_type TEXT NOT NULL CHECK (pool_type IN ('public','nat')),
  ip_cidr TEXT NOT NULL,
  gateway TEXT NOT NULL DEFAULT '',
  prefix INTEGER NOT NULL DEFAULT 24,
  bridge_override TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available',
  instance_id INTEGER REFERENCES instances(id),
  order_id INTEGER REFERENCES orders(id),
  cooldown_until TEXT,
  ikuai_occupied INTEGER NOT NULL DEFAULT 0,
  last_assignment_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(node_id, pool_type, ip_cidr)
);
CREATE INDEX IF NOT EXISTS idx_ip_addresses_pool ON ip_addresses(node_id, pool_type, status);

CREATE TABLE IF NOT EXISTS nat_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id),
  instance_id INTEGER REFERENCES instances(id),
  user_id INTEGER REFERENCES users(id),
  wan_interface TEXT NOT NULL,
  public_ip TEXT NOT NULL,
  public_port INTEGER NOT NULL,
  private_ip TEXT NOT NULL,
  private_port INTEGER NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('tcp','udp')),
  ikuai_rule_id TEXT,
  automatic_ssh INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(node_id, wan_interface, public_ip, public_port, protocol)
);
CREATE INDEX IF NOT EXISTS idx_nat_rules_instance ON nat_rules(instance_id);

CREATE TABLE IF NOT EXISTS security_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS security_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES security_groups(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  protocol TEXT NOT NULL,
  port TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS async_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_type TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_run_at TEXT NOT NULL,
  locked_by TEXT,
  locked_at TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_async_jobs_ready ON async_jobs(status, next_run_at);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  instance_id INTEGER REFERENCES instances(id),
  order_id INTEGER REFERENCES orders(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to INTEGER REFERENCES users(id),
  sla_due_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status, priority, created_at);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id),
  author_role TEXT NOT NULL,
  content TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id, created_at);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'service',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operations_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  actor_id INTEGER REFERENCES users(id),
  withdrawn_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notice_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  notice_id INTEGER NOT NULL REFERENCES operations_notices(id),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, notice_id)
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  recipient TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  order_id INTEGER REFERENCES orders(id),
  ticket_id INTEGER REFERENCES tickets(id),
  transaction_id INTEGER REFERENCES wallet_ledgers(id),
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox(status, created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  actor_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  description TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  instance_id INTEGER,
  order_id INTEGER,
  ticket_id INTEGER,
  transaction_id INTEGER,
  ip TEXT NOT NULL DEFAULT '',
  meta_json TEXT,
  customer_copy INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_instance ON audit_logs(instance_id);

CREATE TABLE IF NOT EXISTS ssh_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  public_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  recipient_id INTEGER NOT NULL REFERENCES users(id),
  instance_id INTEGER NOT NULL REFERENCES instances(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  instance_id INTEGER NOT NULL REFERENCES instances(id),
  instance_name TEXT NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  request_number TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  ip TEXT,
  processed_at TEXT,
  processed_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(user_id, request_id)
);

CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_milli INTEGER NOT NULL,
  destination TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, request_id)
);

CREATE TABLE IF NOT EXISTS idempotency (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  order_id INTEGER,
  transaction_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS system_configs (
  config_key TEXT PRIMARY KEY,
  group_name TEXT NOT NULL DEFAULT 'general',
  encrypted_value TEXT,
  is_secret INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

