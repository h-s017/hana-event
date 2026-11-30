import {verifyPortalyCallback} from './vendor/portaly-signature.mjs';

const basePath = '/api/creator-subscription';
const fail = code => { throw new Error(code); };
export function livePortalyConfigured(env) {
  return env.EVENT_MODE==='live' && env.PORTALY_LIVE_ENABLED==='true' &&
    /^pcs_live_/.test(env.PORTALY_API_KEY||'') && !!env.PORTALY_CALLBACK_SECRET &&
    env.PORTALY_PHYSICAL_EVENT_APPROVED==='true' && !!env.PORTALY_EVENT_PLAN_ID;
}
export function portaly(env, fetcher=fetch) {
  const host = new URL(env.PORTALY_API_HOST || 'https://portaly.ai');
  if (host.origin!=='https://portaly.ai' || host.username || host.password || host.pathname!=='/') fail('UNCONFIGURED');
  if (env.EVENT_MODE==='live' ? !livePortalyConfigured(env) : !/^pcs_test_/.test(env.PORTALY_API_KEY||'')) fail('UNCONFIGURED');
  async function api(path, body) {
    const response = await fetcher(host.origin+path,{
      method:body?'POST':'GET',redirect:'manual',
      signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+env.PORTALY_API_KEY,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    if (!response.ok) fail('PORTALY_UNAVAILABLE');
    return (await response.json()).data;
  }
  async function session(data,amount) {
    if (!Number.isSafeInteger(amount)||amount<=0) fail('BAD_REQUEST');
    const result = await api(basePath+'/checkout-sessions',{...data,amount});
    const url = new URL(result.checkoutUrl);
    if (url.origin!==host.origin || url.username || url.password || !result.sessionId ||
      !Number.isFinite(Date.parse(result.expiresAt)) || result.amount!==amount) fail('PORTALY_RESPONSE_INVALID');
    return {sessionId:result.sessionId,checkoutUrl:url.href,expiresAt:Date.parse(result.expiresAt)};
  }
  return {
    async eventPlan() {
      if (!env.PORTALY_EVENT_PLAN_ID) fail('UNCONFIGURED');
      const plan = await api(basePath+'/plans/'+encodeURIComponent(env.PORTALY_EVENT_PLAN_ID));
      if (plan?.id!==env.PORTALY_EVENT_PLAN_ID || plan.status!=='active' || plan.billingPeriod!=='one-time' ||
        plan.pricingType!=='dynamic' || plan.currency!=='TWD') fail('UNCONFIGURED');
      return plan;
    },
    createPaymentSession:session,
    getPaymentSession:id=>api(basePath+'/checkout-sessions/'+encodeURIComponent(id)),
    getSubscription:id=>api(basePath+'/subscriptions/'+encodeURIComponent(id))
  };
}

export function signedPortalyEvent(headers,payload,secret,time=Date.now()) {
  const event = headers.get('x-portaly-event');
  const timestamp = headers.get('x-portaly-timestamp') || '';
  const signature = headers.get('x-portaly-signature') || '';
  if (!secret||!event||!payload||event!==payload.event ||
    !/^\d{4}-\d\d-\d\dT/.test(timestamp)||!Number.isFinite(Date.parse(timestamp))||
    Math.abs(time-Date.parse(timestamp))>300000 || !/^[a-f0-9]{64}$/.test(signature) ||
    !verifyPortalyCallback({secret,payload,timestamp,signature})) fail('INVALID_SIGNATURE');
  return payload;
}
