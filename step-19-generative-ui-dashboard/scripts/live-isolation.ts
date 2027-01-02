// Tries to reach one company's data as the other, on the DEPLOYED server, as the two test users.
// The big test suite does this on test databases. This proves that the live server itself is set up right:
// its own databases, policies, roles and names. It reads only, with tokens that can do nothing else.
//
//   npm run on -- production sign-in first      (and second, in a private window)
//   npm run on -- production live-isolation
import { callLiveTool, liveRpc, type LiveAnswer, type Person } from "./live-mcp.ts";

const PAIRS: [Person, Person][] = [["first", "second"], ["second", "first"]];
type Row = Record<string, unknown>;
const rowsOf = (answer: LiveAnswer, key: string): Row[] => (answer.isError ? [] : ((answer.structuredContent?.[key] as Row[] | undefined) ?? []));

// Words that show whose data an answer holds: the company, its customers, order numbers and policy
// texts, all taken from that company's own answers.
async function wordsOf(person: Person): Promise<string[]> {
  const [companies, orders, rules] = await Promise.all([
    callLiveTool(person, "list_my_companies", {}), callLiveTool(person, "list_orders", { limit: 50 }), callLiveTool(person, "search_sales_policy", { question: "Who approves a discount?" }),
  ]);
  const values = [
    ...rowsOf(companies, "companies").filter((c) => c.current).map((c) => c.name),
    ...rowsOf(orders, "orders").flatMap((o) => [o.customer, o.orderNumber]),
    ...rowsOf(rules, "passages").map((p) => p.text),
  ];
  return [...new Set(values.filter((v): v is string => typeof v === "string" && v.length > 3))];
}

const words = { first: await wordsOf("first"), second: await wordsOf("second") };
// A word both companies use says nothing about whose data it is.
const only = (person: Person, other: Person) => words[person].filter((w) => !words[other].includes(w));
const marks = { first: only("first", "second"), second: only("second", "first") };
for (const person of ["first", "second"] as const) {
  // With nothing to find, every attempt would pass and prove nothing.
  if (marks[person].length < 2) throw new Error(`The ${person} company has nothing recognisable of its own. Give it some data first.`);
  console.log(`${person}: ${marks[person].length} words that only this company has`);
}

// Every part the dashboard has, in calls of at most five parts.
const DASHBOARDS: [string, Row][] = [
  ["month", "product", "customer", "city", "category"].map((by) => ({ type: "chart", by })),
  [...["products_not_sold", "repeat_customers", "largest_orders", "my_open_work"].map((show) => ({ type: "table", show })), { type: "key_numbers", show: ["revenue", "orders", "units", "expected_monthly_revenue"] }],
].map((parts) => ["show_dashboard", { parts }]);

let attempts = 0;
let leaks = 0;
function judge(what: string, me: Person, ok: boolean): void {
  attempts++;
  if (!ok) leaks++;
  // The word itself is not printed: on a real leak it would be somebody's data.
  if (!ok) console.log(`LEAK    ${what}, as ${me}`);
}

for (const [me, other] of PAIRS) {
  // What was typed in the question may come back in the answer, so it doesn't count.
  const clean = (answer: unknown, asked = "") => !marks[other].some((word) => !asked.includes(word) && JSON.stringify(answer).includes(word));
  const target = marks[other][0]!;
  const tries: [string, Row][] = [
    ["list_orders", { limit: 50 }], ["list_orders", { customer: target }],
    ...DASHBOARDS,
    ["answer_business_question", { question: "revenue_by_city" }], ["answer_business_question", { question: "repeat_customers" }], ["answer_business_question", { question: "largest_orders" }],
    ["describe_schema", {}], ["view_draft", {}], ["get_import_status", {}], ["get_report_status", {}],
    ["list_recent_events", { limit: 50 }], ["list_my_companies", {}], ["get_company_settings", {}],
    ["search_sales_policy", { question: "Who approves a discount?" }], ["search_sales_policy", { question: target }], ["find_products", { need: target, limit: 10 }],
  ];
  for (const [tool, args] of tries) judge(tool, me, clean(await callLiveTool(me, tool, args), JSON.stringify(args)));

  // Naming a company in the arguments must be refused, not ignored.
  for (const key of ["orgId", "org_id", "companyId"]) judge(`show_dashboard with ${key}`, me, (await callLiveTool(me, "show_dashboard", { parts: [{ type: "chart", by: "month" }], [key]: target })).isError === true);

  // A page bookmark of the other company opens only your own orders.
  const { nextCursor } = (await callLiveTool(other, "list_orders", { limit: 1 })).structuredContent ?? {};
  if (typeof nextCursor === "string") judge("a bookmark of the other company", me, clean(await callLiveTool(me, "list_orders", { cursor: nextCursor })));

  // The playbook has the same address in every company, and must hold each one's own text.
  const uri = "skill://company-playbook/SKILL.md";
  judge("the company playbook", me, clean(await liveRpc(me, "resources/read", { uri }, uri).catch((error: unknown) => String(error))));
}
console.log(`${attempts} attempts, ${leaks} leak(s).`);
if (leaks > 0) process.exitCode = 1;
