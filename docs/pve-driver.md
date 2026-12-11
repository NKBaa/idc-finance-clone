# PVE 直连驱动与真实联调

## 实现

- `src/compute/pve-client.mjs`：PVE `:8006/api2/json` 客户端，支持 API Token、用户名/密码 Ticket、`tlsVerify`、UPID 轮询、VNC 代理、防火墙、Guest Agent。
- `src/compute/pve-driver.mjs`：`PVEDriver`，支持模板克隆和 `import-from` 导入 cloud 镜像、cloud-init、启动/停止/重启/删除、VNC、监控和安全组。
- `src/compute/mock-driver.mjs`：本地模拟驱动。
- `src/compute/index.mjs`：`createComputeDriver()` 工厂。

## 可重复冒烟

```powershell
$env:PVE_ENDPOINT = 'https://pve.example.com:8006'
$env:PVE_USER = 'root@pam'
$env:PVE_PASSWORD = '<本机密钥管理器注入>'
$env:PVE_E2E = '1'
npm run pve:smoke
```

默认只检查配置；只有 `PVE_E2E=1` 才会创建并销毁一次性 VM。脚本始终在 `finally` 中停止并删除测试 VM。

## 2026-12-05 真实联调结果

- PVE 9.2，使用独立测试环境。
- 使用官方 Ubuntu cloud 镜像 `/var/lib/vz/template/iso/jammy-server-cloudimg-amd64.img`。
- 通过 API 创建一次性 VM，导入到目标存储，扩容到 10G。
- cloud-init 写入 `ip=dhcp` 后验证 `ipconfig0` 已生效。
- VM 启动成功，状态为 `running`，UPID 任务正常结束。
- VNC 代理返回临时票据和端口。
- 一次性 VM 成功停止并销毁。
- 官方 cloud 镜像默认未运行 Guest Agent，因此应用层测试改用 cloud-init 静态 IP + SSH。
- 一次性 VM 内完成：Node 22.23.5 安装、项目传输、`npm run verify` 32/32 通过、服务首页 200、`/api/v1/session` 200。
- 测试用临时 VM、cloud-init snippet 和密码文件已清理。

## 注意

- PVE API 的 `POST /qemu/{vmid}/config` 是异步接口，必须等待返回的 UPID，否则 cloud-init 配置可能仍处于 pending。
- 导入 cloud 镜像时使用 `scsi0=STORAGE:0,import-from=ABSOLUTE_PATH`。
- 生产环境优先使用 API Token，并只授予必要权限；密码 Ticket 仅作为兼容模式。
- 自签名 PVE 默认需要 `tlsVerify=false`，生产应配置可信 CA。


## MySQL 8.0 实库验证（同一一次性 VM）

- 在一次性 Ubuntu 22.04 VM 内安装 MySQL 8.0.46。
- 执行 `DB_DRIVER=mysql DATABASE_URL=mysql://... npm run db:migrate`，成功应用 `001_initial.sql`。
- 实际创建 30 张表（含 `schema_migrations`）。
- 验证节点隔离：
  - `hk-1` 与 `us-1` 可同时使用 VMID `100`。
  - 两个节点可同时使用相同的 NAT 地址。
  - 两个节点可同时使用公网端口 `30001`。
  - 同节点重复 VMID 和重复 NAT 端口均被唯一约束拒绝。
- 测试 VM 已销毁。


## 订单自动开通

后台「订单交付」新增「PVE 自动开通」入口。管理员确认后调用：

```text
POST /api/v1/admin/orders/:id/pve-provision
```

服务端按订单/商品绑定的计算节点排队，先确认或按需[下载系统模板](node-infrastructure.md#系统模板按需下载)，再分配网络地址、克隆模板并启动实例。单次最多自动开通 10 台。任务可在重启后恢复；如果创建结果未确认，将保留相关资源供管理员核对，不会盲目重复创建或删除。

## 磁盘 I/O 限制

- 在 **计算节点 → 编辑 → 虚拟机偏好** 为新交付的 NAT 和独立 IP 实例分别设置节点默认值。两种模式的系统默认均与中档一致。
- 在 **商品管理 → 编辑商品** 可覆盖节点对应网络模式的默认值。此设置适用于平台直接管理的云服务器。
- 在 **虚拟机列表 / 实例台账 → 资源限制 → 磁盘 I/O** 逐台设置已关联实例。可应用当前默认、选择预设、自定义或不限速。保存时虚拟机继续运行。若显示待生效，安排完整关机再开机。

节点、商品和实例界面共用以下每盘预设。

| 预设 | 读取 / 写入（MiB/s） | 读取 / 写入（IOPS） |
| --- | ---: | ---: |
| 低档 | 50 / 25 | 1500 / 750 |
| 中档 | 100 / 50 | 3000 / 1500 |
| 高档 | 200 / 100 | 6000 / 3000 |

- 节点的 `pve.natDiskIoLimits`、`pve.dedicatedDiskIoLimits`，商品的 `diskIoLimits` 和实例专用接口的 `limits` 均接受包含 `readMiB`、`writeMiB`、`readIops`、`writeIops` 的数值对象。单项 0 表示该项不限速。`null` 应用所在层的默认值。
- 限速通过节点 API 写入 QEMU 的虚拟磁盘配置，覆盖系统盘和数据盘，排除光驱、Cloud-Init、EFI、TPM 与未挂载盘。实例已保存的策略不会因切换网络模式而失效。每块虚拟磁盘独立限速，不是整台虚拟机或节点的共享上限，也不限制宿主机备份、镜像下载等后台 I/O。


## 最终回归（2026-12-05）

- 最新代码本机执行 `npm run verify`：66/66 通过；真实 PVE 订单异步开通、noVNC 与清理均通过。
- VM 内启动服务：首页 200，`/api/v1/session` 200。
- 通过后台节点接口保存加密 PVE 凭据，节点连接测试返回 `ok: true`。
- 通过后台订单接口触发 PVE 自动开通：订单状态 `fulfilled`，测试 VM 创建并运行。
- 测试 VM 已销毁。
