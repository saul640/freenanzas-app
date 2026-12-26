import assert from 'node:assert/strict';
import test from 'node:test';
import {accessLevel} from './access.js';
import {planFor} from './billing.js';
import {dueDates,occurrences,loanPaid} from './calendar.js';

test('Profiles without a paid entitlement and suspended accounts expire',()=>{
  const now=Date.parse('2026-12-20T00:00:00Z');
  for(const [data,created,expected] of [
    [null,'2024-01-01','FREE'],[{},null,'FREE'],[{},'2026-12-19','FREE'],[{},'2025-12-11','PRO'],
    [{isPro:false,trialEndsAt:now+1},null,'TRIAL'],[{isPro:false,trialEndsAt:now},null,'FREE'],
    [{isPro:true,paypalStatus:'SUSPENDED'},null,'FREE'],[{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'SUSPENDED'},null,'FREE'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'SUSPENDED',currentPeriodEnd:now+1},null,'PRO'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'PAYMENT_FAILED',currentPeriodEnd:now-1},null,'FREE'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'CANCELLED',currentPeriodEnd:now+1},null,'FREE'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'ACTIVE'},null,'FREE'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'ACTIVE',currentPeriodEnd:now-1},null,'FREE'],
    [{isPro:true,paypalSubscriptionId:'demo',paypalStatus:'ACTIVE',subscriptionUpdatedAt:now-60000},null,'PRO'],
    [{legacyPro:true},'2026-12-19','FREE'],[{legacyPro:false},'2025-01-01','FREE'],
    [{adminProOverride:{active:true,expiresAt:now-1}},null,'FREE']
  ])assert.equal(accessLevel(data,created,now),expected);
});

test('Provider plans must correspond to the billing cycle',()=>{
  const env={PAYPAL_PLAN_MONTHLY:'m',PAYPAL_PLAN_ANNUAL:'a'};
  assert.equal(planFor({plan_id:'m',custom_id:'a|monthly'},env),'monthly');
  assert.throws(()=>planFor({plan_id:'m',custom_id:'a|annual'},env));
  assert.throws(()=>planFor({plan_id:'old'},env));
});

test('Month end, leap year, biweekly, date-only payments and old month flags',()=>{
  const row={startDate:'2024-01-31',amount:10};
  assert.deepEqual(dueDates(row,'2024-02'),['2024-02-29']);
  assert.deepEqual(dueDates(row,'2025-02'),['2025-02-28']);
  assert.deepEqual(dueDates(row,'2025-03'),['2025-03-31']);
  assert.deepEqual(dueDates({...row,startDate:'2026-01-01',frequency:'biweekly'},'2026-01'),['2026-01-01','2026-01-15','2026-01-29']);
  assert.ok(occurrences({...row,frequency:'weekly',paidMonths:['2026-01']},'2026-01').every(x=>x.paid));
  assert.equal(loanPaid({fechaUltimoPago:'2026-01-01',pagadoEsteMes:true},'2026-01'),true);
  assert.equal(loanPaid({fechaUltimoPago:'2026-01-01',pagadoEsteMes:true},'2026-02'),false);
});
