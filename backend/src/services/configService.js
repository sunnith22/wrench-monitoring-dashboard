const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const { getSystemDateKeys, extractDateIso } = require('../utils/dateUtils');

const CONFIG_FILE_PATH = path.join(__dirname, '../data/runtimeConfig.json');
const DEFAULT_WARNING_OFFSET = 3;
const DEFAULT_CONSECUTIVE_LIMIT = Math.max(1, parseInt(process.env.ALERT_CONSECUTIVE_CYCLES || '5', 10) || 5);

function computeDefaultWarningLimit(criticalLimit) {
  return Math.max(1, Number(criticalLimit || 25) - DEFAULT_WARNING_OFFSET);
}

function normalizeToolThresholds(entry, fallbackCritical = 25, fallbackConsecutive = DEFAULT_CONSECUTIVE_LIMIT) {
  const critical = Math.max(2, parseInt(entry?.pulse_limit ?? entry?.critical_limit ?? fallbackCritical, 10) || fallbackCritical);
  let warning = parseInt(entry?.warning_limit ?? computeDefaultWarningLimit(critical), 10);
  if (isNaN(warning) || warning < 1) warning = computeDefaultWarningLimit(critical);
  if (warning >= critical) warning = Math.max(1, critical - 1);
  let consecutive = parseInt(entry?.consecutive_limit ?? fallbackConsecutive, 10);
  if (isNaN(consecutive) || consecutive < 1) consecutive = fallbackConsecutive;
  if (consecutive > 100) consecutive = 100;
  return { warning, critical, consecutive };
}

// Default initial schedule based on TNGA production line breaks
const DEFAULT_SCHEDULE = [
  { id: 'win_1', name: 'Morning Tea Break', startTime: '10:00', endTime: '10:10', enabled: true, description: 'Line paused for morning tea break. Covers 07:45 - 10:00 production block.' },
  { id: 'win_2', name: 'Lunch Break', startTime: '13:00', endTime: '13:30', enabled: true, description: 'Line stopped for lunch break. Covers 10:00 - 13:00 production block.' },
  { id: 'win_3', name: 'Afternoon Tea Break', startTime: '15:00', endTime: '15:10', enabled: true, description: 'Line paused for afternoon tea break. Covers 13:30 - 15:00 production block.' },
  { id: 'win_4', name: 'Shift End Wrap-up', startTime: '16:40', endTime: '16:45', enabled: true, description: 'Shift 1 wrap-up before handover. Covers 15:10 - 16:40 production block.' }
];

// Default initial email alert configuration
const DEFAULT_EMAIL_CONFIG = {
  enabled: true,
  recipients: (process.env.DEFAULT_ALERT_EMAILS || 'quality.lead@plant.toyota.com,maintenance.shift1@plant.toyota.com')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean),
  cooldownMinutes: parseInt(process.env.ALERT_COOLDOWN_MINUTES || '10', 10),
  consecutiveBreachCount: Math.max(1, parseInt(process.env.ALERT_CONSECUTIVE_CYCLES || '5', 10)),
  sendOnWarning: true,
  sendOnCritical: true
};

let inMemoryConfig = null;


function loadConfig() {
  if (inMemoryConfig) return inMemoryConfig;

  try {
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      const raw = fs.readFileSync(CONFIG_FILE_PATH, 'utf8');
      inMemoryConfig = JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[ConfigService] Could not parse runtimeConfig.json, initializing defaults:', err.message);
  }

  if (!inMemoryConfig) {
    inMemoryConfig = {
      schedule: DEFAULT_SCHEDULE,
      thresholds: {},
      emailConfig: { ...DEFAULT_EMAIL_CONFIG },
      toolChanges: [],
      adminUsers: [],
      auditLogs: []
    };

    // Populate default thresholds for mapped tools from catalog
    for (const tool of ALL_WRENCH_ASSETS) {
      const defCritical = Math.max(2, tool.default_pulse_threshold || 25);
      const defWarning = computeDefaultWarningLimit(defCritical);
      inMemoryConfig.thresholds[tool.wrench_id] = {
        wrench_id: tool.wrench_id,
        tool_name: tool.tool_name,
        station: tool.station,
        folder: tool.folder,
        brand: tool.brand,
        line_code: tool.line_code,
        assembly_name: tool.assembly_name,
        pulse_limit: defCritical,
        critical_limit: defCritical,
        warning_limit: defWarning,
        consecutive_limit: DEFAULT_CONSECUTIVE_LIMIT,
        target_torque: tool.approved_torque_target || 22.0,
        email_trigger_enabled: true,
        updated_at: new Date().toISOString(),
        updated_by: 'System Initializer'
      };
    }

    saveConfigToDisk();
  } else {
    // Sync thresholds strictly with active mapped tools while preserving custom pulse/email settings
    let updated = false;
    if (!inMemoryConfig.thresholds) {
      inMemoryConfig.thresholds = {};
      updated = true;
    }
    if (!inMemoryConfig.emailConfig) {
      inMemoryConfig.emailConfig = { ...DEFAULT_EMAIL_CONFIG };
      updated = true;
    }
    if (inMemoryConfig.emailConfig.consecutiveBreachCount === undefined) {
      inMemoryConfig.emailConfig.consecutiveBreachCount = DEFAULT_EMAIL_CONFIG.consecutiveBreachCount;
      updated = true;
    }
    if (!Array.isArray(inMemoryConfig.toolChanges)) {
      inMemoryConfig.toolChanges = [];
      updated = true;
    }
    if (!Array.isArray(inMemoryConfig.adminUsers)) {
      inMemoryConfig.adminUsers = [];
      updated = true;
    }

    const activeIds = new Set(ALL_WRENCH_ASSETS.map(t => t.wrench_id));

    for (const key of Object.keys(inMemoryConfig.thresholds)) {
      if (!activeIds.has(key)) {
        delete inMemoryConfig.thresholds[key];
        updated = true;
      }
    }

    const globalDefaultConsecutive = Math.max(
      1,
      parseInt(inMemoryConfig?.emailConfig?.consecutiveBreachCount ?? DEFAULT_CONSECUTIVE_LIMIT, 10) || DEFAULT_CONSECUTIVE_LIMIT
    );

    for (const tool of ALL_WRENCH_ASSETS) {
      const existing = inMemoryConfig.thresholds[tool.wrench_id];
      const defCritical = Math.max(2, tool.default_pulse_threshold || 25);
      const defWarning = computeDefaultWarningLimit(defCritical);
      if (!existing) {
        inMemoryConfig.thresholds[tool.wrench_id] = {
          wrench_id: tool.wrench_id,
          tool_name: tool.tool_name,
          station: tool.station,
          folder: tool.folder,
          brand: tool.brand,
          line_code: tool.line_code,
          assembly_name: tool.assembly_name,
          pulse_limit: defCritical,
          critical_limit: defCritical,
          warning_limit: defWarning,
          consecutive_limit: globalDefaultConsecutive,
          target_torque: tool.approved_torque_target || 22.0,
          email_trigger_enabled: true,
          updated_at: new Date().toISOString(),
          updated_by: 'System Initializer'
        };
        updated = true;
      } else {
        if (existing.pulse_lower_limit !== undefined) {
          delete existing.pulse_lower_limit;
          updated = true;
        }
        const { warning, critical, consecutive } = normalizeToolThresholds(existing, defCritical, globalDefaultConsecutive);
        if (
          existing.pulse_limit !== critical ||
          existing.critical_limit !== critical ||
          existing.warning_limit !== warning ||
          existing.consecutive_limit !== consecutive
        ) {
          existing.pulse_limit = critical;
          existing.critical_limit = critical;
          existing.warning_limit = warning;
          existing.consecutive_limit = consecutive;
          updated = true;
        }
        // Keep metadata synced if catalog tool names/folders/stations updated
        if (
          existing.tool_name !== tool.tool_name ||
          existing.station !== tool.station ||
          existing.folder !== tool.folder ||
          existing.brand !== tool.brand ||
          existing.line_code !== tool.line_code ||
          existing.assembly_name !== tool.assembly_name
        ) {
          existing.tool_name = tool.tool_name;
          existing.station = tool.station;
          existing.folder = tool.folder;
          existing.brand = tool.brand;
          existing.line_code = tool.line_code;
          existing.assembly_name = tool.assembly_name;
          updated = true;
        }
      }
    }
    if (updated) saveConfigToDisk();
  }

  return inMemoryConfig;
}

function saveConfigToDisk() {
  try {
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(inMemoryConfig, null, 2), 'utf8');
  } catch (err) {
    console.error('[ConfigService] Failed to write runtimeConfig.json:', err.message);
  }
}

function recordAudit(action, details, user = 'Admin') {
  const config = loadConfig();
  if (!config.auditLogs) config.auditLogs = [];
  config.auditLogs.unshift({
    id: `aud_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    action,
    details,
    user,
    timestamp: new Date().toISOString()
  });

  // Keep last 100 audit entries
  if (config.auditLogs.length > 100) {
    config.auditLogs = config.auditLogs.slice(0, 100);
  }
  saveConfigToDisk();
}

// ---------------- SCHEDULE MANAGEMENT ----------------
function getSchedule() {
  const config = loadConfig();
  return config.schedule || DEFAULT_SCHEDULE;
}

function setSchedule(newSchedule, user = 'Admin') {
  const config = loadConfig();
  config.schedule = newSchedule;
  recordAudit('UPDATE_SCHEDULE', `Updated sync schedule (${newSchedule.length} windows defined)`, user);
  saveConfigToDisk();
  return config.schedule;
}

function addScheduleWindow(windowData, user = 'Admin') {
  const config = loadConfig();
  const id = `win_${Date.now()}`;
  const newWin = {
    id,
    name: windowData.name || 'Custom Break Window',
    startTime: windowData.startTime || '10:00',
    endTime: windowData.endTime || '10:10',
    enabled: windowData.enabled !== undefined ? windowData.enabled : true,
    description: windowData.description || 'Custom line availability extraction window'
  };
  config.schedule.push(newWin);
  recordAudit('ADD_WINDOW', `Added pulling window "${newWin.name}" (${newWin.startTime} - ${newWin.endTime})`, user);
  saveConfigToDisk();
  return newWin;
}

function updateScheduleWindow(id, updateData, user = 'Admin') {
  const config = loadConfig();
  const win = config.schedule.find(w => w.id === id);
  if (!win) return null;

  if (updateData.name !== undefined) win.name = updateData.name;
  if (updateData.startTime !== undefined) win.startTime = updateData.startTime;
  if (updateData.endTime !== undefined) win.endTime = updateData.endTime;
  if (updateData.enabled !== undefined) win.enabled = updateData.enabled;
  if (updateData.description !== undefined) win.description = updateData.description;

  recordAudit('UPDATE_WINDOW', `Updated window "${win.name}" (${win.startTime} - ${win.endTime})`, user);
  saveConfigToDisk();
  return win;
}

function deleteScheduleWindow(id, user = 'Admin') {
  const config = loadConfig();
  const idx = config.schedule.findIndex(w => w.id === id);
  if (idx === -1) return false;
  const removed = config.schedule.splice(idx, 1)[0];
  recordAudit('DELETE_WINDOW', `Deleted pulling window "${removed.name}"`, user);
  saveConfigToDisk();
  return true;
}

// ---------------- THRESHOLD MANAGEMENT ----------------
function getToolThreshold(wrenchId) {
  const config = loadConfig();
  if (config.thresholds && config.thresholds[wrenchId]) {
    return normalizeToolThresholds(config.thresholds[wrenchId]).critical;
  }
  const tool = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrenchId);
  return tool ? Math.max(2, tool.default_pulse_threshold || 25) : 25;
}

function getToolWarningThreshold(wrenchId) {
  const config = loadConfig();
  const entry = config.thresholds?.[wrenchId];
  const tool = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrenchId);
  const defCritical = tool ? Math.max(2, tool.default_pulse_threshold || 25) : 25;
  return normalizeToolThresholds(entry, defCritical, getConsecutiveBreachCount()).warning;
}

function getToolConsecutiveLimit(wrenchId) {
  const config = loadConfig();
  const entry = config.thresholds?.[wrenchId];
  const tool = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrenchId);
  const defCritical = tool ? Math.max(2, tool.default_pulse_threshold || 25) : 25;
  return normalizeToolThresholds(entry, defCritical, getConsecutiveBreachCount()).consecutive;
}

function getToolThresholdDetails(wrenchId) {
  const config = loadConfig();
  const tool = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrenchId);
  const defCritical = tool ? Math.max(2, tool.default_pulse_threshold || 25) : 25;
  const fallbackConsecutive = getConsecutiveBreachCount();
  if (config.thresholds && config.thresholds[wrenchId]) {
    const entry = config.thresholds[wrenchId];
    const { warning, critical, consecutive } = normalizeToolThresholds(entry, defCritical, fallbackConsecutive);
    const { pulse_lower_limit: _ignored, ...rest } = entry;
    return {
      ...rest,
      pulse_limit: critical,
      critical_limit: critical,
      warning_limit: warning,
      consecutive_limit: consecutive
    };
  }
  return {
    wrench_id: wrenchId,
    tool_name: tool ? tool.tool_name : 'Unknown Tool',
    station: tool ? tool.station : '',
    folder: tool ? tool.folder : '',
    brand: tool ? tool.brand : 'URYU',
    pulse_limit: defCritical,
    critical_limit: defCritical,
    warning_limit: computeDefaultWarningLimit(defCritical),
    consecutive_limit: fallbackConsecutive,
    email_trigger_enabled: true
  };
}

function getAllThresholds() {
  return ALL_WRENCH_ASSETS.map(tool => getToolThresholdDetails(tool.wrench_id));
}

function updateToolThreshold(
  wrenchId,
  { pulse_limit, critical_limit, warning_limit, consecutive_limit, email_trigger_enabled, target_torque, torque_min, torque_max },
  user = 'Admin'
) {
  const config = loadConfig();
  if (!config.thresholds[wrenchId]) {
    config.thresholds[wrenchId] = getToolThresholdDetails(wrenchId);
  }

  const entry = config.thresholds[wrenchId];
  const { warning: oldWarning, critical: oldCritical, consecutive: oldConsecutive } = normalizeToolThresholds(
    entry,
    25,
    getConsecutiveBreachCount()
  );

  const rawCritical = critical_limit !== undefined && critical_limit !== null && critical_limit !== ''
    ? critical_limit
    : pulse_limit;
  const newCritical = rawCritical !== undefined && rawCritical !== null && rawCritical !== ''
    ? parseInt(rawCritical, 10)
    : oldCritical;

  if (isNaN(newCritical) || newCritical < 2) {
    throw new Error('Critical pulse limit must be an integer greater than or equal to 2');
  }

  let newWarning = oldWarning;
  if (warning_limit !== undefined && warning_limit !== null && warning_limit !== '') {
    newWarning = parseInt(warning_limit, 10);
    if (isNaN(newWarning) || newWarning < 1) {
      throw new Error('Warning pulse limit must be at least 1');
    }
    if (newWarning >= newCritical) {
      throw new Error('Warning pulse limit must be less than Critical pulse limit');
    }
  } else if (newWarning >= newCritical) {
    newWarning = Math.max(1, newCritical - 1);
  }

  let newConsecutive = oldConsecutive;
  if (consecutive_limit !== undefined && consecutive_limit !== null && consecutive_limit !== '') {
    newConsecutive = parseInt(consecutive_limit, 10);
    if (isNaN(newConsecutive) || newConsecutive < 1 || newConsecutive > 100) {
      throw new Error('Consecutive limit (N) must be an integer between 1 and 100');
    }
  }

  delete entry.pulse_lower_limit;
  entry.pulse_limit = newCritical;
  entry.critical_limit = newCritical;
  entry.warning_limit = newWarning;
  entry.consecutive_limit = newConsecutive;

  if (email_trigger_enabled !== undefined) {
    entry.email_trigger_enabled = Boolean(email_trigger_enabled);
  }

  if (target_torque !== undefined && !isNaN(parseFloat(target_torque))) {
    entry.target_torque = parseFloat(target_torque);
  }
  if (torque_min !== undefined && !isNaN(parseFloat(torque_min))) {
    entry.torque_min = parseFloat(torque_min);
  }
  if (torque_max !== undefined && !isNaN(parseFloat(torque_max))) {
    entry.torque_max = parseFloat(torque_max);
  }

  entry.updated_at = new Date().toISOString();
  entry.updated_by = user;

  const toolName = entry.tool_name || wrenchId;
  recordAudit(
    'UPDATE_THRESHOLD',
    `Changed limits for ${toolName} (${wrenchId}): warning ${oldWarning} -> ${newWarning}, critical ${oldCritical} -> ${newCritical}, N ${oldConsecutive} -> ${newConsecutive}${target_torque ? `, target torque -> ${target_torque} N·m` : ''}`,
    user
  );
  saveConfigToDisk();

  return entry;
}

function bulkUpdateThresholds(
  wrenchIds,
  { delta, warning_delta, critical_delta, consecutive_delta, pulse_limit, critical_limit, warning_limit, consecutive_limit, email_trigger_enabled },
  user = 'Admin'
) {
  const config = loadConfig();
  const fallbackConsecutive = getConsecutiveBreachCount();
  const updated = [];

  for (const wrenchId of wrenchIds) {
    if (!config.thresholds[wrenchId]) {
      config.thresholds[wrenchId] = getToolThresholdDetails(wrenchId);
    }
    const item = config.thresholds[wrenchId];
    const { warning: curWarning, critical: curCritical, consecutive: curConsecutive } = normalizeToolThresholds(
      item,
      25,
      fallbackConsecutive
    );
    let nextCritical = curCritical;
    let nextWarning = curWarning;
    let nextConsecutive = curConsecutive;

    const explicitCritical = critical_limit !== undefined && critical_limit !== null ? critical_limit : pulse_limit;
    const critShift = critical_delta !== undefined ? critical_delta : delta;

    if (explicitCritical !== undefined && explicitCritical !== null) {
      nextCritical = Math.max(2, parseInt(explicitCritical, 10));
    } else if (critShift !== undefined) {
      nextCritical = Math.max(2, curCritical + parseInt(critShift, 10));
    }

    if (warning_limit !== undefined && warning_limit !== null) {
      nextWarning = Math.max(1, Math.min(nextCritical - 1, parseInt(warning_limit, 10)));
    } else if (warning_delta !== undefined) {
      nextWarning = Math.max(1, Math.min(nextCritical - 1, curWarning + parseInt(warning_delta, 10)));
    } else if (nextWarning >= nextCritical) {
      nextWarning = Math.max(1, nextCritical - 1);
    }

    if (consecutive_limit !== undefined && consecutive_limit !== null) {
      nextConsecutive = Math.max(1, Math.min(100, parseInt(consecutive_limit, 10) || curConsecutive));
    } else if (consecutive_delta !== undefined) {
      nextConsecutive = Math.max(1, Math.min(100, curConsecutive + parseInt(consecutive_delta, 10)));
    }

    delete item.pulse_lower_limit;
    item.pulse_limit = nextCritical;
    item.critical_limit = nextCritical;
    item.warning_limit = nextWarning;
    item.consecutive_limit = nextConsecutive;

    if (email_trigger_enabled !== undefined) {
      item.email_trigger_enabled = Boolean(email_trigger_enabled);
    }
    item.updated_at = new Date().toISOString();
    item.updated_by = user;
    updated.push(item);
  }

  recordAudit('BULK_UPDATE_THRESHOLDS', `Bulk updated warning/critical/consecutive pulse limits for ${updated.length} tools`, user);
  saveConfigToDisk();
  return updated;
}

// ---------------- EMAIL CONFIG ----------------
function getConsecutiveBreachCount() {
  const config = loadConfig();
  const cfg = config.emailConfig || DEFAULT_EMAIL_CONFIG;
  return Math.max(
    1,
    parseInt(cfg.consecutiveBreachCount ?? process.env.ALERT_CONSECUTIVE_CYCLES ?? '5', 10) || 5
  );
}

function getEmailConfig() {
  const config = loadConfig();
  const cfg = config.emailConfig || DEFAULT_EMAIL_CONFIG;
  // Always inject sensitive SMTP settings dynamically from .env so passwords are never stored in JSON
  return {
    ...cfg,
    consecutiveBreachCount: getConsecutiveBreachCount(),
    smtp: {
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
      user: process.env.SMTP_USER || '',
      from: process.env.SMTP_FROM || process.env.ALERT_FROM_EMAIL || '"TNGA Pulse Alert System" <no-reply@toyota-tnga.com>'
    }
  };
}

function updateEmailConfig(updateData, user = 'Admin') {
  const config = loadConfig();
  if (!config.emailConfig) config.emailConfig = { ...DEFAULT_EMAIL_CONFIG };

  if (updateData.enabled !== undefined) config.emailConfig.enabled = Boolean(updateData.enabled);
  if (Array.isArray(updateData.recipients)) {
    config.emailConfig.recipients = updateData.recipients.map(e => e.trim().toLowerCase()).filter(Boolean);
  }
  if (updateData.cooldownMinutes !== undefined) {
    config.emailConfig.cooldownMinutes = Math.max(1, parseInt(updateData.cooldownMinutes, 10));
  }
  if (updateData.consecutiveBreachCount !== undefined && updateData.consecutiveBreachCount !== '') {
    const freq = parseInt(updateData.consecutiveBreachCount, 10);
    if (isNaN(freq) || freq < 1 || freq > 100) {
      throw new Error('Continuous breach trigger frequency must be between 1 and 100 cycles');
    }
    config.emailConfig.consecutiveBreachCount = freq;
  }
  if (updateData.sendOnWarning !== undefined) config.emailConfig.sendOnWarning = Boolean(updateData.sendOnWarning);
  if (updateData.sendOnCritical !== undefined) config.emailConfig.sendOnCritical = Boolean(updateData.sendOnCritical);

  // Never write passwords or sensitive auth keys into runtimeConfig.json
  if (updateData.smtp) {
    const { user: _u, pass: _p, password: _pwd, ...safeSmtp } = updateData.smtp;
    config.emailConfig.smtp = {
      ...(config.emailConfig.smtp || {}),
      ...safeSmtp
    };
  }

  recordAudit(
    'UPDATE_EMAIL_CONFIG',
    `Updated email alert settings (${config.emailConfig.recipients.length} recipients, cooldown: ${config.emailConfig.cooldownMinutes}m, continuous breach frequency: ${getConsecutiveBreachCount()} cycles)`,
    user
  );
  saveConfigToDisk();
  return getEmailConfig();
}

// ---------------- TOOL CHANGE PERSISTENCE ----------------
function formatLocalDateTime(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return `${getSystemDateKeys().iso} 00:00:00`;
  const datePart = getSystemDateKeys(d).iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${datePart} ${hh}:${mi}:${ss}`;
}

function getToolChanges({ wrench_id, change_type, date } = {}) {
  const config = loadConfig();
  let list = [...(config.toolChanges || [])];

  if (wrench_id && wrench_id !== 'ALL') {
    list = list.filter(tc => tc.wrench_id === wrench_id);
  }
  if (change_type && change_type !== 'ALL') {
    list = list.filter(tc => tc.change_type === change_type);
  }
  if (date) {
    list = list.filter(tc => {
      const localDate = tc.local_timestamp ? extractDateIso(tc.local_timestamp) : extractDateIso(tc.change_timestamp);
      return localDate === date;
    });
  }

  return list.sort((a, b) => new Date(b.change_timestamp) - new Date(a.change_timestamp));
}

function addToolChange(record) {
  const config = loadConfig();
  if (!Array.isArray(config.toolChanges)) config.toolChanges = [];

  const ts = record.change_timestamp ? new Date(record.change_timestamp) : new Date();
  const validTs = Number.isNaN(ts.getTime()) ? new Date() : ts;
  const localTs = formatLocalDateTime(validTs);

  const nextIdNum = config.toolChanges.length + 1;
  const saved = {
    ...record,
    change_id: record.change_id || `TC-${validTs.getFullYear()}-${String(nextIdNum).padStart(3, '0')}`,
    change_timestamp: validTs.toISOString(),
    local_timestamp: localTs,
    local_date: localTs.slice(0, 10),
    time: localTs.slice(11, 19)
  };

  config.toolChanges.unshift(saved);
  recordAudit('TOOL_CHANGE_LOGGED', `Logged tool replacement ${saved.change_id} for ${saved.wrench_id} at ${localTs}`, saved.technician_name || 'Technician');
  saveConfigToDisk();
  return saved;
}

function getLatestToolChangeMap() {
  const config = loadConfig();
  const map = new Map();
  for (const tc of (config.toolChanges || [])) {
    const cur = map.get(tc.wrench_id);
    const tcTime = new Date(tc.change_timestamp).getTime();
    if (!cur || tcTime > cur.epochMs) {
      map.set(tc.wrench_id, {
        ...tc,
        epochMs: tcTime,
        local_timestamp: tc.local_timestamp || formatLocalDateTime(tc.change_timestamp)
      });
    }
  }
  return map;
}

// ---------------- ADMIN USER ACCOUNTS (GL / SUB-ADMINS) ----------------
const ALLOWED_ADMIN_ROLES = new Set(['GL_ADMIN', 'ADMIN']);

function hashUserPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyUserPassword(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (e) {
    return false;
  }
}

function sanitizeAdminUser(u) {
  if (!u) return null;
  return {
    employeeId: u.employeeId,
    name: u.name || '',
    role: u.role || 'GL_ADMIN',
    active: u.active !== false,
    createdAt: u.createdAt || null,
    createdBy: u.createdBy || 'admin',
    updatedAt: u.updatedAt || u.createdAt || null
  };
}

function getAdminUsers() {
  const config = loadConfig();
  return (config.adminUsers || []).map(sanitizeAdminUser);
}

function findAdminUserRecord(employeeId) {
  const config = loadConfig();
  const target = String(employeeId || '').trim().toLowerCase();
  if (!target) return null;
  return (config.adminUsers || []).find(u => String(u.employeeId || '').trim().toLowerCase() === target) || null;
}

function verifyAdminUserCredentials(employeeId, password) {
  const user = findAdminUserRecord(employeeId);
  if (!user || user.active === false) return null;
  if (!verifyUserPassword(password, user.salt, user.passwordHash)) return null;
  return sanitizeAdminUser(user);
}

function createAdminUser({ employeeId, name = '', password, role = 'GL_ADMIN' }, createdBy = 'admin') {
  const config = loadConfig();
  if (!Array.isArray(config.adminUsers)) config.adminUsers = [];

  const cleanId = String(employeeId || '').trim();
  if (!/^[A-Za-z0-9._-]{2,32}$/.test(cleanId)) {
    throw new Error('User ID (Employee ID) must be 2–32 characters using letters, numbers, ".", "_", or "-".');
  }

  const superAdminName = String(process.env.ADMIN_USER || 'admin').trim().toLowerCase();
  if (cleanId.toLowerCase() === superAdminName) {
    throw new Error(`User ID "${cleanId}" is reserved for the Super Admin account.`);
  }

  if (findAdminUserRecord(cleanId)) {
    throw new Error(`An account with User ID "${cleanId}" already exists.`);
  }

  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }

  const cleanRole = ALLOWED_ADMIN_ROLES.has(role) ? role : 'GL_ADMIN';
  const cleanName = String(name || '').trim().slice(0, 64);
  const { salt, hash } = hashUserPassword(password);
  const nowIso = new Date().toISOString();

  const newUser = {
    employeeId: cleanId,
    name: cleanName,
    role: cleanRole,
    active: true,
    salt,
    passwordHash: hash,
    createdAt: nowIso,
    createdBy,
    updatedAt: nowIso
  };

  config.adminUsers.push(newUser);
  recordAudit(
    'CREATE_ADMIN_USER',
    `Created ${cleanRole === 'GL_ADMIN' ? 'GL / Line Admin' : 'Admin'} account "${cleanId}"${cleanName ? ` (${cleanName})` : ''}`,
    createdBy
  );
  saveConfigToDisk();
  return sanitizeAdminUser(newUser);
}

function updateAdminUser(employeeId, { name, role, active, password }, updatedBy = 'admin') {
  const user = findAdminUserRecord(employeeId);
  if (!user) return null;

  const changes = [];
  if (name !== undefined) {
    user.name = String(name || '').trim().slice(0, 64);
    changes.push(`name="${user.name}"`);
  }
  if (role !== undefined && ALLOWED_ADMIN_ROLES.has(role)) {
    user.role = role;
    changes.push(`role=${role}`);
  }
  if (active !== undefined) {
    user.active = Boolean(active);
    changes.push(`status=${user.active ? 'ACTIVE' : 'DISABLED'}`);
  }
  if (password !== undefined && password !== '') {
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      throw new Error('New password must be between 6 and 128 characters.');
    }
    const { salt, hash } = hashUserPassword(password);
    user.salt = salt;
    user.passwordHash = hash;
    changes.push('password reset');
  }

  user.updatedAt = new Date().toISOString();
  recordAudit(
    'UPDATE_ADMIN_USER',
    `Updated account "${user.employeeId}"${changes.length > 0 ? ` (${changes.join(', ')})` : ''}`,
    updatedBy
  );
  saveConfigToDisk();
  return sanitizeAdminUser(user);
}

function deleteAdminUser(employeeId, deletedBy = 'admin') {
  const config = loadConfig();
  const target = String(employeeId || '').trim().toLowerCase();
  const idx = (config.adminUsers || []).findIndex(u => String(u.employeeId || '').trim().toLowerCase() === target);
  if (idx === -1) return false;
  const removed = config.adminUsers.splice(idx, 1)[0];
  recordAudit(
    'DELETE_ADMIN_USER',
    `Deleted account "${removed.employeeId}"${removed.name ? ` (${removed.name})` : ''}`,
    deletedBy
  );
  saveConfigToDisk();
  return true;
}

function getAuditLogs() {
  const config = loadConfig();
  return config.auditLogs || [];
}

module.exports = {
  loadConfig,
  getSchedule,
  setSchedule,
  addScheduleWindow,
  updateScheduleWindow,
  deleteScheduleWindow,
  getToolThreshold,
  getToolWarningThreshold,
  getToolConsecutiveLimit,
  getToolThresholdDetails,
  getAllThresholds,
  updateToolThreshold,
  bulkUpdateThresholds,
  getConsecutiveBreachCount,
  getEmailConfig,
  updateEmailConfig,
  getToolChanges,
  addToolChange,
  getLatestToolChangeMap,
  getAdminUsers,
  verifyAdminUserCredentials,
  createAdminUser,
  updateAdminUser,
  deleteAdminUser,
  getAuditLogs,
  recordAudit
};
