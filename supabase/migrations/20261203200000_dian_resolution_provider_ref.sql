-- Puente entre la resolución DIAN y el contador del proveedor tecnológico (Factus):
-- guarda el numbering_range_id que Factus asigna a ese rango de numeración.
alter table public.dian_resolutions add column if not exists provider_ref text;
comment on column public.dian_resolutions.provider_ref is 'ID del rango de numeración en el proveedor tecnológico (Factus numbering_range_id).';
