/**
 * The iOS Share Extension (#76) is held together by names that live in five
 * places: the Xcode project spec, two entitlements files, Swift, Rust and
 * the CI workflow. Nothing compiles them against each other, and most of
 * them are only exercised on a phone. This test reads the files as text and
 * fails when they disagree.
 *
 * It is also the alarm for two ways the extension can vanish without a
 * word: `src-tauri/gen/apple` being generated afresh from a newer Tauri
 * template (RELEASING.md → The Xcode project says what to re-apply), and a
 * version bump that forgets the extension.
 */
import { describe, expect, it } from "vitest";
import { SHARE_ITEM_VERSION } from "./shareInbox";

const FILES = import.meta.glob(
  [
    "/src-tauri/gen/apple/project.yml",
    "/src-tauri/gen/apple/doc-md.xcodeproj/project.pbxproj",
    "/src-tauri/gen/apple/doc-md_iOS/doc-md_iOS.entitlements",
    "/src-tauri/ios-share/ShareExtension/*",
    "/src-tauri/ios-share/ShareInboxKit/Sources/ShareInboxKit/*.swift",
    "/src-tauri/src/share_inbox.rs",
    "/src-tauri/tauri.conf.json",
    "/src-tauri/tauri.ios.conf.json",
    "/package.json",
  ],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

function file(path: string): string {
  const text = FILES[path];
  if (text === undefined) throw new Error(`${path} is missing (or not in this test's list)`);
  return text;
}

const GROUP = "group.com.paperhurts.docmd";
const APP_ID = "com.paperhurts.docmd";
const EXTENSION_ID = "com.paperhurts.docmd.share";
const TARGET = "doc-md-share";

const spec = file("/src-tauri/gen/apple/project.yml");
const project = file("/src-tauri/gen/apple/doc-md.xcodeproj/project.pbxproj");
const extensionPlist = file("/src-tauri/ios-share/ShareExtension/Info.plist");
const swiftInbox = file("/src-tauri/ios-share/ShareInboxKit/Sources/ShareInboxKit/ShareInbox.swift");
const swiftItem = file("/src-tauri/ios-share/ShareInboxKit/Sources/ShareInboxKit/ShareItem.swift");
const rust = file("/src-tauri/src/share_inbox.rs");

/** The value of `<key>name</key><string>…</string>` in a plist. */
function plistString(plist: string, key: string): string | undefined {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1];
}

/** The block of one target in project.yml: from its name to the next target or the end. */
function targetSpec(name: string): string {
  const start = spec.indexOf(`\n  ${name}:\n`);
  if (start < 0) throw new Error(`project.yml has no target ${name}`);
  const rest = spec.slice(start + 1);
  const next = /\n {2}[\w-]+:\n/.exec(rest.slice(name.length + 3));
  return next ? rest.slice(0, name.length + 3 + next.index) : rest;
}

describe("the Xcode project", () => {
  it("has the extension target, with its own bundle id inside the app's", () => {
    const target = targetSpec(TARGET);
    expect(target).toContain("type: app-extension");
    expect(target).toContain(`PRODUCT_BUNDLE_IDENTIFIER: ${EXTENSION_ID}`);
    expect(EXTENSION_ID.startsWith(`${APP_ID}.`)).toBe(true);
    expect(JSON.parse(file("/src-tauri/tauri.ios.conf.json")).identifier).toBe(APP_ID);
  });

  it("names it so the Tauri CLI cannot take it for the app", () => {
    // The CLI edits the first target whose name contains "_iOS" and writes
    // the app's bundle id onto it
    expect(TARGET).not.toContain("_iOS");
    const lists = [...project.matchAll(/Build configuration list for PBXNativeTarget "([^"]+)"/g)].map((m) => m[1]);
    expect([...new Set(lists)].sort()).toEqual([TARGET, "doc-md_iOS"].sort());
    expect([...new Set(lists)].filter((name) => name.includes("_iOS"))).toEqual(["doc-md_iOS"]);
  });

  it("signs the extension for the same team as the app, automatically", () => {
    const team = JSON.parse(file("/src-tauri/tauri.ios.conf.json")).bundle.iOS.developmentTeam;
    const target = targetSpec(TARGET);
    expect(target).toContain(`DEVELOPMENT_TEAM: ${team}`);
    expect(target).toContain("CODE_SIGN_STYLE: Automatic");
  });

  it("embeds the extension in the app", () => {
    expect(targetSpec("doc-md_iOS")).toContain(`- target: ${TARGET}`);
    expect(project).toContain(`${TARGET}.appex in Embed Foundation Extensions`);
    expect(project).toContain(`PRODUCT_BUNDLE_IDENTIFIER = ${EXTENSION_ID};`);
  });

  it("gives the extension an entitlements file, which CI's signing step reads", () => {
    expect(project).toMatch(/CODE_SIGN_ENTITLEMENTS = "[^"]*ShareExtension\.entitlements";/);
  });

  it("the generated project is the one the spec describes", () => {
    // After editing project.yml: `xcodegen generate` in src-tauri/gen/apple,
    // then restore doc-md_iOS/Info.plist and the scheme from git
    for (const source of ["ShareViewController.swift", "ShareInbox.swift", "ShareItem.swift"]) {
      expect(project, source).toContain(`${source} in Sources`);
    }
  });
});

describe("the App Group", () => {
  it("is the same in both entitlements files, the spec, Swift and Rust", () => {
    const groupOf = (plist: string) =>
      /<key>com\.apple\.security\.application-groups<\/key>\s*<array>\s*<string>([^<]*)<\/string>\s*<\/array>/.exec(
        plist,
      )?.[1];
    expect(groupOf(file("/src-tauri/gen/apple/doc-md_iOS/doc-md_iOS.entitlements"))).toBe(GROUP);
    expect(groupOf(file("/src-tauri/ios-share/ShareExtension/ShareExtension.entitlements"))).toBe(GROUP);
    expect(spec.match(/com\.apple\.security\.application-groups: \[([^\]]*)\]/g)).toEqual([
      `com.apple.security.application-groups: [${GROUP}]`,
      `com.apple.security.application-groups: [${GROUP}]`,
    ]);
    expect(swiftInbox).toContain(`appGroup = "${GROUP}"`);
    expect(rust).toContain(`APP_GROUP: &str = "${GROUP}"`);
  });
});

describe("the inbox, as Swift writes it and Rust reads it", () => {
  it.each([
    ["inboxFolder", "INBOX_DIR", "share-inbox"],
    ["itemFile", "ITEM_FILE", "item.json"],
    ["unfinishedPrefix", "UNFINISHED_PREFIX", ".tmp-"],
  ])("%s / %s is %j on both sides", (swiftName, rustName, value) => {
    expect(swiftInbox).toContain(`${swiftName} = "${value}"`);
    expect(rust).toContain(`${rustName}: &str = "${value}"`);
  });

  it("the item format has one version, known to the writer and the reader", () => {
    expect(swiftItem).toContain(`currentVersion = ${SHARE_ITEM_VERSION}`);
  });
});

describe("the extension's Info.plist", () => {
  it("has the app's version", () => {
    const version = JSON.parse(file("/src-tauri/tauri.conf.json")).version;
    expect(JSON.parse(file("/package.json")).version).toBe(version);
    // App Store Connect wants the extension's version to equal the app's.
    // The build number follows by itself (agvtool, run by the Tauri CLI)
    expect(plistString(extensionPlist, "CFBundleShortVersionString")).toBe(version);
    expect(targetSpec(TARGET)).toContain(`CFBundleShortVersionString: ${version}`);
  });

  it("is a share extension whose sheet is the Swift class", () => {
    expect(plistString(extensionPlist, "NSExtensionPointIdentifier")).toBe("com.apple.share-services");
    expect(plistString(extensionPlist, "NSExtensionPrincipalClass")).toBe(
      "$(PRODUCT_MODULE_NAME).ShareViewController",
    );
    expect(file("/src-tauri/ios-share/ShareExtension/ShareViewController.swift")).toContain(
      "final class ShareViewController: SLComposeServiceViewController",
    );
  });

  it("shows in a share sheet for text, one web address and pictures, and nothing else", () => {
    const rule = /<key>NSExtensionActivationRule<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(extensionPlist)?.[1] ?? "";
    expect([...rule.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]).sort()).toEqual([
      "NSExtensionActivationSupportsImageWithMaxCount",
      "NSExtensionActivationSupportsText",
      "NSExtensionActivationSupportsWebURLWithMaxCount",
    ]);
    // "Everything" is refused by App Store review
    expect(extensionPlist).not.toContain("TRUEPREDICATE");
  });
});
