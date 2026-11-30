import {eventEnabled,eventFocusSnapshot,eventRequest,reconcileEventOrders} from './event-orders.mjs';
import {equal} from './shared.mjs';

const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};

export default {
  scheduled(_event,env,ctx) {
    ctx.waitUntil(reconcileEventOrders(env));
  },
  async fetch(request,env) {
    const {pathname,origin} = new URL(request.url);
    const reply = (body,status=200) => Response.json(body,{status,headers});
    if (pathname.startsWith('/api/event/')) return eventRequest(request,env);
    if (pathname==='/api/focus/event-snapshot') {
      if (request.method!=='POST') return reply({error:'METHOD_NOT_ALLOWED'},405);
      const token = (request.headers.get('Authorization')||'').replace(/^Bearer /,'');
      if (!env.FOCUS_SYNC_TOKEN || env.FOCUS_SYNC_TOKEN.length<32 || !equal(token,env.FOCUS_SYNC_TOKEN)) {
        return reply({error:'UNAUTHORIZED'},401);
      }
      if (!eventEnabled(env)) return reply({error:'UNCONFIGURED'},503);
      try {
        const raw = await request.text();
        if (raw.length>10000) return reply({error:'BAD_REQUEST'},413);
        const payload = JSON.parse(raw);
        if (!payload || typeof payload.event!=='string') return reply({error:'BAD_REQUEST'},400);
        return reply({ok:true,...await eventFocusSnapshot(env.DB,payload.event)});
      } catch (error) {
        if (error instanceof SyntaxError || error.message==='BAD_REQUEST') return reply({error:'BAD_REQUEST'},400);
        if (error.message==='NOT_FOUND') return reply({error:'NOT_FOUND'},404);
        return reply({error:'SYNC_UNAVAILABLE'},503);
      }
    }
    if (pathname.startsWith('/api/') || !env.ASSETS) return reply({error:'NOT_FOUND'},404);
    if (pathname==='/heart-village') return new Response(null,{status:308,headers:{...headers,Location:'/heart-village/'+new URL(request.url).search}});
    const assetUrl = pathname==='/' || pathname==='/heart-village/' ? origin+'/heart-village/index.html' : request.url;
    const asset = await env.ASSETS.fetch(new Request(assetUrl,request));
    const response = new Response(asset.body,asset);
    for (const [name,value] of Object.entries(headers)) response.headers.set(name,value);
    response.headers.set('X-Frame-Options','DENY');
    if (pathname.startsWith('/event-admin')) {
      response.headers.set('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    }
    return response;
  }
};
