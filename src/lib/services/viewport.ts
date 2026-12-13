/**
 * Visible-viewport tracking for the phone shell.
 *
 * On iOS the on-screen keyboard does not resize the webview or the layout
 * viewport; it only shrinks `window.visualViewport`. Left alone, the bottom
 * of the app (the editor's last lines, the keyboard toolbar) sits under the
 * keyboard, and iOS pans the whole page to chase the caret. So the shell is
 * sized to the visible area instead:
 *
 *   --vv-height   height of the visible area, in px
 *   --kb-inset    how much of the layout viewport the keyboard covers, in px
 *   html.kb-open  set while a keyboard is up
 *
 * and any page pan iOS applies is undone.
 */

/**
 * Below this, the gap is not a keyboard. It has to be more than the safe-area
 * insets added together (96px on an iPhone Pro Max): for a moment at start-up
 * iOS reports a visual viewport that leaves them out. The smallest iPhone
 * keyboard is over 200px.
 */
const KEYBOARD_MIN = 120;

/** How many px at the bottom of the layout viewport are covered (by the keyboard). */
export function keyboardInset(layoutHeight: number, visibleHeight: number, offsetTop: number): number {
  return Math.max(0, Math.round(layoutHeight - visibleHeight - offsetTop));
}

export interface ViewportState {
  /** Height of the visible area. */
  height: number;
  keyboardInset: number;
  keyboardOpen: boolean;
}

export function readViewport(): ViewportState {
  const vv = window.visualViewport;
  const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
  if (!vv) return { height: layoutHeight, keyboardInset: 0, keyboardOpen: false };
  const inset = keyboardInset(layoutHeight, vv.height, vv.offsetTop);
  return { height: Math.round(vv.height), keyboardInset: inset, keyboardOpen: inset > KEYBOARD_MIN };
}

let tracking = false;

/**
 * Start mirroring the visible viewport into CSS. Called once, before the
 * shell mounts, so the first paint already has the right height.
 */
export function trackViewport(): void {
  if (tracking || typeof window === "undefined") return;
  tracking = true;

  const root = document.documentElement;
  const vv = window.visualViewport;
  let wasOpen = false;

  const apply = () => {
    const state = readViewport();
    root.style.setProperty("--vv-height", `${state.height}px`);
    root.style.setProperty("--kb-inset", `${state.keyboardInset}px`);
    root.classList.toggle("kb-open", state.keyboardOpen);

    // iOS scrolls the page to bring a focused field above the keyboard. The
    // shell already ends at the keyboard, so that pan only pushes the top bar
    // off screen: put the page back.
    if ((vv && vv.offsetTop > 0) || window.scrollY > 0) window.scrollTo(0, 0);

    if (state.keyboardOpen !== wasOpen) {
      wasOpen = state.keyboardOpen;
      // Lands in the in-app debug log: the numbers to ask for when a
      // TestFlight build has the toolbar in the wrong place
      console.log(
        `[viewport] keyboard ${wasOpen ? "open" : "closed"}: layout=${root.clientHeight}` +
          ` visible=${state.height} inset=${state.keyboardInset} offsetTop=${vv?.offsetTop ?? 0}`,
      );
    }
  };

  apply();
  vv?.addEventListener("resize", apply);
  vv?.addEventListener("scroll", apply);
  window.addEventListener("resize", apply);
  window.addEventListener("orientationchange", apply);
  // The keyboard leaving does not always fire a viewport event right away
  document.addEventListener("focusout", () => setTimeout(apply, 60));
}
