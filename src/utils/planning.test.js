import { describe,it,expect } from 'vitest';
import { cashMovement, closeMonth, payoff, planForCurrency, reviewMonth } from './planning';
const today='2026-01-01';
const row=(type,amount,currency='DOP',data={})=>({type,amount,currency,date:today,...data});
const income=amount=>row('income',amount);
const expense=(amount,data)=>row('expense',amount,'DOP',data);
const card={id:'c1',balanceDOP:300,balanceUSD:50,interestRate:0,fechaLimitePago:15,minPaymentDOP:100,minPaymentUSD:25};
const bill={id:'rent',amount:20,active:true,frequency:'weekly',startDate:'2026-01-02'};
describe('Plan por moneda',()=>{
  it('separa DOP y USD con centavos en el cierre de fecha económica',()=>{
    const tx=[income(1000),row('income',100,'USD'),expense(200),row('expense',25,'USD')];
    expect(closeMonth(tx,'2026-01','DOP').availableMinor).toBe('80000');
    expect(closeMonth(tx,'2026-01','USD').availableMinor).toBe('7500');
    expect(closeMonth([expense(125.75,{monthKey:'2026-02',timestamp:new Date(2026,1,1)})],'2026-01','DOP').availableMinor).toBe('-12575');
  });
  it('una compra consume, un pago usa efectivo y el capital no se suma como interés',()=>{
    const tx=[income(1000),expense(300,{tarjetaCreditoId:'c1'}),expense(300,{paymentSourceType:'credit_card'}),
        expense(100,{paymentSourceType:'loan',principalMinor:9500,interestMinor:500}),expense(40,{status:'pendiente'})];
    const p=planForCurrency({transactions:tx,today});
    expect(p.cash).toBe(60000);
    expect(p.close.spendingExpenseMinor).toBe('30500');
    expect(cashMovement(expense(200,{paymentSourceType:'credit_card',status:'voided'}))).toBe(0);
  });
  it('maneja las dos partidas de una reversión y transferencias sin alterar el efectivo',()=>{
    const tx={schemaVersion:2,operationType:'reversal',currency:'DOP',amountMinor:'10000',moneyScale:2,status:'settled',
      balanceEffects:[{kind:'account',deltaMinor:'10000'}],accountingEffect:{incomeMinor:'0',expenseMinor:'-10000'}};
    expect(cashMovement(tx)).toBe(10000);
    expect(cashMovement({...tx,operationType:'transfer',balanceEffects:[...tx.balanceEffects,{kind:'account',deltaMinor:'-10000'}]})).toBe(0);
  });
  it('proyecta vencimientos reales y cuenta una sola vez la deuda de tarjeta',()=>{
    const p=planForCurrency({transactions:[income(1000)],cards:[card],today,
      recurring:[bill,{...bill,type:'credit_card',cardId:'c1'}],settings:{reserve:5000,assets:30000}});
    expect(p.due).toBe(20000);
    expect(p.free).toBe(75000);
    expect(p.worth).toBe(100000);
    expect(p.forecast[2].balance).toBe(39000);
    expect(p.upcoming.filter(e=>e.title===card.name && e.id.startsWith('c-'))).toHaveLength(3);
  });
  it('conserva el efectivo confirmado al editar metas y evita replicar abonos pasados',()=>{
    const p=planForCurrency({transactions:[income(1000),expense(125.75)],today,
      cards:[{...card,paymentsDOP:{'2026-01':10000}}],
      settings:{cash:20000,baseline:100000,incomeDay:31,income:10000}});
    expect(p.free).toBe(7425);
    expect(p.forecast.map(f=>f.balance)).toEqual([17425,17425,17425]);
  });
  it('separa atrasos, limita la última cuota y advierte sobre saldos negativos',()=>{
    const p=planForCurrency({today:'2026-01-20',recurring:[bill],loans:[{balancePendiente:300,cuotaMensual:1000,diaDePago:25,tasaInteres:0}]});
    expect(p.past).toHaveLength(3);
    expect(p.upcoming.filter(x=>x.value===-30000)).toHaveLength(1);
    expect(p.notices[0]).toMatch(/negativo/);
  });
  it('usa presupuesto fijo, respeta extra cero y detecta deuda sin amortización',()=>{
    const debts=[{balance:10000,payment:5000,rate:0},{balance:50000,payment:10000,rate:0}];
    expect(payoff(debts,0,'snowball')).toMatchObject({months:4,interest:0,budget:15000});
    expect(payoff(debts,15000,'avalanche').months).toBe(2);
    expect(payoff([{balance:10000,payment:0,rate:12}],0,'avalanche').error).toBeTruthy();
    expect(payoff([{balance:10000,payment:100,rate:12}],0,'avalanche').error).toMatch(/50 años/);
    expect(payoff([{balance:10000,payment:10100,rate:12}],0,'avalanche')).toMatchObject({months:1,interest:100});
  });
});

it('compara por cuenta sin sumar dos veces el pago ni modificar el histórico',()=>{
    const tx=[expense(800.25,{tarjetaCreditoId:card.id}),expense(800.25,{paymentSourceType:'credit_card',cardId:card.id}),
      row('expense',90,'USD'),expense(10,{currency:null,id:'sin-moneda'}),expense(10,{date:null,id:'sin-fecha'})];
    const original=structuredClone(tx);
    const check=reviewMonth(tx,'2026-01','DOP',[],[card]);
    expect(check.groups).toHaveLength(1);
    expect(check.groups[0]).toMatchObject({count:2,adjustments:1,previous:-160050n,posted:-80025n,difference:80025n});
    expect(check.issues).toHaveLength(2);
    expect(tx).toEqual(original);
});

 it('no retrotrae una cuota bancaria fechada al mes anterior ni modifica efectivo',()=>{
  const p=planForCurrency({cards:[{...card,minPaymentDOP:0,minPaymentUSD:15,statementDueDate:'2026-02-14'}],currency:'USD',today:'2026-01-27'});
  expect(p.past).toEqual([]);
  expect(p.upcoming[0]).toMatchObject({date:'2026-02-14',value:-1500});
  expect(p.cash).toBe(0);
 });
