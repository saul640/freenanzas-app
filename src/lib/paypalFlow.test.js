import { test, expect, vi } from 'vitest';
import { billingChoice, startBilling } from './paypalFlow';
const options = { plan_id:'year', custom_id:'demo|annual' };
const profile = { paypalSubscriptionId:'existing', paypalStatus:'ACTIVE', planType:'monthly' };
test('a change revises the linked plan, and an unsupported revision never creates a second plan', async () => {
    const actions = { subscription: { create: vi.fn(), revise: vi.fn().mockResolvedValue('existing') } };
    const start = () => startBilling(actions,options,'annual',profile,async()=>profile);
    expect(await start()).toBe('existing');
    expect(actions.subscription.revise).toHaveBeenCalledWith('existing',{ plan_id:'year' });
    actions.subscription.revise.mockRejectedValueOnce(new Error('unsupported'));
    await expect(start()).rejects.toThrow('unsupported');
    expect(actions.subscription.create).not.toHaveBeenCalled();
    expect(billingChoice(profile,'monthly')).toBe('current');
});
test('new, paused, unpaid and out-of-date checkout sessions are distinguished', async () => {
    const actions = { subscription: { create:vi.fn(), revise:vi.fn() } };
    for (const status of ['SUSPENDED','PAYMENT_FAILED',null]) {
        const stale = {...profile,paypalStatus:status};
        await expect(startBilling(actions,options,'annual',stale,async()=>stale)).rejects.toThrow();
    }
    await expect(startBilling(actions,options,'annual',{},async()=>profile)).rejects.toThrow();
    expect(actions.subscription.create).not.toHaveBeenCalled();
    expect(actions.subscription.revise).not.toHaveBeenCalled();
    await startBilling(actions,options,'annual',{},async()=>({}));
    expect(actions.subscription.create).toHaveBeenCalledWith(options);
});
