"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { HelpCircle } from "lucide-react";
import { Button } from "@/shared/components/ui/button";

/**
 * Tour guiado del módulo de inventario / escáner, pensado para la carga del
 * go-live: enseña a los operarios a escanear, vincular el producto, poner lote
 * + vencimiento y registrar la entrada. Se ancla al botón del escáner (único
 * elemento fijo en la página); el resto del flujo ocurre dentro del diálogo del
 * escáner, por eso se explica en tarjetas centradas.
 */

const STORAGE_KEY = "inv_tour_seen_v1";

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

function runInventoryTour() {
    const d = driver({
        showProgress: true,
        allowClose: true,
        overlayColor: "#0f172a",
        overlayOpacity: 0.6,
        stagePadding: 6,
        stageRadius: 12,
        popoverClass: "gvm-tour",
        nextBtnText: "Siguiente",
        prevBtnText: "Atrás",
        doneBtnText: "Entendido",
        progressText: "{{current}} de {{total}}",
        steps: STEPS,
    });
    d.drive();
}

export function InventoryTour() {
    const launched = useRef(false);

    // Auto-abre la guía la PRIMERA vez que un usuario entra al inventario.
    useEffect(() => {
        if (launched.current) return;
        launched.current = true;
        let seen = true;
        try { seen = !!localStorage.getItem(STORAGE_KEY); } catch { /* storage bloqueado */ }
        if (!seen) {
            try { localStorage.setItem(STORAGE_KEY, "1"); } catch { /* noop */ }
            const t = setTimeout(runInventoryTour, 900);
            return () => clearTimeout(t);
        }
    }, []);

    return (
        <>
            <style>{`
                .driver-popover.gvm-tour { border-radius: 16px; padding: 18px 18px 14px; max-width: 340px; }
                .driver-popover.gvm-tour .driver-popover-title { font-size: 15px; font-weight: 800; color: #0f172a; }
                .driver-popover.gvm-tour .driver-popover-description { font-size: 13px; color: #334155; line-height: 1.5; }
                .driver-popover.gvm-tour .driver-popover-progress-text { color: #94a3b8; font-weight: 700; font-size: 11px; }
                .driver-popover.gvm-tour .driver-popover-next-btn {
                    background: #0096E6; color: #fff; border: none; text-shadow: none; border-radius: 10px;
                    font-weight: 700; padding: 7px 14px;
                }
                .driver-popover.gvm-tour .driver-popover-next-btn:hover { background: #0085cc; }
                .driver-popover.gvm-tour .driver-popover-prev-btn {
                    color: #475569; border-radius: 10px; font-weight: 700; text-shadow: none;
                }
            `}</style>
            <Button variant="outline" onClick={runInventoryTour} title="Guía paso a paso de carga de inventario">
                <HelpCircle className="h-4 w-4 mr-1.5" />
                Guía de carga
            </Button>
        </>
    );
}
