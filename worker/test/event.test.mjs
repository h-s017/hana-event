import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {database,migrate as applyMigration} from './db.mjs';
import worker from '../src/index.mjs';
import {reconcileEventOrders} from '../src/event-orders.mjs';
import {portaly} from '../src/portaly.mjs';
import {signPortalyCallback} from '../src/vendor/portaly-signature.mjs';
import {attendance} from '../../availability.mjs';
import {candidates} from '../../catalogue.mjs';

const event = 'heart-village', site = 'https://events.example.test', api = 'https://api.example.test';
const eventTime = '2099-12-06', slot = eventTime+'-10:00';
const adminToken = 'x'.repeat(48), fakeSecret = 'test secret, never installed';
const cart = [{id:'A1',quantity:1},{id:'A2',quantity:1},{id:'C3',quantity:1}];
const booking = (options={}) => ({slot,lines:cart,...options});
const three = booking({lines:[{id:'A1',quantity:3}]});
function setup(migrate=true) {
  const DB = database({diagnostics:migrate});
  DB.sqlite.exec(execFileSync(process.execPath,[fileURLToPath(new URL('../scripts/seed.mjs',import.meta.url))],{encoding:'utf8'}));
  DB.sqlite.exec("UPDATE event_catalogue SET starts_on='2099-12-01',ends_on='2099-12-31',published=1");
  const env = {DB,EVENT_MODE:'mock',EVENT_SITE_ORIGIN:site,ADMIN_TOKEN:adminToken,PORTALY_CALLBACK_SECRET:fakeSecret};
  function request(action,body,token,extra={}) {
    return worker.fetch(new Request(api+'/api/event/'+action,{method:'POST',headers:{origin:action==='admin'?api:site,
      'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify({event,...body})}),env);
  }
  const admin = (action,body={}) => request('admin',{action,...body},adminToken);
  const manageSlot = (props={}) => admin('slot',{date:eventTime,time:'10:00',teamMask:7,capacity:6,mixes:['A','B','C','AC'],status:'open',...props});
  function webhook(order,kind='completed',overrides={},sentAt=Date.now(),signedWith=fakeSecret) {
    const payment = DB.sqlite.prepare('SELECT * FROM event_payment_attempts WHERE order_id=?').get(order.id);
    const eventName = 'creator_subscription.checkout.'+kind;
    const body = {event:eventName,mode:'mock',sessionId:payment.session_id,planId:payment.plan_id,
      paymentReference:'ref-'+order.id,status:kind,amount:order.amount,currency:'TWD',merchantOrderNumber:order.id,...overrides};
    const timestamp = new Date(sentAt).toISOString();
    return worker.fetch(new Request(api+'/api/event/webhook',{method:'POST',headers:{'content-type':'application/json',
      'x-portaly-event':body.event,'x-portaly-timestamp':timestamp,
      'x-portaly-signature':signPortalyCallback({secret:signedWith,timestamp,payload:body})},body:JSON.stringify(body)}),env);
  }
  return {env,DB,request,admin,manageSlot,webhook};
}
function addLiveMode(DB) {
  applyMigration(DB,'0014_event_live_payment.sql');
}
const token = char => char.repeat(64);
const parse = async r=>[r.status,await r.json()];

test('isolated event Worker shares six places across A, B and C and exposes an authenticated aggregate only',async()=>{
  const {DB,env} = setup();
  Object.assign(env,{EVENT_SITE_ORIGIN:api,FOCUS_SYNC_TOKEN:'f'.repeat(48)});
  const post = (path,body,access) => worker.fetch(new Request(api+path,{
    method:'POST',headers:{origin:api,authorization:'Bearer '+access,'content-type':'application/json'},
    body:JSON.stringify({event,...body})
  }),env);
  const manage = capacity => post('/api/event/admin',{
    action:'slot',date:eventTime,time:'10:00',teamMask:7,capacity,
    mixes:['A','B','C','ABC'],status:'open'
  },adminToken);
  assert.equal((await manage(7)).status,409);
  assert.equal((await manage(6)).status,200);
  assert.throws(()=>DB.sqlite.prepare("UPDATE event_slots SET capacity=7 WHERE id=?").run(slot),/CAPACITY_LIMIT/);
  assert.equal((await post('/api/event/orders',{slot,lines:[{id:'A1',quantity:4},{id:'B2',quantity:3}]},token('8'))).status,400);
  const cart = [{id:'A1',quantity:2},{id:'B2',quantity:2},{id:'C3',quantity:1}];
  const {order} = await (await post('/api/event/orders',{slot,lines:cart},token('a'))).json();
  assert.equal(order.quantity,5);
  assert.equal(order.amount,9800);
  for (const ticket of ['A1','B2','C3']) {
    const [status,body] = await parse(await post('/api/event/orders',{slot,lines:[{id:ticket,quantity:2}]},token(ticket[0].toLowerCase()==='a'?'4':ticket[0].toLowerCase())));
    assert.equal(status,409);
    assert.equal(body.error,'SLOT_FULL');
  }
  const lastPlace = await Promise.all(['A1','B2','C3'].map((id,i)=>post('/api/event/orders',{slot,lines:[{id,quantity:1}]},token(String(i+1)))));
  assert.deepEqual(lastPlace.map(r=>r.status).sort(),[200,409,409]);
  const snapshotPath = '/api/focus/event-snapshot';
  assert.equal((await post(snapshotPath,{},adminToken)).status,401);
  const summary = await (await post(snapshotPath,{},env.FOCUS_SYNC_TOKEN)).json();
  assert.equal(summary.slots.find(row=>row.id===slot).reserved,6);
  assert.equal(summary.slots.find(row=>row.id===slot).capacity,6);
  assert.equal(JSON.stringify(summary).includes(order.id),false);
  assert.ok(!DB.sqlite.prepare('PRAGMA table_info(event_orders)').all().some(row=>['name','email'].includes(row.name)));
  assert.equal((await post('/payment/notify',{},adminToken)).status,404);
  assert.equal((await post('/api/focus/calendar-sync',{},env.FOCUS_SYNC_TOKEN)).status,404);
  assert.equal((await post('/api/event/cancel',{id:order.id},token('a'))).status,200);
  assert.equal((await (await post(snapshotPath,{},env.FOCUS_SYNC_TOKEN)).json()).slots.find(row=>row.id===slot).reserved,1);
});

test('schedule import honors weekdays, qipao, and all partner blocks; unconfirmed slots never go on sale',()=>{
  assert.equal(attendance.length,124);
  const slots = candidates(attendance);
  assert.equal(slots.length,40);
  assert.equal(new Set(slots.map(s=>s.date)).size,10);
  assert.ok(slots.every(s=>s.status==='interest'&&s.capacity===0&&(s.teamMask&1)));
  assert.ok(slots.every(s=>![1,6].includes(new Date(s.date+'T00:00:00Z').getUTCDay())));
  assert.deepEqual(slots.find(s=>s.id==='2026-12-18-10:00').available,['A','B','C']);
  assert.equal(slots.some(s=>s.id==='2026-12-05-10:00'),false);
});

test('mixed tickets produce 6100, reject forged quote, enforce mix, and reserve atomically with idempotency',async()=>{
  const {request,manageSlot,DB} = setup();
  assert.equal((await manageSlot()).status,200);
  assert.equal((await parse(await request('orders',booking({quotedAmount:1}),token('1'))))[1].error,'PRICE_CHANGED');
  assert.equal((await parse(await request('orders',booking({lines:[{id:'A1',quantity:1},{id:'B1',quantity:1}]}),token('2'))))[1].error,'UNAVAILABLE');
  assert.equal((await request('orders',three,token('7'))).status,200);
  const results = await Promise.all([request('orders',booking({amount:1}),token('a')),request('orders',booking(),token('b'))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner = results.findIndex(r=>r.status===200);
  const access = token(winner===0?'a':'b');
  const {order} = await results[winner].json();
  assert.equal(order.amount,6100);
  assert.equal(order.status,'WAITING_PAYMENT');
  assert.deepEqual(order.lines.map(l=>l.unit_price),[2700,2400,1000]);
  const [retry,changed] = await Promise.all([request('orders',booking(),access),request('orders',booking({lines:[{id:'A1',quantity:3}]}),access)]);
  assert.equal((await retry.json()).order.id,order.id);
  assert.equal((await changed.json()).error,'ORDER_CONFLICT');
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM event_order_items WHERE order_id=?').get(order.id).n,3);
  assert.equal((await request('status',{id:order.id},token('3'))).status,404);
  assert.equal((await request('cancel',{id:order.id},access)).status,200);
  assert.equal((await request('orders',booking(),token('c'))).status,200);
});

test('interest never occupies a slot; held promotion requires admin and all teams; overlapping cohorts fail',async()=>{
  const {request,manageSlot,admin} = setup();
  assert.equal((await manageSlot({status:'interest',teamMask:1,mixes:[],capacity:0})).status,200);
  const access = token('a');
  const {order} = await (await request('orders',booking(),access)).json();
  assert.equal(order.status,'INTEREST');
  assert.equal((await request('checkout',{id:order.id},access)).status,409);
  assert.equal((await request('admin',{action:'orders'},access)).status,401);
  assert.equal((await manageSlot({teamMask:3})).status,409);
  assert.equal((await admin('order',{id:order.id,status:'WAITING_PAYMENT',reason:'團隊確認'})).status,409);
  assert.equal((await manageSlot()).status,200);
  assert.equal((await manageSlot({time:'13:00',mixes:['B']})).status,200);
  assert.equal((await parse(await manageSlot({time:'14:00',mixes:['A']})))[1].error,'TIME_CONFLICT');
  assert.equal((await admin('order',{id:order.id,status:'WAITING_PAYMENT',reason:'團隊確認'})).status,200);
  assert.equal((await request('orders',three,token('7'))).status,200);
  assert.equal((await request('orders',booking(),token('c'))).status,409);
});

test('signed checkout verifies money and mode, ignores browser returns, handles duplicates, confirms and refunds',async()=>{
  const {request,manageSlot,admin,webhook,DB} = setup();
  await manageSlot();
  const access = token('a');
  const {order} = await (await request('orders',booking(),access)).json();
  const paths = await Promise.all([request('checkout',{id:order.id},access),request('checkout',{id:order.id},access)]);
  assert.ok(paths.every(r=>r.status===200));
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM event_payment_attempts').get().n,1);
  assert.equal((await (await request('status',{id:order.id,paid:true},access)).json()).order.status,'PROCESSING');
  assert.equal((await webhook(order,'completed',{amount:1})).status,409);
  assert.equal((await webhook(order,'completed',{mode:'live'})).status,409);
  assert.equal((await webhook(order,'completed',{},Date.now()-301000)).status,401);
  assert.equal((await webhook(order,'completed',{},Date.now(),'forged')).status,401);
  assert.equal((await webhook(order,'completed',{event:'creator_subscription.active'})).status,200);
  assert.equal((await (await request('status',{id:order.id},access)).json()).order.status,'PROCESSING');
  assert.equal((await webhook(order)).status,200);
  assert.equal((await webhook(order)).status,200);
  assert.equal((await admin('order',{id:order.id,status:'CONFIRMED'})).status,200);
  assert.equal((await admin('order',{id:order.id,status:'REFUND_PENDING',reason:'營運測試'})).status,200);
  const session = 'sim_'+order.id;
  const refund = {event:'creator_subscription.payment.refunded',sessionId:undefined,
    subscriptionId:session,orderId:'mock-refund',refundedAmount:6100,orderMerchantOrderNumber:order.id};
  const refundFailed = {...refund,event:'creator_subscription.payment.refund_failed',refundFailureReason:'test'};
  assert.equal((await request('orders',three,token('7'))).status,200);
  assert.equal((await webhook(order,'completed',refundFailed)).status,200);
  assert.equal((await webhook(order,'completed',refundFailed)).status,200);
  assert.equal((await (await request('status',{id:order.id},access)).json()).order.status,'REFUND_PENDING');
  assert.equal((await (await request('orders',booking(),token('c'))).json()).error,'SLOT_FULL');
  assert.equal((await webhook(order,'completed',refund)).status,200);
  assert.equal((await webhook(order,'completed',refund)).status,200);
  assert.equal((await webhook(order)).status,200);
  assert.equal((await (await request('status',{id:order.id},access)).json()).order.status,'REFUNDED');
  assert.equal(DB.sqlite.prepare('SELECT count(*) AS n FROM event_webhook_events').get().n,3);
  assert.equal((await request('orders',booking(),token('c'))).status,200);
});

test('failure releases reserved capacity, provider expiry reconciles, and late payment goes to review',async()=>{
  const {request,manageSlot,webhook,env,DB,admin} = setup();
  await manageSlot();
  const access = token('a'), nextAccess = token('b');
  const {order} = await (await request('orders',booking(),access)).json();
  await request('checkout',{id:order.id},access);
  assert.equal((await request('cancel',{id:order.id},access)).status,409);
  const failedAt = '2026-11-30T03:30:00.000Z';
  const decline = {merchantOrderNumber:undefined,failedAt,failureReason:'card declined 4242424242424242 test@example.test'};
  assert.equal((await webhook(order,'failed',decline)).status,200);
  assert.equal((await webhook(order,'failed',{...decline,failureReason:'timeout'})).status,200);
  const failure = (await (await admin('orders')).json()).orders.find(row=>row.id===order.id);
  assert.equal(failure.failure_reason,'CARD_DECLINED');
  assert.equal(failure.failed_at,Date.parse(failedAt)/1000);
  assert.equal(JSON.stringify(failure).includes('test@example.test'),false);
  const {order:next} = await (await request('orders',booking(),nextAccess)).json();
  await request('checkout',{id:next.id},nextAccess);
  DB.sqlite.prepare('UPDATE event_payment_attempts SET expires_at=0 WHERE order_id=?').run(next.id);
  await reconcileEventOrders(env);
  assert.equal((await (await request('status',{id:next.id},nextAccess)).json()).order.status,'CANCELLED');
  assert.equal((await webhook(next)).status,200);
  assert.equal(DB.sqlite.prepare('SELECT status FROM event_payment_attempts WHERE order_id=?').get(next.id).status,'REVIEW');
  assert.equal((await request('orders',booking(),token('c'))).status,200);
});

test('Portaly adapter sends only server-recalculated one-time totals and rejects live keys in test',async()=>{
  const calls = [];
  const response = (data)=>Response.json({data});
  const gateway = portaly({PORTALY_API_KEY:'pcs_test_fixture',PORTALY_PHYSICAL_EVENT_APPROVED:'true',PORTALY_EVENT_PLAN_ID:'dynamic-fixture'},async (url,options)=>{
    const body = options.body?JSON.parse(options.body):null;
    calls.push({url,body});
    if (url.includes('/plans/')) return response({id:'dynamic-fixture',status:'active',billingPeriod:'one-time',pricingType:'dynamic',currency:'TWD'});
    if (url.endsWith('checkout-sessions')) return response({checkoutUrl:'https://portaly.ai/checkout/fixture',sessionId:'fixture',
      expiresAt:'2099-12-01T00:00:00.000Z',amount:body.amount});
    throw new Error('unexpected provider route');
  });
  assert.equal((await gateway.eventPlan()).id,'dynamic-fixture');
  await gateway.createPaymentSession({planId:'dynamic-fixture',amount:1},6100);
  assert.equal(calls[1].body.amount,6100);
  assert.throws(()=>portaly({PORTALY_API_KEY:'pcs_live_fixture'}),/UNCONFIGURED/);
});

test('missed checkout callback reconciles an authenticated charge once and retains unknown or uncharged sessions',async t=>{
  const {request,manageSlot,env,DB,admin} = setup();
  assert.equal((await manageSlot()).status,200);
  const access = token('a');
  const {order} = await (await request('orders',booking(),access)).json();
  assert.equal((await request('checkout',{id:order.id},access)).status,200);
  const sessionId = 'sim_'+order.id;
  DB.sqlite.prepare("UPDATE event_payment_attempts SET mode='test',expires_at=0 WHERE order_id=?").run(order.id);
  Object.assign(env,{EVENT_MODE:'test',PORTALY_API_KEY:'pcs_test_fixture',EVENT_CHECKOUT_PAUSED:'true'});
  assert.equal((await request('orders',three,token('7'))).status,503);
  let providerStatus = 'initiated', hasCharge = false;
  t.mock.method(globalThis,'fetch',async url=>{
    if (url.includes('/checkout-sessions/')) return Response.json({data:{sessionId,mode:'test',status:providerStatus,amount:6100,
      merchantOrderNumber:order.id,plan:{id:'mock-event-plan',currency:'TWD'}}});
    if (url.includes('/subscriptions/')) return hasCharge?Response.json({data:{id:sessionId,mode:'test',status:'active',
      planId:'mock-event-plan',billingPeriod:'one-time',lastChargedAt:'2026-12-18T02:00:00Z',lastPaymentReference:'test-charge'}}):
      new Response('{}',{status:404});
    throw new Error('Unexpected provider request');
  });
  const status = async () => (await (await request('status',{id:order.id},access)).json()).order.status;
  await reconcileEventOrders(env);
  assert.equal(await status(),'PROCESSING');
  providerStatus = 'completed';
  await reconcileEventOrders(env);
  assert.equal(await status(),'PROCESSING');
  hasCharge = true;
  await reconcileEventOrders(env);
  await reconcileEventOrders(env);
  assert.equal(await status(),'PAID');
  const row = (await (await admin('orders')).json()).orders.find(record=>record.id===order.id);
  assert.equal(row.payment_reference,'test-charge');
  assert.equal(row.history.filter(action=>action.action==='RECONCILED_PAID').length,1);
  const catalogue = (await (await request('catalogue',{})).json()).slots.find(record=>record.id===slot);
  assert.equal(catalogue.reserved,3);
});

test('live payments require production configuration and reject test callbacks and legacy checkout URLs',async()=>{
  const {env,DB,request,manageSlot,webhook} = setup(false);
  await manageSlot();
  const access = token('a');
  const {order} = await (await request('orders',booking(),access)).json();
  assert.equal((await request('checkout',{id:order.id},access)).status,200);
  const readAttempt = () => DB.sqlite.prepare('SELECT * FROM event_payment_attempts WHERE order_id=?').get(order.id);
  const old = readAttempt();
  addLiveMode(DB);
  assert.deepEqual(readAttempt(),old);
  applyMigration(DB,'0015_payment_failure_diagnostics.sql');
  applyMigration(DB,'0016_six_person_capacity.sql');
  Object.assign(env,{EVENT_MODE:'live',EVENT_ENVIRONMENT:'production',EVENT_PUBLIC_ORIGIN:api,PORTALY_API_KEY:'pcs_live_fixture',
    PORTALY_PHYSICAL_EVENT_APPROVED:'true',PORTALY_EVENT_PLAN_ID:'live-plan'});
  assert.equal((await request('catalogue',{},access)).status,503);
  env.PORTALY_LIVE_ENABLED='true';
  env.PORTALY_API_KEY='pcs_test_fixture';
  assert.equal((await request('catalogue',{},access)).status,503);
  env.PORTALY_API_KEY='pcs_live_fixture';
  assert.equal((await (await request('catalogue',{},access)).json()).mode,'live');
  assert.equal((await request('checkout',{id:order.id},access)).status,409);
  DB.sqlite.prepare("UPDATE event_payment_attempts SET mode='live',plan_id='live-plan' WHERE order_id=?").run(order.id);
  assert.equal((await webhook(order,'completed',{mode:'test'})).status,409);
  assert.equal((await webhook(order,'completed',{mode:undefined})).status,200);
  assert.equal((await (await request('status',{id:order.id},access)).json()).order.status,'PAID');
});
