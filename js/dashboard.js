/* =====================================================================
   dashboard.js — Dashboard / Reportes BI interactivo (estilo Power BI).
   Sin dependencias externas:
     · 8 visualizaciones interactivas (2 circulares SVG, 4 barras,
       1 columnas de evolución temporal y 1 matriz Prioridad x Riesgo).
     · Tooltips flotantes al pasar el cursor sobre cualquier métrica.
     · Cross-filtering en un clic sobre cualquier gráfico o leyenda.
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

  function canonicalUserName(usuario, fallback) {
    if (!usuario) return fallback || '';
    if (App.store && typeof App.store.allUsers === 'function') {
      const found = App.store.allUsers().find((u) => u.user === usuario);
      if (found && found.name) return found.name;
    }
    return fallback || usuario;
  }

  function getDevActor(rec) {
    if (rec.implementador && rec.implementador.usuario) {
      return {
        usuario: rec.implementador.usuario,
        nombre: canonicalUserName(rec.implementador.usuario, rec.implementador.nombre),
      };
    }
    if (rec.autor && rec.autor.rol === 'desarrollador' && rec.autor.usuario) {
      return {
        usuario: rec.autor.usuario,
        nombre: canonicalUserName(rec.autor.usuario, rec.autor.nombre),
      };
    }
    return null;
  }

  function getCommitteeActors(rec) {
    const map = {};
    const add = (u) => {
      if (u && u.usuario) map[u.usuario] = canonicalUserName(u.usuario, u.nombre);
    };
    add(rec.asignado);
    add(rec.revisor);
    if (rec.revision && rec.revision.por) add(rec.revision.por);
    if (Array.isArray(rec.actividad)) {
      rec.actividad.forEach((a) => {
        if (a && a.rol === 'comite' && a.usuario) {
          map[a.usuario] = canonicalUserName(a.usuario, a.nombre);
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

  function fmtPct(n, total) {
    if (!total) return '0%';
    const raw = (n / total) * 100;
    return (Number.isInteger(raw) ? raw.toFixed(0) : raw.toFixed(1)) + '%';
  }

  /* ---------- Poblado dinámico de selectores de filtro ---------- */
  function populateSelects(list) {
    devNameToUser = {};
    comNameToUser = {};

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
      Object.keys(devMap).forEach((u) => { devNameToUser[devMap[u]] = u; });
      const keys = Object.keys(devMap).sort((a, b) => devMap[a].localeCompare(devMap[b]));
      devSel.innerHTML =
        '<option value="todos">Todos los desarrolladores</option>' +
        '<option value="sin">Sin desarrollador asignado</option>' +
        keys.map((k) => '<option value="' + App.esc(k) + '">' + App.esc(devMap[k]) + '</option>').join('');
      if (cur === 'todos' || cur === 'sin' || devMap[cur]) devSel.value = cur;
      else devSel.value = 'todos';
    }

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
      Object.keys(comMap).forEach((u) => { comNameToUser[comMap[u]] = u; });
      const keys = Object.keys(comMap).sort((a, b) => comMap[a].localeCompare(comMap[b]));
      comSel.innerHTML =
        '<option value="todos">Todo el comité</option>' +
        '<option value="sin">Sin intervención del comité</option>' +
        keys.map((k) => '<option value="' + App.esc(k) + '">' + App.esc(comMap[k]) + '</option>').join('');
      if (cur === 'todos' || cur === 'sin' || comMap[cur]) comSel.value = cur;
      else comSel.value = 'todos';
    }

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
    const byDate = {};
    const matrixPrioRiesgo = {};
    let emergenciaActivos = 0;

    W().STATES.forEach((s) => { byEstado[s.id] = 0; });
    ['Crítica', 'Alta', 'Media', 'Baja'].forEach((p) => {
      matrixPrioRiesgo[p] = { Alto: 0, Medio: 0, Bajo: 0, 'Sin definir': 0 };
    });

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

      if (matrixPrioRiesgo[pr]) {
        const rgKey = Object.prototype.hasOwnProperty.call(byRiesgo, rg) ? rg : 'Sin definir';
        matrixPrioRiesgo[pr][rgKey] += 1;
      }

      const day = dateOnly(r.creada) || 'Sin fecha';
      byDate[day] = (byDate[day] || 0) + 1;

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
      byDate,
      matrixPrioRiesgo,
      emergenciaActivos,
      pct,
    };
  }

  /* ---------- Banner discreto de estado de filtros (estilo Power BI) ---------- */
  function selectedLabel(id) {
    const el = $(id);
    if (!el || !el.options || el.selectedIndex < 0) return '';
    return el.options[el.selectedIndex].textContent.trim();
  }

  function renderFilterStatus(all, filtered, filters, m) {
    const box = $('dashFilterStatus');
    if (!box) return;

    const parts = [];
    if (filters.query && filters.query.trim()) parts.push('Búsqueda: «' + filters.query.trim() + '»');
    if (filters.dev !== 'todos') parts.push('Desarrollador: ' + selectedLabel('dashFilterDev'));
    if (filters.comite !== 'todos') parts.push('Comité CCB: ' + selectedLabel('dashFilterComite'));
    if (filters.clase !== 'todos') parts.push('Clase: ' + filters.clase);
    if (filters.tipo !== 'todos') parts.push('Tipo: ' + (filters.tipo === 'tecnica' ? 'Técnica (CR)' : 'Usuario (RFC)'));
    if (filters.situacion !== 'todos') {
      const sitLbl = filters.situacion === 'finalizado' ? 'Finalizados' : filters.situacion === 'rechazado' ? 'Rechazados' : 'En proceso';
      parts.push('Situación: ' + sitLbl);
    }
    if (filters.prioridad !== 'todos') parts.push('Prioridad: ' + filters.prioridad);
    if (filters.riesgo !== 'todos') parts.push('Riesgo: ' + filters.riesgo);
    if (filters.ambiente !== 'todos') parts.push('Ambiente: ' + filters.ambiente);
    if (filters.from && filters.to && filters.from === filters.to) parts.push('Fecha: ' + filters.from);
    else {
      if (filters.from) parts.push('Desde: ' + filters.from);
      if (filters.to) parts.push('Hasta: ' + filters.to);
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

  /* ---------- Render de Gráfico de Columnas Verticales (Evolución Temporal) ---------- */
  function renderColumnsHTML(byDate, total, activeDate) {
    const days = Object.keys(byDate).sort();
    if (!days.length) {
      return '<p class="side-note" style="margin:6px 0">Sin registros en el rango de fechas.</p>';
    }
    const maxVal = days.reduce((m, d) => Math.max(m, byDate[d]), 0) || 1;
    return (
      '<div class="dash-cols">' +
      days
        .map((d) => {
          const val = byDate[d];
          const h = val > 0 ? Math.max(10, Math.round((val / maxVal) * 100)) : 0;
          const p = fmtPct(val, total);
          const shortDate = d.length === 10 ? d.slice(8, 10) + '/' + d.slice(5, 7) : d;
          const isAct = activeDate && activeDate === d;
          return (
            '<div class="dash-col-item is-clickable' + (isAct ? ' is-active' : '') + '" ' +
            'data-f-key="fecha" data-f-val="' + App.esc(d) + '" ' +
            'data-tip-title="Fecha ' + App.esc(d) + '" data-tip-val="' + val + '" data-tip-pct="' + p + '" data-tip-total="' + total + '">' +
              '<span class="dash-col-num">' + val + '</span>' +
              '<div class="dash-col-track"><div class="dash-col-fill" style="height:' + h + '%;"></div></div>' +
              '<span class="dash-col-lbl">' + App.esc(shortDate) + '</span>' +
            '</div>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  /* ---------- Render de Matriz de Control Operativo (Prioridad x Riesgo) ---------- */
  function renderMatrixHTML(matrix, total, filters) {
    const prios = ['Crítica', 'Alta', 'Media', 'Baja'];
    const riesgos = ['Alto', 'Medio', 'Bajo'];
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
              ? (r === 'Alto' ? 'rgba(220,38,38,' + alpha + ')' : r === 'Medio' ? 'rgba(217,119,6,' + alpha + ')' : 'rgba(22,163,74,' + alpha + ')')
              : 'transparent';
            const isAct = filters.prioridad === p && filters.riesgo === r;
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

    return (
      '<table class="dash-matrix">' +
        '<thead><tr><th>Prioridad \\ Riesgo</th><th>Alto</th><th>Medio</th><th>Bajo</th><th>Total</th></tr></thead>' +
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
        '<span class="kpi-sub">Tasa cierre: <b>' + m.pct(m.bySituation.finalizado) + '%</b> · Rechazados: ' + m.bySituation.rechazado + '</span>' +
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

  /* ---------- Cross-filtering al hacer clic en cualquier gráfico ---------- */
  function toggleSelectFilter(selectId, value) {
    const el = $(selectId);
    if (!el) return;
    el.value = el.value === value ? 'todos' : value;
    currentPage = 1;
    updateView();
  }

  function handleChartFilterClick(key, val) {
    if (!key) return;
    if (key === 'clase') toggleSelectFilter('dashFilterClase', val);
    else if (key === 'situacion') toggleSelectFilter('dashFilterSituacion', val);
    else if (key === 'prioridad') toggleSelectFilter('dashFilterPrioridad', val);
    else if (key === 'riesgo') toggleSelectFilter('dashFilterRiesgo', val);
    else if (key === 'dev') toggleSelectFilter('dashFilterDev', val);
    else if (key === 'comite') toggleSelectFilter('dashFilterComite', val);
    else if (key === 'estado') {
      const s = $('dashSearch');
      if (s) {
        s.value = s.value.trim().toLowerCase() === val.toLowerCase() ? '' : val;
        currentPage = 1;
        updateView();
      }
    } else if (key === 'fecha') {
      const f = $('dashDateFrom');
      const t = $('dashDateTo');
      if (f && t) {
        if (f.value === val && t.value === val) { f.value = ''; t.value = ''; }
        else { f.value = val; t.value = val; }
        currentPage = 1;
        updateView();
      }
    } else if (key === 'matriz') {
      const parts = String(val).split('|');
      const pEl = $('dashFilterPrioridad');
      const rEl = $('dashFilterRiesgo');
      if (pEl && rEl && parts.length === 2) {
        if (pEl.value === parts[0] && rEl.value === parts[1]) {
          pEl.value = 'todos';
          rEl.value = 'todos';
        } else {
          pEl.value = parts[0];
          rEl.value = parts[1];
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
    const m = computeMetrics(filtered);

    if ($('dashCount')) {
      $('dashCount').textContent =
        filtered.length === all.length
          ? all.length + (all.length === 1 ? ' cambio analizado' : ' cambios analizados')
          : filtered.length + ' de ' + all.length + ' cambios';
    }

    renderFilterStatus(all, filtered, filters, m);
    if ($('dashKpis')) $('dashKpis').innerHTML = renderKPIs(m);

    // 1. Pastel: Clases de cambio
    if ($('dashPieClase')) {
      const segsClase = [
        { label: 'Normal', value: m.byClase.Normal, color: '#2563eb', filterValue: 'Normal', active: filters.clase === 'Normal' },
        { label: 'Estándar', value: m.byClase['Estándar'], color: '#0d9488', filterValue: 'Estándar', active: filters.clase === 'Estándar' },
        { label: 'Emergencia', value: m.byClase.Emergencia, color: '#dc2626', filterValue: 'Emergencia', active: filters.clase === 'Emergencia' },
      ];
      if (m.byClase['Sin clasificar'] > 0) {
        segsClase.push({ label: 'Sin clasificar', value: m.byClase['Sin clasificar'], color: '#94a3b8' });
      }
      $('dashPieClase').innerHTML = renderPieSVG(segsClase, m.total, 'Total cambios', 'clase');
    }

    // 2. Pastel: Situación de cierre (muestra Finalizados / tasa real en el centro)
    if ($('dashPieEstado')) {
      const segsSit = [
        { label: 'Finalizados (Implementada)', value: m.bySituation.finalizado, color: '#16a34a', filterValue: 'finalizado', active: filters.situacion === 'finalizado' },
        { label: 'En proceso / Sin finalizar', value: m.bySituation.proceso, color: '#d97706', filterValue: 'proceso', active: filters.situacion === 'proceso' },
        { label: 'Rechazados', value: m.bySituation.rechazado, color: '#dc2626', filterValue: 'rechazado', active: filters.situacion === 'rechazado' },
      ];
      $('dashPieEstado').innerHTML = renderPieSVG(segsSit, m.bySituation.finalizado, 'Finalizados', 'situacion');
    }

    // 3. Columnas: Evolución temporal por fecha
    if ($('dashColTimeline')) {
      const activeDay = filters.from && filters.from === filters.to ? filters.from : '';
      $('dashColTimeline').innerHTML = renderColumnsHTML(m.byDate, m.total, activeDay);
    }

    // 4. Matriz operativa: Prioridad x Riesgo
    if ($('dashMatrixPrioRiesgo')) {
      $('dashMatrixPrioRiesgo').innerHTML = renderMatrixHTML(m.matrixPrioRiesgo, m.total, filters);
    }

    // 5. Barras: Estados del flujo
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
        filterValue: s.id,
        active: normTxt(filters.query) === normTxt(s.id),
      }));
      $('dashBarEstados').innerHTML = renderBarsHTML(barStates, m.total, 'estado');
    }

    // 6. Barras: Prioridad + Riesgo + Versionamiento Semántico
    if ($('dashBarPrioridad')) {
      const barPrio = [
        { label: 'Crítica', value: m.byPrioridad['Crítica'], color: '#b91c1c', filterValue: 'Crítica', active: filters.prioridad === 'Crítica' },
        { label: 'Alta', value: m.byPrioridad.Alta, color: '#ea580c', filterValue: 'Alta', active: filters.prioridad === 'Alta' },
        { label: 'Media', value: m.byPrioridad.Media, color: '#d97706', filterValue: 'Media', active: filters.prioridad === 'Media' },
        { label: 'Baja', value: m.byPrioridad.Baja, color: '#16a34a', filterValue: 'Baja', active: filters.prioridad === 'Baja' },
      ];
      const riskPill = (lbl, val) =>
        '<button type="button" class="dash-semver-pill is-clickable' + (filters.riesgo === lbl ? ' is-active' : '') + '" ' +
        'data-f-key="riesgo" data-f-val="' + lbl + '" ' +
        'data-tip-title="Riesgo ' + lbl + '" data-tip-val="' + val + '" data-tip-pct="' + fmtPct(val, m.total) + '" data-tip-total="' + m.total + '">' +
        lbl + ': <b>' + val + '</b></button>';
      const extraHtml =
        '<div class="dash-semver-box">' +
          '<span class="dash-semver-title">Riesgo:</span>' +
          riskPill('Alto', m.byRiesgo.Alto) +
          riskPill('Medio', m.byRiesgo.Medio) +
          riskPill('Bajo', m.byRiesgo.Bajo) +
        '</div>' +
        '<div class="dash-semver-box" style="margin-top:8px; padding-top:8px;">' +
          '<span class="dash-semver-title">Versiones:</span>' +
          '<span class="dash-semver-pill" data-tip-title="Versión Major" data-tip-val="' + m.bySemver.Major + '" data-tip-pct="' + fmtPct(m.bySemver.Major, m.total) + '" data-tip-total="' + m.total + '">Major: <b>' + m.bySemver.Major + '</b></span>' +
          '<span class="dash-semver-pill" data-tip-title="Versión Minor" data-tip-val="' + m.bySemver.Minor + '" data-tip-pct="' + fmtPct(m.bySemver.Minor, m.total) + '" data-tip-total="' + m.total + '">Minor: <b>' + m.bySemver.Minor + '</b></span>' +
          '<span class="dash-semver-pill" data-tip-title="Versión Patch" data-tip-val="' + m.bySemver.Patch + '" data-tip-pct="' + fmtPct(m.bySemver.Patch, m.total) + '" data-tip-total="' + m.total + '">Patch: <b>' + m.bySemver.Patch + '</b></span>' +
        '</div>';
      $('dashBarPrioridad').innerHTML = renderBarsHTML(barPrio, m.total, 'prioridad') + extraHtml;
    }

    // 7. Barras: Carga por Desarrollador
    if ($('dashBarDevs')) {
      const devItems = Object.keys(m.byDev)
        .sort((a, b) => m.byDev[b] - m.byDev[a])
        .map((k) => {
          const fVal = k === 'Sin asignar' ? 'sin' : (devNameToUser[k] || null);
          return {
            label: k,
            value: m.byDev[k],
            color: k === 'Sin asignar' ? '#94a3b8' : '#2563eb',
            filterValue: fVal,
            active: fVal !== null && filters.dev === fVal,
          };
        });
      $('dashBarDevs').innerHTML = renderBarsHTML(devItems, m.total, 'dev');
    }

    // 8. Barras: Gestión por Miembro del Comité CCB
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
            active: fVal !== null && filters.comite === fVal,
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
    [
      'dashFilterDev', 'dashFilterComite', 'dashFilterClase', 'dashFilterTipo',
      'dashFilterSituacion', 'dashFilterPrioridad', 'dashFilterRiesgo', 'dashFilterAmbiente',
    ].forEach((id) => {
      if ($(id)) $(id).value = 'todos';
    });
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
      const clickable = el.hasAttribute('data-f-key');
      tip.innerHTML =
        '<div class="dt-title">' + App.esc(title) + '</div>' +
        '<div class="dt-val">Total: <b>' + App.esc(val) + '</b> de ' + App.esc(tot) + ' <span class="dt-pct">(' + App.esc(pct) + ')</span></div>' +
        (clickable ? '<div class="dt-hint">Clic para filtrar</div>' : '');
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

  function init() {
    const onFilterChange = () => { currentPage = 1; updateView(); };
    if ($('dashSearch')) $('dashSearch').addEventListener('input', onFilterChange);
    const ids = [
      'dashFilterDev', 'dashFilterComite', 'dashFilterClase', 'dashFilterTipo',
      'dashFilterSituacion', 'dashFilterPrioridad', 'dashFilterRiesgo', 'dashFilterAmbiente',
      'dashDateFrom', 'dashDateTo',
    ];
    ids.forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', onFilterChange);
    });
    if ($('btnDashReset')) $('btnDashReset').addEventListener('click', resetFilters);
    if ($('btnDashBack')) $('btnDashBack').addEventListener('click', () => App.openHistory());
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
    getCommitteeActors,
  };
})();
