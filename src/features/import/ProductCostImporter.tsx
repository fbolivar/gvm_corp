'use client'

import { useState, useCallback } from 'react'
import { Button } from '@/shared/components/ui/button'
import { cn } from '@/shared/lib/utils'
import {
    Upload, FileSpreadsheet, CheckCircle2, AlertCircle,
    Loader2, Coins, X, RefreshCw, Download,
} from 'lucide-react'
import {
    importProductCostsAction, getProductsWithoutCostAction,
    CostRow, CostImportResult,
} from './costImportAction'
import { parseCop } from './utils/parseCop'
import { toast } from 'sonner'

interface PreviewRow { sku: string; cost: number }

// Encabezados aceptados para cada columna (búsqueda por "incluye").
const SKU_HEADERS = ['sku', 'referencia', 'codigo interno', 'código interno', 'cod interno', 'ref', 'codigo', 'código']
const COST_HEADERS = ['costo', 'cost', 'valor', 'vlr', 'precio compra', 'costo unitario']

function normHeader(s: string): string {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()
}

function parseXlsxFile(buffer: ArrayBuffer): PreviewRow[] {
    const XLSX = require('xlsx') as typeof import('xlsx')
    const wb = XLSX.read(new Uint8Array(buffer))
    const ws = wb.Sheets[wb.SheetNames[0]]
    // raw:false → conserva el texto mostrado (evita notación científica y ceros perdidos)
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false })
    if (raw.length === 0) return []

    const header = (raw[0] as unknown[]).map(h => normHeader(String(h ?? '')))
    const findCol = (cands: string[]) => header.findIndex(h => h && cands.some(c => h.includes(c)))

    let skuCol = findCol(SKU_HEADERS.map(normHeader))
    // El costo es la ÚLTIMA columna que coincida (la plantilla trae SKU, Producto, Costo)
    let costCol = -1
    header.forEach((h, i) => { if (h && COST_HEADERS.some(c => h.includes(normHeader(c)))) costCol = i })
    let start = 1
    if (skuCol === -1 && costCol === -1) {
        // Sin encabezado reconocible → asumir col A = SKU, última col = costo
        skuCol = 0; costCol = (raw[0] as unknown[]).length - 1; start = 0
        if (costCol === skuCol) costCol = 1
    } else {
        if (skuCol === -1) skuCol = 0
        if (costCol === -1) costCol = (raw[0] as unknown[]).length - 1
    }

    const rows: PreviewRow[] = []
    for (let i = start; i < raw.length; i++) {
        const row = raw[i] as unknown[]
        const sku = String(row[skuCol] ?? '').trim()
        const cost = parseCop(row[costCol])
        if (!sku || cost === null) continue
        rows.push({ sku, cost })
    }
    return rows
}

export function ProductCostImporter() {
    const [preview, setPreview] = useState<PreviewRow[] | null>(null)
    const [fileName, setFileName] = useState<string | null>(null)
    const [importing, setImporting] = useState(false)
    const [downloading, setDownloading] = useState(false)
    const [result, setResult] = useState<CostImportResult | null>(null)
    const [dragOver, setDragOver] = useState(false)

    const handleFile = useCallback(async (file: File) => {
        if (!file.name.match(/\.(xlsx|xls)$/i)) {
            toast.error('Solo se aceptan archivos Excel (.xlsx o .xls)')
            return
        }
        setResult(null)
        setFileName(file.name)
        const rows = parseXlsxFile(await file.arrayBuffer())
        if (rows.length === 0) {
            toast.error('No se detectaron filas con SKU y costo')
            setFileName(null)
            return
        }
        setPreview(rows)
    }, [])

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setDragOver(false)
        const file = e.dataTransfer.files[0]
        if (file) handleFile(file)
    }, [handleFile])

    // Plantilla pre-cargada con los productos SIN costo (SKU + nombre + columna Costo en blanco)
    const downloadTemplate = async () => {
        setDownloading(true)
        try {
            const pending = await getProductsWithoutCostAction()
            const XLSX = require('xlsx') as typeof import('xlsx')
            const header = ['SKU', 'Producto', 'Costo']
            const body = pending.length > 0
                ? pending.map(p => [p.sku, p.name, ''])
                : [['BEBED-1500', 'Ejemplo producto', 60000]]
            const ws = XLSX.utils.aoa_to_sheet([header, ...body])
            ws['!cols'] = [{ wch: 18 }, { wch: 48 }, { wch: 14 }]
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, 'Costos')
            XLSX.writeFile(wb, 'plantilla-costos.xlsx')
            toast.success(
                pending.length > 0
                    ? `Plantilla con ${pending.length.toLocaleString('es-CO')} productos sin costo`
                    : 'Todos los productos ya tienen costo — plantilla de ejemplo'
            )
        } catch (e) {
            toast.error('No se pudo generar la plantilla')
            console.error(e)
        } finally {
            setDownloading(false)
        }
    }

    const handleImport = async () => {
        if (!preview) return
        setImporting(true)
        try {
            const res = await importProductCostsAction(preview as CostRow[])
            setResult(res)
            if (res.errors.length === 0 && res.not_found.length === 0) {
                toast.success(`${res.updated} costos cargados`)
            } else if (res.updated > 0) {
                toast.warning(`${res.updated} cargados · ${res.not_found.length} SKU no encontrados`)
            } else {
                toast.error('No se cargó ningún costo')
            }
        } catch (e) {
            toast.error('Error inesperado al importar')
            console.error(e)
        } finally {
            setImporting(false)
        }
    }

    const reset = () => { setPreview(null); setFileName(null); setResult(null) }

    // — RESULT VIEW —
    if (result) {
        const clean = result.errors.length === 0 && result.not_found.length === 0
        return (
            <div className="space-y-4">
                <div className={cn(
                    'rounded-2xl border p-6 flex items-start gap-4',
                    clean ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'
                )}>
                    {clean
                        ? <CheckCircle2 className="h-6 w-6 text-emerald-600 shrink-0 mt-0.5" />
                        : <AlertCircle className="h-6 w-6 text-amber-600 shrink-0 mt-0.5" />}
                    <div className="space-y-1">
                        <p className={cn('text-sm font-bold', clean ? 'text-emerald-900' : 'text-amber-900')}>
                            {clean ? 'Costos cargados correctamente' : 'Carga con advertencias'}
                        </p>
                        <p className="text-xs text-slate-500">{fileName}</p>
                    </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                    {[
                        { label: 'Actualizados', value: result.updated, color: 'text-emerald-600' },
                        { label: 'SKU no encontrados', value: result.not_found.length, color: 'text-rose-600' },
                        { label: 'Filas omitidas', value: result.skipped, color: 'text-amber-600' },
                    ].map(k => (
                        <div key={k.label} className="bg-white rounded-xl border border-slate-100 p-4 text-center">
                            <p className={cn('text-2xl font-bold font-mono tabular-nums', k.color)}>{k.value}</p>
                            <p className="text-[10px] text-slate-400 mt-1 uppercase tracking-wider">{k.label}</p>
                        </div>
                    ))}
                </div>

                {result.not_found.length > 0 && (
                    <div className="bg-white rounded-xl border border-slate-100 p-4">
                        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
                            SKU no encontrados en el catálogo ({result.not_found.length})
                        </p>
                        <div className="max-h-40 overflow-y-auto flex flex-wrap gap-1.5">
                            {result.not_found.slice(0, 60).map((s, i) => (
                                <span key={i} className="text-[11px] font-mono bg-rose-50 text-rose-600 rounded-md px-2 py-0.5">{s}</span>
                            ))}
                            {result.not_found.length > 60 && (
                                <span className="text-[11px] text-slate-400">+{result.not_found.length - 60} más…</span>
                            )}
                        </div>
                    </div>
                )}

                {result.errors.length > 0 && (
                    <div className="bg-rose-50 rounded-xl border border-rose-200 p-4 space-y-1 max-h-40 overflow-y-auto">
                        {result.errors.slice(0, 20).map((e, i) => (
                            <p key={i} className="text-xs text-rose-700">{e}</p>
                        ))}
                    </div>
                )}

                <Button onClick={reset} variant="outline" className="h-9 rounded-xl text-xs gap-2">
                    <RefreshCw className="h-3.5 w-3.5" /> Importar otro archivo
                </Button>
            </div>
        )
    }

    // — PREVIEW VIEW —
    if (preview) {
        return (
            <div className="space-y-4">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
                        <div>
                            <p className="text-sm font-bold text-slate-900">{fileName}</p>
                            <p className="text-xs text-slate-400">{preview.length.toLocaleString('es-CO')} filas con SKU + costo detectadas</p>
                        </div>
                    </div>
                    <button onClick={reset} className="text-slate-300 hover:text-slate-500 transition-colors">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="bg-white rounded-xl border border-slate-100 overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50">
                        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Vista previa (primeras filas)</p>
                    </div>
                    <table className="w-full">
                        <thead>
                            <tr className="border-b border-slate-50">
                                <th className="px-4 py-2 text-left text-[10px] font-semibold text-slate-400 uppercase">SKU</th>
                                <th className="px-4 py-2 text-right text-[10px] font-semibold text-slate-400 uppercase">Costo</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                            {preview.slice(0, 8).map((r, i) => (
                                <tr key={i}>
                                    <td className="px-4 py-2.5 text-xs font-mono font-medium text-slate-700">{r.sku}</td>
                                    <td className="px-4 py-2.5 text-right text-xs font-mono text-slate-600">${r.cost.toLocaleString('es-CO')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-3">
                    <p className="text-xs text-indigo-800">
                        Se emparejará cada fila por <strong>SKU</strong> y se escribirá el costo en el producto.
                        Los SKU que no existan en el catálogo se reportarán al final (no se crean productos).
                        El punto se interpreta como separador de miles: <strong>60.000 = sesenta mil</strong>.
                    </p>
                </div>

                <div className="flex items-center gap-3">
                    <Button
                        onClick={handleImport}
                        disabled={importing}
                        className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-sm font-semibold gap-2"
                    >
                        {importing
                            ? <><Loader2 className="h-4 w-4 animate-spin" /> Cargando...</>
                            : <><Coins className="h-4 w-4" /> Cargar costos</>}
                    </Button>
                    <Button onClick={reset} variant="outline" disabled={importing} className="h-10 rounded-xl text-sm">
                        Cancelar
                    </Button>
                </div>
            </div>
        )
    }

    // — UPLOAD VIEW —
    return (
        <div className="space-y-4">
            <div
                className={cn(
                    'border-2 border-dashed rounded-2xl p-12 text-center transition-colors cursor-pointer',
                    dragOver ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                )}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                onClick={() => document.getElementById('cost-file-input')?.click()}
            >
                <input
                    id="cost-file-input"
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) handleFile(file)
                        e.target.value = ''
                    }}
                />
                <div className="flex flex-col items-center gap-3">
                    <div className="h-14 w-14 rounded-2xl bg-indigo-50 flex items-center justify-center">
                        <Coins className="h-7 w-7 text-indigo-500" />
                    </div>
                    <div>
                        <p className="text-sm font-bold text-slate-900">
                            {dragOver ? 'Suelta el archivo aquí' : 'Arrastra el Excel o haz clic para seleccionar'}
                        </p>
                        <p className="text-xs text-slate-400 mt-1">
                            Columnas: <strong>SKU</strong> y <strong>Costo</strong> · .xlsx o .xls
                        </p>
                    </div>
                    <Button variant="outline" className="h-9 rounded-xl text-xs gap-2 pointer-events-none">
                        <Upload className="h-3.5 w-3.5" /> Seleccionar archivo
                    </Button>
                </div>
            </div>

            <div className="flex justify-center">
                <Button
                    onClick={(e) => { e.stopPropagation(); downloadTemplate() }}
                    variant="ghost"
                    disabled={downloading}
                    className="h-9 rounded-xl text-xs gap-2 text-slate-500 hover:text-slate-900"
                >
                    {downloading
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Generando plantilla...</>
                        : <><Download className="h-3.5 w-3.5" /> Descargar plantilla con los productos sin costo</>}
                </Button>
            </div>
        </div>
    )
}
