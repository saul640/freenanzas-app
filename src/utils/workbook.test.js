import { it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { buildReport } from './exportExcel';
import { makeWorkbook } from './workbook';

it('conserva notas como texto y decimales exactos en el archivo Excel',()=>{
    const rows=[{id:'a',type:'expense',currency:'DOP',amountMinor:12345,note:'=1+2 <texto> & "hola"\n😀'},
        {id:'b',currency:'USD',amountMinor:'12345678901234567',schemaVersion:2,moneyScale:3,
            operationType:'income',status:'settled',note:'_x005F_ \u0007 +SUM(1,2)'}];
    const file=unzipSync(buildReport(rows));
    const first=strFromU8(file['xl/worksheets/sheet1.xml']);
    const detail=strFromU8(file['xl/worksheets/sheet2.xml']);
    expect(first).toContain('DOP -123.45');
    expect(first).toContain('USD 12,345,678,901,234.567');
    expect(detail).not.toMatch(/<f[ >]/);
    expect(detail).not.toContain('\u0007');
    expect(detail).toContain('=1+2 &lt;texto&gt; &amp; &quot;hola&quot;\n😀');
    expect(detail).toContain('_x005F_x005F_');
    expect(detail).toContain('12345678901234567');
    expect(detail).toContain('autoFilter ref="A1:K3"');
});
it('incluye todos los resultados aunque el listado en pantalla esté paginado',()=>{
    const data=Array.from({length:101},(_,i)=>({id:'registro-'+i,currency:'DOP',type:'income',amountMinor:i+1}));
    const file=unzipSync(buildReport(data));
    expect(strFromU8(file['xl/worksheets/sheet2.xml'])).toContain('registro-100');
    expect(strFromU8(file['xl/worksheets/sheet1.xml'])).toContain('DOP 51.51');
    expect(()=>makeWorkbook([{name:'x',widths:[4],rows:[['x'.repeat(32768)]]}])).toThrow(/demasiado largo/);
});
