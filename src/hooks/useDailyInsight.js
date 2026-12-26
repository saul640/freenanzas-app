import { useEffect, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { generateDailyInsight } from '../lib/gemini';
import { dayKey } from '../../functions/calendar';

// React can remount a view, or receive another profile snapshot while the
// response is in flight. Share that request only within this owner and date.
const pending = new Map();
function dailyRequest(uid, date, premium, history) {
    const key = JSON.stringify([uid, date, Boolean(premium)]);
    if (!pending.has(key)) {
        const job = generateDailyInsight(history, premium).finally(() => pending.delete(key));
        pending.set(key, job);
    }
    return pending.get(key);
}

export function useDailyInsight(userData, currentUser, premium) {
    const [today, setToday] = useState(() => dayKey());
    const [local, setLocal] = useState(null);
    const uid = currentUser?.uid;
    const daily = userData?.dailyInsight;
    const stored = daily?.lastUpdated === today && daily?.currentText;
    const recent = (local?.uid === uid && local?.day === today) ? local.text : null;
    useEffect(() => {
        const timer = setInterval(() => setToday(dayKey()), 60000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => {
        if (!uid || !userData || stored || recent) return;
        let active = true;
        const history = Array.isArray(daily?.history)
            ? daily.history.filter(text => typeof text === 'string').slice(-30).map(text => text.slice(0,500)) : [];
        dailyRequest(uid, today, premium, history).then(text => {
            if (!active || dayKey() !== today) return;
            setLocal({uid, day:today, text});
            // The local result stays usable while offline or if the write fails.
            void updateDoc(doc(db, 'users', uid), {
                dailyInsight:{lastUpdated:today, currentText:text, history:[...history,text].slice(-30)},
            }).catch(() => {});
        }).catch(() => {
            if (active) setLocal({uid, day:today, text:'Revisa los compromisos de esta semana antes de planificar otros gastos.'});
        });
        return () => { active = false; };
    }, [daily, premium, recent, stored, today, uid, userData]);
    const insight = stored || recent;
    return { insight, loading:Boolean(userData && uid && !insight) };
}
