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
declare namespace Number {
  export function isFinite(value: unknown): boolean;
  export function isInteger(value: unknown): boolean;
  export function isNaN(value: unknown): boolean;
}
declare namespace Object {
  export function keys(value: object): string[];
  export function is(a: unknown, b: unknown): boolean;
}
declare namespace Array {
  export function isArray(value: unknown): value is unknown[];
}
declare class Error {
  constructor(message?: string);
  name: string;
  message: string;
}
declare class Date {
  constructor();
  constructor(value: number | string);
  getTime(): number;
  toISOString(): string;
  static now(): number;
}
`,
  'es-collections': `declare class Map<K, V> {
  constructor();
  readonly size: number;
  get(key: K): V | undefined;
  has(key: K): boolean;
  set(key: K, value: V): this;
  delete(key: K): boolean;
  clear(): void;
}
declare class Set<T> {
  constructor();
  readonly size: number;
  has(value: T): boolean;
  add(value: T): this;
  delete(value: T): boolean;
  clear(): void;
}
`,
  'es-async': `interface PromiseLike<T> {
  then<U>(fulfilled: (value: T) => U): PromiseLike<U>;
}
declare class Promise<T> {
  constructor(executor: (resolve: (value: T) => void, reject: (reason: unknown) => void) => void);
  then<U>(fulfilled: (value: T) => U): Promise<U>;
  catch<U>(rejected: (reason: unknown) => U): Promise<T | U>;
  static resolve<T>(value: T): Promise<T>;
  static reject<T = never>(reason: unknown): Promise<T>;
}
`,
  'host': `interface Console {
  log(...values: unknown[]): void;
  info(...values: unknown[]): void;
  warn(...values: unknown[]): void;
  error(...values: unknown[]): void;
}
declare const console: Console;
`,
  'dom': `interface Event {
  readonly type: string;
  preventDefault(): void;
}
interface Element {
  readonly tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: Event) => void): void;
}
interface Document {
  title: string;
  querySelector(selector: string): Element | null;
  getElementById(id: string): Element | null;
  createElement(tag: string): Element;
}
interface Location {
  href: string;
  readonly pathname: string;
}
declare const document: Document;
declare const location: Location;
interface Response {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  json(): Promise<any>;
}
interface RequestInit { method?: string; body?: string; }
declare function fetch(input: string, init?: RequestInit): Promise<Response>;
`,
  'node': `interface NodeProcess {
  readonly argv: string[];
  readonly env: { [key: string]: string | undefined };
  cwd(): string;
  exit(code?: number): never;
}
declare const process: NodeProcess;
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

/** Dependencias explícitas, sin duplicar la declaración compartida console. */
export function expandCompatibleLibraries(names:readonly CompatibleLibrary[]):readonly CompatibleLibrary[] {
  const selected=new Set<CompatibleLibrary>();
  for(const name of names) {
    if(!isCompatibleLibrary(name))throw new TypeError('Biblioteca compatible desconocida: '+name);
    if(name==='dom'){selected.add('host');selected.add('es-async');}
    if(name==='node')selected.add('host');
    selected.add(name);
  }
  return Object.freeze([...selected]);
}

const nodeModules={
  'path': `export function join(...parts: string[]): string;
export function resolve(...parts: string[]): string;
export function dirname(path: string): string;
export function basename(path: string, suffix?: string): string;
export function extname(path: string): string;
export function isAbsolute(path: string): boolean;
export const sep: string;
declare const path: { join: typeof join; resolve: typeof resolve; dirname: typeof dirname; basename: typeof basename; extname: typeof extname; isAbsolute: typeof isAbsolute; readonly sep: string };
export { path as default };
`,
  'fs': `type TextEncoding = "utf8" | "utf-8" | "ascii" | "latin1" | "binary" | "base64" | "base64url" | "hex" | "utf16le" | "utf-16le" | "ucs2" | "ucs-2";
export function existsSync(path: string): boolean;
export function readFileSync(path: string, encoding: TextEncoding): string;
export function writeFileSync(path: string, data: string, encoding?: TextEncoding): void;
declare const fs: { existsSync: typeof existsSync; readFileSync: typeof readFileSync; writeFileSync: typeof writeFileSync };
export { fs as default };
`,
  'os': `export function tmpdir(): string;
export function homedir(): string;
export function hostname(): string;
export function platform(): string;
declare const os: { tmpdir: typeof tmpdir; homedir: typeof homedir; hostname: typeof hostname; platform: typeof platform };
export { os as default };
`,
} as const;

/** Solo contratos de módulos explícitamente cubiertos, no se inventan
 * firmas de otros módulos o subrutas de Node. */
export function compatibleNodeModule(specifier:string):{filePath:string;source:string}|undefined {
  const name=specifier.startsWith('node:')?specifier.slice(5):specifier;
  if(!Object.hasOwn(nodeModules,name))return;
  return {filePath:fileURLToPath(new URL('./libraries/node-'+name+'.d.mts',import.meta.url)),source:nodeModules[name as keyof typeof nodeModules]};
}
