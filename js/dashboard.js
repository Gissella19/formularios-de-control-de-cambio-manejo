/* =====================================================================
   dashboard.js — Dashboard / Reportes BI (Business Intelligence).
   Responde métricas clave para sustentación sin dependencias externas:
     · Total de cambios gestionados (desglose Normal / Estándar / Emergencia).
     · Cantidad de cambios de emergencia (activos y cerrados).
     · Estado de los cambios: en proceso / sin finalizar vs. finalizados.
     · Filtros gerenciales: Desarrollador, Comité CCB, Clase, Tipo,
       Situación, Prioridad, Riesgo, Ambiente y Rango de fechas.
     · 6 gráficos (2 circulares SVG + 4 de barras) y tabla auditable.
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});
  const $ = App.byId;
  const W = () => App.Workflow;

  let activeUser = null;

  /* ---------- Extractores de negocio ---------- */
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

  function getDevActor(rec) {
    if (rec.implementador && rec.implementador.usuario) {
      return { usuario: rec.implementador.usuario, nombre: rec.implementador.nombre || rec.implementador.usuario };
    }
    if (rec.autor && rec.autor.rol === 'desarrollador' && rec.autor.usuario) {
      return { usuario: rec.autor.usuario, nombre: rec.autor.nombre || rec.autor.usuario };
    }
    return null;
  }

  function getCommitteeActors(rec) {
    const map = {};
    const add = (u) => {
      if (u && u.usuario) map[u.usuario] = u.nombre || u.usuario;
    };
    add(rec.revisor);
    if (rec.revision && rec.revision.por) add(rec.revision.por);
    if (Array.isArray(rec.actividad)) {
      rec.actividad.forEach((a) => {
        if (a && a.rol === 'comite' && a.usuario) {
          map[a.usuario] = a.nombre || a.usuario;
        }
      });
    }
    return Object.keys(map).map((k) => ({ usuario: k, nombre: map[k] }));
  }

  const getRiesgo = (rec) => (rec.datos && rec.datos.riesgo ? String(rec.datos.riesgo) : '');
  const getAmbiente = (rec) => (rec.datos && rec.datos.ambiente ? String(rec.datos.ambiente) : '');

  function dateOnly(iso) {
    if (!iso) return '';
    return String(iso).slice(0, 10);
  }

  /* ---------- Poblado dinámico de selectores de filtro ---------- */
  function populateSelects(list) {
    // 1. Desarrolladores
    const devSel = $('dashFilterDev');
    if (devSel) {
      const cur = devSel.value || 'todos';
      const devMap = {};
      if (App.store && typeof App.store.developers === 'function') {
        App.store.developers().forEach((d) => { devMap[d.usuario] = d.nombre; });
      }
      list.forEach((r) => {
        const d = getDevActor(r);
        if (d) devMap[d.usuario] = d.nombre;
      });
      const keys = Object.keys(devMap).sort((a, b) => devMap[a].localeCompare(devMap[b]));
      devSel.innerHTML =
        '<option value="todos">Todos los desarrolladores</option>' +
        '<option value="sin">Sin desarrollador asignado</option>' +
        keys.map((k) => '<option value="' + App.esc(k) + '">' + App.esc(devMap[k]) + '</option>').join('');
      if (cur === 'todos' || cur === 'sin' || devMap[cur]) devSel.value = cur;
      else devSel.value = 'todos';
    }

    // 2. Miembros del Comité CCB
    const comSel = $('dashFilterComite');
    if (comSel) {
      const cur = comSel.value || 'todos';
      const comMap = {};
      if (App.store && typeof App.store.committeeMembers === 'function') {
        App.store.committeeMembers().forEach((c) => { comMap[c.usuario] = c.nombre; });
      }
      list.forEach((r) => {
        getCommitteeActors(r).forEach((c) => { comMap[c.usuario] = c.nombre; });
      });
      const keys = Object.keys(comMap).sort((a, b) => comMap[a].localeCompare(comMap[b]));
      comSel.innerHTML =
        '<option value="todos">Todo el comité</option>' +
        '<option value="sin">Sin intervención del comité</option>' +
        keys.map((k) => '<option value="' + App.esc(k) + '">' + App.esc(comMap[k]) + '</option>').join('');
      if (cur === 'todos' || cur === 'sin' || comMap[cur]) comSel.value = cur;
      else comSel.value = 'todos';
    }

    // 3. Ambientes de despliegue
    const ambSel = $('dashFilterAmbiente');
    if (ambSel) {
      const cur = ambSel.value || 'todos';
      const ambs = Array.from(new Set(list.map(getAmbiente).filter(Boolean))).sort();
      ambSel.innerHTML =
        '<option value="todos">Todos los ambientes</option>' +
        ambs.map((a) => '<option value="' + App.esc(a) + '">' + App.esc(a) + '</option>').join('');
      if (cur === 'todos' || ambs.indexOf(cur) >= 0) ambSel.value = cur;
      else ambSel.value = 'todos';
    }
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
      dev: val('dashFilterDev', 'todos'),
      comite: val('dashFilterComite', 'todos'),
      clase: val('dashFilterClase', 'todos'),
      tipo: val('dashFilterTipo', 'todos'),
      situacion: val('dashFilterSituacion', 'todos'),
      prioridad: val('dashFilterPrioridad', 'todos'),
      riesgo: val('dashFilterRiesgo', 'todos'),
      ambiente: val('dashFilterAmbiente', 'todos'),
      from: val('dashDateFrom', ''),
      to: val('dashDateTo', ''),
    };
  }

  function filterRecords(list, f) {
    const tokens = normTxt(f.query).split(/\s+/).filter(Boolean);
    return list.filter((r) => {
      if (tokens.length) {
        const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(r) : '';
        const dev = getDevActor(r);
        const corpus = normTxt([
          r.id,
          r.titulo,
          getClase(r),
          r.estado,
          r.prioridad,
          sol,
          r.autor && r.autor.nombre,
          dev && dev.nombre,
          getRiesgo(r),
          getAmbiente(r),
        ].join(' '));
        if (!tokens.every((t) => corpus.includes(t))) return false;
      }
      if (f.dev && f.dev !== 'todos') {
        const d = getDevActor(r);
        if (f.dev === 'sin') {
          if (r.implementador && r.implementador.usuario) return false;
          if (d) return false;
        } else if (!d || d.usuario !== f.dev) {
          return false;
        }
      }
      if (f.comite && f.comite !== 'todos') {
        const actors = getCommitteeActors(r);
        if (f.comite === 'sin') {
          if (actors.length > 0) return false;
        } else if (!actors.some((c) => c.usuario === f.comite)) {
          return false;
        }
      }
      if (f.clase !== 'todos' && getClase(r) !== f.clase) return false;
      if (f.tipo !== 'todos' && r.tipo !== f.tipo) return false;
      if (f.situacion !== 'todos' && getSituation(r) !== f.situacion) return false;
      if (f.prioridad && f.prioridad !== 'todos' && (r.prioridad || 'Media') !== f.prioridad) return false;
      if (f.riesgo && f.riesgo !== 'todos' && getRiesgo(r) !== f.riesgo) return false;
      if (f.ambiente && f.ambiente !== 'todos' && getAmbiente(r) !== f.ambiente) return false;

      const d = dateOnly(r.creada);
      if (f.from && d && d < f.from) return false;
      if (f.to && d && d > f.to) return false;
      return true;
    });
  }

  /* ---------- Cálculo de KPIs y agregaciones ---------- */
  function computeMetrics(list) {
    const total = list.length;
    const byClase = { Normal: 0, 'Estándar': 0, Emergencia: 0, 'Sin clasificar': 0 };
    const bySituation = { proceso: 0, finalizado: 0, rechazado: 0 };
    const byEstado = {};
    const byPrioridad = { 'Crítica': 0, Alta: 0, Media: 0, Baja: 0 };
    const byRiesgo = { Alto: 0, Medio: 0, Bajo: 0 };
    const bySemver = { Major: 0, Minor: 0, Patch: 0 };
    const byDev = {};
    const byComite = {};
    const byTipo = { tecnica: 0, usuario: 0 };
    let emergenciaActivos = 0;

    W().STATES.forEach((s) => { byEstado[s.id] = 0; });

    list.forEach((r) => {
      const clase = getClase(r);
      byClase[clase] = (byClase[clase] || 0) + 1;

      const sit = getSituation(r);
      bySituation[sit] += 1;
      if (clase === 'Emergencia' && sit === 'proceso') emergenciaActivos += 1;

      const est = W().normalize(r.estado);
      byEstado[est] = (byEstado[est] || 0) + 1;

      if (r.tipo === 'tecnica') byTipo.tecnica += 1;
      else byTipo.usuario += 1;

      const pr = r.prioridad || 'Media';
      if (Object.prototype.hasOwnProperty.call(byPrioridad, pr)) byPrioridad[pr] += 1;

      const rg = getRiesgo(r);
      if (Object.prototype.hasOwnProperty.call(byRiesgo, rg)) byRiesgo[rg] += 1;

      if (r.revision && r.revision.version && r.revision.version.tipo) {
        const vt = r.revision.version.tipo;
        if (Object.prototype.hasOwnProperty.call(bySemver, vt)) bySemver[vt] += 1;
      }

      const dev = getDevActor(r);
      const devLabel = dev ? dev.nombre : 'Sin asignar';
      byDev[devLabel] = (byDev[devLabel] || 0) + 1;

      const coms = getCommitteeActors(r);
      if (coms.length === 0) {
        byComite['Sin intervención'] = (byComite['Sin intervención'] || 0) + 1;
      } else {
        coms.forEach((c) => { byComite[c.nombre] = (byComite[c.nombre] || 0) + 1; });
      }
    });

    const pct = (n) => (total ? Math.round((n / total) * 100) : 0);

    return {
      total,
      byClase,
      bySituation,
      byEstado,
      byPrioridad,
      byRiesgo,
      bySemver,
      byDev,
      byComite,
      byTipo,
      emergenciaActivos,
      pct,
    };
  }

  /* ---------- Render de Gráfico Circular (SVG Dona) ---------- */
  function renderPieSVG(segments, centerValue, centerLabel) {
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
        circles +=
          '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" ' +
          'stroke="' + s.color + '" stroke-width="22" ' +
          'stroke-dasharray="' + len.toFixed(2) + ' ' + Math.max(0, C - len).toFixed(2) + '" ' +
          'stroke-dashoffset="' + (-offset).toFixed(2) + '" ' +
          'transform="rotate(-90 ' + cx + ' ' + cy + ')">' +
          '<title>' + App.esc(s.label) + ': ' + s.value + ' (' + Math.round((s.value / total) * 100) + '%)</title>' +
          '</circle>';
        offset += len;
      });
    }

    const legend = segments
      .map((s) => {
        const p = total ? Math.round((s.value / total) * 100) : 0;
        return (
          '<li class="dash-legend-item">' +
          '<span class="dash-dot" style="background:' + s.color + '"></span>' +
          '<span class="dash-legend-lbl">' + App.esc(s.label) + '</span>' +
          '<strong class="dash-legend-val">' + s.value + ' <small>(' + p + '%)</small></strong>' +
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

  /* ---------- Render de Gráfico de Barras Horizontales ---------- */
  function renderBarsHTML(items, total) {
    if (!items.length) {
      return '<p class="side-note" style="margin:6px 0">No hay registros en este criterio.</p>';
    }
    const maxVal = items.reduce((m, it) => Math.max(m, it.value), 0) || 1;
    return (
      '<div class="dash-bars">' +
      items
        .map((it) => {
          const w = it.value > 0 ? Math.max(4, Math.round((it.value / maxVal) * 100)) : 0;
          const p = total ? Math.round((it.value / total) * 100) : 0;
          return (
            '<div class="dash-bar-row">' +
              '<div class="dash-bar-label" title="' + App.esc(it.label) + '">' + App.esc(it.label) + '</div>' +
              '<div class="dash-bar-track" role="progressbar" aria-valuenow="' + it.value + '" aria-valuemin="0" aria-valuemax="' + maxVal + '">' +
                '<div class="dash-bar-fill" style="width:' + w + '%; background:' + it.color + ';"></div>' +
              '</div>' +
              '<div class="dash-bar-val">' + it.value + ' <small>(' + p + '%)</small></div>' +
            '</div>'
          );
        })
        .join('') +
      '</div>'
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
        '<span class="kpi-sub">Tasa cierre: <b>' + m.pct(m.bySituation.finalizado) + '%</b> · Rechazados: ' + m.bySituation.rechazado + '</span>' +
      '</div>'
    );
  }

  /* ---------- Render de Tabla Resumen ---------- */
  function renderTable(list) {
    const rowsEl = $('dashRows');
    const emptyEl = $('dashEmpty');
    const tableEl = $('dashTable');
    if (!rowsEl || !tableEl) return;

    if (list.length === 0) {
      tableEl.hidden = true;
      if (emptyEl) emptyEl.hidden = false;
      rowsEl.innerHTML = '';
      return;
    }

    tableEl.hidden = false;
    if (emptyEl) emptyEl.hidden = true;

    rowsEl.innerHTML = list
      .map((r) => {
        const clase = getClase(r);
        const sol = App.History && App.History.getSolicitante ? App.History.getSolicitante(r) : (r.autor ? r.autor.nombre : '—');
        const ver = r.revision && r.revision.version ? (r.revision.version.numero || r.revision.version.tipo) : '—';
        const claseCls = clase === 'Emergencia' ? 'clase-eme' : clase === 'Estándar' ? 'clase-est' : 'clase-norm';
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
  }

  /* ---------- Actualización completa de la vista ---------- */
  function updateView() {
    if (!activeUser) return;
    const all = App.store.visibleFor(activeUser).slice().sort((a, b) => String(b.creada).localeCompare(String(a.creada)));
    populateSelects(all);

    const filters = readFilters();
    const filtered = filterRecords(all, filters);
    const m = computeMetrics(filtered);

    if ($('dashCount')) {
      $('dashCount').textContent =
        filtered.length === all.length
          ? all.length + (all.length === 1 ? ' cambio analizado' : ' cambios analizados')
          : filtered.length + ' de ' + all.length + ' cambios';
    }

    if ($('dashKpis')) $('dashKpis').innerHTML = renderKPIs(m);

    // 1. Pastel: Clases de cambio (Normal, Estándar, Emergencia)
    if ($('dashPieClase')) {
      const segsClase = [
        { label: 'Normal', value: m.byClase.Normal, color: '#2563eb' },
        { label: 'Estándar', value: m.byClase['Estándar'], color: '#0d9488' },
        { label: 'Emergencia', value: m.byClase.Emergencia, color: '#dc2626' },
      ];
      if (m.byClase['Sin clasificar'] > 0) {
        segsClase.push({ label: 'Sin clasificar', value: m.byClase['Sin clasificar'], color: '#94a3b8' });
      }
      $('dashPieClase').innerHTML = renderPieSVG(segsClase, m.total, 'Total cambios');
    }

    // 2. Pastel: Situación de cierre (En proceso vs Finalizados vs Rechazados)
    if ($('dashPieEstado')) {
      const segsSit = [
        { label: 'En proceso / Sin finalizar', value: m.bySituation.proceso, color: '#d97706' },
        { label: 'Finalizados (Implementada)', value: m.bySituation.finalizado, color: '#16a34a' },
        { label: 'Rechazados', value: m.bySituation.rechazado, color: '#dc2626' },
      ];
      $('dashPieEstado').innerHTML = renderPieSVG(segsSit, m.bySituation.proceso, 'En proceso');
    }

    // 3. Barras: Estados del flujo
    if ($('dashBarEstados')) {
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
      const barStates = W().STATES.map((s) => ({
        label: s.id,
        value: m.byEstado[s.id] || 0,
        color: stateColors[s.id] || '#2563eb',
      }));
      $('dashBarEstados').innerHTML = renderBarsHTML(barStates, m.total);
    }

    // 4. Barras: Prioridad + Riesgo + Versionamiento Semántico
    if ($('dashBarPrioridad')) {
      const barPrio = [
        { label: 'Crítica', value: m.byPrioridad['Crítica'], color: '#b91c1c' },
        { label: 'Alta', value: m.byPrioridad.Alta, color: '#ea580c' },
        { label: 'Media', value: m.byPrioridad.Media, color: '#d97706' },
        { label: 'Baja', value: m.byPrioridad.Baja, color: '#16a34a' },
      ];
      const extraHtml =
        '<div class="dash-semver-box">' +
          '<span class="dash-semver-title">Riesgo:</span>' +
          '<span class="dash-semver-pill">Alto: <b>' + m.byRiesgo.Alto + '</b></span>' +
          '<span class="dash-semver-pill">Medio: <b>' + m.byRiesgo.Medio + '</b></span>' +
          '<span class="dash-semver-pill">Bajo: <b>' + m.byRiesgo.Bajo + '</b></span>' +
        '</div>' +
        '<div class="dash-semver-box" style="margin-top:8px; padding-top:8px;">' +
          '<span class="dash-semver-title">Versiones:</span>' +
          '<span class="dash-semver-pill">Major: <b>' + m.bySemver.Major + '</b></span>' +
          '<span class="dash-semver-pill">Minor: <b>' + m.bySemver.Minor + '</b></span>' +
          '<span class="dash-semver-pill">Patch: <b>' + m.bySemver.Patch + '</b></span>' +
        '</div>';
      $('dashBarPrioridad').innerHTML = renderBarsHTML(barPrio, m.total) + extraHtml;
    }

    // 5. Barras: Carga por Desarrollador
    if ($('dashBarDevs')) {
      const devItems = Object.keys(m.byDev)
        .sort((a, b) => m.byDev[b] - m.byDev[a])
        .map((k) => ({
          label: k,
          value: m.byDev[k],
          color: k === 'Sin asignar' ? '#94a3b8' : '#2563eb',
        }));
      $('dashBarDevs').innerHTML = renderBarsHTML(devItems, m.total);
    }

    // 6. Barras: Gestión por Miembro del Comité CCB
    if ($('dashBarComite')) {
      const comItems = Object.keys(m.byComite)
        .sort((a, b) => m.byComite[b] - m.byComite[a])
        .map((k) => ({
          label: k,
          value: m.byComite[k],
          color: k === 'Sin intervención' ? '#94a3b8' : '#7c3aed',
        }));
      $('dashBarComite').innerHTML = renderBarsHTML(comItems, m.total);
    }

    renderTable(filtered);
  }

  function render(user) {
    activeUser = user;
    updateView();
  }

  function resetFilters() {
    [
      'dashFilterDev', 'dashFilterComite', 'dashFilterClase', 'dashFilterTipo',
      'dashFilterSituacion', 'dashFilterPrioridad', 'dashFilterRiesgo', 'dashFilterAmbiente',
    ].forEach((id) => {
      if ($(id)) $(id).value = 'todos';
    });
    if ($('dashSearch')) $('dashSearch').value = '';
    if ($('dashDateFrom')) $('dashDateFrom').value = '';
    if ($('dashDateTo')) $('dashDateTo').value = '';
    updateView();
  }

  function init() {
    if ($('dashSearch')) $('dashSearch').addEventListener('input', updateView);
    const ids = [
      'dashFilterDev', 'dashFilterComite', 'dashFilterClase', 'dashFilterTipo',
      'dashFilterSituacion', 'dashFilterPrioridad', 'dashFilterRiesgo', 'dashFilterAmbiente',
      'dashDateFrom', 'dashDateTo',
    ];
    ids.forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', updateView);
    });
    if ($('btnDashReset')) $('btnDashReset').addEventListener('click', resetFilters);
    if ($('btnDashBack')) $('btnDashBack').addEventListener('click', () => App.openHistory());
    if ($('btnDashPrint')) $('btnDashPrint').addEventListener('click', () => window.print());
    if ($('btnHistDash')) $('btnHistDash').addEventListener('click', () => App.openDashboard());

    if ($('dashRows')) {
      $('dashRows').addEventListener('click', (e) => {
        const b = e.target.closest('[data-dash-ver]');
        if (!b) return;
        const rec = App.store.get(b.getAttribute('data-dash-ver'));
        if (rec) App.History.detail(rec);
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
    getCommitteeActors,
  };
})();
