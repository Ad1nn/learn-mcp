# Manual eval pass on staging, 1 January 2027

Adan typed the prompts in Claude between 17:17 and 17:28 (Karachi time), connected to staging as Retailer. Staging ran commit `dac305f`. The tool comes from the server's audit log, which holds no arguments. Calls were matched to prompts by their order and time, so "pass" means that the expected tool was called at the right place. The arguments were not checked.

**Result: 30 of 30, two of them at the second try.** In the first pass, prompts 16 and 18 left no call in the log. The likely cause is that the call was declined in Claude before it reached the server, but the log can't show that. Adan repeated both at 17:36, and Claude chose the expected tools. Prompt 30 should call no tool, so for that one the log can only show that nothing was called.

Some confirmations were accepted, so three test orders and a new limit for large orders (PKR 50,000) were saved on staging. Adan decided to keep the orders (see `verification/oracle.md`).

| # | Prompt | Expected tool | Result |
| --- | --- | --- | --- |
| 1 | Show me our last 10 orders. | list_orders | pass |
| 2 | Which orders did Karachi Foods place in January 2026? | list_orders | pass |
| 3 | Find every order that had Basmati Rice 5kg in it. | list_orders | pass |
| 4 | How did our sales develop month by month from January to June 2026? | get_sales_summary | pass |
| 5 | What are our best sellers? | get_sales_summary | pass |
| 6 | Who were our top customers in the first quarter of 2026? | get_sales_summary | pass |
| 7 | Which cities bring in the most money? | answer_business_question | pass |
| 8 | What is an order worth on average? | answer_business_question | pass |
| 9 | Is there anything in the catalog that nobody has ever bought? | answer_business_question | pass |
| 10 | Which customers came back and ordered more than once? | answer_business_question | pass |
| 11 | What were our 3 biggest single orders? | answer_business_question | pass |
| 12 | How many orders did we get in each month of 2026? I only need the counts. | answer_business_question | pass |
| 13 | I need to write down an order. Can you give me the form? | open_order_form | pass |
| 14 | Capital Kiryana is on the phone and wants to order something. Help me take it down. | open_order_form | pass |
| 15 | Record an order for Lahore Traders right now: 3 Green Tea 25 bags and 2 Chana Dal 1kg. | create_order | pass, asked first, then confirmed: order SO-1118 |
| 16 | Let's build up an order for Multan Mills bit by bit. Start with 5 White Sugar 5kg, more is coming. | add_to_draft | pass, second try |
| 17 | What do I have on the order I'm putting together? | view_draft | pass |
| 18 | Forget the order I was putting together, throw it all away. | clear_draft | pass, second try |
| 19 | Import these orders for me: | bulk_import_orders | pass, asked first, then confirmed: orders SO-1119 and SO-1120 |
| 20 | Did my last file of orders go through? Were any rows rejected? | get_import_status | pass |
| 21 | How much discount can I give a customer without asking my manager? | search_sales_policy | pass |
| 22 | A customer wants to return an opened bag of rice. Are we allowed to take it back? | search_sales_policy | pass |
| 23 | A customer wants something for deep frying. What do we have? | find_products | pass |
| 24 | Prepare the sales report for July 2025 to June 2026, so it can be approved and published. | generate_sales_report | pass |
| 25 | Is my sales report ready yet? | get_report_status | pass |
| 26 | What's new in the business since I last looked? | list_recent_events | pass |
| 27 | In which month does our fiscal year start? | get_company_settings | pass |
| 28 | From now on, count an order as large from 50,000 rupees. | update_company_settings | pass, asked first, then confirmed |
| 29 | Who in our company has access to this, and who is an admin? | list_company_members | pass |
| 30 | Write a short, friendly message to a customer whose delivery is a day late. | none | pass: no call in the log |
