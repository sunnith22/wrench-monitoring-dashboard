const crypto = require('crypto');
const { query, localFallbackCycles, getPostgresStatus, getSqlTimeHelpers, getDataVersion } = require('../config/postgresDB');
const {
  getSystemDateKeys,
  extractDateIso,
  formatLocalTimestamp,
  addDaysIso
} = require('../utils/dateUtils');
const { getLatestToolChangeMap } = require('./configService');
const { getRetentionCutoffKeys } = require('./dataRetentionService');

let accumulatedPulsesCache = { key: '', value: null };
const availableDatesCache = { version: -1, map: new Map() };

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

function buildToolChangeSignature(latestChanges) {
  if (!latestChanges || latestChanges.size === 0) return 'none';
  return Array.from(latestChanges.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([wid, tc]) => `${wid}=${tc.epochMs || tc.change_timestamp}`)
    .join('|');
}

/**
 * Fetch real accumulated pulse totals per wrench using SQL GROUP BY aggregation
 * (or local fallback store when offline). Counts cycles after the latest recorded tool change.
 */
async function getRealAccumulatedPulsesMap() {
  const latestChanges = getLatestToolChangeMap();
  const dataVer = getDataVersion();
  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;
  const cacheKey = `${isPgLive ? 'pg' : `mem:${localFallbackCycles.length}`}:${dataVer}:${buildToolChangeSignature(latestChanges)}`;

  if (accumulatedPulsesCache.key === cacheKey && accumulatedPulsesCache.value) {
    return accumulatedPulsesCache.value;
  }

  const totals = new Map();

  if (isPgLive) {
    try {
      const tcWrenchIds = [];
      const tcCutoffs = [];
      for (const [wid, tc] of latestChanges.entries()) {
        const ts = tc.local_timestamp || formatLocalTimestamp(new Date(tc.epochMs || tc.change_timestamp));
        if (wid && ts) {
          tcWrenchIds.push(wid);
          tcCutoffs.push(ts);
        }
      }

      const t = getSqlTimeHelpers();
      const sqlRes = await query(
        `WITH tc AS (
           SELECT * FROM UNNEST($1::varchar[], $2${t.arrayCast}) AS t(wrench_id, change_time)
         )
         SELECT c.wrench_id, COALESCE(SUM(c.pulse_count), 0)::bigint AS total_pulses
         FROM wrench_tightening_cycles c
         LEFT JOIN tc ON c.wrench_id = tc.wrench_id
         WHERE tc.change_time IS NULL OR c.tightening_time > tc.change_time
         GROUP BY c.wrench_id;`,
        [tcWrenchIds, tcCutoffs]
      );

      if (sqlRes && !sqlRes._fromFallback && sqlRes.rows) {
        for (const r of sqlRes.rows) {
          totals.set(r.wrench_id, Number(r.total_pulses || 0));
        }
        accumulatedPulsesCache = { key: cacheKey, value: totals };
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

  accumulatedPulsesCache = { key: cacheKey, value: totals };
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

function getCycleSelectCols() {
  const t = getSqlTimeHelpers();
  return `
  wrench_id, tool_name, station, folder, engine_no,
  ${t.selectTs('tightening_time')} AS tightening_time,
  ${t.selectReceptionTs('reception_time')} AS reception_time,
  torque_val, torque_status,
  angle_val, pulse_count, pulse_status, cycle_counter
`;
}

/**
 * Fetch tightening data for a given wrench asset within the 3-month retention window.
 * Uses indexed `wrench_id` query first (avoiding OR scans), with station+folder fallback only if empty.
 */
async function fetchWrenchOperations(wrenchAsset, dateStr = 'ALL') {
  const allDates = isAllDatesParam(dateStr);
  const cutoffIso = getRetentionCutoffKeys().iso;
  const targetDate = allDates ? null : String(dateStr).trim();
  const nextDate = targetDate ? addDaysIso(targetDate, 1) : null;
  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;

  if (isPgLive) {
    try {
      const t = getSqlTimeHelpers();
      const selectCols = getCycleSelectCols();
      const sqlRes = allDates
        ? await query(
            `SELECT ${selectCols}
             FROM wrench_tightening_cycles
             WHERE wrench_id = $1
               AND tightening_time >= $2${t.paramCast}
             ORDER BY tightening_time ASC, cycle_counter ASC`,
            [wrenchAsset.wrench_id, `${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT ${selectCols}
             FROM wrench_tightening_cycles
             WHERE wrench_id = $1
               AND tightening_time >= $2${t.paramCast}
               AND tightening_time < $3${t.paramCast}
             ORDER BY tightening_time ASC, cycle_counter ASC`,
            [wrenchAsset.wrench_id, `${targetDate} 00:00:00`, `${nextDate} 00:00:00`]
          );

      if (sqlRes && !sqlRes._fromFallback && sqlRes.rows) {
        if (sqlRes.rows.length > 0) {
          return sqlRes.rows.map(row => mapCycleRowToOperation(row, wrenchAsset));
        }

        // Legacy fallback by (station, folder) only when wrench_id yielded 0 rows
        const sfRes = allDates
          ? await query(
              `SELECT ${selectCols}
               FROM wrench_tightening_cycles
               WHERE station = $1 AND folder = $2
                 AND tightening_time >= $3${t.paramCast}
               ORDER BY tightening_time ASC, cycle_counter ASC`,
              [wrenchAsset.station, wrenchAsset.folder, `${cutoffIso} 00:00:00`]
            )
          : await query(
              `SELECT ${selectCols}
               FROM wrench_tightening_cycles
               WHERE station = $1 AND folder = $2
                 AND tightening_time >= $3${t.paramCast}
                 AND tightening_time < $4${t.paramCast}
               ORDER BY tightening_time ASC, cycle_counter ASC`,
              [wrenchAsset.station, wrenchAsset.folder, `${targetDate} 00:00:00`, `${nextDate} 00:00:00`]
            );

        if (sfRes && !sfRes._fromFallback && sfRes.rows && sfRes.rows.length > 0) {
          return sfRes.rows.map(row => mapCycleRowToOperation(row, wrenchAsset));
        }

        return [];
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
 * within the 3-month retention window (cached by telemetry version).
 */
async function getAvailableStoredDates(wrenchAsset = null) {
  const dataVer = getDataVersion();
  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;
  const cacheKey = `${isPgLive ? 'pg' : `mem:${localFallbackCycles.length}`}:${wrenchAsset ? wrenchAsset.wrench_id : '__ALL__'}`;

  if (availableDatesCache.version !== dataVer) {
    availableDatesCache.version = dataVer;
    availableDatesCache.map.clear();
  } else if (availableDatesCache.map.has(cacheKey)) {
    return availableDatesCache.map.get(cacheKey);
  }

  const cutoffIso = getRetentionCutoffKeys().iso;

  if (isPgLive) {
    try {
      const t = getSqlTimeHelpers();
      const sqlRes = wrenchAsset
        ? await query(
            `SELECT DISTINCT ${t.dateExpr('tightening_time')} AS cycle_date
             FROM wrench_tightening_cycles
             WHERE wrench_id = $1
               AND tightening_time >= $2${t.paramCast}
             ORDER BY cycle_date DESC;`,
            [wrenchAsset.wrench_id, `${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT DISTINCT ${t.dateExpr('tightening_time')} AS cycle_date
             FROM wrench_tightening_cycles
             WHERE tightening_time >= $1${t.paramCast}
             ORDER BY cycle_date DESC;`,
            [`${cutoffIso} 00:00:00`]
          );

      if (sqlRes && !sqlRes._fromFallback && sqlRes.rows) {
        const dates = sqlRes.rows.map(r => r.cycle_date).filter(Boolean);
        availableDatesCache.map.set(cacheKey, dates);
        return dates;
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
  const dates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
  availableDatesCache.map.set(cacheKey, dates);
  return dates;
}

/**
 * True paginated query for Raw Operation Records Explorer (uses SQL COUNT + LIMIT/OFFSET).
 */
async function fetchPaginatedOperations({
  dateStr = 'ALL',
  targetWrenches = [],
  filterByWrenchList = false,
  search = '',
  page = 1,
  limit = 25
} = {}) {
  const allDates = isAllDatesParam(dateStr);
  const cutoffIso = getRetentionCutoffKeys().iso;
  const targetDate = allDates ? null : String(dateStr).trim();
  const nextDate = targetDate ? addDaysIso(targetDate, 1) : null;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(200, parseInt(limit, 10) || 25));
  const offset = (pageNum - 1) * limitNum;
  const qRaw = String(search || '').trim();
  const wrenchMap = new Map(targetWrenches.map(w => [w.wrench_id, w]));

  if (filterByWrenchList && targetWrenches.length === 0) {
    return { totalCount: 0, records: [] };
  }

  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;

  if (isPgLive) {
    try {
      const t = getSqlTimeHelpers();
      const selectCols = getCycleSelectCols();
      const clauses = [];
      const params = [];

      if (allDates) {
        params.push(`${cutoffIso} 00:00:00`);
        clauses.push(`tightening_time >= $${params.length}${t.paramCast}`);
      } else {
        params.push(`${targetDate} 00:00:00`);
        clauses.push(`tightening_time >= $${params.length}${t.paramCast}`);
        params.push(`${nextDate} 00:00:00`);
        clauses.push(`tightening_time < $${params.length}${t.paramCast}`);
      }

      if (filterByWrenchList) {
        params.push(targetWrenches.map(w => w.wrench_id));
        clauses.push(`wrench_id = ANY($${params.length}::varchar[])`);
      }

      if (qRaw) {
        params.push(`%${qRaw}%`);
        const pIdx = `$${params.length}`;
        clauses.push(
          `(wrench_id ILIKE ${pIdx} OR tool_name ILIKE ${pIdx} OR engine_no ILIKE ${pIdx} OR torque_status ILIKE ${pIdx} OR pulse_status ILIKE ${pIdx})`
        );
      }

      const whereSql = clauses.join(' AND ');
      const countRes = await query(
        `SELECT COUNT(*)::int AS cnt FROM wrench_tightening_cycles WHERE ${whereSql};`,
        params
      );

      if (countRes && !countRes._fromFallback && countRes.rows) {
        const totalCount = Number(countRes.rows[0]?.cnt || 0);
        if (totalCount === 0) {
          return { totalCount: 0, records: [] };
        }

        const dataParams = [...params, limitNum, offset];
        const dataRes = await query(
          `SELECT ${selectCols}
           FROM wrench_tightening_cycles
           WHERE ${whereSql}
           ORDER BY tightening_time DESC, cycle_counter DESC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2};`,
          dataParams
        );

        if (dataRes && !dataRes._fromFallback && dataRes.rows) {
          const records = dataRes.rows.map(row =>
            mapCycleRowToOperation(row, wrenchMap.get(row.wrench_id) || defaultFallbackAsset(row))
          );
          return { totalCount, records };
        }
      }
    } catch (err) {
      // Fall back to local store
    }
  }

  let allRecords = await fetchAllOperationsForDate(dateStr, targetWrenches, filterByWrenchList);
  if (qRaw) {
    const q = qRaw.toLowerCase();
    allRecords = allRecords.filter(r =>
      r.record_key.toLowerCase().includes(q) ||
      r.engine_number.toLowerCase().includes(q) ||
      r.wrench_id.toLowerCase().includes(q) ||
      r.tool_name.toLowerCase().includes(q) ||
      r.judgement.toLowerCase().includes(q)
    );
  }
  allRecords.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

  return {
    totalCount: allRecords.length,
    records: allRecords.slice(offset, offset + limitNum)
  };
}

/**
 * Bulk-fetch tightening operations across target wrenches for either a specific date
 * (`YYYY-MM-DD`) or `'ALL'` (whole retained 3-month history).
 */
async function fetchAllOperationsForDate(dateStr = 'ALL', targetWrenches = [], filterByWrenchList = false) {
  const allDates = isAllDatesParam(dateStr);
  const cutoffIso = getRetentionCutoffKeys().iso;
  const targetDate = allDates ? null : String(dateStr).trim();
  const nextDate = targetDate ? addDaysIso(targetDate, 1) : null;
  const pgStatus = getPostgresStatus();
  const wrenchMap = new Map(targetWrenches.map(w => [w.wrench_id, w]));

  if (filterByWrenchList && wrenchMap.size === 0) {
    return [];
  }

  if (pgStatus.connected && pgStatus.tablesReady) {
    try {
      const t = getSqlTimeHelpers();
      const selectCols = getCycleSelectCols();
      const sqlRes = allDates
        ? await query(
            `SELECT ${selectCols} FROM wrench_tightening_cycles
             WHERE tightening_time >= $1${t.paramCast}
             ORDER BY tightening_time DESC, cycle_counter DESC`,
            [`${cutoffIso} 00:00:00`]
          )
        : await query(
            `SELECT ${selectCols} FROM wrench_tightening_cycles
             WHERE tightening_time >= $1${t.paramCast}
               AND tightening_time < $2${t.paramCast}
             ORDER BY tightening_time DESC, cycle_counter DESC`,
            [`${targetDate} 00:00:00`, `${nextDate} 00:00:00`]
          );

      if (sqlRes && !sqlRes._fromFallback && sqlRes.rows) {
        return sqlRes.rows
          .filter(row => !filterByWrenchList || wrenchMap.has(row.wrench_id))
          .map(row => mapCycleRowToOperation(row, wrenchMap.get(row.wrench_id) || defaultFallbackAsset(row)));
      }
    } catch (err) {
      // Fall back to local store
    }
  }

  return localFallbackCycles
    .filter(c => {
      if ((filterByWrenchList || wrenchMap.size > 0) && !wrenchMap.has(c.wrench_id)) return false;
      const rowDate = extractDateIso(c.tightening_time);
      if (!rowDate || rowDate < cutoffIso) return false;
      return allDates ? true : rowDate === targetDate;
    })
    .sort(compareByTimeDesc)
    .map(row => mapCycleRowToOperation(row, wrenchMap.get(row.wrench_id) || defaultFallbackAsset(row)));
}

module.exports = {
  fetchWrenchOperations,
  fetchPaginatedOperations,
  fetchAllOperationsForDate,
  getAvailableStoredDates,
  generateRecordKey,
  getRealAccumulatedPulsesMap
};
