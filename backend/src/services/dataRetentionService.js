const { query, localFallbackCycles, localFallbackSyncLogs, getPostgresStatus, getSqlTimeHelpers, bumpDataVersion } = require('../config/postgresDB');
const { getSystemDateKeys, extractDateIso } = require('../utils/dateUtils');

const DEFAULT_RETENTION_MONTHS = parseInt(process.env.DATA_RETENTION_MONTHS || '3', 10) || 3;

/**
 * Computes the local calendar cutoff Date exactly `months` months before `referenceDate`.
 */
function getRetentionCutoffDate(months = DEFAULT_RETENTION_MONTHS, referenceDate = new Date()) {
  const cutoff = new Date(referenceDate);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setMonth(cutoff.getMonth() - months);
  return cutoff;
}

/**
 * Returns YYYY-MM-DD and YYYYMMDD cutoff strings for `months` retention.
 */
function getRetentionCutoffKeys(months = DEFAULT_RETENTION_MONTHS, referenceDate = new Date()) {
  return getSystemDateKeys(getRetentionCutoffDate(months, referenceDate));
}

/**
 * Deletes tightening cycles and sync logs older than `months` months from
 * PostgreSQL (`wrench_tightening_cycles`, `shift_sync_logs`) and the local
 * in-memory fallback store.
 */
async function pruneExpiredTelemetry(months = DEFAULT_RETENTION_MONTHS, referenceDate = new Date()) {
  const cutoffKeys = getRetentionCutoffKeys(months, referenceDate);
  const cutoffIso = cutoffKeys.iso;
  const cutoffTimestamp = `${cutoffIso} 00:00:00`;

  let localCyclesDeleted = 0;
  for (let i = localFallbackCycles.length - 1; i >= 0; i--) {
    const rowDate = extractDateIso(localFallbackCycles[i].tightening_time);
    if (rowDate && rowDate < cutoffIso) {
      localFallbackCycles.splice(i, 1);
      localCyclesDeleted++;
    }
  }

  let localLogsDeleted = 0;
  for (let i = localFallbackSyncLogs.length - 1; i >= 0; i--) {
    const logDate = extractDateIso(localFallbackSyncLogs[i].start_time || localFallbackSyncLogs[i].created_at);
    if (logDate && logDate < cutoffIso) {
      localFallbackSyncLogs.splice(i, 1);
      localLogsDeleted++;
    }
  }

  let pgCyclesDeleted = 0;
  let pgLogsDeleted = 0;
  const pgStatus = getPostgresStatus();

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const t = getSqlTimeHelpers();
      const delCycles = await query(
        `DELETE FROM wrench_tightening_cycles
         WHERE tightening_time < $1${t.paramCast};`,
        [cutoffTimestamp]
      );
      pgCyclesDeleted = delCycles?.rowCount || 0;

      const delLogs = await query(
        `DELETE FROM shift_sync_logs
         WHERE start_time < $1::timestamptz;`,
        [cutoffTimestamp]
      );
      pgLogsDeleted = delLogs?.rowCount || 0;
    } catch (err) {
      console.warn(`⚠️ [Retention Cleanup Warning]: ${err.message}`);
    }
  }

  if (pgCyclesDeleted > 0 || localCyclesDeleted > 0) {
    bumpDataVersion();
    console.log(
      `🧹 [Retention Policy (${months}m)] Deleted expired records older than ${cutoffIso}: PostgreSQL=${pgCyclesDeleted}, LocalCache=${localCyclesDeleted}`
    );
  }

  return {
    retentionMonths: months,
    cutoffDate: cutoffIso,
    cutoffCompact: cutoffKeys.compact,
    pgCyclesDeleted,
    pgLogsDeleted,
    localCyclesDeleted,
    localLogsDeleted
  };
}

module.exports = {
  DEFAULT_RETENTION_MONTHS,
  getRetentionCutoffDate,
  getRetentionCutoffKeys,
  pruneExpiredTelemetry
};
