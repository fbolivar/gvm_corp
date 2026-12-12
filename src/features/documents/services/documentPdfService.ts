import jsPDF from 'jspdf';
import autoTable, { Styles } from 'jspdf-autotable';
import QRCode from 'qrcode';
import { Document, DocumentLine } from '../types';
import { numberToWords } from '@/shared/utils/numberToWords';

type RGB = [number, number, number];

// Paleta base (se sobreescribe con los colores de marca del tenant)
const INK: RGB = [31, 41, 55];        // texto principal
const MUTED: RGB = [120, 128, 140];   // etiquetas/secundario
const LINE: RGB = [223, 227, 235];    // bordes suaves
const SOFT: RGB = [246, 247, 251];    // fondo sutil de filas/bloques
const WHITE: RGB = [255, 255, 255];

/** Leyendas legales configurables por tenant (tenants.invoice_config). */
export interface InvoiceConfig {
    actividad_economica?: string | null;
    responsabilidades?: string[] | null;
    ica_leyenda?: string | null;
    ica_sedes?: { sede?: string; dir?: string; cel?: string; tarifa?: string }[] | null;
    pie_legal?: string | null;
    bancos?: { banco?: string; tipo?: string; numero?: string }[] | null;
    contactos?: { facturacion?: string; cartera?: string; contabilidad?: string } | null;
    // Proveedor tecnológico de facturación electrónica (DIAN exige nombrarlo).
    pt_nombre?: string | null;
    pt_nit?: string | null;
    software?: string | null;
}

export interface TenantPdfInfo {
    name: string;
    nit: string;
    dv: string;
    address?: string | null;
    city?: string | null;
    department?: string | null;
    phone?: string | null;
    email?: string | null;
    logo_url?: string | null;
    primary_color?: string | null;
    accent_color?: string | null;
    invoice_config?: InvoiceConfig | null;
}

export interface DianResolutionPdfInfo {
    resolution_number: string;
    prefix: string | null;
    start_range: number;
    end_range: number;
    start_date: string;
    end_date: string;
}

function hexToRgb(hex: string | null | undefined, fallback: RGB): RGB {
    if (!hex) return fallback;
    const m = hex.replace('#', '').match(/^([0-9a-fA-F]{6})$/);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function fmtInt(n: number): string {
    return n.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function fmtDate(iso: string | null | undefined): string {
    if (!iso) return '';
    // Fechas de solo día se parsean como locales para no correrlas un día (bug UTC).
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

// Fecha + hora (para la expedición de la factura electrónica). Usa el instante
// real de emisión (electronic_document.sent_at) en hora de Bogotá.
function fmtDateTime(iso: string | null | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return fmtDate(iso);
    try {
        return new Intl.DateTimeFormat('es-CO', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hour12: true, timeZone: 'America/Bogota',
        }).format(d);
    } catch {
        return fmtDate(iso);
    }
}

// IVA de una línea: tax_config puede venir como array [{rate}] u objeto.
function lineIvaRate(line: { tax_config?: unknown }): number {
    const tc = line.tax_config as unknown;
    const first = Array.isArray(tc) ? tc[0] : tc;
    const r = Number((first as { rate?: number; iva?: number })?.rate ?? (first as { iva?: number })?.iva ?? 0);
    return Number.isFinite(r) ? r : 0;
}

async function loadLogo(url: string): Promise<{ data: string; format: string; w: number; h: number } | null> {
    try {
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const blob = await resp.blob();
        const data: string = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onloadend = () => resolve(r.result as string);
            r.onerror = reject;
            r.readAsDataURL(blob);
        });
        const dim = await new Promise<{ w: number; h: number }>((resolve) => {
            const im = new Image();
            im.onload = () => resolve({ w: im.naturalWidth, h: im.naturalHeight });
            im.onerror = () => resolve({ w: 0, h: 0 });
            im.src = data;
        });
        if (!dim.w || !dim.h) return null;
        const mime = data.substring(data.indexOf('/') + 1, data.indexOf(';'));
        const format = mime.toUpperCase() === 'JPG' ? 'JPEG' : mime.toUpperCase();
        return { data, format, w: dim.w, h: dim.h };
    } catch {
        return null;
    }
}

export const documentPdfService = {
    async generatePdf(
        document: Document,
        tenant?: TenantPdfInfo | null,
        resolution?: DianResolutionPdfInfo | null,
        commercialName?: string | null,
        withholdings?: { retefuente: number; reteica: number; reteiva: number; total: number } | null,
    ) {
        const doc = new jsPDF('p', 'mm', 'letter');
        const pw = doc.internal.pageSize.width;
        const M = 12;
        const CW = pw - M * 2;

        const company = tenant || { name: 'EMPRESA S.A.S', nit: '000000000', dv: '0' } as TenantPdfInfo;
        const PRIMARY: RGB = [0, 150, 230];   // #0096E6 — azul corporativo GVM
        const ACCENT = hexToRgb(company.accent_color, [16, 185, 129]);    // esmeralda
        const GREEN: RGB = [104, 159, 56];     // verde autorización (estilo WorldOffice)
        const PRIMARY_SOFT: RGB = [
            Math.round(PRIMARY[0] + (255 - PRIMARY[0]) * 0.88),
            Math.round(PRIMARY[1] + (255 - PRIMARY[1]) * 0.88),
            Math.round(PRIMARY[2] + (255 - PRIMARY[2]) * 0.88),
        ];

        const docTypeLabels: Record<string, string> = {
            'INVOICE': 'FACTURA ELECTRÓNICA DE VENTA',
            'CREDIT_NOTE': 'NOTA CRÉDITO ELECTRÓNICA',
            'DEBIT_NOTE': 'NOTA DÉBITO ELECTRÓNICA',
            'QUOTATION': 'COTIZACIÓN COMERCIAL',
            'PURCHASE_ORDER': 'ORDEN DE COMPRA',
            'VENDOR_BILL': 'FACTURA DE COMPRA',
            'SALES_ORDER': 'PEDIDO DE VENTA',
            'RECEIPT': 'RECIBO DE CAJA',
            'DOC_SUPPORT': 'DOCUMENTO SOPORTE',
            'DELIVERY_NOTE': 'REMISIÓN',
        };

        // ---- Banderas de tipo de documento -----------------------------------
        const party = document.party as Record<string, unknown> | undefined;
        const isPurchaseDoc = document.doc_type === 'PURCHASE_ORDER' || document.doc_type === 'VENDOR_BILL';
        const partyLabel = isPurchaseDoc ? 'Proveedor' : 'Cliente';
        const isSaleInfoDoc = document.doc_type === 'QUOTATION' || document.doc_type === 'SALES_ORDER';
        const isFiscalDoc = document.doc_type === 'INVOICE' || document.doc_type === 'CREDIT_NOTE' || document.doc_type === 'DEBIT_NOTE';
        const ic = company.invoice_config;

        const ed = document.electronic_document;
        // Número oficial que asignó el proveedor/DIAN (viene en el response del PT).
        let officialNumber: string | null = null;
        if (ed?.cufe) {
            try {
                const raw = (ed as unknown as { dian_response?: unknown }).dian_response;
                const r = typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown> | null);
                const data = (r?.data ?? r) as { number?: string } | null;
                officialNumber = data?.number ?? null;
            } catch { /* response no parseable: el CUFE sigue siendo la referencia válida */ }
        }
        const isProdEnv = String(ed?.environment || '').toUpperCase() === 'PRODUCTION';
        const prefix = resolution?.prefix ? `${resolution.prefix} ` : '';
        const displayNumber = officialNumber || `${prefix}${document.number || ''}`.trim();

        let y = M;

        // =====================================================
        // HEADER
        // =====================================================
        if (isFiscalDoc) {
            // --------- Encabezado estilo WorldOffice (logo · datos legales ·
            // caja verde de autorización de numeración DIAN) -------------------
            const authW = 60;
            const authX = pw - M - authW;
            const logoBoxW = 40;
            const legalX = M + logoBoxW + 3;
            const legalW = authX - legalX - 3;

            // Datos legales de la empresa (centro)
            type LLine = { t: string; b?: boolean; s: number };
            const legalLines: LLine[] = [];
            // Nombre de la empresa en UN SOLO renglón: se reduce el tamaño hasta
            // que quepa en el ancho del bloque (petición del contador).
            const nameU = company.name.toUpperCase();
            doc.setFont('helvetica', 'bold');
            let nameSize = 9;
            doc.setFontSize(nameSize);
            while (nameSize > 6 && doc.getTextWidth(nameU) > legalW - 1) { nameSize -= 0.25; doc.setFontSize(nameSize); }
            legalLines.push({ t: nameU, b: true, s: nameSize });
            legalLines.push({ t: `NIT ${company.nit} - ${company.dv}`, b: true, s: 7 });
            for (const r of (ic?.responsabilidades || [])) legalLines.push({ t: r, s: 6 });
            if (ic?.ica_leyenda) legalLines.push({ t: ic.ica_leyenda, s: 6 });
            for (const s of (ic?.ica_sedes || [])) {
                const parts = [s.dir, s.cel ? `Cel ${s.cel}` : '', s.tarifa ? `Tarifa ICA ${s.tarifa}` : ''].filter(Boolean).join('  ');
                legalLines.push({ t: `${s.sede || ''}: ${parts}`, s: 5.6 });
            }
            if (ic?.actividad_economica) legalLines.push({ t: `Actividad Económica ${ic.actividad_economica}`, s: 6 });

            // Mide alto del bloque legal (con wrapping)
            let legalH = 2;
            const legalRender: { line: string; s: number; b?: boolean }[] = [];
            for (const l of legalLines) {
                doc.setFontSize(l.s);
                doc.setFont('helvetica', l.b ? 'bold' : 'normal');
                const wrapped = doc.splitTextToSize(l.t, legalW) as string[];
                for (const w of wrapped) { legalRender.push({ line: w, s: l.s, b: l.b }); legalH += l.s * 0.44; }
            }
            const headBoxH = Math.max(legalH + 3, 34);

            // Marco del encabezado
            doc.setDrawColor(...LINE);
            doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, headBoxH, 2, 2, 'S');

            // Logo
            let logoDrawn = false;
            if (company.logo_url) {
                const logo = await loadLogo(company.logo_url);
                if (logo) {
                    const ratio = Math.min(logoBoxW / logo.w, (headBoxH - 6) / logo.h);
                    const w = logo.w * ratio, h = logo.h * ratio;
                    try { doc.addImage(logo.data, logo.format, M + 2 + (logoBoxW - w) / 2, y + (headBoxH - h) / 2, w, h); logoDrawn = true; } catch { /* fallback */ }
                }
            }
            if (!logoDrawn) {
                doc.setFontSize(20); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
                const initials = company.name.split(' ').filter(w => w.length > 1).map(w => w[0]).join('').slice(0, 4);
                doc.text(initials, M + 4, y + headBoxH / 2);
            }

            // Bloque legal (centrado en su columna, estilo WorldOffice)
            const legalCenterX = legalX + legalW / 2;
            let ly = y + 4;
            for (const r of legalRender) {
                doc.setFontSize(r.s);
                doc.setFont('helvetica', r.b ? 'bold' : 'normal');
                doc.setTextColor(...(r.b ? PRIMARY : MUTED));
                doc.text(r.line, legalCenterX, ly, { align: 'center' });
                ly += r.s * 0.44;
            }

            // Caja verde de autorización de numeración
            const label = docTypeLabels[document.doc_type] || 'FACTURA ELECTRÓNICA';
            doc.setFillColor(...GREEN);
            doc.rect(authX, y, authW, 6.5, 'F');
            doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(...WHITE);
            doc.text(`${label} No.`, authX + authW / 2, y + 4.3, { align: 'center' });
            // Número grande
            doc.setTextColor(...INK);
            doc.setFontSize(14); doc.setFont('helvetica', 'bold');
            doc.text(displayNumber || '—', authX + authW / 2, y + 14, { align: 'center' });
            // Texto de autorización
            doc.setFontSize(5.4); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            let authTxt = '';
            if (resolution) {
                const rp = resolution.prefix || '';
                authTxt = `Autorización de Numeración DIAN No. ${resolution.resolution_number} que habilita desde ${rp}${resolution.start_range} hasta ${rp}${resolution.end_range}. Vence ${fmtDate(resolution.end_date)}.`;
            }
            if (!isProdEnv) authTxt = `AMBIENTE DE PRUEBAS (habilitación DIAN). ${authTxt}`;
            if (authTxt) {
                const aw = doc.splitTextToSize(authTxt, authW - 4) as string[];
                let ay = y + 18;
                for (const w of aw.slice(0, 7)) { doc.text(w, authX + 2, ay); ay += 2.4; }
            }

            y += headBoxH + 3;
        } else {
            // --------- Encabezado moderno (cotización, pedido, remisión, compra) ----
            const logoH = 22, logoMaxW = 44;
            let logoDrawn = false;
            if (company.logo_url) {
                const logo = await loadLogo(company.logo_url);
                if (logo) {
                    const ratio = Math.min(logoMaxW / logo.w, logoH / logo.h);
                    const w = logo.w * ratio, h = logo.h * ratio;
                    try { doc.addImage(logo.data, logo.format, M, y, w, h); logoDrawn = true; } catch { /* fallback */ }
                }
            }
            if (!logoDrawn) {
                doc.setFontSize(20); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
                const initials = company.name.split(' ').filter(w => w.length > 1).map(w => w[0]).join('').slice(0, 4);
                doc.text(initials, M, y + 14);
            }
            const infoX = M + logoMaxW + 6;
            doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
            const nameLines = doc.splitTextToSize(company.name.toUpperCase(), 95);
            let iy = y + 4;
            for (const nl of nameLines.slice(0, 2)) { doc.text(nl, infoX, iy); iy += 5; }
            doc.setFontSize(7.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            doc.text(`NIT ${company.nit}-${company.dv}  ·  Responsable de IVA`, infoX, iy); iy += 3.8;
            const loc0 = [company.address, company.city, company.department].filter(Boolean).join(', ');
            if (loc0) { doc.text(loc0, infoX, iy); iy += 3.8; }
            const contact0 = [company.phone ? `Tel: ${company.phone}` : '', company.email || ''].filter(Boolean).join('   ·   ');
            if (contact0) { doc.text(contact0, infoX, iy); iy += 3.8; }

            const badgeW = 56, badgeH = 24, badgeX = pw - M - badgeW;
            doc.setFillColor(...PRIMARY);
            doc.roundedRect(badgeX, y, badgeW, badgeH, 2.5, 2.5, 'F');
            doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(...WHITE);
            const dl = doc.splitTextToSize(docTypeLabels[document.doc_type] || 'DOCUMENTO', badgeW - 6);
            doc.text(dl, badgeX + badgeW / 2, y + 6, { align: 'center' });
            doc.setFontSize(15);
            doc.text(`${prefix}${document.number || ''}`, badgeX + badgeW / 2, y + badgeH - 6, { align: 'center' });

            y = Math.max(iy, y + badgeH) + 3;
            doc.setDrawColor(...PRIMARY); doc.setLineWidth(0.8);
            doc.line(M, y, M + CW, y);
            doc.setDrawColor(...ACCENT); doc.setLineWidth(0.8);
            doc.line(M, y, M + CW * 0.28, y);
            y += 5;
        }

        // =====================================================
        // CLIENTE
        // =====================================================
        const vendedor = (commercialName || '').trim();
        const showVendedor = !isPurchaseDoc && !!vendedor;
        const showEntrega = document.doc_type === 'SALES_ORDER' && !!document.expected_delivery_date;
        const dueDate = document.due_date ? fmtDate(document.due_date) : '';
        const warehouseName = ((document.warehouse as { name?: string } | undefined)?.name || '').trim();
        const conceptText = (document.notes_public || '').trim();

        if (isFiscalDoc) {
            // ---- Bloque de cliente en bandas (estilo WorldOffice) ----
            const half = CW / 2;
            const band = (x: number, w: number, label: string) => {
                doc.setFillColor(...PRIMARY);
                doc.rect(x, y, w, 4, 'F');
                doc.setFontSize(6); doc.setFont('helvetica', 'bold'); doc.setTextColor(...WHITE);
                doc.text(label.toUpperCase(), x + 1.5, y + 2.8);
            };
            const val = (x: number, yy: number, v: string, size = 8) => {
                doc.setFontSize(size); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
                doc.text(v || '-', x + 1.5, yy);
            };
            const cell = (x: number, w: number, yy: number) => { doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.rect(x, yy, w, 6, 'S'); };

            // Fila 1: CLIENTE / NIT | POR CONCEPTO DE
            band(M, half, `${partyLabel} / NIT`);
            band(M + half, CW - half, 'Por concepto de');
            let ry = y + 4;
            doc.rect(M, ry, half, 8, 'S'); doc.rect(M + half, ry, CW - half, 8, 'S');
            val(M, ry + 3.2, document.party?.legal_name || '', 8.5);
            val(M, ry + 6.6, `NIT: ${document.party?.doc_number || '-'}`, 7);
            doc.setFontSize(7.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
            const conc = doc.splitTextToSize(conceptText || '-', CW - half - 3) as string[];
            let cy = ry + 3.2; for (const c of conc.slice(0, 2)) { doc.text(c, M + half + 1.5, cy); cy += 3.4; }
            y = ry + 8;

            // Fila 2: DIRECCIÓN | CIUDAD | TELÉFONO | OBSERVACIÓN
            const q = CW / 4;
            band(M, q, 'Dirección'); band(M + q, q, 'Ciudad'); band(M + 2 * q, q, 'Teléfono'); band(M + 3 * q, CW - 3 * q, 'Observación');
            ry = y + 4;
            cell(M, q, ry); cell(M + q, q, ry); cell(M + 2 * q, q, ry); cell(M + 3 * q, CW - 3 * q, ry);
            val(M, ry + 4, (party?.address as string) || '', 7.5);
            val(M + q, ry + 4, (party?.city as string) || '', 7.5);
            val(M + 2 * q, ry + 4, document.party?.phone || '', 7.5);
            y = ry + 6;

            // Fila 3: FECHA FACTURA | VENCIMIENTO | FORMA DE PAGO | VENDEDOR | SUCURSAL
            const f = CW / 5;
            band(M, f, 'Fecha factura'); band(M + f, f, 'Vencimiento'); band(M + 2 * f, f, 'Forma de pago'); band(M + 3 * f, f, 'Vendedor'); band(M + 4 * f, CW - 4 * f, 'Sucursal');
            ry = y + 4;
            cell(M, f, ry); cell(M + f, f, ry); cell(M + 2 * f, f, ry); cell(M + 3 * f, f, ry); cell(M + 4 * f, CW - 4 * f, ry);
            val(M, ry + 4, fmtDate(document.issue_date), 7.5);
            val(M + f, ry + 4, dueDate || fmtDate(document.issue_date), 7.5);
            val(M + 2 * f, ry + 4, 'Contado', 7.5);
            val(M + 3 * f, ry + 4, vendedor, 7);
            val(M + 4 * f, ry + 4, warehouseName, 7);
            y = ry + 6 + 3;
        } else {
            // ---- Bloque de cliente moderno (no fiscal) ----
            const isFiscalDocLocal = false;
            const colGap = 8;
            const colW = (CW - colGap) / 2;
            const lx = M + 4;
            const rx = M + colW + colGap;
            const leftFields: [string, string, number?][] = [
                [partyLabel, document.party?.legal_name || ''],
                ['NIT / CC', document.party?.doc_number || ''],
                ['Dirección', (party?.address as string) || ''],
                ['Ciudad', (party?.city as string) || ''],
            ];
            const rightFields: [string, string, number?][] = [
                ['Teléfono', document.party?.phone || ''],
                ['Fecha', fmtDate(document.issue_date), 24],
            ];
            rightFields.push(['Forma de pago', 'Contado', 30]);
            if (showVendedor) rightFields.push(['Vendedor', vendedor, 22]);
            if (showEntrega) rightFields.push(['Entrega aprox.', fmtDate(document.expected_delivery_date), 30]);

            const rowStep = 5, firstRowY = 5.5;
            const gridRows = Math.max(leftFields.length, rightFields.length);
            const fieldsBottom = firstRowY + (gridRows - 1) * rowStep + 2;
            doc.setFontSize(8.5);
            const conceptLines: string[] = conceptText ? (doc.splitTextToSize(conceptText, CW - 42) as string[]) : [];
            const conceptTop = fieldsBottom + 3;
            const clientH = conceptText ? (conceptTop + conceptLines.length * 3.8 + 2) : (fieldsBottom + 2);

            doc.setFillColor(...SOFT); doc.setDrawColor(...LINE); doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, clientH, 2, 2, 'FD');
            const fieldFn = (lab: string, v: string, x: number, yy: number, labW = 26) => {
                doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
                doc.text(lab.toUpperCase(), x, yy);
                doc.setFontSize(8.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
                doc.text(v || '-', x + labW, yy);
            };
            leftFields.forEach(([lab, v, labW], i) => fieldFn(lab, v, lx, y + firstRowY + i * rowStep, labW));
            rightFields.forEach(([lab, v, labW], i) => fieldFn(lab, v, rx, y + firstRowY + i * rowStep, labW));
            if (conceptText) {
                const cyy = y + conceptTop;
                doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
                doc.text('POR CONCEPTO DE', lx, cyy);
                doc.setFontSize(8.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
                doc.text(conceptLines, lx + 34, cyy);
            }
            void isFiscalDocLocal;
            y += clientH + 3;
        }

        // =====================================================
        // TABLA DE ÍTEMS
        // =====================================================
        const hideLote = isSaleInfoDoc;
        type RowCtx = { i: number; line: DocumentLine; sku: string; qty: number; price: number; iva: number; ivaAmt: number; total: number };
        // Ancho de texto disponible en la columna "Descripción" (se asigna más abajo,
        // una vez conocidas las columnas de ancho fijo). El render lo lee por clausura
        // para forzar el TÍTULO del producto a UN SOLO renglón (petición del contador):
        // si no cabe, se recorta con "…"; la nota de la línea va aparte, en renglones
        // propios debajo, estilo WorldOffice.
        let descTextW = 60;
        // Recorta un texto para que quepa en un ancho dado (en mm) a la fuente actual.
        const fitOneLine = (txt: string): string => {
            if (!txt) return '';
            if (doc.getTextWidth(txt) <= descTextW) return txt;
            let t = txt;
            while (t.length > 1 && doc.getTextWidth(t + '...') > descTextW) t = t.slice(0, -1);
            return t.trimEnd() + '...';
        };
        const cols: { title: string; style: Partial<Styles>; render: (ctx: RowCtx) => string }[] = [
            { title: '#', style: { halign: 'center', cellWidth: 7 }, render: ({ i }) => String(i + 1) },
            { title: 'Código', style: { cellWidth: 18, fontStyle: 'bold' }, render: ({ sku }) => sku },
            {
                title: 'Descripción', style: { cellWidth: 'auto' }, render: ({ line }) => {
                    // El título del producto va en UN SOLO renglón (recortado si no cabe);
                    // la nota de la línea (si existe) se imprime debajo, estilo WorldOffice.
                    const desc = fitOneLine(line.description || '');
                    const note = (line as { notes?: string | null }).notes;
                    if (note && String(note).trim()) {
                        // Prefijo ASCII: la fuente estándar del PDF no trae glifos como "↳"
                        // (salen como mojibake y descuadran el renglón).
                        const noteLines = String(note).trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
                        if (noteLines.length) return desc + '\n' + noteLines.map(n => `- ${n}`).join('\n');
                    }
                    return desc;
                },
            },
            { title: 'Cant.', style: { halign: 'right', cellWidth: 12 }, render: ({ qty }) => fmtInt(qty) },
            ...(hideLote ? [] : [
                { title: 'Lote', style: { halign: 'center', cellWidth: 15, minCellHeight: 6 } as Partial<Styles>, render: () => '' },
                { title: 'F. Venc.', style: { halign: 'center', cellWidth: 15, minCellHeight: 6 } as Partial<Styles>, render: () => '' },
            ]),
            { title: 'U. Med', style: { halign: 'center', cellWidth: 9 }, render: () => 'Und.' },
            { title: 'Vr Unitario', style: { halign: 'right', cellWidth: 18 }, render: ({ price }) => fmtInt(price) },
            { title: 'IVA', style: { halign: 'center', cellWidth: 9 }, render: ({ iva }) => `${iva}%` },
            { title: 'Vr IVA', style: { halign: 'right', cellWidth: 16 }, render: ({ ivaAmt }) => fmtInt(ivaAmt) },
            { title: 'Dcto %', style: { halign: 'center', cellWidth: 9 }, render: () => '0' },
            { title: 'Total', style: { halign: 'right', cellWidth: 22, fontStyle: 'bold' }, render: ({ line, total }) => fmtInt(Number(line.line_total) || total) },
        ];
        // Calcula el ancho real de texto de la columna "Descripción": ancho útil de la
        // página menos la suma de columnas de ancho fijo, menos el padding (2mm por lado).
        {
            const fixedSum = cols.reduce((s, c) => s + (typeof c.style.cellWidth === 'number' ? (c.style.cellWidth as number) : 0), 0);
            descTextW = Math.max(24, (pw - 2 * M) - fixedSum - 4);
            // La medición del texto se hace a la fuente/ tamaño de la tabla (helvetica 7).
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7);
        }

        let calcSubtotal = 0;
        let calcTaxes = 0;
        const tBody = (document.lines || []).map((line, i) => {
            const qty = Number(line.qty) || 0;
            const price = Number(line.unit_price) || 0;
            const base = qty * price;
            const iva = lineIvaRate(line);
            const ivaAmt = base * (iva / 100);
            calcSubtotal += base;
            calcTaxes += ivaAmt;
            const prod = (line as { product?: { sku?: string } | { sku?: string }[] | null }).product;
            const sku = (Array.isArray(prod) ? prod[0]?.sku : prod?.sku) || '';
            const ctx: RowCtx = { i, line, sku, qty, price, iva, ivaAmt, total: base + ivaAmt };
            return cols.map((c) => c.render(ctx));
        });

        autoTable(doc, {
            startY: y,
            head: [cols.map((c) => c.title)],
            body: tBody,
            styles: {
                fontSize: 7,
                cellPadding: { top: 1.4, bottom: 1.4, left: 2, right: 2 },
                font: 'helvetica',
                valign: 'middle',
                textColor: INK as unknown as [number, number, number],
                lineColor: LINE as unknown as [number, number, number],
                lineWidth: 0.1,
            },
            headStyles: {
                fillColor: PRIMARY as unknown as [number, number, number],
                textColor: WHITE as unknown as [number, number, number],
                fontStyle: 'bold',
                fontSize: 7,
                halign: 'center',
                valign: 'middle',
                cellPadding: 2,
                lineWidth: 0,
            },
            alternateRowStyles: { fillColor: SOFT as unknown as [number, number, number] },
            columnStyles: Object.fromEntries(cols.map((c, i) => [i, c.style])) as Record<number, Partial<Styles>>,
            margin: { left: M, right: M },
            theme: 'grid',
        });

        y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || y + 30;

        if (document.status === 'VOIDED') {
            doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
            doc.text('•  ANULADA  •', pw / 2, y + 6, { align: 'center' });
            y += 10;
        }

        y += 4;

        // =====================================================
        // TOTALES + VALOR EN LETRAS
        // =====================================================
        const subtotal = calcSubtotal || Number(document.subtotal) || 0;
        const taxes = calcTaxes || Number(document.taxes) || 0;
        const total = subtotal + taxes;

        const totalsW = 72;
        const totalsX = pw - M - totalsW;
        const leftBoxW = totalsX - M - 6;

        doc.setFillColor(...SOFT); doc.setDrawColor(...LINE); doc.setLineWidth(0.3);
        doc.roundedRect(M, y, leftBoxW, 24, 2, 2, 'FD');
        doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
        doc.text('SON', M + 4, y + 6);
        doc.text(`TOTAL ÍTEMS: ${document.lines?.length || 0}`, M + 4, y + 21);
        doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK);
        doc.text(doc.splitTextToSize(numberToWords(total), leftBoxW - 8), M + 4, y + 11);

        const isFiscalInvoice = document.doc_type === 'INVOICE';
        const wh = withholdings;
        type TRow = { l: string; v: string };
        let ty = y;
        const rowH = 5.2;
        const bigH = 8.5;
        const drawRows = (rws: TRow[]) => {
            for (const r of rws) {
                doc.setDrawColor(...LINE); doc.setLineWidth(0.2);
                doc.line(totalsX, ty + rowH, totalsX + totalsW, ty + rowH);
                doc.setFontSize(8); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
                doc.text(r.l, totalsX + 2, ty + 3.6);
                doc.setTextColor(...INK);
                doc.text(r.v, totalsX + totalsW - 2, ty + 3.6, { align: 'right' });
                ty += rowH;
            }
        };
        const drawBig = (label: string, value: string, fill: RGB) => {
            ty += 1;
            doc.setFillColor(...fill);
            doc.roundedRect(totalsX, ty, totalsW, bigH, 2, 2, 'F');
            doc.setFontSize(7.6); doc.setFont('helvetica', 'bold'); doc.setTextColor(...WHITE);
            doc.text(label, totalsX + 2.5, ty + 5.6);
            doc.text(`$ ${value}`, totalsX + totalsW - 2.5, ty + 5.6, { align: 'right' });
            ty += bigH;
        };

        drawRows([
            { l: 'Subtotal', v: fmtInt(subtotal) },
            { l: 'Descuento', v: fmtInt(0) },
            { l: 'IVA', v: fmtInt(taxes) },
        ]);
        if (isFiscalInvoice) {
            drawBig('TOTAL DE LA OPERACIÓN', fmtInt(total), PRIMARY);
            drawRows([
                { l: 'Retefuente', v: fmtInt(wh?.retefuente ?? 0) },
                { l: 'ReteIVA', v: fmtInt(wh?.reteiva ?? 0) },
                { l: 'ReteICA', v: fmtInt(wh?.reteica ?? 0) },
            ]);
            drawBig('TOTAL MENOS RETENCIONES', fmtInt(total - (wh?.total ?? 0)), ACCENT);
        } else {
            drawBig('TOTAL A PAGAR', fmtInt(total), PRIMARY);
        }

        y = Math.max(y + 24, ty) + 6;

        // =====================================================
        // RETENCIÓN INFORMATIVA (cotización / pedido / nota débito)
        // =====================================================
        if (withholdings && withholdings.total > 0 && ['QUOTATION', 'SALES_ORDER', 'DEBIT_NOTE'].includes(document.doc_type)) {
            const w = withholdings;
            const parts: string[] = [];
            if (w.retefuente > 0) parts.push(`Retefuente: $ ${fmtInt(w.retefuente)}`);
            if (w.reteica > 0) parts.push(`ReteICA: $ ${fmtInt(w.reteica)}`);
            if (w.reteiva > 0) parts.push(`ReteIVA: $ ${fmtInt(w.reteiva)}`);
            const neto = total - w.total;
            const boxH = 15;
            doc.setFillColor(...SOFT); doc.setDrawColor(...PRIMARY); doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, boxH, 2, 2, 'FD');
            doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
            doc.text('RETENCIONES INFORMATIVAS', M + 4, y + 4.5);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(6);
            doc.text('Las practica el cliente al momento del pago. Valor informativo; se aplica con la facturación.', M + 46, y + 4.5);
            doc.setFontSize(8); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
            doc.text(parts.join('      ·      '), M + 4, y + 9.4);
            doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
            doc.text(`Total retención: $ ${fmtInt(w.total)}`, M + 4, y + 13);
            doc.text(`Neto estimado a recibir: $ ${fmtInt(neto)}`, M + 60, y + 13);
            y += boxH + 5;
        }

        // =====================================================
        // OBSERVACIONES FINALES (pedidos ya cerrados)
        // =====================================================
        const finalNotes = (document.final_notes || '').trim();
        if (finalNotes) {
            doc.setFontSize(8);
            const fnLines = doc.splitTextToSize(finalNotes, CW - 8) as string[];
            const boxH = 8 + fnLines.length * 3.8;
            doc.setFillColor(...SOFT); doc.setDrawColor(...LINE); doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, boxH, 2, 2, 'FD');
            doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
            doc.text('OBSERVACIONES FINALES', M + 4, y + 4.5);
            doc.setFontSize(8); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
            let fy = y + 8.5;
            for (const fl of fnLines) { doc.text(fl, M + 4, fy); fy += 3.8; }
            y += boxH + 5;
        }

        // =====================================================
        // PIE FISCAL (estilo WorldOffice): letra de cambio · bancos ·
        // representación gráfica (QR) + contacto/correos · CUFE · proveedor PT
        // =====================================================
        if (isFiscalDoc) {
            const pageH = doc.internal.pageSize.height;
            // Alto estimado del pie para decidir salto de página
            const bancos = ic?.bancos || [];
            const needed = 8 + Math.ceil(bancos.length / 2) * 2.6 + 22 + 7;
            if (y + needed > pageH - M) { doc.addPage(); y = M; }

            // Nota legal (letra de cambio)
            const pieLegal = ic?.pie_legal || 'La presente factura de venta electrónica se asemeja en todos sus efectos legales a una letra de cambio (Art. 774 C.Co, Ley 1231 de 2008).';
            doc.setFontSize(6.3); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            for (const w of (doc.splitTextToSize(pieLegal, CW - 8) as string[])) { doc.text(w, pw / 2, y, { align: 'center' }); y += 2.6; }
            y += 0.8;

            // Cuentas bancarias
            if (bancos.length) {
                doc.setFontSize(6.3); doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK);
                doc.text(`Favor consignar a nombre de ${company.name}:`, pw / 2, y, { align: 'center' });
                y += 2.8;
                doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
                const bLines = bancos.map(b => `${b.banco || ''} ${b.tipo || ''} N° ${b.numero || ''}`.trim());
                // dos por renglón
                for (let i = 0; i < bLines.length; i += 2) {
                    const row = bLines.slice(i, i + 2).join('       ·       ');
                    doc.text(row, pw / 2, y, { align: 'center' }); y += 2.6;
                }
            }
            y += 1;

            // Banda inferior: QR + representación gráfica | contacto + correos
            const bandH = 22;
            if (y + bandH > pageH - M) { doc.addPage(); y = M; }
            const bandY = y;
            const colL = CW * 0.52;
            doc.setDrawColor(...LINE); doc.setLineWidth(0.3);
            doc.roundedRect(M, bandY, CW, bandH, 2, 2, 'S');
            doc.setDrawColor(...LINE); doc.line(M + colL, bandY, M + colL, bandY + bandH);

            // QR (si está emitida)
            let qrW = 0;
            if (ed?.qr_data) {
                try {
                    const qrUrl = await QRCode.toDataURL(ed.qr_data, { margin: 0, width: 240, errorCorrectionLevel: 'M' });
                    doc.addImage(qrUrl, 'PNG', M + 2, bandY + 2, 18, 18);
                    qrW = 20;
                } catch { /* sigue sin QR */ }
            }
            const repX = M + 2 + qrW + 1;
            doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
            doc.text('Representación Gráfica de la Factura Electrónica', repX, bandY + 5, { maxWidth: colL - qrW - 6 });
            doc.setFontSize(5.8); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            let rpy = bandY + 9.5;
            const genTxt = ed?.sent_at ? fmtDateTime(ed.sent_at) : fmtDate(document.issue_date);
            doc.text(`Fecha y hora de generación: ${genTxt}`, repX, rpy); rpy += 3;
            doc.text('Medios de pago: Acuerdo mutuo', repX, rpy); rpy += 3;
            if (!isProdEnv) { doc.setTextColor(...GREEN); doc.setFont('helvetica', 'bold'); doc.text('AMBIENTE DE PRUEBAS (habilitación DIAN)', repX, rpy); }

            // Contacto + correos (derecha)
            const cx = M + colL + 2;
            const loc = [company.address, company.city].filter(Boolean).join(' - ');
            doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK);
            doc.text(`${loc}`, cx, bandY + 5, { maxWidth: CW - colL - 4 });
            doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            if (company.phone) doc.text(`Teléfono ${company.phone}`, cx, bandY + 8.5);
            const ct = ic?.contactos;
            if (ct) {
                doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
                doc.text('CORREOS ELECTRÓNICOS', cx, bandY + 12.5);
                doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
                let ey = bandY + 15.5;
                if (ct.facturacion) { doc.text(`Facturación: ${ct.facturacion}`, cx, ey); ey += 3; }
                if (ct.cartera) { doc.text(`Cartera: ${ct.cartera}`, cx, ey); ey += 3; }
                if (ct.contabilidad) { doc.text(`Contabilidad: ${ct.contabilidad}`, cx, ey); ey += 3; }
            }
            y = bandY + bandH + 2;

            // CUFE + expedición
            if (ed?.cufe) {
                if (y + 10 > pageH - M) { doc.addPage(); y = M; }
                doc.setFontSize(6); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
                doc.text('CUFE:', M, y);
                doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
                const cufeLines = doc.splitTextToSize(ed.cufe, CW - 14) as string[];
                doc.text(cufeLines, M + 9, y);
                y += Math.max(cufeLines.length * 2.6, 3) + 0.5;
                const dianHost = isProdEnv ? 'catalogo-vpfe.dian.gov.co' : 'catalogo-vpfe-hab.dian.gov.co';
                doc.setFontSize(5.4); doc.setTextColor(...MUTED);
                doc.text(`Expedición: ${ed?.sent_at ? fmtDateTime(ed.sent_at) : fmtDate(document.issue_date)}   ·   Verifique en ${dianHost}`, M, y);
                y += 3.5;
            }

            // Proveedor tecnológico
            doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, y, M + CW, y); y += 2.5;
            const ptNombre = ic?.pt_nombre || 'Factus';
            const ptNit = ic?.pt_nit ? ` NIT ${ic.pt_nit}` : '';
            const sw = ic?.software || 'Factus';
            doc.setFontSize(5.6); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            doc.text(`Fabricante y Proveedor Tecnológico: ${ptNombre}${ptNit}   ·   Software: ${sw}`, pw / 2, y, { align: 'center' });
            y += 3;
        } else {
            // ---- Pie no fiscal (cotización/pedido/remisión) ----
            if (document.doc_type === 'QUOTATION') {
                doc.setFillColor(...PRIMARY_SOFT); doc.setDrawColor(...ACCENT); doc.setLineWidth(0.4);
                doc.roundedRect(M, y, CW, 9, 2, 2, 'FD');
                doc.setFontSize(8.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
                doc.text('Esta cotización tiene una validez de 8 días calendario a partir de la fecha de emisión.', pw / 2, y + 5.6, { align: 'center' });
                y += 13;
            }
            const pageH = doc.internal.pageSize.height;
            const pie = ic?.pie_legal || 'Documento informativo. No es una factura de venta.';
            const pieWrapped = doc.splitTextToSize(pie, CW - 10) as string[];
            if (y + pieWrapped.length * 3 + 14 > pageH - M) { doc.addPage(); y = M; }
            doc.setFontSize(6.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            for (const w of pieWrapped) { doc.text(w, pw / 2, y, { align: 'center' }); y += 3; }
            y += 2;
            doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, y, M + CW, y); y += 4;
            doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
            doc.text(company.name, M, y);
            doc.setFont('helvetica', 'normal'); doc.setTextColor(...MUTED);
            const loc = [company.address, company.city, company.department].filter(Boolean).join(', ');
            const foot = [loc, company.phone ? `Tel: ${company.phone}` : '', company.email || ''].filter(Boolean).join('   ·   ');
            doc.text(foot, M, y + 4);
        }

        const docNum = document.number || 'SIN-NUMERO';
        doc.save(`${document.doc_type}_${docNum}.pdf`);
    }
};
