import { resolve } from 'node:path';
import { createContextualScanner, type ContextualScanner, type EcmaLexicalGoal } from '../compiler/contextual-scanner.js';
import type { ScannedToken } from '../compiler/scan.js';
import { KEYWORDS, TokenType as T } from '../lexer/token.js';
import { CraftError } from '../utils/errors.js';
import type {
  EcmaRange, EcmaNode, EcmaProgram, EcmaStatement, EcmaExpression, EcmaIdentifier,
  EcmaLiteral, EcmaBlock, EcmaVariableDeclaration, EcmaVariableDeclarator,
  EcmaFunctionDeclaration, EcmaFunctionExpression, EcmaArrow, EcmaArray, EcmaObject,
  EcmaProperty, EcmaSpread, EcmaTemplate, EcmaTemplateElement, EcmaMember, EcmaCall,
  EcmaBinaryOperator, EcmaLogicalOperator, EcmaAssignmentOperator, EcmaUnaryOperator,
} from './ecmascript-ast.js';

type Operator = EcmaBinaryOperator | EcmaLogicalOperator;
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

function unparenthesize(expression: EcmaExpression): EcmaExpression {
  while (expression.kind === 'ParenthesizedExpression') expression = expression.expression;
  return expression;
}

/**
 * Parser descendente del subconjunto ECMAScript de I.2.C. El objetivo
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

  constructor(source: string, filePath: string) {
    this.path = resolve(filePath);
    this.scanner = createContextualScanner(source, this.path);
  }

  parse(): EcmaProgram {
    const body: EcmaStatement[] = [];
    while (!this.at(T.EOF)) body.push(this.statement(true, true));
    const eof = this.take();
    return this.node('Program', { start: 0, end: 0, line: 1, column: 1, endLine: 1, endColumn: 1 },
      { sourceType: 'module' as const, body }, eof);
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
    if (this.isWord('let') || this.isWord('const') || this.isWord('var')) {
      if (!declarationsAllowed && !this.isWord('var')) {
        this.error(first, 'Una declaración léxica necesita un bloque en esta posición');
      }
      return this.variableDeclaration();
    }
    if (this.isWord('function')) {
      if (!declarationsAllowed) this.error(first, 'La declaración function necesita un bloque en un módulo');
      return this.functionDeclaration();
    }
    if (this.isWord('export')) {
      if (!topLevel) this.error(first, 'export solo se admite en el nivel superior del módulo');
      this.word('export');
      let declaration: EcmaVariableDeclaration | EcmaFunctionDeclaration;
      if (this.isWord('let') || this.isWord('const') || this.isWord('var')) declaration = this.variableDeclaration();
      else if (this.isWord('function')) declaration = this.functionDeclaration();
      else this.error(this.peek(), 'En I.2.C export requiere una declaración variable o function');
      return this.node('ExportNamedDeclaration', first, { declaration });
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
      this.loopDepth++;
      try {
        return this.node('WhileStatement', first, { test, body: this.statement(false) });
      } finally { this.loopDepth--; }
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
      if (!this.loopDepth) this.error(first, `${keyword} requiere un bucle en este subconjunto`);
      this.semicolon();
      return keyword === 'break' ? this.node('BreakStatement', first, {}) : this.node('ContinueStatement', first, {});
    }
    const expression = this.expression();
    this.semicolon();
    return this.node('ExpressionStatement', first, { expression });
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

  private variableDeclaration(): EcmaVariableDeclaration {
    const first = this.peek();
    const declarationKind = this.word(first.lexeme).lexeme as 'let' | 'const' | 'var';
    const declarations: EcmaVariableDeclarator[] = [];
    do {
      const id = this.bindingIdentifier();
      const init = this.match(T.ASSIGN) ? this.assignment() : null;
      if (declarationKind === 'const' && !init) this.error(id, 'const requiere inicializador');
      declarations.push(this.node('VariableDeclarator', id, { id, init }));
    } while (this.match(T.COMMA));
    this.semicolon();
    return this.node('VariableDeclaration', first, { declarationKind, declarations });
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

  private validateParams(params: EcmaIdentifier[]): void {
    const names = new Set<string>();
    for (const param of params) {
      if (names.has(param.name)) this.error(param, 'Parámetro duplicado en un módulo estricto');
      names.add(param.name);
    }
  }

  private parameters(): EcmaIdentifier[] {
    this.expect(T.LPAREN, "Se esperaba '(' para la lista de parámetros");
    const params: EcmaIdentifier[] = [];
    while (!this.at(T.RPAREN)) {
      params.push(this.bindingIdentifier());
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RPAREN, "Se esperaba ')' (I.2.C solo admite parámetros identificadores)");
    this.validateParams(params);
    return params;
  }

  private functionBody<B>(parseBody: () => B): B {
    const previousLoop = this.loopDepth;
    this.loopDepth = 0;
    this.functionDepth++;
    try { return parseBody(); }
    finally { this.functionDepth--; this.loopDepth = previousLoop; }
  }

  private functionDeclaration(): EcmaFunctionDeclaration {
    const first = this.word('function');
    const id = this.bindingIdentifier();
    const params = this.parameters();
    const body = this.functionBody(() => this.block());
    return this.node('FunctionDeclaration', first, { id, params, body });
  }

  private functionExpression(): EcmaFunctionExpression {
    const first = this.word('function');
    const id = this.at(T.IDENTIFIER) ? this.bindingIdentifier() : null;
    const params = this.parameters();
    const body = this.functionBody(() => this.block());
    return this.node('FunctionExpression', first, { id, params, body });
  }

  private expression(): EcmaExpression {
    const first = this.assignment();
    if (!this.match(T.COMMA)) return first;
    const expressions = [first];
    do { expressions.push(this.assignment()); } while (this.match(T.COMMA));
    return this.node('SequenceExpression', first, { expressions });
  }

  /**
   * La lista de parámetros simple de flecha compite con una expresión
   * agrupada. Solo se especula con identificadores y separadores; no se
   * duplican recursivamente expresiones completas. Si no hay => se restaura.
   */
  private tryArrow(): EcmaArrow | null {
    const first = this.peek();
    if (first.type !== T.IDENTIFIER && first.type !== T.LPAREN) return null;
    const saved = this.scanner.checkpoint();
    const last = this.last;
    const tokens: ScannedToken[] = [];
    const restore = () => {
      this.scanner.restore(saved);
      this.last = last;
      this.lookahead.clear();
    };
    if (first.type === T.LPAREN) {
      this.take();
      while (!this.at(T.RPAREN)) {
        if (!this.at(T.IDENTIFIER)) { restore(); return null; }
        tokens.push(this.take());
        if (!this.match(T.COMMA)) break;
      }
      if (!this.match(T.RPAREN)) { restore(); return null; }
    } else tokens.push(this.take());
    if (!this.at(T.ARROW) || this.peek().lineBreakBefore) { restore(); return null; }
    this.take();
    const params = tokens.map(token => this.validateBinding(token));
    this.validateParams(params);
    const expression = !this.at(T.LBRACE);
    const body = this.functionBody(() => expression ? this.assignment() : this.block());
    return this.node('ArrowFunctionExpression', first, { params, body, expression });
  }

  private assignment(): EcmaExpression {
    const arrow = this.tryArrow();
    if (arrow) return arrow;
    const left = this.conditional();
    const next = this.peek();
    if (!assignmentTokens.has(next.type) || !assignmentOperators.has(next.raw as EcmaAssignmentOperator)) return left;
    const operator = this.take().raw as EcmaAssignmentOperator;
    this.assertAssignmentTarget(left);
    return this.node('AssignmentExpression', left, { operator, left, right: this.assignment() });
  }

  private conditional(): EcmaExpression {
    const test = this.binary(1);
    if (!this.match(T.QUESTION)) return test;
    const consequent = this.assignment();
    this.expect(T.COLON, "Se esperaba ':' en la expresión condicional");
    const alternate = this.assignment();
    return this.node('ConditionalExpression', test, { test, consequent, alternate });
  }

  private binary(minimum: number): EcmaExpression {
    let left = this.unary();
    while (true) {
      const token = this.peek();
      if (!binaryTokens.has(token.type)) break;
      const operator = token.lexeme as Operator;
      // Evitar propiedades heredadas (p. ej. toString) del diccionario.
      if (!Object.hasOwn(binaryPrecedence, operator)) break;
      const precedence = binaryPrecedence[operator]!;
      if (precedence < minimum) break;
      this.assertWord(this.take());
      if (operator === '**' && left.kind === 'UnaryExpression') {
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
    const target = unparenthesize(expression);
    if (target.kind !== 'Identifier' && target.kind !== 'MemberExpression') {
      this.error(expression, 'Destino de asignación o actualización no válido');
    }
    if (target.kind === 'Identifier' && (target.name === 'eval' || target.name === 'arguments')) {
      this.error(target, 'Destino de asignación no permitido en modo estricto');
    }
  }

  private unary(): EcmaExpression {
    const first = this.peek();
    if (unaryTokens.has(first.type) && unaryOperators.has(first.lexeme as EcmaUnaryOperator)) {
      this.assertWord(this.take());
      const operator = first.lexeme as EcmaUnaryOperator;
      const argument = this.unary();
      if (operator === 'delete' && unparenthesize(argument).kind === 'Identifier') {
        this.error(first, 'delete de un identificador no permitido en modo estricto');
      }
      return this.node('UnaryExpression', first, { operator, argument });
    }
    if (first.type === T.PLUS_PLUS || first.type === T.MINUS_MINUS) {
      const operator = this.take().raw as '++' | '--';
      const argument = this.unary();
      this.assertAssignmentTarget(argument);
      return this.node('UpdateExpression', first, { operator, argument, prefix: true });
    }
    const argument = this.chain();
    const next = this.peek();
    if (!next.lineBreakBefore && (next.type === T.PLUS_PLUS || next.type === T.MINUS_MINUS)) {
      const operator = this.take().raw as '++' | '--';
      this.assertAssignmentTarget(argument);
      return this.node('UpdateExpression', argument, { operator, argument, prefix: false });
    }
    return argument;
  }

  private chain(): EcmaExpression {
    let expression = this.primary();
    let optional = false;
    while (true) {
      if (this.match(T.OPTIONAL_DOT)) {
        optional = true;
        if (this.at(T.LPAREN)) expression = this.call(expression, true);
        else if (this.at(T.LBRACKET)) expression = this.member(expression, true, true);
        else expression = this.member(expression, false, true);
      } else if (this.at(T.LPAREN)) {
        expression = this.call(expression, false);
      } else if (this.match(T.DOT)) {
        expression = this.member(expression, false, false);
      } else if (this.at(T.LBRACKET)) {
        expression = this.member(expression, true, false);
      } else if (this.at(T.TEMPLATE_HEAD) || this.at(T.TEMPLATE_NO_SUBSTITUTION)) {
        if (optional) this.error(this.peek(), 'Una cadena opcional no puede ser etiqueta de plantilla');
        const quasi = this.template(true);
        expression = this.node('TaggedTemplateExpression', expression, { tag: expression, quasi });
      } else break;
    }
    return optional ? this.node('ChainExpression', expression, { expression: expression as EcmaMember | EcmaCall }) : expression;
  }

  private member(object: EcmaExpression, computed: boolean, optional: boolean): EcmaMember {
    let property: EcmaExpression;
    if (computed) {
      this.expect(T.LBRACKET, "Se esperaba '['");
      property = this.expression();
      this.expect(T.RBRACKET, "Se esperaba ']' después del índice");
    } else {
      property = this.identifierName();
    }
    return this.node('MemberExpression', object, { object, property, computed, optional });
  }

  private call(callee: EcmaExpression, optional: boolean): EcmaCall {
    this.expect(T.LPAREN, "Se esperaba '('");
    const args: (EcmaExpression | EcmaSpread)[] = [];
    while (!this.at(T.RPAREN)) {
      args.push(this.at(T.SPREAD) ? this.spread() : this.assignment());
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RPAREN, "Se esperaba ')' después de los argumentos");
    return this.node('CallExpression', callee, { callee, arguments: args, optional });
  }

  private spread(): EcmaSpread {
    const first = this.expect(T.SPREAD, "Se esperaba '...'");
    return this.node('SpreadElement', first, { argument: this.assignment() });
  }

  private array(): EcmaArray {
    const first = this.expect(T.LBRACKET, "Se esperaba '['");
    const elements: EcmaArray['elements'] = [];
    while (!this.at(T.RBRACKET)) {
      if (this.match(T.COMMA)) { elements.push(null); continue; }
      elements.push(this.at(T.SPREAD) ? this.spread() : this.assignment());
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RBRACKET, "Se esperaba ']' después de los elementos");
    return this.node('ArrayExpression', first, { elements });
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
    const first = this.expect(T.LBRACE, "Se esperaba '{'");
    const properties: EcmaObject['properties'] = [];
    let protoSetter = false;
    while (!this.at(T.RBRACE)) {
      if (this.at(T.SPREAD)) {
        properties.push(this.spread());
      } else {
        const start = this.peek();
        let key: EcmaExpression;
        let computed = false;
        if (this.match(T.LBRACKET)) {
          computed = true;
          key = this.assignment();
          this.expect(T.RBRACKET, "Se esperaba ']' en la clave calculada");
        } else if (start.type === T.STRING || start.type === T.NUMBER || start.type === T.BIGINT) {
          key = this.literal(this.take());
        } else key = this.identifierName();
        let value: EcmaExpression;
        let shorthand = false;
        if (this.match(T.COLON)) {
          const keyName = key.kind === 'Identifier' ? key.name :
            key.kind === 'Literal' && key.literalKind === 'string' ? key.value : null;
          if (!computed && keyName === '__proto__') {
            if (protoSetter) this.error(start, 'Propiedad __proto__ duplicada como inicializador');
            protoSetter = true;
          }
          value = this.assignment();
        } else {
          if (computed || start.type !== T.IDENTIFIER) this.error(this.peek(), "Se esperaba ':' después de la propiedad");
          shorthand = true;
          value = key;
        }
        const property: EcmaProperty = this.node('Property', start, { key, value, computed, shorthand });
        properties.push(property);
      }
      if (!this.match(T.COMMA)) break;
    }
    this.expect(T.RBRACE, "Se esperaba '}' después del objeto");
    return this.node('ObjectExpression', first, { properties });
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
      case T.REGEXP: return this.node('Literal', token, { literalKind: 'regexp' as const, value: token.regexp!, raw: token.raw }, token);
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
      expressions.push(this.expression());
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

  private primary(): EcmaExpression {
    const token = this.peek('regexp');
    switch (token.type) {
      case T.IDENTIFIER: return this.identifier(this.take('regexp'));
      case T.NUMBER: case T.STRING: case T.BIGINT: case T.TRUE: case T.FALSE: case T.NULL: case T.REGEXP:
        return this.literal(this.take('regexp'));
      case T.THIS:
        this.assertWord(this.take());
        return this.node('ThisExpression', token, {});
      case T.LPAREN: {
        this.take();
        const expression = this.expression();
        this.expect(T.RPAREN, "Se esperaba ')' después de la expresión");
        return this.node('ParenthesizedExpression', token, { expression });
      }
      case T.LBRACKET: return this.array();
      case T.LBRACE: return this.object();
      case T.TEMPLATE_NO_SUBSTITUTION: case T.TEMPLATE_HEAD: return this.template(false);
      case T.KEYWORD:
        if (this.isWord('function', token)) return this.functionExpression();
        break;
    }
    return this.error(token, `Expresión no admitida en I.2.C: '${token.raw || 'EOF'}'`);
  }
}

/** API explícita de análisis sintáctico, sin checker, ejecución ni emisión. */
export function parseEcmaSource(source: string, filePath: string): EcmaProgram {
  return new EcmaParser(source, filePath).parse();
}
