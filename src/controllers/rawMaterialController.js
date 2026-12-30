const pool = require('../config/db');
const { isValidUuid, validateMaxLength, sendServerError } = require('../utils/validation');

function computeStockStatus(currentStock, minStockAlert) {
    if (currentStock <= 0) return 'Habis';
    if (currentStock <= minStockAlert) return 'Menipis';
    return 'Aman';
}

function formatRawMaterialRow(row) {
    const currentStock = Number(row.current_stock);
    const minStockAlert = Number(row.min_stock_alert);
    const unitCost = Number(row.unit_cost);
    const usedInMenusCount = Number(row.used_in_menus_count || 0);

    return {
        id: row.id,
        code: row.code,
        name: row.name,
        category: row.category,
        unit: row.unit,
        current_stock: currentStock,
        min_stock_alert: minStockAlert,
        unit_cost: unitCost,
        updated_at: row.updated_at,
        stock_status: computeStockStatus(currentStock, minStockAlert),
        total_valuation: Number((currentStock * unitCost).toFixed(2)),
        used_in_menus_count: usedInMenusCount,
    };
}

function parseMaterialPayload(body) {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const unit = typeof body.unit === 'string' ? body.unit.trim().toLowerCase() : '';

    const currentStock = Number(body.current_stock);
    const minStockAlert = Number(body.min_stock_alert);

    let unitCost;
    if (body.total_purchase_price !== undefined && body.total_purchase_price !== null && body.total_purchase_price !== '') {
        const totalPurchasePrice = Number(body.total_purchase_price);
        if (!Number.isFinite(totalPurchasePrice) || totalPurchasePrice < 0) {
            return { error: 'Total harga beli harus berupa angka tidak negatif' };
        }
        if (!Number.isFinite(currentStock) || currentStock <= 0) {
            return { error: 'Jumlah stok awal harus lebih dari 0 jika menghitung harga satuan dari total harga beli' };
        }
        unitCost = Number((totalPurchasePrice / currentStock).toFixed(2));
    } else {
        unitCost = Number(body.unit_cost);
    }

    if (!code || !name || !category || !unit) {
        return { error: 'Kode, nama, kategori, dan satuan bahan baku wajib diisi' };
    }
    const lenErr = validateMaxLength([
        { label: 'Kode bahan', value: code, max: 30 },
        { label: 'Nama bahan', value: name, max: 120 },
        { label: 'Kategori', value: category, max: 60 },
        { label: 'Satuan', value: unit, max: 20 },
    ]);
    if (lenErr) {
        return { error: lenErr };
    }
    if (
        !Number.isFinite(currentStock) ||
        !Number.isFinite(minStockAlert) ||
        !Number.isFinite(unitCost) ||
        currentStock < 0 ||
        minStockAlert < 0 ||
        unitCost < 0
    ) {
        return { error: 'Stok, batas minimum, dan harga satuan tidak boleh bernilai negatif' };
    }

    return {
        data: { code, name, category, unit, currentStock, minStockAlert, unitCost },
    };
}

async function createRawMaterial(req, res) {
    try {
        const parsed = parseMaterialPayload(req.body);
        if (parsed.error) {
            return res.status(400).json({ message: parsed.error });
        }

        const { code, name, category, unit, currentStock, minStockAlert, unitCost } = parsed.data;

        const existing = await pool.query('SELECT id FROM raw_materials WHERE code = $1', [code]);
        if (existing.rows.length > 0) {
            return res.status(409).json({ message: `Kode bahan baku ${code} sudah terdaftar` });
        }

        const inserted = await pool.query(
            `INSERT INTO raw_materials (code, name, category, unit, current_stock, min_stock_alert, unit_cost)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING *`,
            [code, name, category, unit, currentStock, minStockAlert, unitCost]
        );

        return res.status(201).json({
            message: 'Bahan baku berhasil ditambahkan',
            data: formatRawMaterialRow({ ...inserted.rows[0], used_in_menus_count: 0 }),
        });
    } catch (err) {
        return sendServerError(res, 'rawMaterial', err);
    }
}

async function getAllRawMaterials(req, res) {
    try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

        const result = await pool.query(
            `SELECT rm.*, COUNT(DISTINCT mr.menu_id)::int AS used_in_menus_count
             FROM raw_materials rm
             LEFT JOIN menu_recipes mr ON mr.raw_material_id = rm.id
             GROUP BY rm.id
             ORDER BY rm.updated_at DESC, rm.name ASC`
        );

        let items = result.rows.map(formatRawMaterialRow);

        if (search) {
            items = items.filter((item) =>
                item.name.toLowerCase().includes(search) ||
                item.code.toLowerCase().includes(search) ||
                item.category.toLowerCase().includes(search) ||
                item.stock_status.toLowerCase().includes(search)
            );
        }

        return res.status(200).json({
            message: items.length > 0 ? 'Daftar bahan baku berhasil dimuat' : 'Bahan baku tidak ditemukan',
            data: items,
        });
    } catch (err) {
        return sendServerError(res, 'rawMaterial', err);
    }
}

async function getRawMaterialById(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID bahan baku tidak valid' });
        }

        const result = await pool.query(
            `SELECT rm.*, COUNT(DISTINCT mr.menu_id)::int AS used_in_menus_count
             FROM raw_materials rm
             LEFT JOIN menu_recipes mr ON mr.raw_material_id = rm.id
             WHERE rm.id = $1
             GROUP BY rm.id`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Bahan baku tidak ditemukan' });
        }

        const relatedMenus = await pool.query(
            `SELECT m.id, m.code, m.name, mr.quantity_needed
             FROM menu_recipes mr
             JOIN menus m ON m.id = mr.menu_id
             WHERE mr.raw_material_id = $1
             ORDER BY m.name ASC`,
            [id]
        );

        return res.status(200).json({
            message: 'Detail bahan baku berhasil dimuat',
            data: {
                ...formatRawMaterialRow(result.rows[0]),
                used_in_menus: relatedMenus.rows.map((m) => ({
                    id: m.id,
                    code: m.code,
                    name: m.name,
                    quantity_needed: Number(m.quantity_needed),
                })),
            },
        });
    } catch (err) {
        return sendServerError(res, 'rawMaterial', err);
    }
}

async function updateRawMaterial(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID bahan baku tidak valid' });
        }

        const currentRes = await pool.query('SELECT * FROM raw_materials WHERE id = $1', [id]);
        if (currentRes.rows.length === 0) {
            return res.status(404).json({ message: 'Bahan baku tidak ditemukan' });
        }

        const parsed = parseMaterialPayload(req.body);
        if (parsed.error) {
            return res.status(400).json({ message: parsed.error });
        }

        const { code, name, category, unit, currentStock, minStockAlert, unitCost } = parsed.data;

        const duplicateCode = await pool.query(
            'SELECT id FROM raw_materials WHERE code = $1 AND id <> $2',
            [code, id]
        );
        if (duplicateCode.rows.length > 0) {
            return res.status(409).json({ message: `Kode bahan baku ${code} sudah digunakan bahan lain` });
        }

        await pool.query(
            `UPDATE raw_materials
             SET code = $1, name = $2, category = $3, unit = $4,
                 current_stock = $5, min_stock_alert = $6, unit_cost = $7,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $8`,
            [code, name, category, unit, currentStock, minStockAlert, unitCost, id]
        );

        const refreshed = await pool.query(
            `SELECT rm.*, COUNT(DISTINCT mr.menu_id)::int AS used_in_menus_count
             FROM raw_materials rm
             LEFT JOIN menu_recipes mr ON mr.raw_material_id = rm.id
             WHERE rm.id = $1
             GROUP BY rm.id`,
            [id]
        );

        return res.status(200).json({
            message: 'Data bahan baku berhasil diperbarui',
            data: formatRawMaterialRow(refreshed.rows[0]),
        });
    } catch (err) {
        return sendServerError(res, 'rawMaterial', err);
    }
}

async function deleteRawMaterial(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID bahan baku tidak valid' });
        }

        const existing = await pool.query('SELECT id, name FROM raw_materials WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ message: 'Bahan baku tidak ditemukan' });
        }

        const usedInRecipe = await pool.query(
            'SELECT 1 FROM menu_recipes WHERE raw_material_id = $1 LIMIT 1',
            [id]
        );
        if (usedInRecipe.rows.length > 0) {
            return res.status(409).json({
                message: 'Bahan baku tidak dapat dihapus karena masih digunakan dalam resep menu',
            });
        }

        await pool.query('DELETE FROM raw_materials WHERE id = $1', [id]);
        return res.status(200).json({
            message: `Bahan baku ${existing.rows[0].name} berhasil dihapus`,
        });
    } catch (err) {
        if (err.code === '23503') {
            return res.status(409).json({
                message: 'Bahan baku tidak dapat dihapus karena masih terikat pada resep menu atau riwayat transaksi',
            });
        }
        return sendServerError(res, 'rawMaterial', err);
    }
}

module.exports = {
    createRawMaterial,
    getAllRawMaterials,
    getRawMaterialById,
    updateRawMaterial,
    deleteRawMaterial,
};
