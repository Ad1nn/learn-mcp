import { z } from "zod";

// The shape of the data that travels from a tool to its widget. The tools use these schemas as
// their outputSchema and the widgets check what they receive against them, so the two sides
// can't drift apart. Widgets import this file, so it must never import server code: everything
// it pulls in ends up in the page the person's browser runs.

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

export const ordersPageSchema = z.object({
  currency: z.string(),
  matching: z.object({ orders: z.number().int(), revenue: z.number() }).describe("Everything the filters match, on all pages."),
  orders: z.array(
    z.object({
      orderNumber: z.string(), orderDate: z.string(), customer: z.string(), city: z.string(),
      products: z.number().int(), total: z.number(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type OrdersPage = z.infer<typeof ordersPageSchema>;

export const salesSummarySchema = z.object({
  by: z.enum(SUMMARY_GROUPS),
  from: z.string().nullable(),
  to: z.string().nullable(),
  currency: z.string(),
  total: z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() }),
  rows: z.array(z.object({ label: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() })),
  truncated: z.boolean(),
});
export type SalesSummaryData = z.infer<typeof salesSummarySchema>;

export const createdOrderSchema = z.object({
  orderNumber: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  currency: z.string(),
  total: z.number(),
  items: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number(), amount: z.number() })),
});
export type CreatedOrderData = z.infer<typeof createdOrderSchema>;

// What the order form needs to draw itself. draft is what the person already said in the chat,
// not checked yet: create_order checks every name when the form is saved.
export const orderFormSchema = z.object({
  currency: z.string(),
  customers: z.array(z.object({ value: z.string().describe("What to send as the customer: the name, or the email if two share a name."), label: z.string() })),
  products: z.array(z.object({ name: z.string(), price: z.number() })),
  moreCustomers: z.boolean(),
  moreProducts: z.boolean(),
  draft: z.object({
    customer: z.string().nullable(),
    orderDate: z.string().nullable(),
    items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
  }),
});
export type OrderFormData = z.infer<typeof orderFormSchema>;

// create_order's answer when the connection dropped at the very end. The form looks for exactly
// this text: it must then ask the person to check, and not offer a plain "try again".
export const ORDER_MAY_BE_SAVED =
  "The order may not have been saved. Before trying again, use list_orders to check whether it is there, so it isn't recorded twice.";
