// Does the search still find the right rule, and still say nothing when there is none? It asks
// the fixed questions in evals/retrieval.json and fails if a number is lower than "mustReach".
//
//   npm run eval:retrieval             the real model: how good the search is
//   npm run eval:retrieval -- --test   the stand-in, for the GitHub check: is the wiring right?
//
// It uses the shared TEST database, with the same SQL and the same role as the live server.
// Everything happens in one transaction that is undone at the end, so nothing is left behind.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { testEmbedder, toVector } from "../src/embeddings.ts";
import { embedRules, saveDocument, searchPolicies, searchProducts } from "../src/policies.ts";
import { databaseUrl } from "./database-url.ts";
import { actAs, DEMO_COMPANY } from "./demo-copies.ts";
import { POLICY_SETS, readPolicies, type PolicySet } from "./policy-files.ts";
import { workersAi } from "./workers-ai.ts";

type Expected = { document: string; line: number } | "abstain";
type Case = { company: PolicySet; question: string; expect: Expected };
type Scores = { found: number; abstained: number; codes: number; products: number };
type QuestionSet = { mustReach: Record<string, Scores>; policies: Case[]; codes: Case[]; products: { need: string; expect: string }[] };

const set = JSON.parse(readFileSync(join(import.meta.dirname, "..", "evals", "retrieval.json"), "utf8")) as QuestionSet;
const embedder = process.argv.includes("--test") ? testEmbedder : workersAi();
const mustReach = set.mustReach[embedder.model];
if (!mustReach) throw new Error(`evals/retrieval.json has no mustReach for ${embedder.model}.`);

const orgOf = (company: PolicySet) => `eval-${company}`;
// All questions in one call to the model.
const texts = [...set.policies, ...set.codes].map((c) => c.question).concat(set.products.map((p) => p.need));
const vectors = await embedder.embed(texts);
const ask = (text: string) => ({ text, vector: vectors[texts.indexOf(text)]!, model: embedder.model, threshold: embedder.threshold });

const db = new pg.Client({ connectionString: databaseUrl("TEST_OWNER_URL").toString() });
db.on("error", (error) => console.error("Database connection error:", error.message));
await db.connect();
try {
  await db.query("BEGIN");
  for (const company of POLICY_SETS) {
    await actAs(db, orgOf(company));
    for (const doc of readPolicies(company)) {
      await saveDocument(db, { orgId: orgOf(company), userId: "eval" }, doc, await embedRules(embedder, doc), embedder.model);
    }
  }
  await actAs(db, DEMO_COMPANY);
  const { rows: products } = await db.query<{ id: number; description: string }>(
    "SELECT product_id AS id, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [DEMO_COMPANY],
  );
  const described = await embedder.embed(products.map((p) => p.description));
  await db.query(
    `UPDATE products p SET description_embedding = r.embedding::vector, description_model = $2
     FROM jsonb_to_recordset($3::jsonb) AS r (id integer, embedding text) WHERE p.org_id = $1 AND p.product_id = r.id`,
    [DEMO_COMPANY, embedder.model, JSON.stringify(products.map((p, i) => ({ id: p.id, embedding: toVector(described[i]!) })))],
  );
  // From here on, act as the role the Worker uses, with row-level security in force.
  await db.query("GRANT sales_connector TO CURRENT_USER WITH SET TRUE");
  await db.query("SET LOCAL ROLE sales_connector");

  const check = async (c: Case, words: boolean): Promise<boolean> => {
    await actAs(db, orgOf(c.company));
    const passages = await searchPolicies(db, orgOf(c.company), ask(c.question), 3, words);
    const expected = c.expect;
    const ok = expected === "abstain"
      ? passages.length === 0
      : passages.some((p) => p.document === expected.document && p.line === expected.line);
    const got = passages.map((p) => `${p.document}:${p.line} ${p.similarity}${p.foundBy === "words" ? " (words)" : ""}`).join(", ") || "abstained";
    const wanted = expected === "abstain" ? "abstain" : `${expected.document}:${expected.line}`;
    console.log(`${ok ? "ok  " : "MISS"} ${c.company.padEnd(8)} ${c.question}\n       want ${wanted}, got ${got}`);
    return ok;
  };
  const count = async (cases: Case[], words = true) => {
    let n = 0;
    for (const c of cases) if (await check(c, words)) n++;
    return n;
  };

  console.log(`Model: ${embedder.model}. Cut-off: ${embedder.threshold.policies} for policies, ${embedder.threshold.products} for products.\n`);
  const answerable = set.policies.filter((c) => c.expect !== "abstain");
  const offTopic = set.policies.filter((c) => c.expect === "abstain");
  const scores: Scores = { found: await count(answerable), abstained: await count(offTopic), codes: 0, products: 0 };
  console.log("\nCodes, by meaning only:");
  const codesByMeaning = await count(set.codes, false);
  console.log("\nCodes, by meaning and by words:");
  scores.codes = await count(set.codes);
  console.log("\nProducts:");
  await actAs(db, DEMO_COMPANY);
  for (const { need, expect } of set.products) {
    const found = await searchProducts(db, DEMO_COMPANY, ask(need), 3);
    const ok = expect === "abstain" ? found.length === 0 : found.some((p) => p.product === expect);
    if (ok) scores.products++;
    console.log(`${ok ? "ok  " : "MISS"} ${need}\n       want ${expect}, got ${found.map((p) => `${p.product} ${p.similarity}`).join(", ") || "abstained"}`);
  }

  console.log(`\nFound in the top three: ${scores.found} of ${answerable.length}`);
  console.log(`Abstained when it should: ${scores.abstained} of ${offTopic.length}`);
  console.log(`Codes: ${scores.codes} of ${set.codes.length} (by meaning only: ${codesByMeaning})`);
  console.log(`Products: ${scores.products} of ${set.products.length}`);
  for (const [name, least] of Object.entries(mustReach) as [keyof Scores, number][]) {
    if (scores[name] < least) {
      console.error(`FAILED: ${name} is ${scores[name]} and must be at least ${least}.`);
      process.exitCode = 1;
    }
  }
} finally {
  await db.query("ROLLBACK").catch(() => {});
  await db.end();
}
