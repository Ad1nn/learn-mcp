# What the widgets showed on staging

Adan asked the prompts on claude.ai in their own browser, signed in to staging as Retailer, and took the pictures on 1 January 2027 between 13:45 and 13:48 (Karachi time). Staging ran commit `dac305f`. Claude read the numbers from the pictures and compared them.

| Picture | Prompt | What it showed | Compared with |
| --- | --- | --- | --- |
| `orders-table.png` | Show me our last 10 orders. | 107 orders, PKR 1,250,010 in total, newest first | The sum in staging's database. Oracle case 2 is discussed in `../oracle.md` |
| `sales-chart.png` | How did our sales develop month by month from January to June 2026? | PKR 649,000, 55 orders, 783 units | Same as oracle case 1 |
| `order-form.png` | Open the order form. | An empty form with a total of PKR 0. Nothing was saved | No case |
| `report-status.png` | Is my sales report ready yet? | July 2025 to June 2026, waiting for approval: PKR 649,000, and 7 orders in January 2026 | January is the same as oracle case 7 |

The pictures show the top part of each view. The browser's console was not checked for errors.
