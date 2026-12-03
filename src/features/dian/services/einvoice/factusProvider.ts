/**
 * Adaptador Factus (API v2, facturación electrónica DIAN).
 *
 * Patrón: la app arma un payload NEUTRO y este adaptador lo traduce a Factus y de
 * vuelta. Ningún otro módulo conoce a Factus; los secretos llegan por el factory
 * (variables EINVOICE_* del servidor). Base: plantilla de la skill integracion-factus.
 *
 * Resuelto aquí (no perder):
 *  - OAuth2 password grant con token cacheado + reintento único ante 401.
 *  - User-Agent explícito (Cloudflare bloquea user-agents "de bot").
 *  - Factus ASIGNA el número desde su contador; se manda numbering_range_id, no un número.
 *  - XML firmado se descarga aparte (no viene en la respuesta de validación).
 *  - Idempotencia: reference_code = id interno del documento.
 */

const USER_AGENT = 'GVM-einvoice/1.0';
const TIMEOUT_MS = 40_000;

export type ProviderSecrets = {
  apiUrl: string | null;
  clientId: string | null;
  clientSecret: string | null;
  username: string | null;
  password: string | null;
};

export type EInvoiceParty = {
  personType: 'natural' | 'juridica';
  idDocumentType: 'cc' | 'ce' | 'nit' | 'pasaporte' | 'pep' | 'ppt';
  idNumber: string;
  dv?: string | null;
  taxRegime: 'responsable_iva' | 'no_responsable_iva' | 'gran_contribuyente' | 'regimen_simple';
  fiscalResponsibilities: string[];
  legalName: string;
  tradeName?: string | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  municipalityCode?: string | null; // DIVIPOLA 5 dígitos
};
export type EInvoiceLine = { position: number; description: string; quantity: number; unitPrice: number; discountAmount: number; taxRate: number };
export type EInvoicePayload = {
  documentId: string;
  resolution: { providerRef: string | null };
  operationType?: string;
  paymentMeans: 'contado' | 'credito';
  paymentMethodCode: string;
  dueDate?: string | null;
  customer: EInvoiceParty;
  lines: EInvoiceLine[];
  totals: { total: number };
  notes?: string | null;
  mode: 'pruebas' | 'produccion';
};
export type EInvoiceResult = {
  status: 'aceptado' | 'rechazado' | 'enviado';
  providerDocumentId: string | null;
  cufe: string | null;
  qrData: string | null;
  validatedAt: string | null;
  xml: string | null;
  rejectCode: string | null;
  rejectMessage: string | null;
  httpStatus: number | null;
  raw: unknown;
};

const ID_DOC_CODE: Record<EInvoiceParty['idDocumentType'], string> = { cc: '13', ce: '22', pasaporte: '41', pep: '47', ppt: '48', nit: '31' };
const TRIBUTE_CODE: Record<EInvoiceParty['taxRegime'], string> = { responsable_iva: '01', gran_contribuyente: '01', regimen_simple: '01', no_responsable_iva: 'ZZ' };
const DEFAULT_UNIT_MEASURE = '94';

function money(n: number): string {
  return (Math.round((Number(n) + Number.EPSILON) * 100) / 100).toFixed(2);
}

function customerBody(p: EInvoiceParty): Record<string, unknown> {
  const isJuridica = p.personType === 'juridica';
  const body: Record<string, unknown> = {
    identification_document_code: ID_DOC_CODE[p.idDocumentType],
    identification: p.idNumber,
    legal_organization_code: isJuridica ? '1' : '2',
    tribute_code: TRIBUTE_CODE[p.taxRegime],
    responsibilities: p.fiscalResponsibilities.length > 0 ? p.fiscalResponsibilities : ['R-99-PN'],
    country_code: 'CO',
  };
  if (p.dv) body.dv = p.dv;
  if (isJuridica) body.company = p.legalName; else body.names = p.legalName;
  if (p.tradeName) body.trade_name = p.tradeName;
  if (p.address) body.address = p.address;
  if (p.email) body.email = p.email;
  if (p.phone) body.phone = p.phone;
  if (p.municipalityCode) body.municipality_code = p.municipalityCode;
  return body;
}

function itemBody(l: EInvoiceLine): Record<string, unknown> {
  const gross = Number(l.unitPrice) * Number(l.quantity);
  const discountRate = gross > 0 ? (Number(l.discountAmount) / gross) * 100 : 0;
  return {
    code_reference: `L${l.position}`,
    name: l.description.slice(0, 500),
    quantity: money(l.quantity),
    discount_rate: money(discountRate),
    price: money(l.unitPrice),
    unit_measure_code: DEFAULT_UNIT_MEASURE,
    standard_code: '999',
    // Factus exige SIEMPRE el arreglo taxes, incluso para IVA 0% (exento/gravado al 0%):
    // enviar código 01 (IVA) con la tarifa real (0.00 cuando no hay IVA) evita el
    // rechazo "El campo items.0.taxes es obligatorio".
    taxes: [{ code: '01', rate: money(l.taxRate) }],
  };
}

/** Construye el cuerpo de POST /v2/bills/validate. Puro: probable con tests. */
export function buildFactusBill(payload: EInvoicePayload): Record<string, unknown> {
  const rangeId = payload.resolution?.providerRef;
  if (!rangeId) throw new Error('La resolución no tiene el numbering_range_id de Factus (configúralo en provider_ref).');
  const credito = payload.paymentMeans === 'credito';
  const body: Record<string, unknown> = {
    reference_code: payload.documentId,
    document: '01',
    numbering_range_id: Number(rangeId),
    operation_type: payload.operationType || '10',
    send_email: false,
    payment_details: [{ payment_form: credito ? '2' : '1', payment_method_code: payload.paymentMethodCode, amount: money(payload.totals.total) }],
    customer: customerBody(payload.customer),
    items: payload.lines.map(itemBody),
  };
  if (payload.notes) body.observation = payload.notes.slice(0, 1000);
  if (credito && payload.dueDate) body.payment_due_date = payload.dueDate;
  return body;
}

function parseValidatedAt(raw: unknown): string {
  if (typeof raw === 'string') {
    const m = raw.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s*(AM|PM)?/i);
    if (m) {
      let h = Number(m[4]);
      const ampm = (m[7] || '').toUpperCase();
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      const d = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), h + 5, Number(m[5]), Number(m[6])));
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
  }
  return new Date().toISOString();
}

type FactusResponse = { data?: Record<string, unknown>; errors?: Record<string, string>; message?: string };

function parseResult(httpStatus: number, json: FactusResponse): EInvoiceResult {
  const data = (json.data ?? {}) as Record<string, unknown>;
  if (data.is_validated === true) {
    const cufe = typeof data.cufe === 'string' ? data.cufe : typeof data.cude === 'string' ? data.cude : null;
    const links = (data.links ?? {}) as Record<string, unknown>;
    return {
      status: 'aceptado',
      providerDocumentId: data.number != null ? String(data.number) : null,
      cufe,
      qrData: typeof links.qr === 'string' ? links.qr : null,
      validatedAt: parseValidatedAt(data.validated_at),
      xml: null,
      rejectCode: null, rejectMessage: null, httpStatus, raw: json,
    };
  }
  const errors = (json.errors ?? (data.errors as Record<string, string> | undefined) ?? {}) as Record<string, string>;
  const keys = Object.keys(errors);
  return {
    status: 'rechazado',
    providerDocumentId: data.number != null ? String(data.number) : null,
    cufe: null, qrData: null, validatedAt: null, xml: null,
    rejectCode: keys[0] ?? String(httpStatus),
    rejectMessage: keys.length ? keys.map((k) => errors[k]).join(' · ').slice(0, 1000) : (typeof json.message === 'string' ? json.message : 'La DIAN rechazó el documento'),
    httpStatus, raw: json,
  };
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export class FactusProvider {
  readonly name = 'factus';
  readonly synchronous = true;
  private readonly base: string;

  constructor(private readonly secrets: ProviderSecrets) {
    const url = secrets.apiUrl?.trim().replace(/\/+$/, '');
    if (!url || !secrets.clientId || !secrets.clientSecret || !secrets.username || !secrets.password) {
      throw new Error('Faltan credenciales de Factus (EINVOICE_API_URL/CLIENT_ID/CLIENT_SECRET/USERNAME/PASSWORD).');
    }
    this.base = url;
  }

  /** ¿La URL apunta al sandbox de Factus? */
  get isSandbox(): boolean { return this.base.includes('sandbox'); }

  private cacheKey() { return `${this.base}|${this.secrets.clientId}`; }

  private async getToken(force = false): Promise<string> {
    const key = this.cacheKey();
    const hit = tokenCache.get(key);
    if (!force && hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
    const { status, json } = await this.fetchJson('POST', '/oauth/token', {
      grant_type: 'password', client_id: this.secrets.clientId, client_secret: this.secrets.clientSecret,
      username: this.secrets.username, password: this.secrets.password,
    });
    const token = (json as Record<string, unknown>).access_token;
    const expiresIn = Number((json as Record<string, unknown>).expires_in) || 3600;
    if (status !== 200 || typeof token !== 'string') throw new Error('Factus rechazó la autenticación (revisa las credenciales).');
    tokenCache.set(key, { token, expiresAt: Date.now() + expiresIn * 1000 });
    return token;
  }

  private async fetchJson(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${this.base}${path}`, {
        method, signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT, Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json: unknown = {};
      try { json = text ? JSON.parse(text) : {}; } catch { json = { message: text.slice(0, 300) }; }
      return { status: res.status, json };
    } catch (e) {
      throw new Error(e instanceof Error && e.name === 'AbortError' ? 'Factus no respondió a tiempo.' : `No se pudo conectar con Factus: ${e instanceof Error ? e.message : 'error de red'}`);
    } finally { clearTimeout(timer); }
  }

  private async post(path: string, body: unknown): Promise<{ status: number; json: FactusResponse }> {
    let token = await this.getToken();
    let r = await this.fetchJson('POST', path, body, token);
    if (r.status === 401) { token = await this.getToken(true); r = await this.fetchJson('POST', path, body, token); }
    return { status: r.status, json: r.json as FactusResponse };
  }

  private async get(path: string): Promise<{ status: number; json: FactusResponse }> {
    let token = await this.getToken();
    let r = await this.fetchJson('GET', path, undefined, token);
    if (r.status === 401) { token = await this.getToken(true); r = await this.fetchJson('GET', path, undefined, token); }
    return { status: r.status, json: r.json as FactusResponse };
  }

  private async downloadXml(resource: string, number: string): Promise<string | null> {
    try {
      const { status, json } = await this.get(`/v2/${resource}/${encodeURIComponent(number)}/download-xml`);
      const b64 = ((json.data ?? {}) as Record<string, unknown>).xml_base_64_encoded;
      return status === 200 && typeof b64 === 'string' && b64.length ? Buffer.from(b64, 'base64').toString('utf8') : null;
    } catch { return null; }
  }

  private async withXml(result: EInvoiceResult, resource: string): Promise<EInvoiceResult> {
    if (result.status !== 'aceptado' || !result.providerDocumentId || result.xml) return result;
    const xml = await this.downloadXml(resource, result.providerDocumentId);
    return xml ? { ...result, xml } : result;
  }

  async issue(payload: EInvoicePayload): Promise<EInvoiceResult> {
    const { status, json } = await this.post('/v2/bills/validate', buildFactusBill(payload));
    return this.withXml(parseResult(status, json), 'bills');
  }

  async healthCheck(): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const t0 = Date.now();
    try { await this.getToken(true); return { ok: true, message: 'Autenticación con Factus correcta', latencyMs: Date.now() - t0 }; }
    catch (e) { return { ok: false, message: e instanceof Error ? e.message : 'Fallo de autenticación', latencyMs: Date.now() - t0 }; }
  }
}
