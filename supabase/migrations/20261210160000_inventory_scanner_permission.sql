-- Escáner de inventario: permiso independiente (no para todos los usuarios).
--
-- Contexto: el escáner flotante (entrada/salida por código de barras) registra
-- movimientos de inventario SUELTOS. Debe estar limitado a quien opera bodega,
-- no a cualquiera que entre a /inventory. Se crea una sub-función de permiso
-- 'inventory:scanner' (ver matriz "Permisos finos" en /settings/team).
--
-- OJO: canViewModule() hereda el can_view del módulo padre 'inventory' si el rol
-- NO tiene fila propia para la sub-clave, y casi todos los roles tienen
-- inventory.can_view = true. Por eso NO basta con sembrar los roles permitidos:
-- hay que sembrar TODOS los roles, dejando can_view = false explícito en los no
-- autorizados, o el permiso no restringiría nada.

insert into app_modules (key, name, description)
values (
    'inventory:scanner',
    'Escáner de Inventario',
    'Registrar entradas y salidas de inventario escaneando el código de barras'
)
on conflict (key) do update
    set name = excluded.name,
        description = excluded.description;

-- Roles habilitados: Bodega + Administración (decisión del cliente 2026-12-10).
insert into role_permissions (role_id, module_key, can_view, can_edit, can_delete, can_admin)
select
    r.id,
    'inventory:scanner',
    (r.name in (
        'SUPER ADMINISTRADOR', 'ADMINISTRADOR', 'GENERAL MANAGER', 'JEFE ADMINISTRATIVO',
        'ADMINISTRADOR BODEGA', 'COORDINADOR DE ALMACEN', 'JEFE DE LOGISTICA',
        'GESTOR LOGISTICO', 'ASISTENTE LOGISTICO', 'AUXILIAR DE LOGISTICA'
    )) as can_view,
    false,
    false,
    false
from app_roles r
on conflict (role_id, module_key) do update
    set can_view = excluded.can_view;
