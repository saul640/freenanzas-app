import {expect,it} from 'vitest';
import {analysePeriod,analyticsRange} from './analytics';
it('separa la semana local, cruces de año y el mes corto anterior',()=>{
    expect(analyticsRange('2027-01-01',true)).toEqual({start:'2026-12-28',end:'2027-01-01',previousStart:'2026-12-21',previousEnd:'2026-12-25'});
    expect(analyticsRange('2024-03-31',false).previousEnd).toBe('2024-02-29');
    expect(analyticsRange('2026-03-31',false).previousEnd).toBe('2026-02-28');
});
it('calcula la variación y excluye las compras de otra moneda, los abonos y las fechas futuras',()=>{
    const row={type:'expense',amount:100,currency:'DOP'};
    const txs=[{...row,date:'2026-01-03'},{...row,date:'2026-02-03',amount:75},{...row,date:'2026-02-04',currency:'USD'},
        {...row,date:'2026-02-04',paymentSourceType:'credit_card'},{...row,date:'2026-02-28'}];
    const a=analysePeriod(txs,'DOP',analyticsRange('2026-02-11',false));
    expect(a.current).toHaveLength(1);
    expect(a.expenseChange).toContain('-25 %');
    expect(a.incomeChange).toMatch(/Sin base/);
    expect(analysePeriod(txs,'DOP',analyticsRange('2026-02-11',true)).current).toHaveLength(0);
});
