import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// 真实SQLite + D1形状的适配器。仅用于本地测试，不声称是远程Cloudflare运行结果。
export class SQLiteD1 {
  readonly sqlite = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  failNextBatch = false;

  constructor() { this.sqlite.exec('PRAGMA foreign_keys = ON'); }
  migrate() {
    this.sqlite.exec(readFileSync('migrations/0001_cms_tables.sql', 'utf8'));
    this.sqlite.exec(readFileSync('migrations/0002_ai_content_operations.sql', 'utf8'));
  }
  prepare(query: string) { return new SQLiteStatement(this, query); }
  async exec(query: string) { this.sqlite.exec(query); return { count: 1, duration: 0 }; }
  async batch(statements: SQLiteStatement[]) {
    if (this.failNextBatch) { this.failNextBatch = false; throw new Error('Injected SQLite transaction failure'); }
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => statement.execute());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
  asD1(): D1Database { return this as unknown as D1Database; }
}

class SQLiteStatement {
  constructor(readonly db: SQLiteD1, readonly query: string, readonly values: unknown[] = []) {}
  bind(...values: unknown[]) { return new SQLiteStatement(this.db, this.query, values); }
  execute() {
    const statement = this.db.sqlite.prepare(this.query);
    const isRead = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(this.query) || /\bRETURNING\b/i.test(this.query);
    if (isRead) {
      const results = statement.all(...this.values as never[]);
      return { success: true, results, meta: { changes: /\bRETURNING\b/i.test(this.query) ? results.length : 0, last_row_id: 0 } };
    }
    const result = statement.run(...this.values as never[]);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
  async run() { return this.execute(); }
  async all() { return this.execute(); }
  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const value = this.db.sqlite.prepare(this.query).get(...this.values as never[]);
    if (!value) return null;
    return (column ? value[column] : value) as T;
  }
  async raw() { return this.execute().results.map(row => Object.values(row)); }
}

export function fakeR2() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: ArrayBuffer | Uint8Array | ReadableStream) {
      const bytes = value instanceof ReadableStream ? new Uint8Array(await new Response(value).arrayBuffer())
        : new Uint8Array(value);
      objects.set(key, bytes);
      return { key };
    },
    async get(key: string) {
      const bytes = objects.get(key);
      return bytes ? { key, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), body: new Blob([bytes]).stream() } : null;
    },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length } : null; },
    async delete(key: string) { objects.delete(key); },
  };
}
