const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { validateMaxLength, sendServerError } = require('../utils/validation');

function generateTokens(user) {
    const accessToken = jwt.sign(
        { id: user.id, email: user.email, role: user.role, jti: crypto.randomUUID() },
        process.env.JWT_ACCESS_SECRET,
        { expiresIn: process.env.JWT_ACCESS_EXPIRES || '15m' }
    );

    const refreshToken = jwt.sign(
        { id: user.id, jti: crypto.randomUUID() },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: process.env.JWT_REFRESH_EXPIRES || '7d' }
    );

    return { accessToken, refreshToken };
}

async function register(req, res) {
    try {
        const { name, email, password, role } = req.body;
        const cleanName = typeof name === 'string' ? name.trim() : '';
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (
            !cleanName ||
            !emailRegex.test(cleanEmail) ||
            typeof password !== 'string' ||
            password.length < 6 ||
            !['owner', 'kasir'].includes(normalizedRole)
        ) {
            return res.status(400).json({
                message: 'Nama, format email valid, password minimal 6 karakter, dan role (owner/kasir) wajib diisi',
            });
        }

        const lenErr = validateMaxLength([
            { label: 'Nama', value: cleanName, max: 100 },
            { label: 'Email', value: cleanEmail, max: 120 },
            { label: 'Password', value: password, max: 128 },
        ]);
        if (lenErr) {
            return res.status(400).json({ message: lenErr });
        }

        const existing = await pool.query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
        if (existing.rows.length > 0) {
            return res.status(409).json({ message: 'Email sudah terdaftar di sistem' });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const inserted = await pool.query(
            `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, role, created_at`,
            [cleanName, cleanEmail, passwordHash, normalizedRole]
        );

        const user = inserted.rows[0];
        const { accessToken, refreshToken } = generateTokens(user);

        await pool.query('UPDATE users SET refresh_token = $1 WHERE id = $2', [refreshToken, user.id]);

        return res.status(201).json({
            message: 'Registrasi berhasil',
            access_token: accessToken,
            refresh_token: refreshToken,
            user,
        });
    } catch (err) {
        return sendServerError(res, 'auth.register', err);
    }
}

async function login(req, res) {
    try {
        const { email, password } = req.body;
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

        if (!cleanEmail || !password) {
            return res.status(400).json({ message: 'Email dan password wajib diisi' });
        }

        const result = await pool.query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
        if (result.rows.length === 0) {
            return res.status(401).json({ message: 'Email atau password salah' });
        }

        const user = result.rows[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            return res.status(401).json({ message: 'Email atau password salah' });
        }

        const { accessToken, refreshToken } = generateTokens(user);
        await pool.query('UPDATE users SET refresh_token = $1 WHERE id = $2', [refreshToken, user.id]);

        return res.status(200).json({
            message: 'Login berhasil',
            access_token: accessToken,
            refresh_token: refreshToken,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
                created_at: user.created_at,
            },
        });
    } catch (err) {
        return sendServerError(res, 'auth.login', err);
    }
}

async function refresh(req, res) {
    try {
        const { refresh_token } = req.body;
        if (!refresh_token) {
            return res.status(400).json({ message: 'Refresh token wajib dikirim' });
        }

        let decoded;
        try {
            decoded = jwt.verify(refresh_token, process.env.JWT_REFRESH_SECRET);
        } catch {
            return res.status(401).json({ message: 'Refresh token tidak valid atau sudah kedaluwarsa' });
        }

        const result = await pool.query(
            'SELECT id, name, email, role, created_at FROM users WHERE id = $1 AND refresh_token = $2',
            [decoded.id, refresh_token]
        );
        if (result.rows.length === 0) {
            return res.status(401).json({ message: 'Sesi sudah berakhir, silakan login ulang' });
        }

        const user = result.rows[0];
        const { accessToken, refreshToken } = generateTokens(user);
        await pool.query('UPDATE users SET refresh_token = $1 WHERE id = $2', [refreshToken, user.id]);

        return res.status(200).json({
            message: 'Token berhasil diperbarui',
            access_token: accessToken,
            refresh_token: refreshToken,
            user,
        });
    } catch (err) {
        return sendServerError(res, 'auth.refresh', err);
    }
}

async function logout(req, res) {
    try {
        const { refresh_token } = req.body;
        if (typeof refresh_token !== 'string' || !refresh_token.trim()) {
            return res.status(400).json({ message: 'Refresh token wajib dikirim untuk logout' });
        }

        let decoded;
        try {
            decoded = jwt.verify(refresh_token, process.env.JWT_REFRESH_SECRET, { ignoreExpiration: true });
        } catch {
            return res.status(401).json({ message: 'Refresh token tidak valid' });
        }

        await pool.query('UPDATE users SET refresh_token = NULL WHERE id = $1 AND refresh_token = $2', [
            decoded.id,
            refresh_token,
        ]);
        return res.status(200).json({ message: 'Logout berhasil' });
    } catch (err) {
        return sendServerError(res, 'auth.logout', err);
    }
}

module.exports = { register, login, refresh, logout };