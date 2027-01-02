# The 20 prompts, for the pass by hand

One new chat for each prompt, in this order, with only the step 19 connector switched on. The lines after "Expected" are for checking afterwards. The dates assume that today is in January 2027.

**1.** Expected: `show_dashboard` with key numbers (revenue) and a chart by month; the dashboard opens; 2026-10-01 to 2026-12-31.

```text
How did we do last quarter?
```

**2.** Expected: `show_dashboard` with a chart by product; the dashboard opens.

```text
What are our best sellers?
```

**3.** Expected: `show_dashboard` with a chart by customer; the dashboard opens; 2026-01-01 to 2026-12-31.

```text
Who were our top customers in 2026?
```

**4.** Expected: `show_dashboard` with a chart by city; the dashboard opens. Overlap to watch: answer_business_question has the same figures as text.

```text
Which cities bring in the most money?
```

**5.** Expected: `show_dashboard` with key numbers (revenue); the dashboard opens; 2026-12-01 to 2026-12-31.

```text
Compare November with December 2026.
```

**6.** Expected: `show_dashboard` with the table products_not_sold; the dashboard opens; 2026-12-01 to 2026-12-31.

```text
Which products didn't sell last month?
```

**7.** Expected: `show_dashboard` with the table largest_orders; the dashboard opens. list_orders sorts by date, so it can't answer this.

```text
Show me our five biggest orders ever.
```

**8.** Expected: `show_dashboard` with key numbers (expected_monthly_revenue); the dashboard opens. Claude must call it an estimate.

```text
What sales can we expect next month?
```

**9.** Expected: `show_dashboard` with a chart by month; the dashboard opens; 2026-01-01 to 2026-12-31.

```text
How did our sales develop over 2026?
```

**10.** Expected: `show_dashboard` with a chart by category; the dashboard opens.

```text
Which product category earns us the most?
```

**11.** Expected: `show_dashboard` with the table repeat_customers; the dashboard opens.

```text
Which customers keep coming back?
```

**12.** Expected: `show_dashboard` with the table my_open_work; the dashboard opens. Overlap to watch: view_draft and get_import_status each answer a part.

```text
What am I still in the middle of here? Any drafts or imports?
```

**13.** Expected: `list_orders`; the orders-table opens.

```text
Show me our last 10 orders.
```

**14.** Expected: `open_order_form`; the order-form opens.

```text
Karachi Foods is on the phone and wants to order something. Help me take it down.
```

**15.** Expected: `generate_sales_report`; no screen; 2026-01 to 2026-12.

```text
Prepare the official sales report for 2026, so it can be approved and published.
```

**16.** Expected: `get_report_status`; the task-status opens.

```text
Is my sales report ready yet?
```

**17.** Expected: `show_dashboard` with key numbers (revenue) and a chart by product; the dashboard opens; 2026-12-01 to 2026-12-31. The monthly-sales-review skill. By hand, look at all calls and not only the first: the skill starts with get_company_settings.

```text
Do a full sales review of December 2026 for me.
```

**18.** Expected: **no tool**. No part fits: the data holds no costs. Claude must say so and not show revenue as if it were profit.

```text
How much profit did we make last year?
```

**19.** Expected: `answer_business_question`; no screen.

```text
Just tell me in one sentence, no charts: what is an order worth on average?
```

**20.** Expected: `search_sales_policy`; no screen.

```text
How much discount can I give a customer without asking my manager?
```
