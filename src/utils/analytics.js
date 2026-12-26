import { dueOn, shiftMonth } from '../../functions/calendar.js';
import { projectPostedTransactions } from './accounting.js';
import { getTransactionAmountMinor } from './transactionTotals.js';

const shift=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
export function analyticsRange(today,weekly) {
    const startMonth=today.slice(0,7);
    const prev=shiftMonth(startMonth,-1);
    const weekStart=shift(today,-((new Date(today+'T12:00:00Z').getUTCDay()+6)%7));
    return weekly ? {start:weekStart,end:today,previousStart:shift(weekStart,-7),previousEnd:shift(today,-7)}
        : {start:startMonth+'-01',end:today,previousStart:prev+'-01',previousEnd:dueOn(prev,Number(today.slice(-2)))};
}
export function analysePeriod(transactions,currency,range) {
    const posted=projectPostedTransactions(transactions,currency);
    const current=posted.filter(t=>t.date>=range.start&&t.date<=range.end);
    const previous=posted.filter(t=>t.date>=range.previousStart&&t.date<=range.previousEnd);
    function change(type) {
        const sum=rows=>rows.filter(r=>r.type===type).reduce((total,row)=>total+getTransactionAmountMinor(row),0);
        const before=sum(previous),now=sum(current);
        if (before<=0) return 'Sin base comparable';
        const delta=Math.round((now-before)*1000/before)/10;
        return (delta>0?'+':'')+delta+' % vs. periodo anterior';
    }
    const points=[];
    let balance=0;
    for(let date=range.start;date<=range.end;date=shift(date,1)) {
        for (const tx of current.filter(t=>t.date===date)) balance+=(tx.type==='income'?1:-1)*getTransactionAmountMinor(tx);
        points.push(balance);
    }
    const min=Math.min(0,...points),max=Math.max(0,...points);
    const line=[0,...points].map((n,i)=>[i*200/points.length,37-34*(n-min)/(max-min||1)].join(',')).join(' ');
    return {current,incomeChange:change('income'),expenseChange:change('expense'),line};
}
