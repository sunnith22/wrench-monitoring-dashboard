const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const {
  fetchWrenchOperations,
  getRealAccumulatedPulsesMap,
  getAvailableStoredDates
} = require('../services/dataIngestionService');
const { syncSingleFolder } = require('../services/csvIngestionService');
const { calculateWrenchAnalytics } = require('../services/analyticsService');
const {
  getToolThreshold,
  getToolWarningThreshold,
  getToolConsecutiveLimit,
  getToolThresholdDetails,
  getToolChanges
} = require('../services/configService');
const { getSystemDateKeys } = require('../utils/dateUtils');
const { getRetentionCutoffKeys } = require('../services/dataRetentionService');

/**
 * GET /api/wrenches - Master Asset Register list (with real accumulated pulses)
 */
router.get('/', async (req, res) => {
  const { assembly, sub_assembly, brand, search } = req.query;
  const pulsesMap = await getRealAccumulatedPulsesMap();

  let filtered = ALL_WRENCH_ASSETS.map(w => ({
    ...w,
    accumulated_pulses: pulsesMap.get(w.wrench_id) ?? 0,
    default_pulse_threshold: getToolThreshold(w.wrench_id),
    critical_limit: getToolThreshold(w.wrench_id),
    warning_limit: getToolWarningThreshold(w.wrench_id),
    consecutive_limit: getToolConsecutiveLimit(w.wrench_id),
    pulse_threshold_details: getToolThresholdDetails(w.wrench_id)
  }));

  if (assembly && assembly !== 'ALL') {
    filtered = filtered.filter(w => w.assembly_id === assembly || w.assembly_name === assembly);
  }

  if (sub_assembly && sub_assembly !== 'ALL') {
    filtered = filtered.filter(w => w.sub_assembly_id === sub_assembly || w.sub_assembly_name === sub_assembly);
  }

  if (brand && brand !== 'ALL') {
    filtered = filtered.filter(w => w.brand.toUpperCase() === brand.toUpperCase());
  }

  if (search) {
    const q = search.toLowerCase();
    filtered = filtered.filter(w =>
      w.wrench_id.toLowerCase().includes(q) ||
      w.tool_name.toLowerCase().includes(q) ||
      String(w.station).toLowerCase().includes(q) ||
      String(w.folder).includes(q) ||
      w.tool_serial.toLowerCase().includes(q)
    );
  }

  res.json({
    success: true,
    count: filtered.length,
    data: filtered
  });
});

/**
 * GET /api/wrenches/:wrenchId - Deep-Dive Individual Wrench Telemetry & Analytics
 */
router.get('/:wrenchId', async (req, res) => {
  try {
    const { wrenchId } = req.params;
    const { date } = req.query;

    const baseWrench = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrenchId);
    if (!baseWrench) {
      return res.status(404).json({
        success: false,
        message: `Wrench '${wrenchId}' not found in TNGA Asset Register.`
      });
    }

    // Retrieve live dynamic Warning, Critical & Consecutive limits configured by Admin
    const criticalLimit = getToolThreshold(baseWrench.wrench_id);
    const warningLimit = getToolWarningThreshold(baseWrench.wrench_id);
    const consecutiveLimit = getToolConsecutiveLimit(baseWrench.wrench_id);
    const thresholdDetails = getToolThresholdDetails(baseWrench.wrench_id);
    const retentionCutoffIso = getRetentionCutoffKeys().iso;
    const todayIso = getSystemDateKeys().iso;
    const isAllDates = !date || String(date).trim().toUpperCase() === 'ALL';
    const targetDate = isAllDates ? 'ALL' : String(date).trim();

    const wrench = {
      ...baseWrench,
      default_pulse_threshold: criticalLimit,
      critical_limit: criticalLimit,
      warning_limit: warningLimit,
      consecutive_limit: consecutiveLimit,
      pulse_threshold_details: thresholdDetails,
      approved_torque_target: thresholdDetails?.target_torque ?? baseWrench.approved_torque_target,
      approved_torque_min: thresholdDetails?.torque_min ?? baseWrench.approved_torque_min,
      approved_torque_max: thresholdDetails?.torque_max ?? baseWrench.approved_torque_max
    };

    // Fetch stored operations for either ALL (last 3 months) or selected historical date
    let rawRecords = await fetchWrenchOperations(wrench, targetDate);

    // If user requested a specific date within retention that isn't cached yet, try fast single-folder mount sync
    if (!isAllDates && rawRecords.length === 0 && targetDate >= retentionCutoffIso && targetDate <= todayIso) {
      try {
        await syncSingleFolder(wrench.folder, targetDate);
        rawRecords = await fetchWrenchOperations(wrench, targetDate);
      } catch (e) {}
    }

    // Derive available dates directly from rawRecords in ALL mode to avoid a duplicate DB scan
    let availableDates = [];
    if (isAllDates) {
      const dateSet = new Set();
      for (const r of rawRecords) {
        const ts = String(r.timestamp || '');
        if (ts.length >= 10) dateSet.add(ts.slice(0, 10));
      }
      availableDates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
    } else {
      availableDates = await getAvailableStoredDates(wrench);
    }
    const toolChanges = isAllDates
      ? getToolChanges({ wrench_id: wrench.wrench_id }).filter(tc => !tc.date || tc.date >= retentionCutoffIso)
      : getToolChanges({ wrench_id: wrench.wrench_id, date: targetDate });

    // Calculate statistical metrics using Warning and Critical limits
    const analytics = calculateWrenchAnalytics(rawRecords, criticalLimit, warningLimit);

    res.json({
      success: true,
      date_mode: isAllDates ? 'ALL' : 'DATE',
      selected_date: targetDate,
      retention_cutoff_date: retentionCutoffIso,
      available_dates: availableDates,
      total_stored_count: rawRecords.length,
      wrench,
      analytics,
      tool_changes: toolChanges,
      recent_operations: rawRecords.slice(-100).reverse()
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
