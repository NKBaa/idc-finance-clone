# 新功能 UI 统一规范

新增后台页面和客户页面必须复用 `public/app.js` 现有组件，不引入第三方 UI 库，不另起视觉体系。

## 必须复用

- 页面结构：`view`、`pageHead`、`tile`、`list`、`adminTab`
- 数据展示：`info`、`record`、`attachTable`、`statusBadge`
- 表单：`field`、`fieldGroup`、`input`、`select`、`area`、`modal`
- 反馈：`flash`、`alertBox`、`empty`、`.form-error`
- 图标：`iconPaths` 中已有路径；新增图标只补 SVG path

## 不允许

- 不引入 Bootstrap、Ant Design、Element Plus 等 UI 框架
- 不新增与现有色板冲突的颜色变量
- 不单独实现另一套表格、弹窗、按钮或状态标签
- 不在页面内写死 `font-size`、`line-height`、主色值
- 不把敏感字段明文回显到表单

## 金额输入

数据库使用“毫”，前端表单统一让用户输入“元”：

```javascript
// 显示
formatMoney(milli) // 内部按 / 10000 显示两位小数

// 提交
Math.round(Number(values.monthlyPrice) * 10000)
```

充值、提现、商品月价、优惠码最低消费都使用 `type="number"`、`min="0.01"`、`step="0.01"`。

## 新增页面清单

Phase 1 后续页面：

- `/admin/system-config`：系统配置中心
- `/admin/pve-direct`：PVE 直连
- `/admin/compute-nodes`：计算节点
- `/admin/ip-addresses`：IP 地址池
- `/admin/nat-rules`：NAT 规则
- `/admin/coupons`：优惠码

Phase 2/3/4 后续页面：

- `/admin/jobs`：异步任务
- `/admin/realname`：实名认证
- `/admin/lifecycle-logs`：生命周期日志

每个页面在桌面和窄屏都要检查：空状态、加载失败、无权限、表单校验、保存成功提示和返回路径。
