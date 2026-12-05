-- 1. Tabel users
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    email VARCHAR(120) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('owner', 'kasir')),
    refresh_token TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Tabel menus
CREATE TABLE IF NOT EXISTS menus (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(30) UNIQUE NOT NULL,
    name VARCHAR(120) NOT NULL,
    category VARCHAR(60) NOT NULL,
    selling_price NUMERIC(14, 2) NOT NULL CHECK (selling_price >= 0),
    description TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Tabel raw_materials
CREATE TABLE IF NOT EXISTS raw_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(30) UNIQUE NOT NULL,
    name VARCHAR(120) NOT NULL,
    category VARCHAR(60) NOT NULL,
    unit VARCHAR(20) NOT NULL,
    current_stock NUMERIC(14, 2) NOT NULL CHECK (current_stock >= 0),
    min_stock_alert NUMERIC(14, 2) NOT NULL CHECK (min_stock_alert >= 0),
    unit_cost NUMERIC(14, 2) NOT NULL CHECK (unit_cost >= 0),
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. Tabel menu_recipes (Relasi M:N menus & raw_materials)
CREATE TABLE IF NOT EXISTS menu_recipes (
    menu_id UUID NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
    raw_material_id UUID NOT NULL REFERENCES raw_materials(id) ON DELETE RESTRICT,
    quantity_needed NUMERIC(14, 2) NOT NULL CHECK (quantity_needed > 0),
    PRIMARY KEY (menu_id, raw_material_id)
);

-- 5. Tabel restocks
CREATE TABLE IF NOT EXISTS restocks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    raw_material_id UUID NOT NULL REFERENCES raw_materials(id) ON DELETE RESTRICT,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    invoice_number VARCHAR(50) NOT NULL,
    supplier_name VARCHAR(120) NOT NULL,
    quantity_added NUMERIC(14, 2) NOT NULL CHECK (quantity_added > 0),
    purchase_unit_cost NUMERIC(14, 2) NOT NULL CHECK (purchase_unit_cost >= 0),
    total_cost NUMERIC(14, 2) NOT NULL CHECK (total_cost >= 0),
    notes TEXT,
    restock_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. Tabel orders
CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cashier_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    receipt_number VARCHAR(50) UNIQUE NOT NULL,
    customer_name VARCHAR(100) NOT NULL,
    payment_method VARCHAR(30) NOT NULL,
    total_selling_price NUMERIC(14, 2) NOT NULL,
    total_hpp_cost NUMERIC(14, 2) NOT NULL,
    gross_profit NUMERIC(14, 2) NOT NULL,
    payment_amount NUMERIC(14, 2) NOT NULL,
    change_amount NUMERIC(14, 2) NOT NULL,
    order_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Tabel order_items
CREATE TABLE IF NOT EXISTS order_items (
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_id UUID NOT NULL REFERENCES menus(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_selling_price NUMERIC(14, 2) NOT NULL,
    unit_hpp_snapshot NUMERIC(14, 2) NOT NULL,
    PRIMARY KEY (order_id, menu_id)
);

-- 8. Tabel stock_opnames
CREATE TABLE IF NOT EXISTS stock_opnames (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    raw_material_id UUID NOT NULL REFERENCES raw_materials(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    opname_code VARCHAR(50) UNIQUE NOT NULL,
    system_stock NUMERIC(14, 2) NOT NULL,
    physical_stock NUMERIC(14, 2) NOT NULL CHECK (physical_stock >= 0),
    discrepancy_qty NUMERIC(14, 2) NOT NULL,
    unit_cost_snapshot NUMERIC(14, 2) NOT NULL,
    financial_impact NUMERIC(14, 2) NOT NULL,
    reason VARCHAR(200) NOT NULL,
    opname_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);