/* =====================================================================
   dashboard.js — Dashboard / Reportes BI interactivo (estilo Power BI).
   Sin dependencias externas:
     · 8 visualizaciones interactivas con tooltips flotantes.
     · Filtros multi-selección (checkboxes) + cross-filtering en 1 clic.
     · Normalización real contra Supabase (Baja/Bajo, múltiples devs por
       ticket incluyendo autor + implementador, nombres canónicos).
     · Banner discreto de estado de filtros con totales y % del universo.
     · Tabla gerencial auditable con paginación configurable.
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});
  const $ = App.byId;
  const W = () => App.Workflow;

  let activeUser = null;
  let currentPage = 1;
  let pageSize = 5;
  let lastFilteredList = [];
  let devNameToUser = {};
  let comNameToUser = {};
  let timelineMode = 'impl'; // 'impl' (fecha de implementación) | 'creada' (fecha de creación)

  const DEV_PALETTE = [
    '#2563eb',
    '#0d9488',
    '#7c3aed',
    '#ea580c',
    '#db2777',
    '#0284c7',
    '#16a34a',
    '#ca8a04',
  ];

  /* Estado de filtros multi-selección (arrays vacíos = todos) */
  const msState = {
    dev: [],
    comite: [],
    clase: [],
    tipo: [],
    situacion: [],
    prioridad: [],
    riesgo: [],
    ambiente: [],
    estado: [],
    semver: [],
    auditoria: [],
  };

  const AUDIT_SERIES = [
    { key: 'gobierno', label: 'Gobierno CCB', color: '#2563eb' },
    { key: 'ejecucion', label: 'Ejecución Dev', color: '#7c3aed' },
    { key: 'cierre', label: 'Cierre y PR', color: '#16a34a' },
    { key: 'retrabajo', label: 'Retrabajo y Rechazos', color: '#dc2626' },
    { key: 'ingreso', label: 'Ingreso y Seguimiento', color: '#0d9488' },
  ];
  const AUDIT_LABELS = AUDIT_SERIES.reduce((acc, s) => { acc[s.key] = s.label; return acc; }, {});

  const MS_LABELS = {
    dev: { def: 'Todos los desarrolladores', container: 'dashFilterDev', details: 'ms-dev', title: 'Desarrollador' },
    comite: { def: 'Todo el comité', container: 'dashFilterComite', details: 'ms-comite', title: 'Comité CCB' },
    clase: { def: 'Todas las clases', container: 'dashFilterClase', details: 'ms-clase', title: 'Clase' },
    tipo: { def: 'Todos los tipos', container: 'dashFilterTipo', details: 'ms-tipo', title: 'Tipo' },
    situacion: { def: 'Todos los estados', container: 'dashFilterSituacion', details: 'ms-situacion', title: 'Situación' },
    prioridad: { def: 'Todas las prioridades', container: 'dashFilterPrioridad', details: 'ms-prioridad', title: 'Prioridad' },
    riesgo: { def: 'Todos los riesgos', container: 'dashFilterRiesgo', details: 'ms-riesgo', title: 'Riesgo' },
    ambiente: { def: 'Todos los ambientes', container: 'dashFilterAmbiente', details: 'ms-ambiente', title: 'Ambiente' },
  };
  let msOptionLabels = {};

  /* ---------- Extractores reales y normalizados ---------- */
  function canonicalUserName(usuario, fallback) {
    if (!usuario) return fallback || '';
    if (App.store && typeof App.store.allUsers === 'function') {
      const found = App.store.allUsers().find((u) => u.user === usuario);
      if (found && found.name) return found.name;
    }
    return fallback || usuario;
  }

  function isDevUser(usuario) {
    if (!usuario || !App.store || typeof App.store.allUsers !== 'function') return false;
    const found = App.store.allUsers().find((u) => u.user === usuario);
    return !!found && found.role === 'desarrollador';
  }

  function getClase(rec) {
    const c = W().claseOf(rec);
    if (!c) return 'Sin clasificar';
    const low = String(c).toLowerCase();
    if (low.startsWith('eme')) return 'Emergencia';
    if (low.startsWith('est')) return 'Estándar';
    if (low.startsWith('nor')) return 'Normal';
    return c;
  }

  function getSituation(rec) {
    const est = W().normalize(rec.estado);
    if (est === 'Implementada') return 'finalizado';
    if (est === 'Rechazada') return 'rechazado';
    return 'proceso';
  }

  /* Devuelve TODOS los desarrolladores involucrados (implementador + autor desarrollador) */
  function getDevActors(rec) {
    const map = {};
    const add = (u) => {
      if (u && u.usuario && u.usuario !== 'publico') {
        map[u.usuario] = canonicalUserName(u.usuario, u.nombre);
      }
    };
    if (rec.implementador && rec.implementador.usuario) add(rec.implementador);
    if (rec.autor && rec.autor.usuario && (rec.autor.rol === 'desarrollador' || isDevUser(rec.autor.usuario))) {
      add(rec.autor);
    }
    if (Array.isArray(rec.actividad)) {
      rec.actividad.forEach((a) => {
        if (a && a.rol === 'desarrollador' && a.usuario) {
          map[a.usuario] = canonicalUserName(a.usuario, a.nombre);
        }
      });
    }
    return Object.keys(map).map((k) => ({ usuario: k, nombre: map[k] }));
  }

  function getDevActor(rec) {
    const list = getDevActors(rec);
    return list.length ? list[0] : null;
  }

  function getCommitteeActors(rec) {
    const map = {};
    const add = (u) => {
      if (u && u.usuario) map[u.usuario] = canonicalUserName(u.usuario, u.nombre);
    };
    add(rec.asignado);
    add(rec.revisor);
    if (rec.revision && rec.revision.por) add(rec.revision.por);
    if (Array.isArray(rec.votos)) {
      rec.votos.forEach((v) => {
        if (v && v.usuario) map[v.usuario] = canonicalUserName(v.usuario, v.nombre);
      });
    }
    if (Array.isArray(rec.actividad)) {
      rec.actividad.forEach((a) => {
        if (a && a.rol === 'comite' && a.usuario) {
          map[a.usuario] = canonicalUserName(a.usuario, a.nombre);
        }
      });
    }
    return Object.keys(map).map((k) => ({ usuario: k, nombre: map[k] }));
  }

  /* Normaliza Baja/Bajo, Media/Medio, Alta/Alto */
  function getRiesgo(rec) {
    const raw = (rec.datos && rec.datos.riesgo ? String(rec.datos.riesgo) : '').trim().toLowerCase();
    if (!raw) return '';
    if (raw.startsWith('alt')) return 'Alto';
    if (raw.startsWith('med')) return 'Medio';
    if (raw.startsWith('baj')) return 'Bajo';
    return rec.datos.riesgo;
  }

  const getAmbiente = (rec) => (rec.datos && rec.datos.ambiente ? String(rec.datos.ambiente).trim() : '');

  function dateOnly(iso) {
    if (!iso) return '';
    return String(iso).slice(0, 10);
  }

  function getImplementedDate(rec) {
    if (getSituation(rec) !== 'finalizado') return '';
    if (Array.isArray(rec.actividad)) {
      const closeEv = rec.actividad
        .slice()
        .reverse()
        .find((a) => a && a.tipo === 'estado' && a.a === 'Implementada' && a.fecha);
      if (closeEv) return dateOnly(closeEv.fecha);
    }
    return dateOnly(rec.actualizada) || dateOnly(rec.creada);
  }

  function getTimelineDate(rec) {
    return timelineMode === 'impl' ? getImplementedDate(rec) : dateOnly(rec.creada);
  }

  function classifyAuditEvent(ev) {
    if (!ev || !ev.tipo) return null;
    if (
      ev.tipo === 'edicion' ||
      (ev.tipo === 'estado' && (ev.a === 'Cambios solicitados' || ev.a === 'Rechazada')) ||
      (ev.tipo === 'voto' && ev.voto && String(ev.voto).toLowerCase() !== 'aprobar')
    ) {
      return 'retrabajo';
    }
    if (ev.tipo === 'revision' || (ev.tipo === 'estado' && ev.a === 'Implementada')) {
      return 'cierre';
    }
    if (
      ev.tipo === 'implementador' ||
      ev.tipo === 'rama' ||
      ev.tipo === 'avance' ||
      (ev.tipo === 'estado' && (ev.a === 'En implementación' || ev.a === 'Revisión de PR'))
    ) {
      return 'ejecucion';
    }
    if (
      ev.tipo === 'voto' ||
      ev.tipo === 'asignacion' ||
      (ev.tipo === 'estado' && (ev.a === 'En revisión' || ev.a === 'Aprobada'))
    ) {
      return 'gobierno';
    }
    return 'ingreso';
  }

  function getRecordAuditKeys(rec) {
    const set = {};
    if (Array.isArray(rec.actividad)) {
      rec.actividad.forEach((ev) => {
        const k = classifyAuditEvent(ev);
        if (k) set[k] = true;
      });
    }
    return Object.keys(set);
  }

  function getSemverType(rec) {
    const vt = rec.revision && rec.revision.version && rec.revision.version.tipo ? rec.revision.version.tipo : '';
    return vt === 'Major' || vt === 'Minor' || vt === 'Patch' ? vt : 'Sin versión';
  }

  function fmtPct(n, total) {
    if (!total) return '0%';
    const raw = (n / total) * 100;
    return (Number.isInteger(raw) ? raw.toFixed(0) : raw.toFixed(1)) + '%';
  }

  /* ---------- Render de Filtros Multi-Selección ---------- */
  function renderMultiSelect(key, options) {
    const cfg = MS_LABELS[key];
    const panel = $(cfg.container);
    const det = $(cfg.details);
    if (!panel || !det) return;

    msOptionLabels[key] = {};
    options.forEach((o) => { msOptionLabels[key][o.value] = o.label; });

    const validSet = new Set(options.map((o) => o.value));
    msState[key] = msState[key].filter((v) => validSet.has(v));
    const sel = msState[key];

    const noneActive = sel.length === 0;
    panel.innerHTML =
      '<button type="button" class="dash-ms-none' + (noneActive ? ' is-checked' : '') + '" data-ms-clear="' + App.esc(key) + '">Ninguno (sin filtro)</button>' +
      options
        .map((o) => {
          const checked = sel.indexOf(o.value) >= 0;
          return (
            '<label class="dash-ms-opt' + (checked ? ' is-checked' : '') + '">' +
              '<input type="checkbox" data-ms-key="' + App.esc(key) + '" value="' + App.esc(o.value) + '"' + (checked ? ' checked' : '') + ' />' +
              '<span>' + App.esc(o.label) + '</span>' +
            '</label>'
          );
        })
        .join('');

    const sum = det.querySelector('summary');
    if (sum) {
      if (sel.length === 0) {
        sum.textContent = cfg.def;
        det.classList.remove('has-selection');
      } else if (sel.length === 1) {
        sum.textContent = msOptionLabels[key][sel[0]] || sel[0];
        det.classList.add('has-selection');
      } else {
        sum.textContent = sel.length + ' seleccionados';
        det.classList.add('has-selection');
      }
    }
  }

  function populateSelects(list) {
    devNameToUser = {};
    comNameToUser = {};

    const devMap = {};
    if (App.store && typeof App.store.developers === 'function') {
      App.store.developers().forEach((d) => { devMap[d.usuario] = d.nombre; });
    }
    list.forEach((r) => {
      getDevActors(r).forEach((d) => { devMap[d.usuario] = d.nombre; });
    });
    Object.keys(devMap).forEach((u) => { devNameToUser[devMap[u]] = u; });
    const devOpts = [{ value: 'sin', label: 'Sin desarrollador asignado' }].concat(
      Object.keys(devMap)
        .sort((a, b) => devMap[a].localeCompare(devMap[b]))
        .map((k) => ({ value: k, label: devMap[k] }))
    );
    renderMultiSelect('dev', devOpts);

    const comMap = {};
    if (App.store && typeof App.store.committeeMembers === 'function') {
      App.store.committeeMembers().forEach((c) => { comMap[c.usuario] = c.nombre; });
    }
    list.forEach((r) => {
      getCommitteeActors(r).forEach((c) => { comMap[c.usuario] = c.nombre; });
    });
    Object.keys(comMap).forEach((u) => { comNameToUser[comMap[u]] = u; });
    const comOpts = [{ value: 'sin', label: 'Sin intervención del comité' }].concat(
      Object.keys(comMap)
        .sort((a, b) => comMap[a].localeCompare(comMap[b]))
        .map((k) => ({ value: k, label: comMap[k] }))
    );
    renderMultiSelect('comite', comOpts);

    renderMultiSelect('clase', [
      { value: 'Normal', label: 'Normal' },
      { value: 'Estándar', label: 'Estándar' },
      { value: 'Emergencia', label: 'Emergencia' },
      { value: 'Sin clasificar', label: 'Sin clasificar' },
    ]);
    renderMultiSelect('tipo', [
      { value: 'tecnica', label: 'Técnica (CR)' },
      { value: 'usuario', label: 'Usuario (RFC)' },
    ]);
    renderMultiSelect('situacion', [
      { value: 'finalizado', label: 'Finalizados (Implementada)' },
      { value: 'proceso', label: 'En proceso / Sin finalizar' },
      { value: 'rechazado', label: 'Rechazados' },
    ]);
    renderMultiSelect('prioridad', [
      { value: 'Crítica', label: 'Crítica' },
      { value: 'Alta', label: 'Alta' },
      { value: 'Media', label: 'Media' },
      { value: 'Baja', label: 'Baja' },
    ]);
    const riesgoOpts = [
      { value: 'Alto', label: 'Alto' },
      { value: 'Medio', label: 'Medio' },
      { value: 'Bajo', label: 'Bajo' },
    ];
    if (list.some((r) => !getRiesgo(r))) {
      riesgoOpts.push({ value: 'Sin definir', label: 'Sin definir' });
    }
    renderMultiSelect('riesgo', riesgoOpts);

    const ambs = Array.from(new Set(list.map(getAmbiente).filter(Boolean))).sort();
    renderMultiSelect('ambiente', ambs.map((a) => ({ value: a, label: a })));
  }

  /* ---------- Lectura y aplicación de filtros ---------- */
  function normTxt(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function readFilters() {
    const val = (id, def) => ($(id) ? $(id).value : def);
    return {
      query: val('dashSearch', ''),
      dev: msState.dev.slice(),
      comite: msState.comite.slice(),
      clase: msState.clase.slice(),
      tipo: msState.tipo.slice(),
      situacion: msState.situacion.slice(),
      prioridad: msState.prioridad.slice(),
      riesgo: msState.riesgo.slice(),
      ambiente: msState.ambiente.slice(),
      estado: msState.estado.slice(),
      semver: msState.semver.slice(),
      auditoria: msState.auditoria.slice(),
      from: val('dashDateFrom', ''),
      to: val('dashDateTo', ''),
    };
  }

  function filterRecords(list, f) {
    const tokens = normTxt(f.query).split(/\s+/).filter(Boolean);
    return list.filter((r) => {
      if (tokens.length) {
        const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(r) : '';
        const devs = getDevActors(r).map((d) => d.nombre).join(' ');
        const corpus = normTxt([
          r.id,
          r.titulo,
          getClase(r),
          r.estado,
          r.prioridad,
          sol,
          r.autor && r.autor.nombre,
          devs,
          getRiesgo(r),
          getAmbiente(r),
        ].join(' '));
        if (!tokens.every((t) => corpus.includes(t))) return false;
      }
      if (f.dev.length) {
        const devs = getDevActors(r);
        const ok = f.dev.some((sel) => (sel === 'sin' ? devs.length === 0 : devs.some((d) => d.usuario === sel)));
        if (!ok) return false;
      }
      if (f.comite.length) {
        const actors = getCommitteeActors(r);
        const ok = f.comite.some((sel) => (sel === 'sin' ? actors.length === 0 : actors.some((c) => c.usuario === sel)));
        if (!ok) return false;
      }
      if (f.clase.length && f.clase.indexOf(getClase(r)) < 0) return false;
      if (f.tipo.length && f.tipo.indexOf(r.tipo) < 0) return false;
      if (f.situacion.length && f.situacion.indexOf(getSituation(r)) < 0) return false;
      if (f.prioridad.length && f.prioridad.indexOf(r.prioridad || 'Media') < 0) return false;
      if (f.riesgo.length) {
        const rgVal = getRiesgo(r) || 'Sin definir';
        if (f.riesgo.indexOf(rgVal) < 0) return false;
      }
      if (f.ambiente.length && f.ambiente.indexOf(getAmbiente(r)) < 0) return false;
      if (f.estado && f.estado.length && f.estado.indexOf(W().normalize(r.estado)) < 0) return false;
      if (f.semver && f.semver.length) {
        const vt = getSemverType(r);
        if (f.semver.indexOf(vt) < 0) return false;
      }
      if (f.auditoria && f.auditoria.length) {
        const keys = getRecordAuditKeys(r);
        const ok = f.auditoria.some((k) => keys.indexOf(k) >= 0);
        if (!ok) return false;
      }

      const d = getTimelineDate(r);
      if (f.from && (!d || d < f.from)) return false;
      if (f.to && (!d || d > f.to)) return false;
      return true;
    });
  }

  /* ---------- Cálculo de KPIs y agregaciones ---------- */
  function computeMetrics(list, activeFilters) {
    const total = list.length;
    const fDev = (activeFilters && Array.isArray(activeFilters.dev)) ? activeFilters.dev : [];
    const fCom = (activeFilters && Array.isArray(activeFilters.comite)) ? activeFilters.comite : [];
    const byClase = { Normal: 0, 'Estándar': 0, Emergencia: 0, 'Sin clasificar': 0 };
    const bySituation = { proceso: 0, finalizado: 0, rechazado: 0 };
    const byEstado = {};
    const byEstadoMeta = {};
    const byPrioridad = { 'Crítica': 0, Alta: 0, Media: 0, Baja: 0 };
    const byRiesgo = { Alto: 0, Medio: 0, Bajo: 0 };
    const bySemver = { Major: 0, Minor: 0, Patch: 0, 'Sin versión': 0 };
    const byPrioSemver = {};
    const byDev = {};
    const byDevSit = {};
    const byComite = {};
    const byTipo = { tecnica: 0, usuario: 0 };
    const byDate = {};
    const byDateSit = {};
    const byDateDev = {};
    const byDateAudit = {};
    let timelineTotal = 0;
    const matrixPrioRiesgo = {};
    let emergenciaActivos = 0;
    let leadSumHours = 0;
    let leadCount = 0;
    let versionedTotal = 0;

    W().STATES.forEach((s) => {
      byEstado[s.id] = 0;
      byEstadoMeta[s.id] = { count: 0, evSum: 0, hrsSum: 0, hrsCnt: 0 };
    });
    ['Crítica', 'Alta', 'Media', 'Baja'].forEach((p) => {
      matrixPrioRiesgo[p] = { Alto: 0, Medio: 0, Bajo: 0, 'Sin definir': 0 };
      byPrioSemver[p] = { Major: 0, Minor: 0, Patch: 0, 'Sin versión': 0, total: 0 };
    });

    list.forEach((r) => {
      const clase = getClase(r);
      byClase[clase] = (byClase[clase] || 0) + 1;

      const sit = getSituation(r);
      bySituation[sit] += 1;
      if (clase === 'Emergencia' && sit === 'proceso') emergenciaActivos += 1;

      const est = W().normalize(r.estado);
      byEstado[est] = (byEstado[est] || 0) + 1;
      if (!byEstadoMeta[est]) byEstadoMeta[est] = { count: 0, evSum: 0, hrsSum: 0, hrsCnt: 0 };
      byEstadoMeta[est].count += 1;
      byEstadoMeta[est].evSum += Array.isArray(r.actividad) ? r.actividad.length : 0;
      if (r.creada) {
        const sMs = Date.parse(r.creada);
        const eMs = Date.parse(r.actualizada || r.creada);
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
          byEstadoMeta[est].hrsSum += (eMs - sMs) / 3600000;
          byEstadoMeta[est].hrsCnt += 1;
        }
      }

      if (r.tipo === 'tecnica') byTipo.tecnica += 1;
      else byTipo.usuario += 1;

      const pr = r.prioridad || 'Media';
      if (Object.prototype.hasOwnProperty.call(byPrioridad, pr)) byPrioridad[pr] += 1;

      const rg = getRiesgo(r);
      if (Object.prototype.hasOwnProperty.call(byRiesgo, rg)) byRiesgo[rg] += 1;

      if (matrixPrioRiesgo[pr]) {
        const rgKey = Object.prototype.hasOwnProperty.call(byRiesgo, rg) ? rg : 'Sin definir';
        matrixPrioRiesgo[pr][rgKey] += 1;
      }

      const sitDay = dateOnly(r.creada) || 'Sin fecha';
      if (!byDateSit[sitDay]) byDateSit[sitDay] = { finalizado: 0, proceso: 0, rechazado: 0 };
      byDateSit[sitDay][sit] += 1;

      const day = getTimelineDate(r);
      if (day) {
        byDate[day] = (byDate[day] || 0) + 1;
        timelineTotal += 1;
        if (!byDateDev[day]) byDateDev[day] = {};
        const tDevs = getDevActors(r);
        if (tDevs.length === 0) {
          if (!fDev.length || fDev.indexOf('sin') >= 0) {
            if (!byDateDev[day]['Sin asignar']) byDateDev[day]['Sin asignar'] = [];
            byDateDev[day]['Sin asignar'].push(r.id);
          }
        } else {
          tDevs.forEach((dObj) => {
            if (!fDev.length || fDev.indexOf(dObj.usuario) >= 0) {
              if (!byDateDev[day][dObj.nombre]) byDateDev[day][dObj.nombre] = [];
              byDateDev[day][dObj.nombre].push(r.id);
            }
          });
        }
      }

      const sv = getSemverType(r);
      bySemver[sv] = (bySemver[sv] || 0) + 1;
      if (sv !== 'Sin versión') versionedTotal += 1;
      if (byPrioSemver[pr]) {
        byPrioSemver[pr][sv] = (byPrioSemver[pr][sv] || 0) + 1;
        byPrioSemver[pr].total += 1;
      }

      if (Array.isArray(r.actividad)) {
        r.actividad.forEach((ev) => {
          const ak = classifyAuditEvent(ev);
          const aday = dateOnly(ev.fecha) || dateOnly(r.creada);
          if (!ak || !aday) return;
          if (!byDateAudit[aday]) byDateAudit[aday] = {};
          if (!byDateAudit[aday][ak]) byDateAudit[aday][ak] = { count: 0, tickets: {} };
          byDateAudit[aday][ak].count += 1;
          byDateAudit[aday][ak].tickets[r.id] = true;
        });
      }

      if (sit === 'finalizado' && r.creada) {
        const startMs = Date.parse(r.creada);
        let endIso = r.actualizada || '';
        if (Array.isArray(r.actividad)) {
          const closeEv = r.actividad.slice().reverse().find((a) => a && a.tipo === 'estado' && a.a === 'Implementada' && a.fecha);
          if (closeEv) endIso = closeEv.fecha;
        }
        const endMs = Date.parse(endIso);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          leadSumHours += (endMs - startMs) / 3600000;
          leadCount += 1;
        }
      }

      const devs = getDevActors(r);
      const addDevStat = (devName) => {
        byDev[devName] = (byDev[devName] || 0) + 1;
        if (!byDevSit[devName]) byDevSit[devName] = { finalizado: 0, proceso: 0, rechazado: 0, total: 0 };
        byDevSit[devName][sit] += 1;
        byDevSit[devName].total += 1;
      };
      if (devs.length === 0) {
        if (!fDev.length || fDev.indexOf('sin') >= 0) {
          addDevStat('Sin asignar');
        }
      } else {
        devs.forEach((d) => {
          if (!fDev.length || fDev.indexOf(d.usuario) >= 0) {
            addDevStat(d.nombre);
          }
        });
      }

      const coms = getCommitteeActors(r);
      if (coms.length === 0) {
        if (!fCom.length || fCom.indexOf('sin') >= 0) {
          byComite['Sin intervención'] = (byComite['Sin intervención'] || 0) + 1;
        }
      } else {
        coms.forEach((c) => {
          if (!fCom.length || fCom.indexOf(c.usuario) >= 0) {
            byComite[c.nombre] = (byComite[c.nombre] || 0) + 1;
          }
        });
      }
    });

    const pct = (n) => (total ? Math.round((n / total) * 100) : 0);

    const avgLeadHours = leadCount ? leadSumHours / leadCount : null;
    const avgLeadText = avgLeadHours == null
      ? '—'
      : avgLeadHours >= 24
        ? (avgLeadHours / 24).toFixed(1) + ' d'
        : avgLeadHours >= 1
          ? avgLeadHours.toFixed(1) + ' h'
          : Math.max(1, Math.round(avgLeadHours * 60)) + ' min';

    return {
      total,
      byClase,
      bySituation,
      byEstado,
      byEstadoMeta,
      byPrioridad,
      byRiesgo,
      bySemver,
      byPrioSemver,
      versionedTotal,
      byDev,
      byDevSit,
      byComite,
      byTipo,
      byDate,
      byDateSit,
      byDateDev,
      byDateAudit,
      timelineTotal,
      matrixPrioRiesgo,
      emergenciaActivos,
      avgLeadText,
      pct,
    };
  }

  /* ---------- Banner discreto de estado de filtros ---------- */
  function renderFilterStatus(all, filtered, filters, m) {
    const box = $('dashFilterStatus');
    if (!box) return;

    const parts = [];
    if (filters.query && filters.query.trim()) parts.push('Búsqueda: «' + filters.query.trim() + '»');
    Object.keys(MS_LABELS).forEach((k) => {
      if (filters[k] && filters[k].length) {
        const names = filters[k].map((v) => (msOptionLabels[k] && msOptionLabels[k][v]) || v).join(', ');
        parts.push(MS_LABELS[k].title + ': ' + names);
      }
    });
    if (filters.estado && filters.estado.length) parts.push('Estado: ' + filters.estado.join(', '));
    if (filters.semver && filters.semver.length) parts.push('Versión: ' + filters.semver.join(', '));
    if (filters.auditoria && filters.auditoria.length) {
      parts.push('Auditoría: ' + filters.auditoria.map((k) => AUDIT_LABELS[k] || k).join(', '));
    }
    const dModeLbl = timelineMode === 'impl' ? 'Impl.' : 'Creación';
    if (filters.from && filters.to && filters.from === filters.to) parts.push('Fecha (' + dModeLbl + '): ' + filters.from);
    else {
      if (filters.from) parts.push('Desde (' + dModeLbl + '): ' + filters.from);
      if (filters.to) parts.push('Hasta (' + dModeLbl + '): ' + filters.to);
    }

    const totalAll = all.length;
    const shareOfAll = fmtPct(filtered.length, totalAll);
    const donePct = fmtPct(m.bySituation.finalizado, m.total);

    if (!parts.length) {
      box.classList.remove('has-filters');
      box.innerHTML =
        '<span class="dfs-icon" aria-hidden="true">✓</span>' +
        '<span class="dfs-text"><b>Estado activo:</b> ' + totalAll + (totalAll === 1 ? ' cambio total' : ' cambios totales') +
        ' (100%) · Finalizados: <b>' + m.bySituation.finalizado + ' (' + donePct + ')</b> · En proceso: <b>' + m.bySituation.proceso + '</b>' +
        ' · Emergencias: <b>' + m.byClase.Emergencia + '</b></span>';
      return;
    }

    box.classList.add('has-filters');
    box.innerHTML =
      '<span class="dfs-icon" aria-hidden="true">⚑</span>' +
      '<span class="dfs-text"><b>Filtrado por:</b> ' + parts.map((p) => '<span class="dfs-chip">' + App.esc(p) + '</span>').join(' ') +
      ' <span class="dfs-sep">|</span> Resultado: <b>' + filtered.length + ' de ' + totalAll + ' cambios (' + shareOfAll + ' del total)</b>' +
      ' · Finalizados: <b>' + m.bySituation.finalizado + ' (' + donePct + ')</b> · En proceso: <b>' + m.bySituation.proceso + '</b></span>';
  }

  /* ---------- Render de Gráfico de Dispersión (Cambios por estado del flujo) ---------- */
  function renderStateScatterSVG(byEstado, byEstadoMeta, total, activeStates) {
    const stateColors = {
      Recibida: '#64748b',
      'En revisión': '#2563eb',
      'Cambios solicitados': '#d97706',
      Aprobada: '#0284c7',
      'En implementación': '#7c3aed',
      'Revisión de PR': '#4f46e5',
      Implementada: '#16a34a',
      Rechazada: '#dc2626',
    };
    const twoLine = {
      Recibida: ['Recibida'],
      'En revisión': ['En', 'revisión'],
      'Cambios solicitados': ['Cambios', 'solicitados'],
      Aprobada: ['Aprobada'],
      'En implementación': ['En', 'implem.'],
      'Revisión de PR': ['Revisión', 'de PR'],
      Implementada: ['Implementada'],
      Rechazada: ['Rechazada'],
    };

    const states = W().STATES.map((s) => ({
      id: s.id,
      value: byEstado[s.id] || 0,
      meta: (byEstadoMeta && byEstadoMeta[s.id]) || { count: 0, evSum: 0, hrsSum: 0, hrsCnt: 0 },
      color: stateColors[s.id] || '#2563eb',
    }));

    const maxY = Math.max(1, states.reduce((m, s) => Math.max(m, s.value), 0));
    const W_SVG = 460;
    const H_SVG = 196;
    const padL = 30;
    const padR = 24;
    const padT = 34;
    const padB = 40;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const slotW = plotW / states.length;
    const xOf = (i) => padL + slotW * i + slotW / 2;
    const yOf = (v) => padT + plotH - (v / maxY) * plotH;

    const gridTicks = [0, Math.round(maxY / 2), maxY].filter((v, i, a) => a.indexOf(v) === i);
    const gridHtml = gridTicks
      .map((tv) => {
        const y = yOf(tv).toFixed(1);
        return (
          '<line x1="' + padL + '" y1="' + y + '" x2="' + (W_SVG - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 6) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="end" class="dash-svg-axis">' + tv + '</text>'
        );
      })
      .join('');

    let dropsHtml = '';
    let bubblesHtml = '';
    let labelsHtml = '';
    const baseY = yOf(0);

    states.forEach((st, idx) => {
      const cx = xOf(idx);
      const cy = yOf(st.value);
      const pctNum = total ? (st.value / total) * 100 : 0;
      const pctTxt = fmtPct(st.value, total);
      const isAct = activeStates.indexOf(st.id) >= 0;

      // Tooltip con métricas reales de actividad y tiempo
      let extra = '';
      if (st.value > 0 && st.meta) {
        const avgEv = (st.meta.evSum / st.value).toFixed(1);
        let avgTime = '—';
        if (st.meta.hrsCnt > 0) {
          const hrs = st.meta.hrsSum / st.meta.hrsCnt;
          avgTime = hrs >= 24 ? (hrs / 24).toFixed(1) + ' d' : hrs >= 1 ? hrs.toFixed(1) + ' h' : Math.max(1, Math.round(hrs * 60)) + ' min';
        }
        extra = 'Prom. eventos: ' + avgEv + ' · Ciclo prom: ' + avgTime;
      }

      const tipAttrs =
        ' data-f-key="estado" data-f-val="' + App.esc(st.id) + '"' +
        ' data-tip-title="Estado: ' + App.esc(st.id) + '"' +
        ' data-tip-val="' + st.value + '" data-tip-pct="' + pctTxt + '" data-tip-total="' + total + '"' +
        (extra ? ' data-tip-extra="' + App.esc(extra) + '"' : '');

      if (st.value > 0) {
        const r = 9 + (pctNum / 100) * 10; // 9px a 19px proporcional al %
        dropsHtml +=
          '<line x1="' + cx.toFixed(1) + '" y1="' + (cy + r).toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + baseY.toFixed(1) + '" stroke="' + st.color + '" stroke-opacity="0.35" stroke-dasharray="3 3" stroke-width="1.4" />';

        // Halo suave + burbuja principal
        bubblesHtml +=
          '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + (r + 4).toFixed(1) + '" fill="' + st.color + '" fill-opacity="' + (isAct ? '0.26' : '0.14') + '" />' +
          '<circle class="dash-scatter-dot is-clickable' + (isAct ? ' is-active' : '') + '" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="' + st.color + '" stroke="#fff" stroke-width="1.8"' + tipAttrs + ' />';

        // Rótulo directo encima de la burbuja: cantidad y %
        const lblY = Math.max(13, cy - r - 7);
        bubblesHtml +=
          '<text x="' + cx.toFixed(1) + '" y="' + lblY.toFixed(1) + '" text-anchor="middle" class="dash-scatter-lbl" fill="' + st.color + '">' +
            st.value + ' (' + pctTxt + ')' +
          '</text>';
      } else {
        bubblesHtml +=
          '<circle class="dash-scatter-zero is-clickable' + (isAct ? ' is-active' : '') + '" cx="' + cx.toFixed(1) + '" cy="' + baseY.toFixed(1) + '" r="4.2" fill="#ffffff" stroke="' + (isAct ? st.color : '#cbd5e1') + '" stroke-width="1.8"' + tipAttrs + ' />' +
          '<text x="' + cx.toFixed(1) + '" y="' + (baseY - 8).toFixed(1) + '" text-anchor="middle" class="dash-scatter-ztxt">0</text>';
      }

      // Nombre del estado en eje X (1 o 2 líneas, negrita si tiene cambios)
      const lines = twoLine[st.id] || [st.id];
      const cls = 'dash-scatter-xaxis is-clickable' + (st.value > 0 ? ' has-val' : '') + (isAct ? ' is-active' : '');
      labelsHtml +=
        '<text x="' + cx.toFixed(1) + '" y="' + (baseY + 15).toFixed(1) + '" text-anchor="middle" class="' + cls + '"' + tipAttrs + '>' +
          lines.map((ln, li) => '<tspan x="' + cx.toFixed(1) + '" dy="' + (li === 0 ? '0' : '11') + '">' + App.esc(ln) + '</tspan>').join('') +
        '</text>';
    });

    // Banda inferior compacta con chips clicables de los estados con registros (y cualquier estado activo)
    const chips = states
      .filter((s) => s.value > 0 || activeStates.indexOf(s.id) >= 0)
      .map((s) => {
        const p = fmtPct(s.value, total);
        const isAct = activeStates.indexOf(s.id) >= 0;
        return (
          '<span class="dash-grp-leg-item is-clickable' + (isAct ? ' is-active' : '') + '" ' +
          'data-f-key="estado" data-f-val="' + App.esc(s.id) + '" ' +
          'data-tip-title="Estado: ' + App.esc(s.id) + '" data-tip-val="' + s.value + '" data-tip-pct="' + p + '" data-tip-total="' + total + '">' +
            '<span class="dash-dot" style="background:' + s.color + '"></span>' +
            '<span>' + App.esc(s.id) + '</span>' +
            '<b>' + s.value + ' <small>(' + p + ')</small></b>' +
          '</span>'
        );
      })
      .join('');

    return (
      '<div class="dash-area-wrap">' +
        '<div class="dash-combo-scroll">' +
          '<svg class="dash-scatter-svg" viewBox="0 0 ' + W_SVG + ' ' + H_SVG + '" role="img" aria-label="Gráfico de dispersión de cambios por estado del flujo">' +
            gridHtml + dropsHtml + bubblesHtml + labelsHtml +
          '</svg>' +
        '</div>' +
        (chips ? '<div class="dash-grp-legend">' + chips + '</div>' : '') +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico de Cintas (Ribbon Chart de Auditoría SCM) ---------- */
  function renderAuditRibbonSVG(byDateAudit, activeAudit) {
    const days = Object.keys(byDateAudit).sort();
    if (!days.length) {
      return '<p class="side-note" style="margin:6px 0">No hay eventos de auditoría registrados para el filtro actual.</p>';
    }

    const seriesTotals = {};
    const seriesTickets = {};
    AUDIT_SERIES.forEach((s) => { seriesTotals[s.key] = 0; seriesTickets[s.key] = {}; });

    let maxDayTotal = 1;
    const dayInfo = days.map((d) => {
      const bucket = byDateAudit[d] || {};
      let dayTotal = 0;
      const entries = AUDIT_SERIES.map((s) => {
        const cell = bucket[s.key] || { count: 0, tickets: {} };
        const tIds = Object.keys(cell.tickets);
        dayTotal += cell.count;
        seriesTotals[s.key] += cell.count;
        tIds.forEach((id) => { seriesTickets[s.key][id] = true; });
        return { key: s.key, label: s.label, color: s.color, count: cell.count, tickets: tIds };
      });
      if (dayTotal > maxDayTotal) maxDayTotal = dayTotal;

      const ranked = entries.slice().sort((a, b) => b.count - a.count || AUDIT_SERIES.findIndex((x) => x.key === a.key) - AUDIT_SERIES.findIndex((x) => x.key === b.key));
      const rankMap = {};
      ranked.forEach((e, idx) => { rankMap[e.key] = e.count > 0 ? idx + 1 : null; });

      return { date: d, label: d.length === 10 ? d.slice(8, 10) + '/' + d.slice(5, 7) : d, total: dayTotal, ranked, rankMap };
    });

    const grandTotal = Object.keys(seriesTotals).reduce((acc, k) => acc + seriesTotals[k], 0);
    if (grandTotal === 0) {
      return '<p class="side-note" style="margin:6px 0">Sin eventos de auditoría en el rango actual.</p>';
    }

    const W_SVG = 820;
    const H_SVG = 224;
    const padL = 38;
    const padR = 178;
    const padT = 20;
    const padB = 34;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const colW = days.length === 1 ? 76 : Math.min(54, Math.max(30, plotW / (days.length * 3.2)));
    const xCenter = (i) => (days.length === 1 ? padL + plotW / 2 : padL + colW / 2 + (i / (days.length - 1)) * (plotW - colW));

    const gridTicks = [0, Math.round(maxDayTotal / 2), maxDayTotal].filter((v, i, a) => a.indexOf(v) === i);
    const gridHtml = gridTicks
      .map((tv) => {
        const y = (padT + plotH - (tv / maxDayTotal) * plotH).toFixed(1);
        return (
          '<line x1="' + (padL - 4) + '" y1="' + y + '" x2="' + (W_SVG - padR + 4) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 8) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="end" class="dash-svg-axis">' + tv + '</text>'
        );
      })
      .join('');

    const rectsByDay = dayInfo.map((di, i) => {
      const colH = (di.total / maxDayTotal) * plotH;
      let cursorY = padT + plotH - colH;
      const map = {};
      di.ranked.forEach((e) => {
        if (e.count <= 0) return;
        const rawH = (e.count / di.total) * colH;
        const h = Math.max(3, rawH);
        const yTop = cursorY;
        const yBot = cursorY + h;
        cursorY = yBot;
        map[e.key] = {
          x: xCenter(i) - colW / 2,
          xL: xCenter(i) - colW / 2,
          xR: xCenter(i) + colW / 2,
          yTop,
          yBot,
          h,
          count: e.count,
          tickets: e.tickets,
          rank: di.rankMap[e.key],
          color: e.color,
          label: e.label,
        };
      });
      return map;
    });

    let ribbonsHtml = '';
    for (let i = 0; i < dayInfo.length - 1; i += 1) {
      const d1 = dayInfo[i];
      const d2 = dayInfo[i + 1];
      AUDIT_SERIES.forEach((s) => {
        const b1 = rectsByDay[i][s.key];
        const b2 = rectsByDay[i + 1][s.key];
        if (!b1 || !b2) return;
        const x1 = b1.xR;
        const x2 = b2.xL;
        const mx = ((x1 + x2) / 2).toFixed(1);
        const pathD =
          'M ' + x1.toFixed(1) + ',' + b1.yTop.toFixed(1) +
          ' C ' + mx + ',' + b1.yTop.toFixed(1) + ' ' + mx + ',' + b2.yTop.toFixed(1) + ' ' + x2.toFixed(1) + ',' + b2.yTop.toFixed(1) +
          ' L ' + x2.toFixed(1) + ',' + b2.yBot.toFixed(1) +
          ' C ' + mx + ',' + b2.yBot.toFixed(1) + ' ' + mx + ',' + b1.yBot.toFixed(1) + ' ' + x1.toFixed(1) + ',' + b1.yBot.toFixed(1) + ' Z';
        const isAct = activeAudit.indexOf(s.key) >= 0;
        const delta = b1.rank && b2.rank ? b1.rank - b2.rank : 0;
        const deltaTxt = delta > 0 ? '↑' + delta + ' puestos' : delta < 0 ? '↓' + Math.abs(delta) + ' puestos' : 'Mantiene #' + b2.rank;
        const extra = d1.label + ' (#' + b1.rank + ': ' + b1.count + ') → ' + d2.label + ' (#' + b2.rank + ': ' + b2.count + ') · ' + deltaTxt;
        ribbonsHtml +=
          '<path class="dash-ribbon-band is-clickable' + (isAct ? ' is-active' : '') + '" d="' + pathD + '" fill="' + s.color + '" ' +
          'data-f-key="auditoria" data-f-val="' + s.key + '" ' +
          'data-tip-title="' + App.esc(s.label) + ' (' + d1.label + ' → ' + d2.label + ')" ' +
          'data-tip-val="' + b2.count + '" data-tip-pct="' + fmtPct(b2.count, d2.total) + '" data-tip-total="' + d2.total + '" ' +
          'data-tip-extra="' + App.esc(extra) + '" />';
      });
    }

    let colsHtml = '';
    let xAxisHtml = '';
    dayInfo.forEach((di, i) => {
      const cx = xCenter(i);
      const colTop = padT + plotH - (di.total / maxDayTotal) * plotH;
      colsHtml += '<text x="' + cx.toFixed(1) + '" y="' + Math.max(11, colTop - 5).toFixed(1) + '" text-anchor="middle" class="dash-svg-val">' + di.total + ' eventos</text>';

      di.ranked.forEach((e) => {
        const b = rectsByDay[i][e.key];
        if (!b) return;
        const isAct = activeAudit.indexOf(e.key) >= 0;
        const prevRank = i > 0 ? dayInfo[i - 1].rankMap[e.key] : null;
        let rankTxt = 'Ranking #' + b.rank;
        if (prevRank != null) {
          const delta = prevRank - b.rank;
          rankTxt += delta > 0 ? ' (↑' + delta + ' vs. día previo)' : delta < 0 ? ' (↓' + Math.abs(delta) + ' vs. día previo)' : ' (= igual)';
        }
        const tPreview = b.tickets.slice(0, 4).join(', ') + (b.tickets.length > 4 ? ' (+' + (b.tickets.length - 4) + ')' : '');
        const extra = rankTxt + ' · ' + b.tickets.length + (b.tickets.length === 1 ? ' ticket: ' : ' tickets: ') + tPreview;

        colsHtml +=
          '<rect class="dash-ribbon-block is-clickable' + (isAct ? ' is-active' : '') + '" ' +
          'x="' + b.x.toFixed(1) + '" y="' + b.yTop.toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + Math.max(2, b.h - 1).toFixed(1) + '" rx="2" ' +
          'fill="' + b.color + '" stroke="#fff" stroke-width="1" ' +
          'data-f-key="auditoria" data-f-val="' + e.key + '" ' +
          'data-tip-title="' + App.esc(e.label) + ' · ' + App.esc(di.label) + '" ' +
          'data-tip-val="' + b.count + '" data-tip-pct="' + fmtPct(b.count, di.total) + '" data-tip-total="' + di.total + '" ' +
          'data-tip-extra="' + App.esc(extra) + '" />';

        if (b.h >= 15) {
          colsHtml +=
            '<text x="' + cx.toFixed(1) + '" y="' + (b.yTop + b.h / 2 + 3.5).toFixed(1) + '" text-anchor="middle" class="dash-ribbon-num">' + b.count + '</text>';
        }
      });

      xAxisHtml += '<text x="' + cx.toFixed(1) + '" y="' + (H_SVG - 10) + '" text-anchor="middle" class="dash-svg-axis">' + App.esc(di.label) + '</text>';
    });

    // Etiquetas directas a la derecha de la última columna (ranking final visible en 3 segundos)
    const lastIdx = dayInfo.length - 1;
    const lastDay = dayInfo[lastIdx];
    const lastRects = rectsByDay[lastIdx];
    let rightLabelsHtml = '';
    let prevLabelY = padT - 4;
    lastDay.ranked.forEach((e) => {
      const b = lastRects[e.key];
      if (!b) return;
      const midY = b.yTop + b.h / 2;
      const ly = Math.max(prevLabelY + 14, midY + 3.5);
      prevLabelY = ly;
      const isAct = activeAudit.indexOf(e.key) >= 0;
      rightLabelsHtml +=
        '<line x1="' + (b.xR + 2).toFixed(1) + '" y1="' + midY.toFixed(1) + '" x2="' + (b.xR + 12).toFixed(1) + '" y2="' + (ly - 3).toFixed(1) + '" stroke="' + b.color + '" stroke-opacity="0.5" stroke-width="1.2" />' +
        '<text x="' + (b.xR + 16).toFixed(1) + '" y="' + ly.toFixed(1) + '" class="dash-ribbon-side-lbl is-clickable' + (isAct ? ' is-active' : '') + '" fill="' + b.color + '" ' +
        'data-f-key="auditoria" data-f-val="' + e.key + '" ' +
        'data-tip-title="' + App.esc(e.label) + ' · ' + App.esc(lastDay.label) + '" data-tip-val="' + b.count + '" data-tip-pct="' + fmtPct(b.count, lastDay.total) + '" data-tip-total="' + lastDay.total + '">' +
        '#' + b.rank + ' ' + App.esc(e.label) + ' (' + b.count + ')' +
        '</text>';
    });

    const legendHtml = AUDIT_SERIES
      .map((s) => {
        const cnt = seriesTotals[s.key] || 0;
        const uniq = Object.keys(seriesTickets[s.key] || {}).length;
        const isAct = activeAudit.indexOf(s.key) >= 0;
        const extra = uniq + (uniq === 1 ? ' ticket afectado' : ' tickets afectados');
        return (
          '<span class="dash-grp-leg-item is-clickable' + (isAct ? ' is-active' : '') + '" ' +
          'data-f-key="auditoria" data-f-val="' + s.key + '" ' +
          'data-tip-title="' + App.esc(s.label) + '" data-tip-val="' + cnt + '" data-tip-pct="' + fmtPct(cnt, grandTotal) + '" data-tip-total="' + grandTotal + '" ' +
          'data-tip-extra="' + App.esc(extra) + '">' +
            '<span class="dash-dot" style="background:' + s.color + '"></span>' +
            '<span>' + App.esc(s.label) + '</span>' +
            '<b>' + cnt + ' ev. <small>(' + uniq + ' tkt)</small></b>' +
          '</span>'
        );
      })
      .join('');

    return (
      '<div class="dash-ribbon-wrap">' +
        '<p class="dash-ribbon-sub">Acciones registradas en la bitácora por día (un mismo ticket genera varios eventos) · Ordenado de mayor (<b>#1 arriba</b>) a menor actividad.</p>' +
        '<div class="dash-grp-legend">' + legendHtml + '</div>' +
        '<div class="dash-combo-scroll">' +
          '<svg class="dash-ribbon-svg" viewBox="0 0 ' + W_SVG + ' ' + H_SVG + '" role="img" aria-label="Gráfico de cintas de auditoría SCM por fecha">' +
            gridHtml + ribbonsHtml + colsHtml + rightLabelsHtml + xAxisHtml +
          '</svg>' +
        '</div>' +
      '</div>'
    );
  }

  /* ---------- Render de Columnas Apiladas (Prioridad × Versionamiento SemVer) ---------- */
  function renderPrioSemverStackedSVG(byPrioSemver, total, activePrios, activeSemvers) {
    const prios = ['Crítica', 'Alta', 'Media', 'Baja'];
    const stacks = [
      { key: 'Major', color: '#7c3aed' },
      { key: 'Minor', color: '#2563eb' },
      { key: 'Patch', color: '#dc2626' },
      { key: 'Sin versión', color: '#cbd5e1' },
    ];
    const maxVal = prios.reduce((m, p) => Math.max(m, (byPrioSemver[p] && byPrioSemver[p].total) || 0), 1);

    const W_SVG = 380;
    const H_SVG = 156;
    const padL = 28;
    const padR = 14;
    const padT = 18;
    const padB = 28;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const yOf = (v) => padT + plotH - (v / maxVal) * plotH;

    const gridTicks = [0, Math.round(maxVal / 2), maxVal].filter((v, i, a) => a.indexOf(v) === i);
    const gridHtml = gridTicks
      .map((tv) => {
        const y = yOf(tv).toFixed(1);
        return (
          '<line x1="' + padL + '" y1="' + y + '" x2="' + (W_SVG - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 5) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="end" class="dash-svg-axis">' + tv + '</text>'
        );
      })
      .join('');

    const slotW = plotW / prios.length;
    const barW = Math.min(38, slotW * 0.48);
    let barsHtml = '';
    let labelsHtml = '';

    prios.forEach((p, idx) => {
      const row = byPrioSemver[p] || { Major: 0, Minor: 0, Patch: 0, 'Sin versión': 0, total: 0 };
      const cx = padL + slotW * idx + slotW / 2;
      const bx = cx - barW / 2;
      const isPrioAct = activePrios.indexOf(p) >= 0;

      if (isPrioAct) {
        barsHtml += '<rect x="' + (bx - 4).toFixed(1) + '" y="' + (padT - 2) + '" width="' + (barW + 8).toFixed(1) + '" height="' + (plotH + 4) + '" rx="6" fill="rgba(37,99,235,0.10)" stroke="#2563eb" stroke-width="1" />';
      }

      let acc = 0;
      stacks.forEach((st) => {
        const v = row[st.key] || 0;
        if (v <= 0) return;
        const yTop = yOf(acc + v);
        const yBot = yOf(acc);
        const h = Math.max(3, yBot - yTop);
        const isSegAct = isPrioAct && activeSemvers.indexOf(st.key) >= 0;
        const extra = fmtPct(v, total) + ' del total filtrado';
        barsHtml +=
          '<rect class="dash-combo-seg is-clickable' + (isSegAct ? ' is-active' : '') + '" ' +
          'x="' + bx.toFixed(1) + '" y="' + yTop.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + st.color + '" stroke="#fff" stroke-width="1" ' +
          'data-f-key="prio_semver" data-f-val="' + App.esc(p + '|' + st.key) + '" ' +
          'data-tip-title="Prioridad ' + App.esc(p) + ' · ' + App.esc(st.key) + '" ' +
          'data-tip-val="' + v + '" data-tip-pct="' + fmtPct(v, row.total) + '" data-tip-total="' + row.total + '" ' +
          'data-tip-extra="' + App.esc(extra) + '" />';
        acc += v;
      });

      barsHtml += '<text x="' + cx.toFixed(1) + '" y="' + Math.max(11, yOf(row.total) - 4).toFixed(1) + '" text-anchor="middle" class="dash-svg-val">' + row.total + '</text>';
      labelsHtml +=
        '<text x="' + cx.toFixed(1) + '" y="' + (H_SVG - 8) + '" text-anchor="middle" class="dash-svg-axis is-clickable' + (isPrioAct ? ' is-active' : '') + '" ' +
        'data-f-key="prioridad" data-f-val="' + App.esc(p) + '" ' +
        'data-tip-title="Prioridad ' + App.esc(p) + '" data-tip-val="' + row.total + '" data-tip-pct="' + fmtPct(row.total, total) + '" data-tip-total="' + total + '">' +
        App.esc(p) + '</text>';
    });

    return (
      '<div class="dash-area-wrap">' +
        '<svg class="dash-area-svg" viewBox="0 0 ' + W_SVG + ' ' + H_SVG + '" role="img" aria-label="Columnas apiladas de prioridad por impacto de versión SemVer">' +
          gridHtml + barsHtml + labelsHtml +
        '</svg>' +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico de Áreas Apiladas (Situación de cierre acumulada) ---------- */
  function renderStackedAreaSVG(byDateSit, bySituation, total, activeSits) {
    const series = [
      { key: 'finalizado', label: 'Finalizados (Implementada)', color: '#16a34a', fill: 'rgba(22,163,74,0.34)', total: bySituation.finalizado },
      { key: 'proceso', label: 'En proceso / Sin finalizar', color: '#d97706', fill: 'rgba(217,119,6,0.34)', total: bySituation.proceso },
      { key: 'rechazado', label: 'Rechazados', color: '#dc2626', fill: 'rgba(220,38,38,0.34)', total: bySituation.rechazado },
    ];

    const days = Object.keys(byDateSit).filter((d) => d !== 'Sin fecha').sort();
    if (byDateSit['Sin fecha']) days.push('Sin fecha');

    if (!days.length || total === 0) {
      return '<p class="side-note" style="margin:6px 0">No hay registros para graficar la evolución de cierre.</p>';
    }

    // Construir puntos acumulados por fecha
    const acc = { finalizado: 0, proceso: 0, rechazado: 0 };
    const points = days.map((d) => {
      const b = byDateSit[d] || { finalizado: 0, proceso: 0, rechazado: 0 };
      acc.finalizado += b.finalizado;
      acc.proceso += b.proceso;
      acc.rechazado += b.rechazado;
      return {
        date: d,
        label: d.length === 10 ? d.slice(8, 10) + '/' + d.slice(5, 7) : d,
        day: { finalizado: b.finalizado, proceso: b.proceso, rechazado: b.rechazado },
        cum: { finalizado: acc.finalizado, proceso: acc.proceso, rechazado: acc.rechazado },
        cumTotal: acc.finalizado + acc.proceso + acc.rechazado,
      };
    });

    // Si solo existe 1 fecha, proyectar banda limpia desde inicio hasta la fecha
    const plotPoints = points.length === 1
      ? [
          { date: points[0].date, label: 'Inicio', day: { finalizado: 0, proceso: 0, rechazado: 0 }, cum: { finalizado: 0, proceso: 0, rechazado: 0 }, cumTotal: 0, synthetic: true },
          points[0],
        ]
      : points;

    const W_SVG = 380;
    const H_SVG = 152;
    const padL = 30;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const maxY = Math.max(1, total);

    const xOf = (i) => padL + (plotPoints.length > 1 ? (i / (plotPoints.length - 1)) * plotW : plotW / 2);
    const yOf = (v) => padT + plotH - (v / maxY) * plotH;

    // Líneas de referencia horizontales (0, 50%, 100%)
    const gridTicks = [0, Math.round(maxY / 2), maxY].filter((v, i, a) => a.indexOf(v) === i);
    const gridHtml = gridTicks
      .map((tv) => {
        const y = yOf(tv).toFixed(1);
        return (
          '<line x1="' + padL + '" y1="' + y + '" x2="' + (W_SVG - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 5) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="end" class="dash-svg-axis">' + tv + '</text>'
        );
      })
      .join('');

    // Calcular capas apiladas (bottom -> top)
    const baseAt = plotPoints.map(() => 0);
    let areasHtml = '';
    let linesHtml = '';
    let dotsHtml = '';

    series.forEach((s) => {
      const topAt = plotPoints.map((pt, i) => baseAt[i] + pt.cum[s.key]);
      const isAct = activeSits.indexOf(s.key) >= 0;
      const pctTxt = fmtPct(s.total, total);

      // Polígono de área cerrada (top izq->der, bottom der->izq)
      const topCoords = topAt.map((v, i) => xOf(i).toFixed(1) + ',' + yOf(v).toFixed(1));
      const botCoords = baseAt.map((v, i) => xOf(i).toFixed(1) + ',' + yOf(v).toFixed(1)).reverse();
      const polyPts = topCoords.concat(botCoords).join(' ');

      if (s.total > 0) {
        areasHtml +=
          '<polygon class="dash-area-poly is-clickable' + (isAct ? ' is-active' : '') + '" points="' + polyPts + '" ' +
          'fill="' + s.fill + '" stroke="none" data-f-key="situacion" data-f-val="' + s.key + '" ' +
          'data-tip-title="' + App.esc(s.label) + '" data-tip-val="' + s.total + '" data-tip-pct="' + pctTxt + '" data-tip-total="' + total + '" />';

        linesHtml +=
          '<polyline class="dash-area-line" fill="none" stroke="' + s.color + '" stroke-width="' + (isAct ? '2.8' : '2') + '" points="' + topCoords.join(' ') + '" />';

        plotPoints.forEach((pt, i) => {
          if (pt.synthetic) return;
          const cx = xOf(i).toFixed(1);
          const cy = yOf(topAt[i]).toFixed(1);
          const extra = 'En ' + pt.label + ': +' + pt.day[s.key] + ' · Acumulado: ' + pt.cum[s.key];
          dotsHtml +=
            '<circle class="dash-area-dot is-clickable" cx="' + cx + '" cy="' + cy + '" r="3.6" fill="' + s.color + '" stroke="#fff" stroke-width="1.4" ' +
            'data-f-key="situacion" data-f-val="' + s.key + '" ' +
            'data-tip-title="' + App.esc(s.label) + ' · ' + App.esc(pt.label) + '" ' +
            'data-tip-val="' + pt.cum[s.key] + '" data-tip-pct="' + fmtPct(pt.cum[s.key], pt.cumTotal || total) + '" data-tip-total="' + (pt.cumTotal || total) + '" ' +
            'data-tip-extra="' + App.esc(extra) + '" />';
        });
      }

      for (let i = 0; i < plotPoints.length; i += 1) baseAt[i] = topAt[i];
    });

    // Etiquetas del eje X
    const stepX = plotPoints.length > 6 ? Math.ceil(plotPoints.length / 6) : 1;
    const xLabelsHtml = plotPoints
      .map((pt, i) => {
        if (i !== 0 && i !== plotPoints.length - 1 && i % stepX !== 0) return '';
        const anchor = i === 0 ? 'start' : i === plotPoints.length - 1 ? 'end' : 'middle';
        return '<text x="' + xOf(i).toFixed(1) + '" y="' + (H_SVG - 7) + '" text-anchor="' + anchor + '" class="dash-svg-axis">' + App.esc(pt.label) + '</text>';
      })
      .join('');

    const legendHtml = series
      .map((s) => {
        const p = fmtPct(s.total, total);
        const isAct = activeSits.indexOf(s.key) >= 0;
        return (
          '<span class="dash-grp-leg-item is-clickable' + (isAct ? ' is-active' : '') + '" ' +
          'data-f-key="situacion" data-f-val="' + s.key + '" ' +
          'data-tip-title="' + App.esc(s.label) + '" data-tip-val="' + s.total + '" data-tip-pct="' + p + '" data-tip-total="' + total + '">' +
            '<span class="dash-dot" style="background:' + s.color + '"></span>' +
            '<span>' + App.esc(s.label) + '</span>' +
            '<b>' + s.total + ' <small>(' + p + ')</small></b>' +
          '</span>'
        );
      })
      .join('');

    return (
      '<div class="dash-area-wrap">' +
        '<svg class="dash-area-svg" viewBox="0 0 ' + W_SVG + ' ' + H_SVG + '" role="img" aria-label="Áreas apiladas de situación de cierre de cambios">' +
          gridHtml + areasHtml + linesHtml + dotsHtml + xLabelsHtml +
        '</svg>' +
        '<div class="dash-grp-legend">' + legendHtml + '</div>' +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico Combo: Columnas Apiladas + Línea (% Cierre por Desarrollador) ---------- */
  function renderDevComboSVG(byDevSit, total, activeDevs) {
    const names = Object.keys(byDevSit).sort((a, b) => {
      if (a === 'Sin asignar') return 1;
      if (b === 'Sin asignar') return -1;
      return byDevSit[b].total - byDevSit[a].total || a.localeCompare(b);
    });

    if (!names.length) {
      return '<p class="side-note" style="margin:6px 0">No hay registros en este criterio.</p>';
    }

    const W_SVG = Math.max(380, names.length * 74 + 72);
    const H_SVG = 178;
    const padL = 30;
    const padR = 36;
    const padT = 18;
    const padB = 34;
    const plotW = W_SVG - padL - padR;
    const plotH = H_SVG - padT - padB;
    const maxCount = names.reduce((m, n) => Math.max(m, byDevSit[n].total), 1);

    const yCount = (v) => padT + plotH - (v / maxCount) * plotH;
    const yPct = (p) => padT + plotH - (p / 100) * plotH;

    // Grilla horizontal (eje izquierdo: cantidad; eje derecho: %)
    const gridHtml = [0, 0.5, 1]
      .map((frac) => {
        const y = (padT + plotH - frac * plotH).toFixed(1);
        const leftVal = Math.round(frac * maxCount);
        const rightVal = Math.round(frac * 100) + '%';
        return (
          '<line x1="' + padL + '" y1="' + y + '" x2="' + (W_SVG - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
          '<text x="' + (padL - 5) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="end" class="dash-svg-axis">' + leftVal + '</text>' +
          '<text x="' + (W_SVG - padR + 5) + '" y="' + (Number(y) + 3).toFixed(1) + '" text-anchor="start" class="dash-svg-axis-r">' + rightVal + '</text>'
        );
      })
      .join('');

    const slotW = plotW / names.length;
    const barW = Math.min(30, Math.max(16, slotW * 0.44));
    const stackOrder = [
      { key: 'finalizado', label: 'Finalizados', color: '#16a34a' },
      { key: 'proceso', label: 'En proceso', color: '#d97706' },
      { key: 'rechazado', label: 'Rechazados', color: '#dc2626' },
    ];

    let barsHtml = '';
    let labelsHtml = '';
    const linePts = [];
    let lineDotsHtml = '';

    names.forEach((name, idx) => {
      const st = byDevSit[name];
      const cx = padL + slotW * idx + slotW / 2;
      const bx = cx - barW / 2;
      const userKey = name === 'Sin asignar' ? 'sin' : (devNameToUser[name] || null);
      const isAct = userKey !== null && activeDevs.indexOf(userKey) >= 0;
      const fAttrs = userKey !== null
        ? ' data-f-key="dev" data-f-val="' + App.esc(userKey) + '"'
        : '';

      // Fondo de columna activa
      if (isAct) {
        barsHtml += '<rect x="' + (bx - 4).toFixed(1) + '" y="' + (padT - 2) + '" width="' + (barW + 8).toFixed(1) + '" height="' + (plotH + 4) + '" rx="6" fill="rgba(37,99,235,0.12)" stroke="#2563eb" stroke-width="1" />';
      }

      // Segmentos apilados (bottom -> top)
      let acc = 0;
      stackOrder.forEach((seg) => {
        const val = st[seg.key] || 0;
        if (val <= 0) return;
        const yTop = yCount(acc + val);
        const yBot = yCount(acc);
        const h = Math.max(2, yBot - yTop);
        const extra = 'Total de ' + name + ': ' + st.total + ' · Cierre: ' + fmtPct(st.finalizado, st.total);
        barsHtml +=
          '<rect class="dash-combo-seg' + (fAttrs ? ' is-clickable' : '') + '" x="' + bx.toFixed(1) + '" y="' + yTop.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + seg.color + '"' + fAttrs +
          ' data-tip-title="' + App.esc(name) + ' · ' + seg.label + '" data-tip-val="' + val + '" data-tip-pct="' + fmtPct(val, st.total) + '" data-tip-total="' + st.total + '"' +
          ' data-tip-extra="' + App.esc(extra) + '" />';
        acc += val;
      });

      // Total encima de la barra apilada
      barsHtml +=
        '<text x="' + cx.toFixed(1) + '" y="' + Math.max(10, yCount(st.total) - 4).toFixed(1) + '" text-anchor="middle" class="dash-svg-val">' + st.total + '</text>';

      // Etiqueta corta del desarrollador en eje X
      const shortName = name === 'Sin asignar'
        ? 'Sin asig.'
        : name.split(' ').slice(0, 2).map((w, wi) => (wi === 1 ? w.charAt(0) + '.' : w)).join(' ');
      labelsHtml +=
        '<text x="' + cx.toFixed(1) + '" y="' + (H_SVG - 14) + '" text-anchor="middle" class="dash-svg-axis' + (isAct ? ' is-active' : '') + (fAttrs ? ' is-clickable' : '') + '"' + fAttrs +
        ' data-tip-title="' + App.esc(name) + '" data-tip-val="' + st.total + '" data-tip-pct="' + fmtPct(st.total, total) + '" data-tip-total="' + total + '">' +
        App.esc(shortName) + '</text>';

      // Punto de la línea (% de cierre)
      const closeRate = st.total ? (st.finalizado / st.total) * 100 : 0;
      const ly = yPct(closeRate);
      linePts.push(cx.toFixed(1) + ',' + ly.toFixed(1));
      const rateTxt = (Number.isInteger(closeRate) ? closeRate.toFixed(0) : closeRate.toFixed(1)) + '%';
      lineDotsHtml +=
        '<circle class="dash-combo-dot' + (fAttrs ? ' is-clickable' : '') + '" cx="' + cx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="4.2" fill="#1e3a8a" stroke="#fff" stroke-width="1.6"' + fAttrs +
        ' data-tip-title="' + App.esc(name) + ' · Tasa de cierre" data-tip-val="' + st.finalizado + '" data-tip-pct="' + rateTxt + '" data-tip-total="' + st.total + '"' +
        ' data-tip-extra="Finalizados: ' + st.finalizado + ' · En proceso: ' + st.proceso + (st.rechazado ? ' · Rechazados: ' + st.rechazado : '') + '" />';
    });

    const lineHtml = linePts.length > 1
      ? '<polyline fill="none" stroke="#1e3a8a" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="' + linePts.join(' ') + '" />'
      : '';

    const legendHtml =
      '<div class="dash-grp-legend">' +
        '<span class="dash-grp-leg-item"><span class="dash-dot" style="background:#16a34a"></span><span>Finalizados</span></span>' +
        '<span class="dash-grp-leg-item"><span class="dash-dot" style="background:#d97706"></span><span>En proceso</span></span>' +
        '<span class="dash-grp-leg-item"><span class="dash-dot" style="background:#dc2626"></span><span>Rechazados</span></span>' +
        '<span class="dash-grp-leg-item"><span class="dash-line-swatch"></span><span>% Cierre (línea)</span></span>' +
      '</div>';

    return (
      '<div class="dash-combo-wrap">' +
        '<div class="dash-combo-scroll">' +
          '<svg class="dash-combo-svg" viewBox="0 0 ' + W_SVG + ' ' + H_SVG + '" role="img" aria-label="Columnas apiladas y línea de cierre por desarrollador">' +
            gridHtml + barsHtml + lineHtml + lineDotsHtml + labelsHtml +
          '</svg>' +
        '</div>' +
        legendHtml +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico Circular (SVG Dona Interactivo) ---------- */
  function renderPieSVG(segments, centerValue, centerLabel, filterAttr) {
    const total = segments.reduce((acc, s) => acc + s.value, 0);
    const r = 52;
    const cx = 70;
    const cy = 70;
    const C = 2 * Math.PI * r;

    let circles = '';
    if (total === 0) {
      circles = '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#e2e8f0" stroke-width="22" />';
    } else {
      let offset = 0;
      segments.forEach((s) => {
        if (s.value <= 0) return;
        const len = (s.value / total) * C;
        const pctTxt = fmtPct(s.value, total);
        const fAttrs = filterAttr && s.filterValue != null
          ? ' data-f-key="' + App.esc(filterAttr) + '" data-f-val="' + App.esc(s.filterValue) + '"'
          : '';
        circles +=
          '<circle class="dash-pie-arc' + (s.active ? ' is-active' : '') + '" cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" ' +
          'stroke="' + s.color + '" stroke-width="' + (s.active ? '25' : '22') + '" ' +
          'stroke-dasharray="' + len.toFixed(2) + ' ' + Math.max(0, C - len).toFixed(2) + '" ' +
          'stroke-dashoffset="' + (-offset).toFixed(2) + '" ' +
          'transform="rotate(-90 ' + cx + ' ' + cy + ')" ' +
          'data-tip-title="' + App.esc(s.label) + '" data-tip-val="' + s.value + '" data-tip-pct="' + pctTxt + '" data-tip-total="' + total + '"' +
          fAttrs + ' />';
        offset += len;
      });
    }

    const legend = segments
      .map((s) => {
        const p = fmtPct(s.value, total);
        const fAttrs = filterAttr && s.filterValue != null
          ? ' data-f-key="' + App.esc(filterAttr) + '" data-f-val="' + App.esc(s.filterValue) + '"'
          : '';
        return (
          '<li class="dash-legend-item' + (fAttrs ? ' is-clickable' : '') + (s.active ? ' is-active' : '') + '" ' +
          'data-tip-title="' + App.esc(s.label) + '" data-tip-val="' + s.value + '" data-tip-pct="' + p + '" data-tip-total="' + total + '"' +
          fAttrs + '>' +
          '<span class="dash-dot" style="background:' + s.color + '"></span>' +
          '<span class="dash-legend-lbl">' + App.esc(s.label) + '</span>' +
          '<strong class="dash-legend-val">' + s.value + ' <small>(' + p + ')</small></strong>' +
          '</li>'
        );
      })
      .join('');

    return (
      '<div class="dash-pie-wrap">' +
        '<svg class="dash-pie-svg" viewBox="0 0 140 140" role="img" aria-label="' + App.esc(centerLabel) + ': ' + centerValue + '">' +
          circles +
          '<text x="' + cx + '" y="' + (cy - 2) + '" text-anchor="middle" class="dash-pie-num">' + App.esc(String(centerValue)) + '</text>' +
          '<text x="' + cx + '" y="' + (cy + 15) + '" text-anchor="middle" class="dash-pie-sub">' + App.esc(centerLabel) + '</text>' +
        '</svg>' +
        '<ul class="dash-legend">' + legend + '</ul>' +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico de Barras Horizontales Interactivo ---------- */
  function renderBarsHTML(items, total, filterAttr) {
    if (!items.length) {
      return '<p class="side-note" style="margin:6px 0">No hay registros en este criterio.</p>';
    }
    const maxVal = items.reduce((m, it) => Math.max(m, it.value), 0) || 1;
    return (
      '<div class="dash-bars">' +
      items
        .map((it) => {
          const w = it.value > 0 ? Math.max(4, Math.round((it.value / maxVal) * 100)) : 0;
          const p = fmtPct(it.value, total);
          const fAttrs = filterAttr && it.filterValue != null
            ? ' data-f-key="' + App.esc(filterAttr) + '" data-f-val="' + App.esc(it.filterValue) + '"'
            : '';
          return (
            '<div class="dash-bar-row' + (fAttrs ? ' is-clickable' : '') + (it.active ? ' is-active' : '') + '" ' +
            'data-tip-title="' + App.esc(it.label) + '" data-tip-val="' + it.value + '" data-tip-pct="' + p + '" data-tip-total="' + total + '"' +
            fAttrs + '>' +
              '<div class="dash-bar-label">' + App.esc(it.label) + '</div>' +
              '<div class="dash-bar-track" role="progressbar" aria-valuenow="' + it.value + '" aria-valuemin="0" aria-valuemax="' + maxVal + '">' +
                '<div class="dash-bar-fill" style="width:' + w + '%; background:' + it.color + ';"></div>' +
              '</div>' +
              '<div class="dash-bar-val">' + it.value + ' <small>(' + p + ')</small></div>' +
            '</div>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  /* ---------- Render de Gráfico de Columnas Agrupadas (Fecha × Desarrollador) ---------- */
  function renderColumnsHTML(byDateDev, byDate, timelineTotal, activeDate, activeDevs) {
    const days = Object.keys(byDateDev).sort();
    if (!days.length) {
      return (
        '<p class="side-note" style="margin:6px 0">' +
        (timelineMode === 'impl'
          ? 'No hay tickets implementados en el filtro actual. Seleccione «Creación» para ver solicitudes en curso.'
          : 'Sin registros en el rango de fechas.') +
        '</p>'
      );
    }

    // Recolectar desarrolladores presentes y sus totales en esta línea de tiempo
    const devTotals = {};
    let maxBarVal = 1;
    days.forEach((d) => {
      const bucket = byDateDev[d] || {};
      Object.keys(bucket).forEach((devName) => {
        const cnt = bucket[devName].length;
        devTotals[devName] = (devTotals[devName] || 0) + cnt;
        if (cnt > maxBarVal) maxBarVal = cnt;
      });
    });

    const devNames = Object.keys(devTotals).sort((a, b) => {
      if (a === 'Sin asignar') return 1;
      if (b === 'Sin asignar') return -1;
      return devTotals[b] - devTotals[a] || a.localeCompare(b);
    });

    if (!devNames.length) {
      return '<p class="side-note" style="margin:6px 0">Sin actividad de desarrolladores en este rango.</p>';
    }

    // Asignar color consistente por desarrollador
    const devColor = {};
    let colorIdx = 0;
    devNames.forEach((name) => {
      if (name === 'Sin asignar') {
        devColor[name] = '#94a3b8';
      } else {
        devColor[name] = DEV_PALETTE[colorIdx % DEV_PALETTE.length];
        colorIdx += 1;
      }
    });

    const modeLbl = timelineMode === 'impl' ? 'Implementado' : 'Creado';

    const clusters = days
      .map((d) => {
        const bucket = byDateDev[d] || {};
        const shortDate = d.length === 10 ? d.slice(8, 10) + '/' + d.slice(5, 7) : d;
        const isDayAct = activeDate && activeDate === d;
        const dayDevNames = devNames.filter((name) => bucket[name] && bucket[name].length > 0);
        const daySum = (byDate && byDate[d]) || dayDevNames.reduce((acc, name) => acc + bucket[name].length, 0);

        const barsHtml = dayDevNames
          .map((name) => {
            const ids = bucket[name];
            const val = ids.length;
            const h = Math.max(14, Math.round((val / maxBarVal) * 100));
            const p = fmtPct(val, timelineTotal);
            const userKey = name === 'Sin asignar' ? 'sin' : (devNameToUser[name] || '');
            const isBarAct = isDayAct && userKey && activeDevs.indexOf(userKey) >= 0;
            const fAttrs = userKey
              ? ' data-f-key="fecha_dev" data-f-val="' + App.esc(d + '|' + userKey) + '"'
              : ' data-f-key="fecha" data-f-val="' + App.esc(d) + '"';
            const idsPreview = 'Tickets: ' + ids.slice(0, 6).join(', ') + (ids.length > 6 ? ' (+' + (ids.length - 6) + ')' : '');
            return (
              '<div class="dash-grp-bar is-clickable' + (isBarAct ? ' is-active' : '') + '"' + fAttrs +
              ' data-tip-title="' + App.esc(name) + ' · ' + App.esc(shortDate) + ' (' + modeLbl + ')"' +
              ' data-tip-val="' + val + '" data-tip-pct="' + p + '" data-tip-total="' + timelineTotal + '"' +
              ' data-tip-extra="' + App.esc(idsPreview) + '">' +
                '<span class="dash-grp-num">' + val + '</span>' +
                '<div class="dash-grp-track">' +
                  '<div class="dash-grp-fill" style="height:' + h + '%; background:' + devColor[name] + ';"></div>' +
                '</div>' +
              '</div>'
            );
          })
          .join('');

        return (
          '<div class="dash-grp-cluster' + (isDayAct ? ' is-day-active' : '') + '">' +
            '<div class="dash-grp-bars">' + barsHtml + '</div>' +
            '<button type="button" class="dash-grp-lbl is-clickable' + (isDayAct ? ' is-active' : '') + '" ' +
              'data-f-key="fecha" data-f-val="' + App.esc(d) + '" ' +
              'data-tip-title="Fecha ' + App.esc(d) + ' (' + modeLbl + ')" data-tip-val="' + daySum + '" ' +
              'data-tip-pct="' + fmtPct(daySum, timelineTotal) + '" data-tip-total="' + timelineTotal + '">' +
              App.esc(shortDate) +
            '</button>' +
          '</div>'
        );
      })
      .join('');

    const legendHtml = devNames
      .map((name) => {
        const val = devTotals[name];
        const userKey = name === 'Sin asignar' ? 'sin' : (devNameToUser[name] || null);
        const isAct = userKey !== null && activeDevs.indexOf(userKey) >= 0;
        const fAttrs = userKey !== null
          ? ' data-f-key="dev" data-f-val="' + App.esc(userKey) + '"'
          : '';
        return (
          '<span class="dash-grp-leg-item' + (fAttrs ? ' is-clickable' : '') + (isAct ? ' is-active' : '') + '"' + fAttrs +
          ' data-tip-title="' + App.esc(name) + '" data-tip-val="' + val + '" data-tip-pct="' + fmtPct(val, timelineTotal) + '" data-tip-total="' + timelineTotal + '">' +
            '<span class="dash-dot" style="background:' + devColor[name] + '"></span>' +
            '<span>' + App.esc(name) + '</span>' +
            '<b>' + val + '</b>' +
          '</span>'
        );
      })
      .join('');

    return (
      '<div class="dash-grouped-wrap">' +
        '<div class="dash-grouped-cols">' + clusters + '</div>' +
        '<div class="dash-grp-legend">' + legendHtml + '</div>' +
      '</div>'
    );
  }

  /* ---------- Render de Matriz de Control Operativo (Prioridad x Riesgo) ---------- */
  function renderMatrixHTML(matrix, total, filters) {
    const prios = ['Crítica', 'Alta', 'Media', 'Baja'];
    const hasUndefined = prios.some((p) => ((matrix[p] && matrix[p]['Sin definir']) || 0) > 0);
    const riesgos = hasUndefined ? ['Alto', 'Medio', 'Bajo', 'Sin definir'] : ['Alto', 'Medio', 'Bajo'];
    const maxCell = prios.reduce(
      (mx, p) => Math.max(mx, riesgos.reduce((rm, r) => Math.max(rm, (matrix[p] && matrix[p][r]) || 0), 0)),
      0
    ) || 1;

    const bodyRows = prios
      .map((p) => {
        const rowSum = riesgos.reduce((acc, r) => acc + ((matrix[p] && matrix[p][r]) || 0), 0);
        const cells = riesgos
          .map((r) => {
            const v = (matrix[p] && matrix[p][r]) || 0;
            const pctTxt = fmtPct(v, total);
            const alpha = v > 0 ? (0.14 + (v / maxCell) * 0.42).toFixed(2) : '0';
            const bg = v > 0
              ? (r === 'Alto'
                  ? 'rgba(220,38,38,' + alpha + ')'
                  : r === 'Medio'
                    ? 'rgba(217,119,6,' + alpha + ')'
                    : r === 'Bajo'
                      ? 'rgba(22,163,74,' + alpha + ')'
                      : 'rgba(100,116,139,' + alpha + ')')
              : 'transparent';
            const isAct = filters.prioridad.indexOf(p) >= 0 && filters.riesgo.indexOf(r) >= 0;
            return (
              '<td class="dash-mx-cell is-clickable' + (isAct ? ' is-active' : '') + '" style="background:' + bg + ';" ' +
              'data-f-key="matriz" data-f-val="' + App.esc(p + '|' + r) + '" ' +
              'data-tip-title="Prioridad ' + App.esc(p) + ' · Riesgo ' + App.esc(r) + '" data-tip-val="' + v + '" data-tip-pct="' + pctTxt + '" data-tip-total="' + total + '">' +
              '<b>' + v + '</b>' + (v > 0 ? '<small>' + pctTxt + '</small>' : '') +
              '</td>'
            );
          })
          .join('');
        return '<tr><th scope="row">' + App.esc(p) + '</th>' + cells + '<td class="dash-mx-tot"><b>' + rowSum + '</b></td></tr>';
      })
      .join('');

    const colHeaders = riesgos.map((r) => '<th>' + App.esc(r) + '</th>').join('');
    return (
      '<table class="dash-matrix">' +
        '<thead><tr><th>Prioridad \\ Riesgo</th>' + colHeaders + '<th>Total</th></tr></thead>' +
        '<tbody>' + bodyRows + '</tbody>' +
      '</table>'
    );
  }

  /* ---------- Render de KPIs ---------- */
  function renderKPIs(m) {
    const normEst = m.byClase.Normal + m.byClase['Estándar'];
    return (
      '<div class="dash-kpi-card kpi-total">' +
        '<span class="kpi-label">Total de cambios</span>' +
        '<strong class="kpi-value">' + m.total + '</strong>' +
        '<span class="kpi-sub">Normal/Estándar: <b>' + normEst + '</b> · Téc: ' + m.byTipo.tecnica + ' / Usu: ' + m.byTipo.usuario + '</span>' +
      '</div>' +
      '<div class="dash-kpi-card kpi-emer">' +
        '<span class="kpi-label">Cambios de emergencia</span>' +
        '<strong class="kpi-value">' + m.byClase.Emergencia + '</strong>' +
        '<span class="kpi-sub">' + m.pct(m.byClase.Emergencia) + '% del total · <b>' + m.emergenciaActivos + '</b> en curso</span>' +
      '</div>' +
      '<div class="dash-kpi-card kpi-proc">' +
        '<span class="kpi-label">En proceso / Sin finalizar</span>' +
        '<strong class="kpi-value">' + m.bySituation.proceso + '</strong>' +
        '<span class="kpi-sub">' + m.pct(m.bySituation.proceso) + '% del total aún activo</span>' +
      '</div>' +
      '<div class="dash-kpi-card kpi-done">' +
        '<span class="kpi-label">Finalizados (Implementados)</span>' +
        '<strong class="kpi-value">' + m.bySituation.finalizado + '</strong>' +
        '<span class="kpi-sub">Cierre: <b>' + m.pct(m.bySituation.finalizado) + '%</b> · Ciclo prom: <b>' + App.esc(m.avgLeadText) + '</b></span>' +
      '</div>'
    );
  }

  /* ---------- Render de Tabla Resumen con Paginación ---------- */
  function renderTable(list) {
    lastFilteredList = list;
    const rowsEl = $('dashRows');
    const emptyEl = $('dashEmpty');
    const tableEl = $('dashTable');
    const pagerEl = $('dashPager');
    if (!rowsEl || !tableEl) return;

    if (list.length === 0) {
      tableEl.hidden = true;
      if (emptyEl) emptyEl.hidden = false;
      if (pagerEl) pagerEl.hidden = true;
      rowsEl.innerHTML = '';
      return;
    }

    tableEl.hidden = false;
    if (emptyEl) emptyEl.hidden = true;

    const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const startIdx = (currentPage - 1) * pageSize;
    const endIdx = Math.min(list.length, startIdx + pageSize);
    const slice = list.slice(startIdx, endIdx);

    rowsEl.innerHTML = slice
      .map((r) => {
        const clase = getClase(r);
        const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(r) : (r.autor ? r.autor.nombre : '—');
        const ver = r.revision && r.revision.version ? (r.revision.version.numero || r.revision.version.tipo) : '—';
        const claseCls = clase === 'Emergencia' ? 'clase-eme' : clase === 'Estándar' ? 'clase-est' : clase === 'Normal' ? 'clase-norm' : 'clase-none';
        return (
          '<tr>' +
          '<td><span class="mono hist-code">' + App.esc(r.id) + '</span></td>' +
          '<td><span class="dash-clase-pill ' + claseCls + '">' + App.esc(clase) + '</span></td>' +
          '<td><span class="hist-type-badge ' + (r.tipo === 'tecnica' ? 'tecnica' : 'usuario') + '">' + (r.tipo === 'tecnica' ? 'Técnica' : 'Usuario') + '</span></td>' +
          '<td><div class="hist-cell-title">' + App.esc(r.titulo) + '</div></td>' +
          '<td><div class="hist-sol-name">' + App.esc(sol) + '</div></td>' +
          '<td>' + App.tag(r.prioridad) + '</td>' +
          '<td>' + W().pill(r.estado) + '</td>' +
          '<td><span class="mono">' + App.esc(ver) + '</span></td>' +
          '<td style="text-align:center;"><button type="button" class="btn sec sm" data-dash-ver="' + App.esc(r.id) + '">Ver</button></td>' +
          '</tr>'
        );
      })
      .join('');

    if (pagerEl) {
      pagerEl.hidden = false;
      pagerEl.innerHTML =
        '<div class="dash-pager-info">Mostrando <b>' + (startIdx + 1) + '–' + endIdx + '</b> de <b>' + list.length + '</b> registros</div>' +
        '<div class="dash-pager-controls">' +
          '<label class="dash-pager-size">Filas: <select id="dashPageSize">' +
            [5, 10, 20].map((n) => '<option value="' + n + '"' + (n === pageSize ? ' selected' : '') + '>' + n + '</option>').join('') +
          '</select></label>' +
          '<button type="button" class="btn sec sm" data-dash-page="prev"' + (currentPage <= 1 ? ' disabled' : '') + '>← Anterior</button>' +
          '<span class="dash-pager-num">Página <b>' + currentPage + '</b> de ' + totalPages + '</span>' +
          '<button type="button" class="btn sec sm" data-dash-page="next"' + (currentPage >= totalPages ? ' disabled' : '') + '>Siguiente →</button>' +
        '</div>';
    }
  }

  /* ---------- Cross-filtering multi-selección al hacer clic en gráficos ---------- */
  function toggleMsValue(key, value) {
    if (!msState[key]) return;
    const idx = msState[key].indexOf(value);
    if (idx >= 0) msState[key].splice(idx, 1);
    else msState[key].push(value);
    currentPage = 1;
    updateView();
  }

  function handleChartFilterClick(key, val) {
    if (!key) return;
    if (msState[key]) {
      toggleMsValue(key, val);
    } else if (key === 'fecha') {
      const f = $('dashDateFrom');
      const t = $('dashDateTo');
      if (f && t) {
        if (f.value === val && t.value === val) { f.value = ''; t.value = ''; }
        else { f.value = val; t.value = val; }
        currentPage = 1;
        updateView();
      }
    } else if (key === 'fecha_dev') {
      const parts = String(val).split('|');
      const f = $('dashDateFrom');
      const t = $('dashDateTo');
      if (parts.length === 2 && f && t) {
        const day = parts[0];
        const devKey = parts[1];
        const sameDay = f.value === day && t.value === day;
        const hasDev = msState.dev.indexOf(devKey) >= 0;
        if (sameDay && hasDev) {
          f.value = '';
          t.value = '';
          msState.dev = msState.dev.filter((x) => x !== devKey);
        } else {
          f.value = day;
          t.value = day;
          if (!hasDev) msState.dev.push(devKey);
        }
        currentPage = 1;
        updateView();
      }
    } else if (key === 'prio_semver') {
      const parts = String(val).split('|');
      if (parts.length === 2) {
        const hasBoth = msState.prioridad.indexOf(parts[0]) >= 0 && msState.semver.indexOf(parts[1]) >= 0;
        if (hasBoth) {
          msState.prioridad = msState.prioridad.filter((x) => x !== parts[0]);
          msState.semver = msState.semver.filter((x) => x !== parts[1]);
        } else {
          if (msState.prioridad.indexOf(parts[0]) < 0) msState.prioridad.push(parts[0]);
          if (msState.semver.indexOf(parts[1]) < 0) msState.semver.push(parts[1]);
        }
        currentPage = 1;
        updateView();
      }
    } else if (key === 'matriz') {
      const parts = String(val).split('|');
      if (parts.length === 2) {
        const hasBoth = msState.prioridad.indexOf(parts[0]) >= 0 && msState.riesgo.indexOf(parts[1]) >= 0;
        if (hasBoth) {
          msState.prioridad = msState.prioridad.filter((x) => x !== parts[0]);
          msState.riesgo = msState.riesgo.filter((x) => x !== parts[1]);
        } else {
          if (msState.prioridad.indexOf(parts[0]) < 0) msState.prioridad.push(parts[0]);
          if (msState.riesgo.indexOf(parts[1]) < 0) msState.riesgo.push(parts[1]);
        }
        currentPage = 1;
        updateView();
      }
    }
  }

  /* ---------- Actualización completa de la vista ---------- */
  function updateView() {
    if (!activeUser) return;
    const all = App.store.visibleFor(activeUser).slice().sort((a, b) => String(b.creada).localeCompare(String(a.creada)));
    populateSelects(all);

    const filters = readFilters();
    const filtered = filterRecords(all, filters);
    const m = computeMetrics(filtered, filters);

    if ($('dashCount')) {
      $('dashCount').textContent =
        filtered.length === all.length
          ? all.length + (all.length === 1 ? ' cambio analizado' : ' cambios analizados')
          : filtered.length + ' de ' + all.length + ' cambios';
    }

    renderFilterStatus(all, filtered, filters, m);
    if ($('dashKpis')) $('dashKpis').innerHTML = renderKPIs(m);

    if ($('dashPieClase')) {
      const segsClase = [
        { label: 'Normal', value: m.byClase.Normal, color: '#2563eb', filterValue: 'Normal', active: filters.clase.indexOf('Normal') >= 0 },
        { label: 'Estándar', value: m.byClase['Estándar'], color: '#0d9488', filterValue: 'Estándar', active: filters.clase.indexOf('Estándar') >= 0 },
        { label: 'Emergencia', value: m.byClase.Emergencia, color: '#dc2626', filterValue: 'Emergencia', active: filters.clase.indexOf('Emergencia') >= 0 },
      ];
      if (m.byClase['Sin clasificar'] > 0) {
        segsClase.push({ label: 'Sin clasificar', value: m.byClase['Sin clasificar'], color: '#94a3b8', filterValue: 'Sin clasificar', active: filters.clase.indexOf('Sin clasificar') >= 0 });
      }
      $('dashPieClase').innerHTML = renderPieSVG(segsClase, m.total, 'Total cambios', 'clase');
    }

    if ($('dashPieEstado')) {
      $('dashPieEstado').innerHTML = renderStackedAreaSVG(m.byDateSit, m.bySituation, m.total, filters.situacion);
    }

    if ($('dashRibbonAudit')) {
      $('dashRibbonAudit').innerHTML = renderAuditRibbonSVG(m.byDateAudit, filters.auditoria);
    }

    if ($('dashColTimeline')) {
      const activeDay = filters.from && filters.from === filters.to ? filters.from : '';
      $('dashColTimeline').innerHTML = renderColumnsHTML(m.byDateDev, m.byDate, m.timelineTotal, activeDay, filters.dev);
    }

    if ($('dashMatrixPrioRiesgo')) {
      $('dashMatrixPrioRiesgo').innerHTML = renderMatrixHTML(m.matrixPrioRiesgo, m.total, filters);
    }

    if ($('dashBarEstados')) {
      $('dashBarEstados').innerHTML = renderStateScatterSVG(m.byEstado, m.byEstadoMeta, m.total, filters.estado);
    }

    if ($('dashBarPrioridad')) {
      const verPill = (lbl, val, dotColor) =>
        '<button type="button" class="dash-semver-pill is-clickable' + (filters.semver.indexOf(lbl) >= 0 ? ' is-active' : '') + '" ' +
        'data-f-key="semver" data-f-val="' + lbl + '" ' +
        'data-tip-title="Versión ' + lbl + '" data-tip-val="' + val + '" data-tip-pct="' + fmtPct(val, m.total) + '" data-tip-total="' + m.total + '">' +
        '<span class="dash-dot" style="background:' + dotColor + '; margin-right:4px; vertical-align:middle;"></span>' +
        lbl + ': <b>' + val + '</b></button>';
      const extraHtml =
        '<div class="dash-semver-box" style="margin-top:8px;">' +
          '<span class="dash-semver-title">SemVer:</span>' +
          verPill('Major', m.bySemver.Major, '#7c3aed') +
          verPill('Minor', m.bySemver.Minor, '#2563eb') +
          verPill('Patch', m.bySemver.Patch, '#dc2626') +
          verPill('Sin versión', m.bySemver['Sin versión'] || 0, '#cbd5e1') +
        '</div>';
      $('dashBarPrioridad').innerHTML = renderPrioSemverStackedSVG(m.byPrioSemver, m.total, filters.prioridad, filters.semver) + extraHtml;
    }

    if ($('dashBarDevs')) {
      $('dashBarDevs').innerHTML = renderDevComboSVG(m.byDevSit, m.total, filters.dev);
    }

    if ($('dashBarComite')) {
      const comItems = Object.keys(m.byComite)
        .sort((a, b) => m.byComite[b] - m.byComite[a])
        .map((k) => {
          const fVal = k === 'Sin intervención' ? 'sin' : (comNameToUser[k] || null);
          return {
            label: k,
            value: m.byComite[k],
            color: k === 'Sin intervención' ? '#94a3b8' : '#7c3aed',
            filterValue: fVal,
            active: fVal !== null && filters.comite.indexOf(fVal) >= 0,
          };
        });
      $('dashBarComite').innerHTML = renderBarsHTML(comItems, m.total, 'comite');
    }

    renderTable(filtered);
  }

  function render(user) {
    activeUser = user;
    updateView();
  }

  function resetFilters() {
    Object.keys(msState).forEach((k) => { msState[k] = []; });
    document.querySelectorAll('.dash-ms[open]').forEach((d) => d.removeAttribute('open'));
    if ($('dashSearch')) $('dashSearch').value = '';
    if ($('dashDateFrom')) $('dashDateFrom').value = '';
    if ($('dashDateTo')) $('dashDateTo').value = '';
    currentPage = 1;
    updateView();
  }

  /* ---------- Tooltip flotante interactivo ---------- */
  function bindTooltips() {
    const charts = $('dashCharts');
    const tip = $('dashTooltip');
    if (!charts || !tip) return;

    const showTip = (el, clientX, clientY) => {
      const title = el.getAttribute('data-tip-title');
      if (!title) return;
      const val = el.getAttribute('data-tip-val') || '0';
      const pct = el.getAttribute('data-tip-pct') || '0%';
      const tot = el.getAttribute('data-tip-total') || '0';
      const extra = el.getAttribute('data-tip-extra') || '';
      const clickable = el.hasAttribute('data-f-key');
      tip.innerHTML =
        '<div class="dt-title">' + App.esc(title) + '</div>' +
        '<div class="dt-val">Total: <b>' + App.esc(val) + '</b> de ' + App.esc(tot) + ' <span class="dt-pct">(' + App.esc(pct) + ')</span></div>' +
        (extra ? '<div class="dt-extra">' + App.esc(extra) + '</div>' : '') +
        (clickable ? '<div class="dt-hint">Clic para agregar/quitar filtro</div>' : '');
      tip.hidden = false;
      const pad = 14;
      const tw = tip.offsetWidth || 180;
      const th = tip.offsetHeight || 54;
      const x = Math.min(window.innerWidth - tw - 12, clientX + pad);
      const y = clientY - th - 12 > 8 ? clientY - th - 12 : clientY + pad;
      tip.style.left = Math.max(8, x) + 'px';
      tip.style.top = Math.max(8, y) + 'px';
    };

    charts.addEventListener('mousemove', (e) => {
      const target = e.target.closest('[data-tip-title]');
      if (!target) { tip.hidden = true; return; }
      showTip(target, e.clientX, e.clientY);
    });
    charts.addEventListener('mouseleave', () => { tip.hidden = true; });
    charts.addEventListener('click', (e) => {
      const target = e.target.closest('[data-f-key]');
      if (!target) return;
      tip.hidden = true;
      handleChartFilterClick(target.getAttribute('data-f-key'), target.getAttribute('data-f-val'));
    });
  }

  /* ---------- Exportar CSV (todos los filtrados, UTF-8 BOM para Excel) ---------- */
  function exportCSV() {
    if (!lastFilteredList.length) {
      if (App.toastWarning) App.toastWarning('No hay cambios filtrados para exportar.');
      return;
    }
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const headers = ['Código', 'Clase ITIL', 'Tipo', 'Título', 'Solicitante', 'Desarrolladores', 'Prioridad', 'Riesgo', 'Estado', 'PR', 'Versión', 'Creada'];
    const lines = [headers.map(q).join(',')].concat(
      lastFilteredList.map((r) => {
        const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(r) : (r.autor ? r.autor.nombre : '');
        const devs = getDevActors(r).map((d) => d.nombre).join(' / ');
        const ver = r.revision && r.revision.version ? (r.revision.version.numero || r.revision.version.tipo) : '';
        return [
          r.id,
          getClase(r),
          r.tipo === 'tecnica' ? 'Técnica' : 'Usuario',
          r.titulo,
          sol,
          devs,
          r.prioridad || '',
          getRiesgo(r) || 'Sin definir',
          W().normalize(r.estado),
          r.pr && r.pr.numero ? '#' + r.pr.numero : '',
          ver,
          dateOnly(r.creada),
        ].map(q).join(',');
      })
    );
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'reporte-control-cambios-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    if (App.toastSuccess) App.toastSuccess('Reporte CSV exportado (' + lastFilteredList.length + ' registros).');
  }

  function init() {
    const onFilterChange = () => { currentPage = 1; updateView(); };
    if ($('dashSearch')) $('dashSearch').addEventListener('input', onFilterChange);
    if ($('dashDateFrom')) $('dashDateFrom').addEventListener('change', onFilterChange);
    if ($('dashDateTo')) $('dashDateTo').addEventListener('change', onFilterChange);

    // Eventos de filtros multi-selección
    const dashView = $('view-dash');
    if (dashView) {
      dashView.addEventListener('change', (e) => {
        const cb = e.target.closest('input[type="checkbox"][data-ms-key]');
        if (!cb) return;
        const key = cb.getAttribute('data-ms-key');
        const val = cb.value;
        if (cb.checked) {
          if (msState[key].indexOf(val) < 0) msState[key].push(val);
        } else {
          msState[key] = msState[key].filter((x) => x !== val);
        }
        currentPage = 1;
        updateView();
      });
      dashView.addEventListener('click', (e) => {
        const clr = e.target.closest('[data-ms-clear]');
        if (!clr) return;
        const key = clr.getAttribute('data-ms-clear');
        if (msState[key]) {
          msState[key] = [];
          const det = clr.closest('.dash-ms');
          if (det) det.removeAttribute('open');
          currentPage = 1;
          updateView();
        }
      });
    }
    // Cerrar desplegables multi-selección al hacer clic fuera
    document.addEventListener('click', (e) => {
      document.querySelectorAll('.dash-ms[open]').forEach((det) => {
        if (!det.contains(e.target)) det.removeAttribute('open');
      });
    });

    if ($('btnDashReset')) $('btnDashReset').addEventListener('click', resetFilters);
    if ($('dashTimelineToggle')) {
      $('dashTimelineToggle').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tl-mode]');
        if (!btn) return;
        const mode = btn.getAttribute('data-tl-mode');
        if (mode !== 'impl' && mode !== 'creada') return;
        timelineMode = mode;
        $('dashTimelineToggle').querySelectorAll('[data-tl-mode]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        currentPage = 1;
        updateView();
      });
    }
    if ($('btnDashBack')) $('btnDashBack').addEventListener('click', () => App.openHistory());
    if ($('btnDashCsv')) $('btnDashCsv').addEventListener('click', exportCSV);
    if ($('btnDashPrint')) $('btnDashPrint').addEventListener('click', () => window.print());
    if ($('btnHistDash')) $('btnHistDash').addEventListener('click', () => App.openDashboard());

    bindTooltips();

    if ($('dashRows')) {
      $('dashRows').addEventListener('click', (e) => {
        const b = e.target.closest('[data-dash-ver]');
        if (!b) return;
        const rec = App.store.get(b.getAttribute('data-dash-ver'));
        if (rec) App.History.detail(rec);
      });
    }

    if ($('dashPager')) {
      $('dashPager').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-dash-page]');
        if (!btn || btn.disabled) return;
        const dir = btn.getAttribute('data-dash-page');
        if (dir === 'prev' && currentPage > 1) currentPage -= 1;
        else if (dir === 'next') currentPage += 1;
        renderTable(lastFilteredList);
      });
      $('dashPager').addEventListener('change', (e) => {
        if (e.target.id === 'dashPageSize') {
          pageSize = Number(e.target.value) || 5;
          currentPage = 1;
          renderTable(lastFilteredList);
        }
      });
    }
  }

  App.Dashboard = {
    init,
    render,
    computeMetrics,
    filterRecords,
    renderPieSVG,
    renderBarsHTML,
    getClase,
    getSituation,
    getDevActor,
    getDevActors,
    getCommitteeActors,
  };
})();
