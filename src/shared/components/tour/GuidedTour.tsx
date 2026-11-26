"use client";

import { useEffect, useRef } from "react";
import { driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import { HelpCircle } from "lucide-react";
import { Button } from "@/shared/components/ui/button";

/**
 * Tours guiados reutilizables (driver.js) con el estilo de GVM. Pensados para
 * capacitar en los flujos críticos del go-live sin acoplarse a la UI: anclar
 * SOLO a elementos estables (`data-tour="..."`) y explicar el resto en tarjetas
 * centradas. No conviene ponerlos en todos los módulos: solo donde hay mucha
 * gente nueva + flujo propenso a error (inventario, remisiones, facturación).
 */

export type { DriveStep };

const THEME_CSS = `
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
`;

let themeInjected = false;
function ensureTheme() {
    if (themeInjected || typeof document === "undefined") return;
    const el = document.createElement("style");
    el.setAttribute("data-gvm-tour", "");
    el.textContent = THEME_CSS;
    document.head.appendChild(el);
    themeInjected = true;
}

/** Lanza un tour con la configuración y el estilo estándar de GVM. */
export function runGvmTour(steps: DriveStep[]) {
    ensureTheme();
    driver({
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
        steps,
    }).drive();
}

interface GuidedTourButtonProps {
    /** Clave única por tour para recordar que ya se mostró (localStorage). */
    storageKey: string;
    steps: DriveStep[];
    /** Texto del botón. */
    label?: string;
    /** Abre el tour solo la primera vez que el usuario entra. Default: true. */
    autoStart?: boolean;
}

/**
 * Botón "Guía" + auto-apertura la primera vez. Se coloca en el encabezado del
 * módulo. Cada operario nuevo ve el tour una vez; luego lo relanza con el botón.
 */
export function GuidedTourButton({ storageKey, steps, label = "Guía", autoStart = true }: GuidedTourButtonProps) {
    const launched = useRef(false);

    useEffect(() => {
        if (launched.current) return;
        launched.current = true;
        ensureTheme();
        if (!autoStart) return;
        let seen = true;
        try { seen = !!localStorage.getItem(storageKey); } catch { /* storage bloqueado */ }
        if (!seen) {
            try { localStorage.setItem(storageKey, "1"); } catch { /* noop */ }
            const t = setTimeout(() => runGvmTour(steps), 900);
            return () => clearTimeout(t);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <Button variant="outline" onClick={() => runGvmTour(steps)} title="Guía paso a paso">
            <HelpCircle className="h-4 w-4 mr-1.5" />
            {label}
        </Button>
    );
}
