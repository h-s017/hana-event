import {createServer,request as forward} from 'node:http';

const pages = new Set(['/','/heart-village','/heart-village/','/booking.mjs','/config.mjs',
  '/catalogue.mjs','/availability.mjs','/poster.jpg','/hineni.jpg','/alpalette.jpg','/event-admin.html',
  '/event-admin.js','/admin.css']);
const endpoints = new Set(['/api/event/catalogue','/api/event/orders','/api/event/status','/api/event/cancel',
  '/api/event/checkout','/api/event/admin','/api/event/webhook','/api/focus/event-snapshot']);
const asset = /^\/assets\/(?:fonts\/)?[a-zA-Z0-9_.-]+\.(?:css|woff2|webp|jpg|png)$/;

// A tunnel fronts this allowlist, never Wrangler itself or its local database explorer.
createServer((incoming,outgoing)=>{
  const path = new URL(incoming.url,'http://localhost').pathname;
  const publicPage = ['GET','HEAD'].includes(incoming.method) && (pages.has(path) || asset.test(path));
  const publicApi = ['POST','OPTIONS'].includes(incoming.method) && endpoints.has(path);
  if (!publicPage && !publicApi) {
    outgoing.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}).end('Not found');
    return;
  }
  const upstream = forward({hostname:'127.0.0.1',port:8891,path:incoming.url,
    method:incoming.method,headers:{...incoming.headers,host:'127.0.0.1:8891'}},reply=>{
    outgoing.writeHead(reply.statusCode,reply.headers);
    reply.pipe(outgoing);
  });
  upstream.on('error',()=>outgoing.writeHead(502).end());
  incoming.pipe(upstream);
}).listen(8890,'127.0.0.1');
