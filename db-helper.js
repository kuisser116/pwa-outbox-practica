'use strict';

const DB_NAME = 'pwa-outbox-db';
const DB_VERSION = 1;
const STORE_NAME = 'transacciones_pendientes';
let dbPromise = null;

// Crea los índices de la tienda principal.
function crearIndices(store) {
  store.createIndex('por_fecha', 'fechaCreacion', { unique: false });
  store.createIndex('por_estado', 'estado', { unique: false });
}

// Define el esquema. Solo corre dentro de onupgradeneeded.
function crearEsquema(db) {
  if (!db.objectStoreNames.contains(STORE_NAME)) {
    const store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
    crearIndices(store);
  }
  if (!db.objectStoreNames.contains('catalogo')) {
    db.createObjectStore('catalogo', { keyPath: 'sku' });
  }
}

// Abre la base y guarda la conexión en dbPromise.
function abrirDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(function (resolve, reject) {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = function (e) { crearEsquema(e.target.result); };
    req.onsuccess = function (e) {
      const db = e.target.result;
      db.onversionchange = function () { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = function (e) { dbPromise = null; reject(e.target.error || new Error('No se pudo abrir IndexedDB')); };
    req.onblocked = function () { reject(new Error('Base bloqueada por otra pestaña')); };
  });
  return dbPromise;
}

// Abre una transacción de solo lectura sobre la tienda principal.
function abrirLectura(db) {
  return db.transaction([STORE_NAME], 'readonly').objectStore(STORE_NAME);
}

// Guarda un registro nuevo y resuelve cuando la escritura se confirma.
function guardarRegistro(datos) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const req = tx.objectStore(STORE_NAME).add(datos);
      let id;
      req.onsuccess = function (e) { id = e.target.result; };
      tx.oncomplete = function () { resolve(id); };
      tx.onerror = function (e) { reject(e.target.error || new Error('Fallo al guardar')); };
      tx.onabort = function (e) { reject(e.target.error || new Error('Transacción abortada')); };
    });
  });
}

// Devuelve todos los registros.
function obtenerTodosLosRegistros() {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      const req = abrirLectura(db).getAll();
      req.onsuccess = function (e) { resolve(e.target.result || []); };
      req.onerror = function (e) { reject(e.target.error || new Error('Fallo al leer')); };
    });
  });
}

// Cambia el estado de un registro.
function actualizarEstadoRegistro(id, nuevoEstado) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = function (e) {
        const r = e.target.result;
        if (!r) { reject(new Error('No existe el registro ' + id)); return; }
        r.estado = nuevoEstado;
        r.fechaSincronizacion = Date.now();
        store.put(r);
      };
      req.onerror = function (e) { reject(e.target.error || new Error('Fallo al leer')); };
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function (e) { reject(e.target.error || new Error('Fallo al actualizar')); };
    });
  });
}

// Suma un intento fallido a un registro.
function incrementarIntentos(id) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = function (e) {
        const r = e.target.result;
        if (!r) { reject(new Error('No existe el registro ' + id)); return; }
        r.intentos = (r.intentos || 0) + 1;
        r.ultimoIntento = Date.now();
        store.put(r);
      };
      req.onerror = function (e) { reject(e.target.error || new Error('Fallo al leer')); };
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function (e) { reject(e.target.error || new Error('Fallo al sumar intentos')); };
    });
  });
}

// Borra un registro por id.
function eliminarRegistro(id) {
  return abrirDB().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function (e) { reject(e.target.error || new Error('Fallo al eliminar')); };
    });
  });
}
