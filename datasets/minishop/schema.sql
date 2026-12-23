PRAGMA foreign_keys = ON;

CREATE TABLE customers (
  customer_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  segment TEXT NOT NULL CHECK (segment IN ('consumer', 'smb', 'enterprise')),
  region TEXT NOT NULL CHECK (region IN ('NA', 'EU', 'APAC')),
  created_at TEXT NOT NULL
);

CREATE TABLE products (
  product_id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('hardware', 'accessories', 'software', 'bundles')),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
  active INTEGER NOT NULL CHECK (active IN (0, 1))
);

CREATE TABLE inventory (
  product_id INTEGER NOT NULL,
  warehouse TEXT NOT NULL CHECK (warehouse IN ('us-east', 'eu-west')),
  stock_on_hand INTEGER NOT NULL CHECK (stock_on_hand >= 0),
  reorder_point INTEGER NOT NULL CHECK (reorder_point >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (product_id, warehouse),
  FOREIGN KEY (product_id) REFERENCES products(product_id)
);

CREATE TABLE orders (
  order_id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL,
  order_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'cancelled', 'pending')),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
);

CREATE TABLE order_items (
  order_item_id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  FOREIGN KEY (order_id) REFERENCES orders(order_id),
  FOREIGN KEY (product_id) REFERENCES products(product_id)
);

CREATE TABLE payments (
  payment_id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL,
  paid_at TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('card', 'bank', 'wallet')),
  status TEXT NOT NULL CHECK (status IN ('captured', 'failed', 'pending')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  FOREIGN KEY (order_id) REFERENCES orders(order_id)
);

CREATE TABLE refunds (
  refund_id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL,
  payment_id INTEGER NOT NULL,
  refunded_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved', 'rejected')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(order_id),
  FOREIGN KEY (payment_id) REFERENCES payments(payment_id)
);

CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_date_status ON orders(order_date, status);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);
CREATE INDEX idx_payments_order_status ON payments(order_id, status);
CREATE INDEX idx_refunds_order_status ON refunds(order_id, status);
