const pool = require('../config/db');
const { isValidUuid, validateMaxLength, sendServerError } = require('../utils/validation');

function parseRestockPayload(body) {
    const rawMaterialId = typeof body.raw_material_id === 'string' ? body.raw_material_id.trim() : '';
    const invoiceNumber = typeof body.invoice_number === 'string' ? body.invoice_number.trim().toUpperCase() : '';
    const supplierName = typeof body.supplier_name === 'string' ? body.supplier_name.trim() : '';
    const notes =
        typeof body.notes === 'string' && body.notes.trim() !== ''
            ? body.notes.trim()
            : null;
    const quantityAdded = Number(body.quantity_added);

    if (!isValidUuid(rawMaterialId)) {
        return { error: 'raw_material_id wajib dipilih dengan format UUID valid' };
    }
    if (!invoiceNumber || !supplierName) {
        return { error: 'Nomor faktur dan nama supplier wajib diisi' };
    }
    const lenErr = validateMaxLength([
        { label: 'Nomor faktur', value: invoiceNumber, max: 50 },
        { label: 'Nama supplier', value: supplierName, max: 120 },
        { label: 'Catatan', value: notes, max: 1000 },
    ]);
    if (lenErr) {
        return { error: lenErr };
    }
    if (!Number.isFinite(quantityAdded) || quantityAdded <= 0) {
        return { error: 'Kuantitas restock (quantity_added) harus lebih dari 0' };
    }

    let purchaseUnitCost;
    let totalCost;
    if (body.total_cost !== undefined && body.total_cost !== null && body.total_cost !== '') {
        totalCost = Number(body.total_cost);
        if (!Number.isFinite(totalCost) || totalCost < 0) {
            return { error: 'Total biaya pembelian harus berupa angka >= 0' };
        }
        purchaseUnitCost = Number((totalCost / quantityAdded).toFixed(2));
    } else {
        purchaseUnitCost = Number(body.purchase_unit_cost);
        if (!Number.isFinite(purchaseUnitCost) || purchaseUnitCost < 0) {
            return { error: 'Harga beli satuan harus berupa angka >= 0' };
        }
        totalCost = Number((quantityAdded * purchaseUnitCost).toFixed(2));
    }

    return {
        data: {
            rawMaterialId,
            invoiceNumber,
            supplierName,
            quantityAdded,
            purchaseUnitCost,
            totalCost,
            notes,
        },
    };
}

function formatRestockRow(row) {
    return {
        id: row.id,
        raw_material_id: row.raw_material_id,
        created_by: row.created_by,
        invoice_number: row.invoice_number,
        supplier_name: row.supplier_name,
        quantity_added: Number(row.quantity_added),
        purchase_unit_cost: Number(row.purchase_unit_cost),
        total_cost: Number(row.total_cost),
        notes: row.notes,
        restock_date: row.restock_date,
        raw_material_code: row.raw_material_code || '',
        raw_material_name: row.raw_material_name || '',
        unit: row.unit || '',
        current_material_stock: row.current_material_stock !== undefined ? Number(row.current_material_stock) : 0,
        current_material_unit_cost: row.current_material_unit_cost !== undefined ? Number(row.current_material_unit_cost) : 0,
        created_by_name: row.created_by_name || '',
    };
}

async function fetchRestockByIdJoined(id, db = pool) {
    const res = await db.query(
        `SELECT rs.*, rm.code AS raw_material_code, rm.name AS raw_material_name,
                rm.unit, rm.current_stock AS current_material_stock,
                rm.unit_cost AS current_material_unit_cost, u.name AS created_by_name
         FROM restocks rs
         JOIN raw_materials rm ON rm.id = rs.raw_material_id
         JOIN users u ON u.id = rs.created_by
         WHERE rs.id = $1`,
        [id]
    );
    return res.rows.length > 0 ? formatRestockRow(res.rows[0]) : null;
}

async function createRestock(req, res) {
    const parsed = parseRestockPayload(req.body);
    if (parsed.error) {
        return res.status(400).json({ message: parsed.error });
    }

    const { rawMaterialId, invoiceNumber, supplierName, quantityAdded, purchaseUnitCost, totalCost, notes } = parsed.data;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const matRes = await client.query(
            'SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE',
            [rawMaterialId]
        );
        if (matRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Bahan baku tidak ditemukan' });
        }

        const mat = matRes.rows[0];
        const oldStock = Number(mat.current_stock);
        const oldCost = Number(mat.unit_cost);
        const newStock = Number((oldStock + quantityAdded).toFixed(2));
        // Weighted Moving Average untuk memperbarui harga pokok modal rata-rata
        const newUnitCost = newStock > 0
            ? Number((((oldStock * oldCost) + (quantityAdded * purchaseUnitCost)) / newStock).toFixed(2))
            : purchaseUnitCost;

        await client.query(
            `UPDATE raw_materials
             SET current_stock = $1, unit_cost = $2, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [newStock, newUnitCost, rawMaterialId]
        );

        const inserted = await client.query(
            `INSERT INTO restocks (raw_material_id, created_by, invoice_number, supplier_name, quantity_added, purchase_unit_cost, total_cost, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [rawMaterialId, req.user.id, invoiceNumber, supplierName, quantityAdded, purchaseUnitCost, totalCost, notes]
        );

        await client.query('COMMIT');

        const data = await fetchRestockByIdJoined(inserted.rows[0].id);
        return res.status(201).json({
            message: 'Catatan restock berhasil disimpan dan stok serta harga pokok rata-rata diperbarui',
            data,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'restock', err);
    } finally {
        client.release();
    }
}

async function getAllRestocks(req, res) {
    try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

        const result = await pool.query(
            `SELECT rs.*, rm.code AS raw_material_code, rm.name AS raw_material_name,
                    rm.unit, rm.current_stock AS current_material_stock,
                    rm.unit_cost AS current_material_unit_cost, u.name AS created_by_name
             FROM restocks rs
             JOIN raw_materials rm ON rm.id = rs.raw_material_id
             JOIN users u ON u.id = rs.created_by
             ORDER BY rs.restock_date DESC`
        );

        let items = result.rows.map(formatRestockRow);

        if (search) {
            items = items.filter((item) =>
                item.invoice_number.toLowerCase().includes(search) ||
                item.supplier_name.toLowerCase().includes(search) ||
                item.raw_material_name.toLowerCase().includes(search) ||
                item.raw_material_code.toLowerCase().includes(search)
            );
        }

        return res.status(200).json({
            message: items.length > 0 ? 'Riwayat restock berhasil dimuat' : 'Riwayat tidak ditemukan',
            data: items,
        });
    } catch (err) {
        return sendServerError(res, 'restock', err);
    }
}

async function getRestockById(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID restock tidak valid' });
        }

        const data = await fetchRestockByIdJoined(id);
        if (!data) {
            return res.status(404).json({ message: 'Catatan restock tidak ditemukan' });
        }

        return res.status(200).json({
            message: 'Detail restock berhasil dimuat',
            data,
        });
    } catch (err) {
        return sendServerError(res, 'restock', err);
    }
}

async function updateRestock(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID restock tidak valid' });
    }

    const parsed = parseRestockPayload(req.body);
    if (parsed.error) {
        return res.status(400).json({ message: parsed.error });
    }

    const { rawMaterialId, invoiceNumber, supplierName, quantityAdded, purchaseUnitCost, totalCost, notes } = parsed.data;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const existingRes = await client.query('SELECT * FROM restocks WHERE id = $1 FOR UPDATE', [id]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Catatan restock tidak ditemukan' });
        }
        const oldRestock = existingRes.rows[0];
        const oldQty = Number(oldRestock.quantity_added);

        if (oldRestock.raw_material_id === rawMaterialId) {
            const matRes = await client.query('SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE', [rawMaterialId]);
            const mat = matRes.rows[0];
            const rolledBackStock = Number(mat.current_stock) - oldQty;
            if (rolledBackStock + quantityAdded < 0) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    message: 'Stok bahan baku sudah terpakai untuk transaksi sehingga perubahan menyebabkan stok minus',
                });
            }

            const newStock = Number((rolledBackStock + quantityAdded).toFixed(2));
            const currentStockNum = Number(mat.current_stock);
            const currentCost = Number(mat.unit_cost);
            const oldPurchaseCost = Number(oldRestock.purchase_unit_cost);
            const preRestockValue = (currentStockNum * currentCost) - (oldQty * oldPurchaseCost);
            const preRestockCost = rolledBackStock > 0
                ? (preRestockValue >= 0 ? preRestockValue / rolledBackStock : currentCost)
                : 0;
            const newUnitCost = newStock > 0
                ? Number((((rolledBackStock * preRestockCost) + (quantityAdded * purchaseUnitCost)) / newStock).toFixed(2))
                : purchaseUnitCost;

            await client.query(
                `UPDATE raw_materials
                 SET current_stock = $1, unit_cost = $2, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $3`,
                [newStock, newUnitCost, rawMaterialId]
            );
        } else {
            const oldMatRes = await client.query('SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE', [oldRestock.raw_material_id]);
            const newMatRes = await client.query('SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE', [rawMaterialId]);
            if (newMatRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ message: 'Bahan baku tujuan tidak ditemukan' });
            }

            const oldMatStock = Number(oldMatRes.rows[0].current_stock) - oldQty;
            if (oldMatStock < 0) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    message: 'Stok bahan baku sebelumnya sudah terpakai untuk transaksi',
                });
            }

            await client.query(
                'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
                [Number(oldMatStock.toFixed(2)), oldRestock.raw_material_id]
            );

            const targetMat = newMatRes.rows[0];
            const targetOldStock = Number(targetMat.current_stock);
            const targetOldCost = Number(targetMat.unit_cost);
            const targetNewStock = Number((targetOldStock + quantityAdded).toFixed(2));
            const targetNewCost = targetNewStock > 0
                ? Number((((targetOldStock * targetOldCost) + (quantityAdded * purchaseUnitCost)) / targetNewStock).toFixed(2))
                : purchaseUnitCost;

            await client.query(
                'UPDATE raw_materials SET current_stock = $1, unit_cost = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
                [targetNewStock, targetNewCost, rawMaterialId]
            );
        }

        await client.query(
            `UPDATE restocks
             SET raw_material_id = $1, invoice_number = $2, supplier_name = $3,
                 quantity_added = $4, purchase_unit_cost = $5, total_cost = $6, notes = $7
             WHERE id = $8`,
            [rawMaterialId, invoiceNumber, supplierName, quantityAdded, purchaseUnitCost, totalCost, notes, id]
        );

        await client.query('COMMIT');

        const data = await fetchRestockByIdJoined(id);
        return res.status(200).json({
            message: 'Catatan restock berhasil diperbarui dan saldo stok disesuaikan',
            data,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'restock', err);
    } finally {
        client.release();
    }
}

async function deleteRestock(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID restock tidak valid' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query('SELECT * FROM restocks WHERE id = $1 FOR UPDATE', [id]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Catatan restock tidak ditemukan' });
        }

        const restock = existingRes.rows[0];
        const matRes = await client.query('SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE', [restock.raw_material_id]);
        const currentStock = Number(matRes.rows[0].current_stock);
        const remainingStock = Number((currentStock - Number(restock.quantity_added)).toFixed(2));

        if (remainingStock < 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                message: 'Stok sudah terpakai untuk transaksi (pengurangan akan membuat stok minus)',
            });
        }

        await client.query(
            'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [remainingStock, restock.raw_material_id]
        );
        await client.query('DELETE FROM restocks WHERE id = $1', [id]);

        await client.query('COMMIT');
        return res.status(200).json({
            message: `Catatan restock ${restock.invoice_number} berhasil dihapus dan stok dikembalikan`,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'restock', err);
    } finally {
        client.release();
    }
}

module.exports = {
    createRestock,
    getAllRestocks,
    getRestockById,
    updateRestock,
    deleteRestock,
};
