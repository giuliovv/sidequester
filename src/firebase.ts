import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

// Firebase web config is public. Authorization is enforced by Auth and Firestore rules.
const app = initializeApp({
  apiKey: 'AIzaSyALNBeq71tyLK-8rVit7Jpf3s-ntXdYnZ0',
  authDomain: 'sidequester-e6740.firebaseapp.com',
  projectId: 'sidequester-e6740',
  appId: '1:343191921633:web:671b69c31d485686e1e8a0',
});

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, 'europe-west1');
export const googleProvider = new GoogleAuthProvider();
