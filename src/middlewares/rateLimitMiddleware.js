const WINDOW_MS = 60 * 1000;
const MAX_AUTH_REQUESTS_PER_WINDOW = 30;
const buckets = new Map();

/**
 * Membatasi jumlah percobaan login/register per IP dalam satu menit
 * untuk mencegah serangan brute-force tanpa mengganggu penggunaan normal.
 */
function authRateLimiter(req, res, next) {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = buckets.get(key);

    if (!entry || now - entry.windowStart >= WINDOW_MS) {
        buckets.set(key, { count: 1, windowStart: now });
        return next();
    }

    if (entry.count >= MAX_AUTH_REQUESTS_PER_WINDOW) {
        return res.status(429).json({
            message: 'Terlalu banyak percobaan autentikasi, silakan coba lagi sebentar lagi',
        });
    }

    entry.count += 1;
    return next();
}

module.exports = { authRateLimiter };
