/**
 * Configuración de cuentas y entidades v2: lógica PURA (sin IO).
 *
 * Convierte lo que pide el agente en entidades y cuentas válidas, las valida
 * contra lo ya configurado (validateConfig) y genera el resumen que ve el
 * usuario. El resumen sale de lo que se va a guardar, no de lo que el modelo
 * cree haber hecho: si interpretó mal, se ve en ese mismo mensaje.
 */
import { escapeHtml } from '../format';
import { normalizeAlias } from './aliases';
import { aliasConNumero, cuentaSchema, entidadSchema, esDeuda, validateConfig } from './model';
import type { Cuenta, EntidadBancaria } from './model';
import { formatCents, toCents } from './money';

export interface ConfigSnapshot {
  cuentas: Cuenta[];
  entidades: EntidadBancaria[];
}

export type Plan<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const unique = (xs: ReadonlyArray<string>): string[] => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

export function slugify(text: string): string {
  const s = normalizeAlias(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'cuenta';
}

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Error si algún alias nuevo trae un número de cuenta; null si todos sirven. */
function errorAlias(nuevos: ReadonlyArray<string>): string | null {
  const malos = nuevos.filter(aliasConNumero);
  return malos.length > 0
    ? `No guardo números de cuenta, tarjeta o préstamo como alias (${malos.length === 1 ? 'uno' : malos.length} rechazado${malos.length === 1 ? '' : 's'}). Para reconocer una tarjeta usa sus últimos 4 dígitos como terminación.`
    : null;
}

const zodErrors = (issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string[] =>
  issues.map((i) => `${i.path.map(String).join('.') || 'dato'}: ${i.message}`);

/** Entidad por id, nombre o alias (normalizados). */
export function findEntidad(ref: string, entidades: ReadonlyArray<EntidadBancaria>): EntidadBancaria | undefined {
  const key = normalizeAlias(ref);
  return entidades.find(
    (e) => e.id === key || normalizeAlias(e.nombre) === key || e.alias.some((a) => normalizeAlias(a) === key),
  );
}

/** Cuenta por id, nombre, alias o terminación de 4 dígitos. */
export function findCuenta(ref: string, cuentas: ReadonlyArray<Cuenta>): Cuenta | undefined {
  const raw = ref.trim().replace(/^[•*x]+/i, '');
  if (/^\d{4}$/.test(raw)) return cuentas.find((c) => c.terminaciones.includes(raw));
  const key = normalizeAlias(ref);
  return cuentas.find(
    (c) => c.id === key || normalizeAlias(c.nombre) === key || c.alias.some((a) => normalizeAlias(a) === key),
  );
}

// ── Entidades ──────────────────────────────────────────────────────────────

export interface EntidadInput {
  /** Nombre o alias de una entidad existente, o el nombre de una nueva. */
  nombre: string;
  agregarAlias: string[];
}

export function planEntidad(
  input: EntidadInput,
  snap: ConfigSnapshot,
): Plan<{ antes: EntidadBancaria | null; despues: EntidadBancaria }> {
  const malAlias = errorAlias(input.agregarAlias);
  if (malAlias) return { ok: false, errors: [malAlias] };
  const antes = findEntidad(input.nombre, snap.entidades) ?? null;
  const despues: EntidadBancaria = antes
    ? { ...antes, alias: unique([...antes.alias, ...input.agregarAlias]) }
    : {
        id: uniqueId(slugify(input.nombre), new Set(snap.entidades.map((e) => e.id))),
        nombre: input.nombre.trim(),
        alias: unique([input.nombre, ...input.agregarAlias]),
      };

  const parsed = entidadSchema.safeParse(despues);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error.issues) };
  const otras = snap.entidades.filter((e) => e.id !== despues.id);
  const { errors } = validateConfig(snap.cuentas, [...otras, despues]);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { antes, despues } };
}

// ── Cuentas ────────────────────────────────────────────────────────────────

/** Datos de crédito tal como los da el usuario (quetzales y porcentaje). */
export interface CreditoInput {
  diaCorte: number | null;
  diaPago: number | null;
  /** Límite en quetzales. */
  limite: number | null;
  /** Tasa en porcentaje (3.5 = 3,5 %). Opcional. */
  tasaInteres: number | null;
  periodoTasa: 'mensual' | 'anual' | null;
}

/** Datos propios de un préstamo (el día de pago y la tasa se comparten con CreditoInput). */
export interface PrestamoInput {
  /** Cuota mensual en quetzales. */
  cuotaMensual: number | null;
  /** Número total de cuotas. */
  plazoCuotas: number | null;
  /** yyyy-mm-dd de la última cuota. */
  vence: string | null;
}

export interface CrearCuentaInput extends CreditoInput, PrestamoInput {
  nombre: string;
  tipo: Cuenta['tipo'];
  /** Nombre o alias del banco; si no existe, se crea la entidad. null en efectivo. */
  entidad: string | null;
  alias: string[];
  terminaciones: string[];
  /** Saldo actual en quetzales; en crédito o préstamo, la DEUDA actual como número positivo. */
  saldoActual: number | null;
}

const tasaToBps = (tasa: number): number => Math.round(tasa * 100);

/** En tarjetas y préstamos el saldo es la deuda en negativo. */
function semilla(tipo: Cuenta['tipo'], saldoActual: number): number {
  return esDeuda({ tipo }) ? -toCents(Math.abs(saldoActual)) : toCents(saldoActual);
}

const tocaPrestamo = (i: PrestamoInput): boolean => [i.cuotaMensual, i.plazoCuotas, i.vence].some((v) => v !== null);

/** Combina los datos de préstamo existentes con lo que pide el usuario. */
function datosPrestamo(
  antes: Cuenta['prestamo'],
  input: PrestamoInput & Pick<CreditoInput, 'diaPago' | 'tasaInteres' | 'periodoTasa'>,
): NonNullable<Cuenta['prestamo']> {
  return {
    ...(antes ?? {}),
    ...(input.cuotaMensual !== null ? { cuotaCentavos: toCents(input.cuotaMensual) } : {}),
    ...(input.diaPago !== null ? { diaPago: input.diaPago } : {}),
    ...(input.plazoCuotas !== null ? { plazoCuotas: input.plazoCuotas } : {}),
    ...(input.vence !== null ? { vence: input.vence } : {}),
    ...(input.tasaInteres !== null
      ? { interes: { tasaBps: tasaToBps(input.tasaInteres), periodo: input.periodoTasa ?? antes?.interes?.periodo ?? 'anual' } }
      : {}),
  };
}

/**
 * `now` (ISO) es el instante del alta o del ajuste: se guarda como asOfAt para
 * que lo registrado después ese mismo día cuente en el saldo (balance.ts).
 */
export function planCrearCuenta(
  input: CrearCuentaInput,
  snap: ConfigSnapshot,
  today: string,
  now?: string,
): Plan<{ cuenta: Cuenta; entidadNueva: EntidadBancaria | null }> {
  const errors: string[] = [];
  const malAlias = errorAlias(input.alias);
  if (malAlias) errors.push(malAlias);

  let entidadId: string | null = null;
  let entidadNueva: EntidadBancaria | null = null;
  if (input.entidad && input.tipo !== 'efectivo') {
    const existente = findEntidad(input.entidad, snap.entidades);
    if (existente) entidadId = existente.id;
    else {
      entidadNueva = {
        id: uniqueId(slugify(input.entidad), new Set(snap.entidades.map((e) => e.id))),
        nombre: input.entidad.trim(),
        alias: unique([input.entidad]),
      };
      entidadId = entidadNueva.id;
    }
  }

  if (input.tipo !== 'credito' && (input.diaCorte !== null || input.limite !== null)) {
    errors.push('Solo las tarjetas de crédito tienen día de corte y límite.');
  }
  if (input.tipo !== 'prestamo' && tocaPrestamo(input)) {
    errors.push('Solo los préstamos tienen cuota, plazo y vencimiento.');
  }
  if (!['credito', 'prestamo'].includes(input.tipo) && (input.diaPago !== null || input.tasaInteres !== null)) {
    errors.push('El día de pago y la tasa solo aplican a tarjetas de crédito y préstamos.');
  }

  let credito: Cuenta['credito'];
  if (input.tipo === 'credito') {
    if (input.diaCorte === null) errors.push('Falta el día de corte de la tarjeta.');
    if (input.diaPago === null) errors.push('Falta el día de pago de la tarjeta.');
    if (input.limite === null) errors.push('Falta el límite de la tarjeta.');
    if (errors.length === 0) {
      credito = {
        limiteCentavos: toCents(input.limite!),
        diaCorte: input.diaCorte!,
        diaPago: input.diaPago!,
        ajustePago: 'siguiente_habil',
        diasAviso: [5, 2, 0],
        ...(input.tasaInteres !== null
          ? { interes: { tasaBps: tasaToBps(input.tasaInteres), periodo: input.periodoTasa ?? 'mensual' } }
          : {}),
      };
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const cuenta: Cuenta = {
    id: uniqueId(slugify(input.nombre), new Set(snap.cuentas.map((c) => c.id))),
    nombre: input.nombre.trim(),
    tipo: input.tipo,
    entidadId,
    terminaciones: unique(input.terminaciones),
    alias: unique(input.alias),
    semillaCentavos: input.saldoActual === null ? 0 : semilla(input.tipo, input.saldoActual),
    asOf: today,
    ...(now ? { asOfAt: now } : {}),
    estimada: input.saldoActual === null,
    activa: true,
    ...(credito ? { credito } : {}),
    ...(input.tipo === 'prestamo' ? { prestamo: datosPrestamo(undefined, input) } : {}),
  };

  const parsed = cuentaSchema.safeParse(cuenta);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error.issues) };
  const entidades = entidadNueva ? [...snap.entidades, entidadNueva] : snap.entidades;
  const v = validateConfig([...snap.cuentas, cuenta], entidades);
  return v.errors.length > 0 ? { ok: false, errors: v.errors } : { ok: true, value: { cuenta, entidadNueva } };
}

export interface EditarCuentaInput extends CreditoInput, PrestamoInput {
  /** id, nombre, alias o terminación de la cuenta a editar. */
  cuenta: string;
  nuevoNombre: string | null;
  agregarAlias: string[];
  quitarAlias: string[];
  agregarTerminaciones: string[];
  quitarTerminaciones: string[];
  saldoActual: number | null;
  activa: boolean | null;
  /** Cambio de tipo entre cuentas que no son tarjeta (p. ej. banco → préstamo). */
  nuevoTipo: Cuenta['tipo'] | null;
}

export function planEditarCuenta(
  input: EditarCuentaInput,
  snap: ConfigSnapshot,
  today: string,
  now?: string,
): Plan<{ antes: Cuenta; despues: Cuenta }> {
  const antes = findCuenta(input.cuenta, snap.cuentas);
  if (!antes) {
    const disponibles = snap.cuentas.map((c) => c.nombre).join(', ') || 'ninguna';
    return { ok: false, errors: [`No encontré la cuenta "${input.cuenta}". Cuentas configuradas: ${disponibles}.`] };
  }

  const malAlias = errorAlias(input.agregarAlias);
  if (malAlias) return { ok: false, errors: [malAlias] };
  const tipo = input.nuevoTipo ?? antes.tipo;
  if (tipo !== antes.tipo && (tipo === 'credito' || antes.tipo === 'credito')) {
    return {
      ok: false,
      errors: [`No puedo convertir "${antes.nombre}" de ${antes.tipo} a ${tipo}: una tarjeta se crea o se cierra, no se convierte.`],
    };
  }
  const tocaCredito = [input.diaCorte, input.diaPago, input.limite, input.tasaInteres].some((v) => v !== null);
  if ((input.diaCorte !== null || input.limite !== null) && tipo !== 'credito') {
    return { ok: false, errors: [`"${antes.nombre}" no es una tarjeta de crédito: no tiene corte ni límite.`] };
  }
  if (tocaCredito && tipo !== 'credito' && tipo !== 'prestamo') {
    return { ok: false, errors: [`"${antes.nombre}" no es tarjeta ni préstamo: no tiene día de pago ni tasa.`] };
  }
  if (tocaPrestamo(input) && tipo !== 'prestamo') {
    return { ok: false, errors: [`"${antes.nombre}" no es un préstamo: no tiene cuota, plazo ni vencimiento.`] };
  }

  // Al pasar de cuenta líquida a deuda (o al revés) sin saldo nuevo, la semilla
  // cambia de signo: un préstamo guardado como "banco" con su deuda en positivo
  // queda como deuda en negativo.
  const cambiaSigno = esDeuda(antes) !== esDeuda({ tipo });
  const nuevaSemilla =
    input.saldoActual !== null
      ? // asOfAt se reemplaza siempre: uno viejo de otro ajuste haría contar dos veces lo de hoy.
        { semillaCentavos: semilla(tipo, input.saldoActual), asOf: today, asOfAt: now, estimada: false }
      : cambiaSigno
        ? { semillaCentavos: esDeuda({ tipo }) ? -Math.abs(antes.semillaCentavos) : Math.abs(antes.semillaCentavos) }
        : {};

  const quitarAlias = new Set(input.quitarAlias.map(normalizeAlias));
  const quitarTerm = new Set(input.quitarTerminaciones.map((t) => t.trim()));
  const despues: Cuenta = {
    ...antes,
    nombre: input.nuevoNombre?.trim() || antes.nombre,
    alias: unique([...antes.alias, ...input.agregarAlias]).filter((a) => !quitarAlias.has(normalizeAlias(a))),
    terminaciones: unique([...antes.terminaciones, ...input.agregarTerminaciones]).filter((t) => !quitarTerm.has(t)),
    tipo,
    activa: input.activa ?? antes.activa,
    ...nuevaSemilla,
  };
  if (tipo === 'prestamo') {
    despues.prestamo = datosPrestamo(antes.prestamo, input);
  } else {
    delete despues.prestamo;
  }
  if (antes.credito && tocaCredito) {
    despues.credito = {
      ...antes.credito,
      ...(input.diaCorte !== null ? { diaCorte: input.diaCorte } : {}),
      ...(input.diaPago !== null ? { diaPago: input.diaPago } : {}),
      ...(input.limite !== null ? { limiteCentavos: toCents(input.limite) } : {}),
      ...(input.tasaInteres !== null
        ? {
            interes: {
              tasaBps: tasaToBps(input.tasaInteres),
              periodo: input.periodoTasa ?? antes.credito.interes?.periodo ?? 'mensual',
            },
          }
        : {}),
    };
  }

  const parsed = cuentaSchema.safeParse(despues);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error.issues) };
  const otras = snap.cuentas.filter((c) => c.id !== despues.id);
  const v = validateConfig([...otras, despues], snap.entidades);
  return v.errors.length > 0 ? { ok: false, errors: v.errors } : { ok: true, value: { antes, despues } };
}

// ── Resúmenes (HTML de Telegram, valores escapados) ────────────────────────

const ICONO: Record<Cuenta['tipo'], string> = { banco: '🏦', credito: '💳', efectivo: '💵', billetera: '📱', prestamo: '🧾' };
const TIPO: Record<Cuenta['tipo'], string> = {
  banco: 'banco',
  credito: 'crédito',
  efectivo: 'efectivo',
  billetera: 'billetera',
  prestamo: 'préstamo',
};

export function resumenEntidad(e: EntidadBancaria): string {
  return `🏛️ <b>${escapeHtml(e.nombre)}</b> · alias: ${escapeHtml(e.alias.join(', ') || '—')}`;
}

export function resumenCuenta(c: Cuenta, entidades: ReadonlyArray<EntidadBancaria>): string {
  const entidad = c.entidadId ? entidades.find((e) => e.id === c.entidadId) : undefined;
  const cabecera = [
    `${ICONO[c.tipo]} <b>${escapeHtml(c.nombre)}</b>`,
    TIPO[c.tipo],
    ...(entidad ? [escapeHtml(entidad.nombre)] : []),
    ...(c.terminaciones.length > 0 ? [c.terminaciones.map((t) => `••${t}`).join(', ')] : []),
    ...(c.activa ? [] : ['(cerrada)']),
  ].join(' · ');

  const lineas = [cabecera];
  if (c.credito) {
    const interes = c.credito.interes
      ? ` · interés ${c.credito.interes.tasaBps / 100}% ${c.credito.interes.periodo}`
      : '';
    lineas.push(
      `Corte ${c.credito.diaCorte} · pago ${c.credito.diaPago} · límite ${formatCents(c.credito.limiteCentavos)}${interes}`,
    );
    lineas.push(`Deuda: ${formatCents(Math.max(0, -c.semillaCentavos))}${c.estimada ? ' (sin dato aún)' : ''}`);
  } else if (c.tipo === 'prestamo') {
    const p = c.prestamo ?? {};
    const datos = [
      ...(p.cuotaCentavos ? [`cuota ${formatCents(p.cuotaCentavos)}`] : []),
      ...(p.diaPago ? [`pago el ${p.diaPago}`] : []),
      ...(p.interes ? [`interés ${p.interes.tasaBps / 100}% ${p.interes.periodo}`] : []),
      ...(p.plazoCuotas ? [`${p.plazoCuotas} cuotas`] : []),
      ...(p.vence ? [`vence ${p.vence}`] : []),
    ];
    if (datos.length > 0) lineas.push(datos.join(' · '));
    lineas.push(`Deuda: ${formatCents(Math.max(0, -c.semillaCentavos))}${c.estimada ? ' (sin dato aún)' : ''}`);
  } else {
    lineas.push(`Saldo: ${formatCents(c.semillaCentavos)}${c.estimada ? ' (sin dato aún)' : ''}`);
  }
  if (c.alias.length > 0) lineas.push(`Alias: ${escapeHtml(c.alias.join(', '))}`);
  return lineas.join('\n');
}
