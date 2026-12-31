# Netflix 双语字幕 · 上英下中

一个 Chrome Manifest V3 扩展：在 Netflix 播放页实时显示双语字幕，**上方保留英文原字幕，下方叠加中文字幕**。不修改 Netflix 的字幕源数据，也不依赖 OCR，直接监听播放器字幕 DOM 并实时翻译。

## 效果

```
┌──────────────────────────────────────────────┐
│                                              │
│            I could not let you go.           │  ← 英文原字幕（整体上移）
│              我没办法放你走。                 │  ← 中文译文（动态定位在正下方）
│                                              │
└──────────────────────────────────────────────┘
```

窗口模式与全屏模式均生效，中文字幕根据英文原字幕的实际屏幕坐标水平居中对齐，可自由调整字号、上移距离与上下间距。

## 安装

1. Chrome 打开 `chrome://extensions`，开启右上角「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择本项目根目录（含 `manifest.json` 的这一层）。
3. 打开 Netflix 播放页，将字幕语言设为 **English** 并开始播放。
4. 点击浏览器右上角的扩展图标配置翻译服务（见下节）。

> 更新代码后：在 `chrome://extensions` 点击本扩展的「重新加载」，并 **F5 刷新已打开的 Netflix 标签页**，否则旧标签页不会注入新脚本。

## 翻译服务

在扩展弹窗的「服务类型」中选择，设置自动保存到本机浏览器。

| 服务 | 是否需要 Key | 说明 |
|---|---|---|
| **Chrome 内置翻译**（默认） | 否 | 免费，需桌面版 Chrome 138+；首次使用点「测试翻译」下载语言包，受限网络可能下载失败 |
| **OpenAI 兼容 API**（国内推荐） | 是 | 内置 DeepSeek / OpenAI / 通义千问 / Moonshot / 本地 Ollama 预设，自定义 Base URL、Key 与模型名 |
| **MyMemory** | 否 | 免费在线接口，需能访问其服务 |
| **LibreTranslate / 自定义接口** | 否 | 可本机 `docker run -p 5000:5000 libretranslate/libretranslate` 后填 `http://localhost:5000/translate` |
| **演示模式** | 否 | 不联网，用于先确认「上英下中」排版与位置 |

所有服务均带本地译文缓存（按服务、模型、目标语言隔离），重复台词秒出且不重复调用 API；缓存上限 1500 条，可在弹窗中一键清空。

## 设置项

- **总开关**：随时启用 / 暂停双语字幕。
- **目标语言**：简体中文 / 繁體中文。
- **中文字号**：16–48px。
- **英文上移距离**：24–140px，避免与中文重叠；Netflix 全屏时英文可能自动抬高，按实际画面微调。
- **上下字幕间距**：0–32px。
- **显示上方英文原字幕**：关闭后仅显示中文译文。
- **过滤 `[音效]` / `♪` 音乐标注**：按句过滤环境音描述。
- **缓存译文**：默认开启。
- **测试翻译**：用 `Hello, nice to meet you.` 快速验证当前服务是否可用。
- **页面诊断**：检查当前标签页是否注入成功、识别到的字幕容器、英文原文、最近报错与候选 DOM 节点。

## 工作原理

- `content.js`：通过 `MutationObserver` 监听 Netflix 字幕容器（`.player-timedtext` / `.player-timedtext-text-container` 及模糊兜底），抓取英文字幕、防抖后请求翻译，并将中文字幕浮层定位在英文正下方；切句、清空、切集（SPA）、全屏切换都会同步重置，过期请求结果会被丢弃以防错位。
- `content.css`：仅用 CSS `translate` 上移识别到的英文容器，不破坏 Netflix 自身的缩放与样式。
- `background.js`：服务进程，负责设置存储、翻译路由、译文缓存、过期请求过滤与离屏文档生命周期。
- `offscreen.html` / `offscreen.js`：承载 Chrome 内置 Translator API（Service Worker 无法直接访问 DOM 相关的内置 AI 接口）。
- `popup.html` / `popup.css` / `popup.js`：设置面板。

若 Netflix 改版导致抓不到字幕，优先调整 `content.js` 顶部的 `ROOT_SELECTORS` 与 `LINE_SELECTORS`。

## 本地演示与验证

不登录 Netflix 也能预览排版：

1. 在 `chrome://extensions` 本扩展的「详情」中打开「允许访问文件网址」。
2. 打开 `test/demo.html`，在弹窗中选择「演示模式」，点击「下一句字幕」即可查看上英下中效果。

端到端逻辑验证（需要 Node.js 与 jsdom）：

```bash
npm install --no-save jsdom
cd test && node verify.mjs
```

`test/verify.mjs` 使用 jsdom 加载真实 `background.js` 与 `content.js`，覆盖字幕抓取与定位、切句/清空、音效过滤、OpenAI 接口与缓存命中、MyMemory 接口、开关与排版实时生效、全屏挂载等场景。

## 常见问题

**字幕没出来 / 只有英文**
1. 确认已重新加载扩展并 **刷新 Netflix 播放页**。
2. 确认 Netflix 播放器字幕设为 English，且没有同时开启其他双语字幕扩展（会出现两层中文互相遮挡）。
3. 在弹窗切到「演示模式」验证排版；若演示模式正常，说明问题在翻译服务，点「测试翻译」查看具体报错。
4. 展开弹窗「页面诊断」→「检查当前标签页」，查看注入状态、字幕容器与最近错误。

**Chrome 内置翻译报语言包下载失败**
受限网络下常见，改用「OpenAI 兼容 API + DeepSeek 预设」最稳定，或使用 MyMemory / 本地 LibreTranslate。

**Netflix 画面改版后失效**
打开页面诊断查看候选 DOM 节点，把新容器选择器补充到 `content.js` 顶部的 `ROOT_SELECTORS`。

## 隐私说明

- 字幕文本仅发送至你在弹窗中选择的翻译服务；使用 Chrome 内置翻译、MyMemory 或 LibreTranslate 时不涉及自定义密钥。
- OpenAI 兼容 API 的 `API Key` 仅保存在本机 `chrome.storage.local`，不会上传到本项目或任何第三方服务器。
- 译文缓存同样只存于本机浏览器存储中。

> 本项目仅供个人学习观看使用，请遵守所在地区的服务条款与版权规定。
