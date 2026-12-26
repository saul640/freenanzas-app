// A change of billing cycle must never create another subscription.
export function billingChoice(profile, cycle) {
    if (!profile || !['annual','monthly'].includes(cycle)) return 'wait';
    if (!profile.paypalSubscriptionId || ['CANCELLED','EXPIRED'].includes(profile.paypalStatus)) return 'new';
    if (profile.cancelAtPeriodEnd || profile.paypalStatus !== 'ACTIVE') return 'manage';
    return profile.planType === cycle ? 'current' : 'revise';
}

export async function startBilling(actions, options, cycle, shown, loadCurrent) {
    const current = await loadCurrent();
    const mode = billingChoice(current, cycle);
    if (mode !== billingChoice(shown, cycle) || current?.paypalSubscriptionId !== shown?.paypalSubscriptionId)
        throw new Error('subscription_changed');
    if (mode === 'new') return actions.subscription.create(options);
    if (mode === 'revise') return actions.subscription.revise(current.paypalSubscriptionId, { plan_id: options.plan_id });
    throw new Error('subscription_changed');
}
