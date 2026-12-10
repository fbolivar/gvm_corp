-- Corrección de movimientos de inventario: "solo Laura (y los admin) corrigen".
--
-- Decisión del cliente (2026-12-10): si alguien sube mal la mercancía con el
-- escáner, solo Laura (o un administrador del sistema) puede anular/corregir el
-- movimiento. Como el rol "JEFE ADMINISTRATIVO" lo comparten 3 personas (Laura
-- —con 2 cuentas— y Alberto), la autorización es POR PERSONA, no por rol.
--
-- Corregir = ANULAR por reverso (crea el movimiento contrario; nada se borra),
-- desde la Server Action gateada. Aquí, además, se bloquea a nivel de base que
-- alguien EDITE o BORRE un movimiento por fuera de la app (hoy ningún flujo hace
-- UPDATE/DELETE de inventory_movements, así que no rompe nada y es defensa extra).

-- 1) Allowlist de personas autorizadas a corregir (además de los admin).
create table if not exists inventory_adjusters (
    tenant_id  uuid not null,
    user_id    uuid not null,
    created_at timestamptz default now(),
    created_by uuid,
    primary key (tenant_id, user_id)
);

alter table inventory_adjusters enable row level security;

drop policy if exists inv_adjusters_select on inventory_adjusters;
create policy inv_adjusters_select on inventory_adjusters
    for select using (tenant_id = get_my_tenant_id());

-- Gestionar la lista solo los administradores del sistema.
drop policy if exists inv_adjusters_admin_write on inventory_adjusters;
create policy inv_adjusters_admin_write on inventory_adjusters
    for all
    using (
        tenant_id = get_my_tenant_id()
        and exists (
            select 1 from user_tenants ut
            left join app_roles r on r.id = ut.role_id
            where ut.user_id = auth.uid()
              and ut.tenant_id = get_my_tenant_id()
              and (ut.role in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER')
                   or r.name in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER'))
        )
    )
    with check (
        tenant_id = get_my_tenant_id()
        and exists (
            select 1 from user_tenants ut
            left join app_roles r on r.id = ut.role_id
            where ut.user_id = auth.uid()
              and ut.tenant_id = get_my_tenant_id()
              and (ut.role in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER')
                   or r.name in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER'))
        )
    );

-- 2) ¿El usuario puede corregir inventario? (admins del sistema O allowlist)
create or replace function can_adjust_inventory()
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $$
    select exists (
        select 1 from user_tenants ut
        left join app_roles r on r.id = ut.role_id
        where ut.user_id = auth.uid()
          and ut.tenant_id = get_my_tenant_id()
          and (ut.role in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER')
               or r.name in ('SUPER ADMINISTRADOR','ADMINISTRADOR','GENERAL MANAGER'))
    ) or exists (
        select 1 from inventory_adjusters a
        where a.user_id = auth.uid()
          and a.tenant_id = get_my_tenant_id()
    );
$$;

grant execute on function can_adjust_inventory() to authenticated;

-- 3) RLS de inventory_movements: separar por comando.
--    SELECT e INSERT: igual que antes (cualquier usuario del tenant; lo necesitan
--    el escáner, recepción de compras, traslados, ventas…). UPDATE y DELETE: solo
--    quien puede corregir. (Verificado: ningún flujo hace UPDATE/DELETE hoy.)
drop policy if exists inv_movements_tenant_isolation on inventory_movements;

create policy inv_mov_select on inventory_movements
    for select using (tenant_id = get_my_tenant_id());

create policy inv_mov_insert on inventory_movements
    for insert with check (tenant_id = get_my_tenant_id());

create policy inv_mov_update on inventory_movements
    for update
    using (tenant_id = get_my_tenant_id() and can_adjust_inventory())
    with check (tenant_id = get_my_tenant_id() and can_adjust_inventory());

create policy inv_mov_delete on inventory_movements
    for delete
    using (tenant_id = get_my_tenant_id() and can_adjust_inventory());

-- 4) Semilla: las dos cuentas de Laura (Alberto NO).
insert into inventory_adjusters (tenant_id, user_id) values
    ('f188e4a2-1918-4102-8ebd-c82fc16d4ba9', '714bb641-bf6e-4b0c-baa7-9d8ff38825ba'),
    ('f188e4a2-1918-4102-8ebd-c82fc16d4ba9', '487f9930-89f1-4abd-a3eb-eda77632832b')
on conflict do nothing;
