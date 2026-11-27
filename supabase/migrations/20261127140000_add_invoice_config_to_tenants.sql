-- Leyendas legales configurables por tenant para la factura/NC (en vez de
-- hardcodearlas en el PDF). Semilla con los datos de GVM extraídos de la factura
-- real revisada por el contador (responsabilidades, sedes ICA, cuentas bancarias,
-- pie de letra de cambio, contactos). Base también del futuro módulo editable de
-- diseño de documentos.
alter table tenants add column if not exists invoice_config jsonb;

update tenants set invoice_config = jsonb_build_object(
  'actividad_economica', '4645',
  'responsabilidades', jsonb_build_array(
    'RESPONSABLES DE IVA - NO SOMOS AGENTES DE RETENCIÓN DE IVA',
    'NO SOMOS GRANDES CONTRIBUYENTES NI AUTORRETENEDORES',
    'Grandes contribuyentes ICA Bogotá RES-DDI-029334'
  ),
  'ica_leyenda', 'Solicitamos no practicar retenciones de ICA en municipios diferentes a:',
  'ica_sedes', jsonb_build_array(
    jsonb_build_object('sede','Bogotá D.C. (principal)','dir','CL 24 D 40-77','cel','313 6255415','tarifa','4,14 x 1000'),
    jsonb_build_object('sede','Entrerríos','dir','CR 11 2-47','cel','313 8530268','tarifa','5 x 1000'),
    jsonb_build_object('sede','La Ceja','dir','CL 14 22-20 Local 01','cel','321 9432279','tarifa','7 x 1000'),
    jsonb_build_object('sede','Fómeque','dir','CR 3 3-76','cel','310 2796490','tarifa','4 x 1000')
  ),
  'pie_legal', 'La presente factura de venta electrónica se asemeja en todos sus efectos legales a una letra de cambio (Art. 774 C.Co, Ley 1231 de 2008).',
  'bancos', jsonb_build_array(
    jsonb_build_object('banco','DAVIVIENDA','tipo','Ahorros','numero','108 900 318 750'),
    jsonb_build_object('banco','BANCOLOMBIA','tipo','Corriente','numero','189 937 625 40'),
    jsonb_build_object('banco','BANCO DE BOGOTÁ','tipo','Corriente','numero','694 051 749'),
    jsonb_build_object('banco','BBVA','tipo','Corriente','numero','582 006 466')
  ),
  'contactos', jsonb_build_object(
    'facturacion','aux.facturacion@gvm.com.co',
    'cartera','cartera@gvm.com.co',
    'contabilidad','aux.administrativo@gvm.com.co'
  )
)
where id = 'f188e4a2-1918-4102-8ebd-c82fc16d4ba9';
