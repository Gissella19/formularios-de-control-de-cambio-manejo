-- =====================================================================
-- Esquema Arquitectónico de Base de Datos — Sistema de Control de Cambios
-- Motor: PostgreSQL (Supabase)
-- =====================================================================

-- 1. Tabla de Usuarios y Roles (gestionada por el rol Administrador)
create table if not exists public.usuarios (
  id uuid primary key default gen_random_uuid(),
  usuario text unique not null,
  password text not null,
  nombre text not null,
  correo text not null,
  rol text not null check (rol in ('admin', 'comite', 'desarrollador', 'usuario')),
  cargo text default '',
  superadmin boolean not null default false,
  github_user text default '',
  activo boolean not null default true,
  creado_en timestamptz not null default now()
);

-- 2. Tabla Principal de Solicitudes de Cambio (CR / RFC)
create table if not exists public.solicitudes (
  id text primary key, -- Ej: CR-2026-0001 o RFC-2026-0001
  tipo text not null check (tipo in ('tecnica', 'usuario')),
  clase_cambio text check (clase_cambio in ('Normal', 'Estándar', 'Emergencia')),
  titulo text not null,
  estado text not null default 'Recibida',
  prioridad text not null check (prioridad in ('Crítica', 'Alta', 'Media', 'Baja')),
  fecha_solicitud date,
  fecha_deseada date,

  -- Solicitante (funciona incluso para clientes públicos sin cuenta)
  solicitante_nombre text not null,
  solicitante_correo text default '',
  departamento_area text default '',

  -- Trazabilidad de responsables
  autor_usuario text references public.usuarios(usuario) on delete set null,
  revisor_usuario text references public.usuarios(usuario) on delete set null,
  implementador_usuario text references public.usuarios(usuario) on delete set null,

  -- Planes obligatorios de ejecución (Rollout & Backout)
  rollout_plan text default '',
  backout_plan text default '',
  riesgo text default '',
  ambiente text default '',

  -- Ciclo Git, Pull Request y Versionamiento Semántico
  git_repositorio text default '',
  git_rama text default '',
  pr_numero integer,
  pr_url text default '',
  pr_revisado boolean not null default false,
  merge_develop boolean not null default false,
  version_tipo text check (version_tipo in ('Major', 'Minor', 'Patch')),
  version_numero text default '',

  -- Respaldo estructurado para vista previa, secciones e impresión PDF
  datos_completos jsonb not null default '{}'::jsonb,
  secciones jsonb not null default '[]'::jsonb,

  creada_en timestamptz not null default now(),
  actualizada_en timestamptz not null default now()
);

-- 3. Votos del Comité CCB (garantiza quórum mínimo de 2 votos distintos)
create table if not exists public.solicitud_votos (
  id uuid primary key default gen_random_uuid(),
  solicitud_id text not null references public.solicitudes(id) on delete cascade,
  usuario text not null references public.usuarios(usuario) on delete cascade,
  nombre text not null,
  voto text not null check (voto in ('aprobar', 'rechazar')),
  comentario text default '',
  votado_en timestamptz not null default now(),
  constraint uq_voto_por_miembro unique (solicitud_id, usuario)
);

-- 4. Bitácora de Actividades e Historial de Auditoría
create table if not exists public.solicitud_actividad (
  id uuid primary key default gen_random_uuid(),
  solicitud_id text not null references public.solicitudes(id) on delete cascade,
  tipo text not null, -- creada | estado | voto | avance | revision | edicion | asignacion | rama | implementador | comentario
  actor_usuario text default '',
  actor_nombre text not null,
  actor_rol text default '',
  detalle jsonb not null default '{}'::jsonb,
  creado_en timestamptz not null default now()
);

-- Índices para consultas rápidas del Dashboard BI, Historial y Seguimiento
create index if not exists idx_solicitudes_estado on public.solicitudes(estado);
create index if not exists idx_solicitudes_clase on public.solicitudes(clase_cambio);
create index if not exists idx_solicitudes_creada on public.solicitudes(creada_en desc);
create index if not exists idx_solicitudes_impl on public.solicitudes(implementador_usuario);
create index if not exists idx_votos_solicitud on public.solicitud_votos(solicitud_id);
create index if not exists idx_actividad_solicitud on public.solicitud_actividad(solicitud_id, creado_en);

-- Trigger para actualizar `actualizada_en` automáticamente
create or replace function public.set_actualizada_en()
returns trigger as $$
begin
  new.actualizada_en = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_solicitudes_updated on public.solicitudes;
create trigger trg_solicitudes_updated
before update on public.solicitudes
for each row execute function public.set_actualizada_en();

-- =====================================================================
-- Row Level Security (RLS) para conexión con Publishable Key
-- =====================================================================
alter table public.usuarios enable row level security;
alter table public.solicitudes enable row level security;
alter table public.solicitud_votos enable row level security;
alter table public.solicitud_actividad enable row level security;

drop policy if exists "Acceso demo usuarios" on public.usuarios;
create policy "Acceso demo usuarios" on public.usuarios for all using (true) with check (true);

drop policy if exists "Acceso demo solicitudes" on public.solicitudes;
create policy "Acceso demo solicitudes" on public.solicitudes for all using (true) with check (true);

drop policy if exists "Acceso demo votos" on public.solicitud_votos;
create policy "Acceso demo votos" on public.solicitud_votos for all using (true) with check (true);

drop policy if exists "Acceso demo actividad" on public.solicitud_actividad;
create policy "Acceso demo actividad" on public.solicitud_actividad for all using (true) with check (true);

-- =====================================================================
-- Datos iniciales (cuentas base del sistema)
-- =====================================================================
insert into public.usuarios (usuario, password, nombre, correo, rol, cargo, superadmin, github_user)
values
  ('admin',     'admin123',    'Administrador SCM',  'admin@empresa.com',     'admin',         'Administrador de cuentas', true,  ''),
  ('dev',       'dev123',      'Desarrollador Demo', 'dev@empresa.com',       'desarrollador', 'Desarrollador Backend',    false, 'Gissella19'),
  ('dev2',      'dev123',      'Desarrollador Dos',  'dev2@empresa.com',      'desarrollador', 'Desarrollador Frontend',   false, ''),
  ('usuario',   'user123',     'Usuario Demo',       'usuario@empresa.com',   'usuario',       'Cliente interno',          false, ''),
  ('comite',    'comite123',   'Comité CCB',         'comite@empresa.com',    'comite',        'Presidente del comité',    true,  ''),
  ('gisselle',  'gisselle123', 'Gisselle',           'gisselle@empresa.com',  'comite',        'Miembro del comité',       false, 'Gissella19'),
  ('diego',     'diego123',    'Diego',              'diego@empresa.com',     'comite',        'Miembro del comité',       false, ''),
  ('fernando',  'fernando123', 'Fernando',           'fernando@empresa.com',  'comite',        'Miembro del comité',       false, '')
on conflict (usuario) do nothing;
