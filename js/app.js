/* =====================================================================
   app.js — arranque, vistas, barra lateral y control de roles.

   Roles:
     desarrollador → formulario técnico (CR) + historial de todas las solicitudes
     usuario       → formulario de usuario + historial de sus solicitudes
     comite        → gestión y aprobación de todas las solicitudes (sin formulario)
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});
  const $ = App.byId;

  App.user = null;
  App.form = null;       // módulo de formulario activo (DevForm | UserForm)
  App.view = 'login';    // 'login' | 'form' | 'hist' | 'detail' | 'dash' | 'track' | 'admin'

  const ROLE_LABEL = App.ROLE_LABEL;
  const VIEWS = ['form', 'hist', 'detail', 'dash', 'track', 'admin'];

  /* ---------- Cambio de vista ---------- */
  App.show = function (name) {
    App.view = name;
    VIEWS.forEach((v) => { if ($('view-' + v)) $('view-' + v).hidden = v !== name; });
    const isForm = name === 'form';
    const appView = $('app-view');
    appView.classList.toggle('layout-form', isForm);
    appView.classList.toggle('layout-hist', name === 'hist');
    appView.classList.toggle('layout-detail', name === 'detail');
    appView.classList.toggle('layout-dash', name === 'dash');
    appView.classList.toggle('layout-track', name === 'track');
    appView.classList.toggle('layout-admin', name === 'admin');
    appView.classList.toggle('layout-comite', !!App.user && App.user.role === 'comite');
    if ($('app-sidebar')) $('app-sidebar').hidden = !isForm;
    App.renderNav();
    App.top();
  };

  App.openHistory = function () {
    if (App.user && App.user.publico) { App.exitPublic(); return; }
    App.History.render(App.user);
    App.show('hist');
    if (App.store.sync) {
      App.store.sync().then((ok) => {
        if (ok && App.user && App.view === 'hist') App.History.render(App.user);
      });
    }
  };

  App.openDashboard = function () {
    if (App.Dashboard) App.Dashboard.render(App.user);
    App.show('dash');
    if (App.store.sync) {
      App.store.sync().then((ok) => {
        if (ok && App.user && App.view === 'dash' && App.Dashboard) App.Dashboard.render(App.user);
      });
    }
  };

  App.openAdmin = function () {
    if (App.Admin) App.Admin.render();
    App.show('admin');
  };

  /* ---------- Portal público para clientes (sin cuenta) ---------- */
  App.startPublicForm = function () {
    const pubUser = { usuario: 'publico', role: 'usuario', name: 'Cliente', email: '', publico: true };
    App.user = pubUser;
    App.form = App.UserForm;
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    if ($('formRoleBadge')) $('formRoleBadge').textContent = 'Portal Cliente (sin cuenta)';
    if ($('btnLogoutForm')) $('btnLogoutForm').hidden = true;
    if ($('btnFormBack')) $('btnFormBack').innerHTML = '<span class="back-arrow" aria-hidden="true">←</span> Volver al inicio';
    const mountPoint = $('form-mount-point') || $('view-form');
    App.form.mount(mountPoint, pubUser);
    App.show('form');
  };

  App.exitPublic = function () {
    App.user = null;
    App.form = null;
    App.view = 'login';
    const mountPoint = $('form-mount-point') || $('view-form');
    mountPoint.innerHTML = '';
    if ($('btnLogoutForm')) $('btnLogoutForm').hidden = false;
    if ($('btnFormBack')) $('btnFormBack').innerHTML = '<span class="back-arrow" aria-hidden="true">←</span> Volver al historial';
    $('app-view').hidden = true;
    $('login-view').hidden = false;
  };

  App.openTrack = async function (rawCode, skipSync) {
    const code = String(rawCode || '').trim().toUpperCase();
    const errEl = $('track-error');
    if (!code) {
      if (errEl) { errEl.textContent = 'Ingrese el código de su solicitud (ej. RFC-2026-0001).'; errEl.hidden = false; }
      return false;
    }
    if (!skipSync && App.store.sync) {
      await App.store.sync();
    }
    const rec = App.store.all().find((r) => String(r.id || '').toUpperCase() === code) || null;
    if (!rec) {
      if (errEl) { errEl.textContent = 'No se encontró ninguna solicitud con el código «' + code + '».'; errEl.hidden = false; }
      if (!skipSync) App.toastError('No se encontró la solicitud ' + code + '.');
      return false;
    }
    App._trackCode = rec.id;
    if (errEl) errEl.hidden = true;

    const W = App.Workflow;
    const st = W.info(rec.estado);
    const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(rec) : (rec.autor ? rec.autor.nombre : '—');
    const ver = rec.revision && rec.revision.version ? (rec.revision.version.numero || rec.revision.version.tipo) : 'Pendiente';

    $('login-view').hidden = true;
    $('app-view').hidden = false;
    if ($('trackCodeDisplay')) $('trackCodeDisplay').textContent = rec.id;
    if ($('trackTitle')) $('trackTitle').textContent = rec.titulo || 'Solicitud de cambio';
    if ($('trackMeta')) $('trackMeta').textContent = 'Solicitante: ' + sol + ' · Enviada el ' + App.fmtDateTime(rec.creada);
    if ($('trackStatusPill')) $('trackStatusPill').innerHTML = W.pill(rec.estado);
    if ($('trackMacroSteps')) $('trackMacroSteps').innerHTML = W.macroStepperHTML(rec);

    if ($('trackSummary')) {
      $('trackSummary').innerHTML =
        '<div class="track-sum-item"><span>Estado actual</span><b>' + App.esc(st.id) + '</b><small>' + App.esc(st.desc) + '</small></div>' +
        '<div class="track-sum-item"><span>Prioridad</span><b>' + App.tag(rec.prioridad) + '</b></div>' +
        '<div class="track-sum-item"><span>Fecha deseada</span><b>' + App.esc(App.fmtDate(rec.fechaDeseada) || '—') + '</b></div>' +
        '<div class="track-sum-item"><span>Versión asignada</span><b class="mono">' + App.esc(ver) + '</b></div>';
    }

    if ($('trackTimeline')) {
      const publicTypes = ['creada', 'estado', 'voto', 'comentario'];
      const items = W.timeline(rec).filter((a) => publicTypes.indexOf(a.tipo) >= 0).slice().reverse();
      $('trackTimeline').innerHTML = items.map((a) => {
        let msg = '';
        if (a.tipo === 'creada') msg = 'Solicitud registrada en el sistema.';
        else if (a.tipo === 'estado') msg = 'Estado actualizado: ' + W.pill(a.de) + ' → ' + W.pill(a.a);
        else if (a.tipo === 'voto') msg = 'Un miembro del Comité CCB emitió su voto de revisión.';
        else if (a.tipo === 'comentario') msg = 'Nota del equipo:<div class="act-text">' + App.esc(a.texto) + '</div>';
        return (
          '<li class="tl-item tl-' + App.esc(a.tipo) + '">' +
            '<span class="avatar" aria-hidden="true">' + App.esc((a.nombre || 'SC').slice(0, 2).toUpperCase()) + '</span>' +
            '<div class="tl-body">' +
              '<div class="tl-head"><b>' + App.esc(a.tipo === 'voto' ? 'Comité CCB' : (a.nombre || 'Sistema')) + '</b> ' +
              '<span class="tl-date">' + App.esc(App.fmtDateTime(a.fecha)) + '</span></div>' +
              '<div class="tl-text">' + msg + '</div>' +
            '</div>' +
          '</li>'
        );
      }).join('');
    }

    if (!skipSync) App.show('track');
    return true;
  };

  App.newRequest = function () {
    if (App.form) App.form.open();
  };

  /* ---------- Stepper horizontal ---------- */
  App.renderNav = function () {
    if (!App.user || !App.form) return;
    const st = App.form.navState();
    const nav = $('steps');
    if (!nav) return;
    nav.innerHTML = '';

    st.items.forEach((it, i) => {
      if (i > 0) {
        const line = document.createElement('div');
        line.className = 'step-h-line' + (st.items[i - 1].done ? ' done' : '');
        line.setAttribute('aria-hidden', 'true');
        nav.appendChild(line);
      }

      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'step-h' + (it.done ? ' done' : '') + (it.locked ? ' locked' : '');
      if (it.current) b.setAttribute('aria-current', 'step');

      const badgeNum = it.done ? '✓' : (i + 1);
      const roleChip = it.role ? '<span class="chip">' + App.esc(it.role) + '</span>' : '';
      const subText = it.sub ? '<small class="step-h-sub">' + App.esc(it.sub) + '</small>' : '';

      b.innerHTML =
        '<span class="step-h-badge">' + badgeNum + '</span>' +
        '<span class="step-h-info">' +
          '<span class="step-h-title">' + App.esc(it.label) + '</span>' +
          (roleChip || subText ? '<span class="step-h-meta">' + roleChip + subText + '</span>' : '') +
        '</span>';

      if (it.locked) {
        b.disabled = true;
      } else if (it.onClick) {
        b.addEventListener('click', it.onClick);
      }
      nav.appendChild(b);
    });

    if ($('barFill')) $('barFill').style.width = st.pct + '%';
    if ($('pct')) $('pct').textContent = st.text;

    const trace = $('trace');
    if (trace) {
      if (st.trace) {
        trace.hidden = false;
        const rows = $('traceRows');
        if (rows) {
          rows.innerHTML = st.trace
            .map((r) => '<div class="row"><span>' + App.esc(r[0]) + '</span><b class="' + (r[2] === 'ok' || r[2] === 'warn' ? r[2] : r[2] === 'mono' ? 'mono' : '') + '">' + App.esc(r[1]) + '</b></div>')
            .join('');
        }
      } else {
        trace.hidden = true;
      }
    }
  };

  /* ---------- Sesión ---------- */
  App.start = function (user) {
    App.user = user;
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    if ($('whoName')) $('whoName').textContent = user.name;
    const roleTxt = user.cargo || ROLE_LABEL[user.role] || user.role;
    if ($('whoRole')) $('whoRole').textContent = roleTxt;
    if ($('formRoleBadge')) $('formRoleBadge').textContent = roleTxt;
    if ($('histRoleBadge')) $('histRoleBadge').textContent = roleTxt;
    if ($('dashRoleBadge')) $('dashRoleBadge').textContent = roleTxt;
    if ($('adminRoleBadge')) $('adminRoleBadge').textContent = roleTxt;
    if ($('btnLogoutForm')) $('btnLogoutForm').hidden = false;
    if ($('btnFormBack')) $('btnFormBack').innerHTML = '<span class="back-arrow" aria-hidden="true">←</span> Volver al historial';
    if (user.role === 'admin') {
      App.form = null;
      App.openAdmin();
    } else {
      // El comité no crea solicitudes: solo las gestiona.
      App.form = user.role === 'desarrollador' ? App.DevForm : user.role === 'usuario' ? App.UserForm : null;
      const mountPoint = $('form-mount-point') || $('view-form');
      if (App.form) App.form.mount(mountPoint, user);
      App.openHistory();
    }
    if (App.store.sync) {
      App.store.sync().then((ok) => {
        if (!ok || !App.user) return;
        if (App.view === 'hist') App.History.render(App.user);
        else if (App.view === 'dash' && App.Dashboard) App.Dashboard.render(App.user);
        else if (App.view === 'admin' && App.Admin) App.Admin.render();
        else if (App.view === 'detail' && App.Review && App.Review.current()) {
          const fresh = App.store.get(App.Review.current());
          if (fresh) App.History.detail(fresh, true);
        }
      });
    }
  };

  App.logout = function () {
    App.store.logout();
    App.user = null;
    App.form = null;
    App.view = 'login';
    const mountPoint = $('form-mount-point') || $('view-form');
    mountPoint.innerHTML = '';
    $('toasts').innerHTML = '';
    $('app-view').hidden = true;
    $('login-view').hidden = false;
    $('lg-user').focus();
  };

  function isEditingActive(viewId) {
    if (document.querySelector('.modal-bg:not([hidden]), .modal:not([hidden]), dialog[open]')) return true;
    const active = document.activeElement;
    if (!active || active === document.body) return false;
    const tag = active.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
    const container = viewId ? $(viewId) : null;
    return container ? container.contains(active) : true;
  }

  function refreshActiveView() {
    if (App.view === 'login' || App.view === 'form') return;
    if (App.view === 'track' && App._trackCode) {
      App.openTrack(App._trackCode, true);
      return;
    }
    if (!App.user) return;
    if (App.view === 'hist') {
      if (!isEditingActive('view-hist')) App.History.render(App.user);
    } else if (App.view === 'dash' && App.Dashboard) {
      if (!isEditingActive('view-dash')) App.Dashboard.render(App.user);
    } else if (App.view === 'admin' && App.Admin) {
      if (!isEditingActive('view-admin')) App.Admin.render();
    } else if (App.view === 'detail' && App.Review && App.Review.current()) {
      if (!isEditingActive('view-detail')) {
        const fresh = App.store.get(App.Review.current());
        if (fresh) App.History.detail(fresh, true);
      }
    }
  }

  /* ---------- Inicio ---------- */
  function init() {
    App.Auth.init();
    App.History.init();
    App.Review.init();
    App.GitBranch.init();
    App.Impl.init();
    if (App.Dashboard) App.Dashboard.init();
    if (App.Admin) App.Admin.init();
    if (App.store.onSync) App.store.onSync(refreshActiveView);
    if (App.store.startRealtime) App.store.startRealtime();
    if ($('btnLogout')) $('btnLogout').addEventListener('click', App.logout);
    if ($('btnLogoutHist')) $('btnLogoutHist').addEventListener('click', App.logout);
    if ($('btnLogoutDash')) $('btnLogoutDash').addEventListener('click', App.logout);
    if ($('btnLogoutAdmin')) $('btnLogoutAdmin').addEventListener('click', App.logout);
    if ($('btnLogoutForm')) $('btnLogoutForm').addEventListener('click', App.logout);
    if ($('btnSideBack')) $('btnSideBack').addEventListener('click', App.openHistory);
    if ($('btnFormBack')) $('btnFormBack').addEventListener('click', () => (App.user && App.user.publico ? App.exitPublic() : App.openHistory()));
    if ($('btnPublicForm')) $('btnPublicForm').addEventListener('click', App.startPublicForm);
    if ($('btnTrackBack')) $('btnTrackBack').addEventListener('click', App.exitPublic);
    if ($('trackForm')) {
      $('trackForm').addEventListener('submit', (e) => {
        e.preventDefault();
        App.openTrack($('trackCodeInput') ? $('trackCodeInput').value : '');
      });
    }
    if ($('trackCodeInput')) {
      $('trackCodeInput').addEventListener('input', () => { if ($('track-error')) $('track-error').hidden = true; });
    }
    if (App.store.sync) {
      App.store.sync().then(() => {
        const user = App.store.session();
        if (user) App.start(user);
      });
    } else {
      const user = App.store.session();
      if (user) App.start(user);
    }
  }
  init();
})();
