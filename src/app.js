const express = require('express');
const cors = require('cors');
require('dotenv').config();

const pool = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const rawMaterialRoutes = require('./routes/rawMaterialRoutes');
const menuRoutes = require('./routes/menuRoutes');
const restockRoutes = require('./routes/restockRoutes');
const orderRoutes = require('./routes/orderRoutes');
const opnameRoutes = require('./routes/opnameRoutes');
const reportRoutes = require('./routes/reportRoutes');

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        return res.json({ status: 'ok', service: 'Poura REST API' });
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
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