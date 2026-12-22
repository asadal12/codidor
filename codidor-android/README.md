# Codidor Android

Use Codidor on your PC from your phone: chat, switch between Claude, ChatGPT and Gemini, send photos and files, look at project files and see how much of your plans is left. The AIs run on the PC, so it has to be on with Codidor open.

## Connect
1. On the PC, click the **phone** icon at the bottom left in Codidor.
2. Choose **From anywhere** (over the internet) or **Only at home** (same Wi-Fi).
3. Scan the code with the camera of your phone. Codidor opens in the browser. No app is needed.

The Android app does the same. In the PC window, open **More** and show the code for the app, then tap **Scan the code** in the app.

## Build the Android app
Requirements: Node.js 22+, Java 21, and Android SDK (`ANDROID_HOME` or `android` CLI).

```bash
cd codidor-android
npm install
npx cap sync android
```

Build a debug APK:
- **Windows:** `android\gradlew.bat -p android assembleDebug`
- **macOS / Linux:** `android/gradlew -p android assembleDebug`

The APK will be at `codidor-android/android/app/build/outputs/apk/debug/app-debug.apk`.

Or open in Android Studio:
```bash
npm run cap:open
```

## Security
- Phone access is **off** until you turn it on, and stays as you left it.
- Every request needs the code. Whoever has it can use your AIs, let them change files and run commands, and read your projects. **Disconnect all phones** makes a new code.
- *From anywhere* goes over a small service in `relay/` (a Cloudflare Worker) at a fixed address. Phone and PC both connect to it, so no port is opened. Messages are encrypted between phone and PC with a key made from the code, which the service never gets. It also delivers the phone page, so if you use the browser you trust whoever runs it; the Android app brings its own page. To run your own: `cd relay`, `npx wrangler deploy`, and put the address into `src/core/relay.js`.
- *Only at home* is not encrypted, so use it only in a Wi-Fi you trust. It also works over Tailscale, which is encrypted.
- Files can be read, not changed, and only in folders you use in Codidor.
