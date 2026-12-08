import crypto from 'node:crypto';

const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

export function createDatabaseSessionStore(db, { readState = null } = {}) {
  const userUpsert = db.driver === 'mysql'
    ? `INSERT INTO users (id, username, email, name, password_hash, role, balance_milli, must_change_password, email_verified_at, email_notifications, transfer_code, organization, country, address, telegram, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE username = VALUES(username), email = VALUES(email), name = VALUES(name), password_hash = VALUES(password_hash), role = VALUES(role), balance_milli = VALUES(balance_milli), must_change_password = VALUES(must_change_password), email_verified_at = VALUES(email_verified_at), email_notifications = VALUES(email_notifications), transfer_code = VALUES(transfer_code), organization = VALUES(organization), country = VALUES(country), address = VALUES(address), telegram = VALUES(telegram), enabled = VALUES(enabled), updated_at = VALUES(updated_at)`
    : `INSERT INTO users (id, username, email, name, password_hash, role, balance_milli, must_change_password, email_verified_at, email_notifications, transfer_code, organization, country, address, telegram, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET username = excluded.username, email = excluded.email, name = excluded.name, password_hash = excluded.password_hash, role = excluded.role, balance_milli = excluded.balance_milli, must_change_password = excluded.must_change_password, email_verified_at = excluded.email_verified_at, email_notifications = excluded.email_notifications, transfer_code = excluded.transfer_code, organization = excluded.organization, country = excluded.country, address = excluded.address, telegram = excluded.telegram, enabled = excluded.enabled, updated_at = excluded.updated_at`;
  const ensureUser = async (userId) => {
    if (!readState) return;
    const user = readState().users.find((row) => row.id === userId);
    if (!user) return;
    await db.run(userUpsert, [
      user.id, user.username || null, user.email || null, user.name || user.username || `用户 ${user.id}`, user.passwordHash || '',
      user.role === 'super_admin' || user.role === 'admin' ? user.role : 'customer', Math.round(Number(user.balance || 0) * 100),
      user.mustChangePassword ? 1 : 0, user.emailVerifiedAt || null, user.emailNotifications === false ? 0 : 1, user.transferCode || null,
      user.organization || '', user.country || '', user.address || '', user.telegram || '', user.enabled === false ? 0 : 1,
      user.createdAt || new Date().toISOString(), user.updatedAt || new Date().toISOString(),
    ]);
  };
  const upsert = db.driver === 'mysql'
    ? 'INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), csrf_token = VALUES(csrf_token), expires_at = VALUES(expires_at)'
    : 'INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET user_id = excluded.user_id, csrf_token = excluded.csrf_token, expires_at = excluded.expires_at';
  return {
    async get(token) {
      if (!token) return null;
      const row = await db.get('SELECT user_id, csrf_token, expires_at FROM sessions WHERE token_hash = ?', [hash(token)]);
      if (!row) return null;
      if (Date.parse(row.expires_at) <= Date.now()) {
        await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash(token)]);
        return null;
      }
      return { userId: Number(row.user_id), csrf: row.csrf_token, until: Date.parse(row.expires_at) };
    },
    async set(token, session) {
      await ensureUser(session.userId);
      const createdAt = new Date().toISOString();
      await db.run(upsert, [hash(token), session.userId, session.csrf, new Date(session.until).toISOString(), createdAt]);
    },
    async delete(token) {
      if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash(token)]);
    },
    async deleteForUser(userId) {
      await db.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
    },
    async purgeExpired() {
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', [new Date().toISOString()]);
    },
  };
}
