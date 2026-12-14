-- sqlite: rebuild referenced tables
CREATE TABLE users_two_roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  email TEXT UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('admin','customer')),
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
INSERT INTO users_two_roles
SELECT id, username, email, name, password_hash,
       CASE WHEN role = 'super_admin' THEN 'admin' ELSE role END,
       balance_milli, totp_secret_enc, realname_status, realname_override, realname_data_enc,
       must_change_password, email_verified_at, email_notifications, transfer_code,
       organization, country, address, telegram, enabled, created_at, updated_at
FROM users;

-- Keep the original AUTOINCREMENT high-water mark, including on empty tables.
INSERT INTO sqlite_sequence (name, seq)
SELECT 'users_two_roles', seq FROM sqlite_sequence
WHERE name = 'users' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'users_two_roles');
UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'users'), 0))
WHERE name = 'users_two_roles';

DROP TABLE users;
ALTER TABLE users_two_roles RENAME TO users;
CREATE INDEX idx_users_role ON users(role);
UPDATE ticket_messages SET author_role = 'admin' WHERE author_role = 'super_admin';
