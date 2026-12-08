# PVE 旧控制端（已下线）

旧 `pve-control` HMAC 控制端和 `/admin/pve/status`、`/admin/pve/assets`、`/admin/orders/:id/pve-delivery` 兼容接口已移除。

当前 PVE 能力统一使用进程内官方 `:8006` API 直连：

- 节点与资产：`GET /api/v1/admin/pve/inventory`
- 存量 VM 认领：`POST /api/v1/admin/pve/claim`
- 自动开通：`POST /api/v1/admin/orders/:id/pve-provision`
- 节点探测：`POST /api/v1/admin/compute-nodes/:id/discover`

详见 [PVE 直连驱动与真实联调](pve-driver.md) 和 [节点级基础设施](node-infrastructure.md)。
