import { useState, useEffect, useRef, useMemo, useCallback } from 'react';

/**
 * Finds the start index in `items` covering the last `targetCount` real telemetry
 * points (ignoring overlay-only markers like tool change dividers when counting),
 * while preserving markers that sit inside that tail window.
 */
export function computeLastNStartIndex(items, targetCount = 100) {
  if (!items || items.length === 0) return 0;
  if (!targetCount || targetCount <= 0) return 0;

  let seenReal = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    if (!items[i].is_tool_change_marker) {
      seenReal++;
      if (seenReal >= targetCount) {
        return i;
      }
    }
  }
  return 0;
}

/**
 * Shared viewport hook for horizontally slidable, zoomable telemetry charts.
 * Defaults to displaying the latest `defaultWindow` (100) real pulse points while
 * preserving the entire retained history for horizontal sliding and zoom presets.
 */
export function useChartViewport(items = [], defaultWindow = 100, resetToken = '') {
  const total = items.length;
  const [range, setRange] = useState({ start: 0, end: 0 });
  const containerRef = useRef(null);
  const dragRef = useRef(null);

  // Reset viewport to the last `defaultWindow` points whenever dataset or selection changes
  useEffect(() => {
    if (total === 0) {
      setRange({ start: 0, end: 0 });
      return;
    }
    const defaultStart = computeLastNStartIndex(items, defaultWindow);
    setRange({ start: defaultStart, end: total - 1 });
  }, [total, defaultWindow, resetToken]);

  const startIndex = Math.max(0, Math.min(range.start, Math.max(0, total - 1)));
  const endIndex = Math.max(startIndex, Math.min(range.end, Math.max(0, total - 1)));
  const windowSize = total > 0 ? (endIndex - startIndex + 1) : 0;
  const maxStart = Math.max(0, total - windowSize);
  const canSlide = maxStart > 0;
  const isWideExpanded = windowSize > 120;

  const visibleData = useMemo(() => {
    if (total === 0) return [];
    return items.slice(startIndex, endIndex + 1);
  }, [items, startIndex, endIndex, total]);

  const applyPreset = useCallback((count) => {
    if (total === 0) return;
    if (!count || count >= total) {
      setRange({ start: 0, end: total - 1 });
      return;
    }
    const s = computeLastNStartIndex(items, count);
    setRange({ start: s, end: total - 1 });
  }, [items, total]);

  const zoomIn = useCallback(() => {
    if (total <= 6) return;
    const span = endIndex - startIndex;
    if (span <= 6) return;
    const step = Math.max(2, Math.floor(span / 4));
    const nextStart = Math.min(startIndex + step, endIndex - 5);
    const nextEnd = Math.max(endIndex - step, nextStart + 5);
    setRange({ start: nextStart, end: nextEnd });
  }, [startIndex, endIndex, total]);

  const zoomOut = useCallback(() => {
    if (total === 0) return;
    const span = endIndex - startIndex;
    const step = Math.max(4, Math.floor(span / 2));
    setRange({
      start: Math.max(0, startIndex - step),
      end: Math.min(total - 1, endIndex + step)
    });
  }, [startIndex, endIndex, total]);

  const slideToStart = useCallback((nextStartInput) => {
    if (total === 0) return;
    const clampedStart = Math.max(0, Math.min(Number(nextStartInput) || 0, maxStart));
    setRange({
      start: clampedStart,
      end: Math.min(total - 1, clampedStart + windowSize - 1)
    });
  }, [total, maxStart, windowSize]);

  const slideBy = useCallback((deltaItems) => {
    slideToStart(startIndex + deltaItems);
  }, [startIndex, slideToStart]);

  const stepAmount = Math.max(5, Math.ceil(windowSize * 0.4));

  // Direct horizontal drag-to-pan on chart area
  const handleMouseDown = useCallback((e) => {
    if (!canSlide || e.button !== 0) return;
    dragRef.current = {
      startX: e.clientX,
      origStart: startIndex
    };
  }, [canSlide, startIndex]);

  const handleMouseMove = useCallback((e) => {
    if (!dragRef.current || !canSlide) return;
    const width = containerRef.current?.clientWidth || 700;
    const deltaPx = e.clientX - dragRef.current.startX;
    const indexDelta = Math.round((-deltaPx / Math.max(240, width)) * Math.max(12, windowSize));
    slideToStart(dragRef.current.origStart + indexDelta);
  }, [canSlide, windowSize, slideToStart]);

  const handleMouseUpOrLeave = useCallback(() => {
    dragRef.current = null;
  }, []);

  // Native non-passive horizontal wheel / Shift+Wheel panning on chart surface
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !canSlide) return;

    const onWheel = (e) => {
      const hasHorizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 2;
      const shiftVertical = e.shiftKey && Math.abs(e.deltaY) > 2;
      if (!hasHorizontal && !shiftVertical) return;

      e.preventDefault();
      const rawDelta = hasHorizontal ? e.deltaX : e.deltaY;
      const dir = rawDelta > 0 ? 1 : -1;
      const panStep = Math.max(2, Math.ceil(windowSize * 0.15));
      slideBy(dir * panStep);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [canSlide, windowSize, slideBy]);

  return {
    containerRef,
    visibleData,
    total,
    startIndex,
    endIndex,
    windowSize,
    maxStart,
    canSlide,
    isWideExpanded,
    stepAmount,
    applyPreset,
    zoomIn,
    zoomOut,
    slideToStart,
    slideBy,
    chartHandlers: {
      onMouseDown: handleMouseDown,
      onMouseMove: handleMouseMove,
      onMouseUp: handleMouseUpOrLeave,
      onMouseLeave: handleMouseUpOrLeave
    }
  };
}
