Live URL: https://learn-mcp-step-05.ad1nn.workers.dev/mcp

# Step 05 notes: a sales database on Neon, designed with normal forms

## The messy spreadsheet (migration 001)

`staging.flat_sales` is Stockroom's customer's sales export, loaded as it arrived: 215 order lines, 107 orders and 11 customers across 2026, for the demo company. Each row is one order line, and it repeats the order's date, the customer's name, email and city, and the product's name, category and price. Every column is text, like a CSV file.

A fact that is stored many times can be changed in one place and not in another. Each query below runs on the dev branch. The delete and insert checks run inside a transaction that is rolled back, so nothing is changed.

### Update anomaly: one customer, two cities

Karachi Foods moved to Hyderabad in September, but only some of the later rows were changed.

```sql
SELECT customer_email, customer_city, count(*) AS rows, min(order_date) AS first, max(order_date) AS last
FROM staging.flat_sales
WHERE customer_email = 'ali@karachifoods.pk'
GROUP BY customer_email, customer_city
ORDER BY first;
```

| customer_city | rows | first | last |
| --- | --- | --- | --- |
| Karachi | 54 | 2026-01-03 | 2026-12-03 |
| Hyderabad | 17 | 2026-09-28 | 2026-12-09 |

So which city is right? The table can't say. A report of "revenue by city" counts this one customer in two cities.

The same drift happens to products. "Sunflower Oil 1L" is typed "Sunflower oil 1 L" on 6 of its 16 rows, and "Moong Dal 1kg" is filed under "Dals" on 3 rows and under "Pulses" on 6.

### Delete anomaly: lose a sale, lose the customer

Sukkur Supplies appears on exactly one row.

```sql
BEGIN;
DELETE FROM staging.flat_sales
WHERE order_number = (SELECT order_number FROM staging.flat_sales WHERE customer_name = 'Sukkur Supplies');
SELECT count(*) FROM staging.flat_sales WHERE customer_email = 'orders@sukkursupplies.pk';  -- 0
ROLLBACK;
```

Cancelling that one order also deletes the only record of the customer's name, email and city.

### Insert anomaly: a product needs a fake sale

Stockroom wants to add "Pink Salt 800g" to the catalog before anyone buys it. The only place a product can live is on an order line, so the only way in is a line with no order, no date and no customer:

```sql
BEGIN;
INSERT INTO staging.flat_sales (org_id, product, category, unit_price)
VALUES ('demo-company', 'Pink Salt 800g', 'Spices', '180.00');
SELECT count(*) FILTER (WHERE order_number IS NULL) AS lines_with_no_order FROM staging.flat_sales;  -- 1
ROLLBACK;
```

Every report now has to skip "sales" that are not sales.

### Breaking first normal form: several products in one cell

```sql
SELECT order_number, product, quantity FROM staging.flat_sales WHERE product LIKE '%;%';
```

| order_number | product | quantity |
| --- | --- | --- |
| SO-1114 | Basmati Rice 5kg; Masoor Dal 1kg | 6; 10 |
| SO-1115 | Canola Oil 5L; Brown Sugar 1kg; Green Tea 25 bags | 2; 12; 5 |
| SO-1116 | Black Tea 950g; White Sugar 5kg | 3; 4 |
| SO-1117 | Chana Dal 1kg; Red Chilli Powder 200g | 8; 6 |

A query for "how much Black Tea did we sell?" that uses `product = 'Black Tea 950g'` misses SO-1116. And `sum(quantity::int)` fails outright on `'3; 4'`.

## Normalizing it, one form at a time (migrations 002 to 004)

### First normal form (002): one value per cell

- **Rule:** every cell holds one value, and there are no lists in a cell.
- **Columns that break it:** `product`, `category`, `unit_price` and `quantity`, on the four rows shown above.
- **Fix:** one row per product per order. `unnest()` walks the four lists side by side, so SO-1116 becomes one row for Black Tea (3) and one for White Sugar (4). Dates and numbers also get real types.
- **Result:** 215 rows become 220 in `staging.sales_1nf`. The key is `(org_id, order_number, product)`.

### Second normal form (003): the whole key

- **Rule:** every column depends on the whole key, not on part of it.
- **Columns that break it:** `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on the order. `category` depends only on the product.
- **Fix:** `staging.orders_2nf` for facts about an order, `staging.products_2nf` for facts about a product, and `staging.order_items_2nf` for what is left: `quantity` and `unit_price`.
- **Choices the data forced:** "Sunflower oil 1 L" becomes "Sunflower Oil 1L". The category used on most rows wins, so Moong Dal is in Pulses. The price on a product's most recent order becomes its catalog price.

### Third normal form (004): nothing but the key

- **Rule:** no column depends on another column that isn't the key.
- **Columns that break it:** `customer_name` and `customer_city` in `orders_2nf` describe the customer (`customer_email`), not the order.
- **Fix:** a `customers` table with one row each, and orders point to it. The most recent order wins, so Karachi Foods is in Hyderabad, once. `categories` gets its own table too. That isn't strictly needed for 3NF, but it stops "Dals" coming back as a typo.
- **Result:** 11 customers, 6 categories, 14 products, 107 orders and 220 order items.

### The copy we keep on purpose

`order_items.unit_price` looks like a repeat of `products.list_price`, but it is a different fact: what the customer paid that day. Basmati Rice 5kg is 1,600 in the catalog now, and orders before July still say 1,450. Without the copy, raising a price today would change last year's revenue.

### How I know nothing was lost

Revenue added up from the spreadsheet file itself, without SQL, is Rs 1,250,010.00 over 220 order lines (after splitting the multi-product cells). `SELECT sum(quantity * unit_price) FROM order_items` gives the same total.

### What the database now refuses

| Attempt | Stopped by |
| --- | --- |
| An order in one company for another company's customer | foreign key `(org_id, customer_id)` |
| A quantity of 0 | `CHECK (quantity > 0)` |
| A second customer with the same email | `UNIQUE (org_id, email)` |
| Deleting a customer who still has orders | foreign key from `orders` |

And "Pink Salt 800g" can be added to `products` before anyone buys it, so the insert anomaly is gone.

## The design

```mermaid
erDiagram
  customers  ||--o{ orders      : places
  orders     ||--|{ order_items : contains
  products   ||--o{ order_items : "is sold on"
  categories ||--o{ products    : groups

  customers {
    text org_id PK
    int customer_id PK
    text name
    text email "unique per company"
    text city
  }
  categories {
    text org_id PK
    int category_id PK
    text name "unique per company"
  }
  products {
    text org_id PK,FK
    int product_id PK
    int category_id FK
    text name "unique per company"
    numeric list_price "today's price"
  }
  orders {
    text org_id PK,FK
    int order_id PK
    int customer_id FK
    text order_number "unique per company"
    date order_date
  }
  order_items {
    text org_id PK,FK
    int order_id PK,FK
    int product_id PK,FK
    int quantity
    numeric unit_price "price when sold"
  }
```

Customers and products are many-to-many: a customer buys many products, and a product is bought by many customers. `orders` and `order_items` are what link them.

## The tools

All three are read-only, and each one takes the company from the verified token. The model picks a question by name and can add dates and a limit. It never sends SQL, and no tool accepts a company ID.

| Tool | What it answers |
| --- | --- |
| `describe_schema` | How is the data organized? Tables, columns, keys and rules, read from Postgres itself |
| `answer_business_question` | Ten fixed questions, such as `monthly_revenue`, `top_customers` and `products_not_sold` |
| `compare_designs` | Where the old spreadsheet and the database disagree, and why |

Every query runs in a `READ ONLY` transaction with a 5-second limit, so Postgres refuses a write even if a tool's SQL had a bug.

The spreadsheet report comes out Rs 35,820 too low, because it has to skip the four rows with several products in one cell.

## Tests

`npm test` wipes the `step-05-test` Neon branch, applies every migration, then runs the tests against it. It is a real Postgres, because a mock can't catch wrong SQL. It refuses to wipe a branch that isn't marked with `npm run db:allow-test-wipe`, or one that is the same database as `DATABASE_URL`.

- Each of the ten questions is checked against a company with three orders, with the answers worked out by hand.
- A company with no sales gets nothing from any question, though other companies' data is in the same tables.
- Unknown questions, SQL typed into a date and limits over 50 are refused.

I tested the live server in Claude. I haven't tested it in ChatGPT, because I don't have a paid ChatGPT plan.

## Prompts to try in Claude and ChatGPT

1. How is my sales database organized? Explain the tables and how they connect.
2. Who are my top 5 customers by revenue?
3. How did revenue change month by month in 2026?
4. Which products didn't sell in November 2026?
5. Why did our old spreadsheet show Karachi Foods in two different cities?

## Practice questions

Practice:

1. C
2. A
3. D
4. B
5. C
6. C
7. B
8. D
9. A
10. D

Score:  8/10. What I got wrong and why: I got question no 5 and 10 wrong needs to work on understanding SQL better 

## Reflection

- **What I learned:alot about the databases and schemas  
- **What was hard, and how I got past it:overall this topic was hard to understand 
- **What I will learn next on my own: I will read the book chapter related to topic of databases and maybe watch few youtube videos to understand it better 
