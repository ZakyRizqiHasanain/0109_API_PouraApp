const express = require('express');
const { verifyToken, requireRole } = require('../middlewares/authMiddleware');
const {
    createRawMaterial,
    getAllRawMaterials,
    getRawMaterialById,
    updateRawMaterial,
    deleteRawMaterial,
} = require('../controllers/rawMaterialController');

const router = express.Router();

router.use(verifyToken);

router.get('/', getAllRawMaterials);
router.get('/:id', getRawMaterialById);
router.post('/', requireRole('owner'), createRawMaterial);
router.put('/:id', requireRole('owner'), updateRawMaterial);
router.delete('/:id', requireRole('owner'), deleteRawMaterial);

module.exports = router;
