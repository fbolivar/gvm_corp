/**
 * Convierte un valor de celda de Excel (texto o número) a un monto en pesos
 * colombianos, interpretando el '.' como separador de MILES por defecto
 * (convención es-CO), para evitar el bug histórico de leer "60.000" como 60.
 *
 * Reglas:
 *  - Se conservan solo dígitos, '.', ',' y '-'.
 *  - Si hay coma: la coma es el separador DECIMAL (es-CO). Los puntos son miles.
 *      "1.250.000,50" → 1250000.5   ·   "60000,5" → 60000.5
 *  - Si solo hay puntos:
 *      · varios puntos  → miles         ("1.250.000" → 1250000)
 *      · un punto y el grupo final es de EXACTAMENTE 3 dígitos → miles
 *        ("60.000" → 60000, "5.000" → 5000)
 *      · un punto y el grupo final NO es de 3 dígitos → decimal
 *        ("1250.5" → 1250.5, "100.75" → 100.75)
 *  - Sin separadores → número tal cual ("60000" → 60000).
 *
 * Devuelve null si no hay un número válido (>= 0).
 */
export function parseCop(raw: unknown): number | null {
    let s = String(raw ?? '').trim()
    if (!s) return null
    // Conservar solo dígitos y separadores
    s = s.replace(/[^\d.,-]/g, '')
    if (!s || s === '-' || s === '.' || s === ',') return null

    const hasComma = s.includes(',')
    const hasDot = s.includes('.')

    if (hasComma) {
        // Coma = decimal; puntos = miles
        s = s.replace(/\./g, '').replace(',', '.')
    } else if (hasDot) {
        const parts = s.split('.')
        const lastGroup = parts[parts.length - 1]
        const treatAsThousands = parts.length > 2 || (parts.length === 2 && lastGroup.length === 3)
        if (treatAsThousands) s = s.replace(/\./g, '')
        // si no, se deja el punto como decimal
    }

    const n = Number(s)
    if (!isFinite(n) || n < 0) return null
    return n
}
