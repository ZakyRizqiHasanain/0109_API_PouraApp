const pool = require('../config/db');
const { sendServerError } = require('../utils/validation');

async function getProfitLossReport(req, res) {
    try {
        const orderStatsRes = await pool.query(
            `SELECT COUNT(*)::int AS total_transactions,
                    COALESCE(SUM(total_selling_price), 0) AS total_revenue,
                    COALESCE(SUM(total_hpp_cost), 0) AS total_hpp,
                    COALESCE(SUM(gross_profit), 0) AS gross_profit
             FROM orders`
        );

        const opnameStatsRes = await pool.query(
            `SELECT COUNT(*)::int AS total_opnames,
                    COALESCE(SUM(financial_impact), 0) AS total_opname_impact,
                    COALESCE(SUM(CASE WHEN financial_impact < 0 THEN ABS(financial_impact) ELSE 0 END), 0) AS opname_loss,
                    COALESCE(SUM(CASE WHEN financial_impact > 0 THEN financial_impact ELSE 0 END), 0) AS opname_surplus
             FROM stock_opnames`
        );

        const inventoryStatsRes = await pool.query(
            `SELECT COALESCE(SUM(current_stock * unit_cost), 0) AS total_inventory_valuation
             FROM raw_materials`
        );

        const o = orderStatsRes.rows[0];
        const s = opnameStatsRes.rows[0];
        const inv = inventoryStatsRes.rows[0];

        const totalRevenue = Number(o.total_revenue);
        const totalHpp = Number(o.total_hpp);
        const grossProfit = Number(o.gross_profit);
        const totalOpnameImpact = Number(s.total_opname_impact);
        const opnameLoss = Number(s.opname_loss);
        const opnameSurplus = Number(s.opname_surplus);
        const netProfit = Number((grossProfit + totalOpnameImpact).toFixed(2));
        const totalInventoryValuation = Number(Number(inv.total_inventory_valuation).toFixed(2));

        return res.status(200).json({
            message: 'Rekapitulasi laporan laba-rugi otomatis berhasil dimuat',
            data: {
                total_transactions: Number(o.total_transactions),
                total_revenue: totalRevenue,
                total_hpp: totalHpp,
                gross_profit: grossProfit,
                total_opnames: Number(s.total_opnames),
                opname_loss: opnameLoss,
                opname_surplus: opnameSurplus,
                total_opname_impact: totalOpnameImpact,
                net_profit: netProfit,
                total_inventory_valuation: totalInventoryValuation,
            },
        });
    } catch (err) {
        return sendServerError(res, 'report.pnl', err);
    }
}

module.exports = { getProfitLossReport };
