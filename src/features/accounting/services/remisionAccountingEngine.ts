/**
 * Motor de contabilización de REMISIONES (función pura, testeable).
 *
 * Modelo de consignación definido por el contador (correo 2026-11-26): la
 * remisión entrega mercancía que todavía no se factura. Asiento:
 *   Débito : 13050502 CLIENTES REMISIONES              (base + IVA)
 *   Crédito: 14359510 INVENTARIO DADO EN CONSIGNACION  (base)
 *   Crédito: 24080108 IVA TRANSITORIO REMISIONES       (IVA, 5% y 19% a la misma)
 *
 * La DEVOLUCIÓN de remisión es el asiento INVERSO (misma estructura, lados
 * cambiados). Al facturar, el sistema generará una devolución automática por las
 * cantidades facturadas para que solo la factura reconozca la venta y descuente
 * inventario (ver fases siguientes). Este motor solo arma el asiento: no toca
 * Supabase ni inventario.
 */

export type RemisionConcept = 'CLIENTE_REMISION' | 'INVENTARIO_CONSIGNACION' | 'IVA_TRANSITORIO';
export type RemisionKind = 'REMISION' | 'DEVOLUCION';

/** Cuentas del modelo de remisión (hoy fijas; configurables a futuro). */
export interface RemisionAccounts {
    cliente_remisiones: string;
    inventario_consignacion: string;
    iva_transitorio: string;
}

export const DEFAULT_REMISION_ACCOUNTS: RemisionAccounts = {
    cliente_remisiones: '13050502',
    inventario_consignacion: '14359510',
    iva_transitorio: '24080108',
};

export interface RemisionLine {
    qty: number;
    unit_price: number;
    /** Tarifa de IVA de la línea (0 | 5 | 19). El 5% y el 19% van ambos a transitorio. */
    iva_rate: number;
}

export interface RemisionJournalLine {
    account_code: string;
    debit: number;
    credit: number;
    concept: RemisionConcept;
    iva_rate: number | null;
}

export interface RemisionResult {
    lines: RemisionJournalLine[];
    totals: { base: number; iva: number; total: number; debit: number; credit: number };
    warnings: string[];
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Construye el asiento de una remisión (o su devolución).
 * @param kind 'REMISION' (por defecto) o 'DEVOLUCION' (asiento inverso).
 */
export function buildRemisionEntry(
    lines: RemisionLine[],
    accounts: RemisionAccounts = DEFAULT_REMISION_ACCOUNTS,
    kind: RemisionKind = 'REMISION',
): RemisionResult {
    const warnings: string[] = [];

    let base = 0;
    let iva = 0;
    for (const l of lines) {
        const amt = (Number(l.qty) || 0) * (Number(l.unit_price) || 0);
        base += amt;
        iva += amt * ((Number(l.iva_rate) || 0) / 100);
    }
    base = round2(base);
    iva = round2(iva);
    const total = round2(base + iva);

    const isRem = kind === 'REMISION';
    const out: RemisionJournalLine[] = [];
    // debitWhenRem = true si la cuenta va al DÉBITO en una remisión; en la
    // devolución se invierte (debit = debitWhenRem === isRem).
    const put = (code: string, amount: number, debitWhenRem: boolean, concept: RemisionConcept) => {
        const v = round2(amount);
        if (v === 0) return;
        const debit = debitWhenRem === isRem;
        out.push({ account_code: code, debit: debit ? v : 0, credit: debit ? 0 : v, concept, iva_rate: null });
    };

    put(accounts.cliente_remisiones, total, true, 'CLIENTE_REMISION');        // Dr en remisión
    put(accounts.inventario_consignacion, base, false, 'INVENTARIO_CONSIGNACION'); // Cr en remisión
    put(accounts.iva_transitorio, iva, false, 'IVA_TRANSITORIO');             // Cr en remisión

    const debit = round2(out.reduce((s, l) => s + l.debit, 0));
    const credit = round2(out.reduce((s, l) => s + l.credit, 0));
    if (round2(debit - credit) !== 0) {
        warnings.push(`El asiento de remisión quedó descuadrado por ${round2(debit - credit)}.`);
    }
    if (total === 0) {
        warnings.push('La remisión no tiene valor (todo en $0): no genera asiento contable.');
    }

    return { lines: out, totals: { base, iva, total, debit, credit }, warnings };
}
