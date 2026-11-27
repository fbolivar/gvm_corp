import { describe, it, expect } from 'vitest';
import { buildRemisionEntry, DEFAULT_REMISION_ACCOUNTS as A } from './remisionAccountingEngine';

describe('buildRemisionEntry', () => {
    it('remisión 19%: cliente débito (base+IVA), inventario crédito (base), IVA transitorio crédito', () => {
        // Arrange
        const lines = [{ qty: 2, unit_price: 100000, iva_rate: 19 }];
        // Act
        const r = buildRemisionEntry(lines);
        // Assert
        expect(r.totals.base).toBe(200000);
        expect(r.totals.iva).toBe(38000);
        expect(r.totals.total).toBe(238000);
        const cliente = r.lines.find(l => l.account_code === A.cliente_remisiones)!;
        const inv = r.lines.find(l => l.account_code === A.inventario_consignacion)!;
        const ivat = r.lines.find(l => l.account_code === A.iva_transitorio)!;
        expect(cliente.debit).toBe(238000);
        expect(inv.credit).toBe(200000);
        expect(ivat.credit).toBe(38000);
        expect(r.totals.debit).toBe(r.totals.credit);
        expect(r.warnings).toHaveLength(0);
    });

    it('5% y 19% mezclados van ambos al IVA transitorio', () => {
        const lines = [
            { qty: 1, unit_price: 100000, iva_rate: 19 },
            { qty: 1, unit_price: 100000, iva_rate: 5 },
        ];
        const r = buildRemisionEntry(lines);
        expect(r.totals.base).toBe(200000);
        expect(r.totals.iva).toBe(24000); // 19000 + 5000
        const ivat = r.lines.filter(l => l.account_code === A.iva_transitorio);
        expect(ivat).toHaveLength(1);
        expect(ivat[0].credit).toBe(24000);
        expect(r.totals.debit).toBe(r.totals.credit);
    });

    it('todo al 0% de IVA: no hay línea de IVA, asiento cuadra', () => {
        const r = buildRemisionEntry([{ qty: 3, unit_price: 50000, iva_rate: 0 }]);
        expect(r.totals.iva).toBe(0);
        expect(r.lines.find(l => l.account_code === A.iva_transitorio)).toBeUndefined();
        expect(r.lines.find(l => l.account_code === A.cliente_remisiones)!.debit).toBe(150000);
        expect(r.lines.find(l => l.account_code === A.inventario_consignacion)!.credit).toBe(150000);
        expect(r.totals.debit).toBe(r.totals.credit);
    });

    it('devolución de remisión es el asiento inverso', () => {
        const lines = [{ qty: 2, unit_price: 100000, iva_rate: 19 }];
        const r = buildRemisionEntry(lines, A, 'DEVOLUCION');
        const cliente = r.lines.find(l => l.account_code === A.cliente_remisiones)!;
        const inv = r.lines.find(l => l.account_code === A.inventario_consignacion)!;
        const ivat = r.lines.find(l => l.account_code === A.iva_transitorio)!;
        expect(cliente.credit).toBe(238000); // antes débito
        expect(inv.debit).toBe(200000);      // antes crédito
        expect(ivat.debit).toBe(38000);      // antes crédito
        expect(r.totals.debit).toBe(r.totals.credit);
    });

    it('remisión en $0 avisa y no genera líneas', () => {
        const r = buildRemisionEntry([{ qty: 5, unit_price: 0, iva_rate: 19 }]);
        expect(r.totals.total).toBe(0);
        expect(r.lines).toHaveLength(0);
        expect(r.warnings.some(w => w.includes('$0'))).toBe(true);
    });
});
