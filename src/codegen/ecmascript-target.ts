/** Objetivos explícitos de sintaxis del emisor compatible. No seleccionan
 * librerías globales, polyfills ni un backend de módulos diferente. */
export type EcmaTarget = 'es2020' | 'es2021' | 'es2022';

export function isEcmaTarget(value: unknown): value is EcmaTarget {
  return value === 'es2020' || value === 'es2021' || value === 'es2022';
}

/** undefined conserva el contrato histórico del emisor moderno. */
export function validateEcmaTarget(value: unknown): asserts value is EcmaTarget | undefined {
  if (value !== undefined && !isEcmaTarget(value)) {
    throw new RangeError('Target ECMAScript no válido: se admite es2020, es2021 o es2022');
  }
}
