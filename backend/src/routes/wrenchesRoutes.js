const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const { fetchWrenchOperations, getRealAccumulatedPulsesMap } = require('../services/dataIngestionService');
const { calculateWrenchAnalytics } = require('../services/analyticsService');
const {
  getToolThreshold,
  getToolLowerThreshold,
  getToolThresholdDetails,
  getToolChanges
} = require('../services/configService');
const { getSystemDateKeys } = require('../utils/dateUtils');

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
    pulse_lower_limit: getToolLowerThreshold(w.wrench_id),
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

    // Retrieve live dynamic thresholds configured by Admin
    const activeThreshold = getToolThreshold(baseWrench.wrench_id);
    const lowerThreshold = getToolLowerThreshold(baseWrench.wrench_id);
    const thresholdDetails = getToolThresholdDetails(baseWrench.wrench_id);
    const targetDate = date || getSystemDateKeys().iso;

    const wrench = {
      ...baseWrench,
      default_pulse_threshold: activeThreshold,
      pulse_upper_limit: activeThreshold,
      pulse_lower_limit: lowerThreshold,
      pulse_threshold_details: thresholdDetails,
      approved_torque_target: thresholdDetails?.target_torque ?? baseWrench.approved_torque_target,
      approved_torque_min: thresholdDetails?.torque_min ?? baseWrench.approved_torque_min,
      approved_torque_max: thresholdDetails?.torque_max ?? baseWrench.approved_torque_max
    };

    // Ingest tightening operations & matching tool changes for the selected date
    const rawRecords = await fetchWrenchOperations(wrench, targetDate);
    const toolChanges = getToolChanges({ wrench_id: wrench.wrench_id, date: targetDate });

    // Calculate statistical metrics using both upper and lower limits
    const analytics = calculateWrenchAnalytics(rawRecords, activeThreshold, lowerThreshold);

    res.json({
      success: true,
      wrench,
      analytics,
      tool_changes: toolChanges,
      recent_operations: rawRecords.slice(-15).reverse()
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
