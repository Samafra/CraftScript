import { resolve } from 'node:path';
import { Lexer } from '../lexer/lexer.js';
import { TokenType, type Token } from '../lexer/token.js';
import { CraftError } from '../utils/errors.js';
import { readProfile, type CompilerProfile } from './config.js';

/** Token público de análisis léxico, sin garantía de validez sintáctica. */
export interface ScannedToken extends Token {
  /** Texto exacto del archivo de entrada (incluye escapes originales). */
  raw: string;
  /** Rango UTF-16 de base 0, inicio incluido y fin excluido. */
  start: number;
  end: number;
  /** Posiciones de base 1; fin exclusivo incluso para EOF. */
  endLine: number;
  endColumn: number;
  /** Hay un terminador de línea entre el token previo y este (incluida trivia). */
  lineBreakBefore: boolean;
}

/**
 * Analiza únicamente lexemas no contextuales, sin host, parser ni checker.
 * Para seleccionar objetivos regexp/plantilla/tipo usa createContextualScanner.
 * A diferencia de createCompiler, permite ejercitar el scanner compatible
 * experimental antes de que su compilador esté habilitado.
 */
export function scanSource(
  source: string,
  filePath: string,
  profile: CompilerProfile = 'native'
): ScannedToken[] {
  const path = resolve(filePath);
  const selected = readProfile(profile, path);
  try {
    const lexer = new Lexer(source, 1, 1, true, selected);
    const tokens = lexer.tokenize();
    const spans = lexer.sourceSpans.filter(span => span.type !== 'comment');
    let previousEndLine = 1;
    return tokens.map((token, index) => {
      const span = token.type === TokenType.EOF
        ? { start: source.length, end: source.length }
        : spans[index];
      const result: ScannedToken = {
        ...token,
        raw: source.slice(span.start, span.end),
        start: span.start,
        end: span.end,
        endLine: token.endLine ?? token.line,
        endColumn: token.endColumn ?? token.column,
        lineBreakBefore: token.line > previousEndLine,
      };
      previousEndLine = result.endLine;
      return result;
    });
  } catch (error) {
    if (error instanceof CraftError && !error.filePath) error.filePath = path;
    throw error;
  }
}
