/* =========================================================
   CanchaYa · SPA sin dependencias
   ========================================================= */
(() => {
  'use strict';

  const API = (window.CANCHAYA_CONFIG && window.CANCHAYA_CONFIG.API_URL) || '';
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const view = $('#view');

  // ---------------- Estado ----------------
  const state = {
    token: localStorage.getItem('cy_token'),
    user: JSON.parse(localStorage.getItem('cy_user') || 'null'),
    fecha: hoyISO(),
    tipo: '',
    adminTab: 'ocupacion',
  };

  // ---------------- Utilidades ----------------
  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function hoyISO() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  function sumarDias(iso, n) {
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() + n);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fechaObj = (iso) => new Date(iso + 'T12:00:00');
  function fechaLarga(iso) {
    return fechaObj(iso).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  const rango = (h) => `${hh(h)} – ${hh(h + 1)}`;
  const dinero = (n) => Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });
  const iconoTipo = (t) => (t === 'basquetbol' ? '🏀' : '⚽');
  const nombreTipo = (t) => (t === 'basquetbol' ? 'Básquetbol' : 'Fútbol 7');
  const esStaff = () => state.user && ['admin', 'recepcionista'].includes(state.user.rol);
  const ESTADOS = { confirmada: 'Confirmada', cancelada: 'Cancelada', asistio: 'Asistió', no_asistio: 'No asistió' };

  function toast(msg, tipo = 'ok') {
    const t = document.createElement('div');
    t.className = `toast ${tipo === 'error' ? 'error' : ''}`;
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), 4200);
  }

  // ---------------- Cliente HTTP ----------------
  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      marcarInstancia(null);
      throw new Error('No se pudo conectar con el servidor');
    }
    marcarInstancia(res.headers.get('X-Instance-Id'));
    if (res.status === 401 && state.token && !path.startsWith('/api/auth/')) {
      cerrarSesion(false);
      toast('Tu sesión expiró, vuelve a iniciar sesión', 'error');
      location.hash = '#/login';
      throw new Error('Sesión expirada');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const det = data.detalles?.map((d) => d.mensaje).join(', ');
      const err = new Error(det ? `${data.error}: ${det}` : data.error || `Error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function marcarInstancia(id) {
    const el = $('#instance');
    if (id) {
      el.className = 'instance ok';
      $('#instance-text').textContent = `instancia ${id}${state.zona ? ' · ' + state.zona : ''}`;
    } else {
      el.className = 'instance down';
      $('#instance-text').textContent = 'sin conexión';
    }
  }

  // ---------------- Sesión ----------------
  function guardarSesion({ token, usuario }) {
    state.token = token;
    state.user = usuario;
    localStorage.setItem('cy_token', token);
    localStorage.setItem('cy_user', JSON.stringify(usuario));
  }
  function cerrarSesion(redirigir = true) {
    state.token = null;
    state.user = null;
    localStorage.removeItem('cy_token');
    localStorage.removeItem('cy_user');
    if (redirigir) { location.hash = '#/disponibilidad'; render(); }
  }

  // ---------------- Navegación ----------------
  function renderNav() {
    const r = currentRoute();
    const links = [['disponibilidad', 'Reservar']];
    if (state.user) links.push(['mis-reservas', 'Mis reservas']);
    if (esStaff()) links.push(['recepcion', 'Recepción']);
    if (state.user?.rol === 'admin') links.push(['admin', 'Administración']);
    $('#nav').innerHTML = links
      .map(([k, t]) => `<a href="#/${k}" class="${r === k ? 'active' : ''}">${t}</a>`)
      .join('');

    $('#session').innerHTML = state.user
      ? `<div class="user-chip">
           <div class="avatar">${esc(state.user.nombre.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase())}</div>
           <div class="user-meta"><strong>${esc(state.user.nombre)}</strong><span class="role">${esc(state.user.rol)}</span></div>
           <button class="btn btn-ghost btn-sm" id="logout">Salir</button>
         </div>`
      : `<a class="btn btn-ghost btn-sm" href="#/login">Iniciar sesión</a>
         <a class="btn btn-primary btn-sm" href="#/registro">Crear cuenta</a>`;
    $('#logout')?.addEventListener('click', () => { cerrarSesion(); toast('Sesión cerrada'); });
  }

  const currentRoute = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'disponibilidad');

  const routes = {
    disponibilidad: vistaDisponibilidad,
    login: () => vistaAuth('login'),
    registro: () => vistaAuth('registro'),
    'mis-reservas': protegido(vistaMisReservas),
    recepcion: protegido(vistaRecepcion, ['admin', 'recepcionista']),
    admin: protegido(vistaAdmin, ['admin']),
  };

  function protegido(fn, roles) {
    return () => {
      if (!state.user) { location.hash = '#/login'; return; }
      if (roles && !roles.includes(state.user.rol)) { location.hash = '#/disponibilidad'; return; }
      return fn();
    };
  }

  function render() {
    renderNav();
    const fn = routes[currentRoute()] || vistaDisponibilidad;
    view.innerHTML = '';
    fn();
    view.focus({ preventScroll: true });
  }

  // =========================================================
  // Vista: Disponibilidad
  // =========================================================
  async function vistaDisponibilidad() {
    const dias = Array.from({ length: 14 }, (_, i) => sumarDias(hoyISO(), i));
    view.innerHTML = `
      <section class="hero">
        <h1>Reserva tu cancha en segundos</h1>
        <p>Consulta la disponibilidad en tiempo real y aparta tu horario de fútbol 7 o básquetbol en bloques de 1 hora. Sin llamadas, sin dobles reservas.</p>
        <div class="hero-stats" id="hero-stats"></div>
      </section>

      <div class="toolbar">
        <div class="days" id="days">
          ${dias.map((d) => {
            const o = fechaObj(d);
            return `<button class="day ${d === state.fecha ? 'active' : ''}" data-fecha="${d}">
                      <small>${d === hoyISO() ? 'Hoy' : DIAS[o.getDay()]}</small>
                      <strong>${o.getDate()}</strong>
                      <small>${MESES[o.getMonth()]}</small>
                    </button>`;
          }).join('')}
        </div>
        <div class="segmented" id="tipo">
          <button data-tipo="" class="${state.tipo === '' ? 'active' : ''}">Todas</button>
          <button data-tipo="futbol7" class="${state.tipo === 'futbol7' ? 'active' : ''}">⚽ Fútbol 7</button>
          <button data-tipo="basquetbol" class="${state.tipo === 'basquetbol' ? 'active' : ''}">🏀 Básquetbol</button>
        </div>
      </div>

      <div class="card">
        <div class="page-head" style="margin-bottom:12px">
          <div><h2 class="cap">${esc(fechaLarga(state.fecha))}</h2>
          <p class="small">${esStaff() ? 'Selecciona un horario libre para registrar una reserva presencial.' : 'Selecciona un horario libre para reservarlo.'}</p></div>
          <button class="btn btn-ghost btn-sm" id="refrescar">↻ Actualizar</button>
        </div>
        <div class="legend">
          <span><i style="background:var(--primary-50);border:1px solid #bfe3cf"></i>Libre</span>
          <span><i style="background:var(--primary)"></i>Tu reserva</span>
          <span><i style="background:#eceff0"></i>Ocupada</span>
          <span><i style="background:#f6e7c3"></i>Bloqueada</span>
          <span><i style="border:1px dashed #cfd8d4"></i>Pasada</span>
        </div>
        <div id="schedule" class="schedule"><div class="skeleton"></div></div>
      </div>`;

    $('#days').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fecha]');
      if (!b) return;
      state.fecha = b.dataset.fecha;
      vistaDisponibilidad();
    });
    $('#tipo').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tipo]');
      if (!b) return;
      state.tipo = b.dataset.tipo;
      $$('#tipo button').forEach((x) => x.classList.toggle('active', x === b));
      cargarGrilla();
    });
    $('#refrescar').addEventListener('click', cargarGrilla);
    $('.day.active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    cargarGrilla();
  }

  async function cargarGrilla() {
    const cont = $('#schedule');
    if (!cont) return;
    try {
      const qs = new URLSearchParams({ fecha: state.fecha, ...(state.tipo ? { tipo: state.tipo } : {}) });
      const data = await api(`/api/disponibilidad?${qs}`);
      if (!data.canchas.length) {
        cont.innerHTML = '<div class="empty"><div class="big">🏟️</div>No hay canchas activas.</div>';
        return;
      }
      const horas = [];
      const min = Math.min(...data.canchas.map((c) => c.hora_apertura));
      const max = Math.max(...data.canchas.map((c) => c.hora_cierre));
      for (let h = min; h < max; h++) horas.push(h);

      let libres = 0;
      let reservados = 0;
      let total = 0;
      const filas = data.canchas.map((c) => {
        const porHora = new Map(c.bloques.map((b) => [b.hora, b]));
        const celdas = horas.map((h) => {
          const b = porHora.get(h);
          if (!b) return '<td></td>';
          total++;
          if (b.estado === 'libre') libres++;
          if (b.estado === 'ocupada') reservados++;
          const cls = b.propia ? 'propia' : b.estado;
          const texto = b.propia ? 'Tuya' : b.estado === 'libre' ? hh(h) : b.estado === 'ocupada' ? 'Ocupada' : b.estado === 'bloqueada' ? '—' : hh(h);
          const title = b.estado === 'bloqueada' ? `Bloqueada: ${b.motivo}` : `${c.nombre} · ${rango(h)}`;
          return `<td><button class="slot ${cls}" data-cancha="${c.id}" data-hora="${h}" data-estado="${cls}"
                    ${b.reserva_id ? `data-reserva="${b.reserva_id}"` : ''} title="${esc(title)}"
                    ${['libre', 'propia'].includes(cls) ? '' : 'tabindex="-1"'}>${texto}</button></td>`;
        }).join('');
        return `<tr><td class="court-cell"><div class="court-name">
                  <div class="court-icon ${c.tipo}">${iconoTipo(c.tipo)}</div>
                  <div><strong>${esc(c.nombre)}</strong><small>${dinero(c.precio_hora)}/h · ${esc(c.descripcion)}</small></div>
                </div></td>${celdas}</tr>`;
      }).join('');

      cont.innerHTML = `<table><thead><tr><th class="court">Cancha</th>${horas.map((h) => `<th>${hh(h)}</th>`).join('')}</tr></thead><tbody>${filas}</tbody></table>`;

      $('#hero-stats').innerHTML = `
        <div><strong>${data.canchas.length}</strong><span>canchas</span></div>
        <div><strong>${libres}</strong><span>horarios libres</span></div>
        <div><strong>${total ? Math.round((reservados / total) * 100) : 0}%</strong><span>ocupación del día</span></div>`;

      cont.onclick = (e) => {
        const b = e.target.closest('.slot');
        if (!b) return;
        const cancha = data.canchas.find((c) => c.id === Number(b.dataset.cancha));
        const hora = Number(b.dataset.hora);
        if (b.dataset.estado === 'libre') abrirModalReserva(cancha, hora);
        else if (b.dataset.estado === 'propia') abrirModalCancelar({ id: Number(b.dataset.reserva), cancha: cancha.nombre, fecha: state.fecha, hora_inicio: hora });
      };
    } catch (err) {
      cont.innerHTML = `<div class="empty"><div class="big">⚠️</div>${esc(err.message)}</div>`;
    }
  }

  // ---------------- Modales ----------------
  function modal(html, onMount) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
    const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    $('.modal-backdrop', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-backdrop')) close(); });
    $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
    onMount?.($('.modal', root), close);
    $('input, button.btn-primary', root)?.focus();
  }

  function abrirModalReserva(cancha, hora) {
    if (!state.user) {
      toast('Inicia sesión para reservar');
      sessionStorage.setItem('cy_despues_login', '#/disponibilidad');
      location.hash = '#/login';
      return;
    }
    modal(`
      <h2>${esStaff() ? 'Reserva presencial' : 'Confirmar reserva'}</h2>
      <p class="muted small">Revisa los datos antes de confirmar.</p>
      <div class="modal-summary">
        <div><span>Cancha</span><strong>${iconoTipo(cancha.tipo)} ${esc(cancha.nombre)}</strong></div>
        <div><span>Fecha</span><strong class="cap">${esc(fechaLarga(state.fecha))}</strong></div>
        <div><span>Horario</span><strong>${rango(hora)}</strong></div>
        <div><span>Total a pagar en recepción</span><strong>${dinero(cancha.precio_hora)}</strong></div>
      </div>
      ${esStaff() ? `<div class="field"><label for="nc">Nombre del cliente</label><input id="nc" maxlength="100" placeholder="Ej. Juan Pérez" required /></div>` : ''}
      <div class="modal-actions">
        <button class="btn btn-ghost" data-close>Cancelar</button>
        <button class="btn btn-primary" id="confirmar">Reservar</button>
      </div>`, (m, close) => {
      $('#confirmar', m).addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const body = { cancha_id: cancha.id, fecha: state.fecha, hora_inicio: hora };
        if (esStaff()) {
          const nc = $('#nc', m).value.trim();
          if (nc.length < 2) { toast('Escribe el nombre del cliente', 'error'); return; }
          body.nombre_cliente = nc;
        }
        btn.disabled = true;
        btn.textContent = 'Reservando…';
        try {
          await api('/api/reservas', { method: 'POST', body });
          close();
          toast(`✅ Reserva confirmada: ${cancha.nombre}, ${rango(hora)}`);
        } catch (err) {
          close();
          toast(err.message, 'error');
        }
        cargarGrilla();
      });
    });
  }

  function abrirModalCancelar(r, despues) {
    modal(`
      <h2>¿Cancelar reserva?</h2>
      <p class="muted small">El horario quedará libre para otras personas.</p>
      <div class="modal-summary">
        <div><span>Cancha</span><strong>${esc(r.cancha)}</strong></div>
        <div><span>Fecha</span><strong class="cap">${esc(fechaLarga(r.fecha))}</strong></div>
        <div><span>Horario</span><strong>${rango(r.hora_inicio)}</strong></div>
        ${r.nombre_cliente ? `<div><span>Cliente</span><strong>${esc(r.nombre_cliente)}</strong></div>` : ''}
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" data-close>Volver</button>
        <button class="btn btn-danger" id="si">Sí, cancelar</button>
      </div>`, (m, close) => {
      $('#si', m).addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await api(`/api/reservas/${r.id}`, { method: 'DELETE' });
          toast('Reserva cancelada');
        } catch (err) {
          toast(err.message, 'error');
        }
        close();
        (despues || cargarGrilla)();
      });
    });
  }

  // =========================================================
  // Vista: Login / Registro
  // =========================================================
  function vistaAuth(modo) {
    const login = modo === 'login';
    view.innerHTML = `
      <div class="auth-wrap">
        <div class="card">
          <h1>${login ? 'Bienvenido de vuelta' : 'Crea tu cuenta'}</h1>
          <p class="muted" style="margin:6px 0 20px">${login ? 'Inicia sesión para reservar y administrar tus horarios.' : 'Regístrate gratis y reserva tu primera cancha.'}</p>
          <form id="auth-form" novalidate>
            ${login ? '' : '<div class="field"><label for="nombre">Nombre completo</label><input id="nombre" name="nombre" autocomplete="name" required /></div>'}
            <div class="field"><label for="email">Correo electrónico</label><input id="email" name="email" type="email" autocomplete="email" required /></div>
            <div class="field"><label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="${login ? 'current-password' : 'new-password'}" required />
              ${login ? '' : '<p class="small muted" style="margin:6px 0 0">Mínimo 8 caracteres, con letras y números.</p>'}</div>
            <button class="btn btn-primary btn-block" type="submit">${login ? 'Iniciar sesión' : 'Crear cuenta'}</button>
          </form>
          <div class="auth-switch">${login ? '¿No tienes cuenta? <a href="#/registro">Regístrate</a>' : '¿Ya tienes cuenta? <a href="#/login">Inicia sesión</a>'}</div>
          ${login ? `<div class="demo-users">Cuentas de demostración (si se activó <code>SEED_DEMO</code>):<br/>
            <button data-demo="jugador@canchaya.mx|Jugador123!">Jugador</button> ·
            <button data-demo="recepcion@canchaya.mx|Recepcion123!">Recepción</button> ·
            <button data-demo="admin@canchaya.mx|Admin123!">Administrador</button></div>` : ''}
        </div>
      </div>`;

    $$('[data-demo]').forEach((b) => b.addEventListener('click', () => {
      const [e, p] = b.dataset.demo.split('|');
      $('#email').value = e;
      $('#password').value = p;
    }));

    $('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const btn = $('button[type=submit]', e.target);
      btn.disabled = true;
      try {
        const data = await api(`/api/auth/${login ? 'login' : 'registro'}`, { method: 'POST', body: Object.fromEntries(f) });
        guardarSesion(data);
        toast(`Hola, ${data.usuario.nombre.split(' ')[0]} 👋`);
        const destino = sessionStorage.getItem('cy_despues_login');
        sessionStorage.removeItem('cy_despues_login');
        location.hash = destino || (data.usuario.rol === 'admin' ? '#/admin' : data.usuario.rol === 'recepcionista' ? '#/recepcion' : '#/disponibilidad');
        render();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  }

  // =========================================================
  // Vista: Mis reservas
  // =========================================================
  async function vistaMisReservas() {
    view.innerHTML = `
      <div class="page-head"><div><h1>Mis reservas</h1><p>Consulta y cancela tus horarios.</p></div>
        <a class="btn btn-primary" href="#/disponibilidad">+ Nueva reserva</a></div>
      <div id="lista"><div class="skeleton"></div></div>`;
    try {
      const rs = await api('/api/reservas/mias');
      const ahora = new Date();
      const esFutura = (r) => new Date(`${r.fecha}T${hh(r.hora_inicio)}:00`) > ahora;
      const proximas = rs.filter((r) => r.estado === 'confirmada' && esFutura(r)).reverse();
      const historial = rs.filter((r) => !(r.estado === 'confirmada' && esFutura(r)));
      const tarjeta = (r, cancelable) => {
        const o = fechaObj(r.fecha);
        return `<div class="card res-card">
          <div class="res-date ${r.tipo}"><small>${DIAS[o.getDay()]}</small><strong>${o.getDate()}</strong><small>${MESES[o.getMonth()]}</small></div>
          <div class="res-body">
            <h3>${iconoTipo(r.tipo)} ${esc(r.cancha)}</h3>
            <div class="muted small">${rango(r.hora_inicio)} · ${dinero(r.precio_hora)}</div>
            <div class="res-actions"><span class="badge ${r.estado}">${ESTADOS[r.estado]}</span>
              ${cancelable ? `<button class="btn btn-danger btn-sm" data-cancelar="${r.id}">Cancelar</button>` : ''}</div>
          </div></div>`;
      };
      $('#lista').innerHTML = `
        <div class="section-title" style="margin-top:0"><h2>Próximas</h2><span class="muted small">${proximas.length} reserva(s)</span></div>
        ${proximas.length ? `<div class="res-list">${proximas.map((r) => tarjeta(r, true)).join('')}</div>`
          : '<div class="card empty"><div class="big">📅</div>No tienes reservas próximas. <a href="#/disponibilidad">Reserva una cancha</a></div>'}
        ${historial.length ? `<div class="section-title"><h2>Historial</h2></div><div class="res-list">${historial.map((r) => tarjeta(r, false)).join('')}</div>` : ''}`;
      $('#lista').onclick = (e) => {
        const b = e.target.closest('[data-cancelar]');
        if (!b) return;
        const r = rs.find((x) => x.id === Number(b.dataset.cancelar));
        abrirModalCancelar(r, vistaMisReservas);
      };
    } catch (err) {
      $('#lista').innerHTML = `<div class="card empty">${esc(err.message)}</div>`;
    }
  }

  // =========================================================
  // Vista: Recepción (agenda del día + asistencia)
  // =========================================================
  async function vistaRecepcion() {
    const fecha = state.agendaFecha || hoyISO();
    view.innerHTML = `
      <div class="page-head">
        <div><h1>Agenda del día</h1><p class="cap">${esc(fechaLarga(fecha))}</p></div>
        <div style="display:flex;gap:10px;align-items:center">
          <input type="date" id="agenda-fecha" value="${fecha}" style="width:auto" />
          <a class="btn btn-primary" href="#/disponibilidad">+ Reserva presencial</a>
        </div>
      </div>
      <div id="agenda"><div class="skeleton"></div></div>`;
    $('#agenda-fecha').addEventListener('change', (e) => { state.agendaFecha = e.target.value; vistaRecepcion(); });
    try {
      const data = await api(`/api/agenda?fecha=${fecha}`);
      const asistieron = data.reservas.filter((r) => r.estado === 'asistio').length;
      $('#agenda').innerHTML = `
        <div class="kpis">
          <div class="card kpi"><span>Reservas del día</span><strong>${data.reservas.length}</strong></div>
          <div class="card kpi"><span>Asistencias marcadas</span><strong>${asistieron}</strong></div>
          <div class="card kpi"><span>Ingresos estimados</span><strong>${dinero(data.reservas.reduce((a, r) => a + r.precio_hora, 0))}</strong></div>
          <div class="card kpi"><span>Bloqueos</span><strong>${data.bloqueos.length}</strong></div>
        </div>
        <div class="card table-wrap">
          ${data.reservas.length ? `<table class="data"><thead><tr><th>Hora</th><th>Cancha</th><th>Cliente</th><th>Origen</th><th>Estado</th><th></th></tr></thead><tbody>
            ${data.reservas.map((r) => `<tr>
              <td class="hour-pill">${rango(r.hora_inicio)}</td>
              <td>${iconoTipo(r.tipo)} ${esc(r.cancha)}</td>
              <td>${esc(r.nombre_cliente)}</td>
              <td><span class="badge ${r.origen}">${r.origen === 'web' ? 'Web' : 'Recepción'}</span></td>
              <td><span class="badge ${r.estado}">${ESTADOS[r.estado]}</span></td>
              <td style="text-align:right;white-space:nowrap">
                <button class="btn btn-ghost btn-sm" data-asis="${r.id}" data-v="1">✓ Asistió</button>
                <button class="btn btn-ghost btn-sm" data-asis="${r.id}" data-v="0">✗ No asistió</button>
                ${r.estado === 'confirmada' ? `<button class="btn btn-danger btn-sm" data-cancel="${r.id}">Cancelar</button>` : ''}
              </td></tr>`).join('')}
          </tbody></table>` : '<div class="empty"><div class="big">🗓️</div>No hay reservas para este día.</div>'}
        </div>
        ${data.bloqueos.length ? `<div class="section-title"><h2>Bloqueos</h2></div><div class="card table-wrap"><table class="data"><tbody>
          ${data.bloqueos.map((b) => `<tr><td class="hour-pill">${hh(b.hora_inicio)} – ${hh(b.hora_fin)}</td><td>${esc(b.cancha)}</td><td>${esc(b.motivo)}</td></tr>`).join('')}
        </tbody></table></div>` : ''}`;

      $('#agenda').onclick = async (e) => {
        const a = e.target.closest('[data-asis]');
        const c = e.target.closest('[data-cancel]');
        if (a) {
          try {
            await api(`/api/reservas/${a.dataset.asis}/asistencia`, { method: 'PATCH', body: { asistio: a.dataset.v === '1' } });
            toast('Asistencia registrada');
            vistaRecepcion();
          } catch (err) { toast(err.message, 'error'); }
        } else if (c) {
          const r = data.reservas.find((x) => x.id === Number(c.dataset.cancel));
          abrirModalCancelar(r, vistaRecepcion);
        }
      };
    } catch (err) {
      $('#agenda').innerHTML = `<div class="card empty">${esc(err.message)}</div>`;
    }
  }

  // =========================================================
  // Vista: Administración
  // =========================================================
  function vistaAdmin() {
    view.innerHTML = `
      <div class="page-head"><div><h1>Administración</h1><p>Canchas, horarios, bloqueos y ocupación.</p></div></div>
      <div class="tabs" id="admin-tabs">
        <button data-tab="ocupacion">Ocupación</button>
        <button data-tab="canchas">Canchas y horarios</button>
        <button data-tab="bloqueos">Bloqueos</button>
      </div>
      <div id="admin-body"></div>`;
    const pintar = () => {
      $$('#admin-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.adminTab));
      ({ ocupacion: adminOcupacion, canchas: adminCanchas, bloqueos: adminBloqueos })[state.adminTab]();
    };
    $('#admin-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      state.adminTab = b.dataset.tab;
      pintar();
    });
    pintar();
  }

  async function adminOcupacion() {
    const body = $('#admin-body');
    const hasta = state.repHasta || sumarDias(hoyISO(), 7);
    const desde = state.repDesde || sumarDias(hoyISO(), -23);
    body.innerHTML = `
      <div class="toolbar">
        <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
          <div><label for="rd">Desde</label><input type="date" id="rd" value="${desde}" /></div>
          <div><label for="rh">Hasta</label><input type="date" id="rh" value="${hasta}" /></div>
          <button class="btn btn-primary" id="rgen">Generar</button>
        </div>
      </div>
      <div id="rep"><div class="skeleton"></div></div>`;
    $('#rgen').addEventListener('click', () => { state.repDesde = $('#rd').value; state.repHasta = $('#rh').value; adminOcupacion(); });
    try {
      const d = await api(`/api/reportes/ocupacion?desde=${desde}&hasta=${hasta}`);
      const maxHora = Math.max(1, ...d.por_hora.map((x) => x.reservas));
      const horas = [];
      for (let h = 7; h < 23; h++) horas.push({ hora: h, reservas: d.por_hora.find((x) => x.hora === h)?.reservas || 0 });
      $('#rep').innerHTML = `
        <div class="kpis">
          <div class="card kpi"><span>Ocupación global</span><strong>${d.resumen.ocupacion_pct}%</strong></div>
          <div class="card kpi"><span>Reservas</span><strong>${d.resumen.reservas}</strong></div>
          <div class="card kpi"><span>Cancelaciones</span><strong>${d.resumen.canceladas}</strong></div>
          <div class="card kpi"><span>Ingresos estimados</span><strong>${dinero(d.resumen.ingresos_estimados)}</strong></div>
        </div>
        <div class="grid-2">
          <div class="card"><h2 style="margin-bottom:16px">Ocupación por cancha</h2><div class="bars">
            ${d.por_cancha.map((c) => `<div class="bar-row"><span>${iconoTipo(c.tipo)} ${esc(c.nombre)}</span>
              <div class="bar-track"><div class="bar-fill ${c.tipo}" style="width:${Math.min(100, c.ocupacion_pct)}%"></div></div>
              <b>${c.ocupacion_pct}%</b></div>`).join('')}
          </div></div>
          <div class="card"><h2>Demanda por hora</h2><p class="muted small" style="margin:4px 0 0">Reservas en el periodo, por hora de inicio</p>
            <div class="hist">${horas.map((h) => `<div class="hist-col" title="${hh(h.hora)}: ${h.reservas} reservas">
              <em>${h.reservas || ''}</em><div class="hist-bar" style="height:${(h.reservas / maxHora) * 100}%"></div><small>${h.hora}</small></div>`).join('')}
            </div></div>
        </div>`;
    } catch (err) {
      $('#rep').innerHTML = `<div class="card empty">${esc(err.message)}</div>`;
    }
  }

  async function adminCanchas() {
    const body = $('#admin-body');
    body.innerHTML = '<div class="skeleton"></div>';
    const canchas = await api('/api/canchas?todas=true').catch((e) => { toast(e.message, 'error'); return []; });
    let editando = null;
    body.innerHTML = `
      <div class="grid-side">
        <div class="card"><h2 id="cf-title">Nueva cancha</h2><form id="cf" style="margin-top:14px">
          <div class="field"><label>Nombre</label><input name="nombre" required maxlength="80" /></div>
          <div class="row">
            <div class="field"><label>Tipo</label><select name="tipo"><option value="futbol7">Fútbol 7</option><option value="basquetbol">Básquetbol</option></select></div>
            <div class="field"><label>Precio / hora</label><input name="precio_hora" type="number" min="0" step="10" value="500" /></div>
          </div>
          <div class="row">
            <div class="field"><label>Abre (h)</label><input name="hora_apertura" type="number" min="0" max="23" value="7" /></div>
            <div class="field"><label>Cierra (h)</label><input name="hora_cierre" type="number" min="1" max="24" value="23" /></div>
          </div>
          <div class="field"><label>Descripción</label><input name="descripcion" maxlength="300" /></div>
          <div class="field"><label class="check"><input type="checkbox" name="activa" checked /> Activa</label></div>
          <div style="display:flex;gap:8px"><button class="btn btn-primary" type="submit">Guardar</button>
          <button class="btn btn-ghost hidden" type="button" id="cf-cancel">Cancelar edición</button></div>
        </form></div>
        <div class="card table-wrap"><table class="data"><thead><tr><th>Cancha</th><th>Tipo</th><th>Horario</th><th>Precio</th><th>Estado</th><th></th></tr></thead><tbody>
          ${canchas.map((c) => `<tr>
            <td><strong>${esc(c.nombre)}</strong><div class="small muted">${esc(c.descripcion)}</div></td>
            <td>${iconoTipo(c.tipo)} ${nombreTipo(c.tipo)}</td>
            <td class="hour-pill">${hh(c.hora_apertura)} – ${hh(c.hora_cierre)}</td>
            <td>${dinero(c.precio_hora)}</td>
            <td><span class="badge ${c.activa ? 'confirmada' : 'cancelada'}">${c.activa ? 'Activa' : 'Inactiva'}</span></td>
            <td style="text-align:right"><button class="btn btn-ghost btn-sm" data-edit="${c.id}">Editar</button></td></tr>`).join('')}
        </tbody></table></div>
      </div>`;
    const form = $('#cf');
    const reset = () => { editando = null; form.reset(); $('#cf-title').textContent = 'Nueva cancha'; $('#cf-cancel').classList.add('hidden'); };
    $('#cf-cancel').addEventListener('click', reset);
    body.querySelector('table').addEventListener('click', (e) => {
      const b = e.target.closest('[data-edit]');
      if (!b) return;
      const c = canchas.find((x) => x.id === Number(b.dataset.edit));
      editando = c.id;
      for (const k of ['nombre', 'tipo', 'precio_hora', 'hora_apertura', 'hora_cierre', 'descripcion']) form.elements[k].value = c[k];
      form.elements.activa.checked = c.activa;
      $('#cf-title').textContent = 'Editar cancha';
      $('#cf-cancel').classList.remove('hidden');
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const payload = {
        nombre: f.nombre, tipo: f.tipo, descripcion: f.descripcion || '',
        precio_hora: Number(f.precio_hora), hora_apertura: Number(f.hora_apertura), hora_cierre: Number(f.hora_cierre),
        activa: form.elements.activa.checked,
      };
      try {
        if (editando) await api(`/api/canchas/${editando}`, { method: 'PATCH', body: payload });
        else await api('/api/canchas', { method: 'POST', body: payload });
        toast(editando ? 'Cancha actualizada' : 'Cancha creada');
        adminCanchas();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  async function adminBloqueos() {
    const body = $('#admin-body');
    body.innerHTML = '<div class="skeleton"></div>';
    const [canchas, bloqueos] = await Promise.all([
      api('/api/canchas?todas=true'),
      api(`/api/bloqueos?desde=${hoyISO()}`),
    ]).catch((e) => { toast(e.message, 'error'); return [[], []]; });
    body.innerHTML = `
      <div class="grid-side">
        <div class="card"><h2>Nuevo bloqueo</h2><p class="muted small" style="margin:4px 0 14px">Mantenimiento, torneos o eventos privados.</p>
          <form id="bf">
            <div class="field"><label>Cancha</label><select name="cancha_id">${canchas.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join('')}</select></div>
            <div class="field"><label>Fecha</label><input name="fecha" type="date" value="${hoyISO()}" min="${hoyISO()}" required /></div>
            <div class="row">
              <div class="field"><label>Desde (h)</label><input name="hora_inicio" type="number" min="0" max="23" value="7" /></div>
              <div class="field"><label>Hasta (h)</label><input name="hora_fin" type="number" min="1" max="24" value="12" /></div>
            </div>
            <div class="field"><label>Motivo</label><input name="motivo" required maxlength="200" placeholder="Mantenimiento del pasto" /></div>
            <button class="btn btn-primary btn-block" type="submit">Bloquear horario</button>
          </form></div>
        <div class="card table-wrap">
          ${bloqueos.length ? `<table class="data"><thead><tr><th>Fecha</th><th>Horario</th><th>Cancha</th><th>Motivo</th><th></th></tr></thead><tbody>
            ${bloqueos.map((b) => `<tr><td>${esc(b.fecha)}</td><td class="hour-pill">${hh(b.hora_inicio)} – ${hh(b.hora_fin)}</td>
              <td>${esc(b.cancha)}</td><td>${esc(b.motivo)}</td>
              <td style="text-align:right"><button class="btn btn-danger btn-sm" data-del="${b.id}">Quitar</button></td></tr>`).join('')}
          </tbody></table>` : '<div class="empty"><div class="big">🔓</div>No hay bloqueos próximos.</div>'}
        </div>
      </div>`;
    $('#bf').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        await api('/api/bloqueos', { method: 'POST', body: { ...f, cancha_id: Number(f.cancha_id), hora_inicio: Number(f.hora_inicio), hora_fin: Number(f.hora_fin) } });
        toast('Bloqueo creado');
        adminBloqueos();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('.table-wrap', body).addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      try {
        await api(`/api/bloqueos/${b.dataset.del}`, { method: 'DELETE' });
        toast('Bloqueo eliminado');
        adminBloqueos();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ---------------- Arranque ----------------
  window.addEventListener('hashchange', render);
  api('/api/info').then((i) => { state.zona = i.zona !== 'local' ? i.zona : ''; marcarInstancia(i.instancia); }).catch(() => {});
  // Refresca la disponibilidad cada 30 s para que sea "en tiempo real"
  setInterval(() => { if (currentRoute() === 'disponibilidad' && !$('.modal')) cargarGrilla(); }, 30000);
  render();
})();
