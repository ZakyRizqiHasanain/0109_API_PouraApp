const express = require('express');
const { verifyToken, requireRole } = require('../middlewares/authMiddleware');
const { getProfitLossReport } = require('../controllers/reportController');

const router = express.Router();

router.use(verifyToken, requireRole('owner'));

router.get('/pnl', getProfitLossReport);

module.exports = router;
