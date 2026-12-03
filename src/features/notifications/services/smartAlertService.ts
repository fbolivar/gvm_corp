
import { SupabaseClient } from '@supabase/supabase-js';
import { analyticsService } from '../../analytics/services/analyticsService';
import { notificationService } from './notificationService';

import { getProbationAlertCandidates } from '@/features/performance/services/performanceService';
import { PROBATION_CRITICAL_DAYS } from '@/features/performance/types';

interface AlertData {
    /** Clave ESTABLE del tipo de alerta (nunca cambia aunque cambie el conteo del título). */
    alertKey: string;
    title: string;
    body: string;
    category: string;
    link: string;
}

export const smartAlertService = {
    /**
     * Evalúa las métricas de BI y dispara alertas proactivas si se detectan anomalías o riesgos.
     */
    async evaluateAndTriggerAlerts(client: SupabaseClient) {
        // Run all evaluations in parallel for performance
        await Promise.allSettled([
            this.checkLiquidityAlert(client),
            this.checkLogisticsAlert(client),
            this.checkArAgingAlert(client),
            this.checkCriticalStockAlert(client),
            this.checkOverdueInvoicesAlert(client),
            this.checkUpcomingPaymentsAlert(client),
            this.checkRecurringInvoicesDueAlert(client),
            this.checkBankReconciliationPendingAlert(client),
            this.checkFiscalPeriodClosingAlert(client),
            this.checkFixedAssetsNeverDepreciatedAlert(client),
            this.checkContractsExpiringAlert(client),
            this.checkExpiringLotsAlert(client),
            this.checkAbsenceAlert(client),
            this.checkOffsiteBackupStaleAlert(client),
        ]);
    },

    // ─── Respaldo off-site (disco local de GVM) ───────────────────────────────

    /**
     * Alerta si el respaldo al disco local de GVM lleva varios días sin correr.
     * El servidor local envía un "latido" (POST /api/backup/sync) al terminar
     * cada sincronización; si el más reciente es más viejo que STALE_DAYS, algo
     * pasó (servidor apagado, disco desconectado, red). Si NUNCA hubo latido, no
     * alerta (evita ruido antes de instalar el agente en el servidor).
     */
    async checkOffsiteBackupStaleAlert(client: SupabaseClient) {
        try {
            const STALE_DAYS = 3;
            // Función SECURITY DEFINER: devuelve solo la última fecha (sin exponer
            // host/note entre tenants). Si falla, lo dejamos registrado y salimos:
            // una alerta de respaldo NUNCA debe morir en silencio.
            const { data, error } = await client.rpc('get_last_offsite_sync');
            if (error) {
                console.error('[smartAlerts] offsite backup (rpc):', error.message);
                return;
            }
            const lastSync = data as string | null;
            if (!lastSync) return; // sin historial: no alertamos (agente aún no instalado)
            const days = Math.floor((Date.now() - new Date(lastSync).getTime()) / 86400000);
            if (days >= STALE_DAYS) {
                await this.triggerAlert(client, {
                    alertKey: 'OFFSITE_BACKUP_STALE',
                    title: `Respaldo local sin ejecutarse hace ${days} días`,
                    body: `La copia de seguridad al disco de GVM no se ha realizado en ${days} días. Verifica que el servidor y el disco externo estén encendidos y conectados.`,
                    category: 'BACKUP',
                    link: '/settings/backup',
                }, 'HIGH');
            }
        } catch (e) {
            console.error('[smartAlerts] offsite backup:', e);
        }
    },

    // ─── Período de prueba (PRP-007) ──────────────────────────────────────────

    /**
     * Aviso agregado de evaluaciones de período de prueba pendientes. Sin nombres de
     * empleados (la alerta la ve todo el tenant) y solo la dispara quien puede evaluar.
     * Si ya se leyó y no hay una sin leer, no se repite.
     */
    async checkProbationEvaluationAlerts(client: SupabaseClient) {
        try {
            const candidates = await getProbationAlertCandidates(client);
            if (!candidates.length) return;

            const alertKey = 'PROBATION_EVAL_PENDING';
            const { data: unread } = await client
                .from('app_notifications')
                .select('id')
                .eq('alert_key', alertKey)
                .eq('is_read', false)
                .limit(1)
                .maybeSingle();
            if (!unread) {
                const { data: seen } = await client
                    .from('app_notifications')
                    .select('id')
                    .eq('alert_key', alertKey)
                    .eq('is_read', true)
                    .limit(1)
                    .maybeSingle();
                if (seen) return;
            }

            const count = candidates.length;
            const urgent = candidates.some(c => c.daysLeft <= PROBATION_CRITICAL_DAYS);
            await this.triggerAlert(client, {
                alertKey,
                title: `${count} Evaluación${count > 1 ? 'es' : ''} de Período de Prueba Pendiente${count > 1 ? 's' : ''}`,
                body: `Hay ${count} empleado${count > 1 ? 's' : ''} con período de prueba próximo a vencer sin evaluar. Revísalo en Nómina → Evaluación de desempeño.`,
                category: 'OPERATIONS',
                link: '/payroll/performance',
            }, urgent ? 'CRITICAL' : 'HIGH');
        } catch (err) {
            console.error('[smartAlert] período de prueba:', err);
        }
    },

    // ─── Liquidity ────────────────────────────────────────────────────────────

    async checkLiquidityAlert(client: SupabaseClient) {
        try {
            const summary = await analyticsService.getExecutiveSummary(client);
            const survivalDays = summary.liquidity_metrics?.survival_days || 0;
            if (survivalDays > 0 && survivalDays < 15) {
                await this.triggerAlert(client, {
                    alertKey: 'LIQUIDITY_RISK',
                    title: 'Riesgo de Liquidez Detectado',
                    body: `Días de supervivencia proyectados: ${survivalDays} días. El nivel está por debajo del umbral de seguridad (15 días).`,
                    category: 'LIQUIDITY',
                    link: '/analytics/financial'
                }, 'CRITICAL');
            }
        } catch (e) {
            console.error('[smartAlerts] liquidity:', e);
        }
    },

    // ─── Logistics ────────────────────────────────────────────────────────────

    async checkLogisticsAlert(client: SupabaseClient) {
        try {
            const summary = await analyticsService.getExecutiveSummary(client);
            const pendingDispatch = summary.logistics_metrics?.pending_dispatch || 0;
            if (pendingDispatch > 20) {
                await this.triggerAlert(client, {
                    alertKey: 'LOGISTICS_PENDING_DISPATCH',
                    title: 'Pico en Logística Detectado',
                    body: `Hay ${pendingDispatch} órdenes pendientes de despacho. Se recomienda reforzar la operación de salida.`,
                    category: 'LOGISTICS',
                    link: '/logistics/shipments'
                }, 'HIGH');
            }
        } catch (e) {
            console.error('[smartAlerts] logistics:', e);
        }
    },

    // ─── AR Aging ─────────────────────────────────────────────────────────────

    async checkArAgingAlert(client: SupabaseClient) {
        try {
            const summary = await analyticsService.getExecutiveSummary(client);
            const overdue90 = summary.ar_aging['90+'];
            if (overdue90 > 5_000_000) {
                await this.triggerAlert(client, {
                    alertKey: 'AR_AGING_CRITICAL',
                    title: 'Cartera Crítica Detectada',
                    body: `Existen más de $${overdue90.toLocaleString('es-CO')} COP en cartera vencida de más de 90 días. Se recomienda ejecutar acciones de cobro.`,
                    category: 'BILLING',
                    link: '/settings/portfolio-agent'
                }, 'HIGH');
            }
        } catch (e) {
            console.error('[smartAlerts] ar_aging:', e);
        }
    },

    // ─── Critical Stock ───────────────────────────────────────────────────────

    async checkCriticalStockAlert(client: SupabaseClient) {
        try {
            // Products where current stock ≤ min_stock
            const { data: lowStockProducts } = await client
                .from('products')
                .select('id, name, sku, min_stock')
                .eq('status', 'ACTIVE')
                .not('min_stock', 'is', null)
                .gt('min_stock', 0);

            if (!lowStockProducts || lowStockProducts.length === 0) return;

            // Get stock totals
            const { data: stockRows } = await client
                .from('product_stock')
                .select('product_id, qty');

            const stockMap = new Map<string, number>();
            stockRows?.forEach(row => {
                const prev = stockMap.get(row.product_id) ?? 0;
                stockMap.set(row.product_id, prev + Number(row.qty));
            });

            const critical = lowStockProducts.filter(p => {
                const current = stockMap.get(p.id) ?? 0;
                return current <= p.min_stock;
            });

            if (critical.length === 0) return;

            const count = critical.length;
            const sample = critical.slice(0, 3).map(p => p.sku).join(', ');
            const suffix = count > 3 ? ` y ${count - 3} más` : '';

            await this.triggerAlert(client, {
                alertKey: 'CRITICAL_STOCK',
                title: `Stock Crítico: ${count} Producto${count > 1 ? 's' : ''}`,
                body: `Los siguientes productos están por debajo del stock mínimo: ${sample}${suffix}. Revisa y reabastece.`,
                category: 'INVENTORY',
                link: '/inventory'
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] critical_stock:', e);
        }
    },

    // ─── Overdue Invoices ─────────────────────────────────────────────────────

    async checkOverdueInvoicesAlert(client: SupabaseClient) {
        try {
            const today = new Date().toISOString().split('T')[0];
            const { data: overdue } = await client
                .from('documents')
                .select('id, number, total, due_date')
                .eq('doc_type', 'INVOICE')
                .in('status', ['ACCEPTED', 'SIGNED'])
                .lt('due_date', today);

            if (!overdue || overdue.length === 0) return;

            const totalOverdue = overdue.reduce((sum, d) => sum + Number(d.total), 0);
            const count = overdue.length;

            await this.triggerAlert(client, {
                alertKey: 'OVERDUE_INVOICES',
                title: `${count} Factura${count > 1 ? 's' : ''} Vencida${count > 1 ? 's' : ''}`,
                body: `Tienes ${count} factura${count > 1 ? 's' : ''} por cobrar con fecha de vencimiento pasada. Total: $${totalOverdue.toLocaleString('es-CO')} COP.`,
                category: 'BILLING',
                link: '/documents'
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] overdue_invoices:', e);
        }
    },

    // ─── Upcoming Payments ────────────────────────────────────────────────────

    async checkUpcomingPaymentsAlert(client: SupabaseClient) {
        try {
            const today = new Date();
            const in7Days = new Date(today);
            in7Days.setDate(today.getDate() + 7);

            const todayStr = today.toISOString().split('T')[0];
            const in7DaysStr = in7Days.toISOString().split('T')[0];

            const { data: upcoming } = await client
                .from('documents')
                .select('id, number, total, due_date')
                .eq('doc_type', 'VENDOR_BILL')
                .in('status', ['ACCEPTED', 'SIGNED'])
                .gte('due_date', todayStr)
                .lte('due_date', in7DaysStr);

            if (!upcoming || upcoming.length === 0) return;

            const totalDue = upcoming.reduce((sum, d) => sum + Number(d.total), 0);
            const count = upcoming.length;

            await this.triggerAlert(client, {
                alertKey: 'UPCOMING_PAYMENTS',
                title: `${count} Pago${count > 1 ? 's' : ''} por Vencer esta Semana`,
                body: `Tienes ${count} factura${count > 1 ? 's' : ''} de proveedor por pagar en los próximos 7 días. Total: $${totalDue.toLocaleString('es-CO')} COP.`,
                category: 'BILLING',
                link: '/documents'
            }, 'MEDIUM');
        } catch (e) {
            console.error('[smartAlerts] upcoming_payments:', e);
        }
    },

    // ─── Recurring Invoices Due ───────────────────────────────────────────────

    async checkRecurringInvoicesDueAlert(client: SupabaseClient) {
        try {
            const today = new Date().toISOString().split('T')[0];
            const { data: due } = await client
                .from('recurring_invoices')
                .select('id, name, next_run_date')
                .eq('status', 'ACTIVE')
                .lte('next_run_date', today);

            if (!due || due.length === 0) return;

            const count = due.length;
            const sample = due.slice(0, 2).map((r: { name: string }) => r.name).join(', ');
            const suffix = count > 2 ? ` y ${count - 2} más` : '';

            await this.triggerAlert(client, {
                alertKey: 'RECURRING_INVOICES_DUE',
                title: `${count} Factura${count > 1 ? 's' : ''} Recurrente${count > 1 ? 's' : ''} por Generar`,
                body: `Tienes plantillas de facturación recurrente con fecha de ejecución vencida: ${sample}${suffix}. Genera las facturas pendientes.`,
                category: 'BILLING',
                link: '/sales/recurring',
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] recurring_invoices_due:', e);
        }
    },

    // ─── Bank Reconciliation Pending ──────────────────────────────────────────

    async checkBankReconciliationPendingAlert(client: SupabaseClient) {
        try {
            // Check for DRAFT statements whose end_date is in a previous month
            const firstOfMonth = new Date();
            firstOfMonth.setDate(1);
            const cutoff = firstOfMonth.toISOString().split('T')[0];

            const { data: pending } = await client
                .from('bank_statements')
                .select('id, end_date')
                .eq('status', 'DRAFT')
                .lt('end_date', cutoff);

            if (!pending || pending.length === 0) return;

            const count = pending.length;
            await this.triggerAlert(client, {
                alertKey: 'BANK_RECONCILIATION_PENDING',
                title: `${count} Extracto${count > 1 ? 's' : ''} Bancario${count > 1 ? 's' : ''} sin Conciliar`,
                body: `Tienes ${count} extracto${count > 1 ? 's' : ''} de períodos anteriores pendiente${count > 1 ? 's' : ''} de conciliación. Completa la conciliación bancaria para cerrar los libros.`,
                category: 'OPERATIONS',
                link: '/treasury/reconcile',
            }, 'MEDIUM');
        } catch (e) {
            console.error('[smartAlerts] bank_reconciliation_pending:', e);
        }
    },

    // ─── Fiscal Period Closing ────────────────────────────────────────────────

    async checkFiscalPeriodClosingAlert(client: SupabaseClient) {
        try {
            const currentPeriod = new Date().toISOString().slice(0, 7); // YYYY-MM
            const { data: stuckPeriods } = await client
                .from('fiscal_periods')
                .select('id, period')
                .eq('status', 'CLOSING')
                .lt('period', currentPeriod);

            if (!stuckPeriods || stuckPeriods.length === 0) return;

            const count = stuckPeriods.length;
            const sample = stuckPeriods.slice(0, 2).map((p: { period: string }) => p.period).join(', ');

            await this.triggerAlert(client, {
                alertKey: 'FISCAL_PERIOD_CLOSING',
                title: `${count} Período${count > 1 ? 's' : ''} Contable${count > 1 ? 's' : ''} sin Cerrar`,
                body: `El período ${sample} está en estado "En Cierre" desde el mes anterior. Completa el checklist de cierre para bloquearlo.`,
                category: 'OPERATIONS',
                link: '/accounting/period-close',
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] fiscal_period_closing:', e);
        }
    },

    // ─── Fixed Assets Never Depreciated ──────────────────────────────────────

    async checkFixedAssetsNeverDepreciatedAlert(client: SupabaseClient) {
        try {
            // Assets active for more than 30 days with zero accumulated depreciation (excluding LAND)
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 30);
            const cutoffStr = cutoff.toISOString().split('T')[0];

            const { data: assets } = await client
                .from('fixed_assets')
                .select('id, name, category')
                .eq('status', 'ACTIVE')
                .neq('category', 'LAND')
                .eq('accumulated_depreciation', 0)
                .lt('acquisition_date', cutoffStr);

            if (!assets || assets.length === 0) return;

            const count = assets.length;
            const sample = assets.slice(0, 2).map((a: { name: string }) => a.name).join(', ');
            const suffix = count > 2 ? ` y ${count - 2} más` : '';

            await this.triggerAlert(client, {
                alertKey: 'FIXED_ASSETS_NEVER_DEPRECIATED',
                title: `${count} Activo${count > 1 ? 's' : ''} Fijo${count > 1 ? 's' : ''} sin Depreciar`,
                body: `Los siguientes activos están activos hace más de 30 días y aún no tienen depreciación registrada: ${sample}${suffix}.`,
                category: 'OPERATIONS',
                link: '/accounting/fixed-assets',
            }, 'MEDIUM');
        } catch (e) {
            console.error('[smartAlerts] fixed_assets_never_depreciated:', e);
        }
    },

    // ─── Contracts Expiring ───────────────────────────────────────────────────

    async checkContractsExpiringAlert(client: SupabaseClient) {
        try {
            const today = new Date();
            const in30Days = new Date(today);
            in30Days.setDate(today.getDate() + 30);
            const todayStr = today.toISOString().split('T')[0];
            const in30Str = in30Days.toISOString().split('T')[0];

            const { data: expiring } = await client
                .from('contracts')
                .select('id, title, end_date')
                .eq('status', 'ACTIVE')
                .gte('end_date', todayStr)
                .lte('end_date', in30Str);

            if (!expiring || expiring.length === 0) return;

            const count = expiring.length;
            const sample = expiring.slice(0, 2).map((c: { title: string }) => c.title).join(', ');
            const suffix = count > 2 ? ` y ${count - 2} más` : '';

            await this.triggerAlert(client, {
                alertKey: 'CONTRACTS_EXPIRING',
                title: `${count} Contrato${count > 1 ? 's' : ''} por Vencer en 30 Días`,
                body: `Los siguientes contratos vencen pronto: ${sample}${suffix}. Gestiona la renovación o terminación a tiempo.`,
                category: 'OPERATIONS',
                link: '/contracts',
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] contracts_expiring:', e);
        }
    },

    // ─── Expiring Lots ───────────────────────────────────────────────────────

    async checkExpiringLotsAlert(client: SupabaseClient) {
        try {
            const today = new Date();
            const in30Days = new Date(today);
            in30Days.setDate(today.getDate() + 30);
            const todayStr = today.toISOString().split('T')[0];
            const in30Str = in30Days.toISOString().split('T')[0];

            const { data: expiring } = await client
                .from('product_lots')
                .select('id, lot_number, expiration_date, qty, products(name)')
                .in('status', ['ACTIVE', 'QUARANTINE'])
                .gte('expiration_date', todayStr)
                .lte('expiration_date', in30Str)
                .gt('qty', 0);

            if (!expiring || expiring.length === 0) return;

            const count = expiring.length;
            const totalUnits = expiring.reduce((sum, l) => sum + Number(l.qty), 0);
            const sample = expiring.slice(0, 3).map((l: any) => {
                const productName = Array.isArray(l.products) ? l.products[0]?.name : l.products?.name;
                return `${l.lot_number} (${productName || 'N/A'})`;
            }).join(', ');
            const suffix = count > 3 ? ` y ${count - 3} más` : '';

            // Lots expiring within 7 days are CRITICAL, within 30 is HIGH
            const minDays = Math.min(...expiring.map(l => {
                const exp = new Date(l.expiration_date!);
                return Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
            }));
            const priority = minDays <= 7 ? 'CRITICAL' as const : 'HIGH' as const;

            await this.triggerAlert(client, {
                alertKey: 'EXPIRING_LOTS',
                title: `${count} Lote${count > 1 ? 's' : ''} por Vencer (${totalUnits} UND)`,
                body: `Los siguientes lotes vencen en los próximos 30 días: ${sample}${suffix}. Gestiona rotación FEFO o cuarentena.`,
                category: 'INVENTORY',
                link: '/inventory/lots'
            }, priority);
        } catch (e) {
            console.error('[smartAlerts] expiring_lots:', e);
        }
    },

    // ─── Employee Absence Alert ───────────────────────────────────────────────

    async checkAbsenceAlert(client: SupabaseClient) {
        try {
            // Only check after 10:00 AM local time
            const now = new Date();
            if (now.getHours() < 10) return;

            const today = now.toISOString().split('T')[0];

            // Get all active employees
            const { data: employees } = await client
                .from('employees')
                .select('id, party:parties(legal_name)')
                .eq('status', 'ACTIVE');

            if (!employees || employees.length === 0) return;

            // Get today's attendance records
            const { data: attendance } = await client
                .from('payroll_attendance')
                .select('employee_id')
                .eq('work_date', today);

            const checkedInIds = new Set(attendance?.map(a => a.employee_id) || []);

            // Get approved absences for today
            const { data: absences } = await client
                .from('absence_requests')
                .select('employee_id')
                .eq('status', 'APPROVED')
                .lte('start_date', today)
                .gte('end_date', today);

            const absentApprovedIds = new Set(absences?.map(a => a.employee_id) || []);

            // Employees without check-in and without approved absence
            const missing = employees.filter(emp =>
                !checkedInIds.has(emp.id) && !absentApprovedIds.has(emp.id)
            );

            if (missing.length === 0) return;

            const count = missing.length;
            const sample = missing.slice(0, 3).map(e => {
                const party = e.party as unknown as { legal_name: string } | { legal_name: string }[] | null;
                return Array.isArray(party) ? party[0]?.legal_name : party?.legal_name || 'N/A';
            }).join(', ');
            const suffix = count > 3 ? ` y ${count - 3} mas` : '';

            await this.triggerAlert(client, {
                alertKey: 'ABSENCE_MISSING_CHECKIN',
                title: `${count} Empleado${count > 1 ? 's' : ''} sin Marcar Entrada`,
                body: `Los siguientes empleados no han registrado entrada hoy: ${sample}${suffix}. Verifica su situacion.`,
                category: 'OPERATIONS',
                link: '/payroll/attendance'
            }, 'HIGH');
        } catch (e) {
            console.error('[smartAlerts] absence:', e);
        }
    },

    // ─── Shared helpers ───────────────────────────────────────────────────────

    /**
     * Crea o ACTUALIZA la alerta de un tipo (`alertKey`). Antes deduplicaba por
     * el texto exacto del título, pero varios títulos incluyen un conteo en
     * vivo ("33 Empleados sin Marcar Entrada"): en cuanto el conteo cambiaba
     * (alguien marcaba entrada entre una carga del dashboard y la siguiente) el
     * `eq('title', ...)` dejaba de coincidir y nacía una notificación nueva en
     * vez de refrescar la existente — duplicados acumulados desde mayo, uno por
     * cada carga del dashboard en que el conteo variaba (`evaluateAndTriggerAlerts`
     * corre en cada visita a /dashboard, no en un cron). Con `alertKey` fijo por
     * tipo de alerta, si ya hay una sin leer se actualiza en el mismo lugar
     * (título/cuerpo/prioridad/fecha) en vez de crear otra.
     */
    async triggerAlert(
        client: SupabaseClient,
        data: AlertData,
        priority: 'CRITICAL' | 'HIGH' | 'MEDIUM'
    ) {
        const { data: existing } = await client
            .from('app_notifications')
            .select('id')
            .eq('alert_key', data.alertKey)
            .eq('is_read', false)
            .limit(1)
            .maybeSingle();

        if (existing) {
            await client
                .from('app_notifications')
                .update({
                    title: data.title,
                    body: data.body,
                    priority,
                    created_at: new Date().toISOString(),
                })
                .eq('id', existing.id);
            return;
        }

        await notificationService.createInAppNotification(client, {
            title: data.title,
            body: data.body,
            category: data.category,
            priority,
            link: data.link,
            alert_key: data.alertKey,
        });
    },
};
