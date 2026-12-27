import { describe, it, expect } from 'vitest';
import { cardCommitments, occurrences } from '../../functions/calendar.js';
import { getRecurringBudgetOverview } from './monthlyBudget.js';

const asOf = '2026-12-27';
const card = { id:'synthetic-card', name:'Tarjeta de prueba', balanceDOP:500, balanceUSD:100,
    minPaymentDOP:0, minPaymentUSD:15, paymentDueDay:14, statementDueDate:'2027-01-14' };
const prior = {id:'legacy', cardId:card.id, name:'Tarjeta legado', type:'credit_card', active:true,
    amount:500, frequency:'monthly', startDate:'2026-08-14'};
const reminder = (month,currency='DOP',overrides={},recurring=[prior]) => cardCommitments(recurring,[{...card,...overrides}],month,currency,asOf);

describe('Mínimo y ciclo bancario',()=>{
  it('respeta cero explícito sin convertir saldo positivo ni registro antiguo en vencido',()=>{
    expect(reminder('2026-12')).toEqual([]);
    expect(reminder('2027-01')).toEqual([]);
    expect(reminder('2026-12','DOP',{statementDueDate:null})).toEqual([]);
  });
  it('no presenta un mínimo ausente como deuda y conserva mínimo legado explícito',()=>{
    expect(reminder('2026-12','DOP',{statementDueDate:null,minPaymentDOP:undefined})).toEqual([]);
    expect(reminder('2026-12','DOP',{statementDueDate:null,minPaymentDOP:undefined,minPayment:12})).toHaveLength(1);
    expect(reminder('2026-12','DOP',{statementDueDate:null,minPaymentDOP:0,minPayment:12})).toEqual([]);
  });
  it('separa monedas y atribuye el mínimo positivo solo a su fecha de estado de cuenta',()=>{
    expect(reminder('2026-12','USD')).toEqual([]);
    const rows=reminder('2027-01','USD');
    expect(occurrences(rows[0],'2027-01')).toMatchObject([{date:'2027-01-14',amount:15,pendingAmount:15,paid:false}]);
    expect(reminder('2027-02','USD')).toEqual([]);
  });
  it('mantiene pagos parciales en el ciclo correspondiente sin duplicar tarjetas',()=>{
    const original=[prior,{...prior,id:'duplicado'}];
    const snapshot=structuredClone(original);
    const rows=reminder('2027-01','DOP',{minPaymentDOP:100,paymentsDOP:{'2027-01':2500}},original);
    expect(rows).toHaveLength(1);
    expect(occurrences(rows[0],'2027-01')).toMatchObject([{amount:100,paidAmount:25,pendingAmount:75}]);
    expect(original).toEqual(snapshot);
  });
  it('conserva compromisos normales y totales de presupuesto, sin tocar saldo ni pagos',()=>{
    const rent={id:'alquiler',name:'Alquiler',active:true,amount:200,startDate:'2026-12-25'};
    const cards=[card]; const recurring=[rent,prior]; const original=structuredClone({cards,recurring});
    const rows=cardCommitments(recurring,cards,'2026-12','DOP',asOf);
    expect(getRecurringBudgetOverview(rows,'2026-12')).toMatchObject({totalCommitted:200,totalPaid:0,totalPending:200});
    expect({cards,recurring}).toEqual(original);
  });
  it('no repite el mínimo de una tarjeta sin fecha completa en otros meses',()=>{
    expect(reminder('2026-12','DOP',{statementDueDate:null,minPaymentDOP:10})).toHaveLength(1);
    expect(reminder('2027-01','DOP',{statementDueDate:null,minPaymentDOP:10})).toEqual([]);
  });
});
