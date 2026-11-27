'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { canViewModule } from '@/shared/lib/moduleGuard'
import { accountingService } from '../services/accountingService'
import { purchaseAccountingService } from '../services/purchaseAccountingService'
import { costOfSalesService } from '../services/costOfSalesService'
import { buildRemisionEntry } from '../services/remisionAccountingEngine'
import { resolveLineIvaRate } from '../services/salesAccountingEngine'

/**
 * Simulación de la contabilización de ventas.
 *
 * Calcula el asiento que generaría cada factura o nota crédito CON LAS MISMAS
 * REGLAS que usaría la contabilización real, pero NO escribe nada. Sirve para
 * que el contador valide la parametrización antes de encender el automático.
 */

export interface SimulatedLine {
    account_code: string;
    concept: string;
    iva_rate: number | null;
    debit: number;
    credit: number;
}

export interface SimulatedDocument {
    id: string;
    number: string | null;
    doc_type: string;
    /** Facturas de WorldOffice asociadas a un pedido facturado. */
    invoice_numbers: string[];
    issue_date: string | null;
    party_name: string;
    party_doc: string;
    taxpayer_code: string | null;
    payment_form: string | null;
    /** Total del documento tal como está guardado, para contrastar. */
    doc_total: number;
    base: number;
    /** Flete cobrado al cliente (ingreso por transporte, cuenta 423510/INGRESO_FLETE). */
    flete: number;
    iva: number;
    retefuente: number;
    reteica: number;
    reteiva: number;
    autorrenta: number;
    cartera: number;
    balanced: boolean;
    warnings: string[];
    lines: SimulatedLine[];
}

export interface SimulationResult {
    documents: SimulatedDocument[];
    totals: {
        analizados: number;
        contabilizables: number;
        con_advertencias: number;
        base: number;
        flete: number;
        iva: number;
        retefuente: number;
        reteica: number;
        reteiva: number;
        autorrenta: number;
        cartera: number;
    };
    error?: string;
}

const EMPTY: SimulationResult = {
    documents: [],
    totals: { analizados: 0, contabilizables: 0, con_advertencias: 0, base: 0, flete: 0, iva: 0, retefuente: 0, reteica: 0, reteiva: 0, autorrenta: 0, cartera: 0 },
}

// ─── Simulación de COMPRAS ──────────────────────────────────────────────────

export interface SimulatedPurchaseDoc {
    id: string;
    number: string | null;
    doc_type: string;
    issue_date: string | null;
    party_name: string;
    party_doc: string;
    taxpayer_code: string | null;
    payment_form: string | null;
    doc_total: number;
    base: number;
    iva: number;
    retefuente: number;
    reteica: number;
    reteiva: number;
    proveedores: number;
    balanced: boolean;
    warnings: string[];
    lines: SimulatedLine[];
}

export interface PurchaseSimulationResult {
    documents: SimulatedPurchaseDoc[];
    totals: { analizados: number; contabilizables: number; con_advertencias: number; base: number; iva: number; retefuente: number; reteica: number; reteiva: number; proveedores: number };
    error?: string;
}

const EMPTY_PURCHASE: PurchaseSimulationResult = {
    documents: [],
    totals: { analizados: 0, contabilizables: 0, con_advertencias: 0, base: 0, iva: 0, retefuente: 0, reteica: 0, reteiva: 0, proveedores: 0 },
}

export async function simulatePurchaseAccountingAction(from: string, to: string, limit = 300): Promise<PurchaseSimulationResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ...EMPTY_PURCHASE, error: 'Sesión expirada. Vuelve a iniciar sesión.' }

    const { data: docs, error } = await supabase
        .from('documents')
        .select('id, number, doc_type, status, issue_date, total, party_id, payment_form, party:parties(legal_name, doc_number), lines:document_lines(qty, unit_price, tax_config, description, product:products(tax_category, sku))')
        .in('doc_type', ['VENDOR_BILL', 'PURCHASE_RETURN'])
        .gte('issue_date', from)
        .lte('issue_date', to)
        .order('issue_date', { ascending: true })
        .limit(limit)

    if (error) return { ...EMPTY_PURCHASE, error: `No se pudieron leer los documentos: ${error.message}` }

    const documents: SimulatedPurchaseDoc[] = []
    const totals = { ...EMPTY_PURCHASE.totals }

    for (const raw of docs ?? []) {
        const doc = raw as Record<string, unknown>
        const partyRel = doc.party as { legal_name?: string; doc_number?: string } | Array<{ legal_name?: string; doc_number?: string }> | null
        const party = Array.isArray(partyRel) ? partyRel[0] : partyRel

        const { draft, warnings } = await purchaseAccountingService.previewPurchaseEntry(supabase, doc)
        totals.analizados++
        if (warnings.length > 0) totals.con_advertencias++

        const t = draft?.totals
        if (draft && t) {
            totals.contabilizables++
            totals.base += t.base; totals.iva += t.iva; totals.retefuente += t.retefuente
            totals.reteica += t.reteica; totals.reteiva += t.reteiva; totals.proveedores += t.proveedores
        }

        documents.push({
            id: String(doc.id),
            number: (doc.number as string) ?? null,
            doc_type: String(doc.doc_type),
            issue_date: (doc.issue_date as string) ?? null,
            party_name: party?.legal_name ?? 'Proveedor',
            party_doc: party?.doc_number ?? '',
            taxpayer_code: draft?.taxpayer_code ?? null,
            payment_form: draft?.payment_form ?? null,
            doc_total: Number(doc.total) || 0,
            base: t?.base ?? 0, iva: t?.iva ?? 0, retefuente: t?.retefuente ?? 0,
            reteica: t?.reteica ?? 0, reteiva: t?.reteiva ?? 0, proveedores: t?.proveedores ?? 0,
            balanced: draft ? Math.abs(draft.totals.debit - draft.totals.credit) < 0.01 : false,
            warnings,
            lines: (draft?.lines ?? []).map(l => ({ account_code: l.account_code, concept: l.concept, iva_rate: l.iva_rate, debit: l.debit, credit: l.credit })),
        })
    }

    return { documents, totals }
}

export async function simulateSalesAccountingAction(
    from: string,
    to: string,
    limit = 300
): Promise<SimulationResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ...EMPTY, error: 'Sesión expirada. Vuelve a iniciar sesión.' }

    // Mientras la facturación real siga en WorldOffice, las facturas de la app son
    // pocas y en borrador. Los PEDIDOS FACTURADOS (status ACCEPTED, con número de
    // factura WO) son la operación real: se simulan como si fueran FV para que el
    // contador revise asientos sobre clientes, IVA y retenciones de verdad.
    const { data: docs, error } = await supabase
        .from('documents')
        .select('id, number, doc_type, status, invoice_numbers, issue_date, total, party_id, payment_form, party:parties(legal_name, doc_number), lines:document_lines(qty, unit_price, tax_config, description, product:products(tax_category, sku))')
        .or('doc_type.eq.INVOICE,doc_type.eq.CREDIT_NOTE,and(doc_type.eq.SALES_ORDER,status.eq.ACCEPTED)')
        .gte('issue_date', from)
        .lte('issue_date', to)
        .order('issue_date', { ascending: true })
        .limit(limit)

    if (error) return { ...EMPTY, error: `No se pudieron leer los documentos: ${error.message}` }

    const documents: SimulatedDocument[] = []
    const totals = { ...EMPTY.totals }

    for (const raw of docs ?? []) {
        const doc = raw as Record<string, unknown>
        const partyRel = doc.party as { legal_name?: string; doc_number?: string } | Array<{ legal_name?: string; doc_number?: string }> | null
        const party = Array.isArray(partyRel) ? partyRel[0] : partyRel

        // Un pedido facturado se contabiliza con las reglas de factura de venta.
        const simulated = doc.doc_type === 'SALES_ORDER' ? { ...doc, doc_type: 'INVOICE' } : doc
        const { draft, warnings } = await accountingService.previewSalesEntry(supabase, simulated)
        totals.analizados++
        if (warnings.length > 0) totals.con_advertencias++

        const base = draft?.totals.base ?? 0
        const flete = draft?.totals.freight ?? 0
        const iva = draft?.totals.iva ?? 0
        const retefuente = draft?.totals.retefuente ?? 0
        const reteica = draft?.totals.reteica ?? 0
        const reteiva = draft?.totals.reteiva ?? 0
        const autorrenta = draft?.totals.autorrenta ?? 0
        const cartera = draft?.totals.cartera ?? 0

        if (draft) {
            totals.contabilizables++
            totals.base += base
            totals.flete += flete
            totals.iva += iva
            totals.retefuente += retefuente
            totals.reteica += reteica
            totals.reteiva += reteiva
            totals.autorrenta += autorrenta
            totals.cartera += cartera
        }

        documents.push({
            id: String(doc.id),
            number: (doc.number as string) ?? null,
            doc_type: String(doc.doc_type),
            invoice_numbers: Array.isArray(doc.invoice_numbers) ? (doc.invoice_numbers as string[]) : [],
            issue_date: (doc.issue_date as string) ?? null,
            party_name: party?.legal_name ?? 'Consumidor Final',
            party_doc: party?.doc_number ?? '',
            taxpayer_code: draft?.taxpayer_code ?? null,
            payment_form: draft?.payment_form ?? null,
            doc_total: Number(doc.total) || 0,
            base, flete, iva, retefuente, reteica, reteiva, autorrenta, cartera,
            balanced: draft ? Math.abs(draft.totals.debit - draft.totals.credit) < 0.01 : false,
            warnings,
            lines: (draft?.lines ?? []).map(l => ({
                account_code: l.account_code,
                concept: l.concept,
                iva_rate: l.iva_rate,
                debit: l.debit,
                credit: l.credit,
            })),
        })
    }

    return { documents, totals }
}

// ─── Simulación de REMISIONES (modelo de consignación) ──────────────────────

export interface SimulatedRemisionDoc {
    id: string;
    number: string | null;
    issue_date: string | null;
    party_name: string;
    party_doc: string;
    doc_total: number;
    base: number;
    iva: number;
    total: number;
    balanced: boolean;
    warnings: string[];
    lines: SimulatedLine[];
}

export interface RemisionSimulationResult {
    documents: SimulatedRemisionDoc[];
    totals: { analizados: number; contabilizables: number; con_advertencias: number; base: number; iva: number; total: number };
    error?: string;
}

const EMPTY_REMISION: RemisionSimulationResult = {
    documents: [],
    totals: { analizados: 0, contabilizables: 0, con_advertencias: 0, base: 0, iva: 0, total: 0 },
}

/**
 * Simulación del asiento de la REMISIÓN (consignación): por cada remisión muestra
 * 13050502 Clientes remisiones (débito) / 14359510 Inventario en consignación
 * (crédito) / 24080108 IVA transitorio (crédito). NO guarda nada — es para que el
 * contador valide el modelo antes de encenderlo. Fase 1 del motor remisión→factura.
 */
export async function simulateRemisionAccountingAction(from: string, to: string, limit = 300): Promise<RemisionSimulationResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ...EMPTY_REMISION, error: 'Sesión expirada. Vuelve a iniciar sesión.' }

    const { data: docs, error } = await supabase
        .from('documents')
        .select('id, number, doc_type, status, issue_date, total, party:parties(legal_name, doc_number), lines:document_lines(qty, unit_price, tax_config, product:products(tax_category))')
        .eq('doc_type', 'DELIVERY_NOTE')
        .neq('status', 'VOIDED')
        .gte('issue_date', from)
        .lte('issue_date', to)
        .order('issue_date', { ascending: true })
        .limit(limit)

    if (error) return { ...EMPTY_REMISION, error: `No se pudieron leer las remisiones: ${error.message}` }

    const documents: SimulatedRemisionDoc[] = []
    const totals = { ...EMPTY_REMISION.totals }

    for (const raw of docs ?? []) {
        const doc = raw as Record<string, unknown>
        const partyRel = doc.party as { legal_name?: string; doc_number?: string } | Array<{ legal_name?: string; doc_number?: string }> | null
        const party = Array.isArray(partyRel) ? partyRel[0] : partyRel

        const rawLines = (doc.lines as Array<Record<string, unknown>>) ?? []
        const engineLines = rawLines.map(l => {
            const prodRel = l.product as { tax_category?: string } | Array<{ tax_category?: string }> | null
            const prod = Array.isArray(prodRel) ? prodRel[0] : prodRel
            return {
                qty: Number(l.qty) || 0,
                unit_price: Number(l.unit_price) || 0,
                iva_rate: resolveLineIvaRate(l.tax_config, prod?.tax_category),
            }
        })

        const r = buildRemisionEntry(engineLines)
        totals.analizados++
        if (r.warnings.length > 0) totals.con_advertencias++
        if (r.totals.total > 0) {
            totals.contabilizables++
            totals.base += r.totals.base
            totals.iva += r.totals.iva
            totals.total += r.totals.total
        }

        documents.push({
            id: String(doc.id),
            number: (doc.number as string) ?? null,
            issue_date: (doc.issue_date as string) ?? null,
            party_name: party?.legal_name ?? 'Cliente',
            party_doc: party?.doc_number ?? '',
            doc_total: Number(doc.total) || 0,
            base: r.totals.base, iva: r.totals.iva, total: r.totals.total,
            balanced: Math.abs(r.totals.debit - r.totals.credit) < 0.01,
            warnings: r.warnings,
            lines: r.lines.map(l => ({ account_code: l.account_code, concept: l.concept, iva_rate: l.iva_rate, debit: l.debit, credit: l.credit })),
        })
    }

    return { documents, totals }
}

// ─── Simulación de COSTO DE VENTA ───────────────────────────────────────────

export interface SimulatedCostDoc {
    id: string;
    number: string | null;
    doc_type: string;
    issue_date: string | null;
    party_name: string;
    costo: number;
    unidades_sin_costo: number;
    balanced: boolean;
    warnings: string[];
    lines: SimulatedLine[];
}

export interface CostSimulationResult {
    documents: SimulatedCostDoc[];
    totals: { analizados: number; con_costo: number; con_avisos: number; costo_total: number; unidades_sin_costo: number };
    error?: string;
}

const EMPTY_COST: CostSimulationResult = {
    documents: [],
    totals: { analizados: 0, con_costo: 0, con_avisos: 0, costo_total: 0, unidades_sin_costo: 0 },
}

/**
 * Simulación del COSTO DE VENTA sobre los pedidos facturados y facturas: muestra
 * el asiento (débito costo / crédito inventario por tarifa) con el último costo
 * del producto, SIN guardarlo. Pendiente de encender hasta el visto bueno del
 * contador sobre cuentas y método de costo.
 */
export async function simulateCostOfSalesAction(from: string, to: string, limit = 500): Promise<CostSimulationResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ...EMPTY_COST, error: 'Sesión expirada. Vuelve a iniciar sesión.' }

    const { data: docs, error } = await supabase
        .from('documents')
        .select('id, number, doc_type, status, issue_date, party:parties(legal_name), lines:document_lines(qty, tax_config, product:products(cost, tax_category, sku))')
        .or('doc_type.eq.INVOICE,and(doc_type.eq.SALES_ORDER,status.eq.ACCEPTED)')
        .gte('issue_date', from)
        .lte('issue_date', to)
        .order('issue_date', { ascending: true })
        .limit(limit)

    if (error) return { ...EMPTY_COST, error: `No se pudieron leer los documentos: ${error.message}` }

    const documents: SimulatedCostDoc[] = []
    const totals = { ...EMPTY_COST.totals }

    for (const raw of docs ?? []) {
        const doc = raw as Record<string, unknown>
        const partyRel = doc.party as { legal_name?: string } | Array<{ legal_name?: string }> | null
        const party = Array.isArray(partyRel) ? partyRel[0] : partyRel

        const draft = costOfSalesService.previewCostOfSalesEntry(doc)
        totals.analizados++
        if (draft.warnings.length > 0) totals.con_avisos++
        if (draft.totals.costo > 0) { totals.con_costo++; totals.costo_total += draft.totals.costo }
        totals.unidades_sin_costo += draft.totals.sin_costo

        documents.push({
            id: String(doc.id),
            number: (doc.number as string) ?? null,
            doc_type: String(doc.doc_type),
            issue_date: (doc.issue_date as string) ?? null,
            party_name: party?.legal_name ?? 'Consumidor Final',
            costo: draft.totals.costo,
            unidades_sin_costo: draft.totals.sin_costo,
            balanced: Math.abs(draft.totals.debit - draft.totals.credit) < 0.01,
            warnings: draft.warnings,
            lines: draft.lines.map(l => ({ account_code: l.account_code, concept: l.concept, iva_rate: l.iva_rate, debit: l.debit, credit: l.credit })),
        })
    }

    return { documents, totals }
}

// ─── Posteo MENSUAL CONSOLIDADO del costo de venta ──────────────────────────

export interface CogsPostResult {
    ok: boolean;
    message: string;
    costo?: number;
    sin_costo?: number;
    warnings?: string[];
}

/**
 * Contabiliza el costo de venta de un MES como un asiento consolidado (lo que pidió
 * el contador: mensual, no por documento). GATED por `tenants.auto_post_cogs` e
 * idempotente por mes. `period` es 'YYYY-MM'.
 */
export async function postMonthlyCogsAction(period: string): Promise<CogsPostResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ok: false, message: 'Sesión expirada. Vuelve a iniciar sesión.' }
    if (!(await canViewModule('accounting'))) return { ok: false, message: 'No tienes permiso para contabilizar.' }

    const { data: tenantId } = await supabase.rpc('get_my_tenant_id')
    if (!tenantId) return { ok: false, message: 'No se pudo determinar la empresa.' }

    try {
        const res = await costOfSalesService.postMonthlyCogs(supabase, { tenantId: tenantId as string, period })
        if (res.skipped) return { ok: false, message: res.reason ?? 'No se contabilizó.', warnings: res.warnings }
        revalidatePath('/accounting/simulation')
        return {
            ok: true,
            message: `Costo de ventas de ${period} contabilizado (${res.totals ? `$${Math.round(res.totals.costo).toLocaleString('es-CO')}` : ''}).`,
            costo: res.totals?.costo,
            sin_costo: res.totals?.sin_costo,
            warnings: res.warnings,
        }
    } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : 'Error al contabilizar el costo de venta.' }
    }
}

/** Revierte el asiento de COGS de un mes (para recalcular si llega más costo). */
export async function unpostMonthlyCogsAction(period: string): Promise<CogsPostResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return { ok: false, message: 'Sesión expirada. Vuelve a iniciar sesión.' }
    if (!(await canViewModule('accounting'))) return { ok: false, message: 'No tienes permiso para contabilizar.' }

    const { data: tenantId } = await supabase.rpc('get_my_tenant_id')
    if (!tenantId) return { ok: false, message: 'No se pudo determinar la empresa.' }

    const { removed } = await costOfSalesService.unpostMonthlyCogs(supabase, tenantId as string, period)
    revalidatePath('/accounting/simulation')
    return { ok: true, message: removed > 0 ? `Asiento de costo de ${period} revertido.` : `No había asiento de costo para ${period}.` }
}
