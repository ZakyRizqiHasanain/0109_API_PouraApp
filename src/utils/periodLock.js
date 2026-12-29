/**
 * Memeriksa apakah tanggal transaksi/audit termasuk periode laporan yang sudah dikunci.
 * Periode dianggap terkunci bila LOCKED_BEFORE_DATE (format YYYY-MM-DD) disetel di .env
 * dan tanggal catatan berada sebelum tanggal batas tersebut.
 */
function isPeriodLocked(recordDate) {
    const lockedBefore = process.env.LOCKED_BEFORE_DATE;
    if (!lockedBefore || !lockedBefore.trim()) return false;

    const boundary = new Date(`${lockedBefore.trim()}T00:00:00.000Z`);
    const target = new Date(recordDate);
    if (Number.isNaN(boundary.getTime()) || Number.isNaN(target.getTime())) return false;

    return target < boundary;
}

module.exports = { isPeriodLocked };
