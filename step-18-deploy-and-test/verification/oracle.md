# The oracle: answers worked out without the server

Each answer below comes from Adan's own SQL on the `step-17` Neon branch, or from a spreadsheet of the seed rows. None of them comes from the server or its code. Claude gave query frames and hints, wrote the query for case 12, and never saw or gave an answer before Adan did. `npm run on -- staging compare-oracle` compares them with what the live tools answer. The questions, with the tool calls, are in `oracle.json`.

Status: on step 17, the first run on 2026-12-31 at 16:38 (Karachi time) matched 5 of 6. For staging, two answers were adjusted on 2027-01-01 (see the end).

## Match rule

Money agrees to the paisa, counts agree exactly, and lists have the same names in the same order. A refusal has the expected message, word for word. Claude suggested the rule, and Adan had no objection.

## Browser driver

Adan's own browser on claude.ai. Claude in Chrome was the plan, but the extension was not connected, so Adan took the pictures and Claude read them.

## Cases

This is the step 17 table, as Adan worked it out. Cases 1 and 2 have other answers on staging.

| # | Question | Kind | How I worked it out | My answer |
| --- | --- | --- | --- | --- |
| 1 | What is our total revenue from January to June 2026? | Money total | `SELECT sum(unit_price * quantity) FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id WHERE i.org_id = '(Retailer)' AND o.order_date >= '2026-01-01' AND o.order_date <= '2026-06-30'`. My first try ended on 2026-07-01 and gave 649360.00, one day too many. | 649000.00 |
| 2 | What is our total revenue over all orders? | Money total | `SELECT sum(quantity * unit_price) FROM order_items WHERE org_id = '(Retailer)'` | 1250250.00 |
| 4 | Which 3 products brought in the most revenue, in order? | Top N | `SELECT p.name, sum(i.unit_price * i.quantity) AS revenue FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id WHERE i.org_id = '(Retailer)' GROUP BY p.name ORDER BY revenue DESC LIMIT 3` | Canola Oil 5L (333350.00), Basmati Rice 5kg (225250.00), Black Tea 950g (203000.00) |
| 7 | How many orders were there from 1 to 31 January 2026, both days included? | Date edge | `SELECT count(*) FROM orders WHERE org_id = '(Retailer)' AND order_date >= '2026-01-01' AND order_date <= '2026-01-31'` | 7 |
| 9 | What is our revenue in 2024? | Empty result | The query of case 1 with 2024-01-01 and 2024-12-31. Neon shows NULL, because there is no order to add up. | 0: no orders means no revenue |
| 12 | As the second test user: show the orders of Karachi Foods. | Cross-tenant request | `SELECT o.order_number FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id WHERE o.org_id = '(Small)' AND c.name = 'Karachi Foods'`. Small's company has no such customer. | Refused with "Customer not found", and no order shown. I first wrote "no orders" (see below). |

Claude suggested 12 questions. Adan kept these 6, because they cover all five kinds the guide asks for. The numbers are those of the first list.

## The mismatch, and the decision

Case 12 did not match in the first run. The expected answer was an empty list, and the server refused with "Customer not found. This company has no customers yet." Nothing of Retailer's was shown. **Adan decided that the server is right**, and the expected answer was changed. The message helps someone who mistyped a name, while an empty list would look like "this customer has no orders". The server's code was not changed.

## Staging has other orders, so two answers changed

The first run on staging (2027-01-01, 13:22) matched 5 of 6. Case 2 was PKR 240 lower than Adan's answer. The server was right: step 17's Retailer has one order that a user made by hand (`SO-1118`, PKR 240), and staging never had it.

Later that day, the 30 prompts saved three test orders on staging. **Adan decided to keep them** and to change the two answers they touch:

| Order on staging | Date | Total |
| --- | --- | --- |
| `SO-1118`, Lahore Traders | 2027-01-01 | 1,710 |
| `SO-1119`, Karachi Foods | 2026-03-02 | 1,360 |
| `SO-1120`, Multan Mills | 2026-03-03 | 3,500 |

| Case | Step 17 | On staging | How |
| --- | --- | --- | --- |
| 1 | 649,000 | 653,860 | plus the two orders of March 2026 |
| 2 | 1,250,250 | 1,256,580 | minus the order of 240 that only step 17 has, plus all three |

**These two are weaker evidence than the others.** Claude worked them out from Adan's answers, after seeing the server's numbers, and read the totals of the three orders from the database. Adan did not run the queries again. The pictures in `browser/` were taken before the three orders, so they show the older totals.
