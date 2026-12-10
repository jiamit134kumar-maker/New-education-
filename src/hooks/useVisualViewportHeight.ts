import { useEffect, useRef, useState, type CSSProperties } from 'react';

export interface VisualViewportMetrics {
  viewportHeight: number;
  viewportOffsetTop: number;
  isKeyboardOpen: boolean;
  isMobileLocked: boolean;
  containerStyle: CSSProperties | undefined;
}

/**
 * Single-source-of-truth Visual Viewport hook for Mobile Chat Rooms.
 * - Uses `window.visualViewport` (`height` & `offsetTop`) to lock mobile chat rooms strictly
 *   to the visible area above the soft keyboard with 0px gap.
 * - Detects `isKeyboardOpen` reliably even when `interactive-widget=resizes-content` shrinks
 *   `window.innerHeight` on Android Chrome by tracking the baseline full-screen height.
 * - Automatically disengages on Desktop (>= 768px) or desktop split-pane mode.
 */
export function useVisualViewportHeight(isDesktopSplit = false): VisualViewportMetrics {
  const baselineHeightRef = useRef<number>(
    typeof window !== 'undefined'
      ? Math.max(window.innerHeight, Math.round(window.visualViewport?.height || 0))
      : 800
  );
  const lastOrientationRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerWidth : 390
  );

  const [state, setState] = useState<{
    locked: boolean;
    viewportHeight: number;
    viewportOffsetTop: number;
    isKeyboardOpen: boolean;
  }>(() => {
    if (typeof window === 'undefined') {
      return { locked: false, viewportHeight: 800, viewportOffsetTop: 0, isKeyboardOpen: false };
    }
    const locked = !isDesktopSplit && window.innerWidth < 768;
    const vv = window.visualViewport;
    const h = vv ? Math.round(vv.height) : window.innerHeight;
    const top = vv ? Math.round(vv.offsetTop) : 0;
    return {
      locked,
      viewportHeight: h,
      viewportOffsetTop: top,
      isKeyboardOpen: false,
    };
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const update = () => {
      const w = window.innerWidth;
      const locked = !isDesktopSplit && w < 768;

      if (!locked) {
        setState((prev) =>
          prev.locked
            ? {
                locked: false,
                viewportHeight: window.innerHeight,
                viewportOffsetTop: 0,
                isKeyboardOpen: false,
              }
            : prev
        );
        return;
      }

      const vv = window.visualViewport;
      const nextHeight = vv ? Math.round(vv.height) : window.innerHeight;
      const nextTop = vv ? Math.round(vv.offsetTop) : 0;

      // Reset baseline on orientation/width change or whenever viewport expands taller
      if (Math.abs(w - lastOrientationRef.current) > 40) {
        lastOrientationRef.current = w;
        baselineHeightRef.current = Math.max(window.innerHeight, nextHeight);
      } else if (nextHeight > baselineHeightRef.current) {
        baselineHeightRef.current = nextHeight;
      }

      const screenBaseline = Math.max(baselineHeightRef.current, window.innerHeight);
      const heightDrop = screenBaseline - nextHeight;
      const screenDrop = (window.screen?.height || screenBaseline) - nextHeight;
      const keyboardOpen =
        (screenBaseline > 0 && nextHeight < screenBaseline * 0.85) ||
        heightDrop > 130 ||
        (vv ? nextHeight < window.innerHeight * 0.85 : false) ||
        (screenDrop > 210 && heightDrop > 80);

      setState((prev) =>
        prev.locked === locked &&
        prev.viewportHeight === nextHeight &&
        prev.viewportOffsetTop === nextTop &&
        prev.isKeyboardOpen === keyboardOpen
          ? prev
          : {
              locked: true,
              viewportHeight: nextHeight,
              viewportOffsetTop: nextTop,
              isKeyboardOpen: keyboardOpen,
            }
      );
    };

    update();

    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', update);
      vv.addEventListener('scroll', update);
    }
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);

    return () => {
      if (vv) {
        vv.removeEventListener('resize', update);
        vv.removeEventListener('scroll', update);
      }
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [isDesktopSplit]);

  // Prevent background body scroll & iOS rubber-band gap while mobile chat viewport is locked
  useEffect(() => {
    if (!state.locked || typeof document === 'undefined') return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
    };
  }, [state.locked]);

  return {
    viewportHeight: state.viewportHeight,
    viewportOffsetTop: state.viewportOffsetTop,
    isKeyboardOpen: state.isKeyboardOpen,
    isMobileLocked: state.locked,
    containerStyle: state.locked
      ? {
          height: `${state.viewportHeight}px`,
          top: `${state.viewportOffsetTop}px`,
        }
      : undefined,
  };
}
