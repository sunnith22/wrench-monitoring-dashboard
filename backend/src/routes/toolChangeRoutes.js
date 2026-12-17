const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const configService = require('../services/configService');

/**
 * GET /api/tool-changes - List all manual tool changes (persisted in runtimeConfig)
 */
router.get('/', (req, res) => {
  const { wrench_id, change_type, date } = req.query;
  const filtered = configService.getToolChanges({ wrench_id, change_type, date });

  res.json({
    success: true,
    count: filtered.length,
    data: filtered
  });
});

/**
 * POST /api/tool-changes - Record a manual tool replacement
 */
router.post('/', (req, res) => {
  try {
    const {
      wrench_id,
      pulses_at_change,
      change_type,
      removed_tool_serial,
      replacement_tool_serial,
      technician_name,
      comments,
      change_timestamp
    } = req.body;

    if (
      !wrench_id ||
      pulses_at_change === undefined ||
      pulses_at_change === null ||
      pulses_at_change === '' ||
      !replacement_tool_serial ||
      !technician_name
    ) {
      return res.status(400).json({
        success: false,
        message: 'Required fields: wrench_id, pulses_at_change, replacement_tool_serial, technician_name.'
      });
    }

    const wrench = ALL_WRENCH_ASSETS.find(w => w.wrench_id === wrench_id);
    if (!wrench) {
      return res.status(404).json({ success: false, message: `Wrench '${wrench_id}' not found in Asset Register.` });
    }

    const newRecord = configService.addToolChange({
      wrench_id,
      tool_name: wrench.tool_name,
      assembly_name: wrench.assembly_name,
      sub_assembly_name: wrench.sub_assembly_name,
      station: wrench.station,
      change_timestamp: change_timestamp || new Date().toISOString(),
      pulses_at_change: Number(pulses_at_change) || 0,
      change_type: change_type || 'PLANNED_THRESHOLD',
      removed_tool_serial: removed_tool_serial || wrench.tool_serial,
      replacement_tool_serial,
      technician_name,
      comments: comments || ''
    });

    // Update in-memory asset register serial & reset accumulated pulses
    wrench.tool_serial = replacement_tool_serial;
    wrench.accumulated_pulses = 0;

    res.status(201).json({
      success: true,
      message: `Manual tool change recorded successfully for ${wrench.tool_name} (ID: ${newRecord.change_id}).`,
      data: newRecord
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
