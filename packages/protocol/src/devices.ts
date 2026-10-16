/** Device presets for `emulate.device`. Shared so the CLI can list them and the extension can apply them. */
export interface DevicePreset {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  touch: boolean;
  userAgent: string;
}

const IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA = (model: string) =>
  `Mozilla/5.0 (Linux; Android 14; ${model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36`;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const DEVICES = {
  'iPhone SE': {
    width: 375,
    height: 667,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IOS_UA,
  },
  'iPhone 15': {
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: IOS_UA,
  },
  'iPhone 15 Pro Max': {
    width: 430,
    height: 932,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: IOS_UA,
  },
  'iPad Mini': {
    width: 768,
    height: 1024,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IPAD_UA,
  },
  'iPad Pro 11': {
    width: 834,
    height: 1194,
    deviceScaleFactor: 2,
    mobile: true,
    touch: true,
    userAgent: IPAD_UA,
  },
  'Pixel 8': {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    touch: true,
    userAgent: ANDROID_UA('Pixel 8'),
  },
  'Galaxy S23': {
    width: 360,
    height: 780,
    deviceScaleFactor: 3,
    mobile: true,
    touch: true,
    userAgent: ANDROID_UA('SM-S911B'),
  },
  'Desktop HD': {
    width: 1366,
    height: 768,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent: DESKTOP_UA,
  },
  'Desktop 1080p': {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
    touch: false,
    userAgent: DESKTOP_UA,
  },
  'Laptop HiDPI': {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
    touch: false,
    userAgent: DESKTOP_UA,
  },
} as const satisfies Record<string, DevicePreset>;

export type DeviceName = keyof typeof DEVICES;
export const DEVICE_NAMES = Object.keys(DEVICES) as DeviceName[];
