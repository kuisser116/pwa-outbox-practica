'use strict';

const ENDPOINT = 'https://jsonplaceholder.typicode.com/posts';
const TAG = 'sync-reportes';

/* ===== Utilidades pequeñas ===== */

// Atajo para buscar un elemento por id.
function $(id) { return document.getElementById(id); }

// Escapa caracteres peligrosos de HTML (evita XSS).
function escaparTexto(t) {
  return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

// Asegura dos dígitos (5 -> "05").
function dosDigitos(n) { return ('0' + n).slice(-2); }

// Convierte un timestamp a "dd/mm hh:mm".
function formatearHora(ts) {
  const d = new Date(ts);
  return dosDigitos(d.getDate()) + '/' + dosDigitos(d.getMonth() + 1) + ' ' +
    dosDigitos(d.getHours()) + ':' + dosDigitos(d.getMinutes());
}

/* ===== Estado de red ===== */

// Pinta el puntito de red (verde/rojo) con su mensaje.
function pintarEstadoRed(mensaje, enLinea) {
  const b = $('badge-red');
  if (!b) return;
  b.className = 'dot ' + (enLinea ? 'online' : 'offline');
  b.title = mensaje;
}

/* ===== Dibujar la tabla ===== */

// Devuelve el estado como texto seguro.
function estadoTexto(r) {
  return r.estado === 'sincronizado' ? 'sincronizado' : 'pendiente';
}

// Devuelve el botón de borrar solo si el registro ya se sincronizó.
function botonEliminar(r) {
  if (r.estado !== 'sincronizado') return '';
  return '<button class="btn-mini" data-eliminar="' + r.id + '">×</button>';
}

// Arma una fila (<tr>) de la tabla.
function fila(r) {
  return '<tr>' +
    '<td class="col-id">' + r.id + '</td>' +
    '<td>' + escaparTexto(r.titulo) + '</td>' +
    '<td class="col-estado"><span class="pastilla ' + estadoTexto(r) + '">' + r.estado + '</span></td>' +
    '<td class="col-hora">' + formatearHora(r.fechaCreacion) + '</td>' +
    '<td>' + botonEliminar(r) + '</td>' +
    '</tr>';
}

// Ordena los registros del más reciente al más viejo.
function ordenarPorFecha(registros) {
  return registros.sort(function (a, b) { return (b.fechaCreacion || 0) - (a.fechaCreacion || 0); });
}

// Cuenta cuántos siguen pendientes.
function contarPendientes(registros) {
  return registros.filter(function (r) { return r.estado === 'pendiente'; }).length;
}

// Pinta las filas dentro de la tabla (o el mensaje de vacío).
function pintarTabla(registros) {
  if (!registros.length) {
    $('lista-outbox').innerHTML = '<tr><td colspan="5" class="vacio">Sin registros todavía.</td></tr>';
    return;
  }
  $('lista-outbox').innerHTML = registros.map(fila).join('');
}

// Lee la base, pinta la tabla y el contador de pendientes.
function render() {
  return obtenerTodosLosRegistros().then(function (registros) {
    pintarTabla(ordenarPorFecha(registros));
    $('badge-pendientes').textContent = contarPendientes(registros);
    return registros;
  });
}

/* ===== Guardar registros ===== */

// Arma el objeto que se guarda en IndexedDB.
function armarRegistro(datos, estado) {
  return {
    titulo: datos.titulo,
    descripcion: datos.descripcion,
    estado: estado,
    fechaCreacion: Date.now(),
    intentos: 0
  };
}

// Guarda un registro con el estado indicado.
function guardar(datos, estado) {
  return guardarRegistro(armarRegistro(datos, estado));
}

/* ===== Enviar al servidor ===== */

// Hace el POST al endpoint.
function enviarAlServidor(datos) {
  return fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(datos)
  });
}

// Lanza error si el servidor respondió con un código de error.
function verificarRespuesta(respuesta) {
  if (!respuesta.ok) throw new Error('HTTP ' + respuesta.status);
  return respuesta;
}

// Guarda como pendiente y le pide al navegador que reintente.
function guardarPendiente(datos) {
  return guardar(datos, 'pendiente').then(function (id) {
    registrarSync();
    return id;
  });
}

// Intenta enviar; si hay red se sincroniza, si falla queda pendiente.
function procesar(datos) {
  return enviarAlServidor(datos)
    .then(verificarRespuesta)
    .then(function () { return guardar(datos, 'sincronizado'); })
    .catch(function () { return guardarPendiente(datos); })
    .then(render);
}

/* ===== Background Sync ===== */

// ¿El navegador soporta SW y SyncManager?
function hayServiceWorkerYSync() {
  return ('serviceWorker' in navigator) && ('SyncManager' in window);
}

// Pide registrar el tag de sincronización.
function pedirSyncAlNavegador() {
  return navigator.serviceWorker.ready.then(function (reg) {
    return reg.sync.register(TAG);
  });
}

// Registra el sync solo si el navegador lo soporta.
function registrarSync() {
  if (!hayServiceWorkerYSync()) return Promise.resolve(false);
  return pedirSyncAlNavegador().catch(function () { return false; });
}

/* ===== Sincronización manual (plan B) ===== */

// Filtra solo los pendientes.
function soloPendientes(registros) {
  return registros.filter(function (r) { return r.estado === 'pendiente'; });
}

// Envía un registro pendiente; si falla, suma un intento.
function enviarRegistroPendiente(r) {
  return fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: r.titulo, body: r.descripcion })
  })
    .then(verificarRespuesta)
    .then(function () { return actualizarEstadoRegistro(r.id, 'sincronizado'); })
    .catch(function () { return incrementarIntentos(r.id); });
}

// Envía todos los pendientes a la vez y repinta.
function sincronizar() {
  return obtenerTodosLosRegistros()
    .then(soloPendientes)
    .then(function (pendientes) {
      return Promise.all(pendientes.map(enviarRegistroPendiente));
    })
    .then(render);
}

/* ===== Purgar sincronizados ===== */

// Filtra solo los sincronizados.
function soloSincronizados(registros) {
  return registros.filter(function (r) { return r.estado === 'sincronizado'; });
}

// Saca la lista de ids de un arreglo de registros.
function idsDe(registros) {
  return registros.map(function (r) { return r.id; });
}

// Borra varios registros a la vez.
function borrarVarios(ids) {
  return Promise.all(ids.map(eliminarRegistro));
}

// Borra todos los ya sincronizados y repinta.
function purgar() {
  return obtenerTodosLosRegistros()
    .then(soloSincronizados)
    .then(idsDe)
    .then(borrarVarios)
    .then(render);
}

/* ===== Formulario ===== */

// Lee y limpia los campos del formulario.
function leerFormulario() {
  return {
    titulo: $('titulo').value.trim(),
    descripcion: $('descripcion').value.trim()
  };
}

// ¿Trae los dos campos obligatorios?
function datosCompletos(datos) {
  return datos.titulo && datos.descripcion;
}

// Vacía el formulario.
function limpiarFormulario() {
  $('form-incidencia').reset();
}

// Maneja el submit del formulario.
function alEnviar(e) {
  e.preventDefault();
  const datos = leerFormulario();
  if (!datosCompletos(datos)) { pintarEstadoRed('Faltan datos obligatorios', false); return; }
  const boton = $('btn-enviar');
  boton.disabled = true;
  procesar(datos)
    .then(function () { limpiarFormulario(); pintarEstadoRed('Reporte procesado', true); })
    .catch(function (err) { pintarEstadoRed('Error: ' + err.message, false); })
    .finally(function () { boton.disabled = false; });
}

/* ===== Manejo de eventos ===== */

// Botón "Sincronizar ahora".
function alSincronizar() {
  sincronizar().catch(function (e) { pintarEstadoRed(e.message, false); });
}

// Botón "Purgar sincronizados".
function alPurgar() {
  purgar().catch(function (e) { pintarEstadoRed(e.message, false); });
}

// Click en la "×" de una fila.
function alClicTabla(e) {
  const boton = e.target.closest('[data-eliminar]');
  if (!boton) return;
  const id = Number(boton.getAttribute('data-eliminar'));
  eliminarRegistro(id).then(render);
}

// Volvió la conexión.
function alVolverOnline() {
  pintarEstadoRed('En línea', true);
  if (!('SyncManager' in window)) sincronizar().catch(function () {});
}

// Se perdió la conexión.
function alPerderConexion() {
  pintarEstadoRed('Sin conexión', false);
}

// El Service Worker avisó que ya sincronizó: repintamos la tabla.
function alMensajeDelSW(e) {
  if (e.data && e.data.tipo === 'OUTBOX_SINCRONIZADO') render();
}

// Escucha los mensajes que manda el Service Worker.
function escucharMensajesDelSW() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', alMensajeDelSW);
}

/* ===== Arranque ===== */

// Registra el Service Worker.
function registrarServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(function () {});
}

// Abre la base de datos y dibuja la tabla.
function arrancarBaseDeDatos() {
  abrirDB().then(render).catch(function (e) { pintarEstadoRed('Error de base: ' + e.message, false); });
}

// Punto de entrada: conecta todo.
function iniciar() {
  pintarEstadoRed(navigator.onLine ? 'En línea' : 'Sin conexión', navigator.onLine);
  $('form-incidencia').addEventListener('submit', alEnviar);
  $('btn-sincronizar').addEventListener('click', alSincronizar);
  $('btn-purgar').addEventListener('click', alPurgar);
  $('lista-outbox').addEventListener('click', alClicTabla);
  window.addEventListener('online', alVolverOnline);
  window.addEventListener('offline', alPerderConexion);
  escucharMensajesDelSW();
  registrarServiceWorker();
  arrancarBaseDeDatos();
}

document.addEventListener('DOMContentLoaded', iniciar);
