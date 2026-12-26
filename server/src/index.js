'use strict';

const { createChatServer } = require('./app');

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const { server, io, db } = createChatServer();

server.listen(port, host, () => {
  console.log(`XChat 服务已启动：http://${host}:${port}`);
  console.log('手机与电脑连接到同一网络后，可在 App 登录页填写此服务的局域网地址。');
});

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  io.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
