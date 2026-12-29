const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS, ASSEMBLIES_METADATA } = require('../data/wrenchCatalog');
const { localFallbackCycles, getPostgresStatus, getSqlTimeHelpers, query } = require('../config/postgresDB');
const { getSystemDateKeys, extractDateIso, formatLocalTimestamp, addDaysIso } = require('../utils/dateUtils');
const { getToolThresholdDetails, getLatestToolChangeMap } = require('../services/configService');

// In-Memory store for active alert records (starts empty; populated strictly from real breaches)
const inMemoryAlerts = [];

function toTimestampMs(val) {
  if (!val) return NaN;
  if (val instanceof Date) return val.getTime();
  return new Date(String(val).replace(' ', 'T')).getTime();
}

/**
 * GET /api/dashboard/overview - Management KPIs, OK/NG Pie, Assembly Layout Tool Grid & Alerts
 */
router.get('/', async (req, res) => {
  const totalWrenches = ALL_WRENCH_ASSETS.length;
  const activeWrenches = ALL_WRENCH_ASSETS.filter(w => w.status === 'ACTIVE').length;
  const uryuCount = ALL_WRENCH_ASSETS.filter(w => w.brand === 'URYU').length;
  const yokotaCount = ALL_WRENCH_ASSETS.filter(w => w.brand === 'YOKOTA').length;

  const todayIso = getSystemDateKeys().iso;
  const tomorrowIso = addDaysIso(todayIso, 1);
  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;

  let todayRows = [];
  let latestDbTimestamp = null;
  let dataFeedHealth = isPgLive ? 'PostgreSQL Live' : 'Local Store Ready';

  if (isPgLive) {
    try {
      const t = getSqlTimeHelpers();
      const [sqlRes, latestRes] = await Promise.all([
        query(
          `SELECT
             wrench_id,
             station,
             folder,
             ${t.selectTs('tightening_time')} AS tightening_time,
             cycle_counter,
             pulse_count,
             torque_status,
             pulse_status
           FROM wrench_tightening_cycles
           WHERE tightening_time >= $1${t.paramCast}
             AND tightening_time < $2${t.paramCast}
           ORDER BY tightening_time ASC, cycle_counter ASC;`,
          [`${todayIso} 00:00:00`, `${tomorrowIso} 00:00:00`]
        ),
        query(
          `SELECT ${t.maxTsExpr} AS latest_ts
           FROM wrench_tightening_cycles;`
        )
      ]);
      if (sqlRes && !sqlRes._fromFallback && sqlRes.rows) {
        todayRows = sqlRes.rows;
      } else {
        dataFeedHealth = 'Local Store Fallback';
      }
      if (latestRes && !latestRes._fromFallback && latestRes.rows?.[0]?.latest_ts) {
        latestDbTimestamp = formatLocalTimestamp(latestRes.rows[0].latest_ts);
      }
    } catch (err) {
      dataFeedHealth = 'Local Store Fallback';
    }
  }

  if (!isPgLive || dataFeedHealth === 'Local Store Fallback') {
    todayRows = localFallbackCycles
      .filter(r => extractDateIso(r.tightening_time) === todayIso)
      .sort((a, b) => {
        const cmp = String(a.tightening_time || '').localeCompare(String(b.tightening_time || ''));
        return cmp !== 0 ? cmp : (Number(a.cycle_counter || 0) - Number(b.cycle_counter || 0));
      });
    for (const r of localFallbackCycles) {
      const ts = formatLocalTimestamp(r.tightening_time);
      if (ts && (!latestDbTimestamp || ts > latestDbTimestamp)) {
        latestDbTimestamp = ts;
      }
    }
  }

  const totalOperations = todayRows.length;
  const totalPulses = todayRows.reduce((acc, r) => acc + Number(r.pulse_count || 0), 0);
  const ngOperations = todayRows.filter(
    r => String(r.torque_status || '').toUpperCase() === 'NG' || String(r.pulse_status || '').toUpperCase() === 'CRITICAL'
  ).length;
  const okOperations = Math.max(0, totalOperations - ngOperations);

  const okPercentage = totalOperations > 0
    ? Number(((okOperations / totalOperations) * 100).toFixed(1))
    : 0;
  const ngPercentage = totalOperations > 0
    ? Number(((ngOperations / totalOperations) * 100).toFixed(1))
    : 0;

  // Group today's rows by wrench_id and by station|folder fallback key
  const rowsByWrench = new Map();
  const rowsByStationFolder = new Map();
  for (const r of todayRows) {
    if (r.wrench_id) {
      if (!rowsByWrench.has(r.wrench_id)) rowsByWrench.set(r.wrench_id, []);
      rowsByWrench.get(r.wrench_id).push(r);
    }
    const sfKey = `${r.station || ''}||${r.folder || ''}`;
    if (!rowsByStationFolder.has(sfKey)) rowsByStationFolder.set(sfKey, []);
    rowsByStationFolder.get(sfKey).push(r);
  }

  let hasSuccessfulPullToday = totalOperations > 0;
  if (!hasSuccessfulPullToday) {
    try {
      const { getSyncStatus } = require('../services/shiftSyncWorker');
      if (getSyncStatus()?.hasSuccessfulPullToday) {
        hasSuccessfulPullToday = true;
      }
    } catch (e) {}
  }

  const openAlertsByWrench = new Map();
  for (const a of inMemoryAlerts) {
    if (a.status === 'CLOSED' || !a.wrench_id) continue;
    const prev = openAlertsByWrench.get(a.wrench_id) || { hasCritical: false, hasWarning: false, count: 0 };
    if (String(a.severity || '').toUpperCase() === 'CRITICAL') prev.hasCritical = true;
    else prev.hasWarning = true;
    prev.count += 1;
    openAlertsByWrench.set(a.wrench_id, prev);
  }

  const latestChanges = getLatestToolChangeMap();
  let greenTools = 0;
  let yellowTools = 0;
  let redTools = 0;
  let offlineTools = 0;

  const assemblyLayouts = ASSEMBLIES_METADATA.map(assy => {
    const assyTools = ALL_WRENCH_ASSETS.filter(w => w.assembly_id === assy.id);
    const openAssyAlerts = inMemoryAlerts.filter(
      a => a.assembly_name === assy.name && a.status !== 'CLOSED'
    ).length;

    let assyGreen = 0;
    let assyYellow = 0;
    let assyRed = 0;
    let assyOffline = 0;

    const tools = assyTools.map(w => {
      const details = getToolThresholdDetails(w.wrench_id);
      const criticalLimit = details?.critical_limit ?? details?.pulse_limit ?? w.default_pulse_threshold ?? 25;
      const warningLimit = details?.warning_limit ?? Math.max(1, criticalLimit - 3);
      const toolConsecutiveRequired = Math.max(1, parseInt(details?.consecutive_limit, 10) || 5);

      const sfKey = `${w.station || ''}||${w.folder || ''}`;
      const wRows = rowsByWrench.get(w.wrench_id) || rowsByStationFolder.get(sfKey) || [];

      const latestChange = latestChanges.get(w.wrench_id);
      const latestChangeMs = latestChange ? latestChange.epochMs : NaN;
      const relevantCycles = !Number.isNaN(latestChangeMs)
        ? wRows.filter(r => {
            const ms = toTimestampMs(r.tightening_time);
            return !Number.isNaN(ms) && ms > latestChangeMs;
          })
        : wRows;

      // Count trailing consecutive cycles exceeding Critical Limit and Warning Limit
      let consecutiveCritical = 0;
      for (let i = relevantCycles.length - 1; i >= 0; i--) {
        if (Number(relevantCycles[i].pulse_count || 0) > criticalLimit) {
          consecutiveCritical++;
        } else {
          break;
        }
      }

      let consecutiveWarning = 0;
      for (let i = relevantCycles.length - 1; i >= 0; i--) {
        if (Number(relevantCycles[i].pulse_count || 0) > warningLimit) {
          consecutiveWarning++;
        } else {
          break;
        }
      }

      const openAlertState = openAlertsByWrench.get(w.wrench_id) || { hasCritical: false, hasWarning: false, count: 0 };

      // Priority order:
      // 1. RED (CRITICAL) if an unclosed CRITICAL alert exists in Alerts Tracker OR >= N consecutive pulses exceed Critical Limit
      // 2. YELLOW (WARNING) if an unclosed WARNING alert exists in Alerts Tracker OR >= N consecutive pulses exceed Warning Limit
      // 3. GREY (OFFLINE) if a successful pull happened today and this tool has 0 cycles today
      // 4. GREEN (OK) otherwise
      let statusColor = 'GREEN';
      let consecutiveBreaches = 0;
      if (openAlertState.hasCritical || consecutiveCritical >= toolConsecutiveRequired) {
        statusColor = 'RED';
        consecutiveBreaches = consecutiveCritical;
        assyRed++;
        redTools++;
      } else if (openAlertState.hasWarning || consecutiveWarning >= toolConsecutiveRequired) {
        statusColor = 'YELLOW';
        consecutiveBreaches = consecutiveWarning;
        assyYellow++;
        yellowTools++;
      } else if (hasSuccessfulPullToday && wRows.length === 0) {
        statusColor = 'GREY';
        assyOffline++;
        offlineTools++;
      } else {
        consecutiveBreaches = Math.max(consecutiveCritical, consecutiveWarning);
        assyGreen++;
        greenTools++;
      }

      const lastCycle = wRows.length > 0 ? wRows[wRows.length - 1] : null;
      return {
        wrench_id: w.wrench_id,
        tool_name: w.tool_name,
        station: w.station,
        folder: w.folder,
        brand: w.brand,
        line_code: w.line_code,
        sub_assembly_id: w.sub_assembly_id,
        sub_assembly_name: w.sub_assembly_name,
        status_color: statusColor,
        is_offline: statusColor === 'GREY',
        has_open_critical_alert: openAlertState.hasCritical,
        has_open_warning_alert: openAlertState.hasWarning,
        open_alert_count: openAlertState.count,
        consecutive_breaches: consecutiveBreaches,
        consecutive_warning_breaches: consecutiveWarning,
        consecutive_critical_breaches: consecutiveCritical,
        consecutive_limit: toolConsecutiveRequired,
        consecutive_required: toolConsecutiveRequired,
        total_cycles_today: wRows.length,
        last_pulse: lastCycle ? Number(lastCycle.pulse_count || 0) : null,
        last_time: lastCycle ? formatLocalTimestamp(lastCycle.tightening_time) : null,
        warning_limit: warningLimit,
        critical_limit: criticalLimit
      };
    });

    return {
      id: assy.id,
      name: assy.name,
      subtitle: assy.description,
      tool_count: assyTools.length,
      sub_assemblies: assy.sub_assemblies.map(s => s.name),
      open_alerts: openAssyAlerts,
      green_count: assyGreen,
      yellow_count: assyYellow,
      red_count: assyRed,
      offline_count: assyOffline,
      tools
    };
  });

  const assemblyCards = assemblyLayouts.map(({ tools, ...card }) => card);

  const openAlertsCount = inMemoryAlerts.filter(a => a.status === 'OPEN').length;
  const acknowledgedAlertsCount = inMemoryAlerts.filter(a => a.status === 'ACKNOWLEDGED').length;

  res.json({
    success: true,
    date: latestDbTimestamp ? latestDbTimestamp.slice(0, 10) : todayIso,
    system_date: todayIso,
    latest_data_timestamp: latestDbTimestamp,
    timestamp: latestDbTimestamp || null,
    last_data_update: latestDbTimestamp || 'No Data Yet',
    data_feed_health: totalOperations > 0 ? dataFeedHealth : 'Awaiting Live Sync',
    database_status: pgStatus,

    kpi: {
      total_registered_wrenches: totalWrenches,
      active_wrenches: activeWrenches,
      uryu_count: uryuCount,
      yokota_count: yokotaCount,

      total_operations: totalOperations,
      total_pulses: totalPulses,

      ok_count: okOperations,
      ng_count: ngOperations,

      ok_percentage: okPercentage,
      ng_percentage: ngPercentage,

      open_alerts: openAlertsCount,
      acknowledged_alerts: acknowledgedAlertsCount,
      total_alerts: inMemoryAlerts.length,

      green_tools: greenTools,
      yellow_tools: yellowTools,
      red_tools: redTools,
      offline_tools: offlineTools,
      has_successful_pull_today: hasSuccessfulPullToday
    },

    judgement_donut: [
      {
        name: 'OK Tightenings',
        value: okOperations,
        percentage: okPercentage,
        color: '#10b981'
      },
      {
        name: 'NG Tightenings',
        value: ngOperations,
        percentage: ngPercentage,
        color: '#ef4444'
      }
    ],

    assembly_layouts: assemblyLayouts,
    assembly_cards: assemblyCards,
    recent_alerts: inMemoryAlerts
      .filter(a => a.status !== 'CLOSED')
      .map(a => {
        if (a.brand) return a;
        const asset = ALL_WRENCH_ASSETS.find(w => w.wrench_id === a.wrench_id);
        return { ...a, brand: asset?.brand || (String(a.wrench_id || '').startsWith('YOKOTA') ? 'YOKOTA' : 'URYU') };
      })
      .slice(0, 20)
  });
});

function recordAlert(alertData) {
  const existing = inMemoryAlerts.find(a =>
    a.wrench_id === alertData.wrench_id &&
    a.rule_reason === alertData.rule_reason &&
    a.status !== 'CLOSED'
  );
  if (!existing) {
    const newAlert = {
      alert_id: `ALT-${1000 + inMemoryAlerts.length + 1}`,
      wrench_id: alertData.wrench_id,
      tool_name: alertData.tool_name,
      assembly_name: alertData.assembly_name,
      sub_assembly_name: alertData.sub_assembly_name,
      station: alertData.station,
      event_time: alertData.event_time || new Date(),
      severity: alertData.severity || 'CRITICAL',
      rule_reason: alertData.rule_reason || 'CONSECUTIVE_PULSE_BREACH',
      observed_value: alertData.observed_value,
      threshold_limit: alertData.threshold_limit,
      unit: alertData.unit || 'pulses',
      engine_number: alertData.engine_number || 'N/A',
      work_no: alertData.work_no || '1',
      status: 'OPEN',
      investigation_notes: alertData.investigation_notes || 'Automatic predictive alert: Sustained consecutive pulse limit breach detected.',
      action_taken: ''
    };
    inMemoryAlerts.unshift(newAlert);
    return newAlert;
  }
  // Keep latest measurement visible on active unclosed alert
  existing.observed_value = alertData.observed_value;
  existing.threshold_limit = alertData.threshold_limit;
  existing.engine_number = alertData.engine_number || existing.engine_number;
  existing.event_time = alertData.event_time || existing.event_time;
  return existing;
}

module.exports = {
  router,
  inMemoryAlerts,
  recordAlert
};
