import { describe, it, expect, afterEach } from "vitest";
import {
  detectPlatform,
  isMobile,
  isIOS,
  isAndroid,
  isApple,
  isApplePlatform,
  type PlatformHints,
} from "./platform";

const UA = {
  iPhone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  iPadDesktopMode:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  android:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Mobile Safari/537.36",
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36 Edg/128.0",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
};

function hints(partial: Partial<PlatformHints>): PlatformHints {
  return { userAgent: "", maxTouchPoints: 0, search: "", ...partial };
}

describe("detectPlatform", () => {
  it("detects iPhone", () => {
    expect(detectPlatform(hints({ userAgent: UA.iPhone, maxTouchPoints: 5 }))).toBe("ios");
  });

  it("detects an iPad reporting a desktop (Macintosh) UA by its touch screen", () => {
    expect(detectPlatform(hints({ userAgent: UA.iPadDesktopMode, maxTouchPoints: 5 }))).toBe("ios");
  });

  it("keeps a real Mac (no touch points) on desktop", () => {
    expect(detectPlatform(hints({ userAgent: UA.mac, maxTouchPoints: 0 }))).toBe("desktop");
  });

  it("detects Android", () => {
    expect(detectPlatform(hints({ userAgent: UA.android, maxTouchPoints: 5 }))).toBe("android");
  });

  it("keeps Windows on desktop, including touch-screen laptops", () => {
    expect(detectPlatform(hints({ userAgent: UA.windows, maxTouchPoints: 10 }))).toBe("desktop");
  });

  it("?mobile=1 forces the mobile path in a desktop browser", () => {
    expect(detectPlatform(hints({ userAgent: UA.windows, search: "?mobile=1" }))).toBe("ios");
    expect(detectPlatform(hints({ userAgent: UA.windows, search: "?sticky=a.md&mobile=1" }))).toBe("ios");
  });

  it("ignores other values of the override", () => {
    expect(detectPlatform(hints({ userAgent: UA.windows, search: "?mobile=0" }))).toBe("desktop");
    expect(detectPlatform(hints({ userAgent: UA.windows, search: "?mobile" }))).toBe("desktop");
  });
});

describe("isMobile / isIOS / isAndroid (live globals)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("jsdom defaults to desktop", () => {
    expect(isMobile()).toBe(false);
    expect(isIOS()).toBe(false);
    expect(isAndroid()).toBe(false);
  });

  it("reads the ?mobile=1 override from the current URL", () => {
    window.history.replaceState(null, "", "/?mobile=1");
    expect(isMobile()).toBe(true);
    expect(isIOS()).toBe(true);
  });
});

describe("isApplePlatform (which shortcut key to show: ⌘ or Ctrl)", () => {
  it("is true for the navigator.platform values of Macs, iPhones and iPads", () => {
    expect(isApplePlatform("MacIntel")).toBe(true);
    expect(isApplePlatform("iPhone")).toBe(true);
    expect(isApplePlatform("iPad")).toBe(true);
  });

  it("is false for Windows, Linux and an unknown platform", () => {
    expect(isApplePlatform("Win32")).toBe(false);
    expect(isApplePlatform("Linux x86_64")).toBe(false);
    expect(isApplePlatform("")).toBe(false);
  });

  it("isApple() reads the live navigator (jsdom is not an Apple device)", () => {
    expect(isApple()).toBe(false);
  });
});
