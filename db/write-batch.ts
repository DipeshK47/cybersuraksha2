import { SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { getDb } from ".";

const dialect = new SQLiteAsyncDialect();
type Statement = SQL | { toSQL: () => { sql: string; params: unknown[] } };

export function writeBatch(statements: Statement[]) {
  const client = getDb().$client;
  return client.batch<Record<string, unknown>>(statements.map(statement => {
    const query = statement instanceof SQL ? dialect.sqlToQuery(statement) : statement.toSQL();
    return client.prepare(query.sql).bind(...query.params);
  }));
}
