# 十岁啦 · 3D 云朵世界

糖糖十岁成长册的 3D 播放端。相册、照片管理、登录和服务器都用旁边的 `../birthday/`，这里只管"玩"和"看"。

## 打开

两个文件夹要放在一起。在它们的上级文件夹里：

```bash
python3 -m http.server 8080
```

然后打开 `http://localhost:8080/birthday3d/`。用相册服务器时，登录后打开 `/birthday3d/`。

打包好的程序已经放在 `dist/`，不用安装任何东西，运行时也不连外网。摄像头动作要用的模型先跑一次 `sh ../birthday/tools/fetch-vendor.sh`，并在 `../birthday/js/config.js` 里把 `local` 设为 `true`。

## 怎么玩

| 按键 | 作用 |
| --- | --- |
| OK / 回车 / 空格 | 摸一摸、玩这一关 |
| → / ← | 往前走 / 往回走 |
| ↓ | 看这一年的更多照片 |
| ↑ / 返回 | 退出来 |
| M / F | 静音 / 全屏 |

手指和鼠标：点东西、拖着世界走。摄像头：挥手、张开双手、握拳、举手、笑、哭脸、比心、吹气。说话：屏幕下方会提示说什么，出声就算数。

`config.js` 可以改画质、说话方式（`auto` 自动、`local` 只在本机识别字词、`off` 只听声音大小）和"靠着看"的快慢。

网址后面可以加：`?labels` 显示界面编号，`?q=low` 固定低画质，`?fps` 在标题显示帧率，`?lite` 看简单版。

## 修改以后

```bash
npm install
node tools/build.js
```

```bash
node tools/e2e.js
```

| 工具 | 用途 |
| --- | --- |
| `tools/e2e.js [场景]` | 自动测试：remote、watch、touch、mouse、gestures、camera、voice、bare、quiet、lite、auto |
| `tools/glyphs.py` | 检查每个字在圆体字库里都有 |
| `tools/fps.js [画质]` | 在当前这台机器上量每章的帧率 |
| `tools/shots.js [tv 或 phone]`、`tools/screens.js` | 重拍截图、重做界面编号总览 |
| `tools/samples.js`、`tools/artifact.js` | 重做示例照片、重做在线试玩页 |

设计说明见 `docs/DESIGN.md`，每一屏的编号和截图见 `docs/screens.html`。
