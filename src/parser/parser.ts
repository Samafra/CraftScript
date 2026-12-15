import { Token, TokenType } from '../lexer/token.js';
import { CraftError } from '../utils/errors.js';
import { Lexer } from '../lexer/lexer.js';
import {
  ArrayDestructureElem,
  ArrowFnExpr,
  ArrowParam,
  AssignOp,
  AwaitExpr,
  BinaryOp,
  BlockStmt,
  BreakStmt,
  CatchClause,
  ContinueStmt,
  DeclareFnStmt,
  DeclareModuleStmt,
  DeclareStructStmt,
  DeclareVarStmt,
  DestructureDeclStmt,
  ExportStmt,
  Expression,
  ExprStmt,
  FnDeclStmt,
  ForInStmt,
  ForStmt,
  FunctionTypeNode,
  IfStmt,
  ImportSpecifier,
  ImportStmt,
  InterfaceDeclStmt,
  MatchExpr,
  MatchExprArm,
  MatchPattern,
  MatchStmt,
  MatchStmtArm,
  ObjectDestructureProp,
  Param,
  Position,
  PrintStmt,
  Program,
  ReturnStmt,
  SpreadElement,
  Statement,
  StructDeclStmt,
  StructField,
  StructLiteralEntry,
  StructLiteralExpr,
  TemplateLiteralExpr,
  TemplatePartNode,
  ThrowStmt,
  TryStmt,
  TypeAliasStmt,
  TypeNode,
  TypeParam,
  UnaryOp,
  UnionTypeNode,
  UpdateExpr,
  VarDeclStmt,
  WhileStmt,
} from './ast.js';

export class Parser {
  private current = 0;
  // El LSP necesita localizar el receptor completo, no solo el último
  // identificador (una llamada o un índice terminan en otro token).
  public readonly postfixEnds = new Map<Expression, Position>();

  constructor(private readonly tokens: Token[]) {}

  public parse(): Program {
    const body: Statement[] = [];
    while (!this.isAtEnd()) {
      body.push(this.statement(true));
    }
    return { kind: 'Program', body };
  }

  public parseSingleExpression(): Expression {
    const expr = this.expression();
    if (!this.isAtEnd()) {
      const extra = this.peek();
      throw new CraftError(
        'Parser',
        `Token inesperado '${extra.lexeme}' dentro de la expresión`,
        extra.line,
        extra.column
      );
    }
    return expr;
  }

  // --- Sentencias ---
  private statement(isTopLevel = false): Statement {
    if (this.match(TokenType.IMPORT)) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError('Parser', "'import' solo puede usarse en el nivel superior del archivo", t.line, t.column);
      }
      return this.importStatement();
    }
    if (this.match(TokenType.EXPORT)) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError('Parser', "'export' solo puede usarse en el nivel superior del archivo", t.line, t.column);
      }
      return this.exportStatement();
    }
    if (this.match(TokenType.DECLARE)) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError(
          'Parser',
          "'declare' solo puede usarse en el nivel superior del archivo",
          t.line,
          t.column
        );
      }
      return this.declareStatement();
    }
    if (this.match(TokenType.STRUCT)) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError('Parser', "'struct' solo puede declararse en el nivel superior del archivo", t.line, t.column);
      }
      return this.structDeclaration();
    }
    if (this.matchTypeAliasKeyword()) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError('Parser', "'type' solo puede declararse en el nivel superior del archivo", t.line, t.column);
      }
      return this.typeAliasDeclaration();
    }
    if (this.match(TokenType.INTERFACE)) {
      if (!isTopLevel) {
        const t = this.previous();
        throw new CraftError(
          'Parser',
          "'interface' solo puede declararse en el nivel superior del archivo",
          t.line,
          t.column
        );
      }
      return this.interfaceDeclaration();
    }
    if (this.match(TokenType.LET, TokenType.CONST)) {
      const kw = this.previous();
      const isConst = kw.type === TokenType.CONST;
      if (this.check(TokenType.LBRACE)) {
        return this.objectDestructuring(isConst, kw);
      }
      if (this.check(TokenType.LBRACKET)) {
        return this.arrayDestructuring(isConst, kw);
      }
      return this.varDeclaration(isConst);
    }
    if (this.match(TokenType.ASYNC)) {
      this.consume(TokenType.FN, "Se esperaba 'fn' después de 'async'");
      return this.fnDeclaration(true);
    }
    if (this.match(TokenType.FN)) {
      return this.fnDeclaration(false);
    }
    if (this.match(TokenType.IF)) {
      return this.ifStatement();
    }
    if (this.match(TokenType.WHILE)) {
      return this.whileStatement();
    }
    if (this.match(TokenType.FOR)) {
      return this.forStatement();
    }
    if (this.match(TokenType.MATCH)) {
      return this.matchStatement();
    }
    if (this.match(TokenType.TRY)) {
      return this.tryStatement();
    }
    if (this.match(TokenType.THROW)) {
      return this.throwStatement();
    }
    if (this.match(TokenType.BREAK)) {
      return this.breakStatement();
    }
    if (this.match(TokenType.CONTINUE)) {
      return this.continueStatement();
    }
    if (this.match(TokenType.RETURN)) {
      return this.returnStatement();
    }
    if (this.match(TokenType.PRINT)) {
      return this.printStatement();
    }
    if (this.check(TokenType.LBRACE)) {
      return this.blockStatement();
    }
    return this.expressionStatement();
  }

  private importStatement(): ImportStmt {
    const importToken = this.previous();
    this.consume(TokenType.LBRACE, "Se esperaba '{' después de 'import'");

    const specifiers: ImportSpecifier[] = [];
    if (!this.check(TokenType.RBRACE)) {
      do {
        if (this.check(TokenType.RBRACE)) break;
        const importedToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba un nombre a importar');
        let localName = importedToken.lexeme;
        let aliasPosition: { line: number; column: number } | undefined;

        if (this.match(TokenType.AS)) {
          const aliasToken = this.consume(TokenType.IDENTIFIER, "Se esperaba un alias después de 'as'");
          localName = aliasToken.lexeme;
          aliasPosition = { line: aliasToken.line, column: aliasToken.column };
        }

        specifiers.push({
          imported: importedToken.lexeme,
          local: localName,
          aliasPosition,
          line: importedToken.line,
          column: importedToken.column,
        });
      } while (this.match(TokenType.COMMA));
    }

    if (specifiers.length === 0) {
      throw new CraftError('Parser', "La lista de 'import' no puede estar vacía", importToken.line, importToken.column);
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final de los elementos importados");
    this.consume(TokenType.FROM, "Se esperaba 'from' después de '}'");
    const sourceToken = this.consume(TokenType.STRING, 'Se esperaba la ruta del módulo entre comillas');
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' al final del 'import'");

    return {
      kind: 'Import',
      specifiers,
      source: String(sourceToken.literal ?? ''),
      line: importToken.line,
      column: importToken.column,
    };
  }

  private exportStatement(): ExportStmt {
    const exportToken = this.previous();

    if (this.match(TokenType.LET, TokenType.CONST)) {
      const decl = this.varDeclaration(this.previous().type === TokenType.CONST);
      return {
        kind: 'Export',
        declaration: decl,
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    if (this.match(TokenType.FN)) {
      const decl = this.fnDeclaration();
      return {
        kind: 'Export',
        declaration: decl,
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    if (this.match(TokenType.STRUCT)) {
      const decl = this.structDeclaration();
      return {
        kind: 'Export',
        declaration: decl,
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    if (this.match(TokenType.ASYNC)) {
      this.consume(TokenType.FN, "Se esperaba 'fn' después de 'async'");
      const decl = this.fnDeclaration(true);
      return {
        kind: 'Export',
        declaration: decl,
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    if (this.matchTypeAliasKeyword()) {
      return {
        kind: 'Export',
        declaration: this.typeAliasDeclaration(),
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    if (this.match(TokenType.INTERFACE)) {
      const decl = this.interfaceDeclaration();
      return {
        kind: 'Export',
        declaration: decl,
        line: exportToken.line,
        column: exportToken.column,
      };
    }

    const unexpected = this.peek();
    throw new CraftError(
      'Parser',
      "Solo se pueden exportar declaraciones 'let', 'const', 'fn', 'struct', 'interface' o 'type'",
      unexpected.line,
      unexpected.column
    );
  }

  // 'type' es contextual: ampliamos la gramática sin invalidar un binding,
  // campo o función existente llamado type (incluidos imports de JavaScript).
  private matchTypeAliasKeyword(): boolean {
    if (!this.check(TokenType.IDENTIFIER) || this.peek().lexeme !== 'type' ||
        this.tokens[this.current + 1]?.type !== TokenType.IDENTIFIER) return false;
    this.advance();
    return true;
  }

  private typeAliasDeclaration(): TypeAliasStmt {
    const keyword = this.previous();
    const name = this.consume(TokenType.IDENTIFIER, "Se esperaba el nombre del alias de tipo");
    const typeParams = this.parseTypeParams();
    this.consume(TokenType.ASSIGN, "Se esperaba '=' después del nombre del alias");
    const target = this.parseType();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después del alias de tipo");
    return {
      kind: 'TypeAlias', name: name.lexeme,
      namePosition: { line: name.line, column: name.column },
      typeParams, target, line: keyword.line, column: keyword.column,
    };
  }

  private structDeclaration(): StructDeclStmt {
    const structToken = this.previous();
    const nameToken = this.consume(
      TokenType.IDENTIFIER,
      "Se esperaba un nombre para el 'struct'"
    );
    const typeParams = this.parseTypeParams();
    this.consume(TokenType.LBRACE, "Se esperaba '{' después del nombre del 'struct'");

    const fields: StructField[] = [];
    const methods: FnDeclStmt[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.match(TokenType.ASYNC)) {
        this.consume(TokenType.FN, "Se esperaba 'fn' después de 'async'");
        methods.push(this.fnDeclaration(true));
      } else if (this.match(TokenType.FN)) {
        methods.push(this.fnDeclaration(false));
      } else {
        const fieldName = this.consume(
          TokenType.IDENTIFIER,
          'Se esperaba un campo o método (fn)'
        );
        const optional = this.match(TokenType.QUESTION);
        this.consume(TokenType.COLON, "Se esperaba ':' después del nombre del campo");
        const typeAnnotation = this.parseType();
        this.consume(TokenType.SEMICOLON, "Se esperaba ';' después del tipo del campo");
        fields.push({
          name: fieldName.lexeme,
          ...(optional ? { optional: true } : {}),
          typeAnnotation,
          line: fieldName.line,
          column: fieldName.column,
        });
      }
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final del 'struct'");

    return {
      kind: 'StructDecl',
      name: nameToken.lexeme,
      typeParams,
      fields,
      methods,
      line: structToken.line,
      column: structToken.column,
    };
  }

  private varDeclaration(isConst: boolean): VarDeclStmt {
    const keywordToken = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba un nombre de variable');

    let typeAnnotation: TypeNode | undefined;
    if (this.match(TokenType.COLON)) {
      typeAnnotation = this.parseType();
    }

    this.consume(TokenType.ASSIGN, "Se esperaba '=' en la declaración de variable");
    const initializer = this.expression();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la declaración");

    return {
      kind: 'VarDecl',
      isConst,
      name: nameToken.lexeme,
      typeAnnotation,
      initializer,
      line: keywordToken.line,
      column: keywordToken.column,
    };
  }

  private objectDestructuring(isConst: boolean, keywordToken: Token): DestructureDeclStmt {
    this.consume(TokenType.LBRACE, "Se esperaba '{'");
    const objectProps: ObjectDestructureProp[] = [];

    if (!this.check(TokenType.RBRACE)) {
      do {
        if (this.check(TokenType.RBRACE)) break;
        const propToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba nombre de propiedad');
        let alias = propToken.lexeme;
        if (this.match(TokenType.COLON)) {
          const aliasToken = this.consume(TokenType.IDENTIFIER, "Se esperaba un alias después de ':'");
          alias = aliasToken.lexeme;
        }
        objectProps.push({
          property: propToken.lexeme,
          alias,
          line: propToken.line,
          column: propToken.column,
        });
      } while (this.match(TokenType.COMMA));
    }

    if (objectProps.length === 0) {
      throw new CraftError('Parser', 'La desestructuración de objeto no puede estar vacía', keywordToken.line, keywordToken.column);
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' en la desestructuración");

    let typeAnnotation: TypeNode | undefined;
    if (this.match(TokenType.COLON)) {
      typeAnnotation = this.parseType();
    }

    this.consume(TokenType.ASSIGN, "Se esperaba '=' en la desestructuración");
    const initializer = this.expression();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la desestructuración");

    return {
      kind: 'DestructureDecl',
      isConst,
      patternKind: 'object',
      objectProps,
      typeAnnotation,
      initializer,
      line: keywordToken.line,
      column: keywordToken.column,
    };
  }

  private arrayDestructuring(isConst: boolean, keywordToken: Token): DestructureDeclStmt {
    this.consume(TokenType.LBRACKET, "Se esperaba '['");
    const arrayElems: ArrayDestructureElem[] = [];
    let sawRest = false;

    if (!this.check(TokenType.RBRACKET)) {
      do {
        if (this.check(TokenType.RBRACKET)) break;
        if (sawRest) {
          const t = this.peek();
          throw new CraftError(
            'Parser',
            "El elemento '...rest' debe ser el último en la desestructuración de arreglo",
            t.line,
            t.column
          );
        }
        const isRest = this.match(TokenType.SPREAD);
        if (isRest) sawRest = true;

        const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba nombre de variable');
        arrayElems.push({
          name: nameToken.lexeme,
          isRest,
          line: nameToken.line,
          column: nameToken.column,
        });
      } while (this.match(TokenType.COMMA));
    }

    if (arrayElems.length === 0) {
      throw new CraftError('Parser', 'La desestructuración de arreglo no puede estar vacía', keywordToken.line, keywordToken.column);
    }

    this.consume(TokenType.RBRACKET, "Se esperaba ']' en la desestructuración");

    let typeAnnotation: TypeNode | undefined;
    if (this.match(TokenType.COLON)) {
      typeAnnotation = this.parseType();
    }

    this.consume(TokenType.ASSIGN, "Se esperaba '=' en la desestructuración");
    const initializer = this.expression();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la desestructuración");

    return {
      kind: 'DestructureDecl',
      isConst,
      patternKind: 'array',
      arrayElems,
      typeAnnotation,
      initializer,
      line: keywordToken.line,
      column: keywordToken.column,
    };
  }

  // Los argumentos posicionales omitidos forman necesariamente un sufijo.
  private checkParameterOrder(optional: boolean, seenOptional: boolean, at: Token): void {
    if (!optional && seenOptional) {
      throw new CraftError('Parser', 'Un parámetro obligatorio no puede seguir a uno opcional o con valor por defecto', at.line, at.column);
    }
  }

  private checkDefaultMarker(optional: boolean, hasDefault: boolean, at: Token): void {
    if (optional && hasDefault) {
      throw new CraftError('Parser', "No se puede combinar '?' con un valor por defecto", at.line, at.column);
    }
  }

  private parseNamedParams(ambient = false): Param[] {
    const params: Param[] = [];
    let seenOptional = false;
    if (!this.check(TokenType.RPAREN)) {
      do {
        const name = this.consume(TokenType.IDENTIFIER, 'Se esperaba nombre de parámetro');
        const optional = this.match(TokenType.QUESTION);
        this.consume(TokenType.COLON, "Se esperaba ':' después del parámetro");
        const typeAnnotation = this.parseType();
        const hasDefault = this.match(TokenType.ASSIGN);
        this.checkDefaultMarker(optional, hasDefault, name);
        // En declaraciones externas e interfaces '=' describe la omisión,
        // pero no lleva expresión: su implementación es responsabilidad externa.
        const defaultValue = hasDefault && !ambient ? this.expression() : undefined;
        this.checkParameterOrder(optional || hasDefault, seenOptional, name);
        seenOptional ||= optional || hasDefault;
        params.push({ name: name.lexeme, ...(optional ? { optional: true } : {}),
          ...(hasDefault ? { hasDefault: true, defaultValue } : {}),
          typeAnnotation, line: name.line, column: name.column });
      } while (this.match(TokenType.COMMA));
    }
    this.consume(TokenType.RPAREN, "Se esperaba ')' después de los parámetros");
    return params;
  }

  private fnDeclaration(isAsync = false): FnDeclStmt {
    const fnToken = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba el nombre de la función');
    const typeParams = this.parseTypeParams();

    this.consume(TokenType.LPAREN, "Se esperaba '(' después del nombre de la función");
    const params = this.parseNamedParams();

    let returnType: TypeNode | undefined;
    if (this.match(TokenType.COLON)) {
      returnType = this.parseType();
    }

    const body = this.blockStatement();

    return {
      kind: 'FnDecl',
      name: nameToken.lexeme,
      namePosition: { line: nameToken.line, column: nameToken.column },
      isAsync,
      typeParams,
      params,
      returnType,
      body,
      line: fnToken.line,
      column: fnToken.column,
    };
  }

  private ifStatement(): IfStmt {
    const ifToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'if'");
    const condition = this.expression();
    this.consume(TokenType.RPAREN, "Se esperaba ')' después de la condición del 'if'");

    const thenBranch = this.blockStatement();
    let elseBranch: BlockStmt | IfStmt | undefined;

    if (this.match(TokenType.ELSE)) {
      if (this.match(TokenType.IF)) {
        elseBranch = this.ifStatement();
      } else {
        elseBranch = this.blockStatement();
      }
    }

    return {
      kind: 'If',
      condition,
      thenBranch,
      elseBranch,
      line: ifToken.line,
      column: ifToken.column,
    };
  }

  private whileStatement(): WhileStmt {
    const whileToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'while'");
    const condition = this.expression();
    this.consume(TokenType.RPAREN, "Se esperaba ')' después de la condición del 'while'");
    const body = this.blockStatement();

    return {
      kind: 'While',
      condition,
      body,
      line: whileToken.line,
      column: whileToken.column,
    };
  }

  private forStatement(): ForStmt | ForInStmt {
    const forToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'for'");

    let initializer: VarDeclStmt | ExprStmt | undefined;

    if (this.match(TokenType.LET, TokenType.CONST)) {
      const varKeyword = this.previous();
      const isConst = varKeyword.type === TokenType.CONST;
      const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba un nombre de variable');

      let typeAnnotation: TypeNode | undefined;
      if (this.match(TokenType.COLON)) {
        typeAnnotation = this.parseType();
      }

      if (this.match(TokenType.IN)) {
        const iterable = this.expression();
        this.consume(TokenType.RPAREN, "Se esperaba ')' después de la expresión en 'for ... in'");
        const body = this.blockStatement();
        return {
          kind: 'ForIn',
          isConst,
          variable: nameToken.lexeme,
          typeAnnotation,
          iterable,
          body,
          line: forToken.line,
          column: forToken.column,
        };
      }

      this.consume(TokenType.ASSIGN, "Se esperaba '=' o 'in' en la cabecera del 'for'");
      const initExpr = this.expression();
      this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la inicialización del 'for'");

      initializer = {
        kind: 'VarDecl',
        isConst,
        name: nameToken.lexeme,
        typeAnnotation,
        initializer: initExpr,
        line: varKeyword.line,
        column: varKeyword.column,
      };
    } else if (!this.match(TokenType.SEMICOLON)) {
      const expr = this.expression();
      this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la inicialización del 'for'");
      initializer = {
        kind: 'ExprStmt',
        expression: expr,
        line: expr.line,
        column: expr.column,
      };
    }

    let condition: Expression | undefined;
    if (!this.check(TokenType.SEMICOLON)) {
      condition = this.expression();
    }
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la condición del 'for'");

    let increment: Expression | undefined;
    if (!this.check(TokenType.RPAREN)) {
      increment = this.expression();
    }
    this.consume(TokenType.RPAREN, "Se esperaba ')' al final de la cabecera del 'for'");

    const body = this.blockStatement();

    return {
      kind: 'For',
      initializer,
      condition,
      increment,
      body,
      line: forToken.line,
      column: forToken.column,
    };
  }

  private breakStatement(): BreakStmt {
    const token = this.previous();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de 'break'");
    return { kind: 'Break', line: token.line, column: token.column };
  }

  private continueStatement(): ContinueStmt {
    const token = this.previous();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de 'continue'");
    return { kind: 'Continue', line: token.line, column: token.column };
  }

  private returnStatement(): ReturnStmt {
    const returnToken = this.previous();
    let value: Expression | undefined;
    if (!this.check(TokenType.SEMICOLON)) {
      value = this.expression();
    }
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de 'return'");

    return {
      kind: 'Return',
      value,
      line: returnToken.line,
      column: returnToken.column,
    };
  }

  private printStatement(): PrintStmt {
    const printToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'print'");
    const expression = this.expression();
    this.consume(TokenType.RPAREN, "Se esperaba ')' después del argumento de 'print'");
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de 'print(...)'");

    return {
      kind: 'Print',
      expression,
      line: printToken.line,
      column: printToken.column,
    };
  }

  private blockStatement(): BlockStmt {
    const openBrace = this.consume(TokenType.LBRACE, "Se esperaba '{' al inicio del bloque");
    const statements: Statement[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      statements.push(this.statement());
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final del bloque");

    return {
      kind: 'Block',
      statements,
      line: openBrace.line,
      column: openBrace.column,
    };
  }

  private expressionStatement(): Statement {
    const expr = this.expression();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de la expresión");
    return {
      kind: 'ExprStmt',
      expression: expr,
      line: expr.line,
      column: expr.column,
    };
  }

  // --- Tipos ---
  private parseType(): TypeNode {
    const first = this.parseIntersectionType();
    if (!this.check(TokenType.PIPE)) {
      return first;
    }

    const types: TypeNode[] = [first];
    while (this.match(TokenType.PIPE)) {
      types.push(this.parseIntersectionType());
    }

    return {
      kind: 'UnionType',
      types,
      line: first.line,
      column: first.column,
    };
  }

  // Los sufijos [] ligan primero, después & y finalmente |.
  private parseIntersectionType(): TypeNode {
    const first = this.parseSingleType();
    if (!this.check(TokenType.AMP)) return first;
    const types = [first];
    while (this.match(TokenType.AMP)) types.push(this.parseSingleType());
    return { kind: 'IntersectionType', types, line: first.line, column: first.column };
  }

  private parseSingleType(): TypeNode {
    const token = this.peek();
    let baseType: TypeNode;

    if (this.match(TokenType.NUMBER_TYPE)) {
      baseType = { kind: 'PrimitiveType', name: 'number', line: token.line, column: token.column };
    } else if (this.match(TokenType.STRING_TYPE)) {
      baseType = { kind: 'PrimitiveType', name: 'string', line: token.line, column: token.column };
    } else if (this.match(TokenType.BOOLEAN_TYPE)) {
      baseType = { kind: 'PrimitiveType', name: 'boolean', line: token.line, column: token.column };
    } else if (this.match(TokenType.VOID)) {
      baseType = { kind: 'PrimitiveType', name: 'void', line: token.line, column: token.column };
    } else if (this.match(TokenType.NULL)) {
      baseType = { kind: 'PrimitiveType', name: 'null', line: token.line, column: token.column };
    } else if (this.match(TokenType.NUMBER, TokenType.MINUS)) {
      const negative = token.type === TokenType.MINUS;
      const number = negative
        ? this.consume(TokenType.NUMBER, "Se esperaba un número después de '-' en el tipo literal")
        : token;
      const value = Number(number.literal) * (negative ? -1 : 1);
      if (!Number.isFinite(value)) {
        throw new CraftError('Parser', 'El tipo literal numérico debe ser finito', token.line, token.column);
      }
      baseType = { kind: 'LiteralType', value, line: token.line, column: token.column };
    } else if (this.match(TokenType.STRING)) {
      baseType = { kind: 'LiteralType', value: String(token.literal), line: token.line, column: token.column };
    } else if (this.match(TokenType.TRUE, TokenType.FALSE)) {
      baseType = { kind: 'LiteralType', value: token.type === TokenType.TRUE, line: token.line, column: token.column };
    } else if (this.match(TokenType.LBRACKET)) {
      const elements: TypeNode[] = [];
      if (!this.check(TokenType.RBRACKET)) {
        do {
          if (this.check(TokenType.RBRACKET)) break;
          elements.push(this.parseType());
        } while (this.match(TokenType.COMMA));
      }
      this.consume(TokenType.RBRACKET, "Se esperaba ']' al cerrar el tipo tupla");
      baseType = { kind: 'TupleType', elements, line: token.line, column: token.column };
    } else if (this.match(TokenType.IDENTIFIER)) {
      let typeArgs: TypeNode[] | undefined;
      if (this.match(TokenType.LT)) {
        typeArgs = [];
        do {
          typeArgs.push(this.parseType());
        } while (this.match(TokenType.COMMA));
        this.consume(TokenType.GT, "Se esperaba '>' al cerrar los argumentos de tipo");
      }
      baseType = {
        kind: 'StructType',
        name: token.lexeme,
        typeArgs,
        line: token.line,
        column: token.column,
      };
    } else if (this.match(TokenType.LPAREN)) {
      const lparen = this.previous();

      const params: TypeNode[] = [];
      let requiredParams = 0;
      const defaultParams: number[] = [];
      let hasLabels = false;
      let seenOptional = false;
      const labels = new Set<string>();
      if (!this.check(TokenType.RPAREN)) {
        do {
          const start = this.peek();
          // Una etiqueta siempre va seguida de ':' o '?:'. El resto se
          // interpreta según la gramática anterior de tipos sin nombre.
          const named = this.check(TokenType.IDENTIFIER) &&
            (this.tokens[this.current + 1]?.type === TokenType.COLON ||
              (this.tokens[this.current + 1]?.type === TokenType.QUESTION &&
                this.tokens[this.current + 2]?.type === TokenType.COLON));
          let optional = false;
          if (named) {
            hasLabels = true;
            const label = this.advance();
            if (labels.has(label.lexeme)) {
              throw new CraftError('Parser', `Parámetro duplicado '${label.lexeme}'`, label.line, label.column);
            }
            labels.add(label.lexeme);
            optional = this.match(TokenType.QUESTION);
            this.consume(TokenType.COLON, "Se esperaba ':' después de la etiqueta");
          }
          params.push(this.parseType());
          if (!named) optional = this.match(TokenType.QUESTION);
          const hasDefault = this.match(TokenType.ASSIGN);
          this.checkDefaultMarker(optional, hasDefault, start);
          if (hasDefault) defaultParams.push(params.length - 1);
          this.checkParameterOrder(optional || hasDefault, seenOptional, start);
          seenOptional ||= optional || hasDefault;
          if (!optional && !hasDefault) requiredParams++;
        } while (this.match(TokenType.COMMA));
      }
      this.consume(TokenType.RPAREN, "Se esperaba ')' después del tipo");
      if (this.match(TokenType.ARROW)) {
        baseType = {
          kind: 'FunctionType', params,
          ...(seenOptional ? { requiredParams } : {}),
          ...(defaultParams.length ? { defaultParams } : {}),
          returnType: this.parseType(), line: lparen.line, column: lparen.column,
        };
      } else if (params.length === 1 && !seenOptional && !hasLabels) {
        baseType = params[0];
      } else {
        const next = this.peek();
        throw new CraftError('Parser', "Se esperaba '=>' en el tipo función", next.line, next.column);
      }
    } else {
      throw new CraftError(
        'Parser',
        `Tipo inválido: '${token.lexeme}'`,
        token.line,
        token.column
      );
    }

    while (this.match(TokenType.LBRACKET)) {
      const bracket = this.previous();
      this.consume(TokenType.RBRACKET, "Se esperaba ']' en el tipo arreglo");
      baseType = {
        kind: 'ArrayType',
        elementType: baseType,
        line: bracket.line,
        column: bracket.column,
      };
    }

    return baseType;
  }

  // --- Expresiones (por precedencia) ---
  private expression(): Expression {
    return this.assignment();
  }

  private assignment(): Expression {
    const expr = this.conditional();

    if (
      this.match(
        TokenType.ASSIGN,
        TokenType.PLUS_ASSIGN,
        TokenType.MINUS_ASSIGN,
        TokenType.STAR_ASSIGN,
        TokenType.SLASH_ASSIGN,
        TokenType.NULLISH_ASSIGN
      )
    ) {
      const opToken = this.previous();
      const value = this.assignment();

      if (expr.kind === 'Identifier' || expr.kind === 'Index' || expr.kind === 'Member') {
        return {
          kind: 'Assign',
          operator: opToken.lexeme as AssignOp,
          target: expr,
          value,
          line: opToken.line,
          column: opToken.column,
        };
      }

      throw new CraftError('Parser', 'Objetivo de asignación inválido', opToken.line, opToken.column);
    }

    return expr;
  }

  // Entre coalescencia y asignación. Ambas ramas aceptan una asignación
  // completa; al consumirlas recursivamente el ternario asocia a la derecha.
  private conditional(): Expression {
    const condition = this.coalescence();
    if (!this.match(TokenType.QUESTION)) return condition;
    const question = this.previous();
    const whenTrue = this.assignment();
    const colon = this.consume(TokenType.COLON, "Se esperaba ':' en la expresión condicional");
    const whenFalse = this.assignment();
    return {
      kind: 'Conditional', condition, whenTrue, whenFalse,
      colonPosition: { line: colon.line, column: colon.column },
      line: question.line, column: question.column,
    };
  }

  // Como en JavaScript, ?? es asociativo a la izquierda y no admite
  // mezclas directas con && o ||. Grouping delimita la expresión lógica.
  private coalescence(): Expression {
    let expr = this.logicOr();
    const isLogical = (value: Expression) => value.kind === 'Binary' &&
      (value.operator === '&&' || value.operator === '||');
    while (this.match(TokenType.NULLISH)) {
      const op = this.previous();
      const right = this.logicOr();
      if (isLogical(expr) || isLogical(right)) {
        throw new CraftError('Parser', "El operador '??' requiere paréntesis al combinarse con '&&' o '||'", op.line, op.column);
      }
      expr = { kind: 'Binary', operator: '??', left: expr, right, line: op.line, column: op.column };
    }
    return expr;
  }

  private logicOr(): Expression {
    let expr = this.logicAnd();
    while (this.match(TokenType.OR)) {
      const opToken = this.previous();
      const right = this.logicAnd();
      expr = {
        kind: 'Binary',
        operator: '||',
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private logicAnd(): Expression {
    let expr = this.equality();
    while (this.match(TokenType.AND)) {
      const opToken = this.previous();
      const right = this.equality();
      expr = {
        kind: 'Binary',
        operator: '&&',
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private equality(): Expression {
    let expr = this.comparison();
    while (this.match(TokenType.EQ, TokenType.NEQ)) {
      const opToken = this.previous();
      const right = this.comparison();
      expr = {
        kind: 'Binary',
        operator: opToken.lexeme as BinaryOp,
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private comparison(): Expression {
    let expr = this.term();
    while (this.match(TokenType.LT, TokenType.LTE, TokenType.GT, TokenType.GTE)) {
      const opToken = this.previous();
      const right = this.term();
      expr = {
        kind: 'Binary',
        operator: opToken.lexeme as BinaryOp,
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private term(): Expression {
    let expr = this.factor();
    while (this.match(TokenType.PLUS, TokenType.MINUS)) {
      const opToken = this.previous();
      const right = this.factor();
      expr = {
        kind: 'Binary',
        operator: opToken.lexeme as BinaryOp,
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private factor(): Expression {
    let expr = this.unary();
    while (this.match(TokenType.STAR, TokenType.SLASH)) {
      const opToken = this.previous();
      const right = this.unary();
      expr = {
        kind: 'Binary',
        operator: opToken.lexeme as BinaryOp,
        left: expr,
        right,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return expr;
  }

  private unary(): Expression {
    if (this.match(TokenType.AWAIT)) {
      const opToken = this.previous();
      const expr = this.unary();
      return {
        kind: 'Await',
        expression: expr,
        line: opToken.line,
        column: opToken.column,
      };
    }

    if (this.match(TokenType.PLUS_PLUS, TokenType.MINUS_MINUS)) {
      const opToken = this.previous();
      const target = this.call();
      if (target.kind !== 'Identifier' && target.kind !== 'Index' && target.kind !== 'Member') {
        throw new CraftError(
          'Parser',
          `El operador '${opToken.lexeme}' requiere una variable, elemento o propiedad`,
          opToken.line,
          opToken.column
        );
      }
      return {
        kind: 'Update',
        operator: opToken.lexeme as '++' | '--',
        prefix: true,
        target,
        line: opToken.line,
        column: opToken.column,
      };
    }

    if (this.match(TokenType.BANG, TokenType.MINUS)) {
      const opToken = this.previous();
      const operand = this.unary();
      return {
        kind: 'Unary',
        operator: opToken.lexeme as UnaryOp,
        operand,
        line: opToken.line,
        column: opToken.column,
      };
    }
    return this.call();
  }

  private recordPostfixEnd(expr: Expression): void {
    const token = this.previous();
    this.postfixEnds.set(expr, {
      line: token.endLine ?? token.line,
      column: token.endColumn ?? token.column + token.lexeme.length,
    });
  }

  private call(): Expression {
    let expr = this.primary();
    this.recordPostfixEnd(expr);
    let chainStart: Token | undefined;

    while (true) {
      const optional = this.match(TokenType.OPTIONAL_DOT);
      if (optional) chainStart ??= this.previous();
      if (this.check(TokenType.LT) &&
          (optional || expr.kind === 'Identifier' || expr.kind === 'Member')) {
        const typeArgs = this.tryParseTypeArgs(TokenType.LPAREN);
        if (typeArgs) {
          this.consume(TokenType.LPAREN, "Se esperaba '('");
          const args: Expression[] = [];
          if (!this.check(TokenType.RPAREN)) {
            do {
              args.push(this.expression());
            } while (this.match(TokenType.COMMA));
          }
          this.consume(TokenType.RPAREN, "Se esperaba ')' después de los argumentos");
          expr = {
            kind: 'Call',
            ...(optional ? { optional: true } : {}),
            callee: expr,
            typeArgs,
            args,
            line: expr.line,
            column: expr.column,
          };
          this.recordPostfixEnd(expr);
          continue;
        }
      }
      if (this.match(TokenType.LPAREN)) {
        const args: Expression[] = [];
        if (!this.check(TokenType.RPAREN)) {
          do {
            args.push(this.expression());
          } while (this.match(TokenType.COMMA));
        }
        this.consume(TokenType.RPAREN, "Se esperaba ')' después de los argumentos");
        expr = {
          kind: 'Call',
          ...(optional ? { optional: true } : {}),
          callee: expr,
          args,
          line: expr.line,
          column: expr.column,
        };
      } else if (this.match(TokenType.LBRACKET)) {
        const index = this.expression();
        this.consume(TokenType.RBRACKET, "Se esperaba ']' después del índice");
        expr = {
          kind: 'Index',
          ...(optional ? { optional: true } : {}),
          object: expr,
          index,
          line: expr.line,
          column: expr.column,
        };
      } else if (optional || this.match(TokenType.DOT)) {
        const propToken = this.consume(
          TokenType.IDENTIFIER,
          "Se esperaba un nombre de propiedad o método después de '.' o '?.'"
        );
        expr = {
          kind: 'Member',
          ...(optional ? { optional: true } : {}),
          object: expr,
          property: propToken.lexeme,
          line: propToken.line,
          column: propToken.column,
        };
      } else {
        break;
      }
      this.recordPostfixEnd(expr);
    }

    if (chainStart) {
      expr = { kind: 'OptionalChain', expression: expr, line: chainStart.line, column: chainStart.column };
      this.recordPostfixEnd(expr);
    }

    if (this.match(TokenType.PLUS_PLUS, TokenType.MINUS_MINUS)) {
      const opToken = this.previous();
      if (expr.kind !== 'Identifier' && expr.kind !== 'Index' && expr.kind !== 'Member') {
        throw new CraftError(
          'Parser',
          `El operador '${opToken.lexeme}' requiere una variable, elemento o propiedad`,
          opToken.line,
          opToken.column
        );
      }
      return {
        kind: 'Update',
        operator: opToken.lexeme as '++' | '--',
        prefix: false,
        target: expr,
        line: opToken.line,
        column: opToken.column,
      };
    }

    return expr;
  }

  private primary(): Expression {
    if (this.match(TokenType.ASYNC)) {
      const asyncToken = this.previous();
      this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'async'");
      return this.arrowFunction(asyncToken, true);
    }

    if (this.match(TokenType.NUMBER)) {
      const t = this.previous();
      return {
        kind: 'Literal',
        valueType: 'number',
        value: Number(t.literal),
        line: t.line,
        column: t.column,
      };
    }

    if (this.match(TokenType.STRING)) {
      const t = this.previous();
      return {
        kind: 'Literal',
        valueType: 'string',
        value: String(t.literal ?? ''),
        line: t.line,
        column: t.column,
      };
    }

    if (this.match(TokenType.TEMPLATE)) {
      const t = this.previous();
      const parts: TemplatePartNode[] = [];

      for (const part of t.templateParts ?? []) {
        if (part.kind === 'text') {
          parts.push({ kind: 'text', value: part.value });
        } else {
          if (part.source.trim() === '') {
            throw new CraftError('Parser', 'Expresión vacía dentro de ${...}', part.line, part.column);
          }
          const subTokens = new Lexer(part.source, part.line, part.column).tokenize();
          const subParser = new Parser(subTokens);
          const expr = subParser.parseSingleExpression();
          for (const [node, end] of subParser.postfixEnds) this.postfixEnds.set(node, end);
          parts.push({ kind: 'expr', expression: expr });
        }
      }

      return {
        kind: 'TemplateLiteral',
        parts,
        line: t.line,
        column: t.column,
      };
    }
    
    if (this.match(TokenType.TRUE, TokenType.FALSE)) {
      const t = this.previous();
      return {
        kind: 'Literal',
        valueType: 'boolean',
        value: t.type === TokenType.TRUE,
        line: t.line,
        column: t.column,
      };
    }

    if (this.match(TokenType.NULL)) {
      const t = this.previous();
      return {
        kind: 'Literal',
        valueType: 'null',
        value: null,
        line: t.line,
        column: t.column,
      };
    }
    
    if (this.match(TokenType.THIS)) {
      const t = this.previous();
      return {
        kind: 'This',
        line: t.line,
        column: t.column,
      };
    }
    
    if (this.match(TokenType.IDENTIFIER)) {
      const t = this.previous();
      const typeArgs = this.tryParseTypeArgs(TokenType.LBRACE);
      if (this.match(TokenType.LBRACE)) {
        return this.structLiteral(t, typeArgs);
      }
      return {
        kind: 'Identifier',
        name: t.lexeme,
        line: t.line,
        column: t.column,
      };
    }

    if (this.match(TokenType.LBRACKET)) {
      const bracket = this.previous();
      const elements: Array<Expression | SpreadElement> = [];
      if (!this.check(TokenType.RBRACKET)) {
        do {
          if (this.check(TokenType.RBRACKET)) break;
          if (this.match(TokenType.SPREAD)) {
            const spreadTok = this.previous();
            const expr = this.expression();
            elements.push({
              kind: 'Spread',
              expression: expr,
              line: spreadTok.line,
              column: spreadTok.column,
            });
          } else {
            elements.push(this.expression());
          }
        } while (this.match(TokenType.COMMA));
      }
      this.consume(TokenType.RBRACKET, "Se esperaba ']' al final del arreglo");
      return {
        kind: 'ArrayLiteral',
        elements,
        line: bracket.line,
        column: bracket.column,
      };
    }

    if (this.match(TokenType.LPAREN)) {
      const lparen = this.previous();
      if (this.isArrowFunctionStart()) {
        return this.arrowFunction(lparen);
      }
      const expr = this.expression();
      this.consume(TokenType.RPAREN, "Se esperaba ')' después de la expresión");
      return {
        kind: 'Grouping',
        expression: expr,
        line: lparen.line,
        column: lparen.column,
      };
    }

    if (this.match(TokenType.MATCH)) {
      return this.matchExpression();
    }
    
    const unexpected = this.peek();
    throw new CraftError(
      'Parser',
      `Se esperaba una expresión, se encontró '${unexpected.lexeme || 'EOF'}'`,
      unexpected.line,
      unexpected.column
    );
  }

  private structLiteral(nameToken: Token, typeArgs?: TypeNode[]): StructLiteralExpr {
    const entries: StructLiteralEntry[] = [];
    if (!this.check(TokenType.RBRACE)) {
      do {
        if (this.check(TokenType.RBRACE)) break;
        if (this.match(TokenType.SPREAD)) {
          const spreadTok = this.previous();
          const expr = this.expression();
          entries.push({
            kind: 'spread',
            expression: expr,
            line: spreadTok.line,
            column: spreadTok.column,
          });
        } else {
          const fieldName = this.consume(TokenType.IDENTIFIER, 'Se esperaba el nombre del campo');
          this.consume(TokenType.COLON, "Se esperaba ':' después del nombre del campo");
          const value = this.expression();
          entries.push({
            kind: 'field',
            name: fieldName.lexeme,
            value,
            line: fieldName.line,
            column: fieldName.column,
          });
        }
      } while (this.match(TokenType.COMMA));
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final de la instancia del 'struct'");

    return {
      kind: 'StructLiteral',
      structName: nameToken.lexeme,
      typeArgs,
      entries,
      line: nameToken.line,
      column: nameToken.column,
    };
  }

  private parseTypeParams(): TypeParam[] | undefined {
    if (!this.match(TokenType.LT)) return undefined;
    const params: TypeParam[] = [];
    do {
      const token = this.consume(TokenType.IDENTIFIER, 'Se esperaba un nombre de parámetro de tipo');
      params.push({ name: token.lexeme, line: token.line, column: token.column });
    } while (this.match(TokenType.COMMA));
    this.consume(TokenType.GT, "Se esperaba '>' al cerrar los parámetros genéricos");
    return params;
  }

  private tryParseTypeArgs(followedBy: TokenType): TypeNode[] | undefined {
    if (!this.check(TokenType.LT)) return undefined;
    const savedPos = this.current;
    try {
      this.advance();
      const args: TypeNode[] = [];
      if (!this.check(TokenType.GT)) {
        do {
          args.push(this.parseType());
        } while (this.match(TokenType.COMMA));
      }
      if (args.length === 0) {
        this.current = savedPos;
        return undefined;
      }
      this.consume(TokenType.GT, "Se esperaba '>'");
      if (!this.check(followedBy)) {
        this.current = savedPos;
        return undefined;
      }
      return args;
    } catch {
      this.current = savedPos;
      return undefined;
    }
  }
  
  private declareStatement(): DeclareVarStmt | DeclareFnStmt | DeclareStructStmt | DeclareModuleStmt {
    const declareToken = this.previous();

    if (this.match(TokenType.LET, TokenType.CONST)) {
      return this.declareVar(this.previous().type === TokenType.CONST);
    }
    if (this.match(TokenType.FN)) {
      return this.declareFn();
    }
    if (this.match(TokenType.STRUCT)) {
      return this.declareStruct();
    }
    if (this.check(TokenType.IDENTIFIER) && this.peek().lexeme === 'module') {
      this.advance();
      return this.declareModule(declareToken);
    }

    const unexpected = this.peek();
    throw new CraftError(
      'Parser',
      "Después de 'declare' se esperaba 'let', 'const', 'fn', 'struct' o 'module'",
      unexpected.line,
      unexpected.column
    );
  }

  private declareVar(isConst: boolean): DeclareVarStmt {
    const kw = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba nombre de variable declarada');
    this.consume(TokenType.COLON, "Se esperaba ':' y el tipo en la declaración 'declare'");
    const typeAnnotation = this.parseType();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' al final de 'declare'");
    return {
      kind: 'DeclareVar',
      isConst,
      name: nameToken.lexeme,
      typeAnnotation,
      line: kw.line,
      column: kw.column,
    };
  }

  private declareFn(): DeclareFnStmt {
    const fnToken = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, 'Se esperaba nombre de función declarada');
    const typeParams = this.parseTypeParams();

    this.consume(TokenType.LPAREN, "Se esperaba '(' después del nombre de la función");
    const params = this.parseNamedParams(true);
    this.consume(TokenType.COLON, "Se esperaba ':' y el tipo de retorno en 'declare fn'");
    const returnType = this.parseType();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' al final de 'declare fn'");

    return {
      kind: 'DeclareFn',
      name: nameToken.lexeme,
      namePosition: { line: nameToken.line, column: nameToken.column },
      typeParams,
      params,
      returnType,
      line: fnToken.line,
      column: fnToken.column,
    };
  }

  private declareStruct(): DeclareStructStmt {
    const structToken = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, "Se esperaba nombre para 'declare struct'");
    const typeParams = this.parseTypeParams();
    this.consume(TokenType.LBRACE, "Se esperaba '{' después del nombre");

    const fields: StructField[] = [];
    const methods: DeclareFnStmt[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.match(TokenType.FN)) {
        methods.push(this.declareFn());
      } else {
        const fieldName = this.consume(TokenType.IDENTIFIER, 'Se esperaba un campo o método (fn)');
        const optional = this.match(TokenType.QUESTION);
        this.consume(TokenType.COLON, "Se esperaba ':' después del campo");
        const typeAnnotation = this.parseType();
        this.consume(TokenType.SEMICOLON, "Se esperaba ';' después del tipo del campo");
        fields.push({
          name: fieldName.lexeme,
          ...(optional ? { optional: true } : {}),
          typeAnnotation,
          line: fieldName.line,
          column: fieldName.column,
        });
      }
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final de 'declare struct'");

    return {
      kind: 'DeclareStruct',
      name: nameToken.lexeme,
      typeParams,
      fields,
      methods,
      line: structToken.line,
      column: structToken.column,
    };
  }

  private interfaceDeclaration(): InterfaceDeclStmt {
    const ifaceToken = this.previous();
    const nameToken = this.consume(TokenType.IDENTIFIER, "Se esperaba un nombre para la 'interface'");
    const typeParams = this.parseTypeParams();
    this.consume(TokenType.LBRACE, "Se esperaba '{' después del nombre de la 'interface'");

    const fields: StructField[] = [];
    const methods: DeclareFnStmt[] = [];

    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      if (this.match(TokenType.FN)) {
        methods.push(this.declareFn());
      } else {
        const fieldName = this.consume(TokenType.IDENTIFIER, 'Se esperaba un campo o firma de método (fn)');
        const optional = this.match(TokenType.QUESTION);
        this.consume(TokenType.COLON, "Se esperaba ':' después del nombre del campo");
        const typeAnnotation = this.parseType();
        this.consume(TokenType.SEMICOLON, "Se esperaba ';' después del tipo del campo");
        fields.push({
          name: fieldName.lexeme,
          ...(optional ? { optional: true } : {}),
          typeAnnotation,
          line: fieldName.line,
          column: fieldName.column,
        });
      }
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final de la 'interface'");

    return {
      kind: 'InterfaceDecl',
      name: nameToken.lexeme,
      typeParams,
      fields,
      methods,
      line: ifaceToken.line,
      column: ifaceToken.column,
    };
  }
  
  private declareModule(declareToken: Token): DeclareModuleStmt {
    const modToken = this.consume(
      TokenType.STRING,
      "Se esperaba el nombre del módulo entre comillas después de 'declare module'"
    );
    this.consume(TokenType.LBRACE, "Se esperaba '{' al inicio de 'declare module'");

    const declarations: Array<DeclareVarStmt | DeclareFnStmt | DeclareStructStmt> = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      this.match(TokenType.EXPORT); // 'export' opcional dentro de declare module
      if (this.match(TokenType.LET, TokenType.CONST)) {
        declarations.push(this.declareVar(this.previous().type === TokenType.CONST));
      } else if (this.match(TokenType.FN)) {
        declarations.push(this.declareFn());
      } else if (this.match(TokenType.STRUCT)) {
        declarations.push(this.declareStruct());
      } else {
        const unexpected = this.peek();
        throw new CraftError(
          'Parser',
          "Dentro de 'declare module' solo se permiten 'let', 'const', 'fn' o 'struct'",
          unexpected.line,
          unexpected.column
        );
      }
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final de 'declare module'");

    return {
      kind: 'DeclareModule',
      moduleName: String(modToken.literal ?? ''),
      declarations,
      line: declareToken.line,
      column: declareToken.column,
    };
  }
  
  // --- Utilidades del Parser ---
  private tryStatement(): TryStmt {
    const tryToken = this.previous();
    const tryBlock = this.blockStatement();

    let catchClause: CatchClause | undefined;
    if (this.match(TokenType.CATCH)) {
      const catchToken = this.previous();
      let paramName: string | undefined;
      let paramType: TypeNode | undefined;

      if (this.match(TokenType.LPAREN)) {
        const paramToken = this.consume(
          TokenType.IDENTIFIER,
          "Se esperaba el nombre de la variable del 'catch'"
        );
        paramName = paramToken.lexeme;
        if (this.match(TokenType.COLON)) {
          paramType = this.parseType();
        }
        this.consume(TokenType.RPAREN, "Se esperaba ')' después del parámetro del 'catch'");
      }

      const body = this.blockStatement();
      catchClause = {
        paramName,
        paramType,
        body,
        line: catchToken.line,
        column: catchToken.column,
      };
    }

    let finallyBlock: BlockStmt | undefined;
    if (this.match(TokenType.FINALLY)) {
      finallyBlock = this.blockStatement();
    }

    if (!catchClause && !finallyBlock) {
      throw new CraftError(
        'Parser',
        "El bloque 'try' debe tener al menos un bloque 'catch' o 'finally'",
        tryToken.line,
        tryToken.column
      );
    }

    return {
      kind: 'Try',
      tryBlock,
      catchClause,
      finallyBlock,
      line: tryToken.line,
      column: tryToken.column,
    };
  }

  private throwStatement(): ThrowStmt {
    const throwToken = this.previous();
    const expression = this.expression();
    this.consume(TokenType.SEMICOLON, "Se esperaba ';' después de 'throw'");
    return {
      kind: 'Throw',
      expression,
      line: throwToken.line,
      column: throwToken.column,
    };
  }
  
  private parseMatchPatterns(): MatchPattern[] {
    const patterns: MatchPattern[] = [];
    do {
      if (this.check(TokenType.IDENTIFIER) && this.peek().lexeme === '_') {
        const t = this.advance();
        patterns.push({ kind: 'WildcardPattern', line: t.line, column: t.column });
      } else if (this.match(TokenType.NUMBER)) {
        const t = this.previous();
        patterns.push({
          kind: 'LiteralPattern',
          valueType: 'number',
          value: Number(t.literal),
          line: t.line,
          column: t.column,
        });
      } else if (this.match(TokenType.MINUS)) {
        const minus = this.previous();
        const num = this.consume(
          TokenType.NUMBER,
          "Se esperaba un número después de '-' en el patrón de 'match'"
        );
        patterns.push({
          kind: 'LiteralPattern',
          valueType: 'number',
          value: -Number(num.literal),
          line: minus.line,
          column: minus.column,
        });
      } else if (this.match(TokenType.STRING)) {
        const t = this.previous();
        patterns.push({
          kind: 'LiteralPattern',
          valueType: 'string',
          value: String(t.literal ?? ''),
          line: t.line,
          column: t.column,
        });
      } else if (this.match(TokenType.TRUE, TokenType.FALSE)) {
        const t = this.previous();
        patterns.push({
          kind: 'LiteralPattern',
          valueType: 'boolean',
          value: t.type === TokenType.TRUE,
          line: t.line,
          column: t.column,
        });
      } else if (this.match(TokenType.NULL)) {
        const t = this.previous();
        patterns.push({
          kind: 'LiteralPattern',
          valueType: 'null',
          value: null,
          line: t.line,
          column: t.column,
        });
      } else {
        const unexpected = this.peek();
        throw new CraftError(
          'Parser',
          `Patrón inválido en 'match': se encontró '${unexpected.lexeme || 'EOF'}'`,
          unexpected.line,
          unexpected.column
        );
      }
    } while (this.match(TokenType.PIPE));

    return patterns;
  }

  private matchStatement(): MatchStmt {
    const matchToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'match'");
    const subject = this.expression();
    this.consume(TokenType.RPAREN, "Se esperaba ')' después de la expresión del 'match'");
    this.consume(TokenType.LBRACE, "Se esperaba '{' al inicio del 'match'");

    const arms: MatchStmtArm[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const patterns = this.parseMatchPatterns();
      const arrow = this.consume(TokenType.ARROW, "Se esperaba '=>' después del patrón");

      let body: Statement;
      if (this.check(TokenType.LBRACE)) {
        body = this.blockStatement();
        this.match(TokenType.COMMA);
      } else if (this.match(TokenType.PRINT)) {
        body = this.printStatement();
        this.match(TokenType.COMMA);
      } else if (this.match(TokenType.RETURN)) {
        body = this.returnStatement();
        this.match(TokenType.COMMA);
      } else if (this.match(TokenType.BREAK)) {
        body = this.breakStatement();
        this.match(TokenType.COMMA);
      } else if (this.match(TokenType.CONTINUE)) {
        body = this.continueStatement();
        this.match(TokenType.COMMA);
      } else {
        const expr = this.expression();
        body = { kind: 'ExprStmt', expression: expr, line: expr.line, column: expr.column };
        if (!this.check(TokenType.RBRACE)) {
          this.consume(TokenType.COMMA, "Se esperaba ',' o '}' después de la rama del 'match'");
        }
      }

      arms.push({ patterns, body, line: arrow.line, column: arrow.column });
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final del 'match'");
    this.match(TokenType.SEMICOLON); // ';' opcional tras match como sentencia

    return {
      kind: 'MatchStmt',
      subject,
      arms,
      line: matchToken.line,
      column: matchToken.column,
    };
  }

  private matchExpression(): MatchExpr {
    const matchToken = this.previous();
    this.consume(TokenType.LPAREN, "Se esperaba '(' después de 'match'");
    const subject = this.expression();
    this.consume(TokenType.RPAREN, "Se esperaba ')' después de la expresión del 'match'");
    this.consume(TokenType.LBRACE, "Se esperaba '{' al inicio del 'match'");

    const arms: MatchExprArm[] = [];
    while (!this.check(TokenType.RBRACE) && !this.isAtEnd()) {
      const patterns = this.parseMatchPatterns();
      const arrow = this.consume(TokenType.ARROW, "Se esperaba '=>' después del patrón");
      const value = this.expression();
      arms.push({ patterns, value, line: arrow.line, column: arrow.column });

      if (!this.check(TokenType.RBRACE)) {
        this.consume(TokenType.COMMA, "Se esperaba ',' o '}' después de la rama del 'match'");
      }
    }

    this.consume(TokenType.RBRACE, "Se esperaba '}' al final del 'match'");

    return {
      kind: 'MatchExpr',
      subject,
      arms,
      line: matchToken.line,
      column: matchToken.column,
    };
  }
  
  private isArrowFunctionStart(): boolean {
    let offset = 0;
    let depth = 1;

    while (this.current + offset < this.tokens.length) {
      const t = this.tokens[this.current + offset];
      if (t.type === TokenType.EOF) return false;
      if (t.type === TokenType.LPAREN) {
        depth++;
      } else if (t.type === TokenType.RPAREN) {
        depth--;
        if (depth === 0) {
          const next = this.tokens[this.current + offset + 1];
          if (next?.type === TokenType.ARROW) return true;
          if (next?.type !== TokenType.COLON) return false;
          // En b ? (x) : y el ':' no es una anotación de retorno.
          // Probar únicamente la gramática de tipos y exigir '=>';
          // nunca consumir tokens ni registrar nodos de una prueba.
          const saved = this.current;
          try {
            this.current = saved + offset + 2;
            this.parseType();
            return this.check(TokenType.ARROW);
          } catch {
            return false;
          } finally {
            this.current = saved;
          }
        }
      }
      offset++;
    }
    return false;
  }

  private arrowFunction(startToken: Token, isAsync = false): ArrowFnExpr {
    const params: ArrowParam[] = [];
    let seenOptional = false;
    if (!this.check(TokenType.RPAREN)) {
      do {
        const paramName = this.consume(
          TokenType.IDENTIFIER,
          'Se esperaba nombre de parámetro'
        );
        const optional = this.match(TokenType.QUESTION);
        let typeAnnotation: TypeNode | undefined;
        if (this.match(TokenType.COLON)) {
          typeAnnotation = this.parseType();
        }
        const hasDefault = this.match(TokenType.ASSIGN);
        this.checkDefaultMarker(optional, hasDefault, paramName);
        const defaultValue = hasDefault ? this.expression() : undefined;
        this.checkParameterOrder(optional || hasDefault, seenOptional, paramName);
        seenOptional ||= optional || hasDefault;
        params.push({
          name: paramName.lexeme,
          ...(optional ? { optional: true } : {}),
          ...(hasDefault ? { hasDefault: true, defaultValue } : {}),
          typeAnnotation,
          line: paramName.line,
          column: paramName.column,
        });
      } while (this.match(TokenType.COMMA));
    }

    this.consume(TokenType.RPAREN, "Se esperaba ')' después de los parámetros");

    let returnType: TypeNode | undefined;
    if (this.match(TokenType.COLON)) {
      returnType = this.parseType();
    }

    this.consume(TokenType.ARROW, "Se esperaba '=>' en la función flecha");

    const body = this.check(TokenType.LBRACE)
      ? this.blockStatement()
      : this.expression();

      
    return {
      kind: 'ArrowFn',
      isAsync,
      params,
      returnType,
      body,
      line: startToken.line,
      column: startToken.column,
    };
  }
  
  private match(...types: TokenType[]): boolean {
    for (const type of types) {
      if (this.check(type)) {
        this.advance();
        return true;
      }
    }
    return false;
  }

  private consume(type: TokenType, message: string): Token {
    if (this.check(type)) return this.advance();
    const token = this.peek();
    throw new CraftError('Parser', message, token.line, token.column);
  }

  private check(type: TokenType): boolean {
    if (this.isAtEnd()) return false;
    return this.peek().type === type;
  }

  private advance(): Token {
    if (!this.isAtEnd()) this.current++;
    return this.previous();
  }

  private isAtEnd(): boolean {
    return this.peek().type === TokenType.EOF;
  }

  private peek(): Token {
    return this.tokens[this.current];
  }

  private previous(): Token {
    return this.tokens[this.current - 1];
  }
}