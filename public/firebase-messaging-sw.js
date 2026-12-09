/* Firebase's compat SDK keeps this service worker independent of the Vite bundle. */
importScripts('https://www.gstatic.com/firebasejs/12.10.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.10.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyALNBeq71tyLK-8rVit7Jpf3s-ntXdYnZ0',
  authDomain: 'sidequester-e6740.firebaseapp.com',
  projectId: 'sidequester-e6740',
  messagingSenderId: '343191921633',
  appId: '1:343191921633:web:671b69c31d485686e1e8a0',
});
firebase.messaging();
