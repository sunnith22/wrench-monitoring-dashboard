const axios = require('axios');
const { RAW_URYU_TOOLS, ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const { getSchedule, getToolThreshold, getToolThresholdDetails, recordAudit } = require('./configService');
const { dispatchPulseEmailAlert } = require('./emailService');
const { query, getPostgresStatus } = require('../config/postgresDB');
const { runCsvPullJob, getCsvIngestionStatus } = require('./csvIngestionService');
const { pruneExpiredTelemetry } = require('./dataRetentionService');
const { getSystemDateKeys } = require('../utils/dateUtils');

const SYNC_INTERVAL_MINUTES = parseInt(process.env.SYNC_INTERVAL_MINUTES || '5', 10);
const SYNC_INTERVAL_MS = SYNC_INTERVAL_MINUTES * 60 * 1000;

const SYNC_LOCK_TIMEOUT_MS = parseInt(process.env.SYNC_LOCK_TIMEOUT_MS || '480000', 10);

let isSyncRunning = false;
let syncStartedAtMs = 0;
let lastSuccessfulPullDate = null;
let lastSyncResult = {
  timestamp: null,
  windowName: 'None',
  totalFetched: 0,
  totalInserted: 0,
  alertsTriggered: 0,
  status: 'IDLE',
  error: null
};

const completedWindowsToday = new Set();

function isTimeInWindow(startTime, endTime, now = new Date()) {
  const [startH, startM] = startTime.split(':').map(Number);
  const [endH, endM] = endTime.split(':').map(Number);

  const curMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  return curMinutes >= startMinutes && curMinutes <= endMinutes;
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Executes a sync pass across production tools, writing into PostgreSQL and triggering alerts
 */
async function runSyncPass(windowLabel = 'Manual Trigger', options = {}) {
  const { todayOnly = false } = options;

  // Recover automatically if a previous sync got stuck longer than SYNC_LOCK_TIMEOUT_MS
  if (isSyncRunning && syncStartedAtMs > 0 && (Date.now() - syncStartedAtMs) > SYNC_LOCK_TIMEOUT_MS) {
    console.warn(`⚠️ [ShiftSync] Previous sync exceeded ${Math.round(SYNC_LOCK_TIMEOUT_MS / 1000)}s — releasing stale lock.`);
    isSyncRunning = false;
  }

  if (isSyncRunning) {
    return { success: false, message: 'A sync pass is already currently running' };
  }

  isSyncRunning = true;
  syncStartedAtMs = Date.now();
  const syncStartTime = new Date();
  const syncBatchId = `SYNC_${Date.now()}`;
  lastSyncResult = {
    timestamp: syncStartTime.toISOString(),
    windowName: windowLabel,
    totalFetched: 0,
    totalInserted: 0,
    alertsTriggered: 0,
    status: 'RUNNING',
    error: null
  };

  console.log(`\n🚀 [ShiftSync / SQL Ingestion] Starting data extraction: "${windowLabel}" [${syncBatchId}] at ${syncStartTime.toLocaleTimeString()}...`);

  // Log start in PostgreSQL shift_sync_logs
  try {
    await query(
      `INSERT INTO shift_sync_logs (sync_id, sync_source, window_name, start_time, status)
       VALUES ($1, $2, $3, $4, $5)`,
      [syncBatchId, 'MOUNT_CSV', windowLabel, syncStartTime, 'RUNNING']
    );
  } catch (logErr) {
    console.warn(`[Sync Log Warning]: ${logErr.message}`);
  }

  let totalFetched = 0;
  let totalInserted = 0;
  let alertsTriggered = 0;
  let timeoutHandle = null;

  try {
    const pullPromise = runCsvPullJob({ todayOnly });
    const timeoutPromise = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error(`Sync timed out after ${Math.round(SYNC_LOCK_TIMEOUT_MS / 1000)}s`));
      }, SYNC_LOCK_TIMEOUT_MS);
    });

    const pullResult = await Promise.race([pullPromise, timeoutPromise]);
    clearTimeout(timeoutHandle);
    totalFetched = pullResult.filesProcessed || 0;
    totalInserted = pullResult.rowsIngested || 0;
    alertsTriggered = pullResult.alertsTriggered || 0;

    const mountMissing = pullResult.uryuSource === 'NOT_MOUNTED' && pullResult.yokotaSource === 'NOT_MOUNTED';
    const syncEndTime = new Date();
    if (!mountMissing) {
      lastSuccessfulPullDate = getSystemDateKeys(syncEndTime).iso;
    }
    lastSyncResult = {
      timestamp: syncEndTime.toISOString(),
      windowName: windowLabel,
      totalFetched,
      totalInserted,
      alertsTriggered,
      status: 'SUCCESS',
      error: mountMissing ? 'No shop-floor mounts accessible (/mnt/torque_wrench or /mnt/yokota).' : null
    };

    // Update PostgreSQL shift_sync_logs
    try {
      await query(
        `UPDATE shift_sync_logs 
         SET status = 'SUCCESS', end_time = $1, records_pulled = $2, records_inserted = $3 
         WHERE sync_id = $4`,
        [syncEndTime, totalFetched, totalInserted, syncBatchId]
      );
    } catch (logEndErr) {
      // Handled
    }

    console.log(`✅ [ShiftSync / SQL Ingestion] Finished "${windowLabel}": ${totalFetched} files checked, ${totalInserted} saved to PostgreSQL.`);
    return { success: true, ...lastSyncResult };
  } catch (err) {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    lastSyncResult = {
      ...lastSyncResult,
      timestamp: new Date().toISOString(),
      status: 'ERROR',
      error: err.message
    };
    console.error(`❌ [ShiftSync Error] Failed during ${windowLabel}:`, err.message);

    try {
      await query(
        `UPDATE shift_sync_logs SET status = 'FAILED', error_message = $1 WHERE sync_id = $2`,
        [err.message, syncBatchId]
      );
    } catch (ignore) {}

    return { success: false, error: err.message };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    isSyncRunning = false;
    syncStartedAtMs = 0;
  }
}

/**
 * Clock Tick Runner: checks every 30s against all dynamic windows in configService
 * ZERO CONTINUOUS LOAD: Pulls ONLY during Admin Shift Windows (e.g. Tea Break, Lunch)
 * or when manually triggered via Admin Portal.
 */
function startDynamicSyncScheduler() {
  const ENABLE_CONTINUOUS_SYNC = process.env.ENABLE_CONTINUOUS_SYNC === 'true';

  if (ENABLE_CONTINUOUS_SYNC) {
    console.log(`⏰ [Dynamic Scheduler] Continuous Pull ACTIVE every ${SYNC_INTERVAL_MINUTES} mins.`);
    setInterval(async () => {
      try {
        await runSyncPass('Periodic Interval Pull');
      } catch (err) {
        console.warn(`[Periodic Pull Warning]: ${err.message}`);
      }
    }, SYNC_INTERVAL_MS);
  } else {
    console.log(`⏰ [Dynamic Scheduler] Mode: ADMIN_SCHEDULE_ONLY (Zero continuous load).`);
    console.log(`   Pulls will execute ONLY during Admin Shift Windows (e.g. Tea Break, Lunch) or on manual trigger.`);
  }

  // Run a single stealth startup sync after PostgreSQL init settles so today's mounted data loads automatically
  if (process.env.SYNC_ON_STARTUP !== 'false') {
    setTimeout(() => {
      runSyncPass('Startup Sync').catch(err => {
        console.warn(`[Startup Sync Warning]: ${err.message}`);
      });
    }, 3000);
  }

  // Shift Window Watcher: checks every 30 seconds against Admin Portal schedule
  setInterval(async () => {
    const now = new Date();
    const todayStr = getSystemDateKeys(now).iso;

    // Reset daily executed window cache & enforce 3-month retention at midnight
    if (now.getHours() === 0 && now.getMinutes() === 0 && now.getSeconds() < 30) {
      completedWindowsToday.clear();
      pruneExpiredTelemetry().catch(() => {});
    }

    const activeSchedule = getSchedule();

    for (const win of activeSchedule) {
      if (!win.enabled) continue;

      const windowKey = `${todayStr}_${win.id}`;
      if (isTimeInWindow(win.startTime, win.endTime, now) && !completedWindowsToday.has(windowKey)) {
        const res = await runSyncPass(`${win.name} (${win.startTime} - ${win.endTime})`);
        // Only mark the window complete if a sync pass actually executed (avoid skipping on startup lock)
        if (!res || res.message !== 'A sync pass is already currently running') {
          completedWindowsToday.add(windowKey);
        }
        break;
      }
    }
  }, 30000);
}

function getSyncStatus() {
  const todayIso = getSystemDateKeys().iso;
  return {
    isRunning: isSyncRunning,
    syncStartedAt: syncStartedAtMs > 0 ? new Date(syncStartedAtMs).toISOString() : null,
    elapsedSeconds: isSyncRunning && syncStartedAtMs > 0 ? Math.round((Date.now() - syncStartedAtMs) / 1000) : 0,
    lastSuccessfulPullDate,
    hasSuccessfulPullToday: lastSuccessfulPullDate === todayIso,
    lastSync: lastSyncResult,
    csvIngestion: getCsvIngestionStatus(),
    completedWindowsCountToday: completedWindowsToday.size,
    sqlStatus: getPostgresStatus()
  };
}

module.exports = {
  startDynamicSyncScheduler,
  runSyncPass,
  getSyncStatus
};
