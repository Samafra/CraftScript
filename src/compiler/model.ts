import type { CraftType, FunctionType } from '../checker/types.js';
import type { AliasOccurrence, ExportedSymbol } from '../checker/checker.js';
import type { RawSourceMap } from '../codegen/sourcemap.js';
import type { Expression, Program, VarDeclStmt, DestructureDeclStmt, ForInStmt, StructField, Param, ArrowParam, FnDeclStmt, DeclareFnStmt, Position } from '../parser/ast.js';

/** Resultado sintáctico; aún no garantiza la validez semántica. */
export interface ParsedSource {
  ast: Program;
  postfixEnds: Map<Expression, Position>;
}

export interface CompiledModule extends ParsedSource {
  filePath: string;
  jsCode: string;
  sourceMap: RawSourceMap;
  exports: Map<string, ExportedSymbol>;
  nodeTypes: Map<Expression, CraftType>;
  fieldTypes: Map<StructField, CraftType>;
  parameterTypes: Map<Param | ArrowParam, CraftType>;
  functionTypes: Map<FnDeclStmt | DeclareFnStmt, FunctionType>;
  declarationTypes: Map<VarDeclStmt | DestructureDeclStmt | ForInStmt, CraftType>;
  aliasOccurrences: AliasOccurrence[];
}

export interface CompiledProject {
  entryPath: string;
  commonRoot: string;
  modules: Map<string, CompiledModule>;
}


/**
 * Transformación para integradores: resultado de entrada y archivos CSC de
 * los que depende (directos/transitivos, sin la propia entrada).
 * La política de comprobación del perfil nativo sigue siendo obligatoria.
 */
export interface TransformedModule {
  filePath: string;
  code: string;
  map: RawSourceMap;
  dependencies: string[];
}
