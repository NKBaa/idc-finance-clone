# IDC 功能开发规范

开发或调整 IDC 功能前，按以下清单核对客户入口、平台运营、接口与权限、状态与数据、计费与库存、执行能力和验证路径。

## 关联清单

| 影响面 | 必须核对 |
| --- | --- |
| 客户入口 | 页面入口、列表、详情、空态、加载失败、窄屏返回路径 |
| 平台运营 | 管理员入口、筛选、编辑、审计、危险操作确认 |
| API 与权限 | 会话、CSRF、角色、资源归属、幂等与输入校验 |
| 状态与数据 | SQLite/MySQL 迁移、状态恢复、重启恢复、失败重试 |
| 计费与库存 | 服务端核价、毫级金额、库存预留与释放、优惠码 |
| 执行能力 | 节点级 PVE/爱快配置、IPAM、网桥/VLAN、NAT、失败清理 |
| 验证路径 | `npm run verify`、`npm run docs`、目标环境烟测 |

## UI 约定

新功能必须复用 `public/app-core.js` 的 `tile`、`info`、`field`、`select`、`area`、`modal`、`data-table`、`statusBadge`、`alertBox` 和 `empty`，不引入第三方 UI 框架。

### 前端文件组织

前端入口 `public/app.js` 只负责加载路由，页面按领域拆在以下文件里，新页面放进对应文件：

| 文件 | 内容 |
| --- | --- |
| `app-core.js` | 渲染基础设施：`api`、`flash`、`view`、`shell`、`sidebar`、`modal`、`list`、`attachTable`、`setupForm`、`runAction`、通知 |
| `app-home.js` | 首页、钱包与账户相关弹窗、实例列表入口 |
| `app-customer.js` | 客户端页面：订购、订单、实例详情、工单、账户、安全组、IP 更换与转移 |
| `app-admin.js` | 管理后台页面与各类管理弹窗 |
| `app-router.js` | 路由表、`render`、`navigate` 与启动 |

约束：

- 共享状态（会话、品牌、语言）放在 `public/context.js`，修改会话只能用 `setSession` / `clearSession`。
- 页面模块之间不要互相 import `render` / `navigate`：用 `context.js` 的 `rerender()` / `goTo()`，路由器启动时会注册真正的实现。
- ES 模块的导入绑定是只读的。需要跨模块修改的状态（如 `loginStep`、`routeVersion`）用对象包装，通过 `.current` / `.value` 修改。
- `test/app-source.mjs` 会按 `app-core` → `app-home` → `app-customer` → `app-admin` → `app-router` 的顺序把这些文件拼回一份连续源码，很多用例按源码标记（如 `const record =`）切片。**不要改变文件顺序或把函数挪到别的文件**，否则切片会取到错位内容而静默失效。

## 节点隔离

PVE、爱快、网桥、VLAN、IP 地址池、端口范围和容量均以计算节点为单位。跨节点不得复用 IP 或公网端口；自动开通必须从订单绑定的节点解析执行配置。

## 执行能力

- PVE 只通过官方 `:8006` API 执行。
- 自动开通走持久化异步任务，失败可重试，重启后恢复未完成任务。
- 安全组规则同步到 PVE 防火墙；NAT 规则同步到节点爱快。
- 到期、宽限期、销毁、流量限额和账期重置由生命周期任务处理。
