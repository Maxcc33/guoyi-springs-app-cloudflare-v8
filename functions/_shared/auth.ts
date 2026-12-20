import { compare } from 'bcryptjs';

export interface AdminEnv {
  DB: D1Database;
  R2: R2Bucket;
  ADMIN_JWT_SECRET: string;
  R2_PUBLIC_URL: string;
  // 仅用于精确的历史初始化记录；必须由管理员显式配置为旧 SHA256 摘要。
  ADMIN_LEGACY_BOOTSTRAP_HASH?: string;
}

export interface AdminIdentity {
  id: number;
  username: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const PBKDF2_ITERATIONS = 100_000; // Cloudflare Workers WebCrypto 上限
const PBKDF2_PREFIX = 'pbkdf2-sha256$v1$100000$';
const LEGACY_SALT = 'guoyi_salt_2024';
// 0001 中的未知/伪初始化值，不把它当作任何默认密码的凭据。
const HISTORICAL_BOOTSTRAP_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhy';

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64url(value: string): Uint8Array {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    throw new Error('Invalid base64url');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const bytes = Uint8Array.from(atob(padded), char => char.charCodeAt(0));
  if (base64url(bytes) !== value) throw new Error('Noncanonical base64url');
  return bytes;
}

function validIdentity(value: unknown): value is AdminIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { id, username } = value as Partial<AdminIdentity>;
  return Number.isSafeInteger(id) && (id as number) > 0
    && typeof username === 'string' && username.trim().length > 0 && username.length <= 256;
}

function validSecret(secret: unknown): secret is string {
  return typeof secret === 'string' && secret.trim().length > 0;
}

async function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  if (!validSecret(secret)) throw new Error('JWT secret is required');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function createToken(payload: object, secret: string): Promise<string> {
  if (!validSecret(secret) || !validIdentity(payload)) throw new Error('Invalid JWT configuration or identity');
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = base64url(encoder.encode(JSON.stringify({ ...payload, iat: now, exp: now + 86400 * 7 })));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), encoder.encode(`${header}.${body}`));
  return `${header}.${body}.${base64url(new Uint8Array(signature))}`;
}

export async function verifyToken(token: string, secret: string): Promise<AdminIdentity | null> {
  try {
    if (!validSecret(secret) || typeof token !== 'string' || token.length > 8192) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    const parsedHeader = JSON.parse(decoder.decode(decodeBase64url(header)));
    if (!parsedHeader || parsedHeader.alg !== 'HS256' || parsedHeader.typ !== 'JWT') return null;
    const signatureBytes = decodeBase64url(signature);
    if (signatureBytes.length !== 32) return null;
    // WebCrypto 的 HMAC verify 负责常量时间签名校验，不使用字符串比较。
    const verified = await crypto.subtle.verify(
      'HMAC', await hmacKey(secret, 'verify'), new Uint8Array(signatureBytes).buffer, encoder.encode(`${header}.${body}`)
    );
    if (!verified) return null;
    const payload = JSON.parse(decoder.decode(decodeBase64url(body)));
    const expiration: unknown = payload?.exp;
    if (!validIdentity(payload) || typeof expiration !== 'number'
      || !Number.isSafeInteger(expiration) || expiration <= Math.floor(Date.now() / 1000)) return null;
    return { id: payload.id, username: payload.username };
  } catch {
    return null;
  }
}

export async function requireAdmin(request: Request, env: AdminEnv): Promise<AdminIdentity | null> {
  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ') || !env.DB) return null;
    const identity = await verifyToken(authorization.slice(7), env.ADMIN_JWT_SECRET);
    if (!identity) return null;
    // 已删除或改名的管理员，即使签名仍有效也不能访问后台。
    const row = await env.DB.prepare('SELECT id, username FROM admins WHERE id = ? AND username = ?')
      .bind(identity.id, identity.username).first<AdminIdentity>();
    return row && row.id === identity.id && row.username === identity.username ? identity : null;
  } catch {
    return null;
  }
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowed = ['https://guoyisprings.com', 'https://www.guoyisprings.com', 'https://guoyisprings.cn', 'https://www.guoyisprings.cn'];
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : 'https://guoyisprings.com',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

export function jsonResponse(data: unknown, status = 200, request?: Request): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (request) Object.assign(headers, corsHeaders(request));
  return new Response(JSON.stringify(data), { status, headers });
}

async function derivePassword(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt).buffer, iterations: PBKDF2_ITERATIONS }, key, 256
  );
  return new Uint8Array(bits);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

async function verifyLegacySha256(password: string, hash: string): Promise<boolean> {
  if (!/^[a-fA-F0-9]{64}$/.test(hash)) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(password + LEGACY_SALT)));
  const expected = Uint8Array.from(hash.match(/../g)!, byte => parseInt(byte, 16));
  return equalBytes(digest, expected);
}

/** 新密码只写带版本的 PBKDF2-SHA256，随机 16 字节盐、32 字节摘要。 */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || !password.length || password.length > 1024) {
    throw new Error('Invalid password');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${PBKDF2_PREFIX}${base64url(salt)}$${base64url(await derivePassword(password, salt))}`;
}

export function passwordNeedsUpgrade(hash: string): boolean {
  return !hash.startsWith(PBKDF2_PREFIX);
}

/** 保留原来的两参数调用；第三参数只扩展历史初始化记录的显式引导验证。 */
export async function verifyPassword(
  password: string,
  hash: string,
  env?: Pick<AdminEnv, 'ADMIN_LEGACY_BOOTSTRAP_HASH'>
): Promise<boolean> {
  try {
    if (typeof password !== 'string' || !password.length || password.length > 1024 || typeof hash !== 'string') return false;
    if (hash === HISTORICAL_BOOTSTRAP_HASH) {
      // 不猜测历史初始化密码；只有显式配置的真实旧摘要才能启用此记录。
      return typeof env?.ADMIN_LEGACY_BOOTSTRAP_HASH === 'string'
        && await verifyLegacySha256(password, env.ADMIN_LEGACY_BOOTSTRAP_HASH);
    }
    if (hash.startsWith('pbkdf2-')) {
      const parts = hash.split('$');
      if (parts.length !== 5 || !hash.startsWith(PBKDF2_PREFIX)) return false;
      const salt = decodeBase64url(parts[3]);
      const expected = decodeBase64url(parts[4]);
      if (salt.length !== 16 || expected.length !== 32) return false;
      return equalBytes(await derivePassword(password, salt), expected);
    }
    if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash)) {
      // bcryptjs 接受 2a/2b；2y 使用相同算法标记，显式归一化后真实验证。
      const normalized = hash.startsWith('$2y$') ? `$2b$${hash.slice(4)}` : hash;
      return await compare(password, normalized);
    }
    return await verifyLegacySha256(password, hash);
  } catch {
    return false;
  }
}
