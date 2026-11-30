/* =====================================================================
   admin.js — Panel exclusivo del rol Administrador.
   Separación de responsabilidades: solo crea cuentas, asigna roles y
   asocia el usuario de GitHub; no aprueba ni vota solicitudes.
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});
  const $ = App.byId;

  function render() {
    const users = App.store.allUsers();
    const rowsEl = $('adminRows');
    const countEl = $('adminCount');
    const cloudEl = $('adminCloudBadge');

    if (cloudEl) {
      const ok = App.store.isCloudConnected();
      cloudEl.textContent = ok ? '● Supabase conectado' : '○ Modo local';
      cloudEl.className = 'admin-cloud-badge ' + (ok ? 'ok' : 'local');
    }

    if (countEl) {
      countEl.textContent = users.length + (users.length === 1 ? ' cuenta registrada' : ' cuentas registradas');
    }

    if (!rowsEl) return;
    rowsEl.innerHTML = users
      .map((u) => {
        const active = u.activo !== false;
        const roleTxt = App.ROLE_LABEL[u.role] || u.role;
        const isSelf = App.user && App.user.usuario === u.user;
        return (
          '<tr data-adm-user="' + App.esc(u.user) + '">' +
            '<td><span class="mono hist-code">' + App.esc(u.user) + '</span></td>' +
            '<td><b>' + App.esc(u.name) + '</b><div class="hist-sol-sub">' + App.esc(u.email) + '</div></td>' +
            '<td><span class="hist-status-pill">' + App.esc(roleTxt) + '</span>' +
              (u.cargo ? '<div class="hist-sol-sub">' + App.esc(u.cargo) + '</div>' : '') +
            '</td>' +
            '<td>' +
              '<div class="admin-gh-edit">' +
                '<input type="text" class="mono admin-gh-input" data-gh-input="' + App.esc(u.user) + '" ' +
                  'value="' + App.esc(u.githubUser || '') + '" placeholder="usuario-github" aria-label="Usuario de GitHub de ' + App.esc(u.name) + '" />' +
                '<button type="button" class="btn sec sm" data-gh-save="' + App.esc(u.user) + '">Guardar</button>' +
              '</div>' +
            '</td>' +
            '<td><span class="hist-type-badge ' + (active ? 'usuario' : 'tecnica') + '" style="' +
              (active ? '' : 'background:#fef2f2;color:#991b1b;border-color:#fecaca;') + '">' +
              (active ? 'Activo' : 'Inactivo') + '</span></td>' +
            '<td style="text-align:center;">' +
              (isSelf
                ? '<span class="hist-sol-sub">Sesión actual</span>'
                : '<button type="button" class="btn sec sm" data-toggle-user="' + App.esc(u.user) + '">' +
                    (active ? 'Desactivar' : 'Activar') +
                  '</button>') +
            '</td>' +
          '</tr>'
        );
      })
      .join('');
  }

  async function onCreate(e) {
    e.preventDefault();
    const errEl = $('admErr');
    const showErr = (msg) => {
      if (errEl) { errEl.textContent = msg; errEl.hidden = !msg; }
    };
    showErr('');

    const u = {
      user: ($('admUser').value || '').trim().toLowerCase(),
      pass: ($('admPass').value || '').trim(),
      name: ($('admName').value || '').trim(),
      email: ($('admEmail').value || '').trim(),
      role: $('admRole').value,
      cargo: ($('admCargo').value || '').trim(),
      githubUser: ($('admGithub').value || '').trim().replace(/^@/, ''),
      superadmin: !!($('admSuper') && $('admSuper').checked && $('admRole').value === 'comite'),
    };

    if (!/^[a-z0-9._-]{3,}$/.test(u.user)) {
      showErr('El usuario debe tener al menos 3 caracteres (solo letras minúsculas, números, punto o guion).');
      $('admUser').focus();
      return;
    }
    if (u.pass.length < 4) {
      showErr('La contraseña debe tener al menos 4 caracteres.');
      $('admPass').focus();
      return;
    }
    if (u.name.length < 3) {
      showErr('Ingrese el nombre completo.');
      $('admName').focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(u.email)) {
      showErr('Ingrese un correo electrónico válido.');
      $('admEmail').focus();
      return;
    }

    const res = await App.store.createUser(u);
    if (res.error) {
      showErr(res.error);
      App.toastError(res.error);
      return;
    }

    $('adminCreateForm').reset();
    if ($('admSuperWrap')) $('admSuperWrap').hidden = true;
    render();
    App.toastSuccess('Cuenta «' + res.user.usuario + '» creada correctamente.');
  }

  function init() {
    const form = $('adminCreateForm');
    if (form) form.addEventListener('submit', onCreate);

    const roleSel = $('admRole');
    if (roleSel && $('admSuperWrap')) {
      roleSel.addEventListener('change', () => {
        $('admSuperWrap').hidden = roleSel.value !== 'comite';
      });
    }

    const rows = $('adminRows');
    if (rows) {
      rows.addEventListener('click', async (e) => {
        const saveBtn = e.target.closest('[data-gh-save]');
        if (saveBtn) {
          const username = saveBtn.getAttribute('data-gh-save');
          const inp = rows.querySelector('[data-gh-input="' + username + '"]');
          const gh = inp ? inp.value.trim().replace(/^@/, '') : '';
          const res = await App.store.updateUser(username, { githubUser: gh });
          if (res.error) { App.toastError(res.error); return; }
          render();
          App.toastSuccess(gh ? 'GitHub @' + gh + ' asociado a ' + username + '.' : 'Usuario de GitHub desvinculado de ' + username + '.');
          return;
        }

        const toggleBtn = e.target.closest('[data-toggle-user]');
        if (toggleBtn) {
          const username = toggleBtn.getAttribute('data-toggle-user');
          const target = App.store.allUsers().find((x) => x.user === username);
          if (!target) return;
          const nextActive = target.activo === false;
          const res = await App.store.updateUser(username, { activo: nextActive });
          if (res.error) { App.toastError(res.error); return; }
          render();
          App.toastSuccess('Cuenta ' + username + (nextActive ? ' activada.' : ' desactivada.'));
        }
      });
    }
  }

  App.Admin = { init, render };
})();
