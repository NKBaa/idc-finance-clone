import { now } from './store.mjs';
import { parsePriceYuan } from './pricing.mjs';

const bandwidthRange = { min: 1, max: 1000000 };
const priceRange = { min: 0, max: 1000000 };
const countRange = { min: 0, max: 1000 };
const dayRange = { min: 0, max: 3650 };
const minuteRange = { min: 0, max: 525600 };

export const CONFIG_FIELDS = [
  // SMTP 邮件
  { key: 'SMTP_ENABLED', label: '启用 SMTP', group: 'smtp', type: 'boolean', hotReload: true },
  { key: 'SMTP_HOST', label: 'SMTP 主机', group: 'smtp', placeholder: 'smtp.example.com', hotReload: true },
  { key: 'SMTP_PORT', label: 'SMTP 端口', group: 'smtp', type: 'number', placeholder: '587', hotReload: true },
  { key: 'SMTP_SECURE', label: 'SSL/TLS 直连', group: 'smtp', type: 'boolean', hotReload: true },
  { key: 'SMTP_USER', label: 'SMTP 用户名', group: 'smtp', hotReload: true },
  { key: 'SMTP_PASS', label: 'SMTP 密码/授权码', group: 'smtp', secret: true, hotReload: true },
  { key: 'SMTP_FROM', label: '发件邮箱', group: 'smtp', hotReload: true },
  { key: 'SMTP_FROM_NAME', label: '发件名称', group: 'smtp', placeholder: 'IDC 控制台', hotReload: true },
  { key: 'SMTP_ADMIN_TO', label: '运营收件人（逗号分隔）', group: 'smtp', hotReload: true },
  { key: 'SMTP_TIMEOUT_MS', label: 'SMTP 超时（毫秒）', group: 'smtp', type: 'number', placeholder: '10000', hotReload: true },

  // 易支付
  { key: 'EPAY_ENABLED', label: '启用易支付', group: 'epay', type: 'boolean', hotReload: true },
  { key: 'EPAY_URL', label: '支付网关地址', group: 'epay', placeholder: 'https://pay.example.com/submit.php', hotReload: true },
  { key: 'EPAY_QUERY_URL', label: '主动查单地址', group: 'epay', placeholder: 'https://pay.example.com/api.php', hotReload: true },
  { key: 'EPAY_PUBLIC_URL', label: '站点公网地址', group: 'epay', placeholder: 'https://idc.example.com', hotReload: true },
  { key: 'EPAY_PID', label: '商户 ID', group: 'epay', hotReload: true },
  { key: 'EPAY_KEY', label: '商户密钥', group: 'epay', secret: true, hotReload: true },
  { key: 'EPAY_TYPES', label: '支付渠道', group: 'epay', placeholder: 'alipay,wxpay,qqpay', hotReload: true },

  // 实名认证
  { key: 'IDENTITY_ENABLED', label: '启用实名认证渠道', group: 'identity', type: 'boolean', hotReload: true },
  { key: 'IDENTITY_REQUIRED', label: '购买前强制实名', group: 'identity', type: 'boolean', hotReload: true },
  { key: 'IDENTITY_PROVIDER', label: '实名渠道', group: 'identity', type: 'select', options: [['baidu_face', '百度人脸 (baidu_face)'], ['leaf_face', 'LeafFace (leaf_face)'], ['smapi', 'Smapi (smapi)'], ['stay33', 'Stay33 (stay33)']], hotReload: true },
  { key: 'IDENTITY_BAIDU_API_KEY', label: '百度人脸 API Key', group: 'identity', secret: true, hotReload: true },
  { key: 'IDENTITY_BAIDU_API_SECRET', label: '百度人脸 API Secret', group: 'identity', secret: true, hotReload: true },
  { key: 'IDENTITY_BAIDU_PLAN_ID', label: '百度人脸方案 ID', group: 'identity', hotReload: true },
  { key: 'IDENTITY_LEAF_APP_ID', label: 'LeafFace App ID', group: 'identity', hotReload: true },
  { key: 'IDENTITY_LEAF_APP_SECRET', label: 'LeafFace App Secret', group: 'identity', secret: true, hotReload: true },
  { key: 'IDENTITY_LEAF_API_URL', label: 'LeafFace API 地址', group: 'identity', placeholder: 'https://face.ly-y.cn', hotReload: true },
  { key: 'IDENTITY_SMAPI_APP_KEY', label: 'Smapi App Key', group: 'identity', hotReload: true },
  { key: 'IDENTITY_SMAPI_API_URL', label: 'Smapi API 地址', group: 'identity', placeholder: 'https://smapi.x1m1.cn', hotReload: true },
  { key: 'IDENTITY_SMAPI_APP_SECRET', label: 'Smapi App Secret', group: 'identity', secret: true, hotReload: true },
  { key: 'IDENTITY_SMAPI_PRODUCT_CODE', label: 'Smapi 产品编号', group: 'identity', hotReload: true },
  { key: 'IDENTITY_STAY33_API_KEY', label: 'Stay33 API Key', group: 'identity', hotReload: true },
  { key: 'IDENTITY_STAY33_API_SECRET', label: 'Stay33 API Secret', group: 'identity', secret: true, hotReload: true },
  { key: 'IDENTITY_STAY33_BIZ_CODE', label: 'Stay33 业务编号', group: 'identity', hotReload: true },
  { key: 'IDENTITY_STAY33_API_URL', label: 'Stay33 API 地址', group: 'identity', placeholder: 'https://idc.stay33.cn/realname/certapi.php', hotReload: true },

  // 安全与反代
  { key: 'TRUST_PROXY', label: '信任反向代理', group: 'security', type: 'boolean', hotReload: true },
  { key: 'PUBLIC_ORIGIN', label: '公网 Origin', group: 'security', placeholder: 'https://idc.example.com', hotReload: true },
  { key: 'IDC_SECURE_COOKIE', label: '仅 HTTPS 发送 Cookie（重启生效）', group: 'security', type: 'boolean', requiresRestart: true },

  // 社交账户（可选）
  { key: 'SOCIAL_TELEGRAM_ENABLED', label: '启用 Telegram 社交账户关联', group: 'social', type: 'boolean', hotReload: true },

  // 全局资源默认值与配额
  { key: 'GLOBAL_MAX_CPU_CORES', label: '单实例 CPU 安全上限（核，0 不限）', group: 'quotas', type: 'number', min: 0, max: 1024, placeholder: '0', hotReload: true },
  { key: 'GLOBAL_MAX_MEMORY_GB', label: '单实例内存安全上限（GB，0 不限）', group: 'quotas', type: 'number', min: 0, max: 1048576, placeholder: '0', hotReload: true },
  { key: 'GLOBAL_DEFAULT_BANDWIDTH_MBPS', label: '新商品默认带宽（Mbps）', group: 'quotas', type: 'number', ...bandwidthRange, placeholder: '100', hotReload: true },
  { key: 'GLOBAL_MIN_BANDWIDTH_MBPS', label: '升降级最小带宽（Mbps）', group: 'quotas', type: 'number', ...bandwidthRange, placeholder: '10', hotReload: true },
  { key: 'GLOBAL_MAX_BANDWIDTH_MBPS', label: '升降级最大带宽（Mbps，0 不限）', group: 'quotas', type: 'number', ...bandwidthRange, min: 0, placeholder: '1000', hotReload: true },
  { key: 'GLOBAL_BANDWIDTH_STEP_MBPS', label: '带宽调整步长（Mbps）', group: 'quotas', type: 'number', ...bandwidthRange, placeholder: '10', hotReload: true },
  { key: 'GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN', label: '带宽升降级单价（元 / Mbps / 月）', group: 'quotas', type: 'number', ...priceRange, step: 0.01, placeholder: '0.2', hotReload: true },
  { key: 'GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN', label: 'CPU 升降级单价（元 / 核 / 月）', group: 'quotas', type: 'number', ...priceRange, step: 0.01, placeholder: '5', hotReload: true },
  { key: 'GLOBAL_UPGRADE_MEMORY_UNIT_PRICE_YUAN', label: '内存升降级单价（元 / GB / 月）', group: 'quotas', type: 'number', ...priceRange, step: 0.01, placeholder: '3', hotReload: true },
  { key: 'GLOBAL_UPGRADE_TRAFFIC_UNIT_PRICE_YUAN', label: '流量升降级单价（元 / GB / 月）', group: 'quotas', type: 'number', ...priceRange, step: 0.01, placeholder: '0.01', hotReload: true },
  { key: 'GLOBAL_UPGRADE_UNLIMITED_TRAFFIC_PRICE_YUAN', label: '升级无限流量月附加费（元 / 月）', group: 'quotas', type: 'number', ...priceRange, step: 0.01, placeholder: '50', hotReload: true },
  { key: 'GLOBAL_MAX_SNAPSHOTS_PER_INSTANCE', label: '快照默认上限（个 / 实例，0 不限）', group: 'quotas', type: 'number', ...countRange, placeholder: '5', hotReload: true },
  { key: 'GLOBAL_MAX_BACKUPS_PER_INSTANCE', label: '备份默认上限（个 / 实例，0 不限）', group: 'quotas', type: 'number', ...countRange, placeholder: '3', hotReload: true },
  { key: 'GLOBAL_MAX_NAT_RULES_PER_INSTANCE', label: 'NAT 端口映射默认上限（条 / 实例，0 不限）', group: 'quotas', type: 'number', ...countRange, placeholder: '10', hotReload: true },

  // 全局交付策略
  { key: 'AUTO_PROVISION_ON_PAYMENT', label: '支付后自动开通', group: 'delivery', type: 'boolean', defaultValue: '0', hotReload: true },
  { key: 'UNPAID_ORDER_LOCK_MINUTES', label: '未支付订单占用库存时间（分钟）', group: 'delivery', type: 'number', ...minuteRange, min: 1, placeholder: '15', hotReload: true },
  { key: 'AUTO_RENEW_ENABLED', label: '启用到期自动续费', group: 'delivery', type: 'boolean', defaultValue: '1', hotReload: true },
  { key: 'AUTO_RENEW_DAYS_BEFORE', label: '到期前自动续费天数（1-29）', group: 'delivery', type: 'number', ...dayRange, min: 1, max: 29, placeholder: '3', hotReload: true },
  { key: 'AUTO_RENEW_NOTIFY_ENABLED', label: '自动续费结果邮件通知', group: 'delivery', type: 'boolean', defaultValue: '1', hotReload: true },

  // 节点监控告警
  { key: 'NODE_MONITOR_ENABLED', label: '启用节点监控', group: 'monitoring', type: 'boolean', defaultValue: '1', hotReload: true },
  { key: 'NODE_MONITOR_INTERVAL_SECONDS', label: '探测间隔（秒，10-86400）', group: 'monitoring', type: 'number', min: 10, max: 86400, placeholder: '60', hotReload: true },
  { key: 'NODE_MONITOR_FAILURES', label: '判定离线的连续失败次数（1-100）', group: 'monitoring', type: 'number', min: 1, max: 100, placeholder: '3', hotReload: true },
  { key: 'NODE_MONITOR_ALERT_ENABLED', label: '掉线与恢复时邮件通知', group: 'monitoring', type: 'boolean', defaultValue: '1', hotReload: true },
  { key: 'NODE_MONITOR_ALERT_COOLDOWN_SECONDS', label: '同一节点告警最小间隔（秒）', group: 'monitoring', type: 'number', min: 0, max: 86400, placeholder: '600', hotReload: true },

  // 资金对账
  { key: 'DAILY_RECONCILE_ENABLED', label: '启用每日资金对账', group: 'reconcile', type: 'boolean', defaultValue: '1', hotReload: true },
  { key: 'DAILY_RECONCILE_HOUR', label: '生成前一天报告的时间（北京时间 0-23 点）', group: 'reconcile', type: 'number', min: 0, max: 23, placeholder: '8', hotReload: true },

  // 生命周期全局策略
  { key: 'LIFECYCLE_WARNING_DAYS', label: '实例到期提醒提前天数', group: 'lifecycle', type: 'number', ...dayRange, placeholder: '7', hotReload: true },
  { key: 'LIFECYCLE_GRACE_DAYS', label: '实例到期宽限天数', group: 'lifecycle', type: 'number', ...dayRange, placeholder: '7', hotReload: true },
  { key: 'LIFECYCLE_TRAFFIC_WARN_RATIO', label: '流量告警比例（如 0.8 等于 80%）', group: 'lifecycle', type: 'number', min: 0.01, max: 0.99, step: 0.01, placeholder: '0.8', hotReload: true },
  { key: 'IP_COOLDOWN_MINUTES', label: '释放 IP 冷却时间（分钟，0 立即释放）', group: 'lifecycle', type: 'number', ...minuteRange, placeholder: '60', hotReload: true },
  { key: 'DELETE_BACKUPS_ON_DESTROY', label: '实例销毁时删除备份', group: 'lifecycle', type: 'boolean', defaultValue: '1', hotReload: true },

  // GitHub 系统模板目录
  { key: 'GITHUB_TOKEN', label: 'GitHub API 令牌', group: 'templates', secret: true, exportable: false, placeholder: '粘贴 GitHub Personal Access Token', hotReload: true },

  // 服务运行参数
  { key: 'HOST', label: 'HTTP 监听地址', group: 'runtime', placeholder: '127.0.0.1', requiresRestart: true },
  { key: 'PORT', label: 'HTTP 监听端口', group: 'runtime', type: 'number', placeholder: '4180', requiresRestart: true },
];
const FIELD_MAP = new Map(CONFIG_FIELDS.map((field) => [field.key, field]));

function secretEnvInfo() {
  const vaultSource = process.env.VAULT_KEY || process.env.MASTER_KEY
    ? '环境变量 (VAULT_KEY / MASTER_KEY)'
    : `密钥文件 (${process.env.VAULT_KEY_FILE || 'runtime/vault.key'})`;
  return {
    dbDriver: (process.env.DB_DRIVER || '').toLowerCase() || (/^mysql:/i.test(process.env.DATABASE_URL || '') ? 'mysql' : 'sqlite'),
    vaultSource,
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 4180),
  };
}

// 旧版价格键以「分」保存；读取时换算为「元」并归到新键，新键已有值时以新键为准。
const LEGACY_PRICE_KEYS = {
  GLOBAL_BANDWIDTH_UNIT_PRICE_CENTS: 'GLOBAL_BANDWIDTH_UNIT_PRICE_YUAN',
  GLOBAL_UPGRADE_CPU_UNIT_PRICE_CENTS: 'GLOBAL_UPGRADE_CPU_UNIT_PRICE_YUAN',
  GLOBAL_UPGRADE_MEMORY_UNIT_PRICE_CENTS: 'GLOBAL_UPGRADE_MEMORY_UNIT_PRICE_YUAN',
  GLOBAL_UPGRADE_TRAFFIC_UNIT_PRICE_CENTS: 'GLOBAL_UPGRADE_TRAFFIC_UNIT_PRICE_YUAN',
  GLOBAL_UPGRADE_UNLIMITED_TRAFFIC_PRICE_CENTS: 'GLOBAL_UPGRADE_UNLIMITED_TRAFFIC_PRICE_YUAN',
};

export function createConfigCenter(db, vault) {
  if (!vault) throw new Error('配置中心需要 VAULT_KEY');
  // values 为已保存的值；cleared 为被管理员清空的键。
  async function storedValues() {
    const rows = await db.all('SELECT config_key, encrypted_value FROM system_configs');
    const values = {};
    const cleared = new Set();
    for (const row of rows) {
      const key = FIELD_MAP.has(row.config_key) ? row.config_key : LEGACY_PRICE_KEYS[row.config_key];
      if (!key) continue;
      if (!row.encrypted_value) {
        cleared.add(key);
        continue;
      }
      try {
        const value = vault.decrypt(row.encrypted_value);
        if (key !== row.config_key) {
          if (values[key] !== undefined) continue;
          const raw = value.trim();
          const legacy = Number(raw);
          if (/^\d+$/.test(raw) || (raw && Number.isSafeInteger(legacy) && legacy >= 0)) {
            const cents = /^\d+$/.test(raw) ? BigInt(raw) : BigInt(legacy);
            const fraction = String(cents % 100n).padStart(2, '0').replace(/0+$/, '');
            values[key] = fraction ? `${cents / 100n}.${fraction}` : String(cents / 100n);
          } else {
            // 保留非法旧值以便报价校验报错，避免换算时把它当作合法金额。
            values[key] = `${value}¢`;
          }
        } else values[key] = value;
      } catch { /* ignore corrupted entry */ }
    }
    return { values, cleared };
  }
  async function load() {
    return (await storedValues()).values;
  }
  async function save(input = {}) {
    const changes = [];
    for (const [key, raw] of Object.entries(input)) {
      const field = FIELD_MAP.get(key);
      if (!field) continue;
      let value = Array.isArray(raw) ? raw.join(',') : String(raw ?? '').trim();
      if (field.secret && value === '__KEEP__') continue;
      if (value === '__CLEAR__') value = '';
      if (key === 'GITHUB_TOKEN' && value && !/^[A-Za-z0-9_]{1,255}$/.test(value)) {
        throw Object.assign(new Error('请输入有效格式的 GitHub API 令牌'), { status: 400, code: 'INVALID_INPUT' });
      }
      if (value !== '' && field.type === 'number' && field.min !== undefined) {
        const number = Number(value);
        // 只接受普通十进制写法：拒绝 1e3、0x10、Infinity 这类 Number() 能解析但运营看不懂、
        // 与后续按字符串换算价格的逻辑也不一致的值。
        const plainDecimal = /^[+-]?\d+(?:\.\d+)?$/.test(value);
        const invalidPrice = key.endsWith('_PRICE_YUAN') && parsePriceYuan(value).error;
        if (!plainDecimal || invalidPrice || !Number.isFinite(number) || number < field.min || number > field.max || (!field.step && !Number.isSafeInteger(number))) {
          throw Object.assign(new Error(`${field.label}的有效范围为 ${field.min}–${field.max}`), { status: 400, code: 'INVALID_INPUT' });
        }
      }
      changes.push({ field, value });
    }
    if (!changes.length) return [];
    const bounds = Object.fromEntries(changes.map(({ field, value }) => [field.key, value]));
    if (Object.hasOwn(bounds, 'GLOBAL_MIN_BANDWIDTH_MBPS') || Object.hasOwn(bounds, 'GLOBAL_MAX_BANDWIDTH_MBPS')) {
      const min = Number((bounds.GLOBAL_MIN_BANDWIDTH_MBPS ?? process.env.GLOBAL_MIN_BANDWIDTH_MBPS) || 10);
      const max = Number((bounds.GLOBAL_MAX_BANDWIDTH_MBPS ?? process.env.GLOBAL_MAX_BANDWIDTH_MBPS) || 1000);
      if (max > 0 && max < min) {
        throw Object.assign(new Error('升降级最大带宽须大于或等于最小带宽'), { status: 400, code: 'INVALID_INPUT' });
      }
    }
    await db.transaction(async (tx) => {
      for (const { field, value } of changes) {
        const encrypted = value === '' ? '' : vault.encrypt(value);
        await tx.run(
          tx.driver === 'mysql'
            ? 'INSERT INTO system_configs (config_key, group_name, encrypted_value, is_secret, updated_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE group_name = VALUES(group_name), encrypted_value = VALUES(encrypted_value), is_secret = VALUES(is_secret), updated_at = VALUES(updated_at)'
            : 'INSERT INTO system_configs (config_key, group_name, encrypted_value, is_secret, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(config_key) DO UPDATE SET group_name = excluded.group_name, encrypted_value = excluded.encrypted_value, is_secret = excluded.is_secret, updated_at = excluded.updated_at',
          [field.key, field.group, encrypted, field.secret ? 1 : 0, now()],
        );
      }
    });
    for (const { field, value } of changes) {
      if (value === '' && !field.requiresRestart && Object.hasOwn(process.env, field.key)) {
        delete process.env[field.key];
      }
    }
    return changes.map(({ field }) => field.key);
  }
  async function describe() {
    const values = await load();
    return {
      groups: [
        { id: 'smtp', name: 'SMTP 邮件', description: '发信服务器、端口、发件人及运维告警收件人；保存后立即热重载。' },
        { id: 'epay', name: '易支付', description: '在线充值网关、商户凭据与支持渠道；保存后立即热重载。' },
        { id: 'identity', name: '实名认证', description: '第三方实名渠道与强制实名开关；保存后立即热重载。' },
        { id: 'security', name: '安全与反代', description: '反向代理与 Cookie 安全策略。' },
        { id: 'social', name: '社交账户（可选）', description: '控制个人资料页是否允许关联 Telegram 等社交账户；保存后立即生效。' },
        { id: 'quotas', name: '带宽、计数与上限（全局）', description: 'CPU 和内存规格由商品定义；安全上限仅限制新购买和升配，不改动已有实例，也不替代节点容量校验。快照、备份和 NAT 上限可单独覆盖；带宽仍受节点上限约束。' },
        { id: 'delivery', name: '全局交付设置', description: '自动开通按商品、节点、全局的优先级生效。关闭自动开通的订单可在「订单交付」手动开通。' },
        { id: 'monitoring', name: '节点监控告警', description: '定时探测已启用的计算节点；节点连续探测失败判定为离线，以及恢复在线时，邮件通知管理员和 SMTP 中配置的运营收件人。' },
        { id: 'reconcile', name: '资金对账', description: '每天按北京时间汇总前一天的订单、钱包流水和在线充值，核对流水连续性、订单扣款与支付网关，并把报告发给管理员和运营收件人。' },
        { id: 'lifecycle', name: '生命周期与冷却', description: '全局管理到期提醒、宽限期、流量告警、IP 回收冷却及实例销毁时的备份清理。节点可覆盖 IP 冷却和备份清理。' },
        { id: 'templates', name: '模板下载设置', description: '用于所有节点的 GitHub Release 目录查询，保存后使用令牌对应的 API 配额。' },
        { id: 'runtime', name: '服务运行参数', description: 'HTTP 监听与启动参数（数据库默认使用 SQLite，若需切换 MySQL 请直接通过服务端环境变量配置）。' },
      ],
      fields: CONFIG_FIELDS.map((field) => ({
        ...field,
        value: field.secret ? '' : (values[field.key] ?? process.env[field.key] ?? field.defaultValue ?? ''),
        hasValue: field.secret ? Boolean(values[field.key] ?? process.env[field.key]) : undefined,
        source: Object.hasOwn(values, field.key) ? 'config-center' : (process.env[field.key] !== undefined ? 'env' : 'default'),
      })),
      runtime: secretEnvInfo(),
    };
  }
  async function exportEnvSnippet() {
    const values = await load();
    const lines = ['# 由系统配置中心导出；请勿将含密钥的文件提交到代码仓库'];
    for (const field of CONFIG_FIELDS) {
      if (field.exportable === false) continue;
      const value = Object.hasOwn(values, field.key) ? values[field.key] : (process.env[field.key] ?? '');
      if (value === '' || value === undefined) continue;
      lines.push(`${field.key}=${value}`);
    }
    return lines.join('\n') + '\n';
  }
  async function applyToEnv() {
    const { values, cleared } = await storedValues();
    for (const field of CONFIG_FIELDS) {
      if (field.requiresRestart) continue;
      if (Object.hasOwn(values, field.key)) process.env[field.key] = values[field.key];
      else if (cleared.has(field.key)) delete process.env[field.key];
    }
    return values;
  }
  return { load, save, describe, applyToEnv, exportEnvSnippet };
}
