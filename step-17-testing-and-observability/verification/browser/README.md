# What the widgets showed

Adan asked the prompts on claude.ai in their own browser, signed in as Retailer, and took the pictures on 31 December 2026. Claude read the numbers from the pictures and compared them with the oracle.

| Picture | Prompt | What it showed | Compared with the oracle |
| --- | --- | --- | --- |
| `orders-table.png` | Show me our last 10 orders. | 108 orders, PKR 1,250,250 in total, newest first | Same as case 2 |
| `sales-chart.png` | How did our sales develop month by month from January to June 2026? | PKR 649,000, 55 orders, 783 units | Same as case 1 |
| `order-form.png` | Open the order form. | An empty form with a total of PKR 0. Nothing was saved | No case |
| `report-status.png` | Is my sales report ready yet? | July 2025 to June 2026, waiting for approval: PKR 649,000, and 7 orders in January 2026 | January is the same as case 7 |

The chart picture was taken at 14:39, before the last deploy at 15:23. The other three are from the version after it. The browser's console was not checked for errors.
