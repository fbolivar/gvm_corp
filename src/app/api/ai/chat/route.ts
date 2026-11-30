// @ts-nocheck
import { createOpenAI } from '@ai-sdk/openai'
import { generateText, convertToModelMessages, tool, stepCountIs } from 'ai'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  getAccess, getTenantId,
  fetchSales, fetchInventory, fetchReceivables, fetchPayroll,
  fetchPurchases, fetchTreasury, fetchCRM, fetchKpis, fetchClientesSinCompra,
} from '@/features/ai/services/businessData'

// Copiloto AGÉNTICO: el modelo decide qué herramientas llamar (no se inyectan
// datos por palabra clave). Cada herramienta consulta con admin client (salta
// RLS), así que la AUTORIZACIÓN por rol se aplica AQUÍ, dentro de cada execute,
// con getAccess (ver aprendizaje CLAUDE.md 2026-11-04). Las herramientas son de
// SOLO LECTURA + navegación: para crear/aprobar/pagar, `irA` devuelve el enlace
// a la pantalla real (con su confirmación e idempotencia) — el copiloto NUNCA
// ejecuta una escritura ni afirma haberla hecho.

const openrouter = createOpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY ?? '',
})

const model = openrouter('meta-llama/llama-3.3-70b-instruct')

export const maxDuration = 60

// Pantallas a las que el copiloto puede enrutar una acción que no ejecuta.
const ROUTES: Record<string, { href: string; label: string }> = {
  // Crear
  nuevo_pedido: { href: '/sales/orders/new', label: 'Crear un pedido de venta' },
  nueva_cotizacion: { href: '/sales/quotations/new', label: 'Crear una cotización' },
  nueva_oc: { href: '/purchasing/orders/new', label: 'Crear una orden de compra' },
  // Listas / módulos
  pedidos: { href: '/sales/orders', label: 'Pedidos de venta' },
  cotizaciones: { href: '/sales/quotations', label: 'Cotizaciones' },
  remisiones: { href: '/sales/deliveries', label: 'Remisiones' },
  facturas: { href: '/sales/invoices', label: 'Facturas de venta' },
  ventas: { href: '/sales', label: 'Ventas' },
  ordenes_compra: { href: '/purchasing/orders', label: 'Órdenes de compra' },
  compras: { href: '/purchasing', label: 'Compras' },
  cartera: { href: '/treasury/cartera', label: 'Cartera' },
  tesoreria: { href: '/treasury', label: 'Tesorería' },
  inventario: { href: '/inventory', label: 'Inventario' },
  reportes_contables: { href: '/accounting/reports', label: 'Reportes contables' },
  crm: { href: '/crm', label: 'CRM' },
  nomina: { href: '/payroll', label: 'Nómina' },
  dashboard: { href: '/dashboard', label: 'Tablero principal' },
}

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return new Response(JSON.stringify({ error: 'No autenticado' }), {
        status: 401, headers: { 'Content-Type': 'application/json' },
      })
    }

    const tenantId = await getTenantId(supabase, user.id)
    if (!tenantId) {
      return new Response(JSON.stringify({ error: 'Sin tenant' }), {
        status: 403, headers: { 'Content-Type': 'application/json' },
      })
    }

    const body = await req.json()
    const context = body.context || 'Modulo general'
    const uiMessages = body.messages ?? []
    const recentMessages = uiMessages.slice(-8)
    const modelMessages = await convertToModelMessages(recentMessages)

    // SEGURIDAD: qué áreas puede ver ESTE usuario (espeja los permisos de módulo
    // y, para salarios, la RLS real can_view_payroll()).
    const access = await getAccess(supabase, user.id)
    const db = createAdminClient()

    const denied = (area: string) => ({
      acceso_denegado: true,
      mensaje: `El usuario NO tiene permiso para ver ${area}. Dile con respeto que no estás autorizado a mostrar esa información y que lo consulte con un administrador. NO inventes ni estimes cifras.`,
    })

    const tools = {
      resumenEjecutivo: tool({
        description: 'Resumen ejecutivo del negocio: ventas y compras del mes, margen, empleados, inventario, tickets — solo de las áreas que el usuario puede ver. Úsalo para "cómo va el negocio", "resumen", "KPIs", "dame un panorama".',
        inputSchema: z.object({}),
        execute: async () => fetchKpis(db, tenantId, access),
      }),
      ventas: tool({
        description: 'Facturación/ventas del mes: total facturado, número de facturas y top 5 por monto.',
        inputSchema: z.object({}),
        execute: async () => (access.sales ? fetchSales(db, tenantId) : denied('ventas')),
      }),
      inventario: tool({
        description: 'Inventario: existencias top, productos con stock bajo y lotes que vencen en 30 días.',
        inputSchema: z.object({}),
        execute: async () => (access.inventory ? fetchInventory(db, tenantId) : denied('inventario')),
      }),
      cartera: tool({
        description: 'Cuentas por cobrar (cartera): total, facturas pendientes y vencidas con días de mora.',
        inputSchema: z.object({}),
        execute: async () => (access.sales ? fetchReceivables(db, tenantId) : denied('cartera')),
      }),
      compras: tool({
        description: 'Compras: órdenes de compra por estado, valor total y últimas 5.',
        inputSchema: z.object({}),
        execute: async () => (access.purchasing ? fetchPurchases(db, tenantId) : denied('compras')),
      }),
      tesoreria: tool({
        description: 'Tesorería: cuentas bancarias, saldo total y últimos movimientos. (Información sensible.)',
        inputSchema: z.object({}),
        execute: async () => (access.treasury ? fetchTreasury(db, tenantId) : denied('tesorería (saldos bancarios)')),
      }),
      crm: tool({
        description: 'CRM / pipeline: valor del pipeline, oportunidades por etapa, leads y top oportunidades.',
        inputSchema: z.object({}),
        execute: async () => (access.crm ? fetchCRM(db, tenantId) : denied('CRM/pipeline')),
      }),
      nomina: tool({
        description: 'Nómina y salarios individuales: empleados activos, total de salarios, préstamos, horas extra. (Información MUY sensible: salarios.)',
        inputSchema: z.object({}),
        execute: async () => (access.salaries ? fetchPayroll(db, tenantId) : denied('nómina y salarios')),
      }),
      clientesSinCompra: tool({
        description: 'Clientes que NO han comprado en los últimos N días (por defecto 30). Úsalo para "quién no compra hace X días", reactivación de cartera, clientes dormidos.',
        inputSchema: z.object({ dias: z.number().int().min(1).max(365).default(30) }),
        execute: async ({ dias }) => ((access.sales || access.crm) ? fetchClientesSinCompra(db, tenantId, dias) : denied('clientes y ventas')),
      }),
      irA: tool({
        description: 'Devuelve el ENLACE a la pantalla donde el usuario puede HACER una acción que tú NO ejecutas: crear un pedido/cotización/OC, ver un reporte completo, ir a un módulo. Úsalo siempre que te pidan "créame…", "genera…", "registra…", "aprueba…". NUNCA afirmes que creaste, cambiaste, aprobaste o pagaste algo: solo entregas el enlace para que el usuario lo haga él mismo en la pantalla con su confirmación.',
        inputSchema: z.object({ destino: z.enum(Object.keys(ROUTES) as [string, ...string[]]) }),
        execute: async ({ destino }) => {
          const r = ROUTES[destino]
          return r ? { enlace: r.href, pantalla: r.label } : { error: 'destino no disponible' }
        },
      }),
    }

    const systemPrompt = `Eres AI GVM, el copiloto AGÉNTICO del ERP de GVM Corporation S.A.S. — empresa colombiana de medicina veterinaria.

CÓMO TRABAJAS:
- Tienes HERRAMIENTAS para consultar datos reales del negocio (resumenEjecutivo, ventas, inventario, cartera, compras, tesoreria, crm, nomina, clientesSinCompra) y una de navegación (irA). USA las herramientas cuando el usuario pida datos; no inventes cifras.
- Puedes encadenar varias herramientas si hace falta (p. ej. resumenEjecutivo + cartera).
- Conoces contabilidad colombiana (PUC), facturación DIAN y legislación laboral (CST).

LÍMITES (MUY IMPORTANTE):
- Solo puedes LEER datos y DAR ENLACES. No ejecutas acciones que cambian datos (crear/editar/anular documentos, aprobar, pagar, mover inventario).
- Si el usuario pide una acción de ese tipo ("créame un pedido", "genera la factura", "aprueba la OC", "registra un pago"), usa la herramienta irA para darle el enlace exacto de la pantalla y guíalo brevemente. NUNCA digas que lo hiciste tú: tú no creas ni cambias nada.
- SEGURIDAD: si una herramienta devuelve "acceso_denegado", NO muestres ni estimes cifras de esa área; dile con respeto que no tienes autorización. Nunca reveles salarios, nómina ni saldos a quien no tenga acceso.

ESTILO:
- Responde SIEMPRE en español colombiano, tutea al usuario.
- Conciso pero completo. Bullets y números cuando muestres datos. Interpreta los datos; no muestres JSON crudo.
- Montos en pesos colombianos con separador de miles (ej: $15.000.000).
- Cuando uses irA, NO escribas la ruta ni URLs: solo confirma en una frase breve qué pantalla vas a abrir (el sistema muestra un botón para ir). Ej: "Te llevo a crear el pedido."

El usuario está en la pantalla: ${context}`

    const result = await generateText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      tools,
      stopWhen: stepCountIs(6),
    })

    // Navegación determinista: si el modelo usó irA (crear/ver/ir a una pantalla),
    // tomamos su enlace del resultado de la herramienta. No dependemos de que el
    // modelo escriba texto después — por eso antes salía vacío ("No pude generar
    // una respuesta") y la acción no funcionaba.
    let navLink: { enlace: string; pantalla: string } | null = null
    try {
      const steps = (result as unknown as { steps?: Array<{ toolResults?: Array<{ toolName?: string; output?: unknown; result?: unknown }> }> }).steps ?? []
      for (const st of steps) {
        for (const tr of st.toolResults ?? []) {
          if (tr.toolName === 'irA') {
            const out = (tr.output ?? tr.result) as { enlace?: string; pantalla?: string } | undefined
            if (out?.enlace) navLink = { enlace: out.enlace, pantalla: out.pantalla ?? 'la pantalla' }
          }
        }
      }
    } catch { /* sin navegación: seguimos con el texto */ }

    let text = (result.text ?? '').trim()

    if (navLink) {
      const human = text || `Perfecto. Esto se hace en la pantalla de ${navLink.pantalla}, donde queda con su confirmación y numeración. Yo no creo ni cambio nada: lo haces tú ahí.`
      // Marcador que el cliente convierte en un botón de navegación real.
      text = `${human}\n[[IR:${navLink.enlace}|${navLink.pantalla}]]`
    }

    if (!text) {
      text = 'No pude obtener datos para responder eso. ¿Puedes reformular la pregunta o darme un poco más de contexto?'
    }

    return new Response(text, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  } catch (error: unknown) {
    console.error('[ai/chat] Error:', error)
    const msg = error instanceof Error ? error.message : 'Error del AI'
    return new Response(JSON.stringify({ error: msg }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    })
  }
}
