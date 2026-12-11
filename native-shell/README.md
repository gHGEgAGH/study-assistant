# day in and day out — 套壳本地 App 接入与打包方案

本目录提供一套**零侵入现有 `server.ts` 与 Supabase 业务**的套壳本地 App 接入包，不会影响根目录的 `npm install && npm run build`（Render 部署链路）及根项目 TypeScript 编译。

- **主推方案（Capacitor 7）**：`native-shell/capacitor/` — 配置最轻、原生权限与资源图标自动化最好，直接加载线上 Render HTTPS 地址并内置冷启动/断网等待页。
- **备选方案（Flutter WebView）**：`native-shell/flutter/` — 当你需要完全自定义原生骨架 UI、更强的离线壳控制力或统一 Flutter 工程体系时使用。

---

## 一、目录结构

```text
native-shell/
├── README.md                                  # 本指南
├── capacitor/
│   ├── package.json                           # 独立 Capacitor 7 依赖与打包脚本（与根目录隔离）
│   ├── capacitor.config.json                  # 应用名、状态栏、启动页、线上 HTTPS 与离线回退配置
│   ├── www/
│   │   ├── index.html                         # 本地启动/唤醒探测页（优雅应对 Render 30~50s 冷启动）
│   │   └── offline.html                       # 断网/超时降级重试页（errorPath）
│   └── patches/
│       ├── AndroidManifest.xml.snippet.xml    # Android 相机/麦克风/存储权限、queries 与 FileProvider
│       ├── MainActivity.kt                    # Android 大 PDF 流式选择、后置相机、blob PDF 落盘与语音权限
│       ├── Info.plist.snippet.xml             # iOS 隐私权限说明、文件 App 共享与严格 HTTPS ATS
│       └── IosPdfBridge.swift                 # iOS WKWebView blob PDF 落盘与系统分享面板桥接
└── flutter/
    ├── pubspec.yaml                           # Flutter WebView 依赖清单
    └── lib/main.dart                          # Flutter 壳入口（冷启动探测、500MB 文件选择、相机、PDF 落盘）
```

---

## 二、Capacitor 快速接入与个性化配置

### 1. 修改线上 HTTPS 地址
分别在以下两个文件中，将 `https://your-service-name.onrender.com` 替换为你的真实 Render HTTPS 域名：
1. `native-shell/capacitor/capacitor.config.json` 中的 `server.url` 与 `server.allowNavigation`。
2. `native-shell/capacitor/www/index.html` 中的 `REMOTE_URL` 常量。

> **为什么需要 `www/index.html`？**  
> 如果直接把 `server.url` 指向 Render，Render 免费版休眠期间打开 App 会白屏等待 30~50 秒。使用本地 `www/index.html` 探测 `/api/public-config` 并在唤醒成功后自动跳转（或直接配置 `server.url` + `errorPath: "offline.html"`），可彻底消除黑屏/白屏焦躁感；**注意：** 若使用 `www/index.html` 跳去线上域名，`capacitor.config.json` 必须保留 `allowNavigation` 包含你的 Render 域名与 `*.supabase.co`，否则会跳出至系统浏览器。

### 2. 自定义图标、状态栏与全屏启动页
1. 准备一张 `1024x1024`（或直接使用项目现有的 `/public/pwa-512x512.png`）图标放入 `native-shell/capacitor/resources/icon.png`（可选再放 `splash.png`）。
2. 在 `native-shell/capacitor/` 目录执行：
   ```bash
   cd native-shell/capacitor
   npm install
   npm run assets:sync
   ```
   `@capacitor/assets` 会自动裁剪生成 Android Adaptive Icon（各 DPI `mipmap-*`）与 iOS `AppIcon.appiconset` 及全屏启动图。
3. 状态栏与启动页已在 `capacitor.config.json` 的 `plugins.SplashScreen`（`#0f172a` 深色底）与 `plugins.StatusBar` 中预设完毕，无需额外代码。

---

## 三、4 大原生能力桥接说明

| 能力 | WebView 默认坑点 | 本方案桥接实现 |
| :--- | :--- | :--- |
| **大 PDF 选择（最高 500MB）** | 常见插件把文件读成 Base64 或 `Uint8Array` 进内存，百兆文件直接 OOM 闪退 | Android `MainActivity.kt` 通过 SAF `ACTION_OPEN_DOCUMENT` 直接回传 `content://` `Uri[]`；Flutter 通过 `FilePicker(..., withData: false)` 返回路径 `Uri`。WebView 按流式读取上传，**零内存拷贝**。 |
| **后置相机拍照** | WebView 内 `<input capture="environment">` 常直接忽略相机或报权限拒绝 | `MainActivity.kt` 拦截 `fileChooserParams.isCaptureEnabled`，动态申请 `CAMERA` 权限后创建 `FileProvider` 临时路径拉起系统后置相机；拒绝权限时自动提示并允许回退相册。 |
| **PDF 导出落盘（`blob:`）** | `pdfExport.ts` 前端生成 `blob:` URL 触发 `<a download>`，原生 WebView 无法直接下载 `blob:` | `MainActivity.kt`（Android）与 `IosPdfBridge.swift`（iOS）均注入轻量钩子拦截 `blob:` 链接，转为字节写入系统 **Downloads/dayinanddayout**（Android）或 **Documents/**（iOS「文件」App 可见），并调起系统打开/分享面板。 |
| **语音输入权限与降级** | iOS `WKWebView` 与部分国产 Android 系统 WebView 屏蔽 `webkitSpeechRecognition` | Android `onPermissionRequest` 会向系统申请 `RECORD_AUDIO` 并透传给 WebView；`hasSpeechRecognitionSupport()` 可检测设备是否缺失系统语音服务，缺失或被拒时温和降级提示「改用手机输入法麦克风听写」，不阻断作答。如需离线/全机型可用，可后续接入 `@capacitor-community/speech-recognition`。 |

---

## 四、Android / iOS 打包命令

### 1. Android 打包（Windows / macOS / Linux 均可）

```bash
cd native-shell/capacitor
npm install
npx cap add android
```

添加平台后，执行 3 处补丁合并：
1. 将 `patches/AndroidManifest.xml.snippet.xml` 中的权限、`<queries>` 与 `<provider>` 合并到 `android/app/src/main/AndroidManifest.xml`。
2. 确认 `android/app/src/main/res/xml/file_paths.xml` 包含 `cache-path`（用于相机拍照临时照片）：
   ```xml
   <?xml version="1.0" encoding="utf-8"?>
   <paths xmlns:android="http://schemas.android.com/apk/res/android">
       <external-files-path name="my_images" path="Pictures" />
       <cache-path name="cache" path="." />
       <external-path name="external" path="." />
   </paths>
   ```
3. 用 `patches/MainActivity.kt` 覆盖 `android/app/src/main/java/com/dayinanddayout/study/MainActivity.kt`。

执行资源同步与打包：
```bash
npm run assets:sync
npx cap sync android

# 1) 生成可直接安装测试的 Debug APK
cd android && ./gradlew assembleDebug
# 输出位置：android/app/build/outputs/apk/debug/app-debug.apk

# 2) 生成上架 Google Play / 正式分发用的签名 AAB 或 Release APK
# 需先生成签名密钥（仅首次）：
# keytool -genkey -v -keystore release.keystore -alias dayinanddayout -keyalg RSA -keysize 2048 -validity 10000
# 并在 android/app/build.gradle 配置 signingConfigs 后执行：
./gradlew bundleRelease   # 输出 .aab
./gradlew assembleRelease # 输出 .apk
```

### 2. iOS 打包（需 macOS + Xcode + CocoaPods）

```bash
cd native-shell/capacitor
npm install
npx cap add ios
```

添加平台后，执行 2 处补丁合并：
1. 将 `patches/Info.plist.snippet.xml` 中的隐私描述、`UIFileSharingEnabled` 与 `NSAppTransportSecurity` 合并到 `ios/App/App/Info.plist`。
2. （可选）将 `patches/IosPdfBridge.swift` 加入 Xcode `App` Target，并在 `CAPBridgeViewController` 的 `webView` 中注册 `nativePdfBridge` 与注入 `IosPdfBridge.blobHookScript`。

执行同步与打包：
```bash
npm run assets:sync
npx cap sync ios
cd ios/App && pod install

# 打开 Xcode 配置 Signing Team（Apple Developer 账号）后即可真机调试或 Product -> Archive 打包 IPA / TestFlight
npx cap open ios
```

命令行无界面 Archive（CI/自动化场景）：
```bash
xcodebuild -workspace ios/App/App.xcworkspace \
  -scheme App \
  -configuration Release \
  -archivePath build/dayinanddayout.xcarchive \
  archive
```

---

## 五、Flutter WebView 方案使用方式（备选）

如果团队本身已有 Flutter 环境：
```bash
flutter create --org com.dayinanddayout --project-name day_in_and_day_out_shell my_shell
# 将 native-shell/flutter/pubspec.yaml 与 native-shell/flutter/lib/main.dart 覆盖到 my_shell/
# 并把 AndroidManifest.xml / Info.plist 中对应相机、麦克风与文件权限一并合入
cd my_shell
flutter pub get
flutter build apk --release      # Android APK
flutter build appbundle          # Android AAB
flutter build ipa --release      # iOS IPA（需 macOS）
```
切记修改 `lib/main.dart` 顶部的 `kRemoteAppUrl` 为你的 Render HTTPS 域名。

---

## 六、常见权限与 HTTPS 坑点排查清单

1. **HTTPS 与 Mixed Content（混合内容）**  
   - 保持 `cleartext: false` 与 `NSAllowsArbitraryLoads: false`，线上必须使用 `https://...onrender.com`。
   - 切勿在开发时把线上 URL 写成 `http://` IP 地址真机测试（Android 9+ 和 iOS 会直接拦截导致白屏）。
2. **Supabase 登录回调（OAuth / Magic Link）**  
   - 套壳加载线上 HTTPS 域名时，Supabase Authentication 的 `Site URL` 保持线上 `https://your-service-name.onrender.com` 即可正常回跳。
   - 若未来改用纯本地离线包（`capacitor://localhost`）或自定义 URL Scheme 登录，则必须额外在 Supabase Console 的 **Redirect URLs** 中登记 `com.dayinanddayout.study://login-callback`。
3. **Android 13/14/15 图片权限差异**  
   - Android 13（API 33）起 `READ_EXTERNAL_STORAGE` 已废弃，相册读取必须申请 `READ_MEDIA_IMAGES`；`AndroidManifest.xml.snippet.xml` 已用 `maxSdkVersion="32"` 做好双版本兼容。
4. **Render 免费实例冷启动超时**  
   - 建议配合外部免费监控（如 UptimeRobot 每 10 分钟请求一次 `GET /api/public-config`）减少白天休眠；夜间休眠被首次唤醒时，由本方案的 `www/index.html` 或 Flutter `_probeAndBoot()` 兜底轮询最多 65 秒并展示友好引导。
5. **iOS 导出 PDF 找不到位置**  
   - 必须同时在 `Info.plist` 中配置 `UIFileSharingEnabled = true` 与 `LSSupportsOpeningDocumentsInPlace = true`，否则用户打开 iPhone 自带「文件」App 看不到应用的专属文件夹。
