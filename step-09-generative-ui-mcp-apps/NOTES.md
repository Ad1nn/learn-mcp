Live URL: https://learn-mcp-step-09.ad1nn.workers.dev/mcp

# Step 09 notes: screens in the chat

## What changed from step 08

| Part | Where |
| --- | --- |
| The three widgets (React) | `widgets/orders-table`, `widgets/sales-chart`, `widgets/order-form` |
| What they share: connecting to the app, theme, number formats | `widgets/shared/` |
| The build: one self-contained HTML file per widget | `scripts/build-widgets.ts`, into `dist/` (not committed) |
| Serving the pages as `ui://` resources | `src/widgets.ts` |
| The data each widget expects, shared by server and widget | `src/widget-data.ts` |
| Tools linked to a widget, and the new `open_order_form` | `src/sales-tools.ts` |
| A preview page with sample data | `widgets/preview/`, `npm run preview:widgets` |

## How a widget reaches the chat

1. Claude calls a tool, such as `list_orders`. The tool's description carries the address of a page: `ui://stockroom/orders-table.html`.
2. Claude reads that page from the server and shows it in a locked frame. The page holds no data.
3. Claude hands the page the tool's result, and the page draws it.
4. When a button needs more, the page asks Claude to call a tool. The server checks the person, their company and their role again, as for any call.

## Decisions

- **The form has its own tool.** `create_order` saves at once, so a form linked to it would open after the order was saved. `open_order_form` only reads, and the Save button calls `create_order`.
- **Claude can still save an order directly** when it has every detail. Apps that show no widgets need that.
- **An order whose answer got lost is not offered a plain "try again".** The form first shows the customer's latest orders, so the order isn't recorded twice.
- **Customer names are shown as text, never as page code.** React does this by default.
- **The pages load nothing from outside**, and say so to the app.
- **Reopening the chat** shows a saved order again only in apps that keep a widget's state. In others the form opens unsaved.

## Tenant isolation

The three pages are the same for every company (tested). A company's data arrives only as the result of a tool call made with that person's token.

## Test results

Widgets, on the preview page with sample data, in a real browser: the table, chart and form were clicked through by a script, in light and dark, at phone width, and with failed and lost answers. That script is not in the repo.

Server tests, on 2026-12-24 on the two Neon test branches, run file by file: all 173 passed, in the last run of each file. Two files needed reruns:

- `orders.test.ts` hit a database time limit once, with seven files running at the same time. It passed on its own.
- `tenant-isolation.test.ts` first failed because the new form tool had no isolation check. With the check added, one run was stopped by a time limit, one lost its connection, and the next passed all 29.

`npm run eval:retrieval` with the real model gave the same scores as in step 08.

## Prompts to try

| # | Prompt | Should show |
| --- | --- | --- |
| 1 | Show me the latest orders | Orders table |
| 2 | How are sales going month by month? | Sales chart, by month |
| 3 | What are our best sellers? | Sales chart, by product |
| 4 | I want to record a new order | Empty order form |
| 5 | Start an order for Karachi Foods, 3 Black Tea 950g, and let me check it first | Order form, filled in |

## ChatGPT

Not tested: I have no paid ChatGPT plan. The widgets use only the MCP Apps standard, so they should work there.

## Practice questions

 1. A 
 2. B
 3. B
 4. D
 5. A
 6. C
 7. D
 8. C
 9. B
10. C

Score : 8/10


## Reflection

- **What I learned: I got to learn about the concept of Mcp apps 
- **What was hard, and how I got past it: Nothing That much 
- **What I will learn next on my own: I will complete  remaining topics Of agentfactory book       Chapter 20