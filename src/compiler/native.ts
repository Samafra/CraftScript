import { basename } from 'node:path';
import { TypeChecker, type ImportResolver } from '../checker/checker.js';
import { Emitter, type ModuleImportTarget } from '../codegen/emitter.js';
import { Lexer } from '../lexer/lexer.js';
import { Parser } from '../parser/parser.js';
import { CraftError } from '../utils/errors.js';
import type { CompiledModule, ParsedSource } from './model.js';

/** El análisis sintáctico no lee archivos ni resuelve dependencias. */
export function parseNativeSource(source: string, filePath: string): ParsedSource {
  try {
    const parser = new Parser(new Lexer(source).tokenize());
    const ast = parser.parse();
    return { ast, postfixEnds: parser.postfixEnds };
  } catch (error) {
    if (error instanceof CraftError && !error.filePath) error.filePath = filePath;
    throw error;
  }
}

/** Pipeline nativo de un módulo; el grafo proporciona la resolución. */
export function compileNativeModule(
  source: string,
  absPath: string,
  resolveImport: ImportResolver,
  moduleImports: ModuleImportTarget
): CompiledModule {
  const { ast, postfixEnds } = parseNativeSource(source, absPath);
  const checker = new TypeChecker(resolveImport, absPath);
  const exports = checker.check(ast);
  const emitter = new Emitter(checker.nodeTypes, checker.declarationTypes);
  const { code: jsCode, map: sourceMap } = emitter.emitWithSourceMap(ast, {
    file: basename(absPath, '.csc') + '.js',
    sourceFile: absPath,
    sourceContent: source,
    moduleImports,
  });

  return {
    filePath: absPath,
    ast,
    jsCode,
    sourceMap,
    exports,
    nodeTypes: checker.nodeTypes,
    postfixEnds,
    declarationTypes: checker.declarationTypes,
    fieldTypes: checker.fieldTypes,
    parameterTypes: checker.parameterTypes,
    functionTypes: checker.functionTypes,
    aliasOccurrences: checker.aliasOccurrences,
  };
}
