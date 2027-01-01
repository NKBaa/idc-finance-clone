// 管理后台的导航结构：分组、条目与分类导航栏。
import { tabs } from './ui.js';
import { t } from './i18n.js';

export const periods = [[1,'1个月'],[3,'3个月'],[6,'6个月'],[12,'12个月'],[24,'24个月'],[36,'36个月']];
export const adminSections = [
  ['overview', '运营总览', '/admin/overview'],
  ['insights','经营分析','/admin/insights'],
  ['watch','告警与调度','/admin/watch'],
  ['mapping-history','端口归属历史','/admin/mapping-history'],
  ['plans','备份计划','/admin/plans'],
  ['finance-review','财务复核与开票','/admin/finance-review'],
  ['permissions','岗位与配额','/admin/permissions'],
  ['integrations','开放接口','/admin/integrations'],
  ['products', '商品管理', '/admin/products'],
  ['users', '用户列表', '/admin/users'],
  ['realname', '实名认证', '/admin/realnames'],
  ['instances', '实例台账', '/admin/instances'],
  ['vms', '虚拟机列表', '/admin/vms'],
  ['vm-load', '虚拟机负载', '/admin/vm-load'],
  ['nodes', '计算节点', '/admin/compute-nodes'],
  ['ipam', 'IP 地址池', '/admin/ip-addresses'],
  ['ipv6-pool', 'IPv6 地址库', '/admin/ipv6-addresses'],
  ['nat', 'NAT 规则', '/admin/nat-rules'],
  ['ip-changes', 'IP 更换', '/admin/ip-changes'],
  ['backups', '云端备份', '/admin/backups'],
  ['tickets', '工单处理', '/admin/tickets'],
  ['orders', '订单交付', '/admin/orders'],
  ['recharges', '充值记录', '/admin/recharges'],
  ['withdrawals', '提现审核', '/admin/withdrawals'],
  ['billing-settings', '货币与支付网关', '/admin/billing-settings'],
  ['reconcile', '资金对账', '/admin/reconcile'],
  ['coupons', '优惠码', '/admin/coupons'],
  ['branding', '站点与品牌', '/admin/branding'],
  ['notices', '公告管理', '/admin/notices'],
  ['help-docs', '帮助文档', '/admin/help-docs'],
  ['operations', '运维通知', '/admin/operations'],
  ['config', '系统配置', '/admin/system-config'],
  ['auth-settings', '身份验证与安全', '/admin/auth-settings'],
  ['email', '邮件服务与验证', '/admin/email'],
  ['assistant', 'AI 配置助手', '/admin/assistant'],
  ['jobs', '异步任务', '/admin/jobs'],
  ['lifecycle', '生命周期日志', '/admin/lifecycle-logs'],
  ['email-logs', '邮件投递日志', '/admin/email-logs'],
  ['audit', '操作审计', '/admin/audit'],
  ['log-cleanup', '日志清理', '/admin/log-cleanup']
];
export const adminGroups = [
  ['dashboard', '数据看板', 'pulse', ['overview']],
  ['finance', '财务管理', 'wallet', ['orders', 'recharges', 'withdrawals', 'billing-settings', 'reconcile', 'insights', 'finance-review'], 'finance'],
  ['users', '用户管理', 'user', ['users', 'realname', 'permissions'], 'realnames'],
  ['support', '工单处理', 'tickets', ['tickets'], 'tickets'],
  ['catalog', '商品与营销', 'cart', ['products', 'coupons']],
  ['instances', '实例管理', 'server', ['instances', 'vms', 'vm-load', 'nodes', 'backups', 'plans', 'watch', 'config:templates']],
  ['network', '网络管理', 'network', ['ipam', 'ipv6-pool', 'nat', 'mapping-history', 'ip-changes'], 'ipChanges'],
  ['content', '站点内容', 'book', ['branding', 'notices', 'help-docs', 'operations']],
  ['settings', '系统设置', 'cog', ['config:runtime', 'integrations', 'auth-settings', 'config:identity', 'config:security', 'config:social', 'config:delivery', 'config:lifecycle', 'config:monitoring', 'config:reconcile', 'config:epay', 'email', 'assistant']],
  ['logs', '日志中心', 'file', ['jobs', 'lifecycle', 'email-logs', 'audit', 'log-cleanup']]
];
export const adminSidebarGroups = [
  ['业务运营', ['finance', 'users', 'support', 'catalog']],
  ['资源管理', ['instances', 'network']],
  ['平台设置', ['content', 'settings', 'logs']],
];
const adminEntryMeta = {
  'config:epay': ['config:epay', '易支付参数', '/admin/system-config?group=epay'],
  'config:identity': ['config:identity', '实名渠道参数', '/admin/system-config?group=identity'],
  'config:security': ['config:security', '安全与反代', '/admin/system-config?group=security'],
  'config:social': ['config:social', '社交账户开关', '/admin/system-config?group=social'],
  'config:runtime': ['config:runtime', '服务运行参数', '/admin/system-config?group=runtime'],
  'config:delivery': ['config:delivery', '全局交付设置', '/admin/system-config?group=delivery'],
  'config:lifecycle': ['config:lifecycle', '生命周期与冷却', '/admin/system-config?group=lifecycle'],
  'config:monitoring': ['config:monitoring', '节点监控告警', '/admin/system-config?group=monitoring'],
  'config:reconcile': ['config:reconcile', '资金对账设置', '/admin/system-config?group=reconcile'],
  'config:templates': ['config:templates', '模板下载设置', '/admin/system-config?group=templates'],
};
const adminSectionMap = new Map(adminSections.map(item => [item[0], item]));
export const resolveAdminEntry = key => adminEntryMeta[key] || adminSectionMap.get(key);
// 按导航顺序列出管理功能，同时允许输入中文名称、当前语言名称或路由关键字。
export function adminSearchEntries(value) {
  const query = value.trim().toLowerCase();
  return adminGroups.flatMap(([, group, glyph, keys]) => keys.map(key => {
    const [, name, href] = resolveAdminEntry(key);
    return { group, glyph, key, name, href };
  })).filter(({ group, name, key, href }) => !query ||
    [name, group, t(name), t(group), key, href].some(text => text.toLowerCase().includes(query)));
}
const activeAdminEntry = section => {
  if (section !== 'config') return section;
  const group = new URLSearchParams(location.search).get('group') || 'runtime';
  return adminEntryMeta[`config:${group}`] ? `config:${group}` : 'config:runtime';
};
export function adminGroupFor(section) {
  const entry = activeAdminEntry(section);
  return adminGroups.find(([, , , keys]) => keys.includes(entry));
}
export function adminNav(activeSection) {
  const keys = adminGroupFor(activeSection)?.[3];
  return keys?.length > 1 ? tabs(keys.map(resolveAdminEntry), activeAdminEntry(activeSection)) : '';
}
