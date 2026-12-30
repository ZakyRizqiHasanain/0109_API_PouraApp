const express = require('express');
const cors = require('cors');
require('dotenv').config();

if (!process.env.JWT_ACCESS_SECRET || !process.env.JWT_REFRESH_SECRET) {
    console.error('FATAL: JWT_ACCESS_SECRET dan JWT_REFRESH_SECRET wajib diatur di .env');
    process.exit(1);
}

const pool = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const rawMaterialRoutes = require('./routes/rawMaterialRoutes');
const menuRoutes = require('./routes/menuRoutes');
const restockRoutes = require('./routes/restockRoutes');
const orderRoutes = require('./routes/orderRoutes');
const opnameRoutes = require('./routes/opnameRoutes');
const reportRoutes = require('./routes/reportRoutes');

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
});

app.use(cors());
app.use(express.json({ limit: '100kb' }));
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ message: 'Format JSON pada request body tidak valid' });
    }
    return next(err);
});

app.get('/api/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        return res.json({ status: 'ok', service: 'Poura REST API' });
    } catch (err) {
        console.error('[health]', err);
        return res.status(500).json({ status: 'error', message: 'Koneksi database gagal' });
    }
});

app.use('/api/auth', authRoutes);
app.use('/api/raw-materials', rawMaterialRoutes);
app.use('/api/menus', menuRoutes);
app.use('/api/restocks', restockRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/stock-opnames', opnameRoutes);
app.use('/api/reports', reportRoutes);

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
    console.log(`Poura Backend berjalan di http://localhost:${PORT}`);
});