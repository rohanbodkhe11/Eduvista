# EduVista Native Android (`FLAG_SECURE`) & iOS Exam Security Integration

Because this repository hosts the **EduVista web application (React + Vite + Express + Supabase/PostgreSQL)** and does **not** contain the Android Studio / Xcode native project for `Eduvista.apk`, the web layer now ships with a standardized native bridge protocol (`src/utils/examDeviceSecurity.ts`).

Add the small wrapper below to your existing native Android APK (and future iOS app) to enable OS-level screenshot blocking, screen-recording alerts, app-backgrounding events, and multi-window detection.

---

## 1. JavaScript ↔ Native Contract (Already Live in Web App)

### Web → Native
- Android WebView interface: `window.EduVistaNative.enableSecureMode()` / `disableSecureMode()`
  *(Also supports `window.Android.setSecureFlag(true/false)` and Capacitor `PrivacyScreen` plugin.)*
- iOS WKWebView message handler: `window.webkit.messageHandlers.EduVistaSecurity.postMessage({ action: "enable" | "disable" })`

### Native → Web
Invoke this JavaScript callback whenever a native security event fires:
```js
window.__eduvistaOnNativeSecurityEvent({
  event_type: "screenshot_detected", // | "screen_recording_detected" | "app_backgrounded" | "multi_window_entered" | "native_security_enabled" | "native_security_unavailable"
  source: "android_native",          // optional string
  reason: "screen_capture_callback", // optional string
  is_recording: true                 // optional boolean
});
```

---

## 2. Android APK (Kotlin) — `FLAG_SECURE` + Screen Capture Callback

In your `MainActivity.kt` hosting the WebView:

```kotlin
import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var examSecureActive = false
    private var screenCaptureCallback: Activity.ScreenCaptureCallback? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // ... initialize webView ...
        WebView.setWebContentsDebuggingEnabled(false) // disable remote debugging in release builds
        webView.settings.javaScriptEnabled = true
        webView.addJavascriptInterface(EduVistaSecurityBridge(), "EduVistaNative")

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            screenCaptureCallback = Activity.ScreenCaptureCallback {
                if (examSecureActive) {
                    emitSecurityEvent("screenshot_detected", "android14_screen_capture_callback")
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            screenCaptureCallback?.let { registerScreenCaptureCallback(mainExecutor, it) }
        }
    }

    override fun onStop() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            screenCaptureCallback?.let { unregisterScreenCaptureCallback(it) }
        }
        if (examSecureActive) {
            emitSecurityEvent("app_backgrounded", "activity_on_stop")
        }
        super.onStop()
    }

    override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean) {
        super.onMultiWindowModeChanged(isInMultiWindowMode)
        if (examSecureActive && isInMultiWindowMode) {
            emitSecurityEvent("multi_window_entered", "multi_window_mode")
        }
    }

    private fun emitSecurityEvent(eventType: String, reason: String) {
        val payload = JSONObject().apply {
            put("event_type", eventType)
            put("source", "android_native")
            put("reason", reason)
        }.toString()
        runOnUiThread {
            webView.evaluateJavascript(
                "window.__eduvistaOnNativeSecurityEvent && window.__eduvistaOnNativeSecurityEvent($payload);",
                null
            )
        }
    }

    inner class EduVistaSecurityBridge {
        @JavascriptInterface
        fun enableSecureMode(): Boolean {
            examSecureActive = true
            runOnUiThread {
                window.setFlags(
                    WindowManager.LayoutParams.FLAG_SECURE,
                    WindowManager.LayoutParams.FLAG_SECURE
                )
            }
            return true
        }

        @JavascriptInterface
        fun disableSecureMode(): Boolean {
            examSecureActive = false
            runOnUiThread {
                window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
            return true
        }

        @JavascriptInterface
        fun isSecureFlagSupported(): Boolean = true
    }
}
```

### What `FLAG_SECURE` Guarantees on Android APK
- Blocks hardware Power + Volume Down screenshots (shows system error `"Can't take screenshot due to security policy"`).
- Turns system screen recordings and casting/mirroring black.
- Blanks the app preview in the Android Recents / task switcher.
- On Android 14+ (API 34+), `ScreenCaptureCallback` also notifies EduVista to log `screenshot_detected` and show a warning immediately.

---

## 3. iOS App (Swift `WKWebView`) — Honest Limitations & Monitoring

iOS does **not** allow apps to block screenshots directly, but a native iOS shell can **detect** screenshots, screen recording, and app switching:

```swift
// Observe inside WKWebView host controller while examSecureActive == true:
NotificationCenter.default.addObserver(
    forName: UIApplication.userDidTakeScreenshotNotification,
    object: nil, queue: .main
) { _ in
    emitEvent("screenshot_detected", reason: "ios_screenshot_notification")
}

NotificationCenter.default.addObserver(
    forName: UIScreen.capturedDidChangeNotification,
    object: nil, queue: .main
) { _ in
    if UIScreen.main.isCaptured {
        emitEvent("screen_recording_detected", reason: "ios_screen_captured")
    }
}

NotificationCenter.default.addObserver(
    forName: UIApplication.willResignActiveNotification,
    object: nil, queue: .main
) { _ in
    emitEvent("app_backgrounded", reason: "ios_will_resign_active")
}
```

Safari on iPhone/iPad (and standard Android Chrome without the native APK) cannot access these OS APIs; the web app honestly displays **"Limited Mobile Protection"** and prevents unreliable mobile browser events from auto-failing students unless the exam owner enables it.
