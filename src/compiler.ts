import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { CraftType, FunctionType } from './checker/types.js';
import { AliasOccurrence, ExportedSymbol, TypeChecker } from './checker/checker.js';
import { Emitter } from './codegen/emitter.js';
import { RawSourceMap } from './codegen/sourcemap.js';
import { Lexer } from './lexer/lexer.js';
import { Expression, Program, VarDeclStmt, DestructureDeclStmt, ForInStmt, StructField, Param, ArrowParam, FnDeclStmt, DeclareFnStmt, Position } from './parser/ast.js';
import { Parser } from './parser/parser.js';
import { CraftError } from './utils/errors.js';

export interface CompiledModule {
  filePath: string;
  ast: Program;
  jsCode: string;
  sourceMap: RawSourceMap;
  exports: Map<string, ExportedSymbol>;
  nodeTypes: Map<Expression, CraftType>;
  postfixEnds: Map<Expression, Position>;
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

function getCommonRoot(paths: string[]): string {
  if (paths.length === 0) return process.cwd();
  const splitPaths = paths.map((p) => dirname(p).split(sep));
  const minLen = Math.min(...splitPaths.map((parts) => parts.length));
  const commonParts: string[] = [];

  for (let i = 0; i < minLen; i++) {
    const segment = splitPaths[0][i];
    if (splitPaths.every((parts) => parts[i] === segment)) {
      commonParts.push(segment);
    } else {
      break;
    }
  }

  return commonParts.join(sep) || sep;
}

export function compileProject(
  entryFile: string,
  fileOverrides?: Map<string, string>
): CompiledProject {
  const entryPath = resolve(entryFile);
  if (!existsSync(entryPath) && !fileOverrides?.has(entryPath)) {
    throw new Error(`No se encontró el archivo: '${entryFile}'`);
  }

  const modules = new Map<string, CompiledModule>();
  const visiting = new Set<string>();

  function compileFile(absPath: string): CompiledModule {
    const cached = modules.get(absPath);
    if (cached) return cached;

    if (visiting.has(absPath)) {
      throw new Error(`Dependencia circular detectada en '${absPath}'`);
    }

    visiting.add(absPath);

    try {
      const source = fileOverrides?.get(absPath) ?? readFileSync(absPath, 'utf-8');
      const lexer = new Lexer(source);
      const tokens = lexer.tokenize();

      const parser = new Parser(tokens);
      const ast = parser.parse();

      const checker = new TypeChecker((importSource, line, column) => {
        if (!importSource.startsWith('./') && !importSource.startsWith('../')) {
          throw new CraftError(
            'TypeChecker',
            `El módulo externo '${importSource}' debe declararse antes con: declare module "${importSource}" { ... }`,
            line,
            column
          );
        }

        const withExt = importSource.endsWith('.csc') ? importSource : `${importSource}.csc`;
        const depAbsPath = resolve(dirname(absPath), withExt);

        if (!existsSync(depAbsPath) && !fileOverrides?.has(depAbsPath)) {
          throw new CraftError(
            'TypeChecker',
            `No se encontró el módulo importado: '${importSource}'`,
            line,
            column
          );
        }

        if (visiting.has(depAbsPath)) {
          throw new CraftError(
            'TypeChecker',
            `Dependencia circular detectada al importar '${importSource}'`,
            line,
            column
          );
        }

        const depModule = compileFile(depAbsPath);
        return depModule.exports;
      }, absPath);

      const exports = checker.check(ast);
      const emitter = new Emitter(checker.nodeTypes, checker.declarationTypes);
      const { code: jsCode, map: sourceMap } = emitter.emitWithSourceMap(ast, {
        file: basename(absPath, '.csc') + '.js',
        sourceFile: absPath,
        sourceContent: source,
      });

      const compiled: CompiledModule = {
        filePath: absPath,
        ast,
        jsCode,
        sourceMap,
        exports,
        nodeTypes: checker.nodeTypes,
        postfixEnds: parser.postfixEnds,
        declarationTypes: checker.declarationTypes,
        fieldTypes: checker.fieldTypes,
        parameterTypes: checker.parameterTypes,
        functionTypes: checker.functionTypes,
        aliasOccurrences: checker.aliasOccurrences,
      };
      modules.set(absPath, compiled);
      return compiled;
    } catch (error) {
      if (error instanceof CraftError && !error.filePath) {
        error.filePath = absPath;
      }
      throw error;
    } finally {
      visiting.delete(absPath);
    }
  }

  compileFile(entryPath);

  const commonRoot = getCommonRoot(Array.from(modules.keys()));
  return { entryPath, commonRoot, modules };
}