/**
 * Incidente 28-nov: el libre salía ~Q9,600 más bajo porque los pagos únicos
 * del 27-nov (deudas, universidad, renta) se proyectaban como gasto diario, y
 * no restaba las cuotas de los préstamos. Datos ficticios.
 */
import { describe, expect, it } from 'vitest';
import { clavesRecurrentes, esCategoriaCompromiso, esGastoDelDiaADia } from '../src/lib/gasto-diario';
import { computeProjection } from '../src/lib/projection';
import type { Transaction } from '../src/lib/types';
import { calcularLibre, cuotasPrestamos } from '../src/lib/v2/libre';
import type { Cuenta } from '../src/lib/v2/model';
import type { SaldoV2 } from '../src/lib/v2/saldos';
import { gastoDiarioCentavos } from '../src/lib/v2/snapshot';

const txn = (amount: number, category: string, description = category, type: Transaction['type'] = 'gasto'): Transaction =>
  ({
    sk: `TXN#2026-11-10#${description}`,
    date: '2026-11-10',
    shortId: 1,
    type,
    amount,
    category,
    method: 'debito',
    description,
    rawMessage: '',
    createdAt: '',
    v2: { montoCentavos: Math.round(amount * 100), tipo: type === 'ingreso' ? 'ingreso' : 'gasto', origen: 'bi', destino: null, cuentaFuente: 'modelo' },
  }) as Transaction;

const NADA = new Set<string>();

describe('gasto del día a día', () => {
  it('excluye compromisos (deuda, ahorro, inversión, educación) con o sin tilde', () => {
    expect(esGastoDelDiaADia(txn(100, 'deuda'), NADA)).toBe(false);
    expect(esGastoDelDiaADia(txn(100, 'educacion'), NADA)).toBe(false);
    expect(esCategoriaCompromiso('Educación')).toBe(true);
    expect(esCategoriaCompromiso('comida')).toBe(false);
  });

  it('excluye pagos únicos de Q500 o más', () => {
    expect(esGastoDelDiaADia(txn(1_600, 'hogar', 'renta'), NADA)).toBe(false);
    expect(esGastoDelDiaADia(txn(499.99, 'supermercado'), NADA)).toBe(true);
  });

  it('excluye lo que pertenece a un recurrente', () => {
    const claves = clavesRecurrentes([{ tipo: 'gasto', categoria: 'hogar', descripcion: 'Internet' }]);
    expect(esGastoDelDiaADia(txn(400, 'hogar', 'internet'), claves)).toBe(false);
    expect(esGastoDelDiaADia(txn(45, 'comida', 'almuerzo'), claves)).toBe(true);
  });

  it('caso 27-nov: los pagos únicos ya no inflan el promedio diario', () => {
    const monthTxns = [
      txn(3_600, 'deuda', 'adelanto'),
      txn(3_950, 'educacion', 'universidad'),
      txn(1_600, 'hogar', 'renta'),
      txn(912, 'hogar', 'gasto de mama'),
      txn(60, 'comida', 'almuerzo'),
      txn(80, 'transporte', 'uber'),
    ];
    // Solo Q140 del día a día en 28 días = Q5/día (500 centavos).
    expect(gastoDiarioCentavos({ monthTxns, daysElapsed: 28, recurrentes: [] })).toBe(500);
  });

  it('la proyección de fin de mes usa el mismo criterio', () => {
    const p = computeProjection({
      netoLiquido: 1_000,
      recurrentes: [],
      monthTxns: [txn(5_000, 'deuda'), txn(100, 'comida'), txn(200, 'comida')],
      daysElapsed: 10,
      daysInMonth: 31,
    });
    expect(p.gastoVariableDiario).toBe(30);
  });
});

const prestamo = (over: Partial<NonNullable<Cuenta['prestamo']>> = {}, cuenta: Partial<Cuenta> = {}): Cuenta => ({
  id: 'prestamo-x',
  nombre: 'Préstamo X',
  tipo: 'prestamo',
  entidadId: null,
  terminaciones: [],
  alias: [],
  semillaCentavos: -1_000_000,
  asOf: '2026-11-01',
  estimada: false,
  activa: true,
  prestamo: { cuotaCentavos: 300_000, diaPago: 5, ...over },
  ...cuenta,
});
const saldo = (c: Cuenta, saldoCentavos = -1_000_000): SaldoV2 => ({ cuenta: c, saldoCentavos, movimientos: 0 });

describe('cuotas de préstamos en el libre', () => {
  it('sale de la cuenta del préstamo: cuota y día de pago', () => {
    expect(cuotasPrestamos([saldo(prestamo())], NADA)).toEqual([
      { descripcion: 'Cuota Préstamo X', montoCentavos: 300_000, dia: 5, aunVieneEsteMes: true },
    ]);
  });

  it('deduce la primera cuota de vence y plazo (24 cuotas, vence 2028-12-05 → 2027-01-05)', () => {
    const [c] = cuotasPrestamos([saldo(prestamo({ vence: '2028-12-05', plazoCuotas: 24 }))], NADA);
    expect(c?.desde).toBe('2027-01-05');
  });

  it('sin deuda, inactivo o sin cuota/día no cuenta', () => {
    expect(cuotasPrestamos([saldo(prestamo(), 0)], NADA)).toEqual([]);
    expect(cuotasPrestamos([saldo(prestamo({}, { activa: false }))], NADA)).toEqual([]);
    expect(cuotasPrestamos([saldo(prestamo({ diaPago: undefined }))], NADA)).toEqual([]);
  });

  it('pagado este mes: no se vuelve a restar este mes', () => {
    expect(cuotasPrestamos([saldo(prestamo())], new Set(['prestamo-x']))[0]?.aunVieneEsteMes).toBe(false);
  });

  it('el libre resta la cuota que cae antes del ingreso, pero no una que aún no empieza', () => {
    const banco: Cuenta = { ...prestamo(), id: 'bi', nombre: 'bi', tipo: 'banco', prestamo: undefined, semillaCentavos: 0 };
    const viejo = prestamo({}, { id: 'viejo', nombre: 'Viejo' });
    const nuevo = prestamo({ vence: '2028-12-05', plazoCuotas: 24 }, { id: 'nuevo', nombre: 'Nuevo' });
    const saldos = [saldo(banco, 2_000_000), saldo(viejo), saldo(nuevo)];
    const salario = { slug: 's', descripcion: 'Quincena', montoCentavos: 900_000, cuentaDestino: 'bi', dias: [13, 27], ajuste: 'ninguno' as const, activo: true };
    const l = calcularLibre({
      hoy: '2026-11-28',
      saldos,
      tarjetas: [],
      proximos: [{ ingreso: salario, fecha: '2026-12-11' }],
      recurrentes: cuotasPrestamos(saldos, NADA),
      gastoDiarioCentavos: 10_000,
    });
    expect(l.recurrentes.map((r) => `${r.concepto} ${r.fecha}`)).toEqual(['Cuota Viejo 2026-12-05']);
    expect(l.libreHastaIngreso).toBe(2_000_000 - 300_000 - 10_000 * 13);
  });
});
