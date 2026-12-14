# 数据库基础层

## 运行模式

```powershell
# SQLite（默认）
npm run db:migrate

# MySQL
$env:DB_DRIVER = 'mysql'
$env:DATABASE_URL = 'mysql://user:password@127.0.0.1:3306/idc'
# 仅受信任内网/SSH 隧道且未启用 TLS 时使用；生产优先 TLS 或 serverPublicKey
# $env:DB_ALLOW_PUBLIC_KEY_RETRIEVAL = '1'
npm run db:migrate
```

每个数据库只运行一个应用进程及其后台 worker。业务状态以 `state_documents` 的完整快照为准，关系表由提交后的快照异步生成。部署升级时先停止旧进程，再启动新进程。根据数据量观察快照体积、写入延迟和 MySQL `max_allowed_packet`。

SQLite 使用 `node:sqlite`，启动时设置：

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

## 金额

应用和权威快照使用整数分（1 元 = 100 分）。关系镜像保留历史的字段命名和计量单位，写入 `*_milli` 时将整数分乘以 100。钱包流水保存变更前、变更金额和变更后余额。

## 运行时状态

运行时由环境变量选择数据库。默认 SQLite 路径为 `runtime/db.sqlite`，可用 `DB_FILE` 指定。提供 MySQL 的 `DATABASE_URL` 时可自动识别，也可设置 `DB_DRIVER=mysql` 并使用 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD` 和 `DB_NAME`。

## 表结构

迁移文件：

- `src/db/migrations/sqlite/001_initial.sql`
- `src/db/migrations/sqlite/002_state_documents.sql`
- `src/db/migrations/sqlite/003_providers.sql`
- `src/db/migrations/sqlite/004_snapshots_backups.sql`
- `src/db/migrations/sqlite/005_nullable_instance_product.sql`
- `src/db/migrations/sqlite/006_network_uuid_ids.sql`
- `src/db/migrations/sqlite/009_merge_admin_roles.sql`
- `src/db/migrations/mysql/001_initial.sql`
- `src/db/migrations/mysql/002_state_documents.sql`
- `src/db/migrations/mysql/003_providers.sql`
- `src/db/migrations/mysql/004_snapshots_backups.sql`
- `src/db/migrations/mysql/005_nullable_instance_product.sql`
- `src/db/migrations/mysql/006_network_uuid_ids.sql`
- `src/db/migrations/mysql/009_merge_admin_roles.sql`

迁移 `005` 允许手动认领的实例不关联商品；迁移 `006` 将 IPv4/IPv6 地址池和 NAT 规则主键统一为 UUID 文本，以支持节点隔离下的稳定标识。SQLite 与 MySQL 的迁移序号及业务效果保持一致。

覆盖用户、会话、钱包、支付单、计算节点、节点网桥、商品、订单、实例、IPAM、NAT、安全组、异步任务、工单、公告、邮件、审计、上游供应商和系统配置。

迁移 `009` 将旧 `super_admin` 账户及其工单发言转换为 `admin`，保留账户 ID、登录凭据和关联数据。应用启动时也会转换权威状态快照。升级后账户只使用 `admin` 和 `customer` 两种角色，现有管理员统一拥有平台管理权限。

## 配置加密

`src/vault.mjs` 使用 AES-256-GCM。生产环境必须配置 `VAULT_KEY` 或 `MASTER_KEY`，不得把密钥写入仓库或浏览器配置。


## 验证记录

- SQLite：WAL、备份、Schema 迁移和状态恢复通过。
- MySQL 8.0.46：测试服务器 `prod-server-u22` 已完成 `001–004` 实库迁移，并验证 `instance_snapshots`、`instance_backups` 与节点 SSH/备份配置字段；systemd 服务已切换为 MySQL。
- 节点隔离：不同节点可复用相同 VMID、NAT 私网 IP 和公网端口；同节点重复被唯一约束拒绝。

