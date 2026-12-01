'use strict';

importScripts('./db-helper.js');

const CACHE_STATIC_NAME = 'static-outbox-v3';
const ENDPOINT = 'https://jsonplaceholder.typicode.com/posts';
const STATIC_FILES = ['./', './index.html', './styles.css', './db-helper.js', './app.js', './manifest.json'];

/* ===== Instalación ===== */

// Abre la caché y guarda todos los archivos del App Shell.
function cachearAppShell() {
  return caches.open(CACHE_STATIC_NAME).then(function (cache) { return cache.addAll(STATIC_FILES); });
}

self.addEventListener('install', function (e) {
  e.waitUntil(cachearAppShell().then(function () { return self.skipWaiting(); }));
});

/* ===== Activación ===== */

// Borra una caché si no es la actual.
function borrarCacheVieja(nombre) {
  if (nombre === CACHE_STATIC_NAME) return Promise.resolve(false);
  return caches.delete(nombre);
}

// Borra todas las cachés de versiones viejas.
function limpiarCachesViejas() {
  return caches.keys().then(function (nombres) {
    return Promise.all(nombres.map(borrarCacheVieja));
  });
}

self.addEventListener('activate', function (e) {
  e.waitUntil(limpiarCachesViejas().then(function () { return self.clients.claim(); }));
});

/* ===== Caché de peticiones (Cache First) ===== */

// ¿Es una petición GET?
function esGet(peticion) { return peticion.method === 'GET'; }

// ¿La respuesta se puede guardar en caché?
function esCacheable(respuesta) {
  return respuesta && respuesta.status === 200 && respuesta.type === 'basic';
}

// Guarda una copia en caché y devuelve la respuesta original.
function guardarEnCache(peticion, respuesta) {
  const copia = respuesta.clone();
  caches.open(CACHE_STATIC_NAME).then(function (cache) { cache.put(peticion, copia); });
  return respuesta;
}

// Va a la red y guarda copia si es cacheable.
function irARedYGuardar(peticion) {
  return fetch(peticion).then(function (respuesta) {
    if (esCacheable(respuesta)) return guardarEnCache(peticion, respuesta);
    return respuesta;
  });
}

// Respuesta de respaldo cuando no hay red.
function respuestaSinConexion(peticion) {
  if (peticion.mode === 'navigate') return caches.match('./index.html');
  return new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

// Intenta caché primero, luego red; si falla, respaldo.
function responderPeticion(peticion) {
  return caches.match(peticion).then(function (enCache) {
    if (enCache) return enCache;
    return irARedYGuardar(peticion).catch(function () { return respuestaSinConexion(peticion); });
  });
}

self.addEventListener('fetch', function (e) {
  if (!esGet(e.request)) return;
  e.respondWith(responderPeticion(e.request));
});

/* ===== Sincronización ===== */

// Avisa a las pestañas abiertas que ya se sincronizó.
function avisarPantallas() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientes) {
    clientes.forEach(function (cliente) {
      cliente.postMessage({ tipo: 'OUTBOX_SINCRONIZADO', timestamp: Date.now() });
    });
    return clientes.length;
  });
}

// Filtra solo los pendientes.
function soloPendientes(registros) {
  return registros.filter(function (r) { return r.estado === 'pendiente'; });
}

// Envía un pendiente y lo marca como sincronizado.
function enviarPendiente(r) {
  return fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: r.titulo, body: r.descripcion })
  }).then(function (respuesta) {
    if (!respuesta.ok) throw new Error('HTTP ' + respuesta.status);
    return actualizarEstadoRegistro(r.id, 'sincronizado');
  });
}

// Envía todos los pendientes y avisa a las pantallas.
function sincronizar() {
  return obtenerTodosLosRegistros().then(function (registros) {
    const pendientes = soloPendientes(registros);
    if (!pendientes.length) return avisarPantallas();
    return Promise.all(pendientes.map(enviarPendiente)).then(avisarPantallas);
  });
}

// Evento 'sync': lo dispara el navegador cuando vuelve la red.
function alSincronizar(e) {
  if (e.tag !== 'sync-reportes') return;
  e.waitUntil(sincronizar().catch(function (err) { throw err; }));
}

self.addEventListener('sync', alSincronizar);

// Evento 'message': la página puede pedir un sync manual.
function alRecibirMensaje(e) {
  if (!e.data || e.data.tipo !== 'FORZAR_SYNC' || !e.waitUntil) return;
  e.waitUntil(sincronizar().catch(function () {}));
}

self.addEventListener('message', alRecibirMensaje);
