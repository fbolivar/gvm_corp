"use client";

import { GuidedTourButton, type DriveStep } from "@/shared/components/tour/GuidedTour";

/**
 * Tour del módulo de remisiones (go-live). La remisión NO se crea aquí: nace de
 * convertir un pedido. Este tour explica el ciclo (nace del pedido → estados →
 * imprimir sin/con valor → exportar) y se ancla solo a elementos estables de la
 * lista (`data-tour="rem-*"`).
 */

const STEPS: DriveStep[] = [
    {
        popover: {
            title: "Guía de remisiones",
            description:
                "La remisión es la entrega de mercancía al cliente. Es un documento NO contable (la factura va aparte). Desde enero, lo que despaches se remisiona en el sistema y eso mueve el inventario real.",
        },
    },
    {
        element: '[data-tour="rem-pedidos"]',
        popover: {
            side: "bottom",
            align: "end",
            title: "1 · La remisión nace de un pedido",
            description:
                "No se crea aquí directamente. Ve a “Pedidos”, abre el pedido y conviértelo en remisión desde su detalle. La remisión hereda los productos del pedido.",
        },
    },
    {
        element: '[data-tour="rem-estados"]',
        popover: {
            side: "bottom",
            align: "start",
            title: "2 · Estados de la remisión",
            description:
                "Borrador (aún no despachada) → Despachada → Entregada. Estos contadores te muestran cuántas hay en cada estado.",
        },
    },
    {
        element: '[data-tour="rem-lista"]',
        popover: {
            side: "top",
            align: "center",
            title: "3 · El listado",
            description:
                "Aquí están todas las remisiones. Haz clic en una para abrirla, despacharla o imprimirla.",
        },
    },
    {
        popover: {
            title: "4 · Imprimir: dos versiones",
            description:
                "Dentro de una remisión: “Imprimir Remisión” es la versión SIN valor para el cliente (código, descripción, lote, vencimiento, cantidad). “Ver con precios” es la versión CON valor, interna de GVM.",
        },
    },
    {
        element: '[data-tour="rem-export"]',
        popover: {
            side: "bottom",
            align: "end",
            title: "5 · Exportar y filtrar",
            description:
                "Exporta todas las remisiones a Excel con este botón. Puedes filtrar por estado, bodega o fecha; las anuladas quedan ocultas por defecto.",
        },
    },
    {
        popover: {
            title: "Regla del go-live",
            description:
                "No despaches sin remisionar: la remisión en el sistema es la que mueve el inventario y la que se facturará después. Primero remisiona, luego entrega.",
        },
    },
];

export function RemisionesTour() {
    return <GuidedTourButton storageKey="rem_tour_seen_v1" steps={STEPS} label="Guía" />;
}
