const express = require('express');
const { register, login, refresh, logout } = require('../controllers/authController');
const { authRateLimiter } = require('../middlewares/rateLimitMiddleware');

const router = express.Router();

router.post('/register', authRateLimiter, register);
router.post('/login', authRateLimiter, login);
router.post('/refresh', refresh);
router.post('/logout', logout);

module.exports = router;