import { createClient } from '@/lib/supabase/server';
import { documentService } from '@/features/documents/services/documentService';
import { DocumentDetail } from '@/features/documents/components/DocumentDetail';
import { DocumentAuditTrail } from '@/features/documents/components/DocumentAuditTrail';
import { DocumentQuickNav, type QuickNavSibling } from '@/features/documents/components/DocumentQuickNav';
import { settingsService } from '@/features/settings/services/settingsService';
import { accountingService } from '@/features/accounting/services/accountingService';
import { notFound } from 'next/navigation';

const DOC_TYPE_LABELS: Record<string, string> = {
    INVOICE: 'Facturas', CREDIT_NOTE: 'Notas crédito', DEBIT_NOTE: 'Notas débito',
    QUOTATION: 'Cotizaciones', SALES_ORDER: 'Pedidos', DELIVERY_NOTE: 'Remisiones',
    PURCHASE_ORDER: 'Órdenes de compra', VENDOR_BILL: 'Facturas de compra',
    RECEIPT: 'Recibos', DOC_SUPPORT: 'Documentos soporte',
};

interface PageProps {
    params: Promise<{ id: string }>;
}

export default async function DocumentDetailPage({ params }: PageProps) {
    const { id } = await params;
    const supabase = await createClient();

    try {
        const document = await documentService.getDocumentById(supabase, id);
        const relatedDocs = await documentService.getRelatedDocuments(supabase, id, document.parent_id);

        // Vendedor/comercial responsable: su nombre se imprime en cotización y
        // pedido (petición del contador). Se toma del documento si lo trae; si no,
        // del comercial asignado al cliente en el CRM (parties.salesperson_id), que
        // es como GVM reparte la cartera. La RLS de profiles/parties filtra por tenant.
        let commercialName: string | null = null;
        let commercialUserId: string | null = document.commercial_user_id ?? null;
        if (!commercialUserId && document.party_id) {
            const { data: party } = await supabase
                .from('parties')
                .select('salesperson_id')
                .eq('id', document.party_id)
                .maybeSingle();
            commercialUserId = (party?.salesperson_id as string) || null;
        }
        if (commercialUserId) {
            const { data: prof } = await supabase
                .from('profiles')
                .select('full_name')
                .eq('id', commercialUserId)
                .maybeSingle();
            commercialName = (prof?.full_name as string) || null;
        }

        // Para pedidos: cantidades ya enviadas por producto (desde logística) →
        // permite calcular % enviado / pendiente por línea.
        const shippedByProduct: Record<string, number> = {};
        if (document.doc_type === 'SALES_ORDER') {
            const { data: shipRows } = await supabase
                .from('logistics_shipments')
                .select('id, items:logistics_shipment_items(product_id, qty_shipped)')
                .eq('order_id', id);
            (shipRows ?? []).forEach((s) => {
                const items = (s as { items?: Array<{ product_id: string | null; qty_shipped: number | null }> }).items ?? [];
                items.forEach((it) => {
                    if (it.product_id) {
                        shippedByProduct[it.product_id] =
                            (shippedByProduct[it.product_id] ?? 0) + Number(it.qty_shipped ?? 0);
                    }
                });
            });
        }

        // Documentos del mismo tipo para navegación rápida (anterior/siguiente/saltar)
        const { data: siblingRows } = await supabase
            .from('documents')
            .select('id, number, party:parties(legal_name)')
            .eq('doc_type', document.doc_type)
            // Mismo orden que la lista: por consecutivo (number) desc para que
            // "anterior/siguiente" concuerden con el orden visible.
            .order('number', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(500);
        const siblings: QuickNavSibling[] = (siblingRows || []).map((r) => {
            const p = (r as { party?: { legal_name?: string } | { legal_name?: string }[] | null }).party;
            const party = (Array.isArray(p) ? p[0]?.legal_name : p?.legal_name) || 'Consumidor Final';
            return { id: r.id as string, number: (r.number as string) ?? null, party };
        });

        // Retención INFORMATIVA (lo que el cliente le practicará a GVM al pago):
        // se imprime en cotización/pedido/factura/ND con leyenda "valor informativo".
        // Se practica de verdad desde el go-live; aquí es solo informativa.
        let withholdings: { retefuente: number; reteica: number; reteiva: number; total: number } | null = null;
        if (['QUOTATION', 'SALES_ORDER', 'INVOICE', 'DEBIT_NOTE'].includes(document.doc_type)) {
            try {
                const w = await accountingService.computeInformativeWithholdings(supabase, document);
                if (w.total > 0) withholdings = w;
            } catch {
                // Informativo: si falla el cálculo, no se bloquea el documento.
            }
        }

        // Fetch tenant info + DIAN resolution for PDF generation
        const tenantInfo = await settingsService.getTenantInfo(supabase);
        let dianResolution = null;
        try {
            const { data: res } = await supabase
                .from('dian_resolutions')
                .select('resolution_number, prefix, from_number, to_number, valid_from, valid_until')
                .eq('doc_type', document.doc_type === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE')
                .eq('status', 'ACTIVE')
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (res) {
                dianResolution = {
                    resolution_number: res.resolution_number,
                    prefix: res.prefix,
                    start_range: res.from_number,
                    end_range: res.to_number,
                    start_date: res.valid_from,
                    end_date: res.valid_until,
                };
            }
        } catch {
            // No DIAN resolution configured — that's OK
        }

        return (
            <div className="container mx-auto py-6 space-y-6">
                {siblings.length > 1 && (
                    <DocumentQuickNav
                        currentId={id}
                        typeLabel={DOC_TYPE_LABELS[document.doc_type] || 'Documentos'}
                        siblings={siblings}
                    />
                )}
                <DocumentDetail
                    document={document}
                    relatedDocuments={relatedDocs}
                    tenantInfo={tenantInfo}
                    dianResolution={dianResolution}
                    shippedByProduct={shippedByProduct}
                    commercialName={commercialName}
                    withholdings={withholdings}
                />
                <DocumentAuditTrail client={supabase} documentId={id} />
            </div>
        );
    } catch {
        notFound();
    }
}
