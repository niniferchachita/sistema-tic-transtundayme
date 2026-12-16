// Service worker de Sistema TIC.
// Solo sirve para que el navegador permita instalar el programa como app.
// No guarda nada en caché: siempre carga la versión más nueva desde el servidor,
// así cada cambio que se publique aparece de inmediato en la app instalada.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* pasa directo a la red */ });
