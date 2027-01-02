// Loads one set of sample policies into a company, and embeds its product descriptions. It uses
// the real model. For a company without products, add --policies-only at the end. Run it again after changing a policy file: it replaces what was there.
//
//   npm run on -- production embed <company ID> retailer ENTERPRISE_OWNER_URL
//   npm run on -- production embed <company ID> small OWNER_URL
import pg from "pg";
import { toVector } from "../src/embeddings.ts";
import { embedRules, saveDocument } from "../src/policies.ts";
import { databaseUrl } from "./database-url.ts";
import { actAs } from "./demo-copies.ts";
import { POLICY_SETS, readPolicies } from "./policy-files.ts";
import { workersAi } from "./workers-ai.ts";

const [orgId, setName, variable, policiesOnly] = process.argv.slice(2);
const set = POLICY_SETS.find((name) => name === setName);
if (!orgId || !set || !variable) {
  console.error(`Usage: npm run on -- production embed <company ID> ${POLICY_SETS.join("|")} OWNER_URL|ENTERPRISE_OWNER_URL`);
  process.exit(1);
}

const embedder = workersAi();
const target = databaseUrl(variable);
const db = new pg.Client({ connectionString: target.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  console.log(`Embedding with ${embedder.model} for company ${orgId} on ${target.hostname} (from ${variable})`);
  // Embed everything before the transaction, so it doesn't wait for the model.
  const documents = await Promise.all(readPolicies(set).map(async (doc) => ({ doc, vectors: await embedRules(embedder, doc) })));
  await db.query("BEGIN");
  await actAs(db, orgId);
  const { rows: products } = await db.query<{ id: number; description: string }>(
    "SELECT product_id AS id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id LIMIT 100", [orgId],
  );
  // A mistyped company ID would otherwise load policies that nobody can ever see.
  if (products.length === 0 && policiesOnly !== "--policies-only") throw new Error("This company has no products here. Check the company ID and the database, and run seed-my-company first.");
  for (const { doc, vectors } of documents) {
    const { replaced } = await saveDocument(db, { orgId, userId: "embed-script" }, doc, vectors, embedder.model);
    console.log(`  ${doc.file}: ${doc.rules.length} rules${replaced ? ", replacing the old version" : ""}`);
  }
  const vectors = products.length > 0 ? await embedder.embed(products.map((p) => p.description)) : [];
  await db.query(
    `UPDATE products p SET description_embedding = r.embedding::vector, description_model = $2
     FROM jsonb_to_recordset($3::jsonb) AS r (id integer, embedding text) WHERE p.org_id = $1 AND p.product_id = r.id`,
    [orgId, embedder.model, JSON.stringify(products.map((p, i) => ({ id: p.id, embedding: toVector(vectors[i]!) })))],
  );
  await db.query("COMMIT");
  console.log(`  products: ${products.length} descriptions`);
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
