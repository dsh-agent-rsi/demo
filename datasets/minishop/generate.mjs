#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export const DEFAULT_SEED = 20260401
export const TABLES = Object.freeze([
  'customers',
  'products',
  'inventory',
  'orders',
  'order_items',
  'payments',
  'refunds'
])

const SCHEMA_PATH = fileURLToPath(new URL('./schema.sql', import.meta.url))

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1))
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length)]
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatDate(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return formatDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

function clampDate(dateStr, maxDateStr = '2025-07-15') {
  return dateStr > maxDateStr ? maxDateStr : dateStr
}

export function makeWritableIfExists(filePath) {
  if (!existsSync(filePath)) return
  try {
    chmodSync(filePath, 0o644)
  } catch {
    // Best-effort on filesystems without POSIX mode bits.
  }
}

export function canonicalDbHash(db) {
  const hash = createHash('sha256')
  const orderBy = {
    customers: 'customer_id',
    products: 'product_id',
    inventory: 'product_id, warehouse',
    orders: 'order_id',
    order_items: 'order_item_id',
    payments: 'payment_id',
    refunds: 'refund_id'
  }
  for (const table of TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy[table]}`).all()
    hash.update(`${table}\n`)
    for (const row of rows) {
      hash.update(JSON.stringify(row) + '\n')
    }
  }
  return hash.digest('hex')
}

const FIRST_NAMES = [
  'Alice', 'Ben', 'Clara', 'David', 'Elena', 'Felix', 'Grace', 'Henry',
  'Iris', 'Jack', 'Kira', 'Liam', 'Maya', 'Noah', 'Olivia', 'Paul',
  'Quinn', 'Rosa', 'Sam', 'Tara', 'Uma', 'Victor', 'Wendy', 'Xander',
  'Yara', 'Zane'
]
const LAST_NAMES = [
  'Adams', 'Brooks', 'Chen', 'Diaz', 'Evans', 'Foster', 'Garcia', 'Hayes',
  'Ito', 'Jones', 'Kim', 'Lopez', 'Miller', 'Nguyen', 'Ortiz', 'Patel',
  'Reed', 'Sato', 'Tran', 'Vance', 'Walsh', 'Yang'
]

const PRODUCT_CATALOG = [
  ['MS-HW-001', 'MiniDock USB-C Hub', 'hardware', 8900, 4600, 1],
  ['MS-HW-002', 'Pocket SSD 1TB', 'hardware', 11900, 6800, 1],
  ['MS-HW-003', 'Compact Mech Keyboard', 'hardware', 14900, 8100, 1],
  ['MS-HW-004', 'Ergonomic Desk Lamp', 'hardware', 6900, 3200, 1],
  ['MS-HW-005', 'Legacy HDMI Dock', 'hardware', 5900, 3400, 0],
  ['MS-AC-001', 'Braided USB-C Cable 2m', 'accessories', 1900, 500, 1],
  ['MS-AC-002', 'Laptop Sleeve 14in', 'accessories', 3400, 1200, 1],
  ['MS-AC-003', 'Travel Cable Pouch', 'accessories', 2400, 800, 1],
  ['MS-AC-004', 'Magnetic Phone Stand', 'accessories', 2900, 900, 1],
  ['MS-AC-005', 'Microfiber Cloth Pack', 'accessories', 1200, 300, 0],
  ['MS-SW-001', 'SyncFlow Pro Annual', 'software', 12000, 1800, 1],
  ['MS-SW-002', 'VaultBackup Personal', 'software', 4800, 700, 1],
  ['MS-SW-003', 'FocusTimer Team Seat', 'software', 7200, 1100, 1],
  ['MS-SW-004', 'InsightSQL Desktop', 'software', 9600, 1500, 1],
  ['MS-SW-005', 'Classic NoteSync v1', 'software', 3600, 600, 0],
  ['MS-BD-001', 'Remote Starter Bundle', 'bundles', 22900, 11800, 1],
  ['MS-BD-002', 'Developer Desk Kit', 'bundles', 28900, 14500, 1],
  ['MS-BD-003', 'Travel Essentials Pack', 'bundles', 9900, 4100, 1]
]

const REFUND_REASONS = [
  'damaged_in_transit',
  'duplicate_order',
  'changed_mind',
  'billing_dispute',
  'defective_unit'
]

export function generateMinishopDb({
  outPath = resolve(process.cwd(), '.demo', 'db', 'minishop.sqlite'),
  seed = DEFAULT_SEED,
  readOnlyMode = true
} = {}) {
  const numericSeed = Number(seed)
  if (!Number.isSafeInteger(numericSeed) || numericSeed < 0) {
    throw new Error(`Invalid seed "${seed}": expected non-negative safe integer`)
  }
  const absOut = resolve(outPath)
  mkdirSync(dirname(absOut), { recursive: true })
  makeWritableIfExists(absOut)
  rmSync(absOut, { force: true })
  rmSync(`${absOut}-wal`, { force: true })
  rmSync(`${absOut}-shm`, { force: true })

  const rng = mulberry32(numericSeed)
  const schemaSql = readFileSync(SCHEMA_PATH, 'utf8')
  const db = new DatabaseSync(absOut)
  const counts = {}
  let sha256 = ''

  try {
    db.exec(schemaSql)
    db.exec('BEGIN TRANSACTION')

    const insertCustomer = db.prepare(
      'INSERT INTO customers (customer_id, name, email, segment, region, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const segments = ['consumer', 'consumer', 'consumer', 'smb', 'smb', 'enterprise']
    const regions = ['NA', 'NA', 'EU', 'EU', 'APAC']
    for (let id = 1; id <= 40; id++) {
      const first = FIRST_NAMES[(id - 1 + randInt(rng, 0, FIRST_NAMES.length - 1)) % FIRST_NAMES.length]
      const last = LAST_NAMES[(id * 3 + randInt(rng, 0, LAST_NAMES.length - 1)) % LAST_NAMES.length]
      const name = `${first} ${last}`
      const email = `customer${String(id).padStart(3, '0')}@minishop.example`
      const segment = pick(rng, segments)
      const region = pick(rng, regions)
      const createdAt = formatDate(2024, randInt(rng, 1, 12), randInt(rng, 1, 28))
      insertCustomer.run(id, name, email, segment, region, createdAt)
    }

    const insertProduct = db.prepare(
      'INSERT INTO products (product_id, sku, name, category, unit_price_cents, cost_cents, active) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    const insertInventory = db.prepare(
      'INSERT INTO inventory (product_id, warehouse, stock_on_hand, reorder_point, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
    const products = PRODUCT_CATALOG.map((row, idx) => {
      const productId = idx + 1
      const [sku, name, category, unitPriceCents, costCents, active] = row
      insertProduct.run(productId, sku, name, category, unitPriceCents, costCents, active)

      // Intentionally create both low-stock and well-stocked active products across 2 warehouses.
      const forceLow = active === 1 && (productId === 2 || productId === 7 || productId === 16)
      for (const warehouse of ['us-east', 'eu-west']) {
        const reorder = active === 1 ? randInt(rng, 25, 60) : 0
        const stock = forceLow
          ? randInt(rng, 2, Math.max(3, reorder - 8))
          : active === 1
            ? randInt(rng, reorder + 5, reorder + 140)
            : randInt(rng, 0, 12)
        const updatedAt = formatDate(2025, 6, randInt(rng, 10, 28))
        insertInventory.run(productId, warehouse, stock, reorder, updatedAt)
      }
      return { productId, unitPriceCents, costCents, active }
    })

    const insertOrder = db.prepare(
      'INSERT INTO orders (order_id, customer_id, order_date, status, discount_cents) VALUES (?, ?, ?, ?, ?)'
    )
    const insertItem = db.prepare(
      'INSERT INTO order_items (order_item_id, order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?, ?)'
    )
    const insertPayment = db.prepare(
      'INSERT INTO payments (payment_id, order_id, paid_at, method, status, amount_cents) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const insertRefund = db.prepare(
      'INSERT INTO refunds (refund_id, order_id, payment_id, refunded_at, status, amount_cents, reason) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )

    let nextItemId = 1
    let nextPaymentId = 1
    let nextRefundId = 1
    const methods = ['card', 'card', 'card', 'bank', 'wallet', 'wallet']

    for (let orderId = 1; orderId <= 160; orderId++) {
      // Skew customer ordering slightly so repeat customers and single-order customers both exist clearly.
      const customerId = rng() < 0.72 ? randInt(rng, 1, 24) : randInt(rng, 25, 36)
      const month = randInt(rng, 1, 6)
      const day = randInt(rng, 1, 28)
      const orderDate = formatDate(2025, month, day)

      const statusRoll = rng()
      const status = statusRoll < 0.76 ? 'completed' : statusRoll < 0.90 ? 'cancelled' : 'pending'

      const itemCount = randInt(rng, 1, 3)
      const chosenProducts = new Set()
      let subtotal = 0
      const lineItems = []
      for (let j = 0; j < itemCount; j++) {
        let p = pick(rng, products)
        let guard = 0
        while (chosenProducts.has(p.productId) && guard < 10) {
          p = pick(rng, products)
          guard++
        }
        chosenProducts.add(p.productId)
        const qty = randInt(rng, 1, p.productId === 6 ? 6 : 4)
        // Occasional promotional unit price variance on historical orders.
        const price = rng() < 0.15 ? Math.round(p.unitPriceCents * 0.9) : p.unitPriceCents
        subtotal += qty * price
        lineItems.push({ productId: p.productId, qty, price })
      }

      const discountCents = status === 'completed' && rng() < 0.22
        ? Math.min(Math.round(subtotal * 0.1), 2500)
        : 0
      const orderTotal = Math.max(100, subtotal - discountCents)

      insertOrder.run(orderId, customerId, orderDate, status, discountCents)
      for (const li of lineItems) {
        insertItem.run(nextItemId++, orderId, li.productId, li.qty, li.price)
      }

      const method = pick(rng, methods)
      if (status === 'pending') {
        insertPayment.run(nextPaymentId++, orderId, orderDate, method, 'pending', orderTotal)
        continue
      }

      if (status === 'cancelled') {
        if (rng() < 0.55) {
          insertPayment.run(nextPaymentId++, orderId, orderDate, method, 'failed', orderTotal)
        } else {
          const payId = nextPaymentId++
          insertPayment.run(payId, orderId, orderDate, method, 'captured', orderTotal)
          insertRefund.run(
            nextRefundId++,
            orderId,
            payId,
            clampDate(addDays(orderDate, randInt(rng, 1, 5))),
            'approved',
            orderTotal,
            pick(rng, REFUND_REASONS)
          )
        }
        continue
      }

      // Completed orders: occasional failed attempt before capture, and occasional split payments.
      if (rng() < 0.18) {
        insertPayment.run(nextPaymentId++, orderId, orderDate, method, 'failed', orderTotal)
      }

      const capturedIds = []
      if (rng() < 0.14 && orderTotal >= 1000) {
        const firstPart = Math.floor(orderTotal * 0.4)
        const secondPart = orderTotal - firstPart
        const p1 = nextPaymentId++
        const p2 = nextPaymentId++
        insertPayment.run(p1, orderId, orderDate, method, 'captured', firstPart)
        insertPayment.run(p2, orderId, clampDate(addDays(orderDate, 1)), pick(rng, methods), 'captured', secondPart)
        capturedIds.push({ id: p1, amount: firstPart }, { id: p2, amount: secondPart })
      } else {
        const p1 = nextPaymentId++
        insertPayment.run(p1, orderId, clampDate(addDays(orderDate, rng() < 0.2 ? 1 : 0)), method, 'captured', orderTotal)
        capturedIds.push({ id: p1, amount: orderTotal })
      }

      // Refunds on completed orders: mix of full approved, partial approved, and rejected requests.
      const refundRoll = rng()
      if (refundRoll < 0.08) {
        // Full approved refund (makes order net_paid == 0, non-qualifying for repeat purchase / AOV)
        for (const cap of capturedIds) {
          insertRefund.run(
            nextRefundId++,
            orderId,
            cap.id,
            clampDate(addDays(orderDate, randInt(rng, 2, 12))),
            'approved',
            cap.amount,
            pick(rng, REFUND_REASONS)
          )
        }
      } else if (refundRoll < 0.21) {
        // Partial approved refund
        const cap = capturedIds[0]
        const partial = Math.max(100, Math.round(cap.amount * (0.2 + rng() * 0.35)))
        if (partial < cap.amount) {
          insertRefund.run(
            nextRefundId++,
            orderId,
            cap.id,
            clampDate(addDays(orderDate, randInt(rng, 2, 14))),
            'approved',
            partial,
            pick(rng, REFUND_REASONS)
          )
        }
      } else if (refundRoll < 0.29) {
        // Rejected refund request (must NOT reduce net paid!)
        const cap = capturedIds[0]
        insertRefund.run(
          nextRefundId++,
          orderId,
          cap.id,
          clampDate(addDays(orderDate, randInt(rng, 2, 10))),
          'rejected',
          Math.max(100, Math.round(cap.amount * 0.5)),
          pick(rng, REFUND_REASONS)
        )
      }
    }

    db.exec('COMMIT')

    for (const table of TABLES) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()
      counts[table] = Number(row.n)
    }
    sha256 = canonicalDbHash(db)
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw err
  } finally {
    db.close()
  }

  if (readOnlyMode) {
    chmodSync(absOut, 0o444)
  }

  return { path: absOut, seed: numericSeed, tables: counts, sha256, readOnly: readOnlyMode }
}

function parseCliArgs(argv) {
  const opts = {
    outPath: resolve(process.cwd(), '.demo', 'db', 'minishop.sqlite'),
    seed: DEFAULT_SEED,
    readOnlyMode: true
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out' && argv[i + 1]) {
      opts.outPath = resolve(argv[++i])
    } else if (arg === '--seed' && argv[i + 1]) {
      opts.seed = Number(argv[++i])
    } else if (arg === '--writable') {
      opts.readOnlyMode = false
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node generate.mjs [--out PATH] [--seed N] [--writable]')
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return opts
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) }
})()
if (isMain) {
  const rawArgs = process.argv.slice(2)
  const hasExplicitOut = rawArgs.includes('--out')
  const opts = parseCliArgs(rawArgs)
  if (!hasExplicitOut) {
    const { ensureDemoRootMarker, resolveRuntimeRoot } = await import('../../scripts/lib/paths.mjs')
    const root = resolveRuntimeRoot()
    ensureDemoRootMarker(root)
    opts.outPath = resolve(root, 'db', 'minishop.sqlite')
  }
  const summary = generateMinishopDb(opts)
  console.log(JSON.stringify(summary, null, 2))
}
