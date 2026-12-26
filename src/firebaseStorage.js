import { getStorage } from 'firebase/storage';
import app from './firebaseCore';

export const storage = app ? getStorage(app) : undefined;
