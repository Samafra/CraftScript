// Compara la estructura sintáctica sin las posiciones que cambia el formateo.
const locations = new Set(['start', 'end', 'line', 'column', 'endLine', 'endColumn']);
export function normalizeEcmaAst(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeEcmaAst);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !locations.has(key))
      .map(([key, child]) => [key, normalizeEcmaAst(child)]));
  }
  return value;
}
