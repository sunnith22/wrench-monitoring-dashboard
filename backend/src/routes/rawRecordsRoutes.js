const express = require('express');
const router = express.Router();
const { ALL_WRENCH_ASSETS } = require('../data/wrenchCatalog');
const { fetchPaginatedOperations, getAvailableStoredDates } = require('../services/dataIngestionService');
const { getRetentionCutoffKeys } = require('../services/dataRetentionService');

/**
 * GET /api/data/records - Paginated Raw Operation Records Explorer (SQL LIMIT/OFFSET)
 */
router.get('/', async (req, res) => {
  try {
    const { wrench_id, assembly, page = 1, limit = 25, search = '', date = 'ALL' } = req.query;
    const isAllDates = !date || String(date).trim().toUpperCase() === 'ALL';
    const targetDate = isAllDates ? 'ALL' : String(date).trim();

    let targetWrenches = ALL_WRENCH_ASSETS;
    const isFiltered = (wrench_id && wrench_id !== 'ALL') || (assembly && assembly !== 'ALL');
    if (wrench_id && wrench_id !== 'ALL') {
      targetWrenches = ALL_WRENCH_ASSETS.filter(w => w.wrench_id === wrench_id);
    } else if (assembly && assembly !== 'ALL') {
      targetWrenches = ALL_WRENCH_ASSETS.filter(w => w.assembly_id === assembly || w.assembly_name === assembly);
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, Math.min(200, parseInt(limit, 10) || 25));

    const [{ totalCount, records }, availableDates] = await Promise.all([
      fetchPaginatedOperations({
        dateStr: targetDate,
        targetWrenches,
        filterByWrenchList: Boolean(isFiltered),
        search,
        page: pageNum,
        limit: limitNum
      }),
      getAvailableStoredDates()
    ]);

    res.json({
      success: true,
      date_mode: isAllDates ? 'ALL' : 'DATE',
      selected_date: targetDate,
      retention_cutoff_date: getRetentionCutoffKeys().iso,
      available_dates: availableDates,
      total_count: totalCount,
      current_page: pageNum,
      total_pages: Math.max(1, Math.ceil(totalCount / limitNum)),
      data: records
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
