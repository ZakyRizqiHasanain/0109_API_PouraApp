const express = require('express');
const { verifyToken } = require('../middlewares/authMiddleware');
const {
    createOrder,
    getAllOrders,
    getOrderById,
    updateOrder,
    deleteOrder,
} = require('../controllers/orderController');

const router = express.Router();

router.use(verifyToken);

router.get('/', getAllOrders);
router.get('/:id', getOrderById);
router.post('/', createOrder);
router.put('/:id', updateOrder);
router.delete('/:id', deleteOrder);

module.exports = router;
