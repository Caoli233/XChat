/**
 * XChat 中转节点（可选）：客户端先把请求发到这里，再由这里转发给聊天服务器。
 * 聊天服务器看到的就只是这个节点的 IP，拿不到你的真实地址。
 * 部署：cd cloudflare/relay && npx wrangler deploy
 * 环境变量 UPSTREAM 指向真正的聊天服务器（例如 https://chat.example.com）。
 */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, x-app-version, x-app-platform',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS'
};

export default {
  async fetch(request, env) {
    const upstream = String(env.UPSTREAM || '').replace(/\/+$/, '');
    if (!upstream) return new Response('relay: missing UPSTREAM', { status: 500 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const target = upstream + url.pathname + url.search;
    const headers = new Headers(request.headers);
    // 不让真实来源信息原样带过去
    ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'cf-ipcountry', 'x-forwarded-proto'].forEach((name) => headers.delete(name));
    headers.set('x-relay-hop', '1');

    const init = { method: request.method, headers, redirect: 'follow' };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = await request.arrayBuffer();
    }
    let response;
    try {
      response = await fetch(target, init);
    } catch (error) {
      return new Response('relay: upstream unreachable', { status: 502, headers: CORS });
    }
    const out = new Response(response.body, { status: response.status, headers: response.headers });
    Object.entries(CORS).forEach(([key, value]) => out.headers.set(key, value));
    out.headers.set('cache-control', 'no-store');
    out.headers.delete('x-relay-hop');
    return out;
  }
};
