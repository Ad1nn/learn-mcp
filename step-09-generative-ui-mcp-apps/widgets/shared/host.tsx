import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";
import "./style.css";

// Everything a widget needs from the app around it (Claude, ChatGPT). Only the MCP Apps
// standard is used here, so the same page works in each of them.

export type ToolAnswer = Awaited<ReturnType<App["callServerTool"]>>;
export const textOf = (answer: ToolAnswer): string =>
  answer.content?.map((part) => (part.type === "text" ? part.text : "")).join("\n").trim() ?? "";

type Incoming<T> = { state: "waiting" } | { state: "ready"; data: T } | { state: "problem"; message: string };

// Connects to the app, follows its colors and fonts, and waits for the tool's result. The result
// is checked against the same schema the server used, because a page should not trust that
// what arrives through someone else's app is complete.
export function useToolResult<T>(name: string, schema: z.ZodType<T>) {
  const [incoming, setIncoming] = useState<Incoming<T>>({ state: "waiting" });
  // What the model passed to the tool, such as the filters.
  const [args, setArgs] = useState<Record<string, unknown> | null>(null);
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Set before connecting: the result can arrive the moment the connection is up.
    onAppCreated: (created) => {
      created.ontoolinput = (input) => setArgs(input.arguments ?? {});
      created.ontoolcancelled = () => setIncoming({ state: "problem", message: "The request was cancelled." });
      created.ontoolresult = (result) => {
        if (result.isError) return setIncoming({ state: "problem", message: textOf(result) || "The request failed." });
        const checked = schema.safeParse(result.structuredContent);
        setIncoming(
          checked.success
            ? { state: "ready", data: checked.data }
            : { state: "problem", message: "The data for this view didn't arrive. The answer is in the chat." },
        );
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  const shown: Incoming<T> = error ? { state: "problem", message: "This view could not connect to the chat." } : incoming;
  return { app, args, incoming: shown };
}

export function Waiting({ incoming }: { incoming: { state: "waiting" } | { state: "problem"; message: string } }) {
  return incoming.state === "waiting" ? <p className="soft" role="status">Loading…</p> : <p className="problem" role="alert">{incoming.message}</p>;
}

export function show(widget: ReactNode): void {
  createRoot(document.getElementById("root")!).render(<StrictMode>{widget}</StrictMode>);
}

const plain = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
export const count = (value: number): string => plain.format(value);
export const money = (currency: string, value: number): string => `${currency} ${plain.format(value)}`;
export const plural = (n: number, one: string): string => `${count(n)} ${one}${n === 1 ? "" : "s"}`;
