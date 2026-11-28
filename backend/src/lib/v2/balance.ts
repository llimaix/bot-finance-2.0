/**
 * Saldo por partida doble (diseño, sección 2):
 *   saldo = semilla + Σ montos con destino = cuenta − Σ montos con origen = cuenta
 * contando solo los movimientos POSTERIORES a la semilla (`posteriorASemilla`:
 * fecha posterior a `asOf`, o del mismo día registrados después del ajuste). Sin casos especiales por tipo: el pago de tarjeta baja el
 * banco y baja la deuda por construcción.
 *
 * En crédito el saldo es la deuda en negativo: una compra (origen = tarjeta) lo
 * hace más negativo y un pago (destino = tarjeta) lo acerca a cero.
 */
import { esLiquida, esPrestamo, esTarjeta } from './model';
import type { Cuenta, Movimiento } from './model';
import type { SaldoV2 } from './saldos';

/**
 * ¿El movimiento quedó fuera de la semilla? Sí si su fecha es posterior a asOf.
 * Si es del mismo día, solo cuando se registró después del ajuste (asOfAt):
 * lo registrado antes se asume ya incluido en el saldo que dio el usuario.
 * Sin asOfAt (cuentas ajustadas antes de este campo) se ignora todo el día.
 */
export function posteriorASemilla(cuenta: Pick<Cuenta, 'asOf' | 'asOfAt'>, m: Pick<Movimiento, 'fecha' | 'registradoEn'>): boolean {
  if (m.fecha !== cuenta.asOf) return m.fecha > cuenta.asOf;
  if (cuenta.asOfAt === undefined || m.registradoEn === undefined) return false;
  return Date.parse(m.registradoEn) > Date.parse(cuenta.asOfAt);
}

export function saldoCentavos(cuenta: Cuenta, movimientos: ReadonlyArray<Movimiento>): number {
  let saldo = cuenta.semillaCentavos;
  for (const m of movimientos) {
    if (!posteriorASemilla(cuenta, m)) continue;
    if (m.destino === cuenta.id) saldo += m.montoCentavos;
    if (m.origen === cuenta.id) saldo -= m.montoCentavos;
  }
  return saldo;
}

export function saldos(cuentas: ReadonlyArray<Cuenta>, movimientos: ReadonlyArray<Movimiento>): Map<string, number> {
  return new Map(cuentas.map((c) => [c.id, saldoCentavos(c, movimientos)]));
}

/** Totales por clase de cuenta (solo activas). Única fuente para /saldos, /libre y el dashboard. */
export function totales(lista: ReadonlyArray<SaldoV2>): { disponible: number; deuda: number; prestamos: number } {
  const activos = lista.filter((s) => s.cuenta.activa);
  const sumaDeuda = (xs: ReadonlyArray<SaldoV2>) => xs.reduce((a, s) => a + Math.max(0, -s.saldoCentavos), 0);
  return {
    disponible: activos.filter((s) => esLiquida(s.cuenta)).reduce((a, s) => a + s.saldoCentavos, 0),
    deuda: sumaDeuda(activos.filter((s) => esTarjeta(s.cuenta))),
    prestamos: sumaDeuda(activos.filter((s) => esPrestamo(s.cuenta))),
  };
}
