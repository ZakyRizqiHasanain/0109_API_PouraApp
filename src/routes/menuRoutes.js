const express = require('express');
const { verifyToken, requireRole } = require('../middlewares/authMiddleware');
const {
    createMenu,
    getAllMenus,
    getMenuById,
    updateMenu,
    deleteMenu,
} = require('../controllers/menuController');

const router = express.Router();

router.use(verifyToken);

router.get('/', getAllMenus);
router.get('/:id', getMenuById);
router.post('/', requireRole('owner'), createMenu);
router.put('/:id', requireRole('owner'), updateMenu);
router.delete('/:id', requireRole('owner'), deleteMenu);

module.exports = router;
