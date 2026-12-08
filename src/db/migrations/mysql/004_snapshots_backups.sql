ALTER TABLE compute_nodes ADD COLUMN ssh_config_json JSON;
ALTER TABLE compute_nodes ADD COLUMN ssh_auth_enc TEXT;
ALTER TABLE compute_nodes ADD COLUMN backup_config_json JSON;
ALTER TABLE compute_nodes ADD COLUMN backup_auth_enc TEXT;

CREATE TABLE IF NOT EXISTS instance_snapshots (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  instance_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  node_id VARCHAR(64),
  vmid VARCHAR(20) NOT NULL,
  snap_name VARCHAR(40) NOT NULL,
  description VARCHAR(300) NOT NULL DEFAULT '',
  vmstate TINYINT NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'creating',
  error_message TEXT,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_instance_snapshot_name (instance_id, snap_name),
  INDEX idx_instance_snapshots_instance (instance_id, created_at),
  CONSTRAINT fk_instance_snapshots_instance FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
  CONSTRAINT fk_instance_snapshots_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_instance_snapshots_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS instance_backups (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  instance_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  node_id VARCHAR(64),
  vmid VARCHAR(20) NOT NULL,
  name VARCHAR(120) NOT NULL,
  storage_mode VARCHAR(30) NOT NULL,
  cloud_protocol VARCHAR(20) NOT NULL DEFAULT 'none',
  local_storage VARCHAR(64) NOT NULL DEFAULT '',
  local_volid VARCHAR(255) NOT NULL DEFAULT '',
  local_path VARCHAR(500) NOT NULL DEFAULT '',
  cloud_location VARCHAR(1000) NOT NULL DEFAULT '',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  progress_bytes BIGINT NOT NULL DEFAULT 0,
  sha256 VARCHAR(64) NOT NULL DEFAULT '',
  transfer_state_json LONGTEXT,
  status VARCHAR(30) NOT NULL DEFAULT 'queued',
  local_deleted_at VARCHAR(40),
  error_message TEXT,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_instance_backups_instance (instance_id, created_at),
  INDEX idx_instance_backups_status (status),
  CONSTRAINT fk_instance_backups_instance FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
  CONSTRAINT fk_instance_backups_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_instance_backups_node FOREIGN KEY (node_id) REFERENCES compute_nodes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
