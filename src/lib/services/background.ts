/**
 * Finishing work after the app has been put away (#21).
 *
 * iOS freezes a hidden app's page within about a second. A sync pass that
 * was started as the app was hidden stopped there, half done, and the note
 * just written stayed on the phone until the app was opened again (found on
 * the real iPhone, 2026-12-12).
 *
 * The native side (`src-tauri/src/background.rs`) is told by iOS that the
 * app entered the background. It asks iOS for the short extra time apps get
 * to finish what they were doing, then calls the hook registered here and
 * keeps the page running until the promise settles. So the promise has to
 * mean "the work is finished", and it has to settle whatever happens: iOS
 * ends the extra time by itself after about half a minute, and work that is
 * still running then simply carries on the next time the app is opened.
 *
 * Nothing calls the hook on desktop, in a browser, or on Android (#79).
 */

/** The name the native side looks for on `window`. Keep in step with `background.rs`. */
export const BACKGROUND_HOOK = "__docmdEnterBackground";

type HookHost = Record<string, (() => Promise<null>) | undefined>;

/**
 * Run `work` each time the app goes to the background, with the page kept
 * alive until it has finished. Returns a function that takes the hook away.
 */
export function onEnterBackground(work: () => Promise<unknown>): () => void {
  const host = window as unknown as HookHost;
  const hook = async (): Promise<null> => {
    try {
      await work();
    } catch (e) {
      // Still settle: an error here must not hold the app in the background
      console.error("[background] work did not finish:", e instanceof Error ? e.message : String(e));
    }
    // Nothing for the native side to carry back across
    return null;
  };
  host[BACKGROUND_HOOK] = hook;
  return () => {
    if (host[BACKGROUND_HOOK] === hook) delete host[BACKGROUND_HOOK];
  };
}
