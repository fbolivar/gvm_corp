-- Nota por línea de documento: se imprime bajo cada producto en la factura
-- (estilo WorldOffice), p. ej. "ORDEN DE COMPRA No K-2445 / Granja Santa Teresa".
-- Petición del contador Andrés (2026-12-12). No afecta cálculos ni totales.
alter table document_lines add column if not exists notes text;
