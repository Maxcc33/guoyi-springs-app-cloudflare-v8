import { webcrypto, randomUUID, pbkdf2Sync } from 'node:crypto';
import { hash as bcryptHash } from 'bcryptjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdminEnv, createToken, verifyToken, requireAdmin, hashPassword, verifyPassword,
  passwordNeedsUpgrade, corsHeaders, jsonResponse,
} from '../functions/_shared/auth';
import { onRequestPost as login } from '../functions/api/admin/login';
import { onRequestPut as changePassword } from '../functions/api/admin/password';

if (!('crypto' in globalThis)) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
const encoder = new TextEncoder();
const password = `测试-${randomUUID()}`;
const secret = randomUUID();
const historicalHash = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhy';
let legacyHash: string;
let realBcrypt: string;

async function legacySha(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value + 'guoyi_salt_2024')));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}
async function signedToken(payload: unknown, header: unknown = { alg: 'HS256', typ: 'JWT' }): Promise<string> {
  const input = `${encode(header)}.${encode(payload)}`;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(input));
  return `${input}.${Buffer.from(signature).toString('base64url')}`;
}
const identity = { id: 7, username: '管理员🌿' };

// 有状态内存替身仅模拟本任务用到的 SQL；不连接远程 D1。
function database(initialHash: string | null, username = identity.username) {
  let currentHash = initialHash;
  const windows = new Map<string, { attempts: number; window_start: number }>();
  const prepare = vi.fn((sql: string) => {
    let values: unknown[] = [];
    const statement = {
      bind: (...args: unknown[]) => { values = args; return statement; },
      first: async () => {
        if (sql.includes('INSERT INTO admin_login_attempts')) {
          const [key, now, cutoff] = values as [string, number, number];
          const previous = windows.get(key);
          const row = !previous || previous.window_start <= cutoff
            ? { attempts: 1, window_start: now }
            : { attempts: previous.attempts + 1, window_start: previous.window_start };
          windows.set(key, row);
          return row;
        }
        if (sql.includes('WHERE username = ?')) {
          return currentHash !== null && values[0] === username
            ? { id: identity.id, username, password_hash: currentHash } : null;
        }
        if (sql.includes('WHERE id = ? AND username = ?')) {
          if (currentHash === null || values[0] !== identity.id || values[1] !== username) return null;
          return sql.includes('SELECT password_hash') ? { password_hash: currentHash } : { id: identity.id, username };
        }
        throw new Error(`Unexpected test SQL: ${sql}`);
      },
      run: async () => {
        if (sql.startsWith('DELETE FROM admin_login_attempts')) return { meta: { changes: 0 } };
        if (sql.startsWith('UPDATE admins SET password_hash')) {
          const matches = values[1] === identity.id && values[2] === currentHash;
          if (matches) currentHash = values[0] as string;
          return { meta: { changes: matches ? 1 : 0 } };
        }
        throw new Error(`Unexpected test SQL: ${sql}`);
      },
    };
    return statement;
  });
  const env = { DB: { prepare }, R2: {}, ADMIN_JWT_SECRET: secret, R2_PUBLIC_URL: '' } as unknown as AdminEnv;
  return { env, prepare, getHash: () => currentHash };
}
function loginRequest(body: unknown, ip = '192.0.2.10'): Request {
  return new Request('https://guoyisprings.com/api/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: 'https://guoyisprings.cn' },
    body: JSON.stringify(body),
  });
}
async function callLogin(request: Request, env: AdminEnv): Promise<Response> {
  return login({ request, env } as Parameters<typeof login>[0]) as Promise<Response>;
}
async function callPassword(request: Request, env: AdminEnv): Promise<Response> {
  return changePassword({ request, env } as Parameters<typeof changePassword>[0]) as Promise<Response>;
}

beforeAll(async () => {
  legacyHash = await legacySha(password);
  realBcrypt = await bcryptHash(password, 4);
});

describe('password hashes and explicit legacy bootstrap', () => {
  it('generates independently salted, versioned PBKDF2 hashes and verifies Unicode', async () => {
    const one = await hashPassword(password);
    const two = await hashPassword(password);
    expect(one).toMatch(/^pbkdf2-sha256\$v1\$100000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(one).not.toBe(two);
    const parts = one.split('$');
    const independentDigest = pbkdf2Sync(password, Buffer.from(parts[3], 'base64url'), 100000, 32, 'sha256');
    expect(independentDigest.toString('base64url')).toBe(parts[4]);
    expect(await verifyPassword(password, one)).toBe(true);
    expect(await verifyPassword(`${password}!`, one)).toBe(false);
    expect(passwordNeedsUpgrade(one)).toBe(false);
  });
  it('verifies real legacy SHA256, rejects wrong passwords, and flags upgrade', async () => {
    expect(await verifyPassword(password, legacyHash)).toBe(true);
    expect(await verifyPassword(password, legacyHash.toUpperCase())).toBe(true);
    expect(await verifyPassword(`${password}!`, legacyHash)).toBe(false);
    expect(passwordNeedsUpgrade(legacyHash)).toBe(true);
  });
  it.each(['$2a$', '$2b$', '$2y$'])('actually verifies %s bcrypt and flags upgrade', async prefix => {
    const hash = prefix + realBcrypt.slice(4);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword(`${password}!`, hash)).toBe(false);
    expect(passwordNeedsUpgrade(hash)).toBe(true);
  });
  it('only enables the exact historical record with an explicit real SHA256 bootstrap', async () => {
    expect(await verifyPassword(password, historicalHash)).toBe(false);
    expect(await verifyPassword(password, historicalHash, {})).toBe(false);
    expect(await verifyPassword(password, historicalHash, { ADMIN_LEGACY_BOOTSTRAP_HASH: legacyHash })).toBe(true);
    expect(await verifyPassword(`${password}!`, historicalHash, { ADMIN_LEGACY_BOOTSTRAP_HASH: legacyHash })).toBe(false);
    expect(await verifyPassword(password, historicalHash, { ADMIN_LEGACY_BOOTSTRAP_HASH: 'not-a-hash' })).toBe(false);
    const otherBcrypt = await bcryptHash(randomUUID(), 4);
    expect(await verifyPassword(password, otherBcrypt, { ADMIN_LEGACY_BOOTSTRAP_HASH: legacyHash })).toBe(false);
  });
  it.each(['', 'unknown', '$2a$invalid', 'pbkdf2-sha256$v1$100001$bad$bad', 'pbkdf2-sha256$v1$100000$bad$bad'])('rejects malformed hash %s', async hash => {
    expect(await verifyPassword(password, hash)).toBe(false);
  });
  it('rejects invalid password types and excessive lengths without throwing', async () => {
    expect(await verifyPassword({} as string, legacyHash)).toBe(false);
    expect(await verifyPassword('x'.repeat(1025), legacyHash)).toBe(false);
    await expect(hashPassword('')).rejects.toThrow();
  });
});

describe('JWT verification and admin existence', () => {
  it('roundtrips UTF-8 usernames through base64url', async () => {
    const token = await createToken(identity, secret);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(await verifyToken(token, secret)).toEqual(identity);
  });
  it('rejects signature/body tampering and wrong secret', async () => {
    const token = await createToken(identity, secret);
    const parts = token.split('.');
    const alteredSignature = `${parts[0]}.${parts[1]}.${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
    expect(await verifyToken(alteredSignature, secret)).toBeNull();
    expect(await verifyToken(`${parts[0]}.${encode({ ...identity, id: 8, exp: 9999999999 })}.${parts[2]}`, secret)).toBeNull();
    expect(await verifyToken(token, randomUUID())).toBeNull();
  });
  it('rejects malformed, padded and oversized JWT encodings', async () => {
    const token = await createToken(identity, secret);
    const [header, body, signature] = token.split('.');
    for (const invalid of ['', 'one.two', 'one.two.three.four', `${header}=.${body}.${signature}`, `${header}.${body}.!`, 'x'.repeat(8193)]) {
      expect(await verifyToken(invalid, secret)).toBeNull();
    }
  });
  it.each([undefined, null, '9999999999', 0, -1, 1.5])('rejects missing, wrong-type or expired exp %s', async exp => {
    expect(await verifyToken(await signedToken({ ...identity, exp }), secret)).toBeNull();
  });
  it('rejects exp equal to now', async () => {
    const exp = Math.floor(Date.now() / 1000);
    expect(await verifyToken(await signedToken({ ...identity, exp }), secret)).toBeNull();
  });
  it.each([
    { id: '7', username: 'name' }, { id: 0, username: 'name' }, { id: 1.2, username: 'name' },
    { id: 7, username: 1 }, { id: 7, username: '' }, { id: 7, username: ' ' },
    { id: 7, username: 'x'.repeat(257) }, {},
  ])('rejects invalid identity %#', async invalid => {
    expect(await verifyToken(await signedToken({ ...invalid, exp: Math.floor(Date.now() / 1000) + 600 }), secret)).toBeNull();
  });
  it.each([{ alg: 'none', typ: 'JWT' }, { alg: 'HS512', typ: 'JWT' }, { alg: 'HS256' }, { alg: 'HS256', typ: 'other' }])('rejects signed but invalid header %#', async header => {
    expect(await verifyToken(await signedToken({ ...identity, exp: Math.floor(Date.now() / 1000) + 600 }, header), secret)).toBeNull();
  });
  it('fails closed without a JWT secret', async () => {
    const token = await createToken(identity, secret);
    for (const missing of ['', ' ', undefined]) {
      expect(await verifyToken(token, missing as string)).toBeNull();
      await expect(createToken(identity, missing as string)).rejects.toThrow();
    }
  });
  it('requires the exact active admin id/username and fails closed on DB error', async () => {
    const token = await createToken(identity, secret);
    const request = new Request('https://guoyisprings.com/api/admin/password', { headers: { Authorization: `Bearer ${token}` } });
    expect(await requireAdmin(request, database(legacyHash).env)).toEqual(identity);
    expect(await requireAdmin(request, database(null).env)).toBeNull();
    expect(await requireAdmin(request, database(legacyHash, 'renamed').env)).toBeNull();
    const broken = database(legacyHash);
    broken.prepare.mockImplementation(() => { throw new Error('DB unavailable'); });
    expect(await requireAdmin(request, broken.env)).toBeNull();
  });
});

describe('login API and migration', () => {
  it.each([null, [], {}, { username: {}, password }, { username: identity.username, password: {} },
    { username: 'x'.repeat(257), password }, { username: identity.username, password: 'x'.repeat(1025) }])('returns generic error for invalid body %#', async body => {
    const db = database(legacyHash);
    const response = await callLogin(loginRequest(body), db.env);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: '用户名或密码错误' });
    expect(db.prepare).not.toHaveBeenCalled();
  });
  it('returns the same generic error for malformed JSON and wrong credentials', async () => {
    const db = database(legacyHash);
    const malformed = new Request('https://guoyisprings.com/api/admin/login', { method: 'POST', body: '{' });
    for (const request of [malformed, loginRequest({ username: 'missing', password }), loginRequest({ username: identity.username, password: `${password}!` })]) {
      const response = await callLogin(request, db.env);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: '用户名或密码错误' });
    }
  });
  it.each(['sha256', 'bcrypt', 'bootstrap'])('upgrades real verified %s on login with compare-and-swap', async kind => {
    const db = database(kind === 'sha256' ? legacyHash : kind === 'bcrypt' ? realBcrypt : historicalHash);
    if (kind === 'bootstrap') db.env.ADMIN_LEGACY_BOOTSTRAP_HASH = legacyHash;
    const response = await callLogin(loginRequest({ username: ` ${identity.username} `, password }), db.env);
    expect(response.status).toBe(200);
    const body = await response.json() as { token: string; username: string };
    expect(body.username).toBe(identity.username);
    expect(await verifyToken(body.token, secret)).toEqual(identity);
    expect(db.getHash()).toMatch(/^pbkdf2-sha256\$v1\$100000\$/);
    expect(await verifyPassword(password, db.getHash()!)).toBe(true);
    expect(db.prepare.mock.calls.some(([sql]) => sql.includes('WHERE id = ? AND password_hash = ?'))).toBe(true);
  });
  it('does not upgrade or allow historical bootstrap without the explicit secret', async () => {
    const db = database(historicalHash);
    expect((await callLogin(loginRequest({ username: identity.username, password }), db.env)).status).toBe(401);
    expect(db.getHash()).toBe(historicalHash);
  });
  it('does not rewrite a current PBKDF2 hash', async () => {
    const current = await hashPassword(password);
    const db = database(current);
    expect((await callLogin(loginRequest({ username: identity.username, password }), db.env)).status).toBe(200);
    expect(db.getHash()).toBe(current);
  });
  it('atomically limits an IP and resets after the window', async () => {
    const db = database(null);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      for (let i = 0; i < 30; i++) expect((await callLogin(loginRequest({ username: 'missing', password }), db.env)).status).toBe(401);
      const limited = await callLogin(loginRequest({ username: 'missing', password }), db.env);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('Retry-After'))).toBe(900);
      expect((await callLogin(loginRequest({ username: 'missing', password }, '192.0.2.11'), db.env)).status).toBe(401);
      clock.mockReturnValue(now + 900_000);
      expect((await callLogin(loginRequest({ username: 'missing', password }), db.env)).status).toBe(401);
    } finally { clock.mockRestore(); }
  });
  it('fails closed on missing secret or missing limiter table without internal details', async () => {
    const noSecret = database(legacyHash);
    noSecret.env.ADMIN_JWT_SECRET = '';
    expect((await callLogin(loginRequest({ username: identity.username, password }), noSecret.env)).status).toBe(503);
    const noTable = database(legacyHash);
    noTable.prepare.mockImplementation(() => { throw new Error('private SQL detail'); });
    const response = await callLogin(loginRequest({ username: identity.username, password }), noTable.env);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('private SQL detail');
  });
  it('does not issue a token if concurrent password change wins the migration', async () => {
    const db = database(legacyHash);
    const prepare = db.prepare.getMockImplementation()!;
    db.prepare.mockImplementation(sql => {
      const statement = prepare(sql);
      if (sql.startsWith('UPDATE admins SET password_hash')) statement.run = async () => ({ meta: { changes: 0 } });
      return statement;
    });
    const response = await callLogin(loginRequest({ username: identity.username, password }), db.env);
    expect(response.status).toBe(401);
    expect(db.getHash()).toBe(legacyHash);
  });
});

describe('password update and response headers', () => {
  it.each(['sha256', 'bcrypt', 'bootstrap', 'pbkdf2'])('verifies old %s password and writes PBKDF2', async kind => {
    const initial = kind === 'sha256' ? legacyHash : kind === 'bcrypt' ? realBcrypt : kind === 'bootstrap' ? historicalHash : await hashPassword(password);
    const db = database(initial);
    if (kind === 'bootstrap') db.env.ADMIN_LEGACY_BOOTSTRAP_HASH = legacyHash;
    const newPassword = randomUUID();
    const token = await createToken(identity, secret);
    const request = new Request('https://guoyisprings.com/api/admin/password', {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: password, newPassword }),
    });
    expect((await callPassword(request, db.env)).status).toBe(200);
    expect(await verifyPassword(newPassword, db.getHash()!)).toBe(true);
    expect(await verifyPassword(password, db.getHash()!)).toBe(false);
  });
  it('rejects invalid password types without changing the stored hash', async () => {
    const db = database(legacyHash);
    const token = await createToken(identity, secret);
    const request = new Request('https://guoyisprings.com/api/admin/password', {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ oldPassword: {}, newPassword: randomUUID() }),
    });
    expect((await callPassword(request, db.env)).status).toBe(400);
    expect(db.getHash()).toBe(legacyHash);
  });
  it('rejects wrong old password and unauthenticated change', async () => {
    const db = database(legacyHash);
    const token = await createToken(identity, secret);
    const body = JSON.stringify({ oldPassword: `${password}!`, newPassword: randomUUID() });
    const denied = new Request('https://guoyisprings.com/api/admin/password', { method: 'PUT', body });
    expect((await callPassword(denied, db.env)).status).toBe(401);
    const wrongOld = new Request('https://guoyisprings.com/api/admin/password', {
      method: 'PUT', body, headers: { Authorization: `Bearer ${token}` },
    });
    expect((await callPassword(wrongOld, db.env)).status).toBe(400);
    expect(db.getHash()).toBe(legacyHash);
  });
  it('does not overwrite a concurrently changed password', async () => {
    const db = database(legacyHash);
    const prepare = db.prepare.getMockImplementation()!;
    db.prepare.mockImplementation(sql => {
      const statement = prepare(sql);
      if (sql.startsWith('UPDATE admins SET password_hash')) statement.run = async () => ({ meta: { changes: 0 } });
      return statement;
    });
    const token = await createToken(identity, secret);
    const request = new Request('https://guoyisprings.com/api/admin/password', {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ oldPassword: password, newPassword: randomUUID() }),
    });
    expect((await callPassword(request, db.env)).status).toBe(409);
    expect(db.getHash()).toBe(legacyHash);
  });
  it('preserves the four allowed origins and provides no-store and Vary', () => {
    for (const origin of ['https://guoyisprings.com', 'https://www.guoyisprings.com', 'https://guoyisprings.cn', 'https://www.guoyisprings.cn']) {
      const request = new Request('https://guoyisprings.com/api/admin/login', { headers: { Origin: origin } });
      expect(corsHeaders(request)['Access-Control-Allow-Origin']).toBe(origin);
      const response = jsonResponse({}, 200, request);
      expect(response.headers.get('Vary')).toBe('Origin');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
    const untrusted = new Request('https://guoyisprings.com', { headers: { Origin: 'https://untrusted.example' } });
    expect(corsHeaders(untrusted)['Access-Control-Allow-Origin']).toBe('https://guoyisprings.com');
    expect(jsonResponse({}).headers.get('Cache-Control')).toBe('no-store');
  });
});
