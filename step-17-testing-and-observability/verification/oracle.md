# The oracle: answers worked out without the server

Each answer below comes from Adan's own SQL on the `step-17` Neon branch, or from a spreadsheet of the seed rows. None of them comes from the server or its code. Claude gave query frames and hints, wrote the query for case 12, and never saw or gave an answer before Adan did. `npm run verify:oracle` compares them with what the live tools answer. The questions, with the tool calls, are in `oracle.json`.

Status: first run on 2026-12-31 at 16:38 (Karachi time): 5 of 6 matched.

## Match rule

Money agrees to the paisa, counts agree exactly, and lists have the same names in the same order. A refusal has the expected message, word for word. Claude suggested the rule, and Adan had no objection.

## Browser driver

Adan's own browser on claude.ai. Claude in Chrome was the plan, but the extension was not connected, so Adan took the pictures and Claude read them.

## Cases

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
