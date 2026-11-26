"use client";

import { GuidedTourButton, type DriveStep } from "@/shared/components/tour/GuidedTour";

/**
 * Tour de carga de inventario / escáner para el go-live. Se ancla solo al botón
 * del escáner (`data-tour="scanner-btn"`, único elemento fijo de la página); el
 * resto del flujo ocurre dentro del diálogo del escáner y se explica en tarjetas.
 */

const STEPS: DriveStep[] = [
    {
        popover: {
            title: "Guía de carga de inventario",
            description:
                "Te muestro, paso a paso, cómo subir la mercancía al sistema con sus lotes y vencimientos para el arranque. Toma menos de un minuto.",
        },
    },
    {
        element: '[data-tour="scanner-btn"]',
        popover: {
            side: "left",
            align: "center",
            title: "1 · Abre el escáner",
            description:
                "Este botón abre el lector. Escanea el código del producto con la cámara o el lector láser, o escríbelo a mano.",
        },
    },
    {
        popover: {
            title: "2 · Vincula el producto (si es nuevo)",
            description:
                "Si el código no está registrado, toca “Vincular a un producto”, búscalo por nombre o SKU y asócialo. Queda guardado para siempre: no te lo vuelve a pedir.",
        },
    },
    {
        popover: {
            title: "3 · Elige la bodega",
            description:
                "Dentro del escáner, confirma la bodega que estás contando. Verifícala siempre antes de registrar.",
        },
    },
    {
        popover: {
            title: "4 · Lote y vencimiento",
            description:
                "Elige “Nuevo” y escribe el número de lote con su fecha de vencimiento (obligatoria). Usa “Existente” si ya cargaste ese lote, o “Sin lote” solo para insumos que no manejan lote.",
        },
    },
    {
        popover: {
            title: "5 · Cantidad y Entrada",
            description:
                "Escribe las unidades de ESE lote y pulsa ENTRADA. Si llega una caja completa del mismo lote, cuéntala y pon el total. Luego “Limpiar y escanear otro”.",
        },
    },
    {
        popover: {
            title: "¿Producto sin código de barras?",
            description:
                "Ve a “Etiquetas código de barras” (menú de Inventario), imprime la etiqueta, pégala al producto y escanéala. A partir de ahí es igual.",
        },
    },
    {
        popover: {
            title: "Reglas de oro",
            description:
                "Una entrada por lote · el vencimiento es obligatorio en lote nuevo · no despachar durante la carga · si te equivocas, avisa al líder.",
        },
    },
];

export function InventoryTour() {
    return <GuidedTourButton storageKey="inv_tour_seen_v1" steps={STEPS} label="Guía de carga" />;
}
