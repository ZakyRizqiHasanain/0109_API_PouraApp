const express = require('express');
const { verifyToken, requireRole } = require('../middlewares/authMiddleware');
const {
    createRestock,
    getAllRestocks,
    getRestockById,
    updateRestock,
    deleteRestock,
} = require('../controllers/restockController');

const router = express.Router();

router.use(verifyToken, requireRole('owner'));

router.get('/', getAllRestocks);
router.get('/:id', getRestockById);
router.post('/', createRestock);
router.put('/:id', updateRestock);
router.delete('/:id', deleteRestock);

module.exports = router;
