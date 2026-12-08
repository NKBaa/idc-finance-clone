CREATE TABLE IF NOT EXISTS providers (
  id VARCHAR(80) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  provider_type VARCHAR(40) NOT NULL,
  enabled TINYINT NOT NULL DEFAULT 1,
  config_json JSON,
  auth_enc TEXT,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  INDEX idx_providers_type (provider_type, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE products ADD COLUMN provider_id VARCHAR(80);
ALTER TABLE products ADD COLUMN provider_product_code VARCHAR(120);
