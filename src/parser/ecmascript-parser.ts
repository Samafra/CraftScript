import { extname, resolve } from 'node:path';
import { createContextualScanner, type ContextualScanner, type EcmaLexicalGoal } from '../compiler/contextual-scanner.js';
import type { ScannedToken } from '../compiler/scan.js';
import { KEYWORDS, TokenType as T } from '../lexer/token.js';
import type { TsKeyword, TsType, TsTypeAnnotation, TsParameterSyntax, TsTypeAliasDeclaration, TsObjectMember, TsObjectType, TsTupleElement, TsTupleType,
  TsSignature, TsSignatureParameter, TsFunctionType, TsConstructorType, TsInterfaceDeclaration, TsTypeReference, TsTypeArgumentList, TsTypeParameterList, TsTypeParameter, TsTypeParameterModifier, TsTypeQuery, TsImportType, TsImportTypeAttributes, TsInferType, TsMappedType, TsMappedModifier, TsTemplateLiteralType, TsPropertyKey, TsReturnType, TsReturnTypeAnnotation, TsConstType, TsNonNullExpression, TsClassModifier, TsAmbientDeclaration, TsAmbientVariable, TsFunctionOverloadDeclaration, TsParameterProperty, TsParameterPropertyModifier, TsEnumDeclaration, TsEnumMember, TsNamespaceDeclaration, TsAmbientModuleDeclaration, TsEntityNameReference, TsImportEqualsDeclaration } from './typescript-ast.js';
import { CraftError } from '../utils/errors.js';
import { constructorInitialization, overloadKey } from './typescript-runtime.js';
import { validateLegacyAliases } from './typescript-legacy-modules.js';
import { planNamespaces } from './typescript-namespaces.js';
import { bindingNames, validateEcmaEarlyErrors } from './ecmascript-early-errors.js';
import { validateRegExpPattern } from './ecmascript-regexp.js';
import type {
  EcmaRange, EcmaNode, EcmaProgram, EcmaStatement, EcmaExpression, EcmaIdentifier,
  EcmaLiteral, EcmaBlock, EcmaVariableDeclaration, EcmaVariableDeclarator,
  EcmaFunctionDeclaration, EcmaFunctionExpression, EcmaArrow, EcmaArray, EcmaObject,
  EcmaProperty, EcmaSpread, EcmaTemplate, EcmaTemplateElement, EcmaMember, EcmaCall,
  EcmaBinaryOperator, EcmaLogicalOperator, EcmaAssignmentOperator, EcmaUnaryOperator,
  EcmaParameter, EcmaDefaultFunctionDeclaration, EcmaImportDeclaration, EcmaImportBinding,
  EcmaImportAttribute, EcmaModuleName, EcmaStringLiteral, EcmaExportSpecifier,
  EcmaImportExpression, EcmaImportMeta, EcmaYield, EcmaBindingTarget, EcmaPatternTarget,
  EcmaPatternElement, EcmaArrayPattern, EcmaObjectPattern, EcmaParenthesized, EcmaSwitchCase,
  EcmaRestElement, EcmaClassDeclaration, EcmaDefaultClassDeclaration, EcmaClassExpression,
  EcmaClassBody, EcmaClassElement, EcmaMethodKind,
  EcmaPrivateIdentifier, EcmaNewExpression, EcmaMetaProperty, EcmaSuper,
  EcmaCatchClause,
} from './ecmascript-ast.js';

const tsClassModifiers = new Set<TsClassModifier>(['public','protected','private','readonly','override','abstract','declare']);
const tsParameterPropertyModifiers = new Set<TsParameterPropertyModifier>(['public','protected','private','readonly','override']);
const tsKeywords = new Set<TsKeyword>(['any', 'unknown', 'never', 'void', 'undefined',
  'null', 'boolean', 'number', 'string', 'bigint', 'symbol', 'object']);

type Operator = EcmaBinaryOperator | EcmaLogicalOperator;
interface PrivateScope {
  parent: PrivateScope | null;
  declarations: Map<string, { static: boolean; kinds: Set<EcmaMethodKind | 'field'> }>;
}
interface MetaContext {
  superProperty: boolean;
  superCall: boolean;
  newTarget: boolean;
  forbidArguments: boolean;
}
const moduleMeta: MetaContext = { superProperty: false, superCall: false, newTarget: false, forbidArguments: false };
const functionMeta: MetaContext = { ...moduleMeta, newTarget: true };

// De menor a mayor precedencia. Potencia es asociativa por la derecha.
const binaryPrecedence: Readonly<Partial<Record<Operator, number>>> = Object.freeze({
  '??': 1, '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6, '===': 6, '!==': 6,
  '<': 7, '<=': 7, '>': 7, '>=': 7, in: 7, instanceof: 7,
  '<<': 8, '>>': 8, '>>>': 8, '+': 9, '-': 9,
  '*': 10, '/': 10, '%': 10, '**': 11,
});
const assignmentOperators = new Set<EcmaAssignmentOperator>([
  '=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=',
  '&=', '|=', '^=', '&&=', '||=', '??=',
]);
const unaryOperators = new Set<EcmaUnaryOperator>(['+', '-', '!', '~', 'typeof', 'void', 'delete']);

// Comparar clases de tokens además del texto: un string que contenga "+"
// no es un operador. Para keywords, el lexema decodificado identifica la
// palabra pero su grafía escapada se rechaza al usarla gramaticalmente.
const binaryTokens = new Set<T>([
  T.NULLISH, T.OR, T.AND, T.PIPE, T.XOR, T.AMP, T.EQ, T.NEQ, T.STRICT_EQ, T.STRICT_NEQ,
  T.LT, T.LTE, T.GT, T.GTE, T.IN, T.KEYWORD, T.SHIFT_LEFT, T.SHIFT_RIGHT, T.SHIFT_UNSIGNED,
  T.PLUS, T.MINUS, T.STAR, T.SLASH, T.PERCENT, T.POWER,
]);
const assignmentTokens = new Set<T>([
  T.ASSIGN, T.PLUS_ASSIGN, T.MINUS_ASSIGN, T.STAR_ASSIGN, T.SLASH_ASSIGN, T.PERCENT_ASSIGN,
  T.POWER_ASSIGN, T.SHIFT_LEFT_ASSIGN, T.SHIFT_RIGHT_ASSIGN, T.SHIFT_UNSIGNED_ASSIGN,
  T.AMP_ASSIGN, T.PIPE_ASSIGN, T.XOR_ASSIGN, T.AND_ASSIGN, T.OR_ASSIGN, T.NULLISH_ASSIGN,
]);
const unaryTokens = new Set<T>([T.PLUS, T.MINUS, T.BANG, T.TILDE, T.VOID, T.KEYWORD]);

function range(kind: string, start: EcmaRange, end: EcmaRange) {
  return { kind, start: start.start, end: end.end, line: start.line, column: start.column,
    endLine: end.endLine, endColumn: end.endColumn };
}

function logical(operator: Operator): operator is EcmaLogicalOperator {
  return operator === '??' || operator === '&&' || operator === '||';
}

function isAssertion(expression: EcmaExpression): expression is import('./typescript-ast.js').TsAssertionExpression {
  return expression.kind === 'TsAsExpression' || expression.kind === 'TsSatisfiesExpression' ||
    expression.kind === 'TsTypeAssertion' || expression.kind === 'TsNonNullExpression';
}

function unparenthesize(expression: EcmaExpression): EcmaExpression {
  while (expression.kind === 'ParenthesizedExpression') expression = expression.expression;
  return expression;
}

/**
 * Parser descendente del subconjunto ECMAScript de I.2.H. El objetivo
 * regexp se elige al iniciar una expresión, normal al continuarla;
 * template-tail solo al cerrar la expresión interpolada. No utiliza
 * TypeScript/V8 como parser ni traduce los nodos al AST nativo.
 */
export class EcmaParser {
  private readonly scanner: ContextualScanner;
  private readonly path: string;
  private last?: ScannedToken;
  private lookahead = new Map<EcmaLexicalGoal, ScannedToken>();
  private functionDepth = 0;
  private loopDepth = 0;
  private switchDepth = 0;
  private labels = new Map<string, boolean>();
  private allowIn = true;
  // Metadatos de cobertura privados: no forman parte del contrato público.
  private trailingComma = new WeakSet<EcmaArray | EcmaObject>();
  private coverErrors = new WeakMap<EcmaObject, { at: EcmaRange; message: string }>();
  // El módulo admite await de nivel superior; una función regular lo deshabilita.
  private allowAwait = true;
  private allowYield = false;
  private inParameters = false;
  private meta: MetaContext = moduleMeta;
  private privateScope: PrivateScope | null = null;
  // Los usos se comprueban al terminar: una declaración privada puede
  // aparecer después del método que la usa, incluso en una clase exterior.
  private privateUses: { id: EcmaPrivateIdentifier; scope: PrivateScope | null }[] = [];

  private typeDepth = 0;
  private hasEnums = false;
  private hasNamespaces = false;
  private hasLegacyAliases = false;
  private inNamespaceBody = false;
  private trailingTypeParameterComma = new WeakSet<TsTypeParameterList>();
  private untypedReturnInConditional = false;

  constructor(source: string, filePath: string, private readonly typescript = false, private readonly declarationFile = false, private readonly globalDeclarationFile = false) {
    this.path = resolve(filePath);
    this.scanner = createContextualScanner(source, this.path);
  }

  parse(): EcmaProgram {
    const body: EcmaStatement[] = this.declarationFile ? this.ambientStatements(true, true) : [];
    while (!this.at(T.EOF)) body.push(this.statement(true, true));
    const eof = this.take();
    // Un objeto de cobertura puede contener una abreviatura con default
    // o dos __proto__. Solo son legales si se convirtió a ObjectPattern.
    this.validateCover(body);
    this.validatePrivateUses();
    const program = this.node('Program', { start: 0, end: 0, line: 1, column: 1, endLine: 1, endColumn: 1 },
      { sourceType: 'module' as const, body }, eof);
    validateEcmaEarlyErrors(program, (at, message) => this.error(at, message), this.hasEnums, this.declarationFile);
    const namespacePlan = this.hasNamespaces ? planNamespaces(program, (at,message)=>this.error(at,message)) : undefined;
    if (this.hasLegacyAliases) validateLegacyAliases(program, namespacePlan, (at,message)=>this.error(at,message));
    return program;
  }

  private validateCover(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(v => this.validateCover(v)); return; }
    if ('kind' in value && ['TsAmbientVariableDeclaration','TsAmbientFunctionDeclaration','TsAmbientClassDeclaration','TsClassPropertySignature','TsClassMethodSignature','TsClassMethodOverload','TsFunctionOverloadDeclaration'].includes(String(value.kind))) return;
    if ('kind' in value && (value.kind === 'TsTypeAnnotation' || value.kind === 'TsTypeAliasDeclaration' || value.kind === 'TsInterfaceDeclaration' || value.kind === 'TsTypeParameterList' || value.kind === 'TsTypeArgumentList')) return;
    if ('kind' in value && (value.kind === 'TsAsExpression' || value.kind === 'TsSatisfiesExpression' || value.kind === 'TsTypeAssertion')) {
      this.validateCover((value as import('./typescript-ast.js').TsAssertionExpression).expression);
      return;
    }
    if ('kind' in value && value.kind === 'ObjectExpression') {
      const problem = this.coverErrors.get(value as EcmaObject);
      if (problem) this.error(problem.at, problem.message);
    }
    Object.values(value).forEach(v => this.validateCover(v));
  }

  private validatePrivateUses(): void {
    for (const { id, scope } of this.privateUses) {
      let current = scope;
      while (current && !current.declarations.has(id.name)) current = current.parent;
      if (!current) this.error(id, `Nombre privado #${id.name} no declarado en una clase accesible`);
    }
  }

  private withMeta<B>(meta: MetaContext, parse: () => B): B {
    const previous = this.meta;
    this.meta = meta;
    try { return parse(); } finally { this.meta = previous; }
  }

  /** Campos y bloques static tienen su propio contexto, pero no son
   * funciones: return y await/yield directos quedan prohibidos. */
  private classInitializer<B>(parse: () => B): B {
    return this.withMeta({ superProperty: true, superCall: false, newTarget: true, forbidArguments: true }, () =>
      this.withIn(true, () => this.functionScope(false, false, () => {
        const depth = this.functionDepth;
        this.functionDepth = 0;
        try { return parse(); } finally { this.functionDepth = depth; }
      })));
  }

  private withIn<B>(allowed: boolean, parse: () => B): B {
    const previous = this.allowIn;
    this.allowIn = allowed;
    try { return parse(); } finally { this.allowIn = previous; }
  }

  private node<K extends string, F extends object>(kind: K, start: EcmaRange, fields: F, end = this.last ?? start): EcmaNode<K> & F {
    return { ...range(kind, start, end), kind, ...fields };
  }

  private error(at: EcmaRange, message: string): never {
    const error = new CraftError('Parser', message, at.line, at.column);
    error.filePath = this.path;
    throw error;
  }

  private peek(goal: EcmaLexicalGoal = 'normal'): ScannedToken {
    let token = this.lookahead.get(goal);
    if (!token) {
      token = this.scanner.peek(goal);
      this.lookahead.set(goal, token);
    }
    return token;
  }

  private take(goal: EcmaLexicalGoal = 'normal'): ScannedToken {
    const token = this.scanner.next(goal);
    this.lookahead.clear();
    this.last = token;
    return token;
  }

  /** Lookahead de dos tokens sin consumir ni contaminar el objetivo léxico. */
  private following(distance = 1): ScannedToken {
    const saved = this.scanner.checkpoint();
    try { for (let i = 0; i < distance; i++) this.scanner.next(); return this.scanner.peek(); }
    finally { this.scanner.restore(saved); }
  }

  private isAsyncFunction(): boolean {
    const first = this.peek();
    if (first.raw !== 'async') return false;
    const next = this.following();
    return next.raw === 'function' && !next.lineBreakBefore;
  }

  private at(type: T): boolean { return this.peek().type === type; }
  private match(type: T): boolean {
    if (!this.at(type)) return false;
    this.take();
    return true;
  }
  private expect(type: T, message: string): ScannedToken {
    if (!this.at(type)) this.error(this.peek(), message);
    return this.take();
  }

  private isWord(word: string, token = this.peek()): boolean {
    return token.lexeme === word && token.type !== T.STRING && token.type !== T.NUMBER
      && token.type !== T.BIGINT && token.type !== T.REGEXP && !token.templateSegment;
  }

  private assertWord(token: ScannedToken): void {
    if (token.raw !== token.lexeme) this.error(token, 'No se permite un escape en esta palabra reservada');
  }

  private word(word: string): ScannedToken {
    if (!this.isWord(word)) this.error(this.peek(), `Se esperaba '${word}'`);
    const token = this.take();
    this.assertWord(token);
    return token;
  }

  private optionalWord(word: string): boolean {
    if (!this.isWord(word)) return false;
    this.word(word);
    return true;
  }

  /** ASI se aplica al terminar una sentencia, nunca en mitad de una expresión. */
  private semicolon(): void {
    if (this.match(T.SEMICOLON)) return;
    const token = this.peek();
    if (token.type === T.EOF || token.type === T.RBRACE || token.lineBreakBefore) return;
    this.error(token, "Se esperaba ';' o un límite válido de inserción automática");
  }

  private statement(declarationsAllowed: boolean, topLevel = false): EcmaStatement {
    const first = this.peek();
    if (this.match(T.SEMICOLON)) return this.node('EmptyStatement', first, {});
    if (first.type === T.LBRACE) return this.block();
    if (first.type === T.IDENTIFIER && this.following().type === T.COLON) return this.labeledStatement();
    if (this.typescript && first.raw === 'type') {
      const next = this.following();
      if (next.type === T.IDENTIFIER && !next.lineBreakBefore) {
        if (!declarationsAllowed) this.error(first, 'Un alias de tipo necesita una lista de sentencias');
        return this.typeAlias(first, false);
      }
    }
    if (this.typescript && first.raw === 'declare' && !this.following().lineBreakBefore &&
        ['let','const','var','function','class','abstract','enum','namespace','module','global'].includes(this.following().raw)) {
      if (!declarationsAllowed) this.error(first, 'Una declaración ambient necesita una lista de sentencias');
      if (['namespace','module','global'].includes(this.following().raw) && !topLevel) this.error(first,'Una declaración de namespace/módulo necesita nivel de módulo o namespace');
      return this.ambientDeclaration(first, false);
    }
    if (this.startsNamespace()) {
      if (!topLevel) this.error(first,'Un namespace solo se admite en el nivel superior del módulo o namespace');
      return this.namespaceDeclaration(first,false,false);
    }
    if (this.startsAbstractClass()) {
      if (!declarationsAllowed) this.error(first, 'Una clase abstracta necesita una lista de sentencias');
      return this.classDeclaration();
    }
    if (this.typescript && this.isWord('interface')) {
      if (!declarationsAllowed) this.error(first, 'Una interfaz necesita una lista de sentencias');
      return this.interfaceDeclaration(first, false, false);
    }
    if (this.typescript && (this.isWord('enum') || (this.isWord('const') && this.following().raw === 'enum'))) {
      if (!declarationsAllowed) this.error(first, 'Una enumeración necesita una lista de sentencias');
      return this.enumDeclaration(first, false, false);
    }
    if (this.isWord('let') || this.isWord('const') || this.isWord('var')) {
      if (!declarationsAllowed && !this.isWord('var')) {
        this.error(first, 'Una declaración léxica necesita un bloque en esta posición');
      }
      return this.variableDeclaration();
    }
    if (this.isWord('class')) {
      if (!declarationsAllowed) this.error(first, 'Una declaración class necesita un bloque en esta posición');
      return this.classDeclaration();
    }
    if (this.isWord('function') || this.isAsyncFunction()) {
      if (!declarationsAllowed) this.error(first, 'La declaración function necesita un bloque en un módulo');
      return this.functionDeclaration();
    }
    if (this.isWord('import')) {
      const next = this.following();
      if (next.type !== T.LPAREN && next.type !== T.DOT) {
        if (topLevel && this.startsImportEquals()) return this.importEquals(first,false,false,false);
        if (!topLevel || this.inNamespaceBody) this.error(first, 'import estático solo se admite en el nivel superior del módulo');
        return this.importDeclaration();
      }
    }
    if (this.isWord('export')) {
      if (!topLevel) this.error(first, 'export solo se admite en el nivel superior del módulo');
      return this.exportDeclaration();
    }
    if (this.optionalWord('if')) {
      this.expect(T.LPAREN, "Se esperaba '(' después de if");
      const test = this.expression();
      this.expect(T.RPAREN, "Se esperaba ')' después de la condición");
      const consequent = this.statement(false);
      const alternate = this.optionalWord('else') ? this.statement(false) : null;
      return this.node('IfStatement', first, { test, consequent, alternate });
    }
    if (this.optionalWord('while')) {
      this.expect(T.LPAREN, "Se esperaba '(' después de while");
      const test = this.expression();
      this.expect(T.RPAREN, "Se esperaba ')' después de la condición");
      return this.node('WhileStatement', first, { test, body: this.loopBody() });
    }
    if (this.optionalWord('do')) {
      const body = this.loopBody();
      this.word('while');
      this.expect(T.LPAREN, "Se esperaba '(' después de while");
      const test = this.expression();
      this.expect(T.RPAREN, "Se esperaba ')' después de la condición");
      // La regla ASI específica de do/while permite omitir ';' incluso
      // cuando la siguiente sentencia comienza en la misma línea.
      this.match(T.SEMICOLON);
      return this.node('DoWhileStatement', first, { body, test });
    }
    if (this.isWord('for')) return this.forStatement();
    if (this.isWord('switch')) return this.switchStatement();
    if (this.isWord('try')) return this.tryStatement();
    if (this.optionalWord('debugger')) {
      this.semicolon();
      return this.node('DebuggerStatement', first, {});
    }
    if (this.optionalWord('return')) {
      if (!this.functionDepth) this.error(first, 'return solo se admite dentro de una función');
      const next = this.peek();
      const argument = next.lineBreakBefore || next.type === T.SEMICOLON
        || next.type === T.EOF || next.type === T.RBRACE ? null : this.expression();
      this.semicolon();
      return this.node('ReturnStatement', first, { argument });
    }
    if (this.optionalWord('throw')) {
      if (this.peek().lineBreakBefore) this.error(this.peek(), 'No puede haber un salto de línea después de throw');
      const argument = this.expression();
      this.semicolon();
      return this.node('ThrowStatement', first, { argument });
    }
    if (this.isWord('break') || this.isWord('continue')) {
      const keyword = first.lexeme;
      this.word(keyword);
      const next = this.peek();
      // LabelIdentifier no es binding: eval y arguments son etiquetas válidas.
      const label = !next.lineBreakBefore && next.type === T.IDENTIFIER ? this.identifier(this.take()) : null;
      if (label) {
        const iteration = this.labels.get(label.name);
        if (iteration === undefined) this.error(label, 'Etiqueta no activa');
        if (keyword === 'continue' && !iteration) this.error(label, 'continue requiere una etiqueta de iteración');
      } else if (!this.loopDepth && (keyword === 'continue' || !this.switchDepth)) {
        this.error(first, keyword === 'break' ? 'break requiere un bucle o switch' : 'continue requiere un bucle');
      }
      this.semicolon();
      return keyword === 'break' ? this.node('BreakStatement', first, { label }) : this.node('ContinueStatement', first, { label });
    }
    const expression = this.expression();
    this.semicolon();
    return this.node('ExpressionStatement', first, { expression });
  }

  private loopBody(): EcmaStatement {
    this.loopDepth++;
    try { return this.statement(false); } finally { this.loopDepth--; }
  }

  private labeledStatement(): EcmaStatement {
    const names: EcmaIdentifier[] = [];
    const unique = new Set<string>();
    while (this.at(T.IDENTIFIER) && this.following().type === T.COLON) {
      const label = this.identifier(this.take());
      if (this.labels.has(label.name) || unique.has(label.name)) this.error(label, 'Etiqueta duplicada');
      unique.add(label.name);
      names.push(label);
      this.take(); // :
    }
    // Las etiquetas consecutivas de una misma iteración son todas
    // destinos válidos de continue; una etiqueta de bloque no lo es.
    const iteration = ['for', 'while', 'do'].some(word => this.isWord(word));
    for (const name of names) this.labels.set(name.name, iteration);
    let body: EcmaStatement;
    try { body = this.statement(false); }
    finally { for (const name of names) this.labels.delete(name.name); }
    for (let i = names.length - 1; i >= 0; i--) {
      body = this.node('LabeledStatement', names[i], { label: names[i], body }, body);
    }
    return body;
  }

  private forStatement(): EcmaStatement {
    const first = this.word('for');
    const awaited = this.optionalWord('await');
    if (awaited && (!this.allowAwait || this.inParameters)) this.error(first, 'for await requiere contexto async o módulo');
    this.expect(T.LPAREN, "Se esperaba '(' después de for");
    const init = this.at(T.SEMICOLON) ? null : this.withIn(false, () =>
      ['let', 'const', 'var'].some(word => this.isWord(word))
        ? this.variableDeclaration(true) : this.expression());
    const of = this.isWord('of');
    if (of || this.isWord('in')) {
      if (!init) this.error(this.peek(), 'Se esperaba un destino de iteración');
      if (awaited && !of) this.error(this.peek(), 'for await solo admite of');
      this.word(of ? 'of' : 'in');
      let left: EcmaVariableDeclaration | EcmaPatternTarget;
      if (init.kind === 'VariableDeclaration') {
        if (init.declarations.length !== 1 || init.declarations[0].init || init.declarations[0].typeAnnotation) {
          this.error(init, 'for in/of requiere un único binding sin inicializador');
        }
        left = init;
      } else {
        if (of && !awaited && init.kind === 'Identifier' && init.raw === 'async') {
          this.error(init, 'for of no admite async sin paréntesis como destino');
        }
        left = this.patternTarget(init, false);
      }
      const right = of ? this.assignment() : this.expression();
      this.expect(T.RPAREN, "Se esperaba ')' en for");
      const body = this.loopBody();
      return of ? this.node('ForOfStatement', first, { left, right, body, await: awaited }) :
        this.node('ForInStatement', first, { left, right, body });
    }
    if (awaited) this.error(first, 'for await requiere of');
    if (init?.kind === 'VariableDeclaration') this.requireInitializers(init);
    this.expect(T.SEMICOLON, "Se esperaba ';' en for");
    const test = this.at(T.SEMICOLON) ? null : this.expression();
    this.expect(T.SEMICOLON, "Se esperaba ';' en for");
    const update = this.at(T.RPAREN) ? null : this.expression();
    this.expect(T.RPAREN, "Se esperaba ')' en for");
    return this.node('ForStatement', first, { init, test, update, body: this.loopBody() });
  }

  private switchStatement(): EcmaStatement {
    const first = this.word('switch');
    this.expect(T.LPAREN, "Se esperaba '(' después de switch");
    const discriminant = this.expression();
    this.expect(T.RPAREN, "Se esperaba ')' después de switch");
    this.expect(T.LBRACE, "Se esperaba '{' en switch");
    const cases: EcmaSwitchCase[] = [];
    let seenDefault = false;
    this.switchDepth++;
    try {
      while (!this.at(T.RBRACE)) {
        const start = this.peek();
        let test: EcmaExpression | null;
        if (this.optionalWord('case')) test = this.expression();
        else if (this.optionalWord('default')) {
          if (seenDefault) this.error(start, 'default duplicado en switch');
          seenDefault = true;
          test = null;
        } else this.error(start, "Se esperaba 'case' o 'default'");
        this.expect(T.COLON, "Se esperaba ':' en switch");
        const consequent: EcmaStatement[] = [];
        while (!this.at(T.RBRACE) && !this.isWord('case') && !this.isWord('default')) {
          if (this.at(T.EOF)) this.error(this.peek(), 'switch sin cerrar');
          consequent.push(this.statement(true));
        }
        cases.push(this.node('SwitchCase', start, { test, consequent }));
      }
      this.take();
    } finally { this.switchDepth--; }
    return this.node('SwitchStatement', first, { discriminant, cases });
  }

  private tryStatement(): EcmaStatement {
    const first = this.word('try');
    const block = this.block();
    let handler: EcmaCatchClause | null = null;
    if (this.isWord('catch')) {
      const start = this.word('catch');
      let param: EcmaBindingTarget | null = null;
      let typeAnnotation: TsTypeAnnotation | undefined;
      if (this.match(T.LPAREN)) {
        param = this.bindingTarget();
        this.validateBindingNames([param], 'Binding catch duplicado');
        typeAnnotation = this.annotation();
        this.expect(T.RPAREN, "Se esperaba ')' después de catch");
      }
      const body = this.block();
      handler = this.node('CatchClause', start, { param, body, ...(typeAnnotation ? { typeAnnotation } : {}) });
    }
    const finalizer = this.optionalWord('finally') ? this.block() : null;
    if (!handler && !finalizer) this.error(this.peek(), 'try requiere catch o finally');
    return this.node('TryStatement', first, { block, handler, finalizer });
  }

  private stringLiteral(): EcmaStringLiteral {
    return this.literal(this.expect(T.STRING, 'Se esperaba un literal de cadena')) as EcmaStringLiteral;
  }

  private moduleName(): EcmaModuleName {
    if (!this.at(T.STRING)) return this.identifierName();
    const name = this.stringLiteral();
    // Con /u una pareja surrogate válida se interpreta como un único
    // carácter suplementario; solo coinciden los surrogates aislados.
    if (/[\uD800-\uDFFF]/u.test(name.value)) {
      this.error(name, 'Nombre de exportación/importación con surrogate Unicode aislado');
    }
    return name;
  }

  /** Un nombre importado sin alias debe ser además un binding local válido. */
  private importLocal(token: ScannedToken): EcmaIdentifier {
    if (token.type !== T.IDENTIFIER) this.error(token, 'Este nombre importado requiere un alias de binding');
    return this.validateBinding(token);
  }

  private importAttributes(): EcmaImportAttribute[] {
    if (!this.optionalWord('with')) return [];
    return this.importAttributeEntries();
  }

  private importAttributeEntries(): EcmaImportAttribute[] {
    const attributes: EcmaImportAttribute[] = [];
    this.expect(T.LBRACE, "Se esperaba '{' en los atributos de importación");
    const keys = new Set<string>();
    while (!this.at(T.RBRACE)) {
      const key = this.at(T.STRING) ? this.stringLiteral() : this.identifierName();
      const name = key.kind === 'Identifier' ? key.name : key.value;
      if (keys.has(name)) this.error(key, 'Atributo de importación duplicado');
      keys.add(name);
      this.expect(T.COLON, "Se esperaba ':' después del atributo");
      const value = this.stringLiteral();
      attributes.push(this.node('ImportAttribute', key, { key, value }));
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RBRACE, "Se esperaba '}' después de los atributos");
    return attributes;
  }

  /** type es contextual: import type from "m" importa el default
   * con nombre local type; type seguido de otro nombre o { / * es
   * una cláusula de tipos. No se toca el modo ECMAScript. */
  private startsTypeImport(): boolean {
    if (!this.typescript || this.peek().raw !== 'type') return false;
    const next = this.following();
    return next.type === T.LBRACE || next.type === T.STAR ||
      (next.type === T.IDENTIFIER && (next.raw !== 'from' || this.following(2).raw === 'from'));
  }

  /** En {type as T}, type es el nombre importado/exportado.
   * En {type as} y {type as as T}, as es el nombre de tipo.
   * Solo confirmar el modificador con lookahead, no consumir nombres. */
  private startsTypeSpecifier(): boolean {
    if (!this.typescript || this.peek().raw !== 'type') return false;
    const end = (t: ScannedToken) => t.type === T.COMMA || t.type === T.RBRACE;
    const next = this.following();
    if (end(next)) return false;
    if (next.raw !== 'as') return true;
    const after = this.following(2);
    if (end(after)) return true;
    return after.raw === 'as' && !end(this.following(3));
  }

  /** El lookahead distingue import type = N (binding llamado type)
   * de import type X = require("m") y de las cláusulas ESM existentes. */
  private startsImportEquals(): boolean {
    if(!this.typescript || !this.isWord('import')) return false;
    const one=this.following(),two=this.following(2);
    return one.type===T.IDENTIFIER && (two.type===T.ASSIGN ||
      (one.raw==='type' && two.type===T.IDENTIFIER && this.following(3).type===T.ASSIGN));
  }

  private legacyEntityName(): TsEntityNameReference {
    const first=this.expect(T.IDENTIFIER,'Se esperaba un identificador de alias');
    const name=[this.identifier(first)];
    while(this.match(T.DOT)) name.push(this.identifierName());
    return this.node('TsEntityNameReference',first,{name});
  }

  private importEquals(first:EcmaRange, exported:boolean, ambient:boolean, externalAmbient:boolean):TsImportEqualsDeclaration {
    this.word('import');
    const typeOnly=this.isWord('type') && this.following().type!==T.ASSIGN;
    if(typeOnly) this.word('type');
    const id=this.bindingIdentifier();
    this.expect(T.ASSIGN,"Se esperaba '=' en alias");
    let target:TsImportEqualsDeclaration['target'];
    if(this.isWord('require') && this.following().type===T.LPAREN) {
      const start=this.word('require');
      this.expect(T.LPAREN,"Se esperaba '(' en require");
      const source=this.stringLiteral();
      this.expect(T.RPAREN,"Se esperaba ')' después del literal de módulo");
      target=this.node('TsExternalModuleReference',start,{source});
      if(this.inNamespaceBody && !externalAmbient) this.error(start,'require en un alias solo se admite a nivel de módulo o módulo ambiental literal');
      if(!ambient && !typeOnly) this.error(start,'import = require de ejecución requiere interoperabilidad CommonJS; no se convierte implícitamente a ESM');
    } else {
      target=this.legacyEntityName();
      if(typeOnly) this.error(target,'import type = requiere un módulo externo; para alias de tipo interno usa type');
    }
    this.semicolon();
    if(!ambient && !typeOnly) this.hasLegacyAliases=true;
    return this.node('TsImportEqualsDeclaration',first,{id,target,typeOnly,exported,ambient});
  }

  private importDeclaration(): EcmaImportDeclaration {
    const first = this.word('import');
    const typeOnly = this.startsTypeImport();
    if (typeOnly) this.word('type');
    const specifiers: EcmaImportBinding[] = [];
    if (!this.at(T.STRING)) {
      let named = true;
      if (this.at(T.IDENTIFIER)) {
        const local = this.bindingIdentifier();
        specifiers.push(this.node('ImportDefaultSpecifier', local, { local }));
        named = this.match(T.COMMA);
      }
      if (named) {
        const start = this.peek();
        if (this.match(T.STAR)) {
          this.word('as');
          const local = this.bindingIdentifier();
          specifiers.push(this.node('ImportNamespaceSpecifier', start, { local }));
        } else {
          this.expect(T.LBRACE, "Se esperaba '{' o '*' en import");
          while (!this.at(T.RBRACE)) {
            const start = this.peek();
            const inlineType = this.startsTypeSpecifier();
            if (inlineType) this.word('type');
            const token = this.peek();
            const imported = this.moduleName();
            const local = this.optionalWord('as') ? this.bindingIdentifier() : this.importLocal(token);
            specifiers.push(this.node('ImportSpecifier', start, { imported, local, ...(inlineType ? { typeOnly: true as const } : {}) }));
            if (!this.match(T.COMMA)) break;
          }
          this.expect(T.RBRACE, "Se esperaba '}' en import");
        }
      }
      this.word('from');
    }
    const source = this.stringLiteral();
    const attributes = this.importAttributes();
    this.semicolon();
    // Los errores entre declaraciones se comprueban al finalizar el módulo.
    const names = new Set<string>();
    for (const specifier of specifiers) {
      if (typeOnly || specifier.typeOnly) continue;
      if (names.has(specifier.local.name)) this.error(specifier.local, 'Binding importado duplicado');
      names.add(specifier.local.name);
    }
    return this.node('ImportDeclaration', first, { specifiers, source, attributes, ...(typeOnly ? { typeOnly: true as const } : {}) });
  }

  private exportDeclaration(): EcmaStatement {
    const first = this.word('export');
    if (this.startsNamespace()) return this.namespaceDeclaration(first,true,false);
    if (this.typescript && this.startsImportEquals()) return this.importEquals(first,true,false,false);
    if (this.typescript && this.at(T.ASSIGN)) this.error(this.peek(),'export = de ejecución requiere CommonJS; el perfil compatible emite ESM');
    if (this.typescript && this.isWord('as') && this.following().raw==='namespace') {
      this.error(this.peek(),'export as namespace requiere un archivo de declaraciones .d.ts');
    }
    if (this.inNamespaceBody && (this.at(T.LBRACE)||this.at(T.STAR)||this.isWord('default')||
        (this.isWord('type')&&[T.LBRACE,T.STAR].includes(this.following().type)))) {
      this.error(this.peek(),'Dentro de namespace solo se admiten exportaciones de declaraciones');
    }
    const typeOnly = this.typescript && this.peek().raw === 'type' &&
      [T.LBRACE, T.STAR].includes(this.following().type);
    if (typeOnly) this.word('type');
    else if (this.typescript && this.peek().raw === 'type') return this.typeAlias(first, true);
    if (this.typescript && this.isWord('interface')) return this.interfaceDeclaration(first, true, false);
    if (this.typescript && this.peek().raw === 'declare') return this.ambientDeclaration(first, true);
    if (this.typescript && (this.isWord('enum') || (this.isWord('const') && this.following().raw === 'enum'))) {
      return this.enumDeclaration(first, true, false);
    }
    if (this.optionalWord('default')) {
      if (this.typescript && this.isWord('interface')) return this.interfaceDeclaration(first, true, true);
      if (this.isWord('class') || this.startsAbstractClass()) {
        const declaration = this.classDeclaration(true);
        return this.node('ExportDefaultDeclaration', first, { declaration });
      }
      if (this.isWord('function') || this.isAsyncFunction()) {
        const declaration = this.functionDeclaration(true, first);
        if (declaration.kind === 'TsFunctionOverloadDeclaration') return declaration;
        return this.node('ExportDefaultDeclaration', first, { declaration });
      }
      const declaration = this.assignment();
      this.semicolon();
      return this.node('ExportDefaultDeclaration', first, { declaration });
    }
    if (this.match(T.STAR)) {
      const exported = this.optionalWord('as') ? this.moduleName() : null;
      this.word('from');
      const source = this.stringLiteral();
      const attributes = this.importAttributes();
      this.semicolon();
      return this.node('ExportAllDeclaration', first, { exported, source, attributes, ...(typeOnly ? { typeOnly: true as const } : {}) });
    }
    if (this.match(T.LBRACE)) {
      const specifiers: EcmaExportSpecifier[] = [];
      const localTokens: ScannedToken[] = [];
      while (!this.at(T.RBRACE)) {
        const start = this.peek();
        const inlineType = this.startsTypeSpecifier();
        if (inlineType) this.word('type');
        localTokens.push(this.peek());
        const local = this.moduleName();
        const exported = this.optionalWord('as') ? this.moduleName() : local;
        specifiers.push(this.node('ExportSpecifier', start, { local, exported, ...(inlineType ? { typeOnly: true as const } : {}) }));
        if (!this.match(T.COMMA)) break;
      }
      this.expect(T.RBRACE, "Se esperaba '}' en export");
      const source = this.optionalWord('from') ? this.stringLiteral() : null;
      const attributes = source ? this.importAttributes() : [];
      if (!source) {
        for (const token of localTokens) {
          if (token.type !== T.IDENTIFIER) this.error(token, 'Una exportación local requiere un identificador');
        }
      }
      this.semicolon();
      return this.node('ExportNamedDeclaration', first, { declaration: null, specifiers, source, attributes, ...(typeOnly ? { typeOnly: true as const } : {}) });
    }
    let declaration: EcmaVariableDeclaration | EcmaFunctionDeclaration | EcmaClassDeclaration;
    if (this.isWord('let') || this.isWord('const') || this.isWord('var')) declaration = this.variableDeclaration();
    else if (this.isWord('function') || this.isAsyncFunction()) {
      const fn = this.functionDeclaration(false, first);
      if (fn.kind === 'TsFunctionOverloadDeclaration') return fn;
      declaration = fn;
    }
    else if (this.isWord('class') || this.startsAbstractClass()) declaration = this.classDeclaration();
    else this.error(this.peek(), 'Se esperaba una declaración o cláusula de exportación');
    return this.node('ExportNamedDeclaration', first, { declaration, specifiers: [], source: null, attributes: [] });
  }

  private block(): EcmaBlock {
    const first = this.expect(T.LBRACE, "Se esperaba '{'");
    const body: EcmaStatement[] = [];
    while (!this.at(T.RBRACE)) {
      if (this.at(T.EOF)) this.error(this.peek(), "Bloque sin cerrar: se esperaba '}'");
      body.push(this.statement(true));
    }
    this.take();
    return this.node('BlockStatement', first, { body });
  }

  /** namespace/module son palabras contextuales: una propiedad,
   * llamada o variable ECMAScript con ese nombre sigue siendo JS. */
  private startsNamespace(): boolean {
    const first=this.peek(),next=this.following();
    return this.typescript && ['namespace','module'].includes(first.raw) &&
      next.type===T.IDENTIFIER && !next.lineBreakBefore;
  }

  private namespaceDeclaration(first: EcmaRange, exported: boolean, ambient: boolean): TsNamespaceDeclaration {
    const keyword=this.take().raw as 'namespace'|'module';
    this.hasNamespaces=true;
    const segment=(start:EcmaRange, isExported:boolean):TsNamespaceDeclaration=>this.nestedType(start,()=>{
      const id=this.bindingIdentifier();
      if (this.match(T.DOT)) {
        const body=segment(this.peek(),true);
        return this.node('TsNamespaceDeclaration',start,{id,keyword,exported:isExported,ambient,body});
      }
      const body=ambient?this.ambientBlock():this.namespaceBlock();
      return this.node('TsNamespaceDeclaration',start,{id,keyword,exported:isExported,ambient,body});
    });
    return segment(first,exported);
  }

  private namespaceBlock(): EcmaBlock {
    const first=this.expect(T.LBRACE,"Se esperaba '{' en namespace");
    const outer=this.inNamespaceBody;
    this.inNamespaceBody=true;
    try {
      return this.withMeta({...moduleMeta,forbidArguments:true},()=>this.withIn(true,()=>this.functionScope(false,false,()=>{
        const depth=this.functionDepth;
        this.functionDepth=0;
        try {
          const body:EcmaStatement[]=[];
          while (!this.at(T.RBRACE)) {
            if (this.at(T.EOF)) this.error(this.peek(),'Namespace sin cerrar');
            body.push(this.statement(true,true));
          }
          this.take();
          return this.node('BlockStatement',first,{body});
        } finally { this.functionDepth=depth; }
      })));
    } finally { this.inNamespaceBody=outer; }
  }

  private ambientModule(first:EcmaRange):TsAmbientModuleDeclaration {
    this.hasNamespaces=true;
    if(this.inNamespaceBody) this.error(first,'Un módulo ambiental externo o global requiere el nivel del módulo');
    const global=this.optionalWord('global');
    const name=global?null:(this.word('module'),this.stringLiteral());
    if (!global && !this.at(T.LBRACE)) {
      this.semicolon();
      return this.node('TsAmbientModuleDeclaration',first,{name,global,body:null});
    }
    return this.node('TsAmbientModuleDeclaration',first,{name,global,body:this.ambientBlock(!global)});
  }

  /** Solo declaraciones dentro de un cuerpo ambiental. Las importaciones
   * y cláusulas de exportación se conservan como sintaxis, nunca se ejecutan. */
  private ambientBlock(externalModule = false):EcmaBlock {
    const first=this.expect(T.LBRACE,"Se esperaba '{' en cuerpo ambiental");
    const body=this.ambientStatements(externalModule);
    this.take();
    return this.node('BlockStatement',first,{body});
  }

  /** La misma gramática de firmas ambientales se usa en archivos .d.*,
   * pero no se fabrica un namespace ni se alteran los rangos originales. */
  private ambientStatements(externalModule: boolean, file = false):EcmaStatement[] {
    const body:EcmaStatement[]=[];
    const outer=this.inNamespaceBody;
    this.inNamespaceBody=!file;
    try {
      while (!(file?this.at(T.EOF):this.at(T.RBRACE))) {
        const start=this.peek();
        if (this.match(T.SEMICOLON)) {body.push(this.node('EmptyStatement',start,{}));continue;}
        if (this.startsImportEquals()) {
          if(file) this.error(start,'import = en archivos de declaración requiere interoperabilidad legacy');
          body.push(this.importEquals(start,false,true,externalModule));continue;
        }
        if (this.isWord('import')) {body.push(this.importDeclaration());continue;}
        if (this.isWord('export') && this.following().type===T.ASSIGN) {
          if (file) this.error(start,'export = ambiental requiere interoperabilidad legacy en un archivo de declaraciones');
          if (!externalModule) this.error(start,'export = ambiental solo se admite en un módulo de nombre literal');
          this.take();this.take();
          const target=this.legacyEntityName();
          this.semicolon();
          body.push(this.node('TsExportAssignment',start,{target,ambient:true as const}));
          continue;
        }
        if (this.isWord('export') && ([T.LBRACE,T.STAR].includes(this.following().type) ||
          (this.following().raw==='type'&&[T.LBRACE,T.STAR].includes(this.following(2).type)))) {
          this.inNamespaceBody=false;
          try {body.push(this.exportDeclaration());} finally {this.inNamespaceBody=!file;}
          continue;
        }
        const exported=this.optionalWord('export');
        if(exported && this.startsImportEquals()) {
          if(file) this.error(start,'import = en archivos de declaración requiere interoperabilidad legacy');
          body.push(this.importEquals(start,true,true,externalModule));continue;
        }
        const defaultExport=exported&&this.optionalWord('default');
        const declared=this.optionalWord('declare');
        if (this.isWord('type')&&!defaultExport) {body.push(this.typeAlias(start,exported));continue;}
        if (this.isWord('interface')) {body.push(this.interfaceDeclaration(start,exported,defaultExport));continue;}
        if(file&&!exported&&!declared) this.error(start,'La declaración de valor necesita export o declare');
        if(file&&(this.isWord('global')||(this.isWord('module')&&this.following().type===T.STRING)))
          this.error(start,'La ampliación global o de módulo ambiental se reserva para una fase posterior');
        if (this.startsNamespace()&&!defaultExport) {body.push(this.namespaceDeclaration(start,exported,true));continue;}
        if (!['let','const','var','function','class','abstract','enum'].includes(this.peek().raw) ||
          (defaultExport&&!['function','class','abstract'].includes(this.peek().raw))) {
          this.error(this.peek(),'Se esperaba una declaración ambiental');
        }
        body.push(this.ambientDeclaration(start,exported,true,defaultExport));
      }
      const assignments=body.filter(s=>s.kind==='TsExportAssignment');
      if(assignments.length>1) this.error(assignments[1],'Un módulo ambiental admite un único export =');
      if(assignments.length && body.some(s=>s.kind!=='TsExportAssignment' &&
        (s.kind==='ExportNamedDeclaration'||s.kind==='ExportAllDeclaration'||s.kind==='ExportDefaultDeclaration'||
          ('exported' in s && s.exported)))) this.error(assignments[0],'export = no puede combinarse con otras exportaciones explícitas');
      if(file) {
        const moduleStatement=body.find(s=>s.kind==='ImportDeclaration'||s.kind==='ExportNamedDeclaration'||s.kind==='ExportAllDeclaration'||
          ('exported' in s&&s.exported));
        if(this.globalDeclarationFile&&moduleStatement) this.error(moduleStatement,'Una biblioteca global no admite importaciones ni exportaciones de módulo');
        if(!this.globalDeclarationFile&&!moduleStatement) this.error(this.peek(),'El archivo de declaraciones debe ser un módulo explícito; selecciona una biblioteca global de forma explícita');
      }
      return body;
    } finally {this.inNamespaceBody=outer;}
  }

  /** Una enumeración no es un alias de tipo: las ordinarias introducen
   * valor y tipo. El plan de valores se calcula en la lista de sentencias. */
  private enumDeclaration(first: EcmaRange, exported: boolean, ambient: boolean): TsEnumDeclaration {
    if (this.isWord('const')) this.error(this.peek(), 'const enum requiere resolución e inlining de miembros; aún no se admite');
    this.word('enum');
    this.hasEnums = true;
    const id = this.bindingIdentifier();
    this.expect(T.LBRACE, "Se esperaba '{' en enum");
    const members: TsEnumMember[] = [];
    while (!this.at(T.RBRACE)) {
      const start = this.peek();
      const computed = this.match(T.LBRACKET);
      let key: TsEnumMember['key'];
      if (this.at(T.STRING)) key = this.stringLiteral();
      else if (computed || this.at(T.NUMBER) || this.at(T.BIGINT)) {
        this.error(this.peek(), 'Un miembro enum requiere un nombre de identificador o cadena literal');
      } else key = this.identifierName();
      if (computed) this.expect(T.RBRACKET, "Se esperaba ']' en el nombre literal de enum");
      const name = key.kind === 'Identifier' ? key.name : key.value;
      if (Number.isFinite(Number(name)) && String(Number(name)) === name) this.error(key, 'Un miembro enum no admite un nombre numérico');
      const initializer = this.match(T.ASSIGN) ? this.withIn(true, () => this.assignment()) : null;
      members.push(this.node('TsEnumMember', start, { key, computed, initializer }));
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RBRACE, "Se esperaba '}' en enum");
    return this.node('TsEnumDeclaration', first, { id, members, exported, ambient });
  }

  /** Declaraciones ambientales: describen valores externos, sin
   * introducir bindings o inicializadores en el módulo emitido. */
  private ambientDeclaration(first: EcmaRange, exported: boolean, implicit = false, defaultExport = false): TsAmbientDeclaration | TsEnumDeclaration | TsNamespaceDeclaration | TsAmbientModuleDeclaration {
    if (!implicit) this.word('declare');
    if (this.isWord('global') || (this.isWord('module') && this.following().type===T.STRING)) {
      if (this.inNamespaceBody || implicit || exported) this.error(this.peek(),'Un módulo ambiental externo/global debe declararse en el nivel del módulo');
      return this.ambientModule(first);
    }
    if (this.startsNamespace()) return this.namespaceDeclaration(first,exported,true);
    if (this.isWord('enum') || (this.isWord('const') && this.following().raw === 'enum')) {
      return this.enumDeclaration(first, exported, true);
    }
    if (this.isWord('let') || this.isWord('const') || this.isWord('var')) {
      const declarationKind = this.take().raw as 'let' | 'const' | 'var';
      const declarations: TsAmbientVariable[] = [];
      do {
        const id = this.bindingIdentifier();
        const typeAnnotation = this.annotation();
        if (!typeAnnotation) this.error(id, 'Una variable ambient requiere anotación explícita');
        declarations.push(this.node('TsAmbientVariable', id, { id, typeAnnotation }));
      } while (this.match(T.COMMA));
      this.semicolon();
      return this.node('TsAmbientVariableDeclaration', first, { declarationKind, declarations, exported });
    }
    if (this.optionalWord('function')) {
      const id = this.bindingIdentifier();
      const signature = this.objectSignature();
      this.semicolon();
      return this.node('TsAmbientFunctionDeclaration', first, { id, exported, ...signature, ...(defaultExport?{defaultExport:true as const}:{}) });
    }
    const abstract = this.optionalWord('abstract');
    this.word('class');
    const id = this.bindingIdentifier();
    const typeParameters = this.maybeTypeParameters();
    const base = this.optionalWord('extends') ? this.typeReference() : null;
    const implemented = this.optionalWord('implements') ? this.heritageTypes() : [];
    const body = this.classBody(base !== null, abstract, true);
    return this.node('TsAmbientClassDeclaration', first, { id, exported, abstract, extends: base,
      implements: implemented, body, ...(typeParameters ? { typeParameters } : {}), ...(defaultExport?{defaultExport:true as const}:{}) });
  }

  private typeAlias(first: EcmaRange, exported: boolean): TsTypeAliasDeclaration {
    this.word('type');
    const id = this.identifier(this.expect(T.IDENTIFIER, 'Se esperaba un identificador de alias de tipo'));
    const typeParameters = this.maybeTypeParameters();
    this.expect(T.ASSIGN, "Se esperaba '=' después del nombre del alias");
    const type = this.type();
    this.semicolon();
    return this.node('TsTypeAliasDeclaration', first, { id, type, exported, ...(typeParameters ? { typeParameters } : {}) });
  }

  private interfaceDeclaration(first: EcmaRange, exported: boolean, defaultExport: boolean): TsInterfaceDeclaration {
    this.word('interface');
    if (this.peek().lineBreakBefore) this.error(this.peek(), 'El nombre de la interfaz debe seguir a interface');
    const id = this.identifier(this.expect(T.IDENTIFIER, 'Se esperaba un identificador de interfaz'));
    const typeParameters = this.maybeTypeParameters();
    const bases = this.optionalWord('extends') ? this.heritageTypes() : [];
    const body = this.nestedType(this.peek(), () => this.objectType());
    this.validateTypeDepth(body);
    return this.node('TsInterfaceDeclaration', first, { id, extends: bases, body, exported, defaultExport, ...(typeParameters ? { typeParameters } : {}) });
  }

  /** Referencias nominales/cualificadas, también genéricas. La
   * resolución y validez de las bases serán del checker. */
  private heritageTypes(): TsTypeReference[] {
    const types: TsTypeReference[] = [];
    do {
      const first = this.peek();
      if (tsKeywords.has(first.lexeme as TsKeyword)) this.error(first, 'Se esperaba una referencia de tipo en la herencia');
      const type = this.typeReference();
      this.validateTypeDepth(type);
      types.push(type);
    } while (this.match(T.COMMA) && !this.at(T.LBRACE));
    return types;
  }

  /** I.3.A–I: la gramática de tipos no pasa por la de expresiones.
   * Intersección liga más fuerte que unión; [] más fuerte que ambas. */
  private annotation(): TsTypeAnnotation | undefined {
    if (!this.typescript || !this.at(T.COLON)) return undefined;
    const colon = this.take();
    return this.node('TsTypeAnnotation', colon, { type: this.type() });
  }

  /** Los predicados son exclusivamente sintaxis de retorno, no TsType
   * en anotaciones de variables, argumentos ni alias independientes. */
  private returnType(construct = false): TsReturnType {
    if (construct) return this.conditionalType();
    const first = this.peek();
    const next = this.following();
    const asserts = this.isWord('asserts') && !next.lineBreakBefore &&
      (next.type === T.IDENTIFIER || next.type === T.THIS) && next.raw !== 'is';
    if (asserts || ((first.type === T.IDENTIFIER || first.type === T.THIS) &&
        next.raw === 'is' && !next.lineBreakBefore)) {
      if (asserts) this.word('asserts');
      const token = this.peek();
      const parameter = token.type === T.THIS
        ? this.node('TsThisType', this.word('this'), {}, token)
        : this.identifier(this.expect(T.IDENTIFIER, 'Se esperaba el parámetro del predicado'));
      const type = this.isWord('is') && !this.peek().lineBreakBefore
        ? (this.word('is'), this.conditionalType()) : null;
      if (!asserts && !type) this.error(this.peek(), 'Se esperaba el tipo del predicado');
      return this.node('TsTypePredicate', first, { parameter, asserts, type });
    }
    return this.conditionalType();
  }

  private returnAnnotation(): TsReturnTypeAnnotation | undefined {
    if (!this.typescript || !this.at(T.COLON)) return undefined;
    const colon = this.take();
    const type = this.returnType();
    if (type.kind === 'TsTypePredicate') {
      if (type.type) this.validateTypeDepth(type.type);
    } else this.validateTypeDepth(type);
    return this.node('TsTypeAnnotation', colon, { type });
  }

  /** Controlar tanto recursión del parser como altura del AST. Una cadena
   * de arrays no consume recursión al analizarla, pero sí al serializarla
   * o recorrerla. Las combinaciones profundas se rechazan localmente. */
  private nestedType<B>(at: EcmaRange, parse: () => B): B {
    this.typeDepth++;
    try {
      if (this.typeDepth > 128) this.error(at, 'Anidamiento excesivo de tipos');
      return parse();
    } finally { this.typeDepth--; }
  }

  private type(): TsType {
    const type = this.conditionalType();
    this.validateTypeDepth(type);
    return type;
  }

  private validateTypeDepth(type: TsType): void {
    const pending = [{ type, depth: 1 }];
    while (pending.length) {
      const { type: node, depth } = pending.pop()!;
      if (depth > 128) this.error(node, 'Anidamiento excesivo de tipos');
      const add = (child: TsType) => pending.push({ type: child, depth: depth + 1 });
      const addSignature = (signature: TsSignature) => {
        for (const param of signature.typeParameters?.params ?? []) {
          if (param.constraint) add(param.constraint);
          if (param.defaultType) add(param.defaultType);
        }
        for (const param of signature.params) if (param.typeAnnotation) add(param.typeAnnotation.type);
        if (signature.returnType?.kind === 'TsTypePredicate') {
          if (signature.returnType.type) add(signature.returnType.type);
        } else if (signature.returnType) add(signature.returnType);
      };
      switch (node.kind) {
        case 'TsTypeReference':
        case 'TsTypeQuery':
        case 'TsImportType': node.typeArguments?.types.forEach(add); break;
        case 'TsArrayType': add(node.elementType); break;
        case 'TsIndexedAccessType': add(node.objectType); add(node.indexType); break;
        case 'TsTypeOperator': add(node.type); break;
        case 'TsConditionalType':
          add(node.checkType); add(node.extendsType); add(node.trueType); add(node.falseType); break;
        case 'TsInferType': if (node.constraint) add(node.constraint); break;
        case 'TsTemplateLiteralType': node.types.forEach(add); break;
        case 'TsMappedType':
          add(node.constraint);
          if (node.nameType) add(node.nameType);
          if (node.type) add(node.type);
          break;
        case 'TsReadonlyType':
        case 'TsParenthesizedType': add(node.type); break;
        case 'TsUnionType':
        case 'TsIntersectionType': node.types.forEach(add); break;
        case 'TsTupleType': node.elements.forEach(element => add(element.type)); break;
        case 'TsFunctionType':
        case 'TsConstructorType': addSignature(node); break;
        case 'TsObjectType':
          for (const member of node.members) {
            if (member.kind === 'TsPropertySignature' || member.kind === 'TsIndexSignature') {
              add(member.type);
              if (member.kind === 'TsIndexSignature') add(member.keyType);
            } else addSignature(member);
          }
          break;
      }
    }
  }

  private atTypeOpen(): boolean {
    const token = this.peek();
    return token.type === T.LT || token.type === T.SHIFT_LEFT;
  }

  private atTypeClose(): boolean {
    return this.peek().raw.startsWith('>');
  }

  private typeClose(): ScannedToken {
    if (!this.atTypeClose()) this.error(this.peek(), "Se esperaba '>' para cerrar la lista de tipos");
    return this.take('type-close');
  }

  private maybeTypeParameters(): TsTypeParameterList | undefined {
    return this.typescript && this.at(T.LT) ? this.typeParameters() : undefined;
  }

  private typeParameters(): TsTypeParameterList {
    const first = this.expect(T.LT, "Se esperaba '<' en los parámetros de tipo");
    return this.nestedType(first, () => {
      const params: TsTypeParameter[] = [];
      do {
        const start = this.peek();
        const modifiers: TsTypeParameterModifier[] = [];
        while (true) {
          const token = this.peek();
          // out también puede ser el nombre del parámetro; solamente
          // es modificador si después queda otro nombre/modificador.
          if (token.raw !== 'const' && token.raw !== 'in' &&
              !(token.raw === 'out' && (this.following().type === T.IDENTIFIER ||
                this.following().raw === 'in' || this.following().raw === 'const'))) break;
          modifiers.push(this.take().raw as TsTypeParameterModifier);
        }
        const idToken = this.expect(T.IDENTIFIER, 'Se esperaba un identificador de parámetro de tipo');
        if (tsKeywords.has(idToken.lexeme as TsKeyword)) this.error(idToken, 'No se permite un tipo primitivo como parámetro de tipo');
        const id = this.identifier(idToken);
        const constraint = this.optionalWord('extends') ? this.type() : null;
        const defaultType = this.match(T.ASSIGN) ? this.type() : null;
        params.push(this.node('TsTypeParameter', start, { id, modifiers, constraint, defaultType }));
      } while (this.match(T.COMMA) && !this.atTypeClose());
      const trailing = this.last?.type === T.COMMA;
      this.typeClose();
      const list = this.node('TsTypeParameterList', first, { params });
      if (trailing) this.trailingTypeParameterComma.add(list);
      return list;
    });
  }

  private typeArguments(expressionContext = false): TsTypeArgumentList {
    if (!this.atTypeOpen()) this.error(this.peek(), "Se esperaba '<' en los argumentos de tipo");
    const first = this.take('type-open');
    return this.nestedType(first, () => {
      const types: TsType[] = [];
      do { types.push(this.type()); } while (this.match(T.COMMA) && !this.atTypeClose());
      // El cierre exterior especulativo no puede arrancar > de >=
      // o >>: se trataría de una comparación/desplazamiento normal.
      // Los cierres INTERIORES sí se separan al analizar referencias.
      if (expressionContext && !this.at(T.GT)) this.error(this.peek(), 'Cierre de argumentos ambiguo en expresión');
      this.typeClose();
      return this.node('TsTypeArgumentList', first, { types });
    });
  }

  /** La especulación solo analiza tipos (sin bindings/expresiones JS).
   * El cursor, la trivia y el último token se restauran íntegramente si
   * no se confirma la producción. El operador << no cambia en JS. */
  private tryTypeSyntax<B>(parse: () => B | undefined): B | undefined {
    const mark = this.scanner.checkpoint();
    const last = this.last;
    let result: B | undefined;
    try { result = parse(); }
    catch (error) { if (!(error instanceof CraftError)) throw error; }
    if (result === undefined) {
      this.scanner.restore(mark);
      this.last = last;
      this.lookahead.clear();
    }
    return result;
  }

  private canFollowTypeArguments(heritage = false): boolean {
    const next = this.peek();
    // +, -, < y > pueden continuar una comparación; no se convierten
    // en llamadas/instanciaciones. Tampoco una asignación comprimida >=.
    if ([T.PLUS, T.MINUS, T.LT, T.GT, T.GTE, T.SHIFT_RIGHT,
      T.SHIFT_UNSIGNED].includes(next.type) || assignmentTokens.has(next.type)) return false;
    if (heritage && (next.type === T.LBRACE || next.raw === 'implements')) return true;
    if (next.lineBreakBefore) return true;
    if (this.typescript && (next.raw === 'as' || next.raw === 'satisfies')) return true;
    if ([T.LPAREN, T.TEMPLATE_HEAD, T.TEMPLATE_NO_SUBSTITUTION, T.EOF, T.SEMICOLON,
      T.COMMA, T.COLON, T.QUESTION, T.OPTIONAL_DOT, T.DOT, T.RBRACE, T.RPAREN, T.RBRACKET].includes(next.type)) return true;
    return binaryTokens.has(next.type) && Object.hasOwn(binaryPrecedence, next.lexeme);
  }

  private tryExpressionTypeArguments(heritage = false): TsTypeArgumentList | undefined {
    if (!this.typescript || !this.atTypeOpen()) return undefined;
    return this.tryTypeSyntax(() => {
      const args = this.typeArguments(true);
      return this.canFollowTypeArguments(heritage) ? args : undefined;
    });
  }

  /** El condicional liga menos que unión/intersección. La rama false
   * asocia a la derecha; extends no puede contener otro condicional
   * sin agruparlo (los subtipos internos abren un contexto propio). */
  private conditionalType(allowConditional = true): TsType {
    const checkType = this.unionType(allowConditional);
    if (!allowConditional || !this.isWord('extends') || this.peek().lineBreakBefore) return checkType;
    return this.nestedType(checkType, () => {
      this.word('extends');
      const extendsType = this.conditionalType(false);
      this.expect(T.QUESTION, "Se esperaba '?' en el tipo condicional");
      const trueType = this.conditionalType();
      this.expect(T.COLON, "Se esperaba ':' en el tipo condicional");
      const falseType = this.conditionalType();
      return this.node('TsConditionalType', checkType, { checkType, extendsType, trueType, falseType });
    });
  }

  private unionType(allowConditional: boolean): TsType {
    // => retorna un tipo completo (incluida unión/intersección). Un tipo
    // de función usado como constituyente de unión/intersección necesita
    // paréntesis, igual que en TypeScript.
    if (this.startsSignatureType()) return this.signatureType();
    const start = this.peek();
    const leading = this.match(T.PIPE);
    const first = this.intersectionType(allowConditional);
    if (!this.match(T.PIPE)) return leading ? this.node('TsUnionType', start, { types: [first] }) : first;
    const types = [first];
    do { types.push(this.intersectionType(allowConditional)); } while (this.match(T.PIPE));
    return this.node('TsUnionType', start, { types });
  }

  /** Lookahead puramente léxico, sin analizar expresiones ni modificar
   * last/lookahead. (T) agrupa un tipo; (x: T), (...) y (x)=> introducen
   * firmas. Para patrones se mira el cierre balanceado de su primer
   * binding. Los paréntesis que empiezan por otro '(' no requieren
   * buscar el cierre lejano; así se evita reanálisis exponencial. */
  private startsSignatureType(): boolean {
    const first = this.peek();
    if (first.type === T.LT || first.raw === 'new' || (first.raw === 'abstract' && this.following().raw === 'new')) return true;
    if (first.type !== T.LPAREN) return false;
    const mark = this.scanner.checkpoint();
    try {
      this.scanner.next();
      const next = this.scanner.peek();
      if (next.type === T.RPAREN || next.type === T.SPREAD) return true;
      if (next.type === T.IDENTIFIER || next.type === T.THIS) {
        this.scanner.next();
      } else if (next.type === T.LBRACE || next.type === T.LBRACKET) {
        const closing: T[] = [];
        do {
          const token = this.scanner.next();
          if (token.type === T.LBRACE) closing.push(T.RBRACE);
          else if (token.type === T.LBRACKET) closing.push(T.RBRACKET);
          else if (token.type === T.LPAREN) closing.push(T.RPAREN);
          else if ([T.RBRACE, T.RBRACKET, T.RPAREN].includes(token.type)) {
            if (closing.pop() !== token.type) return false;
          } else if (token.type === T.EOF) return false;
        } while (closing.length);
      } else return false;
      const after = this.scanner.peek();
      if ([T.COLON, T.QUESTION, T.COMMA, T.ASSIGN].includes(after.type)) return true;
      if (after.type === T.RPAREN) {
        this.scanner.next();
        return this.scanner.peek().type === T.ARROW;
      }
      return false;
    } catch (error) {
      // Si la lectura especulativa encontró sintaxis léxica inválida,
      // restaurar para que el análisis real emita su diagnóstico.
      if (!(error instanceof CraftError)) throw error;
      return false;
    } finally { this.scanner.restore(mark); }
  }

  private signatureType(): TsFunctionType | TsConstructorType {
    const first = this.peek();
    const abstract = first.raw === 'abstract';
    if (abstract) this.word('abstract');
    const construct = this.optionalWord('new');
    return this.nestedType(first, () => {
      const typeParameters = this.maybeTypeParameters();
      const params = this.signatureParameters(construct);
      const generic = typeParameters ? { typeParameters } : {};
      this.expect(T.ARROW, "Se esperaba '=>' en el tipo de función");
      return construct
        ? this.node('TsConstructorType', first, { params, returnType: this.conditionalType(), abstract, ...generic })
        : this.node('TsFunctionType', first, { params, returnType: this.returnType(), ...generic });
    });
  }

  /** Analizar patrones de firma sin reutilizar la gramática de valores:
   * no hay expresiones calculadas, defaults, await/yield ni usos privados
   * escondidos en nodos que el emisor borrará. Se reutiliza únicamente
   * la representación de binding ECMAScript para el AST. */
  private signatureBinding(): EcmaBindingTarget {
    const first = this.peek();
    if (this.match(T.LBRACKET)) {
      return this.nestedType(first, () => {
        const elements: EcmaArrayPattern['elements'] = [];
        while (!this.at(T.RBRACKET)) {
          if (this.match(T.COMMA)) { elements.push(null); continue; }
          const start = this.peek();
          if (this.match(T.SPREAD)) {
            const argument = this.signatureBinding();
            elements.push(this.node('RestElement', start, { argument }));
            if (!this.at(T.RBRACKET)) this.error(this.peek(), 'Rest debe ser el último elemento del patrón de firma, sin coma');
            break;
          }
          elements.push(this.signatureBinding());
          if (!this.match(T.COMMA)) break;
        }
        this.expect(T.RBRACKET, "Se esperaba ']' en el patrón de firma");
        return this.node('ArrayPattern', first, { elements });
      });
    }
    if (this.match(T.LBRACE)) {
      return this.nestedType(first, () => {
        const properties: EcmaObjectPattern['properties'] = [];
        while (!this.at(T.RBRACE)) {
          const start = this.peek();
          if (this.match(T.SPREAD)) {
            const argument = this.bindingIdentifier();
            properties.push(this.node('RestElement', start, { argument }));
            if (!this.at(T.RBRACE)) this.error(this.peek(), 'Rest debe ser la última propiedad del patrón de firma, sin coma');
            break;
          }
          const key = start.type === T.STRING || start.type === T.NUMBER
            ? this.literal(this.take()) : this.identifierName();
          const shorthand = !this.match(T.COLON);
          let value: EcmaBindingTarget;
          if (shorthand) {
            if (start.type !== T.IDENTIFIER) this.error(start, 'Se esperaba un identificador de binding en la firma');
            value = this.validateBinding(start);
          } else value = this.signatureBinding();
          properties.push(this.node('Property', start, { key, value, computed: false, shorthand }));
          if (!this.match(T.COMMA)) break;
        }
        this.expect(T.RBRACE, "Se esperaba '}' en el patrón de firma");
        return this.node('ObjectPattern', first, { properties });
      });
    }
    return this.bindingIdentifier();
  }

  private signatureParameters(construct = false): TsSignatureParameter[] {
    this.expect(T.LPAREN, "Se esperaba '(' en la firma");
    const params: TsSignatureParameter[] = [];
    let seenOptional = false;
    while (!this.at(T.RPAREN)) {
      const first = this.peek();
      const rest = this.match(T.SPREAD);
      const receiver = this.at(T.THIS);
      if (receiver && (construct || rest || params.length)) {
        this.error(this.peek(), 'this debe ser el primer parámetro de una firma no constructora');
      }
      const binding = receiver ? this.identifier(this.word('this')) : this.signatureBinding();
      const optional = this.match(T.QUESTION);
      if (optional && (rest || receiver)) this.error(first, 'Rest o this no pueden ser opcionales en una firma');
      if (!optional && !rest && seenOptional) this.error(first, 'Un parámetro requerido no puede seguir a uno opcional');
      seenOptional ||= optional;
      let typeAnnotation: TsTypeAnnotation | null = null;
      if (this.at(T.COLON)) {
        const colon = this.take();
        typeAnnotation = this.node('TsTypeAnnotation', colon, { type: this.conditionalType() });
      }
      if (receiver && !typeAnnotation) this.error(first, 'El parámetro this requiere una anotación de tipo');
      if (this.at(T.ASSIGN)) this.error(this.peek(), 'Los parámetros de una firma de tipo no admiten inicializadores');
      params.push(this.node('TsSignatureParameter', first, { binding, typeAnnotation, optional, rest, receiver }));
      if (rest && !this.at(T.RPAREN)) this.error(this.peek(), 'Rest debe ser el último parámetro de la firma, sin coma');
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RPAREN, "Se esperaba ')' después de los parámetros de firma");
    this.validateBindingNames(params.filter(param => !param.receiver).map(param => param.binding), 'Parámetro de firma duplicado');
    return params;
  }

  private objectSignature(construct = false): TsSignature {
    const typeParameters = this.maybeTypeParameters();
    const params = this.signatureParameters(construct);
    const returnType = this.match(T.COLON) ? this.returnType(construct) : null;
    return { params, returnType, ...(typeParameters ? { typeParameters } : {}) };
  }

  private intersectionType(allowConditional: boolean): TsType {
    const start = this.peek();
    const leading = this.match(T.AMP);
    const first = this.typeOperator(allowConditional);
    if (!this.match(T.AMP)) return leading ? this.node('TsIntersectionType', start, { types: [first] }) : first;
    const types = [first];
    do { types.push(this.typeOperator(allowConditional)); } while (this.match(T.AMP));
    return this.node('TsIntersectionType', start, { types });
  }

  /** Los operadores prefijos se aplican al acceso indexado/array
   * completo; la unión/intersección los consume como un solo operando. */
  private typeOperator(allowConditional: boolean): TsType {
    const first = this.peek();
    if (first.raw === 'readonly' || first.raw === 'keyof' || first.raw === 'unique') {
      this.take();
      const type = this.nestedType(first, () => this.typeOperator(allowConditional));
      if (first.raw === 'readonly') {
        if (type.kind !== 'TsTupleType' && type.kind !== 'TsArrayType') {
          this.error(first, 'readonly requiere una tupla o un array');
        }
        return this.node('TsReadonlyType', first, { type });
      }
      return this.node('TsTypeOperator', first, { operator: first.raw as 'keyof' | 'unique', type });
    }
    return this.postfixType(allowConditional);
  }

  private postfixType(allowConditional: boolean): TsType {
    let type = this.primaryType(allowConditional);
    let dimensions = 0;
    while (this.at(T.LBRACKET) && !this.peek().lineBreakBefore) {
      const first = this.take();
      if (++dimensions > 128) this.error(first, 'Anidamiento excesivo de tipos');
      if (this.match(T.RBRACKET)) type = this.node('TsArrayType', type, { elementType: type });
      else {
        const indexType = this.nestedType(first, () => this.conditionalType());
        this.expect(T.RBRACKET, "Se esperaba ']' después del tipo de índice");
        type = this.node('TsIndexedAccessType', type, { objectType: type, indexType });
      }
    }
    return type;
  }

  private primaryType(allowConditional: boolean): TsType {
    const first = this.peek();
    if (this.startsSignatureType()) this.error(first, 'Un tipo de función o constructor en unión/intersección o bajo un operador requiere paréntesis');
    if (first.raw === 'infer') return this.inferType(allowConditional);
    if (first.raw === 'typeof') return this.typeQuery();
    if (first.raw === 'import') return this.importType(first, false);
    if (first.type === T.TEMPLATE_HEAD || first.type === T.TEMPLATE_NO_SUBSTITUTION) {
      return this.nestedType(first, () => this.templateLiteralType());
    }
    if (this.match(T.LPAREN)) {
      return this.nestedType(first, () => {
        const type = this.conditionalType();
        this.expect(T.RPAREN, "Se esperaba ')' después del tipo");
        return this.node('TsParenthesizedType', first, { type });
      });
    }
    if (this.at(T.LBRACE)) return this.nestedType(first, () => this.startsMappedType() ? this.mappedType() : this.objectType());
    if (this.at(T.LBRACKET)) return this.nestedType(first, () => this.tupleType());
    if (first.raw === first.lexeme && tsKeywords.has(first.raw as TsKeyword) &&
        this.isWord(first.raw, first)) {
      this.take();
      return this.node('TsKeywordType', first, { name: first.raw as TsKeyword });
    }
    if (this.optionalWord('this')) return this.node('TsThisType', first, {});
    const negative = this.match(T.MINUS);
    const token = this.peek();
    if ((negative ? [T.NUMBER, T.BIGINT] : [T.STRING, T.NUMBER, T.BIGINT, T.TRUE, T.FALSE]).includes(token.type)) {
      const literal = this.literal(this.take());
      return this.node('TsLiteralType', first, { literal, negative });
    }
    if (!negative && first.type === T.IDENTIFIER) return this.typeReference();
    return this.error(token, 'Se esperaba un tipo TypeScript del subconjunto I.3.F');
  }

  /** infer U extends X es una restricción dentro del extends de un
   * condicional; fuera, el ? siguiente puede pertenecer al condicional
   * exterior. Especular solo con tipos y restaurar el cursor en ese caso. */
  private inferType(allowConditional: boolean): TsInferType {
    const first = this.word('infer');
    const token = this.expect(T.IDENTIFIER, 'Se esperaba un identificador después de infer');
    if (tsKeywords.has(token.lexeme as TsKeyword)) this.error(token, 'No se permite un tipo primitivo como parámetro inferido');
    const id = this.identifier(token);
    let constraint: TsType | null = null;
    if (this.isWord('extends')) {
      const parseConstraint = () => {
        this.word('extends');
        return this.nestedType(first, () => this.conditionalType(false));
      };
      constraint = allowConditional
        ? this.tryTypeSyntax(() => {
            const type = parseConstraint();
            return this.at(T.QUESTION) ? undefined : type;
          }) ?? null
        : parseConstraint();
    }
    return this.node('TsInferType', first, { id, constraint });
  }

  /** Nombre de valor en una consulta typeof o una clave de tipo. No
   * consume llamadas, índices runtime, nombres privados ni expresiones. */
  private typeValueName(): EcmaIdentifier[] {
    const first = this.at(T.THIS) ? this.word('this') : this.expect(T.IDENTIFIER, 'Se esperaba un nombre de valor');
    const name = [this.identifier(first)];
    while (this.match(T.DOT)) name.push(this.identifierName());
    return name;
  }

  private typeQuery(): TsTypeQuery | TsImportType {
    const first = this.word('typeof');
    if (this.peek().raw === 'import') return this.importType(first, true);
    const name = this.typeValueName();
    const typeArguments = this.atTypeOpen() && !this.peek().lineBreakBefore ? this.typeArguments() : undefined;
    return this.node('TsTypeQuery', first, { name, ...(typeArguments ? { typeArguments } : {}) });
  }

  private importType(first: EcmaRange, isTypeOf: boolean): TsImportType {
    this.word('import');
    this.expect(T.LPAREN, "Se esperaba '(' en import de tipo");
    const source = this.stringLiteral();
    let attributes: TsImportTypeAttributes | undefined;
    if (this.match(T.COMMA)) {
      const start = this.expect(T.LBRACE, "Se esperaba '{' para los atributos de import de tipo");
      this.word('with');
      this.expect(T.COLON, "Se esperaba ':' después de with");
      const entries = this.importAttributeEntries();
      this.match(T.COMMA);
      this.expect(T.RBRACE, "Se esperaba '}' después de los atributos");
      attributes = this.node('TsImportTypeAttributes', start, { attributes: entries });
      this.match(T.COMMA);
    }
    this.expect(T.RPAREN, "Se esperaba ')' en import de tipo");
    const qualifier: EcmaIdentifier[] = [];
    while (this.match(T.DOT)) qualifier.push(this.identifierName());
    const typeArguments = this.atTypeOpen() && !this.peek().lineBreakBefore ? this.typeArguments() : undefined;
    return this.node('TsImportType', first, { source, qualifier, isTypeOf,
      ...(typeArguments ? { typeArguments } : {}), ...(attributes ? { attributes } : {}) });
  }

  /** El objetivo template-tail se selecciona solo tras analizar un tipo
   * completo de sustitución. Nunca pasa por la gramática de valores. */
  private templateLiteralType(): TsTemplateLiteralType {
    const first = this.take();
    const quasis: EcmaTemplateElement[] = [];
    const types: TsType[] = [];
    let segment = first;
    while (true) {
      const tail = segment.type === T.TEMPLATE_TAIL || segment.type === T.TEMPLATE_NO_SUBSTITUTION;
      const value = segment.templateSegment!;
      if (value.cooked === null) this.error(segment, 'Escape no válido en plantilla de tipo');
      quasis.push(this.node('TemplateElement', segment, { ...value, tail }, segment));
      if (tail) break;
      types.push(this.conditionalType());
      this.expectTemplateTail();
      segment = this.take('template-tail');
    }
    return this.node('TsTemplateLiteralType', first, { quasis, types });
  }

  private typeReference(): TsTypeReference {
    const first = this.expect(T.IDENTIFIER, 'Se esperaba una referencia de tipo');
    const name = [this.identifier(first)];
    while (this.match(T.DOT)) name.push(this.identifierName());
    const typeArguments = this.atTypeOpen() && !this.peek().lineBreakBefore ? this.typeArguments() : undefined;
    return this.node('TsTypeReference', first, { name, ...(typeArguments ? { typeArguments } : {}) });
  }

  /** Distinguir [K in T] de [k: T] y [Symbol.iterator] sin
   * consumir miembros ni ejecutar la gramática de expresiones. */
  private startsMappedType(): boolean {
    const mark = this.scanner.checkpoint();
    try {
      this.scanner.next(); // {
      const prefix = this.scanner.peek();
      if (prefix.type === T.PLUS || prefix.type === T.MINUS) {
        this.scanner.next();
        if (this.scanner.next().raw !== 'readonly') return false;
      } else if (prefix.raw === 'readonly') this.scanner.next();
      if (this.scanner.next().type !== T.LBRACKET) return false;
      if (this.scanner.next().type !== T.IDENTIFIER) return false;
      return this.scanner.peek().raw === 'in';
    } catch (error) {
      if (!(error instanceof CraftError)) throw error;
      return false;
    } finally { this.scanner.restore(mark); }
  }

  private mappedModifier(word: 'readonly' | '?'): TsMappedModifier {
    const sign = this.at(T.PLUS) || this.at(T.MINUS) ? this.take().raw as '+' | '-' : null;
    const matched = word === '?' ? this.match(T.QUESTION) : this.optionalWord('readonly');
    if (sign && !matched) this.error(this.peek(), `Se esperaba '${word}' después del modificador del tipo mapeado`);
    return matched ? sign ?? 'plain' : null;
  }

  private mappedType(): TsMappedType {
    const first = this.expect(T.LBRACE, "Se esperaba '{' en el tipo mapeado");
    const readonlyModifier = this.mappedModifier('readonly');
    this.expect(T.LBRACKET, "Se esperaba '[' en el tipo mapeado");
    const parameter = this.identifier(this.expect(T.IDENTIFIER, 'Se esperaba el parámetro del tipo mapeado'));
    this.word('in');
    const constraint = this.conditionalType();
    const nameType = this.optionalWord('as') ? this.conditionalType() : null;
    this.expect(T.RBRACKET, "Se esperaba ']' en el tipo mapeado");
    const optionalModifier = this.mappedModifier('?');
    const type = this.match(T.COLON) ? this.conditionalType() : null;
    this.match(T.SEMICOLON);
    this.expect(T.RBRACE, "Se esperaba '}' al cerrar el tipo mapeado");
    return this.node('TsMappedType', first, { parameter, constraint, nameType, readonlyModifier, optionalModifier, type });
  }

  private objectType(): TsObjectType {
    const first = this.expect(T.LBRACE, "Se esperaba '{' en el tipo de objeto");
    const members: TsObjectMember[] = [];
    while (!this.at(T.RBRACE)) {
      const member = this.peek();
      // readonly: T es una propiedad llamada readonly; readonly x: T
      // es un modificador. No se toca el scanner de JavaScript.
      let readonly = false;
      if (member.raw === 'readonly') {
        const next = this.following();
        if (!next.lineBreakBefore && (this.isIdentifierName(next) ||
            [T.STRING, T.NUMBER, T.LBRACKET].includes(next.type))) {
          this.take();
          readonly = true;
        }
      }
      if (this.at(T.LPAREN) || this.at(T.LT)) {
        if (readonly) this.error(member, 'readonly no se admite en la firma de llamada');
        const signature = this.nestedType(member, () => this.objectSignature());
        members.push(this.node('TsCallSignature', member, signature));
      } else if (this.peek().raw === 'new' && [T.LPAREN, T.LT].includes(this.following().type)) {
        if (readonly) this.error(member, 'readonly no se admite en la firma de construcción');
        this.word('new');
        const signature = this.nestedType(member, () => this.objectSignature(true));
        members.push(this.node('TsConstructSignature', member, signature));
      } else {
        let key: TsPropertyKey;
        if (this.at(T.LBRACKET)) {
          const bracket = this.take();
          if (this.at(T.IDENTIFIER) && this.following().type === T.COLON) {
            const parameter = this.identifier(this.take());
            this.take(); // :
            const keyType = this.conditionalType();
            this.expect(T.RBRACKET, "Se esperaba ']' en la firma de índice");
            this.expect(T.COLON, "Se esperaba ':' después de la firma de índice");
            const type = this.conditionalType();
            members.push(this.node('TsIndexSignature', member, { parameter, keyType, type, readonly }));
            if (this.match(T.SEMICOLON) || this.match(T.COMMA)) continue;
            if (!this.at(T.RBRACE) && !this.peek().lineBreakBefore) this.error(this.peek(), 'Se esperaba un separador entre miembros del tipo de objeto');
            continue;
          }
          // Solo claves estáticas de tipo, no expresiones arbitrarias.
          const token = this.peek();
          const value = token.type === T.STRING || token.type === T.NUMBER
            ? this.literal(this.take()) : this.typeValueName();
          this.expect(T.RBRACKET, "Se esperaba ']' después de la clave calculada de tipo");
          key = this.node('TsComputedTypeKey', bracket, { value });
        } else {
          const token = this.peek();
          key = token.type === T.STRING || token.type === T.NUMBER
            ? this.literal(this.take()) : this.identifierName();
        }
        const optional = this.match(T.QUESTION);
        if (this.at(T.LPAREN) || this.at(T.LT)) {
          if (readonly) this.error(member, 'readonly solo se admite en propiedades e índices de tipo');
          const signature = this.nestedType(member, () => this.objectSignature());
          members.push(this.node('TsMethodSignature', member, { key, optional, ...signature }));
        } else {
          this.expect(T.COLON, "Se esperaba ':' después de la propiedad de tipo");
          const type = this.conditionalType();
          members.push(this.node('TsPropertySignature', member, { key, type, readonly, optional }));
        }
      }
      // TS admite ;, coma o salto de línea entre firmas, también antes
      // del cierre sin separador. Un separador inicial/duplicado falla.
      if (this.match(T.SEMICOLON) || this.match(T.COMMA)) continue;
      if (!this.at(T.RBRACE) && !this.peek().lineBreakBefore) {
        this.error(this.peek(), 'Se esperaba un separador entre miembros del tipo de objeto');
      }
    }
    this.take();
    return this.node('TsObjectType', first, { members });
  }

  /** Solo reconocer una etiqueta cuando el lookahead confirma ':'.
   * De otro modo Number? sigue siendo un tipo de elemento opcional. */
  private tupleLabel(): { label: EcmaIdentifier; optional: boolean } | null {
    if (!this.isIdentifierName(this.peek())) return null;
    const mark = this.scanner.checkpoint();
    const last = this.last;
    const token = this.take();
    const optional = this.match(T.QUESTION);
    if (this.match(T.COLON)) return { label: this.identifier(token), optional };
    this.scanner.restore(mark);
    this.last = last;
    this.lookahead.clear();
    return null;
  }

  private tupleType(): TsTupleType {
    const first = this.expect(T.LBRACKET, "Se esperaba '[' en la tupla");
    const elements: TsTupleElement[] = [];
    while (!this.at(T.RBRACKET)) {
      const start = this.peek();
      const rest = this.match(T.SPREAD);
      const named = this.tupleLabel();
      const type = this.conditionalType();
      const optional = named ? named.optional : this.match(T.QUESTION);
      if (optional && rest) this.error(start, 'Un elemento rest de tupla no puede ser opcional');
      elements.push(this.node('TsTupleElement', start, { label: named?.label ?? null, type, optional, rest }));
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RBRACKET, "Se esperaba ']' en la tupla");
    return this.node('TsTupleType', first, { elements });
  }

  private parameterSyntax(target: EcmaBindingTarget | EcmaExpression, rest = false): TsParameterSyntax {
    const optional = this.typescript && this.match(T.QUESTION);
    if (optional && (rest || target.kind !== 'Identifier')) this.error(target, 'Solo un parámetro simple puede ser opcional');
    const typeAnnotation = this.annotation();
    return { ...(optional ? { optional: true as const } : {}), ...(typeAnnotation ? { typeAnnotation } : {}) };
  }

  private variableDeclaration(forHeader = false): EcmaVariableDeclaration {
    const first = this.peek();
    const declarationKind = this.word(first.lexeme).lexeme as 'let' | 'const' | 'var';
    const declarations: EcmaVariableDeclarator[] = [];
    do {
      const id = this.bindingTarget();
      const definite = this.typescript && !this.peek().lineBreakBefore && this.match(T.BANG);
      const typeAnnotation = this.annotation();
      if (definite && (declarationKind === 'const' || id.kind !== 'Identifier' || forHeader || !typeAnnotation || this.at(T.ASSIGN))) {
        this.error(id, 'La aserción de asignación definida requiere una variable simple anotada sin inicializador');
      }
      const init = this.match(T.ASSIGN) ? this.assignment() : null;
      declarations.push(this.node('VariableDeclarator', id, { id, init, ...(definite ? { definite: true as const } : {}), ...(typeAnnotation ? { typeAnnotation } : {}) }));
    } while (this.match(T.COMMA));
    const declaration = this.node('VariableDeclaration', first, { declarationKind, declarations });
    if (declarationKind !== 'var') this.validateBindingNames(declarations.map(d => d.id), 'Binding léxico duplicado');
    if (!forHeader) {
      this.requireInitializers(declaration);
      this.semicolon();
      return this.node('VariableDeclaration', first, { declarationKind, declarations });
    }
    return declaration;
  }

  private requireInitializers(declaration: EcmaVariableDeclaration): void {
    for (const d of declaration.declarations) {
      if (!d.init && (declaration.declarationKind === 'const' || d.id.kind !== 'Identifier')) {
        this.error(d.id, 'const o un patrón de desestructuración requieren inicializador');
      }
    }
  }

  private identifier(token: ScannedToken): EcmaIdentifier {
    return this.node('Identifier', token, { name: token.lexeme, raw: token.raw }, token);
  }

  private bindingIdentifier(): EcmaIdentifier {
    const token = this.expect(T.IDENTIFIER, 'Se esperaba un identificador de binding simple');
    return this.validateBinding(token);
  }

  private validateBinding(token: ScannedToken): EcmaIdentifier {
    if (token.lexeme === 'eval' || token.lexeme === 'arguments') {
      this.error(token, "Binding no permitido en modo estricto");
    }
    return this.identifier(token);
  }

  private bindingTarget(): EcmaBindingTarget {
    if (this.at(T.LBRACKET)) return this.patternTarget(this.array(), true);
    if (this.at(T.LBRACE)) return this.patternTarget(this.object(), true);
    return this.bindingIdentifier();
  }

  private validateBindingNames(targets: (EcmaPatternElement | EcmaRestElement)[], duplicate?: string): void {
    const names = new Set<string>();
    for (const target of targets) {
      for (const id of bindingNames(target, (at, message) => this.error(at, message))) {
        if (id.name === 'eval' || id.name === 'arguments') this.error(id, 'Binding no permitido en modo estricto');
        if (duplicate && names.has(id.name)) this.error(id, duplicate);
        names.add(id.name);
      }
    }
  }

  private validateParams(params: EcmaParameter[]): void {
    this.validateBindingNames(params, 'Parámetro duplicado en un módulo estricto');
  }

  /** Convertir la gramática de cobertura en un patrón. No confundir
   * inicializadores de binding con asignaciones de ejecución. */
  private patternElement(item: EcmaExpression, binding: boolean): EcmaPatternElement {
    if (item.kind === 'AssignmentExpression' && item.operator === '=') {
      const left = this.patternTarget(item.left, binding);
      return this.node('AssignmentPattern', item, { left, right: item.right }, item);
    }
    return this.patternTarget(item, binding);
  }

  private patternTarget(value: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern, binding: true): EcmaBindingTarget;
  private patternTarget(value: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern, binding: boolean): EcmaPatternTarget;
  private patternTarget(value: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern, binding: boolean): EcmaPatternTarget {
    if (value.kind === 'ArrayPattern' || value.kind === 'ObjectPattern') {
      if (binding) this.validateBindingNames([value]);
      return value;
    }
    if (value.kind === 'ArrayExpression') {
      const elements: EcmaArrayPattern['elements'] = value.elements.map((element, index) => {
        if (!element) return null;
        if (element.kind !== 'SpreadElement') return this.patternElement(element, binding);
        if (index !== value.elements.length - 1 || this.trailingComma.has(value)) {
          this.error(element, 'Rest debe ser el último elemento del patrón, sin coma final');
        }
        const argument = this.patternTarget(element.argument, binding);
        return this.node('RestElement', element, { argument }, element);
      });
      return this.node('ArrayPattern', value, { elements }, value);
    }
    if (value.kind === 'ObjectExpression') {
      const properties: EcmaObjectPattern['properties'] = value.properties.map((prop, index) => {
        if (prop.kind === 'SpreadElement') {
          if (index !== value.properties.length - 1 || this.trailingComma.has(value)) {
            this.error(prop, 'Rest debe ser la última propiedad del patrón, sin coma final');
          }
          const argument = this.patternTarget(prop.argument, binding);
          if (argument.kind === 'ArrayPattern' || argument.kind === 'ObjectPattern') {
            this.error(argument, 'Rest de objeto requiere un destino simple');
          }
          return this.node('RestElement', prop, { argument }, prop);
        }
        if (prop.kind === 'ObjectMethod') this.error(prop, 'Un método no puede ser una propiedad de patrón');
        return this.node('Property', prop, { key: prop.key,
          value: this.patternElement(prop.value, binding), computed: prop.computed, shorthand: prop.shorthand }, prop);
      });
      return this.node('ObjectPattern', value, { properties }, value);
    }
    if (binding && value.kind !== 'Identifier') this.error(value, 'Se esperaba un binding o patrón válido');
    this.assertAssignmentTarget(value);
    return value as EcmaIdentifier | EcmaMember | EcmaParenthesized | TsNonNullExpression;
  }

  /** Los modificadores son contextuales: constructor(readonly: number)
   * sigue declarando un parámetro normal llamado readonly. */
  private parameterProperty(): TsParameterProperty | undefined {
    const first = this.peek();
    const modifiers: TsParameterPropertyModifier[] = [];
    while (tsParameterPropertyModifiers.has(this.peek().raw as TsParameterPropertyModifier)) {
      const next = this.following();
      if (next.lineBreakBefore || (next.type !== T.IDENTIFIER && ![T.LBRACE,T.LBRACKET,T.SPREAD].includes(next.type))) break;
      const token = this.take();
      const modifier = token.raw as TsParameterPropertyModifier;
      if (modifiers.includes(modifier) ||
          (['public','protected','private'].includes(modifier) && modifiers.some(m => ['public','protected','private'].includes(m)))) {
        this.error(token, 'Modificador de propiedad de parámetro duplicado o incompatible');
      }
      modifiers.push(modifier);
    }
    return modifiers.length ? this.node('TsParameterProperty', first, { modifiers }) : undefined;
  }

  private parameters(constructor = false): EcmaParameter[] {
    this.expect(T.LPAREN, "Se esperaba '(' para la lista de parámetros");
    const params: EcmaParameter[] = [];
    while (!this.at(T.RPAREN)) {
      const first = this.peek();
      const parameterProperty = this.typescript && constructor ? this.parameterProperty() : undefined;
      if (this.match(T.SPREAD)) {
        if (parameterProperty) this.error(parameterProperty, 'Una propiedad de parámetro no admite rest');
        const argument = this.bindingTarget();
        const syntax = this.parameterSyntax(argument, true);
        params.push(this.node('RestElement', first, { argument, ...syntax }));
        if (!this.at(T.RPAREN)) this.error(this.peek(), 'El parámetro rest debe ser el último, sin coma ni inicializador');
        break;
      }
      const left = this.bindingTarget();
      if (parameterProperty && (left.kind !== 'Identifier' || left.name === 'constructor')) {
        this.error(left, 'Una propiedad de parámetro requiere un identificador distinto de constructor');
      }
      const syntax = { ...this.parameterSyntax(left), ...(parameterProperty ? { parameterProperty } : {}) };
      if (this.match(T.ASSIGN)) {
        if (syntax.optional) this.error(left, 'Un parámetro opcional no admite inicializador');
        params.push(this.node('AssignmentPattern', left, { left, right: this.assignment(), ...syntax }));
      } else params.push(Object.keys(syntax).length ? { ...left, ...syntax } : left);
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RPAREN, "Se esperaba ')' después de los parámetros");
    this.validateParams(params);
    return params;
  }

  private functionScope<B>(async: boolean, generator: boolean, parseBody: () => B): B {
    const previous = [this.loopDepth, this.switchDepth, this.labels, this.allowAwait, this.allowYield, this.inParameters] as const;
    this.loopDepth = 0;
    this.switchDepth = 0;
    this.labels = new Map();
    this.allowAwait = async;
    this.allowYield = generator;
    this.inParameters = false;
    this.functionDepth++;
    try { return parseBody(); }
    finally {
      this.functionDepth--;
      [this.loopDepth, this.switchDepth, this.labels, this.allowAwait, this.allowYield, this.inParameters] = previous;
    }
  }

  private checkDirective(params: EcmaParameter[], body: EcmaBlock): void {
    if (params.every(p => p.kind === 'Identifier')) return;
    for (const stmt of body.body) {
      if (stmt.kind !== 'ExpressionStatement' || stmt.expression.kind !== 'Literal' ||
          stmt.expression.literalKind !== 'string') break;
      if (stmt.expression.raw === '"use strict"' || stmt.expression.raw === "'use strict'") {
        this.error(stmt, 'Directiva use strict no permitida con parámetros no simples');
      }
    }
  }

  private functionContents(async: boolean, generator: boolean, meta: MetaContext, constructor = false) {
    return this.withMeta(meta, () => this.withIn(true, () => this.functionScope(async, generator, () => {
      const typeParameters = this.maybeTypeParameters();
      this.inParameters = true;
      const params = this.parameters(constructor);
      this.inParameters = false;
      const returnType = this.returnAnnotation();
      const body = this.block();
      this.checkDirective(params, body);
      return { params, body, ...(returnType ? { returnType } : {}), ...(typeParameters ? { typeParameters } : {}) };
    })));
  }

  /** Las funciones flecha heredan meta; los métodos establecen su propio
   * objeto base, y solo el constructor derivado permite super(). */
  private methodValue(async: boolean, generator: boolean, kind: EcmaMethodKind | 'constructor', derived: boolean): EcmaFunctionExpression {
    const first = this.peek();
    const meta: MetaContext = { superProperty: true, superCall: kind === 'constructor' && derived,
      newTarget: true, forbidArguments: false };
    const contents = this.functionContents(async, generator, meta, kind === 'constructor');
    const { params, returnType, typeParameters } = contents;
    if (typeParameters && kind !== 'method') this.error(typeParameters, 'Este método no admite parámetros de tipo');
    if (returnType && (kind === 'constructor' || kind === 'set')) this.error(returnType, 'Este método no admite tipo de retorno');
    if (kind === 'get' && params.length !== 0) this.error(first, 'Un getter no admite parámetros');
    if (kind === 'set' && (params.length !== 1 || params[0].kind === 'RestElement')) {
      this.error(first, 'Un setter requiere exactamente un parámetro sin rest');
    }
    if (kind === 'constructor' && derived && params.some(p => p.parameterProperty) &&
        !constructorInitialization(contents.body, true)) {
      this.error(first, 'Una propiedad de parámetro en clase derivada requiere una llamada super() directa en el cuerpo o bloque try');
    }
    return this.node('FunctionExpression', first, { id: null, async, generator, ...contents });
  }

  private functionHead(allowAnonymous: boolean) {
    const first = this.peek();
    const async = this.optionalWord('async');
    this.word('function');
    const generator = this.match(T.STAR);
    const id = allowAnonymous && !this.at(T.IDENTIFIER) ? null : this.bindingIdentifier();
    return { first, id, async, generator };
  }

  /** Solo se confirma la firma sin cuerpo en un límite de sentencia. La
   * especulación lee gramática de tipos, nunca inicializadores de ejecución. */
  private overloadSignature(construct = false): TsSignature | undefined {
    if (!this.typescript) return undefined;
    const signature = this.tryTypeSyntax(() => {
      const candidate = this.objectSignature(construct);
      const next = this.peek();
      return next.type !== T.LBRACE &&
        (next.type === T.SEMICOLON || next.type === T.RBRACE || next.type === T.EOF || next.lineBreakBefore)
        ? candidate : undefined;
    });
    if (signature) {
      for (const param of signature.params) if (param.typeAnnotation) this.validateTypeDepth(param.typeAnnotation.type);
      const result = signature.returnType;
      if (result?.kind === 'TsTypePredicate') {
        if (result.type) this.validateTypeDepth(result.type);
      } else if (result) this.validateTypeDepth(result);
    }
    return signature;
  }

  private functionDeclaration(allowAnonymous?: false, exportStart?: EcmaRange): EcmaFunctionDeclaration | TsFunctionOverloadDeclaration;
  private functionDeclaration(allowAnonymous: true, exportStart: EcmaRange): EcmaDefaultFunctionDeclaration | TsFunctionOverloadDeclaration;
  private functionDeclaration(allowAnonymous = false, exportStart?: EcmaRange): EcmaDefaultFunctionDeclaration | TsFunctionOverloadDeclaration {
    const { first, id, async, generator } = this.functionHead(allowAnonymous);
    const signature = this.overloadSignature();
    if (signature) {
      if (!id || generator) this.error(first, 'Una firma de sobrecarga requiere nombre y no admite *');
      this.semicolon();
      return this.node('TsFunctionOverloadDeclaration', exportStart ?? first,
        { id, exported: !!exportStart, defaultExport: allowAnonymous, async, ...signature });
    }
    const contents = this.functionContents(async, generator, functionMeta);
    return this.node('FunctionDeclaration', first, { id, async, generator, ...contents });
  }

  private functionExpression(): EcmaFunctionExpression {
    const { first, id, async, generator } = this.functionHead(true);
    const contents = this.functionContents(async, generator, functionMeta);
    return this.node('FunctionExpression', first, { id, async, generator, ...contents });
  }

  private classParts(allowAnonymous: boolean, abstract = false) {
    const first = this.word('class');
    const id = allowAnonymous && !this.at(T.IDENTIFIER) ? null : this.bindingIdentifier();
    const typeParameters = this.maybeTypeParameters();
    // La herencia se analiza en el ámbito exterior. Los privados de la
    // clase nueva solo se encuentran en su cuerpo (incluidas claves).
    const superClass = this.optionalWord('extends') ? this.chain(false, this.typescript) : null;
    const implemented = this.typescript && this.optionalWord('implements') ? this.heritageTypes() : undefined;
    const body = this.classBody(superClass !== null, abstract);
    return { first, fields: { id, superClass, body, ...(typeParameters ? { typeParameters } : {}), ...(implemented ? { implements: implemented } : {}) } };
  }

  private startsAbstractClass(): boolean {
    return this.typescript && this.peek().raw === 'abstract' && this.following().raw === 'class' &&
      !this.following().lineBreakBefore;
  }

  private classDeclaration(): EcmaClassDeclaration;
  private classDeclaration(allowAnonymous: true): EcmaDefaultClassDeclaration;
  private classDeclaration(allowAnonymous = false): EcmaDefaultClassDeclaration {
    const first = this.peek();
    const abstract = this.startsAbstractClass();
    if (abstract) this.word('abstract');
    const { fields } = this.classParts(allowAnonymous, abstract);
    return this.node('ClassDeclaration', first, { ...fields, ...(abstract ? { abstract: true as const } : {}) });
  }

  private classExpression(): EcmaClassExpression {
    const { first, fields } = this.classParts(true);
    return this.node('ClassExpression', first, fields);
  }

  private privateIdentifier(use: boolean): EcmaPrivateIdentifier {
    const token = this.expect(T.PRIVATE_IDENTIFIER, 'Se esperaba un identificador privado');
    const id = this.node('PrivateIdentifier', token, { name: token.lexeme.slice(1), raw: token.raw }, token);
    if (use) this.privateUses.push({ id, scope: this.privateScope });
    return id;
  }

  private registerPrivate(key: EcmaPrivateIdentifier, isStatic: boolean, kind: EcmaMethodKind | 'field'): void {
    if (key.name === 'constructor') this.error(key, '#constructor no es un nombre privado válido');
    const map = this.privateScope!.declarations;
    const declared = map.get(key.name);
    if (!declared) map.set(key.name, { static: isStatic, kinds: new Set([kind]) });
    else {
      const pair = (kind === 'get' && declared.kinds.has('set')) || (kind === 'set' && declared.kinds.has('get'));
      if (declared.static !== isStatic || declared.kinds.size !== 1 || !pair) {
        this.error(key, 'Nombre privado duplicado');
      }
      declared.kinds.add(kind);
    }
  }

  private classBody(derived: boolean, abstract = false, ambient = false): EcmaClassBody {
    const first = this.expect(T.LBRACE, "Se esperaba '{' en class");
    const outer = this.privateScope;
    this.privateScope = { parent: outer, declarations: new Map() };
    const body: EcmaClassElement[] = [];
    let constructor = false;
    try {
      while (!this.at(T.RBRACE)) {
        if (this.at(T.EOF)) this.error(this.peek(), 'Clase sin cerrar');
        if (this.match(T.SEMICOLON)) continue;
        const element = this.classElement(derived, abstract, ambient);
        if (element.kind === 'MethodDefinition' && element.methodKind === 'constructor') {
          if (constructor) this.error(element.key, 'Constructor duplicado');
          constructor = true;
        }
        body.push(element);
      }
      this.take();
      this.validateClassOverloads(body);
    } finally { this.privateScope = outer; }
    return this.node('ClassBody', first, { body });
  }

  /** Una firma no registra privados ni un segundo constructor. La
   * implementación de cada grupo debe ser el siguiente miembro no firma. */
  private validateClassOverloads(body: EcmaClassElement[]): void {
    for (let i = 0; i < body.length; i++) {
      const member = body[i];
      if (member.kind !== 'TsClassMethodOverload') continue;
      const matches = (other: EcmaClassElement | undefined): boolean =>
        !!other && (other.kind === 'TsClassMethodOverload' || other.kind === 'MethodDefinition') &&
        other.static === member.static && other.methodKind === member.methodKind &&
        overloadKey(other.key, other.computed) === overloadKey(member.key, member.computed);
      let end = i;
      while (body[end + 1]?.kind === 'TsClassMethodOverload' && matches(body[end + 1])) end++;
      if (!(body[end + 1]?.kind === 'MethodDefinition' && matches(body[end + 1]))) {
        // Una declaración de método opcional sin cuerpo también es válida:
        // solo describe un posible miembro, no exige implementación.
        for (let j = i; j <= end; j++) if (!(body[j] as typeof member).optional) {
          this.error(body[j], 'La implementación de la sobrecarga debe seguir inmediatamente a sus firmas');
        }
      }
      i = end;
    }
  }

  private isPropertyStart(token: ScannedToken, privateAllowed: boolean): boolean {
    return token.type === T.LBRACKET || token.type === T.STRING || token.type === T.NUMBER ||
      token.type === T.BIGINT || (privateAllowed && token.type === T.PRIVATE_IDENTIFIER) || this.isIdentifierName(token);
  }

  /** Los modificadores son contextuales: async(), get(), static() y
   * campos con esos nombres no pierden su identidad. */
  private methodHead(privateAllowed: boolean) {
    let async = false;
    let generator = false;
    let methodKind: EcmaMethodKind = 'method';
    let modified = false;
    const token = this.peek();
    if (this.match(T.STAR)) { generator = true; modified = true; }
    else if (token.raw === 'async') {
      const next = this.following();
      if (!next.lineBreakBefore && (next.type === T.STAR || this.isPropertyStart(next, privateAllowed))) {
        this.take();
        async = true;
        modified = true;
        generator = this.match(T.STAR);
      }
    } else if (token.raw === 'get' || token.raw === 'set') {
      if (this.isPropertyStart(this.following(), privateAllowed)) {
        this.take();
        methodKind = token.raw;
        modified = true;
      }
    }
    const start = this.peek();
    const { key, computed } = this.propertyKey(privateAllowed);
    return { key, computed, async, generator, methodKind, modified, start };
  }

  private propertyKey(privateAllowed: boolean): { key: EcmaExpression; computed: boolean } {
    if (this.match(T.LBRACKET)) {
      const key = this.withIn(true, () => this.assignment());
      this.expect(T.RBRACKET, "Se esperaba ']' en la clave calculada");
      return { key, computed: true };
    }
    if (privateAllowed && this.at(T.PRIVATE_IDENTIFIER)) return { key: this.privateIdentifier(false), computed: false };
    const token = this.peek();
    if (token.type === T.STRING || token.type === T.NUMBER || token.type === T.BIGINT) {
      return { key: this.literal(this.take()), computed: false };
    }
    return { key: this.identifierName(), computed: false };
  }

  private publicKeyName(key: EcmaExpression, computed: boolean): string | null {
    if (computed) return null;
    if (key.kind === 'Identifier') return key.name;
    return key.kind === 'Literal' && key.literalKind === 'string' ? key.value as string : null;
  }

  private classElement(derived: boolean, abstractClass: boolean, ambient: boolean): EcmaClassElement {
    const first = this.peek();
    let isStatic = false;
    const modifiers: TsClassModifier[] = [];
    // La palabra es modificador solo si precede a una clave: readonly()
    // o public = 1 siguen siendo miembros con esos nombres.
    while (true) {
      const token = this.peek(), next = this.following();
      if (token.raw === 'static' && !isStatic) {
        if (next.type === T.LBRACE) {
          if (ambient || modifiers.length || isStatic) this.error(token, 'Bloque static no permitido en este contexto');
          this.take();
          const block = this.classInitializer(() => this.block());
          return this.node('StaticBlock', first, { body: block.body });
        }
        if (next.type === T.STAR || this.isPropertyStart(next, true)) {
          this.take(); isStatic = true; continue;
        }
      }
      if (!this.typescript || !tsClassModifiers.has(token.raw as TsClassModifier) || next.lineBreakBefore ||
          !(next.type === T.STAR || this.isPropertyStart(next, true))) break;
      const modifier = this.take().raw as TsClassModifier;
      if (modifiers.includes(modifier) ||
          (['public','protected','private'].includes(modifier) && modifiers.some(m => ['public','protected','private'].includes(m)))) {
        this.error(token, 'Modificador de clase duplicado o incompatible');
      }
      modifiers.push(modifier);
    }
    const { key, computed, async, generator, methodKind, modified } = this.methodHead(true);
    const name = this.publicKeyName(key, computed);
    if (isStatic && name === 'prototype') this.error(key, 'Un miembro estático no puede llamarse prototype');
    const abstract = modifiers.includes('abstract');
    const declared = modifiers.includes('declare');
    const erased = ambient || abstract || declared;
    if (abstract && (!abstractClass || isStatic || declared || modifiers.includes('private'))) {
      this.error(key, 'Un miembro abstracto requiere una clase abstracta y no puede ser static, private ni declare');
    }
    if (key.kind === 'PrivateIdentifier' && (erased || modifiers.some(m => ['public','protected','private'].includes(m)))) {
      this.error(key, 'Un nombre privado ECMAScript no admite esta declaración o modificador');
    }
    // El subconjunto de claves de miembros borrados es estático:
    // nunca se evalúa una expresión de clave ni se registra un privado.
    if (erased && computed) {
      const staticKey = (expr: EcmaExpression): boolean => expr.kind === 'Identifier' ||
        (expr.kind === 'Literal' && ['string','number'].includes(expr.literalKind)) ||
        (expr.kind === 'MemberExpression' && !expr.computed && !expr.optional && expr.property.kind === 'Identifier' && staticKey(expr.object));
      if (!staticKey(key)) this.error(key, 'Una firma de clase requiere una clave calculada estática');
    }
    const optional = this.typescript && !this.peek().lineBreakBefore && this.match(T.QUESTION);
    const syntax = { ...(modifiers.length ? { modifiers } : {}), ...(optional ? { optional: true as const } : {}) };
    if (modified || this.at(T.LPAREN) || (this.typescript && this.at(T.LT))) {
      const kind = !isStatic && name === 'constructor' ? 'constructor' : methodKind;
      if (kind === 'constructor' && (async || generator || methodKind !== 'method' || abstract || optional || modifiers.includes('override'))) {
        this.error(key, 'Modificador o sintaxis no permitidos en constructor');
      }
      if (declared || modifiers.includes('readonly')) this.error(key, 'declare y readonly solo se admiten en campos');
      if (erased) {
        if (async || generator) this.error(key, 'Una firma de clase no admite async ni generador');
        const signature = this.objectSignature(kind === 'constructor');
        if ((kind !== 'method' && signature.typeParameters) ||
            ((kind === 'constructor' || kind === 'set') && signature.returnType) ||
            (kind === 'get' && signature.params.length) ||
            (kind === 'set' && (signature.params.length !== 1 || signature.params[0].rest))) {
          this.error(key, 'Firma de clase no válida');
        }
        this.semicolon();
        return this.node('TsClassMethodSignature', first, { key, computed, static: isStatic, methodKind: kind, ...signature, ...syntax });
      }
      const signature = this.overloadSignature(kind === 'constructor');
      if (signature) {
        if (generator || kind === 'get' || kind === 'set' ||
            (kind === 'constructor' && (signature.typeParameters || signature.returnType))) {
          this.error(key, 'Firma de sobrecarga no válida');
        }
        if (computed && overloadKey(key, computed) === null) this.error(key, 'Una sobrecarga requiere una clave calculada estática');
        this.semicolon();
        return this.node('TsClassMethodOverload', first, { key, computed, static: isStatic, methodKind: kind, async, ...signature, ...syntax });
      }
      if (key.kind === 'PrivateIdentifier') this.registerPrivate(key, isStatic, methodKind);
      const value = this.methodValue(async, generator, kind, derived);
      return this.node('MethodDefinition', first, { key, computed, static: isStatic, methodKind: kind, value, ...syntax });
    }
    if (name === 'constructor') this.error(key, 'Un campo no puede llamarse constructor');
    if (key.kind === 'PrivateIdentifier') this.registerPrivate(key, isStatic, 'field');
    const definite = this.typescript && !this.peek().lineBreakBefore && this.match(T.BANG);
    const typeAnnotation = this.annotation();
    if (erased) {
      if (!typeAnnotation || definite || this.at(T.ASSIGN)) this.error(key, 'Una firma de campo requiere anotación y no admite inicializador ni !');
      this.semicolon();
      return this.node('TsClassPropertySignature', first, { key, computed, static: isStatic, typeAnnotation, ...syntax });
    }
    if (definite && (optional || !typeAnnotation || this.at(T.ASSIGN))) this.error(key, 'La aserción de asignación definida requiere un campo anotado sin inicializador');
    const value = this.match(T.ASSIGN) ? this.classInitializer(() => this.assignment()) : null;
    this.semicolon();
    return this.node('PropertyDefinition', first, { key, computed, static: isStatic, value, ...(definite ? { definite: true as const } : {}), ...(typeAnnotation ? { typeAnnotation } : {}), ...syntax });
  }

  private expression(): EcmaExpression {
    const first = this.assignment();
    if (!this.match(T.COMMA)) return first;
    const expressions = [first];
    do { expressions.push(this.assignment()); } while (this.match(T.COMMA));
    return this.node('SequenceExpression', first, { expressions });
  }

  /** Detectar flechas sin paréntesis. Las listas con paréntesis se leen una sola vez. */
  private tryArrow(): EcmaArrow | null {
    const first = this.peek();
    if (first.type !== T.IDENTIFIER) return null;
    const mark = this.scanner.checkpoint();
    const last = this.last;
    let token = this.take();
    let async = false;
    if (token.raw === 'async' && this.at(T.IDENTIFIER) && !this.peek().lineBreakBefore) {
      async = true;
      token = this.take();
    }
    if (!this.at(T.ARROW) || this.peek().lineBreakBefore) {
      this.scanner.restore(mark);
      this.last = last;
      this.lookahead.clear();
      return null;
    }
    return this.arrow(first, [this.validateBinding(token)], async);
  }

  /** La gramática de cobertura permite leer expresiones/argumentos y convertir
   * la lista a parámetros únicamente si aparece =>, sin reanalizar subárboles. */
  private coverParams(items: (EcmaExpression | EcmaSpread)[], trailing: boolean, syntax: TsParameterSyntax[] = []): EcmaParameter[] {
    const containsSuspension = (value: unknown): boolean => {
      if (!value || typeof value !== 'object') return false;
      if (Array.isArray(value)) return value.some(containsSuspension);
      if ('kind' in value) {
        if (value.kind === 'AwaitExpression' || value.kind === 'YieldExpression') return true;
        if (value.kind === 'FunctionExpression' || value.kind === 'ArrowFunctionExpression') return false;
      }
      return Object.values(value).some(containsSuspension);
    };
    const params: EcmaParameter[] = items.map((item, index) => {
      if (containsSuspension(item)) this.error(item, 'await/yield no permitido en parámetros de flecha');
      if (item.kind === 'SpreadElement') {
        if (index !== items.length - 1 || trailing) this.error(item, 'Rest debe ser el último parámetro, sin coma final');
        const argument = this.patternTarget(item.argument, true);
        return this.node('RestElement', item, { argument, ...syntax[index] }, item);
      }
      if (item.kind === 'AssignmentExpression' && item.operator === '=') {
        const left = this.patternTarget(item.left, true);
        return this.node('AssignmentPattern', item, { left, right: item.right, ...syntax[index] }, item);
      }
      const target = this.patternTarget(item, true);
      return syntax[index] ? { ...target, ...syntax[index] } : target;
    });
    this.validateParams(params);
    return params;
  }

  private arrow(first: EcmaRange, params: EcmaParameter[], async: boolean, returnType?: TsReturnTypeAnnotation, typeParameters?: TsTypeParameterList): EcmaArrow {
    this.expect(T.ARROW, "Se esperaba '=>'");
    this.validateParams(params);
    const expression = !this.at(T.LBRACE);
    const body = this.functionScope(async, false, () => expression ? this.assignment() : this.withIn(true, () => this.block()));
    if (body.kind === 'BlockStatement') this.checkDirective(params, body);
    return this.node('ArrowFunctionExpression', first, { params, async, body, expression, ...(returnType ? { returnType } : {}), ...(typeParameters ? { typeParameters } : {}) });
  }

  private yieldExpression(): EcmaYield {
    const first = this.word('yield');
    if (!this.allowYield || this.inParameters) this.error(first, 'yield solo se admite en el cuerpo de una función generadora');
    const next = this.peek();
    const delegate = !next.lineBreakBefore && this.match(T.STAR);
    const absent = next.lineBreakBefore || [T.EOF, T.SEMICOLON, T.RBRACE, T.RBRACKET, T.RPAREN, T.COMMA, T.COLON].includes(next.type);
    const argument = delegate || !absent ? this.assignment() : null;
    return this.node('YieldExpression', first, { delegate, argument });
  }

  private assignment(): EcmaExpression {
    if (this.isWord('yield')) return this.yieldExpression();
    const arrow = this.tryArrow();
    if (arrow) return arrow;
    const left = this.conditional();
    if (left.kind === 'ArrowFunctionExpression') return left;
    const next = this.peek();
    if (!assignmentTokens.has(next.type) || !assignmentOperators.has(next.raw as EcmaAssignmentOperator)) return left;
    const operator = this.take().raw as EcmaAssignmentOperator;
    let target: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern = left;
    if (operator === '=' && (left.kind === 'ArrayExpression' || left.kind === 'ObjectExpression')) {
      target = this.patternTarget(left, false) as EcmaArrayPattern | EcmaObjectPattern;
    } else this.assertAssignmentTarget(left);
    return this.node('AssignmentExpression', left, { operator, left: target, right: this.assignment() });
  }

  private conditional(): EcmaExpression {
    const test = this.binary(1, true);
    if (test.kind === 'ArrowFunctionExpression') return test;
    if (!this.match(T.QUESTION)) return test;
    const previous = this.untypedReturnInConditional;
    this.untypedReturnInConditional = this.typescript;
    let consequent: EcmaExpression;
    try { consequent = this.withIn(true, () => this.assignment()); }
    finally { this.untypedReturnInConditional = previous; }
    this.expect(T.COLON, "Se esperaba ':' en la expresión condicional");
    const alternate = this.assignment();
    return this.node('ConditionalExpression', test, { test, consequent, alternate });
  }

  private binary(minimum: number, allowArrow = false): EcmaExpression {
    let left: EcmaExpression;
    if (this.at(T.PRIVATE_IDENTIFIER)) {
      const id = this.privateIdentifier(true);
      if (!this.allowIn || minimum > binaryPrecedence.in!) this.error(id, 'Un nombre privado solo inicia la prueba #nombre in objeto');
      this.word('in');
      left = this.node('BinaryExpression', id, { operator: 'in' as const, left: id, right: this.binary(binaryPrecedence.in! + 1) });
    } else left = this.unary(allowArrow);
    if (left.kind === 'ArrowFunctionExpression') return left;
    while (true) {
      const token = this.peek();
      // as/satisfies tienen precedencia relacional y no cruzan una
      // ruptura de línea; su lado derecho pertenece al espacio de tipos.
      if (this.typescript && !token.lineBreakBefore && minimum <= 7 &&
          (this.isWord('as', token) || this.isWord('satisfies', token))) {
        this.word(token.raw);
        left = token.raw === 'as'
          ? this.node('TsAsExpression', left, { expression: left, type: this.assertedType() })
          : this.node('TsSatisfiesExpression', left, { expression: left, type: this.type() });
        continue;
      }
      if (!binaryTokens.has(token.type)) break;
      const operator = token.lexeme as Operator;
      if (operator === 'in' && !this.allowIn) break;
      // Evitar propiedades heredadas (p. ej. toString) del diccionario.
      if (!Object.hasOwn(binaryPrecedence, operator)) break;
      const precedence = binaryPrecedence[operator]!;
      if (precedence < minimum) break;
      this.assertWord(this.take());
      if (operator === '**' && (left.kind === 'UnaryExpression' || left.kind === 'AwaitExpression' || left.kind === 'TsTypeAssertion')) {
        this.error(left, 'La base unaria de una potencia requiere paréntesis');
      }
      const right = this.binary(operator === '**' ? precedence : precedence + 1);
      if (logical(operator)) {
        for (const operand of [left, right]) {
          if (operand.kind === 'LogicalExpression' && (operator === '??') !== (operand.operator === '??')) {
            this.error(token, 'No se permite mezclar ?? con && u || sin paréntesis');
          }
        }
        left = this.node('LogicalExpression', left, { operator, left, right });
      } else {
        left = this.node('BinaryExpression', left, { operator, left, right });
      }
    }
    return left;
  }

  private assertAssignmentTarget(expression: EcmaExpression): void {
    let target = expression;
    // Las aserciones binarias y angulares necesitan paréntesis
    // como destinos; ! postfijo es una referencia transparente.
    while (target.kind === 'ParenthesizedExpression' || target.kind === 'TsNonNullExpression') {
      if (target.kind === 'ParenthesizedExpression') {
        target = target.expression;
        while (isAssertion(target)) target = target.expression;
      } else target = target.expression;
    }
    if (target.kind !== 'Identifier' && target.kind !== 'MemberExpression') {
      this.error(expression, 'Destino de asignación o actualización no válido');
    }
    if (target.kind === 'Identifier' && (target.name === 'eval' || target.name === 'arguments')) {
      this.error(target, 'Destino de asignación no permitido en modo estricto');
    }
  }

  private unary(allowArrow = false): EcmaExpression {
    const first = this.peek();
    if (this.isWord('await')) {
      this.word('await');
      if (!this.allowAwait || this.inParameters) this.error(first, 'await no permitido en este contexto');
      return this.node('AwaitExpression', first, { argument: this.unary() });
    }
    if (unaryTokens.has(first.type) && unaryOperators.has(first.lexeme as EcmaUnaryOperator)) {
      this.assertWord(this.take());
      const operator = first.lexeme as EcmaUnaryOperator;
      const argument = this.unary();
      if (operator === 'delete') {
        let target = unparenthesize(argument);
        while (target.kind === 'ChainExpression' || target.kind === 'TsInstantiationExpression' || isAssertion(target)) {
          target = unparenthesize(target.expression);
        }
        if (target.kind === 'Identifier') this.error(first, 'delete de un identificador no permitido en modo estricto');
        if (target.kind === 'MemberExpression' && target.property.kind === 'PrivateIdentifier') {
          this.error(target, 'No se permite delete de una propiedad privada');
        }
      }
      return this.node('UnaryExpression', first, { operator, argument });
    }
    if (first.type === T.PLUS_PLUS || first.type === T.MINUS_MINUS) {
      const operator = this.take().raw as '++' | '--';
      const argument = this.unary();
      this.assertAssignmentTarget(argument);
      return this.node('UpdateExpression', first, { operator, argument, prefix: true });
    }
    if (this.typescript && this.atTypeOpen()) return this.angleOrArrow(allowArrow);
    return this.postfixUpdate(this.chain(allowArrow));
  }

  private postfixUpdate(argument: EcmaExpression): EcmaExpression {
    if (argument.kind === 'ArrowFunctionExpression') return argument;
    const next = this.peek();
    if (!next.lineBreakBefore && (next.type === T.PLUS_PLUS || next.type === T.MINUS_MINUS)) {
      const operator = this.take().raw as '++' | '--';
      this.assertAssignmentTarget(argument);
      return this.node('UpdateExpression', argument, { operator, argument, prefix: false });
    }
    return argument;
  }

  private assertedType(): TsType | TsConstType {
    if (this.isWord('const')) return this.node('TsConstType', this.word('const'), {});
    return this.type();
  }

  /** <T>(x) admite aserción o flecha genérica. Solo especulamos con
   * parámetros de tipo. La lista de cobertura se analiza una vez,
   * y se reutiliza como expresión agrupada si no aparece =>. */
  private angleOrArrow(allowArrow: boolean): EcmaExpression {
    const first = this.peek();
    const parameters = allowArrow && this.at(T.LT) ? this.tryTypeSyntax(() => {
      const params = this.typeParameters();
      return this.at(T.LPAREN) ? params : undefined;
    }) : undefined;
    if (parameters) {
      const open = this.peek();
      const { items, trailing, syntax } = this.argumentList(true);
      const close = this.last!;
      const arrowOnly = parameters.params.length !== 1 || parameters.params.some(p => p.constraint || p.defaultType || p.modifiers.length) ||
        this.trailingTypeParameterComma.has(parameters);
      const returnType = this.coverReturn(syntax, arrowOnly);
      if (this.at(T.ARROW) && !this.peek().lineBreakBefore) {
        return this.arrow(first, this.coverParams(items, trailing, syntax), false, returnType, parameters);
      }
      if (arrowOnly || syntax.some(Boolean) || !items.length || trailing || items.some(i => i.kind === 'SpreadElement')) {
        this.error(close, 'Se esperaba una flecha genérica');
      }
      const expressions = items as EcmaExpression[];
      const grouped = this.node('ParenthesizedExpression', open, {
        expression: expressions.length === 1 ? expressions[0] :
          this.node('SequenceExpression', expressions[0], { expressions }, expressions[expressions.length - 1]),
      }, close);
      const id = parameters.params[0].id;
      const type = this.node('TsTypeReference', id, { name: [id] }, id);
      return this.node('TsTypeAssertion', first, { type, expression: this.postfixUpdate(this.chain(false, false, grouped)) });
    }
    this.take('type-open');
    const type = this.nestedType(first, () => this.assertedType());
    this.typeClose();
    return this.node('TsTypeAssertion', first, { type, expression: this.unary() });
  }

  /** async<T>(x) puede ser una llamada o el inicio de una flecha.
   * Solo se prueba la lista de tipos; la lista de valores se lee una
   * vez con la gramática de cobertura y después se decide por =>. */
  private asyncGenericHead(expression: EcmaIdentifier): EcmaExpression | undefined {
    if (this.peek().lineBreakBefore || !this.at(T.LT)) return undefined;
    const typeParameters = this.tryTypeSyntax(() => {
      const params = this.typeParameters();
      return this.at(T.LPAREN) ? params : undefined;
    });
    if (!typeParameters) return undefined;
    const { items, trailing, syntax } = this.argumentList(true);
    const returnType = this.coverReturn(syntax);
    if (this.at(T.ARROW) && !this.peek().lineBreakBefore) {
      return this.arrow(expression, this.coverParams(items, trailing, syntax), true, returnType, typeParameters);
    }
    if (syntax.some(Boolean) || typeParameters.params.some(p => p.constraint || p.defaultType || p.modifiers.length)) {
      this.error(expression, 'Los parámetros de tipo o de valor declarados requieren una flecha');
    }
    // Si cada parámetro era una referencia simple, la misma lista
    // representa argumentos de tipo de una llamada a un valor async.
    const types = typeParameters.params.map(p => this.node('TsTypeReference', p.id, { name: [p.id] }, p.id));
    const typeArguments = this.node('TsTypeArgumentList', typeParameters, { types }, typeParameters);
    return this.node('CallExpression', expression, { callee: expression, arguments: items, optional: false, typeArguments });
  }

  private chain(allowArrow: boolean, typeHeritage = false, initial?: EcmaExpression): EcmaExpression {
    let expression = initial ?? this.primary(allowArrow);
    if (expression.kind === 'ArrowFunctionExpression') return expression;
    let optional = false;
    while (true) {
      if (this.match(T.OPTIONAL_DOT)) {
        optional = true;
        if (this.typescript && this.atTypeOpen()) {
          const typeArguments = this.typeArguments();
          expression = this.call(expression, true, typeArguments);
        } else if (this.at(T.LPAREN)) expression = this.call(expression, true);
        else if (this.at(T.LBRACKET)) expression = this.member(expression, true, true);
        else expression = this.member(expression, false, true);
      } else if (this.at(T.LPAREN)) {
        if (allowArrow && expression.kind === 'Identifier' && expression.raw === 'async' && !this.peek().lineBreakBefore) {
          const { items, trailing, syntax } = this.argumentList(true);
          const returnType = this.coverReturn(syntax);
          if (this.at(T.ARROW) && !this.peek().lineBreakBefore) {
            return this.arrow(expression, this.coverParams(items, trailing, syntax), true, returnType);
          }
          if (syntax.some(Boolean)) this.error(expression, 'Una lista con tipos requiere una flecha');
          expression = this.node('CallExpression', expression, { callee: expression, arguments: items, optional: false });
        } else expression = this.call(expression, false);
      } else if (this.typescript && this.atTypeOpen()) {
        if (allowArrow && expression.kind === 'Identifier' && expression.raw === 'async') {
          const head = this.asyncGenericHead(expression);
          if (head) {
            if (head.kind === 'ArrowFunctionExpression') return head;
            expression = head;
            continue;
          }
        }
        const typeArguments = this.tryExpressionTypeArguments(typeHeritage);
        if (!typeArguments) break;
        if (this.at(T.LPAREN)) expression = this.call(expression, false, typeArguments);
        else if (this.at(T.TEMPLATE_HEAD) || this.at(T.TEMPLATE_NO_SUBSTITUTION)) {
          if (optional) {
            if (expression.kind !== 'TsNonNullExpression') this.error(this.peek(), 'Una cadena opcional no puede ser etiqueta de plantilla');
            expression = this.node('ChainExpression', expression, { expression });
            optional = false;
          }
          const quasi = this.template(true);
          expression = this.node('TaggedTemplateExpression', expression, { tag: expression, quasi, typeArguments });
        } else {
          if (this.at(T.DOT)) this.error(this.peek(), 'Una especialización de tipo requiere paréntesis antes del acceso a propiedad');
          // TypeScript delimita una cadena opcional antes de una
          // especialización sin llamada. Un índice posterior (p. ej.
          // en otra línea) opera sobre su resultado, no dentro de ella.
          if (optional) {
            expression = this.node('ChainExpression', expression, { expression: expression as EcmaMember | EcmaCall | TsNonNullExpression });
            optional = false;
          }
          expression = this.node('TsInstantiationExpression', expression, { expression, typeArguments });
        }
      } else if (this.typescript && this.at(T.BANG) && !this.peek().lineBreakBefore) {
        this.take();
        expression = this.node('TsNonNullExpression', expression, { expression });
      } else if (this.match(T.DOT)) {
        expression = this.member(expression, false, false);
      } else if (this.at(T.LBRACKET)) {
        expression = this.member(expression, true, false);
      } else if (this.at(T.TEMPLATE_HEAD) || this.at(T.TEMPLATE_NO_SUBSTITUTION)) {
        if (optional) {
          if (expression.kind !== 'TsNonNullExpression') this.error(this.peek(), 'Una cadena opcional no puede ser etiqueta de plantilla');
          expression = this.node('ChainExpression', expression, { expression });
          optional = false;
        }
        const quasi = this.template(true);
        expression = this.node('TaggedTemplateExpression', expression, { tag: expression, quasi });
      } else break;
    }
    return optional ? this.node('ChainExpression', expression, { expression: expression as EcmaMember | EcmaCall | TsNonNullExpression }) : expression;
  }

  private member(object: EcmaExpression, computed: boolean, optional: boolean): EcmaMember {
    let property: EcmaExpression;
    if (computed) {
      this.expect(T.LBRACKET, "Se esperaba '['");
      property = this.withIn(true, () => this.expression());
      this.expect(T.RBRACKET, "Se esperaba ']' después del índice");
    } else if (this.at(T.PRIVATE_IDENTIFIER)) {
      if (object.kind === 'Super') this.error(this.peek(), 'super no permite acceso privado');
      property = this.privateIdentifier(true);
    } else {
      property = this.identifierName();
    }
    return this.node('MemberExpression', object, { object, property, computed, optional });
  }

  /** En listas de cobertura, '?' solo es opcional cuando no puede
   * iniciar un ternario: el siguiente token es :, coma, = o ). */
  private optionalCoverIdentifier(): EcmaIdentifier | null {
    if (!this.at(T.IDENTIFIER)) return null;
    const mark = this.scanner.checkpoint();
    const last = this.last;
    const token = this.take();
    if (this.at(T.QUESTION) && [T.COLON, T.COMMA, T.ASSIGN, T.RPAREN].includes(this.following().type)) {
      return this.validateBinding(token);
    }
    this.scanner.restore(mark);
    this.last = last;
    this.lookahead.clear();
    return null;
  }

  private argumentList(allowTypedCover = false) {
    const previous = this.untypedReturnInConditional;
    this.untypedReturnInConditional = false;
    try { return this.withIn(true, () => this.argumentListCore(this.typescript && allowTypedCover)); }
    finally { this.untypedReturnInConditional = previous; }
  }

  private argumentListCore(typedCover: boolean) {
    this.expect(T.LPAREN, "Se esperaba '('");
    const items: (EcmaExpression | EcmaSpread)[] = [];
    const syntax: TsParameterSyntax[] = [];
    let trailing = false;
    while (!this.at(T.RPAREN)) {
      let item = typedCover && !this.at(T.SPREAD)
        ? this.optionalCoverIdentifier() ?? this.assignment()
        : this.at(T.SPREAD) ? this.spread() : this.assignment();
      if (typedCover && (this.at(T.COLON) || this.at(T.QUESTION))) {
        const rest = item.kind === 'SpreadElement';
        const target = rest ? (item as EcmaSpread).argument : item as EcmaExpression;
        if (!['Identifier', 'ObjectExpression', 'ArrayExpression'].includes(target.kind)) {
          this.error(target, 'Se esperaba un binding antes de la anotación');
        }
        const metadata = this.parameterSyntax(target, rest);
        syntax[items.length] = metadata;
        if (this.match(T.ASSIGN)) {
          if (rest || metadata.optional) this.error(item, 'Rest u opcional no admiten inicializador');
          item = this.node('AssignmentExpression', target, {
            left: target, operator: '=' as const, right: this.assignment(),
          });
        }
      }
      items.push(item);
      if (!this.match(T.COMMA)) break;
      trailing = this.at(T.RPAREN);
    }
    this.expect(T.RPAREN, "Se esperaba ')' después de la lista");
    return { items, trailing, syntax };
  }

  /** Después de ) los dos puntos también pueden pertenecer a un ternario.
   * Solo confirmar el tipo especulativo cuando va seguido de =>. */
  private coverReturn(syntax: TsParameterSyntax[], arrowOnly = false): TsReturnTypeAnnotation | undefined {
    if (!this.typescript || !this.at(T.COLON)) return undefined;
    if (arrowOnly || syntax.some(Boolean)) return this.returnAnnotation();
    if (this.untypedReturnInConditional) return undefined;
    const mark = this.scanner.checkpoint();
    const last = this.last;
    try {
      const annotation = this.returnAnnotation();
      if (this.at(T.ARROW) && !this.peek().lineBreakBefore) return annotation;
    } catch (error) {
      if (!(error instanceof CraftError)) throw error;
    }
    this.scanner.restore(mark);
    this.last = last;
    this.lookahead.clear();
    return undefined;
  }

  private call(callee: EcmaExpression, optional: boolean, typeArguments?: TsTypeArgumentList): EcmaCall {
    const { items } = this.argumentList();
    return this.node('CallExpression', callee, { callee, arguments: items, optional, ...(typeArguments ? { typeArguments } : {}) });
  }

  private grouping(allowArrow: boolean): EcmaExpression {
    const first = this.peek();
    const { items, trailing, syntax } = this.argumentList(allowArrow);
    const close = this.last!;
    const arrowOnly = !items.length || trailing || items.some(item => item.kind === 'SpreadElement');
    const returnType = allowArrow ? this.coverReturn(syntax, arrowOnly) : undefined;
    if (allowArrow && this.at(T.ARROW) && !this.peek().lineBreakBefore) {
      return this.arrow(first, this.coverParams(items, trailing, syntax), false, returnType);
    }
    if (syntax.some(Boolean)) this.error(close, 'Una lista con tipos requiere una flecha');
    if (!items.length || trailing || items.some(item => item.kind === 'SpreadElement')) {
      this.error(close, 'Agrupación inválida: esta lista requiere una flecha');
    }
    const expressions = items as EcmaExpression[];
    const expression = expressions.length === 1 ? expressions[0] :
      this.node('SequenceExpression', expressions[0], { expressions }, expressions[expressions.length - 1]);
    return this.node('ParenthesizedExpression', first, { expression }, close);
  }

  private spread(): EcmaSpread {
    const first = this.expect(T.SPREAD, "Se esperaba '...'");
    return this.node('SpreadElement', first, { argument: this.assignment() });
  }

  private array(): EcmaArray {
    return this.withIn(true, () => {
      const first = this.expect(T.LBRACKET, "Se esperaba '['");
      const elements: EcmaArray['elements'] = [];
      let trailing = false;
      while (!this.at(T.RBRACKET)) {
        if (this.match(T.COMMA)) { elements.push(null); continue; }
        elements.push(this.at(T.SPREAD) ? this.spread() : this.assignment());
        if (!this.match(T.COMMA)) break;
        trailing = this.at(T.RBRACKET);
      }
      this.expect(T.RBRACKET, "Se esperaba ']' después de los elementos");
      const array = this.node('ArrayExpression', first, { elements });
      if (trailing) this.trailingComma.add(array);
      return array;
    });
  }

  private isIdentifierName(token: ScannedToken): boolean {
    // Las reservadas con TokenType propio y las reservadas genéricas
    // continúan siendo IdentifierName en nombres de propiedad. El
    // scanner compartido ya validó sus caracteres Unicode y escapes.
    return token.type === T.IDENTIFIER || token.type === T.KEYWORD ||
      KEYWORDS.get(token.lexeme) === token.type;
  }

  private identifierName(): EcmaIdentifier {
    const token = this.peek();
    if (!this.isIdentifierName(token)) this.error(token, 'Se esperaba un nombre de propiedad');
    return this.identifier(this.take());
  }

  private object(): EcmaObject {
    return this.withIn(true, () => this.objectCore());
  }

  private objectCore(): EcmaObject {
    const first = this.expect(T.LBRACE, "Se esperaba '{'");
    const properties: EcmaObject['properties'] = [];
    let protoSetter = false;
    let trailing = false;
    let coverError: { at: EcmaRange; message: string } | undefined;
    while (!this.at(T.RBRACE)) {
      if (this.at(T.SPREAD)) {
        properties.push(this.spread());
      } else {
        const firstProperty = this.peek();
        const { key, computed, async, generator, methodKind, modified, start } = this.methodHead(false);
        if (modified || this.at(T.LPAREN) || (this.typescript && this.at(T.LT))) {
          const value = this.methodValue(async, generator, methodKind, false);
          properties.push(this.node('ObjectMethod', firstProperty, { key, computed, methodKind, value }));
          if (!this.match(T.COMMA)) break;
          trailing = this.at(T.RBRACE);
          continue;
        }
        let value: EcmaExpression;
        let shorthand = false;
        if (this.match(T.COLON)) {
          const keyName = key.kind === 'Identifier' ? key.name :
            key.kind === 'Literal' && key.literalKind === 'string' ? key.value : null;
          if (!computed && keyName === '__proto__') {
            if (protoSetter) coverError ??= { at: start, message: 'Propiedad __proto__ duplicada como inicializador' };
            protoSetter = true;
          }
          value = this.assignment();
        } else {
          if (computed || start.type !== T.IDENTIFIER) this.error(this.peek(), "Se esperaba ':' después de la propiedad");
          shorthand = true;
          if (this.meta.forbidArguments && key.kind === 'Identifier' && key.name === 'arguments') {
            this.error(key, 'arguments no permitido en inicializador de clase');
          }
          value = key;
          if (this.match(T.ASSIGN)) {
            coverError ??= { at: start, message: 'Un inicializador abreviado requiere desestructuración' };
            value = this.node('AssignmentExpression', key, {
              operator: '=' as const, left: key, right: this.assignment()
            });
          }
        }
        const property: EcmaProperty = this.node('Property', start, { key, value, computed, shorthand });
        properties.push(property);
      }
      if (!this.match(T.COMMA)) break;
      trailing = this.at(T.RBRACE);
    }
    this.expect(T.RBRACE, "Se esperaba '}' después del objeto");
    const object = this.node('ObjectExpression', first, { properties });
    if (trailing) this.trailingComma.add(object);
    if (coverError) this.coverErrors.set(object, coverError);
    return object;
  }

  private literal(token: ScannedToken): EcmaLiteral {
    switch (token.type) {
      case T.NUMBER: return this.node('Literal', token, { literalKind: 'number' as const, value: token.literal as number, raw: token.raw }, token);
      case T.STRING: return this.node('Literal', token, { literalKind: 'string' as const, value: token.literal as string, raw: token.raw }, token);
      case T.BIGINT: return this.node('Literal', token, { literalKind: 'bigint' as const, value: token.literal as string, raw: token.raw }, token);
      case T.TRUE: case T.FALSE:
        this.assertWord(token);
        return this.node('Literal', token, { literalKind: 'boolean' as const, value: token.type === T.TRUE, raw: token.raw }, token);
      case T.NULL:
        this.assertWord(token);
        return this.node('Literal', token, { literalKind: 'null' as const, value: null, raw: token.raw }, token);
      case T.REGEXP:
        validateRegExpPattern(token.regexp!, (offset, message) => {
          // Un literal regexp no contiene saltos de línea. El patrón
          // empieza tras la barra y su offset/kind no altera el AST.
          this.error({ ...token, column: token.column + 1 + offset }, 'Expresión regular: ' + message);
        });
        return this.node('Literal', token, { literalKind: 'regexp' as const, value: token.regexp!, raw: token.raw }, token);
      default: return this.error(token, 'Se esperaba un literal ECMAScript');
    }
  }

  private template(tagged: boolean): EcmaTemplate {
    const first = this.take('regexp');
    const quasis: EcmaTemplateElement[] = [];
    const expressions: EcmaExpression[] = [];
    let segment = first;
    while (true) {
      const tail = segment.type === T.TEMPLATE_TAIL || segment.type === T.TEMPLATE_NO_SUBSTITUTION;
      const value = segment.templateSegment!;
      if (!tagged && value.cooked === null) this.error(segment, 'Escape no válido en plantilla sin etiqueta');
      quasis.push(this.node('TemplateElement', segment, { ...value, tail }, segment));
      if (tail) break;
      expressions.push(this.withIn(true, () => this.expression()));
      // La expresión puede contener objetos y plantillas anidadas. Solo
      // aquí se consume la llave que realmente continúa esta plantilla.
      this.expectTemplateTail();
      segment = this.take('template-tail');
    }
    return this.node('TemplateLiteral', first, { quasis, expressions });
  }

  private expectTemplateTail(): void {
    if (!this.at(T.RBRACE)) this.error(this.peek(), "Se esperaba '}' para cerrar la interpolación");
  }

  private importExpression(): EcmaImportExpression | EcmaImportMeta {
    const first = this.word('import');
    if (this.match(T.DOT)) {
      const token = this.word('meta');
      return this.node('MetaProperty', first, { meta: this.identifier(first), property: this.identifier(token) });
    }
    const { items } = this.argumentList();
    if (items.length < 1 || items.length > 2 || items.some(item => item.kind === 'SpreadElement')) {
      this.error(first, 'import() requiere uno o dos argumentos, sin spread');
    }
    const expressions = items as EcmaExpression[];
    return this.node('ImportExpression', first, { source: expressions[0], options: expressions[1] ?? null });
  }

  private superExpression(): EcmaSuper {
    const first = this.word('super');
    if (this.at(T.LPAREN)) {
      if (!this.meta.superCall) this.error(first, 'super() requiere un constructor derivado');
    } else if (this.at(T.DOT) || this.at(T.LBRACKET)) {
      if (!this.meta.superProperty) this.error(first, 'super requiere contexto de método o inicializador de clase');
    } else this.error(first, 'super requiere una llamada o acceso a miembro no opcional');
    return this.node('Super', first, {});
  }

  private newExpression(): EcmaNewExpression | EcmaMetaProperty {
    const first = this.word('new');
    if (this.match(T.DOT)) {
      const property = this.word('target');
      if (!this.meta.newTarget) this.error(first, 'new.target requiere contexto de función o inicializador de clase');
      return this.node('MetaProperty', first, { meta: this.identifier(first), property: this.identifier(property) });
    }
    // El callee de new admite miembros y tagged templates, pero no
    // llamadas ordinarias antes de consumir sus propios argumentos.
    let callee = this.primary(false);
    let typeArguments: TsTypeArgumentList | undefined;
    if (callee.kind === 'ImportExpression') this.error(callee, 'new no permite import() directo');
    while (true) {
      if (this.match(T.DOT)) callee = this.member(callee, false, false);
      else if (this.at(T.LBRACKET)) callee = this.member(callee, true, false);
      else if (this.typescript && this.at(T.BANG) && !this.peek().lineBreakBefore) {
        this.take();
        callee = this.node('TsNonNullExpression', callee, { expression: callee });
      } else if (this.typescript && this.atTypeOpen()) {
        const args = this.tryExpressionTypeArguments();
        if (!args) break;
        if (this.at(T.TEMPLATE_HEAD) || this.at(T.TEMPLATE_NO_SUBSTITUTION)) {
          const quasi = this.template(true);
          callee = this.node('TaggedTemplateExpression', callee, { tag: callee, quasi, typeArguments: args });
          continue;
        }
        if (this.at(T.DOT)) this.error(this.peek(), 'Una especialización requiere paréntesis antes del acceso a propiedad');
        if (this.at(T.LBRACKET)) {
          // Un índice en una nueva línea todavía puede pertenecer al
          // callee de new; no cambiar su precedencia al borrar tipos.
          callee = this.node('TsInstantiationExpression', callee, { expression: callee, typeArguments: args });
          continue;
        }
        typeArguments = args;
        break;
      } else if (this.at(T.TEMPLATE_HEAD) || this.at(T.TEMPLATE_NO_SUBSTITUTION)) {
        if (callee.kind === 'Super') this.error(callee, 'super no puede ser etiqueta de plantilla');
        const quasi = this.template(true);
        callee = this.node('TaggedTemplateExpression', callee, { tag: callee, quasi });
      } else break;
    }
    if (callee.kind === 'Super') this.error(callee, 'new super() no está permitido');
    if (this.at(T.OPTIONAL_DOT)) this.error(this.peek(), 'new no permite un callee con cadena opcional sin paréntesis');
    const hasArguments = this.at(T.LPAREN);
    const args = hasArguments ? this.argumentList().items : [];
    return this.node('NewExpression', first, { callee, arguments: args, hasArguments, ...(typeArguments ? { typeArguments } : {}) });
  }

  private primary(allowArrow: boolean): EcmaExpression {
    const token = this.peek('regexp');
    if (this.isWord('import', token)) return this.importExpression();
    if (this.isWord('class', token)) return this.classExpression();
    if (this.isWord('new', token)) return this.newExpression();
    if (this.isWord('super', token)) return this.superExpression();
    if (this.isAsyncFunction()) return this.functionExpression();
    switch (token.type) {
      case T.IDENTIFIER:
        if (this.meta.forbidArguments && token.lexeme === 'arguments') this.error(token, 'arguments no permitido en inicializador de clase');
        return this.identifier(this.take('regexp'));
      case T.NUMBER: case T.STRING: case T.BIGINT: case T.TRUE: case T.FALSE: case T.NULL: case T.REGEXP:
        return this.literal(this.take('regexp'));
      case T.THIS:
        this.assertWord(this.take());
        return this.node('ThisExpression', token, {});
      case T.LPAREN: return this.grouping(allowArrow);
      case T.LBRACKET: return this.array();
      case T.LBRACE: return this.object();
      case T.TEMPLATE_NO_SUBSTITUTION: case T.TEMPLATE_HEAD: return this.template(false);
      case T.KEYWORD:
        if (this.isWord('function', token)) return this.functionExpression();
        break;
    }
    return this.error(token, `Expresión no admitida en el subconjunto ECMAScript: '${token.raw || 'EOF'}'`);
  }
}

/** API explícita de análisis sintáctico, sin checker, ejecución ni emisión. */
export function parseEcmaSource(source: string, filePath: string): EcmaProgram {
  return new EcmaParser(source, filePath).parse();
}

/** API sintáctica TypeScript I.3.A–I. No comprueba tipos. */
export function parseTypeScriptSource(source: string, filePath: string): EcmaProgram {
  return new EcmaParser(source, filePath, true).parse();
}

/** Solo .csc activa las extensiones del perfil compatible. Los .mjs
 * propiedad del enlazador mantienen la gramática ECMAScript estricta. */
export function parseCompatibleSource(source: string, filePath: string): EcmaProgram {
  return extname(filePath) === '.csc' ? parseTypeScriptSource(source, filePath) : parseEcmaSource(source, filePath);
}

/** Entrada separada: nunca se usa desde el parser de ejecución. */
export function parseCompatibleDeclarationSource(source: string, filePath: string, global = false): EcmaProgram {
  // Las referencias triples no pueden perderse como comentarios sin cargar
  // su contrato; las directivas de librerías/globales quedan fuera de I.6.B.
  const directive=/^[ \t]*\/\/\/[ \t]*<reference\b/m.exec(source);
  if(directive) {
    const error=new CraftError('Parser','Las referencias triples de declaraciones todavía no se resuelven',
      source.slice(0,directive.index).split(/\r\n|\r|\n/).length,1);
    error.filePath=resolve(filePath);throw error;
  }
  return new EcmaParser(source,filePath,true,true,global).parse();
}
