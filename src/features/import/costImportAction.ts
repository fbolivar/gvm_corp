'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { canViewModule } from '@/shared/lib/moduleGuard'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { revalidateProductsCache } from '@/shared/lib/cachedLookups'

export interface CostRow {
    sku: string
    cost: number
}

export interface CostImportResult {
    updated: number
    not_found: string[]   // SKUs del Excel que no existen en el catálogo
    skipped: number       // filas con SKU o costo vacío/invalido
    errors: string[]
}

export interface ProductWithoutCost {
    sku: string
    name: string
}

function norm(s: string): string {
    return s.trim().toLowerCase()
}

/**
 * Lista los productos que AÚN no tienen costo (null o 0), para armar la plantilla
 * de carga con el SKU y el nombre ya diligenciados. Pagina por si hay muchos.
 */
export async function getProductsWithoutCostAction(): Promise<ProductWithoutCost[]> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/login')
    if (!(await canViewModule('inventory'))) return []

    const { data: tenantId } = await supabase.rpc('get_my_tenant_id')
    if (!tenantId) return []

    const admin = createAdminClient()
    const out: ProductWithoutCost[] = []
    const pageSize = 1000
    let offset = 0
    for (;;) {
        const { data, error } = await admin
            .from('products')
            .select('sku, name, cost')
            .eq('tenant_id', tenantId)
            .or('cost.is.null,cost.eq.0')
            .order('sku', { ascending: true })
            .range(offset, offset + pageSize - 1)
        if (error || !data || data.length === 0) break
        for (const p of data) {
            if (p.sku) out.push({ sku: String(p.sku), name: String(p.name ?? '') })
        }
        if (data.length < pageSize) break
        offset += pageSize
    }
    return out
}

/**
 * Carga masiva de COSTOS: empareja cada fila por SKU (código interno) y escribe
 * `products.cost` (el costo que usa el aviso de "venta bajo costo" y la valorización).
 * No crea productos ni toca otros campos. Usa admin client filtrando por tenant.
 */
export async function importProductCostsAction(rows: CostRow[]): Promise<CostImportResult> {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/login')
    if (!(await canViewModule('inventory'))) return { updated: 0, not_found: [], skipped: 0, errors: ['Sin permiso para esta operación.'] }

    const { data: tenantId, error: tErr } = await supabase.rpc('get_my_tenant_id')
    if (tErr || !tenantId) {
        return { updated: 0, not_found: [], skipped: 0, errors: ['No se pudo determinar la empresa (tenant).'] }
    }

    const admin = createAdminClient()

    // Cargar SKUs del catálogo (paginado por si hay muchos)
    const bySku = new Map<string, string>()  // normSku → product_id
    const pageSize = 1000
    let offset = 0
    for (;;) {
        const { data, error } = await admin
            .from('products')
            .select('id, sku')
            .eq('tenant_id', tenantId)
            .range(offset, offset + pageSize - 1)
        if (error) {
            return { updated: 0, not_found: [], skipped: 0, errors: ['Error cargando productos: ' + error.message] }
        }
        if (!data || data.length === 0) break
        for (const p of data) {
            if (p.sku) bySku.set(norm(String(p.sku)), p.id as string)
        }
        if (data.length < pageSize) break
        offset += pageSize
    }

    const notFound: string[] = []
    const errors: string[] = []
    let skipped = 0

    // Deduplicar por producto (última fila gana)
    const toUpdate = new Map<string, number>()  // product_id → cost
    for (const r of rows) {
        const sku = (r.sku ?? '').trim()
        const cost = Number(r.cost)
        if (!sku || !isFinite(cost) || cost < 0) { skipped++; continue }
        const id = bySku.get(norm(sku))
        if (!id) { notFound.push(sku); continue }
        toUpdate.set(id, cost)
    }

    // Actualizar en lotes paralelos (más rápido que uno por uno)
    const entries = [...toUpdate.entries()]
    let updated = 0
    const chunkSize = 25
    for (let i = 0; i < entries.length; i += chunkSize) {
        const chunk = entries.slice(i, i + chunkSize)
        const results = await Promise.all(chunk.map(([id, cost]) =>
            admin.from('products').update({ cost }).eq('id', id).eq('tenant_id', tenantId)
        ))
        results.forEach((res, idx) => {
            if (res.error) errors.push(`Producto ${chunk[idx][0]}: ${res.error.message}`)
            else updated++
        })
    }

    revalidateProductsCache()
    revalidatePath('/products')
    return { updated, not_found: notFound, skipped, errors }
}
