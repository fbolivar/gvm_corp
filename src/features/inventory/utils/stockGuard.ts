/**
 * Guard de "no sacar más de lo que hay" para salidas de inventario.
 *
 * Contexto (2026-12-10): el trigger `adjust_lot_on_movement` usaba
 * GREATEST(0, qty - salida), así que una salida mayor a lo disponible NO se
 * bloqueaba: el lote quedaba en 0 y `product_stock` (entradas − salidas) podía
 * quedar en negativo, en silencio. Esta lógica pura decide si una salida es
 * válida y arma el mensaje; se usa desde la Server Action `registerScanMovement`
 * y se congela con tests.
 */

const fmt = (n: number) => n.toLocaleString('es-CO', { maximumFractionDigits: 3 });

/**
 * Devuelve un mensaje de error si `requested` supera `available`, o null si la
 * salida cabe. `available` se trata como 0 cuando es null/undefined/negativo
 * (un stock negativo heredado no debe habilitar más salidas).
 */
export function insufficientStockMessage(
    available: number | null | undefined,
    requested: number,
    context: { lotLabel?: string | null } = {},
): string | null {
    const avail = Number.isFinite(available as number) && (available as number) > 0 ? (available as number) : 0;
    if (requested <= avail) return null;

    const where = context.lotLabel ? `el lote ${context.lotLabel}` : 'la bodega';
    if (avail <= 0) {
        return `No hay unidades disponibles en ${where} para hacer la salida. ` +
            `Intentas sacar ${fmt(requested)} y no hay existencia.`;
    }
    return `No hay suficientes unidades en ${where}: ` +
        `disponibles ${fmt(avail)}, intentas sacar ${fmt(requested)}.`;
}
