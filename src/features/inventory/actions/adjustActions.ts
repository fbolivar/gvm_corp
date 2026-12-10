'use server';

import { createClient } from '@/lib/supabase/server';
import { insufficientStockMessage } from '@/features/inventory/utils/stockGuard';
import { revalidatePath } from 'next/cache';

/**
 * Corrección de movimientos de inventario — "solo Laura (y los admin) corrigen".
 *
 * Corregir = ANULAR por reverso: se inserta el movimiento CONTRARIO (misma
 * cantidad, mismo lote/bodega), nunca se borra ni se edita el original. Así el
 * Kardex conserva la traza y el trigger `adjust_lot_on_movement` devuelve las
 * unidades al lote. La autorización vive en la función `can_adjust_inventory()`
 * (base de datos) y se exige aquí, no solo en el botón del cliente.
 */

// Extrae el mensaje real también de los objetos planos de PostgREST (no son Error).
function errMessage(e: unknown): string {
    if (e instanceof Error) return e.message;
    if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
    return 'Error desconocido';
}

export async function canAdjustInventory(): Promise<boolean> {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return false;
    const { data, error } = await supabase.rpc('can_adjust_inventory');
    if (error) { console.error('[adjust] can_adjust_inventory:', error.message); return false; }
    return data === true;
}

export async function voidInventoryMovementAction(
    movementId: string,
): Promise<{ success?: true; error?: string }> {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { error: 'No autenticado' };

    const { data: can, error: canErr } = await supabase.rpc('can_adjust_inventory');
    if (canErr) return { error: 'No se pudo verificar el permiso: ' + canErr.message };
    if (can !== true) return { error: 'No tienes permiso para anular movimientos de inventario.' };

    const { data: mov, error: movErr } = await supabase
        .from('inventory_movements')
        .select('id, type, qty, product_id, warehouse_id, lot_id, cost, ref_doc_type')
        .eq('id', movementId)
        .maybeSingle();
    if (movErr) return { error: errMessage(movErr) };
    if (!mov) return { error: 'El movimiento no existe o no pertenece a tu empresa.' };

    if (mov.ref_doc_type === 'ADJUST_VOID') {
        return { error: 'Ese registro ya es una anulación; no se puede anular de nuevo.' };
    }
    if (mov.type !== 'IN' && mov.type !== 'OUT') {
        return { error: 'Solo se pueden anular movimientos de entrada o salida.' };
    }

    // ¿Ya fue anulado antes?
    const { data: existingVoid } = await supabase
        .from('inventory_movements')
        .select('id')
        .eq('ref_doc_type', 'ADJUST_VOID')
        .eq('ref_doc_id', movementId)
        .maybeSingle();
    if (existingVoid) return { error: 'Este movimiento ya fue anulado.' };

    const reverseType: 'IN' | 'OUT' = mov.type === 'IN' ? 'OUT' : 'IN';
    const qty = Number(mov.qty);

    // Reversar una ENTRADA (→ salida) no debe dejar el stock en negativo: las
    // unidades ya pudieron haber salido. En ese caso no se puede "des-recibir".
    if (reverseType === 'OUT') {
        if (mov.lot_id) {
            const { data: lotRow } = await supabase
                .from('product_lots').select('qty, lot_number').eq('id', mov.lot_id).maybeSingle();
            const msg = insufficientStockMessage(lotRow?.qty as number | null, qty, {
                lotLabel: (lotRow?.lot_number as string | null) ?? null,
            });
            if (msg) return { error: `No se puede anular: ${msg} Las unidades ya no están disponibles; registra el ajuste que corresponda.` };
        } else {
            const { data: stockRow } = await supabase
                .from('product_stock').select('qty').eq('product_id', mov.product_id).eq('warehouse_id', mov.warehouse_id).maybeSingle();
            const msg = insufficientStockMessage(stockRow?.qty as number | null, qty);
            if (msg) return { error: `No se puede anular: ${msg} Las unidades ya no están disponibles; registra el ajuste que corresponda.` };
        }
    }

    const { error: insErr } = await supabase.from('inventory_movements').insert({
        product_id: mov.product_id,
        warehouse_id: mov.warehouse_id,
        type: reverseType,
        qty,
        cost: mov.cost ?? 0,
        lot_id: mov.lot_id,
        ref_doc_type: 'ADJUST_VOID',
        ref_doc_id: movementId,
        occurred_at: new Date().toISOString(),
    });
    if (insErr) return { error: 'No se pudo anular: ' + errMessage(insErr) };

    revalidatePath('/inventory/history');
    return { success: true };
}
