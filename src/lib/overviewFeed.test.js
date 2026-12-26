import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { watchOverview } from './overviewFeed';
import { buildOverview } from '../../functions/ledgerOverview';

const mocks=vi.hoisted(()=>({watch:vi.fn(),prepare:vi.fn(),limit:vi.fn(),ledger:vi.fn()}));
vi.mock('../firebase',()=>({db:{},functions:{}}));
vi.mock('./ledgerFeed',()=>({watchLedger:mocks.ledger}));
vi.mock('firebase/functions',()=>({httpsCallable:()=>mocks.prepare}));
vi.mock('firebase/firestore',()=>({
    doc:(_, ...args)=>args.join('/'),collection:(_,name)=>name,
    onSnapshot:mocks.watch,query:(...parts)=>parts,where:(...args)=>args,orderBy:(...args)=>args,limitToLast:mocks.limit,
}));
const feeds=[];
beforeEach(()=>{
    vi.useFakeTimers();
    vi.resetAllMocks();
    mocks.watch.mockImplementation((path,options,send,fail)=>{
        const stop=vi.fn();
        feeds.push({path,options,send,fail,stop});
        return stop;
    });
});
afterEach(()=>{feeds.length=0;vi.useRealTimers();});
const row = {type:'expense',amountMinor:1221,currency:'DOP'};
const snapshot=(value,fromCache=false)=>({metadata:{fromCache},data:()=>value});
const records = {docs:['a','b'].map(id=>({id,data:()=>row})),metadata:{fromCache:false}};

it('usa la vista del titular y los últimos cinco registros sin solicitar el libro completo',()=>{
    const next=vi.fn();
    const off=watchOverview('demo',next);
    expect(mocks.limit).toHaveBeenCalledWith(5);
    expect(feeds[0].path[1]).toEqual(['userId','==','demo']);
    expect(feeds[1].path).toBe('users/demo/ledgerViews/current');
    feeds[1].send(snapshot(buildOverview([row,row]),true));
    expect(next).not.toHaveBeenCalled();
    feeds[0].send(records);
    expect(next.mock.lastCall[0]).toMatchObject({count:2,meta:{fromCache:true},rows:[{id:'b'},{id:'a'}]});
    feeds[1].send(snapshot(buildOverview([row,row])));
    expect(next.mock.lastCall[0].meta.fromCache).toBe(false);
    vi.advanceTimersByTime(16000);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
    off();
    feeds[0].send(records);
    expect(next).toHaveBeenCalledTimes(2);
    expect(feeds.every(f=>f.stop.mock.calls.length===1)).toBe(true);
});

it('une solicitudes concurrentes por titular y deja de escuchar al cerrar la sesión',async()=>{
    const next=vi.fn();
    const a=watchOverview('a',next), b=watchOverview('a',next), other=watchOverview('b',next);
    mocks.prepare.mockResolvedValue({data:{version:1}});
    for(const feed of [feeds[1],feeds[3],feeds[5]])feed.send(snapshot(undefined));
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.prepare).toHaveBeenCalledTimes(2);
    a(); b(); other();
    await vi.advanceTimersByTimeAsync(15000);
    expect(mocks.ledger).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
});

it('si falla el cálculo usa el historial, conserva el estado sin conexión y evita un cero falso',async()=>{
    const next=vi.fn(),fail=vi.fn(),stop=vi.fn();
    mocks.ledger.mockReturnValue(stop);
    mocks.prepare.mockRejectedValue(new Error('sin conexión'));
    const off=watchOverview('demo',next,fail);
    feeds[1].send(snapshot(undefined));
    await vi.advanceTimersByTimeAsync(1);
    const receive=mocks.ledger.mock.lastCall[1];
    receive({rows:[],meta:{fromCache:true}});
    expect(next).not.toHaveBeenCalled();
    receive({rows:[row],meta:{fromCache:true}});
    receive({rows:[row],meta:{fromCache:false,hasPendingWrites:true}});
    expect(fail).toHaveBeenCalledTimes(3);
    expect(next).not.toHaveBeenCalled();
    receive({rows:[row],meta:{fromCache:false}});
    expect(next.mock.lastCall[0]).toMatchObject({count:1,compatibility:true});
    off();
    receive({rows:[],meta:{fromCache:false}});
    expect(next).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
});

it('activa la ruta de recuperación si la vista desaparece después de inicializarse',async()=>{
    const off=watchOverview('demo',vi.fn());
    feeds[0].send(records);
    feeds[1].send(snapshot(buildOverview([row])));
    feeds[1].send(snapshot(null,true));
    await vi.advanceTimersByTimeAsync(12001);
    expect(mocks.ledger).toHaveBeenCalledOnce();
    expect(mocks.prepare).not.toHaveBeenCalled();
    off();
});

it('un error de la consulta reciente o una vista demasiado grande activan solo un respaldo',()=>{
    for (const problem of ['recent','large']) {
        feeds.length=0;
        const next=vi.fn();
        const off=watchOverview('demo',next);
        if (problem==='recent') feeds[0].fail();
        else feeds[1].send(snapshot({version:-1}));
        feeds[1].fail();
        feeds[0].send(records);
        expect(next).not.toHaveBeenCalled();
        off();
    }
    expect(mocks.ledger).toHaveBeenCalledTimes(2);
});
