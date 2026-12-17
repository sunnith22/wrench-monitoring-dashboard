const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const { fetchAllOperationsForDate, getAvailableStoredDates } = require('../services/dataIngestionService');
const { getRetentionCutoffKeys } = require('../services/dataRetentionService');

/**
 * GET /api/data/records - Paginated Raw Operation Records Explorer
 */
router.get('/', async (req, res) => {
  try {
    const { wrench_id, assembly, page = 1, limit = 25, search, date = 'ALL' } = req.query;
    const isAllDates = !date || String(date).trim().toUpperCase() === 'ALL';
    const targetDate = isAllDates ? 'ALL' : String(date).trim();

    let targetWrenches = [...ALL_WRENCH_ASSETS];
    if (wrench_id && wrench_id !== 'ALL') {
      targetWrenches = targetWrenches.filter(w => w.wrench_id === wrench_id);
    } else if (assembly && assembly !== 'ALL') {
      targetWrenches = targetWrenches.filter(w => w.assembly_id === assembly || w.assembly_name === assembly);
    }

    // Fetch real records across all target tools (URYU + YOKOTA) within 3-month retention
    let allRecords = await fetchAllOperationsForDate(targetDate, targetWrenches);

    if (search) {
      const q = search.toLowerCase();
      allRecords = allRecords.filter(r =>
        r.record_key.toLowerCase().includes(q) ||
        r.engine_number.toLowerCase().includes(q) ||
        r.wrench_id.toLowerCase().includes(q) ||
        r.tool_name.toLowerCase().includes(q) ||
        r.judgement.toLowerCase().includes(q)
      );
    }

    // Sort descending by timestamp
    allRecords.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));

    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 25;
    const totalRecords = allRecords.length;
    const startIndex = (pageNum - 1) * limitNum;
    const paginated = allRecords.slice(startIndex, startIndex + limitNum);
    const availableDates = await getAvailableStoredDates();

    res.json({
      success: true,
      date_mode: isAllDates ? 'ALL' : 'DATE',
      selected_date: targetDate,
      retention_cutoff_date: getRetentionCutoffKeys().iso,
      available_dates: availableDates,
      total_count: totalRecords,
      current_page: pageNum,
      total_pages: Math.max(1, Math.ceil(totalRecords / limitNum)),
      data: paginated
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
