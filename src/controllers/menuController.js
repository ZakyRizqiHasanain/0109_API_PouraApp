const pool = require('../config/db');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

        if (!UUID_REGEX.test(rawMaterialId)) {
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

        const materialIds = recipes.map((r) => r.raw_material_id);
        const foundMaterials = await client.query(
            'SELECT id FROM raw_materials WHERE id = ANY($1::uuid[])',
            [materialIds]
        );
        if (foundMaterials.rows.length !== materialIds.length) {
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

        for (const r of recipes) {
            await client.query(
                `INSERT INTO menu_recipes (menu_id, raw_material_id, quantity_needed)
                 VALUES ($1, $2, $3)`,
                [insertedMenu.id, r.raw_material_id, r.quantity_needed]
            );
        }

        await client.query('COMMIT');

        const [fullMenu] = await buildMenusWithRecipes([insertedMenu]);
        return res.status(201).json({
            message: 'Menu dan resep berhasil ditambahkan',
            data: fullMenu,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        return res.status(500).json({ message: 'Terjadi kesalahan server', error: err.message });
    } finally {
        client.release();
    }
}

module.exports = {
    createMenu,
};