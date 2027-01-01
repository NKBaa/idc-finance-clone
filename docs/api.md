# API 接口文档

Base URL 为 `/api/v1`。请求和响应默认使用 UTF-8 JSON，易支付回调使用表单参数和纯文本响应。金额字段统一使用整数分，日期使用 ISO 8601 字符串。

## 鉴权

登录完成后返回会话用户与 `csrf`。服务器通过 `HttpOnly`、`SameSite=Strict` Cookie 保存会话。`customer` 和 `admin` 的写请求需要同时发送 `X-CSRF-Token`。浏览器前端已经自动处理 Cookie 和令牌。写请求携带 `Origin` 时需要匹配站点协议与主机。内网 HTTP 测试用 `IDC_SECURE_COOKIE=0`。HTTPS 部署用 `IDC_SECURE_COOKIE=1`，反代需保留站点 `Host`。

`guest` 接口不需要登录。`public` 接口可匿名读取。`customer` 接口需要登录并校验资源归属。`admin` 接口需要管理员角色。服务端会再次校验权限、库存、金额和对象归属。

全新部署的初始管理员首次登录必须修改密码。初始会话返回 `mustChangePassword: true`，且不包含账户资料、余额或转移码。待改密会话仅允许调用 `GET /session`、`POST /account/password` 和 `POST /logout`。两个写操作仍需 `X-CSRF-Token`。改密使用 `{ currentPassword, password }`，新密码必须为 12–128 字符。改密成功后撤销旧会话并返回正常的新会话。

登录可填写用户名或邮箱，优先读取 `account`，保留 `email` 作为旧客户端的兼容字段。注册和本人资料接口支持可选字段 `username`。用户名去除首尾空白、忽略大小写，长度 3–32 个字符，以英文字母或数字开头，其余字符可为英文字母、数字、下划线、点或连字符。重名及占用保留用户名 `admin` 返回 `409 CONFLICT`。旧账号可以继续用邮箱登录，再在资料中设置用户名。初始管理员的用户名固定为 `admin`。

## 通用响应

JSON 接口的成功响应为 `{ "data": ... }`。JSON 接口的错误响应为 `{ "error": { "code": "...", "message": "..." } }`。

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | 字段类型、长度、枚举或格式不符合要求 |
| 401 | `AUTH_REQUIRED` / `INVALID_CREDENTIALS` | 缺少会话或凭据错误 |
| 403 | `FORBIDDEN` / `CSRF_REQUIRED` | 角色、归属、来源或 CSRF 校验失败 |
| 403 | `PASSWORD_CHANGE_REQUIRED` | 当前会话须先修改初始密码 |
| 404 | `NOT_FOUND` | 资源不存在或当前用户不可见 |
| 405 | `METHOD_NOT_ALLOWED` | 路径存在但请求方法不支持 |
| 409 | `CONFLICT` / `OUT_OF_STOCK` / `INSUFFICIENT_FUNDS` / `QUOTE_CHANGED` / `UPGRADE_PRICE_NOT_CONFIGURED` / `NODE_BANDWIDTH_LIMIT_EXCEEDED` | 状态、幂等、库存、余额、报价、商品缺少单价或节点带宽上限冲突 |
| 413 | `BODY_LIMIT` | JSON 请求体超过 64 KiB |
| 415 | `CONTENT_TYPE` | 写请求不是 `application/json` |
| 429 | `RATE_LIMITED` | 注册、登录或提交登录验证码的请求频率过高 |
| 500 | `INTERNAL_ERROR` | 数据保存或服务端处理失败 |

## 公开接口

| 方法 | 路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| GET | `/session` | 无 | `Session` |
| GET | `/branding` | 无 | `Branding`（公开站点与品牌配置；含充值展示配置 `billingConfig` 与自动续费策略 `autoRenew: { enabled, daysBefore }`） |
| GET | `/availability-status` | 无 | `AvailabilityStatus`（可用性监控实时状态与开关结果） |
| POST | `/register` | `{ email, name, password, username? }` | 关闭登录邮箱验证时返回 `Session`，开启时返回 `{ requiresLogin: true }` |
| POST | `/login` | `{ account, password }`，`account` 为用户名或邮箱，也可使用兼容字段 `email` | `Session`、`LoginEmailChallenge` 或 `TotpChallenge` |
| POST | `/login/verification/confirm` | `{ challengeId, code }`，`code` 为六位数字字符串 | `Session` 或 `TotpChallenge` |
| POST | `/login/totp/confirm` | `{ challengeId, code }` | `Session` |
| POST | `/account/totp/setup` | `{}` | `{ secret, otpauth }` |
| POST | `/account/totp/enable` | `{ code }` | 用户 |
| POST | `/account/totp/disable` | `{ code }` | 用户 |
| GET | `/account/realname` | 无 | `RealnameStatus`（脱敏） |
| POST | `/account/realname` | `{ name, idNumber, type: id_card\|passport\|business }` | 待审核实名记录 |
| POST | `/account/realname/verify` | `{ name, idNumber, returnUrl? }` | 外部实名认证任务 |
| POST | `/account/realname/verify/query` | `{}` | 外部实名认证查询结果 |
| GET | `/products?kind=cloud\|dedicated` | 可选筛选 | 上架商品数组 |
| POST | `/quote` | `{ productId, months, quantity, config?, options?, image? }` | `Quote` |
| GET | `/notices` | 无 | 公告数组 |
| GET | `/notices/:id` | 路径 ID | 公告详情 |
| GET | `/help-docs` | 无 | `{ enabled, intro, showApiDocs, docsUrl, docs }`（公开帮助文档列表） |

## 客户接口

| 方法 | 路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| POST | `/logout` | `{}` | `{ ok: true }` |
| GET | `/dashboard` | 无 | 首页摘要 |
| GET | `/websites` | `instance?` | `{ websites, instances, accounts, agentVersion }`，当前账户的网站和实例。按实例 ID 筛选时返回该实例的回源 IP `originIp` |
| GET | `/websites/:id/root-certificate` | 本人已启用且在线的网站 ID | `{ pem, fingerprint }`，隔离网关本地根证书及指纹 |
| POST | `/websites/accounts` | `{ action: save/delete, id?, kind: dns/acme, provider?, name?, zone?, email?, agreed?, access?, secret? }`，DNS 支持 aliyun 和 cloudflare，ACME 支持 letsencrypt 和 zerossl | 当前用户的脱敏账户信息，更新时凭据留空沿用 |
| POST | `/websites/certificates` | `{ siteId, domain, generation?, mode, notes?, dnsId?, acmeId?, cert?, privateKey? }`，mode 为 auto、off、notes、dns、upload 或 self，批量关闭用 `{ mode: off, targets: [{ siteId, domain, generation? }] }` | `{ domain }` 或 `{ count }`。dns 通过 DNS-01 签发并在到期前 30 天续签，上传要求单域名 PEM 证书链及对应私钥，off 删除配置并关闭 HTTPS |
| GET | `/websites/:id/logs` | 已开启访问日志的网站 ID | `{ entries }`，最近最多 100 条记录，省略请求头和查询参数 |
| POST | `/websites` | `{ action, ids?, instanceId?, domains?, protocol?, port?, group?, notes?, appeal?, generation?, proxy?, policy?, httpOnlyDomains? }`。`create` 指定实例、1 至 5 个域名（生产使用正式域名，隔离使用 `.test`）、回源协议及端口，每台实例最多 3 个网站。网关 0.3.0 支持 `httpOnlyDomains` 暂时关闭指定域名的 HTTPS 并保留已有证书。`policy` 支持 `folder, index, rewriteFrom, rewriteTo, maxBodyMB, maxConcurrent, ports, balance, cors, username, password, hsts, realIp`。`edit` 和 `appeal` 指定单个网站，`start`、`stop`、`check`、`delete` 每次最多 100 个 | `{ ids }`，网关在后台同步 |
| GET | `/nav-counts` | 无 | 侧边栏角标：客户的待支付订单、未关闭工单、待审提现、待处理 IP 更换；管理员为全平台并含待审核实名 |
| GET | `/account` | 无 | 当前用户（含可选功能开关 `features`） |
| PATCH | `/account` | `name? username? email? emailNotifications? currentPassword? organization? country? address? telegram?` | 更新后的用户 |
| GET | `/account/email` | 无 | `{ enabled, configured, loginEmailVerification }`，SMTP 启用、配置和全站登录验证状态 |
| POST | `/account/email/verification/request` | `{ email, currentPassword }` | `{ resendAfter }`，向目标邮箱发送验证码 |
| POST | `/account/email/verification/confirm` | `{ email, code }` | 已验证的用户 |
| POST | `/account/password` | `{ currentPassword, password }` | 新会话 |
| GET | `/orders` | 无 | 当前用户服务订单与充值订单 |
| GET | `/orders/:id` | 路径 ID | 服务订单详情（含退款资格、预估金额与进度）或充值订单详情 |
| POST | `/orders` | `{ productId, months, quantity, image, config?, options?, quoteKey?, hostname?, initialPassword?, autoRenew?, deferPayment?, requestId }` | 待交付或待支付订单 |
| POST | `/orders/:id/pay` | `{}` | 已支付订单。配置升降级单通过此接口支付正差价，零差价或降配单确认后执行；降配差价在应用成功后退回钱包。硬件变更会正常关机、应用配置并恢复原开机状态，仅流量额度变更无需重启。重复支付不会再次扣款；节点未确认配置或开机时保留订单与待核对标记，返回 `INSTANCE_BILLING_RECONCILIATION_REQUIRED`，由管理员核对后结算。 |
| POST | `/orders/:id/cancel` | `{}` | 已取消订单 |
| POST | `/orders/:id/refund` | `{ quoteKey? }` | `Order` 含退款状态。比例退款须携带订单详情返回的 `refundQuote.key` |
| GET | `/instances/:id/termination` | 路径 ID | `{ eligible, reason? }`；符合条件时返回 `{ eligible, kind, amount, instanceIds, entries, key }`，用于确认单台实例自助删除的按剩余服务期退款报价 |
| POST | `/instances/:id/termination` | `{ quoteKey }` | `Order` 含退款状态。确认后异步停机并销毁实例；节点确认销毁后按剩余服务期退款至钱包。仅本地钱包购买、未开启销毁保护且无待处理操作的实例支持 |
| GET | `/instances?kind=cloud\|dedicated` | 可选筛选 | 当前用户实例 |
| GET | `/instances/power-status` | 无 | 当前用户可操作的 PVE 云实例电源状态 `{ id, powerStatus: 'running' \| 'stopped' \| null }[]`，无法核实时返回 `null` |
| GET | `/instances/:id` | 路径 ID | `InstanceDetail`（含最近 50 条可见活动、活动总数 `activityTotal`、购买订单链接权限、自动购流触发比例 `autoTrafficThreshold`）。已从台账移除的实例返回 404。 |
| GET | `/instances/:id/activity` | 可选 `page`（默认 1）、`pageSize`（1–50，默认 5） | `{ activity, pagination: { page, pageSize, total } }`，按时间倒序返回当前用户可见的实例日志，超出末页时返回末页。 |
| GET | `/instances/:id/metrics` | `?timeframe=hour|day|week|month|year` | `{ timeframe, source, live, points }`（PVE RRD 监控曲线与实时资源状态） |
| PATCH | `/instances/:id` | `{ name?, remark?, autoRenew?, autoTrafficPurchase?, autoTrafficPackageGB?, autoTrafficCycleLimitCents? }` | 更新后的实例。自动购流需设置购买包大小（GB）和周期消费上限（分），流量达到触发比例（默认 80%，可配置 `LIFECYCLE_TRAFFIC_WARN_RATIO`）后按流量升级单价从钱包一次性扣款并只扩展当前周期配额。 |
| POST | `/instances/:id/renew` | `{ months, requestId }` | `{ order, instance }`。已停用的历史供应商实例须人工处理 |
| POST | `/instances/:id/power` | `{ action: start\|stop\|reboot }` | `Instance` |
| POST | `/instances/:id/vnc` | `{}` | `{ token, wsUrl, expiresIn }` |
| POST | `/instances/:id/password` | `{ password }` | `Instance`，`passwordMethod` 标记来宾代理或待验证的 Cloud-Init 写入 |
| GET | `/instances/:id/credentials` | 无 | `{ username, password }`（客户查看本人实例初始/最新密码） |
| POST | `/instances/:id/resize-disk` | `{ sizeGB, requestId?, restartConfirmed?, maxChargeCents?, monthlyDelta? }` | 返回 `Instance`，客户自助扩容另含 `order, chargedCents, monthlyDelta`。按实例的 `addonPrices.dataDisk × 新增 GB / 100` 四舍五入到分，最低 1 分。单价未配置或为零时不可自助扩容。固定期限按剩余周期折算并增加续费月价，无限期一次性收费。可传入扣款上限与预期月费增量（分），价格不符时拒绝提交。管理员代操作不扣客户余额。确认重启后，运行中实例重启，关机实例开机。返回 `restartStatus`（`restarted`、`started`、`unknown` 或 `failed`）。 |
| POST | `/instances/:id/data-disk` | `{ sizeGB, requestId?, restartConfirmed? }` | `{ instance, order, chargedCents, monthlyDelta, action, disk, restartStatus? }`。重启行为同系统盘。按 100 GB 档新增或扩容数据盘，购买实例与认领实例均可使用。关联商品的固定期限实例按剩余周期折算，并调整续费月价。无限期或未关联商品的认领实例按档一次性收费。 |
| POST | `/instances/:id/rescue` | `{ mode: enter\|exit }` | `Instance` |
| POST | `/instances/:id/reinstall` | `{ image?, password?, sshKeyId? }` | `Instance`，未缓存云端模板时返回 `{ queued, job, instance }` 并在后台下载后继续重装，仅支持声明安全重装能力的驱动 |
| GET | `/instances/:id/nat-rules` | 无 | `{ maxRules, rules }`（上限为 `null` 表示未配置，为 `0` 表示不限） |
| POST | `/instances/:id/nat-rules` | `{ publicPort?, privatePort?, privateIp?, protocol? }` | `NatRule` |
| DELETE | `/instances/:id/nat-rules/:ruleId` | 路径 ruleId | `{ id }` |
| POST | `/instances/:id/ipv4` | `{ count? }` | `{ instance, added, chargedCents, powerStatus }`。仅独立公网模式允许，从节点公网池自动分配并写入 Cloud-Init。变更后电源状态为 `running`、`stopped` 或 `null`（无法确认）。 |
| POST | `/instances/:id/ipv6` | `{ count? }` | `{ instance, added, chargedCents, powerStatus }`。从节点 IPv6 地址库自动分配并配置 PVE 双网卡/Cloud-Init。`powerStatus` 与 IPv4 接口相同。 |
| DELETE | `/instances/:id/ipv6?address=` | 查询参数 `address?` | `{ instance, removed, refundCents, powerStatus, restartRequired, alreadyRemoved? }`。传入 `address` 时仅移除该 IPv6，省略时兼容旧客户端并移除全部。运行中实例自动关机，移除完成后自动开机；已关闭实例保持关闭。仅释放选中地址并退回可核对的剩余费用。其余重试、电源与快照语义不变。 |
| GET | `/instances/:id/network-bandwidth` | 无 | `{ totalMbps, nics: [{ slot, bandwidthMbps, currentMbps }] }`。依据 PVE 中的网关、DNS、DHCP/SLAAC 和公网地址识别参与套餐限速的网卡。纯内网通信网卡不计入。PVE 无网卡地址配置时沿用现有分配规则。当前限速不符合套餐时，预填值改为均分。 |
| PATCH | `/instances/:id/network-bandwidth` | `{ allocation: { net0: 60, net1: 40 } }` | `{ totalMbps, allocation }`。实例所有者提交全部参与限速的网卡（单位 Mbps，最小 0.001，最多三位小数）；纯内网网卡不能提交，且重新下发限速时会清除其旧限速。合计不得超过套餐带宽。要求套餐含正数带宽且至少两块外网/NAT 网卡；不限 NAT/独立公网模式。 |
| POST | `/instances/:id/network-mode` | `{ networkMode: 'dedicated' }` | `{ instance, releasedNatRules }`（需商品允许切换，自动分配独立 IPv4、切换网桥并清理 NAT） |
| POST | `/instances/:id/traffic-packages` | `{ packageGB, totalCents, resetAt, requestId }` | `{ instance, order }`。购买 1–10000 GB 本周期流量包，核对金额（分）和重置时间后从钱包一次扣款。无需重启，重置时清零。 |
| GET | `/instances/:id/upgrade-options` | 无 | `{ current, options, currentMonthlyPrice, expiresAt }`（获取当前实例可用升降级规格选项） |
| POST | `/instances/:id/upgrade/quote` | `{ cpu?, memory?, bandwidth?, traffic? }` | `UpgradeQuote`（计算实时月费及折算差价/退款） |
| POST | `/instances/:id/upgrade` | `{ cpu?, memory?, bandwidth?, traffic?, requestId? }` | `{ instance, order, quote }`。仅创建待支付差价单，不扣款或修改实例。报价有效期由 `UNPAID_ORDER_LOCK_MINUTES` 控制；每实例仅一张有效待支付配置升降级单。正差价为应付金额，降配订单 `total` 为 0，退款金额见 `upgradeQuote.proratedCents` 的绝对值。付款时重新检查归属、规格、有效期与节点容量，实例基线已变化须取消重下；取消和超时不归还商品库存。 |
| GET | `/instances/:id/security-groups` | 无 | 实例所有者的可选安全组 `{ id, name }[]` |
| POST | `/instances/:id/security-group` | `{ groupId }`，传 `null` 解除绑定 | `Instance`，绑定后立即下发；按 `firewallSyncStatus` 区分成功或待重试 |
| POST | `/instances/:id/firewall/sync` | `{}` | 同步后的 `Instance` |
| GET | `/instances/:id/snapshots` | 无 | `{ snapshots }`，合并 PVE 实际快照与本地记录 |
| POST | `/instances/:id/snapshots` | `{ name, description?, vmstate? }` | `Snapshot` |
| POST | `/instances/:id/snapshots/:snapName/rollback` | `{}` | `{ name, rolledBack }` |
| DELETE | `/instances/:id/snapshots/:snapName` | 路径 snapName | `{ name, deleted }` |
| GET | `/instances/:id/backups` | 无 | `{ backups }`，含断点进度 |
| POST | `/instances/:id/backups` | `{ name? }` | `{ backup, job }`，按节点配置排队 |
| POST | `/instances/:id/backups/:backupId/pause` | `{}` | `{ backup }`，强制停止正在上传的副本并保留暂存卷和断点 |
| POST | `/instances/:id/backups/:backupId/retry` | `{}` | `{ backup, job }`，重试失败任务或继续已暂停的上传 |
| POST | `/instances/:id/backups/:backupId/restore` | `{}` | `{ backup, job }` |
| DELETE | `/instances/:id/backups/:backupId` | 路径 backupId | `{ backup, job }`，同步清理本地和云端 |
| GET | `/instances/:id/tasks` | 可选 `includeBackups=1`、`page`、`pageSize` | 默认返回最近 30 条 `tasks`。传入任一分页参数，按任务 ID 倒序返回当前页 `tasks`、`pagination`（规则同实例日志）及所有活跃任务 `activeTasks`。启用 `includeBackups` 时额外返回 `{ backups, maxBackups, storageMode }`，未分页时还会将全部活跃任务纳入 `tasks`。 |
| POST | `/instances/:id/tasks/:jobId/cancel` | `{}` | `{ task }`，取消尚未执行的排队任务 |
| GET | `/wallet` | 无 | 余额、账单和提现记录 |
| GET | `/wallet/recharge-options` | 无 | `RechargeOptions` |
| GET | `/wallet/recharges` | 无 | 本人 `RechargeOrder[]` |
| GET | `/wallet/recharges/:id` | 路径 ID | 本人 `RechargeOrder` |
| POST | `/wallet/recharges` | `{ amount, channel, requestId }` | `{ order: RechargeOrder, checkoutUrl }` |
| POST | `/wallet/recharges/:id/checkout` | `{}` | `{ order: RechargeOrder, checkoutUrl }` |
| POST | `/wallet/withdrawals` | `{ amount, destination, requestId }` | 待处理提现 |
| GET | `/logbook` | 无 | 当前用户审计日志 |
| GET | `/tickets` | 无 | 当前用户工单 |
| POST | `/tickets` | `{ title, category, content, instanceId?, priority? }`，`priority` 为 `low\|normal\|high\|urgent` | 工单 |
| GET | `/tickets/:id` | 路径 ID | 工单详情 |
| POST | `/tickets/:id/replies` | `{ content }` | 工单 |
| POST | `/tickets/:id/close` | `{}` | 已关闭工单 |
| GET | `/security/groups` | 无 | 安全组数组 |
| POST | `/security/groups` | `{ name, description? }` | 安全组 |
| GET | `/security/groups/:id` | 路径 ID | 安全组详情 |
| PATCH | `/security/groups/:id` | `{ name?, description?, rules? }` | 安全组，提交规则后附 `firewallSync: { synced, failed }` |
| DELETE | `/security/groups/:id` | 路径 ID | `{ id }` |
| GET | `/security/ssh-keys` | 无 | SSH 密钥数组 |
| POST | `/security/ssh-keys` | `{ name, publicKey }` | SSH 密钥 |
| DELETE | `/security/ssh-keys/:id` | 路径 ID | `{ id }` |
| GET | `/transfers` | 无 | `{ code, transfers, availableInstances }` |
| POST | `/transfers` | `{ instanceId, code, confirmRebuild: true }` | 待处理的重建转移 |
| POST | `/transfers/:id/decision` | `{ action: accept\|reject\|cancel, confirmRebuild? }`，接收时须传 `confirmRebuild: true` | 接收后返回 `processing`，可通过 `/transfers` 查询阶段与最终结果 |
| GET | `/ip-changes` | 无 | 当前用户 `IpChange[]`，附 `orderAccessible` |
| POST | `/ip-changes` | `{ instanceId, requestId }` | 待处理 IP 更换申请 |
| GET | `/operations-notices?state=all\|pending\|acknowledged` | 可选筛选，默认 `all` | 当前会话可见且未撤回的 `OperationsNotice[]` |
| POST | `/operations-notices/:id/acknowledge` | `{}` | `{ id, acknowledgedAt }`，重复确认保留首次时间 |

## 管理员接口

爱快 WAN 口探测使用 `nodeId` 读取既有节点的设置和已保存凭据。`proxyViaSsh: true` 时，`endpoint` 填 PVE 主机可达的爱快地址，`ssh` 可覆盖 `{ enabled, host, port, username, authType, hostKeyFingerprint }`，`sshAuth` 可提供 `{ password }` 或 `{ privateKey, passphrase? }`。新节点探测需提交完整的 SSH 设置与凭据。保存节点时使用 `ikuai.proxyViaSsh` 保存开关。

| 方法 | 路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| GET | `/admin/coupons` | 无 | `{ coupons }` |
| POST | `/admin/coupons` | `CouponInput` | 优惠码 |
| PATCH | `/admin/coupons/:id` | `Partial<CouponInput>` | 优惠码 |
| DELETE | `/admin/coupons/:id` | 路径 ID | `{ id }` |
| GET | `/admin/products` | 无 | 含普通下架商品，不含强制删除后归档的商品 |
| GET | `/admin/product-template-options` | `?nodeId=` | `{ templates, managed }`（读取节点已绑定的云端模板选项，商品编辑使用的逻辑模板列表） |
| POST | `/admin/products` | `ProductInput` | 商品 |
| PATCH | `/admin/products/:id` | `ProductInput` 的部分字段及 `expectedRevision?` | 商品。仅提交 `active: false` 可下架，提交 `active: true` 可重新上架（会重新校验节点、资源与镜像配置）；均可带 `expectedRevision`，已有订单和实例会保留。历史上游商品不能重新上架 |
| DELETE | `/admin/products/:id` | 路径 ID，`?force=1` 可强制删除已下架商品 | `{ id }`。无关联记录时直接删除。有订单、实例或仍在执行的管理员创建任务时，普通删除返回 `409 PRODUCT_IN_USE`。强制删除仅允许已下架商品，会从商品目录移除商品并保留已有订单、实例和账务记录 |
| POST | `/admin/products/import` | `{ products: ProductInput[], mode?: create\|upsert }` | `{ created, updated, count, products }`，JSON 批量导入商品 |
| GET | `/admin/orders` | 无 | 全平台服务订单 |
| GET | `/admin/orders/:id` | 路径 ID | 管理员开通订单、模板准备进度和已交付实例 |
| GET | `/admin/identity` | 无 | `IdentityProviderStatus` |
| GET | `/admin/lifecycle-logs` | 无 | 生命周期日志 |
| GET | `/admin/log-cleanup` | `?keepDays=30&nodeId=&includeFailed=false` | 返回筛选条件、截点 `before`、节点选项，以及各类别的 `id`、`count`、`revision` |
| POST | `/admin/log-cleanup` | `{ category, keepDays, nodeId, includeFailed, before, revision, confirm: true }` | 按预览条件清理一个类别并返回 `{ deleted }`。预览过期或记录发生变化时返回 `409` |
| POST | `/admin/orders/:id/decision` | `{ action: fulfill\|refund\|cancel }` | 订单。管理员开通订单无活跃开通任务或遗留节点资源时可用 `cancel` 释放预留库存。 |
| POST | `/admin/orders/:id/manual-ddos-refund` | `{ amount, note, requestId }` | 将管理员核定的历史防护费用退入原客户钱包，并关联原账单 |
| POST | `/admin/orders/:id/reconcile-hardware` | `{ confirmed: true }` | 有实例管理权限的管理员可核对并结算待处理的规格或数据盘订单。已支付的规格变更若未写入节点，仅在相关配置仍与变更前一致时继续下发；不覆盖节点上另行修改过的配置。 |
| POST | `/admin/orders/:id/deployment-failure` | `{}` | 保留为待交付并登记部署失败的订单 |
| GET | `/admin/compute-nodes` | `?view=metrics` 可选 | 默认返回 `{ nodes, bindings, vmPreferencePreset }`。`view=metrics` 返回 `{ nodes }`，每个节点包含看板所需的基本字段、`metricsSupported` 和 `configVersion`。 |
| POST | `/admin/compute-nodes` | `ComputeNodeInput` | 节点 |
| PATCH | `/admin/compute-nodes/:id` | `Partial<ComputeNodeInput>` | 节点 |
| DELETE | `/admin/compute-nodes/:id` | 路径 ID | `{ id }` |
| POST | `/admin/compute-nodes/:id/test` | `{}` | `NodeTestResult` |
| GET | `/admin/compute-nodes/:id/components` | 无 | `NodeComponentsStatus`（节点组件运行状态、缺失检查与任务列表） |
| POST | `/admin/compute-nodes/:id/gateways/:gatewayId/upgrade` | `{}` | `{ job }` 或 `{ upToDate: true, job: null, version }`。管理员提交已部署网关升级，重复提交返回同一活动任务。后台核验节点、虚拟机身份与网络，升级失败后恢复旧程序并核对 Caddy 服务及运行配置。 |
| DELETE | `/admin/compute-nodes/:id/components/:componentId` | `idc-web-gateway-image` 删除模板，`idc-web-gateway?gatewayId=<id>` 删除已登记网关 | `{ job }`，后台执行。删除网关前核验虚拟机身份，阻止删除关联网站的网关，确认虚拟机移除后清除登记并释放预留地址。 |
| GET | `/admin/compute-nodes/:id/images` | 无 | `{ images, storages, sshEnabled, warnings }`（当前节点存储中的 ISO 与模板源文件） |
| POST | `/admin/compute-nodes/:id/images` | `{ url, filename?, storage? }` | `{ job }`（由节点下载公网 HTTPS 镜像，ISO 必须指定存储） |
| DELETE | `/admin/compute-nodes/:id/images` | 查询参数 `group, filename, storage?`，使用列表返回值 | `{ deleted, filename }`（删除镜像文件，校验救援设置及虚拟机引用） |
| GET | `/admin/compute-nodes/:id/jobs` | 无 | `{ jobs }`（镜像下载、组件安装、网关升级与模板导入实时进度） |
| DELETE | `/admin/compute-nodes/:id/jobs` | 无 | `{ deleted }`（清理当前节点已结束的下载与导入任务记录） |
| POST | `/admin/compute-nodes/:id/components/install` | `{ componentId, customUrl?, filename?, kind?, applyToNode?, async? }` | `{ job }` 或 `{ result }`。网关模板下载使用 `componentId=idc-web-gateway-image`，始终异步下载固定版本至节点并校验大小及 SHA-256。网关部署继续使用 `componentId=idc-web-gateway`，另传 `isolated=true, sha256, network`。 |
| POST | `/admin/compute-nodes/:id/rescue-iso` | `{ osType: linux|windows, volid }` | `ComputeNode`（立即启用节点上已就绪的 Linux / Windows PE 救援 ISO） |
| POST | `/admin/compute-nodes/:id/templates/bind` | `{ vmid, alias?, asDefault? }` | `ComputeNode`（将 PVE 已有模板绑定到节点模板映射） |
| POST | `/admin/compute-nodes/:id/templates/unbind` | `{ vmid?, alias? }` | `ComputeNode`（解除节点的模板映射或默认模板标记） |
| POST | `/admin/compute-nodes/:id/templates/bind-cloud` | `{ key, bindingAlias?, previousKey? }` | `{ binding, job? }`（绑定或改名。自定义名称为 1–80 字符。可传旧的 `previousKey` 校验绑定版本。同版本改名只更新名称。Linux 模板首次绑定或切换版本且节点具备可信 SSH 时返回自动下载任务。Windows 模板在开通时按所选版本下载。） |
| POST | `/admin/compute-nodes/:id/templates/unbind-cloud` | `{ alias, key }` | `{ ok }`（解除节点级云端模板绑定；不删除节点已有缓存） |
| POST | `/admin/compute-nodes/:id/templates/prefetch` | `{ alias, key }` | `{ job }`（使用当前绑定名称手动下载。适用于旧绑定、补配 SSH 或重试） |
| GET | `/admin/compute-nodes/:id/github-templates?repo=&branch=` | `?repo=&branch=` | `GitHubTemplateCatalog`（读取 GitHub 仓库 `templates.json` 与 Release 模板资产） |
| POST | `/admin/compute-nodes/:id/templates/import-github` | `{ url, filename?, alias?, vmid?, asDefault?, ostype?, async? }` | `{ job }` 或 `{ result }`（节点通过 SSH 断点下载模板并还原/转换为 PVE 模板且自动绑定） |
| GET | `/admin/compute-nodes/metrics` | `?nodeId=`，可选 `&view=network` | `{ nodeId, enabled, metricsSupported, configVersion, status?, storage?, storageUnavailable?, network?, sampledAt? }`。返回单个 PVE 或模拟节点的实时指标。SSH 仍在采集时返回 `network.status=pending`，追加 `view=network` 可单独等待带宽结果。首次采样为 `waiting`，采集失败为 `unavailable`。`network` 按未断开的物理网口汇总入口、出口速率 `rxMbps/txMbps` 和总带宽 `totalInMbps/totalMbps`（Mbps）。部分网口缺少读数时返回 `partial`，受影响方向标记 `rxPartial` 或 `txPartial`，速率仅合计有效读数（全缺时为 `null`），该方向总带宽为 `null`。停用或不支持采集的节点仅返回基本状态。样本的 `configVersion` 应与节点列表中的值一致。采集中配置变更返回 `409 NODE_METRICS_CONFIG_CHANGED`。存储池采集失败时返回 `storageUnavailable: true`，其余指标仍可更新。存储用量缺失时以 `null` 表示。宿主机状态没有可用指标时返回 `502 NODE_STATUS_UNAVAILABLE`。 |
| GET | `/admin/compute-nodes/:id/control` | `?live=1` 可选 | `NodeHostControl`（含 `network.status` 与物理网口 `network.interfaces`：`name`、`link`、`rxMbps`、`txMbps`、`totalMbps`、`totalInMbps`） |
| POST | `/admin/compute-nodes/:id/control` | `{ action, async? }` | `{ job }` 或 `{ result }`（宿主机重启、关机、刷新 APT、升级 PVE、重启服务） |
| PATCH | `/admin/compute-nodes/:id/network-interfaces/:iface/bandwidth` | `{ totalMbps?: number\|null, totalInMbps?: number\|null }` | `{ name, totalMbps, totalInMbps }`（设置单个物理网口的出口/入口总带宽，仅用于占用率显示，不修改网卡限速；入口 `null` 继承出口） |
| PATCH | `/admin/compute-nodes/:id/bandwidth-total` | `{ totalMbps?, totalInMbps? }` | **旧版兼容接口**。全节点值只在检测到恰好一个物理网卡且没有逐网口配置时沿用；多网卡请用逐网口接口。 |
| POST | `/admin/compute-nodes/ikuai/wan-interfaces` | `{ endpoint, authMethod?, mode?, username?, password?, apiToken?, tlsInsecure?, nodeId?, proxyViaSsh?, ssh?, sshAuth? }` | `{ interfaces: [{ name, enabled, address, publicAddress?, gateway }] }`，读取 WAN 口以便选择线路。向导用选定线路的公网 IPv4 填充公网入口，保留手填值。`authMethod` 接受 `token` 或 `password`，也接受旧字段 `mode` 的 `v4` 或 `legacy`。 |
| GET | `/admin/pve/vms/:nodeId/:vmid/resource-limits` | 路径 nodeId, vmid | `{ nics: [{ slot, bandwidthMbps }], cpuUnits, cpuLimit, planBandwidthMbps?, planRequired?, sources }`，返回 CPU 和可限速的外网/NAT 网卡；纯内网网卡不参与套餐带宽。有关联实例时一并返回实例的套餐带宽。`sources` 提供各项配置来源，网卡限速为 0 表示不限。 |
| PATCH | `/admin/pve/vms/:nodeId/:vmid/resource-limits` | `{ nics?: [{ slot, bandwidthMbps }], bandwidthMbps?, planBandwidthMbps?, exceedPlan?, cpuUnits?, cpuLimit? }` | 返回格式同 GET。可按参与限速的网卡设置限速（Mbps，0 表示不限，最多三位小数），也可用 `bandwidthMbps` 对所有参与限速网卡设置相同值。修改 `planBandwidthMbps` 会同步关联实例的套餐带宽，并为未明确设置限速的网卡沿用有效分配或重新均分；纯内网网卡不设置限速并清除旧限速。套餐带宽大于 0 时，参与限速的各网卡限速须大于 0 且合计不得超出套餐。管理员显式提交 `exceedPlan: true` 可解除本次保存的约束。CPU 权重为 1–10000，CPU 性能上限为 0–128 核、最多两位小数，0 表示不限。变更无需重启。 |
| POST | `/admin/compute-nodes/ssh/host-key` | `{ host, port? }` | `{ fingerprint }`，只完成 SSH 握手读取宿主机公钥指纹（`SHA256:...`），不发送用户名或凭据，用于新建节点时填写主机指纹 |
| POST | `/admin/compute-nodes/:id/ssh/test` | `{}` | SSH、Python、pvesm 可用性 |
| POST | `/admin/compute-nodes/:id/backup-storage/test` | `{}` | 节点备份存储测试 |
| POST | `/admin/compute-nodes/backup-storage/test-config` | `ComputeNodeBackupDraft` | 测试向导中的云存储配置，不保存 |
| POST | `/admin/compute-nodes/:id/backup-storage/sync` | `{}` | 注册或更新 PVE PBS/NFS/CIFS 存储 |
| GET | `/admin/backups` | 无 | 全部实例备份任务与进度 |
| POST | `/admin/backups/:id/pause` | `{}` | `{ backup }`，强制停止正在上传的副本并保留暂存卷和断点 |
| POST | `/admin/backups/:id/retry` | `{}` | `{ backup, job }`，重试失败任务或继续已暂停的上传 |
| DELETE | `/admin/backups/:id` | 路径 id | `{ backup, job }`，同步清理本地和云端 |
| POST | `/admin/compute-nodes/discover` | `ComputeNodeProbeInput`（可选 `nodeId`，支持 `pve.proxyViaSsh` 和节点 SSH 配置） | `NodeDiscovery`（使用向导中的配置临时探测网桥、存储与宿主机配置） |
| POST | `/admin/compute-nodes/:id/discover` | `{ applyCapacity? }` | `NodeDiscovery`，含真实网桥、存储与可选容量同步 |
| GET | `/admin/network-bindings` | 无 | `{ bindings, nodes }` |
| PUT | `/admin/network-bindings` | `NetworkBindingInput` | 网卡绑定 |
| DELETE | `/admin/network-bindings/:nodeId` | 路径 nodeId | `{ nodeId }` |
| GET | `/admin/capacity` | 无 | `NodeCapacity[]` |
| GET | `/admin/ip-addresses` | `?pool=public\|nat&node=` | `{ addresses, nodes }` |
| POST | `/admin/ip-addresses` | `{ nodeId, poolType, addresses, gateway?, prefix?, bridgeOverride? }` | 新地址 |
| POST | `/admin/ip-addresses/:id/recover-gateway` | `{ reservation }`，地址的网关预留标识 | `{ id, vmid }`，核验并接管已部署的网关 |
| POST | `/admin/ip-addresses/:id/release-gateway` | `{ reservation }`，地址的网关预留标识 | 确认网关虚拟机已移除后返回释放的地址 |
| PATCH | `/admin/ip-addresses/:id` | `Partial<IpAddressInput>` | 地址 |
| POST | `/admin/ip-addresses/batch-delete` | `{ ids: string[] }` | `{ deleted, deletedIds, skipped, count }`，批量删除地址，一次最多 1000 个。`deletedIds` 为实际删除的地址 ID。已预留、已分配、冷却中和已停用的地址跳过并计入 `skipped` |
| DELETE | `/admin/ip-addresses/:id` | 路径 ID | `{ id }` |
| GET | `/admin/nat-rules` | 无 | `{ rules }` |
| POST | `/admin/nat-rules` | `NatRuleInput` | NAT 规则 |
| DELETE | `/admin/nat-rules/:id` | 路径 ID | `{ id }` |
| GET | `/admin/pve/direct-status` | 无 | `PveDirectStatus`，含节点与 VM 清单 |
| GET | `/admin/pve/inventory` | 无 | 跨 PVE 节点直连扫描 `{ nodes, vms }`。`canReassignUser` 表示可转移，`canRevokeOwnership` 表示可撤销归属，以 `userId`、`instanceId` 调用对应接口。撤销后显示为未认领，保留 IP 和销毁保护；`deletionLockTargetId` 用于调整其销毁保护。模板、基础设施与未认领项不支持转移或撤销归属。 |
| GET | `/admin/pve/create-options` | `?nodeId=` | 节点的 VMID 建议值、存储、网桥、ISO、本地 `templates` 和云端 `cloudTemplates`（`key, name, alias, tag, cached, available`）。已登记节点还返回可选 `ipAddresses`（`id, ip, prefix, poolType`）。 |
| GET | `/admin/pve/checkout-options` | 可选 `?userId=` | 可开通的商品、归属用户及当前管理员的安全组。指定用户时只返回该用户的安全组。 |
| POST | `/admin/pve/checkout` | `{ userId, expiryMode, productId, months, quantity, image, config?, options?, quoteKey, hostname?, initialPassword?, requestId }` | 以购买配置创建免扣款订单并立即排队，最多 10 台。有效期可选 `fixed`（1～36 月）或 `permanent`（报价按 1 月，交付为无限期）。 |
| POST | `/admin/pve/vms` | `{ nodeId, mode, vmid, name, ... }`。自定义模式提交 `cores, memoryMB, diskGB, storage, bridge?, iso?, osType?, bios?, machine?, cpuType?, netModel?, tpm?`。模板模式提交 `templateVmid` 或 `cloudTemplateKey`，可覆盖核心、内存、系统盘及存储。云端模板可留空 `vmid`。其他参数见下文。 | `{ job }` |
| GET | `/admin/pve/vms/:nodeId/:vmid` | 可选 `timeframe=hour\|day\|week\|month\|year` | `VmDetail`（实时 PVE 状态、硬件配置、结构化 `networkInterfaces` 和 `disks`、绑定实例详情。无绑定实例且指定时间范围时返回 PVE 历史采样 `metrics`。`capabilities.serial` 表示是否显示串口终端入口） |
| POST | `/admin/pve/vms/:nodeId/:vmid/vnc` | 无 | `{ token, wsUrl, expiresIn }`（直接打开未认领 VM 的 VNC 控制台） |
| POST | `/admin/pve/vms/:nodeId/:vmid/password` | `{ password, username? }` | `{ vmid, method }`（未认领 VM 重置密码） |
| POST | `/admin/pve/vms/:nodeId/:vmid/resize-disk` | `{ sizeGB }` | `{ vmid, sizeGB }`（未认领 VM 扩容磁盘） |
| POST | `/admin/pve/vms/:nodeId/:vmid/rescue` | `{ mode }` | `{ vmid, mode }`（未认领 VM 救援模式） |
| POST | `/admin/pve/vms/:nodeId/:vmid/reinstall` | `{ image? }` | `{ vmid, reinstalled }`（未认领 VM 重装系统） |
| GET | `/admin/pve/vms/:nodeId/:vmid/snapshots` | 无 | `{ snapshots }`（未认领 VM 快照列表） |
| POST | `/admin/pve/vms/:nodeId/:vmid/snapshots` | `{ name, description?, vmstate? }` | `Snapshot`（未认领 VM 创建快照） |
| POST | `/admin/pve/vms/:nodeId/:vmid/snapshots/:snapName/rollback` | 无 | `{ rolledBack }`（未认领 VM 快照回滚） |
| DELETE | `/admin/pve/vms/:nodeId/:vmid/snapshots/:snapName` | 无 | `{ deleted }`（未认领 VM 删除快照） |
| POST | `/admin/pve/vms/:nodeId/:vmid/power` | `{ action }` | `{ vmid, status }`（管理员直接对 PVE VM 执行启停/重启） |
| DELETE | `/admin/pve/vms/:nodeId/:vmid` | 路径 nodeId, vmid，可选查询参数 `templateOnly=1`、`forcePendingChanges=1` | `{ nodeId, vmid, deleted, instanceId }`（销毁虚拟机并清理关联实例、NAT 与 IP。已关联实例存在待核对计费或网络变更时，管理员指定 `forcePendingChanges=1` 可放弃待核对变更并继续销毁。模板模式额外校验模板状态和实例、基础设施关联，删除成功后清理节点镜像映射及默认模板引用） |
| POST | `/admin/pve/vms/batch-delete` | `{ targets: [{ nodeId, vmid }] }` | `{ count, results }`（批量销毁虚拟机） |
| GET | `/admin/pve/claim-options` | `?nodeId=&vmid=` | `{ ikuaiConfigured, addresses, dnatRules, detectedSpecs }`（读取爱快在线 IP、NAT 规则，以及 PVE 识别的规格、网卡和网络模式） |
| GET | `/admin/infra-vms` | 无 | `InfraVm[]`（已认领的基础设施虚拟机列表，如爱快软路由/网关等） |
| GET | `/admin/infra-vms/:id` | 路径 id | `InfraVm`，含当前 `syncToNode` 状态 |
| PATCH | `/admin/infra-vms/:id` | `{ name?, role?, managementIp?, managementUrl?, boundNodeId?, notes?, protected?, syncToNode? }` | 更新后的 `InfraVm`。同步爱快地址时使用管理后台地址，未配置时可使用第一个管理 IP；改绑会清理旧节点的虚拟机关联。 |
| DELETE | `/admin/infra-vms/:id` | 路径 id | `{ id, deleted: true }`（解除基础设施认领与销毁保护，清理节点上的虚拟机关联） |
| POST | `/admin/pve/claim` | `{ claimType?: instance\|infra, nodeId?, vmid, currentPassword?, expiryMode?: fixed\|unlimited, months?, ikuaiRuleIds?, managementUrl?, ... }` | `{ instance?, order?, natRule?, natRules?, natJobId?, infra? }`。认领业务实例会占用地址池内匹配的 IPv4 和 IPv6。基础设施的管理入口省略协议时使用 `http://`，带端口的 IPv6 需加方括号。 |
| POST | `/admin/orders/:id/pve-provision` | `{ nodeId?, importFrom?, ipconfig0? }`，按节点解析 PVE 驱动并创建持久化异步任务；已交付资源不会重复创建，取消后的未执行资源可以继续排队 | `{ order, jobs }` |
| GET | `/admin/instances` | 无 | `AdminInstance[]` |
| GET | `/admin/websites` | `instance?` | `{ websites, instances, gateways, settings, accounts, agentVersion }`，按实例 ID 筛选网站和实例时返回回源 IP `originIp`，网关和审核配置为全平台数据 |
| GET | `/admin/websites/:id/root-certificate` | 已启用且在线的网站 ID | `{ pem, fingerprint }`，隔离网关本地根证书及指纹 |
| POST | `/admin/websites/accounts` | 同客户服务账户操作 | 管理员本人的脱敏账户信息 |
| POST | `/admin/websites/certificates` | 同客户证书操作，可管理全部网站，使用管理员自己的账户 | `{ domain }` 或 `{ count }` |
| GET | `/admin/websites/:id/logs` | 已开启访问日志的网站 ID | `{ entries }` |
| POST | `/admin/websites` | 同客户网站操作，另支持 `block`、`recheck` 和 `approve`。`approve` 需提交单个网站的 `ids`、审核时间 `reviewedAt` 和复审意见 `reason` | `{ ids }`，网关在后台同步 |
| POST | `/admin/websites/review/test` | `{provider?, baseUrl, model, apiKey?}` | 测试 AI 审核接口连通性、模型响应格式和延迟 |
| PATCH | `/admin/websites/review` | `{provider?, baseUrl, model, apiKey?, blockedCategories?}`，使用 HTTPS，首次配置或更换地址时需提供密钥 | 脱敏的 AI 审核配置 |
| GET | `/admin/instances/:id` | 路径 id | `AdminInstance`，含 `canEditClaim` 和 `hasInitialPassword` |
| PATCH | `/admin/instances/:id` | `{ name?, remark?, ip?, maxNatRules?, maxSnapshots?, maxBackups?, deletionLocked?, extendDays?, claim? }` | `Instance` |
| DELETE | `/admin/instances/:id/ipv6?address=` | 查询参数 `address?` | `{ instance, removed, refundCents, powerStatus, restartRequired, alreadyRemoved? }`（传入 `address` 时仅移除该 IPv6；省略时兼容旧客户端并移除全部。重试、电源和退款语义同用户端接口） |
| POST | `/admin/instances/:id/destroy` | `{ force?: boolean }`，管理员删除实例及关联虚拟机。强制删除可解除销毁锁、放弃待核对配置，并清理已确认虚拟机不存在的残留记录 | `{ id, deleted, instanceId, vmid? }`，清理 NAT/IP、按策略处理备份并返还库存，从台账移除记录且保留历史关联。节点不可达或虚拟机身份不一致时中止 |
| DELETE | `/admin/instances/:id` | 路径 ID | `{ id }`，从实例列表移除已销毁的记录，关闭详情访问并保留历史关联 |
| GET | `/admin/instances/:id/disk-io` | 无 | `{ name, limits, defaults, override, status, disks, source }`，实时读取节点配置。状态为 `unmanaged`、`applied`、`pending` 或 `unconfirmed`。 |
| PATCH | `/admin/instances/:id/disk-io` | `{ limits }`（`null` 应用节点/商品当前默认） | `{ limits, vmid, status, disks, changed }`，不重启实例。 |
| POST | `/admin/instances/:id/firewall/sync` | `{}` | 同步 PVE 防火墙后的 `Instance` |
| GET | `/admin/ip-changes` | 无 | `AdminIpChange[]` |
| GET | `/admin/ip-changes/:id/addresses` | 无 | 当前实例所属节点可用 IP 地址选项 |
| POST | `/admin/ip-changes/:id/decision` | `{ action: approve\|reject, ipEntryId?\|ip? }` | `IpChange`，通过时须选择节点地址库 IP 或填写新地址 |
| GET | `/admin/jobs` | 无 | `{ jobs }` |
| POST | `/admin/jobs` | `{ type }`，允许生命周期、流量采集和支付对账 | 异步任务 |
| POST | `/admin/jobs/:id/retry` | `{}` | 异步任务。订单交付任务会校验订单、资源和结算状态；开通结果不明时拒绝盲目重试 |
| POST | `/admin/jobs/:id/cancel` | `{}` | 取消尚未执行的排队任务 |
| POST | `/admin/jobs/:id/template-cleanup` | `{}` | `{ deleted }`（清理已结束的分卷模板任务临时文件；运行中或正在使用的任务拒绝清理） |
| POST | `/admin/jobs/enqueue-lifecycle` | `{}` | 异步任务 |
| POST | `/admin/jobs/enqueue-traffic` | `{}` | 异步任务 |
| POST | `/admin/jobs/enqueue-epay` | `{}` | 异步任务 |
| GET | `/admin/branding` | 无 | `Branding`（读取站点与品牌配置） |
| PUT | `/admin/branding` | `BrandingInput`（站点名称、地址、徽标、页脚、首页内容、协议与隐私政策） | `Branding` |
| GET | `/auth/options` | 无 | `PublicAuthOptions`（是否允许密码登录/注册、Turnstile 站点密钥与已启用 OAuth 列表） |
| GET | `/admin/auth-settings` | 无 | `AuthSettingsView`（基本身份验证、密码登录防爆破策略、6 家 OAuth 与 Turnstile 配置，密钥脱敏） |
| PUT | `/admin/auth-settings` | `AuthSettingsInput` | `AuthSettingsView`（保存并加密存储 OAuth / Turnstile 密钥） |
| GET | `/oauth/:provider/start` | `?returnTo=` | `{ provider, url }` 或 Telegram Widget 参数（发起第三方登录） |
| POST | `/oauth/:provider/callback` | `{ code?, state?, ... }` | `Session` 或 `TotpChallenge` |
| GET | `/wallet/billing-config` | 无 | `PublicBillingConfig`（货币展示模式、预设充值金额、阶梯折扣与付款方式） |
| GET | `/admin/billing-settings` | 无 | `BillingSettingsView`（货币展示、合规状态、付款方式、金额选项、折扣与 5 家网关配置） |
| PUT | `/admin/billing-settings` | `BillingSettingsInput` | `BillingSettingsView`（保存并同步更新易支付配置与密钥） |
| GET | `/admin/llm-settings` | 无 | `LlmSettingsView`（读取大模型配置助手设置，API Key 脱敏） |
| PUT | `/admin/llm-settings` | `LlmSettingsInput` | `LlmSettingsView`（加密保存大模型 API Key 与模型参数） |
| POST | `/admin/llm-settings/test` | `LlmSettingsInput` | `{ok, provider, model, endpoint, latencyMs, preview}`，测试真实大模型接口 |
| POST | `/admin/assistant/chat` | `{ messages }` | `{ reply, actions, mode, model }`（通过大模型或本地引导生成商品/用户/虚拟机方案） |
| POST | `/admin/assistant/execute` | `{ actions }` | `{ results }`（确认执行商品、明确选中的普通用户或虚拟机操作。批量用户操作支持启停和赠送余额） |
| POST | `/admin/users/batch` | `{ userIds, disabled?, creditYuan?, note? }` | `{ count, ids }`（批量启停、赠送余额） |
| POST | `/admin/pve/vms/batch-power` | `{ action, targets }` | `{ action, count, results }`（批量启停/重启 PVE 虚拟机） |
| GET | `/admin/config-center` | 无 | `ConfigCenter` |
| PUT | `/admin/config-center` | `{ values }`（支持 `SOCIAL_TELEGRAM_ENABLED` 等系统开关） | `ConfigCenter` |
| GET | `/admin/config-center/env-export` | 无 | `{ env }`，导出 `.env` 格式环境变量文本 |
| GET | `/admin/system-status` | 无 | `SystemStatus` |
| POST | `/admin/backup` | `{}` | `{ file }` |
| GET | `/admin/audit` | 无 | 最近 200 条 `AuditLog[]` |
| GET | `/admin/realnames` | 无 | 实名认证记录（脱敏） |
| PATCH | `/admin/realnames/:id` | `{ action: approve\|reject, reason? }` | 实名认证记录 |
| GET | `/admin/users` | 无 | 用户列表，含未删除云虚拟机数 `vmCount` |
| GET | `/admin/users/:id` | 路径 id | 管理员查看用户详情、第三方绑定与近期流水 |
| GET | `/admin/users/:userId/instances` | 路径 userId | `{ owner, instances }`，当前归属该账户的未删除云虚拟机 |
| GET | `/admin/users/:userId/instances/:id` | 路径 userId、id | 实例及活动记录 |
| PATCH | `/admin/users/:userId/instances/:id` | `{ name?, remark?, ip?, maxNatRules?, maxSnapshots?, maxBackups?, deletionLocked?, extendDays?, claim? }` | 更新后的实例 |
| POST | `/admin/users/:userId/instances/:id/transfer` | `{ recipientId, confirmRebuild: true }` | 为符合条件的套餐实例排队重建并转移，流程和用户接收一致 |
| POST | `/admin/users/:userId/instances/:id/unclaim` | `{}` | `{ instanceId, previousOwnerId }`。手工认领和正常购买的 PVE 业务实例均可撤销归属。仅解除账户绑定、回到未认领列表，关闭自动续费/购流、取消待处理的 IP 变更/转移、断开原账户远程控制。虚拟机电源、磁盘、网络、带宽、IP 分配及 NAT 映射保持不变；不退款、不改变历史订单或库存。退款由管理员另行处理。存在未完成操作、关联未完成订单或退款时拒绝；旧系统密码/SSH 密钥需管理员另行更换。 |
| POST | `/admin/users/:id/adjust-balance` | `{ mode: add\|subtract\|set, amount, note? }` | `{ user, transaction }`，支持增加/减少/覆盖调整额度 |
| POST | `/admin/users` | `{ name, email?, username?, password, role?, balance?, disabled?, mustChangePassword? }` | `AdminUser`，`role` 支持 `customer` 或 `admin`，默认 `customer` |
| PATCH | `/admin/users/:id` | `{ name?, email?, username?, password?, role?, balance?, disabled?, mustChangePassword? }` | `AdminUser`，`role` 支持 `customer` 或 `admin` |
| POST | `/admin/users/:id/credit` | `{ amount, note, requestId }` | 钱包流水 |
| GET | `/admin/recharges` | 无 | 全平台 `RechargeOrder[]`，每条附 `userName` |
| GET | `/admin/login-email-verification` | 无 | `LoginEmailSettings` |
| PATCH | `/admin/login-email-verification` | `{ enabled, currentPassword }` | `LoginEmailSettings` |
| GET | `/admin/smtp/status` | 无 | `{ enabled, configured, testRecipients }` |
| POST | `/admin/smtp/test` | `{ to }` | 排队中的 `EmailJob` |
| GET | `/admin/email-logs` | 无 | 最近 200 条 `EmailJob[]` |
| POST | `/admin/email-logs/:id/retry` | `{ confirmUncertain? }` | 重新排队的 `EmailJob` |
| GET | `/admin/reconcile-reports` | 无 | `{ reports }`：每日资金对账报告，按对账日倒序，最多保留 60 天 |
| POST | `/admin/reconcile-reports/run` | `{ day? }` | 立即对账并保存 `ReconcileReport`，`day` 为北京时间日期（默认昨天）；同时给管理员和运营收件人发邮件 |
| POST | `/instances/:id/serial` | `{}` | 串口终端的一次性票据 `{ token, wsUrl, expiresIn }`，连接方式同 VNC 控制台；实例未配置串口时返回 409 `INSTANCE_SERIAL_UNAVAILABLE` |
| POST | `/admin/pve/vms/:nodeId/:vmid/serial` | 路径 nodeId, vmid | 管理端串口终端的一次性票据 |
| GET | `/admin/withdrawals` | 无 | 全平台提现 |
| POST | `/admin/withdrawals/:id/decision` | `{ action: record_paid\|reject }` | 提现 |
| GET | `/admin/tickets` | 无 | 全平台工单 |
| GET | `/admin/tickets/:id` | 路径 ID | 含内部备注的工单详情 |
| PATCH | `/admin/tickets/:id` | `{ priority?, assignedTo? }`，指派对象必须是管理员 | 工单 |
| POST | `/admin/tickets/:id/replies` | `{ content, internal? }`，`internal: true` 仅管理员可见且不发送邮件 | 工单 |
| POST | `/admin/notices` | `{ title, content, category: security\|service, pinned? }` | 公告 |
| PATCH | `/admin/notices/:id` | `{ title?, content?, category?, pinned? }` | 更新后的公告 |
| DELETE | `/admin/notices/:id` | 路径 ID | `{ id }` |
| GET | `/admin/help-docs` | 无 | `{ enabled, intro, showApiDocs, docsUrl, docs }`（管理员读取全部帮助文档） |
| POST | `/admin/help-docs` | `HelpDocInput` | `HelpDoc`（新增帮助文档条目） |
| PATCH | `/admin/help-docs/:id` | `Partial<HelpDocInput>` | `HelpDoc`（编辑帮助文档条目） |
| DELETE | `/admin/help-docs/:id` | 路径 ID | `{ id }`（删除帮助文档条目） |
| GET | `/admin/operations-notices` | 无 | `AdminOperationsNotice[]`（含撤回和确认数） |
| POST | `/admin/operations-notices` | `{ title, content, userId? }`，缺省或 `null` 为全部登录用户 | `AdminOperationsNotice` |
| POST | `/admin/operations-notices/:id/withdraw` | `{}` | `{ id, withdrawnAt }`，重复撤回保留首次时间 |

### 高级创建虚拟机

- 使用地址池须传 `userId, productId, networkMode`。每个协议可传具体地址 ID 或 `auto`，空值表示不分配该协议。`nat` 必须选择 NAT IPv4，`dedicated` 至少选择一种公网协议。后台任务从目标节点的地址池挑选并预留地址，经 PVE 配置确认后登记到实例。
- `dataDiskGB` 可附加 1～4096 GiB 数据盘，`dataDiskStorage` 可覆盖默认存储。默认使用所选磁盘存储，其次使用节点的默认或首个可用磁盘存储；选用的磁盘 I/O 策略也会应用到该盘。
- `bandwidthMbps` 和 `trafficGB` 分别覆盖带宽与流量配额，`0` 表示无限制。带宽上限按网卡分配，流量配额用于归属实例。
- `cpuUnits` 可设置 1～10000 的 CPU 权重。`cpuLimit` 可设置 0～128 核，最多两位小数，`0` 表示无限制。
- `diskIoLimits` 可覆盖系统盘及数据盘各自的读写限速，字段为 `readMiB, writeMiB, readIops, writeIops`，`0` 表示该项不限速。也可传 `useDefaultDiskIo: true` 采用归属商品和节点的配置，二者只能选择其一。
- `initialPassword` 用于支持 Cloud-Init 登录密码的模板，须设置归属用户和商品。密码加密保存。
- `securityGroupId` 须为归属用户的安全组。`startAfterCreate: true` 会在 PVE 配置及所选安全组同步后启动虚拟机。

## 易支付在线充值

| 方法 | 路径 | 请求 | 返回 |
| --- | --- | --- | --- |
| GET | `/payments/epay/notify` | 网关签名查询参数 | `text/plain`，`success` 或 `fail` |
| POST | `/payments/epay/notify` | 网关签名参数，`application/x-www-form-urlencoded`，最多 8 KiB | `text/plain`，`success` 或 `fail` |

- 客户创建充值单和继续支付需要会话和 CSRF 令牌。充值金额为 `100` 至 `1000000` 分（¥1 至 ¥10,000），币种为人民币。`channel` 从 `GET /wallet/recharge-options` 的 `channels[].id` 选择。`requestId` 为 12 至 100 字符。同一账户以相同编号、金额和渠道重试会取得同一充值单的当前状态。编号已关联其他金额或渠道时返回 `409 CONFLICT`。
- `checkoutUrl` 是应用签发的 HTTPS 收银台链接，已到账时为 `null`。在线充值关闭时，创建和继续支付返回 `503 EPAY_DISABLED`。订单绑定的商户或渠道已切换时，继续支付返回 `409 CONFLICT`。读取本人以外的充值单返回 `404 NOT_FOUND`。
- 回调无需会话或 CSRF。网关提交 `pid`、`type`、`out_trade_no`、`trade_no`、`money`、`trade_status`、`sign`、`sign_type` 和接口附带参数。经典易支付签名按参数名称 ASCII 升序排列，过滤空值及 `sign`、`sign_type`，用 `key=value` 和 `&` 拼接原始值，末尾追加商户密钥，对 UTF-8 字符串计算 MD5。`sign_type` 为 `MD5`。回调拒绝重复参数及解码后含 `&` 或控制字符的值。
- 服务端核对商户、签名、商户订单号、渠道、金额、`TRADE_SUCCESS` 和网关流水号。网关提供 `currency` 时也须等于 `CNY`。金额最多两位小数。回调返回 `200 success` 确认到账或已处理的相同通知。验签失败、交易未成功、订单不符或流水号冲突返回 `200 fail`。表单格式、内容类型或长度错误返回 `400`、`415` 或 `413`，关闭时返回 `503`，写入故障返回 `500`，正文均为 `fail`。
- 成功入账时同一次写入更新余额、钱包流水、充值订单和审计。钱包流水的 `orderId` 指向充值订单 ID，并附 `payment: '易支付'`、`tradeNo`。`actorId` 为 `null`，表示由网关通知入账。充值订单的 `transactionId` 指回钱包流水。浏览器返回页只读取本人订单状态。`GET /orders` 的充值行使用 `type: '充值订单'`、`payment: '易支付'`、`total: amount`、`product: { name: '钱包充值' }` 和空的 `instanceIds`。充值详情在这些字段之外包含 `recharge: RechargeOrder`。

```ts
type RechargeChannel = 'alipay' | 'wxpay' | 'qqpay';
type RechargeOptions = {
  enabled: boolean; currency: 'CNY'; minAmount: number; maxAmount: number;
  channels: { id: RechargeChannel; label: string }[];
};
type RechargeOrder = {
  id: number; userId: number; createdAt: string; outTradeNo: string;
  amount: number; currency: 'CNY'; channel: RechargeChannel;
  status: 'awaiting_payment' | 'credited';
  tradeNo: string | null; paidAt: string | null; transactionId: number | null;
};
```

配置、部署和对账流程见 [易支付部署与验证](epay.md)。

## ProductInput

| 字段 | 类型和约束 |
| --- | --- |
| `name` | 字符串，1–120 字符 |
| `kind` | `cloud` 或 `dedicated`。有历史订单后不可变更 |
| `region`, `family` | 字符串，分别为区域和系列，各 1–40 字符 |
| `description` | 可选字符串，最多 1000 字符，默认空 |
| `monthlyPrice` | 月价，整数分，1–100000000；固定规格下即成交月价，自选规格下包含各项资源的最低配置 |
| `stock` | 当前可用台数，整数 0–100000 |
| `cpu` | 整数核，1–1024 |
| `cpuModel` | 可选 CPU 型号，最多 120 字符，填写后在商品购买页展示 |
| `memory`, `disk` | 整数 GB，1–1048576 |
| `bandwidth` | 整数 Mbps，1–1000000 |
| `traffic` | 整数 GB，0–100000000 |
| `images` | 1–30 项字符串数组，每项 1–80 字符，去重后保存 |
| `cpuVendor` | 可选 `AMD`、`Intel`、`Other` 或空字符串，用于物理服务器筛选 |
| `cpuFrequency` | 可选加速频率说明，最多 40 字符 |
| `ssd`, `hdd` | 可选整数 GB，0–1048576；用于物理服务器容量筛选 |
| `deliveryTime` | 可选交付时间说明，最多 40 字符 |
| `active` | 可选布尔值，默认 `false` |
| `billingMode` | `fixed`（默认）或 `dynamic`（仅云服务器） |
| `resources` | 固定规格为 `null`；自选规格需提供 `cpu`、`memory`、`disk`、`bandwidth`、`traffic` 五项 `ResourceRule` |
| `addonPrices` | 数据盘以每 100GB 计价，额外 IPv4 和 IPv6 按地址计价。单价单位为整数分 |
| `ddosProtectionLevel` | 可选防护等级，支持 `10`、`20`、`50` 或 `100` Gbps。仅用于展示 |

`ResourceRule` 的 `min`、`max`、`step` 为整数，单位与上表一致，最小、最大与购买的默认规格不得超出上表范围。`step` 至少为 1。可选的 `choices` 是 1–8 个整数构成的数组，需包含 `min` 和 `max`。有 `choices` 时，默认值和购买值必须属于该数组。省略时，`max`、默认值和购买值必须符合 `min + n × step`。`traffic` 规则可选 `allowUnlimited: true`，让用户在配额范围之外选择不限流量（下单 `config.traffic` 为 0）；配额最小值为 0 时也自动提供此选项。无限选项不产生流量附加费，也不占用有限流量资源库存。`unitPrice` 为每单位每月的整数分（0–100000000）。`stock` 是当前可用资源量，整数 0 至 `Number.MAX_SAFE_INTEGER`，`null` 表示不限。自选规格月价为最低配置月价加各项（所选数量 − 最小数量）× 单价。`PATCH` 提交 `resources` 时必须提交完整规则。待处理订单依赖的资源库存限制不可取消。传 `expectedRevision` 可避免覆盖已变化的库存，旧商品版本号按 0 处理。

## 数据模型

以下是 `data` 内的字段。测试管理员未绑定邮箱，普通会话中的 `email` 为空字符串。`Record` 包含 `id: number` 和 `createdAt: string`，`Owned` 在 `Record` 上增加 `userId: number`。除会话外，`id` 是持久化正整数。时间均为 ISO 8601，接口返回 UTC。`?` 表示部分对象省略该字段。列表返回符合权限条件的全部记录，前端做筛选和分页。

```ts
type Session = { user: User | InitialAdmin | null, csrf: string | null }
type LoginEmailChallenge = { requiresEmailVerification: true, challengeId: string, maskedEmail: string, expiresIn: 600 }
type LoginEmailSettings = { enabled: boolean, smtpConfigured: boolean, missingEmailCount: number }
type InitialAdmin = { id: number, username: 'admin', name: string, role: 'admin', mustChangePassword: true }
type User = Record & { email: string, username?: string, name: string, role: 'admin' | 'customer',
  mustChangePassword: boolean, emailVerifiedAt: string | null, emailNotifications: boolean, balance: number, organization: string, country: string, address: string, telegram: string, transferCode: string }
type AdminUser = Omit<User, 'transferCode'>
type ResourceKey = 'cpu' | 'memory' | 'disk' | 'bandwidth' | 'traffic'
type ResourceConfig = { [K in ResourceKey]: number }
type CloudOptions = { dataDisk: number, ipv4: number, ipv6: number, ddosProtectionLevel?: number, securityGroup: boolean, discountCode: string }
type ResourceRule = { min: number, max: number, step: number, unitPrice: number, stock: number | null, choices?: number[] }
type Product = Record & ProductInput & { revision?: number }
type AddonPrices = { dataDisk: number, ipv4: number, ipv6: number }
type Quote = { productId: number, months: number, quantity: number, monthlyPrice: number, optionMonthlyPrice: number, discount: number, total: number,
  config: ResourceConfig, options: CloudOptions, resourceReservation: Partial<ResourceConfig>, available: boolean, quoteKey: string }
type RefundQuote = { kind: 'full' | 'prorated', amount: number, instanceIds: number[], key?: string,
  entries?: { orderId: number, amount: number, items: { instanceId: number, startAt: string, endAt: string, amount: number }[] }[] }
type Order = Owned & { type: '新订单' | '续费订单', status: 'pending' | 'fulfilled' | 'refunded',
  productId: number, product: Product, image: string, months: number, quantity: number,
  total: number, payment: '钱包', instanceIds: number[], available?: boolean, deliveryMode?: 'pve', deploymentFailedAt?: string,
  hostname?: string, autoRenew?: boolean, config?: ResourceConfig, options?: CloudOptions, monthlyPrice?: number,
  optionMonthlyPrice?: number, discount?: number, resourceReservation?: Partial<ResourceConfig>, quoteKey?: string, visibleInstanceIds?: number[],
  canRefundToWallet?: boolean, refundQuote?: RefundQuote | null, refundStatus?: '' | 'processing' | 'completed',
  refundedAmount?: number, refundedAt?: string, refundUnavailableReason?: string, refundDelayed?: boolean }
type Instance = Owned & { orderId: number, productId: number, product: Product, name: string,
  kind: 'cloud' | 'dedicated', region: string, image: string, monthlyPrice: number, options?: CloudOptions,
  expiresAt: string, autoRenew: boolean, status: 'active', ip: string, deliveryMode?: 'pve',
  autoRenewedAt?: string, autoRenewError?: string, autoRenewErrorAt?: string }
type PveVm = { node: string, vmid: string, name: string, status: 'running' | 'stopped',
  cpus: number, maxmem: number, maxdisk: number }
type PveAsset = PveVm & { instanceId: number | null, orderId: number | null }
type PveConnectionStatus = { enabled: boolean, configured: boolean, ok: boolean, allowlistedCount: number,
  nodeCount?: number, code?: string, message?: string }
type InstanceDetail = Instance & { activity: (Record & { description: string })[], orderAccessible: boolean }
type AdminInstance = Instance & { ownerName: string, canRemoveRecord: boolean, pve?: PveVm & { checkedAt: string } }
type Transaction = Owned & { amount: number, balance: number, type: string,
  note: string, orderId: number | null, actorId: number | null, payment?: '易支付', tradeNo?: string }
type Withdrawal = Owned & { amount: number, destination: string, requestId: string,
  status: 'pending' | 'paid' | 'rejected' }
type Wallet = { balance: number, transactions: Transaction[], withdrawals: Withdrawal[] }
type Log = Owned & { description: string, instanceId?: number, orderId?: number, noticeId?: number, ipChangeId?: number, transactionId?: number, source?: 'epay' }
type EmailJob = Record & { type: 'ticket_reply' | 'recharge_credited' | 'instance_opened' | 'deployment_failed' | 'smtp_test' | 'auto_renewed' | 'auto_renew_skipped' | 'login_locked' | 'node_offline' | 'node_recovery' | 'daily_reconcile', to: string, userId?: number, orderId?: number, ticketId?: number, transactionId?: number, status: 'queued' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'skipped', attempts: number, updatedAt: string, sentAt: string | null, errorCode: string | null }
type AuditLog = Log & { actorId?: number, ticketId?: number, emailJobId?: number }
type Ticket = Owned & { instanceId: number | null, title: string, category: TicketCategory,
  status: 'open' | 'closed', updatedAt: string,
  messages: { author: 'customer' | 'admin', content: string, createdAt: string }[] }
type Rule = { direction: 'in' | 'out', protocol: 'tcp' | 'udp' | 'icmp' | 'all',
  port: string, source: string, action: 'allow' | 'deny' }
type Group = Owned & { name: string, description: string, rules: Rule[] }
type SshKey = Owned & { name: string, publicKey: string, fingerprint: string }
type Transfer = Owned & { recipientId: number, instanceId: number, name: string,
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' }
type IpChange = Owned & { requestId: string, requestNumber: string, instanceId: number, instanceName: string, orderId: number,
  status: 'pending' | 'approved' | 'rejected' | 'cancelled', refundProgress: string, amount: number,
  ip?: string, processedAt?: string, processedBy?: number, orderAccessible?: boolean }
type AdminIpChange = IpChange & { ownerName: string, canApprove: boolean }
type Notice = Record & { title: string, content: string, category: 'security' | 'service', pinned?: boolean, updatedAt?: string, body?: string }
type NoticeBody = Record & { title: string, content: string }
type OperationsNotice = NoticeBody & { acknowledgedAt: string | null }
type AdminOperationsNotice = NoticeBody & { userId: number | null, actorId: number,
  withdrawnAt: string | null, acknowledgedCount: number }
type Dashboard = { user: User, instances: Instance[], tickets: Ticket[], notices: Notice[] }
```

## 字段约束

- 邮箱去首尾空格并转小写，3–254 字符。密码原样校验，长度为 12–128 字符。姓名为 1–60 字符，组织、国家或地区、地址可传空字符串，长度上限分别为 120、60、250。
- `months` 为 1–36，按每月 30 天计算。`quantity` 为 1–20。`image` 必须是该商品保存的镜像之一。`hostname` 最多 63 字符。`autoRenew` 默认关闭；开启后，实例到期前在续费窗口内自动从钱包扣款并延长一个账期，余额不足则跳过，受全局自动续费开关控制。
- 自选规格允许 `config` 省略部分资源，缺省采用商品默认值；固定规格不接受自定义值。`resourceReservation` 是扣减的资源合计（单台配置 × 数量），只列受库存约束的资源。报价及下单金额为安全整数分，服务端限制价格上限以避免溢出。
- `options` 用于云服务器附加配置：`dataDisk` 为 0–4096GB 且按 100GB 递增；`ipv4` 为 1–6；`ipv6` 为 0、1、2、3、4、5、8 或 16；`securityGroup` 为布尔值；`discountCode` 仅接受 `SAVE10` 或 `SAVE20`。服务端重新校验并写入订单和实例快照。
- `amount` 为 1–100000000 整数分。`destination` 为 1–120 字符。充值备注 `note` 为 1–200 字符。`requestId` 为 12–100 字符，可用 UUID。
- 云商品的 `checkout.passwordImages` 和 `checkout.dataDiskImages` 列出支持相应选项的镜像。`initialPassword` 仅在下单时提交，配置了密钥的本地 PVE 模板商品可用，要求 12–64 位不含空格的可见 ASCII 字符。订单接口不返回凭据。附加数据盘按每台计价和预留容量，随 PVE 模板开通创建；存在附加盘的实例会阻止可能删除数据盘的重装。
- `checkout.imageOsNames` 在使用自定义云端模板名称时提供「显示名称 → 原始系统名称」映射，供下单页判断系统类别。
- 工单类型 `TicketCategory` 为 `售前咨询`、`技术支持`、`订单财务` 或 `服务投诉`。标题为 1–120 字符，正文或回复为 1–10000 字符。关联实例 ID 必须属于当前账户。
- 安全组名称和 SSH 密钥名称为 1–120 字符，安全组描述最多 300 字符。`rules` 一次替换整组规则，最多 50 条。`port` 最多 24 字符，可传空字符串。`source` 为 1–80 字符。本地记录安全组规则，未连接防火墙。
- `publicKey` 为 16–12000 字符的单行 OpenSSH 公钥，支持 Ed25519、RSA 和 ECDSA NIST P-256、P-384、P-521。返回 `SHA256:` 指纹，同账户重复指纹返回 `409`。
- 转移码是 24 字符的十六进制字符串。待接收时，发起人可以取消，接收人可以接收或拒绝。发起和接收均需确认重建及永久清理旧数据。升级前的待接收申请必须取消或拒绝，再重新发起。管理员可通过接口直接发起，且须确认重建。源账户须为实例当前归属，目标账户须处于启用状态。同一实例有待确认转移或操作进行中时，管理员直接转移返回 `409`。
- 转移保留套餐、到期时间、已用流量和端口映射，并将安全组规则复制到接收账户。接收账户获得重建后的虚拟机及新密码。原虚拟机及其系统盘、快照和平台管理的本地及云端备份会被永久删除。旧账户的控制台会话关闭，自动续费和自动购流关闭，历史订单和付款仍归原账户。节点外部创建且未录入平台台账的备份由管理员管理。
- 转移处理中和待复核时暂停实例操作及换 IP 审批。旧机清理中断后，管理员通过异步任务的「继续清理」从未完成的步骤续跑。若克隆结果不明，管理员先在 PVE 核对任务已结束且临时新机已移除，再用「复核新机」解除锁定。旧机销毁结果不明时，「复核销毁结果」仅核对旧机是否已不存在。
- 实例编辑中的 IP 字段用于台账登记，带宽同步至虚拟网卡。端口映射、快照和备份上限传 `null` 表示继承，`0` 表示不限。
- IP 更换申请要求实例属于当前账户，且只能用于云服务器。`requestId` 为 12–100 字符。同一实例只能有一个待处理申请。同一账户重复使用请求编号时，只有对应同一实例的请求返回首次结果，改用其他实例会返回 `409 CONFLICT`。管理员可读取实例所属节点当前可用的 IP 地址库选项。通过时可提交地址库 `ipEntryId`，系统会将新地址标为已分配并按节点冷却策略释放原地址；也可填写未录入地址库的 IPv4 或 IPv6 地址。登记只更新资产台账，不直接修改机器网络。实例转移会将待处理申请标记为 `cancelled`。历史上已经转移的实例只允许拒绝旧归属申请。`orderAccessible` 表示申请人仍可查看原始购买订单。重复提交相同处理决定返回原记录，已处理申请改为其他决定或地址时返回 `409 CONFLICT`。
- 账户资料中的 `telegram` 最多 64 字符，空字符串表示取消关联；本地只记录关联标识，不调用 Telegram 外部接口。
- 公告和运维通知标题为 1–120 字符，内容为 1–12000 字符。公告公开可读，置顶优先显示。旧版公告的 `body` 正文同时通过 `content` 返回，编辑保存使用 `content`。运维通知仅已登录的目标用户可读，撤回后不再显示；平台保留确认数及审计。广播面向当前和后续登录用户，直到撤回。不发送邮件或工单。

## 登录邮箱验证

管理员在「平台管理 → 邮件通知」配置全站开关，默认关闭。`PATCH /admin/login-email-verification` 要求管理员会话、CSRF 和当前密码。开启需要 SMTP 配置可用、当前管理员的绑定邮箱已验证，并且所有账号都绑定了有效邮箱。`missingEmailCount` 为缺少有效邮箱的账户数量。开关变更立即影响新登录并使待确认的邮箱验证码失效，现有会话继续有效。

开启后，`POST /login` 先校验密码。成功时将六位验证码发送至账户绑定邮箱，HTTP 200 响应的 `data` 是 `LoginEmailChallenge`，此时没有 `Set-Cookie` 或 `csrf`。客户端在同一连接来源下向 `POST /login/verification/confirm` 提交挑战 ID 和验证码。通过后服务端返回 `Session`，或在账户启用了两步验证时返回 `TotpChallenge`。新注册在开启时只创建账户，客户端收到 `requiresLogin: true` 后引导用户通过上述登录流程。

所有账户均可自行启用或关闭身份验证器两步验证。启用后，密码登录和 OAuth 登录须提交动态验证码。`TotpChallenge` 包含 `{ requiresTotp: true, challengeId, expiresIn }`，客户端向 `POST /login/totp/confirm` 提交挑战 ID 与验证码，通过后获得会话。连续输错五次后需重新登录。修改密码、管理员更换邮箱或角色、禁用账户后，当前会话和待完成的登录验证失效。启用全站登录邮箱验证期间，后台创建用户时也必须填写邮箱。

验证码 10 分钟有效，单次可用。同一账号发码间隔至少 60 秒，全站每分钟最多 20 次发码。重新输入密码发码后，旧挑战失效。挑战与直接连接来源 IP、账号和发码时的凭据绑定，修改密码、用户名或邮箱后须重新获取。服务重启后请重新输入密码。登录验证码直接经 SMTP 发送，与业务通知偏好和邮件队列独立。验证码、挑战 ID 和 SMTP 原始错误不会写入业务记录。

| HTTP | code | 处理方式 |
| --- | --- | --- |
| 400 | `LOGIN_EMAIL_CODE_INVALID` | 核对验证码后继续尝试 |
| 400 | `LOGIN_EMAIL_CODE_EXPIRED` | 挑战失效、已使用或累计输错 5 次，重新输入密码获取 |
| 403 | `LOGIN_EMAIL_REQUIRED` | 账户邮箱不可用，联系管理员 |
| 403 | `CURRENT_PASSWORD_INVALID` | 管理员需重新核对当前密码 |
| 409 | `LOGIN_EMAIL_REQUIRED` | 先完成绑定前置条件，或先关闭全站验证再解绑 |
| 429 | `LOGIN_EMAIL_CODE_COOLDOWN` | 等待响应提示的时间后重新获取 |
| 502 | `LOGIN_EMAIL_SEND_FAILED` | SMTP 发送失败，等待 60 秒后重试 |
| 503 | `SMTP_NOT_CONFIGURED` | 配置或恢复 SMTP 服务 |

## 邮箱与邮件通知

邮箱绑定和换绑在 SMTP 启用时必须使用当前密码获取验证码，并在 10 分钟内确认。验证码只绑定当前会话、原邮箱和密码，最多尝试 5 次，邮箱地址在服务端检查唯一性。全站登录邮箱验证开启时，可验证或换绑邮箱。关闭全站验证时，解绑需要当前密码和可用于登录的用户名。邮箱验证完成后，用户可关闭业务邮件通知。

工单回复、充值首次入账、订单交付创建实例和管理员登记部署失败会生成邮件任务。登记操作仅适用于待交付新订单，记录 `deploymentFailedAt` 并保留订单为 `pending`。运营人员可继续交付或执行退款，登记本身不改变余额和库存。事件写入业务数据的同一事务，邮件由后台队列发送。相同事件和收件人只生成一条任务，重复易支付回调、重复交付和重复部署失败登记不会重复发送。管理员工单回复、人工入账、交付及部署失败的审计记录包含 `emailJobId`（如果该事件存在通知任务）。`sent` 表示 SMTP 服务已接受，`failed` 表示明确失败，`uncertain` 表示投递结果未知，管理员确认服务商没有接收后才能重试。用户改邮箱、取消通知、订单处理完成或关联实例状态变化时，队列发送前会再次校验并可能标记为 `skipped`。

账户邮箱接口可能返回 `SMTP_NOT_CONFIGURED`、`EMAIL_VERIFICATION_REQUIRED`、`EMAIL_IN_USE`、`EMAIL_CODE_COOLDOWN`、`EMAIL_CODE_INVALID`、`CURRENT_PASSWORD_INVALID` 或 `EMAIL_SEND_FAILED`。SMTP 测试和重试要求管理员权限及 CSRF。测试仅可发往运营配置的地址或发起者已验证的邮箱，全平台测试入队间隔至少 60 秒，触发限制返回 `429 SMTP_TEST_COOLDOWN`。未知投递结果未提供 `confirmUncertain: true` 时返回 `409 CONFLICT`。

SMTP 使用 `SMTP_ENABLED=1` 启用。连接配置、发件人、运营收件人和 TLS 选项见项目 README。真实 SMTP 密码只从服务端环境变量读取，接口和日志不会返回密码、验证码或连接错误原文。

## 幂等与状态

`POST /orders`、续费、提现和管理员充值要求客户端提供唯一 `requestId`。同一用户的相同请求编号重复提交会返回首次结果。相同编号携带不同参数会返回 `409 CONFLICT`。

两条 IPv6 移除接口在上次已结算且当前没有托管 IPv6、没有冲突操作时返回 `200` 和 `alreadyRemoved: true`。此时 `removed` 为空、`refundCents` 为 `0`、`powerStatus` 为 `null`，且 `restartRequired` 为 `false`。从未移除且没有托管地址时返回 `409 IPV6_NOT_ASSIGNED`。生命周期任务、待核对的费用或其他网络变更分别返回 `INSTANCE_LIFECYCLE_PENDING`、`INSTANCE_BILLING_PENDING` 或 `NETWORK_CHANGE_PENDING`。

新订单创建时服务端重新读取商品价格和库存。浏览器先带 `image`、规格、周期和数量获取 `quoteKey`，确认后携带相同配置与 `quoteKey` 下单；报价变化时返回 `QUOTE_CHANGED`，需重新获取并确认报价。兼容旧客户端不传 `quoteKey`，此时按最新价格成交。余额扣款和库存预留同事务更新，订单进入 `pending`。管理员 `fulfill` 按成交快照创建实例，`refund` 会退款并恢复台数和资源库存。实例续费沿用成交月价并延长 `expiresAt`。提现会先预留余额，拒绝后退回。

登录时设置 24 小时会话，退出、改密或服务重启会使相应会话失效。改密成功返回新会话。注册与登录合计每个连接 IP 每 10 分钟最多 30 次请求。

## 钱包自助退款

钱包支付的本地新订单在未交付且无节点资源、IP 预留或执行中开通任务时可全额退款，余额、台数库存与资源预留同事务恢复。已开通的新订单和续费订单按每台实例的各个账期计算。每个账期用原账单实付金额乘剩余时长占比，并向下取整到分。尚未生效的已支付续费账期全额折算。退款确认页列出受影响的实例和所有关联账单，入账金额按提交时的剩余有效期确定。

服务退款提交后进入 `processing`。后台先确认同一退款涉及的实例全部停机，再清理节点资源及备份。节点确认原虚拟机已删除且编号已释放后才释放地址，全部销毁完成后按原账单逐笔退至钱包。重复提交沿用原处理结果。节点短暂不可用时自动重试，订单详情通过 `refundDelayed` 标记延迟。历史上游订单、历史 DDoS 收费订单以及支付、归属或账期无法核对的服务由管理员处理。

## 快照与备份传输

快照与备份配置按计算节点独立保存，不在全局复用。`ssh` 与 `backup` 配置通过节点 CRUD 提交；SSH 密码/私钥、S3 AK/SK、WebDAV/SFTP/FTP 凭据使用 VAULT_KEY 加密，公开接口只返回 `hasSshAuth` 与 `hasBackupAuth`。

- `local`：`vzdump` 仅写节点本地 PVE 存储。
- `cloud`：仅允许 `pbs / nfs / cifs`，由 PVE 原生存储直写；可通过 `backup-storage/sync` 注册或更新 PVE 存储。
- `local_staging_cloud`：仅允许 `s3 / webdav / sftp / ftp`。PVE 先写本地暂存，控制面通过 SSH 在当前 PVE 节点注入一次性 Python 传输器，由节点直接连接云端；默认上传完成后删除本地暂存。

管理员可在节点向导中测试未保存配置：暂存上传模式会从节点实际连接所选云存储（S3 ListObjects、WebDAV 探测、SFTP `pwd` 或 FTP `pwd`）；PBS/NFS/CIFS 会核对 PVE 上已挂载的存储 ID、协议和 `backup` 内容，不会改动配置。已保存备份存储测试也会查询 PVE 节点实时状态。PBS/NFS/CIFS 同步使用该计算节点专属的存储 ID；不允许覆写已分配到其他节点的存储或将其改指向另一目标。通用协议的断点信息保存在 `instance_backups.transferStateJson`：S3 使用 Multipart Upload 的 `uploadId` 与分片 ETag；WebDAV 使用分片清单；SFTP/FTP 使用远端 `.part` 与 offset。任务失败后调用 retry 会复用断点，不会重新执行 vzdump。客户删除单条备份会同步清理本地卷与云端对象；实例销毁时按节点 `deleteCloudBackupsOnDestroy`（默认 `true`）清理或保留。

套餐转移要求源实例具有已核验的 PVE 身份，网络配置能在新机复现，并且节点有支持 Cloud-Init 和 QEMU Guest Agent 的干净模板。独立管理虚拟机由管理员撤销归属后重新认领。接收后，平台核对新机网卡和地址配置，停止旧机，再启动新机。来宾代理确认新密码后进入旧机清理，平台确认旧机销毁后交付。状态为 `review` 时，后台异步任务可查看两个 VMID 和可用的复核操作。

订单交付队列取消仅支持尚未运行的任务。若取消后仍有已运行的同单任务，状态由剩余工作更新；所有任务取消且尚无资源时，订单恢复为待处理，管理员可继续排队或退款。已创建但未确认完成的 VMID / IPAM 会阻止重新创建；请先在原节点核对结果。已收取 DDoS 附加费的历史订单由管理员核对并退款。

SSH 凭据只通过 SSH stdin 注入节点，不写入命令行参数、日志或节点临时文件。建议配置 `hostKeyFingerprint`，格式为 `SHA256:...` 或冒号分隔的十六进制指纹。

## 已有 VM 认领与手工登记

- 管理员可通过实例的 PATCH 接口提交 `claim` 重新编辑认领资料。支持 `productId`、`expiryMode`、`expiresAt`、`monthlyPrice`、`traffic`、`dataDiskUnitPrice`、`image`、`initialUser` 和 `currentPassword`。金额以分计，流量以 GB 计，固定期限使用带时区的到期时间。空密码或掩码会保留当前凭据。更改关联商品会保留实例规格、订单和库存记录。
- `POST /admin/pve/claim` 将指定节点的存量 VM 认领给账户。关联商品时生成独立的人工订单。业务实例可选传入 `currentPassword`，服务端使用 Vault 加密保存，用户可在实例详情查看登录凭据。业务实例的 `expiryMode` 可选 `fixed`（`months` 为 1～36，每月 30 天）或 `unlimited`（`expiresAt` 为空字符串）。省略时，有商品默认固定期限，无商品默认无限期。无限期实例跳过到期停机、回收与续费。`dataDiskUnitPrice` 为每 100 GB 的价格（分），可覆盖关联商品的价格。管理员需核对 VMID、登录信息、网络和实际规格，模板不能认领为普通实例。
- NAT 实例认领时可传入 `ikuaiAction: "bind_existing"` 和 `ikuaiRuleIds: [3, 4]`，同时登记指向同一实例 IPv4 的多条爱快 DNAT 规则。仍兼容单条 `ikuaiRuleId`。返回的 `natRules` 包含全部映射，`natRule` 返回第一条。端口范围分别以 `publicPortEnd` 和 `privatePortEnd` 记录结束端口（含），双协议映射的 `protocol` 为 `tcp+udp`。
- 商品订单中的实例销毁确认后，返还该实例占用的可售台数与下单时扣减的资源库存。已达 100000 台的商品维持台数上限，资源库存仍按原扣减量回补。人工认领未占用商品库存。
- 认领时传入 `ikuaiAction: "create_nat"` 可新建 NAT 映射，并返回 `natJobId`。映射任务失败时仍返回已认领的实例，后台可按任务编号查看重试状态。
- 在认领、实例和管理后台新建 NAT 映射时，`protocol` 支持 `tcp`、`udp` 和 `tcp+udp`，省略时默认为 `tcp`。`tcp+udp` 使用相同的端口转发两种协议，只占一条映射配额；自动分配与冲突检查同时覆盖 TCP 和 UDP。
- 管理员可用实例编辑接口的 `extendDays` 字段给有限期虚拟机免费延期。值为 1～36500 的整数，从当前到期时间与操作时间中较晚的一项起算。已到期且处于宽限期的实例可恢复服务状态，已停机的实例需手动开机。正在退款或回收的实例不可延期。
- `POST /admin/orders/:id/decision` 的 `fulfill` 仅登记管理员已在外部交付的服务，不创建或绑定节点虚拟机。不适用于有上游、预留资源、自定义初始密码或附加数据盘的订单。

## PowerShell 7 调用示例

```powershell
$base = 'http://127.0.0.1:4180/api/v1'
$credentials = Get-Credential -Message '输入本地 IDC 管理员用户名或邮箱及密码'
$payload = @{ account = $credentials.UserName; password = $credentials.GetNetworkCredential().Password } | ConvertTo-Json
$login = Invoke-RestMethod "$base/login" -Method Post -ContentType 'application/json' -Body $payload -SessionVariable IdcSession
$headers = @{ 'X-CSRF-Token' = $login.data.csrf }
Invoke-RestMethod "$base/admin/products" -WebSession $IdcSession
Invoke-RestMethod "$base/logout" -Method Post -ContentType 'application/json' -Body '{}' -WebSession $IdcSession -Headers $headers
```

本项目首次启动时目录为空。管理员创建并上架商品后，客户目录才显示商品。站内 `/api-docs.md` 直接使用本文件；运行 `npm run docs` 检查文档是否覆盖已注册路由。
