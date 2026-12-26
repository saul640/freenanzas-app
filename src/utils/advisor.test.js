import { describe, it, expect } from 'vitest';
import { forecastSpending, budgetAlert } from './spendingForecast';
import { advisorMetrics, debtComparison, localAdvice, parseAdvice, purchaseScenario } from './advisor';
import { debtRows } from './planning';

const row = (date, amountMinor, changes={}) => ({
    date, amountMinor, type:'expense', currency:'DOP', category:'Comida', ...changes,
});
const month = (key, amount) => [row(key+'-01',700),row(key+'-04',1200),row(key+'-19',amount)];
const today='2026-01-10';

describe('Proyecciones verificables', () => {
    it('usa la mediana pendiente de meses previos y descarta un pico aislado', () => {
        const rows = [...month('2025-10',3000),...month('2025-11',4000),...month('2025-12',200000),
            row(today,2500),row(today,999,{currency:'USD'}),row(today,800,{status:'pendiente'}),
            row(today,6500,{category:'Ahorro e Inversión'}),row(today,18000,{type:'income'}),row('2026-01-12',6000)];
        const forecast=forecastSpending(rows,{today,limit:60});
        expect(forecast).toMatchObject({spent:2500,projected:6500,historyCount:3,income:18000,savings:6500,
            budget:6000,remaining:3500,remainingDaily:159,method:'history',alert:'forecast'});
        expect(budgetAlert(forecast)).toContain('DOP 5.00');
        expect(forecastSpending(rows,{today,currency:'USD'})).toMatchObject({spent:999,projected:null,method:'insufficient'});
    });
    it('con dos meses válidos promedia sus colas, ignora historia lejana y muestras escasas', () => {
        const result=forecastSpending([...month('2025-09',60000),...month('2025-12',2500),
            ...month('2025-10',3500),row('2025-11-18',75000),row(today,1000)],{today});
        expect(result).toMatchObject({method:'history',projected:4000,historyCount:2});
    });
    it('excluye capital, pagos de tarjeta, transferencias y contabiliza la reversión una sola vez', () => {
        const tx = {schemaVersion:2, operationType:'expense', status:'reversed', moneyScale:3};
        const rows=[row(today,6800,{paymentSourceType:'loan',principalMinor:6700,interestMinor:100}),
            row(today,9000,{paymentSourceType:'credit_card'}),row(today,4600,{type:'transfer'}),
            row(today,'17000',tx),row(today,'17000',{...tx,status:'settled',operationType:'reversal',
                accountingEffect:{incomeMinor:'0',expenseMinor:'-17000'}})];
        expect(forecastSpending(rows,{today}).spent).toBe(100);
        expect(()=>forecastSpending([row(today,'17001',tx)],{today})).toThrow(/centavo/);
    });
    it('espera tres días distintos y una semana para calcular el ritmo y respeta febrero bisiesto', () => {
        const rows = ['01','02','03'].map(d=>row('2024-02-'+d,1000));
        expect(forecastSpending(rows,{today:'2024-02-06'}).projected).toBeNull();
        expect(forecastSpending(rows.slice(0,2),{today:'2024-02-10'}).projected).toBeNull();
        expect(forecastSpending(rows,{today:'2024-02-10'})).toMatchObject({method:'pace',projected:8700});
        expect(forecastSpending(rows,{today:'2024-02-29'})).toMatchObject({method:'close',projected:3000,days:29});
    });
    it.each([[0, null], [8900,null],[9000,'near'],[10000,'reached'],[10001,'over']])('aviso para %i centavos', (value,alert) => {
        const result=forecastSpending([row(today,value)],{today,limit:100});
        expect(result.alert).toBe(alert);
        expect(Boolean(budgetAlert(result))).toBe(Boolean(alert));
    });
    it('las proporciones omiten nombres, importes, comercios y categorías particulares', () => {
        const report=forecastSpending([row(today,41543,{category:'Privado',merchant:'Tienda secreta'}),row(today,100000,{type:'income'})],{today});
        expect(JSON.stringify(advisorMetrics('spending',report))).not.toMatch(/Privado|Tienda|41543|100000/);
        expect(advisorMetrics('spending',report).consumoSobreIngresoPct).toBe(42);
        expect(localAdvice('spending',report).resumen).toContain('Privado');
    });
    it('descarta respuestas de IA con importes, HTML o esquemas inválidos', () => {
        const valid={resumen:'Revisa tu presupuesto.',tips:['Confirma los pagos.']};
        expect(parseAdvice('```json\n'+JSON.stringify({...valid, dineroExtra:300})+'\n```')).toEqual(valid);
        for(const contenido of [[1],['Recibirás $500.'],['<b>Pago</b>'],[],['https://example.com']]) {
            expect(()=>parseAdvice(JSON.stringify({...valid,tips:contenido}))).toThrow();
        }
    });
});

describe('Simulación de deuda', () => {
    it('separa las tasas de ambas monedas y distingue una tasa explícita de cero', () => {
        const card={id:'c',interestRate:25,balanceDOP:1000,balanceUSD:60,minPaymentUSD:30};
        const simulate=card=>debtComparison(debtRows([card],[],'USD','2026-01'),0,'avalanche');
        expect(simulate(card).error).toMatch(/tasa/);
        expect(simulate({...card,interestRateUSD:0})).toMatchObject({months:2,interest:0});
        expect(simulate({...card,interestRateUSD:12}).interest).toBe(92);
    });
    it('calcula la diferencia con y sin abono, con interés sobre el saldo de cada mes', () => {
        const debts=[{id:'x',name:'Deuda privada',balance:10000,payment:5100,rate:12}];
        const plan=debtComparison(debts,5000,'avalanche');
        expect(plan).toMatchObject({months:1,interest:100,baselineMonths:2,baselineInterest:150,interestDifference:50,monthsDifference:1});
        expect(debts[0].balance).toBe(10000);
        expect(JSON.stringify(advisorMetrics('debt',{avalanche:plan,snowball:plan}))).not.toContain('privada');
        expect(debtComparison([{...debts[0],rate:null}],5000,'avalanche')).not.toHaveProperty('interestDifference');
    });
});

describe('Comparación local antes de comprar', () => {
    const plan={custom:true,free:11000,due:2500,reserve:1000,past:[{value:-1000},{value:300}],notices:[]};
    const report={currency:'USD',remaining:20000};
    it('descuenta una vez los egresos vencidos y respeta los dos límites por separado', () => {
        const result = purchaseScenario(plan,report,10001);
        expect(result).toMatchObject({state:'excede',currency:'USD',cashAfter:-1,budgetAfter:9999,overdue:1000});
        expect(advisorMetrics('purchase',{...result,name:'Compra privada'})).toEqual({
            tema:'posible compra', margenEstimado:'excede', limiteDefinido:true, superaLimite:false,
            superaEfectivo:true, vencimientosPorRevisar:true,
        });
        expect(purchaseScenario(plan,{...report,remaining:2000},2001)).toMatchObject({state:'excede',cashAfter:7999,budgetAfter:-1});
    });
    it('señala límites ausentes o agotados y datos incompletos', () => {
        expect(purchaseScenario({...plan,past:[]},report,8000).state).toBe('dentro');
        expect(purchaseScenario(plan,report,10000).state).toBe('revisar');
        expect(purchaseScenario(plan,{...report,remaining:null},500).state).toBe('revisar');
        expect(purchaseScenario({...plan,custom:false},report,500).state).toBe('revisar');
        expect(purchaseScenario({...plan,notices:['Revisión']},report,500).state).toBe('revisar');
    });
    it('rechaza importes inválidos y desbordamiento de enteros', () => {
        for (const value of [-1,0,0.1,NaN,Infinity]) expect(()=>purchaseScenario(plan,report,value)).toThrow();
        expect(()=>purchaseScenario({...plan,free:-Number.MAX_SAFE_INTEGER},report,1)).toThrow();
    });
});
