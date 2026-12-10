import { describe, it, expect } from 'vitest'
import { parseCop } from './parseCop'

describe('parseCop', () => {
    it('lee enteros planos', () => {
        expect(parseCop('60000')).toBe(60000)
        expect(parseCop(60000)).toBe(60000)
        expect(parseCop('0')).toBe(0)
    })

    it("trata el punto como separador de miles (bug histórico 1000x)", () => {
        expect(parseCop('60.000')).toBe(60000)
        expect(parseCop('5.000')).toBe(5000)
        expect(parseCop('1.250.000')).toBe(1250000)
        expect(parseCop('100.000')).toBe(100000)
    })

    it('respeta la coma como decimal (es-CO)', () => {
        expect(parseCop('1.250.000,50')).toBe(1250000.5)
        expect(parseCop('60000,5')).toBe(60000.5)
        expect(parseCop('0,99')).toBe(0.99)
    })

    it('un punto con grupo final distinto de 3 dígitos es decimal', () => {
        expect(parseCop('1250.5')).toBe(1250.5)
        expect(parseCop('100.75')).toBe(100.75)
        expect(parseCop('100.7')).toBe(100.7)
    })

    it('ignora símbolos de moneda y espacios', () => {
        expect(parseCop('$ 60.000')).toBe(60000)
        expect(parseCop(' 1.200 ')).toBe(1200)
        expect(parseCop('COP 2.500')).toBe(2500)
    })

    it('rechaza vacíos e inválidos', () => {
        expect(parseCop('')).toBeNull()
        expect(parseCop('   ')).toBeNull()
        expect(parseCop('abc')).toBeNull()
        expect(parseCop('-')).toBeNull()
        expect(parseCop(null)).toBeNull()
        expect(parseCop(undefined)).toBeNull()
    })

    it('rechaza negativos', () => {
        expect(parseCop('-500')).toBeNull()
    })
})
