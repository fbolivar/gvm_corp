import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { PageHeader } from '@/shared/components/ui/page-header'
import { Card, CardContent } from '@/shared/components/ui/card'
import { ProductCostImporter } from '@/features/import/ProductCostImporter'
import { Coins, Info } from 'lucide-react'

export const metadata = { title: 'Cargar Costos — GVM Corp' }

export default async function ImportCostsPage() {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) redirect('/login')

    return (
        <div className="page-container">
            <div className="space-y-6 pb-16 animate-in fade-in duration-500">
                <PageHeader
                    title="Cargar Costos"
                    description="Asigna el costo a tus productos de forma masiva desde un Excel."
                    icon={Coins}
                    breadcrumbs={[
                        { label: 'Inicio', href: '/dashboard' },
                        { label: 'Inventario', href: '/inventory' },
                        { label: 'Productos', href: '/products' },
                        { label: 'Costos' },
                    ]}
                />

                {/* Instructions */}
                <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-5 flex gap-3">
                    <Info className="h-5 w-5 text-indigo-500 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                        <p className="text-sm font-semibold text-indigo-900">¿Cómo funciona?</p>
                        <ol className="text-xs text-indigo-700 space-y-1 list-decimal list-inside">
                            <li>Descarga la plantilla: viene con <strong>todos los productos que aún no tienen costo</strong> (SKU y nombre ya diligenciados).</li>
                            <li>Escribe el costo de cada producto en la columna <strong>Costo</strong> y guarda el Excel.</li>
                            <li>Arrastra o selecciona el archivo abajo y revisa la vista previa.</li>
                            <li>Haz clic en <strong>Cargar costos</strong> — se empareja por SKU y se guarda el costo en cada producto.</li>
                        </ol>
                        <p className="text-[10px] text-indigo-500 mt-2">
                            El costo es el que usa el aviso de <strong>venta bajo costo</strong> y la valorización del inventario.
                            El punto se interpreta como separador de miles (60.000 = sesenta mil). No se crean productos nuevos.
                        </p>
                    </div>
                </div>

                {/* Importer */}
                <Card className="rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
                    <div className="border-b border-slate-100 px-5 py-3 flex items-center gap-3">
                        <Coins className="h-4 w-4 text-slate-400" />
                        <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                            Archivo de costos
                        </span>
                    </div>
                    <CardContent className="p-6">
                        <ProductCostImporter />
                    </CardContent>
                </Card>
            </div>
        </div>
    )
}
