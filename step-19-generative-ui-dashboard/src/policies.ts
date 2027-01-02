import type { Client } from "pg";
import { MAX_TEXTS, toVector, type Embedder } from "./embeddings.ts";

// Policy documents: cutting them into passages, saving them, and searching them and the products
// by meaning. The tools, the scripts and the eval all use this one file, so what is measured is
// what runs. As in sales.ts, $1 is always the company, and row-level security is behind it.

// Something the person can put right, so its message goes to the model.
export class PolicyProblem extends Error {}

export type Rule = { line: number; content: string };
const MAX_CHARACTERS = 20_000;
const MAX_RULE = 1_000;

// One passage per rule, with the number of the line it starts on, so an answer can cite it.
// A rule starts with "1." or "1)" or "-". A line under it without a number belongs to it.
// Headings and empty lines are skipped, and headings are not stored.
export function splitIntoRules(text: string): Rule[] {
  if (text.length > MAX_CHARACTERS) {
    throw new PolicyProblem(`The document is too large: ${text.length} characters, and the most is ${MAX_CHARACTERS}. Split it into several documents.`);
  }
  const rules: Rule[] = [];
  let open: Rule | undefined;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || /^#{1,6}\s/.test(line)) {
      open = undefined;
      continue;
    }
    const start = /^(?:\d+[.)]|[-*])\s+(.+)$/.exec(line);
    if (start) rules.push((open = { line: index + 1, content: start[1]! }));
    else if (open) open.content += ` ${line}`;
    // Refuse instead of dropping it: a rule that silently went missing would look like "not covered".
    else throw new PolicyProblem(`Line ${index + 1} is not part of a rule. Start each rule on its own line with a number, such as "1. ...".`);
  }
  if (rules.length === 0) throw new PolicyProblem('The document has no rules. Start each rule on its own line with a number, such as "1. ...".');
  if (rules.length > MAX_TEXTS) throw new PolicyProblem(`The document is too large: ${rules.length} rules, and the most is ${MAX_TEXTS}. Split it into several documents.`);
  const long = rules.find((rule) => rule.content.length > MAX_RULE);
  if (long) throw new PolicyProblem(`The rule on line ${long.line} is longer than ${MAX_RULE} characters. Split it into several rules.`);
  return rules;
}

export type PolicyDocument = { file: string; title: string; rules: Rule[] };

// The title goes in front, because a rule such as "Opened packets can't be returned" is easier to
// find when the model knows which document it came from. Only the rule itself is stored as text.
export const embedRules = (embedder: Embedder, doc: PolicyDocument): Promise<number[][]> =>
  embedder.embed(doc.rules.map((rule) => `${doc.title}: ${rule.content}`));

// Saves a document, replacing the version the company had. Call it inside a transaction, so a
// search sees all of the old version or all of the new one. Embed first: a transaction shouldn't
// wait for a model.
export async function saveDocument(
  db: Client, who: { orgId: string; userId: string }, doc: PolicyDocument, embeddings: number[][], model: string,
): Promise<{ replaced: boolean }> {
  // This row is also a lock: two people saving the same document take turns.
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO policy_documents (org_id, file, title, updated_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, file) DO UPDATE SET title = excluded.title, updated_by = excluded.updated_by, updated_at = now()
     RETURNING document_id AS id`,
    [who.orgId, doc.file, doc.title, who.userId],
  );
  const id = rows[0]!.id;
  const old = await db.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [who.orgId, id]);
  const passages = doc.rules.map((rule, i) => ({ ...rule, embedding: toVector(embeddings[i]!) }));
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, r.line, r.content, r.embedding::vector, $3
     FROM jsonb_to_recordset($4::jsonb) AS r (line integer, content text, embedding text)`,
    [who.orgId, id, model, JSON.stringify(passages)],
  );
  return { replaced: (old.rowCount ?? 0) > 0 };
}

// ------------------------------------------------------------------------ search

export type Passage = { document: string; title: string; line: number; text: string; similarity: number; foundBy: "meaning" | "words" };
export type Product = { product: string; category: string; listPrice: number; description: string; similarity: number };
type Question = { text: string; vector: number[]; model: string; threshold: Embedder["threshold"] };

export async function embedQuestion(embedder: Embedder, text: string): Promise<Question> {
  const [vector] = await embedder.embed([text]);
  return { text, vector: vector!, model: embedder.model, threshold: embedder.threshold };
}

// When the vector index is used, it picks its nearest rows first and the company filter comes
// after, so a small company could get too few. This tells pgvector to keep looking until there
// are enough. It ends with the transaction.
const KEEP_LOOKING = "SELECT set_config('hnsw.iterative_scan', 'strict_order', true)";

// Two searches in one query.
// - By meaning: the nearest passages. <=> is the cosine distance, 0 for the same direction, so 1
//   minus it is the similarity.
// - By words: passages that contain EVERY word of the question. A bare code such as "CR-3" has
//   almost no meaning to embed, so its similarity is under the threshold although the rule is
//   there. The question set showed this. A full question rarely matches this way, so it adds
//   little noise.
// A passage counts if it is near enough or has all the words. Both searches name the company.
export async function searchPolicies(db: Client, orgId: string, question: Question, limit = 3, words = true): Promise<Passage[]> {
  await db.query(KEEP_LOOKING);
  const { rows } = await db.query<Passage>(
    `WITH near AS (
       SELECT document_id, line, content, embedding <=> $2::vector AS distance
       FROM policy_passages WHERE org_id = $1 AND embedding_model = $3
       ORDER BY embedding <=> $2::vector LIMIT $4
     ), worded AS (
       SELECT document_id, line, content, embedding <=> $2::vector AS distance
       FROM policy_passages
       WHERE org_id = $1 AND embedding_model = $3 AND $7
         AND to_tsvector('english', content) @@ websearch_to_tsquery('english', $6)
       ORDER BY embedding <=> $2::vector LIMIT $4
     ), found AS (
       SELECT *, 'meaning' AS found_by FROM near WHERE 1 - distance >= $5
       UNION ALL
       SELECT *, 'words' FROM worded WHERE 1 - distance < $5
     )
     SELECT d.file AS document, d.title, f.line, f.content AS text,
            round((1 - f.distance)::numeric, 3)::float8 AS similarity, f.found_by AS "foundBy"
     FROM found f JOIN policy_documents d ON d.org_id = $1 AND d.document_id = f.document_id
     ORDER BY f.distance, d.file, f.line LIMIT $4`,
    [orgId, toVector(question.vector), question.model, limit, question.threshold.policies, question.text, words],
  );
  return rows;
}

export async function searchProducts(db: Client, orgId: string, question: Question, limit: number): Promise<Product[]> {
  // No vector index here: a catalog is short, and comparing every product is exact.
  const { rows } = await db.query<Product>(
    `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS "listPrice", p.description,
            1 - (p.description_embedding <=> $2::vector) AS similarity
     FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector, p.name LIMIT $4`,
    [orgId, toVector(question.vector), question.model, limit],
  );
  // A search always finds a nearest row, however far away it is, so "nearest" is not enough: it
  // must also be near. With nothing left, the tool abstains.
  return rows
    .filter((row) => row.similarity >= question.threshold.products)
    .map((row) => ({ ...row, similarity: Math.round(row.similarity * 1000) / 1000 }));
}

export async function hasDocument(db: Client, orgId: string, file: string): Promise<boolean> {
  const { rows } = await db.query<{ any: boolean }>("SELECT EXISTS (SELECT 1 FROM policy_documents WHERE org_id = $1 AND file = $2) AS any", [orgId, file]);
  return rows[0]!.any;
}

export async function hasPolicies(db: Client, orgId: string): Promise<boolean> {
  const { rows } = await db.query<{ any: boolean }>("SELECT EXISTS (SELECT 1 FROM policy_passages WHERE org_id = $1) AS any", [orgId]);
  return rows[0]!.any;
}
