import { mount } from "svelte";
import App from "./App.svelte";
import MobileApp from "./MobileApp.svelte";
import StickyNote from "./lib/components/StickyNote.svelte";
import CaptureOverlay from "./lib/components/CaptureOverlay.svelte";
import { isMobile } from "./lib/services/platform";
import { installDebugLog } from "./lib/services/debugLog";
import { trackViewport } from "./lib/services/viewport";

// Secondary windows load the same bundle with a query param:
// ?sticky=<note path> for sticky notes, ?capture=1 for the screenshot overlay
const params = new URLSearchParams(window.location.search);
const stickyPath = params.get("sticky");
const captureMode = params.get("capture");

// One frontend, two shells: phones (or ?mobile=1 in a browser) get the
// Keep-style MobileApp, everything else the desktop App.
const mobile = !captureMode && !stickyPath && isMobile();
if (mobile) {
  // Before anything mounts: start-up errors reach the in-app log, and the
  // first paint already knows the visible viewport's height
  installDebugLog();
  document.documentElement.classList.add("mobile");
  trackViewport();
}

const target = document.getElementById("app")!;
const app = captureMode
  ? mount(CaptureOverlay, { target })
  : stickyPath
    ? mount(StickyNote, { target, props: { path: stickyPath } })
    : mobile
      ? mount(MobileApp, { target })
      : mount(App, { target });

export default app;
