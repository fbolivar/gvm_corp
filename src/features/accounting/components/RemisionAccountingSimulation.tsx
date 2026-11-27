"use client"

import { Fragment, useState } from "react"
import { simulateRemisionAccountingAction, type RemisionSimulationResult } from "../actions/simulationActions"
import { Button } from "@/shared/components/ui/button"
import { Input } from "@/shared/components/ui/input"
import { Label } from "@/shared/components/ui/label"
import { toast } from "sonner"
import { cn } from "@/shared/lib/utils"
import { Play, Loader2, AlertTriangle, CheckCircle2, ChevronDown } from "lucide-react"

const money = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`

/**
 * Simulación del asiento de la REMISIÓN (modelo de consignación del contador).
 * Por cada remisión: 13050502 Clientes remisiones (débito) / 14359510 Inventario
 * en consignación (crédito) / 24080108 IVA transitorio (crédito). NO guarda nada.
 * Fase 1 del motor remisión→factura (validación con el contador).
 */
export function RemisionAccountingSimulation({ defaultFrom, defaultTo }: { defaultFrom: string; defaultTo: string }) {
    const [from, setFrom] = useState(defaultFrom)
    const [to, setTo] = useState(defaultTo)
    const [running, setRunning] = useState(false)
    const [result, setResult] = useState<RemisionSimulationResult | null>(null)
    const [expanded, setExpanded] = useState<string | null>(null)

    async function run() {
        setRunning(true)
        try {
            const res = await simulateRemisionAccountingAction(from, to)
            if (res.error) { toast.error(res.error); return }
            setResult(res)
            if (res.documents.length === 0) toast.info('No hay remisiones en ese rango')
            else toast.success(`${res.totals.analizados} remisión(es) simuladas`)
        } catch (e) {
            toast.error(e instanceof Error ? e.message : 'No se pudo ejecutar la simulación')
        } finally {
            setRunning(false)
        }
    }

    return (
        <div className="space-y-5">
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-[12px] text-indigo-800">
                <strong>Modelo de consignación (validación con el contador).</strong> Al remisionar:
                <code className="mx-1">13050502</code> Clientes remisiones (débito) /
                <code className="mx-1">14359510</code> Inventario en consignación (crédito) /
                <code className="mx-1">24080108</code> IVA transitorio (crédito, 5% y 19% a la misma).
                La devolución es el inverso. <strong>Aún no contabiliza</strong>: al facturar se generará la devolución automática por lo facturado (fases siguientes).
            </div>

            <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                    <Label className="text-[11px] uppercase tracking-wider text-slate-500">Desde</Label>
                    <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="h-10 rounded-xl" />
                </div>
                <div className="space-y-1">
                    <Label className="text-[11px] uppercase tracking-wider text-slate-500">Hasta</Label>
                    <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="h-10 rounded-xl" />
                </div>
                <Button onClick={run} disabled={running} className="h-10 rounded-xl gap-2">
                    {running ? <><Loader2 className="h-4 w-4 animate-spin" /> Simulando…</> : <><Play className="h-4 w-4" /> Simular remisiones</>}
                </Button>
            </div>

            {result && (
                <>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                        {[
                            ['Analizadas', String(result.totals.analizados), 'text-slate-900'],
                            ['Con asiento', String(result.totals.contabilizables), 'text-emerald-600'],
                            ['Con avisos', String(result.totals.con_advertencias), 'text-amber-600'],
                            ['Base', money(result.totals.base), 'text-slate-900'],
                            ['IVA transitorio', money(result.totals.iva), 'text-indigo-600'],
                        ].map(([label, val, color]) => (
                            <div key={label} className="bg-white rounded-xl border border-slate-100 p-3">
                                <p className="text-[10px] uppercase tracking-wider text-slate-400">{label}</p>
                                <p className={cn('text-sm font-bold font-mono tabular-nums', color as string)}>{val}</p>
                            </div>
                        ))}
                    </div>

                    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                                <tr>
                                    <th className="text-left px-3 py-2">Remisión</th>
                                    <th className="text-left px-3 py-2">Cliente</th>
                                    <th className="text-right px-3 py-2">Base</th>
                                    <th className="text-right px-3 py-2">IVA</th>
                                    <th className="text-right px-3 py-2">Total</th>
                                    <th className="text-center px-3 py-2">Estado</th>
                                    <th className="px-2 py-2"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {result.documents.length === 0 && (
                                    <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-400">Sin remisiones en el rango</td></tr>
                                )}
                                {result.documents.map(d => (
                                    <Fragment key={d.id}>
                                        <tr className="hover:bg-slate-50/50 cursor-pointer" onClick={() => setExpanded(expanded === d.id ? null : d.id)}>
                                            <td className="px-3 py-2 font-medium text-slate-800">{d.number ?? ''}</td>
                                            <td className="px-3 py-2 text-slate-600 truncate max-w-48">{d.party_name}</td>
                                            <td className="text-right px-3 py-2 font-mono tabular-nums">{money(d.base)}</td>
                                            <td className="text-right px-3 py-2 font-mono tabular-nums">{money(d.iva)}</td>
                                            <td className="text-right px-3 py-2 font-mono tabular-nums font-semibold">{money(d.total)}</td>
                                            <td className="text-center px-3 py-2">
                                                {d.warnings.length > 0
                                                    ? <AlertTriangle className="h-4 w-4 text-amber-500 inline" />
                                                    : d.balanced ? <CheckCircle2 className="h-4 w-4 text-emerald-500 inline" /> : <AlertTriangle className="h-4 w-4 text-rose-500 inline" />}
                                            </td>
                                            <td className="px-2 py-2 text-slate-300"><ChevronDown className={cn('h-4 w-4 transition-transform', expanded === d.id && 'rotate-180')} /></td>
                                        </tr>
                                        {expanded === d.id && (
                                            <tr><td colSpan={7} className="px-3 py-3 bg-slate-50/50">
                                                {d.warnings.length > 0 && (
                                                    <div className="mb-2 space-y-1">
                                                        {d.warnings.map((w, i) => <p key={i} className="text-[11px] text-amber-700">⚠ {w}</p>)}
                                                    </div>
                                                )}
                                                {d.lines.length === 0
                                                    ? <p className="text-[11px] text-slate-400">Remisión sin valor: no genera asiento.</p>
                                                    : (
                                                        <table className="w-full text-[11px]">
                                                            <thead><tr className="text-slate-400">
                                                                <th className="text-left py-1">Cuenta</th><th className="text-left py-1">Concepto</th>
                                                                <th className="text-right py-1">Débito</th><th className="text-right py-1">Crédito</th>
                                                            </tr></thead>
                                                            <tbody>
                                                                {d.lines.map((l, i) => (
                                                                    <tr key={i} className="border-t border-slate-100">
                                                                        <td className="py-1 font-mono">{l.account_code}</td>
                                                                        <td className="py-1">{l.concept}</td>
                                                                        <td className="py-1 text-right font-mono tabular-nums">{l.debit ? money(l.debit) : ''}</td>
                                                                        <td className="py-1 text-right font-mono tabular-nums">{l.credit ? money(l.credit) : ''}</td>
                                                                    </tr>
                                                                ))}
                                                            </tbody>
                                                        </table>
                                                    )}
                                            </td></tr>
                                        )}
                                    </Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    )
}
