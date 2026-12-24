import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Wrench,
  Layers,
  ArrowRight,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  WifiOff,
  ChevronDown,
  Filter
} from 'lucide-react';

const ALL_BRANDS = ['URYU', 'YOKOTA'];

export default function HomePage({ overview, onNavigateTab, onSelectWrench }) {
  const {
    assembly_layouts = [],
    recent_alerts = [],
    kpi
  } = overview || {};

  // Multi-select brand filter: default ALL (both URYU and YOKOTA selected)
  const [selectedBrands, setSelectedBrands] = useState(ALL_BRANDS);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const isAllSelected = selectedBrands.length === ALL_BRANDS.length;

  const toggleAll = () => {
    setSelectedBrands(ALL_BRANDS);
  };

  const toggleBrand = (brand) => {
    setSelectedBrands(prev => {
      const hasBrand = prev.includes(brand);
      if (hasBrand) {
        const next = prev.filter(b => b !== brand);
        // Never allow empty selection — revert cleanly to ALL
        return next.length === 0 ? ALL_BRANDS : next;
      }
      return [...prev, brand];
    });
  };

  const brandSet = useMemo(
    () => new Set(selectedBrands.map(b => b.toUpperCase())),
    [selectedBrands]
  );

  // Filter assemblies & recompute per-assembly status counts from the exact same tool objects
  const filteredLayouts = useMemo(() => {
    return assembly_layouts.map(assy => {
      const tools = (assy.tools || []).filter(t =>
        brandSet.has(String(t.brand || 'URYU').toUpperCase())
      );
      let green = 0;
      let yellow = 0;
      let red = 0;
      let offline = 0;

      for (const tool of tools) {
        if (tool.status_color === 'GREY') offline++;
        else if (tool.status_color === 'RED') red++;
        else if (tool.status_color === 'YELLOW') yellow++;
        else green++;
      }

      return {
        ...assy,
        tools,
        tool_count: tools.length,
        green_count: green,
        yellow_count: yellow,
        red_count: red,
        offline_count: offline
      };
    });
  }, [assembly_layouts, brandSet]);

  // Compute the 5 KPI counts strictly from filteredLayouts so KPI counts & tool colors always match
  const counts = useMemo(() => {
    let total = 0;
    let ok = 0;
    let warning = 0;
    let critical = 0;
    let offline = 0;
    for (const assy of filteredLayouts) {
      total += assy.tool_count;
      ok += assy.green_count;
      warning += assy.yellow_count;
      critical += assy.red_count;
      offline += assy.offline_count;
    }
    return { total, ok, warning, critical, offline };
  }, [filteredLayouts]);

  const filteredAlerts = useMemo(() => {
    return recent_alerts.filter(alt => {
      const brand = String(
        alt.brand || (String(alt.wrench_id || '').startsWith('YOKOTA') ? 'YOKOTA' : 'URYU')
      ).toUpperCase();
      return brandSet.has(brand);
    }).slice(0, 5);
  }, [recent_alerts, brandSet]);

  const dropdownLabel = isAllSelected
    ? `ALL (${counts.total})`
    : `${selectedBrands.join(', ')} (${counts.total})`;

  const getSquareClass = (color) => {
    if (color === 'RED') return 'tool-square tool-square-red';
    if (color === 'YELLOW') return 'tool-square tool-square-yellow';
    if (color === 'GREY') return 'tool-square tool-square-grey';
    return 'tool-square tool-square-green';
  };

  const hasSuccessfulPullToday = Boolean(kpi?.has_successful_pull_today);

  return (
    <div>
      {/* 1. Header Row with Multi-Select Brand Filter Dropdown (Top-Right) */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px',
        marginBottom: '16px'
      }}>
        <div>
          <h2 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-primary)' }}>
            Plant Tool Overview
          </h2>
          <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
            {hasSuccessfulPullToday
              ? 'Live tool health based on today’s data pull and per-tool Warning / Critical / Consecutive (N) limits.'
              : 'Awaiting today’s first successful data pull. Offline status activates automatically after pull completes.'}
          </p>
        </div>

        <div className="brand-dropdown-wrap" ref={dropdownRef}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setDropdownOpen(prev => !prev)}
            style={{
              minWidth: '175px',
              justifyContent: 'space-between',
              fontWeight: 600,
              borderColor: dropdownOpen ? 'var(--accent-blue)' : 'var(--border-color)'
            }}
            aria-expanded={dropdownOpen}
            aria-haspopup="listbox"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
              <Filter size={14} color="var(--accent-blue)" />
              <span>{dropdownLabel}</span>
            </span>
            <ChevronDown size={15} style={{ transform: dropdownOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
          </button>

          {dropdownOpen && (
            <div className="brand-dropdown-menu" role="listbox" aria-multiselectable="true">
              <button
                type="button"
                className="brand-dropdown-option"
                onClick={toggleAll}
              >
                <input
                  type="checkbox"
                  checked={isAllSelected}
                  readOnly
                  style={{ accentColor: 'var(--accent-blue)', width: '15px', height: '15px', cursor: 'pointer' }}
                />
                <span>ALL</span>
              </button>

              <div style={{ height: '1px', background: 'var(--border-color)', margin: '4px 6px' }} />

              {ALL_BRANDS.map(brand => (
                <button
                  key={brand}
                  type="button"
                  className="brand-dropdown-option"
                  onClick={() => toggleBrand(brand)}
                >
                  <input
                    type="checkbox"
                    checked={selectedBrands.includes(brand)}
                    readOnly
                    style={{ accentColor: 'var(--accent-blue)', width: '15px', height: '15px', cursor: 'pointer' }}
                  />
                  <span>{brand}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. Five KPI Cards in a Single Row */}
      <div className="home-kpi-row-5">
        {/* TOTAL */}
        <div className="card" style={{ borderLeft: '4px solid #2563eb', padding: '18px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Total
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: '#1d4ed8', marginTop: '4px' }}>
                {counts.total}
              </div>
            </div>
            <div style={{ padding: '9px', borderRadius: '10px', background: '#eff6ff', color: '#2563eb' }}>
              <Wrench size={18} />
            </div>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            Selected tools
          </div>
        </div>

        {/* OK */}
        <div className="card" style={{ borderLeft: '4px solid #10b981', padding: '18px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                OK
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: '#047857', marginTop: '4px' }}>
                {counts.ok}
              </div>
            </div>
            <div style={{ padding: '9px', borderRadius: '10px', background: '#ecfdf5', color: '#059669' }}>
              <CheckCircle2 size={18} />
            </div>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            Normal pulse readings
          </div>
        </div>

        {/* WARNING */}
        <div className="card" style={{ borderLeft: '4px solid #eab308', padding: '18px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Warning
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: '#b45309', marginTop: '4px' }}>
                {counts.warning}
              </div>
            </div>
            <div style={{ padding: '9px', borderRadius: '10px', background: '#fefce8', color: '#ca8a04' }}>
              <AlertTriangle size={18} />
            </div>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            Warning limit × N consecutive
          </div>
        </div>

        {/* CRITICAL */}
        <div className="card" style={{ borderLeft: '4px solid #ef4444', padding: '18px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Critical
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: '#b91c1c', marginTop: '4px' }}>
                {counts.critical}
              </div>
            </div>
            <div style={{ padding: '9px', borderRadius: '10px', background: '#fef2f2', color: '#dc2626' }}>
              <ShieldAlert size={18} />
            </div>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            Critical limit × N consecutive
          </div>
        </div>

        {/* OFFLINE */}
        <div className="card" style={{ borderLeft: '4px solid #64748b', padding: '18px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Offline
              </span>
              <div style={{ fontSize: '32px', fontWeight: 800, color: '#475569', marginTop: '4px' }}>
                {counts.offline}
              </div>
            </div>
            <div style={{ padding: '9px', borderRadius: '10px', background: '#f1f5f9', color: '#475569' }}>
              <WifiOff size={18} />
            </div>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            No data received today
          </div>
        </div>
      </div>

      {/* 3. Plant Tool Summary (Assembly 1, 2 & 3) */}
      <div className="card" style={{ marginBottom: '22px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers size={18} color="var(--accent-blue)" />
            <div>
              <h3 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                Plant Tool Summary
              </h3>
              <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Click any tool box to open Wrench Analysis. Hover to see the full tool name and limits.
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', fontSize: '12px', fontWeight: 600 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#065f46' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#ecfdf5', border: '1.5px solid #34d399' }} />
              Normal
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#854d0e' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#fefce8', border: '1.5px solid #eab308' }} />
              Warning
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#991b1b' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#fef2f2', border: '1.5px solid #ef4444' }} />
              Critical
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#475569' }}>
              <span style={{ width: '12px', height: '12px', borderRadius: '3px', background: '#f1f5f9', border: '1.5px solid #94a3b8' }} />
              Offline
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {filteredLayouts.map(assy => (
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
                  {assy.offline_count > 0 && (
                    <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '6px', background: '#e2e8f0', color: '#475569' }}>
                      {assy.offline_count} Offline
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

              {assy.tools.length === 0 ? (
                <div style={{ fontSize: '12px', color: 'var(--text-muted)', padding: '10px 4px' }}>
                  No tools match the selected brand filter in {assy.name}.
                </div>
              ) : (
                <div className="tool-square-grid">
                  {assy.tools.map(tool => {
                    const reqCount = tool.consecutive_limit ?? tool.consecutive_required ?? 5;
                    const statusLabel =
                      tool.status_color === 'RED'
                        ? `CRITICAL (${tool.consecutive_critical_breaches ?? tool.consecutive_breaches}× > ${tool.critical_limit})`
                        : tool.status_color === 'YELLOW'
                          ? `WARNING (${tool.consecutive_warning_breaches ?? tool.consecutive_breaches}× > ${tool.warning_limit})`
                          : tool.status_color === 'GREY'
                            ? 'OFFLINE (No data received today)'
                            : 'NORMAL';
                    const tooltipText = [
                      `${tool.tool_name} (${tool.brand})`,
                      `Station: ${tool.station} • ${tool.sub_assembly_name}`,
                      `Warning Limit: ${tool.warning_limit} • Critical Limit: ${tool.critical_limit} • Consecutive (N): ${reqCount}`,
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
                        <span className="tool-square-label">{tool.tool_name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 4. Active Priority Alerts Panel */}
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
          {filteredAlerts.length === 0 ? (
            <div style={{
              padding: '28px 20px',
              textAlign: 'center',
              borderRadius: '8px',
              background: 'var(--bg-subtle)',
              color: 'var(--text-muted)',
              fontSize: '13px'
            }}>
              No active priority alerts{!isAllSelected ? ` for ${selectedBrands.join(', ')}` : ''}. Real consecutive limit breaches will appear here after live ingestion.
            </div>
          ) : filteredAlerts.map(alt => (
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
