import app from './firebaseCore';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, persistentSingleTabManager } from 'firebase/firestore';

export { auth, functions, appCheck } from './firebaseCore';
export default app;
export let db;
if (app) {
    try {
        db = initializeFirestore(app, {
            localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
        });
    } catch {
        db = initializeFirestore(app, {
            localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({ forceOwnership: true }) })
        });
    }
}
