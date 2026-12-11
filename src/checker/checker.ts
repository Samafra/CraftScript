import {
  BlockStmt,
  Expression,
  FnDeclStmt,
  ForInStmt,
  ForStmt,
  IfStmt,
  MemberExpr,
  Program,
  Statement,
  StructDeclStmt,
  TypeNode,
} from '../parser/ast.js';
import { CraftError } from '../utils/errors.js';
import {
  areTypesEqual,
  BOOLEAN_TYPE,
  CraftType,
  EMPTY_ARRAY_TYPE,
  isAssignable,
  NUMBER_TYPE,
  STRING_TYPE,
  typeToString,
  VOID_TYPE,
} from './types.js';

export interface ExportedSymbol {
  type: CraftType;
  isConst: boolean;
  isType: boolean;
}

export type ImportResolver = (
  sourcePath: string,
  line: number,
  column: number
) => Map<string, ExportedSymbol>;

interface SymbolInfo {
  type: CraftType;
  isConst: boolean;
  isType: boolean;
  line: number;
  column: number;
}

class Scope {
  private symbols = new Map<string, SymbolInfo>();

  constructor(public readonly parent?: Scope) {}

  public define(name: string, info: SymbolInfo): void {
    if (this.symbols.has(name)) {
      throw new CraftError(
        'TypeChecker',
        `'${name}' ya fue declarado en este ámbito`,
        info.line,
        info.column
      );
    }
    this.symbols.set(name, info);
  }

  public lookup(name: string, line: number, column: number): SymbolInfo {
    const found = this.symbols.get(name);
    if (found) return found;
    if (this.parent) return this.parent.lookup(name, line, column);

    throw new CraftError('TypeChecker', `'${name}' no está declarado`, line, column);
  }
}

export class TypeChecker {
  private currentScope = new Scope();
  private currentReturnType: CraftType | null = null;
  private loopDepth = 0;
  private exports = new Map<string, ExportedSymbol>();

  constructor(private readonly resolveImport?: ImportResolver) {}

  public check(program: Program): Map<string, ExportedSymbol> {
    this.exports = new Map<string, ExportedSymbol>();
    this.checkStatements(program.body, true);
    return this.exports;
  }

  private resolveType(node: TypeNode): CraftType {
    switch (node.kind) {
      case 'PrimitiveType':
        return { kind: 'primitive', name: node.name };
      case 'ArrayType':
        return { kind: 'array', elementType: this.resolveType(node.elementType) };
      case 'StructType': {
        const symbol = this.currentScope.lookup(node.name, node.line, node.column);
        if (!symbol.isType || symbol.type.kind !== 'struct') {
          throw new CraftError(
            'TypeChecker',
            `'${node.name}' es un valor, no un tipo 'struct'`,
            node.line,
            node.column
          );
        }
        return symbol.type;
      }
    }
  }

  private checkStatements(statements: Statement[], isTopLevel = false): void {
    if (isTopLevel) {
      for (const stmt of statements) {
        if (stmt.kind === 'Import') {
          this.checkImport(stmt);
        }
      }

      // Pre-registro de nombres de structs (permite orden libre y auto-referencias)
      for (const stmt of statements) {
        if (stmt.kind === 'StructDecl') {
          this.registerStructShell(stmt);
        } else if (stmt.kind === 'Export' && stmt.declaration.kind === 'StructDecl') {
          this.registerStructShell(stmt.declaration);
        }
      }

      // Resolución de campos de cada struct
      for (const stmt of statements) {
        if (stmt.kind === 'StructDecl') {
          this.resolveStructFields(stmt);
        } else if (stmt.kind === 'Export' && stmt.declaration.kind === 'StructDecl') {
          this.resolveStructFields(stmt.declaration);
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

  private registerStructShell(stmt: StructDeclStmt): void {
    this.currentScope.define(stmt.name, {
      type: {
        kind: 'struct',
        name: stmt.name,
        fields: new Map<string, CraftType>(),
      },
      isConst: true,
      isType: true,
      line: stmt.line,
      column: stmt.column,
    });
  }

  private resolveStructFields(stmt: StructDeclStmt): void {
    const symbol = this.currentScope.lookup(stmt.name, stmt.line, stmt.column);
    if (symbol.type.kind !== 'struct') return;

    for (const field of stmt.fields) {
      if (symbol.type.fields.has(field.name)) {
        throw new CraftError(
          'TypeChecker',
          `Campo duplicado '${field.name}' en el struct '${stmt.name}'`,
          field.line,
          field.column
        );
      }

      const fieldType = this.resolveType(field.typeAnnotation);
      if (areTypesEqual(fieldType, VOID_TYPE)) {
        throw new CraftError(
          'TypeChecker',
          `El campo '${field.name}' del struct '${stmt.name}' no puede ser de tipo 'void'`,
          field.line,
          field.column
        );
      }

      symbol.type.fields.set(field.name, fieldType);
    }
  }

  private checkImport(stmt: Extract<Statement, { kind: 'Import' }>): void {
    if (!this.resolveImport) {
      throw new CraftError(
        'TypeChecker',
        'No hay un resolvedor de módulos configurado para procesar importaciones',
        stmt.line,
        stmt.column
      );
    }

    const moduleExports = this.resolveImport(stmt.source, stmt.line, stmt.column);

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

      if (exported.isType) {
        spec.isTypeOnly = true;
      }

      this.currentScope.define(spec.local, {
        type: exported.type,
        isConst: true,
        isType: exported.isType,
        line: spec.line,
        column: spec.column,
      });
    }
  }

  private registerFunctionSignature(stmt: FnDeclStmt): void {
    const paramTypes: CraftType[] = [];
    const seenParams = new Set<string>();

    for (const param of stmt.params) {
      if (seenParams.has(param.name)) {
        throw new CraftError(
          'TypeChecker',
          `Parámetro duplicado '${param.name}' en la función '${stmt.name}'`,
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
    }

    const returnType = stmt.returnType ? this.resolveType(stmt.returnType) : VOID_TYPE;

    this.currentScope.define(stmt.name, {
      type: {
        kind: 'function',
        params: paramTypes,
        returnType,
      },
      isConst: true,
      isType: false,
      line: stmt.line,
      column: stmt.column,
    });
  }

  private checkStatement(stmt: Statement): void {
    switch (stmt.kind) {
      case 'Import':
      case 'StructDecl':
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
        });
        break;
      }

      case 'VarDecl': {
        const initType = this.checkExpression(stmt.initializer);

        if (areTypesEqual(initType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `No se puede asignar un valor de tipo 'void' a '${stmt.name}'`,
            stmt.line,
            stmt.column
          );
        }

        let finalType: CraftType;

        if (stmt.typeAnnotation) {
          const declaredType = this.resolveType(stmt.typeAnnotation);
          if (areTypesEqual(declaredType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `La variable '${stmt.name}' no puede tener tipo 'void'`,
              stmt.line,
              stmt.column
            );
          }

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
          finalType = initType;
        }

        this.currentScope.define(stmt.name, {
          type: finalType,
          isConst: stmt.isConst,
          isType: false,
          line: stmt.line,
          column: stmt.column,
        });
        break;
      }

      case 'FnDecl': {
        const fnSymbol = this.currentScope.lookup(stmt.name, stmt.line, stmt.column);
        if (fnSymbol.type.kind !== 'function') break;

        const previousScope = this.currentScope;
        const previousReturnType = this.currentReturnType;
        const previousLoopDepth = this.loopDepth;

        this.currentScope = new Scope(previousScope);
        this.currentReturnType = fnSymbol.type.returnType;
        this.loopDepth = 0;

        stmt.params.forEach((param, idx) => {
          const paramType =
            fnSymbol.type.kind === 'function' ? fnSymbol.type.params[idx] : VOID_TYPE;
          this.currentScope.define(param.name, {
            type: paramType,
            isConst: false,
            isType: false,
            line: param.line,
            column: param.column,
          });
        });

        try {
          this.checkStatements(stmt.body.statements);
        } finally {
          this.currentScope = previousScope;
          this.currentReturnType = previousReturnType;
          this.loopDepth = previousLoopDepth;
        }

        if (!areTypesEqual(fnSymbol.type.returnType, VOID_TYPE) && !this.definitelyReturns(stmt.body)) {
          throw new CraftError(
            'TypeChecker',
            `La función '${stmt.name}' debe devolver un valor de tipo '${typeToString(fnSymbol.type.returnType)}' en todas sus rutas`,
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
        const condType = this.checkExpression(stmt.condition);
        if (!areTypesEqual(condType, BOOLEAN_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `La condición del 'while' debe ser 'boolean', se encontró '${typeToString(condType)}'`,
            stmt.condition.line,
            stmt.condition.column
          );
        }
        this.loopDepth++;
        try {
          this.checkBlock(stmt.body);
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
        if (this.currentReturnType === null) {
          throw new CraftError(
            'TypeChecker',
            "'return' solo puede usarse dentro de una función",
            stmt.line,
            stmt.column
          );
        }

        if (!stmt.value) {
          if (!areTypesEqual(this.currentReturnType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `Se esperaba retornar un valor de tipo '${typeToString(this.currentReturnType)}'`,
              stmt.line,
              stmt.column
            );
          }
        } else {
          if (areTypesEqual(this.currentReturnType, VOID_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              "Una función 'void' no puede retornar un valor",
              stmt.line,
              stmt.column
            );
          }
          const valueType = this.checkExpression(stmt.value);
          if (!isAssignable(this.currentReturnType, valueType)) {
            throw new CraftError(
              'TypeChecker',
              `Tipo de retorno incompatible: se esperaba '${typeToString(this.currentReturnType)}', se encontró '${typeToString(valueType)}'`,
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

      case 'ExprStmt':
        this.checkExpression(stmt.expression);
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

      if (stmt.condition) {
        const condType = this.checkExpression(stmt.condition);
        if (!areTypesEqual(condType, BOOLEAN_TYPE)) {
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

    let elementType: CraftType;
    if (iterableType.kind === 'array') {
      elementType = iterableType.elementType;
    } else if (iterableType.kind === 'emptyArray') {
      if (!stmt.typeAnnotation) {
        throw new CraftError(
          'TypeChecker',
          "No se puede inferir el tipo de elemento al iterar un arreglo vacío '[]'",
          stmt.iterable.line,
          stmt.iterable.column
        );
      }
      elementType = this.resolveType(stmt.typeAnnotation);
    } else {
      throw new CraftError(
        'TypeChecker',
        `Solo se pueden iterar arreglos con 'for ... in', se encontró '${typeToString(iterableType)}'`,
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
    if (!areTypesEqual(condType, BOOLEAN_TYPE)) {
      throw new CraftError(
        'TypeChecker',
        `La condición del 'if' debe ser 'boolean', se encontró '${typeToString(condType)}'`,
        stmt.condition.line,
        stmt.condition.column
      );
    }

    this.checkBlock(stmt.thenBranch);
    if (stmt.elseBranch) {
      if (stmt.elseBranch.kind === 'If') {
        this.checkIf(stmt.elseBranch);
      } else {
        this.checkBlock(stmt.elseBranch);
      }
    }
  }

  private checkExpression(expr: Expression): CraftType {
    switch (expr.kind) {
      case 'Literal':
        if (expr.valueType === 'number') return NUMBER_TYPE;
        if (expr.valueType === 'string') return STRING_TYPE;
        return BOOLEAN_TYPE;

      case 'Identifier': {
        const symbol = this.currentScope.lookup(expr.name, expr.line, expr.column);
        if (symbol.isType) {
          throw new CraftError(
            'TypeChecker',
            `El struct '${expr.name}' es un tipo y no puede usarse como valor`,
            expr.line,
            expr.column
          );
        }
        return symbol.type;
      }

      case 'Grouping':
        return this.checkExpression(expr.expression);

      case 'StructLiteral': {
        const symbol = this.currentScope.lookup(expr.structName, expr.line, expr.column);
        if (!symbol.isType || symbol.type.kind !== 'struct') {
          throw new CraftError(
            'TypeChecker',
            `'${expr.structName}' no es un 'struct'`,
            expr.line,
            expr.column
          );
        }

        const structType = symbol.type;
        const providedFields = new Set<string>();

        for (const fieldInit of expr.fields) {
          if (providedFields.has(fieldInit.name)) {
            throw new CraftError(
              'TypeChecker',
              `Campo duplicado '${fieldInit.name}' al instanciar '${expr.structName}'`,
              fieldInit.line,
              fieldInit.column
            );
          }

          const expectedType = structType.fields.get(fieldInit.name);
          if (!expectedType) {
            throw new CraftError(
              'TypeChecker',
              `El struct '${expr.structName}' no tiene el campo '${fieldInit.name}'`,
              fieldInit.line,
              fieldInit.column
            );
          }

          const actualType = this.checkExpression(fieldInit.value);
          if (!isAssignable(expectedType, actualType)) {
            throw new CraftError(
              'TypeChecker',
              `Campo '${fieldInit.name}' incompatible: se esperaba '${typeToString(expectedType)}', se recibió '${typeToString(actualType)}'`,
              fieldInit.value.line,
              fieldInit.value.column
            );
          }

          providedFields.add(fieldInit.name);
        }

        for (const requiredField of structType.fields.keys()) {
          if (!providedFields.has(requiredField)) {
            throw new CraftError(
              'TypeChecker',
              `Falta el campo obligatorio '${requiredField}' al instanciar '${expr.structName}'`,
              expr.line,
              expr.column
            );
          }
        }

        return structType;
      }

      case 'ArrayLiteral': {
        if (expr.elements.length === 0) {
          return EMPTY_ARRAY_TYPE;
        }

        const firstType = this.checkExpression(expr.elements[0]);
        if (areTypesEqual(firstType, VOID_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            "Un arreglo no puede contener elementos de tipo 'void'",
            expr.elements[0].line,
            expr.elements[0].column
          );
        }

        for (let i = 1; i < expr.elements.length; i++) {
          const elem = expr.elements[i];
          const elemType = this.checkExpression(elem);
          if (!isAssignable(firstType, elemType)) {
            throw new CraftError(
              'TypeChecker',
              `Todos los elementos del arreglo deben ser de tipo '${typeToString(firstType)}', se encontró '${typeToString(elemType)}'`,
              elem.line,
              elem.column
            );
          }
        }

        return { kind: 'array', elementType: firstType };
      }

      case 'Index': {
        const objType = this.checkExpression(expr.object);
        if (objType.kind !== 'array') {
          throw new CraftError(
            'TypeChecker',
            `Solo se puede indexar un arreglo, se encontró '${typeToString(objType)}'`,
            expr.object.line,
            expr.object.column
          );
        }

        const indexType = this.checkExpression(expr.index);
        if (!areTypesEqual(indexType, NUMBER_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El índice de un arreglo debe ser 'number', se encontró '${typeToString(indexType)}'`,
            expr.index.line,
            expr.index.column
          );
        }

        return objType.elementType;
      }

      case 'Member':
        return this.checkMemberProperty(expr);

      case 'Assign': {
        const valueType = this.checkExpression(expr.value);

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

          if (!isAssignable(symbol.type, valueType)) {
            throw new CraftError(
              'TypeChecker',
              `No se puede asignar tipo '${typeToString(valueType)}' a '${expr.target.name}' de tipo '${typeToString(symbol.type)}'`,
              expr.line,
              expr.column
            );
          }
          return symbol.type;
        }

        if (expr.target.kind === 'Member') {
          const objType = this.checkExpression(expr.target.object);
          if (objType.kind !== 'struct') {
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

          if (!isAssignable(fieldType, valueType)) {
            throw new CraftError(
              'TypeChecker',
              `No se puede asignar tipo '${typeToString(valueType)}' al campo '${expr.target.property}' de tipo '${typeToString(fieldType)}'`,
              expr.line,
              expr.column
            );
          }
          return fieldType;
        }

        // Asignación a posición de arreglo: arr[i] = valor
        const elemType = this.checkExpression(expr.target);
        if (!isAssignable(elemType, valueType)) {
          throw new CraftError(
            'TypeChecker',
            `No se puede asignar tipo '${typeToString(valueType)}' a un elemento de tipo '${typeToString(elemType)}'`,
            expr.line,
            expr.column
          );
        }
        return elemType;
      }

      case 'Unary': {
        const operandType = this.checkExpression(expr.operand);
        if (expr.operator === '!') {
          if (!areTypesEqual(operandType, BOOLEAN_TYPE)) {
            throw new CraftError(
              'TypeChecker',
              `El operador '!' requiere 'boolean', se encontró '${typeToString(operandType)}'`,
              expr.line,
              expr.column
            );
          }
          return BOOLEAN_TYPE;
        }

        if (!areTypesEqual(operandType, NUMBER_TYPE)) {
          throw new CraftError(
            'TypeChecker',
            `El operador '-' unario requiere 'number', se encontró '${typeToString(operandType)}'`,
            expr.line,
            expr.column
          );
        }
        return NUMBER_TYPE;
      }

      case 'Binary': {
        const left = this.checkExpression(expr.left);
        const right = this.checkExpression(expr.right);

        switch (expr.operator) {
          case '+': {
            if (areTypesEqual(left, NUMBER_TYPE) && areTypesEqual(right, NUMBER_TYPE)) {
              return NUMBER_TYPE;
            }
            const isConcatable = (t: CraftType) =>
              t.kind === 'primitive' && t.name !== 'void';
            if (
              (areTypesEqual(left, STRING_TYPE) && isConcatable(right)) ||
              (areTypesEqual(right, STRING_TYPE) && isConcatable(left))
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
            if (!areTypesEqual(left, NUMBER_TYPE) || !areTypesEqual(right, NUMBER_TYPE)) {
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
            if (!areTypesEqual(left, NUMBER_TYPE) || !areTypesEqual(right, NUMBER_TYPE)) {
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
            if (!areTypesEqual(left, right)) {
              throw new CraftError(
                'TypeChecker',
                `No se puede comparar '${typeToString(left)}' con '${typeToString(right)}'`,
                expr.line,
                expr.column
              );
            }
            return BOOLEAN_TYPE;

          case '&&':
          case '||':
            if (!areTypesEqual(left, BOOLEAN_TYPE) || !areTypesEqual(right, BOOLEAN_TYPE)) {
              throw new CraftError(
                'TypeChecker',
                `El operador '${expr.operator}' requiere operandos 'boolean', se encontró '${typeToString(left)}' y '${typeToString(right)}'`,
                expr.line,
                expr.column
              );
            }
            return BOOLEAN_TYPE;
        }
      }

      case 'Call': {
        if (expr.callee.kind === 'Member') {
          return this.checkMethodCall(expr.callee, expr.args, expr.line, expr.column);
        }

        const calleeType = this.checkExpression(expr.callee);
        if (calleeType.kind !== 'function') {
          throw new CraftError(
            'TypeChecker',
            `El valor de tipo '${typeToString(calleeType)}' no es invocable como función`,
            expr.callee.line,
            expr.callee.column
          );
        }

        if (expr.args.length !== calleeType.params.length) {
          throw new CraftError(
            'TypeChecker',
            `Se esperaban ${calleeType.params.length} argumento(s), pero se recibieron ${expr.args.length}`,
            expr.line,
            expr.column
          );
        }

        expr.args.forEach((arg, idx) => {
          const argType = this.checkExpression(arg);
          const expectedType = calleeType.params[idx];
          if (!isAssignable(expectedType, argType)) {
            throw new CraftError(
              'TypeChecker',
              `Argumento ${idx + 1} incompatible: se esperaba '${typeToString(expectedType)}', se recibió '${typeToString(argType)}'`,
              arg.line,
              arg.column
            );
          }
        });

        return calleeType.returnType;
      }
    }
  }

  private checkMemberProperty(expr: MemberExpr): CraftType {
    const objType = this.checkExpression(expr.object);

    if (objType.kind === 'struct') {
      const fieldType = objType.fields.get(expr.property);
      if (fieldType) return fieldType;
      throw new CraftError(
        'TypeChecker',
        `El struct '${objType.name}' no tiene el campo '${expr.property}'`,
        expr.line,
        expr.column
      );
    }

    if (objType.kind === 'array' || objType.kind === 'emptyArray') {
      if (expr.property === 'length') return NUMBER_TYPE;
    }

    if (areTypesEqual(objType, STRING_TYPE)) {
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
    callColumn: number
  ): CraftType {
    const objType = this.checkExpression(member.object);
    const method = member.property;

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
      const argType = this.checkExpression(arg);
      if (!isAssignable(expected, argType)) {
        throw new CraftError(
          'TypeChecker',
          `Argumento ${idx + 1} de '${method}' incompatible: se esperaba '${typeToString(expected)}', se recibió '${typeToString(argType)}'`,
          arg.line,
          arg.column
        );
      }
    };

    if (objType.kind === 'array') {
      const elemType = objType.elementType;

      switch (method) {
        case 'push':
          assertArgCount(1);
          assertArgType(0, elemType);
          return NUMBER_TYPE;
        case 'pop':
          assertArgCount(0);
          return elemType;
        case 'includes':
          assertArgCount(1);
          assertArgType(0, elemType);
          return BOOLEAN_TYPE;
        case 'indexOf':
          assertArgCount(1);
          assertArgType(0, elemType);
          return NUMBER_TYPE;
        case 'join':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return STRING_TYPE;
        case 'slice':
          assertArgCount(1, 2);
          assertArgType(0, NUMBER_TYPE);
          if (args.length === 2) assertArgType(1, NUMBER_TYPE);
          return objType;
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

    if (areTypesEqual(objType, STRING_TYPE)) {
      switch (method) {
        case 'toUpperCase':
        case 'toLowerCase':
        case 'trim':
          assertArgCount(0);
          return STRING_TYPE;
        case 'includes':
        case 'startsWith':
        case 'endsWith':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return BOOLEAN_TYPE;
        case 'indexOf':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return NUMBER_TYPE;
        case 'split':
          assertArgCount(1);
          assertArgType(0, STRING_TYPE);
          return { kind: 'array', elementType: STRING_TYPE };
        case 'replace':
        case 'replaceAll':
          assertArgCount(2);
          assertArgType(0, STRING_TYPE);
          assertArgType(1, STRING_TYPE);
          return STRING_TYPE;
        case 'slice':
          assertArgCount(1, 2);
          assertArgType(0, NUMBER_TYPE);
          if (args.length === 2) assertArgType(1, NUMBER_TYPE);
          return STRING_TYPE;
      }
    }

    if (areTypesEqual(objType, NUMBER_TYPE) || areTypesEqual(objType, BOOLEAN_TYPE)) {
      if (method === 'toString') {
        assertArgCount(0);
        return STRING_TYPE;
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
      default:
        return false;
    }
  }
}