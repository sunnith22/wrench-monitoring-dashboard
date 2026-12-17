/**
 * Merges real telemetry chart points with recorded tool change events into a
 * chronologically ordered series with guaranteed unique categorical `axis_key`s.
 */
export function buildMergedTelemetrySeries(chartData = [], toolChanges = [], isMultiDay = true) {
  const combined = (chartData || []).map(d => {
    const label = isMultiDay ? (d.date_time_label || d.time || d.timestamp) : (d.time || d.timestamp);
    return {
      ...d,
      axis_label: label
    };
  });

  const pendingMarkers = [];

  for (const tc of (toolChanges || [])) {
    const localTs = tc.local_timestamp || '';
    const datePart = tc.date || (localTs.length >= 10 ? localTs.slice(0, 10) : '');
    const timePart = tc.time || (
      localTs.length >= 19
        ? localTs.slice(11, 19)
        : new Date(tc.change_timestamp).toTimeString().slice(0, 8)
    );
    const sortTs = localTs || (datePart ? `${datePart} ${timePart}` : timePart);
    const markerLabel = isMultiDay && datePart
      ? `${datePart.slice(5)} ${timePart}`
      : timePart;

    const exactExisting = combined.find(d => d.timestamp === sortTs || (!d.timestamp && d.axis_label === markerLabel));
    if (exactExisting) {
      exactExisting.toolChangeEvent = tc;
      exactExisting.has_tool_change_marker = true;
    } else {
      combined.push({
        index: null,
        timestamp: sortTs,
        date: datePart,
        time: timePart,
        axis_label: markerLabel,
        pulse_count: null,
        torque: null,
        is_tool_change_marker: true,
        has_tool_change_marker: true,
        toolChangeEvent: tc
      });
    }
    pendingMarkers.push(tc);
  }

  combined.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

  const toolChangeMarkers = [];
  const mergedChartData = combined.map((item, idx) => {
    const prefix = item.has_tool_change_marker ? 'tc' : 'pt';
    const axisKey = `${prefix}_${idx}__${item.axis_label || ''}`;
    const enriched = { ...item, axis_key: axisKey };
    if (item.has_tool_change_marker && item.toolChangeEvent) {
      toolChangeMarkers.push({
        ...item.toolChangeEvent,
        markerTime: item.axis_label,
        markerAxisKey: axisKey
      });
    }
    return enriched;
  });

  // Fallback check if any tc wasn't matched (keep empty arrays consistent)
  if (toolChangeMarkers.length === 0 && pendingMarkers.length > 0) {
    // Already handled above
  }

  return { mergedChartData, toolChangeMarkers };
}
