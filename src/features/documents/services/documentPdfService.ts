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

        let y = M;

        // =====================================================
        // HEADER — logo · empresa · badge de documento
        // =====================================================
        // Logo (imagen) o iniciales
        const logoH = 22;
        const logoMaxW = 44;
        let logoDrawn = false;
        if (company.logo_url) {
            const logo = await loadLogo(company.logo_url);
            if (logo) {
                const ratio = Math.min(logoMaxW / logo.w, logoH / logo.h);
                const w = logo.w * ratio;
                const h = logo.h * ratio;
                try { doc.addImage(logo.data, logo.format, M, y, w, h); logoDrawn = true; } catch { /* fallback */ }
            }
        }
        if (!logoDrawn) {
            doc.setFontSize(20);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...PRIMARY);
            const initials = company.name.split(' ').filter(w => w.length > 1).map(w => w[0]).join('').slice(0, 4);
            doc.text(initials, M, y + 14);
        }

        // Empresa (a la derecha del logo)
        const infoX = M + logoMaxW + 6;
        doc.setFontSize(13);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...PRIMARY);
        const nameLines = doc.splitTextToSize(company.name.toUpperCase(), 95);
        let iy = y + 4;
        for (const nl of nameLines.slice(0, 2)) { doc.text(nl, infoX, iy); iy += 5; }

        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...MUTED);
        doc.text(`NIT ${company.nit}-${company.dv}  ·  Responsable de IVA`, infoX, iy); iy += 3.8;
        const loc = [company.address, company.city, company.department].filter(Boolean).join(', ');
        if (loc) { doc.text(loc, infoX, iy); iy += 3.8; }
        const contact = [company.phone ? `Tel: ${company.phone}` : '', company.email || ''].filter(Boolean).join('   ·   ');
        if (contact) { doc.text(contact, infoX, iy); iy += 3.8; }

        // Badge de documento (derecha)
        const badgeW = 56;
        const badgeH = 24;
        const badgeX = pw - M - badgeW;
        doc.setFillColor(...PRIMARY);
        doc.roundedRect(badgeX, y, badgeW, badgeH, 2.5, 2.5, 'F');
        doc.setFontSize(7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...WHITE);
        const dl = doc.splitTextToSize(docTypeLabels[document.doc_type] || 'DOCUMENTO', badgeW - 6);
        doc.text(dl, badgeX + badgeW / 2, y + 6, { align: 'center' });
        doc.setFontSize(15);
        const prefix = resolution?.prefix ? `${resolution.prefix} ` : '';
        doc.text(`${prefix}${document.number || ''}`, badgeX + badgeW / 2, y + badgeH - 6, { align: 'center' });

        y = Math.max(iy, y + badgeH) + 3;

        // Línea divisoria con acento
        doc.setDrawColor(...PRIMARY);
        doc.setLineWidth(0.8);
        doc.line(M, y, M + CW, y);
        doc.setDrawColor(...ACCENT);
        doc.setLineWidth(0.8);
        doc.line(M, y, M + CW * 0.28, y);
        y += 5;

        if (resolution) {
            doc.setFontSize(6);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...MUTED);
            doc.text(
                `Autorización DIAN ${resolution.resolution_number} · Rango ${resolution.start_range}-${resolution.end_range} · Vence ${fmtDate(resolution.end_date)}`,
                M, y);
            y += 4;
        }

        // =====================================================
        // CLIENTE — bloque limpio con fondo sutil
        // =====================================================
        const party = document.party as Record<string, unknown> | undefined;
        // En documentos de compra el tercero es el proveedor, no el cliente.
        const isPurchaseDoc = document.doc_type === 'PURCHASE_ORDER' || document.doc_type === 'VENDOR_BILL';
        const partyLabel = isPurchaseDoc ? 'Proveedor' : 'Cliente';
        // Documentos comerciales informativos (cotización/pedido): muestran el
        // vendedor y, el pedido, la fecha de entrega aproximada. Petición del
        // contador (no aplica a factura/NC, cuya estructura no cambia).
        const isSaleInfoDoc = document.doc_type === 'QUOTATION' || document.doc_type === 'SALES_ORDER';
        const isFiscalDoc = document.doc_type === 'INVOICE' || document.doc_type === 'CREDIT_NOTE' || document.doc_type === 'DEBIT_NOTE';
        const vendedor = (commercialName || '').trim();
        const showVendedor = !isPurchaseDoc && !!vendedor;
        const showEntrega = document.doc_type === 'SALES_ORDER' && !!document.expected_delivery_date;
        const dueDate = document.due_date ? fmtDate(document.due_date) : '';
        const warehouseName = ((document.warehouse as { name?: string } | undefined)?.name || '').trim();

        const colGap = 8;
        const colW = (CW - colGap) / 2;
        const lx = M + 4;
        const rx = M + colW + colGap;

        // Campos por columna: [etiqueta, valor, anchoEtiqueta?]
        const leftFields: [string, string, number?][] = [
            [partyLabel, document.party?.legal_name || ''],
            ['NIT / CC', document.party?.doc_number || ''],
            ['Dirección', (party?.address as string) || ''],
            ['Ciudad', (party?.city as string) || ''],
        ];
        const rightFields: [string, string, number?][] = [
            ['Teléfono', document.party?.phone || ''],
            [isFiscalDoc ? 'Fecha factura' : 'Fecha', fmtDate(document.issue_date), 24],
        ];
        if (isFiscalDoc) {
            // La factura muestra SIEMPRE estos campos (como WorldOffice); "-" si faltan.
            rightFields.push(['Vencimiento', dueDate || fmtDate(document.issue_date), 24]);
            rightFields.push(['Forma de pago', 'Contado', 30]);
            rightFields.push(['Vendedor', vendedor, 22]);
            rightFields.push(['Sucursal', warehouseName, 22]);
        } else {
            rightFields.push(['Forma de pago', 'Contado', 30]);
            if (showVendedor) rightFields.push(['Vendedor', vendedor, 22]);
            if (showEntrega) rightFields.push(['Entrega aprox.', fmtDate(document.expected_delivery_date), 30]);
        }

        const rowStep = 5;
        const firstRowY = 5.5;
        const gridRows = Math.max(leftFields.length, rightFields.length);
        const fieldsBottom = firstRowY + (gridRows - 1) * rowStep + 2; // relativo a y

        // El concepto va a todo el ancho y envuelve (textos largos de envío/recibe),
        // DEBAJO de todos los campos para no solaparse con las filas extra.
        const conceptText = (document.notes_public || '').trim();
        doc.setFontSize(8.5);
        const conceptLines: string[] = conceptText ? (doc.splitTextToSize(conceptText, CW - 42) as string[]) : [];
        const conceptTop = fieldsBottom + 3; // relativo a y
        const clientH = conceptText ? (conceptTop + conceptLines.length * 3.8 + 2) : (fieldsBottom + 2);

        doc.setFillColor(...SOFT);
        doc.setDrawColor(...LINE);
        doc.setLineWidth(0.3);
        doc.roundedRect(M, y, CW, clientH, 2, 2, 'FD');

        const field = (lab: string, val: string, x: number, yy: number, labW = 26) => {
            doc.setFontSize(6.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...MUTED);
            doc.text(lab.toUpperCase(), x, yy);
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...INK);
            doc.text(val || '-', x + labW, yy);
        };

        leftFields.forEach(([lab, val, labW], i) => field(lab, val, lx, y + firstRowY + i * rowStep, labW));
        rightFields.forEach(([lab, val, labW], i) => field(lab, val, rx, y + firstRowY + i * rowStep, labW));

        // Concepto: etiqueta + texto completo a todo el ancho, en varias líneas si hace falta
        if (conceptText) {
            const cy = y + conceptTop;
            doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...MUTED);
            doc.text('POR CONCEPTO DE', lx, cy);
            doc.setFontSize(8.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...INK);
            doc.text(conceptLines, lx + 34, cy);
        }

        y += clientH + 3;

        // =====================================================
        // TABLA DE ÍTEMS
        // =====================================================
        // La columna "Lote" es una casilla fantasma para diligenciar a mano. El
        // contador pidió quitarla de cotización y pedido (documentos informativos);
        // se conserva en factura, nota crédito, remisión, etc. (no se cambia su
        // estructura). Las columnas se arman como lista para poder omitir una sin
        // reindexar los estilos a mano.
        const hideLote = isSaleInfoDoc;
        type RowCtx = { i: number; line: DocumentLine; sku: string; qty: number; price: number; iva: number; ivaAmt: number; total: number };
        const cols: { title: string; style: Partial<Styles>; render: (ctx: RowCtx) => string }[] = [
            { title: '#', style: { halign: 'center', cellWidth: 7 }, render: ({ i }) => String(i + 1) },
            { title: 'Código', style: { cellWidth: 20, fontStyle: 'bold' }, render: ({ sku }) => sku },
            { title: 'Descripción', style: { cellWidth: 'auto' }, render: ({ line }) => line.description || '' },
            { title: 'Cant.', style: { halign: 'right', cellWidth: 13 }, render: ({ qty }) => fmtInt(qty) },
            ...(hideLote ? [] : [
                { title: 'Lote', style: { halign: 'center', cellWidth: 16, minCellHeight: 9 } as Partial<Styles>, render: () => '' },
                { title: 'F. Venc.', style: { halign: 'center', cellWidth: 16, minCellHeight: 9 } as Partial<Styles>, render: () => '' },
            ]),
            { title: 'U. Med', style: { halign: 'center', cellWidth: 10 }, render: () => 'Und.' },
            { title: 'Vr Unitario', style: { halign: 'right', cellWidth: 18 }, render: ({ price }) => fmtInt(price) },
            { title: 'IVA', style: { halign: 'center', cellWidth: 10 }, render: ({ iva }) => `${iva}%` },
            { title: 'Vr IVA', style: { halign: 'right', cellWidth: 16 }, render: ({ ivaAmt }) => fmtInt(ivaAmt) },
            { title: 'Dcto %', style: { halign: 'center', cellWidth: 10 }, render: () => '0' },
            { title: 'Total', style: { halign: 'right', cellWidth: 22, fontStyle: 'bold' }, render: ({ line, total }) => fmtInt(Number(line.line_total) || total) },
        ];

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
                fontSize: 8,
                cellPadding: { top: 2.6, bottom: 2.6, left: 2.5, right: 2.5 },
                font: 'helvetica',
                textColor: INK as unknown as [number, number, number],
                lineColor: LINE as unknown as [number, number, number],
                lineWidth: 0.1,
            },
            headStyles: {
                fillColor: PRIMARY as unknown as [number, number, number],
                textColor: WHITE as unknown as [number, number, number],
                fontStyle: 'bold',
                fontSize: 7.5,
                halign: 'center',
                valign: 'middle',
                cellPadding: 2.8,
                lineWidth: 0,
            },
            alternateRowStyles: { fillColor: SOFT as unknown as [number, number, number] },
            columnStyles: Object.fromEntries(cols.map((c, i) => [i, c.style])) as Record<number, Partial<Styles>>,
            margin: { left: M, right: M },
            theme: 'grid',
        });

        y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || y + 30;

        if (document.status === 'VOIDED') {
            doc.setFontSize(13);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...MUTED);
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

        // Izquierda: valor en letras
        doc.setFillColor(...SOFT);
        doc.setDrawColor(...LINE);
        doc.setLineWidth(0.3);
        doc.roundedRect(M, y, leftBoxW, 24, 2, 2, 'FD');
        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...MUTED);
        doc.text('SON', M + 4, y + 6);
        doc.text(`TOTAL ÍTEMS: ${document.lines?.length || 0}`, M + 4, y + 21);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...INK);
        doc.text(doc.splitTextToSize(numberToWords(total), leftBoxW - 8), M + 4, y + 11);

        // Derecha: desglose. La FACTURA replica la estructura de WorldOffice
        // (petición del contador): Subtotal · Descuento · IVA · TOTAL DE LA
        // OPERACIÓN · Retefuente · ReteIVA · ReteICA · TOTAL MENOS RETENCIONES.
        // Los demás documentos conservan "TOTAL A PAGAR".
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
        // RETENCIÓN INFORMATIVA (la practica el cliente al pago)
        // =====================================================
        // En la FACTURA la retención ya va en el bloque de totales (estilo WO); el
        // recuadro informativo queda para cotización, pedido y nota débito.
        if (withholdings && withholdings.total > 0 && ['QUOTATION', 'SALES_ORDER', 'DEBIT_NOTE'].includes(document.doc_type)) {
            const w = withholdings;
            const parts: string[] = [];
            if (w.retefuente > 0) parts.push(`Retefuente: $ ${fmtInt(w.retefuente)}`);
            if (w.reteica > 0) parts.push(`ReteICA: $ ${fmtInt(w.reteica)}`);
            if (w.reteiva > 0) parts.push(`ReteIVA: $ ${fmtInt(w.reteiva)}`);
            const neto = total - w.total;
            const boxH = 15;
            doc.setFillColor(...SOFT);
            doc.setDrawColor(...PRIMARY);
            doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, boxH, 2, 2, 'FD');
            doc.setFontSize(6.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...MUTED);
            doc.text('RETENCIONES INFORMATIVAS', M + 4, y + 4.5);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(6);
            doc.text('Las practica el cliente al momento del pago. Valor informativo; se aplica con la facturación.', M + 46, y + 4.5);
            doc.setFontSize(8);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...INK);
            doc.text(parts.join('      ·      '), M + 4, y + 9.4);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...PRIMARY);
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
            doc.setFillColor(...SOFT);
            doc.setDrawColor(...LINE);
            doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, boxH, 2, 2, 'FD');
            doc.setFontSize(6.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...MUTED);
            doc.text('OBSERVACIONES FINALES', M + 4, y + 4.5);
            doc.setFontSize(8);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...INK);
            let fy = y + 8.5;
            for (const fl of fnLines) { doc.text(fl, M + 4, fy); fy += 3.8; }
            y += boxH + 5;
        }

        // =====================================================
        // 🔐 BLOQUE DE VALIDACIÓN DIAN (QR + CUFE legible)
        // Representación gráfica de la factura electrónica. Solo aparece si el
        // documento ya fue emitido (tiene CUFE). Va aquí, junto a los totales, para
        // que quepa en la primera página en una factura normal.
        // =====================================================
        const ed = document.electronic_document;
        if (ed?.cufe) {
            // Número oficial que asignó el proveedor/DIAN (viene en el response del PT).
            // `dian_response` no está en el tipo Zod (el usado por los formularios),
            // pero sí llega del select `electronic_documents(*)`: se lee con un cast local.
            let officialNumber: string | null = null;
            try {
                const raw = (ed as unknown as { dian_response?: unknown }).dian_response;
                const r = typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown> | null);
                const data = (r?.data ?? r) as { number?: string } | null;
                officialNumber = data?.number ?? null;
            } catch { /* response no parseable: el CUFE sigue siendo la referencia válida */ }

            const isProd = String(ed.environment || '').toUpperCase() === 'PRODUCTION';
            const dianHost = isProd ? 'catalogo-vpfe.dian.gov.co' : 'catalogo-vpfe-hab.dian.gov.co';

            const dBoxH = 22;
            if (y + dBoxH + 6 > doc.internal.pageSize.height - M) { doc.addPage(); y = M; }
            const boxY = y;

            doc.setFillColor(...SOFT);
            doc.setDrawColor(...LINE);
            doc.setLineWidth(0.3);
            doc.roundedRect(M, boxY, CW, dBoxH, 2, 2, 'FD');

            // Código QR de verificación ante la DIAN.
            if (ed.qr_data) {
                try {
                    const qrUrl = await QRCode.toDataURL(ed.qr_data, { margin: 0, width: 220, errorCorrectionLevel: 'M' });
                    doc.addImage(qrUrl, 'PNG', M + 3, boxY + 3, 16, 16);
                } catch { /* si el QR falla, el bloque sigue mostrando el CUFE */ }
            }

            const tx = M + 23;
            doc.setFontSize(7.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...PRIMARY);
            doc.text(
                isProd ? 'FACTURA ELECTRÓNICA VALIDADA POR LA DIAN'
                       : 'FACTURA ELECTRÓNICA · VALIDADA DIAN (AMBIENTE DE PRUEBAS)',
                tx, boxY + 5,
            );

            let dty = boxY + 9.5;
            if (officialNumber) {
                doc.setFontSize(6.5);
                doc.setFont('helvetica', 'bold');
                doc.setTextColor(...MUTED);
                doc.text(`No. autorizado DIAN: ${officialNumber}`, tx, dty);
                dty += 4;
            }

            doc.setFontSize(6);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...MUTED);
            doc.text('CUFE:', tx, dty);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(6.5);
            doc.setTextColor(...INK);
            const cufeLines = doc.splitTextToSize(ed.cufe, CW - 42) as string[];
            doc.text(cufeLines, tx + 10, dty);

            doc.setFontSize(5.5);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...MUTED);
            doc.text(`Verifique esta factura escaneando el QR en ${dianHost}`, tx, boxY + dBoxH - 2);

            y = boxY + dBoxH + 3;
        }

        // =====================================================
        // DISCLAIMER (cotizaciones) + NOTA LEGAL
        // =====================================================
        if (document.doc_type === 'QUOTATION') {
            doc.setFillColor(...PRIMARY_SOFT);
            doc.setDrawColor(...ACCENT);
            doc.setLineWidth(0.4);
            doc.roundedRect(M, y, CW, 9, 2, 2, 'FD');
            doc.setFontSize(8.5);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(...PRIMARY);
            doc.text('Esta cotización tiene una validez de 8 días calendario a partir de la fecha de emisión.', pw / 2, y + 5.6, { align: 'center' });
            y += 13;
        }

        // =====================================================
        // BLOQUE LEGAL (factura / notas) — leyendas configurables por tenant
        // (tenants.invoice_config). Lo electrónico (CUFE/QR/resolución DIAN) lo
        // agrega el proveedor de facturación electrónica, no este PDF base.
        // =====================================================
        const ic = company.invoice_config;
        const isLegalDoc = ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(document.doc_type);
        const legal: string[] = [];
        if (ic && isLegalDoc) {
            if (Array.isArray(ic.responsabilidades) && ic.responsabilidades.length) legal.push(ic.responsabilidades.join('   ·   '));
            if (ic.actividad_economica) legal.push(`Actividad Económica ${ic.actividad_economica}`);
            if (ic.ica_leyenda && Array.isArray(ic.ica_sedes) && ic.ica_sedes.length) {
                legal.push(ic.ica_leyenda);
                for (const s of ic.ica_sedes) {
                    legal.push(`${s.sede || ''}: ${[s.dir, s.cel ? `Cel ${s.cel}` : '', s.tarifa ? `Tarifa ICA ${s.tarifa}` : ''].filter(Boolean).join(' · ')}`);
                }
            }
            if (Array.isArray(ic.bancos) && ic.bancos.length) {
                legal.push('Consignar a: ' + ic.bancos.map(b => `${b.banco || ''} ${b.tipo || ''} ${b.numero || ''}`.trim()).join('   ·   '));
            }
            if (ic.contactos) {
                const c = ic.contactos;
                legal.push([c.facturacion ? `Facturación: ${c.facturacion}` : '', c.cartera ? `Cartera: ${c.cartera}` : '', c.contabilidad ? `Contabilidad: ${c.contabilidad}` : ''].filter(Boolean).join('   ·   '));
            }
        }

        doc.setFontSize(6);
        const legalWrapped: string[] = [];
        for (const l of legal) for (const w of (doc.splitTextToSize(l, CW - 8) as string[])) legalWrapped.push(w);

        const pieLegal = ic?.pie_legal || 'La presente se asemeja en todos sus efectos legales a una letra de cambio (Art. 774 C.Co, Ley 1231/2008).';
        const pieWrapped = doc.splitTextToSize(pieLegal, CW - 10) as string[];

        // Salto de página si el bloque legal + el pie + el pie de contacto no caben.
        // El cupo reservado (cushion) es el alto real del pie de contacto (~12 mm),
        // no un margen grande: así la factura no salta de página innecesariamente.
        const pageH = doc.internal.pageSize.height;
        const needed = legalWrapped.length * 2.7 + pieWrapped.length * 3 + 14;
        if (y + needed > pageH - M) { doc.addPage(); y = M; }

        if (legalWrapped.length) {
            const boxH = 3.5 + legalWrapped.length * 2.7;
            doc.setFillColor(...SOFT);
            doc.setDrawColor(...LINE);
            doc.setLineWidth(0.3);
            doc.roundedRect(M, y, CW, boxH, 2, 2, 'FD');
            doc.setFontSize(5.8);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(...MUTED);
            let ly = y + 3.2;
            for (const w of legalWrapped) { doc.text(w, M + 3, ly); ly += 2.7; }
            y += boxH + 2.5;
        }

        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...MUTED);
        for (const w of pieWrapped) { doc.text(w, pw / 2, y, { align: 'center' }); y += 3; }
        y += 2;

        // Footer contacto
        doc.setDrawColor(...LINE);
        doc.setLineWidth(0.3);
        doc.line(M, y, M + CW, y);
        y += 4;
        doc.setFontSize(7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...PRIMARY);
        doc.text(company.name, M, y);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...MUTED);
        const foot = [loc, company.phone ? `Tel: ${company.phone}` : '', company.email || ''].filter(Boolean).join('   ·   ');
        doc.text(foot, M, y + 4);

        const docNum = document.number || 'SIN-NUMERO';
        doc.save(`${document.doc_type}_${docNum}.pdf`);
    }
};
