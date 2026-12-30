/**
 * ==============================================================================
 * TOYOTA INDUSTRIES ENGINE INDIA (TIEI)
 * TNGA Impact Wrench Monitoring & Telemetry Infrastructure
 * Module: Multi-Source Shop-Floor Ingestion Service (URYU & YOKOTA)
 * ==============================================================================
 * Mount Architecture on Server 10.82.126.73:
 *   - URYU Mount:   /mnt/torque_wrench <== //172.16.105.234/D
 *   - YOKOTA Mount: /mnt/yokota        <== //172.16.105.234/c
 * 
 * Windows Fallback UNC Shares:
 *   - URYU:   \\172.16.105.234\D (or Z:\)
 *   - YOKOTA: \\172.16.105.234\c (or Y:\)
 * 
 * Upstream Server APIs:
 *   - URYU API:   http://10.82.126.73:8121/api/torque-data
 *   - YOKOTA API: http://10.82.126.73:8127/api/yokota-data
 * 
 * Target Database:
 *   - PostgreSQL on 10.82.126.44 (DB: enginetracking, Table: wrench_tightening_cycles)
 * 
 * CRITICAL SAFETY REQUIREMENT:
 *   The shop-floor PC (172.16.105.234) is an industrial PC running line operations.
 *   Our service operates in "Stealth Mode":
 *     1. Reads Line 3 only (<300 bytes) and immediately destroys the stream.
 *     2. Paces execution with 30ms sleep per file and 150ms sleep per tool.
 *     3. Only targets today's date folder (YYYYMMDD).
 *     4. Zero CPU/disk impact on the production line PC.
 * ==============================================================================
 */

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const readline = require('readline');
const { ALL_WRENCH_ASSETS, registerAutoDiscoveredWrench } = require('../data/wrenchCatalog');
const { query, localFallbackCycles, getPostgresStatus, getSqlTimeHelpers, getNumericBounds, bumpDataVersion } = require('../config/postgresDB');
const {
  getToolThreshold,
  getToolWarningThreshold,
  getToolConsecutiveLimit,
  getToolThresholdDetails,
  getEmailConfig
} = require('./configService');
const { dispatchPulseEmailAlert } = require('./emailService');
const { recordAlert } = require('../routes/overviewRoutes');
const { getSystemDateKeys, normalizeCsvTimestamp, extractDateIso, addDaysIso } = require('../utils/dateUtils');
const { pruneExpiredTelemetry, getRetentionCutoffKeys } = require('./dataRetentionService');

// Mount Paths (Server 10.82.126.73 mounts or Windows network shares)
const URYU_MOUNT_PATH = process.env.URYU_MOUNT_PATH || '/mnt/torque_wrench';
const YOKOTA_MOUNT_PATH = process.env.YOKOTA_MOUNT_PATH || '/mnt/yokota';
const URYU_UNC_SHARE = process.env.URYU_UNC_SHARE || '\\\\172.16.105.234\\D';
const YOKOTA_UNC_SHARE = process.env.YOKOTA_UNC_SHARE || '\\\\172.16.105.234\\c';
const YOKOTA_LOCAL_PATH = process.env.YOKOTA_LOCAL_PATH || '';
const FALLBACK_MOUNT = process.env.DATA_MOUNT_PATH || 'Z:\\';

// Yokota daily log pattern: i0230 1a3828- 3A 50.4K 5219   8  133   20   6 OK   11/19 05:35:06
// Also supports short engine numbers with space separator: i0230 1a 646- 1N 52.6? ...
const YOKOTA_SUMMARY_LINE_RE =
  /^[iI](\d{2,5})\s+([0-9a-zA-Z]*[a-zA-Z])\s*(\d+)-\s+(\S+)\s+([\d.]+)[^\d\s]?\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d{2})\/(\d{2})\s+(\d{2}:\d{2}:\d{2})$/;

// Memory trackers to prevent redundant re-reading & debounce transient spikes
const fileLineTracker = new Map();
const processedIndividualFiles = new Set();
const consecutiveBreachState = new Map(); // wrenchId -> { count, pulses }
const syncedHistoricalDates = new Set(); // YYYY-MM-DD past dates backfilled within 3m retention
const emptyDirectFolderCache = new Map(); // folder_date -> expiryEpochMs
let lastSyncedDateCompact = null;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Live sync metrics
let lastSyncStats = {
  lastRunTimestamp: null,
  activeUryuSource: null,
  activeYokotaSource: null,
  toolFoldersFound: 0,
  filesProcessed: 0,
  rowsIngested: 0,
  duplicatesSkipped: 0,
  alertsTriggered: 0,
  status: 'IDLE',
  error: null
};

/**
 * Returns formatted system local date strings for folder matching
 * e.g. "20261125" (UEC-4800 / Yokota standard) and "25-11-2026"
 */
function getDateKeys(date = new Date()) {
  return getSystemDateKeys(date);
}

/**
 * Checks which path exists and is accessible
 */
async function resolveAccessiblePath(candidatePaths) {
  for (const p of candidatePaths) {
    if (!p) continue;
    try {
      await fsp.access(p, fs.constants.R_OK);
      return p;
    } catch (err) {}
  }
  return null;
}

/**
 * Automatically extracts controller folder token, IP address, date, time,
 * and vendor brand from URYU or Yokota CSV filenames.
 * Examples:
 *   - Yokota daily summary:  0230_120_0_100_97_20261119.csv
 *   - Yokota cycle waveform: 0230_120_0_100_97_20261119_053506.csv
 *   - URYU summary CSV:      F-Data_20261126.csv
 *   - URYU individual CSV:   20261126083512.csv
 */
function extractFileTelemetryMeta(fileName = '', fallbackFolder = null, preferredBrand = null) {
  const cleanName = path.basename(String(fileName || ''));
  const lower = cleanName.toLowerCase();

  // Pattern 1: Yokota <folder>_<ip1>_<ip2>_<ip3>_<ip4>_<YYYYMMDD>[_<HHMMSS>].csv
  let m = cleanName.match(/^(\d{2,5})_(\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3})_(20\d{6})(?:_(\d{6}))?(?:_[^.]+)?\.csv$/i);
  if (m) {
    return {
      folderToken: m[1],
      ipToken: m[2],
      dateToken: m[3],
      timeToken: m[4] || null,
      brandHint: 'YOKOTA',
      isYokotaSummary: !m[4],
      isSummaryCsv: false,
      isIndividual: Boolean(m[4])
    };
  }

  // Pattern 2: Yokota inside tool folder <ip1>_<ip2>_<ip3>_<ip4>_<YYYYMMDD>[_<HHMMSS>].csv
  m = cleanName.match(/^(\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3})_(20\d{6})(?:_(\d{6}))?(?:_[^.]+)?\.csv$/i);
  if (m) {
    return {
      folderToken: fallbackFolder,
      ipToken: m[1],
      dateToken: m[2],
      timeToken: m[3] || null,
      brandHint: 'YOKOTA',
      isYokotaSummary: !m[3],
      isSummaryCsv: false,
      isIndividual: Boolean(m[3])
    };
  }

  // Pattern 3: Generic summary CSV (URYU F-Data* / summary / tightening)
  if (cleanName.startsWith('F-Data') || lower.includes('summary') || lower.includes('tightening')) {
    return {
      folderToken: fallbackFolder,
      ipToken: null,
      dateToken: (cleanName.match(/(20\d{6})/) || [])[1] || null,
      timeToken: null,
      brandHint: preferredBrand || 'URYU',
      isYokotaSummary: false,
      isSummaryCsv: true,
      isIndividual: false
    };
  }

  // Pattern 4: Individual cycle CSV with timestamp (YYYYMMDD_HHMMSS, YYYYMMDD-HHMMSS, YYYY-MM-DD_HH-MM-SS, or HHMMSS)
  const dateTimeMatch =
    cleanName.match(/(20\d{6})[_-]?(\d{6})/) ||
    cleanName.match(/(20\d{2}-\d{2}-\d{2})[_-](\d{2}-\d{2}-\d{2})/);
  const dateOnlyMatch = cleanName.match(/(20\d{6})/) || cleanName.match(/(20\d{2})-(\d{2})-(\d{2})/);
  const isHhmmssOnly = /^\d{6}(?:_\d+)?\.csv$/i.test(cleanName);
  const isIndividual =
    /^\d{8,}/.test(cleanName) ||
    /_20\d{6}(?:[_-]\d{6})?(?:_|\.)/.test(cleanName) ||
    /20\d{2}-\d{2}-\d{2}[_-]\d{2}-\d{2}-\d{2}/.test(cleanName) ||
    isHhmmssOnly;

  const normalizedDateToken = dateOnlyMatch
    ? (dateOnlyMatch.length === 4 ? `${dateOnlyMatch[1]}${dateOnlyMatch[2]}${dateOnlyMatch[3]}` : dateOnlyMatch[1])
    : null;
  const normalizedTimeToken = dateTimeMatch
    ? String(dateTimeMatch[2]).replace(/-/g, '')
    : (isHhmmssOnly ? cleanName.slice(0, 6) : null);

  return {
    folderToken: fallbackFolder,
    ipToken: null,
    dateToken: normalizedDateToken,
    timeToken: normalizedTimeToken,
    brandHint: preferredBrand || (lower.includes('yokota') ? 'YOKOTA' : null),
    isYokotaSummary: false,
    isSummaryCsv: false,
    isIndividual
  };
}

function findWrenchInPool(pool, folderToken, ipToken, upperFile) {
  const validFolder = folderToken && !/^20\d{6}$/.test(String(folderToken));
  if (validFolder) {
    const normFolder = String(folderToken).replace(/^0+/, '') || '0';
    const pad3 = normFolder.padStart(3, '0');
    const pad4 = normFolder.padStart(4, '0');

    const byFolder = pool.find(w => {
      const wNorm = String(w.folder || '').replace(/^0+/, '');
      return wNorm === normFolder || w.folder === pad3 || w.folder === pad4 || w.folder === String(folderToken);
    });
    if (byFolder) return byFolder;
  }

  if (ipToken) {
    const dottedIp = String(ipToken).replace(/_/g, '.').trim();
    const byIp = pool.find(w => w.controller_ip && w.controller_ip === dottedIp);
    if (byIp) return byIp;

    const normIpNum = String(ipToken).replace(/^.*[._]/, '').replace(/^0+/, '').trim();
    const byContr = pool.find(w => String(w.contr_no || '').replace(/^0+/, '') === normIpNum);
    if (byContr) return byContr;

    const byFolderFromIp = pool.find(w => String(w.folder || '').replace(/^0+/, '') === normIpNum);
    if (byFolderFromIp) return byFolderFromIp;
  }

  if (upperFile) {
    for (const tool of pool) {
      if (upperFile.includes(tool.wrench_id.toUpperCase())) return tool;
    }
    for (const tool of pool) {
      if (tool.folder && new RegExp(`(^|[^0-9])0*${String(tool.folder).replace(/^0+/, '')}([^0-9]|$)`).test(upperFile)) {
        return tool;
      }
    }
  }

  return null;
}

/**
 * Automatically resolves a Wrench Asset from folder number, controller IP, filename,
 * and mount/format brand. Dynamically registers newly discovered controllers if absent.
 */
function resolveWrench(folderToken, ipToken = null, fileName = '', preferredBrand = null) {
  const meta = extractFileTelemetryMeta(fileName, folderToken, preferredBrand);
  const effectiveFolder = (folderToken && !/^20\d{6}$/.test(String(folderToken)))
    ? String(folderToken)
    : (meta.folderToken && !/^20\d{6}$/.test(String(meta.folderToken)) ? String(meta.folderToken) : null);
  const effectiveIp = ipToken || meta.ipToken || null;
  const effectiveBrand = preferredBrand || meta.brandHint || null;
  const upperFile = String(fileName || '').toUpperCase();

  // 1. Prioritize brand-matched assets first so Yokota 0039/0053 never collide with URYU 039/053
  if (effectiveBrand) {
    const brandPool = ALL_WRENCH_ASSETS.filter(
      w => String(w.brand || '').toUpperCase() === String(effectiveBrand).toUpperCase()
    );
    const brandMatch = findWrenchInPool(brandPool, effectiveFolder, effectiveIp, upperFile);
    if (brandMatch) return brandMatch;
  }

  // 2. Unique folder match across catalog (safe since active folders are unique across brands)
  //    or full search when brand is unknown
  if (!effectiveBrand) {
    const anyMatch = findWrenchInPool(ALL_WRENCH_ASSETS, effectiveFolder, effectiveIp, upperFile);
    if (anyMatch) return anyMatch;
  } else {
    if (effectiveFolder) {
      const uniqueFolderMatch = findWrenchInPool(ALL_WRENCH_ASSETS, effectiveFolder, null, null);
      if (uniqueFolderMatch) return uniqueFolderMatch;
    }
    const crossMatch = findWrenchInPool(ALL_WRENCH_ASSETS, null, effectiveIp, upperFile);
    if (crossMatch && String(crossMatch.brand || '').toUpperCase() === String(effectiveBrand).toUpperCase()) {
      return crossMatch;
    }
  }

  // 3. Auto-register newly discovered shop-floor controller/folder so zero real data is dropped
  if (effectiveFolder || effectiveIp) {
    const discovered = registerAutoDiscoveredWrench({
      folderToken: effectiveFolder || String(effectiveIp).replace(/^.*[._]/, ''),
      ipToken: effectiveIp,
      brand: effectiveBrand || 'YOKOTA'
    });
    console.log(`🤖 [Auto-Mapped Tool]: Registered ${discovered.wrench_id} (${discovered.tool_name}, IP ${discovered.controller_ip})`);
    return discovered;
  }

  return null;
}

/**
 * ULTRA-SAFE MICRO-READER for individual cycle files (<timestamp>.csv)
 * Reads ONLY the first 3 lines (< 300 bytes) with highWaterMark: 1024.
 * Once Line 3 ("Final: ... Puls 17 Trq 7") is parsed, it INSTANTLY destroys
 * the stream and releases the file handle. Never parses curve points.
 */
function parseIndividualCycleFileSafely(filePath, fileName, targetDateIso = getSystemDateKeys().iso, fileMtime = null) {
  return new Promise((resolve) => {
    let resolved = false;
    let fileStream = null;

    try {
      fileStream = fs.createReadStream(filePath, {
        flags: 'r',
        encoding: 'utf8',
        highWaterMark: 1024 // 1 KB max buffer
      });
    } catch (openErr) {
      return resolve(null);
    }

    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity
    });

    let lineIndex = 0;
    let finalRowData = null;

    const cleanup = () => {
      if (!resolved) {
        resolved = true;
        rl.close();
        if (fileStream) fileStream.destroy();
      }
    };

    rl.on('line', (line) => {
      lineIndex++;
      const trimmed = line.trim();

      if (lineIndex <= 6 && (/^final:/i.test(trimmed) || /puls|pulse/i.test(trimmed))) {
        const tokens = trimmed.replace(/\t/g, ',').split(',').map(t => t.trim()).filter(Boolean);
        const parsed = {};

        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i].toLowerCase();
          if (['puls', 'pulse', 'pulses', 'no.of pulses'].includes(tok) && i + 1 < tokens.length) {
            parsed.pulse = parseInt(tokens[i + 1], 10) || 0;
          }
          if (['trq', 'torque'].includes(tok) && i + 1 < tokens.length) {
            parsed.torque = parseFloat(tokens[i + 1]) || 0;
          }
          if (['deg', 'angle'].includes(tok) && i + 1 < tokens.length) {
            parsed.angle = parseFloat(tokens[i + 1]) || 0;
          }
          if (['time'].includes(tok) && i + 1 < tokens.length) {
            parsed.time = parseFloat(tokens[i + 1]) || 0;
          }
        }

        if (parsed.pulse !== undefined || parsed.torque !== undefined) {
          finalRowData = parsed;
          cleanup();
        }
      }

      if (lineIndex >= 7) {
        cleanup();
      }
    });

    rl.on('error', () => {
      cleanup();
      resolve(null);
    });

    rl.on('close', () => {
      if (!resolved) resolved = true;
      if (!finalRowData) return resolve(null);

      const baseName = path.basename(fileName, path.extname(fileName));
      let tighteningTime = '';
      // Match YYYYMMDD_HHMMSS, YYYYMMDD-HHMMSS, YYYY-MM-DD_HH-MM-SS, YYYYMMDDHHMMSS, or HHMMSS.csv
      const timeMatch =
        baseName.match(/(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/) ||
        baseName.match(/(20\d{2})-(\d{2})-(\d{2})[_-](\d{2})-(\d{2})-(\d{2})/) ||
        baseName.match(/(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
      const hhmmssMatch = !timeMatch ? baseName.match(/^(\d{2})(\d{2})(\d{2})(?:_\d+)?$/) : null;

      if (timeMatch) {
        tighteningTime = `${timeMatch[1]}-${timeMatch[2]}-${timeMatch[3]} ${timeMatch[4]}:${timeMatch[5]}:${timeMatch[6]}`;
      } else if (hhmmssMatch) {
        tighteningTime = `${targetDateIso} ${hhmmssMatch[1]}:${hhmmssMatch[2]}:${hhmmssMatch[3]}`;
      } else {
        const dateMatch = baseName.match(/(?:^|_)(20\d{2})(\d{2})(\d{2})(?:_|$)/);
        const datePart = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : targetDateIso;
        const refTime = fileMtime instanceof Date ? fileMtime : new Date();
        const hh = String(refTime.getHours()).padStart(2, '0');
        const mi = String(refTime.getMinutes()).padStart(2, '0');
        const ss = String(refTime.getSeconds()).padStart(2, '0');
        tighteningTime = `${datePart} ${hh}:${mi}:${ss}`;
      }

      if (extractDateIso(tighteningTime) !== targetDateIso) {
        return resolve(null);
      }

      const seqMatch = baseName.match(/_(\d+)$/);
      const cycleCounter = seqMatch
        ? parseInt(seqMatch[1], 10) || 1
        : parseInt(baseName.slice(-6) || '1', 10) || 1;

      resolve({
        tighteningTime,
        receptionTime: tighteningTime,
        workNo: '1',
        pulseCount: finalRowData.pulse || 0,
        torque: finalRowData.torque || 0,
        angle: finalRowData.angle || 0,
        duration: finalRowData.time || 0,
        judgement: 'OK',
        cycleCounter,
        sourceFile: fileName
      });
    });

    fileStream.on('error', () => {
      cleanup();
      resolve(null);
    });
  });
}

/**
 * Parses Yokota daily summary log file (e.g. 0230_120_0_100_97_20261119.csv)
 * Format: i0230 1a3828- 3A 50.4K 5219   8  133   20   6 OK   11/19 05:35:06
 * Returns:
 *   - lookupByTimestamp: Map<"folderNorm_YYYY-MM-DD HH:MM:SS" -> { judgement, workNo, pulseCount, ... }>
 *   - newRows: rows appended after fileLineTracker matching targetDateIso
 */
async function parseYokotaDailyLogSafely(filePath, fileName, targetDateIso = getSystemDateKeys().iso, ignoreTracker = false) {
  const lastLineRead = ignoreTracker ? 0 : (fileLineTracker.get(filePath) || 0);
  let fileStream = null;

  try {
    fileStream = fs.createReadStream(filePath, { flags: 'r', encoding: 'utf8', highWaterMark: 16384 });
  } catch (err) {
    return { lookupByKey: new Map(), newRows: [], lastLine: lastLineRead, failed: true };
  }

  const fileYear = (String(fileName || '').match(/(20\d{2})\d{4}/) || [])[1] || targetDateIso.slice(0, 4);
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
  const attachError = (stream) => stream.on('error', () => {});
  attachError(fileStream);
  attachError(rl);

  const lookupByKey = new Map();
  const newRows = [];
  let currentLine = 0;
  let failed = false;

  try {
    for await (const line of rl) {
      currentLine++;
      const trimmed = line.trim();
      if (!trimmed) continue;

      const m = trimmed.match(YOKOTA_SUMMARY_LINE_RE);
      if (!m) continue;

      const controllerFolder = m[1];
      const workNo = m[3];
      const torque = parseFloat(m[5]) || 0;
      const angle = parseFloat(m[7]) || 0;
      const finalTimeCs = parseFloat(m[9]) || 0;
      const summaryPulse = parseInt(m[10], 10) || 0;
      const rawStatus = String(m[11] || 'OK').toUpperCase();
      const judgement = rawStatus === 'OK' ? 'OK' : 'NG';
      const month = m[12];
      const day = m[13];
      const hhmmss = m[14];
      const dateIso = `${fileYear}-${month}-${day}`;

      if (dateIso !== targetDateIso) continue;

      const tighteningTime = `${dateIso} ${hhmmss}`;
      const cycleCounter = parseInt(hhmmss.replace(/:/g, ''), 10) || currentLine;
      const normFolder = String(controllerFolder).replace(/^0+/, '') || '0';
      const key = `${normFolder}_${tighteningTime}`;

      const parsedRow = {
        controllerFolder,
        tighteningTime,
        receptionTime: tighteningTime,
        workNo,
        pulseCount: summaryPulse,
        torque,
        angle,
        duration: Number((finalTimeCs / 100).toFixed(2)),
        judgement,
        cycleCounter,
        sourceFile: fileName
      };

      lookupByKey.set(key, parsedRow);
      if (ignoreTracker || currentLine > lastLineRead) {
        newRows.push(parsedRow);
      }
    }
  } catch (readErr) {
    failed = true;
    console.warn(`⚠️ [Yokota Log Read Error] ${fileName}: ${readErr.message}`);
  } finally {
    try { rl.close(); } catch (e) {}
    try { fileStream.destroy(); } catch (e) {}
  }

  return {
    lookupByKey,
    newRows,
    lastLine: failed ? lastLineRead : currentLine,
    failed
  };
}

/**
 * Parses summary CSV file (e.g. F-Data*.csv) incrementally, strictly keeping rows
 * that match targetDateIso. Fault-isolated against locked/mid-write SMB files.
 */
async function parseSummaryCsvFileSafely(filePath, targetDateIso = getSystemDateKeys().iso, ignoreTracker = false) {
  const lastLineRead = ignoreTracker ? 0 : (fileLineTracker.get(filePath) || 0);
  let fileStream = null;

  try {
    fileStream = fs.createReadStream(filePath, { flags: 'r', encoding: 'utf8', highWaterMark: 8192 });
  } catch (err) {
    return { newRows: [], lastLine: lastLineRead, failed: true };
  }

  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
  rl.on('error', () => {});
  fileStream.on('error', () => {});

  let currentLine = 0;
  let headerLine = 0;
  let headerIndexMap = {};
  const newRows = [];
  let failed = false;

  try {
    for await (const line of rl) {
      currentLine++;
      const trimmed = line.trim();
      if (!trimmed) continue;

      const lowerTrimmed = trimmed.toLowerCase();
      const looksLikeHeader =
        (lowerTrimmed.includes('tightening date/time') || lowerTrimmed.includes('date/time')) &&
        (lowerTrimmed.includes('pulses') || lowerTrimmed.includes('pulse') || lowerTrimmed.includes('torque'));

      if (looksLikeHeader || (headerLine === 0 && currentLine === 4 && !/^\d{4}[\/-]/.test(trimmed))) {
        const headers = trimmed.split(',').map(h =>
          h.replace(/^"|"$/g, '').trim()
        );

        headers.forEach((h, idx) => {
          headerIndexMap[h.toLowerCase()] = idx;
        });

        headerLine = currentLine;
        continue;
      }

      const dataStartLine = headerLine > 0 ? headerLine : 4;
      if (currentLine > dataStartLine && (ignoreTracker || currentLine > lastLineRead)) {
        const cols = trimmed.split(',').map(c => c.replace(/^"|"$/g, '').trim());

        const getVal = (...keys) => {
          for (const k of keys) {
            const idx = headerIndexMap[k.toLowerCase()];
            if (idx !== undefined && cols[idx] !== undefined) return cols[idx];
          }
          return '';
        };

        const rawTime = getVal('tightening date/time', 'date/time', 'timestamp') || cols[0] || '';
        const tighteningTime = rawTime ? normalizeCsvTimestamp(rawTime, targetDateIso) : '';
        if (!tighteningTime || extractDateIso(tighteningTime) !== targetDateIso) {
          continue; // Strictly match target calendar date
        }

        const workNo = getVal('workno.', 'work no', 'barcode') || String(currentLine - dataStartLine);
        const pulseRaw = getVal('number of pulses', 'no.of pulses', 'no.of.pulse', 'pulses', 'puls') || cols[3] || '0';
        const torqueRaw = getVal('torque', 'trq') || cols[4] || '0';
        const angleRaw = getVal('angle', 'deg') || cols[5] || '0';
        const durationRaw = getVal('tightening time', 'duration', 'time') || '0';
        const judgement = (getVal('judgement', 'judgment', 'status') || 'OK').toUpperCase().includes('NG') ? 'NG' : 'OK';
        const count = parseInt(getVal('count') || workNo || String(currentLine - dataStartLine), 10) || (currentLine - dataStartLine);

        newRows.push({
          tighteningTime,
          receptionTime: tighteningTime,
          workNo,
          pulseCount: parseInt(pulseRaw, 10) || 0,
          torque: parseFloat(torqueRaw) || 0,
          angle: parseFloat(angleRaw) || 0,
          duration: parseFloat(durationRaw) || 0,
          judgement,
          cycleCounter: count,
          sourceFile: path.basename(filePath)
        });
      }
    }
  } catch (readErr) {
    failed = true;
    console.warn(`⚠️ [Summary CSV Read Error] ${path.basename(filePath)}: ${readErr.message}`);
  } finally {
    try { rl.close(); } catch (e) {}
    try { fileStream.destroy(); } catch (e) {}
  }

  return {
    newRows,
    lastLine: failed ? lastLineRead : currentLine,
    failed
  };
}

/**
 * Seeds per-wrench consecutive warning/critical breach streaks from PostgreSQL prior cycles on cold start
 * so sustained breaches spanning multiple sync runs / restarts are caught accurately.
 */
async function seedBreachStateFromPostgres(wrenchId, criticalLimit, warningLimit, consecutiveRequired) {
  if (consecutiveBreachState.has(wrenchId)) return;
  try {
    const res = await query(
      `SELECT pulse_count FROM wrench_tightening_cycles
       WHERE wrench_id = $1
       ORDER BY tightening_time DESC, cycle_counter DESC
       LIMIT $2;`,
      [wrenchId, Math.max(0, consecutiveRequired - 1)]
    );
    let critCount = 0;
    const critPulses = [];
    let warnCount = 0;
    const warnPulses = [];
    let critOpen = true;
    let warnOpen = true;
    if (res && res.rows) {
      // Rows come newest-first; count contiguous trailing breaches above each threshold
      for (const row of res.rows) {
        const p = Number(row.pulse_count || 0);
        if (critOpen && p > criticalLimit) {
          critCount++;
          critPulses.unshift(p);
        } else {
          critOpen = false;
        }
        if (warnOpen && p > warningLimit) {
          warnCount++;
          warnPulses.unshift(p);
        } else {
          warnOpen = false;
        }
        if (!critOpen && !warnOpen) break;
      }
    }
    consecutiveBreachState.set(wrenchId, { critCount, critPulses, warnCount, warnPulses });
  } catch (err) {
    consecutiveBreachState.set(wrenchId, { critCount: 0, critPulses: [], warnCount: 0, warnPulses: [] });
  }
}

/**
 * Inserts parsed cycles into PostgreSQL on 10.82.126.44 using chunked batch UNNEST upserts.
 * Uses ON CONFLICT (wrench_id, tightening_time, cycle_counter) DO NOTHING.
 * Enforces the 3-month retention window and sends alert email ONLY on live cycles
 * when consecutive cycles exceed Warning or Critical limits >= configured count.
 */
async function insertCyclesToPostgres(wrench, cycles, options = {}) {
  const { suppressAlerts = false, retentionCutoffIso = null } = options;
  const cutoffIso = retentionCutoffIso || getRetentionCutoffKeys().iso;
  let inserted = 0;
  let skipped = 0;
  let dbFailed = false;
  const pgStatus = getPostgresStatus();
  const isPgLive = pgStatus.connected && pgStatus.tablesReady;
  const criticalLimit = getToolThreshold(wrench.wrench_id) || wrench.default_pulse_threshold || 25;
  const warningLimit = getToolWarningThreshold(wrench.wrench_id);
  const thresholdDetails = getToolThresholdDetails(wrench.wrench_id);
  const toolEmailEnabled = thresholdDetails?.email_trigger_enabled !== false;
  const emailCfg = getEmailConfig();
  const consecutiveRequired = getToolConsecutiveLimit(wrench.wrench_id);

  // Filter out cycles older than the 3-month retention cutoff, deduplicate within batch, and sort chronologically
  const seenBatchKeys = new Set();
  const validCycles = [];
  for (const c of (cycles || [])) {
    const rowDate = extractDateIso(c.tighteningTime);
    if (rowDate && rowDate < cutoffIso) continue;
    const dedupKey = `${c.tighteningTime}__${c.cycleCounter}`;
    if (seenBatchKeys.has(dedupKey)) continue;
    seenBatchKeys.add(dedupKey);
    validCycles.push(c);
  }

  const orderedCycles = validCycles.sort((a, b) => {
    const cmp = String(a.tighteningTime || '').localeCompare(String(b.tighteningTime || ''));
    return cmp !== 0 ? cmp : (Number(a.cycleCounter || 0) - Number(b.cycleCounter || 0));
  });

  if (orderedCycles.length === 0) {
    return { inserted: 0, skipped: 0, dbFailed: false };
  }

  if (
    !suppressAlerts &&
    isPgLive &&
    !consecutiveBreachState.has(wrench.wrench_id) &&
    orderedCycles.some(c => c.pulseCount > warningLimit)
  ) {
    await seedBreachStateFromPostgres(wrench.wrench_id, criticalLimit, warningLimit, consecutiveRequired);
  }

  const prepared = orderedCycles.map(c => {
    const isCriticalBreach = c.pulseCount > criticalLimit;
    const isWarningBreach = c.pulseCount > warningLimit;
    const pulseStatus = isCriticalBreach
      ? 'CRITICAL'
      : (isWarningBreach ? 'WARNING' : 'NORMAL');
    const torqueStatus = c.judgement === 'NG' ? 'NG' : 'OK';
    const rawWork = String(c.workNo || '1').trim();
    const engineNo = /^\d+$/.test(rawWork) ? `ENG-${rawWork.padStart(4, '0')}` : rawWork;
    return {
      raw: c,
      isCriticalBreach,
      isWarningBreach,
      pulseStatus,
      torqueStatus,
      rawWork,
      engineNo,
      key: `${c.tighteningTime}__${c.cycleCounter}`
    };
  });

  const existingFallbackKeys = new Set();
  for (const f of localFallbackCycles) {
    if (f.wrench_id === wrench.wrench_id) {
      existingFallbackKeys.add(`${f.tightening_time}__${f.cycle_counter}`);
    }
  }

  const BATCH_SIZE = 250;
  for (let startIdx = 0; startIdx < prepared.length; startIdx += BATCH_SIZE) {
    const chunk = prepared.slice(startIdx, startIdx + BATCH_SIZE);
    const insertedChunkKeys = new Set();

    if (isPgLive) {
      try {
        const t = getSqlTimeHelpers();
        const { maxTorque, maxAngle } = getNumericBounds();
        const clampNum = (val, maxAbs) => {
          const n = Number(val);
          if (!Number.isFinite(n)) return 0;
          if (n > maxAbs) return maxAbs;
          if (n < -maxAbs) return -maxAbs;
          return Number(n.toFixed(2));
        };
        const clampInt4 = (val) => {
          const n = Math.trunc(Number(val));
          if (!Number.isFinite(n)) return 0;
          return Math.max(-2147483648, Math.min(2147483647, n));
        };
        const sqlRes = await query(
          `INSERT INTO wrench_tightening_cycles (
            wrench_id, tool_name, station, folder, line, engine_no,
            tightening_time, reception_time, torque_val, torque_status,
            angle_val, angle_status, pulse_count, pulse_status, cycle_counter
          )
          SELECT * FROM UNNEST(
            $1::varchar[],
            $2::varchar[],
            $3::varchar[],
            $4::varchar[],
            $5::varchar[],
            $6::varchar[],
            $7${t.arrayCast},
            $8${t.receptionArrayCast},
            $9::numeric[],
            $10::varchar[],
            $11::numeric[],
            $12::varchar[],
            $13::int4[],
            $14::varchar[],
            $15::int8[]
          )
          ON CONFLICT (wrench_id, tightening_time, cycle_counter) DO NOTHING
          RETURNING ${t.selectTs('tightening_time')} AS ts_str, cycle_counter;`,
          [
            chunk.map(() => wrench.wrench_id),
            chunk.map(() => wrench.tool_name),
            chunk.map(() => String(wrench.station)),
            chunk.map(() => String(wrench.folder)),
            chunk.map(() => wrench.line_code || wrench.line || 'MK1'),
            chunk.map(p => p.engineNo),
            chunk.map(p => p.raw.tighteningTime),
            chunk.map(p => p.raw.receptionTime || p.raw.tighteningTime),
            chunk.map(p => clampNum(p.raw.torque, maxTorque)),
            chunk.map(p => p.torqueStatus),
            chunk.map(p => clampNum(p.raw.angle, maxAngle)),
            chunk.map(() => 'OK'),
            chunk.map(p => clampInt4(p.raw.pulseCount)),
            chunk.map(p => p.pulseStatus),
            chunk.map(p => Math.max(0, Math.trunc(Number(p.raw.cycleCounter) || 0)))
          ]
        );

        if (sqlRes && !sqlRes._fromFallback) {
          for (const row of (sqlRes.rows || [])) {
            insertedChunkKeys.add(`${row.ts_str}__${row.cycle_counter}`);
          }
        } else {
          dbFailed = true;
          console.warn(`⚠️ [PostgreSQL Batch Insert Warning] ${wrench.wrench_id}: PostgreSQL fallback triggered; skipping tracker advancement so batch retries cleanly.`);
        }
      } catch (err) {
        dbFailed = true;
        console.warn(`[Cycle Batch Ingestion Error for ${wrench.wrench_id}]:`, err.message);
      }
    }

    for (const item of chunk) {
      const c = item.raw;
      let rowInserted = false;

      if (!existingFallbackKeys.has(item.key)) {
        existingFallbackKeys.add(item.key);
        localFallbackCycles.push({
          id: localFallbackCycles.length + 1,
          wrench_id: wrench.wrench_id,
          tool_name: wrench.tool_name,
          station: String(wrench.station),
          folder: String(wrench.folder),
          line: wrench.line_code || wrench.line || 'MK1',
          engine_no: item.engineNo,
          tightening_time: c.tighteningTime,
          reception_time: c.receptionTime,
          torque_val: c.torque,
          torque_status: item.torqueStatus,
          angle_val: c.angle,
          angle_status: 'OK',
          pulse_count: c.pulseCount,
          pulse_status: item.pulseStatus,
          duration_sec: c.duration || 0,
          source_file: c.sourceFile || 'LIVE_MOUNT_CSV',
          cycle_counter: c.cycleCounter,
          created_at: new Date().toISOString()
        });
        if (!isPgLive) rowInserted = true;
      }

      if (isPgLive && !dbFailed) {
        rowInserted = insertedChunkKeys.has(item.key);
      }

      if (rowInserted) inserted++;
      else skipped++;

      // Evaluate sustained consecutive Warning / Critical breaches strictly on newly inserted live cycles
      if (rowInserted && !suppressAlerts) {
        const streak = consecutiveBreachState.get(wrench.wrench_id) || {
          critCount: 0,
          critPulses: [],
          warnCount: 0,
          warnPulses: []
        };

        if (item.isCriticalBreach) {
          streak.critCount += 1;
          streak.critPulses.push(c.pulseCount);
          while (streak.critPulses.length > consecutiveRequired) streak.critPulses.shift();
        } else {
          streak.critCount = 0;
          streak.critPulses = [];
        }

        if (item.isWarningBreach) {
          streak.warnCount += 1;
          streak.warnPulses.push(c.pulseCount);
          while (streak.warnPulses.length > consecutiveRequired) streak.warnPulses.shift();
        } else {
          if (streak.warnCount > 0) {
            console.log(
              `✅ [Consecutive Check Cleared] ${wrench.wrench_id}: pulse=${c.pulseCount} <= warning ${warningLimit} (resetting streak from ${streak.warnCount} to 0).`
            );
          }
          streak.warnCount = 0;
          streak.warnPulses = [];
        }

        if (streak.critCount >= consecutiveRequired) {
          recordAlert({
            wrench_id: wrench.wrench_id,
            tool_name: wrench.tool_name,
            assembly_name: wrench.assembly_name,
            sub_assembly_name: wrench.sub_assembly_name,
            station: wrench.station,
            event_time: c.tighteningTime,
            severity: 'CRITICAL',
            rule_reason: 'CONSECUTIVE_CRITICAL_BREACH',
            observed_value: c.pulseCount,
            threshold_limit: criticalLimit,
            unit: 'pulses',
            engine_number: item.engineNo,
            work_no: item.rawWork,
            investigation_notes: `Consecutive CRITICAL breaches (${streak.critPulses.join(', ')}) above critical limit ${criticalLimit} (warning: ${warningLimit}).`
          });

          if (toolEmailEnabled && emailCfg.sendOnCritical !== false) {
            try {
              const mailRes = await dispatchPulseEmailAlert({
                wrenchId: wrench.wrench_id,
                toolName: wrench.tool_name,
                station: wrench.station,
                folder: wrench.folder,
                measuredPulse: c.pulseCount,
                pulseLimit: criticalLimit,
                warningLimit,
                severity: 'CRITICAL',
                torque: c.torque,
                angle: c.angle,
                engineNumber: item.engineNo,
                timestamp: c.tighteningTime,
                consecutiveBreaches: streak.critCount,
                recentPulses: [...streak.critPulses]
              });
              if (mailRes?.status === 'SENT') {
                lastSyncStats.alertsTriggered++;
              }
            } catch (alertErr) {
              console.warn(`[Alert Dispatch Warning]:`, alertErr.message);
            }
          }
          streak.critCount = 0;
          streak.critPulses = [];
          streak.warnCount = 0;
          streak.warnPulses = [];
        } else if (streak.warnCount >= consecutiveRequired) {
          recordAlert({
            wrench_id: wrench.wrench_id,
            tool_name: wrench.tool_name,
            assembly_name: wrench.assembly_name,
            sub_assembly_name: wrench.sub_assembly_name,
            station: wrench.station,
            event_time: c.tighteningTime,
            severity: 'WARNING',
            rule_reason: 'CONSECUTIVE_WARNING_BREACH',
            observed_value: c.pulseCount,
            threshold_limit: warningLimit,
            unit: 'pulses',
            engine_number: item.engineNo,
            work_no: item.rawWork,
            investigation_notes: `Consecutive WARNING breaches (${streak.warnPulses.join(', ')}) above warning limit ${warningLimit} (critical: ${criticalLimit}).`
          });

          if (toolEmailEnabled && emailCfg.sendOnWarning !== false) {
            try {
              const mailRes = await dispatchPulseEmailAlert({
                wrenchId: wrench.wrench_id,
                toolName: wrench.tool_name,
                station: wrench.station,
                folder: wrench.folder,
                measuredPulse: c.pulseCount,
                pulseLimit: criticalLimit,
                warningLimit,
                severity: 'WARNING',
                torque: c.torque,
                angle: c.angle,
                engineNumber: item.engineNo,
                timestamp: c.tighteningTime,
                consecutiveBreaches: streak.warnCount,
                recentPulses: [...streak.warnPulses]
              });
              if (mailRes?.status === 'SENT') {
                lastSyncStats.alertsTriggered++;
              }
            } catch (alertErr) {
              console.warn(`[Alert Dispatch Warning]:`, alertErr.message);
            }
          }
          streak.warnCount = 0;
          streak.warnPulses = [];
        } else if (item.isWarningBreach) {
          console.log(
            `⏳ [Consecutive Check] ${wrench.wrench_id}: pulse=${c.pulseCount} > warning ${warningLimit} (warn ${streak.warnCount}/${consecutiveRequired}, crit ${streak.critCount}/${consecutiveRequired}).`
          );
        }

        consecutiveBreachState.set(wrench.wrench_id, streak);
      }
    }
  }

  if (inserted > 0) {
    bumpDataVersion();
  }

  return { inserted, skipped, dbFailed };
}

/**
 * Discovers data subdirectories under base path (e.g. DATA-28mar, YOKOTA, AppData),
 * skipping unrelated Windows OS directories such as Windows, Program Files, Users, etc.
 * Note: On the Yokota PC mount (/mnt/yokota), all tool folders (0038..0257) live under AppData/.
 */
async function discoverRootDirectories(basePath) {
  const roots = [basePath];
  try {
    const entries = await fsp.readdir(basePath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('$')) {
        const lower = entry.name.toLowerCase();
        if (
          lower === 'appdata' ||
          lower.startsWith('data') ||
          lower.includes('yokota') ||
          lower.includes('uryu') ||
          lower === 'log' ||
          lower === 'logs' ||
          lower === 'csv' ||
          lower === 'torque'
        ) {
          roots.push(path.join(basePath, entry.name));
        }
      }
    }
  } catch (err) {}
  return [...new Set(roots)];
}

/**
 * Reads & groups cycles from an active YYYYMMDD folder cleanly across:
 *   1. Yokota daily summary logs (0230_120_0_100_97_YYYYMMDD.csv)
 *   2. URYU / generic summary CSVs (F-Data*.csv)
 *   3. Individual cycle waveform CSVs (..._YYYYMMDD_HHMMSS.csv or YYYYMMDDHHMMSS.csv)
 * Enriches individual cycles with judgement/workNo from Yokota summary logs
 * and deduplicates summary vs waveform rows so each physical bolt equals 1 cycle.
 */
async function readActiveDateDirectoryCycles({
  activeDateDir,
  dateKeys,
  catalogFolder = null,
  ipHint = null,
  preferredBrand = null,
  filterNormFolder = null,
  bypassProcessedCache = false
}) {
  let files = [];
  try {
    files = await fsp.readdir(activeDateDir);
  } catch (readDirErr) {
    return { groupedByWrench: new Map(), filesChecked: 0, totalCsvFiles: 0 };
  }

  const csvFiles = files
    .filter(f => f.toLowerCase().endsWith('.csv'))
    .sort((a, b) => a.localeCompare(b));

  const yokotaSummaryLookup = new Map();
  const pendingYokotaSummaryByWrench = new Map();
  const groupedByWrench = new Map();
  const coveredLookupKeys = new Set();
  const pendingLineTrackers = new Map(); // wrench_id -> Map<filePath, lastLine>
  const pendingProcessedFiles = new Map(); // wrench_id -> Set<fullPath>
  let filesChecked = 0;

  const ensureGroup = (wrench) => {
    if (!groupedByWrench.has(wrench.wrench_id)) {
      groupedByWrench.set(wrench.wrench_id, { wrench, cycles: [] });
      pendingLineTrackers.set(wrench.wrench_id, new Map());
      pendingProcessedFiles.set(wrench.wrench_id, new Set());
    }
    return groupedByWrench.get(wrench.wrench_id);
  };

  // Classify files in this folder
  const classified = [];
  for (const file of csvFiles) {
    const meta = extractFileTelemetryMeta(file, catalogFolder, preferredBrand);
    const effectiveFolder = meta.folderToken || catalogFolder;
    if (filterNormFolder && effectiveFolder) {
      const norm = String(effectiveFolder).replace(/^0+/, '') || '0';
      if (norm !== filterNormFolder) continue;
    }
    classified.push({ file, fullPath: path.join(activeDateDir, file), meta });
  }

  // Pass 1: Read Yokota daily summary logs first to build OK/NG + engine/workNo lookup
  for (const item of classified) {
    if (!item.meta.isYokotaSummary) continue;
    if (item.meta.dateToken && item.meta.dateToken !== dateKeys.compact) continue;

    filesChecked++;
    const { lookupByKey, newRows, lastLine, failed } = await parseYokotaDailyLogSafely(
      item.fullPath,
      item.file,
      dateKeys.iso,
      bypassProcessedCache
    );

    for (const [k, v] of lookupByKey.entries()) {
      yokotaSummaryLookup.set(k, v);
    }

    const wrench = resolveWrench(
      item.meta.folderToken || (newRows[0]?.controllerFolder) || catalogFolder,
      item.meta.ipToken || ipHint,
      item.file,
      preferredBrand || item.meta.brandHint
    );

    if (wrench) {
      ensureGroup(wrench);
      if (!bypassProcessedCache && !failed) {
        pendingLineTrackers.get(wrench.wrench_id).set(item.fullPath, lastLine);
      }
      if (newRows.length > 0) {
        if (!pendingYokotaSummaryByWrench.has(wrench.wrench_id)) {
          pendingYokotaSummaryByWrench.set(wrench.wrench_id, { wrench, rows: [] });
        }
        pendingYokotaSummaryByWrench.get(wrench.wrench_id).rows.push(...newRows);
      }
    }
  }

  // Pass 2: Read URYU/generic summary CSVs & individual waveform CSVs
  for (const item of classified) {
    if (item.meta.isYokotaSummary) continue;

    if (!bypassProcessedCache && item.meta.isIndividual && processedIndividualFiles.has(item.fullPath)) {
      continue;
    }

    const wrench = resolveWrench(
      item.meta.folderToken || catalogFolder,
      item.meta.ipToken || ipHint,
      item.file,
      preferredBrand || item.meta.brandHint
    );
    if (!wrench) continue;

    if (item.meta.isSummaryCsv) {
      filesChecked++;
      const { newRows: summaryRows, lastLine, failed } = await parseSummaryCsvFileSafely(
        item.fullPath,
        dateKeys.iso,
        bypassProcessedCache
      );
      const grp = ensureGroup(wrench);
      if (!bypassProcessedCache && !failed) {
        pendingLineTrackers.get(wrench.wrench_id).set(item.fullPath, lastLine);
      }
      if (summaryRows.length > 0) {
        grp.cycles.push(...summaryRows);
      }
    } else if (item.meta.isIndividual) {
      if (item.meta.dateToken && item.meta.dateToken !== dateKeys.compact) {
        if (!bypassProcessedCache) processedIndividualFiles.add(item.fullPath);
        continue;
      }

      filesChecked++;
      let fileStat = null;
      try {
        fileStat = await fsp.stat(item.fullPath);
      } catch (e) {
        continue; // Transient lock or vanished file; do not mark processed
      }

      const cycle = await parseIndividualCycleFileSafely(
        item.fullPath,
        item.file,
        dateKeys.iso,
        fileStat.mtime
      );
      const grp = ensureGroup(wrench);

      if (cycle) {
        const folderNorm = String(wrench.folder || item.meta.folderToken || '').replace(/^0+/, '') || '0';
        const lookupKey = `${folderNorm}_${cycle.tighteningTime}`;
        const summaryInfo = yokotaSummaryLookup.get(lookupKey);
        if (summaryInfo) {
          cycle.judgement = summaryInfo.judgement;
          cycle.workNo = summaryInfo.workNo;
          if (!cycle.duration && summaryInfo.duration) cycle.duration = summaryInfo.duration;
          coveredLookupKeys.add(lookupKey);
        }
        grp.cycles.push(cycle);
        if (!bypassProcessedCache) {
          pendingProcessedFiles.get(wrench.wrench_id).add(item.fullPath);
        }
      } else if (!bypassProcessedCache) {
        // Only retire unreadable/other-date files if already settled (>10s old and non-empty);
        // fresh/0-byte in-progress controller files remain eligible on the next sync pass.
        const fileAgeMs = Date.now() - fileStat.mtime.getTime();
        if (fileStat.size > 0 && fileAgeMs > 10000) {
          pendingProcessedFiles.get(wrench.wrench_id).add(item.fullPath);
        }
      }

      if (!bypassProcessedCache) await sleep(2);
    }
  }

  // Pass 3: Add Yokota summary rows that did NOT already come from a waveform file
  for (const { wrench, rows } of pendingYokotaSummaryByWrench.values()) {
    const folderNorm = String(wrench.folder || '').replace(/^0+/, '') || '0';
    for (const r of rows) {
      const lookupKey = `${folderNorm}_${r.tighteningTime}`;
      if (!coveredLookupKeys.has(lookupKey)) {
        ensureGroup(wrench).cycles.push(r);
      }
    }
  }

  return {
    groupedByWrench,
    pendingLineTrackers,
    pendingProcessedFiles,
    filesChecked,
    totalCsvFiles: csvFiles.length
  };
}

/**
 * Parses a directory name formatted as YYYYMMDD, DD-MM-YYYY, or YYYY-MM-DD
 * into getSystemDateKeys() format, returning null if not a valid calendar date.
 */
function parseMountDateDirName(dirName) {
  const s = String(dirName || '').trim();
  let yyyy;
  let mm;
  let dd;

  let m = s.match(/^(20\d{2})(\d{2})(\d{2})$/);
  if (m) {
    [, yyyy, mm, dd] = m;
  } else if ((m = s.match(/^(\d{2})-(\d{2})-(20\d{2})$/))) {
    [, dd, mm, yyyy] = m;
  } else if ((m = s.match(/^(20\d{2})-(\d{2})-(\d{2})$/))) {
    [, yyyy, mm, dd] = m;
  } else {
    return null;
  }

  const mo = Number(mm);
  const dy = Number(dd);
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return null;
  return getDateKeys(new Date(Number(yyyy), mo - 1, dy));
}

/**
 * Generates inclusive array of system dateKey objects from startIso to endIso (YYYY-MM-DD).
 */
function buildDateKeysRange(startIso, endIso) {
  const result = [];
  if (!startIso || !endIso || startIso > endIso) return result;
  let cur = startIso;
  let guard = 0;
  while (cur <= endIso && guard < 120) {
    const [y, m, d] = cur.split('-').map(Number);
    result.push(getDateKeys(new Date(y, m - 1, d)));
    cur = addDaysIso(cur, 1);
    guard++;
  }
  return result;
}

/**
 * Discovers distinct date folders present under a mount root within [cutoffIso .. maxIso].
 */
async function discoverMountDateKeys(mountRoot, cutoffIso, maxIso) {
  const dateMap = new Map();
  const collectDateName = (name) => {
    const dk = parseMountDateDirName(name);
    if (dk && dk.iso >= cutoffIso && dk.iso <= maxIso && !dateMap.has(dk.iso)) {
      dateMap.set(dk.iso, dk);
    }
  };

  const searchRoots = await discoverRootDirectories(mountRoot);
  for (const rootDir of searchRoots) {
    let entries = [];
    try {
      entries = await fsp.readdir(rootDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      collectDateName(entry.name);

      if (/^\d{1,5}$/.test(entry.name)) {
        const toolDir = path.join(rootDir, entry.name);
        let subEntries = [];
        try {
          subEntries = await fsp.readdir(toolDir, { withFileTypes: true });
        } catch (e) {
          continue;
        }

        for (const sub of subEntries) {
          if (!sub.isDirectory()) continue;
          collectDateName(sub.name);

          if (
            sub.name.toUpperCase() === 'UEC-4800' ||
            sub.name.toUpperCase() === 'YOKOTA' ||
            /^\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3}$/.test(sub.name)
          ) {
            try {
              const nested = await fsp.readdir(path.join(toolDir, sub.name), { withFileTypes: true });
              for (const nd of nested) {
                if (nd.isDirectory()) collectDateName(nd.name);
              }
            } catch (e) {}
          }
        }
      }
    }
  }

  return Array.from(dateMap.values()).sort((a, b) => b.iso.localeCompare(a.iso));
}

/**
 * Ingests files from a mount directory tree supporting BOTH:
 *   - Date-first root (Yokota): <root>/<YYYYMMDD>/<folder>_<ip>_<YYYYMMDD>_<HHMMSS>.csv
 *   - Tool-first root (URYU / Yokota): <root>/<folder>/[UEC-4800 | 120_*]/<YYYYMMDD>/*.csv
 */
async function scanAndIngestMountRoot(mountRoot, dateKeys, sourceBrand = null, options = {}) {
  const { suppressAlerts = false, retentionCutoffIso = null, bypassProcessedCache = false, fastBackfill = false } = options;
  let rowsAdded = 0;
  let dupsSkipped = 0;
  let filesChecked = 0;
  let toolFoldersFound = 0;
  const visitedDateDirs = new Set();

  const searchRoots = await discoverRootDirectories(mountRoot);

  const processDateDir = async (activeDateDir, catalogFolder = null, ipHint = null) => {
    const resolvedDir = path.resolve(activeDateDir);
    if (visitedDateDirs.has(resolvedDir)) return;

    const dirExists = await fsp.access(resolvedDir).then(() => true).catch(() => false);
    if (!dirExists) return;
    visitedDateDirs.add(resolvedDir);

    try {
      const {
        groupedByWrench,
        pendingLineTrackers,
        pendingProcessedFiles,
        filesChecked: dirFiles
      } = await readActiveDateDirectoryCycles({
        activeDateDir: resolvedDir,
        dateKeys,
        catalogFolder,
        ipHint,
        preferredBrand: sourceBrand,
        bypassProcessedCache
      });

      filesChecked += dirFiles;

      for (const { wrench, cycles } of groupedByWrench.values()) {
        toolFoldersFound++;
        let dbFailed = false;

        if (cycles.length > 0) {
          const res = await insertCyclesToPostgres(wrench, cycles, {
            suppressAlerts,
            retentionCutoffIso
          });
          rowsAdded += res.inserted;
          dupsSkipped += res.skipped;
          dbFailed = Boolean(res.dbFailed);
          if (res.inserted > 0) {
            console.log(`   -> [${wrench.wrench_id}] ${path.basename(resolvedDir)}: +${res.inserted} new cycles saved (${res.skipped} clubbed).`);
          }
        }

        // Only advance line/file trackers once DB insert completed cleanly
        if (!dbFailed && !bypassProcessedCache) {
          const toolLineMap = pendingLineTrackers.get(wrench.wrench_id);
          if (toolLineMap) {
            for (const [fp, lineNo] of toolLineMap.entries()) {
              fileLineTracker.set(fp, lineNo);
            }
          }
          const toolFileSet = pendingProcessedFiles.get(wrench.wrench_id);
          if (toolFileSet) {
            for (const fp of toolFileSet) {
              processedIndividualFiles.add(fp);
            }
          }
        }

        if (!fastBackfill) await sleep(10);
      }
    } catch (dirErr) {
      console.warn(`⚠️ [Folder Pull Isolated Error] ${resolvedDir}: ${dirErr.message}`);
    }
  };

  for (const rootDir of searchRoots) {
    let entries = [];
    try {
      entries = await fsp.readdir(rootDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    // 1. Date-first layout directly under rootDir (YYYYMMDD, DD-MM-YYYY, or YYYY-MM-DD)
    for (const dEntry of entries) {
      if (dEntry.isDirectory() && (dEntry.name === dateKeys.compact || dEntry.name === dateKeys.dashes || dEntry.name === dateKeys.iso)) {
        const dateDir = path.join(rootDir, dEntry.name);
        await processDateDir(dateDir, null, null);
        // Also support date-first -> tool subfolder layout (<root>/<YYYYMMDD>/<folder>/*.csv)
        try {
          const innerEntries = await fsp.readdir(dateDir, { withFileTypes: true });
          for (const inner of innerEntries) {
            if (inner.isDirectory() && (/^\d{1,5}$/.test(inner.name) || /^\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3}$/.test(inner.name))) {
              const innerFolder = /^\d{1,5}$/.test(inner.name) ? inner.name : null;
              const innerIp = /^\d{1,3}_/.test(inner.name) ? inner.name : null;
              await processDateDir(path.join(dateDir, inner.name), innerFolder, innerIp);
            }
          }
        } catch (e) {}
      }
    }

    // 2. Tool-first layout under rootDir (e.g. /mnt/torque_wrench/029/UEC-4800/20261126 or /mnt/yokota/0230/2026-12-29)
    const folderCandidates = entries.filter(e => e.isDirectory() && /^\d{1,5}$/.test(e.name));

    for (const fEntry of folderCandidates) {
      const folderNumber = fEntry.name;
      const toolDir = path.join(rootDir, folderNumber);

      const dateSubfolders = [
        { dir: path.join(toolDir, 'UEC-4800', dateKeys.compact), ipHint: null },
        { dir: path.join(toolDir, 'UEC-4800', dateKeys.dashes), ipHint: null },
        { dir: path.join(toolDir, 'UEC-4800', dateKeys.iso), ipHint: null },
        { dir: path.join(toolDir, dateKeys.compact), ipHint: null },
        { dir: path.join(toolDir, dateKeys.dashes), ipHint: null },
        { dir: path.join(toolDir, dateKeys.iso), ipHint: null }
      ];

      // Check Yokota IP subfolder like 120_0_100_* or YOKOTA
      try {
        const subEntries = await fsp.readdir(toolDir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (sub.isDirectory() && (/^\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3}$/.test(sub.name) || sub.name.toUpperCase() === 'YOKOTA')) {
            const subIp = /^\d{1,3}_/.test(sub.name) ? sub.name : null;
            dateSubfolders.push({ dir: path.join(toolDir, sub.name, dateKeys.compact), ipHint: subIp });
            dateSubfolders.push({ dir: path.join(toolDir, sub.name, dateKeys.dashes), ipHint: subIp });
            dateSubfolders.push({ dir: path.join(toolDir, sub.name, dateKeys.iso), ipHint: subIp });
          }
        }
      } catch (subErr) {}

      for (const candidate of dateSubfolders) {
        await processDateDir(candidate.dir, folderNumber, candidate.ipHint);
      }
    }
  }

  return { rowsAdded, dupsSkipped, filesChecked, toolFoldersFound };
}

/**
 * Main Pull Routine:
 * - Enforces 3-month rolling DB retention (deletes records older than 3 months).
 * - Syncs today's telemetry incrementally (with consecutive-breach alert checks).
 * - Backfills un-synced historical date folders from the last 3 months cleanly without false alerts.
 */
async function runCsvPullJob(options = {}) {
  const { todayOnly = false } = options;
  const startTime = new Date();
  const dateKeys = getDateKeys(startTime);
  const cutoffIso = getRetentionCutoffKeys(undefined, startTime).iso;

  // Enforce 3-month database retention policy on every sync run
  await pruneExpiredTelemetry(undefined, startTime);

  // Reset per-day file and streak caches whenever the system calendar date rolls over
  if (lastSyncedDateCompact && lastSyncedDateCompact !== dateKeys.compact) {
    processedIndividualFiles.clear();
    fileLineTracker.clear();
    consecutiveBreachState.clear();
  }
  lastSyncedDateCompact = dateKeys.compact;

  console.log(`\n================================================================`);
  console.log(`🛡️  [Stealth CSV Ingestion] Pulling shop-floor telemetry for TODAY: ${dateKeys.compact} (${dateKeys.iso})`);
  console.log(`    Retention Window: >= ${cutoffIso} (Last 3 Months)`);
  console.log(`    Data Source: Mount Points ${URYU_MOUNT_PATH} & ${YOKOTA_MOUNT_PATH}`);
  console.log(`    Target Server: PostgreSQL on ${process.env.POSTGRES_HOST || '10.82.126.44'} (DB: ${process.env.POSTGRES_DB || 'tnga_wrench_db'})`);
  console.log(`================================================================`);

  lastSyncStats.status = 'RUNNING';
  lastSyncStats.lastRunTimestamp = startTime.toISOString();
  lastSyncStats.alertsTriggered = 0;
  lastSyncStats.error = null;

  // 1. Resolve active URYU mount path
  const activeUryu = await resolveAccessiblePath([URYU_MOUNT_PATH, URYU_UNC_SHARE, FALLBACK_MOUNT]);
  // 2. Resolve active YOKOTA mount path
  const activeYokota = await resolveAccessiblePath([YOKOTA_MOUNT_PATH, YOKOTA_UNC_SHARE, YOKOTA_LOCAL_PATH]);

  lastSyncStats.activeUryuSource = activeUryu;
  lastSyncStats.activeYokotaSource = activeYokota;

  let totalRowsAdded = 0;
  let totalDuplicatesSkipped = 0;
  let totalFilesChecked = 0;
  let totalToolFolders = 0;

  if (activeUryu || activeYokota) {
    const yesterdayIso = addDaysIso(dateKeys.iso, -1);

    // Check the latest date already stored in PostgreSQL BEFORE Pass A inserts today's rows.
    // Rule: if DB latest stored date is e.g. 2026-12-17, skip <= 2026-12-17 and start pulling from 2026-12-18.
    let latestStoredIso = null;
    const pgStatus = getPostgresStatus();
    if (pgStatus.connected && pgStatus.tablesReady) {
      try {
        const t = getSqlTimeHelpers();
        const latestRes = await query(
          `SELECT ${t.maxTsExpr} AS latest_ts FROM wrench_tightening_cycles;`
        );
        if (latestRes && !latestRes._fromFallback && latestRes.rows?.[0]?.latest_ts) {
          latestStoredIso = extractDateIso(latestRes.rows[0].latest_ts);
        }
      } catch (e) {}
    }

    if (!latestStoredIso && localFallbackCycles.length > 0) {
      for (const row of localFallbackCycles) {
        const d = extractDateIso(row.tightening_time);
        if (d && (!latestStoredIso || d > latestStoredIso)) {
          latestStoredIso = d;
        }
      }
    }

    const syncDateOnMounts = async (dk, isHistorical = false) => {
      const scanOpts = {
        suppressAlerts: isHistorical,
        retentionCutoffIso: cutoffIso,
        bypassProcessedCache: isHistorical,
        fastBackfill: isHistorical
      };
      if (activeUryu) {
        try {
          if (!isHistorical) console.log(`📂 [URYU Source Active]: ${activeUryu}`);
          const resU = await scanAndIngestMountRoot(activeUryu, dk, 'URYU', scanOpts);
          totalRowsAdded += resU.rowsAdded;
          totalDuplicatesSkipped += resU.dupsSkipped;
          totalFilesChecked += resU.filesChecked;
          totalToolFolders += resU.toolFoldersFound;
        } catch (errU) {
          console.warn(`⚠️ [URYU Pull Isolated Error] ${dk.iso}: ${errU.message}`);
        }
      }
      if (activeYokota) {
        try {
          if (!isHistorical) console.log(`📂 [YOKOTA Source Active]: ${activeYokota}`);
          const resY = await scanAndIngestMountRoot(activeYokota, dk, 'YOKOTA', scanOpts);
          totalRowsAdded += resY.rowsAdded;
          totalDuplicatesSkipped += resY.dupsSkipped;
          totalFilesChecked += resY.filesChecked;
          totalToolFolders += resY.toolFoldersFound;
          if (!isHistorical) {
            console.log(`   [YOKOTA ${dk.compact}] Files checked: ${resY.filesChecked} | New rows: ${resY.rowsAdded} | Tools matched: ${resY.toolFoldersFound}`);
            if (resY.filesChecked === 0) {
              const entries = await fsp.readdir(activeYokota).catch(() => []);
              console.warn(`   ⚠️ [YOKOTA Hint] 0 files matched for ${dk.compact}. Top-level entries in ${activeYokota}: ${entries.slice(0, 15).join(', ') || '(empty)'}`);
            }
          }
        } catch (errY) {
          console.warn(`⚠️ [YOKOTA Pull Isolated Error] ${dk.iso}: ${errY.message}`);
        }
      }
    };

    // Pass A: Live today's sync
    await syncDateOnMounts(dateKeys, false);

    // Pass B: Incremental catch-up strictly AFTER the latest date already stored in DB
    // (e.g., if DB latest is 17th and today is 21st -> skip <= 17th, pull 18th, 19th, 20th only).
    // Skipped on manual "Trigger Sync Now" (`todayOnly: true`) so live sync returns quickly.
    if (!todayOnly) {
      let pendingHistoricalDates = [];

      if (latestStoredIso) {
        const nextDayIso = addDaysIso(latestStoredIso, 1);
        const resumeStartIso = nextDayIso > cutoffIso ? nextDayIso : cutoffIso;
        if (resumeStartIso <= yesterdayIso) {
          pendingHistoricalDates = buildDateKeysRange(resumeStartIso, yesterdayIso)
            .filter(dk => !syncedHistoricalDates.has(dk.iso));
          console.log(`📌 [Incremental Resume] DB latest date: ${latestStoredIso} — skipping <= ${latestStoredIso}, checking ${resumeStartIso}..${yesterdayIso} (+ today ${dateKeys.iso}).`);
        } else {
          console.log(`📌 [Incremental Resume] DB latest date: ${latestStoredIso} — up to date (today ${dateKeys.iso} only).`);
        }
      } else {
        // Brand-new empty DB only: discover available date folders in the 3-month window
        const historicalMap = new Map();
        if (activeUryu) {
          for (const dk of await discoverMountDateKeys(activeUryu, cutoffIso, yesterdayIso)) {
            if (!syncedHistoricalDates.has(dk.iso)) historicalMap.set(dk.iso, dk);
          }
        }
        if (activeYokota) {
          for (const dk of await discoverMountDateKeys(activeYokota, cutoffIso, yesterdayIso)) {
            if (!syncedHistoricalDates.has(dk.iso)) historicalMap.set(dk.iso, dk);
          }
        }
        pendingHistoricalDates = Array.from(historicalMap.values()).sort((a, b) => a.iso.localeCompare(b.iso));
        if (pendingHistoricalDates.length > 0) {
          console.log(`📚 [Initial Backfill] Empty DB — syncing ${pendingHistoricalDates.length} date folder(s) within 3-month window (${cutoffIso}..${yesterdayIso}).`);
        }
      }

      if (pendingHistoricalDates.length > 0) {
        console.log(`📚 [Catch-Up Sync] Pulling ${pendingHistoricalDates.length} date(s): ${pendingHistoricalDates.map(d => d.iso).join(', ')}`);
        for (const histDk of pendingHistoricalDates) {
          await syncDateOnMounts(histDk, true);
          syncedHistoricalDates.add(histDk.iso);
        }
      }
    }
  } else {
    lastSyncStats.error = `Mounts inaccessible: ${URYU_MOUNT_PATH} and ${YOKOTA_MOUNT_PATH} not found`;
    console.warn(`⚠️ [Mounts Inaccessible]: Neither ${URYU_MOUNT_PATH} nor ${YOKOTA_MOUNT_PATH} found.`);
    console.warn(`   Verify mount status using: ls -la /mnt/torque_wrench /mnt/yokota`);
  }

  const durationMs = Date.now() - startTime.getTime();
  lastSyncStats.toolFoldersFound = totalToolFolders;
  lastSyncStats.filesProcessed = totalFilesChecked;
  lastSyncStats.rowsIngested = totalRowsAdded;
  lastSyncStats.duplicatesSkipped = totalDuplicatesSkipped;
  lastSyncStats.status = 'COMPLETED';

  console.log(`✅ [Stealth CSV Ingestion Completed in ${durationMs}ms]`);
  console.log(`   Files Checked: ${totalFilesChecked} | New Saved to PostgreSQL: ${totalRowsAdded} | Clubbed: ${totalDuplicatesSkipped}`);
  console.log(`================================================================\n`);

  return {
    success: true,
    date: dateKeys.compact,
    uryuSource: activeUryu || 'NOT_MOUNTED',
    yokotaSource: activeYokota || 'NOT_MOUNTED',
    filesProcessed: totalFilesChecked,
    rowsIngested: totalRowsAdded,
    duplicatesSkipped: totalDuplicatesSkipped,
    alertsTriggered: lastSyncStats.alertsTriggered,
    durationMs
  };
}

function getCsvIngestionStatus() {
  const pg = getPostgresStatus();
  return {
    ...lastSyncStats,
    uryuPath: URYU_MOUNT_PATH,
    yokotaPath: YOKOTA_MOUNT_PATH,
    uryuUnc: URYU_UNC_SHARE,
    yokotaUnc: YOKOTA_UNC_SHARE,
    yokotaLocalPath: YOKOTA_LOCAL_PATH || null,
    postgresServer: `${pg.host}:${pg.port}`,
    postgresConnected: pg.connected,
    postgresTableReady: pg.tablesReady,
    localCacheCyclesCount: localFallbackCycles.length
  };
}

// In-memory cache for fast API reads without repeating SMB disk reads
const folderApiCache = new Map();

function parseTargetDateInput(targetDateInput) {
  if (!targetDateInput) return new Date();
  if (targetDateInput instanceof Date) return targetDateInput;
  const raw = String(targetDateInput).trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  const compactMatch = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactMatch) return new Date(Number(compactMatch[1]), Number(compactMatch[2]) - 1, Number(compactMatch[3]));
  return new Date(raw);
}

/**
 * Directly resolves a folder path (Tool-first OR Date-first Yokota layout)
 */
async function findDirectFolderDirectory(mountRoots, folderNumber, dateKeys) {
  const norm = String(folderNumber || '').replace(/^0+/, '') || '0';
  const variations = [...new Set([
    String(folderNumber),
    norm.padStart(3, '0'),
    norm.padStart(4, '0'),
    norm
  ])];

  for (const entry of mountRoots) {
    const root = typeof entry === 'string' ? entry : entry?.root;
    const brand = typeof entry === 'string' ? null : entry?.brand;
    if (!root) continue;

    const subRoots = await discoverRootDirectories(root);

    for (const subRoot of subRoots) {
      // 1. Tool-first paths
      for (const f of variations) {
        const toolDir = path.join(subRoot, f);
        const candidatePaths = [
          path.join(toolDir, 'UEC-4800', dateKeys.compact),
          path.join(toolDir, dateKeys.compact),
          path.join(toolDir, 'UEC-4800', dateKeys.dashes)
        ];

        for (const cPath of candidatePaths) {
          try {
            await fsp.access(cPath, fs.constants.R_OK);
            return { foundPath: cPath, folderNumber: f, rootDir: subRoot, brand, isDateFirst: false };
          } catch (e) {}
        }

        try {
          const subEntries = await fsp.readdir(toolDir, { withFileTypes: true });
          for (const sub of subEntries) {
            if (sub.isDirectory() && (/^\d{1,3}_\d{1,3}_\d{1,3}_\d{1,3}$/.test(sub.name) || sub.name.toUpperCase() === 'YOKOTA')) {
              const yPath = path.join(toolDir, sub.name, dateKeys.compact);
              try {
                await fsp.access(yPath, fs.constants.R_OK);
                return { foundPath: yPath, folderNumber: f, rootDir: subRoot, brand: brand || 'YOKOTA', isDateFirst: false };
              } catch (e) {}
            }
          }
        } catch (e) {}
      }

      // 2. Date-first layout (<subRoot>/<YYYYMMDD>/<folder>_...)
      for (const dName of [dateKeys.compact, dateKeys.dashes]) {
        const datePath = path.join(subRoot, dName);
        try {
          const files = await fsp.readdir(datePath);
          const hasMatchingFile = files.some(f => {
            if (!f.toLowerCase().endsWith('.csv')) return false;
            const meta = extractFileTelemetryMeta(f, null, brand);
            const fNorm = String(meta.folderToken || '').replace(/^0+/, '') || '0';
            return fNorm === norm;
          });
          if (hasMatchingFile) {
            return { foundPath: datePath, folderNumber: norm.padStart(4, '0'), rootDir: subRoot, brand, isDateFirst: true };
          }
        } catch (e) {}
      }
    }
  }

  return null;
}

/**
 * API function: Reads and returns JSON telemetry for a single folder directly from the mount point.
 * Ultra-fast direct jump with in-memory caching.
 */
async function getFolderTelemetryDirect(folderNumber, targetDateInput = null, bypassCache = false) {
  const targetDate = parseTargetDateInput(targetDateInput);
  const dateKeys = getDateKeys(targetDate);
  const cacheKey = `${folderNumber}_${dateKeys.compact}`;
  const todayIso = getDateKeys().iso;

  if (!bypassCache && folderApiCache.has(cacheKey)) {
    return {
      cached: true,
      folder: folderNumber,
      date: dateKeys.compact,
      ...folderApiCache.get(cacheKey)
    };
  }

  // Skip repeat SMB directory walks on known empty/holiday past dates for 5 minutes
  const emptyExpiry = emptyDirectFolderCache.get(cacheKey);
  if (dateKeys.iso < todayIso && emptyExpiry && Date.now() < emptyExpiry) {
    return {
      success: false,
      cachedEmpty: true,
      message: `No data folder '${folderNumber}' for ${dateKeys.compact}.`,
      records: []
    };
  }

  const activeUryu = await resolveAccessiblePath([URYU_MOUNT_PATH, URYU_UNC_SHARE, FALLBACK_MOUNT]);
  const activeYokota = await resolveAccessiblePath([YOKOTA_MOUNT_PATH, YOKOTA_UNC_SHARE, YOKOTA_LOCAL_PATH]);
  const mountRoots = [
    activeUryu ? { root: activeUryu, brand: 'URYU' } : null,
    activeYokota ? { root: activeYokota, brand: 'YOKOTA' } : null
  ].filter(Boolean);

  if (mountRoots.length === 0) {
    return {
      success: false,
      error: `No active mount points found. Check ${URYU_MOUNT_PATH} and ${YOKOTA_MOUNT_PATH}.`,
      records: []
    };
  }

  const directMatch = await findDirectFolderDirectory(mountRoots, folderNumber, dateKeys);
  if (!directMatch) {
    if (dateKeys.iso < todayIso) {
      emptyDirectFolderCache.set(cacheKey, Date.now() + 5 * 60 * 1000);
    }
    return {
      success: false,
      message: `Folder '${folderNumber}' not found for date ${dateKeys.compact} in mount points.`,
      records: []
    };
  }

  const filterNormFolder = directMatch.isDateFirst
    ? (String(folderNumber || '').replace(/^0+/, '') || '0')
    : null;

  const { groupedByWrench, filesChecked } = await readActiveDateDirectoryCycles({
    activeDateDir: directMatch.foundPath,
    dateKeys,
    catalogFolder: directMatch.folderNumber,
    preferredBrand: directMatch.brand,
    filterNormFolder,
    bypassProcessedCache: true
  });

  const firstGroup = Array.from(groupedByWrench.values())[0];
  const wrench = firstGroup?.wrench || resolveWrench(directMatch.folderNumber, null, '', directMatch.brand);
  const records = firstGroup?.cycles || [];

  if (records.length === 0 && dateKeys.iso < todayIso) {
    emptyDirectFolderCache.set(cacheKey, Date.now() + 5 * 60 * 1000);
  }

  const result = {
    success: true,
    folder: folderNumber,
    wrench_id: wrench?.wrench_id || null,
    toolName: wrench?.tool_name || 'Unknown Tool',
    station: wrench?.station || 'N/A',
    date: dateKeys.compact,
    path: directMatch.foundPath,
    totalFiles: filesChecked,
    recordCount: records.length,
    records
  };

  folderApiCache.set(cacheKey, {
    wrench_id: result.wrench_id,
    toolName: result.toolName,
    station: result.station,
    path: result.path,
    totalFiles: result.totalFiles,
    recordCount: result.recordCount,
    records: result.records
  });

  return result;
}

/**
 * API function: Fast targeted single-folder sync directly into PostgreSQL.
 */
async function syncSingleFolder(folderNumber, targetDateInput = null) {
  const startTime = Date.now();
  const directData = await getFolderTelemetryDirect(folderNumber, targetDateInput, true);

  if (!directData.success || directData.records.length === 0) {
    return {
      success: false,
      message: directData.message || directData.error || 'No records found to sync',
      rowsAdded: 0,
      dupsSkipped: 0
    };
  }

  const wrench = directData.wrench_id
    ? ALL_WRENCH_ASSETS.find(w => w.wrench_id === directData.wrench_id) || resolveWrench(folderNumber)
    : resolveWrench(folderNumber);

  if (!wrench) {
    return {
      success: false,
      message: `Tool mapping not found in catalog for folder '${folderNumber}'`,
      rowsAdded: 0
    };
  }

  const todayIso = getDateKeys().iso;
  const targetIso = extractDateIso(`${directData.date.slice(0, 4)}-${directData.date.slice(4, 6)}-${directData.date.slice(6, 8)}`);
  const isHistorical = Boolean(targetIso && targetIso < todayIso);
  const { inserted, skipped } = await insertCyclesToPostgres(wrench, directData.records, {
    suppressAlerts: isHistorical
  });
  const durationMs = Date.now() - startTime;

  return {
    success: true,
    wrench_id: wrench.wrench_id,
    tool_name: wrench.tool_name,
    station: wrench.station,
    folder: folderNumber,
    recordsChecked: directData.records.length,
    rowsAdded: inserted,
    dupsSkipped: skipped,
    durationMs
  };
}

module.exports = {
  runCsvPullJob,
  resolveWrench,
  extractFileTelemetryMeta,
  getCsvIngestionStatus,
  getFolderTelemetryDirect,
  syncSingleFolder,
  findDirectFolderDirectory,
  scanAndIngestMountRoot,
  discoverMountDateKeys,
  parseMountDateDirName,
  URYU_MOUNT_PATH,
  YOKOTA_MOUNT_PATH
};
