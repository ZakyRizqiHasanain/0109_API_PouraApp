const pool = require('../config/db');
const { isValidUuid, validateMaxLength, sendServerError } = require('../utils/validation');

function parseMenuPayload(body) {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const description =
        typeof body.description === 'string' && body.description.trim() !== ''
            ? body.description.trim()
            : null;
    const sellingPrice = Number(body.selling_price);

    if (!code || !name || !category) {
        return { error: 'Kode, nama, dan kategori menu wajib diisi' };
    }
    const lenErr = validateMaxLength([
        { label: 'Kode menu', value: code, max: 30 },
        { label: 'Nama menu', value: name, max: 120 },
        { label: 'Kategori menu', value: category, max: 60 },
        { label: 'Deskripsi', value: description, max: 1000 },
    ]);
    if (lenErr) {
        return { error: lenErr };
    }
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
        return { error: 'Harga jual menu harus berupa angka >= 0' };
    }
    if (!Array.isArray(body.recipes) || body.recipes.length === 0) {
        return { error: 'Minimal harus terdapat 1 bahan baku dalam komposisi resep' };
    }

    const parsedRecipes = [];
    const seenMaterialIds = new Set();

    for (const item of body.recipes) {
        const rawMaterialId = typeof item.raw_material_id === 'string' ? item.raw_material_id.trim() : '';
        const quantityNeeded = Number(item.quantity_needed);

        if (!isValidUuid(rawMaterialId)) {
            return { error: 'Format raw_material_id pada resep tidak valid' };
        }
        if (seenMaterialIds.has(rawMaterialId)) {
            return { error: 'Bahan baku yang sama tidak boleh diduplikasi dalam satu resep menu' };
        }
        if (!Number.isFinite(quantityNeeded) || quantityNeeded <= 0) {
            return { error: 'Takaran quantity_needed pada resep harus lebih dari 0' };
        }

        seenMaterialIds.add(rawMaterialId);
        parsedRecipes.push({
            raw_material_id: rawMaterialId,
            quantity_needed: quantityNeeded,
        });
    }

    return {
        data: { code, name, category, sellingPrice, description, recipes: parsedRecipes },
    };
}

async function ensureMaterialsExist(client, recipes) {
    const materialIds = recipes.map((r) => r.raw_material_id);
    const foundMaterials = await client.query(
        'SELECT id FROM raw_materials WHERE id = ANY($1::uuid[])',
        [materialIds]
    );
    return foundMaterials.rows.length === materialIds.length;
}

async function insertMenuRecipes(client, menuId, recipes) {
    for (const r of recipes) {
        await client.query(
            `INSERT INTO menu_recipes (menu_id, raw_material_id, quantity_needed)
             VALUES ($1, $2, $3)`,
            [menuId, r.raw_material_id, r.quantity_needed]
        );
    }
}

async function buildMenusWithRecipes(menuRows, db = pool) {
    if (menuRows.length === 0) return [];

    const menuIds = menuRows.map((m) => m.id);
    const recipeResult = await db.query(
        `SELECT mr.menu_id, mr.raw_material_id, mr.quantity_needed,
                rm.code AS raw_material_code, rm.name AS raw_material_name,
                rm.unit, rm.current_stock, rm.unit_cost
         FROM menu_recipes mr
         JOIN raw_materials rm ON rm.id = mr.raw_material_id
         WHERE mr.menu_id = ANY($1::uuid[])
         ORDER BY rm.name ASC`,
        [menuIds]
    );

    const recipesByMenuId = new Map();
    for (const row of recipeResult.rows) {
        if (!recipesByMenuId.has(row.menu_id)) {
            recipesByMenuId.set(row.menu_id, []);
        }
        recipesByMenuId.get(row.menu_id).push({
            raw_material_id: row.raw_material_id,
            raw_material_code: row.raw_material_code,
            raw_material_name: row.raw_material_name,
            unit: row.unit,
            quantity_needed: Number(row.quantity_needed),
            current_stock: Number(row.current_stock),
            unit_cost: Number(row.unit_cost),
            ingredient_cost: Number((Number(row.quantity_needed) * Number(row.unit_cost)).toFixed(2)),
        });
    }

    return menuRows.map((menu) => {
        const sellingPrice = Number(menu.selling_price);
        const recipes = recipesByMenuId.get(menu.id) || [];

        let calculatedHpp = 0;
        let minPortions = recipes.length > 0 ? Infinity : 0;
        let limitingMaterial = null;

        for (const r of recipes) {
            calculatedHpp += r.quantity_needed * r.unit_cost;
            const portionsFromThis = Math.floor(r.current_stock / r.quantity_needed);
            if (portionsFromThis < minPortions) {
                minPortions = portionsFromThis;
                limitingMaterial = r.raw_material_name;
            }
        }

        calculatedHpp = Number(calculatedHpp.toFixed(2));
        const profitMargin = Number((sellingPrice - calculatedHpp).toFixed(2));
        const availablePortions = minPortions === Infinity ? 0 : minPortions;
        const availabilityStatus = availablePortions >= 1 ? 'Tersedia' : 'Habis';

        return {
            id: menu.id,
            code: menu.code,
            name: menu.name,
            category: menu.category,
            selling_price: sellingPrice,
            description: menu.description,
            updated_at: menu.updated_at,
            calculated_hpp: calculatedHpp,
            profit_margin: profitMargin,
            available_portions: availablePortions,
            availability_status: availabilityStatus,
            limiting_material: limitingMaterial,
            recipes,
        };
    });
}

async function createMenu(req, res) {
    const parsed = parseMenuPayload(req.body);
    if (parsed.error) {
        return res.status(400).json({ message: parsed.error });
    }

    const { code, name, category, sellingPrice, description, recipes } = parsed.data;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const dupCode = await client.query('SELECT id FROM menus WHERE code = $1', [code]);
        if (dupCode.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ message: `Kode menu ${code} sudah terdaftar` });
        }

        if (!(await ensureMaterialsExist(client, recipes))) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                message: 'Salah satu bahan baku pada resep tidak ditemukan di database',
            });
        }

        const insertedMenuRes = await client.query(
            `INSERT INTO menus (code, name, category, selling_price, description)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [code, name, category, sellingPrice, description]
        );
        const insertedMenu = insertedMenuRes.rows[0];

        await insertMenuRecipes(client, insertedMenu.id, recipes);
        await client.query('COMMIT');

        const [fullMenu] = await buildMenusWithRecipes([insertedMenu]);
        return res.status(201).json({
            message: 'Menu dan resep berhasil ditambahkan',
            data: fullMenu,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'menu', err);
    } finally {
        client.release();
    }
}

async function getAllMenus(req, res) {
    try {
        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

        const result = await pool.query(
            `SELECT * FROM menus
             ORDER BY updated_at DESC, name ASC`
        );

        let menus = await buildMenusWithRecipes(result.rows);

        if (search) {
            menus = menus.filter(
                (m) =>
                    m.name.toLowerCase().includes(search) ||
                    m.code.toLowerCase().includes(search) ||
                    m.category.toLowerCase().includes(search) ||
                    m.availability_status.toLowerCase().includes(search)
            );
        }

        return res.status(200).json({
            message: menus.length > 0 ? 'Daftar menu berhasil dimuat' : 'Menu tidak ditemukan',
            data: menus,
        });
    } catch (err) {
        return sendServerError(res, 'menu', err);
    }
}

async function getMenuById(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID menu tidak valid' });
        }

        const result = await pool.query('SELECT * FROM menus WHERE id = $1', [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Menu tidak ditemukan' });
        }

        const [fullMenu] = await buildMenusWithRecipes(result.rows);
        return res.status(200).json({
            message: 'Detail menu berhasil dimuat',
            data: fullMenu,
        });
    } catch (err) {
        return sendServerError(res, 'menu', err);
    }
}

async function updateMenu(req, res) {
    const { id } = req.params;
    if (!isValidUuid(id)) {
        return res.status(400).json({ message: 'Format ID menu tidak valid' });
    }

    const parsed = parseMenuPayload(req.body);
    if (parsed.error) {
        return res.status(400).json({ message: parsed.error });
    }

    const { code, name, category, sellingPrice, description, recipes } = parsed.data;
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const existing = await client.query('SELECT id FROM menus WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ message: 'Menu tidak ditemukan' });
        }

        const dupCode = await client.query('SELECT id FROM menus WHERE code = $1 AND id <> $2', [code, id]);
        if (dupCode.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ message: `Kode menu ${code} sudah digunakan menu lain` });
        }

        if (!(await ensureMaterialsExist(client, recipes))) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                message: 'Salah satu bahan baku pada resep tidak ditemukan di database',
            });
        }

        const updatedRes = await client.query(
            `UPDATE menus
             SET code = $1, name = $2, category = $3, selling_price = $4,
                 description = $5, updated_at = CURRENT_TIMESTAMP
             WHERE id = $6
             RETURNING *`,
            [code, name, category, sellingPrice, description, id]
        );

        await client.query('DELETE FROM menu_recipes WHERE menu_id = $1', [id]);
        await insertMenuRecipes(client, id, recipes);

        await client.query('COMMIT');

        const [fullMenu] = await buildMenusWithRecipes([updatedRes.rows[0]]);
        return res.status(200).json({
            message: 'Menu dan resep berhasil diperbarui',
            data: fullMenu,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return sendServerError(res, 'menu', err);
    } finally {
        client.release();
    }
}

async function deleteMenu(req, res) {
    try {
        const { id } = req.params;
        if (!isValidUuid(id)) {
            return res.status(400).json({ message: 'Format ID menu tidak valid' });
        }

        const existing = await pool.query('SELECT id, name FROM menus WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({ message: 'Menu tidak ditemukan' });
        }

        const usedInOrders = await pool.query(
            'SELECT 1 FROM order_items WHERE menu_id = $1 LIMIT 1',
            [id]
        );
        if (usedInOrders.rows.length > 0) {
            return res.status(409).json({
                message: 'Menu sudah tercatat di riwayat order',
            });
        }

        await pool.query('DELETE FROM menus WHERE id = $1', [id]);
        return res.status(200).json({
            message: `Menu ${existing.rows[0].name} berhasil dihapus`,
        });
    } catch (err) {
        if (err.code === '23503') {
            return res.status(409).json({
                message: 'Menu sudah tercatat di riwayat order',
            });
        }
        return sendServerError(res, 'menu', err);
    }
}

module.exports = {
    createMenu,
    getAllMenus,
    getMenuById,
    updateMenu,
    deleteMenu,
};
