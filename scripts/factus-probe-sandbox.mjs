/**
 * Prueba de emisión en SANDBOX de Factus, de punta a punta, sin tocar la app ni
 * gastar folios de producción. Replica lo que hace el adaptador (einvoice/factusProvider).
 *
 * Uso:
 *   1) Pon las credenciales de SANDBOX en .env.local (EINVOICE_*).
 *   2) node scripts/factus-probe-sandbox.mjs
 *
 * Confirma: OAuth, lee el rango "Factura de Venta", emite una factura de prueba,
 * y verifica is_validated, CUFE, QR (debe apuntar a catalogo-vpfe-HAB.dian.gov.co)
 * y la descarga del XML firmado. NUNCA corre contra producción (aborta si la URL
 * no contiene "sandbox").
 */
import fs from 'node:fs';

const ENV = './.env.local';
const env = fs.readFileSync(ENV, 'utf8');
const g = (k) => { const m = env.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim().replace(/^["']|["']$/g, '') : null; };
const base = (g('EINVOICE_API_URL') || 'https://api-sandbox.factus.com.co').replace(/\/+$/, '');
const UA = 'GVM-einvoice/1.0';

if (!base.includes('sandbox')) { console.error('ABORT: EINVOICE_API_URL no es sandbox:', base); process.exit(1); }
console.log('BASE:', base);

const tj = await (await fetch(base + '/oauth/token', {
  method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({ grant_type: 'password', client_id: g('EINVOICE_CLIENT_ID'), client_secret: g('EINVOICE_CLIENT_SECRET'), username: g('EINVOICE_USERNAME'), password: g('EINVOICE_PASSWORD') }),
})).json();
const t = tj.access_token;
if (!t) { console.error('OAuth FAIL:', JSON.stringify(tj).slice(0, 400)); process.exit(1); }
const H = { 'User-Agent': UA, Accept: 'application/json', Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' };
console.log('OAuth OK');

const rj = await (await fetch(base + '/v2/numbering-ranges', { headers: H })).json();
let ranges = rj?.data?.data ?? rj?.data ?? [];
if (!Array.isArray(ranges)) ranges = [];
const fe = ranges.find((r) => String(r.document).toLowerCase().includes('factura de venta')) || ranges[0];
if (!fe) { console.error('Sin rango FE'); process.exit(1); }
console.log('RANGO:', fe.id, fe.document, fe.prefix, `${fe.from}-${fe.to}`, 'current=', fe.current);
console.log('>> Este es el numbering_range_id que va en dian_resolutions.provider_ref:', fe.id);

const money = (n) => (Math.round((Number(n) + Number.EPSILON) * 100) / 100).toFixed(2);
const qty = 1, unitPrice = 150000, taxRate = 19;
const bill = {
  reference_code: 'GVM-SBX-' + Date.now(),
  document: '01',
  numbering_range_id: Number(fe.id),
  operation_type: '10',
  send_email: false,
  payment_details: [{ payment_form: '1', payment_method_code: '10', amount: money(unitPrice * qty * 1.19) }],
  customer: {
    identification_document_code: '13', identification: '1098765432', legal_organization_code: '2',
    tribute_code: 'ZZ', responsibilities: ['R-99-PN'], country_code: 'CO',
    names: 'Cliente Prueba Sandbox', address: 'Calle 1 # 2-3', email: 'prueba@example.com', municipality_code: '11001',
  },
  items: [{ code_reference: 'L1', name: 'Servicio de prueba sandbox', quantity: money(qty), discount_rate: money(0), price: money(unitPrice), unit_measure_code: '94', standard_code: '999', taxes: [{ code: '01', rate: money(taxRate) }] }],
  observation: 'Emisión de PRUEBA en sandbox (GVM).',
};

const res = await fetch(base + '/v2/bills/validate', { method: 'POST', headers: H, body: JSON.stringify(bill) });
const j = await res.json().catch(() => ({}));
const data = j.data ?? {};
console.log('HTTP:', res.status);
if (data.is_validated === true) {
  console.log('✅ VALIDADA (sandbox) — number:', data.number, '| cufe:', data.cufe);
  console.log('   qr:', (data.links ?? {}).qr);
  const x = await (await fetch(base + `/v2/bills/${encodeURIComponent(data.number)}/download-xml`, { headers: H })).json();
  const b64 = (x.data ?? {}).xml_base_64_encoded;
  console.log(b64 ? `   XML firmado OK: ${Buffer.from(b64, 'base64').toString('utf8').length} bytes` : '   XML no disponible aún');
} else {
  console.log('❌ NO validada — message:', j.message, '| errors:', JSON.stringify(j.errors ?? data.errors ?? {}).slice(0, 600));
}
