// A small stand-in for Claude, to try the built widgets with sample data before deploying:
//   npm run preview:widgets
// It speaks the same MCP Apps messages through the official AppBridge, in a frame as locked as
// the real one. It never talks to our server.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import orderForm from "../../dist/widgets/order-form/index.html?raw";
import ordersTable from "../../dist/widgets/orders-table/index.html?raw";
import salesChart from "../../dist/widgets/sales-chart/index.html?raw";
import taskStatus from "../../dist/widgets/task-status/index.html?raw";
import { answerTool, CASES } from "./samples";

const PAGES: Record<string, string> = { "orders-table": ordersTable, "sales-chart": salesChart, "order-form": orderForm, "task-status": taskStatus };
const query = new URLSearchParams(location.search);
const widget = query.get("widget") ?? "orders-table";
const name = query.get("case") ?? Object.keys(CASES[widget]!)[0]!;
const theme = query.get("theme") === "dark" ? "dark" : "light";
document.body.className = theme;

const nav = document.querySelector("nav")!;
for (const [w, cases] of Object.entries(CASES)) {
  const row = document.createElement("div");
  row.append(`${w}: `);
  for (const c of Object.keys(cases)) {
    for (const t of ["light", "dark"]) {
      const link = document.createElement("a");
      link.href = `?widget=${w}&case=${c}&theme=${t}`;
      link.textContent = t === "light" ? c : "(dark)";
      row.append(link);
    }
  }
  nav.append(row);
}
const log = (line: string) => document.getElementById("log")!.append(`${line}\n`);

const frame = document.createElement("iframe");
// No allow-same-origin, allow-forms or allow-popups: scripts and nothing else.
frame.setAttribute("sandbox", "allow-scripts");
document.querySelector("main")!.append(frame);

const bridge = new AppBridge(null, { name: "Preview", version: "1.0.0" }, { serverTools: {}, updateModelContext: { text: {} } }, { hostContext: { theme } });
const { args, result } = CASES[widget]![name]!;
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: args });
  if (result) await bridge.sendToolResult(result);
};
bridge.onsizechange = ({ height }) => { if (height) frame.style.height = `${height}px`; };
bridge.oncalltool = async (call) => {
  log(`tool call: ${call.name} ${JSON.stringify(call.arguments)}`);
  await new Promise((done) => setTimeout(done, 300));
  return answerTool(name, call.name, call.arguments?.confirmation !== undefined);
};
bridge.onupdatemodelcontext = async (update) => {
  log(`told the model: ${JSON.stringify(update.content)}`);
  return {};
};
await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
// Like a real app: nothing may be loaded from anywhere.
const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`;
frame.srcdoc = PAGES[widget]!.replace("<head>", () => `<head>${csp}`);
