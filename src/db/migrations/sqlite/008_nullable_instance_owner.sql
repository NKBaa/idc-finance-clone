-- sqlite: rebuild referenced tables
CREATE TABLE instances_nullable_owner (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  order_id INTEGER REFERENCES orders(id),
  product_id INTEGER REFERENCES products(id),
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
  updated_at TEXT NOT NULL
);
INSERT INTO instances_nullable_owner SELECT id, user_id, order_id, product_id, node_id, driver_type, external_id, name, kind, region, image, monthly_price_milli, status, ipv4, ipv6, bridge, network_profile_json, spec_json, options_json, expires_at, grace_until, auto_renew, traffic_used_bytes, traffic_limit_bytes, last_raw_in, last_raw_out, created_at, updated_at FROM instances;
DROP TABLE instances;
ALTER TABLE instances_nullable_owner RENAME TO instances;
CREATE INDEX IF NOT EXISTS idx_instances_user ON instances(user_id, status);
CREATE INDEX IF NOT EXISTS idx_instances_node ON instances(node_id, external_id);
