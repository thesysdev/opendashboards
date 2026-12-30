import pg from "pg";

/**
 * Stands in for lib/sources/postgres/client in evals only: the same results
 * from the eval database on this machine, which the real client refuses to
 * reach (it only connects to public addresses, over TLS).
 */
type Target = { database: string };

const url = new URL(process.env.EVAL_DATABASE_URL ?? "postgres://opendashboards:opendashboards@localhost:54329/opendashboards_eval");

export async function queryPostgres(_target: Target, sql: string, params: readonly unknown[], maxRows: number) {
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY; SET LOCAL statement_timeout = 15000");
    await client.query({ text: `DECLARE c NO SCROLL CURSOR FOR ${sql.trim().replace(/;\s*$/, "")}`, values: [...params], queryMode: "extended" } as pg.QueryConfig);
    const fetched = await client.query(`FETCH ${maxRows + 1} FROM c`);
    const numeric = fetched.fields.filter((field) => [20, 21, 23, 700, 701, 1700].includes(field.dataTypeID)).map((field) => field.name);
    const rows = fetched.rows.slice(0, maxRows).map((row) => {
      for (const name of numeric) if (typeof row[name] === "string") row[name] = Number(row[name]);
      return row;
    });
    return { columns: fetched.fields.map((field) => field.name), rows, truncated: fetched.rows.length > maxRows };
  } catch (error) {
    const { PostgresError } = await import("@/lib/sources/postgres/errors");
    throw new PostgresError("bad_query", (error as Error).message);
  } finally {
    await client.end();
  }
}

export const listPostgresTables = (target: Target, schema?: string) =>
  queryPostgres(
    target,
    `SELECT c.table_schema AS schema, c.table_name AS table, t.table_type AS kind,
            string_agg(c.column_name || ' ' || c.data_type, ', ' ORDER BY c.ordinal_position) AS columns
     FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') AND ($1::text IS NULL OR c.table_schema = $1::text)
     GROUP BY 1, 2, 3 ORDER BY 1, 2`,
    [schema ?? null],
    500,
  );

export const testPostgresConnection = async () => ({ serverVersion: "16", canWrite: false });
