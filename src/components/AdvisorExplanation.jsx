import { useState } from 'react';
import { localAdvice } from '../utils/advisor';
import { explainAnalysis } from '../lib/gemini';

const detail = 'text-xs leading-relaxed text-slate-600 dark:text-slate-300';

export default function Explain({ kind, data, premium }) {
    const [answer, setAnswer] = useState(null);
    const [loading, setLoading] = useState(false);
    const source = JSON.stringify([premium, data]);
    const result = answer?.source === source ? answer : null;
    const explain = async () => {
        setLoading(true);
        try {
            if (premium) {
                const value = await explainAnalysis(kind, data);
                setAnswer({source, value, model:true});
            } else {
                setAnswer({source, value:localAdvice(kind, data)});
            }
        } catch {
            setAnswer({source, value:localAdvice(kind, data), fallback:true});
        } finally { setLoading(false); }
    };
    return <div className="space-y-2">
        {!result && <button onClick={explain} disabled={loading} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-60">
            <span aria-hidden="true" className="material-symbols-rounded">auto_awesome</span>
            {loading ? 'Analizando…' : kind === 'debt' ? 'Plan para saldar deudas' : kind === 'purchase' ? 'Explicar con IA' : 'Analizar mis gastos'}
        </button>}
        {!result && <p className={detail}>{premium ? 'Gemini recibirá solo porcentajes o comparaciones, sin nombres, notas ni importes.' : 'Este análisis se realiza en tu dispositivo.'}</p>}
        <div aria-live="polite">
            {result && <div className="space-y-2 rounded-2xl bg-emerald-50 p-4 text-sm leading-relaxed text-emerald-950">
                <h3 className="font-bold">{result.model ? 'Explicación de Gemini' : 'Análisis local'}</h3>
                {result.fallback && <p>La explicación de IA no está disponible. Usamos el cálculo de tu dispositivo.</p>}
                <p>{result.value.resumen}</p>
                <ul className="list-disc space-y-1 pl-4">{result.value.tips.map((tip, index) => <li key={index}>{tip}</li>)}</ul>
                {result.fallback && <button className="min-h-10 font-semibold underline" disabled={loading} onClick={explain}>{loading?'Reintentando…':'Reintentar con IA'}</button>}
            </div>}
        </div>
    </div>;
}
