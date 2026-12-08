ALTER TABLE compute_nodes ADD COLUMN ssh_config_json TEXT;
ALTER TABLE compute_nodes ADD COLUMN ssh_auth_enc TEXT;
ALTER TABLE compute_nodes ADD COLUMN backup_config_json TEXT;
ALTER TABLE compute_nodes ADD COLUMN backup_auth_enc TEXT;

CREATE TABLE IF NOT EXISTS instance_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id INTEGER NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  node_id TEXT REFERENCES compute_nodes(id),
  vmid TEXT NOT NULL,
  snap_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  vmstate INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'creating',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(instance_id, snap_name)
);
CREATE INDEX IF NOT EXISTS idx_instance_snapshots_instance ON instance_snapshots(instance_id, created_at);

CREATE TABLE IF NOT EXISTS instance_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id INTEGER NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  node_id TEXT REFERENCES compute_nodes(id),
  vmid TEXT NOT NULL,
  name TEXT NOT NULL,
  storage_mode TEXT NOT NULL,
  cloud_protocol TEXT NOT NULL DEFAULT 'none',
  local_storage TEXT NOT NULL DEFAULT '',
  local_volid TEXT NOT NULL DEFAULT '',
  local_path TEXT NOT NULL DEFAULT '',
  cloud_location TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  progress_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  transfer_state_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  local_deleted_at TEXT,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_instance_backups_instance ON instance_backups(instance_id, created_at);
CREATE INDEX IF NOT EXISTS idx_instance_backups_status ON instance_backups(status);
