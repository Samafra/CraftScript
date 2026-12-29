import { fileURLToPath } from 'node:url';

/** Contratos originales, deliberadamente parciales. No se copian las
 * bibliotecas de TypeScript ni se afirma implementar toda ES/DOM/Node. */
const libraries = {
  'es-core': `declare function parseInt(text: string, radix?: number): number;
declare function parseFloat(text: string): number;
declare function isNaN(value: number): boolean;
declare function isFinite(value: number): boolean;
declare const NaN: number;
declare const Infinity: number;
declare namespace Math {
  export const PI: number;
  export function abs(x: number): number;
  export function floor(x: number): number;
  export function ceil(x: number): number;
  export function round(x: number): number;
  export function sqrt(x: number): number;
  export function pow(x: number, y: number): number;
  export function max(...values: number[]): number;
  export function min(...values: number[]): number;
}
declare namespace JSON {
  export function parse(text: string): any;
  export function stringify(value: any): string | undefined;
}
`,
} as const;

export type CompatibleLibrary = keyof typeof libraries;
export function isCompatibleLibrary(name: string): name is CompatibleLibrary {
  return Object.hasOwn(libraries,name);
}

/** Identidad estable de los contratos incorporados (no son archivos
 * externos ni se leen del host). Conserva rangos y un nombre diagnóstico. */
export function compatibleLibrarySource(name: CompatibleLibrary): {filePath:string;source:string} {
  if(!isCompatibleLibrary(name)) throw new TypeError('Biblioteca compatible desconocida: '+name);
  return {filePath:fileURLToPath(new URL('./libraries/'+name+'.d.ts',import.meta.url)),source:libraries[name]};
}
