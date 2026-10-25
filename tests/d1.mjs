import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// A real SQLite engine behind D1's small prepared-statement interface.
export function memoryD1(schema = true, strictBind = true) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (schema) sqlite.exec(readFileSync(new URL('../cloudflare/schema.sql', import.meta.url), 'utf8'));
  const db = {
    sqlite,
    withSession(mode) {
      if (mode !== 'first-primary') throw new Error('Security session must start at primary');
      return db;
    },
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let params;
      return {
        bind(...values) { params = values; return this; },
        runSync() {
          if (!params && strictBind) throw new Error('All admin SQL must use bind()');
          const result = statement.run(...(params || []));
          return { success: true, meta: { changes: Number(result.changes) } };
        },
        async run() { return this.runSync(); },
        async first() {
          if (!params && strictBind) throw new Error('All admin SQL must use bind()');
          return statement.get(...(params || [])) || null;
        },
        async all() {
          if (!params && strictBind) throw new Error('All admin SQL must use bind()');
          return { success: true, results: statement.all(...(params || [])) };
        }
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.runSync());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    }
  };
  return db;
}

export function memoryAdminD1(strictBind = true) {
  const db = memoryD1(false, strictBind);
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/schema.sql', import.meta.url), 'utf8'));
  return db;
}
