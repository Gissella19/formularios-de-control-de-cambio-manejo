/* =====================================================================
   store.js — Cuentas, sesión y solicitudes con sincronización en Supabase
   y respaldo inmediato en memoria / localStorage.
   ===================================================================== */
(function () {
  'use strict';
  const App = (window.App = window.App || {});

  const KEY_REQ = 'rfc-solicitudes';
  const KEY_USR = 'rfc-usuarios';
  const KEY_SES = 'rfc-sesion';

  const DEFAULT_USERS = [
    { user: 'admin', pass: 'admin123', role: 'admin', name: 'Administrador SCM', email: 'admin@empresa.com', cargo: 'Administrador de cuentas', superadmin: true, githubUser: '', activo: true },
    { user: 'dev', pass: 'dev123', role: 'desarrollador', name: 'Desarrollador Demo', email: 'dev@empresa.com', cargo: 'Desarrollador Backend', superadmin: false, githubUser: 'Gissella19', activo: true },
    { user: 'dev2', pass: 'dev123', role: 'desarrollador', name: 'Desarrollador Dos', email: 'dev2@empresa.com', cargo: 'Desarrollador Frontend', superadmin: false, githubUser: '', activo: true },
    { user: 'usuario', pass: 'user123', role: 'usuario', name: 'Usuario Demo', email: 'usuario@empresa.com', cargo: 'Cliente interno', superadmin: false, githubUser: '', activo: true },
    { user: 'comite', pass: 'comite123', role: 'comite', name: 'Comité CCB', email: 'comite@empresa.com', cargo: 'Presidente del comité', superadmin: true, githubUser: '', activo: true },
    { user: 'gisselle', pass: 'gisselle123', role: 'comite', name: 'Gisselle', email: 'gisselle@empresa.com', cargo: 'Miembro del comité', superadmin: false, githubUser: 'Gissella19', activo: true },
    { user: 'diego', pass: 'diego123', role: 'comite', name: 'Diego', email: 'diego@empresa.com', cargo: 'Miembro del comité', superadmin: false, githubUser: '', activo: true },
    { user: 'fernando', pass: 'fernando123', role: 'comite', name: 'Fernando', email: 'fernando@empresa.com', cargo: 'Miembro del comité', superadmin: false, githubUser: '', activo: true },
  ];

  const mem = { req: [], users: DEFAULT_USERS.slice(), ses: null };
  let sbClient = null;
  let sbReady = false;

  function getClient() {
    if (sbClient) return sbClient;
    if (
      typeof window !== 'undefined' &&
      window.supabase &&
      typeof window.supabase.createClient === 'function' &&
      App.SUPABASE_URL &&
      App.SUPABASE_PUBLISHABLE_KEY
    ) {
      sbClient = window.supabase.createClient(App.SUPABASE_URL, App.SUPABASE_PUBLISHABLE_KEY);
    }
    return sbClient;
  }

  function area(kind) {
    try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch (e) { return null; }
  }

  function readReq() {
    try {
      const st = area('local');
      const raw = st && st.getItem(KEY_REQ);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length >= mem.req.length) mem.req = parsed;
      }
    } catch (e) { /* usar memoria */ }
    return mem.req;
  }

  function writeReq(list) {
    mem.req = list;
    try { const st = area('local'); if (st) st.setItem(KEY_REQ, JSON.stringify(list)); } catch (e) { /* solo memoria */ }
  }

  function readUsers() {
    try {
      const st = area('local');
      const raw = st && st.getItem(KEY_USR);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) {
          mem.users = parsed;
          return mem.users;
        }
      }
    } catch (e) { /* usar memoria */ }
    return mem.users;
  }

  function writeUsers(list) {
    mem.users = list;
    try { const st = area('local'); if (st) st.setItem(KEY_USR, JSON.stringify(list)); } catch (e) { /* solo memoria */ }
  }

  function publicUser(u) {
    return {
      usuario: u.user,
      role: u.role,
      name: u.name,
      email: u.email,
      cargo: u.cargo || '',
      superadmin: !!u.superadmin,
      githubUser: u.githubUser || '',
      activo: u.activo !== false,
    };
  }

  /* ---------- Mapeo Supabase <-> App ---------- */
  function rowToUser(row) {
    return {
      user: row.usuario,
      pass: row.password,
      role: row.rol,
      name: row.nombre,
      email: row.correo,
      cargo: row.cargo || '',
      superadmin: !!row.superadmin,
      githubUser: row.github_user || '',
      activo: row.activo !== false,
    };
  }

  function userToRow(u) {
    return {
      usuario: u.user,
      password: u.pass,
      nombre: u.name,
      correo: u.email,
      rol: u.role,
      cargo: u.cargo || '',
      superadmin: !!u.superadmin,
      github_user: u.githubUser || '',
      activo: u.activo !== false,
    };
  }

  function recToRow(r) {
    const d = r.datos || {};
    const sol = r.solicitante || {};
    const pr = r.pr || {};
    const rev = r.revision || {};
    const ver = rev.version || {};
    const git = r.git || {};
    const validClase = ['Normal', 'Estándar', 'Emergencia'].indexOf(d.claseCambio) >= 0 ? d.claseCambio : null;
    const validVerTipo = ['Major', 'Minor', 'Patch'].indexOf(ver.tipo) >= 0 ? ver.tipo : null;
    const validPrio = ['Crítica', 'Alta', 'Media', 'Baja'].indexOf(r.prioridad) >= 0 ? r.prioridad : 'Media';

    return {
      id: r.id,
      tipo: r.tipo === 'tecnica' ? 'tecnica' : 'usuario',
      clase_cambio: validClase,
      titulo: r.titulo || 'Sin título',
      estado: r.estado || 'Recibida',
      prioridad: validPrio,
      fecha_solicitud: d.fechaSolicitud || null,
      fecha_deseada: r.fechaDeseada || null,
      solicitante_nombre: d.solicitante || sol.nombre || (r.autor && r.autor.nombre) || 'Solicitante',
      solicitante_correo: d.correo || sol.correo || (r.autor && r.autor.correo) || '',
      departamento_area: d.departamento || sol.area || '',
      autor_usuario: r.autor && r.autor.usuario && r.autor.usuario !== 'publico' ? r.autor.usuario : null,
      revisor_usuario: r.asignado && r.asignado.usuario ? r.asignado.usuario : null,
      implementador_usuario: r.implementador && r.implementador.usuario ? r.implementador.usuario : null,
      rollout_plan: d.rollout || '',
      backout_plan: d.rollback || '',
      riesgo: d.riesgo || '',
      ambiente: d.ambiente || '',
      git_repositorio: git.repositorio || d.repositorio || '',
      git_rama: git.rama || d.ramaOrigen || '',
      pr_numero: pr.numero || null,
      pr_url: pr.url || '',
      pr_revisado: !!rev.prRevisado,
      merge_develop: !!rev.mergeDevelop,
      version_tipo: validVerTipo,
      version_numero: ver.numero || '',
      datos_completos: {
        datos: r.datos || null,
        solicitante: r.solicitante || null,
        cambio: r.cambio || null,
        planificacion: r.planificacion || null,
        autor: r.autor || null,
        asignado: r.asignado || null,
        implementador: r.implementador || null,
        git: r.git || null,
        pr: r.pr || null,
        revision: r.revision || null,
      },
      secciones: r.secciones || [],
      creada_en: r.creada || new Date().toISOString(),
      actualizada_en: r.actualizada || r.creada || new Date().toISOString(),
    };
  }

  function rowToRec(row, votosRows, actRows) {
    const extra = row.datos_completos || {};
    const rec = {
      id: row.id,
      tipo: row.tipo,
      estado: row.estado,
      prioridad: row.prioridad,
      titulo: row.titulo,
      fechaDeseada: row.fecha_deseada || '',
      creada: row.creada_en,
      actualizada: row.actualizada_en,
      autor: extra.autor || (row.autor_usuario ? { usuario: row.autor_usuario, nombre: row.solicitante_nombre, correo: row.solicitante_correo } : { usuario: 'publico', nombre: row.solicitante_nombre, correo: row.solicitante_correo, rol: 'usuario' }),
      asignado: extra.asignado || (row.revisor_usuario ? { usuario: row.revisor_usuario, nombre: row.revisor_usuario } : null),
      implementador: extra.implementador || (row.implementador_usuario ? { usuario: row.implementador_usuario, nombre: row.implementador_usuario } : null),
      datos: extra.datos || undefined,
      solicitante: extra.solicitante || undefined,
      cambio: extra.cambio || undefined,
      planificacion: extra.planificacion || undefined,
      git: extra.git || (row.git_rama ? { repositorio: row.git_repositorio, rama: row.git_rama } : undefined),
      pr: extra.pr || (row.pr_numero ? { numero: row.pr_numero, url: row.pr_url, ref: '#' + row.pr_numero } : undefined),
      revision: extra.revision || (row.pr_revisado || row.merge_develop || row.version_tipo
        ? { prRevisado: row.pr_revisado, mergeDevelop: row.merge_develop, version: row.version_tipo ? { tipo: row.version_tipo, numero: row.version_numero || '' } : null }
        : undefined),
      secciones: row.secciones || [],
      votos: (votosRows || []).map((v) => ({
        usuario: v.usuario,
        nombre: v.nombre,
        voto: v.voto,
        comentario: v.comentario || '',
        fecha: v.votado_en,
      })),
      actividad: (actRows || []).map((a) =>
        Object.assign(
          { tipo: a.tipo, fecha: a.creado_en, usuario: a.actor_usuario, nombre: a.actor_nombre, rol: a.actor_rol },
          a.detalle || {}
        )
      ),
    };
    return rec;
  }

  /* ---------- Sincronización asíncrona con Supabase ---------- */
  async function pushRecordToSupabase(rec) {
    const sb = getClient();
    if (!sb) return;
    try {
      const row = recToRow(rec);
      await sb.from('solicitudes').upsert(row, { onConflict: 'id' });

      if (Array.isArray(rec.votos) && rec.votos.length) {
        const votoRows = rec.votos.map((v) => ({
          solicitud_id: rec.id,
          usuario: v.usuario,
          nombre: v.nombre,
          voto: v.voto,
          comentario: v.comentario || '',
          votado_en: v.fecha || new Date().toISOString(),
        }));
        await sb.from('solicitud_votos').upsert(votoRows, { onConflict: 'solicitud_id,usuario' });
      }

      if (Array.isArray(rec.actividad) && rec.actividad.length) {
        await sb.from('solicitud_actividad').delete().eq('solicitud_id', rec.id);
        const actRows = rec.actividad.map((a) => {
          const det = Object.assign({}, a);
          delete det.tipo;
          delete det.fecha;
          delete det.usuario;
          delete det.nombre;
          delete det.rol;
          return {
            solicitud_id: rec.id,
            tipo: a.tipo,
            actor_usuario: a.usuario || '',
            actor_nombre: a.nombre || 'Sistema',
            actor_rol: a.rol || '',
            detalle: det,
            creado_en: a.fecha || new Date().toISOString(),
          };
        });
        await sb.from('solicitud_actividad').insert(actRows);
      }
    } catch (e) {
      /* Respaldo local intacto si falla la red */
    }
  }

  async function syncFromSupabase() {
    const sb = getClient();
    if (!sb) return false;
    try {
      const [uRes, sRes, vRes, aRes] = await Promise.all([
        sb.from('usuarios').select('*').order('creado_en', { ascending: true }),
        sb.from('solicitudes').select('*').order('creada_en', { ascending: false }),
        sb.from('solicitud_votos').select('*'),
        sb.from('solicitud_actividad').select('*').order('creado_en', { ascending: true }),
      ]);

      if (uRes && !uRes.error && Array.isArray(uRes.data) && uRes.data.length) {
        writeUsers(uRes.data.map(rowToUser));
      }

      if (sRes && !sRes.error && Array.isArray(sRes.data)) {
        const votosMap = {};
        (vRes && vRes.data ? vRes.data : []).forEach((v) => {
          votosMap[v.solicitud_id] = votosMap[v.solicitud_id] || [];
          votosMap[v.solicitud_id].push(v);
        });
        const actMap = {};
        (aRes && aRes.data ? aRes.data : []).forEach((a) => {
          actMap[a.solicitud_id] = actMap[a.solicitud_id] || [];
          actMap[a.solicitud_id].push(a);
        });

        const remoteRecs = sRes.data.map((row) => rowToRec(row, votosMap[row.id], actMap[row.id]));
        // Si había registros locales que aún no estaban en Supabase, los conservamos y subimos
        const localOnly = readReq().filter((lr) => !remoteRecs.some((rr) => rr.id === lr.id));
        localOnly.forEach((lr) => pushRecordToSupabase(lr));
        writeReq(remoteRecs.concat(localOnly));
      }
      sbReady = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  App.store = {
    isCloudConnected: () => sbReady,
    sync: syncFromSupabase,

    /* ---- Sesión ---- */
    login(user, pass) {
      const name = String(user || '').trim().toLowerCase();
      const u = readUsers().find((x) => x.user === name && x.pass === pass && x.activo !== false);
      if (!u) return null;
      mem.ses = u.user;
      try { const st = area('session'); if (st) st.setItem(KEY_SES, u.user); } catch (e) { /* memoria */ }
      return publicUser(u);
    },
    session() {
      let name = mem.ses;
      try { const st = area('session'); const v = st && st.getItem(KEY_SES); if (v) name = v; } catch (e) { /* memoria */ }
      const u = readUsers().find((x) => x.user === name && x.activo !== false);
      return u ? publicUser(u) : null;
    },
    logout() {
      mem.ses = null;
      try { const st = area('session'); if (st) st.removeItem(KEY_SES); } catch (e) { /* nada */ }
    },

    /* ---- Gestión de Usuarios (Rol Administrador) ---- */
    allUsers() {
      return readUsers().map((u) => Object.assign({}, u));
    },
    async createUser(u) {
      const list = readUsers().slice();
      const cleanUser = String(u.user || '').trim().toLowerCase();
      if (!cleanUser) return { error: 'Ingrese el nombre de usuario.' };
      if (list.some((x) => x.user === cleanUser)) return { error: 'Ya existe una cuenta con ese usuario.' };
      const item = {
        user: cleanUser,
        pass: String(u.pass || '').trim(),
        role: u.role || 'usuario',
        name: String(u.name || '').trim(),
        email: String(u.email || '').trim(),
        cargo: String(u.cargo || '').trim(),
        superadmin: !!u.superadmin,
        githubUser: String(u.githubUser || '').trim().replace(/^@/, ''),
        activo: true,
      };
      list.push(item);
      writeUsers(list);
      const sb = getClient();
      if (sb) {
        const { error } = await sb.from('usuarios').insert(userToRow(item));
        if (error) return { error: error.message || 'No se pudo guardar en Supabase.' };
      }
      return { user: publicUser(item) };
    },
    async updateUser(usuario, patch) {
      const list = readUsers().slice();
      const idx = list.findIndex((x) => x.user === usuario);
      if (idx < 0) return { error: 'Usuario no encontrado.' };
      const updated = Object.assign({}, list[idx], patch);
      if (updated.githubUser != null) updated.githubUser = String(updated.githubUser).trim().replace(/^@/, '');
      list[idx] = updated;
      writeUsers(list);
      const sb = getClient();
      if (sb) {
        const { error } = await sb.from('usuarios').update(userToRow(updated)).eq('usuario', usuario);
        if (error) return { error: error.message || 'No se pudo actualizar en Supabase.' };
      }
      return { user: publicUser(updated) };
    },

    /* ---- Solicitudes ---- */
    all: () => readReq(),
    mine(user) {
      return readReq().filter((r) => r.autor && r.autor.usuario === user.usuario);
    },
    assignedTo(user) {
      return readReq().filter((r) => r.implementador && r.implementador.usuario === user.usuario);
    },
    visibleFor(user) {
      if (user.role === 'comite' || user.role === 'admin') return readReq();
      if (user.role === 'desarrollador') {
        const asg = App.store.assignedTo(user);
        return App.store.mine(user).concat(asg.filter((r) => !(r.autor && r.autor.usuario === user.usuario)));
      }
      return App.store.mine(user);
    },
    committeeMembers() {
      return readUsers()
        .filter((u) => u.role === 'comite' && !u.superadmin && u.activo !== false)
        .map((u) => ({ usuario: u.user, nombre: u.name, githubUser: u.githubUser || '' }));
    },
    developers() {
      return readUsers()
        .filter((u) => u.role === 'desarrollador' && u.activo !== false)
        .map((u) => ({ usuario: u.user, nombre: u.name, githubUser: u.githubUser || '' }));
    },
    get: (id) => readReq().find((r) => r.id === id) || null,
    exists: (id) => readReq().some((r) => r.id === id),
    save(rec) {
      const list = readReq().slice();
      const i = list.findIndex((r) => r.id === rec.id);
      if (i >= 0) list[i] = rec; else list.push(rec);
      writeReq(list);
      pushRecordToSupabase(rec);
      return rec;
    },
    update(id, fn) {
      const list = readReq().slice();
      const i = list.findIndex((r) => r.id === id);
      if (i < 0) return null;
      const copy = JSON.parse(JSON.stringify(list[i]));
      fn(copy);
      list[i] = copy;
      writeReq(list);
      pushRecordToSupabase(copy);
      return copy;
    },
    nextId(prefix) {
      const y = new Date().getFullYear();
      const re = new RegExp('^' + prefix + '-' + y + '-(\\d+)$');
      let max = 0;
      readReq().forEach((r) => {
        const m = re.exec(r.id);
        if (m) max = Math.max(max, parseInt(m[1], 10));
      });
      return prefix + '-' + y + '-' + String(max + 1).padStart(4, '0');
    },
  };
})();
