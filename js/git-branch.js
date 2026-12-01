/* =====================================================================
   git-branch.js — rama de trabajo de la solicitud y conexión con GitHub.

   El desarrollador al que el comité asignó la solicitud indica en qué
   repositorio y rama trabajará. Al guardar la rama con la solicitud en
   «Aprobada», la implementación se inicia (estado «En implementación»).
   El comité también puede dejar la rama preasignada (sin iniciar).
   Todos los roles ven el dato (solo lectura) con un enlace a GitHub.

   Conexión con GitHub: API pública de solo lectura (sin token):
     · cargar las ramas del repositorio,
     · verificar si la rama ya existe,
     · enlazar a la rama.
   Los repositorios privados no responden sin token, y crear ramas requiere
   autenticación; eso necesitaría un servidor y no está incluido.
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});
  const $ = App.byId;

  const API = 'https://api.github.com';
  const PROTECTED = ['main', 'master', 'develop', 'development', 'production', 'release'];
  const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
  const TOKEN_KEY = 'gh-session-token';

  function getToken() {
    try { return window.sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function setToken(t) {
    try {
      const v = String(t || '').trim();
      if (v) window.sessionStorage.setItem(TOKEN_KEY, v);
      else window.sessionStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  }

  /* Acepta organizacion/repositorio, https://github.com/org/repo(.git) o git@github.com:org/repo.git */
  function normalizeRepo(raw) {
    let v = String(raw || '').trim();
    v = v.replace(/^https?:\/\/github\.com\//i, '').replace(/^git@github\.com:/i, '');
    v = v.replace(/\/tree\/.*$/i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    return v;
  }

  /* ---------- Reglas ---------- */
  /* Quién puede editar la rama: el comité mientras el cambio no esté cerrado; el desarrollador asignado mientras trabaja. */
  function editMode(rec, user) {
    if (!user) return '';
    const est = App.Workflow.normalize(rec.estado);
    if (App.Workflow.isClosed(est) || est === 'Rechazada') return '';
    if (user.role === 'comite') return 'comite';
    if (user.role === 'desarrollador' && rec.implementador && rec.implementador.usuario === user.usuario && App.Workflow.isWorking(est)) return 'dev';
    return '';
  }
  const canEdit = (rec, user) => !!editMode(rec, user);
  const starts = (rec, mode) => mode === 'dev' && App.Workflow.normalize(rec.estado) === 'Aprobada';

  function repoError(repo) {
    const clean = normalizeRepo(repo);
    if (!clean) return 'Indique el repositorio.';
    if (!REPO_RE.test(clean)) return 'Use organizacion/repositorio o URL https://github.com/org/repo.git.';
    return '';
  }

  function branchError(name) {
    if (!name) return 'Indique la rama de trabajo.';
    if (/\s/.test(name)) return 'El nombre de la rama no puede tener espacios.';
    if (name.length > 100) return 'El nombre de la rama es demasiado largo (máximo 100).';
    if (/[~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{') || name.includes('//')) {
      return 'El nombre de la rama tiene caracteres no permitidos.';
    }
    if (/^[-/.]|[/.]$|\.lock$/.test(name)) return 'El nombre de la rama no es válido (no puede empezar o terminar con «-», «/» o «.»).';
    if (PROTECTED.indexOf(name.toLowerCase()) >= 0) {
      return '«' + name + '» es una rama protegida: trabaje en una rama propia (por ejemplo feature/…).';
    }
    return '';
  }

  const slug = (s) =>
    String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

  /* Nombre sugerido: tipo/CODIGO-descripcion-corta */
  function suggest(rec) {
    const clase = String(App.Workflow.claseOf(rec)).toLowerCase();
    const nat = String((rec.datos && rec.datos.tipoCambio) || (rec.cambio && rec.cambio.categoria) || '').toLowerCase();
    const prefix = clase.startsWith('eme') ? 'hotfix' : (nat.includes('correctivo') || nat.includes('error')) ? 'fix' : 'feature';
    const base = rec.tipo === 'tecnica' ? (rec.datos && rec.datos.sistema) : (rec.cambio && rec.cambio.titulo);
    const s = slug(base || rec.titulo);
    return prefix + '/' + rec.id + (s ? '-' + s : '');
  }

  const branchUrl = (repo, rama) =>
    'https://github.com/' + repo + '/tree/' + String(rama).split('/').map(encodeURIComponent).join('/');

  /* ---------- Tarjeta del panel lateral ---------- */
  function cardHTML(rec, user) {
    const g = rec.git;
    const mode = editMode(rec, user);
    const editable = !!mode;
    if (!rec.implementador && !g && !editable) return '';
    const prop = rec.datos ? { repo: rec.datos.repositorio || '', rama: rec.datos.ramaOrigen || '' } : { repo: '', rama: '' };

    if (!editable) {
      if (!g) {
        return '<div class="side-card"><h3 class="side-h">Trabajo en Git</h3>' +
          '<p class="side-note" style="margin-top:0">El desarrollador asignado aún no definió la rama de trabajo.</p></div>';
      }
      return '<div class="side-card"><h3 class="side-h">Trabajo en Git</h3><dl class="side-dl">' +
        '<div class="side-row"><dt>Repositorio</dt><dd class="mono">' + App.esc(g.repositorio) + '</dd></div>' +
        '<div class="side-row"><dt>Rama</dt><dd><a class="git-link mono" target="_blank" rel="noopener noreferrer" href="' +
          App.esc(branchUrl(g.repositorio, g.rama)) + '">' + App.esc(g.rama) + '</a></dd></div>' +
        (g.definidaPor ? '<div class="side-row"><dt>Definida por</dt><dd>' + App.esc(g.definidaPor.nombre) +
          '<br><small>' + App.esc(App.fmtDateTime(g.fecha)) + '</small></dd></div>' : '') +
        '</dl></div>';
    }

    return (
      '<div class="side-card" id="gitCard">' +
        '<h3 class="side-h">Trabajo en Git</h3>' +
        '<div class="f"><label class="l req" for="gitRepo">Repositorio</label>' +
          '<div class="track-row">' +
            '<input id="gitRepo" class="mono" autocapitalize="off" spellcheck="false" placeholder="https://github.com/org/repo.git" value="' +
              App.esc((g && g.repositorio) || prop.repo || App.DEFAULT_REPO || '') + '" />' +
            '<button type="button" class="btn sm sec" data-git="check-repo">Comprobar</button>' +
          '</div>' +
        '</div>' +
        '<div class="f"><label class="l req" for="gitBranch">Rama de trabajo</label>' +
          '<input id="gitBranch" class="mono" list="gitBranchList" autocapitalize="off" spellcheck="false" placeholder="feature/' + App.esc(rec.id) + '-…" value="' +
          App.esc((g && g.rama) || '') + '" /><datalist id="gitBranchList"></datalist>' +
          '<select id="gitBranchSelect" class="mono" style="margin-top:6px" aria-label="Ramas cargadas desde GitHub" hidden></select></div>' +
        (g && g.repositorio && g.rama
          ? '<p class="side-note" style="margin-top:-4px"><a class="git-link mono" target="_blank" rel="noopener noreferrer" href="' +
              App.esc(branchUrl(g.repositorio, g.rama)) + '">Abrir rama en GitHub ↗</a></p>'
          : '') +
        (prop.rama ? '<p class="side-note" style="margin-top:-4px">El solicitante propuso la rama <code>' + App.esc(prop.rama) + '</code>.</p>' : '') +
        '<div class="msg" id="gitErr" role="alert" hidden></div>' +
        '<div class="git-msg" id="gitMsg" role="status" hidden></div>' +
        '<div class="side-actions">' +
          '<button type="button" class="btn sm" data-git="save">' + (starts(rec, mode) ? 'Guardar rama e iniciar implementación' : 'Guardar rama') + '</button>' +
          '<button type="button" class="btn sm sec" data-git="suggest">Sugerir nombre</button>' +
          '<button type="button" class="btn sm sec" data-git="load">Cargar ramas de GitHub</button>' +
          '<button type="button" class="btn sm sec" data-git="verify">Verificar en GitHub</button>' +
          '<button type="button" class="btn sm sec" data-git="create">Crear rama en remoto</button>' +
        '</div>' +
        '<details class="git-token-box">' +
          '<summary>Token GitHub (opcional para crear ramas en remoto desde aquí)</summary>' +
          '<div class="f" style="margin-top:6px;">' +
            '<input id="gitTokenInput" type="password" class="mono" autocomplete="off" placeholder="ghp_... (se guarda solo en esta sesión)" value="' + App.esc(getToken()) + '" />' +
          '</div>' +
        '</details>' +
        (starts(rec, mode) ? '<p class="side-note">Al guardar la rama, la solicitud pasa a «En implementación».</p>' : '') +
      '</div>'
    );
  }

  /* ---------- Mensajes ---------- */
  function showErr(text) {
    const e = $('gitErr');
    if (!e) return;
    e.textContent = text || '';
    e.hidden = !text;
  }
  function showMsg(kind, html) {
    const m = $('gitMsg');
    if (!m) return;
    m.className = 'git-msg ' + kind;
    m.innerHTML = html || '';
    m.hidden = !html;
  }

  /* ---------- API de GitHub ---------- */
  async function gh(path, opts) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
    const token = getToken();
    const headers = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (opts && opts.body) headers['Content-Type'] = 'application/json';
    try {
      return await window.fetch(API + path, {
        method: (opts && opts.method) || 'GET',
        headers,
        body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  function networkProblem(res) {
    if (res.status === 403 || res.status === 429) {
      return 'GitHub limitó las consultas sin autenticación (60 por hora). Intente más tarde.';
    }
    return 'GitHub respondió con un error (' + res.status + ').';
  }
  const failed = () => 'No se pudo conectar con GitHub. Revise su conexión a internet.';

  function readInputs() {
    const rawRepo = $('gitRepo') ? $('gitRepo').value : '';
    const repo = normalizeRepo(rawRepo);
    if ($('gitRepo') && repo && rawRepo.trim() !== repo && REPO_RE.test(repo)) {
      $('gitRepo').value = repo;
    }
    return { repo, rama: ($('gitBranch') ? $('gitBranch').value : '').trim() };
  }

  function expectedBaseBranch(rec, rama) {
    if (String(rama || '').toLowerCase().startsWith('hotfix/')) return 'main';
    if (rec && String(App.Workflow.claseOf(rec)).toLowerCase().startsWith('eme')) return 'main';
    return 'develop';
  }

  async function createRemoteBranch(rec, silentIfNoToken) {
    const { repo, rama } = readInputs();
    const err = repoError(repo) || branchError(rama);
    showErr(err);
    if (err) return false;

    const token = getToken();
    const base = expectedBaseBranch(rec, rama);
    if (!token) {
      if (!silentIfNoToken) {
        showMsg('warn',
          'Para crear la rama directo en GitHub ingresá tu Token GitHub arriba (o creala en local con):' +
          '<pre class="git-cmd">git fetch origin\ngit checkout -b ' + App.esc(rama) + ' origin/' + App.esc(base) + '\ngit push -u origin ' + App.esc(rama) + '</pre>');
      }
      return false;
    }

    showMsg('info', 'Creando rama «' + App.esc(rama) + '» desde «' + App.esc(base) + '» en GitHub…');
    try {
      const checkRes = await gh('/repos/' + repo + '/branches/' + rama.split('/').map(encodeURIComponent).join('/'));
      if (checkRes.ok) {
        showMsg('ok', 'La rama <code>' + App.esc(rama) + '</code> ya existe en GitHub. Podés hacer <code>git fetch</code> en local.');
        return true;
      }
      let baseRes = await gh('/repos/' + repo + '/git/ref/heads/' + encodeURIComponent(base));
      if (!baseRes.ok && base !== 'main') {
        baseRes = await gh('/repos/' + repo + '/git/ref/heads/main');
      }
      if (!baseRes.ok) {
        showMsg('', '');
        showErr('No se pudo leer la rama base en GitHub (' + baseRes.status + '). Revisá el repositorio o el token.');
        return false;
      }
      const baseData = await baseRes.json();
      const sha = baseData && baseData.object && baseData.object.sha;
      if (!sha) { showErr('No se encontró el commit base en GitHub.'); return false; }

      const createRes = await gh('/repos/' + repo + '/git/refs', {
        method: 'POST',
        body: { ref: 'refs/heads/' + rama, sha },
      });
      if (!createRes.ok) {
        const errJson = await createRes.json().catch(() => ({}));
        showMsg('', '');
        showErr('GitHub rechazó la creación (' + createRes.status + '): ' + (errJson.message || 'verificá permisos Contents: write del token.'));
        return false;
      }
      showMsg('ok', 'Rama <code>' + App.esc(rama) + '</code> creada en GitHub desde <code>' + App.esc(base) + '</code>. Ya podés ejecutar <code>git fetch</code> en local.');
      App.toastSuccess('Rama ' + rama + ' creada en el remoto de GitHub.');
      return true;
    } catch (e) {
      showMsg('', '');
      showErr(failed());
      return false;
    }
  }

  async function checkRepo() {
    const { repo } = readInputs();
    const err = repoError(repo);
    showErr(err); showMsg('', '');
    if (err) return;
    showMsg('info', 'Buscando repositorio en GitHub…');
    try {
      const res = await gh('/repos/' + repo);
      if (res.status === 404) {
        showMsg('', '');
        showErr('No se encontró el repositorio «' + repo + '» (o es privado y requiere token).');
        return;
      }
      if (!res.ok) { showMsg('', ''); showErr(networkProblem(res)); return; }
      const info = await res.json();
      const vis = info.private ? 'privado' : 'público';
      const def = info.default_branch || 'main';
      showMsg('ok', '✓ Repositorio encontrado: <a class="git-link" target="_blank" rel="noopener noreferrer" href="' +
        App.esc(info.html_url || ('https://github.com/' + repo)) + '"><b>' + App.esc(info.full_name || repo) + '</b></a> (' + vis + ', rama base <code>' + App.esc(def) + '</code>).');
    } catch (e) {
      showMsg('', ''); showErr(failed());
    }
  }

  async function loadBranches() {
    const { repo } = readInputs();
    const err = repoError(repo);
    showErr(err); showMsg('', '');
    if (err) return;
    showMsg('info', 'Consultando GitHub…');
    try {
      const res = await gh('/repos/' + repo + '/branches?per_page=100');
      if (res.status === 404) { showMsg('', ''); showErr('No se encontró el repositorio «' + repo + '» (o es privado).'); return; }
      if (!res.ok) { showMsg('', ''); showErr(networkProblem(res)); return; }
      const list = await res.json();
      const names = (Array.isArray(list) ? list : []).map((b) => b.name);
      if ($('gitBranchList')) {
        $('gitBranchList').innerHTML = names.map((n) => '<option value="' + App.esc(n) + '"></option>').join('');
      }
      const sel = $('gitBranchSelect');
      if (sel) {
        if (names.length) {
          sel.innerHTML =
            '<option value="">— Seleccionar rama de GitHub (' + names.length + ') —</option>' +
            names.map((n) => '<option value="' + App.esc(n) + '">' + App.esc(n) + '</option>').join('');
          const cur = ($('gitBranch') ? $('gitBranch').value : '').trim();
          sel.value = names.indexOf(cur) >= 0 ? cur : '';
          sel.hidden = false;
          sel.focus();
        } else {
          sel.innerHTML = '';
          sel.hidden = true;
        }
      }
      showMsg('ok', names.length
        ? names.length + (names.length === 1 ? ' rama cargada' : ' ramas cargadas') + ': seleccione una en el desplegable o escriba una rama nueva arriba.'
        : 'El repositorio no tiene ramas.');
    } catch (e) {
      showMsg('', ''); showErr(failed());
    }
  }

  async function verifyBranch(rec) {
    const { repo, rama } = readInputs();
    const err = repoError(repo) || branchError(rama);
    showErr(err); showMsg('', '');
    if (err) return;
    showMsg('info', 'Consultando GitHub…');
    try {
      const path = '/repos/' + repo + '/branches/' + rama.split('/').map(encodeURIComponent).join('/');
      const res = await gh(path);
      if (res.ok) {
        const b = await res.json();
        const sha = b && b.commit && b.commit.sha ? String(b.commit.sha).slice(0, 7) : '';
        showMsg('ok', 'La rama ya existe en GitHub' + (sha ? ' (último commit <code>' + App.esc(sha) + '</code>)' : '') + '. ' +
          '<a class="git-link" target="_blank" rel="noopener noreferrer" href="' + App.esc(branchUrl(repo, rama)) + '">Abrir en GitHub</a>');
        return;
      }
      if (res.status === 404) {
        const r2 = await gh('/repos/' + repo);
        if (r2.status === 404) { showMsg('', ''); showErr('No se encontró el repositorio «' + repo + '» (o es privado).'); return; }
        const base = (rec.datos && rec.datos.ramaDestino ? String(rec.datos.ramaDestino).split(' ')[0] : '') || 'main';
        showMsg('warn', 'La rama todavía no existe en GitHub. Créela con:' +
          '<pre class="git-cmd">git checkout -b ' + App.esc(rama) + ' ' + App.esc(base) + '\ngit push -u origin ' + App.esc(rama) + '</pre>');
        return;
      }
      showMsg('', ''); showErr(networkProblem(res));
    } catch (e) {
      showMsg('', ''); showErr(failed());
    }
  }

  /* ---------- Guardar ---------- */
  function save() {
    const id = App.Review.current();
    const rec = App.store.get(id);
    const mode = rec ? editMode(rec, App.user) : '';
    if (!rec || !mode) return;
    const { repo, rama } = readInputs();
    const err = repoError(repo) || branchError(rama);
    showErr(err);
    if (err) return;
    const prev = rec.git;
    const same = !!prev && prev.repositorio === repo && prev.rama === rama;
    const inicia = starts(rec, mode);
    if (same && !inicia) {
      App.toast('La rama de trabajo ya estaba guardada.', 'info');
      return;
    }
    const upd = App.store.update(id, (r) => {
      if (!same) {
        r.git = {
          repositorio: repo, rama,
          definidaPor: { usuario: App.user.usuario, nombre: App.user.name },
          fecha: new Date().toISOString(),
        };
        App.Workflow.log(r, App.Workflow.activity('rama', App.user, {
          repositorio: repo, rama, anterior: prev ? prev.rama : '',
        }));
      }
      if (inicia) {
        r.estado = 'En implementación';
        App.Workflow.log(r, App.Workflow.activity('estado', App.user, {
          de: 'Aprobada', a: 'En implementación', comentario: 'Implementación iniciada en la rama ' + rama + '.',
        }));
      }
    });
    if (!upd) return;
    if (inicia) {
      App.toastSuccess('Implementación iniciada en la rama ' + rama + '.');
      App.History.detail(upd);
    } else {
      App.Review.renderDetail(upd, App.user);
      App.toastSuccess('Rama de trabajo guardada: ' + rama + '.');
    }
  }

  /* Consulta de un Pull Request (API pública, solo lectura). */
  async function fetchPR(repo, numero) {
    try {
      const res = await gh('/repos/' + repo + '/pulls/' + numero);
      if (res.status === 404) return { error: 'No se encontró el Pull Request #' + numero + ' en «' + repo + '» (o el repositorio es privado).' };
      if (!res.ok) return { error: networkProblem(res) };
      const p = await res.json();
      return {
        pr: {
          titulo: p.title, estado: p.state, merged: !!p.merged,
          head: p.head && p.head.ref, base: p.base && p.base.ref,
          autor: p.user && p.user.login, url: p.html_url,
        },
      };
    } catch (e) {
      return { error: failed() };
    }
  }

  /* ---------- Inicio ---------- */
  function init() {
    $('detailSide').addEventListener('click', (e) => {
      const b = e.target.closest('[data-git]');
      if (!b) return;
      const act = b.getAttribute('data-git');
      const rec = App.store.get(App.Review.current());
      if (!rec) return;
      if (act === 'save') {
        if (getToken()) { createRemoteBranch(rec, true); }
        save();
      }
      else if (act === 'suggest') { $('gitBranch').value = suggest(rec); showErr(''); $('gitBranch').focus(); }
      else if (act === 'check-repo') checkRepo();
      else if (act === 'load') loadBranches();
      else if (act === 'verify') verifyBranch(rec);
      else if (act === 'create') createRemoteBranch(rec, false);
    });
    $('detailSide').addEventListener('input', (e) => {
      if (e.target.id === 'gitRepo' || e.target.id === 'gitBranch') showErr('');
      if (e.target.id === 'gitTokenInput') setToken(e.target.value);
    });
    $('detailSide').addEventListener('change', (e) => {
      if (e.target.id === 'gitBranchSelect' && e.target.value) {
        if ($('gitBranch')) {
          $('gitBranch').value = e.target.value;
          $('gitBranch').focus();
        }
        showErr('');
      }
    });
  }

  App.GitBranch = { init, cardHTML, suggest, branchError, repoError, branchUrl, fetchPR };
})();
