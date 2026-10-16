export declare const TARGETS: readonly ['chrome', 'firefox'];
export declare const GECKO_ID: string;
export declare const FIREFOX_MIN_VERSION: string;
export declare const FIREFOX_ANDROID_MIN_VERSION: string;
export declare const CHROME_MIN_VERSION: string;
export declare function createManifest(
  target: 'chrome' | 'firefox',
  pkg: { version: string; description: string },
): Record<string, unknown>;
