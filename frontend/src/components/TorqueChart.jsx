import React, { useState, useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine
} from 'recharts';
import { Gauge } from 'lucide-react';
import { useChartViewport } from '../hooks/useChartViewport';
import { ChartToolbar, ChartHorizontalSlider } from './ChartViewportControls';

function formatAxisTick(val) {
  const s = String(val || '');
  const idx = s.indexOf('__');
  return idx >= 0 ? s.slice(idx + 2) : s;
}

export default function TorqueChart({
  chartData = [],
  toolChangeMarkers = [],
  toolName = '',
  targetTorque = 20.0,
  torqueMin = 17.0,
  torqueMax = 23.0,
  resetToken = '',
  emptyMessage = 'No torque cycles recorded for selection'
}) {
  const [showLine, setShowLine] = useState(true);
  const viewport = useChartViewport(chartData, 100, resetToken);

  const visibleAxisKeys = useMemo(
    () => new Set(viewport.visibleData.map(d => d.axis_key)),
    [viewport.visibleData]
  );

  const visibleToolChangeMarkers = useMemo(
    () => toolChangeMarkers.filter(tc => tc.markerAxisKey && visibleAxisKeys.has(tc.markerAxisKey)),
    [toolChangeMarkers, visibleAxisKeys]
  );

  const torqueValues = viewport.visibleData
    .map(d => parseFloat(d.torque))
    .filter(val => !isNaN(val) && val > 0);

  const target = Number(targetTorque || 20.0);
  const minVal = Number(torqueMin || (target * 0.85).toFixed(1));
  const maxVal = Number(torqueMax || (target * 1.15).toFixed(1));

  const CustomDot = (props) => {
    const { cx, cy, payload } = props;
    if (!cx || !cy || payload.is_tool_change_marker || payload.torque === null || payload.torque === undefined) return null;

    const t = parseFloat(payload.torque);
    const isOut = t < minVal || t > maxVal;

    return (
      <circle
        cx={cx}
        cy={cy}
        r={isOut ? 5.5 : 3.5}
        fill={isOut ? '#ef4444' : '#0284c7'}
        stroke="#ffffff"
        strokeWidth={1.5}
      />
    );
  };

  const CustomTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      if (data.is_tool_change_marker && data.toolChangeEvent) {
        const tc = data.toolChangeEvent;
        return (
          <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: '8px', padding: '10px 14px', boxShadow: 'var(--shadow-md)', fontSize: '12px' }}>
            <div style={{ fontWeight: 800, color: '#15803d', marginBottom: '4px' }}>🔧 Tool Change Recorded ({tc.change_id})</div>
            <div>Timestamp: <strong>{data.timestamp || data.time}</strong></div>
            <div>Technician: <strong>{tc.technician_name}</strong></div>
            <div>New Serial: <strong>{tc.replacement_tool_serial}</strong></div>
          </div>
        );
      }
      const t = parseFloat(data.torque);
      const isOut = t < minVal || t > maxVal;

      return (
        <div style={{
          background: '#ffffff',
          border: `1px solid ${isOut ? 'var(--accent-red-border)' : 'var(--border-color)'}`,
          borderRadius: '8px',
          padding: '12px 14px',
          boxShadow: 'var(--shadow-md)',
          fontSize: '12px'
        }}>
          <div style={{
            fontWeight: 700,
            color: 'var(--text-primary)',
            marginBottom: '6px',
            borderBottom: '1px solid var(--border-color)',
            paddingBottom: '4px'
          }}>
            Cycle #{data.index} • Engine: {data.engine_number}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
              <span style={{ color: 'var(--text-muted)' }}>Measured Torque:</span>
              <strong style={{ color: isOut ? '#dc2626' : '#0284c7', fontSize: '13px' }}>
                {data.torque} N·m {isOut && '⚠️ (LIMIT BREACH)'}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
              <span style={{ color: 'var(--text-muted)' }}>Target Torque:</span>
              <strong style={{ color: '#047857' }}>{target} N·m</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
              <span style={{ color: 'var(--text-muted)' }}>Tolerance Range:</span>
              <span style={{ color: 'var(--text-secondary)' }}>[{minVal} – {maxVal} N·m]</span>
            </div>
            {data.angle && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
                <span style={{ color: 'var(--text-muted)' }}>Angle:</span>
                <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{data.angle}°</span>
              </div>
            )}
            {data.tightening_time && (
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
                <span style={{ color: 'var(--text-muted)' }}>Tightening Time:</span>
                <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{data.tightening_time}s</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '20px' }}>
              <span style={{ color: 'var(--text-muted)' }}>Timestamp:</span>
              <span style={{ color: 'var(--text-secondary)' }}>{data.timestamp || data.time}</span>
            </div>
          </div>
        </div>
      );
    }
    return null;
  };

  const maxDataTorque = torqueValues.length > 0 ? Math.max(...torqueValues) : target;
  const minDataTorque = torqueValues.length > 0 ? Math.min(...torqueValues) : target;
  const yDomainMax = Math.max(maxVal + 3, maxDataTorque + 2);
  const yDomainMin = Math.max(0, Math.floor(Math.min(minVal - 3, minDataTorque)));

  return (
    <div className="card" style={{ marginBottom: '22px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Gauge size={18} color="var(--accent-cyan)" />
          <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
            Torque vs. Time Graph (Per Cycle)
          </h3>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            • {toolName}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#0284c7' }} />
            <span style={{ color: 'var(--text-secondary)' }}>Measured Torque</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '16px', height: '2px', background: '#10b981' }} />
            <span style={{ color: '#047857', fontWeight: 600 }}>Target ({target} N·m)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '16px', height: '2px', background: '#ef4444', borderTop: '2px dashed #ef4444' }} />
            <span style={{ color: 'var(--accent-red-text)' }}>Max ({maxVal} N·m)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ width: '16px', height: '2px', background: '#f59e0b', borderTop: '2px dashed #f59e0b' }} />
            <span style={{ color: '#b45309' }}>Min ({minVal} N·m)</span>
          </div>
        </div>
      </div>

      <ChartToolbar
        total={viewport.total}
        windowSize={viewport.windowSize}
        defaultWindow={100}
        onPreset={viewport.applyPreset}
        onZoomIn={viewport.zoomIn}
        onZoomOut={viewport.zoomOut}
        accentColor="var(--accent-cyan)"
        rightActions={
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
          >
            {showLine ? 'Continuous Line' : 'Points Only'}
          </button>
        }
      />

      <div
        ref={viewport.containerRef}
        {...viewport.chartHandlers}
        style={{
          width: '100%',
          height: '330px',
          overflowX: viewport.isWideExpanded ? 'auto' : 'hidden',
          overflowY: 'hidden',
          cursor: viewport.canSlide ? 'grab' : 'default',
          userSelect: 'none'
        }}
      >
        <div style={{
          width: viewport.isWideExpanded ? `${Math.min(viewport.visibleData.length * 14, 14000)}px` : '100%',
          height: '100%'
        }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={viewport.visibleData} margin={{ top: 14, right: 30, left: 0, bottom: 10 }}>
              <defs>
                <linearGradient id="tngaTorqueGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0284c7" stopOpacity={0.2} />
                  <stop offset="95%" stopColor="#0284c7" stopOpacity={0.01} />
                </linearGradient>
              </defs>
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
                domain={[yDomainMin, yDomainMax]}
                tickLine={false}
                dx={-4}
                label={{ value: 'Torque (N·m)', angle: -90, position: 'insideLeft', fill: '#64748b', fontSize: 11 }}
              />
              <Tooltip content={<CustomTooltip />} />

              <ReferenceLine
                y={target}
                stroke="#10b981"
                strokeWidth={1.8}
                label={{
                  value: `Target: ${target} N·m`,
                  fill: '#047857',
                  position: 'insideTopLeft',
                  fontSize: 11,
                  fontWeight: 700
                }}
              />

              <ReferenceLine
                y={maxVal}
                stroke="#ef4444"
                strokeDasharray="4 4"
                strokeWidth={1.5}
                label={{
                  value: `Max: ${maxVal} N·m`,
                  fill: '#dc2626',
                  position: 'top',
                  fontSize: 11,
                  fontWeight: 700
                }}
              />

              <ReferenceLine
                y={minVal}
                stroke="#f59e0b"
                strokeDasharray="4 4"
                strokeWidth={1.5}
                label={{
                  value: `Min: ${minVal} N·m`,
                  fill: '#b45309',
                  position: 'bottom',
                  fontSize: 11,
                  fontWeight: 700
                }}
              />

              {visibleToolChangeMarkers.map((tc, i) => (
                <ReferenceLine
                  key={tc.change_id || i}
                  x={tc.markerAxisKey}
                  stroke="#16a34a"
                  strokeWidth={2.2}
                  strokeDasharray="4 4"
                  ifOverflow="extendDomain"
                  label={{
                    value: `Tool Change (${tc.markerTime})`,
                    fill: '#15803d',
                    position: 'top',
                    fontSize: 11,
                    fontWeight: 700
                  }}
                />
              ))}

              {showLine && (
                <Area
                  type="monotone"
                  dataKey="torque"
                  stroke="none"
                  connectNulls={true}
                  isAnimationActive={false}
                  fill="url(#tngaTorqueGrad)"
                />
              )}

              <Line
                type="monotone"
                dataKey="torque"
                stroke={showLine ? "#0284c7" : "transparent"}
                strokeWidth={showLine ? 2 : 0}
                connectNulls={true}
                isAnimationActive={false}
                dot={<CustomDot />}
                activeDot={{ r: 7, stroke: '#ffffff', strokeWidth: 2, fill: '#0284c7' }}
                name="Measured Torque"
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      <ChartHorizontalSlider
        viewport={viewport}
        visibleData={viewport.visibleData}
        emptyMessage={emptyMessage}
      />
    </div>
  );
}
