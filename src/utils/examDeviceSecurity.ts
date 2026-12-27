export type ExamDeviceType =
  | 'desktop'
  | 'laptop'
  | 'android_browser'
  | 'android_native'
  | 'android_webview'
  | 'ios_safari'
  | 'ios_native'
  | 'ios_webview'
  | 'tablet'
  | 'unknown';

export type ExamProtectionLevel =
  | 'native_secure'
  | 'desktop_browser'
  | 'mobile_browser_limited'
  | 'webview_limited';

export interface NativeSecurityEventPayload {
  event_type:
    | 'screenshot_detected'
    | 'screen_recording_detected'
    | 'app_backgrounded'
    | 'multi_window_entered'
    | 'native_security_enabled'
    | 'native_security_unavailable';
  is_recording?: boolean;
  reason?: string;
  source?: string;
}

export interface ExamDeviceEnvironment {
  device_type: ExamDeviceType;
  browser: string;
  os_name: string;
  protection_level: ExamProtectionLevel;
  is_mobile: boolean;
  is_tablet: boolean;
  is_android: boolean;
  is_ios: boolean;
  is_native_app: boolean;
  is_webview: boolean;
  supports_fullscreen: boolean;
  supports_native_flag_secure: boolean;
  supports_screen_capture_events: boolean;
  summary_label: string;
  honest_notice: string;
}

interface EduVistaNativeBridge {
  enableSecureMode?: () => boolean | void;
  disableSecureMode?: () => boolean | void;
  setSecureFlag?: (enabled: boolean) => boolean | void;
  isSecureFlagSupported?: () => boolean;
  getDeviceInfo?: () => { platform?: string; appVersion?: string; flagSecure?: boolean };
}

interface WebKitMessageHandler {
  postMessage: (message: Record<string, unknown>) => void;
}

declare global {
  interface Window {
    EduVistaNative?: EduVistaNativeBridge;
    Android?: EduVistaNativeBridge;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: {
        EduVistaSecurity?: EduVistaNativeBridge;
        PrivacyScreen?: { enable?: () => Promise<void>; disable?: () => Promise<void> };
      };
    };
    webkit?: {
      messageHandlers?: {
        EduVistaSecurity?: WebKitMessageHandler;
      };
    };
    __eduvistaOnNativeSecurityEvent?: (payload: NativeSecurityEventPayload | string) => void;
  }
}

export function detectFullscreenSupport(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as Document & { webkitFullscreenEnabled?: boolean };
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  const enabledFlag = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled;
  if (enabledFlag === false) return false;
  return typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function';
}

export function isDocumentFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

/**
 * Detects device type, OS, browser, WebView/native APK bridge, and honest screenshot protection capability.
 */
export function detectExamDeviceEnvironment(): ExamDeviceEnvironment {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return {
      device_type: 'unknown',
      browser: 'unknown',
      os_name: 'unknown',
      protection_level: 'desktop_browser',
      is_mobile: false,
      is_tablet: false,
      is_android: false,
      is_ios: false,
      is_native_app: false,
      is_webview: false,
      supports_fullscreen: false,
      supports_native_flag_secure: false,
      supports_screen_capture_events: false,
      summary_label: 'Browser Session',
      honest_notice: 'Activity signals are monitored for faculty review.',
    };
  }

  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouch = navigator.maxTouchPoints || 0;

  const isAndroid = /Android/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
  const isIPhone = /iPhone|iPod/i.test(ua);
  const isIOS = isIPhone || isIPad;
  const isAndroidTablet = isAndroid && !/Mobile/i.test(ua);
  const isTablet = isIPad || isAndroidTablet;
  const isMobile = isAndroid || isIOS;

  // Detect native bridges (EduVista Android APK, Capacitor, or iOS WKWebView host)
  const capNative = Boolean(window.Capacitor?.isNativePlatform?.());
  const capPlatform = window.Capacitor?.getPlatform?.() || '';
  const hasAndroidBridge = Boolean(
    window.EduVistaNative?.enableSecureMode ||
      window.EduVistaNative?.setSecureFlag ||
      window.Android?.setSecureFlag ||
      (capNative && capPlatform === 'android' && (window.Capacitor?.Plugins?.EduVistaSecurity || window.Capacitor?.Plugins?.PrivacyScreen))
  );
  const hasIosBridge = Boolean(
    window.webkit?.messageHandlers?.EduVistaSecurity ||
      (capNative && capPlatform === 'ios' && (window.Capacitor?.Plugins?.EduVistaSecurity || window.Capacitor?.Plugins?.PrivacyScreen))
  );
  const isAndroidWebView = isAndroid && (/; wv\)/i.test(ua) || /Version\/\d+\.\d+.*Chrome/i.test(ua));
  const isIosWebView = isIOS && !/Safari/i.test(ua);

  // OS label
  let osName = 'Unknown OS';
  if (isIPad) osName = 'iPadOS';
  else if (isIPhone) osName = 'iOS';
  else if (isAndroid) osName = 'Android';
  else if (/Windows/i.test(ua)) osName = 'Windows';
  else if (/CrOS/i.test(ua)) osName = 'ChromeOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = 'macOS';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  // Browser label
  let browser = 'Browser';
  if (hasAndroidBridge) browser = 'EduVista Android App';
  else if (hasIosBridge) browser = 'EduVista iOS App';
  else if (/Edg\//i.test(ua) || /EdgA\//i.test(ua) || /EdgiOS\//i.test(ua)) browser = 'Edge';
  else if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/OPR\//i.test(ua)) browser = 'Opera';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (isAndroidWebView) browser = 'Android WebView';
  else if (isIosWebView) browser = 'iOS WebView';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  // Device type
  let deviceType: ExamDeviceType = 'desktop';
  if (hasAndroidBridge) deviceType = 'android_native';
  else if (hasIosBridge) deviceType = 'ios_native';
  else if (isAndroidWebView) deviceType = 'android_webview';
  else if (isIosWebView) deviceType = 'ios_webview';
  else if (isTablet) deviceType = 'tablet';
  else if (isAndroid) deviceType = 'android_browser';
  else if (isIOS) deviceType = 'ios_safari';
  else if (maxTouch > 0 && window.innerWidth <= 1366) deviceType = 'laptop';

  const supportsFullscreen = detectFullscreenSupport();

  if (hasAndroidBridge) {
    return {
      device_type: deviceType,
      browser,
      os_name: osName,
      protection_level: 'native_secure',
      is_mobile: isMobile,
      is_tablet: isTablet,
      is_android: true,
      is_ios: false,
      is_native_app: true,
      is_webview: true,
      supports_fullscreen: supportsFullscreen,
      supports_native_flag_secure: true,
      supports_screen_capture_events: true,
      summary_label: 'EduVista Android Protected Mode (FLAG_SECURE)',
      honest_notice:
        'Native Android screen security (FLAG_SECURE) is requested during this examination to block screenshots and screen recording, plus background/multi-window detection.',
    };
  }

  if (hasIosBridge) {
    return {
      device_type: deviceType,
      browser,
      os_name: osName,
      protection_level: 'native_secure',
      is_mobile: isMobile,
      is_tablet: isTablet,
      is_android: false,
      is_ios: true,
      is_native_app: true,
      is_webview: true,
      supports_fullscreen: supportsFullscreen,
      supports_native_flag_secure: false,
      supports_screen_capture_events: true,
      summary_label: 'EduVista iOS Monitored Mode',
      honest_notice:
        'App switching, screen recording, and screenshot notifications are monitored via iOS native APIs. iOS does not allow apps to block OS screenshots directly.',
    };
  }

  if (isAndroidWebView || isIosWebView) {
    return {
      device_type: deviceType,
      browser,
      os_name: osName,
      protection_level: 'webview_limited',
      is_mobile: true,
      is_tablet: isTablet,
      is_android: isAndroid,
      is_ios: isIOS,
      is_native_app: false,
      is_webview: true,
      supports_fullscreen: supportsFullscreen,
      supports_native_flag_secure: false,
      supports_screen_capture_events: false,
      summary_label: 'Limited WebView Protection',
      honest_notice:
        'This app container does not expose native screenshot protection (FLAG_SECURE). App switching and visibility changes are monitored, but screenshots cannot be blocked inside a standard WebView.',
    };
  }

  if (isIOS || isAndroid || isTablet) {
    return {
      device_type: deviceType,
      browser,
      os_name: osName,
      protection_level: 'mobile_browser_limited',
      is_mobile: true,
      is_tablet: isTablet,
      is_android: isAndroid,
      is_ios: isIOS,
      is_native_app: false,
      is_webview: false,
      supports_fullscreen: supportsFullscreen,
      supports_native_flag_secure: false,
      supports_screen_capture_events: false,
      summary_label: isIPhone
        ? 'Limited iOS Browser Protection'
        : isIPad
          ? 'Limited iPad Browser Protection'
          : 'Limited Android Browser Protection',
      honest_notice: isAndroid
        ? 'Mobile browsers cannot block or detect OS-level screenshots or screen recording. Tab switching, page leaving, and back navigation are monitored. For hardware screenshot blocking, use the updated EduVista Android App with native FLAG_SECURE enabled.'
        : 'Safari and mobile browsers on iPhone/iPad cannot block or detect OS-level screenshots or screen recording. Leaving the page or switching apps is monitored and logged for faculty review.',
    };
  }

  return {
    device_type: deviceType,
    browser,
    os_name: osName,
    protection_level: 'desktop_browser',
    is_mobile: false,
    is_tablet: false,
    is_android: false,
    is_ios: false,
    is_native_app: false,
    is_webview: false,
    supports_fullscreen: supportsFullscreen,
    supports_native_flag_secure: false,
    supports_screen_capture_events: false,
    summary_label: 'Desktop Browser Strict Mode',
    honest_notice:
      'Fullscreen enforcement, tab/focus monitoring, PrintScreen key signals, and copy/paste/print blocking are active. Note that no web browser can fully block operating-system capture tools or external cameras.',
  };
}

/**
 * Requests native Android FLAG_SECURE / Capacitor PrivacyScreen / iOS WKWebView monitoring when available.
 * Returns true only if a real native bridge handled the request.
 */
export function enableNativeExamSecurity(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.EduVistaNative?.enableSecureMode) {
      window.EduVistaNative.enableSecureMode();
      return true;
    }
    if (window.EduVistaNative?.setSecureFlag) {
      window.EduVistaNative.setSecureFlag(true);
      return true;
    }
    if (window.Android?.setSecureFlag) {
      window.Android.setSecureFlag(true);
      return true;
    }
    if (window.Capacitor?.Plugins?.EduVistaSecurity?.enableSecureMode) {
      window.Capacitor.Plugins.EduVistaSecurity.enableSecureMode();
      return true;
    }
    if (window.Capacitor?.Plugins?.PrivacyScreen?.enable) {
      void window.Capacitor.Plugins.PrivacyScreen.enable().catch(() => {});
      return true;
    }
    if (window.webkit?.messageHandlers?.EduVistaSecurity) {
      window.webkit.messageHandlers.EduVistaSecurity.postMessage({ action: 'enable' });
      return true;
    }
  } catch {
    // Non-fatal fallback to browser controls
  }
  return false;
}

export function disableNativeExamSecurity(): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.EduVistaNative?.disableSecureMode) {
      window.EduVistaNative.disableSecureMode();
      return;
    }
    if (window.EduVistaNative?.setSecureFlag) {
      window.EduVistaNative.setSecureFlag(false);
      return;
    }
    if (window.Android?.setSecureFlag) {
      window.Android.setSecureFlag(false);
      return;
    }
    if (window.Capacitor?.Plugins?.EduVistaSecurity?.disableSecureMode) {
      window.Capacitor.Plugins.EduVistaSecurity.disableSecureMode();
      return;
    }
    if (window.Capacitor?.Plugins?.PrivacyScreen?.disable) {
      void window.Capacitor.Plugins.PrivacyScreen.disable().catch(() => {});
      return;
    }
    if (window.webkit?.messageHandlers?.EduVistaSecurity) {
      window.webkit.messageHandlers.EduVistaSecurity.postMessage({ action: 'disable' });
    }
  } catch {
    // ignore cleanup failures
  }
}

/**
 * Registers both the global JS callback (for Android evaluateJavascript / iOS WKWebView)
 * and a DOM CustomEvent listener for native security events.
 */
export function subscribeNativeSecurityEvents(
  handler: (payload: NativeSecurityEventPayload) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const parseAndEmit = (raw: NativeSecurityEventPayload | string | null | undefined) => {
    if (!raw) return;
    let obj: NativeSecurityEventPayload | null = null;
    if (typeof raw === 'string') {
      try {
        obj = JSON.parse(raw) as NativeSecurityEventPayload;
      } catch {
        return;
      }
    } else if (typeof raw === 'object') {
      obj = raw;
    }
    if (obj && typeof obj.event_type === 'string') {
      handler(obj);
    }
  };

  window.__eduvistaOnNativeSecurityEvent = parseAndEmit;

  const onCustom = (e: Event) => {
    const ce = e as CustomEvent<NativeSecurityEventPayload | string>;
    parseAndEmit(ce.detail);
  };
  window.addEventListener('eduvista:native-security', onCustom);

  return () => {
    window.removeEventListener('eduvista:native-security', onCustom);
    if (window.__eduvistaOnNativeSecurityEvent === parseAndEmit) {
      delete window.__eduvistaOnNativeSecurityEvent;
    }
  };
}
