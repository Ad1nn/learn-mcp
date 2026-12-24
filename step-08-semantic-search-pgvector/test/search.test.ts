import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { checkVectors, DIMENSIONS, pickEmbedder, realEmbedder, testEmbedder, toVector } from "../src/embeddings";
import { embedQuestion, searchPolicies, splitIntoRules } from "../src/policies";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, makeEnterprise } from "./db";
import { callTool, type ToolResult } from "./mcp";

// Search by meaning through the real MCP endpoint, with the stand-in embeddings model. Three
// companies: a and b share a database, and big has its own. Each has its own discount rule.

let a: SignedIn;
let b: SignedIn;
let big: SignedIn;
let none: SignedIn;

const add = (who: SignedIn, content: string, document = "discounts.md") =>
  callTool(who.token, "add_policy_document", { document, title: "Discount policy", content });
type Found = { abstained: boolean; message: string; passages: { document: string; line: number; text: string; similarity: number; foundBy: string }[] };
const search = async (who: SignedIn, question: string): Promise<Found> => {
  const result = await callTool(who.token, "search_sales_policy", { question });
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as Found;
};

beforeAll(async () => {
  [a, b, big, none] = await Promise.all(["a", "b", "big", "none"].map(newSignedInUser)) as [SignedIn, SignedIn, SignedIn, SignedIn];
  await makeEnterprise(big);
  const added = await Promise.all([
    add(a, "# Discount policy\n\n1. A discount of up to 15% is fine.\n2. Refunds take seven days.\n3. Late buyers fill in form CR-3 at the office before another delivery truck leaves."),
    add(b, "# Discount policy\n\n1. A discount of up to 10% is fine."),
    add(big, "# Discount policy\n\n1. A discount of up to 20% is fine."),
  ]);
  for (const result of added) expect(result.isError, result.content[0]!.text).toBeFalsy();
}, 90_000);

describe("search_sales_policy", () => {
  it("cites the document and line, for words the rule doesn't use", async () => {
    const { abstained, passages } = await search(a, "How much cheaper can I make it?");
    expect(abstained).toBe(false);
    expect(passages[0]).toMatchObject({ document: "discounts.md", line: 3, text: "A discount of up to 15% is fine.", foundBy: "meaning" });
  });

  it("gives each company its own rule, and never another company's passage", async () => {
    const limits = await Promise.all([a, b, big].map(async (who) => JSON.stringify(await search(who, "What discount can I give?"))));
    for (const [i, own] of ["15%", "10%", "20%"].entries()) {
      for (const limit of ["15%", "10%", "20%"]) expect(limits[i]!.includes(limit), `${own} company, ${limit}`).toBe(limit === own);
    }
  });

  it("finds nothing of the others even when the query forgets its company", async () => {
    // Row-level security on its own, in both databases.
    for (const who of [a, b, big]) {
      const { rows } = await forTenant(who, (db) => db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM policy_passages"));
      expect(rows).toEqual([{ org_id: who.orgId }]);
    }
  });

  it("abstains when nothing is close enough, and tells the model to say so", async () => {
    const found = await search(a, "What is the wifi password?");
    expect(found).toMatchObject({ abstained: true, passages: [] });
    expect(found.message).toContain("don't cover it");
  });

  it("says a company without documents has none, which is not the same as not covered", async () => {
    const found = await search(none, "What discount can I give?");
    expect(found).toMatchObject({ abstained: true, passages: [] });
    expect(found.message).toContain("no policy documents yet");
  });

  it("finds a bare code by its words, although it means nothing to the model", async () => {
    expect((await search(a, "CR-3")).passages).toMatchObject([{ line: 5, foundBy: "words" }]);
    expect((await search(b, "CR-3")).abstained).toBe(true);
  });

  it("never compares vectors made by different models", async () => {
    const asked = await embedQuestion(testEmbedder, "discount");
    expect(await forTenant(a, (db) => searchPolicies(db, a.orgId, asked))).not.toEqual([]);
    expect(await forTenant(a, (db) => searchPolicies(db, a.orgId, { ...asked, model: "another-model" }))).toEqual([]);
  });

  it("still finds a small company's rule when the vector index is used and others have many near ones", async () => {
    // As the connector would, but in a transaction that is undone: 200 near passages of b's.
    const [near] = await testEmbedder.embed(["discount"]);
    const asked = await embedQuestion(testEmbedder, "discount");
    await asOwner(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query(
          `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
           SELECT $1, document_id, 1000 + i, 'discount', $2::vector, $3 FROM policy_documents, generate_series(1, 200) AS i WHERE org_id = $1`,
          [b.orgId, toVector(near!), testEmbedder.model],
        );
        await db.query("SET LOCAL enable_seqscan = off");
        await db.query("SET LOCAL enable_sort = off");
        expect((await searchPolicies(db, a.orgId, asked)).map((p) => p.text)).toContain("A discount of up to 15% is fine.");
      } finally {
        await db.query("ROLLBACK");
      }
    });
  });
});

describe("add_policy_document", () => {
  it("replaces the earlier version completely", async () => {
    expect((await add(none, "1. A discount of 1% is fine.\n2. No refunds.", "temp.md")).structuredContent).toEqual({ document: "temp.md", rules: 2, replaced: false });
    expect((await add(none, "1. A discount of 2% is fine.", "temp.md")).structuredContent).toEqual({ document: "temp.md", rules: 1, replaced: true });
    expect((await search(none, "discount")).passages.map((p) => p.text)).toEqual(["A discount of 2% is fine."]);
  });

  it.each([
    ["too many characters", `1. ${"x".repeat(20_001)}`, /too large/],
    ["too many rules", Array.from({ length: 101 }, (_, i) => `${i + 1}. Rule.`).join("\n"), /too large: 101 rules/],
    ["text outside a rule", "Our policy is simple.\n1. No discounts.", /Line 1 is not part of a rule/],
    ["no rules", "# Only a title", /has no rules/],
  ])("refuses a document with %s, and says why", async (_name, content, reason) => {
    const result: ToolResult = await add(b, content, "bad.md");
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(reason);
  });
});

describe("cutting a document into rules", () => {
  it("keeps the line number each rule starts on, and joins the lines under it", () => {
    expect(splitIntoRules("# Title\r\n\r\n1. First rule\r\n   goes on.\r\n\r\n## Part\r\n- Second rule.")).toEqual([
      { line: 3, content: "First rule goes on." },
      { line: 7, content: "Second rule." },
    ]);
  });
});

describe("embeddings", () => {
  it("fails loudly unless every vector has 1,024 numbers", async () => {
    const good = new Array<number>(DIMENSIONS).fill(0.1);
    expect(checkVectors([good], 1)).toEqual([good]);
    expect(() => checkVectors([good.slice(1)], 1)).toThrow(/1024 numbers/);
    expect(() => checkVectors([good], 2)).toThrow(/2 vector/);
    await expect(realEmbedder(async () => ({ response: "busy" })).embed(["x"])).rejects.toThrow(/did not return/);
  });

  it("stops when the setting names no known model", () => {
    expect(() => pickEmbedder(undefined, async () => ({}))).toThrow(/EMBEDDINGS must be/);
  });
});
