import React, { useState, useEffect, useMemo } from 'react';
import { TngaApi } from '../services/api';
import TorqueChart from '../components/TorqueChart';
import { useChartViewport } from '../hooks/useChartViewport';
import { ChartToolbar, ChartHorizontalSlider } from '../components/ChartViewportControls';
import { buildMergedTelemetrySeries } from '../utils/chartSeries';
import {
  Wrench,
  Activity,
  Calendar
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine
} from 'recharts';

function formatAxisTick(val) {
  const s = String(val || '');
  const idx = s.indexOf('__');
  return idx >= 0 ? s.slice(idx + 2) : s;
}

export default function WrenchAnalysisPage({ wrenchId, onSelectWrench }) {
  const [wrenchesList, setWrenchesList] = useState([]);
  const [selectedId, setSelectedId] = useState(wrenchId || 'URYU_ST28_F016');
  const [dateMode, setDateMode] = useState('ALL'); // 'ALL' (last 3 months) | 'DATE'
  const [selectedDate, setSelectedDate] = useState('');
  const [wrenchData, setWrenchData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filterAborts, setFilterAborts] = useState(false);
  const [showLine, setShowLine] = useState(true);

  const todayIso = useMemo(() => new Date().toLocaleDateString('en-CA'), []);

  // Load wrenches catalog for selector
  useEffect(() => {
    TngaApi.getWrenches()
      .then(res => {
        if (res.data) setWrenchesList(res.data);
      })
      .catch(console.error);
  }, []);

  // Update selectedId if parent prop changes
  useEffect(() => {
    if (wrenchId) setSelectedId(wrenchId);
  }, [wrenchId]);

  // Load telemetry for either ALL stored history (3 months) or chosen historical date
  useEffect(() => {
    if (!selectedId) return;
    setLoading(true);
    const queryDate = dateMode === 'DATE' && selectedDate ? selectedDate : 'ALL';
    TngaApi.getWrenchDetail(selectedId, queryDate)
      .then(res => {
        setWrenchData(res);
      })
      .catch(err => console.error('Failed to load telemetry:', err))
      .finally(() => setLoading(false));
  }, [selectedId, dateMode, selectedDate]);

  const {
    wrench,
    analytics,
    tool_changes = [],
    recent_operations = [],
    available_dates = [],
    retention_cutoff_date = ''
  } = wrenchData || {};

  const criticalLimit = wrench?.critical_limit ?? wrench?.default_pulse_threshold ?? 25;
  const warningLimit = wrench?.warning_limit ?? wrench?.pulse_threshold_details?.warning_limit ?? Math.max(1, criticalLimit - 3);
  const chartData = analytics?.chartData || [];
  const dailyAverages = analytics?.dailyAverages || [];

  const displayedChartData = useMemo(() => {
    if (!filterAborts) return chartData;
    return chartData.filter(d => (d.pulse_count || 0) >= 4);
  }, [chartData, filterAborts]);

  const { mergedChartData, toolChangeMarkers } = useMemo(
    () => buildMergedTelemetrySeries(displayedChartData, tool_changes, dateMode === 'ALL'),
    [displayedChartData, tool_changes, dateMode]
  );

  const resetToken = `${selectedId}|${dateMode}|${selectedDate}|${filterAborts}`;
  const pulseViewport = useChartViewport(mergedChartData, 100, resetToken);

  const visibleAxisKeys = useMemo(
    () => new Set(pulseViewport.visibleData.map(d => d.axis_key)),
    [pulseViewport.visibleData]
  );

  const visibleToolChangeMarkers = useMemo(
    () => toolChangeMarkers.filter(tc => tc.markerAxisKey && visibleAxisKeys.has(tc.markerAxisKey)),
    [toolChangeMarkers, visibleAxisKeys]
  );

  const handleSelectSpecificDate = (val) => {
    if (!val || val === 'ALL') {
      setDateMode('ALL');
      setSelectedDate('');
    } else {
      setSelectedDate(val);
      setDateMode('DATE');
    }
  };

  return (
    <div>
      {/* 1. Selector Bar */}
      <div className="card" style={{ marginBottom: '22px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
          {/* Active Tool Selector */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 360px' }}>
            <div style={{
              width: '38px',
              height: '38px',
              borderRadius: '8px',
              background: 'var(--accent-blue-light)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-blue)',
              border: '1px solid var(--accent-blue-border)'
            }}>
              <Wrench size={20} />
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Select Impact Wrench
              </label>
              <select
                value={selectedId}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  if (onSelectWrench) onSelectWrench(e.target.value);
                }}
                className="form-input"
                style={{ fontWeight: 600, fontSize: '13px', padding: '7px 12px' }}
              >
                {wrenchesList.map(w => (
                  <option key={w.wrench_id} value={w.wrench_id}>
                    [{w.brand}] {w.wrench_id} - {w.tool_name} ({w.assembly_name} • {w.sub_assembly_name})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Whole Data vs Historical Date Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => handleSelectSpecificDate('ALL')}
              className="btn btn-secondary"
              style={{
                padding: '6px 12px',
                fontSize: '12px',
                fontWeight: 700,
                borderColor: dateMode === 'ALL' ? 'var(--accent-blue)' : 'var(--border-color)',
                background: dateMode === 'ALL' ? 'var(--accent-blue-light)' : '#ffffff',
                color: dateMode === 'ALL' ? 'var(--accent-blue)' : 'var(--text-secondary)'
              }}
            >
              All Data (3 Months)
            </button>

            {available_dates.length > 0 && (
              <select
                value={dateMode === 'DATE' ? selectedDate : 'ALL'}
                onChange={(e) => handleSelectSpecificDate(e.target.value)}
                className="form-input"
                style={{ width: '175px', padding: '6px 10px', fontSize: '12px', fontWeight: 600 }}
                title="Jump directly to a recorded historical date"
              >
                <option value="ALL">Recorded Dates ({available_dates.length})</option>
                {available_dates.map(d => (
                  <option key={d} value={d}>
                    {d}{d === todayIso ? ' (Today)' : ''}
                  </option>
                ))}
              </select>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Calendar size={16} color="var(--accent-cyan)" />
              <input
                type="date"
                min={retention_cutoff_date || undefined}
                max={todayIso}
                value={dateMode === 'DATE' ? selectedDate : ''}
                onChange={(e) => handleSelectSpecificDate(e.target.value)}
                className="form-input"
                style={{ width: '150px', padding: '6px 10px', fontSize: '12px' }}
                title="Filter by specific calendar date (within 3-month history)"
              />
            </div>
          </div>
        </div>

        {/* Selected Wrench Quick Specs Strip */}
        {wrench && (
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '12px',
            marginTop: '16px',
            padding: '10px 16px',
            background: 'var(--bg-subtle)',
            borderRadius: '8px',
            border: '1px solid var(--border-color)',
            fontSize: '12px'
          }}>
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Assembly: </span>
              <strong>{wrench.assembly_name} ({wrench.sub_assembly_name})</strong>
            </div>
            <div style={{ width: '1px', height: '14px', background: 'var(--border-color)' }} />
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Station: </span>
              <strong>Station {wrench.station} (F{wrench.folder})</strong>
            </div>
            <div style={{ width: '1px', height: '14px', background: 'var(--border-color)' }} />
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Target Torque: </span>
              <strong>{wrench.approved_torque_target} N·m</strong> [{wrench.approved_torque_min} - {wrench.approved_torque_max}]
            </div>
            <div style={{ width: '1px', height: '14px', background: 'var(--border-color)' }} />
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Pulse Limits: </span>
              <strong style={{ color: '#b45309' }}>{warningLimit} (Warning)</strong>
              <span style={{ color: 'var(--text-muted)' }}> • </span>
              <strong style={{ color: 'var(--accent-red-text)' }}>{criticalLimit} (Critical)</strong>
            </div>
            <div style={{ width: '1px', height: '14px', background: 'var(--border-color)' }} />
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Scope: </span>
              <strong>
                {dateMode === 'ALL'
                  ? `All Data (${analytics?.totalCount || 0} cycles, since ${retention_cutoff_date || 'last 3 months'})`
                  : `${selectedDate} (${analytics?.totalCount || 0} cycles)`}
              </strong>
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div style={{ padding: '60px', textAlign: 'center', color: 'var(--text-muted)' }}>
          Retrieving telemetry records...
        </div>
      ) : (
        <>
          {/* 2. Top KPI Cards */}
          <div className="grid-cols-4">
            <div className="card">
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Average Pulse Count
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: 'var(--text-primary)', marginTop: '4px' }}>
                {analytics?.averagePulse || 0}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  pulses / cycle
                </span>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                Min: <strong>{analytics?.minPulse}</strong> • Max: <strong>{analytics?.maxPulse}</strong>
              </div>
            </div>

            <div className="card">
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Latest Cycle Pulse
              </span>
              <div style={{
                fontSize: '32px',
                fontWeight: 800,
                color: analytics?.totalCount > 0 && (analytics?.lastPulse || 0) > criticalLimit
                  ? 'var(--accent-red-text)'
                  : analytics?.totalCount > 0 && (analytics?.lastPulse || 0) > warningLimit
                    ? '#b45309'
                    : 'var(--text-primary)',
                marginTop: '4px'
              }}>
                {analytics?.lastPulse || 0}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  pulses
                </span>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px' }}>
                {analytics?.totalCount > 0 && (analytics?.lastPulse || 0) > criticalLimit ? (
                  <span style={{ color: 'var(--accent-red-text)', fontWeight: 600 }}>⚠️ Above Critical Limit (&gt;{criticalLimit})!</span>
                ) : analytics?.totalCount > 0 && (analytics?.lastPulse || 0) > warningLimit ? (
                  <span style={{ color: '#b45309', fontWeight: 600 }}>⚠️ Above Warning Limit (&gt;{warningLimit})</span>
                ) : (
                  <span style={{ color: 'var(--accent-green-text)', fontWeight: 500 }}>✓ Normal (Warn: {warningLimit} / Crit: {criticalLimit})</span>
                )}
              </div>
            </div>

            <div className="card">
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Average Torque
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: 'var(--text-primary)', marginTop: '4px' }}>
                {analytics?.averageTorque || 0}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  N·m
                </span>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                Target: {wrench?.approved_torque_target} N·m
              </div>
            </div>

            <div className="card">
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Average Duration
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: 'var(--text-primary)', marginTop: '4px' }}>
                {analytics?.averageDuration || 0}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  seconds
                </span>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                Target: {wrench?.tightening_time_target}s
              </div>
            </div>
          </div>

          {/* 3. Raw Pulse Count Chart with Last-100 Default + Horizontal Sliding */}
          <div className="card" style={{ marginBottom: '22px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Activity size={18} color="var(--accent-blue)" />
                <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Individual Wrench Raw Pulse Count vs Time
                </h3>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', fontSize: '12px', flexWrap: 'wrap' }}>
                <span style={{ color: 'var(--accent-blue)', fontWeight: 600 }}>● Normal</span>
                <span style={{ color: '#b45309', fontWeight: 600 }}>● Warning</span>
                <span style={{ color: 'var(--accent-red-text)', fontWeight: 600 }}>● Critical</span>
                <span style={{ color: '#b45309' }}>--- Warning ({warningLimit})</span>
                <span style={{ color: 'var(--accent-red-text)' }}>--- Critical ({criticalLimit})</span>
                <span style={{ color: '#15803d', fontWeight: 600 }}>┆ Tool Change</span>
              </div>
            </div>

            <ChartToolbar
              total={pulseViewport.total}
              windowSize={pulseViewport.windowSize}
              defaultWindow={100}
              onPreset={pulseViewport.applyPreset}
              onZoomIn={pulseViewport.zoomIn}
              onZoomOut={pulseViewport.zoomOut}
              accentColor="var(--accent-blue)"
              rightActions={
                <>
                  <button
                    type="button"
                    onClick={() => setFilterAborts(prev => !prev)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: filterAborts ? '1px solid var(--accent-blue)' : '1px solid var(--border-color)',
                      background: filterAborts ? 'var(--accent-blue-light)' : 'transparent',
                      color: filterAborts ? 'var(--accent-blue)' : 'var(--text-secondary)'
                    }}
                    title="Filter out quick trigger taps (<4 pulses) to see the true tightening distribution"
                  >
                    {filterAborts ? '✓ Excluded False Starts (<4p)' : 'Filter False Starts (<4p)'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowLine(prev => !prev)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: '1px solid var(--border-color)',
                      background: !showLine ? 'var(--accent-blue-light)' : 'transparent',
                      color: !showLine ? 'var(--accent-blue)' : 'var(--text-secondary)'
                    }}
                    title="Toggle between connected line and pure scatter points"
                  >
                    {showLine ? 'Line View' : 'Scatter Points Only'}
                  </button>
                </>
              }
            />

            <div
              ref={pulseViewport.containerRef}
              {...pulseViewport.chartHandlers}
              style={{
                width: '100%',
                height: '330px',
                overflowX: pulseViewport.isWideExpanded ? 'auto' : 'hidden',
                overflowY: 'hidden',
                cursor: pulseViewport.canSlide ? 'grab' : 'default',
                userSelect: 'none'
              }}
            >
              <div style={{
                width: pulseViewport.isWideExpanded ? `${Math.min(pulseViewport.visibleData.length * 14, 14000)}px` : '100%',
                height: '100%'
              }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={pulseViewport.visibleData} margin={{ top: 18, right: 30, left: 0, bottom: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="axis_key"
                      tickFormatter={formatAxisTick}
                      stroke="#94a3b8"
                      fontSize={11}
                      tickLine={false}
                      minTickGap={24}
                      dy={8}
                    />
                    <YAxis
                      stroke="#94a3b8"
                      fontSize={11}
                      domain={[0, (dataMax) => Math.max(criticalLimit + 6, Math.ceil((dataMax || 30) * 1.15))]}
                      tickLine={false}
                      dx={-4}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          const d = payload[0].payload;
                          if (d.is_tool_change_marker && d.toolChangeEvent) {
                            const tc = d.toolChangeEvent;
                            return (
                              <div style={{ background: '#f0fdf4', padding: '10px 14px', borderRadius: '8px', border: '1px solid #86efac', boxShadow: 'var(--shadow-md)', fontSize: '12px' }}>
                                <div style={{ fontWeight: 800, color: '#15803d', marginBottom: '4px' }}>🔧 Tool Change Recorded ({tc.change_id})</div>
                                <div>Timestamp: <strong>{d.timestamp || d.time}</strong></div>
                                <div>Reason: <strong>{tc.change_type}</strong></div>
                                <div>Technician: <strong>{tc.technician_name}</strong></div>
                                <div>New Serial: <strong>{tc.replacement_tool_serial}</strong></div>
                              </div>
                            );
                          }
                          const isCritical = d.pulse_count > criticalLimit;
                          const isWarning = !isCritical && d.pulse_count > warningLimit;
                          const pulseColor = isCritical ? 'var(--accent-red-text)' : (isWarning ? '#b45309' : 'var(--accent-blue)');
                          return (
                            <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', fontSize: '12px' }}>
                              <div style={{ fontWeight: 700, marginBottom: '4px' }}>Cycle #{d.index} • Engine: {d.engine_number}</div>
                              <div>Timestamp: <strong>{d.timestamp || d.time}</strong></div>
                              <div>Pulse Count: <strong style={{ color: pulseColor }}>{d.pulse_count}</strong> (Warn: {warningLimit} • Crit: {criticalLimit})</div>
                              <div>Torque: <strong>{d.torque} N·m</strong> • Angle: <strong>{d.angle}°</strong></div>
                              <div>Duration: <strong>{d.tightening_time}s</strong></div>
                              {d.toolChangeEvent && (
                                <div style={{ marginTop: '4px', color: '#15803d', fontWeight: 700 }}>
                                  🔧 Tool Change at {d.timestamp || d.time}: {d.toolChangeEvent.change_id}
                                </div>
                              )}
                            </div>
                          );
                        }
                        return null;
                      }}
                    />
                    <ReferenceLine
                      y={criticalLimit}
                      stroke="#ef4444"
                      strokeDasharray="5 5"
                      strokeWidth={1.8}
                      label={{ value: `Critical Limit: ${criticalLimit}`, fill: '#dc2626', fontSize: 11, fontWeight: 700, position: 'insideTopRight' }}
                    />
                    <ReferenceLine
                      y={warningLimit}
                      stroke="#f59e0b"
                      strokeDasharray="5 5"
                      strokeWidth={1.8}
                      label={{ value: `Warning Limit: ${warningLimit}`, fill: '#b45309', fontSize: 11, fontWeight: 700, position: 'insideBottomRight' }}
                    />
                    {visibleToolChangeMarkers.map((tc, i) => (
                      <ReferenceLine
                        key={tc.change_id || i}
                        x={tc.markerAxisKey}
                        stroke="#16a34a"
                        strokeWidth={2.2}
                        strokeDasharray="4 4"
                        ifOverflow="extendDomain"
                        label={{ value: `Tool Change (${tc.markerTime})`, fill: '#15803d', fontSize: 11, fontWeight: 700, position: 'top' }}
                      />
                    ))}
                    <Line
                      type="monotone"
                      dataKey="pulse_count"
                      stroke={showLine ? "#3b82f6" : "transparent"}
                      strokeWidth={showLine ? 1.5 : 0}
                      connectNulls={true}
                      isAnimationActive={false}
                      dot={(props) => {
                        const { cx, cy, payload } = props;
                        if (!cx || !cy || payload.is_tool_change_marker || payload.pulse_count === null || payload.pulse_count === undefined) {
                          return null;
                        }
                        const isCritical = payload.pulse_count > criticalLimit;
                        const isWarning = !isCritical && payload.pulse_count > warningLimit;
                        const fill = isCritical ? '#ef4444' : (isWarning ? '#f59e0b' : '#2563eb');
                        const radius = isCritical ? 5.5 : (isWarning ? 4.8 : 3.5);
                        return <circle cx={cx} cy={cy} r={radius} fill={fill} stroke="#ffffff" strokeWidth={1.5} />;
                      }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            <ChartHorizontalSlider
              viewport={pulseViewport}
              visibleData={pulseViewport.visibleData}
              emptyMessage={
                toolChangeMarkers.length > 0
                  ? `${toolChangeMarkers.length} tool change marker(s) logged`
                  : dateMode === 'ALL'
                    ? 'No cycles recorded in the last 3 months'
                    : `No cycles recorded for ${selectedDate}`
              }
            />
          </div>

          {/* 3B. Torque vs Time Graph */}
          <TorqueChart
            chartData={mergedChartData}
            toolChangeMarkers={toolChangeMarkers}
            toolName={wrench?.tool_name || ''}
            targetTorque={wrench?.approved_torque_target ?? 0}
            torqueMin={wrench?.approved_torque_min ?? 0}
            torqueMax={wrench?.approved_torque_max ?? 0}
            resetToken={resetToken}
            emptyMessage={dateMode === 'ALL' ? 'No cycles recorded in the last 3 months' : `No cycles recorded for ${selectedDate}`}
          />

          {/* 4. Daily Average Pulse Count Summary */}
          <div className="card" style={{ marginBottom: '22px' }}>
            <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '14px' }}>
              Daily Average Pulse Count & Operations Count
            </h3>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Calendar Date</th>
                  <th>Operations Contributing to Average</th>
                  <th>Average Pulse Count</th>
                  <th>OK Cycles</th>
                  <th>NG Cycles</th>
                  <th>Daily Quality Status</th>
                </tr>
              </thead>
              <tbody>
                {dailyAverages.map((day, idx) => (
                  <tr key={idx}>
                    <td><strong>{day.date}</strong></td>
                    <td>{day.operations_count} tightening operations</td>
                    <td><strong style={{ color: 'var(--accent-blue)', fontSize: '14px' }}>{day.average_pulse} pulses</strong></td>
                    <td style={{ color: 'var(--accent-green-text)', fontWeight: 600 }}>{day.ok_count}</td>
                    <td style={{ color: day.ng_count > 0 ? 'var(--accent-red-text)' : 'var(--text-muted)', fontWeight: 600 }}>{day.ng_count}</td>
                    <td>
                      <span className={`badge ${day.ng_count > 0 ? 'badge-critical' : 'badge-normal'}`}>
                        {day.ng_count > 0 ? 'Deviations Detected' : 'Optimal'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 5. Recent Operation Table */}
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                Recent Tightening Operations (Source Traceability)
              </h3>
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Showing latest {recent_operations.length} operations
              </span>
            </div>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Engine / Job Barcode</th>
                  <th>Work No.</th>
                  <th>Pulse Count</th>
                  <th>Torque (N·m)</th>
                  <th>Angle (deg)</th>
                  <th>Duration (s)</th>
                  <th>Vendor Judgement</th>
                </tr>
              </thead>
              <tbody>
                {recent_operations.map((op, idx) => {
                  const isCritical = op.pulse_count > criticalLimit;
                  const isWarning = !isCritical && op.pulse_count > warningLimit;
                  return (
                    <tr key={idx}>
                      <td>{op.timestamp}</td>
                      <td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{op.engine_number}</td>
                      <td>{op.work_no}</td>
                      <td>
                        <strong style={{ color: isCritical ? '#dc2626' : (isWarning ? '#b45309' : 'var(--text-primary)') }}>
                          {op.pulse_count} {(isCritical || isWarning) && '⚠️'}
                        </strong>
                      </td>
                      <td>{op.torque} N·m</td>
                      <td>{op.angle}°</td>
                      <td>{op.tightening_time} s</td>
                      <td>
                        <span className={`badge ${op.judgement === 'OK' ? 'badge-normal' : 'badge-critical'}`}>
                          {op.judgement}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
