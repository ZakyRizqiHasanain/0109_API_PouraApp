const pool = require('../config/db');
const { isPeriodLocked } = require('../utils/periodLock');
const { isValidUuid, validateMaxLength, sendServerError } = require('../utils/validation');

const VALID_PAYMENT_METHODS = ['TUNAI', 'QRIS', 'DEBIT'];

function generateReceiptNumber() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const randPart = String(Math.floor(1000 + Math.random() * 9000));
    const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `STR-${datePart}-${timePart}-${randPart}`;
}

function parseCreateOrderPayload(body) {
    const customerName = typeof body.customer_name === 'string' && body.customer_name.trim() !== ''
        ? body.customer_name.trim()
        : 'Pelanggan Umum';
    const paymentMethod = typeof body.payment_method === 'string'
        ? body.payment_method.trim().toUpperCase()
        : '';
    const paymentAmount = Number(body.payment_amount);

    if (!VALID_PAYMENT_METHODS.includes(paymentMethod)) {
        return { error: 'Metode pembayaran harus berupa TUNAI, QRIS, atau DEBIT' };
    }
    const lenErr = validateMaxLength([{ label: 'Nama pelanggan', value: customerName, max: 100 }]);
    if (lenErr) {
        return { error: lenErr };
    }
    if (!Number.isFinite(paymentAmount) || paymentAmount < 0) {
        return { error: 'Nominal pembayaran tidak valid' };
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
        return { error: 'Keranjang pesanan minimal harus berisi 1 menu' };
    }

    const mergedQuantities = new Map();
    for (const item of body.items) {
        const menuId = typeof item.menu_id === 'string' ? item.menu_id.trim() : '';
        const quantity = Number(item.quantity);
        if (!isValidUuid(menuId) || !Number.isInteger(quantity) || quantity <= 0) {
            return { error: 'Setiap item pesanan wajib memiliki menu_id valid dan quantity bilangan bulat > 0' };
        }
        mergedQuantities.set(menuId, (mergedQuantities.get(menuId) || 0) + quantity);
    }

    const items = Array.from(mergedQuantities.entries()).map(([menu_id, quantity]) => ({ menu_id, quantity }));
    return { data: { customerName, paymentMethod, paymentAmount, items } };
}

async function buildOrdersWithItems(orderRows, db = pool) {
    if (orderRows.length === 0) return [];

    const orderIds = orderRows.map((o) => o.id);
    const itemsRes = await db.query(
        `SELECT oi.*, m.code AS menu_code, m.name AS menu_name
         FROM order_items oi
         JOIN menus m ON m.id = oi.menu_id
         WHERE oi.order_id = ANY($1::uuid[])
         ORDER BY m.name ASC`,
        [orderIds]
    );

    const itemsByOrder = new Map();
    for (const row of itemsRes.rows) {
        if (!itemsByOrder.has(row.order_id)) {
            itemsByOrder.set(row.order_id, []);
        }
        const qty = Number(row.quantity);
        const unitSell = Number(row.unit_selling_price);
        const unitHpp = Number(row.unit_hpp_snapshot);
        itemsByOrder.get(row.order_id).push({
            menu_id: row.menu_id,
            menu_code: row.menu_code,
            menu_name: row.menu_name,
            quantity: qty,
            unit_selling_price: unitSell,
            unit_hpp_snapshot: unitHpp,
            subtotal_selling_price: Number((qty * unitSell).toFixed(2)),
            subtotal_hpp_cost: Number((qty * unitHpp).toFixed(2)),
        });
    }

    return orderRows.map((o) => ({
        id: o.id,
        cashier_id: o.cashier_id,
        cashier_name: o.cashier_name || '',
        receipt_number: o.receipt_number,
        customer_name: o.customer_name,
        payment_method: o.payment_method,
        total_selling_price: Number(o.total_selling_price),
        total_hpp_cost: Number(o.total_hpp_cost),
        gross_profit: Number(o.gross_profit),
        payment_amount: Number(o.payment_amount),
        change_amount: Number(o.change_amount),
        order_date: o.order_date,
        items: itemsByOrder.get(o.id) || [],
    }));
}

async function createOrder(req, res) {
    const parsed = parseCreateOrderPayload(req.body);
    if (parsed.error) {
        return res.status(400).json({ message: parsed.error });
    }

    const { customerName, paymentMethod, paymentAmount, items } = parsed.data;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const menuIds = items.map((i) => i.menu_id);
        const menusRes = await client.query('SELECT * FROM menus WHERE id = ANY($1::uuid[])', [menuIds]);
        if (menusRes.rows.length !== menuIds.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Salah satu menu di keranjang tidak ditemukan' });
        }
        const menuMap = new Map(menusRes.rows.map((m) => [m.id, m]));

        const recipesRes = await client.query(
            `SELECT mr.menu_id, mr.raw_material_id, mr.quantity_needed
             FROM menu_recipes mr
             WHERE mr.menu_id = ANY($1::uuid[])`,
            [menuIds]
        );

        const recipesByMenu = new Map();
        const requiredByMaterial = new Map();
        for (const r of recipesRes.rows) {
            if (!recipesByMenu.has(r.menu_id)) recipesByMenu.set(r.menu_id, []);
            recipesByMenu.get(r.menu_id).push(r);
        }

        for (const item of items) {
            const menuRecipes = recipesByMenu.get(item.menu_id) || [];
            if (menuRecipes.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    message: `Menu ${menuMap.get(item.menu_id).name} belum memiliki resep bahan baku`,
                });
            }
            for (const r of menuRecipes) {
                const need = Number(r.quantity_needed) * item.quantity;
                requiredByMaterial.set(
                    r.raw_material_id,
                    Number(((requiredByMaterial.get(r.raw_material_id) || 0) + need).toFixed(2))
                );
            }
        }

        const materialIds = Array.from(requiredByMaterial.keys());
        const matsRes = await client.query(
            'SELECT * FROM raw_materials WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE',
            [materialIds]
        );
        const materialMap = new Map(matsRes.rows.map((m) => [m.id, m]));

        // Validasi kecukupan seluruh bahan baku sesuai total item keranjang
        const insufficient = [];
        for (const [matId, neededQty] of requiredByMaterial.entries()) {
            const mat = materialMap.get(matId);
            if (!mat || Number(mat.current_stock) < neededQty) {
                insufficient.push(mat ? mat.name : matId);
            }
        }
        if (insufficient.length > 0) {
            await client.query('ROLLBACK');
            return res.status(422).json({
                message: `Stok bahan tidak mencukupi porsi: ${insufficient.join(', ')}`,
            });
        }

        let totalSellingPrice = 0;
        let totalHppCost = 0;
        const preparedItems = [];

        for (const item of items) {
            const menu = menuMap.get(item.menu_id);
            const menuRecipes = recipesByMenu.get(item.menu_id) || [];
            let unitHpp = 0;
            for (const r of menuRecipes) {
                const mat = materialMap.get(r.raw_material_id);
                unitHpp += Number(r.quantity_needed) * Number(mat.unit_cost);
            }
            unitHpp = Number(unitHpp.toFixed(2));
            const unitSell = Number(menu.selling_price);

            totalSellingPrice += unitSell * item.quantity;
            totalHppCost += unitHpp * item.quantity;

            preparedItems.push({
                menu_id: item.menu_id,
                quantity: item.quantity,
                unit_selling_price: unitSell,
                unit_hpp_snapshot: unitHpp,
            });
        }

        totalSellingPrice = Number(totalSellingPrice.toFixed(2));
        totalHppCost = Number(totalHppCost.toFixed(2));
        const grossProfit = Number((totalSellingPrice - totalHppCost).toFixed(2));

        if (paymentAmount < totalSellingPrice) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                message: `Nominal pembayaran kurang (Total tagihan: Rp ${totalSellingPrice})`,
            });
        }
        const changeAmount = Number((paymentAmount - totalSellingPrice).toFixed(2));
        const receiptNumber = generateReceiptNumber();

        const orderInsertRes = await client.query(
            `INSERT INTO orders (
                cashier_id, receipt_number, customer_name, payment_method,
                total_selling_price, total_hpp_cost, gross_profit, payment_amount, change_amount
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *`,
            [
                req.user.id,
                receiptNumber,
                customerName,
                paymentMethod,
                totalSellingPrice,
                totalHppCost,
                grossProfit,
                paymentAmount,
                changeAmount,
            ]
        );
        const insertedOrder = orderInsertRes.rows[0];

        for (const item of preparedItems) {
            await client.query(
                `INSERT INTO order_items (order_id, menu_id, quantity, unit_selling_price, unit_hpp_snapshot)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                    insertedOrder.id,
                    item.menu_id,
                    item.quantity,
                    item.unit_selling_price,
                    item.unit_hpp_snapshot,
                ]
            );
        }

        // Pemotongan stok bahan baku secara atomik
        for (const [matId, neededQty] of requiredByMaterial.entries()) {
            const mat = materialMap.get(matId);
            const updatedStock = Number((Number(mat.current_stock) - neededQty).toFixed(2));
            await client.query(
                'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
                [updatedStock, matId]
            );
        }

        await client.query('COMMIT');

        const fullOrderRes = await pool.query(
            `SELECT o.*, u.name AS cashier_name
             FROM orders o JOIN users u ON u.id = o.cashier_id
             WHERE o.id = $1`,
            [insertedOrder.id]
        );
        const [fullOrder] = await buildOrdersWithItems(fullOrderRes.rows);

        return res.status(201).json({
            message: 'Pesanan berhasil diproses dan stok bahan baku otomatis terpotong',
            data: fullOrder,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'order', err);
    } finally {
        client.release();
    }
}

async function getAllOrders(req, res) {
    try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

        const result = await pool.query(
            `SELECT o.*, u.name AS cashier_name
             FROM orders o
             JOIN users u ON u.id = o.cashier_id
             ORDER BY o.order_date DESC`
        );

        let orders = await buildOrdersWithItems(result.rows);

        if (search) {
            orders = orders.filter((o) =>
                o.receipt_number.toLowerCase().includes(search) ||
                o.customer_name.toLowerCase().includes(search) ||
                o.payment_method.toLowerCase().includes(search) ||
                o.cashier_name.toLowerCase().includes(search)
            );
        }

        const totalRevenue = Number(orders.reduce((acc, o) => acc + o.total_selling_price, 0).toFixed(2));
        const totalHpp = Number(orders.reduce((acc, o) => acc + o.total_hpp_cost, 0).toFixed(2));
        const totalGrossProfit = Number(orders.reduce((acc, o) => acc + o.gross_profit, 0).toFixed(2));

        return res.status(200).json({
            message: orders.length > 0 ? 'Riwayat transaksi berhasil dimuat' : 'Transaksi tidak ditemukan',
            summary: {
                total_transactions: orders.length,
                total_revenue: totalRevenue,
                total_hpp: totalHpp,
                total_gross_profit: totalGrossProfit,
            },
            data: orders,
        });
    } catch (err) {
        return sendServerError(res, 'order', err);
    }
}

async function getOrderById(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID pesanan tidak valid' });
        }

        const result = await pool.query(
            `SELECT o.*, u.name AS cashier_name
             FROM orders o
             JOIN users u ON u.id = o.cashier_id
             WHERE o.id = $1`,
            [id]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Transaksi pesanan tidak ditemukan' });
        }

        const [order] = await buildOrdersWithItems(result.rows);
        return res.status(200).json({
            message: 'Detail transaksi berhasil dimuat',
            data: order,
        });
    } catch (err) {
        return sendServerError(res, 'order', err);
    }
}

async function updateOrder(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID pesanan tidak valid' });
        }

        const existingRes = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({ message: 'Transaksi pesanan tidak ditemukan' });
        }

        const existing = existingRes.rows[0];
        const customerName = typeof req.body.customer_name === 'string' && req.body.customer_name.trim() !== ''
            ? req.body.customer_name.trim()
            : existing.customer_name;
        const paymentMethod = typeof req.body.payment_method === 'string' && req.body.payment_method.trim() !== ''
            ? req.body.payment_method.trim().toUpperCase()
            : existing.payment_method;
        const paymentAmount = req.body.payment_amount !== undefined && req.body.payment_amount !== null
            ? Number(req.body.payment_amount)
            : Number(existing.payment_amount);

        const lenErr = validateMaxLength([{ label: 'Nama pelanggan', value: customerName, max: 100 }]);
        if (lenErr) {
            return res.status(400).json({ message: lenErr });
        }
        if (!VALID_PAYMENT_METHODS.includes(paymentMethod)) {
            return res.status(400).json({ message: 'Metode pembayaran harus berupa TUNAI, QRIS, atau DEBIT' });
        }
        const totalSelling = Number(existing.total_selling_price);
        if (!Number.isFinite(paymentAmount) || paymentAmount < totalSelling) {
            return res.status(400).json({ message: `Nominal bayar tidak boleh kurang dari total tagihan (Rp ${totalSelling})` });
        }

        const changeAmount = Number((paymentAmount - totalSelling).toFixed(2));
        await pool.query(
            `UPDATE orders
             SET customer_name = $1, payment_method = $2, payment_amount = $3, change_amount = $4
             WHERE id = $5`,
            [customerName, paymentMethod, paymentAmount, changeAmount, id]
        );

        const refreshed = await pool.query(
            `SELECT o.*, u.name AS cashier_name
             FROM orders o JOIN users u ON u.id = o.cashier_id
             WHERE o.id = $1`,
            [id]
        );
        const [order] = await buildOrdersWithItems(refreshed.rows);

        return res.status(200).json({
            message: 'Data transaksi berhasil diperbarui',
            data: order,
        });
    } catch (err) {
        return sendServerError(res, 'order.update', err);
    }
}

async function deleteOrder(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID pesanan tidak valid' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const orderRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
        if (orderRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Transaksi pesanan tidak ditemukan' });
        }
        const order = orderRes.rows[0];

        if (isPeriodLocked(order.order_date)) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                message: 'Laporan periode sudah dikunci',
            });
        }

        const restoreRes = await client.query(
            `SELECT mr.raw_material_id, SUM(oi.quantity * mr.quantity_needed) AS restore_qty
             FROM order_items oi
             JOIN menu_recipes mr ON mr.menu_id = oi.menu_id
             WHERE oi.order_id = $1
             GROUP BY mr.raw_material_id`,
            [id]
        );

        for (const row of restoreRes.rows) {
            await client.query(
                `UPDATE raw_materials
                 SET current_stock = current_stock + $1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [Number(row.restore_qty), row.raw_material_id]
            );
        }

        await client.query('DELETE FROM orders WHERE id = $1', [id]);
        await client.query('COMMIT');

        return res.status(200).json({
            message: `Transaksi ${order.receipt_number} dibatalkan (void) dan stok bahan baku dikembalikan`,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'order', err);
    } finally {
        client.release();
    }
}

module.exports = {
    createOrder,
    getAllOrders,
    getOrderById,
    updateOrder,
    deleteOrder,
};
