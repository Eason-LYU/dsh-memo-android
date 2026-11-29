# 阿蓝 Android 版（PWA 塞进原生壳）

把「桌面 AI 助手的人格 + 规则 + 记忆」搬到 Android 手机上：**原生壳 + 一个 WebView + 你自己的一份私有记忆仓库**，没有服务器、没有账号体系、没有遥测。

- 手机上：聊天（流式 / 思考过程 / KaTeX 公式 / 图片 / PDF·Word·Excel·PPT 解析 / 联网搜索）
- 电脑上：`tools/memo.mjs` 每小时把本机记忆整理成「记忆包」推进私有仓，手机只读；手机写的笔记回流到电脑
- 壳（`android/`）：手写 WebView，**不依赖 Capacitor / npm / 任何前端框架**

> iOS 版是另一套（PWA，挂 GitHub Pages），代码不共享 → [Eason-LYU/dsh-memo-app](https://github.com/Eason-LYU/dsh-memo-app)

## 它长什么样

| 聊天与公式 | 设置 |
|---|---|
| ![chat](docs/chat.png) | ![settings](docs/settings.png) |

核心是三件事：能聊天、能算公式、记得住你。

## 装 APK（最简单）

到 [Releases](../../releases) 下载最新的 `dsh-memo-<版本>.apk`，传到手机点开安装（需要允许「未知来源」）。

装上之后**是空的**——必须配好下面三样才能用。

## 配置（三件套）

打开 App → 右上「设置」，填：

| 项 | 填什么 |
|---|---|
| **API Key** | DeepSeek 的 key（`sk-…`）。模型请求直连 `api.deepseek.com`，不经过任何服务器 |
| **怎么称呼你** | 你的名字/昵称，留空就称「你」 |
| **数据仓** | 你**自己的私有仓**，形如 `你的用户名/dsh-memo-data` |
| **PAT** | 细粒度 token，只给那个私有仓的 `Contents: read and write` |

没有数据仓也能聊，只是**没有记忆**（每次都是陌生人）。

## 记忆从哪来

```
电脑 ~/.dsh/memory/  ──memo.mjs sync──►  私有仓 pack/*.md  ──►  手机只读
                                              ▲
手机写的笔记 pack/phone/*.md ─────────────────┘
```

1. 电脑上装 Node 18+，`git clone` 本仓
2. `cp tools/config.example.json tools/config.json`，填 `repo`（你的私有仓）与 `workspace`（`~/.dsh/memory/workspaces/` 下的目录名）
3. 把 PAT 存成仓库根目录的 `token.txt`（已在 `.gitignore` 里），或设环境变量 `MEMO_GH_TOKEN`
4. `node tools/memo.mjs sync` → 看到 `[push]` 一连串就通了
5. 设成每小时跑一次（Windows 任务计划 / macOS launchd / 随便一个 cron）

详细字段见 `tools/config.example.json` 的注释。

## 自己打包

需要一个 Android 构建环境（JDK 17 + Android SDK 34 + Gradle 8.7）。

```powershell
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File .\android\make-apk.ps1
```

```bash
# macOS / Linux（先装好 JDK17 + SDK34，gradle 在 PATH 上）
cd android && gradle assembleRelease
```

产物在 `android/app/build/outputs/apk/release/`。

**签名**：仓库里没有 keystore。自己生成一份：

```bash
keytool -genkeypair -v -keystore keystore.jks -alias alan \
        -keyalg RSA -keysize 2048 -validity 10950
```

然后写 `android/keystore.properties`：

```properties
storeFile=../keystore.jks
storePassword=你的密码
keyAlias=alan
keyPassword=你的密码
```

没有它也能编（自动用 debug 签名），但**换台机器重编就装不上覆盖包**，只能卸载重装。

## 目录

```
mobile/          WebView 里跑的那份页面（单文件 index.html + vendor/ 渲染库）
android/         原生壳（Gradle 工程；assets 直接指向 ../mobile）
tools/           memo.mjs 记忆包生成 / setup.mjs 初始化
docs/            截图
```

## 已知限制

- **语音输入在原生壳里不可用**：WebView 的 `getUserMedia` 拿不到音频，需要原生录音桥。壳里已把按钮藏掉。
- **改前端要重新打包**（资源随 APK），没有做热更新。
- 只测过 Android 8+ / arm64；平板和折叠屏没测。
- 记忆检索是**逐行关键词匹配**，不是语义检索。

## 许可

MIT，见 [LICENSE](LICENSE)。`mobile/vendor/` 下的第三方库（marked / DOMPurify / KaTeX / PDF.js）各自遵循上游许可。
