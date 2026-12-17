const crypto = require('crypto');
const { query, localFallbackCycles, getPostgresStatus } = require('../config/postgresDB');
const {
  getSystemDateKeys,
  extractDateIso,
  formatLocalTimestamp,
  addDaysIso
} = require('../utils/dateUtils');
const { getLatestToolChangeMap } = require('./configService');
const { getRetentionCutoffKeys } = require('./dataRetentionService');

/**
 * Generate a unique deterministic composite key for deduplication
 */
function generateRecordKey(wrenchId, timestamp, engineNo, workNo) {
  const raw = `${wrenchId}_${timestamp}_${engineNo}_${workNo}`;
  return crypto.createHash('md5').update(raw).digest('hex').substring(0, 16);
}

/**
 * Format a PostgreSQL or local-store cycle row into the standard API operation shape
 */
function mapCycleRowToOperation(row, wrenchAsset) {
  const isNg =
    String(row.torque_status || '').toUpperCase() === 'NG' ||
    String(row.pulse_status || '').toUpperCase() === 'CRITICAL';
  const tighteningTime = formatLocalTimestamp(row.tightening_time);
  const receptionTime = row.reception_time ? formatLocalTimestamp(row.reception_time) : tighteningTime;
  const durationVal = row.duration_sec !== undefined && row.duration_sec !== null
    ? Number(row.duration_sec)
    : 0;

  return {
    record_key: `${row.wrench_id}_${tighteningTime}_${row.engine_no}_${row.cycle_counter || 1}`,
    wrench_id: row.wrench_id,
    tool_name: row.tool_name || wrenchAsset.tool_name,
    assembly_name: wrenchAsset.assembly_name,
    sub_assembly_name: wrenchAsset.sub_assembly_name,
    station: row.station,
    folder: row.folder,
    brand: wrenchAsset.brand,
    timestamp: tighteningTime,
    reception_timestamp: receptionTime,
    work_no: String(row.cycle_counter || 1),
    engine_number: row.engine_no || 'N/A',
    barcode: `${row.engine_no || 'N/A'}-TNGA`,
    pulse_count: Number(row.pulse_count || 0),
    torque: Number(row.torque_val || 0),
    torque_unit: 'N·m',
    angle: Number(row.angle_val || 0),
    angle_unit: 'deg',
    tightening_time: Number(durationVal.toFixed(2)),
    time_unit: 'sec',
    judgement: isNg ? 'NG' : 'OK',
    source_file: row.source_file || 'LIVE_MOUNT_CSV',
    import_status: 'VALIDATED'
  };
}

function toEpochMs(val) {
  if (!val) return NaN;
  if (val instanceof Date) return val.getTime();
  return new Date(String(val).replace(' ', 'T')).getTime();
}

/**
 * Fetch real accumulated pulse totals per wrench from PostgreSQL or local store.
 * Counts cycles after the latest recorded tool change (if any) so tool replacements reset the live counter cleanly.
 */
async function getRealAccumulatedPulsesMap() {
  const totals = new Map();
  const latestChanges = getLatestToolChangeMap();
  const pgStatus = getPostgresStatus();

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const sqlRes = await query(`
        SELECT wrench_id, tightening_time, pulse_count
        FROM wrench_tightening_cycles;
      `);
      if (sqlRes && sqlRes.rows) {
        for (const r of sqlRes.rows) {
          const tc = latestChanges.get(r.wrench_id);
          if (tc) {
            const rowMs = toEpochMs(r.tightening_time);
            const tcMs = tc.epochMs || toEpochMs(tc.change_timestamp);
            if (!Number.isNaN(rowMs) && !Number.isNaN(tcMs) && rowMs <= tcMs) continue;
          }
          totals.set(r.wrench_id, (totals.get(r.wrench_id) || 0) + Number(r.pulse_count || 0));
        }
        return totals;
      }
    } catch (err) {
      // Fall back to local store
    }
  }

  for (const c of localFallbackCycles) {
    const tc = latestChanges.get(c.wrench_id);
    if (tc) {
      const rowMs = toEpochMs(c.tightening_time);
      const tcMs = tc.epochMs || toEpochMs(tc.change_timestamp);
      if (!Number.isNaN(rowMs) && !Number.isNaN(tcMs) && rowMs <= tcMs) continue;
    }
    totals.set(c.wrench_id, (totals.get(c.wrench_id) || 0) + Number(c.pulse_count || 0));
  }
  return totals;
}

function isAllDatesParam(dateStr) {
  return !dateStr || String(dateStr).trim().toUpperCase() === 'ALL';
}

function defaultFallbackAsset(row) {
  return {
    wrench_id: row.wrench_id,
    tool_name: row.tool_name || row.wrench_id,
    assembly_name: 'Unmapped',
    sub_assembly_name: 'Shop Floor',
    brand: row.wrench_id?.startsWith('YOKOTA') ? 'YOKOTA' : 'URYU'
  };
}

function compareByTimeAsc(a, b) {
  const cmp = String(formatLocalTimestamp(a.tightening_time)).localeCompare(String(formatLocalTimestamp(b.tightening_time)));
  return cmp !== 0 ? cmp : (Number(a.cycle_counter || 0) - Number(b.cycle_counter || 0));
}

function compareByTimeDesc(a, b) {
  return compareByTimeAsc(b, a);
}

/**
 * Fetch tightening data for a given wrench asset within the 3-month retention window.
 * Supports either `dateStr = 'ALL'` (whole retained history) or a specific `'YYYY-MM-DD'` date.
 */
async function fetchWrenchOperations(wrenchAsset, dateStr = 'ALL') {
  const allDates = isAllDatesParam(dateStr);
  const cutoffIso = getRetentionCutoffKeys().iso;
  const targetDate = allDates ? null : String(dateStr).trim();
  const nextDate = targetDate ? addDaysIso(targetDate, 1) : null;
  const pgStatus = getPostgresStatus();

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const sqlRes = allDates
        ? await query(
            `SELECT * FROM wrench_tightening_cycles
             WHERE (wrench_id = $1 OR (station = $2 AND folder = $3))
               AND tightening_time >= $4::timestamptz
             ORDER BY tightening_time ASC, cycle_counter ASC`,
            [wrenchAsset.wrench_id, wrenchAsset.station, wrenchAsset.folder, `${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT * FROM wrench_tightening_cycles
             WHERE (wrench_id = $1 OR (station = $2 AND folder = $3))
               AND tightening_time >= $4::timestamptz
               AND tightening_time < $5::timestamptz
             ORDER BY tightening_time ASC, cycle_counter ASC`,
            [wrenchAsset.wrench_id, wrenchAsset.station, wrenchAsset.folder, `${targetDate} 00:00:00`, `${nextDate} 00:00:00`]
          );

      if (sqlRes && sqlRes.rows && sqlRes.rows.length > 0) {
        return sqlRes.rows.map(row => mapCycleRowToOperation(row, wrenchAsset));
      }
    } catch (sqlErr) {
      // Continue to local store fallback
    }
  }

  const cached = localFallbackCycles
    .filter(c => {
      const matchesTool =
        c.wrench_id === wrenchAsset.wrench_id ||
        (c.station === wrenchAsset.station && c.folder === wrenchAsset.folder);
      if (!matchesTool) return false;
      const rowDate = extractDateIso(c.tightening_time);
      if (!rowDate || rowDate < cutoffIso) return false;
      return allDates ? true : rowDate === targetDate;
    })
    .sort(compareByTimeAsc);

  if (cached.length > 0) {
    return cached.map(row => mapCycleRowToOperation(row, wrenchAsset));
  }

  return [];
}

/**
 * Returns sorted (newest-first) distinct YYYY-MM-DD dates with stored cycles
 * within the 3-month retention window (scoped to one wrench or all wrenches).
 */
async function getAvailableStoredDates(wrenchAsset = null) {
  const cutoffIso = getRetentionCutoffKeys().iso;
  const pgStatus = getPostgresStatus();

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const sqlRes = wrenchAsset
        ? await query(
            `SELECT DISTINCT TO_CHAR(tightening_time::timestamptz, 'YYYY-MM-DD') AS cycle_date
             FROM wrench_tightening_cycles
             WHERE (wrench_id = $1 OR (station = $2 AND folder = $3))
               AND tightening_time >= $4::timestamptz
             ORDER BY cycle_date DESC;`,
            [wrenchAsset.wrench_id, wrenchAsset.station, wrenchAsset.folder, `${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT DISTINCT TO_CHAR(tightening_time::timestamptz, 'YYYY-MM-DD') AS cycle_date
             FROM wrench_tightening_cycles
             WHERE tightening_time >= $1::timestamptz
             ORDER BY cycle_date DESC;`,
            [`${cutoffIso} 00:00:00`]
          );

      if (sqlRes && sqlRes.rows) {
        return sqlRes.rows.map(r => r.cycle_date).filter(Boolean);
      }
    } catch (err) {
      // Fall back to local store
    }
  }

  const dateSet = new Set();
  for (const c of localFallbackCycles) {
    if (wrenchAsset) {
      const matchesTool =
        c.wrench_id === wrenchAsset.wrench_id ||
        (c.station === wrenchAsset.station && c.folder === wrenchAsset.folder);
      if (!matchesTool) continue;
    }
    const rowDate = extractDateIso(c.tightening_time);
    if (rowDate && rowDate >= cutoffIso) {
      dateSet.add(rowDate);
    }
  }
  return Array.from(dateSet).sort((a, b) => b.localeCompare(a));
}

/**
 * Bulk-fetch tightening operations across target wrenches for either a specific date
 * (`YYYY-MM-DD`) or `'ALL'` (whole retained 3-month history).
 */
async function fetchAllOperationsForDate(dateStr = 'ALL', targetWrenches = []) {
  const allDates = isAllDatesParam(dateStr);
  const cutoffIso = getRetentionCutoffKeys().iso;
  const targetDate = allDates ? null : String(dateStr).trim();
  const nextDate = targetDate ? addDaysIso(targetDate, 1) : null;
  const pgStatus = getPostgresStatus();
  const wrenchMap = new Map(targetWrenches.map(w => [w.wrench_id, w]));

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const sqlRes = allDates
        ? await query(
            `SELECT * FROM wrench_tightening_cycles
             WHERE tightening_time >= $1::timestamptz
             ORDER BY tightening_time DESC, cycle_counter DESC`,
            [`${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT * FROM wrench_tightening_cycles
             WHERE tightening_time >= $1::timestamptz
               AND tightening_time < $2::timestamptz
             ORDER BY tightening_time DESC, cycle_counter DESC`,
            [`${targetDate} 00:00:00`, `${nextDate} 00:00:00`]
          );

      if (sqlRes && sqlRes.rows) {
        return sqlRes.rows
          .filter(row => wrenchMap.size === 0 || wrenchMap.has(row.wrench_id))
          .map(row => mapCycleRowToOperation(row, wrenchMap.get(row.wrench_id) || defaultFallbackAsset(row)));
      }
    } catch (err) {
      // Fall back to local store
    }
  }

  return localFallbackCycles
    .filter(c => {
      if (wrenchMap.size > 0 && !wrenchMap.has(c.wrench_id)) return false;
      const rowDate = extractDateIso(c.tightening_time);
      if (!rowDate || rowDate < cutoffIso) return false;
      return allDates ? true : rowDate === targetDate;
    })
    .sort(compareByTimeDesc)
    .map(row => mapCycleRowToOperation(row, wrenchMap.get(row.wrench_id) || defaultFallbackAsset(row)));
}

module.exports = {
  fetchWrenchOperations,
  fetchAllOperationsForDate,
  getAvailableStoredDates,
  generateRecordKey,
  getRealAccumulatedPulsesMap
};
