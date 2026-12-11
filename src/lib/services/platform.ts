/**
 * Which shell to run: desktop (Windows/macOS/Linux) or mobile (iOS/Android).
 *
 * Detection is synchronous (user agent) so it can pick the shell before
 * anything mounts. Inside Tauri on iOS the WKWebView reports an iPhone/iPad
 * UA; an iPad in desktop-content mode reports "Macintosh" but has a touch
 * screen, which no Mac does. `?mobile=1` forces the mobile path in a plain
 * browser so the mobile UI can be built and tested in mock mode.
 */

export type Platform = "ios" | "android" | "desktop";

export interface PlatformHints {
  userAgent: string;
  maxTouchPoints: number;
  search: string;
}

export function detectPlatform({ userAgent, maxTouchPoints, search }: PlatformHints): Platform {
  if (/iPhone|iPad|iPod/.test(userAgent)) return "ios";
  if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return "ios";
  if (/Android/.test(userAgent)) return "android";
  // Browser override: treated as iOS, the first mobile target
  if (new URLSearchParams(search).get("mobile") === "1") return "ios";
  return "desktop";
}

function currentPlatform(): Platform {
  if (typeof navigator === "undefined") return "desktop";
  return detectPlatform({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    search: typeof location === "undefined" ? "" : location.search,
  });
}

export function isIOS(): boolean {
  return currentPlatform() === "ios";
}

export function isAndroid(): boolean {
  return currentPlatform() === "android";
}

/** True on iOS/Android, or with `?mobile=1` in a browser. */
export function isMobile(): boolean {
  return currentPlatform() !== "desktop";
}

/**
 * True for the `navigator.platform` of an Apple device ("MacIntel", "iPhone",
 * "iPad"). Those are the devices where ⌘ is the shortcut key, and where
 * CodeMirror loads its Mac keymap.
 */
export function isApplePlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/** True on macOS, iOS and iPadOS. For shortcut labels: ⌘ here, Ctrl elsewhere. */
export function isApple(): boolean {
  return typeof navigator !== "undefined" && isApplePlatform(navigator.platform);
}
