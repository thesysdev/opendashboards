-- A small shop, the same every time: fixed random seed, dates relative to today.
DROP SCHEMA IF EXISTS shop CASCADE;
CREATE SCHEMA shop;
SELECT setseed(0.42);
CREATE TABLE shop.products (id int PRIMARY KEY, name text, category text, unit_cost_cents int, price_cents int);
INSERT INTO shop.products
SELECT i, (ARRAY['Trail','Harbor','Summit','Willow','Copper','Atlas'])[1 + i % 6] || ' ' || (ARRAY['Jacket','Mug','Lamp','Backpack','Blanket'])[1 + i % 5],
       (ARRAY['Apparel','Kitchen','Home','Outdoor','Home'])[1 + i % 5], 500 + i * 90, 1200 + i * 210
FROM generate_series(1, 40) i;
CREATE TABLE shop.customers (id int PRIMARY KEY, name text, email text, region text, created_at timestamptz);
INSERT INTO shop.customers
SELECT i, 'Customer ' || i, 'customer' || i || '@example.com', (ARRAY['North America','Europe','Asia Pacific','Latin America'])[1 + floor(random() * random() * 4)::int],
       now() - random() * interval '700 days'
FROM generate_series(1, 600) i;
-- Money is in cents, and cancelled orders are kept: both have to be noticed.
CREATE TABLE shop.orders (id int PRIMARY KEY, customer_id int REFERENCES shop.customers, status text, placed_at timestamptz);
COMMENT ON COLUMN shop.orders.status IS 'paid, refunded or cancelled. Cancelled orders were never charged.';
INSERT INTO shop.orders
SELECT i, 1 + floor(random() * 600)::int, CASE WHEN random() < 0.08 THEN 'cancelled' WHEN random() < 0.05 THEN 'refunded' ELSE 'paid' END,
       now() - random() * interval '400 days'
FROM generate_series(1, 9000) i;
CREATE TABLE shop.order_items (order_id int REFERENCES shop.orders, product_id int REFERENCES shop.products, quantity int, unit_price_cents int);
INSERT INTO shop.order_items
SELECT o.id, p.id, 1 + floor(random() * 3)::int, p.price_cents
FROM shop.orders o CROSS JOIN LATERAL generate_series(1, 1 + (o.id % 3)) n JOIN shop.products p ON p.id = 1 + (o.id * 7 + n * 13) % 40;
