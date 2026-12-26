# XChat

一个可以自己部署的私人聊天项目。包含网页客户端、安卓客户端、Cloudflare Workers + D1 后端、Node.js 自托管后端，以及可选的 AI 机器人 Worker。

- 端到端加密：X3DH 棘轮、AES-GCM、本地密钥恢复码与云备份
- 单聊、群聊、图片、语音、视频通话、位置共享
- 动态（星园）、留言板、亲密关系、小游戏、应用锁
- 可选 AI 机器人：文字聊天、看图、语音转写、画图、定时提醒

## 目录结构

```
web_src/                前端源码（app.src.js、admin.src.js、emoji 索引）
web/                    可直接部署的静态网页
cloudflare/src/         Cloudflare Worker 主后端（D1）
cloudflare/bot/         可选 AI 机器人 Worker
cloudflare/relay/       可选中转节点 Worker
server/                 Node.js + SQLite 自托管后端
android/                安卓 WebView 客户端源码
scripts/                前端构建脚本
```

## 快速开始：本地 Node 后端

需要 Node.js 22.5 以上。

```bash
cd server
cp .env.example .env
# 修改 .env 里的 JWT_SECRET 和 INVITE_CODE
npm install
npm start
```

浏览器打开 `http://localhost:3000`。

## 部署到 Cloudflare

1. 在 Cloudflare 控制台创建一个 D1 数据库，例如 `xchat-db`。
2. 修改 `cloudflare/wrangler.toml`，把 `database_id` 换成你的 D1 ID。
3. 部署后端：

```bash
cd cloudflare
npm install
npx wrangler deploy
```

4. 构建前端并部署到 Cloudflare Pages：

```bash
npm install
npm run build:web
# 将 web/ 目录部署为 Pages 项目，并把 Worker 的 /api/* 路由到主 Worker；
# 或者直接使用 web/_worker.js 作为 Pages Functions（如果保留该文件）。
```

5. 在登录页的「服务器设置」里填入你的 Worker 或 Pages 地址（例如 `https://chat.example.com`）。

## 服务器更改入口

开源版在客户端里保留了两处修改服务器的入口：

- **登录页**：「服务器设置」默认展开，填服务器地址后点「连接」。浏览器版会把地址写入 `localStorage`；安卓版会调用原生 `setCloudUrl` 并重新加载。
- **设置页 → 管理面板 → 聊天服务器**：填地址、测试并保存，切换后会退出当前账号。

安卓默认服务器可以在构建时通过环境变量指定：

```bash
cd android
XCHAT_SERVER_URL="https://chat.example.com" gradle assembleFriendRelease
```

不设置时，App 启动后使用内置本机服务器模式，可在登录页再改服务器地址。

## 安卓客户端

```bash
cd android
# 需要 JDK 17、Android SDK 33 和 Gradle 8.x（仓库不含 gradle-wrapper.jar，直接使用系统 gradle）
gradle assembleFriendRelease
```

- `XCHAT_KEYSTORE`、`XCHAT_KEYSTORE_PASSWORD`、`XCHAT_KEY_ALIAS`、`XCHAT_KEY_PASSWORD` 用于 release 签名；不配置时回退 debug 签名。
- 仓库只保留文本源码。`android/app/src/main/assets/` 里的字体、音频、贴纸、壁纸等大体积资源请自行准备；`web/` 里构建出的 `app.js` 也会在打 APK 时一起打包。
- 首次构建前请执行 `npm run build:web` 生成 `web/app.js`。

## 可选：AI 机器人

机器人使用与主站相同的 D1，并通过 Workers AI 调用模型。

1. 先部署主站，注册一个机器人账号并记下它的用户 ID。
2. 在 `cloudflare/bot/wrangler.toml` 填入 D1 `database_id`、`BOT_ID`，把 `KICK_SECRET` 改成随机字符串。
3. 在主 Worker 的 `CONFIG` 里填入相同的 `BOT_USER_ID`、`BOT_KICK_URL`、`BOT_KICK_SECRET`。
4. 部署机器人：

```bash
cd cloudflare/bot
npx wrangler deploy
# 初始化机器人的加密身份
curl "https://你的机器人域名/init?k=你的KICK_SECRET"
```

前端里可通过 `window.XCHAT_BOT_USERNAME` 或 `window.XCHAT_BOT_USER_ID` 指定机器人账号。

## 可选：中转节点

修改 `cloudflare/relay/wrangler.toml` 的 `UPSTREAM` 为你的主站地址，部署后在前端 `index.html` 中配置 `window.XCHAT_RELAY_NODES = ["https://你的中转节点"]`。

## 说明

- 仓库不包含任何生产环境的服务器地址、账号、Token、数据库 ID 或签名证书。
- 大体积二进制资源（字体、音频、贴纸、壁纸、启动图）未提交；需要完整体验时请从自己的部署环境补充到对应目录。
- 开源协议：MIT。
