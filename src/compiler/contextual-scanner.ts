import { resolve } from 'node:path';
import { Lexer, type LexerCursor } from '../lexer/lexer.js';
import { TokenType } from '../lexer/token.js';
import type { EcmaLexicalGoal } from '../lexer/ecmascript.js';
import { CraftError } from '../utils/errors.js';
import type { ScannedToken } from './scan.js';

export type { EcmaLexicalGoal } from '../lexer/ecmascript.js';

/**
 * Marca opaca relativa a una instancia. Solo sirve para retroceder a un
 * límite de token que esa misma instancia haya guardado.
 */
export interface ScannerCheckpoint {
  readonly offset: number;
}

export interface ContextualScanner {
  /** Consumir un token; el objetivo por defecto reconoce división. */
  next(goal?: EcmaLexicalGoal): ScannedToken;
  /** Consultar un token sin cambiar cursor, objetivo ni información de ASI. */
  peek(goal?: EcmaLexicalGoal): ScannedToken;
  /** Guardar posición de cursor, incluidas las coordenadas y trivia pendiente. */
  checkpoint(): ScannerCheckpoint;
  /** Restaurar una marca propia; una marca de otro scanner se rechaza. */
  restore(checkpoint: ScannerCheckpoint): void;
}

interface State {
  cursor: LexerCursor;
  previousEndLine: number;
}

/**
 * Scanner incremental ECMAScript experimental, independiente del parser
 * nativo. El llamante elige el objetivo léxico (no heurísticas por el token
 * anterior); no consulta archivos ni valida tipos o programas completos.
 */
export function createContextualScanner(source: string, filePath: string): ContextualScanner {
  const path = resolve(filePath);
  const lexer = new Lexer(source, 1, 1, false, 'compatible');
  const checkpoints = new WeakMap<ScannerCheckpoint, State>();
  let previousEndLine = 1;

  function state(): State {
    return { cursor: lexer.cursor(), previousEndLine };
  }

  function restoreState(saved: State): void {
    lexer.restoreCursor(saved.cursor);
    previousEndLine = saved.previousEndLine;
  }

  function next(goal: EcmaLexicalGoal = 'normal'): ScannedToken {
    if (goal !== 'normal' && goal !== 'regexp' && goal !== 'template-tail' && goal !== 'type-close' && goal !== 'type-open') {
      throw new RangeError('Objetivo léxico no válido: ' + String(goal));
    }
    const before = state();
    try {
      const { token, start, end } = lexer.readContextual(goal);
      const result: ScannedToken = {
        ...token,
        raw: source.slice(start, end),
        start, end,
        endLine: token.endLine ?? token.line,
        endColumn: token.endColumn ?? token.column,
        lineBreakBefore: token.line > previousEndLine,
      };
      if (result.type !== TokenType.EOF) previousEndLine = result.endLine;
      return result;
    } catch (error) {
      // Un intento fallido no consume ni siquiera trivia; el futuro parser
      // puede probar otra producción con las coordenadas originales.
      restoreState(before);
      if (error instanceof CraftError && !error.filePath) error.filePath = path;
      throw error;
    }
  }

  return {
    next,
    peek(goal) {
      const before = state();
      try { return next(goal); } finally { restoreState(before); }
    },
    checkpoint() {
      const saved = state();
      const checkpoint = Object.freeze({ offset: saved.cursor.pos });
      checkpoints.set(checkpoint, saved);
      return checkpoint;
    },
    restore(checkpoint) {
      const saved = checkpoints.get(checkpoint);
      if (!saved) throw new RangeError('La marca no pertenece a este scanner');
      restoreState(saved);
    },
  };
}
