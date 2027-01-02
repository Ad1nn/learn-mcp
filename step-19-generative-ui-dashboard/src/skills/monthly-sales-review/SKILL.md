---
name: monthly-sales-review
description: Prepares a monthly sales review from the company's real sales data, with charts, a comparison with earlier months, best sellers, top customers, a short written summary and recommendations. Use it when the user asks for a monthly review or report, how a month went, or what to do after a month's results. For one question about sales, show_dashboard alone is enough.
metadata:
  version: "2.0.0"
---

# Monthly sales review

Follow these steps in order. The review only reads data: don't record orders or change settings as part of it.

## 1. Fix the month

Use the month the user named. If they named none, use the last complete month and say which one it is. If the month isn't over yet, call it "so far", and don't judge it against a full month.

## 2. Get the numbers

1. `get_company_settings`, for the currency and the amount from which an order is large.
2. `show_dashboard` for the review month, with `from` and `to` its first and last day, `compareWith` the whole month before, and these parts in this order:
   - `key_numbers`: revenue, orders, average_order_value
   - `chart` by product
   - `chart` by customer
   - `table` products_not_sold
3. `show_dashboard` with one part, a `chart` by month, from the first day of the month five months earlier to the last day of the review month. This is the trend.
4. `list_orders` for the review month with `limit: 10`. This table lets the user look into single orders.

If the review month has no orders, say so and stop there: there is nothing to review.

## 3. Check them

- The month's total from `show_dashboard` and the total of all matching orders from `list_orders` must be equal. If they differ, tell the user both figures before anything else.
- Take every total from a tool's answer. Never add up rows yourself. For a change between two months, give both figures beside the percentage.
- A month missing from the trend had no sales. Say so instead of skipping it.

## 4. Compare with the company's own playbook

If a `company-playbook` skill is available, load it. Compare the month's revenue with its monthly sales target, and use its product terms and sign-off steps for the recommendations. If it isn't available, or has no target, say that no target was compared. Never make one up.

## 5. Write the review

Read [the summary template](references/summary-template.md) and follow it. The charts and the table are already on screen, so don't repeat their rows.
