/**
 * Servicio de configuración v2: planear (puro) → guardar con deshacer → resumen.
 * Lo usan las herramientas del agente y el comando /cuentas.
 */
import { config } from '../config';
import { toPlainText } from '../telegram';
import {
  planCrearCuenta,
  planEditarCuenta,
  planEntidad,
  resumenCuenta,
  resumenEntidad,
} from './config';
import type { ConfigSnapshot, CrearCuentaInput, EditarCuentaInput, EntidadInput } from './config';
import { planIngreso, resumenIngreso } from './ingresos';
import type { IngresoEsperado, IngresoInput } from './ingresos';
import { cuentaWrite, entidadWrite, ingresoWrite, loadIngresos, loadSnapshot, saveWithUndo } from './repo';

export type ServiceResult =
  | { ok: true; html: string; texto: string; undoId: string }
  | { ok: false; errors: string[] };

/** Solo mientras el modelo v2 no está activo: con v2 activo la nota es falsa y confunde. */
const notaV2 = (): string[] =>
  config.accountsModel === 'v2'
    ? []
    : ['', '<i>Es configuración del modelo nuevo de cuentas: se usará al activarlo. Hoy /saldo y los movimientos siguen con las cuentas actuales.</i>'];

const done = (html: string, undoId: string): ServiceResult => ({ ok: true, html, texto: toPlainText(html), undoId });

export async function crearCuenta(input: CrearCuentaInput, today: string): Promise<ServiceResult> {
  const snap = await loadSnapshot();
  const plan = planCrearCuenta(input, snap, today, new Date().toISOString());
  if (!plan.ok) return plan;

  const { cuenta, entidadNueva } = plan.value;
  const undoId = await saveWithUndo([
    ...(entidadNueva ? [entidadWrite(entidadNueva, null)] : []),
    cuentaWrite(cuenta, null),
  ]);
  const entidades = entidadNueva ? [...snap.entidades, entidadNueva] : snap.entidades;
  const html = [
    '✅ <b>Cuenta guardada</b>',
    '',
    resumenCuenta(cuenta, entidades),
    ...(entidadNueva ? ['', 'También registré el banco:', resumenEntidad(entidadNueva)] : []),
    ...notaV2(),
  ].join('\n');
  return done(html, undoId);
}

export async function editarCuenta(input: EditarCuentaInput, today: string): Promise<ServiceResult> {
  const snap = await loadSnapshot();
  const plan = planEditarCuenta(input, snap, today, new Date().toISOString());
  if (!plan.ok) return plan;

  const { antes, despues } = plan.value;
  const undoId = await saveWithUndo([cuentaWrite(despues, antes)]);
  const html = ['✅ <b>Cuenta actualizada</b>', '', resumenCuenta(despues, snap.entidades), ...notaV2()].join('\n');
  return done(html, undoId);
}

export async function gestionarEntidad(input: EntidadInput): Promise<ServiceResult> {
  const snap = await loadSnapshot();
  const plan = planEntidad(input, snap);
  if (!plan.ok) return plan;

  const { antes, despues } = plan.value;
  const undoId = await saveWithUndo([entidadWrite(despues, antes)]);
  const html = [antes ? '✅ <b>Banco actualizado</b>' : '✅ <b>Banco guardado</b>', '', resumenEntidad(despues)].join('\n');
  return done(html, undoId);
}

export async function configurarIngreso(input: IngresoInput): Promise<ServiceResult> {
  const [snap, ingresos] = await Promise.all([loadSnapshot(), loadIngresos()]);
  const plan = planIngreso(input, snap, ingresos);
  if (!plan.ok) return plan;
  const undoId = await saveWithUndo([ingresoWrite(plan.despues, plan.antes)]);
  const html = [plan.antes ? '✅ <b>Ingreso actualizado</b>' : '✅ <b>Ingreso esperado guardado</b>', '', resumenIngreso(plan.despues, snap)].join('\n');
  return done(html, undoId);
}

/** Listado para /cuentas. */
export function renderConfig(snap: ConfigSnapshot, ingresos: ReadonlyArray<IngresoEsperado> = []): string {
  if (snap.cuentas.length === 0 && snap.entidades.length === 0) {
    return [
      '🏦 Aún no hay cuentas en el modelo nuevo.',
      '',
      'Dímelas en lenguaje natural, por ejemplo: "agrega mi Visa BAC terminada en 1111, corta el 15, pago el 5, límite Q10,000".',
    ].join('\n');
  }
  const activas = [...snap.cuentas].sort((a, b) => Number(b.activa) - Number(a.activa) || a.nombre.localeCompare(b.nombre));
  return [
    '🏦 <b>Cuentas (modelo nuevo)</b>',
    '',
    ...activas.map((c) => resumenCuenta(c, snap.entidades)).join('\n\n').split('\n'),
    ...(snap.entidades.length > 0 ? ['', '<b>Bancos</b>', ...snap.entidades.map(resumenEntidad)] : []),
    ...(ingresos.length > 0 ? ['', '<b>Ingresos esperados</b>', ...ingresos.map((i) => resumenIngreso(i, snap))] : []),
  ].join('\n');
}

export { loadIngresos, loadSnapshot };
