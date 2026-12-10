import { useCallback, useRef, useState } from 'react';
import type React from 'react';

interface UsePullToRefreshOptions {
  onRefresh?: () => Promise<void> | void;
  thresholdPx?: number;
  maxVisualPullPx?: number;
}

export function usePullToRefresh({
  onRefresh,
  thresholdPx = 60,
  maxVisualPullPx = 68,
}: UsePullToRefreshOptions) {
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const startXRef = useRef<number | null>(null);
  const startYRef = useRef<number | null>(null);
  const rawDeltaYRef = useRef(0);
  const gestureLockedOutRef = useRef(false);
  const refreshingRef = useRef(false);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!onRefresh || refreshingRef.current) return;
      const scrollTop =
        window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
      if (scrollTop > 1) {
        startYRef.current = null;
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      startXRef.current = touch.clientX;
      startYRef.current = touch.clientY;
      rawDeltaYRef.current = 0;
      gestureLockedOutRef.current = false;
    },
    [onRefresh]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (
        !onRefresh ||
        refreshingRef.current ||
        startYRef.current === null ||
        startXRef.current === null ||
        gestureLockedOutRef.current
      ) {
        return;
      }

      const touch = e.touches[0];
      if (!touch) return;

      const dx = touch.clientX - startXRef.current;
      const dy = touch.clientY - startYRef.current;

      // Ignore horizontal swipes (e.g., banner carousel) and upward scrolling
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.9) {
        if (Math.abs(dx) > 8 || dy < -4) {
          gestureLockedOutRef.current = true;
          rawDeltaYRef.current = 0;
          setPullDistance(0);
        }
        return;
      }

      const scrollTop =
        window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
      if (scrollTop > 1) {
        gestureLockedOutRef.current = true;
        rawDeltaYRef.current = 0;
        setPullDistance(0);
        return;
      }

      rawDeltaYRef.current = dy;
      const damped = Math.min(maxVisualPullPx, Math.round(dy * 0.45));
      setPullDistance(damped);
    },
    [onRefresh, maxVisualPullPx]
  );

  const handleTouchEnd = useCallback(async () => {
    const rawDy = rawDeltaYRef.current;
    startXRef.current = null;
    startYRef.current = null;
    rawDeltaYRef.current = 0;
    gestureLockedOutRef.current = false;

    if (!onRefresh || refreshingRef.current) {
      setPullDistance(0);
      return;
    }

    if (rawDy > thresholdPx) {
      refreshingRef.current = true;
      setIsRefreshing(true);
      setPullDistance(46);
      const startedAt = Date.now();
      try {
        await onRefresh();
      } catch {
        // Silent recovery on network hiccup
      } finally {
        const elapsed = Date.now() - startedAt;
        const remain = Math.max(0, 320 - elapsed);
        window.setTimeout(() => {
          refreshingRef.current = false;
          setIsRefreshing(false);
          setPullDistance(0);
        }, remain);
      }
    } else {
      setPullDistance(0);
    }
  }, [onRefresh, thresholdPx]);

  const progress = Math.min(1, pullDistance / 34);

  return {
    pullDistance,
    isRefreshing,
    progress,
    handlers: {
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onTouchCancel: handleTouchEnd,
    },
  };
}
