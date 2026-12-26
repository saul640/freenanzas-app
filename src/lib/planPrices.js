// Rounded only for the displayed discount. The two contract prices are exact cents.
export const planCents = Object.freeze({ monthly: 499, annual: 4788 });
export const priceText = cents => '$' + (cents / 100).toFixed(2);
export const annualSavingPercent = Math.round(100 * (1 - planCents.annual / (planCents.monthly * 12)));
export function planLabel(cycle) {
    if (cycle !== 'monthly' && cycle !== 'annual') return null;
    return priceText(planCents[cycle]) + (cycle === 'monthly' ? ' USD / mes' : ' USD / año');
}

export function validateCatalog(monthly, annual) {
    if (!monthly?.product_id || monthly.product_id !== annual?.product_id || !monthly.id || !annual.id || monthly.id === annual.id)
        throw new Error('Verifica el producto y los dos contratos de PayPal.');
    for (const [key, plan] of [['monthly',monthly], ['annual',annual]]) {
        const regular = plan.billing_cycles?.find(row => row.tenure_type === 'REGULAR');
        const price = regular?.pricing_scheme?.fixed_price;
        if (plan.status !== 'ACTIVE' || plan.billing_cycles?.length !== 1 || !regular ||
            regular.frequency?.interval_count !== 1 || regular.frequency?.interval_unit !== (key === 'monthly' ? 'MONTH' : 'YEAR') ||
            price?.currency_code !== 'USD' || !/^\d+(?:\.\d{1,2})?$/.test(price.value) ||
            Math.round(Number(price.value) * 100) !== planCents[key] ||
            Number(plan.payment_preferences?.setup_fee?.value || 0) !== 0) {
            throw new Error('El importe, el estado o el ciclo de PayPal no coincide con la oferta de la web.');
        }
    }
    return true;
}

export function planBadge(kind,status) {
    if (kind === 'trial') return 'PRUEBA';
    if (kind === 'pro') return 'ACTIVO';
    if (status === 'SUSPENDED') return 'EN PAUSA';
    if (status === 'CANCELLED') return 'CANCELADO';
    if (status === 'EXPIRED') return 'VENCIDO';
    return kind === 'cancelled' ? 'REVISAR' : 'SIN PRO';
}
