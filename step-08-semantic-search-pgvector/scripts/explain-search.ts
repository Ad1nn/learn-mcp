// Shows how Postgres carries out a search, and when a vector index starts to matter. It uses the
// shared TEST database and a temporary table of random vectors, and leaves nothing behind.
//
//   npm run explain:search            5,000 made-up passages
//   npm run explain:search -- 2000    another number, up to 10,000
import pg from "pg";
import { DIMENSIONS } from "../src/embeddings.ts";
import { databaseUrl } from "./database-url.ts";

const passages = Math.min(Math.max(Number(process.argv[2] ?? 5000) || 5000, 100), 10_000);
const RANDOM_VECTOR = (seed: string) => `(SELECT array_agg(random() - 0.5) FROM generate_series(1, ${DIMENSIONS}) WHERE ${seed} IS NOT NULL)::vector(${DIMENSIONS})`;

const db = new pg.Client({ connectionString: databaseUrl("TEST_OWNER_URL").toString() });
db.on("error", (error) => console.error("Database connection error:", error.message));
await db.connect();
try {
  await db.query("BEGIN");
  await db.query(`CREATE TEMP TABLE trial (org_id text, line integer, embedding vector(${DIMENSIONS})) ON COMMIT DROP`);
  const explain = async (title: string) => {
    await db.query("ANALYZE trial");
    // A made-up question. It is a constant in the plan, as a real one is.
    const { rows: q } = await db.query<{ v: string }>(`SELECT ${RANDOM_VECTOR("1")}::text AS v`);
    const { rows } = await db.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, COSTS OFF, BUFFERS OFF) SELECT line FROM trial WHERE org_id = 'company-1' ORDER BY embedding <=> '${q[0]!.v}' LIMIT 3`,
    );
    console.log(`\n${title}`);
    // The question's 1,024 numbers would fill the screen.
    for (const row of rows) console.log("  " + row["QUERY PLAN"].replace(/'\[[^\]]*\]'/g, "'[question]'"));
  };
  const add = (from: number, to: number) => db.query(
    `INSERT INTO trial SELECT 'company-' || (i % 2 + 1), i, ${RANDOM_VECTOR("i")} FROM generate_series($1::int, $2::int) AS i`, [from, to]);

  await db.query("CREATE INDEX trial_by_company ON trial (org_id)");
  await db.query("CREATE INDEX trial_by_meaning ON trial USING hnsw (embedding vector_cosine_ops)");
  await db.query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");
  await add(1, 30);
  await explain("30 passages in two companies, about the size of the sample policies, with a vector index available:");
  await db.query("DROP INDEX trial_by_meaning");
  await add(31, passages);
  await explain(`${passages} passages, no vector index:`);
  await db.query("CREATE INDEX trial_by_meaning ON trial USING hnsw (embedding vector_cosine_ops)");
  await explain(`${passages} passages, with a vector index:`);
  const { rows } = await db.query<{ table: number; index: number }>(
    "SELECT pg_table_size('trial')::float8 AS table, pg_relation_size('trial_by_meaning')::float8 AS index");
  const perThousand = (bytes: number) => `${((bytes / passages) * 1000 / 1e6).toFixed(1)} MB`;
  console.log(`\nStorage per 1,000 passages: ${perThousand(rows[0]!.table)} for the rows, ${perThousand(rows[0]!.index)} for the vector index.`);
} finally {
  await db.query("ROLLBACK").catch(() => {});
  await db.end();
}
