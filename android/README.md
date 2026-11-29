# 阿蓝 · Android 壳（路线 A：资源打包进 APK）

一个**只有 WebView** 的原生壳，页面来自上一层 **`mobile/`** 目录。没有框架、没有 npm、
没有 Capacitor —— 原生部分只有四件事：文件选择器、麦克风授权、返回键、JS 桥。

> **`mobile/` 与 `app/` 是两个产品，不是一份代码的两个入口。**
> `app/` 是 iOS 网页版（PWA），**已冻结在 1.65**，不再改；Android 版从 `mobile/` 起步，版本线 2.x。
> 以后再动 Android，只改 `mobile/`，别去碰 `app/`。

## 为什么不复制一份前端

`app/build.gradle.kts` 里：

```kotlin
assets.srcDirs("src/main/assets", "../../mobile")
```

直接把 `dsh-memo/mobile` 当成 assets 根目录。改 `mobile/index.html` 立刻进包，
`mobile` 内部只有一份前端。

## origin 与数据

页面用 `WebViewAssetLoader` 从 `https://appassets.androidplatform.net/assets/index.html` 加载：

- 是 https → secure context，麦克风可用；
- 是固定的主机名 → `localStorage` 的 origin 不随版本/路径变化，**API Key、PAT 覆盖安装不丢**；
- 不使用 `file://`（会使 `import('./vendor/pdf/pdf.min.mjs')` 被 CORS 拦死）。

## 一次性准备

1. **JDK 17 + Android SDK**（platform 34 / build-tools 34.0.0）。
   最省事的路径是装 **Android Studio**，打开本目录，它会同时提供 JDK、SDK 和 Gradle。
2. 图标（只需要一次，或换了 `app/icon.svg` 之后）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\make-icons.ps1
```

3. 正式签名（可选，但**建议**——debug 签名换机器就装不上覆盖包）：

```properties
# android/keystore.properties（已在 .gitignore 里）
storeFile=../keystore.jks
storePassword=***
keyAlias=alan
keyPassword=***
```

```bash
keytool -genkeypair -v -keystore ../keystore.jks -alias alan \
        -keyalg RSA -keysize 2048 -validity 10950
```

**keystore 丢了就不能升级，只能卸载重装**（卸载会清掉 App 内的 Key/PAT，云端 `pack/` 不受影响）。

## 打包

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\make-apk.ps1
# 产物：dist\dsh-memo-1.65.apk
```

或在 Android Studio 里 `Build → Generate Signed Bundle / APK → APK`。

安装（覆盖安装保留数据）：

```bash
adb install -r dist\dsh-memo-1.65.apk
```

## 版本号纪律

`app/index.html` 的 `APP_VER`（现在是 `1.65 · …`）与 `app/build.gradle.kts` 的
`versionName "1.65" / versionCode 165` **必须同步递增**，否则分不清装的是哪版。

## 装完必须验的四件事（顺序别乱）

| # | 验什么 | 怎么验 | 不过怎么办 |
|---|---|---|---|
| 1 | **CORS** | 发一句话，能流式出字 | origin 变成 `appassets.androidplatform.net` 后若被服务端拒，需在 `shouldInterceptRequest` 里做原生转发（大改，先报我） |
| 2 | **麦克风** | 连点两次录音，第二次也要出字 | 看 `onPermissionRequest` 是否被调用；`BuildConfig.DEBUG` 时用 `chrome://inspect` 看 console |
| 3 | **文件选择** | 选一个 `.docx`，能上传解析 | 确认 `onShowFileChooser` 命中（日志里加一行） |
| 4 | **键盘** | 输入框聚焦，观察是否被挡/飞走 | 壳已经 `adjustResize` + 禁 `configChanges` 重建；若 `--kb` 重复扣减，再调 `syncKeyboard` |

## 已知风险（写在这里比踩了再查好）

- **返回键**：靠 `evaluateJavascript` 问页面「还能不能收」。页面结构一变（`.sheet.open`、`#drawer.open`）就要同步改 `BACK_JS`。
- **外部链接**：一律丢给系统浏览器，不在壳里开新页。
- **不做热更新**（路线 A）：每次改前端都要重新打包 + `adb install -r`。
- **不加插件就够用**：以后要本地 SQLite，再加一个 `addJavascriptInterface` 的桥，别引 Capacitor。

## 本机已装好的便携工具链（2026-11-29）

这台机器上已经有一整套**可移除**的构建工具，不在仓库里：

```
E:\android-toolchain\
  jdk\            Temurin JDK 17.0.21.1
  gradle\         Gradle 8.7
  sdk\            platform-tools / platforms;android-34 / build-tools;34.0.0
  setup.ps1       下载解压 JDK+Gradle+cmdline-tools
  stage2-sdk.ps1  接受许可 + 装 SDK 包
  stage3-build.ps1 编译（会写 local.properties、输出 build.log）
```

一条命令出包（不需要 Android Studio，不需要改 PATH）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File E:\android-toolchain\stage3-build.ps1
# 产物：app\build\outputs\apk\release\app-release.apk
```

换到 Mac 时，把 `E:\android-toolchain` 换成任意目录，改 `stage3-build.ps1` 里的三行路径即可；
**keystore.jks 必须跟过去**，否则签名不同、装不上覆盖包，只能卸载重装。

