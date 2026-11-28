import { describe, expect, it } from 'vitest';
import {
  LEAKED_TOOL_CALL_REPLY,
  hasLeakedToolCall,
  needsNoWriteDisclaimer,
  replyAfterLeak,
  stripLeakedToolCall,
} from '../src/lib/ai/agent';

// Forma real del incidente 28-nov (recortada; datos de la cuenta ficticios).
const MINIMAX =
  ']<]minimax[>[<invoke name="editar_cuenta">]<]minimax[>[<cuenta>cuenta-x]<]minimax[>[</cuenta>]<]minimax[>[<saldoActual>100.5]<]minimax[>[</saldoActual>]<]minimax[>[</invoke>';

describe('llamada a herramienta filtrada como texto (incidente 28-nov)', () => {
  it('detecta el formato nativo de MiniMax', () => {
    expect(hasLeakedToolCall(MINIMAX)).toBe(true);
  });

  it('detecta otros formatos comunes de tool call escritos como texto', () => {
    expect(hasLeakedToolCall('<invoke name="registrar_movimientos">')).toBe(true);
    expect(hasLeakedToolCall('<tool_call>{"name":"x"}</tool_call>')).toBe(true);
    expect(hasLeakedToolCall('<minimax:tool_call>')).toBe(true);
    expect(hasLeakedToolCall('<function_calls>')).toBe(true);
  });

  it('ignora la llamada si solo aparece dentro del <think>', () => {
    expect(hasLeakedToolCall('<think>uso <invoke name="x"></think>Listo, tu saldo es Q100.')).toBe(false);
  });

  it('no confunde respuestas normales', () => {
    expect(hasLeakedToolCall('✅ Cuenta actualizada. Tu saldo quedó en Q1,000.')).toBe(false);
    expect(hasLeakedToolCall('Invoca a tu banco si no cuadra; el nombre de la cuenta es BI.')).toBe(false);
  });

  it('corta desde la primera marca y conserva lo escrito antes', () => {
    expect(stripLeakedToolCall(MINIMAX)).toBe('');
    expect(stripLeakedToolCall(`Va, lo ajusto.\n${MINIMAX}`)).toBe('Va, lo ajusto.');
    expect(stripLeakedToolCall('Texto normal.')).toBe('Texto normal.');
  });

  it('si filtró y nada se escribió en el turno: responde la verdad, nunca el marcado', () => {
    expect(replyAfterLeak('', true, false)).toBe(LEAKED_TOOL_CALL_REPLY);
    expect(replyAfterLeak('Va, lo ajusto.', true, false)).toBe(LEAKED_TOOL_CALL_REPLY);
  });

  it('si el reintento sí ejecutó la herramienta, conserva su respuesta', () => {
    expect(replyAfterLeak('✅ Cuenta actualizada.', false, true)).toBe('✅ Cuenta actualizada.');
    expect(replyAfterLeak('✅ Cuenta actualizada.', true, true)).toBe('✅ Cuenta actualizada.');
  });

  it('la respuesta de falla no dispara el segundo aviso de "no guardé nada"', () => {
    expect(needsNoWriteDisclaimer(false, LEAKED_TOOL_CALL_REPLY)).toBe(false);
  });
});
