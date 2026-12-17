import React from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';

export function ChartToolbar({
  total,
  windowSize,
  defaultWindow = 100,
  onPreset,
  onZoomIn,
  onZoomOut,
  accentColor = 'var(--accent-blue)',
  rightActions = null
}) {
  const isPresetActive = (count) => {
    if (!count) return windowSize >= total && total > 0;
    const expected = Math.min(count, total);
    return total > 0 && Math.abs(windowSize - expected) <= 2;
  };

  return (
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
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
          <ZoomIn size={14} color={accentColor} /> Window:
        </span>
        {[
          { count: defaultWindow, label: `Last ${defaultWindow} (Default)` },
          { count: 50, label: 'Last 50' },
          { count: 20, label: 'Last 20' },
          { count: 10, label: 'Last 10' },
          { count: null, label: `All (${total})` }
        ].map(preset => {
          const active = isPresetActive(preset.count);
          return (
            <button
              key={preset.label}
              type="button"
              onClick={() => onPreset(preset.count)}
              className="btn btn-secondary"
              style={{
                padding: '3px 8px',
                fontSize: '11px',
                height: '26px',
                borderColor: active ? accentColor : undefined,
                background: active ? 'var(--accent-blue-light)' : undefined,
                color: active ? accentColor : undefined,
                fontWeight: active ? 700 : 500
              }}
            >
              {preset.label}
            </button>
          );
        })}

        <span style={{ width: '1px', height: '18px', background: 'var(--border-color)', margin: '0 2px' }} />

        <button
          type="button"
          onClick={onZoomIn}
          className="btn btn-secondary"
          style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
          title="Zoom in (+)"
        >
          <ZoomIn size={13} />
        </button>
        <button
          type="button"
          onClick={onZoomOut}
          className="btn btn-secondary"
          style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
          title="Zoom out (-)"
        >
          <ZoomOut size={13} />
        </button>
        <button
          type="button"
          onClick={() => onPreset(defaultWindow)}
          className="btn btn-secondary"
          style={{ padding: '3px 8px', fontSize: '11px', height: '26px' }}
          title={`Reset view to last ${defaultWindow} cycles`}
        >
          <RotateCcw size={13} />
        </button>
      </div>

      {rightActions && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {rightActions}
        </div>
      )}
    </div>
  );
}

export function ChartHorizontalSlider({
  viewport,
  visibleData = [],
  emptyMessage = 'No cycles recorded for selection'
}) {
  const {
    total,
    startIndex,
    endIndex,
    maxStart,
    canSlide,
    isWideExpanded,
    stepAmount,
    slideToStart,
    slideBy
  } = viewport;

  const firstTs = visibleData.length > 0 ? (visibleData[0].timestamp || visibleData[0].time) : '';
  const lastTs = visibleData.length > 0 ? (visibleData[visibleData.length - 1].timestamp || visibleData[visibleData.length - 1].time) : '';

  return (
    <div style={{
      marginTop: '10px',
      padding: '10px 12px',
      background: '#f8fafc',
      borderRadius: '8px',
      border: '1px solid var(--border-color)'
    }}>
      {canSlide ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
          <button
            type="button"
            onClick={() => slideToStart(0)}
            disabled={startIndex <= 0}
            className="btn btn-secondary"
            style={{ padding: '3px 7px', height: '26px' }}
            title="Jump to oldest stored cycle"
          >
            <ChevronsLeft size={14} />
          </button>
          <button
            type="button"
            onClick={() => slideBy(-stepAmount)}
            disabled={startIndex <= 0}
            className="btn btn-secondary"
            style={{ padding: '3px 7px', height: '26px' }}
            title="Slide left (older)"
          >
            <ChevronLeft size={14} />
          </button>

          <input
            type="range"
            min={0}
            max={maxStart}
            value={startIndex}
            onChange={(e) => slideToStart(Number(e.target.value))}
            aria-label="Horizontal chart history slider"
            style={{
              flex: 1,
              cursor: 'ew-resize',
              accentColor: '#2563eb',
              height: '6px'
            }}
          />

          <button
            type="button"
            onClick={() => slideBy(stepAmount)}
            disabled={startIndex >= maxStart}
            className="btn btn-secondary"
            style={{ padding: '3px 7px', height: '26px' }}
            title="Slide right (newer)"
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            onClick={() => slideToStart(maxStart)}
            disabled={startIndex >= maxStart}
            className="btn btn-secondary"
            style={{ padding: '3px 7px', height: '26px' }}
            title="Jump to latest pulses"
          >
            <ChevronsRight size={14} />
          </button>
        </div>
      ) : null}

      <div style={{
        fontSize: '11px',
        color: 'var(--text-muted)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px'
      }}>
        <span>
          {canSlide
            ? 'Slide horizontally using the scrollbar above, Left/Right buttons, Shift+Wheel, or by dragging on the graph.'
            : isWideExpanded
              ? 'Use the horizontal scrollbar below the graph to inspect every stored pulse.'
              : 'Showing full available dataset for current filter.'}
        </span>
        <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
          {total > 0
            ? `Points ${startIndex + 1}–${endIndex + 1} of ${total}${firstTs && lastTs ? ` (${firstTs} → ${lastTs})` : ''}`
            : emptyMessage}
        </span>
      </div>
    </div>
  );
}
