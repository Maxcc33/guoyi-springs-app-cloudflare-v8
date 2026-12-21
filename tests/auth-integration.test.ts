import { beforeEach, afterEach, it, expect } from 'vitest';
import { hash as bcryptHash } from 'bcryptjs';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { onRequestPost as login } from '../functions/api/admin/login';
import { hashPassword, verifyPassword, verifyToken } from '../functions/_shared/auth';
import type { AdminEnv } from '../functions/_shared/auth';
let db: SQLiteD1, env: AdminEnv;
const request = (password: string, ip = '192.0.2.1') => new Request('https://guoyisprings.com/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify({ username: 'admin', password }) });
beforeEach(() => { db = new SQLiteD1(); db.migrate(); env = { DB: db.asD1(), R2: fakeR2() as unknown as R2Bucket, R2_PUBLIC_URL: 'https://media.example.com', ADMIN_JWT_SECRET: 'auth-db-test-secret-not-for-production' }; });
afterEach(() => db.close());
it('authenticates a real legacy SHA256 account and upgrades it without resetting its password', async () => {
  const password = 'software-test-only-secret';
  const old = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password + 'guoyi_salt_2024')))).map(byte => byte.toString(16).padStart(2, '0')).join('');
  db.sqlite.prepare('UPDATE admins SET password_hash=? WHERE id=1').run(old);
  const response = await login({ env, request: request(password) } as never); expect(response.status).toBe(200);
  const data = await response.json(); expect(await verifyToken(data.token, env.ADMIN_JWT_SECRET)).toEqual({ id: 1, username: 'admin' });
  const upgraded = db.sqlite.prepare('SELECT password_hash FROM admins WHERE id=1').get()!.password_hash as string;
  expect(upgraded).toMatch(/^pbkdf2-sha256\$v1\$100000\$/); expect(await verifyPassword(password, upgraded)).toBe(true);
  expect((await login({ env, request: request(password) } as never)).status).toBe(200);
});
it('authenticates a true bcrypt account and preserves its known password through upgrade', async () => {
  const password = 'bcrypt-software-test-secret';
  db.sqlite.prepare('UPDATE admins SET password_hash=? WHERE id=1').run(await bcryptHash(password, 4));
  expect((await login({ env, request: request(password) } as never)).status).toBe(200);
  expect((await login({ env, request: request(password) } as never)).status).toBe(200);
});
it('enforces persisted login limits and generic errors while valid accounts remain usable from another IP', async () => {
  db.sqlite.prepare('UPDATE admins SET password_hash=? WHERE id=1').run(await hashPassword('known-test-password'));
  for (let attempt = 0; attempt < 30; attempt++) expect((await login({ env, request: request('incorrect-test') } as never)).status).toBe(401);
  const blocked = await login({ env, request: request('known-test-password') } as never); expect(blocked.status).toBe(429); expect(blocked.headers.get('Retry-After')).not.toBeNull();
  expect((await login({ env, request: request('known-test-password', '192.0.2.2') } as never)).status).toBe(200);
  expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM admin_login_attempts').get()?.count).toBe(2);
});
