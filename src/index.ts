// API ESM pública: importar el paquete no ejecuta el CLI ni el LSP.
export { createCompiler, compileProject, CompilerProfileError } from './compiler.js';
export type {
  Compiler, CompilerOptions, CompilerProfile, CompilerHost,
  ParsedSource, CompiledModule, CompiledProject,
} from './compiler.js';
export { CraftError } from './utils/errors.js';
export { formatCraftScript } from './formatter/formatter.js';
export type { RawSourceMap } from './codegen/sourcemap.js';
export type { Program, Position, Expression } from './parser/ast.js';
export type { CraftType } from './checker/types.js';
