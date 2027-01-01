# 开源 IDC 系统对照与产品缺口

> 本文记录实现前的调研基线。变更后的功能、启用条件与限制见 [运营与财务功能使用说明](operations-console.md)。

2027-01-01 · 本地基线为 `3ff871c` 加当前工作区改动。面向自营 PVE、爱快普通 NAT 和钱包预付费的 VPS 业务。

**建议先解决对账误报、续费通知和共享 IP 端口追溯。** 下一步把全机负载页延伸到后台告警，再补经营分析与备份策略。多人共管时，岗位权限应提前到第一批。

## 对照范围

| 参照对象 | 查看了什么 | 对本项目的启发 |
| --- | --- | --- |
| TuraIDC | [经营统计][tura1]、[工单自动化][tura2]、[事件投递][tura3] | 每日运营需要看收入和待处理事项，工单长期无人响应时应主动提醒 |
| 紫薇 IDC | [分阶段到期提醒][v1]、[周期账单][v2]、[审批步骤][v3]、[开票申请][v4] | 在停机前让客户有机会续费，把财务操作分给不同岗位 |
| Paymenter | [Stripe 支付及回调][p1]、[收入趋势][p2]、[账单快照][p3]、[调度状态][p4] | 按完整交易流程验收网关，让管理员能发现后台任务停止 |
| FOSSBilling | [支付异常队列][f1]、[工单预设回复][f2] | 财务需要可逐笔处理的异常列表，客服需要复用常见答案 |
| oneclickvirt | [账号资源配额][o1]、[多层流量历史][o2] | 观察同一客户多台机器的合计资源占用 |
| OpenNebula | [备份调度][b1]、[副本保留与增量参数][b2] | 把一次手动备份扩展成有保留规则的计划任务 |
| NetBox | [地址与 NAT 的建模边界][n1]、[对象级权限][n2]、[条件事件][n3] | 按资源范围授权。共享 IP 的端口历史需要平台自行记录 |

前四项为主机销售与计费系统，后三项只比较相关专项。外部链接固定到本次查阅的默认分支提交，代表源码或文档证据。未部署竞品、未测试其生产稳定性，也未核实每个发行包是否默认启用对应功能。本地结论依据当前接口、前端和后台任务。下文单列了用模拟数据运行过的检查。优先级按业务影响判断，未使用线上订单量、投诉量或流失率。

## 第一批建议

### 1. 修正日对账并明确网关可用状态

当前普通订单可从[钱包扣款](../src/api.mjs#L1635)，在线充值通过易支付完成。已有[回调校验](../src/api.mjs#L3339)、[主动查单补单](../src/payment-reconcile.mjs#L17)和[每日资金核查](../src/daily-reconcile.mjs#L38)。支付宝和微信可作为易支付的支付渠道。

**本地复现**　用内存订单和模拟网关调用 `buildReconcileReport`，未接触线上数据。以下金额单位为元。

| 场景 | 当前输出 | 建议验收结果 |
| --- | --- | --- |
| 实付 100，到账 100 | 1 笔匹配 | 保持通过 |
| 九折实付 90，到账 100，交易号一致 | 0 笔匹配，1 笔差异 | 渠道实收 90、钱包入账 100、优惠 10，三项都能追到该笔充值 |
| 网关查询抛出超时错误 | 已查 0 笔，仍报金额或交易号不符 | 单列查询失败，允许重查，重查成功后关闭异常 |
| 同日 201 笔正常到账 | 查了 200 笔，无异常提示 | 分批核对全部，或列出待查笔数和续查进度 |

[下单](../src/api.mjs#L3323)分别保存实付额 `payAmount` 和钱包入账额 `amount`。[支付请求](../src/epay.mjs#L63)和回调按实付额核验，[日报](../src/daily-reconcile.mjs#L84)却直接拿入账额比较，查询失败也进入同一差异列表。优先统一实付口径，保留旧单回退值 `payAmount ?? amount`，并将账本校验独立保留。以上复现说明报告会误报，不能据此认定发生错扣或少到账。

[后台配置项](../public/app-admin.js#L5609)允许启用 Stripe、Creem、Waffo Pancake、Waffo，[配置服务](../src/billing-settings.mjs#L114)能保存参数。但在[客户充值流程](../src/api.mjs#L3303)仅找到易支付的下单、收银台、回调和查单。先给未接通网关显示“仅保存配置，暂不可收款”，避免运营误开。出现明确需求后再接入一条，验收成功支付、重复通知只到账一次、漏通知补单、退款路径和日对账。

### 2. 让客户在停机和回收前收到可操作的通知

当前有[即将到期筛选](../public/app-home.js#L221)、[自动续费结果邮件](../src/auto-renew.mjs#L61)、[站内通知及确认](../src/api.mjs#L6853)。[生命周期任务](../src/lifecycle.mjs#L77)默认提前 7 天标记，到期进入默认 7 天的宽限期，两者可配置。[临期逻辑](../src/lifecycle.mjs#L134)写标记，[流量提醒](../src/lifecycle.mjs#L191)写标记和日志。在[邮件事件清单](../src/email-outbox.mjs#L7)及通知调用处未找到覆盖普通客户的分阶段主动提醒。

- 参考[紫薇 IDC 的去重逻辑][v1]，可按到期前 7、3、1 天、进入宽限期、实际回收前 24 小时提醒。尊重配置、邮箱验证及通知偏好，短周期或无宽限期时跳过不适用的节点。
- 站内通知和邮件带上实例、准确截止时间、应付金额与续费入口。流量提醒显示已用量、周期重置日期、超限处理方式和增购入口。
- 验收时覆盖未开自动续费、余额不足、已提前续费、永久实例、过户和重复调度。发送前重查归属和新到期日，旧提醒失效，同一阶段只发一次。

### 3. 按时间查共享公网 IP 的入站端口归属

[当前 NAT 列表](../src/api.mjs#L4115)显示现存规则，[删除](../src/nat-service.mjs#L272)会移除记录，[过户](../src/instance-transfer.mjs#L151)会更新归属，[后台审计接口](../src/api.mjs#L6513)展示最近 200 条。仅靠当前规则和操作文本，很难可靠回答“昨天 14 点这个端口属于谁”。这是针对爱快网络的产品建议。[NetBox 明确说明未覆盖端口级转换][n1]。

- 记录网关、公网 IP、协议、外部端口或范围、内网 IP 和端口、实例、当时客户、生效及失效时间、变更来源。按爱快成功下发或确认时间记录，失败与状态未知单列。
- 删除、回收、改绑和过户时结束旧区间。历史缺失时明确显示未知。限制查询权限、记录查询审计并设置保留期。
- 验收用同一端口上午归甲、下午归乙的案例，分别查甲、空档和乙三个时刻。TCP 与 UDP 独立查询。若发现爱快手工更改，显示差异和最后核实时间。

**范围限制**　此记录只能说明当时的入站 DNAT 绑定。出站投诉需要对应时间的 SNAT 会话或转换日志，能否从现有爱快设备取得这些数据尚未验证。

## 下一批与按需投入的功能

| 何时做 | 已有基础 | 缺口与首个验收场景 | 可参考 |
| --- | --- | --- | --- |
| 下一批 · 负载与任务告警 | [全机负载页](../public/app-admin.js#L945)每 10 秒刷新，CPU 或内存达到 80% 标记高负载。另有[单机历史](../src/api.mjs#L1925)、[节点离线邮件](../src/node-monitor.mjs#L88)和[定时任务](../server.mjs#L211) | 关闭浏览器后仍能发现持续高负载。可先试连续 5 分钟超阈值提醒一次，恢复通知一次，缺采样单列。显示流量采集、续费、对账上次成功时间和延迟，支持维护静默 | [调度健康][p4]、[流量聚合][o2] |
| 下一批 · 经营看板 | [管理首页](../public/app-admin.js#L828)有业务计数、资源与待办，[日报](../src/daily-reconcile.mjs#L96)有订单和流水汇总 | 按日及商品查看网关实收、钱包新增、订单消费、退款、临期台数与到期续费率。充值 100 再消费 100，现金流入只算 100。点击数字能回到明细 | [今日经营数据][tura1]、[扣除退款的收入曲线][p2] |
| 下一批 · 计划备份 | [实例备份](../src/backup-routes.mjs#L114)支持创建、恢复、暂停和重试 | 先确认 PVE 或 PBS 侧是否已有计划，再决定接入已有策略或由面板排程。按实例设窗口和保留份数，新副本失败时保留可用旧副本。抽样恢复到隔离环境并记录结果 | [定时任务][b1]、[保留策略][b2] |
| 多人管理时优先 · 岗位授权 | 已有[管理与客户角色检查](../src/api.mjs#L7017)、资源归属及审计 | 拆分只读、客服、运维、财务。客服可回单，服务端拒绝其[调账](../src/api.mjs#L6707)或[确认提现](../src/api.mjs#L6803)。大额操作按设定阈值由另一人复核 | [审批角色和连审判断][v3]、[资源范围][n2] |
| 工单量增长时 · 客服效率 | 已有[优先级与 SLA 截止时间](../src/api.mjs#L3390)、[指派和内部回复](../src/api.mjs#L6813) | 增加附件、预设回复、临期提醒与逾期升级。测试紧急单无人回复时仅提醒一次，内部备注不计客户首次收到答复 | [附件][tura4]、[自动化][tura2]、[预设回复][f2] |
| 企业客户出现时 · 月结与开票 | 订单、余额、充值、退款和流水可追踪 | 先提供按月下载的消费明细，保存出账时客户资料与价格。客户改资料后历史单据仍一致。需要开票时再增加抬头、申请、退回和交付记录 | [账单快照][p3]、[周期账单][v2]、[开票申请][v4] |
| 大客户多实例时 · 账号配额 | 已有[实例级端口、快照、备份上限](../src/api.mjs#L6330) | 可选按账号汇总 CPU、内存、磁盘、带宽、流量与端口占用。并发购买时把待交付资源计入预留，取消后释放 | [用户资源上限][o1] |
| 确有渠道合作时 · 开放接口 | 已有[面板 API](api.md)和会话鉴权 | 增加可限定资源范围、可撤销的 API 凭据，提供开通、续费、停机等出站事件。验证重复投递可去重、失败可重放、撤销后立即失效。推广返佣独立评估 | [事件投递队列][tura3]、[返佣提现审核][tura5] |

## 取舍

PVE 直连、实例认领、重装救援、控制台、磁盘扩容计费、普通 NAT、流量增购和实例过户已有业务基础。当前优先完善收款、续费、归属追溯与持续值守。保留现有钱包预付模式，暂缓通用插件市场、上游分销体系及完整机柜资产管理。网站托管与域名端口映射按已确定的产品方向继续排除。

[tura1]: https://github.com/25Cloud/TuraIDC/blob/536db0433aa2cb54513d3fc86902a938f8247c32/backend/app/Services/System/DashboardService.php#L96
[tura2]: https://github.com/25Cloud/TuraIDC/blob/536db0433aa2cb54513d3fc86902a938f8247c32/backend/app/Services/Ticket/TicketAutomationService.php#L39
[tura3]: https://github.com/25Cloud/TuraIDC/blob/536db0433aa2cb54513d3fc86902a938f8247c32/backend/app/Services/OpenApi/OpenWebhookService.php#L155
[tura4]: https://github.com/25Cloud/TuraIDC/blob/536db0433aa2cb54513d3fc86902a938f8247c32/backend/app/Services/Ticket/TicketService.php#L96
[tura5]: https://github.com/25Cloud/TuraIDC/blob/536db0433aa2cb54513d3fc86902a938f8247c32/backend/app/Services/Admin/V2/AdminReferralWithdrawalActionV2Service.php#L20
[v1]: https://github.com/CNVioletTech/violet-idc/blob/edf8fd8f6033f981b7a696605f39596097a0b189/backend/biz/service/billing_engine/reminders.go#L31
[v2]: https://github.com/CNVioletTech/violet-idc/blob/edf8fd8f6033f981b7a696605f39596097a0b189/backend/biz/service/billing_engine/invoice_generation.go#L28
[v3]: https://github.com/CNVioletTech/violet-idc/blob/edf8fd8f6033f981b7a696605f39596097a0b189/backend/biz/service/approval_service/engine.go#L172
[v4]: https://github.com/CNVioletTech/violet-idc/blob/edf8fd8f6033f981b7a696605f39596097a0b189/backend/biz/service/fapiao_service/requests.go#L70
[p1]: https://github.com/Paymenter/Paymenter/blob/a6f0456eeddbf6d9927e8800211c3446927f640e/extensions/Gateways/Stripe/Stripe.php#L182
[p2]: https://github.com/Paymenter/Paymenter/blob/a6f0456eeddbf6d9927e8800211c3446927f640e/app/Admin/Widgets/Revenue.php#L46
[p3]: https://github.com/Paymenter/Paymenter/blob/a6f0456eeddbf6d9927e8800211c3446927f640e/app/Services/Invoice/CreateInvoiceSnapshotService.php#L12
[p4]: https://github.com/Paymenter/Paymenter/blob/a6f0456eeddbf6d9927e8800211c3446927f640e/app/Admin/Widgets/CronStat/CronOverview.php#L18
[f1]: https://github.com/FOSSBilling/FOSSBilling/blob/d3eca9fb75096a824b2e3414fac542cdebdb3315/src/modules/Invoice/ServicePaymentRecovery.php#L32
[f2]: https://github.com/FOSSBilling/FOSSBilling/blob/d3eca9fb75096a824b2e3414fac542cdebdb3315/src/modules/Support/Service.php#L1497
[o1]: https://github.com/oneclickvirt/oneclickvirt/blob/f7e38e482ec6930e0696cbb0903f4f55b8d52efc/server/service/userquota/quota.go#L134
[o2]: https://github.com/oneclickvirt/oneclickvirt/blob/f7e38e482ec6930e0696cbb0903f4f55b8d52efc/server/service/traffic/history.go#L25
[b1]: https://github.com/opennebula/one/blob/3a41b5eeff46b435b1aafa9c46e51d6754ea11cc/src/vm/BackupJob.cc#L196
[b2]: https://github.com/opennebula/one/blob/3a41b5eeff46b435b1aafa9c46e51d6754ea11cc/src/vm/BackupJob.cc#L446
[n1]: https://github.com/netbox-community/netbox/blob/4deb552218ba7223b3c6602a588b40c35e8e631b/docs/models/ipam/ipaddress.md#L8
[n2]: https://github.com/netbox-community/netbox/blob/4deb552218ba7223b3c6602a588b40c35e8e631b/docs/administration/permissions.md#L12
[n3]: https://github.com/netbox-community/netbox/blob/4deb552218ba7223b3c6602a588b40c35e8e631b/docs/features/event-rules.md#L13
