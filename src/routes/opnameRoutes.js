const express = require('express');
const { verifyToken, requireRole } = require('../middlewares/authMiddleware');
const {
    createOpname,
    getAllOpnames,
    getOpnameById,
    updateOpname,
    deleteOpname,
} = require('../controllers/opnameController');

const router = express.Router();

router.use(verifyToken, requireRole('owner'));

router.get('/', getAllOpnames);
router.get('/:id', getOpnameById);
router.post('/', createOpname);
router.put('/:id', updateOpname);
router.delete('/:id', deleteOpname);

module.exports = router;
