/**
 * Qué cuenta como gasto "del día a día" para proyectar hacia adelante. PURO.
 *
 * Lo usan el libre (v2/snapshot.ts) y la proyección de fin de mes
 * (projection.ts). Antes promediaban TODO lo gastado en el mes: los pagos
 * únicos del 27-nov (deudas, universidad, renta) se proyectaban como si se
 * repitieran cada día y el libre salía ~Q9,600 más bajo (incidente 28-nov).
 *
 * Queda fuera:
 *  - Categorías de compromiso (deuda, ahorro, inversión, educación).
 *  - Lo que pertenece a un recurrente: ya se resta en su fecha.
 *  - Pagos únicos y compras grandes (≥ UMBRAL_PAGO_UNICO): ya bajaron el saldo
 *    cuando ocurrieron; repetirlos a diario los cuenta muchas veces.
 */
import { txnRecurringKey } from './recurring';
import type { Transaction } from './types';

export const CATEGORIAS_COMPROMISO: ReadonlySet<string> = new Set(['deuda', 'ahorro', 'inversion', 'educacion']);

/** ¿Es una categoría de compromiso? Ignora mayúsculas y tildes ("Educación"). */
export function esCategoriaCompromiso(categoria: string): boolean {
  return CATEGORIAS_COMPROMISO.has(categoria.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase());
}

/** En quetzales: desde aquí un gasto se trata como pago único, no como consumo diario. */
export const UMBRAL_PAGO_UNICO = 500;

type GastoLike = Pick<Transaction, 'type' | 'category' | 'description' | 'amount'>;

export function esGastoDelDiaADia(t: GastoLike, recurringKeys: ReadonlySet<string>): boolean {
  if (t.type !== 'gasto') return false;
  if (esCategoriaCompromiso(t.category)) return false;
  if (t.amount >= UMBRAL_PAGO_UNICO) return false;
  return !recurringKeys.has(txnRecurringKey(t));
}

/** Claves de los recurrentes de gasto, en el formato de txnRecurringKey. */
export function clavesRecurrentes(recurrentes: ReadonlyArray<{ tipo: string; categoria: string; descripcion: string }>): Set<string> {
  return new Set(
    recurrentes
      .filter((r) => r.tipo === 'gasto')
      .map((r) => txnRecurringKey({ type: 'gasto', category: r.categoria, description: r.descripcion })),
  );
}
