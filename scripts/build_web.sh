#!/bin/bash
# 前端降级编译：web_src/app.src.js、web_src/admin.src.js 是源码；
# 编译产物 web/app.js、web/admin.js 才能给老 WebView（Android 10 的 vivo 等，内核只到 Chrome 7x）用。
# 改完源码先跑这个，再打包发版。
set -e
cd "$(dirname "$0")/.."
ESB=./node_modules/.bin/esbuild
if [ ! -x "$ESB" ]; then ESB=./cloudflare/node_modules/.bin/esbuild; fi
"$ESB" web_src/app.src.js --bundle --format=iife --target=chrome70 --outfile=web/app.js --log-level=warning
"$ESB" web_src/admin.src.js --target=chrome70 --outfile=web/admin.js --log-level=warning
echo "built web/app.js $(wc -c < web/app.js) bytes, web/admin.js $(wc -c < web/admin.js) bytes"
