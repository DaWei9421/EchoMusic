# Music

黑胶风格的跨平台音乐播放器（原名「回声音乐」）：**Windows 桌面端**（Electron）+ **安卓 APP**（WebView），支持 LX Music 风格自定义音源脚本。

> 这个仓库只存放源代码；**可直接运行的安装包在 [Releases](../../releases/latest) 页面下载**。

## 下载安装

打开 [最新版本 Releases](../../releases/latest)，按设备下载对应文件：

| 文件 | 平台 | 使用方法 |
| --- | --- | --- |
| `Music-v1.3.0-win32-x64.zip` | Windows 10/11 x64 | 解压到任意目录，双击 `Music-win32-x64\Music.exe` 即可运行，免安装 |
| `Music-v1.3.1-android.apk` | 安卓 8.0+（minSdk 26） | 传到手机后点击安装，需允许「安装未知来源应用」 |

更多细节见压缩包/APK 内附的 `使用说明.txt`，或直接看仓库里的 [使用说明.txt](使用说明.txt)。

## 功能概览

- **发现音乐**：猜你喜欢 / 随机推荐 / 全网实时热搜 / 各平台榜单推荐 + 心动模式
- **搜索**：网易云 / 酷我 / 酷狗 / QQ音乐 / 咪咕
- **播放**：播放队列、顺序/单曲/随机、倍速（0.5x–2.0x）、均衡器、封面与进度拖动
- **歌词**：歌词页、桌面歌词悬浮窗（Windows）、偏移微调、手动搜索歌词
- **我的音乐**：我喜欢、最近播放、歌单、本地音乐扫描、下载（128K / 320K / FLAC）
- **外观与系统**：浅色/深色主题、主题色、迷你播放模式、系统托盘、全局媒体键（Windows）
- **自定义音源**：内置 fish_music 五源聚合音源，支持导入本地 `.js` 脚本或订阅 URL，可启停、重载、重命名、删除

## 自定义音源

- 桌面端与安卓端都内置 `fish_music.js`，随应用打包，可直接解析酷我 / 网易云 / 酷狗 / QQ音乐 / 咪咕的播放链接。
- 在「自定义源」页面可导入 LX Music 风格的 `.js` 音源脚本（本地文件）或订阅地址（例如 `https://m-api.ceseet.me/script`）。
- 安卓端脚本运行在 WebView 沙箱里，网络请求、加解密、压缩由原生桥完成；依赖 Node 专有 API（如 `process`、`require`、brotli）的脚本可能无法运行。

## 从源码运行

### Windows 桌面端（Node.js 18+）

```bash
npm install
npm start        # 开发模式运行
npm run pack     # 打包便携版到 dist/Music-win32-x64
```

### 安卓端（Android SDK 36 + Gradle 8.11+，JDK 17）

```bash
cd android
gradle assembleDebug     # 产物在 app/build/outputs/apk/debug/app-debug.apk
```

安卓端页面资源位于 `android/app/src/main/assets/www/`，是与 `src/renderer/` 同步后的副本。

## 目录结构

```
main.js                     Electron 主进程入口
src/main/                   主进程：在线接口、本地音乐、音源运行时、数据存储
src/renderer/               渲染层页面、脚本与样式（桌面端与安卓端共用）
assets/                     图标与音源脚本（fish_music.js）
android/                    安卓工程（Java WebView 壳 + 原生桥 EchoBridge）
使用说明.txt                 详细使用说明与已知限制
```

## 已知限制

- 安卓端暂不支持桌面歌词、系统托盘、迷你窗口，也不支持导入 M3U 与恢复备份文件。
- 安卓安装包为 Debug 签名，适合自用安装。
- 在线检索接口与第三方音源脚本由第三方提供，可用性由使用者自行判断。

## 声明

本项目仅供个人学习与本地音乐管理使用，请遵守相关平台条款与法律法规，支持正版音乐。
