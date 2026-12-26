import { it, vi, expect } from 'vitest';
import { verifyCatalog } from '../../scripts/verify-paypal-catalog.mjs';
import { validateCatalog, planBadge, planLabel, annualSavingPercent } from './planPrices';

function plan(unit, value) {
    return { id:'P-'+unit, product_id:'subscription', status:'ACTIVE', billing_cycles:[{
        tenure_type:'REGULAR', total_cycles:0, frequency:{interval_unit:unit, interval_count:1},
        pricing_scheme:{fixed_price:{currency_code:'USD',value}},
    }]};
}
const monthly=plan('MONTH','4.99');
const annual=plan('YEAR','47.88');

it('muestra el importe exacto del catálogo y calcula el descuento',()=>{
    expect(planLabel('monthly')).toBe('$4.99 USD / mes');
    expect(planLabel('annual')).toBe('$47.88 USD / año');
    expect(annualSavingPercent).toBe(20);
    expect(validateCatalog(monthly,annual)).toBe(true);
});
it('rechaza ciclos, tarifas, estados y productos inconsistentes',()=>{
    const cases=[plan('YEAR','47.90'),plan('MONTH','4.99'),{...annual,product_id:'other'},
        {...annual,status:'INACTIVE'}, {...annual,payment_preferences:{setup_fee:{value:'0.01'}}},
        {...annual,billing_cycles:[{},...annual.billing_cycles]}];
    for(const candidate of cases) expect(()=>validateCatalog(monthly,candidate)).toThrow();
});
it('separa las credenciales y usa solo las del entorno elegido para obtener los planes', async ()=>{
    const test={PAYPAL_ENV:'sandbox',PAYPAL_CLIENT_ID:'live',PAYPAL_SECRET:'private',
        PAYPAL_PLAN_MONTHLY:'P-OTHER',PAYPAL_PLAN_ANNUAL:'P-OTHER2'};
    const request=vi.fn();
    await expect(verifyCatalog(test,request)).rejects.toThrow(/entorno/);
    expect(request).not.toHaveBeenCalled();
    request.mockImplementation(async (url,options)=>{
        const target=new URL(url);
        expect(target.origin).toBe('https://api-m.sandbox.paypal.com');
        expect(options.redirect).toBe('error');
        if (target.pathname==='/v1/oauth2/token') {
            expect(options.headers.Authorization).toBe('Basic '+btoa('demo:example'));
            return {ok:true,json:()=>({access_token:'temporary'})};
        }
        expect(options.method).toBe('GET');
        expect(options.headers.Authorization).toBe('Bearer temporary');
        expect(target.pathname).toMatch(/^\/v1\/billing\/plans\/P-(MONTH|YEAR)$/);
        return {ok:true, json:()=>url.endsWith('P-MONTH')?monthly:annual};
    });
    expect(await verifyCatalog({...test,PAYPAL_SANDBOX_CLIENT_ID:'demo',PAYPAL_SANDBOX_SECRET:'example',
        PAYPAL_SANDBOX_PLAN_MONTHLY:monthly.id,PAYPAL_SANDBOX_PLAN_ANNUAL:annual.id},request)).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
});

it('distingue acceso, renovación pausada, cobro en revisión y cancelación confirmada',()=>{
    expect(planBadge('pro','ACTIVE')).toBe('ACTIVO');
    expect(planBadge('trial')).toBe('PRUEBA');
    expect(planBadge('cancelled','SUSPENDED')).toBe('EN PAUSA');
    expect(planBadge('cancelled','CANCELLED')).toBe('CANCELADO');
    expect(planBadge('cancelled','PAYMENT_FAILED')).toBe('REVISAR');
    expect(planBadge('free','EXPIRED')).toBe('VENCIDO');
    expect(planBadge('free')).toBe('SIN PRO');
});
