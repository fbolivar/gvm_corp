-- Respaldo off-site (disco local de GVM): "latidos" del servidor local.
-- El script Sync-GvmBackups.ps1 inserta un latido (vía /api/backup/sync, POST,
-- service role) al terminar cada sincronización. El dashboard consulta solo la
-- última fecha para alertar si deja de respaldar (smartAlertService).

create table if not exists public.offsite_backup_heartbeats (
  id uuid primary key default gen_random_uuid(),
  synced_at timestamptz not null default now(),
  host text,
  downloaded integer,
  total integer,
  failed integer,
  note text,
  created_at timestamptz not null default now()
);

alter table public.offsite_backup_heartbeats enable row level security;

-- NO hay lectura directa para authenticated: host/note son infraestructura y no
-- deben verse entre tenants. Tampoco hay políticas de INSERT/UPDATE/DELETE, así
-- que solo el service role (el endpoint) escribe. RLS deniega todo lo demás.
drop policy if exists offsite_hb_select on public.offsite_backup_heartbeats;

create index if not exists idx_offsite_hb_synced_at
  on public.offsite_backup_heartbeats (synced_at desc);

-- Lectura mínima para la alerta del dashboard: solo la marca de tiempo más
-- reciente, sin exponer host/note ni el resto de columnas.
create or replace function public.get_last_offsite_sync()
returns timestamptz
language sql
security definer
set search_path = public
as $$ select max(synced_at) from public.offsite_backup_heartbeats $$;

revoke all on function public.get_last_offsite_sync() from public;
grant execute on function public.get_last_offsite_sync() to authenticated;
