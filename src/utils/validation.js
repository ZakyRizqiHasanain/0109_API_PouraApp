const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(value) {
    return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

function validateMaxLength(fields) {
    for (const { label, value, max } of fields) {
        if (typeof value === 'string' && value.length > max) {
            return `${label} maksimal ${max} karakter`;
        }
    }
    return null;
}

function sendServerError(res, context, err) {
    console.error(`[${context}]`, err);
    return res.status(500).json({ message: 'Terjadi kesalahan server' });
}

module.exports = {
    UUID_REGEX,
    isValidUuid,
    validateMaxLength,
    sendServerError,
};
