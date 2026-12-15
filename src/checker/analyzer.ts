import { readFileSync } from 'node:fs';
import { Lexer } from '../lexer/lexer.js';
import { KEYWORDS, TokenType, Token } from '../lexer/token.js';
import { AliasOccurrence, JS_RESERVED_BINDINGS } from './checker.js';
import { dirname, resolve } from 'node:path';
import {
  Expression,
  Param,
  ArrowParam,
  FnDeclStmt,
  DeclareFnStmt,
  Position,
  DestructureDeclStmt,
  DeclareStructStmt,
  ForInStmt,
  InterfaceDeclStmt,
  Program,
  Statement,
  StructDeclStmt,
  StructField,
  VarDeclStmt,
} from '../parser/ast.js';
import {
  isAssignable,
  containsNull,
  NUMBER_TYPE,
  BOOLEAN_TYPE,
  isRecordType,
  isOptionalField,
  removeNull,
  CraftType,
  FunctionType,
  NULL_TYPE,
  makeUnion,
  tupleAlternatives,
  tupleBindingType,
  STRING_TYPE,
  typeToString,
} from './types.js';
import { pathToFileURL } from 'node:url';

export interface SymbolOccurrence {
  name: string;
  kind: 'variable' | 'function' | 'parameter' | 'struct' | 'field' | 'method' | 'type';
  type: CraftType;
  line: number;
  column: number;
  length: number;
  defFilePath: string;
  defLine: number;
  defColumn: number;
  defLength?: number;
  // Solo bindings con identidad léxica comprobable son renombrables.
  renameSafe?: boolean;
}

export interface HoverResult {
  contents: string;
  range?: { line: number; character: number; length: number };
}

export interface DefinitionLocation {
  filePath: string;
  line: number;
  column: number;
  length: number;
}

export interface RenameResult {
  changes: Record<string, Array<{
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    newText: string;
  }>>;
}

export interface CompletionItemData {
  label: string;
  kind: 'variable' | 'function' | 'parameter' | 'struct' | 'field' | 'method' | 'keyword' | 'type';
  detail?: string;
  documentation?: string;
}

interface ScopeEntry {
  filePath: string;
  line: number;
  column: number;
  kind: SymbolOccurrence['kind'];
  type: CraftType;
  renameSafe?: boolean;
}

interface AnalyzedModule {
  filePath: string;
  ast: Program;
  nodeTypes?: Map<Expression, CraftType>;
  postfixEnds?: Map<Expression, Position>;
  fieldTypes?: Map<StructField, CraftType>;
  parameterTypes?: Map<Param | ArrowParam, CraftType>;
  functionTypes?: Map<FnDeclStmt | DeclareFnStmt, FunctionType>;
  declarationTypes?: Map<VarDeclStmt | DestructureDeclStmt | ForInStmt, CraftType>;
  aliasOccurrences?: AliasOccurrence[];
}

export class SemanticAnalyzer {
  constructor(
    private readonly modules: Map<string, AnalyzedModule>,
    private readonly openDocuments?: Map<string, string>
  ) {}

  public getHover(filePath: string, line1: number, col1: number): HoverResult | null {
    const symbol = this.findSymbolAt(filePath, line1, col1);
    if (!symbol) return null;

    const kindPrefix =
      symbol.kind === 'function' ? 'function' :
      symbol.kind === 'type' ? 'type' :
      symbol.kind === 'struct' ? 'struct' :
      symbol.kind === 'method' ? 'method' :
      symbol.kind === 'field' ? 'field' :
      symbol.kind === 'parameter' ? 'parameter' : 'variable';

    const markdown = [
      '```craftscript',
      `(${kindPrefix}) ${symbol.name}: ${typeToString(symbol.type)}`,
      '```',
    ].join('\n');

    return {
      contents: markdown,
      range: {
        line: line1 - 1,
        character: symbol.column - 1,
        length: symbol.length,
      },
    };
  }

  public getDefinition(filePath: string, line1: number, col1: number): DefinitionLocation | null {
    const symbol = this.findSymbolAt(filePath, line1, col1);
    if (!symbol) return null;

    return {
      filePath: symbol.defFilePath,
      line: symbol.defLine,
      column: symbol.defColumn,
      length: symbol.defLength ?? symbol.length,
    };
  }

  public prepareRename(
    filePath: string,
    line1: number,
    col1: number
  ): { range: { start: { line: number; character: number }; end: { line: number; character: number } }; placeholder: string } | null {
    const symbol = this.findSymbolAt(filePath, line1, col1);
    if (!symbol?.renameSafe) return null;

    return {
      range: {
        start: { line: symbol.line - 1, character: symbol.column - 1 },
        end: { line: symbol.line - 1, character: symbol.column - 1 + symbol.length },
      },
      placeholder: symbol.name,
    };
  }

  public getRenameEdits(
    filePath: string,
    line1: number,
    col1: number,
    newName: string
  ): RenameResult | null {
    const target = this.findSymbolAt(filePath, line1, col1);
    if (!target?.renameSafe) return null;
    if (typeof newName !== 'string' || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(newName) ||
        KEYWORDS.has(newName) || JS_RESERVED_BINDINGS.has(newName) || newName === 'globalThis') {
      throw new Error('El nuevo nombre no es un identificador válido de CraftScript');
    }
    const changes: RenameResult['changes'] = {};
    if (target.name === newName) return { changes };

    const sameBinding = (occ: SymbolOccurrence) =>
      occ.renameSafe && occ.name === target.name && occ.defFilePath === target.defFilePath &&
      occ.defLine === target.defLine && occ.defColumn === target.defColumn;

    // Comprobar tokens reales, incluso los de interpolaciones, para no editar
    // posiciones aproximadas ni dejar referencias no modeladas por el analizador.
    const identifierTokens = (tokens: Token[]): Token[] => tokens.flatMap(token =>
      token.type === TokenType.IDENTIFIER ? [token] :
      (token.templateParts ?? []).flatMap(part => part.kind === 'expr'
        ? identifierTokens(new Lexer(part.source, part.line, part.column).tokenize()) : []));
    for (const [fPath, mod] of this.modules) {
      const occurrences = this.collectAllSymbolsInModule(fPath, mod);
      const edits = occurrences.filter(sameBinding);
      const relevant = fPath === target.defFilePath || edits.length > 0;
      if (!relevant) continue;
      const source = this.openDocuments?.get(fPath) ?? readFileSync(fPath, 'utf8');
      const tokens = identifierTokens(new Lexer(source).tokenize());
      // Si dos bindings homónimos coexisten en el mismo módulo, el modelo
      // parcial de ámbitos no permite garantizar la ausencia de captura.
      if (occurrences.some(o => o.name === target.name && !sameBinding(o))) {
        throw new Error('El símbolo comparte nombre con otro binding en un módulo afectado');
      }
      // Una colisión, incluso en un ámbito no modelado, se rechaza de forma
      // conservadora. Es preferible no editar a capturar otra variable.
      if (tokens.some(t => t.lexeme === newName)) {
        throw new Error('El nuevo nombre ya existe en un módulo afectado');
      }
      const at = (t: Token, o: SymbolOccurrence) => t.line === o.line && t.column === o.column;
      if (tokens.some(t => t.lexeme === target.name &&
          !occurrences.some(o => o.name === t.lexeme && at(t, o) && o.renameSafe)) ||
          edits.some(o => !tokens.some(t => t.lexeme === target.name && at(t, o)))) {
        throw new Error('No se puede garantizar un renombrado completo de este símbolo');
      }
      const uri = pathToFileURL(fPath).toString();
      for (const o of edits) {
        const list = changes[uri] ??= [];
        if (!list.some(e => e.range.start.line === o.line - 1 && e.range.start.character === o.column - 1)) {
          list.push({
            range: {
              start: { line: o.line - 1, character: o.column - 1 },
              end: { line: o.line - 1, character: o.column - 1 + o.length },
            },
            newText: newName,
          });
        }
      }
    }
    if (!changes[pathToFileURL(target.defFilePath).toString()]?.some(e =>
        e.range.start.line === target.defLine - 1 && e.range.start.character === target.defColumn - 1)) {
      throw new Error('No se encontró una declaración renombrable');
    }

    return { changes };
  }
  
  public getCompletions(
    filePath: string,
    line1: number,
    col1: number,
    text: string
  ): CompletionItemData[] {
    const lines = text.split('\n');
    const currentLine = lines[line1 - 1] ?? '';
    const textBeforeCursor = currentLine.slice(0, col1 - 1);

    const dotMatch = /(\?\.|\.)\s*$/.exec(textBeforeCursor);
    if (dotMatch) {
      const mod = this.modules.get(filePath) ?? this.findModuleByPath(filePath);
      // El final del receptor puede ser ')', ']' o un miembro de una
      // cadena. Al reparar el documento, sus posiciones no cambian.
      const receiverPrefix = [...lines.slice(0, line1 - 1),
        textBeforeCursor.slice(0, dotMatch.index)].join('\n').trimEnd();
      const receiverLines = receiverPrefix.split('\n');
      const endLine = receiverLines.length;
      const endColumn = receiverLines[endLine - 1].length + 1;
      let targetType: CraftType | undefined;
      for (const [expr, end] of mod?.postfixEnds ?? []) {
        if (end.line !== endLine || end.column !== endColumn) continue;
        // La envoltura representa también los caminos cortados; un acceso
        // contiguo solo ve el camino activo. Una Grouping sí conserva null.
        if (expr.kind === 'OptionalChain') continue;
        const type = mod?.nodeTypes?.get(expr);
        if (type) { targetType = type; break; }
      }
      // El fallback sintáctico histórico solo puede resolver identificadores.
      if (!targetType && !mod?.postfixEnds) {
        const identifier = /([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(receiverPrefix);
        if (identifier) {
          const occurrence = mod?.nodeTypes
            ? this.findSymbolAt(filePath, endLine, endColumn - identifier[1].length) : null;
          targetType = occurrence?.type ?? this.getTypeOfSymbol(filePath, identifier[1]) ?? undefined;
        }
      }
      return targetType
        ? this.getCompletionsForType(dotMatch[1] === '?.' ? removeNull(targetType) : targetType)
        : [];
    }

    const items: CompletionItemData[] = [];
    const keywords = [
      'let', 'const', 'fn', 'struct', 'type', 'if', 'else', 'while', 'for', 'in',
      'match', 'return', 'print', 'import', 'export', 'from', 'as', 'async',
      'await', 'true', 'false', 'null', 'this',
    ];
    for (const kw of keywords) {
      items.push({ label: kw, kind: 'keyword' });
    }

    const types = ['number', 'string', 'boolean', 'void', 'null', 'Promise'];
    for (const ty of types) {
      items.push({ label: ty, kind: 'type' });
    }

    const inScope = this.collectScopeSymbols(filePath, line1);
    for (const sym of inScope) {
      items.push({
        label: sym.name,
        kind: sym.kind,
        detail: typeToString(sym.type),
      });
    }

    const mod = this.modules.get(filePath) ?? this.findModuleByPath(filePath);
    const seen = new Set(items.map(item => item.label));
    for (const occ of mod?.aliasOccurrences ?? []) {
      if (!occ.binding || seen.has(occ.name)) continue;
      seen.add(occ.name);
      const params = occ.alias.typeParams.map(param => param.name);
      const generic = params.length ? `<${params.join(', ')}>` : '';
      items.push({ label: occ.name, kind: 'type',
        detail: `type ${occ.name}${generic} = ${typeToString(occ.type)}` });
    }
    // El fallback sintáctico aún muestra alias declarados aunque el documento
    // presente errores semánticos. No inventa tipos ni definiciones.
    for (const stmt of mod?.ast.body ?? []) {
      const decl = stmt.kind === 'Export' ? stmt.declaration : stmt;
      if (decl.kind === 'TypeAlias' && !seen.has(decl.name)) {
        seen.add(decl.name);
        items.push({ label: decl.name, kind: 'type' });
      }
    }
    return items;
  }

  private findSymbolAt(filePath: string, line1: number, col1: number): SymbolOccurrence | null {
    const mod = this.modules.get(filePath) ?? this.findModuleByPath(filePath);
    if (!mod) return null;

    const allSymbols = this.collectAllSymbolsInModule(filePath, mod);
    for (const sym of allSymbols) {
      if (sym.line === line1 && col1 >= sym.column && col1 < sym.column + sym.length) {
        return sym;
      }
    }

    return null;
  }

  private findModuleByPath(filePath: string) {
    const target = resolve(filePath);
    for (const [p, mod] of this.modules) {
      if (resolve(p) === target) return mod;
    }
    return undefined;
  }

  private collectAllSymbolsInModule(
    filePath: string,
    mod: AnalyzedModule
  ): SymbolOccurrence[] {
    // Las referencias de alias proceden directamente del checker, por lo
    // que respetan la resolución léxica y la identidad entre módulos.
    const symbols: SymbolOccurrence[] = (mod.aliasOccurrences ?? []).map(occ => ({
      name: occ.name, kind: 'type', type: occ.type, line: occ.line, column: occ.column,
      length: occ.name.length, defFilePath: occ.alias.filePath,
      defLine: occ.alias.position.line, defColumn: occ.alias.position.column,
      defLength: occ.alias.name.length, renameSafe: false,
    }));
    const nodeTypes = mod.nodeTypes ?? new Map<Expression, CraftType>();
    const scopeStack: Array<Map<string, ScopeEntry>> = [new Map()];

    const currentScope = () => scopeStack[scopeStack.length - 1];
    const pushScope = () => scopeStack.push(new Map());
    const popScope = () => scopeStack.pop();

    const lookupScope = (name: string): ScopeEntry | undefined => {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const found = scopeStack[i].get(name);
        if (found) return found;
      }
      return undefined;
    };

    const signatureOf = (fn: FnDeclStmt | DeclareFnStmt): CraftType =>
      mod.functionTypes?.get(fn) ?? { kind: 'function', params: [], returnType: { kind: 'primitive', name: 'void' } };

    const addParameter = (p: Param | ArrowParam, binding = true): void => {
      const type = mod.parameterTypes?.get(p) ?? (p.optional ? makeUnion([STRING_TYPE, NULL_TYPE]) : STRING_TYPE);
      const entry: ScopeEntry = {
        filePath, line: p.line, column: p.column, kind: 'parameter', type, renameSafe: binding,
      };
      if (binding) currentScope().set(p.name, entry);
      symbols.push({
        name: p.name, kind: 'parameter', type, renameSafe: binding,
        line: p.line, column: p.column, length: p.name.length,
        defFilePath: filePath, defLine: p.line, defColumn: p.column,
      });
    };

    // Pre-registrar elementos globales del archivo actual
    for (const stmt of mod.ast.body) {
      if (stmt.kind === 'FnDecl') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + 3,
          kind: 'function',
          renameSafe: true,
          type: signatureOf(stmt),
        });
      } else if (stmt.kind === 'StructDecl') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + 7,
          kind: 'struct',
          type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
        });
      } else if (stmt.kind === 'Export') {
        const d = stmt.declaration;
        if (d.kind === 'VarDecl' || d.kind === 'TypeAlias') continue;
        currentScope().set(d.name, {
          filePath,
          line: d.line,
          column: d.column + (d.kind === 'StructDecl' ? 7 : 3),
          kind: d.kind === 'StructDecl' ? 'struct' : 'function',
          renameSafe: d.kind === 'FnDecl',
          type: d.kind === 'FnDecl' ? signatureOf(d) : STRING_TYPE,
        });
      } else if (stmt.kind === 'DeclareVar') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + (stmt.isConst ? 6 : 4),
          kind: 'variable',
          type: { kind: 'primitive', name: 'string' },
        });
      } else if (stmt.kind === 'DeclareFn') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + 3,
          kind: 'function',
          type: signatureOf(stmt),
        });
      } else if (stmt.kind === 'DeclareStruct') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + 7,
          kind: 'struct',
          type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
        });
      } else if (stmt.kind === 'InterfaceDecl') {
        currentScope().set(stmt.name, {
          filePath,
          line: stmt.line,
          column: stmt.column + 10,
          kind: 'struct',
          type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
        });
      }
    }

    const checkExpr = (expr: Expression): void => {
      switch (expr.kind) {
        case 'Identifier': {
          const t = nodeTypes.get(expr) ?? this.getTypeOfSymbol(filePath, expr.name) ?? { kind: 'primitive', name: 'string' };
          const def = lookupScope(expr.name) ?? this.resolveImportedSymbol(filePath, expr.name);
          symbols.push({
            name: expr.name,
            kind: def?.kind ?? 'variable',
            type: t,
            line: expr.line,
            column: expr.column,
            length: expr.name.length,
            defFilePath: def?.filePath ?? filePath,
            defLine: def?.line ?? expr.line,
            defColumn: def?.column ?? expr.column,
            renameSafe: def?.renameSafe,
          });
          break;
        }
        case 'Member': {
          checkExpr(expr.object);
          const rawType = nodeTypes.get(expr.object) ?? (expr.object.kind === 'Identifier' ? this.getTypeOfSymbol(filePath, expr.object.name) : undefined);
          const objType = rawType && expr.optional ? removeNull(rawType) : rawType;
          let memberType: CraftType = nodeTypes.get(expr) ?? { kind: 'primitive', name: 'string' };
          let memberDef: { filePath: string; line: number; column: number } | null = null;
          let isMethod = !!objType && !isRecordType(objType) && memberType.kind === 'function';

          if (objType && isRecordType(objType)) {
            const field = objType.fields.get(expr.property);
            const method = objType.methods.get(expr.property);
            if (method) {
              memberType = method;
              isMethod = true;
            } else if (field) {
              memberType = field;
            }
            const origin = objType.kind === 'intersection'
              ? objType.types.find(t => isRecordType(t) &&
                  (t.fields.has(expr.property) || t.methods.has(expr.property)))
              : objType;
            if (origin && isRecordType(origin)) {
              // Los módulos o los declare module pueden contener registros
              // homónimos. La instancia genérica conserva su plantilla.
              const declaration = origin.kind === 'intersection' ? undefined
                : (origin.genericBase ?? origin).memberOrigins?.get(expr.property);
              memberDef = declaration?.filePath ? declaration
                : this.findStructMemberOrigin(origin.name, expr.property);
            }
          }

          symbols.push({
            name: expr.property,
            kind: isMethod ? 'method' : 'field',
            type: memberType,
            line: expr.line,
            column: expr.column,
            length: expr.property.length,
            defFilePath: memberDef?.filePath ?? filePath,
            defLine: memberDef?.line ?? expr.line,
            defColumn: memberDef?.column ?? expr.column,
          });
          break;
        }
        case 'StructLiteral': {
          const structDef = lookupScope(expr.structName) ?? this.resolveImportedSymbol(filePath, expr.structName);
          const structType = nodeTypes.get(expr) ?? {
            kind: 'struct',
            name: expr.structName,
            fields: new Map(),
            methods: new Map(),
          };
          symbols.push({
            name: expr.structName,
            kind: 'struct',
            type: structType,
            line: expr.line,
            column: expr.column,
            length: expr.structName.length,
            defFilePath: structDef?.filePath ?? filePath,
            defLine: structDef?.line ?? expr.line,
            defColumn: structDef?.column ?? expr.column,
          });
          expr.entries.forEach((e) => checkExpr(e.kind === 'spread' ? e.expression : e.value));
          break;
        }
        case 'OptionalChain':
        case 'Grouping':
          checkExpr(expr.expression);
          break;
        case 'Index':
          checkExpr(expr.object);
          checkExpr(expr.index);
          break;
        case 'Call':
          checkExpr(expr.callee);
          expr.args.forEach(checkExpr);
          break;
        case 'Conditional':
          checkExpr(expr.condition);
          checkExpr(expr.whenTrue);
          checkExpr(expr.whenFalse);
          break;
        case 'Binary':
          checkExpr(expr.left);
          checkExpr(expr.right);
          break;
        case 'Unary':
          checkExpr(expr.operand);
          break;
        case 'Assign':
          checkExpr(expr.target);
          checkExpr(expr.value);
          break;
        case 'Update':
          checkExpr(expr.target);
          break;
        case 'Await':
          checkExpr(expr.expression);
          break;
        case 'ArrowFn':
          pushScope();
          expr.params.forEach(p => {
            if (p.defaultValue) checkExpr(p.defaultValue);
            addParameter(p);
          });
          if (expr.body.kind === 'Block') {
            checkStatements(expr.body.statements);
          } else {
            checkExpr(expr.body);
          }
          popScope();
          break;
        case 'MatchExpr':
          checkExpr(expr.subject);
          expr.arms.forEach((a) => checkExpr(a.value));
          break;
        case 'ArrayLiteral':
          expr.elements.forEach((e) => checkExpr(e.kind === 'Spread' ? e.expression : e));
          break;
        case 'TemplateLiteral':
          expr.parts.forEach((p) => {
            if (p.kind === 'expr') checkExpr(p.expression);
          });
          break;
      }
    };

    const checkStatements = (stmts: Statement[]): void => {
      for (const item of stmts) {
        const fn = item.kind === 'Export' ? item.declaration : item;
        if (fn.kind === 'FnDecl') currentScope().set(fn.name, {
          filePath, line: fn.line, column: fn.column + 3, kind: 'function',
          renameSafe: true, type: signatureOf(fn),
        });
      }
      for (const stmt of stmts) {
        switch (stmt.kind) {
          case 'VarDecl': {
            const varType = mod.declarationTypes?.get(stmt) ?? nodeTypes.get(stmt.initializer) ?? { kind: 'primitive', name: 'string' };
            const varCol = stmt.column + (stmt.isConst ? 6 : 4);
            checkExpr(stmt.initializer);
            currentScope().set(stmt.name, {
              filePath,
              line: stmt.line,
              column: varCol,
              kind: 'variable',
              renameSafe: true,
              type: varType,
            });
            symbols.push({
              name: stmt.name,
              kind: 'variable',
              renameSafe: true,
              type: varType,
              line: stmt.line,
              column: varCol,
              length: stmt.name.length,
              defFilePath: filePath,
              defLine: stmt.line,
              defColumn: varCol,
            });
            break;
          }
          case 'DestructureDecl': {
            checkExpr(stmt.initializer);
            const initType = mod.declarationTypes?.get(stmt) ?? nodeTypes.get(stmt.initializer);
            if (stmt.patternKind === 'object' && stmt.objectProps) {
              for (const prop of stmt.objectProps) {
                let propType: CraftType = { kind: 'primitive', name: 'string' };
                if (initType && isRecordType(initType)) {
                  propType = initType.fields.get(prop.property) ?? propType;
                }
                currentScope().set(prop.alias, {
                  filePath,
                  line: prop.line,
                  column: prop.column,
                  kind: 'variable',
                  type: propType,
                });
                symbols.push({
                  name: prop.alias,
                  kind: 'variable',
                  type: propType,
                  line: prop.line,
                  column: prop.column,
                  length: prop.alias.length,
                  defFilePath: filePath,
                  defLine: prop.line,
                  defColumn: prop.column,
                });
              }
            } else if (stmt.patternKind === 'array' && stmt.arrayElems) {
              for (const [index, el] of stmt.arrayElems.entries()) {
                let elType: CraftType = { kind: 'primitive', name: 'string' };
                if (initType && initType.kind === 'array') {
                  elType = el.isRest ? initType : initType.elementType;
                } else if (initType) {
                  const shapes = tupleAlternatives(initType);
                  if (shapes) elType = tupleBindingType(shapes, index, el.isRest) ?? elType;
                }
                currentScope().set(el.name, {
                  filePath,
                  line: el.line,
                  column: el.column,
                  kind: 'variable',
                  type: elType,
                });
                symbols.push({
                  name: el.name,
                  kind: 'variable',
                  type: elType,
                  line: el.line,
                  column: el.column,
                  length: el.name.length,
                  defFilePath: filePath,
                  defLine: el.line,
                  defColumn: el.column,
                });
              }
            }
            break;
          }
          case 'FnDecl': {
            const fnCol = stmt.column + 3;
            currentScope().set(stmt.name, {
              filePath,
              line: stmt.line,
              column: fnCol,
              kind: 'function',
              renameSafe: true,
              type: signatureOf(stmt),
            });
            symbols.push({
              name: stmt.name,
              kind: 'function',
              renameSafe: true,
              type: signatureOf(stmt),
              line: stmt.line,
              column: fnCol,
              length: stmt.name.length,
              defFilePath: filePath,
              defLine: stmt.line,
              defColumn: fnCol,
            });
            pushScope();
            stmt.params.forEach(p => {
                if (p.defaultValue) checkExpr(p.defaultValue);
                addParameter(p);
              });
            checkStatements(stmt.body.statements);
            popScope();
            break;
          }
          case 'DeclareFn': {
            const position = stmt.namePosition ?? { line: stmt.line, column: stmt.column + 3 };
            symbols.push({
              name: stmt.name, kind: 'function', type: signatureOf(stmt),
              line: position.line, column: position.column, length: stmt.name.length,
              defFilePath: filePath, defLine: position.line, defColumn: position.column,
            });
            stmt.params.forEach(p => addParameter(p, false));
            break;
          }
          case 'StructDecl':
            symbols.push({
              name: stmt.name,
              kind: 'struct',
              type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
              line: stmt.line,
              column: stmt.column + 7,
              length: stmt.name.length,
              defFilePath: filePath,
              defLine: stmt.line,
              defColumn: stmt.column + 7,
            });
            for (const f of stmt.fields) {
              symbols.push({
                name: f.name,
                kind: 'field',
                type: mod.fieldTypes?.get(f) ?? STRING_TYPE,
                line: f.line,
                column: f.column,
                length: f.name.length,
                defFilePath: filePath,
                defLine: f.line,
                defColumn: f.column,
              });
            }
            for (const m of stmt.methods) {
              const mPos = m.namePosition ?? { line: m.line, column: m.column + 3 };
              symbols.push({
                name: m.name,
                kind: 'method',
                type: signatureOf(m),
                line: mPos.line,
                column: mPos.column,
                length: m.name.length,
                defFilePath: filePath,
                defLine: mPos.line,
                defColumn: mPos.column,
              });
              pushScope();
              m.params.forEach(p => {
                if (p.defaultValue) checkExpr(p.defaultValue);
                addParameter(p);
              });
              checkStatements(m.body.statements);
              popScope();
            }
            break;
          case 'DeclareModule':
            checkStatements(stmt.declarations);
            break;
          case 'DeclareStruct':
          case 'InterfaceDecl':
            symbols.push({
              name: stmt.name,
              kind: 'struct',
              type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
              line: stmt.line,
              column: stmt.column + (stmt.kind === 'InterfaceDecl' ? 10 : 7),
              length: stmt.name.length,
              defFilePath: filePath,
              defLine: stmt.line,
              defColumn: stmt.column + (stmt.kind === 'InterfaceDecl' ? 10 : 7),
            });
            for (const f of stmt.fields) {
              symbols.push({
                name: f.name,
                kind: 'field',
                type: mod.fieldTypes?.get(f) ?? STRING_TYPE,
                line: f.line,
                column: f.column,
                length: f.name.length,
                defFilePath: filePath,
                defLine: f.line,
                defColumn: f.column,
              });
            }
            for (const m of stmt.methods) {
              symbols.push({
                name: m.name,
                kind: 'method',
                type: signatureOf(m),
                line: m.namePosition?.line ?? m.line,
                column: m.namePosition?.column ?? m.column + 3,
                length: m.name.length,
                defFilePath: filePath,
                defLine: m.namePosition?.line ?? m.line,
                defColumn: m.namePosition?.column ?? m.column + 3,
              });
              m.params.forEach(p => addParameter(p, false));
            }
            break;
          case 'If':
            checkExpr(stmt.condition);
            pushScope();
            checkStatements(stmt.thenBranch.statements);
            popScope();
            if (stmt.elseBranch) {
              if (stmt.elseBranch.kind === 'If') {
                checkStatements([stmt.elseBranch]);
              } else {
                pushScope();
                checkStatements(stmt.elseBranch.statements);
                popScope();
              }
            }
            break;
          case 'While':
            checkExpr(stmt.condition);
            pushScope();
            checkStatements(stmt.body.statements);
            popScope();
            break;
          case 'For':
            pushScope();
            if (stmt.initializer) {
              if (stmt.initializer.kind === 'VarDecl') {
                checkStatements([stmt.initializer]);
              } else {
                checkExpr(stmt.initializer.expression);
              }
            }
            if (stmt.condition) checkExpr(stmt.condition);
            if (stmt.increment) checkExpr(stmt.increment);
            checkStatements(stmt.body.statements);
            popScope();
            break;
          case 'ForIn':
            pushScope();
            checkExpr(stmt.iterable);
            currentScope().set(stmt.variable, {
              filePath,
              line: stmt.line,
              column: stmt.column + 5,
              kind: 'variable',
              type: mod.declarationTypes?.get(stmt) ?? { kind: 'primitive', name: 'string' },
            });
            symbols.push({
              name: stmt.variable,
              kind: 'variable',
              type: mod.declarationTypes?.get(stmt) ?? { kind: 'primitive', name: 'string' },
              line: stmt.line,
              column: stmt.column + 5,
              length: stmt.variable.length,
              defFilePath: filePath,
              defLine: stmt.line,
              defColumn: stmt.column + 5,
            });
            checkStatements(stmt.body.statements);
            popScope();
            break;
          case 'MatchStmt':
            checkExpr(stmt.subject);
            stmt.arms.forEach((a) => {
              pushScope();
              checkStatements([a.body]);
              popScope();
            });
            break;
          case 'Return':
            if (stmt.value) checkExpr(stmt.value);
            break;
          case 'Print':
            checkExpr(stmt.expression);
            break;
          case 'ExprStmt':
            checkExpr(stmt.expression);
            break;
          case 'Block':
            pushScope();
            checkStatements(stmt.statements);
            popScope();
            break;
          case 'Export':
            checkStatements([stmt.declaration]);
            break;
          case 'Throw':
            checkExpr(stmt.expression);
            break;
          case 'Try':
            pushScope();
            checkStatements(stmt.tryBlock.statements);
            popScope();
            if (stmt.catchClause) {
              pushScope();
              if (stmt.catchClause.paramName) {
                currentScope().set(stmt.catchClause.paramName, {
                  filePath,
                  line: stmt.catchClause.line,
                  column: stmt.catchClause.column,
                  kind: 'parameter',
                  type: { kind: 'primitive', name: 'unknown' },
                });
              }
              checkStatements(stmt.catchClause.body.statements);
              popScope();
            }
            if (stmt.finallyBlock) {
              pushScope();
              checkStatements(stmt.finallyBlock.statements);
              popScope();
            }
            break;
        }
      }
    };

    for (const stmt of mod.ast.body) {
      if (stmt.kind !== 'Import' || stmt.isExternal) continue;
      for (const spec of stmt.specifiers) {
        const def = this.resolveImportedSymbol(filePath, spec.local, true);
        if (!def?.renameSafe) continue;
        symbols.push({
          name: spec.imported, kind: def.kind, type: def.type,
          line: spec.line, column: spec.column, length: spec.imported.length,
          defFilePath: def.filePath, defLine: def.line, defColumn: def.column, renameSafe: true,
        });
        if (spec.aliasPosition) {
          const alias = { ...def, filePath, ...spec.aliasPosition };
          currentScope().set(spec.local, alias);
          symbols.push({
            name: spec.local, kind: def.kind, type: def.type,
            ...spec.aliasPosition, length: spec.local.length,
            defFilePath: filePath, defLine: alias.line, defColumn: alias.column, renameSafe: true,
          });
        }
      }
    }
    checkStatements(mod.ast.body);
    return symbols;
  }

  private resolveImportedSymbol(currentFile: string, name: string, original = false): ScopeEntry | null {
    const mod = this.modules.get(currentFile) ?? this.findModuleByPath(currentFile);
    if (!mod) return null;

    for (const stmt of mod.ast.body) {
      if (stmt.kind === 'Import') {
        for (const spec of stmt.specifiers) {
          if (spec.local === name) {
            for (const mStmt of mod.ast.body) {
              if (mStmt.kind === 'DeclareModule' && mStmt.moduleName === stmt.source) {
                for (const d of mStmt.declarations) {
                  if (d.name === spec.imported) {
                    return {
                      filePath: currentFile,
                      line: d.line,
                      column: d.column,
                      kind: d.kind === 'DeclareVar' ? 'variable' : d.kind === 'DeclareStruct' ? 'struct' : 'function',
                      type: { kind: 'primitive', name: 'string' },
                    };
                  }
                }
              }
            }
            const depPath = resolve(dirname(currentFile), stmt.source.endsWith('.csc') ? stmt.source : `${stmt.source}.csc`);
            const depMod = this.modules.get(depPath) ?? this.findModuleByPath(depPath);
            if (!depMod) return null;

            for (const s of depMod.ast.body) {
              if (s.kind === 'Export') {
                const d = s.declaration;
                if (d.name === spec.imported) {
                  if (d.kind === 'TypeAlias') return null;
                  if (stmt.isExternal) return null;
                  if (spec.aliasPosition && !original) return {
                    filePath: currentFile, ...spec.aliasPosition,
                    kind: d.kind === 'FnDecl' ? 'function' : 'variable',
                    type: { kind: 'primitive', name: 'string' }, renameSafe: d.kind === 'FnDecl' || d.kind === 'VarDecl',
                  };
                  return {
                    renameSafe: d.kind === 'FnDecl' || d.kind === 'VarDecl',
                    filePath: depPath,
                    line: d.line,
                    column: d.column + (d.kind === 'VarDecl' ? (d.isConst ? 6 : 4) : d.kind === 'StructDecl' ? 7 : 3),
                    kind: d.kind === 'VarDecl' ? 'variable' : d.kind === 'StructDecl' ? 'struct' : 'function',
                    type: { kind: 'primitive', name: 'string' },
                  };
                }
              }
            }
          }
        }
      }
    }
    return null;
  }

  private findStructMemberOrigin(
    structName: string,
    memberName: string
  ): { filePath: string; line: number; column: number } | null {
    for (const [fPath, mod] of this.modules) {
      for (const stmt of mod.ast.body.flatMap(stmt => stmt.kind === 'DeclareModule' ? stmt.declarations : [stmt])) {
        let sDecl: StructDeclStmt | InterfaceDeclStmt | DeclareStructStmt | null = null;
        if ((stmt.kind === 'StructDecl' || stmt.kind === 'InterfaceDecl' || stmt.kind === 'DeclareStruct') && stmt.name === structName) {
          sDecl = stmt;
        } else if (
          stmt.kind === 'Export' &&
          (stmt.declaration.kind === 'StructDecl' || stmt.declaration.kind === 'InterfaceDecl') &&
          stmt.declaration.name === structName
        ) {
          sDecl = stmt.declaration;
        }

        if (sDecl) {
          const field = sDecl.fields.find((f) => f.name === memberName);
          if (field) return { filePath: fPath, line: field.line, column: field.column };
          const method = sDecl.methods.find((m) => m.name === memberName);
          if (method) return { filePath: fPath, ...(method.namePosition ?? { line: method.line, column: method.column + 3 }) };
        }
      }
    }
    return null;
  }

  private getTypeOfSymbol(filePath: string, name: string): CraftType | null {
    const mod = this.modules.get(filePath) ?? this.findModuleByPath(filePath);
    if (!mod) return null;

    for (const stmt of mod.ast.body) {
      const decl = stmt.kind === 'Export' ? stmt.declaration : stmt;
      if ((decl.kind === 'FnDecl' || decl.kind === 'DeclareFn') && decl.name === name) {
        return mod.functionTypes?.get(decl) ?? null;
      }
      if (stmt.kind === 'VarDecl' && stmt.name === name) {
        return mod.declarationTypes?.get(stmt) ?? mod.nodeTypes?.get(stmt.initializer) ?? null;
      }
      if (stmt.kind === 'DestructureDecl' && stmt.patternKind === 'array') {
        const index = stmt.arrayElems?.findIndex(el => el.name === name) ?? -1;
        if (index >= 0) {
          const type = mod.declarationTypes?.get(stmt) ?? mod.nodeTypes?.get(stmt.initializer);
          const rest = stmt.arrayElems![index].isRest;
          if (type?.kind === 'array') return rest ? type : type.elementType;
          const shapes = type && tupleAlternatives(type);
          if (shapes) return tupleBindingType(shapes, index, rest) ?? null;
        }
      }
      if (stmt.kind === 'StructDecl' && stmt.name === name) {
        const fields = new Map<string, CraftType>();
        for (const f of stmt.fields) {
          fields.set(f.name, mod.fieldTypes?.get(f) ?? STRING_TYPE);
        }
        return { kind: 'struct', name: stmt.name, fields, optionalFields: new Set(stmt.fields.filter(f => f.optional).map(f => f.name)), methods: new Map() };
      }
    }
    return null;
  }

  private getCompletionsForType(type: CraftType): CompletionItemData[] {
    const items: CompletionItemData[] = [];

    // Un punto ordinario sobre null es inválido, incluso para toString.
    // El receptor de ?. llega aquí ya sin la alternativa null.
    if (containsNull(type)) return items;

    if (isRecordType(type)) {
      for (const [fName, fType] of type.fields) {
        items.push({ label: fName, kind: 'field', detail: typeToString(fType) + (isOptionalField(type, fName) ? ' (opcional)' : '') });
      }
      for (const [mName, mType] of type.methods) {
        items.push({ label: mName, kind: 'method', detail: typeToString(mType) });
      }
      return items;
    }

    const shapes = tupleAlternatives(type);
    if (shapes) {
      const positions = shapes.flatMap(t => t.elements);
      const element = positions.length ? typeToString(makeUnion(positions)) : 'unknown';
      const copied = positions.length ? typeToString({ kind: 'array', elementType: makeUnion(positions) }) : '[]';
      const found = positions.length ? typeToString(makeUnion([...positions, NULL_TYPE])) : 'null';
      const basic: CompletionItemData[] = [
        { label: 'length', kind: 'field', detail: typeToString(makeUnion(shapes.map(t => ({ kind: 'literal', value: t.elements.length })))) },
        { label: 'join', kind: 'method', detail: '(sep: string) => string' },
        { label: 'includes', kind: 'method', detail: `(item: ${element}) => boolean` },
        { label: 'indexOf', kind: 'method', detail: `(item: ${element}) => number` },
        { label: 'slice', kind: 'method', detail: `(start: number, end: number=) => ${copied}` },
      ];
      if (positions.length) basic.push(
        { label: 'map', kind: 'method', detail: `(cb: (item: ${element}) => U) => U[]` },
        { label: 'filter', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => ${copied}` },
        { label: 'find', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => ${found}` },
        { label: 'forEach', kind: 'method', detail: `(cb: (item: ${element}) => void) => void` },
        { label: 'some', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => boolean` },
        { label: 'every', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => boolean` },
      );
      return basic;
    }

    if (type.kind === 'array') {
      const element = typeToString(type.elementType);
      const array = typeToString(type);
      const found = typeToString(makeUnion([type.elementType, NULL_TYPE]));
      return [
        { label: 'length', kind: 'field', detail: 'number' },
        { label: 'push', kind: 'method', detail: `(item: ${element}) => number` },
        { label: 'pop', kind: 'method', detail: `() => ${element}` },
        { label: 'map', kind: 'method', detail: `(cb: (item: ${element}) => U) => U[]` },
        { label: 'filter', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => ${array}` },
        { label: 'find', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => ${found}` },
        { label: 'forEach', kind: 'method', detail: `(cb: (item: ${element}) => void) => void` },
        { label: 'some', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => boolean` },
        { label: 'every', kind: 'method', detail: `(cb: (item: ${element}) => boolean) => boolean` },
        { label: 'includes', kind: 'method', detail: `(item: ${element}) => boolean` },
        { label: 'indexOf', kind: 'method', detail: `(item: ${element}) => number` },
        { label: 'join', kind: 'method', detail: '(sep: string) => string' },
        { label: 'slice', kind: 'method', detail: `(start: number, end: number=) => ${array}` },
      ];
    }

    if (isAssignable(STRING_TYPE, type)) {
      return [
        { label: 'length', kind: 'field', detail: 'number' },
        { label: 'toUpperCase', kind: 'method', detail: '() => string' },
        { label: 'toLowerCase', kind: 'method', detail: '() => string' },
        { label: 'trim', kind: 'method', detail: '() => string' },
        { label: 'includes', kind: 'method', detail: '(sub: string) => boolean' },
        { label: 'split', kind: 'method', detail: '(sep: string) => string[]' },
      ];
    }

    if (isAssignable(NUMBER_TYPE, type) || isAssignable(BOOLEAN_TYPE, type)) {
      return [{ label: 'toString', kind: 'method', detail: '() => string' }];
    }
    if (type.kind === 'emptyArray') return [{ label: 'length', kind: 'field', detail: 'number' }];
    return items;
  }

  private collectScopeSymbols(filePath: string, line1: number): SymbolOccurrence[] {
    const mod = this.modules.get(filePath) ?? this.findModuleByPath(filePath);
    if (!mod) return [];

    const symbols: SymbolOccurrence[] = [];
    for (const stmt of mod.ast.body) {
      if (stmt.line > line1) break;
      if (stmt.kind === 'VarDecl') {
        symbols.push({
          name: stmt.name,
          kind: 'variable',
          type: mod.declarationTypes?.get(stmt) ?? mod.nodeTypes?.get(stmt.initializer) ?? { kind: 'primitive', name: 'string' },
          line: stmt.line,
          column: stmt.column,
          length: stmt.name.length,
          defFilePath: filePath,
          defLine: stmt.line,
          defColumn: stmt.column,
        });
      } else if (stmt.kind === 'FnDecl') {
        symbols.push({
          name: stmt.name,
          kind: 'function',
          type: mod.functionTypes?.get(stmt) ?? { kind: 'function', params: [], returnType: { kind: 'primitive', name: 'void' } },
          line: stmt.line,
          column: stmt.column,
          length: stmt.name.length,
          defFilePath: filePath,
          defLine: stmt.line,
          defColumn: stmt.column,
        });
      } else if (stmt.kind === 'StructDecl') {
        symbols.push({
          name: stmt.name,
          kind: 'struct',
          type: { kind: 'struct', name: stmt.name, fields: new Map(), methods: new Map() },
          line: stmt.line,
          column: stmt.column,
          length: stmt.name.length,
          defFilePath: filePath,
          defLine: stmt.line,
          defColumn: stmt.column,
        });
      }
    }
    return symbols;
  }
}