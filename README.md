# 魔理沙は大変なものを盗んでいきました (HTML5 Vector Player)

将经典 Flash PV《魔理沙は大変なものを盗んでいきました》（`IOSYS_tohootomebayashi_loving.swf`）反编译并重构为零依赖的原生现代 HTML5 Canvas 2D 矢量动画播放器，支持无上限刷新率亚帧补间插值、采样级 Web Audio 同步、YouTube 风格控制界面及 4K 60fps 视频烘焙。

## 版权声明 / Copyright

- 本作品原作动画、角色演出及音频等相关版权归 **カギ** 与 **IOSYS** 所有。
- 本仓库仅用于技术研究与个人学习交流，请勿用于商业用途。
- 1:06 处替换使用的《雅鲁藏布大峡谷》摄影作品：原作者 `mayanming`，采用 `CC BY-SA 3.0` 协议授权（见 [assets/bitmap_348.jpg.meta](assets/bitmap_348.jpg.meta)）。

## 目录结构

- `index.html` / `style.css` / `player.js` — 原生 HTML5 Canvas 2D 矢量渲染播放器（支持 4:3 带字幕全屏与 16:9 无字幕全屏）
- `bake.html` — 3840×2160 60fps 16:9 视频烘焙专用渲染页面
- `data/scene.js` / `data/scene.json` — 反编译提取的矢量图形、Morph 变形、字体、Sprite 与时间轴数据
- `decompiled/actions.as` — 反编译还原的 ActionScript 2 逻辑
- `assets/` — 提取的音频（`audio.mp3`）与位图资源

> 注：由于 `marisa_loving_4k60.mp4`（685 MB）超过 Git 单文件 100 MB 限制，已附在仓库的 **Releases (`v1.0.0`)** 中。

## 本地运行

直接用任意现代浏览器打开 `index.html`，或在项目根目录启动静态服务器：

```bash
python3 -m http.server 18765
```

然后访问 `http://127.0.0.1:18765/`。
