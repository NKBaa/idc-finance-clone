export function mailbox(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  const [local, domain, extra] = email.split('@');
  if (extra !== undefined || !local || local.length > 64 || email.length > 254 ||
      !/^[a-z0-9_+!#$%&'*=/^`{|}~?-]+(?:\.[a-z0-9_+!#$%&'*=/^`{|}~?-]+)*$/.test(local) ||
      !domain || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) return '';
  return email;
}

function configure(env = process.env) {
  const enabled = env.SMTP_ENABLED === '1';
  const host = (env.SMTP_HOST ?? '').trim();
  const secure = env.SMTP_SECURE === '1';
  const port = Number(env.SMTP_PORT || (secure ? 465 : 587));
  const from = mailbox(env.SMTP_FROM || env.SMTP_USER);
  const fromName = (env.SMTP_FROM_NAME || 'IDC 控制台').trim();
  const operatorAddresses = [...new Set((env.SMTP_ADMIN_TO ?? '').split(/[,;\s]+/).filter(Boolean).map(mailbox))];
  const configured = enabled && Boolean(host && from && !operatorAddresses.includes('')) && Number.isInteger(port) && port > 0 && port <= 65535;
  const timeout = Math.min(30000, Math.max(1000, Number(env.SMTP_TIMEOUT_MS) || 10000));
  const options = configured ? {
    host, port, secure, requireTLS: !secure,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout,
    disableFileAccess: true, disableUrlAccess: true,
  } : null;
  return { enabled, configured, operatorAddresses, from, fromName, options, transport: null };
}

export function createEmailService(env = process.env) {
  let settings = configure(env);
  return {
    get enabled() { return settings.enabled; },
    get configured() { return settings.configured; },
    get operatorAddresses() { return settings.operatorAddresses; },
    reconfigure(nextEnv = process.env) { settings = configure(nextEnv); return this; },
    async send({ to, subject, text, html }) {
      const recipient = mailbox(to);
      const config = settings;
      if (!config.options || !recipient) throw new Error('SMTP_NOT_CONFIGURED_OR_NO_RECIPIENT');
      if (!config.transport) {
        const { default: nodemailer } = await import('nodemailer');
        config.transport ||= nodemailer.createTransport(config.options);
      }
      await config.transport.sendMail({ from: { name: config.fromName, address: config.from }, to: [{ address: recipient }], subject, text, ...(html ? { html } : {}) });
    },
  };
}
