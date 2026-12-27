import { resolve } from 'node:path';
import { createCompatibleCompiler } from './compiler/compatible.js';
import { createCompatibleProjectHost, type CompatibleCompilerHost } from './compiler/compatible-host.js';
import { loadProjectConfig } from './compiler/config.js';
import { canonicalSourcePath, nodeCompilerHost } from './compiler/host.js';

/** Estado de una validación, incluso si termina con error. No contiene
 * resultados de tipos ni conserva ASTs entre operaciones. */
export interface CompatibleValidation {
  readonly observed: Set<string>;
  readonly sources: Map<string, string>;
}

/** El enlace es estático y no emite ni ejecuta código. Los accesos al host
 * incluyen módulos ausentes; checkModule incluye los buffers sin guardar. */
export function checkCompatibleDocument(path: string, overrides: ReadonlyMap<string, string>,
  state: CompatibleValidation): void {
  const host: CompatibleCompilerHost = {
    canonicalPath(filePath) {
      const physical = canonicalSourcePath(filePath);
      state.observed.add(resolve(filePath));
      state.observed.add(physical);
      return physical;
    },
    fileExists(filePath) {
      state.observed.add(resolve(filePath));
      return nodeCompilerHost.fileExists(filePath);
    },
    readFile(filePath) {
      state.observed.add(resolve(filePath));
      const text = nodeCompilerHost.readFile(filePath);
      state.sources.set(filePath, text);
      return text;
    },
    checkModule(filePath) {
      state.observed.add(resolve(filePath));
      const text = overrides.get(filePath);
      if (text !== undefined) state.sources.set(filePath, text);
    },
  };
  const { target } = loadProjectConfig(path, { host });
  createCompatibleCompiler({ target, host: createCompatibleProjectHost(path, { host, target }) })
    .checkProject(path, overrides);
}

interface Position { line: number; character: number }
export interface EditorRange { start: Position; end: Position }

/** ECMAScript cuenta LS/PS como terminadores de línea, LSP/VS Code no.
 * Traducir primero a un offset UTF-16 y después a posiciones de editor.
 * Acotar también EOF/columnas fuera del texto; no dividir un surrogate pair. */
export function compatibleDiagnosticRange(text: string, line: number, column: number): EditorRange {
  let offset = 0;
  let currentLine = 1;
  const ecmaBreak = /\r\n|[\r\n\u2028\u2029]/g;
  while (currentLine < line) {
    const next = ecmaBreak.exec(text);
    if (!next) { offset = text.length; break; }
    offset = next.index + next[0].length;
    currentLine++;
  }
  const next = currentLine === line ? ecmaBreak.exec(text) : null;
  const lineEnd = next?.index ?? text.length;
  offset = Math.min(lineEnd, offset + Math.max(0, column - 1));
  // En LSP el índice se expresa en unidades UTF-16 (no code points).
  const isLow = (n: number) => n >= 0xdc00 && n <= 0xdfff;
  const isHigh = (n: number) => n >= 0xd800 && n <= 0xdbff;
  if (offset > 0 && isLow(text.charCodeAt(offset)) && isHigh(text.charCodeAt(offset - 1))) offset--;
  const start = offset;
  const token = /^[\p{ID_Continue}$_\u200c\u200d]+/u.exec(text.slice(start, lineEnd))?.[0];
  const width = token?.length ?? (start < lineEnd ? (text.codePointAt(start)! > 0xffff ? 2 : 1) : 0);
  const position = (index: number): Position => {
    const breaks = /\r\n|[\r\n]/g;
    let last = 0, line = 0;
    for (let match = breaks.exec(text); match && match.index + match[0].length <= index; match = breaks.exec(text)) {
      last = match.index + match[0].length;
      line++;
    }
    return { line, character: index - last };
  };
  return { start: position(start), end: position(start + width) };
}
