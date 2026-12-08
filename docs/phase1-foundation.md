# Phase 1 双库底座执行记录

## 本轮范围

第一阶段建立 MySQL 8.0 和 SQLite 3 数据库基础层，并加入金额字段和配置加密。

## 已确定的技术决策

| 项目 | 决策 |
| --- | --- |
| SQLite 驱动 | Node.js 内置 `node:sqlite`，零原生编译依赖 |
| MySQL 驱动 | `mysql2/promise` 连接池 |
| 金额单位 | `BIGINT` 存“毫”，`1 元 = 10000 毫`，`1 分 = 100 毫` |
| 时间字段 | 第一阶段统一存 ISO 8601 字符串，便于 SQLite/MySQL 行为一致 |
| 配置加密 | AES-256-GCM，密钥来自 `VAULT_KEY` 或 `MASTER_KEY` |
| 主键 | 延续现有自增整数 ID，避免破坏前端 `/orders/order?id=...` 等路由 |
| UI | 本轮不改；后续新功能必须复用现有 `tile / info / field / modal / data-table / statusBadge / alertBox / empty` 组件 |

## 关联改动清单

| 影响面 | 改动位置 | 验证步骤 |
| --- | --- | --- |
| 客户入口 | 本轮不改前端页面、订单流程和钱包显示 | 运行原有 `npm run verify`，确认 24 项原测试仍通过 |
| 平台管理 | 新增数据库迁移命令，暂不新增后台页面 | 执行 `npm run db:migrate`，确认 SQLite 建表成功 |
| API 与权限 | 本轮不改现有 HTTP 路由；新增数据库层和配置加密模块 | 新测试覆盖迁移、备份、加密解密与篡改拒绝 |
| 状态与恢复 | 新增 `sessions`、`async_jobs` 表，暂未接入现有内存会话与任务执行器 | 表结构与索引测试通过；下一步接入会话持久化 |
| 费用和库存 | Schema 已包含 `balance_milli / amount_milli / total_milli / before_milli / after_milli` | 单测验证 `40 分 → 4000 毫`、`1980 分 → 198000 毫` |
| PVE、NAT 和供应商 | 新增 `compute_nodes / node_network_bindings / ip_addresses / nat_rules`，全部按节点隔离 | 结构测试确认表存在；后续 Phase 2/3 接入驱动与同步 |
| 工单、审计和通知 | 新增拆分后的 `tickets / ticket_messages / audit_logs / email_outbox` 表 | 验证表结构和工单消息关联 |
| 交付和回归 | 新增递归语法检查脚本和数据库基础测试 | `npm run verify` 共 30 项通过 |

## 命令

```powershell
# 仅创建/升级数据库结构
npm run db:migrate

# MySQL 模式
$env:DB_DRIVER = 'mysql'
$env:DATABASE_URL = 'mysql://user:password@127.0.0.1:3306/idc'
npm run db:migrate
```

## 节点级基础设施约束

- `compute_nodes` 保存每个节点自己的 PVE 地址、PVE 实际节点名、加密凭据、存储、默认网桥、爱快模式、爱快地址、WAN 接口、公网入口和端口范围。
- `node_network_bindings` 以 `node_id` 为主键，公网与 NAT 网桥分别保存类型和 VLAN Tag。
- `ip_addresses` 使用 `UNIQUE(node_id, pool_type, ip_cidr)`，允许不同节点复用相同私网网段；独立公网 IP 的业务唯一性在服务层校验。
- `nat_rules` 使用 `UNIQUE(node_id, wan_interface, public_ip, public_port, protocol)`，不同节点可复用相同端口。
- `instances` 使用 `UNIQUE(node_id, external_id)`，不同 PVE 集群可拥有相同 VMID。

## 回滚

1. 停止服务。
2. 使用与目标应用版本匹配的数据库备份及 Vault 密钥恢复服务。

## 下一步

1. 将 `sessions` 与验证码 challenge 持久化，避免重启掉登录。
2. 按现有 UI 组件新增系统配置、计算节点、IP 地址池页面，不引入新 UI 库。
3. 接入 PVE `:8006` 直连驱动和 `async_jobs` 消费器。
