CREATE TABLE ip_addresses_with_text_id (
  id TEXT NOT NULL PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id),
  pool_type TEXT NOT NULL CHECK (pool_type IN ('public','nat','ipv6')),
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
INSERT INTO ip_addresses_with_text_id SELECT * FROM ip_addresses;
DROP TABLE ip_addresses;
ALTER TABLE ip_addresses_with_text_id RENAME TO ip_addresses;
CREATE INDEX idx_ip_addresses_pool ON ip_addresses(node_id, pool_type, status);

CREATE TABLE nat_rules_with_text_id (
  id TEXT NOT NULL PRIMARY KEY,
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
INSERT INTO nat_rules_with_text_id SELECT * FROM nat_rules;
DROP TABLE nat_rules;
ALTER TABLE nat_rules_with_text_id RENAME TO nat_rules;
CREATE INDEX idx_nat_rules_instance ON nat_rules(instance_id);
