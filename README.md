# IDC 财务控制台

独立的 IDC 前端和 Node.js 后端。客户界面依据参考站点的 DOM 和样式度量实现，支持桌面、手机及明暗主题。首次启动初始化管理员，商品由管理员配置。

## PowerShell 7 启动

需要 Node.js 22 或更高版本。安装锁定依赖后启动服务端。

```powershell
npm ci
npm start
```

在浏览器打开 `http://127.0.0.1:4180`。客户从注册入口创建自己的账户，可设置用户名。登录支持用户名和邮箱，旧账号可在「账户 → 资料」补设用户名。手动创建管理员时可在邮箱参数后追加用户名。管理员登录后，在「平台管理 → 商品管理」创建和上架商品，在「用户与钱包」登记人工充值。云服务器支持固定规格和自选规格，自选规格可按步长或离散选项配置。客户下单后，在「订单交付」登记交付或退款，在「实例台账」登记网络地址。客户从「更换记录」申请更换云服务器 IP，运营从「平台管理 → IP 更换」拒绝申请或在实际变更后登记新地址。站内运维消息从「运维通知」发布和撤回，可在后台查看确认数。

默认监听 `127.0.0.1:4180`，可用 `HOST` 和 `PORT` 修改。SQLite 默认使用 `runtime/db.sqlite`，可用 `DB_FILE` 指定。生产 HTTPS 由外部反向代理终止 TLS；应用只提供 HTTP，不配置或保存 TLS 证书。Compose 将应用端口绑定到宿主机回环地址，供反向代理访问。

Docker 首次启动前，复制 `.env.example` 为私有 `.env`。Linux 上先创建并授权运行目录。

```sh
mkdir -p runtime
chown -R 1000:1000 runtime
```

若使用其它宿主 UID/GID，在 `.env` 设置 `IDC_RUNTIME_UID`、`IDC_RUNTIME_GID`，并给运行目录设置相同所有者。反向代理部署时：

1. 在私有 `.env` 设置 `IDC_SECURE_COOKIE=1`、`TRUST_PROXY=1`；Compose 默认启用 Secure Cookie。
2. 代理必须覆盖/规范化而不是盲目透传客户端提交的 `X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-For`，并分别写入实际 HTTPS 协议、公开域名和客户端地址。不要将应用的 4180 端口直接暴露到公网；默认 Compose 端口只绑定回环地址。
3. 可在 `.env` 设置 `PUBLIC_ORIGIN=https://你的公开域名` 固定 Origin。OAuth 回调和站点地址仍需在「站点与品牌」中配置同一个 HTTPS 公网地址。
4. TLS 证书、HTTPS 监听与续期全部由外部反向代理负责；应用容器内部保持 HTTP。不要把证书或私钥复制到应用目录。

`IDC_SECURE_COOKIE` 在进程启动时读取，修改后需重启应用。仅在隔离的环回 HTTP 测试环境中设置 `IDC_SECURE_COOKIE=0`；不要将其用于公网登录。

- SQLite 使用 `docker compose up -d --build`。
- MySQL 使用 `docker compose -f docker-compose.mysql.yml up -d --build`。在私有 `.env` 中设置两个不同的随机密码 `MYSQL_ROOT_PASSWORD` 和 `MYSQL_PASSWORD`，每个至少 16 个字符。切换数据库模式前先停止原 Compose 服务，两个模式使用同一个宿主机端口。

通过 GitHub Actions 验证的 `main` 提交会发布 Linux amd64 镜像到 `ghcr.io/nbkaa/idc-finance-clone`。使用有软件包读取权限的 GitHub 凭据登录 GHCR 后，可拉取 `:latest` 或 `:sha-<完整提交 SHA>`。

保持 `VAULT_KEY` 未设置可由应用生成并保存随机密钥到 `runtime/vault.key`，也可由密钥管理器注入私有随机 32 字节密钥。数据库备份必须同时保存原 Vault 密钥，否则无法恢复已加密的节点和支付凭据。

## 双库底座（Phase 1）

数据库基础层已支持 SQLite 3 与 MySQL 8.0，金额统一以“毫”存储（`1 元 = 10000 毫`）。SQLite 使用 Node.js 内置 `node:sqlite`，启动时启用 WAL、外键和 5 秒忙等待；MySQL 使用 `mysql2` 连接池。

```powershell
# 创建或升级 SQLite 结构
npm run db:migrate

# MySQL
$env:DB_DRIVER = 'mysql'
$env:DATABASE_URL = 'mysql://user:password@127.0.0.1:3306/idc'
# 受信任内网或 SSH 隧道且未启用 TLS 时，caching_sha2_password 才需要：
# $env:DB_ALLOW_PUBLIC_KEY_RETRIEVAL = '1'
npm run db:migrate
```

表结构、金额单位、节点级隔离约束和回滚步骤见 [数据库基础层](docs/database.md) 与 [Phase 1 执行记录](docs/phase1-foundation.md)。生产入口已默认使用 SQLite 状态存储，设置 `DB_DRIVER=mysql` 与 `DATABASE_URL` 可切换 MySQL；现有 HTTP API 契约保持兼容。

PVE 直连驱动已实现，支持官方 API Token、Ticket、UPID 任务、cloud-init、VNC 代理和一次性 VM 冒烟。PVE TLS 证书校验默认开启。使用自签证书时，将 PVE CA 的 PEM 路径通过 `NODE_EXTRA_CA_CERTS` 注入 Node 进程，容器部署需将 PEM 文件以只读方式挂载；连接地址须匹配证书的 DNS 名称或 IP。隔离测试可显式设置 `PVE_TLS_VERIFY=0`。真实联调记录见 [PVE 直连驱动与真实联调](docs/pve-driver.md)。

Windows Server 2022 Standard Core 和桌面体验版可从「节点控制 → 模板与组件」导入，也可在商品镜像中选用，首次开通时按订单固定的 Release 在目标节点下载。目标节点需要可信 SSH、Python 3 和可访问 GitHub 的网络。请为节点的 `/var/lib/vz/idc-template-cache` 预留约两倍归档大小的空间，另外为模板和实例准备目标虚拟机存储。下载与校验阶段可取消，开始恢复后等待任务完成。失败后可重试，或在任务中清理暂存；清理只删除该版本的暂存文件，恢复记录保留用于核对。注册新 Release 时，保留历史订单引用的固定版本和校验值。

节点级 PVE、爱快、网桥、IPAM 和 NAT 配置见 [节点级基础设施](docs/node-infrastructure.md)。

PVE 已切换为进程内官方 `:8006` API 直连。管理员从「PVE 直连」查看节点资产，订单按商品绑定的计算节点异步开通；节点级 PVE、爱快、网桥、VLAN、IPAM、容量和安全组配置相互隔离。旧 PVE 控制端仅保留后端兼容接口，不再出现在新 UI 入口。钱包支持易支付在线充值。客户从「钱包 → 充值」发起支付，运营从「平台管理 → 充值记录」对账。网关默认关闭，启用步骤见 [易支付部署与验证](docs/epay.md)。NAT 规则由节点爱快配置下发；实例开启「续费偏好」后，到期前由内置任务自动从钱包扣款续费。账户邮箱可启用 SMTP 验证，并配置工单回复、充值到账、实例开通和部署失败邮件通知。管理员提现操作只登记已付款或拒绝的结果。

## 首次登录

SQLite 或 MySQL 全新部署时，默认管理员的用户名和初始密码均为 `admin`。首次登录需将密码改为 12–128 个字符，再进入管理中心。公网部署请先在受限网络中完成改密，再开放站点。

设定 `IDC_BOOTSTRAP_ADMIN=0` 可关闭自动初始化。需要手动创建管理员时，在服务停止期间使用与服务相同的数据库连接配置，从安全环境注入 `IDC_ADMIN_PASSWORD`，执行 `npm run admin -- <邮箱> [用户名]`。命令会直接把新管理员写入当前数据库。

登录后只能修改初始密码或退出。新密码须为 12–128 字符，保存后旧会话失效并进入平台管理。初始化记录与账号存于 SQL 数据库，后续重启会沿用已保存的密码。


## SMTP 邮件通知

通过服务端环境变量配置邮件发送（不要将 SMTP 密码写入仓库或浏览器配置）。配置完成后重启服务，并在「账户 → 邮箱」验证接收地址；管理员可在「平台管理 → 邮件通知」查看队列并发送测试邮件。运营收件人可以通过 `SMTP_ADMIN_TO` 额外接收部署失败通知。

| 环境变量 | 用途 |
| --- | --- |
| `SMTP_ENABLED` | 设置 `1` 启用邮件 |
| `SMTP_HOST` | SMTP 主机名 |
| `SMTP_PORT` | SMTP 端口，默认 465（隐式 TLS）或 587（STARTTLS） |
| `SMTP_SECURE` | `1` 使用隐式 TLS；否则强制 STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | SMTP 认证账户与密码；认证可选，密码仅服务端读取 |
| `SMTP_FROM` | 发件邮箱，默认使用 `SMTP_USER` |
| `SMTP_FROM_NAME` | 发件显示名称，默认 IDC 控制台 |
| `SMTP_ADMIN_TO` | 运营收件地址，多个地址以逗号或分号分隔 |
| `SMTP_TIMEOUT_MS` | SMTP 连接、问候和 socket 超时，默认 10000，范围 1000–30000 |

```powershell
$env:SMTP_ENABLED = '1'
$env:SMTP_HOST = 'smtp.example.com'
$env:SMTP_PORT = '587'
$env:SMTP_SECURE = '0'
$env:SMTP_USER = 'notify@example.com'
$env:SMTP_PASS = '<从密钥管理器注入>'
$env:SMTP_FROM = 'notify@example.com'
$env:SMTP_FROM_NAME = 'IDC 控制台'
$env:SMTP_ADMIN_TO = 'ops@example.com'
npm start
```

邮箱验证码由 SMTP 直接发送，业务通知和测试邮件使用后台队列。SMTP 明确拒绝可重试；投递结果未知时状态会标为需确认，避免自动重复发送。完整路由及状态见 [API 文档](docs/api.md)。

## 资源规格与上限

CPU 核心数和内存默认规格由商品定义，节点容量和超售比例决定可用资源。可在「平台管理 → 系统运维 → 带宽与上限设置」为新购和升配配置全局安全上限（`GLOBAL_MAX_CPU_CORES`、`GLOBAL_MAX_MEMORY_GB`，留空或 `0` 不限制）。修改不会重配已有实例或撤销已提交的订单；超过新上限的存量实例可以保留规格或降配。

带宽默认值只用于新建商品，可按商品设置实际规格；节点的带宽上限约束该节点上的新开通和带宽升配。

## 接口和验证

- `docs/api.md` 记录全部 API、鉴权、请求和响应字段、错误码、状态转换及 PowerShell 7 调用示例。
- `npm run docs` 检查后端路由在 `docs/api.md` 中有对应条目；站内 `/api-docs.md` 直接使用该文件，无需生成副本。
- `npm run verify` 执行语法检查和隔离数据库测试。分卷恢复测试需要 Python 3，可用 `IDC_TEST_PYTHON` 指定解释器。
- `npm run smoke` 执行 API 冒烟测试。

## 登录邮箱验证

在「平台管理 → 邮件通知」确认 SMTP 能投递测试邮件。当前管理员在「账户 → 邮箱」验证绑定地址，其余账户都绑定有效邮箱后，管理员可在邮件通知页开启全站登录邮箱验证。开关默认关闭。启用后，客户和管理员使用用户名或邮箱登录时，先验证密码，再输入发送至绑定邮箱的六位验证码。验证码有效期为 10 分钟，输错五次须重新获取。新注册账户通过登录页完成验证。

邮件故障时，仍有效的管理员会话可以关闭开关。若无法登录，运维可停服并备份数据库，在 `state_documents` 表 `id = 1` 的 `payload` 中将顶层字段 `loginEmailVerification` 改成布尔值 `false`，再启动服务。

| 影响面 | 改动与验证 |
| --- | --- |
| 客户入口 | 登录页增加验证码步骤，取消或过期后返回密码表单，确认后回到登录前页面。账户邮箱页显示全站状态，开启时支持验证和换绑。 |
| 平台管理 | 在邮件通知页查看状态、缺少邮箱的账户数并开启或关闭。核对 SMTP、发起管理员的邮箱验证和账户绑定状态。 |
| API 与权限 | 验码前不建立新会话。管理接口校验管理员身份、CSRF 和当前密码。以匿名、客户、管理员分别验证权限。 |
| 状态与恢复 | 验证错误可重试，超时、用尽次数、切换开关和账号凭据变更后重新获取。SMTP 故障时界面提示，重启后验证码失效。 |
| 数据与兼容 | 持久化全站开关。旧库默认关闭，挑战存于进程内。启用时检查注册、改密和保留绑定邮箱。 |
| 费用、库存和执行能力 | 此功能属于会话鉴权和邮件发送。运行购买、钱包、库存、PVE 交付和 NAT 映射冒烟测试。 |
| 工单、审计和通知 | 记录开关变更和成功登录，登录码经 SMTP 直接发送。以关闭业务通知的账户验证独立收信。 |
| 交付和回归 | 用环回 HTTP、隔离数据库和模拟 SMTP 运行 `npm run verify`、`npm run smoke` 和 `npm run docs`。 |

## 邮箱通知关联与验收

| 影响面 | 改动和验证 |
| --- | --- |
| 客户入口 | 「账户 → 邮箱」绑定、验证、换绑、解绑和保存偏好。订单列表及详情显示仍待处理的部署失败提醒。 |
| 平台运营 | 「平台管理 → 邮件通知」显示配置状态、发送测试邮件、筛选队列和重试。用户管理显示验证状态。订单交付可登记失败，操作审计关联订单、工单、流水和邮件。 |
| 接口与权限 | 客户只能管理自己的邮箱。管理员邮件操作和部署失败登记要求管理员权限及 CSRF。用普通账号、缺少令牌和越权收件人验证拒绝行为。 |
| 状态与数据 | 邮箱变更只有在验证码确认后生效。旧邮箱继续用于登录，业务邮件要求已验证。邮件入队和业务写入使用同一次持久化。发送前重新核对收件资格，重启后中断的发送标记为需确认。 |
| 计费与库存 | 易支付首次入账和人工充值入账后通知。重复回调沿用原流水。部署失败登记保留余额扣款和库存预留，继续交付或退款沿用现有处理。 |
| 执行能力 | 人工交付和 PVE 登记现有虚拟机共用开通通知。部署失败经管理员登记。邮件功能不需要在 PVE 或爱快安装客户端。 |
| 验证路径 | 运行 `npm run verify`、`npm run docs`、`npm run smoke`。实际环境验收时，在桌面和窄屏核对入口，并从管理员邮件页验证 SMTP 投递。 |


## 当前完整能力

- 双库持久化：SQLite / MySQL 8.0，会话持久化，SQLite 在线备份。
- 节点级基础设施：计算节点 CRUD、加密凭据、PVE 直连测试/网卡存储探测、IPAM、NAT 规则、爱快 4.0/Legacy。
- 节点级快照与备份：PVE 快照、vzdump、本地/PBS/NFS/CIFS 直写、S3/WebDAV/SFTP/FTP 本地暂存后节点直传、断点续传、恢复与销毁清理。
- 客户实例能力：电源、密码、扩容、救援、重装、noVNC、端口映射、安全组绑定与防火墙同步。
- 账户与运营包括 TOTP、实名认证（手工审核与四渠道适配）、工单 SLA、指派和内部备注。
- PVE 自动开通：持久化异步任务，按节点解析 PVE、网桥、IPAM、爱快 SSH NAT，失败可重试并在重启后恢复。
- 钱包余额支持自助退款。未交付且无节点资源的订单可全退，已交付的购买和续费按剩余有效期折算，关联实例确认销毁后自动入账。DDoS 以商品防护等级展示。
- 生命周期：到期停机、宽限期销毁、NAT/IP 释放、流量 80% 预警、100% 停机、账期恢复与日志。
- 自动续费：实例开启续费偏好后，到期前在续费窗口内从钱包扣款并延长一个账期（30 天）；余额不足、历史账单需人工核对或存在待核对变更时跳过并在实例上记录原因。
- PVE 直连、计算节点、IP 地址池、NAT、优惠码、系统配置和生命周期日志均复用现有组件。

