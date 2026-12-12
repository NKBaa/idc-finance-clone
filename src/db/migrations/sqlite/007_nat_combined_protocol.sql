CREATE TABLE nat_rules_combined_protocol (
  id TEXT NOT NULL PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES compute_nodes(id),
  instance_id INTEGER REFERENCES instances(id),
  user_id INTEGER REFERENCES users(id),
  wan_interface TEXT NOT NULL,
  public_ip TEXT NOT NULL,
  public_port INTEGER NOT NULL,
  private_ip TEXT NOT NULL,
  private_port INTEGER NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('tcp','udp','tcp+udp')),
  ikuai_rule_id TEXT,
  automatic_ssh INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(node_id, wan_interface, public_ip, public_port, protocol)
);
INSERT INTO nat_rules_combined_protocol SELECT * FROM nat_rules;
DROP TABLE nat_rules;
ALTER TABLE nat_rules_combined_protocol RENAME TO nat_rules;
CREATE INDEX idx_nat_rules_instance ON nat_rules(instance_id);
