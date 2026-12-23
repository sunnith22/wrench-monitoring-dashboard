import React from 'react';
import {
  Wrench,
  Layers,
  ArrowRight,
  ShieldAlert
} from 'lucide-react';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from 'recharts';

export default function HomePage({ overview, onNavigateTab, onSelectWrench }) {
  const {
    kpi,
    judgement_donut = [],
    assembly_layouts = [],
    recent_alerts = []
  } = overview || {};

  const totalWrenches = kpi?.total_registered_wrenches ?? 0;
  const uryuCount = kpi?.uryu_count ?? 0;
  const yokotaCount = kpi?.yokota_count ?? 0;
  const totalOps = kpi?.total_operations ?? 0;
  const okCount = kpi?.ok_count ?? 0;
  const ngCount = kpi?.ng_count ?? 0;
  const okPct = kpi?.ok_percentage ?? 0;
  const ngPct = kpi?.ng_percentage ?? 0;
  const openAlerts = kpi?.open_alerts ?? 0;
  const ackAlerts = kpi?.acknowledged_alerts ?? 0;
  const greenTools = kpi?.green_tools ?? totalWrenches;
  const yellowTools = kpi?.yellow_tools ?? 0;
  const redTools = kpi?.red_tools ?? 0;
  const consecutiveReq = kpi?.consecutive_required ?? 5;

  const activePieData = judgement_donut.filter(d => Number(d?.value || 0) > 0);
  const hasPieData = (okCount + ngCount) > 0 && activePieData.length > 0;

  const getSquareClass = (color) => {
    if (color === 'RED') return 'tool-square tool-square-red';
    if (color === 'YELLOW') return 'tool-square tool-square-yellow';
    return 'tool-square tool-square-green';
  };

  return (
    <div>
      {/* 1. Top Row: Total Plant Wrenches + Active Open Alerts + Production Judgement Summary Pie Chart */}
      <div className="home-top-row">
        {/* Total Plant Wrenches KPI */}
        <div className="card" style={{ borderLeft: '4px solid var(--accent-blue)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Total Plant Wrenches
              </span>
              <div style={{ fontSize: '34px', fontWeight: 800, color: 'var(--text-primary)', marginTop: '6px' }}>
                {totalWrenches}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  active tools
                </span>
              </div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: 'var(--accent-blue-light)', color: 'var(--accent-blue)' }}>
              <Wrench size={20} />
            </div>
          </div>

          <div style={{ marginTop: '14px' }}>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
              {uryuCount} URYU + {yokotaCount} Yokota Impact Wrenches
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '11px', fontWeight: 700 }}>
              <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0' }}>
                {greenTools} OK
              </span>
              <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#fefce8', color: '#854d0e', border: '1px solid #fde047' }}>
                {yellowTools} Warning (≥{consecutiveReq})
              </span>
              <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#fef2f2', color: '#991b1b', border: '1px solid #fca5a5' }}>
                {redTools} Critical (≥{consecutiveReq})
              </span>
            </div>
          </div>
        </div>

        {/* Active Open Alerts KPI */}
        <div className="card" style={{ borderLeft: '4px solid #f59e0b', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Active Open Alerts
              </span>
              <div style={{ fontSize: '34px', fontWeight: 800, color: '#b45309', marginTop: '6px' }}>
                {openAlerts}
                <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-muted)', marginLeft: '6px' }}>
                  requiring action
                </span>
              </div>
            </div>
            <div style={{ padding: '10px', borderRadius: '10px', background: 'var(--accent-amber-light)', color: 'var(--accent-amber-text)' }}>
              <ShieldAlert size={20} />
            </div>
          </div>

          <div style={{ marginTop: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '12px', color: 'var(--text-secondary)' }}>
            <span>Acknowledged: <strong>{ackAlerts}</strong></span>
            <button
              type="button"
              onClick={() => onNavigateTab('alerts')}
              style={{ background: 'none', border: 'none', color: 'var(--accent-blue)', fontWeight: 600, fontSize: '12px', cursor: 'pointer' }}
            >
              Open Tracker →
            </button>
          </div>
        </div>

        {/* Production Judgement Summary Pie Chart Beside KPI Cards */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
            <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Production Judgement Summary (OK vs NG)
            </h3>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              Shift Total: {totalOps} Tightenings
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', height: '140px', gap: '14px' }}>
            <div style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {hasPieData ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={activePieData}
                      innerRadius={0}
                      outerRadius={58}
                      paddingAngle={activePieData.length > 1 ? 2 : 0}
                      dataKey="value"
                    >
                      {activePieData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val, name, item) => [`${val} cycles (${item.payload.percentage}%)`, name]}
                      contentStyle={{ background: '#ffffff', borderRadius: '8px', border: '1px solid var(--border-color)' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                  <div style={{
                    width: '108px',
                    height: '108px',
                    borderRadius: '50%',
                    border: '12px solid var(--bg-subtle)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}>
                    <span style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-primary)' }}>0</span>
                    <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>No Data Yet</span>
                  </div>
                </div>
              )}
            </div>

            <div style={{ width: '175px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#10b981' }} />
                  <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>OK Tightening</span>
                </div>
                <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--accent-green-text)', marginLeft: '18px' }}>
                  {okCount} ({okPct}%)
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#ef4444' }} />
                  <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>NG Deviation</span>
                </div>
                <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--accent-red-text)', marginLeft: '18px' }}>
                  {ngCount} ({ngPct}%)
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Shop-Floor Layout Box: All Tools as Green/Yellow/Red Squares Grouped by Assembly 1, 2, 3 */}
      <div className="card" style={{ marginBottom: '22px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers size={18} color="var(--accent-blue)" />
            <div>
              <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                Plant Tool Status Layout (Assembly 1, 2 &amp; 3)
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Click any tool square to open Wrench Analysis. Hover for station, folder, latest pulse &amp; limits.
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', fontSize: '12px', fontWeight: 600 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#065f46' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#ecfdf5', border: '1.5px solid #34d399' }} />
              Green: Normal
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#854d0e' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#fefce8', border: '1.5px solid #eab308' }} />
              Yellow: ≥{consecutiveReq}× Above Warning Limit
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#991b1b' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#fef2f2', border: '1.5px solid #ef4444' }} />
              Red: ≥{consecutiveReq}× Above Critical Limit
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {assembly_layouts.map(assy => (
            <div
              key={assy.id}
              style={{
                padding: '14px 16px',
                borderRadius: '10px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-main)'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                  <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--text-primary)' }}>
                    {assy.name}
                  </h4>
                  <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', background: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}>
                    {assy.tool_count} Tools
                  </span>
                  {assy.red_count > 0 && (
                    <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', background: '#fee2e2', color: '#991b1b' }}>
                      {assy.red_count} Critical
                    </span>
                  )}
                  {assy.yellow_count > 0 && (
                    <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', background: '#fef9c3', color: '#854d0e' }}>
                      {assy.yellow_count} Warning
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onNavigateTab(assy.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: 'none',
                    border: 'none',
                    color: 'var(--accent-blue)',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  <span>Open {assy.name}</span>
                  <ArrowRight size={13} />
                </button>
              </div>

              <div className="tool-square-grid">
                {(assy.tools || []).map(tool => {
                  const reqCount = tool.consecutive_required ?? consecutiveReq;
                  const statusLabel =
                    tool.status_color === 'RED'
                      ? `CRITICAL (${tool.consecutive_critical_breaches ?? tool.consecutive_breaches}× > ${tool.critical_limit})`
                      : tool.status_color === 'YELLOW'
                        ? `WARNING (${tool.consecutive_warning_breaches ?? tool.consecutive_breaches}× > ${tool.warning_limit})`
                        : 'NORMAL';
                  const tooltipText = [
                    `${tool.tool_name} (${tool.brand})`,
                    `ID: ${tool.wrench_id}`,
                    `Station: ${tool.station} • Folder: F${tool.folder} • ${tool.sub_assembly_name}`,
                    `Warning Limit: ${tool.warning_limit} • Critical Limit: ${tool.critical_limit} pulses`,
                    `Trigger Count: ${reqCount} consecutive cycles`,
                    `Latest Pulse: ${tool.last_pulse !== null ? tool.last_pulse : 'No data today'}`,
                    `Status: ${statusLabel}`
                  ].join('\n');

                  return (
                    <button
                      key={tool.wrench_id}
                      type="button"
                      className={getSquareClass(tool.status_color)}
                      title={tooltipText}
                      onClick={() => {
                        if (onSelectWrench) onSelectWrench(tool.wrench_id);
                        onNavigateTab('wrench-analysis');
                      }}
                    >
                      {(tool.status_color === 'YELLOW' || tool.status_color === 'RED') && tool.consecutive_breaches > 0 && (
                        <span style={{
                          position: 'absolute',
                          top: '2px',
                          right: '3px',
                          fontSize: '9px',
                          fontWeight: 800,
                          lineHeight: 1
                        }}>
                          {tool.consecutive_breaches}x
                        </span>
                      )}
                      <span style={{ fontSize: '11px', fontWeight: 800, fontFamily: 'monospace', lineHeight: 1.15 }}>
                        F{tool.folder}
                      </span>
                      <span style={{ fontSize: '9px', fontWeight: 600, opacity: 0.85, maxWidth: '56px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: '2px' }}>
                        ST{tool.station}
                      </span>
                      <span style={{ fontSize: '8px', fontWeight: 700, opacity: 0.75, marginTop: '1px' }}>
                        {tool.last_pulse !== null ? `${tool.last_pulse}p` : tool.line_code}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Active Priority Alerts Tab/Panel (Bottom) */}
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldAlert size={18} color="var(--accent-red)" />
            <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Active Priority Alerts
            </h3>
          </div>
          <button onClick={() => onNavigateTab('alerts')} className="btn btn-secondary" style={{ padding: '4px 10px', fontSize: '12px' }}>
            View All Alerts
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {recent_alerts.length === 0 ? (
            <div style={{
              padding: '28px 20px',
              textAlign: 'center',
              borderRadius: '8px',
              background: 'var(--bg-subtle)',
              color: 'var(--text-muted)',
              fontSize: '13px'
            }}>
              No active priority alerts. Real consecutive limit breaches will appear here after live ingestion.
            </div>
          ) : recent_alerts.map(alt => (
            <div
              key={alt.alert_id}
              style={{
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: alt.severity === 'CRITICAL' ? 'var(--accent-red-light)' : 'var(--accent-amber-light)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap'
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '2px 6px',
                    borderRadius: '4px',
                    background: alt.severity === 'CRITICAL' ? '#ef4444' : '#f59e0b',
                    color: '#ffffff'
                  }}>
                    {alt.severity}
                  </span>
                  <strong style={{ fontSize: '13px', color: 'var(--text-primary)' }}>
                    {alt.tool_name}
                  </strong>
                  <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                    ({alt.assembly_name} • {alt.sub_assembly_name})
                  </span>
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Measured: <strong style={{ color: alt.severity === 'CRITICAL' ? 'var(--accent-red-text)' : '#b45309' }}>{alt.observed_value} pulses</strong> (Limit: {alt.threshold_limit}) • Engine: {alt.engine_number}
                </div>
              </div>

              <button
                onClick={() => {
                  if (onSelectWrench) onSelectWrench(alt.wrench_id);
                  onNavigateTab('wrench-analysis');
                }}
                className="btn btn-secondary"
                style={{ fontSize: '12px', padding: '6px 10px' }}
              >
                Analyze Wrench
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
