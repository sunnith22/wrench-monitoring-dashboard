import React, { useState, useEffect } from 'react';
import { TngaApi } from '../services/api';
import TorqueChart from '../components/TorqueChart';
import {
  Wrench,
  Activity,
  Clock,
  TrendingUp,
  AlertTriangle,
  CheckCircle,
  Calendar,
  Layers,
  Search,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  RotateCcw
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Brush
} from 'recharts';

export default function WrenchAnalysisPage({ wrenchId, onSelectWrench }) {
  const [wrenchesList, setWrenchesList] = useState([]);
  const [selectedId, setSelectedId] = useState(wrenchId || 'URYU_ST28_F016');
  const [selectedDate, setSelectedDate] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [wrenchData, setWrenchData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filterAborts, setFilterAborts] = useState(false);
  const [showLine, setShowLine] = useState(true);
  const [pulseStartIndex, setPulseStartIndex] = useState(0);
  const [pulseEndIndex, setPulseEndIndex] = useState(undefined);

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

  // Load detailed telemetry for selected tool & date
  useEffect(() => {
    if (!selectedId) return;
    setLoading(true);
    TngaApi.getWrenchDetail(selectedId, selectedDate)
      .then(res => {
        setWrenchData(res);
      })
      .catch(err => console.error('Failed to load telemetry:', err))
      .finally(() => setLoading(false));
  }, [selectedId, selectedDate]);

  const { wrench, analytics, tool_changes = [], recent_operations = [] } = wrenchData || {};
  const thresholdMax = wrench?.pulse_upper_limit ?? wrench?.default_pulse_threshold ?? 25;
  const thresholdMin = wrench?.pulse_lower_limit ?? wrench?.pulse_threshold_details?.pulse_lower_limit ?? 4;
  const chartData = analytics?.chartData || [];
  const dailyAverages = analytics?.dailyAverages || [];

  const displayedChartData = React.useMemo(() => {
    if (!filterAborts) return chartData;
    return chartData.filter(d => (d.pulse_count || 0) >= 4);
  }, [chartData, filterAborts]);

  const { mergedChartData, toolChangeMarkers } = React.useMemo(() => {
    const combined = displayedChartData.map(d => ({ ...d }));
    const markers = [];

    for (const tc of (tool_changes || [])) {
      const localTs = tc.local_timestamp || '';
      const markerTime =
        tc.time ||
        (localTs.length >= 19
          ? localTs.slice(11, 19)
          : new Date(tc.change_timestamp).toTimeString().slice(0, 8));
      const sortTs = localTs || `${selectedDate} ${markerTime}`;

      const exactExisting = combined.find(d => d.time === markerTime);
      if (exactExisting) {
        exactExisting.toolChangeEvent = tc;
      } else {
        combined.push({
          index: null,
          timestamp: sortTs,
          time: markerTime,
          pulse_count: null,
          torque: null,
          is_tool_change_marker: true,
          toolChangeEvent: tc
        });
      }
      markers.push({ ...tc, markerTime });
    }

    combined.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
    return { mergedChartData: combined, toolChangeMarkers: markers };
  }, [displayedChartData, tool_changes, selectedDate]);

  // Keep brush indices updated when mergedChartData changes
  useEffect(() => {
    if (mergedChartData && mergedChartData.length > 0) {
      setPulseStartIndex(0);
      setPulseEndIndex(mergedChartData.length - 1);
    } else {
      setPulseStartIndex(0);
      setPulseEndIndex(undefined);
    }
  }, [mergedChartData.length]);

  const handleZoomPulseIn = () => {
    const total = mergedChartData.length;
    if (total <= 6) return;
    const start = pulseStartIndex ?? 0;
    const end = pulseEndIndex ?? (total - 1);
    const span = end - start;
    if (span <= 6) return;
    const step = Math.max(2, Math.floor(span / 4));
    setPulseStartIndex(Math.min(start + step, end - 5));
    setPulseEndIndex(Math.max(end - step, start + 5));
  };

  const handleZoomPulseOut = () => {
    const total = mergedChartData.length;
    const start = pulseStartIndex ?? 0;
    const end = pulseEndIndex ?? (total - 1);
    const span = end - start;
    const step = Math.max(2, Math.floor(span / 2));
    setPulseStartIndex(Math.max(0, start - step));
    setPulseEndIndex(Math.min(total - 1, end + step));
  };

  const handleZoomPulsePreset = (count) => {
    const total = mergedChartData.length;
    if (!count || total <= count) {
      setPulseStartIndex(0);
      setPulseEndIndex(total - 1);
    } else {
      setPulseStartIndex(Math.max(0, total - count));
      setPulseEndIndex(total - 1);
    }
  };

  return (
    <div>
      {/* 1. Selector Bar */}
      <div className="card" style={{ marginBottom: '22px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px' }}>
          {/* Active Tool Selector */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 380px' }}>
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

          {/* Date Picker */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Calendar size={16} color="var(--accent-cyan)" />
            <span style={{ fontSize: '13px', color: 'var(--text-secondary)', fontWeight: 500 }}>
              Date:
            </span>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="form-input"
              style={{ width: '150px', padding: '6px 10px' }}
            />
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
              <span style={{ color: 'var(--text-muted)' }}>Serial No: </span>
              <strong style={{ fontFamily: 'monospace' }}>{wrench.tool_serial}</strong>
            </div>
            <div style={{ width: '1px', height: '14px', background: 'var(--border-color)' }} />
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Pulse Limits: </span>
              <strong style={{ color: '#b45309' }}>{thresholdMin} (Lower)</strong>
              <span style={{ color: 'var(--text-muted)' }}> – </span>
              <strong style={{ color: 'var(--accent-red-text)' }}>{thresholdMax} (Upper)</strong>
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
            {/* Average Pulse Count */}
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

            {/* Last Measured Pulse */}
            <div className="card">
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Latest Cycle Pulse
              </span>
              <div style={{
                fontSize: '32px',
                fontWeight: 800,
                color: (analytics?.lastPulse || 0) > thresholdMax ? 'var(--accent-red-text)' : 'var(--text-primary)',
                marginTop: '4px'
              }}>
                {analytics?.lastPulse || 0}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  pulses
                </span>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px' }}>
                {analytics?.totalCount > 0 && ((analytics?.lastPulse || 0) > thresholdMax || (analytics?.lastPulse || 0) < thresholdMin) ? (
                  <span style={{ color: 'var(--accent-red-text)', fontWeight: 600 }}>⚠️ Outside Pulse Limits!</span>
                ) : (
                  <span style={{ color: 'var(--accent-green-text)', fontWeight: 500 }}>✓ Within Safe Limits [{thresholdMin}–{thresholdMax}]</span>
                )}
              </div>
            </div>

            {/* Average Torque */}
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

            {/* Cycle Tightening Duration */}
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

          {/* 3. Raw Pulse Count Scatter Chart (Section 2.5 A) */}
          <div className="card" style={{ marginBottom: '22px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Activity size={18} color="var(--accent-blue)" />
                <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Individual Wrench Raw Pulse Count vs Time
                </h3>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', fontSize: '12px', flexWrap: 'wrap' }}>
                <span style={{ color: 'var(--accent-blue)', fontWeight: 600 }}>● OK Pulse</span>
                <span style={{ color: 'var(--accent-red-text)', fontWeight: 600 }}>● Limit Breach</span>
                <span style={{ color: 'var(--accent-red-text)' }}>--- Upper ({thresholdMax})</span>
                <span style={{ color: '#b45309' }}>--- Lower ({thresholdMin})</span>
                <span style={{ color: '#15803d', fontWeight: 600 }}>┆ Tool Change</span>
              </div>
            </div>

            {/* Interactive Zoom & Detail Controls Toolbar */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              padding: '8px 12px',
              background: 'var(--bg-subtle)',
              borderRadius: '8px',
              marginBottom: '14px',
              fontSize: '12px'
            }}>
              {/* Zoom Buttons Group */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <ZoomIn size={14} color="var(--accent-blue)" /> Zoom:
                </span>
                <button
                  type="button"
                  onClick={() => handleZoomPulsePreset(null)}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Show all cycles across entire shift"
                >
                  All ({displayedChartData.length})
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomPulsePreset(50)}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Zoom into the last 50 tightening operations"
                >
                  Last 50
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomPulsePreset(20)}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Zoom into the last 20 operations in close detail"
                >
                  Last 20
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomPulsePreset(10)}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Zoom into the last 10 operations for maximum resolution"
                >
                  Last 10 (Detail)
                </button>

                <span style={{ width: '1px', height: '18px', background: 'var(--border-color)', margin: '0 2px' }} />

                <button
                  type="button"
                  onClick={handleZoomPulseIn}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Zoom in step (+)"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  onClick={handleZoomPulseOut}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Zoom out step (-)"
                >
                  <ZoomOut size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomPulsePreset(null)}
                  className="btn btn-secondary"
                  style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
                  title="Reset zoom to 100%"
                >
                  <RotateCcw size={13} />
                </button>
              </div>

              {/* View Filters & Expand */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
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
              </div>
            </div>

            <div style={{ width: '100%', height: '340px' }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={mergedChartData} margin={{ top: 18, right: 30, left: 0, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="time" stroke="#94a3b8" fontSize={11} tickLine={false} dy={8} />
                  <YAxis
                    stroke="#94a3b8"
                    fontSize={11}
                    domain={[0, (dataMax) => Math.max(thresholdMax + 6, Math.ceil((dataMax || 30) * 1.15))]}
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
                              <div>Time: <strong>{d.time}</strong></div>
                              <div>Reason: <strong>{tc.change_type}</strong></div>
                              <div>Technician: <strong>{tc.technician_name}</strong></div>
                              <div>New Serial: <strong>{tc.replacement_tool_serial}</strong></div>
                            </div>
                          );
                        }
                        const isBreach = d.pulse_count > thresholdMax || d.pulse_count < thresholdMin;
                        return (
                          <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', fontSize: '12px' }}>
                            <div style={{ fontWeight: 700, marginBottom: '4px' }}>Cycle #{d.index} • Engine: {d.engine_number}</div>
                            <div>Pulse Count: <strong style={{ color: isBreach ? 'var(--accent-red-text)' : 'var(--accent-blue)' }}>{d.pulse_count}</strong> (Limits: {thresholdMin}–{thresholdMax})</div>
                            <div>Torque: <strong>{d.torque} N·m</strong> • Angle: <strong>{d.angle}°</strong></div>
                            <div>Time: <strong>{d.tightening_time}s</strong></div>
                            {d.toolChangeEvent && (
                              <div style={{ marginTop: '4px', color: '#15803d', fontWeight: 700 }}>
                                🔧 Tool Change at {d.time}: {d.toolChangeEvent.change_id}
                              </div>
                            )}
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <ReferenceLine
                    y={thresholdMax}
                    stroke="#ef4444"
                    strokeDasharray="5 5"
                    strokeWidth={1.8}
                    label={{ value: `Upper Limit: ${thresholdMax}`, fill: '#dc2626', fontSize: 11, fontWeight: 700, position: 'insideTopRight' }}
                  />
                  <ReferenceLine
                    y={thresholdMin}
                    stroke="#f59e0b"
                    strokeDasharray="5 5"
                    strokeWidth={1.8}
                    label={{ value: `Lower Limit: ${thresholdMin}`, fill: '#b45309', fontSize: 11, fontWeight: 700, position: 'insideBottomRight' }}
                  />
                  {toolChangeMarkers.map((tc, i) => (
                    <ReferenceLine
                      key={tc.change_id || i}
                      x={tc.markerTime}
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
                      const isBreach = payload.pulse_count > thresholdMax || payload.pulse_count < thresholdMin;
                      return <circle cx={cx} cy={cy} r={isBreach ? 5.5 : 3.5} fill={isBreach ? '#ef4444' : '#2563eb'} stroke="#ffffff" strokeWidth={1.5} />;
                    }}
                  />
                  <Brush
                    dataKey="time"
                    height={28}
                    stroke="#2563eb"
                    fill="#f8fafc"
                    startIndex={pulseStartIndex}
                    endIndex={pulseEndIndex}
                    onChange={(e) => {
                      if (e) {
                        setPulseStartIndex(e.startIndex);
                        setPulseEndIndex(e.endIndex);
                      }
                    }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>💡 <em>Drag the slider handles at the bottom of the graph to zoom into any time period. Drag the window to pan.</em></span>
              <span>
                {displayedChartData.length > 0
                  ? `Showing cycles ${pulseStartIndex + 1} to ${(pulseEndIndex !== undefined ? pulseEndIndex : mergedChartData.length - 1) + 1} of ${displayedChartData.length}`
                  : toolChangeMarkers.length > 0
                    ? `${toolChangeMarkers.length} tool change marker(s) logged on ${selectedDate}`
                    : 'No cycles recorded for selected date'}
              </span>
            </div>
          </div>

          {/* 3B. Torque vs Time Graph (Section 2.5 E) */}
          <TorqueChart
            chartData={mergedChartData}
            toolChangeMarkers={toolChangeMarkers}
            toolName={wrench?.tool_name || ''}
            targetTorque={wrench?.approved_torque_target ?? 0}
            torqueMin={wrench?.approved_torque_min ?? 0}
            torqueMax={wrench?.approved_torque_max ?? 0}
          />

          {/* 4. Daily Average Pulse Count Summary (Section 2.5 C) */}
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

          {/* 5. Recent Operation Table (Section 2.4) */}
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                Recent Tightening Operations (Source Traceability)
              </h3>
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Showing latest 15 operations</span>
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
                {recent_operations.map((op, idx) => (
                  <tr key={idx}>
                    <td>{op.timestamp}</td>
                    <td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{op.engine_number}</td>
                    <td>{op.work_no}</td>
                    <td>
                      <strong style={{ color: op.pulse_count > thresholdMax ? '#dc2626' : 'var(--text-primary)' }}>
                        {op.pulse_count} {op.pulse_count > thresholdMax && '⚠️'}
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
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
