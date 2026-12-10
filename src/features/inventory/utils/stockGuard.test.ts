import { describe, it, expect } from 'vitest';
import { insufficientStockMessage } from './stockGuard';

describe('insufficientStockMessage', () => {
    it('permite una salida que cabe exactamente', () => {
        expect(insufficientStockMessage(10, 10)).toBeNull();
    });

    it('permite una salida menor a lo disponible', () => {
        expect(insufficientStockMessage(10, 3)).toBeNull();
    });

    it('bloquea una salida mayor a lo disponible (con lote)', () => {
        const msg = insufficientStockMessage(5, 8, { lotLabel: 'L-123' });
        expect(msg).toContain('L-123');
        expect(msg).toContain('disponibles 5');
        expect(msg).toContain('sacar 8');
    });

    it('bloquea cuando no hay existencia (0 disponible)', () => {
        const msg = insufficientStockMessage(0, 1);
        expect(msg).toContain('No hay unidades disponibles');
    });

    it('trata stock negativo heredado como 0 (no habilita más salidas)', () => {
        const msg = insufficientStockMessage(-4, 1);
        expect(msg).not.toBeNull();
        expect(msg).toContain('No hay unidades disponibles');
    });

    it('trata null/undefined como 0', () => {
        expect(insufficientStockMessage(null, 1)).not.toBeNull();
        expect(insufficientStockMessage(undefined, 1)).not.toBeNull();
    });

    it('usa "la bodega" cuando no hay lote', () => {
        const msg = insufficientStockMessage(2, 5);
        expect(msg).toContain('la bodega');
    });

    it('maneja decimales', () => {
        expect(insufficientStockMessage(1.5, 1.25)).toBeNull();
        expect(insufficientStockMessage(1.25, 1.5)).not.toBeNull();
    });
});
