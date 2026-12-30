const pool = require('../config/db');
const { isPeriodLocked } = require('../utils/periodLock');
const { isValidUuid, validateMaxLength, sendServerError } = require('../utils/validation');

function generateOpnameCode() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const randPart = String(Math.floor(100 + Math.random() * 900));
    const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `OPN-${datePart}-${timePart}-${randPart}`;
}

function getDiscrepancyStatus(discrepancyQty) {
    if (discrepancyQty < 0) return 'Defisit';
    if (discrepancyQty > 0) return 'Surplus';
    return 'Sesuai';
}

function formatOpnameRow(row) {
    const systemStock = Number(row.system_stock);
    const physicalStock = Number(row.physical_stock);
    const discrepancyQty = Number(row.discrepancy_qty);
    const unitCostSnapshot = Number(row.unit_cost_snapshot);
    const financialImpact = Number(row.financial_impact);

    return {
        id: row.id,
        raw_material_id: row.raw_material_id,
        user_id: row.user_id,
        opname_code: row.opname_code,
        system_stock: systemStock,
        physical_stock: physicalStock,
        discrepancy_qty: discrepancyQty,
        discrepancy_status: getDiscrepancyStatus(discrepancyQty),
        unit_cost_snapshot: unitCostSnapshot,
        financial_impact: financialImpact,
        reason: row.reason,
        opname_date: row.opname_date,
        raw_material_code: row.raw_material_code || '',
        raw_material_name: row.raw_material_name || '',
        unit: row.unit || '',
        user_name: row.user_name || '',
    };
}

async function fetchOpnameByIdJoined(id, db = pool) {
    const res = await db.query(
        `SELECT so.*, rm.code AS raw_material_code, rm.name AS raw_material_name,
                rm.unit, u.name AS user_name
         FROM stock_opnames so
         JOIN raw_materials rm ON rm.id = so.raw_material_id
         JOIN users u ON u.id = so.user_id
         WHERE so.id = $1`,
        [id]
    );
    return res.rows.length > 0 ? formatOpnameRow(res.rows[0]) : null;
}

async function createOpname(req, res) {
    const rawMaterialId = typeof req.body.raw_material_id === 'string' ? req.body.raw_material_id.trim() : '';
    const opnameCode = typeof req.body.opname_code === 'string' && req.body.opname_code.trim() !== ''
        ? req.body.opname_code.trim().toUpperCase()
        : generateOpnameCode();
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    const physicalStock = Number(req.body.physical_stock);

    if (!isValidUuid(rawMaterialId)) {
        return res.status(400).json({ message: 'Bahan baku (raw_material_id) wajib dipilih dengan valid' });
    }
    if (!Number.isFinite(physicalStock) || physicalStock < 0) {
        return res.status(400).json({ message: 'Stok fisik aktual harus berupa angka >= 0' });
    }
    if (!reason) {
        return res.status(400).json({ message: 'Alasan atau keterangan selisih opname wajib diisi' });
    }
    const lenErr = validateMaxLength([
        { label: 'Kode opname', value: opnameCode, max: 50 },
        { label: 'Alasan audit', value: reason, max: 200 },
    ]);
    if (lenErr) {
        return res.status(400).json({ message: lenErr });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const dupCode = await client.query('SELECT id FROM stock_opnames WHERE opname_code = $1', [opnameCode]);
        if (dupCode.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ message: `Kode opname ${opnameCode} sudah terdaftar` });
        }

        const matRes = await client.query('SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE', [rawMaterialId]);
        if (matRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Bahan baku tidak ditemukan' });
        }

        const mat = matRes.rows[0];
        const systemStock = Number(mat.current_stock);
        const unitCostSnapshot = Number(mat.unit_cost);
        const discrepancyQty = Number((physicalStock - systemStock).toFixed(2));
        const financialImpact = Number((discrepancyQty * unitCostSnapshot).toFixed(2));

        const inserted = await client.query(
            `INSERT INTO stock_opnames (
                raw_material_id, user_id, opname_code, system_stock, physical_stock,
                discrepancy_qty, unit_cost_snapshot, financial_impact, reason
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id`,
            [
                rawMaterialId,
                req.user.id,
                opnameCode,
                systemStock,
                physicalStock,
                discrepancyQty,
                unitCostSnapshot,
                financialImpact,
                reason,
            ]
        );

        await client.query(
            'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [physicalStock, rawMaterialId]
        );

        await client.query('COMMIT');

        const data = await fetchOpnameByIdJoined(inserted.rows[0].id);
        return res.status(201).json({
            message: 'Audit stock opname disimpan dan saldo stok bahan baku disinkronkan',
            data,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'opname', err);
    } finally {
        client.release();
    }
}

async function getAllOpnames(req, res) {
    try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

        const result = await pool.query(
            `SELECT so.*, rm.code AS raw_material_code, rm.name AS raw_material_name,
                    rm.unit, u.name AS user_name
             FROM stock_opnames so
             JOIN raw_materials rm ON rm.id = so.raw_material_id
             JOIN users u ON u.id = so.user_id
             ORDER BY so.opname_date DESC`
        );

        let items = result.rows.map(formatOpnameRow);

        if (search) {
            items = items.filter((item) => {
                const d = new Date(item.opname_date);
                const isoDate = !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
                const idDate = !Number.isNaN(d.getTime())
                    ? d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })
                    : '';
                return (
                    item.opname_code.toLowerCase().includes(search) ||
                    item.raw_material_name.toLowerCase().includes(search) ||
                    item.raw_material_code.toLowerCase().includes(search) ||
                    item.reason.toLowerCase().includes(search) ||
                    item.discrepancy_status.toLowerCase().includes(search) ||
                    isoDate.includes(search) ||
                    idDate.includes(search)
                );
            });
        }

        return res.status(200).json({
            message: items.length > 0 ? 'Daftar audit opname berhasil dimuat' : 'Data opname tidak ditemukan',
            data: items,
        });
    } catch (err) {
        return sendServerError(res, 'opname', err);
    }
}

async function getOpnameById(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID opname tidak valid' });
        }

        const data = await fetchOpnameByIdJoined(id);
        if (!data) {
            return res.status(404).json({ message: 'Catatan audit opname tidak ditemukan' });
        }

        return res.status(200).json({
            message: 'Detail audit opname berhasil dimuat',
            data,
        });
    } catch (err) {
        return sendServerError(res, 'opname', err);
    }
}

async function updateOpname(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID opname tidak valid' });
    }

    const physicalStock = Number(req.body.physical_stock);
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    if (!Number.isFinite(physicalStock) || physicalStock < 0) {
        return res.status(400).json({ message: 'Stok fisik aktual harus berupa angka >= 0' });
    }
    if (!reason) {
        return res.status(400).json({ message: 'Alasan atau keterangan selisih opname wajib diisi' });
    }
    const lenErr = validateMaxLength([{ label: 'Alasan audit', value: reason, max: 200 }]);
    if (lenErr) {
        return res.status(400).json({ message: lenErr });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query('SELECT * FROM stock_opnames WHERE id = $1 FOR UPDATE', [id]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Catatan audit opname tidak ditemukan' });
        }
        const oldOpname = existingRes.rows[0];

        const matRes = await client.query(
            'SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE',
            [oldOpname.raw_material_id]
        );
        const mat = matRes.rows[0];

        // Rollback dampak selisih audit lama lalu terapkan selisih baru
        const newDiscrepancy = Number((physicalStock - Number(oldOpname.system_stock)).toFixed(2));
        const deltaAdjustment = Number((newDiscrepancy - Number(oldOpname.discrepancy_qty)).toFixed(2));
        const updatedMaterialStock = Number((Number(mat.current_stock) + deltaAdjustment).toFixed(2));

        if (updatedMaterialStock < 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                message: 'Stok sudah terpakai untuk transaksi sehingga koreksi opname membuat stok minus',
            });
        }

        const newImpact = Number((newDiscrepancy * Number(oldOpname.unit_cost_snapshot)).toFixed(2));

        await client.query(
            'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [updatedMaterialStock, oldOpname.raw_material_id]
        );

        await client.query(
            `UPDATE stock_opnames
             SET physical_stock = $1, discrepancy_qty = $2, financial_impact = $3, reason = $4
             WHERE id = $5`,
            [physicalStock, newDiscrepancy, newImpact, reason, id]
        );

        await client.query('COMMIT');

        const data = await fetchOpnameByIdJoined(id);
        return res.status(200).json({
            message: 'Catatan audit opname diperbarui dan laporan laba-rugi dihitung ulang',
            data,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'opname', err);
    } finally {
        client.release();
    }
}

async function deleteOpname(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID opname tidak valid' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query('SELECT * FROM stock_opnames WHERE id = $1 FOR UPDATE', [id]);
        if (existingRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Catatan audit opname tidak ditemukan' });
        }
        const opname = existingRes.rows[0];

        if (isPeriodLocked(opname.opname_date)) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                message: 'Laporan periode sudah dikunci',
            });
        }

        const matRes = await client.query(
            'SELECT * FROM raw_materials WHERE id = $1 FOR UPDATE',
            [opname.raw_material_id]
        );
        const restoredStock = Number((Number(matRes.rows[0].current_stock) - Number(opname.discrepancy_qty)).toFixed(2));
        if (restoredStock < 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                message: 'Stok sudah terpakai transaksi sehingga rollback opname menyebabkan stok minus',
            });
        }

        await client.query(
            'UPDATE raw_materials SET current_stock = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [restoredStock, opname.raw_material_id]
        );
        await client.query('DELETE FROM stock_opnames WHERE id = $1', [id]);

        await client.query('COMMIT');
        return res.status(200).json({
            message: `Catatan opname ${opname.opname_code} dihapus dan saldo stok dikembalikan`,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'opname', err);
    } finally {
        client.release();
    }
}

module.exports = {
    createOpname,
    getAllOpnames,
    getOpnameById,
    updateOpname,
    deleteOpname,
};
