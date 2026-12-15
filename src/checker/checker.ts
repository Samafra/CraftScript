import {
  ArrowFnExpr,
  Param,
  ArrowParam,
  AssignOp,
  BlockStmt,
  CallExpr,
  OptionalChainExpr,
  DeclareFnStmt,
  DeclareModuleStmt,
  DeclareStructStmt,
  DeclareVarStmt,
  DestructureDeclStmt,
  Expression,
  FnDeclStmt,
  ForInStmt,
  ForStmt,
  IfStmt,
  InterfaceDeclStmt,
  MatchExpr,
  MatchPattern,
  MatchStmt,
  MemberExpr,
  Program,
  Statement,
  StructDeclStmt,
  StructField,
  TypeAliasStmt,
  TypeNode,
  VarDeclStmt,
  Position,
} from '../parser/ast.js';
import { CraftError } from '../utils/errors.js';
import {
  areTypesEqual,
  BOOLEAN_TYPE,
  containsNull,
  removeNull,
  CraftType,
  EMPTY_ARRAY_TYPE,
  FunctionType,
  requiredArgumentCount,
  acceptsArgumentCount,
  parameterType,
  instantiateStruct,
  isAssignable,
  makeUnion,
  makeIntersection,
  isRecordType,
  isOptionalField,
  validateIntersection,
  NULL_TYPE,
  NUMBER_TYPE,
  subtractLiterals,
  STRING_TYPE,
  StructType,
  substituteType,
  typeToString,
  TypeVarType,
  TupleType,
  tupleAlternatives,
  tupleBindingType,
  unifyTypes,
  VOID_TYPE,
  hasTypeVar,
  mentionsTypeVariables,
  UNKNOWN_TYPE,
  instantiateInterface,
  InterfaceType,
} from './types.js';

// Solo materializamos el tipo exacto de una expresión literal cuando hay
// contexto literal: la inferencia previa de let/const sigue siendo amplia.
function hasLiteralConstraint(type?: CraftType): boolean {
  return !!type && (type.kind === 'literal' ||
    ((type.kind === 'union' || type.kind === 'intersection') && type.types.some(hasLiteralConstraint)));
}

function literalExpressionType(expr: Expression): CraftType | undefined {
  if (expr.kind === 'Literal') {
    if (expr.value === null) return NULL_TYPE;
    if (typeof expr.value === 'number' && !Number.isFinite(expr.value)) return undefined;
    return { kind: 'literal', value: expr.value };
  }
  if (expr.kind === 'Grouping') return literalExpressionType(expr.expression);
  if (expr.kind === 'Unary' && expr.operator === '-' &&
      expr.operand.kind === 'Literal' && expr.operand.valueType === 'number' &&
      Number.isFinite(expr.operand.value)) {
    return { kind: 'literal', value: -expr.operand.value };
  }
  return undefined;
}

// Un parámetro genérico sin restricción puede instanciarse con null;
// los parámetros de tipos contenidos en arrays/structs no hacen nulo el objeto.
function mayBeNullish(type: CraftType): boolean {
  if (type.kind === 'typeVar' || areTypesEqual(type, NULL_TYPE) || areTypesEqual(type, UNKNOWN_TYPE)) return true;
  if (type.kind === 'union') return type.types.some(mayBeNullish);
  if (type.kind === 'intersection') return type.types.every(mayBeNullish);
  return false;
}

function isConcatable(type: CraftType): boolean {
  if (type.kind === 'union') return type.types.every(isConcatable);
  if (type.kind === 'intersection') return type.types.some(isConcatable);
  return type.kind === 'literal' ||
    (type.kind === 'primitive' && type.name !== 'void' && type.name !== 'null');
}

function typesOverlap(left: CraftType, right: CraftType): boolean {
  if (isAssignable(left, right) || isAssignable(right, left)) return true;
  if (left.kind === 'union') return left.types.some(t => typesOverlap(t, right));
  if (right.kind === 'union') return right.types.some(t => typesOverlap(left, t));
  return false;
}

// Los alias se expanden a los CraftType existentes: no son tipos nominales
// ni constructores. El metadato separado conserva la identidad para imports/LSP.
export interface TypeAliasInfo {
  name: string;
  position: Position;
  filePath: string;
  typeParams: TypeVarType[];
  target?: CraftType;
}

export interface AliasOccurrence extends Position {
  name: string;
  alias: TypeAliasInfo;
  type: CraftType;
  binding: boolean;
}

export interface ExportedSymbol {
  type: CraftType;
  isConst: boolean;
  isType: boolean;
  typeAlias?: TypeAliasInfo;
}

export type ImportResolver = (
  sourcePath: string,
  line: number,
  column: number
) => Map<string, ExportedSymbol>;

interface SymbolInfo {
  type: CraftType;
  isConst: boolean;
  // Imports de variables exportadas con let son bindings vivos, aunque no
  // puedan reasignarse localmente.
  liveImport?: boolean;
  ambient?: boolean;
  typeAlias?: TypeAliasInfo;
  isType: boolean;
  line: number;
  column: number;
}

// Restricción de bindings del backend ESM estricto. Los nombres de miembros
// y los nombres puramente de tipo no son bindings JS y no se restringen.
export const JS_RESERVED_BINDINGS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'for', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var',
  'void', 'while', 'with', 'yield', 'eval', 'arguments',
]);

class Scope {
  private symbols = new Map<string, SymbolInfo>();
  private narrowed = new Map<string, CraftType>();
  // Los parámetros aún no inicializados ocultan los homónimos exteriores
  // durante la evaluación de los inicializadores JS.
  private pendingParameters = new Set<string>();

  public reserveParameters(names: string[]): void {
    this.pendingParameters = new Set(names);
  }

  public initializeParameter(name: string): void {
    this.pendingParameters.delete(name);
  }

  constructor(
    public readonly parent?: Scope,
    public readonly isFunctionBoundary = false
  ) {}

  public define(name: string, info: SymbolInfo): void {
    const runtimeBinding = !info.isType || (!info.typeAlias && info.type.kind === 'struct' && !info.type.isAmbient);
    if (runtimeBinding && (JS_RESERVED_BINDINGS.has(name) || (name === 'globalThis' && !info.ambient))) {
      throw new CraftError('TypeChecker', `Identificador reservado por el backend JavaScript: '${name}'`, info.line, info.column);
    }
    if (this.symbols.has(name)) {
      throw new CraftError(
        'TypeChecker',
        `'${name}' ya fue declarado en este ámbito`,
        info.line,
        info.column
      );
    }
    // Un binding nuevo puede ocultar un nombre refinado de un ámbito exterior.
    this.narrowed.delete(name);
    this.symbols.set(name, info);
  }

  public lookup(name: string, line: number, column: number): SymbolInfo {
    if (this.pendingParameters.has(name)) {
      throw new CraftError('TypeChecker', `El parámetro '${name}' todavía no está inicializado en el valor por defecto`, line, column);
    }
    const found = this.symbols.get(name);
    if (found) return found;
    if (this.parent) return this.parent.lookup(name, line, column);

    throw new CraftError('TypeChecker', `'${name}' no está declarado`, line, column);
  }

  public lookupType(name: string, line: number, column: number): CraftType {
    const narrowedType = this.findNarrowed(name);
    if (narrowedType) return narrowedType;
    return this.lookup(name, line, column).type;
  }

  private findNarrowed(name: string): CraftType | undefined {
    const local = this.narrowed.get(name);
    if (local) return local;
    if (this.symbols.has(name) || this.pendingParameters.has(name) || this.isFunctionBoundary) return undefined;
    return this.parent?.findNarrowed(name);
  }

  public narrow(name: string, type: CraftType): void {
    this.narrowed.set(name, type);
  }

  public isStable(name: string): boolean {
    const symbol = this.lookup(name, 1, 1);
    return symbol.isConst && !symbol.liveImport;
  }

  public invalidateMutableNarrowing(): void {
    // No atravesar una declaración de función que solo estamos analizando:
    // sus efectos se invalidarán al comprobar una llamada real.
    for (const name of this.narrowed.keys()) {
      if (!this.isStable(name)) this.narrowed.delete(name);
    }
    if (!this.isFunctionBoundary) this.parent?.invalidateMutableNarrowing();
  }

  public clearNarrowing(name: string): void {
    this.narrowed.delete(name);
    if (!this.symbols.has(name) && !this.isFunctionBoundary && this.parent) {
      this.parent.clearNarrowing(name);
    }
  }
}

export class TypeChecker {
  public readonly nodeTypes = new Map<Expression, CraftType>();
  public readonly fieldTypes = new Map<StructField, CraftType>();
  public readonly parameterTypes = new Map<Param | ArrowParam, CraftType>();
  public readonly functionTypes = new Map<FnDeclStmt | DeclareFnStmt, FunctionType>();
  public readonly declarationTypes = new Map<VarDeclStmt | DestructureDeclStmt | ForInStmt, CraftType>();
  public readonly aliasOccurrences: AliasOccurrence[] = [];
  private aliasDeclarations = new Map<TypeAliasInfo, { stmt: TypeAliasStmt; scope: Scope; symbol: SymbolInfo }>();
  private resolvingAliases = new Set<TypeAliasInfo>();
  private typeDefinitionsReady = false;
  private pendingTypes = new Set<CraftType>();
  private validatedTypes = new WeakSet<CraftType>();
  private currentScope = new Scope();
  private currentReturnType: CraftType | null = null;
  private collectedReturns: CraftType[] | null = null;
  private collectedReturnContext?: CraftType;
  private loopDepth = 0;
  private currentThisType: CraftType | null = null;
  private currentIsAsync = false;
  // Variables frescas aún desconocidas durante la inferencia contextual de
  // callbacks. No confundirlas con genéricos del ámbito de la función.
  private contextualUnknowns: ReadonlySet<TypeVarType> = new Set();
  private exhaustiveMatches = new WeakSet<MatchStmt>();
  private exports = new Map<string, ExportedSymbol>();
  private declaredModules = new Map<string, Map<string, ExportedSymbol>>();

  constructor(private readonly resolveImport?: ImportResolver, private readonly filePath = '') {}

  public check(program: Program): Map<string, ExportedSymbol> {
    // Una instancia reutilizada no debe conservar bindings ni hechos de
    // flujo del documento anterior, incluso si su análisis falló.
    this.currentScope = new Scope();
    this.currentReturnType = null;
    this.collectedReturns = null;
    this.collectedReturnContext = undefined;
    this.loopDepth = 0;
    this.currentThisType = null;
    this.currentIsAsync = false;
    this.contextualUnknowns = new Set();
    this.exhaustiveMatches = new WeakSet();
    this.nodeTypes.clear();
    this.fieldTypes.clear();
    this.parameterTypes.clear();
    this.functionTypes.clear();
    this.declarationTypes.clear();
    this.exports = new Map<string, ExportedSymbol>();
    this.declaredModules = new Map<string, Map<string, ExportedSymbol>>();
    this.aliasDeclarations.clear();
    this.resolvingAliases.clear();
    this.aliasOccurrences.length = 0;
    this.typeDefinitionsReady = false;
    this.pendingTypes.clear();
    this.validatedTypes = new WeakSet();
    this.checkStatements(program.body, true);
    return this.exports;
  }

  // Los alias y firmas externas se resuelven antes de llenar los shells.
  // Se comprueban los contratos solo cuando los miembros están completos.
  // El guard por plantilla impide expandir infinitamente structs recursivos
  // como Node<T[]>; las especializaciones concretas se revisan al usarlas.
  private validateResolvedType(type: CraftType): CraftType {
    if (!this.typeDefinitionsReady) {
      this.pendingTypes.add(type);
      return type;
    }
    const active = new Set<CraftType>();
    const templates = new Set<StructType | InterfaceType>();
    const visit = (t: CraftType): void => {
      if (this.validatedTypes.has(t) || active.has(t)) return;
      active.add(t);
      try {
        switch (t.kind) {
          case 'intersection':
            validateIntersection(t);
            t.types.forEach(visit);
            break;
          case 'union':
            t.types.forEach(visit);
            break;
          case 'array':
            visit(t.elementType);
            break;
          case 'tuple':
            t.elements.forEach(visit);
            break;
          case 'promise':
            visit(t.valueType);
            break;
          case 'function':
            t.params.forEach(visit);
            visit(t.returnType);
            break;
          case 'struct':
          case 'interface': {
            const base = t.genericBase ?? t;
            if (templates.has(base)) return;
            templates.add(base);
            try {
              t.typeArgs?.forEach(visit);
              t.fields.forEach(visit);
              t.methods.forEach(visit);
            } finally { templates.delete(base); }
            break;
          }
        }
        this.validatedTypes.add(t);
      } finally { active.delete(t); }
    };
    visit(type);
    return type;
  }

  private resolveType(node: TypeNode): CraftType {
    return this.validateResolvedType(this.resolveTypeNode(node));
  }

  private resolveTypeNode(node: TypeNode): CraftType {
    switch (node.kind) {
      case 'LiteralType':
        return { kind: 'literal', value: node.value };
      case 'PrimitiveType':
        return { kind: 'primitive', name: node.name };
      case 'TupleType': {
        const elements = node.elements.map(element => {
          const type = this.resolveType(element);
          if (areTypesEqual(type, VOID_TYPE)) {
            throw new CraftError('TypeChecker', "Una tupla no puede contener elementos de tipo 'void'", element.line, element.column);
          }
          return type;
        });
        return { kind: 'tuple', elements, position: { line: node.line, column: node.column, filePath: this.filePath || undefined } };
      }
      case 'ArrayType': {
        const elemType = this.resolveType(node.elementType);
        if (areTypesEqual(elemType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            "No se puede crear un arreglo de tipo 'void'",
            node.line,
            node.column
          );
        }
        return { kind: 'array', elementType: elemType };
      }
      case 'IntersectionType':
        return makeIntersection(node.types.map(t => this.resolveType(t)), {
          line: node.line, column: node.column, filePath: this.filePath || undefined,
        });
      case 'UnionType': {
        const resolved = node.types.map((t) => this.resolveType(t));
        if (resolved.some((t) => areTypesEqual(t, VOID_TYPE))) {
          throw new CraftError(
            'TypeChecker',
            "El tipo 'void' no puede formar parte de una unión de tipos",
            node.line,
            node.column
          );
        }
        return makeUnion(resolved);
      }
      case 'FunctionType': {
        const params = node.params.map((p) => {
          const pt = this.resolveType(p);
          if (areTypesEqual(pt, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "Un parámetro de tipo función no puede ser 'void'",
              p.line,
              p.column
            );
          }
          return pt;
        });
        const returnType = this.resolveType(node.returnType);
        return { kind: 'function', params, requiredParams: node.requiredParams, defaultParams: node.defaultParams, returnType };
      }
      case 'StructType': {
        if (node.name === 'Promise') {
          if (!node.typeArgs || node.typeArgs.length !== 1) {
            throw new CraftError(
              'TypeChecker',
              "El tipo 'Promise' requiere exactamente 1 argumento de tipo (ej: Promise<string>)",
              node.line,
              node.column
            );
          }
          const inner = this.resolveType(node.typeArgs[0]);
          return { kind: 'promise', valueType: inner };
        }

        const symbol = this.currentScope.lookup(node.name, node.line, node.column);
        if (!symbol.isType) {
          throw new CraftError(
            'TypeChecker',
            `'${node.name}' es un valor, no un tipo`,
            node.line,
            node.column
          );
        }

        if (symbol.typeAlias) {
          const alias = symbol.typeAlias;
          const args = node.typeArgs ?? [];
          if (args.length !== alias.typeParams.length) {
            throw new CraftError('TypeChecker',
              `El alias de tipo '${node.name}' espera ${alias.typeParams.length} argumento(s) de tipo, se recibieron ${args.length}`,
              node.line, node.column);
          }
          // Los argumentos pertenecen al ámbito de uso, no al de declaración.
          const resolvedArgs = args.map(arg => {
            const t = this.resolveType(arg);
            if (areTypesEqual(t, VOID_TYPE)) {
              throw new CraftError('TypeChecker', "No se puede pasar 'void' como argumento de tipo genérico", arg.line, arg.column);
            }
            return t;
          });
          const target = this.resolveAlias(alias, node);
          const subst = new Map(alias.typeParams.map((param, i) => [param, resolvedArgs[i]]));
          const expanded = args.length ? substituteType(target, subst, {
            line: node.line, column: node.column, filePath: this.filePath || undefined,
          }) : target;
          this.aliasOccurrences.push({ name: node.name, line: node.line, column: node.column, alias, type: expanded, binding: false });
          return expanded;
        }

        if (symbol.type.kind === 'typeVar') {
          if (node.typeArgs && node.typeArgs.length > 0) {
            throw new CraftError(
              'TypeChecker',
              `El parámetro de tipo '${node.name}' no acepta argumentos genéricos`,
              node.line,
              node.column
            );
          }
          return symbol.type;
        }

        if (symbol.type.kind !== 'struct' && symbol.type.kind !== 'interface') {
          throw new CraftError(
            'TypeChecker',
            `'${node.name}' no es un tipo válido`,
            node.line,
            node.column
          );
        }

        const expectedCount = symbol.type.typeParams?.length ?? 0;
        const providedCount = node.typeArgs?.length ?? 0;

        if (expectedCount === 0 && providedCount > 0) {
          throw new CraftError(
            'TypeChecker',
            `El tipo '${node.name}' no es genérico`,
            node.line,
            node.column
          );
        }
        if (expectedCount > 0 && providedCount === 0) {
          throw new CraftError(
            'TypeChecker',
            `El tipo genérico '${node.name}' requiere ${expectedCount} argumento(s) de tipo`,
            node.line,
            node.column
          );
        }
        if (expectedCount !== providedCount) {
          throw new CraftError(
            'TypeChecker',
            `El tipo '${node.name}' espera ${expectedCount} argumento(s) de tipo, se recibieron ${providedCount}`,
            node.line,
            node.column
          );
        }

        if (expectedCount === 0) {
          return symbol.type;
        }

        const resolvedArgs = node.typeArgs!.map((arg) => {
          const t = this.resolveType(arg);
          if (areTypesEqual(t, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "No se puede pasar 'void' como argumento de tipo genérico",
              arg.line,
              arg.column
            );
          }
          return t;
        });

        return symbol.type.kind === 'interface'
          ? instantiateInterface(symbol.type, resolvedArgs)
          : instantiateStruct(symbol.type, resolvedArgs);
      }
    }
  }

  private checkStatements(statements: Statement[], isTopLevel = false): void {
    if (isTopLevel) {
      // 1. Pre-registro de structs locales y externos (declare struct)
      for (const stmt of statements) {
        if (
          stmt.kind === 'StructDecl' ||
          stmt.kind === 'DeclareStruct' ||
          stmt.kind === 'InterfaceDecl'
        ) {
          this.registerStructShell(stmt);
        } else if (
          stmt.kind === 'Export' &&
          (stmt.declaration.kind === 'StructDecl' || stmt.declaration.kind === 'InterfaceDecl')
        ) {
          this.registerStructShell(stmt.declaration);
        }
      }

      // 2. Pre-registrar alias: pueden referirse a otros alias adelantados.
      for (const stmt of statements) {
        const decl = stmt.kind === 'Export' ? stmt.declaration : stmt;
        if (decl.kind === 'TypeAlias') this.registerAlias(decl);
      }

      // 3. Resolver primero imports CraftScript, luego declaraciones externas
      // e imports JS. Las firmas externas pueden usar alias/imports locales.
      const declaredNames = new Set(statements.flatMap(stmt =>
        stmt.kind === 'DeclareModule' ? [stmt.moduleName] : []));
      for (const stmt of statements) {
        if (stmt.kind === 'Import' && !declaredNames.has(stmt.source)) this.checkImport(stmt);
      }
      for (const stmt of statements) {
        if (stmt.kind === 'DeclareModule') this.registerDeclaredModule(stmt);
      }
      for (const stmt of statements) {
        if (stmt.kind === 'Import' && declaredNames.has(stmt.source)) this.checkImport(stmt);
      }

      // Validar también alias no utilizados, incluidos ciclos y nombres desconocidos.
      for (const alias of this.aliasDeclarations.keys()) this.resolveAlias(alias, alias.position);

      // 4. Resolver campos y métodos de structs
      for (const stmt of statements) {
        if (
          stmt.kind === 'StructDecl' ||
          stmt.kind === 'DeclareStruct' ||
          stmt.kind === 'InterfaceDecl'
        ) {
          this.resolveStructFields(stmt);
        } else if (
          stmt.kind === 'Export' &&
          (stmt.declaration.kind === 'StructDecl' || stmt.declaration.kind === 'InterfaceDecl')
        ) {
          this.resolveStructFields(stmt.declaration);
        }
      }

      this.typeDefinitionsReady = true;
      for (const type of this.pendingTypes) this.validateResolvedType(type);
      this.pendingTypes.clear();

      // 5. Registrar variables y funciones globales declaradas (declare let/const/fn)
      for (const stmt of statements) {
        if (stmt.kind === 'DeclareVar') {
          this.registerDeclareVar(stmt);
        } else if (stmt.kind === 'DeclareFn') {
          this.registerFunctionSignature(stmt);
        }
      }
    }

    for (const stmt of statements) {
      if (stmt.kind === 'FnDecl') {
        this.registerFunctionSignature(stmt);
      } else if (stmt.kind === 'Export' && stmt.declaration.kind === 'FnDecl') {
        this.registerFunctionSignature(stmt.declaration);
      }
    }

    for (const stmt of statements) {
      if (stmt.kind !== 'Import') {
        this.checkStatement(stmt);
      }
    }
  }

  private registerAlias(stmt: TypeAliasStmt): void {
    if (stmt.name === 'Promise') {
      throw new CraftError('TypeChecker', "'Promise' es un tipo incorporado y no puede redefinirse como alias", stmt.namePosition.line, stmt.namePosition.column);
    }
    const seen = new Set<string>();
    const typeParams = (stmt.typeParams ?? []).map(tp => {
      if (seen.has(tp.name) || tp.name === 'Promise') {
        throw new CraftError('TypeChecker', `Parámetro de tipo inválido o duplicado '${tp.name}'`, tp.line, tp.column);
      }
      seen.add(tp.name);
      return { kind: 'typeVar' as const, name: tp.name };
    });
    const alias: TypeAliasInfo = { name: stmt.name, position: stmt.namePosition, filePath: this.filePath, typeParams };
    const symbol: SymbolInfo = {
      type: UNKNOWN_TYPE, typeAlias: alias, isConst: true, isType: true,
      line: stmt.namePosition.line, column: stmt.namePosition.column,
    };
    this.currentScope.define(stmt.name, symbol);
    this.aliasDeclarations.set(alias, { stmt, scope: this.currentScope, symbol });
  }

  private resolveAlias(alias: TypeAliasInfo, use: Position): CraftType {
    if (alias.target) return alias.target;
    if (this.resolvingAliases.has(alias)) {
      throw new CraftError('TypeChecker', `Alias de tipo circular: '${alias.name}'`, use.line, use.column);
    }
    const declaration = this.aliasDeclarations.get(alias);
    if (!declaration) {
      throw new CraftError('TypeChecker', `Alias de tipo no resuelto: '${alias.name}'`, use.line, use.column);
    }
    const { stmt, scope, symbol } = declaration;
    const previous = this.currentScope;
    this.resolvingAliases.add(alias);
    // Resolver el cuerpo en su entorno léxico original, independientemente
    // del parámetro genérico o variable homónima de quien use el alias.
    this.currentScope = new Scope(scope);
    try {
      (stmt.typeParams ?? []).forEach((tp, index) => {
        this.currentScope.define(tp.name, {
          type: alias.typeParams[index], isType: true, isConst: true,
          line: tp.line, column: tp.column,
        });
      });
      alias.target = this.resolveType(stmt.target);
      symbol.type = alias.target;
      this.aliasOccurrences.push({ name: stmt.name, ...stmt.namePosition, alias, type: alias.target, binding: true });
      return alias.target;
    } finally {
      this.resolvingAliases.delete(alias);
      this.currentScope = previous;
    }
  }

  private registerStructShell(stmt: StructDeclStmt | DeclareStructStmt | InterfaceDeclStmt): void {
    let typeParams: TypeVarType[] | undefined;
    if (stmt.typeParams && stmt.typeParams.length > 0) {
      const seen = new Set<string>();
      typeParams = stmt.typeParams.map((tp) => {
        if (seen.has(tp.name)) {
          throw new CraftError(
            'TypeChecker',
            `Parámetro de tipo duplicado '${tp.name}' en '${stmt.name}'`,
            tp.line,
            tp.column
          );
        }
        seen.add(tp.name);
        return { kind: 'typeVar', name: tp.name };
      });
    }

    const memberOrigins = new Map<string, Position & { filePath: string }>();
    for (const field of stmt.fields) {
      memberOrigins.set(field.name, { filePath: this.filePath, line: field.line, column: field.column });
    }
    for (const method of stmt.methods) {
      memberOrigins.set(method.name, {
        filePath: this.filePath,
        ...(method.namePosition ?? { line: method.line, column: method.column + 3 }),
      });
    }
    const baseObj =
      stmt.kind === 'InterfaceDecl'
        ? {
            kind: 'interface' as const,
            membersResolved: false,
            name: stmt.name,
            typeParams,
            fields: new Map<string, CraftType>(),
            optionalFields: new Set<string>(),
            memberOrigins,
            methods: new Map<string, FunctionType>(),
          }
        : {
            kind: 'struct' as const,
            membersResolved: false,
            name: stmt.name,
            isAmbient: stmt.kind === 'DeclareStruct',
            typeParams,
            fields: new Map<string, CraftType>(),
            optionalFields: new Set<string>(),
            memberOrigins,
            methods: new Map<string, FunctionType>(),
          };

    this.currentScope.define(stmt.name, {
      type: baseObj,
      isConst: true,
      isType: true,
      line: stmt.line,
      column: stmt.column,
    });
  }

  private resolveStructFields(stmt: StructDeclStmt | DeclareStructStmt | InterfaceDeclStmt): void {
    const symbol = this.currentScope.lookup(stmt.name, stmt.line, stmt.column);
    if (symbol.type.kind !== 'struct' && symbol.type.kind !== 'interface') return;

    const structType: StructType | InterfaceType = symbol.type;
    const prevScope = this.currentScope;

    if (structType.typeParams && stmt.typeParams) {
      this.currentScope = new Scope(prevScope);
      stmt.typeParams.forEach((tp, idx) => {
        this.currentScope.define(tp.name, {
          type: structType.typeParams![idx],
          isConst: true,
          isType: true,
          line: tp.line,
          column: tp.column,
        });
      });
    }

    try {
      for (const field of stmt.fields) {
        if (structType.fields.has(field.name) || structType.methods.has(field.name)) {
          throw new CraftError(
            'TypeChecker',
            `Miembro duplicado '${field.name}' en '${stmt.name}'`,
            field.line,
            field.column
          );
        }
        const fieldType = this.resolveType(field.typeAnnotation);
        if (areTypesEqual(fieldType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El campo '${field.name}' no puede ser 'void'`,
            field.line,
            field.column
          );
        }
        const effectiveType = field.optional ? makeUnion([fieldType, NULL_TYPE]) : fieldType;
        structType.fields.set(field.name, effectiveType);
        this.fieldTypes.set(field, effectiveType);
        if (field.optional) structType.optionalFields!.add(field.name);
      }

      for (const method of stmt.methods) {
        if (stmt.kind === 'StructDecl' && method.name === 'constructor') {
          throw new CraftError('TypeChecker', "El método 'constructor' está reservado para la inicialización de structs", method.line, method.column);
        }
        if (structType.fields.has(method.name) || structType.methods.has(method.name)) {
          throw new CraftError(
            'TypeChecker',
            `Miembro duplicado '${method.name}' en '${stmt.name}'`,
            method.line,
            method.column
          );
        }
        if (method.typeParams && method.typeParams.length > 0) {
          throw new CraftError(
            'TypeChecker',
            'Los métodos de struct aún no soportan sus propios parámetros genéricos',
            method.line,
            method.column
          );
        }
        const paramTypes: CraftType[] = [];
        const seenParams = new Set<string>();
        for (const param of method.params) {
          if (seenParams.has(param.name)) {
            throw new CraftError(
              'TypeChecker',
              `Parámetro duplicado '${param.name}'`,
              param.line,
              param.column
            );
          }
          seenParams.add(param.name);
          const pt = this.resolveType(param.typeAnnotation);
          if (areTypesEqual(pt, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `El parámetro '${param.name}' no puede ser 'void'`,
              param.line,
              param.column
            );
          }
          paramTypes.push(pt);
          this.parameterTypes.set(param, param.optional ? makeUnion([pt, NULL_TYPE]) : pt);
        }

        const isAsync = method.kind === 'FnDecl' && Boolean(method.isAsync);
        let returnType: CraftType;
        if (isAsync) {
          returnType = method.returnType
            ? this.resolveType(method.returnType)
            : { kind: 'promise', valueType: VOID_TYPE };
          if (returnType.kind !== 'promise') {
            throw new CraftError(
              'TypeChecker',
              `El método 'async' '${method.name}' debe retornar 'Promise<T>'`,
              method.line,
              method.column
            );
          }
        } else {
          returnType = method.returnType ? this.resolveType(method.returnType) : VOID_TYPE;
        }

        const signature: FunctionType = {
          kind: 'function',
          isAsync,
          params: paramTypes,
          requiredParams: method.params.filter(p => !p.optional && !p.hasDefault).length,
          defaultParams: method.params.flatMap((p, i) => p.hasDefault ? [i] : []),
          returnType,
        };
        structType.methods.set(method.name, signature);
        this.functionTypes.set(method, signature);
      }
      structType.membersResolved = true;
    } finally {
      this.currentScope = prevScope;
    }
  }

  private checkStructMethods(stmt: StructDeclStmt): void {
    const symbol = this.currentScope.lookup(stmt.name, stmt.line, stmt.column);
    if (symbol.type.kind !== 'struct') return;

    const structType: StructType = symbol.type;
    const thisType: CraftType =
      structType.typeParams && structType.typeParams.length > 0
        ? instantiateStruct(structType, structType.typeParams)
        : structType;

    for (const method of stmt.methods) {
      const sig = structType.methods.get(method.name);
      if (!sig) continue;

      const prevScope = this.currentScope;
      const prevReturn = this.currentReturnType;
      const prevCollected = this.collectedReturns;
      const prevLoop = this.loopDepth;
      const prevThis = this.currentThisType;
      const prevIsAsync = this.currentIsAsync;

      this.currentScope = new Scope(prevScope, true);
      this.currentReturnType = sig.returnType;
      this.collectedReturns = null;
      this.loopDepth = 0;
      this.currentThisType = thisType;
      this.currentIsAsync = method.isAsync ?? false;

      if (structType.typeParams && stmt.typeParams) {
        stmt.typeParams.forEach((tp, idx) => {
          this.currentScope.define(tp.name, {
            type: structType.typeParams![idx],
            isConst: true,
            isType: true,
            line: tp.line,
            column: tp.column,
          });
        });
      }

      try {
        this.bindParameters(method.params, sig.params.map((_, idx) => parameterType(sig, idx)));
        this.checkStatements(method.body.statements);
      } finally {
        this.currentScope = prevScope;
        this.currentReturnType = prevReturn;
        this.collectedReturns = prevCollected;
        this.loopDepth = prevLoop;
        this.currentThisType = prevThis;
        this.currentIsAsync = prevIsAsync;
      }

      const requiresReturn = method.isAsync
        ? sig.returnType.kind === 'promise' &&
          !areTypesEqual(sig.returnType.valueType, VOID_TYPE)
        : !areTypesEqual(sig.returnType, VOID_TYPE);

      if (requiresReturn && !this.definitelyReturns(method.body)) {
        throw new CraftError(
          'TypeChecker',
          `El método '${stmt.name}.${method.name}' debe devolver un valor en todas sus rutas`,
          method.line,
          method.column
        );
      }
    }
  }

  private checkImport(stmt: Extract<Statement, { kind: 'Import' }>): void {
    const declared = this.declaredModules.get(stmt.source);
    stmt.isExternal = declared !== undefined;
    let moduleExports: Map<string, ExportedSymbol>;

    if (declared) {
      moduleExports = declared;
    } else {
      if (!this.resolveImport) {
        throw new CraftError(
          'TypeChecker',
          'No hay un resolvedor de módulos configurado para procesar importaciones',
          stmt.line,
          stmt.column
        );
      }
      moduleExports = this.resolveImport(stmt.source, stmt.line, stmt.column);
    }

    for (const spec of stmt.specifiers) {
      const exported = moduleExports.get(spec.imported);
      if (!exported) {
        throw new CraftError(
          'TypeChecker',
          `El módulo '${stmt.source}' no exporta '${spec.imported}'`,
          spec.line,
          spec.column
        );
      }

      // Los alias son type-only aunque expandan a un struct real.
      spec.isTypeOnly = Boolean(exported.isType &&
        (exported.typeAlias || exported.type.kind === 'interface' ||
          (exported.type.kind === 'struct' && exported.type.isAmbient)));
      if (exported.typeAlias) {
        if (spec.local === 'Promise') {
          throw new CraftError('TypeChecker', "No se puede importar un alias con el nombre reservado 'Promise'", spec.line, spec.column);
        }
        const alias = exported.typeAlias;
        this.aliasOccurrences.push({ name: spec.imported, line: spec.line, column: spec.column,
          alias, type: exported.type, binding: !spec.aliasPosition });
        if (spec.aliasPosition) {
          this.aliasOccurrences.push({ name: spec.local, ...spec.aliasPosition,
            alias, type: exported.type, binding: true });
        }
      }

      this.currentScope.define(spec.local, {
        type: exported.type,
        typeAlias: exported.typeAlias,
        isConst: true,
        liveImport: !exported.isConst,
        isType: exported.isType,
        line: spec.line,
        column: spec.column,
      });
    }
  }

  private buildFunctionSignature(stmt: FnDeclStmt | DeclareFnStmt): FunctionType {
    let typeParams: TypeVarType[] | undefined;
    const prevScope = this.currentScope;

    if (stmt.typeParams && stmt.typeParams.length > 0) {
      const seenTp = new Set<string>();
      typeParams = stmt.typeParams.map((tp) => {
        if (seenTp.has(tp.name)) {
          throw new CraftError(
            'TypeChecker',
            `Parámetro de tipo duplicado '${tp.name}' en '${stmt.name}'`,
            tp.line,
            tp.column
          );
        }
        seenTp.add(tp.name);
        return { kind: 'typeVar', name: tp.name };
      });

      this.currentScope = new Scope(prevScope);
      stmt.typeParams.forEach((tp, idx) => {
        this.currentScope.define(tp.name, {
          type: typeParams![idx],
          isConst: true,
          isType: true,
          line: tp.line,
          column: tp.column,
        });
      });
    }

    const paramTypes: CraftType[] = [];
    let returnType: CraftType = VOID_TYPE;
    const isAsync = stmt.kind === 'FnDecl' && Boolean(stmt.isAsync);

    try {
      const seenParams = new Set<string>();
      for (const param of stmt.params) {
        if (seenParams.has(param.name)) {
          throw new CraftError(
            'TypeChecker',
            `Parámetro duplicado '${param.name}' en '${stmt.name}'`,
            param.line,
            param.column
          );
        }
        seenParams.add(param.name);

        const paramType = this.resolveType(param.typeAnnotation);
        if (areTypesEqual(paramType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El parámetro '${param.name}' no puede ser de tipo 'void'`,
            param.line,
            param.column
          );
        }
        paramTypes.push(paramType);
        this.parameterTypes.set(param, param.optional ? makeUnion([paramType, NULL_TYPE]) : paramType);
      }

      if (isAsync) {
        returnType = stmt.returnType
          ? this.resolveType(stmt.returnType)
          : { kind: 'promise', valueType: VOID_TYPE };
        if (returnType.kind !== 'promise') {
          throw new CraftError(
            'TypeChecker',
            `La función 'async' '${stmt.name}' debe retornar 'Promise<T>'`,
            stmt.line,
            stmt.column
          );
        }
      } else {
        returnType = stmt.returnType ? this.resolveType(stmt.returnType) : VOID_TYPE;
      }
    } finally {
      this.currentScope = prevScope;
    }

    const signature: FunctionType = {
      kind: 'function',
      isAsync,
      typeParams,
      params: paramTypes,
      requiredParams: stmt.params.filter(p => !p.optional && !p.hasDefault).length,
      defaultParams: stmt.params.flatMap((p, i) => p.hasDefault ? [i] : []),
      returnType,
    };
    this.functionTypes.set(stmt, signature);
    return signature;
  }

  private registerFunctionSignature(stmt: FnDeclStmt | DeclareFnStmt): void {
    const fnType = this.buildFunctionSignature(stmt);
    this.currentScope.define(stmt.name, {
      type: fnType,
      isConst: true,
      ambient: stmt.kind === 'DeclareFn',
      isType: false,
      line: stmt.line,
      column: stmt.column,
    });
  }

  private registerDeclareVar(stmt: DeclareVarStmt): void {
    const varType = this.resolveType(stmt.typeAnnotation);
    if (areTypesEqual(varType, VOID_TYPE)) {
      throw new CraftError(
        'TypeChecker',
        `La variable '${stmt.name}' no puede ser de tipo 'void'`,
        stmt.line,
        stmt.column
      );
    }
    this.currentScope.define(stmt.name, {
      type: varType,
      isConst: stmt.isConst,
      ambient: true,
      isType: false,
      line: stmt.line,
      column: stmt.column,
    });
  }

  private registerDeclaredModule(stmt: DeclareModuleStmt): void {
    if (this.declaredModules.has(stmt.moduleName)) {
      throw new CraftError(
        'TypeChecker',
        `El módulo '${stmt.moduleName}' ya fue declarado`,
        stmt.line,
        stmt.column
      );
    }

    const modExports = new Map<string, ExportedSymbol>();
    const prevScope = this.currentScope;
    this.currentScope = new Scope(prevScope);

    try {
      for (const decl of stmt.declarations) {
        if (decl.kind === 'DeclareStruct') {
          this.registerStructShell(decl);
        }
      }
      for (const decl of stmt.declarations) {
        if (decl.kind === 'DeclareStruct') {
          this.resolveStructFields(decl);
          const sym = this.currentScope.lookup(decl.name, decl.line, decl.column);
          modExports.set(decl.name, { type: sym.type, isConst: true, isType: true });
        }
      }
      for (const decl of stmt.declarations) {
        if (decl.kind === 'DeclareVar') {
          const varType = this.resolveType(decl.typeAnnotation);
          if (areTypesEqual(varType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `La variable '${decl.name}' no puede ser de tipo 'void'`,
              decl.line,
              decl.column
            );
          }
          modExports.set(decl.name, { type: varType, isConst: decl.isConst, isType: false });
        } else if (decl.kind === 'DeclareFn') {
          const fnType = this.buildFunctionSignature(decl);
          modExports.set(decl.name, { type: fnType, isConst: true, isType: false });
        }
      }
    } finally {
      this.currentScope = prevScope;
    }

    this.declaredModules.set(stmt.moduleName, modExports);
  }

  private checkStatement(stmt: Statement): void {
    switch (stmt.kind) {
      case 'Import':
      case 'DeclareVar':
      case 'DeclareFn':
      case 'DeclareStruct':
      case 'DeclareModule':
      case 'InterfaceDecl':
      case 'TypeAlias':
        break;

      case 'StructDecl':
        this.checkStructMethods(stmt);
        break;

      case 'Export': {
        this.checkStatement(stmt.declaration);
        const exportedName = stmt.declaration.name;
        const symbol = this.currentScope.lookup(
          exportedName,
          stmt.declaration.line,
          stmt.declaration.column
        );
        this.exports.set(exportedName, {
          type: symbol.type,
          isConst: symbol.isConst,
          isType: symbol.isType,
          ...(symbol.typeAlias ? { typeAlias: symbol.typeAlias } : {}),
        });
        break;
      }

      case 'VarDecl': {
        const declaredType = stmt.typeAnnotation ? this.resolveType(stmt.typeAnnotation) : undefined;
        if (declaredType && areTypesEqual(declaredType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `La variable '${stmt.name}' no puede tener tipo 'void'`,
            stmt.line,
            stmt.column
          );
        }

        const initType = this.checkExpression(stmt.initializer, declaredType);

        if (areTypesEqual(initType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `No se puede asignar un valor de tipo 'void' a '${stmt.name}'`,
            stmt.line,
            stmt.column
          );
        }

        let finalType: CraftType;
        if (declaredType) {
          if (!isAssignable(declaredType, initType)) {
            throw new CraftError(
              'TypeChecker',
              `No se puede asignar tipo '${typeToString(initType)}' a '${stmt.name}' de tipo '${typeToString(declaredType)}'`,
              stmt.line,
              stmt.column
            );
          }
          finalType = declaredType;
        } else {
          if (initType.kind === 'emptyArray') {
            throw new CraftError(
              'TypeChecker',
              `No se puede inferir el tipo de un arreglo vacío '[]' en '${stmt.name}'. Añade una anotación de tipo (ej: number[])`,
              stmt.line,
              stmt.column
            );
          }
          if (areTypesEqual(initType, NULL_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `No se puede inferir el tipo de '${stmt.name}' solo con 'null'. Añade una anotación de tipo (ej: string | null)`,
              stmt.line,
              stmt.column
            );
          }
          finalType = initType;
        }

        this.declarationTypes.set(stmt, finalType);
        this.currentScope.define(stmt.name, {
          type: finalType,
          isConst: stmt.isConst,
          isType: false,
          line: stmt.line,
          column: stmt.column,
        });
        break;
      }

      case 'DestructureDecl': {
        const declaredType = stmt.typeAnnotation ? this.resolveType(stmt.typeAnnotation) : undefined;
        if (declaredType && areTypesEqual(declaredType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            "No se puede desestructurar con tipo 'void'",
            stmt.line,
            stmt.column
          );
        }

        const initType = this.checkExpression(stmt.initializer, declaredType);
        if (declaredType && !isAssignable(declaredType, initType)) {
          throw new CraftError(
            'TypeChecker',
            `No se puede asignar tipo '${typeToString(initType)}' a '${typeToString(declaredType)}'`,
            stmt.line,
            stmt.column
          );
        }

        const targetType = declaredType ?? initType;
        this.declarationTypes.set(stmt, targetType);
        if (this.accessorMayMutateBindings(targetType)) this.currentScope.invalidateMutableNarrowing();

        if (stmt.patternKind === 'object') {
          if (!isRecordType(targetType)) {
            throw new CraftError(
              'TypeChecker',
              `Solo se puede desestructurar con '{ ... }' un 'struct', 'interface' o intersección de registros, se encontró '${typeToString(targetType)}'`,
              stmt.initializer.line,
              stmt.initializer.column
            );
          }

          for (const prop of stmt.objectProps ?? []) {
            const fieldType = targetType.fields.get(prop.property);
            if (!fieldType) {
              throw new CraftError(
                'TypeChecker',
                `El tipo '${typeToString(targetType)}' no tiene el campo '${prop.property}'`,
                prop.line,
                prop.column
              );
            }
            this.currentScope.define(prop.alias, {
              type: fieldType,
              isConst: stmt.isConst,
              isType: false,
              line: prop.line,
              column: prop.column,
            });
          }
        } else {
          if (targetType.kind === 'emptyArray') {
            throw new CraftError(
              'TypeChecker',
              "No se puede desestructurar un arreglo vacío '[]' sin tipo conocido",
              stmt.initializer.line,
              stmt.initializer.column
            );
          }
          const shapes = tupleAlternatives(targetType);
          if (targetType.kind !== 'array' && !shapes) {
            throw new CraftError(
              'TypeChecker',
              `Solo se puede desestructurar con '[ ... ]' un arreglo o tupla, se encontró '${typeToString(targetType)}'`,
              stmt.initializer.line,
              stmt.initializer.column
            );
          }

          for (const [index, el] of (stmt.arrayElems ?? []).entries()) {
            let itemType: CraftType;
            if (shapes) {
              const bindingType = tupleBindingType(shapes, index, el.isRest);
              if (!bindingType) {
                throw new CraftError('TypeChecker',
                  `Desestructuración fuera de rango: alguna tupla no tiene la posición ${index}`,
                  el.line, el.column);
              }
              itemType = bindingType;
            } else if (targetType.kind === 'array') {
              itemType = el.isRest ? targetType : targetType.elementType;
            } else {
              throw new Error('Tipo de colección no comprobado');
            }
            this.currentScope.define(el.name, {
              type: itemType,
              isConst: stmt.isConst,
              isType: false,
              line: el.line,
              column: el.column,
            });
          }
        }
        break;
      }

      case 'FnDecl': {
        const fnSymbol = this.currentScope.lookup(stmt.name, stmt.line, stmt.column);
        if (fnSymbol.type.kind !== 'function') break;

        const previousScope = this.currentScope;
        const previousReturnType = this.currentReturnType;
        const previousCollected = this.collectedReturns;
        const previousLoopDepth = this.loopDepth;
        const previousThisType = this.currentThisType;
        const previousIsAsync = this.currentIsAsync;

        this.currentThisType = null;
        this.currentIsAsync = stmt.isAsync ?? false;
        this.currentScope = new Scope(previousScope, true);
        this.currentReturnType = fnSymbol.type.returnType;
        this.collectedReturns = null;
        this.loopDepth = 0;

        if (fnSymbol.type.typeParams && stmt.typeParams) {
          stmt.typeParams.forEach((tp, idx) => {
            this.currentScope.define(tp.name, {
              type: fnSymbol.type.kind === 'function' ? fnSymbol.type.typeParams![idx] : VOID_TYPE,
              isConst: true,
              isType: true,
              line: tp.line,
              column: tp.column,
            });
          });
        }

        try {
          this.bindParameters(stmt.params, fnSymbol.type.params.map((_, idx) =>
            parameterType(fnSymbol.type as FunctionType, idx)));
          this.checkStatements(stmt.body.statements);
        } finally {
          this.currentScope = previousScope;
          this.currentReturnType = previousReturnType;
          this.collectedReturns = previousCollected;
          this.loopDepth = previousLoopDepth;
          this.currentThisType = previousThisType;
          this.currentIsAsync = previousIsAsync;
        }

        const requiresReturn =
          fnSymbol.type.kind === 'function' &&
          (stmt.isAsync
            ? fnSymbol.type.returnType.kind === 'promise' &&
              !areTypesEqual(fnSymbol.type.returnType.valueType, VOID_TYPE)
            : !areTypesEqual(fnSymbol.type.returnType, VOID_TYPE));

        if (requiresReturn && !this.definitelyReturns(stmt.body)) {
          throw new CraftError(
            'TypeChecker',
            `La función '${stmt.name}' debe devolver un valor en todas sus rutas`,
            stmt.line,
            stmt.column
          );
        }
        break;
      }

      case 'Block':
        this.checkBlock(stmt);
        break;

      case 'If':
        this.checkIf(stmt);
        break;

      case 'While': {
        // Una iteración anterior pudo mutar las variables refinadas fuera del
        // bucle. Solo el guard de esta iteración aporta hechos nuevos.
        if (this.mayInvalidateFacts(stmt.condition) || this.mayInvalidateFacts(stmt.body)) {
          this.currentScope.invalidateMutableNarrowing();
        }
        const condType = this.checkExpression(stmt.condition);
        if (!isAssignable(BOOLEAN_TYPE, condType)) {
          throw new CraftError(
            'TypeChecker',
            `La condición del 'while' debe ser 'boolean', se encontró '${typeToString(condType)}'`,
            stmt.condition.line,
            stmt.condition.column
          );
        }
        const narrow = this.analyzeCondition(stmt.condition);
        this.loopDepth++;
        try {
          this.withNarrowing(narrow.whenTrue, () => {
            this.checkBlock(stmt.body);
          });
        } finally {
          this.loopDepth--;
        }
        break;
      }

      case 'For':
        this.checkFor(stmt);
        break;

      case 'ForIn':
        this.checkForIn(stmt);
        break;

      case 'Break':
        if (this.loopDepth === 0) {
          throw new CraftError(
            'TypeChecker',
            "'break' solo puede usarse dentro de un bucle ('for' o 'while')",
            stmt.line,
            stmt.column
          );
        }
        break;

      case 'Continue':
        if (this.loopDepth === 0) {
          throw new CraftError(
            'TypeChecker',
            "'continue' solo puede usarse dentro de un bucle ('for' o 'while')",
            stmt.line,
            stmt.column
          );
        }
        break;

      case 'Return': {
        if (this.collectedReturns !== null) {
          if (!stmt.value) {
            this.collectedReturns.push(VOID_TYPE);
          } else {
            this.collectedReturns.push(this.checkExpression(stmt.value, this.collectedReturnContext));
          }
          break;
        }

        if (this.currentReturnType === null) {
          throw new CraftError(
            'TypeChecker',
            "'return' solo puede usarse dentro de una función",
            stmt.line,
            stmt.column
          );
        }

        const expectedReturn =
          this.currentIsAsync && this.currentReturnType.kind === 'promise'
            ? this.currentReturnType.valueType
            : this.currentReturnType;

        if (!stmt.value) {
          if (!areTypesEqual(expectedReturn, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `Se esperaba retornar un valor de tipo '${typeToString(expectedReturn)}'`,
              stmt.line,
              stmt.column
            );
          }
        } else {
          if (areTypesEqual(expectedReturn, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "Una función 'void' no puede retornar un valor",
              stmt.line,
              stmt.column
            );
          }
          const valueType = this.checkExpression(stmt.value, expectedReturn);
          if (
            !isAssignable(expectedReturn, valueType) &&
            !(this.currentIsAsync && isAssignable(expectedReturn, this.awaitedType(valueType)))
          ) {
            throw new CraftError(
              'TypeChecker',
              `Tipo de retorno incompatible: se esperaba '${typeToString(expectedReturn)}', se encontró '${typeToString(valueType)}'`,
              stmt.value.line,
              stmt.value.column
            );
          }
        }
        break;
      }

      case 'Print': {
        const exprType = this.checkExpression(stmt.expression);
        if (areTypesEqual(exprType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            "No se puede imprimir una expresión de tipo 'void'",
            stmt.expression.line,
            stmt.expression.column
          );
        }
        break;
      }

      case 'Throw': {
        const exprType = this.checkExpression(stmt.expression);
        if (areTypesEqual(exprType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            "No se puede lanzar ('throw') una expresión de tipo 'void'",
            stmt.expression.line,
            stmt.expression.column
          );
        }
        break;
      }

      case 'Try': {
        this.checkBlock(stmt.tryBlock);

        if (stmt.catchClause) {
          const previousScope = this.currentScope;
          this.currentScope = new Scope(previousScope);
          try {
            if (stmt.catchClause.paramName) {
              let paramType: CraftType = UNKNOWN_TYPE;
              if (stmt.catchClause.paramType) {
                paramType = this.resolveType(stmt.catchClause.paramType);
                if (areTypesEqual(paramType, VOID_TYPE)) {
                  throw new CraftError(
                    'TypeChecker',
                    "El parámetro del 'catch' no puede ser de tipo 'void'",
                    stmt.catchClause.line,
                    stmt.catchClause.column
                  );
                }
              }
              this.currentScope.define(stmt.catchClause.paramName, {
                type: paramType,
                isConst: false,
                isType: false,
                line: stmt.catchClause.line,
                column: stmt.catchClause.column,
              });
            }
            this.checkStatements(stmt.catchClause.body.statements);
          } finally {
            this.currentScope = previousScope;
          }
        }

        if (stmt.finallyBlock) {
          this.checkBlock(stmt.finallyBlock);
        }
        break;
      }

      case 'ExprStmt': {
        const result = this.checkExpression(stmt.expression);
        let expression = stmt.expression;
        while (expression.kind === 'Grouping') expression = expression.expression;
        // El statement completo se ejecutó: para un binding directo, el
        // valor resultante de ??= es el valor actual. No propagar hechos
        // desde expresiones condicionales, índices o propiedades mutables.
        if (expression.kind === 'Assign' && expression.operator === '??=' &&
            expression.target.kind === 'Identifier') {
          this.currentScope.narrow(expression.target.name, result);
        }
        break;
      }

      case 'MatchStmt':
        this.checkMatchStmt(stmt);
        break;
    }
  }

  private checkFor(stmt: ForStmt): void {
    const previousScope = this.currentScope;
    this.currentScope = new Scope(previousScope);

    try {
      if (stmt.initializer) {
        this.checkStatement(stmt.initializer);
      }

      if (this.mayInvalidateFacts(stmt.condition) || this.mayInvalidateFacts(stmt.increment) || this.mayInvalidateFacts(stmt.body)) {
        this.currentScope.invalidateMutableNarrowing();
      }
      if (stmt.condition) {
        const condType = this.checkExpression(stmt.condition);
        if (!isAssignable(BOOLEAN_TYPE, condType)) {
          throw new CraftError(
            'TypeChecker',
            `La condición del 'for' debe ser 'boolean', se encontró '${typeToString(condType)}'`,
            stmt.condition.line,
            stmt.condition.column
          );
        }
      }

      if (stmt.increment) {
        this.checkExpression(stmt.increment);
      }

      this.loopDepth++;
      try {
        this.checkBlock(stmt.body);
      } finally {
        this.loopDepth--;
      }
    } finally {
      this.currentScope = previousScope;
    }
  }

  private checkForIn(stmt: ForInStmt): void {
    const iterableType = this.checkExpression(stmt.iterable);

    const shapes = tupleAlternatives(iterableType);
    const tupleElements = shapes?.flatMap(t => t.elements) ?? [];
    let elementType: CraftType;
    if (iterableType.kind === 'array') {
      elementType = iterableType.elementType;
    } else if (tupleElements.length) {
      elementType = makeUnion(tupleElements);
    } else if (iterableType.kind === 'emptyArray' || shapes) {
      if (!stmt.typeAnnotation) {
        throw new CraftError(
          'TypeChecker',
          "No se puede inferir el tipo de elemento al iterar un arreglo o tupla vacío '[]'",
          stmt.iterable.line,
          stmt.iterable.column
        );
      }
      elementType = this.resolveType(stmt.typeAnnotation);
    } else {
      throw new CraftError(
        'TypeChecker',
        `Solo se pueden iterar arreglos o tuplas con 'for ... in', se encontró '${typeToString(iterableType)}'`,
        stmt.iterable.line,
        stmt.iterable.column
      );
    }

    let finalVarType = elementType;
    if (stmt.typeAnnotation) {
      const declaredType = this.resolveType(stmt.typeAnnotation);
      if (areTypesEqual(declaredType, VOID_TYPE)) {
        throw new CraftError(
          'TypeChecker',
          `La variable '${stmt.variable}' no puede ser de tipo 'void'`,
          stmt.line,
          stmt.column
        );
      }
      if (!isAssignable(declaredType, elementType)) {
        throw new CraftError(
          'TypeChecker',
          `Tipo incompatible en 'for ... in': los elementos son '${typeToString(elementType)}', no '${typeToString(declaredType)}'`,
          stmt.line,
          stmt.column
        );
      }
      finalVarType = declaredType;
    }

    this.declarationTypes.set(stmt, finalVarType);
    const previousScope = this.currentScope;
    this.currentScope = new Scope(previousScope);

    try {
      this.currentScope.define(stmt.variable, {
        type: finalVarType,
        isConst: stmt.isConst,
        isType: false,
        line: stmt.line,
        column: stmt.column,
      });

      if (this.accessorMayMutateBindings(iterableType) || this.mayInvalidateFacts(stmt.body)) {
        this.currentScope.invalidateMutableNarrowing();
      }
      this.loopDepth++;
      try {
        this.checkBlock(stmt.body);
      } finally {
        this.loopDepth--;
      }
    } finally {
      this.currentScope = previousScope;
    }
  }

  private checkBlock(block: BlockStmt): void {
    const previousScope = this.currentScope;
    this.currentScope = new Scope(previousScope);
    try {
      this.checkStatements(block.statements);
    } finally {
      this.currentScope = previousScope;
    }
  }

  private checkIf(stmt: IfStmt): void {
    const condType = this.checkExpression(stmt.condition);
    if (!isAssignable(BOOLEAN_TYPE, condType)) {
      throw new CraftError(
        'TypeChecker',
        `La condición del 'if' debe ser 'boolean', se encontró '${typeToString(condType)}'`,
        stmt.condition.line,
        stmt.condition.column
      );
    }

    const narrow = this.analyzeCondition(stmt.condition);

    this.withNarrowing(narrow.whenTrue, () => {
      this.checkBlock(stmt.thenBranch);
    });

    if (stmt.elseBranch) {
      this.withNarrowing(narrow.whenFalse, () => {
        if (stmt.elseBranch!.kind === 'If') {
          this.checkIf(stmt.elseBranch!);
        } else {
          this.checkBlock(stmt.elseBranch!);
        }
      });
    }

    const thenExits = this.definitelyTerminates(stmt.thenBranch);
    const elseExits = stmt.elseBranch ? this.definitelyTerminates(stmt.elseBranch) : false;

    if (thenExits && !elseExits) {
      for (const [name, type] of this.retainedFacts(narrow.whenFalse, stmt.elseBranch)) {
        this.currentScope.narrow(name, type);
      }
    } else if (!thenExits && elseExits) {
      for (const [name, type] of this.retainedFacts(narrow.whenTrue, stmt.thenBranch)) {
        this.currentScope.narrow(name, type);
      }
    }
  }

  private analyzeMatchPatterns(
    subject: Expression,
    arms: Array<{ patterns: MatchPattern[]; line: number; column: number }>,
    matchLine: number,
    matchColumn: number
  ): {
    subjectType: CraftType;
    exhaustive: boolean;
    armNarrowTypes: Array<CraftType | undefined>;
  } {
    const subjectType = this.checkExpression(subject);
    if (areTypesEqual(subjectType, VOID_TYPE)) {
      throw new CraftError(
        'TypeChecker',
        "No se puede hacer 'match' sobre un valor de tipo 'void'",
        subject.line,
        subject.column
      );
    }

    if (arms.length === 0) {
      throw new CraftError(
        'TypeChecker',
        "El 'match' debe tener al menos una rama",
        matchLine,
        matchColumn
      );
    }

    const seenLiterals = new Set<string>();
    let sawWildcard = false;
    const covered: CraftType[] = [];
    const armNarrowTypes: Array<CraftType | undefined> = [];

    for (const arm of arms) {
      if (sawWildcard) {
        throw new CraftError(
          'TypeChecker',
          "Rama inalcanzable: no puede haber patrones después del comodín '_'",
          arm.line,
          arm.column
        );
      }

      const armTypes: CraftType[] = [];
      let armHasWildcard = false;

      for (const pattern of arm.patterns) {
        if (pattern.kind === 'WildcardPattern') {
          if (arm.patterns.length > 1) {
            throw new CraftError(
              'TypeChecker',
              "El comodín '_' debe ir solo en su rama",
              pattern.line,
              pattern.column
            );
          }
          sawWildcard = true;
          armHasWildcard = true;
          continue;
        }

        const litType: CraftType = pattern.value === null
          ? NULL_TYPE : { kind: 'literal', value: pattern.value };

        if (!isAssignable(subjectType, litType)) {
          throw new CraftError(
            'TypeChecker',
            `Patrón incompatible: '${typeToString(litType)}' no coincide con '${typeToString(subjectType)}'`,
            pattern.line,
            pattern.column
          );
        }

        const key = `${pattern.valueType}:${String(pattern.value)}`;
        if (seenLiterals.has(key)) {
          throw new CraftError(
            'TypeChecker',
            `Patrón duplicado en 'match': ${String(pattern.value)}`,
            pattern.line,
            pattern.column
          );
        }
        seenLiterals.add(key);

        covered.push(litType);
        armTypes.push(litType);
      }

      if (subject.kind === 'Identifier') {
        if (armHasWildcard) {
          armNarrowTypes.push(subtractLiterals(subjectType, covered));
        } else if (armTypes.length > 0) {
          armNarrowTypes.push(makeUnion(armTypes));
        } else {
          armNarrowTypes.push(undefined);
        }
      } else {
        armNarrowTypes.push(undefined);
      }
    }

    const exhaustive = sawWildcard || subtractLiterals(subjectType, covered) === undefined;

    return { subjectType, exhaustive, armNarrowTypes };
  }

  private checkMatchStmt(stmt: MatchStmt): void {
    const { exhaustive, armNarrowTypes } = this.analyzeMatchPatterns(
      stmt.subject,
      stmt.arms,
      stmt.line,
      stmt.column
    );

    if (exhaustive) {
      this.exhaustiveMatches.add(stmt);
    }

    stmt.arms.forEach((arm, idx) => {
      const narrowMap = new Map<string, CraftType>();
      const narrowType = armNarrowTypes[idx];
      if (stmt.subject.kind === 'Identifier' && narrowType) {
        narrowMap.set(stmt.subject.name, narrowType);
      }
      this.withNarrowing(narrowMap, () => {
        this.checkStatement(arm.body);
      });
    });
  }

  private checkMatchExpr(expr: MatchExpr, expectedType?: CraftType): CraftType {
    const { exhaustive, armNarrowTypes } = this.analyzeMatchPatterns(
      expr.subject,
      expr.arms,
      expr.line,
      expr.column
    );

    if (!exhaustive) {
      throw new CraftError(
        'TypeChecker',
        "La expresión 'match' debe ser exhaustiva (añade una rama '_' por defecto)",
        expr.line,
        expr.column
      );
    }

    const resultTypes: CraftType[] = [];

    expr.arms.forEach((arm, idx) => {
      const narrowMap = new Map<string, CraftType>();
      const narrowType = armNarrowTypes[idx];
      if (expr.subject.kind === 'Identifier' && narrowType) {
        narrowMap.set(expr.subject.name, narrowType);
      }

      const armType = this.withNarrowing(narrowMap, () =>
        this.checkExpression(arm.value, expectedType)
      );

      if (areTypesEqual(armType, VOID_TYPE)) {
        throw new CraftError(
          'TypeChecker',
          "Una rama de expresión 'match' no puede ser de tipo 'void'",
          arm.value.line,
          arm.value.column
        );
      }

      resultTypes.push(armType);
    });

    return makeUnion(resultTypes);
  }
  
  private withNarrowing<T>(narrowMap: Map<string, CraftType>, fn: () => T): T {
    // También una rama sin guard explícito es condicional. Sus nuevos
    // hechos (por ejemplo x ??= v) no se pueden instalar en el padre.
    const previousScope = this.currentScope;
    const scoped = new Scope(previousScope);
    for (const [name, type] of narrowMap) {
      scoped.narrow(name, type);
    }
    this.currentScope = scoped;
    try {
      return fn();
    } finally {
      this.currentScope = previousScope;
    }
  }

  // Análisis conservador: una llamada (incluidos callbacks), una asignación
  // o una suspensión pueden cambiar un binding mutable. No inspeccionamos el
  // cuerpo de una función que se declara pero todavía no se ejecuta.
  // Los campos de structs locales son datos. Los contratos estructurales,
  // structs externos y colecciones pueden proceder de JS con accesores.
  private accessorMayMutateBindings(type: CraftType | undefined): boolean {
    if (!type) return true;
    if (type.kind === 'union' || type.kind === 'intersection') {
      return type.types.some(t => this.accessorMayMutateBindings(t));
    }
    if (type.kind === 'struct') return !!type.isAmbient;
    return type.kind === 'interface' || type.kind === 'array' || type.kind === 'tuple';
  }

  private callMayMutateBindings(expr: Extract<Expression, { kind: 'Call' }>): boolean {
    if (expr.callee.kind !== 'Member') return true;
    const receiver = this.nodeTypes.get(expr.callee.object);
    if (!receiver) return true;
    // También métodos nativos pueden leer getters de una colección JS.
    if (this.accessorMayMutateBindings(receiver)) return true;
    return !(isAssignable(STRING_TYPE, receiver) || isAssignable(NUMBER_TYPE, receiver) ||
      isAssignable(BOOLEAN_TYPE, receiver));
  }

  private mayInvalidateFacts(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const obj = node as Record<string, unknown>;
    if (obj.kind === 'FnDecl' || obj.kind === 'ArrowFn' || obj.kind === 'StructDecl') return false;
    if (obj.kind === 'Call' && this.callMayMutateBindings(node as Extract<Expression, { kind: 'Call' }>)) return true;
    if ((obj.kind === 'Member' || obj.kind === 'Index') &&
        this.accessorMayMutateBindings(this.nodeTypes.get(obj.object as Expression))) return true;
    if ((obj.kind === 'Spread' || obj.kind === 'DestructureDecl' || obj.kind === 'ForIn') &&
        this.accessorMayMutateBindings(this.nodeTypes.get((
          obj.kind === 'Spread' ? obj.expression : obj.kind === 'ForIn' ? obj.iterable : obj.initializer
        ) as Expression))) return true;
    if (obj.kind === 'Await' || obj.kind === 'Assign' || obj.kind === 'Update') return true;
    return Object.values(obj).some(child => this.mayInvalidateFacts(child));
  }

  private retainedFacts(facts: Map<string, CraftType>, subsequent: unknown): Map<string, CraftType> {
    if (!this.mayInvalidateFacts(subsequent)) return new Map(facts);
    return new Map([...facts].filter(([name]) => this.currentScope.isStable(name)));
  }

  private analyzeCondition(expr: Expression): {
    whenTrue: Map<string, CraftType>;
    whenFalse: Map<string, CraftType>;
  } {
    const empty = {
      whenTrue: new Map<string, CraftType>(),
      whenFalse: new Map<string, CraftType>(),
    };

    if (expr.kind === 'Grouping') {
      return this.analyzeCondition(expr.expression);
    }

    if (expr.kind === 'Unary' && expr.operator === '!') {
      const inner = this.analyzeCondition(expr.operand);
      return { whenTrue: inner.whenFalse, whenFalse: inner.whenTrue };
    }

    if (expr.kind === 'Binary') {
      if (expr.operator === '==' || expr.operator === '!=') {
        const varNode = expr.left.kind === 'Identifier' ? expr.left
          : expr.right.kind === 'Identifier' ? expr.right : undefined;
        const literal = varNode && literalExpressionType(varNode === expr.left ? expr.right : expr.left);
        if (varNode && literal) {
          const currentType = this.currentScope.lookupType(varNode.name, varNode.line, varNode.column);
          if (isAssignable(currentType, literal)) {
            const remaining = subtractLiterals(currentType, [literal]);
            const equal = new Map<string, CraftType>([[varNode.name, literal]]);
            const notEqual = new Map<string, CraftType>();
            // No existe un tipo bottom: no inventar un tipo para ramas imposibles.
            if (remaining) notEqual.set(varNode.name, remaining);
            return expr.operator === '==' ? { whenTrue: equal, whenFalse: notEqual }
              : { whenTrue: notEqual, whenFalse: equal };
          }
        }
      }

      if (expr.operator === '&&') {
        const left = this.analyzeCondition(expr.left);
        // El análisis se repite tras comprobar toda la condición. Si el
        // lado derecho puede mutar un binding, no reinstalar hechos de la
        // izquierda al deducir nuevos hechos dentro de ese lado.
        const whenTrue = this.retainedFacts(left.whenTrue, expr.right);
        const right = this.withNarrowing(whenTrue, () => this.analyzeCondition(expr.right));
        for (const [k, v] of right.whenTrue) whenTrue.set(k, v);
        return { whenTrue, whenFalse: new Map() };
      }

      if (expr.operator === '||') {
        const left = this.analyzeCondition(expr.left);
        const whenFalse = this.retainedFacts(left.whenFalse, expr.right);
        const right = this.withNarrowing(whenFalse, () => this.analyzeCondition(expr.right));
        for (const [k, v] of right.whenFalse) whenFalse.set(k, v);
        return { whenTrue: new Map(), whenFalse };
      }
    }

    return empty;
  }

  private getExpectedTupleType(expectedType?: CraftType, arity?: number): TupleType | undefined {
    if (expectedType?.kind === 'tuple') return expectedType;
    if (expectedType?.kind !== 'union' || expectedType.types.some(t => t.kind === 'array')) return undefined;
    const tuples = expectedType.types.filter((t): t is TupleType => t.kind === 'tuple');
    if (tuples.length === 1) return tuples[0];
    const matching = tuples.filter(t => t.elements.length === arity);
    return matching.length === 1 ? matching[0] : undefined;
  }

  private inferenceContext(type: CraftType): CraftType | undefined {
    return !hasTypeVar(type) || hasLiteralConstraint(type) || this.getExpectedTupleType(type)
      ? type : undefined;
  }

  // Solo las expresiones literales con spreads de longitud conocida permiten
  // contextualizar a su vez un spread; una referencia a un array ordinario
  // no garantiza longitud, aunque actualmente contenga pocos elementos.
  private staticArrayLength(expr: Expression): number | undefined {
    if (expr.kind === 'Grouping') return this.staticArrayLength(expr.expression);
    if (expr.kind !== 'ArrayLiteral') return undefined;
    let length = 0;
    for (const element of expr.elements) {
      if (element.kind !== 'Spread') { length++; continue; }
      const spread = this.staticArrayLength(element.expression);
      if (spread === undefined) return undefined;
      length += spread;
    }
    return length;
  }

  private checkTupleUnionLiteral(expr: Extract<Expression, { kind: 'ArrayLiteral' }>, expected?: CraftType): CraftType | undefined {
    if (expected?.kind !== 'union' || expected.types.some(t => t.kind === 'array') ||
        expr.elements.some(t => t.kind === 'Spread')) return undefined;
    const candidates = expected.types.filter((t): t is TupleType =>
      t.kind === 'tuple' && t.elements.length === expr.elements.length);
    if (candidates.length < 2 || candidates.some(hasTypeVar)) return undefined;
    const actual = expr.elements.map((item, index) => {
      if (item.kind === 'Spread') throw new Error('Spread no comprobado');
      const context = makeUnion(candidates.map(t => t.elements[index]));
      const checked = this.checkExpression(item, context);
      // Aunque la unión contextual se simplifique a un primitivo, el
      // literal mismo sigue siendo exacto para elegir la forma completa.
      return literalExpressionType(item) ?? checked;
    });
    const compatible = candidates.find(t => t.elements.every((slot, index) => isAssignable(slot, actual[index])));
    if (!compatible) {
      throw new CraftError('TypeChecker',
        `Ninguna alternativa de tupla es compatible con '[${actual.map(typeToString).join(', ')}]'`,
        expr.line, expr.column);
    }
    return compatible;
  }

  private checkTupleLiteral(expr: Extract<Expression, { kind: 'ArrayLiteral' }>, expected: TupleType): CraftType {
    const elements: CraftType[] = [];
    const count = expected.elements.length;
    const append = (actual: CraftType, position: Position): void => {
      const index = elements.length;
      const slot = expected.elements[index];
      if (!slot) {
        throw new CraftError('TypeChecker', `Longitud incompatible: la tupla espera ${count} elemento(s)`, position.line, position.column);
      }
      if (areTypesEqual(actual, VOID_TYPE)) {
        throw new CraftError('TypeChecker', "Una tupla no puede contener elementos de tipo 'void'", position.line, position.column);
      }
      // Durante inferencia se conservan los tipos reales de las posiciones
      // genéricas. La segunda comprobación usa los argumentos ya sustituidos.
      if (hasTypeVar(slot)) {
        elements.push(actual);
      } else {
        if (!isAssignable(slot, actual)) {
          throw new CraftError('TypeChecker',
            `Elemento ${index + 1} de tupla incompatible: se esperaba '${typeToString(slot)}', se recibió '${typeToString(actual)}'`,
            position.line, position.column);
        }
        elements.push(slot);
      }
    };
    for (const item of expr.elements) {
      if (item.kind === 'Spread') {
        const length = this.staticArrayLength(item.expression);
        const context: TupleType | undefined = length === undefined ? undefined
          : { kind: 'tuple', elements: expected.elements.slice(elements.length, elements.length + length) };
        const spread = this.checkExpression(item.expression, context);
        if (this.accessorMayMutateBindings(spread)) this.currentScope.invalidateMutableNarrowing();
        if (spread.kind === 'emptyArray') continue;
        const shapes = tupleAlternatives(spread);
        if (!shapes || shapes.some(t => t.elements.length !== shapes[0].elements.length)) {
          throw new CraftError('TypeChecker',
            "Un spread dentro de una tupla requiere otra tupla de longitud conocida",
            item.line, item.column);
        }
        shapes[0].elements.forEach((_, index) => append(tupleBindingType(shapes, index, false)!, item));
      } else {
        const slot = expected.elements[elements.length];
        const actual = this.checkExpression(item, slot && this.inferenceContext(slot));
        append(actual, item);
      }
    }
    if (elements.length !== count) {
      throw new CraftError('TypeChecker',
        `Longitud incompatible: la tupla espera ${count} elemento(s), se recibieron ${elements.length}`,
        expr.line, expr.column);
    }
    return { kind: 'tuple', elements, position: expected.position };
  }

  // Un índice literal (o unión finita de ellos) determina las posiciones
  // posibles. Una lectura dinámica devuelve su unión; escribir a través de
  // ella solo es seguro cuando todas las posiciones tienen exactamente el
  // mismo tipo mutable. Los límites dinámicos conservan el runtime existente.
  private checkIndex(expr: Extract<Expression, { kind: 'Index' }>, write = false, objType = this.checkExpression(expr.object)): CraftType {
    if (containsNull(objType)) {
      throw new CraftError('TypeChecker',
        `El arreglo o tupla de tipo '${typeToString(objType)}' puede ser 'null'. Compruébalo antes de indexarlo`,
        expr.object.line, expr.object.column);
    }
    const shapes = tupleAlternatives(objType);
    if (objType.kind !== 'array' && !shapes) {
      throw new CraftError('TypeChecker',
        `Solo se puede indexar un arreglo o tupla, se encontró '${typeToString(objType)}'`,
        expr.object.line, expr.object.column);
    }
    const indexType = this.checkExpression(expr.index);
    if (!isAssignable(NUMBER_TYPE, indexType)) {
      throw new CraftError('TypeChecker',
        `El índice de un arreglo o tupla debe ser 'number', se encontró '${typeToString(indexType)}'`,
        expr.index.line, expr.index.column);
    }
    // La lectura comprobada puede disparar un getter de un array externo.
    if (!write) this.currentScope.invalidateMutableNarrowing();
    if (objType.kind === 'array') return objType.elementType;
    const literal = literalExpressionType(expr.index);
    const candidates = literal ? [literal] : indexType.kind === 'union' ? indexType.types : [indexType];
    let slots = shapes!.flatMap(t => t.elements);
    if (candidates.every(t => t.kind === 'literal' && typeof t.value === 'number')) {
      slots = candidates.flatMap(t => {
        const index = (t as Extract<CraftType, { kind: 'literal' }>).value as number;
        return shapes!.map(shape => {
          if (!Number.isInteger(index) || index < 0 || index >= shape.elements.length) {
            throw new CraftError('TypeChecker',
              `Índice de tupla fuera de rango: ${index} (longitud ${shape.elements.length})`,
              expr.index.line, expr.index.column);
          }
          return shape.elements[index];
        });
      });
    }
    if (!slots.length) {
      throw new CraftError('TypeChecker', 'No se puede indexar una tupla vacía', expr.index.line, expr.index.column);
    }
    if (write && slots.some(t => !areTypesEqual(t, slots[0]))) {
      throw new CraftError('TypeChecker',
        'No se puede modificar una tupla heterogénea con un índice que puede señalar tipos distintos',
        expr.index.line, expr.index.column);
    }
    return write ? slots[0] : makeUnion(slots);
  }

  private getExpectedArrayElementType(expectedType?: CraftType): CraftType | undefined {
    if (!expectedType) return undefined;
    if (expectedType.kind === 'array') return expectedType.elementType;
    if (expectedType.kind === 'union') {
      const arrayMembers = expectedType.types.filter((t) => t.kind === 'array');
      if (arrayMembers.length === 1 && arrayMembers[0].kind === 'array') {
        return arrayMembers[0].elementType;
      }
    }
    return undefined;
  }

  private getExpectedFunctionType(
    expectedType?: CraftType
  ): Extract<CraftType, { kind: 'function' }> | undefined {
    if (!expectedType) return undefined;
    if (expectedType.kind === 'function') return expectedType;
    if (expectedType.kind === 'union') {
      const fnMembers = expectedType.types.filter((t) => t.kind === 'function');
      if (fnMembers.length === 1 && fnMembers[0].kind === 'function') {
        return fnMembers[0];
      }
    }
    return undefined;
  }

  // Paréntesis no deben impedir que una flecha reciba su contexto.
  private arrowInside(expr: Expression): ArrowFnExpr | undefined {
    while (expr.kind === 'Grouping') expr = expr.expression;
    return expr.kind === 'ArrowFn' ? expr : undefined;
  }

  // Diferir únicamente una selección de flechas/literales null sin
  // lecturas ni efectos. Una llamada o asignación sigue en orden original.
  private deferredCallbackChoice(expr: Expression): boolean {
    const classify = (value: Expression): 'arrow' | 'null' | undefined => {
      while (value.kind === 'Grouping') value = value.expression;
      if (value.kind === 'ArrowFn') return 'arrow';
      if (value.kind === 'Literal' && value.value === null) return 'null';
      if (value.kind === 'Conditional') {
        // Diferir solo un selector literal: comprobar lecturas/llamadas
        // después de otros argumentos alteraría los hechos de flujo.
        let condition = value.condition;
        while (condition.kind === 'Grouping') condition = condition.expression;
        if (condition.kind !== 'Literal' || condition.valueType !== 'boolean') return undefined;
        const yes = classify(value.whenTrue), no = classify(value.whenFalse);
        if (yes && no) return yes === 'arrow' || no === 'arrow' ? 'arrow' : 'null';
      }
      if (value.kind === 'Binary' && value.operator === '??') {
        const left = classify(value.left), right = classify(value.right);
        if (left && right) return left === 'arrow' || right === 'arrow' ? 'arrow' : 'null';
      }
      return undefined;
    };
    return classify(expr) === 'arrow';
  }

  private freshFunction(type: FunctionType): FunctionType {
    const typeParams = (type.typeParams ?? []).map(tp => ({ kind: 'typeVar' as const, name: tp.name }));
    const renaming = new Map<TypeVarType, CraftType>();
    type.typeParams?.forEach((tp, idx) => renaming.set(tp, typeParams[idx]));
    // Una llamada recursiva también necesita variables nuevas, distintas
    // de las que representan los tipos del cuerpo que se está comprobando.
    return {
      ...type, typeParams,
      params: type.params.map(p => substituteType(p, renaming)),
      returnType: substituteType(type.returnType, renaming),
    };
  }

  private inferCallTypes(pattern: CraftType, actual: CraftType, subst: Map<TypeVarType, CraftType>,
      variables: ReadonlySet<TypeVarType>, keepKnown = false): void {
    const proposed = new Map(subst);
    unifyTypes(pattern, actual, proposed);
    for (const variable of variables) {
      if (keepKnown && subst.has(variable)) continue;
      const candidate = proposed.get(variable);
      // La deducción solo puede incorporar evidencia del argumento, no
      // nombres frescos sin resolver ni parámetros de otros llamadores.
      if (candidate && !mentionsTypeVariables(candidate, variables) &&
          !mentionsTypeVariables(candidate, this.contextualUnknowns)) {
        subst.set(variable, candidate);
      }
    }
  }

  // Una función genérica puede usarse como callback de un contrato
  // concreto sin crear un wrapper runtime. Deducimos sus tipos a partir
  // de los argumentos que el contrato enviará y, si falta evidencia,
  // de su resultado esperado. No se generaliza una función no genérica.
  private specializeCallback(source: FunctionType, target: FunctionType,
      unknowns: ReadonlySet<TypeVarType>, inferReturn = true): FunctionType | undefined {
    if (!source.typeParams?.length || target.typeParams?.length ||
        requiredArgumentCount(source) > requiredArgumentCount(target) ||
        source.params.length < target.params.length) return undefined;
    const fresh = this.freshFunction(source);
    const variables = new Set(fresh.typeParams);
    const subst = new Map<TypeVarType, CraftType>();
    target.params.forEach((_, idx) => {
      const expected = parameterType(target, idx);
      if (!mentionsTypeVariables(expected, unknowns)) {
        this.inferCallTypes(parameterType(fresh, idx), expected, subst, variables);
      }
    });
    if (inferReturn && !mentionsTypeVariables(target.returnType, unknowns)) {
      this.inferCallTypes(fresh.returnType, target.returnType, subst, variables, true);
    }
    if ([...variables].some(tp => !subst.has(tp) || areTypesEqual(subst.get(tp)!, VOID_TYPE))) return undefined;
    return this.validateResolvedType({
      ...fresh, typeParams: undefined,
      params: fresh.params.map(p => substituteType(p, subst)),
      returnType: substituteType(fresh.returnType, subst),
    }) as FunctionType;
  }

  private inferArgument(
    index: number, expression: Expression, pattern: CraftType,
    checked: Map<number, CraftType>, pending: Map<number, { expression: Expression; pattern: CraftType }>,
    subst: Map<TypeVarType, CraftType>, variables: ReadonlySet<TypeVarType>,
  ): void {
    // Crear una flecha (incluidos los defaults) no ejecuta su cuerpo ni
    // inicializadores. Una expresión genérica ordinaria sí se comprueba
    // ahora; se especializará luego sin volver a comprobar sus efectos.
    if (this.deferredCallbackChoice(expression) && this.getExpectedFunctionType(pattern)) {
      pending.set(index, { expression, pattern });
      return;
    }
    // Para una elección condicional dinámica no se difiere el selector.
    // Si argumentos anteriores ya resolvieron las entradas de sus flechas,
    // suministrar ese contrato parcial ahora (aunque falte el retorno R).
    let selection = expression;
    while (selection.kind === 'Grouping') selection = selection.expression;
    const partial = selection.kind === 'Conditional' && this.getExpectedFunctionType(pattern)
      ? this.validateResolvedType(substituteType(pattern, subst)) : undefined;
    let actual: CraftType;
    const unknowns = new Set([...this.contextualUnknowns, ...[...variables].filter(tp => !subst.has(tp))]);
    if (partial && this.callbackReady(expression, partial, unknowns)) {
      const previous = this.contextualUnknowns;
      this.contextualUnknowns = unknowns;
      try {
        actual = this.checkExpression(expression, partial);
      } finally {
        this.contextualUnknowns = previous;
      }
    } else {
      actual = this.checkExpression(expression, this.inferenceContext(pattern));
    }
    checked.set(index, actual);
    if (actual.kind === 'function' && actual.typeParams?.length && this.getExpectedFunctionType(pattern)) {
      pending.set(index, { expression, pattern });
    } else {
      this.inferCallTypes(pattern, actual, subst, variables);
    }
  }

  // Una flecha devuelta también puede depender de una entrada que otro
  // callback está deduciendo. Inspeccionar solo la forma del AST, sin
  // comprobar ni repetir cuerpos, preserva los mapas semánticos y los efectos.
  private callbackReady(expression: Expression, expected: CraftType | undefined,
      unknowns: ReadonlySet<TypeVarType>): boolean {
    while (expression.kind === 'Grouping') expression = expression.expression;
    if (expression.kind === 'Conditional') {
      return this.callbackReady(expression.whenTrue, expected, unknowns) &&
        this.callbackReady(expression.whenFalse, expected, unknowns);
    }
    if (expression.kind === 'MatchExpr') {
      return expression.arms.every(arm => this.callbackReady(arm.value, expected, unknowns));
    }
    if (expression.kind === 'Binary' && expression.operator === '??') {
      return this.callbackReady(expression.left, expected, unknowns) &&
        this.callbackReady(expression.right, expected, unknowns);
    }
    if (expression.kind !== 'ArrowFn') return true;
    const signature = this.getExpectedFunctionType(expected);
    if (!expression.params.every((param, i) => param.typeAnnotation || param.defaultValue ||
        (signature?.params[i] && !mentionsTypeVariables(parameterType(signature, i), unknowns)))) return false;
    // Una anotación de retorno explícita proporciona su propio contexto.
    if (expression.returnType) return true;
    const result = expression.isAsync
      ? signature?.returnType.kind === 'promise' ? signature.returnType.valueType : undefined
      : signature?.returnType;
    if (!this.getExpectedFunctionType(result)) return true;

    if (expression.body.kind !== 'Block') {
      return this.callbackReady(expression.body, result, unknowns);
    }
    const readyReturns = (node: unknown): boolean => {
      if (!node || typeof node !== 'object') return true;
      const obj = node as Record<string, unknown>;
      // Los retornos de funciones anidadas no pertenecen a la flecha.
      if (obj.kind === 'ArrowFn' || obj.kind === 'FnDecl' || obj.kind === 'StructDecl') return true;
      if (obj.kind === 'Return') {
        return !obj.value || this.callbackReady(obj.value as Expression, result, unknowns);
      }
      return Object.values(obj).every(readyReturns);
    };
    return readyReturns(expression.body);
  }

  private resolveDeferredCallbacks(
    pending: Map<number, { expression: Expression; pattern: CraftType }>,
    checked: Map<number, CraftType>,
    subst: Map<TypeVarType, CraftType>, variables: ReadonlySet<TypeVarType>,
  ): void {
    // Resolver callbacks por dependencias: A -> B y B -> C, incluso si el
    // consumidor de B aparece antes que el productor en los argumentos.
    while (pending.size) {
      let progress = false;
      for (const [idx, { expression, pattern }] of pending) {
        const partial = this.validateResolvedType(substituteType(pattern, subst));
        const expected = this.getExpectedFunctionType(partial);
        const unknowns = new Set([...this.contextualUnknowns, ...[...variables].filter(tp => !subst.has(tp))]);
        let actual: CraftType;
        const cached = checked.get(idx);
        if (cached?.kind === 'function' && cached.typeParams?.length) {
          if (expected && (requiredArgumentCount(cached) > requiredArgumentCount(expected) ||
              cached.params.length < expected.params.length)) {
            throw new CraftError('TypeChecker', 'Aridad incompatible del callback genérico',
              expression.line, expression.column);
          }
          const specialized = expected && this.specializeCallback(cached, expected, unknowns);
          if (!specialized) continue;
          actual = specialized;
        } else {
          // Anotaciones y valores por defecto pueden aportar los tipos
          // que todavía no se han deducido de otros argumentos/campos.
          if (!this.callbackReady(expression, partial, unknowns)) continue;
          const previous = this.contextualUnknowns;
          this.contextualUnknowns = unknowns;
          try {
            actual = this.checkExpression(expression, partial);
          } finally {
            this.contextualUnknowns = previous;
          }
        }
        // Un resultado síncrono no aporta la evidencia que exige
        // Promise<R>. Dar un error de contrato en lugar de decir solo
        // que no se pudo deducir R.
        if (expected?.returnType.kind === 'promise' && actual.kind === 'function' &&
            actual.returnType.kind !== 'promise' &&
            !(actual.returnType.kind === 'union' && actual.returnType.types.every(t => t.kind === 'promise'))) {
          throw new CraftError('TypeChecker',
            'Retorno incompatible del callback: se esperaba una Promise',
            expression.line, expression.column);
        }
        checked.set(idx, actual);
        this.nodeTypes.set(expression, actual);
        this.inferCallTypes(pattern, actual, subst, variables, true);
        pending.delete(idx);
        progress = true;
      }
      if (!progress) {
        const { expression } = pending.values().next().value!;
        throw new CraftError('TypeChecker',
          'No se pudo inferir el tipo del callback; añade una anotación o argumentos de tipo explícitos <...>',
          expression.line, expression.column);
      }
    }
  }

  // Los inicializadores se comprueban antes del cuerpo, en orden de
  // izquierda a derecha. No pueden suspender la inicialización de parámetros.
  private bindParameters(params: (Param | ArrowParam)[], types: (CraftType | undefined)[]): CraftType[] {
    this.currentScope.reserveParameters(params.map(p => p.name));
    const bindings: CraftType[] = [];
    for (const [idx, param] of params.entries()) {
      let type = types[idx];
      if (param.defaultValue) {
        const previousAsync = this.currentIsAsync;
        this.currentIsAsync = false;
        try {
          const actual = this.checkExpression(param.defaultValue, type);
          if (!type) {
            // Una flecha sin anotación ni contexto puede inferir T desde su
            // inicializador, pero [] y void no son tipos de parámetro útiles.
            if (actual.kind === 'emptyArray' || areTypesEqual(actual, VOID_TYPE)) {
              throw new CraftError('TypeChecker',
                `No se pudo inferir el tipo del parámetro '${param.name}' desde el valor por defecto; añade una anotación`,
                param.line, param.column);
            }
            type = actual;
          } else if (!isAssignable(type, actual)) {
            throw new CraftError('TypeChecker',
              `Valor por defecto incompatible para '${param.name}': se esperaba '${typeToString(type)}', se recibió '${typeToString(actual)}'`,
              param.defaultValue.line, param.defaultValue.column);
          }
        } finally {
          this.currentIsAsync = previousAsync;
        }
      }
      // Los parámetros sin inicializador siempre llegan con un tipo resuelto.
      const effective = type!;
      this.parameterTypes.set(param, effective);
      bindings.push(effective);
      this.currentScope.initializeParameter(param.name);
      this.currentScope.define(param.name, {
        type: effective, isConst: false, isType: false, line: param.line, column: param.column,
      });
    }
    return bindings;
  }

  private checkArrowFn(
    expr: ArrowFnExpr,
    expectedType?: CraftType,
    forcedParamTypes?: CraftType[],
    allowAnyReturn = false
  ): CraftType {
    const expectedFn = this.getExpectedFunctionType(expectedType);
    const paramSource = forcedParamTypes ?? expectedFn?.params;

    const resolvedParams: (CraftType | undefined)[] = [];
    const seenParams = new Set<string>();

    expr.params.forEach((param, idx) => {
      if (seenParams.has(param.name)) {
        throw new CraftError(
          'TypeChecker',
          `Parámetro duplicado '${param.name}' en función flecha`,
          param.line,
          param.column
        );
      }
      seenParams.add(param.name);

      let resolvedParam: CraftType | undefined;
      if (param.typeAnnotation) {
        resolvedParam = this.resolveType(param.typeAnnotation);
        if (areTypesEqual(resolvedParam, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El parámetro '${param.name}' no puede ser de tipo 'void'`,
            param.line,
            param.column
          );
        }
      } else if (paramSource && idx < paramSource.length) {
        const contextualParam = param.hasDefault && !forcedParamTypes && expectedFn
          ? parameterType(expectedFn, idx) : paramSource[idx];
        if (!mentionsTypeVariables(contextualParam, this.contextualUnknowns)) {
          resolvedParam = contextualParam;
        }
      }
      if (!resolvedParam && !param.defaultValue) {
        throw new CraftError(
          'TypeChecker',
          `No se pudo inferir el tipo del parámetro '${param.name}'; añade una anotación (ej: ${param.name}: number)`,
          param.line,
          param.column
        );
      }

      resolvedParams.push(resolvedParam);
    });

    const isAsync = Boolean(expr.isAsync);
    const declaredReturn = expr.returnType ? this.resolveType(expr.returnType) : undefined;
    if (isAsync && declaredReturn && declaredReturn.kind !== 'promise') {
      throw new CraftError('TypeChecker', "Una función flecha 'async' debe retornar 'Promise<T>'", expr.line, expr.column);
    }
    // En un callback (T) => U, T puede estar resuelto y U seguir siendo
    // una incógnita del llamador. El cuerpo aporta la evidencia para U.
    // unknown interno contextualiza las entradas sin imponer el resultado
    // de map/forEach; la flecha aporta su tipo de retorno efectivo.
    const contextualReturn = !allowAnyReturn && expectedFn && !areTypesEqual(expectedFn.returnType, UNKNOWN_TYPE)
      ? expectedFn.returnType : undefined;
    const explicitReturn = isAsync && declaredReturn?.kind === 'promise' ? declaredReturn.valueType : declaredReturn;
    const contextualValue = isAsync
      ? contextualReturn?.kind === 'promise' ? contextualReturn.valueType : undefined
      : contextualReturn;
    const targetReturn = explicitReturn ?? (contextualValue &&
      !mentionsTypeVariables(contextualValue, this.contextualUnknowns) ? contextualValue : undefined);
    // Aunque el resultado todavía no sea comprobable, su forma puede
    // contextualizar una flecha devuelta o una tupla literal. La comprobación
    // definitiva se hace al cerrar la sustitución del llamador.
    const returnHint = targetReturn ?? ((this.getExpectedFunctionType(contextualValue) ||
      this.getExpectedTupleType(contextualValue)) ? contextualValue : undefined);
    // JS adopta las promesas devueltas por funciones asíncronas.
    const awaited = (type: CraftType): CraftType =>
      isAsync ? this.awaitedType(type) : type;

    const previousScope = this.currentScope;
    const previousReturnType = this.currentReturnType;
    const previousCollected = this.collectedReturns;
    const previousReturnContext = this.collectedReturnContext;
    const previousLoopDepth = this.loopDepth;
    const previousIsAsync = this.currentIsAsync;

    this.currentScope = new Scope(previousScope, true);
    this.loopDepth = 0;
    this.currentIsAsync = isAsync;

    let finalReturnType: CraftType;

    try {
      const bindings = this.bindParameters(expr.params, resolvedParams.map((type, idx) =>
        type && expr.params[idx].optional ? makeUnion([type, NULL_TYPE]) : type));
      // Las posiciones inferidas desde su default no son anulables por omisión.
      bindings.forEach((type, idx) => { resolvedParams[idx] ??= type; });
      if (expr.body.kind !== 'Block') {
        const bodyType = awaited(this.checkExpression(expr.body, returnHint));
        if (explicitReturn) {
          if (areTypesEqual(explicitReturn, VOID_TYPE) && !areTypesEqual(bodyType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `Una función 'void' no puede retornar un valor de tipo '${typeToString(bodyType)}'`,
              expr.body.line,
              expr.body.column
            );
          }
          if (!isAssignable(explicitReturn, bodyType)) {
            throw new CraftError(
              'TypeChecker',
              `Tipo de retorno incompatible en función flecha: se esperaba '${typeToString(explicitReturn)}', se encontró '${typeToString(bodyType)}'`,
              expr.body.line,
              expr.body.column
            );
          }
          finalReturnType = explicitReturn;
        } else if (targetReturn && !areTypesEqual(targetReturn, VOID_TYPE)) {
          if (!isAssignable(targetReturn, bodyType)) {
            throw new CraftError(
              'TypeChecker',
              `Tipo de retorno incompatible en función flecha: se esperaba '${typeToString(targetReturn)}', se encontró '${typeToString(bodyType)}'`,
              expr.body.line,
              expr.body.column
            );
          }
          finalReturnType = targetReturn;
        } else {
          finalReturnType = targetReturn ?? bodyType;
        }
      } else {
        if (targetReturn) {
          this.currentReturnType = isAsync ? { kind: 'promise', valueType: targetReturn } : targetReturn;
          this.collectedReturns = null;
          this.checkStatements(expr.body.statements);
          if (!areTypesEqual(targetReturn, VOID_TYPE) && !this.definitelyReturns(expr.body)) {
            throw new CraftError(
              'TypeChecker',
              `La función flecha debe devolver un valor de tipo '${typeToString(targetReturn)}' en todas sus rutas`,
              expr.line,
              expr.column
            );
          }
          finalReturnType = targetReturn;
        } else {
          this.currentReturnType = null;
          this.collectedReturns = [];
          this.collectedReturnContext = returnHint;
          this.checkStatements(expr.body.statements);
          const returns = this.collectedReturns.map(awaited);

          if (returns.length === 0) {
            finalReturnType = VOID_TYPE;
          } else {
            const hasVoid = returns.some((t) => areTypesEqual(t, VOID_TYPE));
            const hasNonVoid = returns.some((t) => !areTypesEqual(t, VOID_TYPE));
            if (hasVoid && hasNonVoid) {
              throw new CraftError(
                'TypeChecker',
                "Retornos inconsistentes en función flecha: no mezcles 'return;' vacío con valores",
                expr.line,
                expr.column
              );
            }
            if (hasVoid) {
              finalReturnType = VOID_TYPE;
            } else {
              if (!this.definitelyReturns(expr.body)) {
                throw new CraftError(
                  'TypeChecker',
                  'La función flecha debe devolver un valor en todas sus rutas',
                  expr.line,
                  expr.column
                );
              }
              finalReturnType = makeUnion(returns);
            }
          }
        }
      }
    } finally {
      this.currentScope = previousScope;
      this.currentReturnType = previousReturnType;
      this.collectedReturns = previousCollected;
      this.collectedReturnContext = previousReturnContext;
      this.loopDepth = previousLoopDepth;
      this.currentIsAsync = previousIsAsync;
    }

    return {
      kind: 'function',
      isAsync,
      params: resolvedParams as CraftType[],
      requiredParams: expr.params.filter(p => !p.optional && !p.hasDefault).length,
      defaultParams: expr.params.flatMap((p, i) => p.hasDefault ? [i] : []),
      returnType: isAsync ? { kind: 'promise', valueType: finalReturnType } : finalReturnType,
    };
  }

  private checkExpression(expr: Expression, expectedType?: CraftType): CraftType {
    let type = this.validateResolvedType(this.computeExpression(expr, expectedType));
    const expectedFn = this.getExpectedFunctionType(expectedType);
    if (type.kind === 'function' && type.typeParams?.length && expectedFn) {
      type = this.specializeCallback(type, expectedFn, this.contextualUnknowns,
        !areTypesEqual(expectedFn.returnType, UNKNOWN_TYPE)) ?? type;
    }
    this.nodeTypes.set(expr, type);
    if ((expr.kind === 'Call' && this.callMayMutateBindings(expr)) || expr.kind === 'Await') {
      this.currentScope.invalidateMutableNarrowing();
    }
    return type;
  }
  
  private computeExpression(expr: Expression, expectedType?: CraftType): CraftType {
    switch (expr.kind) {
      case 'Literal': {
        const exact = hasLiteralConstraint(expectedType) ? literalExpressionType(expr) : undefined;
        if (exact) return exact;
        if (expr.valueType === 'number') return NUMBER_TYPE;
        if (expr.valueType === 'string') return STRING_TYPE;
        if (expr.valueType === 'boolean') return BOOLEAN_TYPE;
        return NULL_TYPE;
      }

      case 'Identifier': {
        const symbol = this.currentScope.lookup(expr.name, expr.line, expr.column);
        if (symbol.isType) {
          throw new CraftError(
            'TypeChecker',
            `'${expr.name}' es un tipo y no puede usarse como valor`,
            expr.line,
            expr.column
          );
        }
        return this.currentScope.lookupType(expr.name, expr.line, expr.column);
      }

      case 'Grouping':
        return this.checkExpression(expr.expression, expectedType);

      case 'ArrowFn':
        return this.checkArrowFn(expr, expectedType);

      case 'StructLiteral': {
        const symbol = this.currentScope.lookup(expr.structName, expr.line, expr.column);
        if (symbol.typeAlias) {
          throw new CraftError('TypeChecker', `El alias de tipo '${expr.structName}' no es un constructor; usa el struct original`, expr.line, expr.column);
        }
        if (symbol.isType && symbol.type.kind === 'interface') {
          throw new CraftError(
            'TypeChecker',
            `No se puede instanciar la interfaz '${expr.structName}' directamente; usa un 'struct' compatible`,
            expr.line,
            expr.column
          );
        }
        if (!symbol.isType || symbol.type.kind !== 'struct') {
          throw new CraftError(
            'TypeChecker',
            `'${expr.structName}' no es un 'struct'`,
            expr.line,
            expr.column
          );
        }

        const baseStruct = symbol.type;
        if (baseStruct.isAmbient) {
          throw new CraftError(
            'TypeChecker',
            `No se puede instanciar directamente un 'declare struct' externo ('${expr.structName}')`,
            expr.line,
            expr.column
          );
        }

        let targetStruct: StructType;
        const preChecked = new Map<number, CraftType>();

        if (baseStruct.typeParams && baseStruct.typeParams.length > 0) {
          if (expr.typeArgs && expr.typeArgs.length > 0) {
            if (expr.typeArgs.length !== baseStruct.typeParams.length) {
              throw new CraftError(
                'TypeChecker',
                `El struct '${expr.structName}' espera ${baseStruct.typeParams.length} argumento(s) de tipo, se recibieron ${expr.typeArgs.length}`,
                expr.line,
                expr.column
              );
            }
            const resolvedArgs = expr.typeArgs.map((arg) => {
              const t = this.resolveType(arg);
              if (areTypesEqual(t, VOID_TYPE)) {
                throw new CraftError(
                  'TypeChecker',
                  "No se puede usar 'void' como argumento de tipo genérico",
                  arg.line,
                  arg.column
                );
              }
              return t;
            });
            targetStruct = instantiateStruct(baseStruct, resolvedArgs);
          } else {
            const inferred = new Map<TypeVarType, CraftType>();
            const fresh = baseStruct.typeParams.map(tp => ({ kind: 'typeVar' as const, name: tp.name }));
            const variables = new Set(fresh);
            const renaming = new Map<TypeVarType, CraftType>(baseStruct.typeParams.map((tp, idx) => [tp, fresh[idx]]));
            const pending = new Map<number, { expression: Expression; pattern: CraftType }>();
            const fieldPattern = (name: string): CraftType | undefined => {
              const type = baseStruct.fields.get(name);
              return type && substituteType(type, renaming);
            };

            expr.entries.forEach((entry, idx) => {
              if (entry.kind === 'spread') {
                const spreadType = this.checkExpression(entry.expression);
                if (this.accessorMayMutateBindings(spreadType)) this.currentScope.invalidateMutableNarrowing();
                preChecked.set(idx, spreadType);
                if (spreadType.kind === 'struct' &&
                    spreadType.genericBase === baseStruct && spreadType.typeArgs) {
                  fresh.forEach((tp, i) =>
                    this.inferCallTypes(tp, spreadType.typeArgs![i], inferred, variables));
                } else if (isRecordType(spreadType)) {
                  for (const [k, sField] of spreadType.fields) {
                    const pat = fieldPattern(k);
                    if (pat) this.inferCallTypes(pat, sField, inferred, variables);
                  }
                }
              } else {
                const pattern = fieldPattern(entry.name);
                if (!pattern) {
                  throw new CraftError(
                    'TypeChecker',
                    `El struct '${expr.structName}' no tiene el campo '${entry.name}'`,
                    entry.line, entry.column,
                  );
                }
                this.inferArgument(idx, entry.value, pattern, preChecked, pending, inferred, variables);
              }
            });
            this.resolveDeferredCallbacks(pending, preChecked, inferred, variables);

            const resolvedArgs = fresh.map((tp) => {
              const t = inferred.get(tp);
              if (!t) {
                throw new CraftError(
                  'TypeChecker',
                  `No se pudo inferir el tipo genérico '${tp.name}' en '${expr.structName}'; especifícalo con <...>`,
                  expr.line,
                  expr.column
                );
              }
              if (areTypesEqual(t, VOID_TYPE)) {
                throw new CraftError('TypeChecker',
                  "No se puede inferir 'void' como argumento de tipo genérico",
                  expr.line, expr.column);
              }
              return t;
            });
            targetStruct = instantiateStruct(baseStruct, resolvedArgs);
          }
        } else {
          if (expr.typeArgs && expr.typeArgs.length > 0) {
            throw new CraftError(
              'TypeChecker',
              `El struct '${expr.structName}' no es genérico`,
              expr.line,
              expr.column
            );
          }
          targetStruct = baseStruct;
        }

        const providedFields = new Set<string>();
        const explicitFields = new Set<string>();

        expr.entries.forEach((entry, idx) => {
          if (entry.kind === 'spread') {
            const spreadType = preChecked.get(idx) ?? this.checkExpression(entry.expression);
            if (!preChecked.has(idx) && this.accessorMayMutateBindings(spreadType)) {
              this.currentScope.invalidateMutableNarrowing();
            }
            if (!isRecordType(spreadType)) {
              throw new CraftError(
                'TypeChecker',
                `El operador '...' dentro de '${expr.structName}' requiere un 'struct', 'interface' o intersección de registros, se encontró '${typeToString(spreadType)}'`,
                entry.line,
                entry.column
              );
            }

            for (const [k, sField] of spreadType.fields) {
              const expected = targetStruct.fields.get(k);
              if (expected) {
                if (isOptionalField(spreadType, k) && !isOptionalField(targetStruct, k)) {
                  throw new CraftError('TypeChecker',
                    `El campo opcional '${k}' no puede propagarse a un campo obligatorio`,
                    entry.line, entry.column);
                }
                if (!isAssignable(expected, sField)) {
                  throw new CraftError(
                    'TypeChecker',
                    `Campo '${k}' propagado incompatible: se esperaba '${typeToString(expected)}', se encontró '${typeToString(sField)}'`,
                    entry.line,
                    entry.column
                  );
                }
                providedFields.add(k);
              }
            }
          } else {
            if (explicitFields.has(entry.name)) {
              throw new CraftError(
                'TypeChecker',
                `Campo duplicado '${entry.name}' al instanciar '${expr.structName}'`,
                entry.line,
                entry.column
              );
            }

            const fieldExpected = targetStruct.fields.get(entry.name);
            if (!fieldExpected) {
              throw new CraftError(
                'TypeChecker',
                `El struct '${expr.structName}' no tiene el campo '${entry.name}'`,
                entry.line,
                entry.column
              );
            }

            const actualType =
              preChecked.get(idx) ?? this.checkExpression(entry.value, fieldExpected);

            if (!isAssignable(fieldExpected, actualType)) {
              throw new CraftError(
                'TypeChecker',
                `Campo '${entry.name}' incompatible: se esperaba '${typeToString(fieldExpected)}', se recibió '${typeToString(actualType)}'`,
                entry.value.line,
                entry.value.column
              );
            }

            explicitFields.add(entry.name);
            providedFields.add(entry.name);
          }
        });

        for (const requiredField of targetStruct.fields.keys()) {
          if (!isOptionalField(targetStruct, requiredField) && !providedFields.has(requiredField)) {
            throw new CraftError(
              'TypeChecker',
              `Falta el campo obligatorio '${requiredField}' al instanciar '${expr.structName}'`,
              expr.line,
              expr.column
            );
          }
        }

        return targetStruct;
      }

      case 'ArrayLiteral': {
        const tuple = this.getExpectedTupleType(expectedType, this.staticArrayLength(expr));
        if (tuple) return this.checkTupleLiteral(expr, tuple);
        const matched = this.checkTupleUnionLiteral(expr, expectedType);
        if (matched) return matched;
        if (expr.elements.length === 0) {
          return EMPTY_ARRAY_TYPE;
        }

        const expectedElemType = this.getExpectedArrayElementType(expectedType);
        const itemTypes: Array<{ type: CraftType; line: number; column: number }> = [];

        for (const elem of expr.elements) {
          if (elem.kind === 'Spread') {
            const spreadExpected = expectedElemType
              ? ({ kind: 'array', elementType: expectedElemType } as CraftType)
              : undefined;
            const spreadType = this.checkExpression(elem.expression, spreadExpected);
            if (this.accessorMayMutateBindings(spreadType)) this.currentScope.invalidateMutableNarrowing();

            if (spreadType.kind === 'emptyArray') {
              continue;
            }
            const shapes = tupleAlternatives(spreadType);
            if (shapes) {
              shapes.flatMap(t => t.elements).forEach(type => itemTypes.push({ type, line: elem.line, column: elem.column }));
              continue;
            }
            if (spreadType.kind !== 'array') {
              throw new CraftError(
                'TypeChecker',
                `El operador '...' en arreglos requiere un arreglo, se encontró '${typeToString(spreadType)}'`,
                elem.line,
                elem.column
              );
            }
            itemTypes.push({ type: spreadType.elementType, line: elem.line, column: elem.column });
          } else {
            const elemType = this.checkExpression(elem, expectedElemType);
            if (areTypesEqual(elemType, VOID_TYPE)) {
              throw new CraftError(
                'TypeChecker',
                "Un arreglo no puede contener elementos de tipo 'void'",
                elem.line,
                elem.column
              );
            }
            itemTypes.push({ type: elemType, line: elem.line, column: elem.column });
          }
        }

        if (expectedElemType) {
          for (const item of itemTypes) {
            if (!isAssignable(expectedElemType, item.type)) {
              throw new CraftError(
                'TypeChecker',
                `Elemento incompatible en el arreglo: se esperaba '${typeToString(expectedElemType)}', se encontró '${typeToString(item.type)}'`,
                item.line,
                item.column
              );
            }
          }
          return { kind: 'array', elementType: expectedElemType };
        }

        if (itemTypes.length === 0) {
          return EMPTY_ARRAY_TYPE;
        }

        const firstType = itemTypes[0].type;
        for (let i = 1; i < itemTypes.length; i++) {
          const item = itemTypes[i];
          if (!isAssignable(firstType, item.type)) {
            throw new CraftError(
              'TypeChecker',
              `Todos los elementos del arreglo deben ser de tipo '${typeToString(firstType)}', se encontró '${typeToString(item.type)}'`,
              item.line,
              item.column
            );
          }
        }

        return { kind: 'array', elementType: firstType };
      }

      case 'Index':
        return this.checkIndex(expr);

      case 'Member':
        return this.checkMemberProperty(expr);

      case 'Assign': {
        let targetType: CraftType;
        // La escritura se valida respecto al contrato declarado. La lectura
        // de ??= se hace antes de comprobar los efectos de la alternativa.
        let readType: CraftType | undefined;

        if (expr.target.kind === 'Identifier') {
          const symbol = this.currentScope.lookup(
            expr.target.name,
            expr.target.line,
            expr.target.column
          );
          if (symbol.isType) {
            throw new CraftError(
              'TypeChecker',
              `No se puede asignar un valor al tipo '${expr.target.name}'`,
              expr.line,
              expr.column
            );
          }
          if (symbol.isConst) {
            throw new CraftError(
              'TypeChecker',
              `No se puede reasignar la constante '${expr.target.name}'`,
              expr.line,
              expr.column
            );
          }
          targetType = symbol.type;
          if (expr.operator === '??=') {
            readType = this.currentScope.lookupType(expr.target.name, expr.target.line, expr.target.column);
          }
        } else if (expr.target.kind === 'Member') {
          const objType = this.checkExpression(expr.target.object);
          if (containsNull(objType)) {
            throw new CraftError(
              'TypeChecker',
              `El valor de tipo '${typeToString(objType)}' puede ser 'null'. Compruébalo antes de modificar '${expr.target.property}'`,
              expr.target.line,
              expr.target.column
            );
          }
          if (!isRecordType(objType)) {
            throw new CraftError(
              'TypeChecker',
              `La propiedad '${expr.target.property}' de '${typeToString(objType)}' es de solo lectura`,
              expr.target.line,
              expr.target.column
            );
          }
          const fieldType = objType.fields.get(expr.target.property);
          if (!fieldType) {
            throw new CraftError(
              'TypeChecker',
              `El struct '${objType.name}' no tiene el campo '${expr.target.property}'`,
              expr.target.line,
              expr.target.column
            );
          }
          targetType = fieldType;
        } else if (expr.target.kind === 'Index') {
          targetType = this.checkIndex(expr.target, true);
          this.nodeTypes.set(expr.target, targetType);
        } else {
          targetType = this.checkExpression(expr.target);
        }

        readType ??= targetType;
        const opaqueSlot = expr.target.kind !== 'Identifier' &&
          (expr.operator === '??=' || this.accessorMayMutateBindings(this.nodeTypes.get(expr.target.object)));
        if (expr.operator === '??=') this.nodeTypes.set(expr.target, readType);
        // Un getter compuesto o una comprobación de índice puede ejecutar
        // código externo antes del RHS.
        if (opaqueSlot && (expr.operator !== '=' || expr.target.kind === 'Index')) {
          this.currentScope.invalidateMutableNarrowing();
        }
        let valueType = this.checkExpression(
          expr.value,
          expr.operator === '=' || expr.operator === '??=' ? targetType : undefined
        );

        this.validateAssignmentOp(expr.operator, targetType, valueType, expr.line, expr.column);

        if (expr.target.kind === 'Identifier') {
          this.currentScope.clearNarrowing(expr.target.name);
        }

        // Cualquier setter externo puede invalidar un hecho previo,
        // incluido el establecido por un statement ??= anterior.
        if (opaqueSlot) this.currentScope.invalidateMutableNarrowing();
        if (expr.operator === '??=') {
          // Un fallback vacío adopta el tipo de array de su contrato,
          // incluso si el binding está refinado exactamente a null.
          const elementType = this.getExpectedArrayElementType(targetType);
          if (valueType.kind === 'emptyArray' && elementType) {
            valueType = { kind: 'array', elementType };
          }
          const reachable = subtractLiterals(readType, [NULL_TYPE]);
          if (!reachable) return valueType;
          return mayBeNullish(readType) ? makeUnion([reachable, valueType]) : readType;
        }
        return targetType;
      }

      case 'Unary': {
        const operandType = this.checkExpression(expr.operand);
        if (expr.operator === '!') {
          if (!isAssignable(BOOLEAN_TYPE, operandType)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '!' requiere 'boolean', se encontró '${typeToString(operandType)}'`,
              expr.line,
              expr.column
            );
          }
          return BOOLEAN_TYPE;
        }

        if (!isAssignable(NUMBER_TYPE, operandType)) {
          throw new CraftError(
            'TypeChecker',
            `El operador '-' unario requiere 'number', se encontró '${typeToString(operandType)}'`,
            expr.line,
            expr.column
          );
        }
        const exact = hasLiteralConstraint(expectedType) ? literalExpressionType(expr) : undefined;
        return exact ?? NUMBER_TYPE;
      }

      case 'Conditional': {
        const condition = this.checkExpression(expr.condition);
        if (!isAssignable(BOOLEAN_TYPE, condition)) {
          throw new CraftError('TypeChecker',
            `La condición de '?:' debe ser 'boolean', se encontró '${typeToString(condition)}'`,
            expr.line, expr.column);
        }
        // Deducir los dos caminos ANTES de comprobar una rama; los efectos
        // de una no pueden instalar hechos de la otra ni del padre.
        const { whenTrue, whenFalse } = this.analyzeCondition(expr.condition);
        let yes = this.withNarrowing(whenTrue, () => this.checkExpression(expr.whenTrue, expectedType));
        let no = this.withNarrowing(whenFalse, () => this.checkExpression(expr.whenFalse, expectedType));
        if (areTypesEqual(yes, VOID_TYPE) || areTypesEqual(no, VOID_TYPE)) {
          throw new CraftError('TypeChecker', "Una rama de la expresión condicional no puede ser de tipo 'void'",
            expr.line, expr.column);
        }
        // Un array vacío no aporta evidencia; el otro camino sí puede
        // proporcionar un tipo de array sin repetir ninguna expresión.
        if (yes.kind === 'emptyArray' && no.kind === 'array') yes = no;
        if (no.kind === 'emptyArray' && yes.kind === 'array') no = yes;
        return makeUnion([yes, no]);
      }

      case 'Binary': {
        if (expr.operator === '??') {
          // No se repite el análisis de los operandos. Una alternativa
          // inalcanzable en ejecución también se comprueba estáticamente.
          const left = this.checkExpression(expr.left, expectedType);
          const reachable = subtractLiterals(left, [NULL_TYPE]);
          // El refinamiento a null no elimina el contrato declarado que
          // contextualiza un array vacío o una flecha alternativa.
          let contract = reachable;
          let operand = expr.left;
          while (operand.kind === 'Grouping') operand = operand.expression;
          if (!contract && operand.kind === 'Identifier') {
            contract = subtractLiterals(this.currentScope.lookup(operand.name, operand.line, operand.column).type, [NULL_TYPE]);
          }
          // Si no hay contexto exterior, una flecha alternativa puede
          // recibir el contrato de la función nullable de la izquierda.
          const fallbackContext = expectedType ??
            (this.arrowInside(expr.right) ? this.getExpectedFunctionType(contract) : undefined);
          let right = this.checkExpression(expr.right, fallbackContext);
          if (areTypesEqual(left, VOID_TYPE) || areTypesEqual(right, VOID_TYPE)) {
            throw new CraftError('TypeChecker', "El operador '??' no admite operandos de tipo 'void'", expr.line, expr.column);
          }
          // [] no tiene elementos que permitan inferir su tipo. Propagar
          // únicamente el contexto de array ya conocido al fallback vacío.
          if (right.kind === 'emptyArray' && contract?.kind === 'array') right = contract;
          if (!reachable) return right;
          return mayBeNullish(left) ? makeUnion([reachable, right]) : left;
        }

        const left = this.checkExpression(expr.left);

        if (expr.operator === '&&') {
          if (!isAssignable(BOOLEAN_TYPE, left)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '&&' requiere operandos 'boolean', se encontró '${typeToString(left)}'`,
              expr.line,
              expr.column
            );
          }
          const leftNarrow = this.analyzeCondition(expr.left).whenTrue;
          const right = this.withNarrowing(leftNarrow, () => this.checkExpression(expr.right));
          if (!isAssignable(BOOLEAN_TYPE, right)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '&&' requiere operandos 'boolean', se encontró '${typeToString(right)}'`,
              expr.line,
              expr.column
            );
          }
          return BOOLEAN_TYPE;
        }

        if (expr.operator === '||') {
          if (!isAssignable(BOOLEAN_TYPE, left)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '||' requiere operandos 'boolean', se encontró '${typeToString(left)}'`,
              expr.line,
              expr.column
            );
          }
          const leftNarrow = this.analyzeCondition(expr.left).whenFalse;
          const right = this.withNarrowing(leftNarrow, () => this.checkExpression(expr.right));
          if (!isAssignable(BOOLEAN_TYPE, right)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '||' requiere operandos 'boolean', se encontró '${typeToString(right)}'`,
              expr.line,
              expr.column
            );
          }
          return BOOLEAN_TYPE;
        }

        const right = this.checkExpression(expr.right);

        switch (expr.operator) {
          case '+': {
            if (isAssignable(NUMBER_TYPE, left) && isAssignable(NUMBER_TYPE, right)) {
              return NUMBER_TYPE;
            }
            if (
              (isAssignable(STRING_TYPE, left) && isConcatable(right)) ||
              (isAssignable(STRING_TYPE, right) && isConcatable(left))
            ) {
              return STRING_TYPE;
            }
            throw new CraftError(
              'TypeChecker',
              `No se puede aplicar '+' entre '${typeToString(left)}' y '${typeToString(right)}'`,
              expr.line,
              expr.column
            );
          }

          case '-':
          case '*':
          case '/':
            if (!isAssignable(NUMBER_TYPE, left) || !isAssignable(NUMBER_TYPE, right)) {
              throw new CraftError(
                'TypeChecker',
                `El operador '${expr.operator}' requiere operandos 'number', se encontró '${typeToString(left)}' y '${typeToString(right)}'`,
                expr.line,
                expr.column
              );
            }
            return NUMBER_TYPE;

          case '<':
          case '<=':
          case '>':
          case '>=':
            if (!isAssignable(NUMBER_TYPE, left) || !isAssignable(NUMBER_TYPE, right)) {
              throw new CraftError(
                'TypeChecker',
                `El operador '${expr.operator}' requiere operandos 'number', se encontró '${typeToString(left)}' y '${typeToString(right)}'`,
                expr.line,
                expr.column
              );
            }
            return BOOLEAN_TYPE;

          case '==':
          case '!=':
            if (areTypesEqual(left, VOID_TYPE) || areTypesEqual(right, VOID_TYPE)) {
              throw new CraftError(
                'TypeChecker',
                `No se pueden comparar valores de tipo 'void'`,
                expr.line,
                expr.column
              );
            }
            if (!typesOverlap(left, right)) {
              throw new CraftError(
                'TypeChecker',
                `No se puede comparar '${typeToString(left)}' con '${typeToString(right)}'`,
                expr.line,
                expr.column
              );
            }
            return BOOLEAN_TYPE;
        }
      }

      case 'Call': {
        if (expr.callee.kind === 'Member') {
          if (expr.typeArgs && expr.typeArgs.length > 0) {
            throw new CraftError(
              'TypeChecker',
              'Los métodos aún no soportan argumentos genéricos explícitos',
              expr.line,
              expr.column
            );
          }
          return this.checkMethodCall(expr.callee, expr.args, expr.line, expr.column);
        }

        return this.checkFunctionCall(expr, this.checkExpression(expr.callee));
      }

      case 'OptionalChain':
        return this.checkOptionalChain(expr);

      case 'MatchExpr':
        return this.checkMatchExpr(expr, expectedType);

      case 'TemplateLiteral': {
        const isInterpolable = (t: CraftType): boolean => {
          if (t.kind === 'union') return t.types.every(isInterpolable);
          if (t.kind === 'intersection') return t.types.some(isInterpolable);
          if (t.kind === 'literal') return true;
          return (
            t.kind === 'primitive' &&
            (t.name === 'number' ||
              t.name === 'string' ||
              t.name === 'boolean' ||
              t.name === 'unknown')
          );
        };

        for (const part of expr.parts) {
          if (part.kind === 'expr') {
            const partType = this.checkExpression(part.expression);
            if (!isInterpolable(partType)) {
              throw new CraftError(
                'TypeChecker',
                `No se puede interpolar tipo '${typeToString(partType)}' en template string (usa .toString() o comprueba null)`,
                part.expression.line,
                part.expression.column
              );
            }
          }
        }
        return STRING_TYPE;
      }

      case 'Update': {
        let targetType: CraftType;
        if (expr.target.kind === 'Identifier') {
          const symbol = this.currentScope.lookup(
            expr.target.name,
            expr.target.line,
            expr.target.column
          );
          if (symbol.isType) {
            throw new CraftError(
              'TypeChecker',
              `No se puede modificar el tipo '${expr.target.name}'`,
              expr.line,
              expr.column
            );
          }
          if (symbol.isConst) {
            throw new CraftError(
              'TypeChecker',
              `No se puede modificar la constante '${expr.target.name}'`,
              expr.line,
              expr.column
            );
          }
          targetType = symbol.type;
        } else if (expr.target.kind === 'Member') {
          const objType = this.checkExpression(expr.target.object);
          if (containsNull(objType)) {
            throw new CraftError(
              'TypeChecker',
              `El valor de tipo '${typeToString(objType)}' puede ser 'null'. Compruébalo antes de usar '${expr.operator}'`,
              expr.target.line,
              expr.target.column
            );
          }
          if (!isRecordType(objType)) {
            throw new CraftError(
              'TypeChecker',
              `La propiedad '${expr.target.property}' de '${typeToString(objType)}' es de solo lectura`,
              expr.target.line,
              expr.target.column
            );
          }
          const fieldType = objType.fields.get(expr.target.property);
          if (!fieldType) {
            throw new CraftError(
              'TypeChecker',
              `El struct '${objType.name}' no tiene el campo '${expr.target.property}'`,
              expr.target.line,
              expr.target.column
            );
          }
          targetType = fieldType;
        } else if (expr.target.kind === 'Index') {
          targetType = this.checkIndex(expr.target, true);
          this.nodeTypes.set(expr.target, targetType);
        } else {
          targetType = this.checkExpression(expr.target);
        }

        if (!areTypesEqual(targetType, NUMBER_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El operador '${expr.operator}' requiere 'number', se encontró '${typeToString(targetType)}'`,
            expr.line,
            expr.column
          );
        }
        if (expr.target.kind === 'Identifier') this.currentScope.clearNarrowing(expr.target.name);
        else if (this.accessorMayMutateBindings(this.nodeTypes.get(expr.target.object))) {
          this.currentScope.invalidateMutableNarrowing();
        }
        return NUMBER_TYPE;
      }

      case 'This':
        if (!this.currentThisType) {
          throw new CraftError(
            'TypeChecker',
            "'this' solo puede usarse dentro de un método de 'struct'",
            expr.line,
            expr.column
          );
        }
        return this.currentThisType;

      case 'Await': {
        if (!this.currentIsAsync) {
          throw new CraftError(
            'TypeChecker',
            "'await' solo puede usarse dentro de una función o método 'async'",
            expr.line,
            expr.column
          );
        }
        const valType = this.checkExpression(expr.expression);
        return this.awaitedType(valType);
      }
    }
  }

  private awaitedType(type: CraftType): CraftType {
    if (type.kind === 'promise') return this.awaitedType(type.valueType);
    if (type.kind === 'union') {
      const types = type.types.map(t => this.awaitedType(t));
      // Un camino void no produce un valor utilizable.
      if (types.some(t => areTypesEqual(t, VOID_TYPE))) return VOID_TYPE;
      return makeUnion(types);
    }
    return type;
  }

  private assertFunctionArity(type: FunctionType, count: number, line: number, column: number): void {
    if (acceptsArgumentCount(type, count)) return;
    const min = requiredArgumentCount(type);
    const max = type.params.length;
    const expected = min === max ? String(max) : `entre ${min} y ${max}`;
    throw new CraftError('TypeChecker',
      `Se esperaban ${expected} argumento(s), pero se recibieron ${count}`, line, column);
  }

  private checkFunctionCall(expr: CallExpr, calleeType: CraftType): CraftType {
    if (calleeType.kind !== 'function') {
      throw new CraftError(
        'TypeChecker',
        `El valor de tipo '${typeToString(calleeType)}' no es invocable como función`,
        expr.callee.line,
        expr.callee.column
      );
    }

    this.assertFunctionArity(calleeType, expr.args.length, expr.line, expr.column);

    if (calleeType.typeParams && calleeType.typeParams.length > 0) {
      const signature = this.freshFunction(calleeType);
      const variables = new Set(signature.typeParams);
      const subst = new Map<TypeVarType, CraftType>();

      if (expr.typeArgs && expr.typeArgs.length > 0) {
        if (expr.typeArgs.length !== signature.typeParams!.length) {
          throw new CraftError(
            'TypeChecker',
            `Se esperaban ${signature.typeParams!.length} argumento(s) de tipo, se recibieron ${expr.typeArgs.length}`,
            expr.line,
            expr.column
          );
        }
        expr.typeArgs.forEach((argNode, idx) => {
          const resolved = this.resolveType(argNode);
          if (areTypesEqual(resolved, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "No se puede usar 'void' como argumento de tipo genérico",
              argNode.line,
              argNode.column
            );
          }
          subst.set(signature.typeParams![idx], resolved);
        });

        expr.args.forEach((arg, idx) => {
          const expectedParam = this.validateResolvedType(substituteType(parameterType(signature, idx), subst));
          const argType = this.checkExpression(arg, expectedParam);
          if (!isAssignable(expectedParam, argType)) {
            throw new CraftError(
              'TypeChecker',
              `Argumento ${idx + 1} incompatible: se esperaba '${typeToString(expectedParam)}', se recibió '${typeToString(argType)}'`,
              arg.line,
              arg.column
            );
          }
        });
      } else {
        const argTypes = new Map<number, CraftType>();
        const pending = new Map<number, { expression: Expression; pattern: CraftType }>();
        // Los argumentos ordinarios se comprueban en orden de fuente.
        expr.args.forEach((arg, idx) =>
          this.inferArgument(idx, arg, parameterType(signature, idx), argTypes, pending, subst, variables));
        this.resolveDeferredCallbacks(pending, argTypes, subst, variables);

        for (const tp of signature.typeParams!) {
          if (!subst.has(tp)) {
            throw new CraftError(
              'TypeChecker',
              `No se pudo inferir el parámetro de tipo '${tp.name}'; especifícalo con <...>`,
              expr.line,
              expr.column
            );
          }
          if (areTypesEqual(subst.get(tp)!, VOID_TYPE)) {
            throw new CraftError('TypeChecker',
              "No se puede inferir 'void' como argumento de tipo genérico",
              expr.line, expr.column);
          }
        }

        expr.args.forEach((arg, idx) => {
          const expectedParam = this.validateResolvedType(substituteType(parameterType(signature, idx), subst));
          const actual = argTypes.get(idx)!;
          if (!isAssignable(expectedParam, actual)) {
            throw new CraftError(
              'TypeChecker',
              `Argumento ${idx + 1} incompatible: se esperaba '${typeToString(expectedParam)}', se recibió '${typeToString(actual)}'`,
              arg.line,
              arg.column
            );
          }
        });
      }

      return substituteType(signature.returnType, subst, {
        line: expr.line, column: expr.column, filePath: this.filePath || undefined,
      });
    }

    if (expr.typeArgs && expr.typeArgs.length > 0) {
      throw new CraftError(
        'TypeChecker',
        'Esta función no es genérica',
        expr.line,
        expr.column
      );
    }

    expr.args.forEach((arg, idx) => {
      const expectedParam = parameterType(calleeType, idx);
      const argType = this.checkExpression(arg, expectedParam);
      if (!isAssignable(expectedParam, argType)) {
        throw new CraftError(
          'TypeChecker',
          `Argumento ${idx + 1} incompatible: se esperaba '${typeToString(expectedParam)}', se recibió '${typeToString(argType)}'`,
          arg.line,
          arg.column
        );
      }
    });

    return calleeType.returnType;
  }

  // Los tipos intermedios describen solo el camino que continúa. La ausencia
  // causada por un guard se añade al final, no a cada acceso de la cadena.
  private checkOptionalChain(expr: OptionalChainExpr): CraftType {
    let maySkip = false;
    const guard = (type: CraftType, optional: boolean | undefined, at: Position): CraftType => {
      if (!optional || !containsNull(type)) return type;
      maySkip = true;
      const reachable = removeNull(type);
      if (containsNull(reachable)) {
        throw new CraftError('TypeChecker', "El operador '?.' requiere un receptor con un tipo distinto de 'null'", at.line, at.column);
      }
      return reachable;
    };
    const visit = (node: Expression): CraftType => {
      let result: CraftType;
      switch (node.kind) {
        case 'Member':
          result = this.checkMemberProperty(node, guard(visit(node.object), node.optional, node));
          break;
        case 'Index':
          result = this.checkIndex(node, false, guard(visit(node.object), node.optional, node));
          break;
        case 'Call': {
          if (node.callee.kind === 'Member') {
            const member = node.callee;
            const receiver = guard(visit(member.object), member.optional, member);
            if (node.typeArgs?.length) {
              throw new CraftError('TypeChecker', 'Los métodos aún no soportan argumentos genéricos explícitos', node.line, node.column);
            }
            if (node.optional && isRecordType(receiver) && receiver.fields.has(member.property)) {
              const callable = this.checkMemberProperty(member, receiver);
              this.nodeTypes.set(member, callable);
              result = this.checkFunctionCall(node, guard(callable, true, node));
            } else {
              // Los métodos declarados y nativos no son nullable.
              result = this.checkMethodCall(member, node.args, node.line, node.column, receiver);
            }
          } else {
            result = this.checkFunctionCall(node, guard(visit(node.callee), node.optional, node));
          }
          // Una llamada condicional puede mutar bindings en el camino activo.
          this.currentScope.invalidateMutableNarrowing();
          break;
        }
        default:
          return this.checkExpression(node);
      }
      result = this.validateResolvedType(result);
      this.nodeTypes.set(node, result);
      return result;
    };
    const result = visit(expr.expression);
    return maySkip && !areTypesEqual(result, VOID_TYPE) ? makeUnion([result, NULL_TYPE]) : result;
  }

  private validateAssignmentOp(
    op: AssignOp,
    targetType: CraftType,
    valueType: CraftType,
    line: number,
    column: number
  ): void {
    if (op === '=' || op === '??=') {
      if (!isAssignable(targetType, valueType)) {
        throw new CraftError(
          'TypeChecker',
          `No se puede asignar tipo '${typeToString(valueType)}' a '${typeToString(targetType)}'`,
          line,
          column
        );
      }
      return;
    }

    if (op === '+=') {
      if (areTypesEqual(targetType, NUMBER_TYPE) && isAssignable(NUMBER_TYPE, valueType)) {
        return;
      }
      if (areTypesEqual(targetType, STRING_TYPE) && isConcatable(valueType)) {
        return;
      }
      throw new CraftError(
        'TypeChecker',
        `No se puede aplicar '+=' entre '${typeToString(targetType)}' y '${typeToString(valueType)}'`,
        line,
        column
      );
    }

    if (!areTypesEqual(targetType, NUMBER_TYPE) || !isAssignable(NUMBER_TYPE, valueType)) {
      throw new CraftError(
        'TypeChecker',
        `El operador '${op}' requiere operandos 'number', se encontró '${typeToString(targetType)}' y '${typeToString(valueType)}'`,
        line,
        column
      );
    }
  }
  
  private checkMemberProperty(expr: MemberExpr, objType = this.checkExpression(expr.object)): CraftType {

    if (containsNull(objType)) {
      throw new CraftError(
        'TypeChecker',
        `El valor de tipo '${typeToString(objType)}' puede ser 'null'. Compruébalo antes de acceder a '${expr.property}'`,
        expr.line,
        expr.column
      );
    }

    if (this.accessorMayMutateBindings(objType)) this.currentScope.invalidateMutableNarrowing();
    if (isRecordType(objType)) {
      const fieldType = objType.fields.get(expr.property);
      if (fieldType) return fieldType;
      if (objType.methods.has(expr.property)) {
        throw new CraftError(
          'TypeChecker',
          `El método '${expr.property}' de '${objType.name}' debe invocarse con '()'`,
          expr.line,
          expr.column
        );
      }
      throw new CraftError(
        'TypeChecker',
        `El struct '${objType.name}' no tiene el campo '${expr.property}'`,
        expr.line,
        expr.column
      );
    }

    const shapes = tupleAlternatives(objType);
    if (shapes && expr.property === 'length') {
      return makeUnion(shapes.map(t => ({ kind: 'literal', value: t.elements.length })));
    }

    if (objType.kind === 'array' || objType.kind === 'emptyArray') {
      if (expr.property === 'length') return NUMBER_TYPE;
    }

    if (isAssignable(STRING_TYPE, objType)) {
      if (expr.property === 'length') return NUMBER_TYPE;
    }

    throw new CraftError(
      'TypeChecker',
      `El tipo '${typeToString(objType)}' no tiene la propiedad '${expr.property}' (si es un método, invócalo con '()')`,
      expr.line,
      expr.column
    );
  }

  private checkMethodCall(
    member: MemberExpr,
    args: Expression[],
    callLine: number,
    callColumn: number,
    objType = this.checkExpression(member.object)
  ): CraftType {
    const method = member.property;

    if (containsNull(objType)) {
      throw new CraftError(
        'TypeChecker',
        `El valor de tipo '${typeToString(objType)}' puede ser 'null'. Compruébalo antes de invocar '${method}()'`,
        member.line,
        member.column
      );
    }

    // El método se selecciona antes de evaluar los argumentos; un getter
    // externo puede afectar los bindings empleados por esos argumentos.
    if (this.accessorMayMutateBindings(objType)) this.currentScope.invalidateMutableNarrowing();

    // Campos de tipo función dentro de un struct (ej. boton.onClick("ok"))
    if (isRecordType(objType)) {
      if (isOptionalField(objType, method)) {
        throw new CraftError('TypeChecker',
          `El campo '${method}' puede ser 'null'. Guárdalo en una variable y compruébalo antes de invocarlo`,
          member.line, member.column);
      }
      const fnType = objType.methods.get(method) ?? objType.fields.get(method);
      if (fnType && fnType.kind === 'function') {
        this.assertFunctionArity(fnType, args.length, callLine, callColumn);
        args.forEach((arg, idx) => {
          const expectedParam = parameterType(fnType, idx);
          const argType = this.checkExpression(arg, expectedParam);
          if (!isAssignable(expectedParam, argType)) {
            throw new CraftError(
              'TypeChecker',
              `Argumento ${idx + 1} de '${method}' incompatible: se esperaba '${typeToString(expectedParam)}', se recibió '${typeToString(argType)}'`,
              arg.line,
              arg.column
            );
          }
        });
        this.nodeTypes.set(member, fnType);
        return fnType.returnType;
      }
    }

    // Conservar la firma concreta del método nativo tras comprobar la
    // llamada. No lo convierte en un valor extraíble; solo informa al LSP.
    const nativeResult = (params: CraftType[], returnType: CraftType, defaultParams: number[] = []): CraftType => {
      this.nodeTypes.set(member, {
        kind: 'function', params, returnType,
        requiredParams: params.length - defaultParams.length,
        ...(defaultParams.length ? { defaultParams } : {}),
      });
      return returnType;
    };

    const assertArgCount = (min: number, max: number = min) => {
      if (args.length < min || args.length > max) {
        const expected = min === max ? `${min}` : `entre ${min} y ${max}`;
        throw new CraftError(
          'TypeChecker',
          `El método '${method}' espera ${expected} argumento(s), pero se recibieron ${args.length}`,
          callLine,
          callColumn
        );
      }
    };

    const assertArgType = (idx: number, expected: CraftType) => {
      const arg = args[idx];
      const argType = this.checkExpression(arg, expected);
      if (!isAssignable(expected, argType)) {
        throw new CraftError(
          'TypeChecker',
          `Argumento ${idx + 1} de '${method}' incompatible: se esperaba '${typeToString(expected)}', se recibió '${typeToString(argType)}'`,
          arg.line,
          arg.column
        );
      }
    };

    const shapes = tupleAlternatives(objType);
    if (objType.kind === 'array' || shapes) {
      const elements = shapes?.flatMap(t => t.elements) ?? [];
      const elemType = objType.kind === 'array' ? objType.elementType
        : elements.length ? makeUnion(elements) : UNKNOWN_TYPE;
      const copiedType: CraftType = shapes
        ? (elements.length ? { kind: 'array', elementType: elemType } : { kind: 'tuple', elements: [] })
        : objType;

      if (shapes && ['push', 'pop'].includes(method)) {
        throw new CraftError('TypeChecker', `El método '${method}' no puede cambiar la longitud fija de una tupla`,
          member.line, member.column);
      }
      if (shapes && !elements.length && ['forEach', 'map', 'filter', 'find', 'some', 'every'].includes(method)) {
        throw new CraftError('TypeChecker', `No se puede inferir el tipo de elemento para '${method}' en una tupla vacía`,
          member.line, member.column);
      }

      const checkArrayCallback = (expectedReturn?: CraftType, allowAnyReturn = false) => {
        assertArgCount(1);
        const cbArg = args[0];
        const expectedFn: FunctionType = {
          kind: 'function', params: [elemType], returnType: expectedReturn ?? UNKNOWN_TYPE,
        };

        const arrow = this.arrowInside(cbArg);
        let cbType: CraftType;
        if (arrow) {
          cbType = this.validateResolvedType(this.checkArrowFn(arrow, expectedFn, [elemType], allowAnyReturn));
          // Mantener los mapas semánticos tanto para la flecha como para
          // cada agrupación; el LSP ve el mismo tipo que el compilador.
          let current = cbArg;
          while (true) {
            this.nodeTypes.set(current, cbType);
            if (current.kind !== 'Grouping') break;
            current = current.expression;
          }
        } else {
          cbType = this.checkExpression(cbArg, expectedFn);
          if (cbType.kind === 'function' && cbType.typeParams?.length) {
            const specialized = this.specializeCallback(cbType,
              { kind: 'function', params: [elemType], returnType: expectedReturn ?? UNKNOWN_TYPE },
              this.contextualUnknowns, !!expectedReturn);
            if (!specialized) {
              throw new CraftError('TypeChecker', `No se pudo inferir el callback genérico de '${method}'`,
                cbArg.line, cbArg.column);
            }
            cbType = specialized;
            this.nodeTypes.set(cbArg, cbType);
          }
        }

        if (cbType.kind !== 'function') {
          throw new CraftError(
            'TypeChecker',
            `El argumento de '${method}' debe ser una función`,
            cbArg.line,
            cbArg.column
          );
        }
        if (!acceptsArgumentCount(cbType, 1)) {
          throw new CraftError(
            'TypeChecker',
            `El callback de '${method}' debe admitir una llamada con 1 argumento`,
            cbArg.line,
            cbArg.column
          );
        }
        if (!isAssignable(parameterType(cbType, 0), elemType)) {
          throw new CraftError(
            'TypeChecker',
            `El parámetro del callback de '${method}' debe aceptar '${typeToString(elemType)}', se encontró '${typeToString(parameterType(cbType, 0))}'`,
            cbArg.line,
            cbArg.column
          );
        }
        if (expectedReturn && !allowAnyReturn && !isAssignable(expectedReturn, cbType.returnType)) {
          throw new CraftError(
            'TypeChecker',
            `El callback de '${method}' debe devolver '${typeToString(expectedReturn)}', se encontró '${typeToString(cbType.returnType)}'`,
            cbArg.line,
            cbArg.column
          );
        }
        return cbType;
      };

      // El contrato del callback recibe exactamente el elemento. Para map
      // el retorno se conoce tras contextualizarlo; forEach lo descarta.
      const callbackSignature = (returnType: CraftType): FunctionType => ({
        kind: 'function', params: [elemType], returnType,
      });
      switch (method) {
        case 'push':
          assertArgCount(1);
          assertArgType(0, elemType);
          return nativeResult([elemType], NUMBER_TYPE);
        case 'pop':
          assertArgCount(0);
          return nativeResult([], elemType);
        case 'includes':
          assertArgCount(1);
          assertArgType(0, elemType);
          return nativeResult([elemType], BOOLEAN_TYPE);
        case 'indexOf':
          assertArgCount(1);
          assertArgType(0, elemType);
          return nativeResult([elemType], NUMBER_TYPE);
        case 'join':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return nativeResult([STRING_TYPE], STRING_TYPE);
        case 'slice':
          assertArgCount(1, 2);
          assertArgType(0, NUMBER_TYPE);
          if (args.length === 2) assertArgType(1, NUMBER_TYPE);
          return nativeResult([NUMBER_TYPE, NUMBER_TYPE], copiedType, [1]);
        case 'forEach': {
          const cb = checkArrayCallback(undefined, true);
          return nativeResult([callbackSignature(cb.returnType)], VOID_TYPE);
        }
        case 'map': {
          const cb = checkArrayCallback(undefined, false);
          if (areTypesEqual(cb.returnType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "El callback de 'map' debe retornar un valor distinto de 'void'",
              args[0].line,
              args[0].column
            );
          }
          return nativeResult([callbackSignature(cb.returnType)], { kind: 'array', elementType: cb.returnType });
        }
        case 'filter':
          checkArrayCallback(BOOLEAN_TYPE, false);
          return nativeResult([callbackSignature(BOOLEAN_TYPE)], copiedType);
        case 'find':
          checkArrayCallback(BOOLEAN_TYPE, false);
          return nativeResult([callbackSignature(BOOLEAN_TYPE)], makeUnion([elemType, NULL_TYPE]));
        case 'some':
        case 'every':
          checkArrayCallback(BOOLEAN_TYPE, false);
          return nativeResult([callbackSignature(BOOLEAN_TYPE)], BOOLEAN_TYPE);
      }
    }

    if (objType.kind === 'emptyArray') {
      throw new CraftError(
        'TypeChecker',
        `No se puede invocar '${method}' sobre un arreglo vacío '[]' sin tipo definido`,
        member.line,
        member.column
      );
    }

    if (isAssignable(STRING_TYPE, objType)) {
      switch (method) {
        case 'toUpperCase':
        case 'toLowerCase':
        case 'trim':
          assertArgCount(0);
          return nativeResult([], STRING_TYPE);
        case 'includes':
        case 'startsWith':
        case 'endsWith':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return nativeResult([STRING_TYPE], BOOLEAN_TYPE);
        case 'indexOf':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return nativeResult([STRING_TYPE], NUMBER_TYPE);
        case 'split':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return nativeResult([STRING_TYPE], { kind: 'array', elementType: STRING_TYPE });
        case 'replace':
        case 'replaceAll':
          assertArgCount(2);
          assertArgType(0, STRING_TYPE);
          assertArgType(1, STRING_TYPE);
          return nativeResult([STRING_TYPE, STRING_TYPE], STRING_TYPE);
        case 'slice':
          assertArgCount(1, 2);
          assertArgType(0, NUMBER_TYPE);
          if (args.length === 2) assertArgType(1, NUMBER_TYPE);
          return nativeResult([NUMBER_TYPE, NUMBER_TYPE], STRING_TYPE, [1]);
      }
    }

    if (isAssignable(NUMBER_TYPE, objType) || isAssignable(BOOLEAN_TYPE, objType)) {
      if (method === 'toString') {
        assertArgCount(0);
        return nativeResult([], STRING_TYPE);
      }
    }

    throw new CraftError(
      'TypeChecker',
      `El tipo '${typeToString(objType)}' no tiene el método '${method}'`,
      member.line,
      member.column
    );
  }

  private definitelyReturns(stmt: Statement): boolean {
    switch (stmt.kind) {
      case 'Return':
        return true;
      case 'Block':
        return stmt.statements.some((s) => this.definitelyReturns(s));
      case 'If':
        return (
          stmt.elseBranch !== undefined &&
          this.definitelyReturns(stmt.thenBranch) &&
          this.definitelyReturns(stmt.elseBranch)
        );
      case 'MatchStmt':
        return (
          this.exhaustiveMatches.has(stmt) &&
          stmt.arms.every((arm) => this.definitelyReturns(arm.body))
        );
      case 'Throw':
        return true;
      case 'Try':
        if (stmt.finallyBlock && this.definitelyReturns(stmt.finallyBlock)) {
          return true;
        }
        if (this.definitelyReturns(stmt.tryBlock)) {
          return !stmt.catchClause || this.definitelyReturns(stmt.catchClause.body);
        }
        return false;
      default:
        return false;
    }
  }

  private definitelyTerminates(stmt: Statement): boolean {
    switch (stmt.kind) {
      case 'Return':
      case 'Break':
      case 'Continue':
        return true;
      case 'Block':
        return stmt.statements.some((s) => this.definitelyTerminates(s));
      case 'If':
        return (
          stmt.elseBranch !== undefined &&
          this.definitelyTerminates(stmt.thenBranch) &&
          this.definitelyTerminates(stmt.elseBranch)
        );
      case 'MatchStmt':
        return (
          this.exhaustiveMatches.has(stmt) &&
          stmt.arms.every((arm) => this.definitelyTerminates(arm.body))
        );
      case 'Throw':
        return true;
      case 'Try':
        if (stmt.finallyBlock && this.definitelyTerminates(stmt.finallyBlock)) {
          return true;
        }
        if (this.definitelyTerminates(stmt.tryBlock)) {
          return !stmt.catchClause || this.definitelyTerminates(stmt.catchClause.body);
        }
        return false;
      default:
        return false;
    }
  }
}