import type { RegExpLexeme } from '../lexer/token.js';
import { regexpBinaryProperties, regexpGeneralCategories, regexpScripts } from './ecmascript-regexp-unicode.js';

type Fail = (offset: number, message: string) => never;
type SetAtom = { codePoint: number | null; strings: boolean };
const character = (codePoint: number): SetAtom => ({ codePoint, strings: false });
const set = (strings = false): SetAtom => ({ codePoint: null, strings });
const syntaxChars = '^$\\.*+?()[]{}|/';
const setSyntaxChars = '()[]{}/-\\|';
const setReservedPunctuators = '&-!#%,:;<=>@\x60~';
const setDoublePunctuators = '&!#$%*+,.:;<=>?@^\x60~';
const stringProperties = new Set([
  'Basic_Emoji', 'Emoji_Keycap_Sequence', 'RGI_Emoji_Modifier_Sequence',
  'RGI_Emoji_Flag_Sequence', 'RGI_Emoji_Tag_Sequence', 'RGI_Emoji_ZWJ_Sequence', 'RGI_Emoji',
]);
const decimal = (c: string): boolean => /^[0-9]$/.test(c);
const octal = (c: string): boolean => /^[0-7]$/.test(c);
const hex = (c: string): boolean => /^[0-9A-Fa-f]$/.test(c);
const alpha = (c: string): boolean => /^[A-Za-z]$/.test(c);
const idStart = (c: string): boolean => /^[$_\p{ID_Start}]$/u.test(c);
const idContinue = (c: string): boolean => /^[$_\u200C\u200D\p{ID_Continue}]$/u.test(c);
const normalizedDecimal = (s: string): string => s.replace(/^0+(?=\d)/, '');
function greater(a: string, b: string): boolean {
  a = normalizedDecimal(a);
  b = normalizedDecimal(b);
  return a.length > b.length || (a.length === b.length && a > b);
}

// Los escapes decimales y \k dependen de capturas incluso adelantadas.
// Esta pasada solo cuenta paréntesis fuera de clases y escapes; el
// análisis posterior comprueba realmente todas sus producciones.
function captureInfo(pattern: string, unicodeSets: boolean): { count: number; named: boolean } {
  let count = 0;
  let named = false;
  let classes = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') { i++; continue; }
    if (c === '[') {
      if (!classes || unicodeSets) classes++;
    } else if (c === ']') {
      if (classes) classes--;
    } else if (c === '(' && !classes) {
      if (pattern[i + 1] !== '?') count++;
      else if (pattern[i + 2] === '<' && pattern[i + 3] !== '=' && pattern[i + 3] !== '!') {
        count++;
        named = true;
      }
    }
  }
  return { count, named };
}

interface CaptureName {
  // Cada disyunción tiene identidad; dos capturas homónimas solo son
  // válidas si pertenecen a alternativas distintas de una disyunción común.
  branches: Map<number, number>;
}

/**
 * Gramática propia de Pattern de ECMAScript. No construye un RegExp ni
 * ejecuta el patrón. Los modos u/v se distinguen del legado (anexo B).
 * Los offsets son UTF-16 respecto al comienzo del patrón sin barras.
 */
class RegExpPatternParser {
  private i = 0;
  private nesting = 0;
  private nextDisjunction = 0;
  private readonly branches = new Map<number, number>();
  private readonly names = new Map<string, CaptureName[]>();
  private readonly references: { name: string; offset: number }[] = [];
  private readonly unicode: boolean;
  private readonly unicodeSets: boolean;
  private readonly captures: { count: number; named: boolean };

  constructor(private readonly pattern: string, flags: string, private readonly fail: Fail) {
    this.unicodeSets = flags.includes('v');
    this.unicode = this.unicodeSets || flags.includes('u');
    this.captures = captureInfo(pattern, this.unicodeSets);
  }

  validate(): void {
    this.disjunction();
    if (!this.done()) this.error('Paréntesis de cierre sin apertura');
    for (const reference of this.references) {
      if (!this.names.has(reference.name)) this.error('Referencia a captura no declarada: ' + reference.name, reference.offset);
    }
  }

  private done(): boolean { return this.i >= this.pattern.length; }
  private peek(delta = 0): string { return this.pattern[this.i + delta] ?? ''; }
  private starts(s: string): boolean { return this.pattern.startsWith(s, this.i); }
  private eat(s: string): boolean {
    if (!this.starts(s)) return false;
    this.i += s.length;
    return true;
  }
  private expect(s: string, message: string): void {
    if (!this.eat(s)) this.error(message);
  }
  private error(message: string, offset = this.i): never {
    return this.fail(Math.min(offset, this.pattern.length), message);
  }
  private nested<T>(parse: () => T): T {
    // Evitar que una entrada patológica transforme un error del parser
    // en RangeError de la pila del proceso. Límite explícito del analizador.
    if (++this.nesting > 512) this.error('Límite de anidamiento de expresión regular (512)');
    try { return parse(); } finally { this.nesting--; }
  }

  private rawCodePoint(unicode = this.unicode): number {
    if (this.done()) this.error('Carácter esperado');
    const value = unicode ? this.pattern.codePointAt(this.i)! : this.pattern.charCodeAt(this.i);
    this.i += value > 0xffff ? 2 : 1;
    return value;
  }

  private disjunction(): void {
    const id = this.nextDisjunction++;
    let alternative = 0;
    this.branches.set(id, alternative);
    try {
      while (true) {
        while (!this.done() && this.peek() !== ')' && this.peek() !== '|') this.term();
        if (!this.eat('|')) break;
        this.branches.set(id, ++alternative);
      }
    } finally { this.branches.delete(id); }
  }

  /** Devuelve la posición final del cuantificador {m,n}, si su forma
   * es completa. En modo legado una llave mal formada puede ser literal. */
  private bracedQuantifier(at: number): { end: number; lower: string; upper: string | null } | null {
    if (this.pattern[at] !== '{') return null;
    let j = at + 1;
    const start = j;
    while (decimal(this.pattern[j] ?? '')) j++;
    if (j === start) return null;
    const lower = this.pattern.slice(start, j);
    let upper: string | null = lower;
    if (this.pattern[j] === ',') {
      const first = ++j;
      while (decimal(this.pattern[j] ?? '')) j++;
      upper = j === first ? null : this.pattern.slice(first, j);
    }
    return this.pattern[j] === '}' ? { end: j + 1, lower, upper } : null;
  }

  private hasQuantifier(): boolean {
    const c = this.peek();
    return !!c && ('*+?'.includes(c) || this.bracedQuantifier(this.i) !== null);
  }

  private quantifier(): void {
    const at = this.i;
    const c = this.peek();
    if (c && '*+?'.includes(c)) this.i++;
    else {
      const braces = this.bracedQuantifier(at);
      if (!braces) return;
      if (braces.upper !== null && greater(braces.lower, braces.upper)) {
        this.error('El mínimo del cuantificador supera el máximo', at);
      }
      this.i = braces.end;
    }
    this.eat('?'); // cuantificador no codicioso
  }

  private term(): void {
    const at = this.i;
    if (this.hasQuantifier()) this.error('Cuantificador sin átomo precedente', at);
    let quantifiable = true;
    const c = this.peek();
    if (c === '^' || c === '$') {
      this.i++;
      quantifiable = false;
    } else if (this.starts('\\b') || this.starts('\\B')) {
      this.i += 2;
      quantifiable = false;
    } else if (c === '(') {
      quantifiable = this.group();
    } else if (c === '[') {
      this.characterClass();
    } else if (c === '\\') {
      this.escape('outside');
    } else if (c === '.') {
      this.i++;
    } else {
      if (this.unicode && (c === '{' || c === '}' || c === ']')) this.error('Carácter de sintaxis sin escape', at);
      this.rawCodePoint();
    }
    if (this.hasQuantifier()) {
      if (!quantifiable) this.error('No se puede cuantificar esta aserción');
      this.quantifier();
    }
  }

  private group(): boolean {
    const at = this.i++;
    let assertion: 'ahead' | 'behind' | null = null;
    if (this.eat('?')) {
      if (this.eat(':')) { /* no capturante */ }
      else if (this.eat('=') || this.eat('!')) assertion = 'ahead';
      else if (this.eat('<')) {
        if (this.eat('=') || this.eat('!')) assertion = 'behind';
        else {
          const nameAt = this.i;
          const name = this.groupName();
          const entries = this.names.get(name) ?? [];
          for (const previous of entries) {
            let exclusive = false;
            for (const [id, branch] of this.branches) {
              if (previous.branches.has(id) && previous.branches.get(id) !== branch) {
                exclusive = true;
                break;
              }
            }
            if (!exclusive) this.error('Nombre de captura duplicado: ' + name, nameAt);
          }
          entries.push({ branches: new Map(this.branches) });
          this.names.set(name, entries);
        }
      } else {
        this.modifiers();
      }
    }
    this.nested(() => this.disjunction());
    if (!this.eat(')')) this.error('Grupo sin cerrar', at);
    // El anexo B permite cuantificar lookahead solo en modo legado.
    return assertion === null || (assertion === 'ahead' && !this.unicode);
  }

  private modifiers(): void {
    const at = this.i;
    const seen = new Set<string>();
    const flags = () => {
      let count = 0;
      while (this.peek() && 'ims'.includes(this.peek())) {
        const flag = this.peek();
        if (seen.has(flag)) this.error('Modificador repetido o incompatible');
        seen.add(flag);
        count++;
        this.i++;
      }
      return count;
    };
    const enabled = flags();
    const disabled = this.eat('-') ? flags() : null;
    if ((enabled === 0 && (disabled === null || disabled === 0)) || !this.eat(':')) {
      this.error('Cabecera de grupo no válida', at);
    }
  }

  /** Lee RegExpIdentifierName después del ángulo de apertura, incluso
   * en modo legado. Los escapes Unicode válidos decodifican nombres. */
  private groupName(): string {
    const at = this.i;
    let name = '';
    while (!this.done() && this.peek() !== '>') {
      let code: number;
      if (this.eat('\\')) {
        this.expect('u', 'Escape no válido en nombre de captura');
        code = this.unicodeEscape(true, true);
      } else {
        code = this.rawCodePoint(true);
      }
      const c = String.fromCodePoint(code);
      if (!(name ? idContinue(c) : idStart(c))) this.error('Carácter no válido en nombre de captura', at);
      name += c;
    }
    if (!name || !this.eat('>')) this.error('Nombre de captura sin cerrar o vacío', at);
    return name;
  }

  private readHex(length: number): number | null {
    const text = this.pattern.slice(this.i, this.i + length);
    if (text.length !== length || ![...text].every(hex)) return null;
    this.i += length;
    return Number.parseInt(text, 16);
  }

  private unicodeEscape(unicode: boolean, strict: boolean): number {
    const at = this.i;
    if (unicode && this.eat('{')) {
      let value = 0;
      const start = this.i;
      while (hex(this.peek())) {
        value = value * 16 + Number.parseInt(this.peek(), 16);
        this.i++;
        if (value > 0x10ffff) this.error('Code point Unicode fuera de rango', at);
      }
      if (this.i === start || !this.eat('}')) this.error('Escape Unicode con llaves inválido', at);
      return value;
    }
    const value = this.readHex(4);
    if (value === null) {
      if (strict) this.error('Escape Unicode inválido', at);
      return 'u'.charCodeAt(0); // IdentityEscape de legado
    }
    // En modo Unicode, dos escapes fijos de un par surrogate forman
    // conjuntamente un solo code point, también al comparar rangos.
    if (unicode && value >= 0xd800 && value <= 0xdbff && this.starts('\\u')) {
      const saved = this.i;
      this.i += 2;
      const tail = this.readHex(4);
      if (tail !== null && tail >= 0xdc00 && tail <= 0xdfff) {
        return 0x10000 + (value - 0xd800) * 1024 + tail - 0xdc00;
      }
      this.i = saved;
    }
    return value;
  }

  private decimalEscape(first: string, context: 'outside' | 'class' | 'set' | 'string', at: number): SetAtom {
    const start = this.i - 1;
    let end = this.i;
    while (decimal(this.pattern[end] ?? '')) end++;
    const digits = this.pattern.slice(start, end);
    if (first === '0' && digits.length === 1) return character(0);
    if (first !== '0' && context === 'outside' && !greater(digits, String(this.captures.count))) {
      this.i = end;
      return set(); // backreference, no carácter de rango
    }
    if (this.unicode) this.error('Escape decimal o referencia de captura inválida', at);
    // Anexo B: octal de hasta tres dígitos, o identidad \8/\9.
    if (!octal(first)) return character(first.charCodeAt(0));
    const max = first <= '3' ? 3 : 2;
    while (this.i - start < max && octal(this.peek())) this.i++;
    return character(Number.parseInt(this.pattern.slice(start, this.i), 8));
  }

  private propertyEscape(negative: boolean, at: number): SetAtom {
    this.expect('{', 'Escape de propiedad Unicode requiere llaves');
    const start = this.i;
    while (!this.done() && this.peek() !== '}') this.i++;
    const value = this.pattern.slice(start, this.i);
    this.expect('}', 'Escape de propiedad Unicode sin cerrar');
    const pair = value.split('=');
    let allowed = false;
    let strings = false;
    if (pair.length === 1) {
      allowed = regexpGeneralCategories.has(value) || regexpBinaryProperties.has(value);
      if (this.unicodeSets && stringProperties.has(value)) {
        allowed = true;
        strings = true;
      }
    } else if (pair.length === 2) {
      const [key, name] = pair;
      if (key === 'General_Category' || key === 'gc') allowed = regexpGeneralCategories.has(name);
      else if (['Script','sc','Script_Extensions','scx'].includes(key)) allowed = regexpScripts.has(name);
    }
    if (!allowed) this.error('Propiedad o valor Unicode no reconocido: ' + value, at);
    if (negative && strings) this.error('No se permite negar una propiedad Unicode de cadenas', at);
    return set(strings);
  }

  /** El contexto diferencia aserciones, clases, conjuntos v y cadenas q.
   * El valor de carácter es necesario para los errores tempranos de rango. */
  private escape(context: 'outside' | 'class' | 'set' | 'string'): SetAtom {
    const at = this.i;
    this.i++; // barra inversa
    if (this.done()) this.error('Escape sin carácter', at);
    const c = this.peek();
    this.i++;
    if (decimal(c)) return this.decimalEscape(c, context, at);
    if ('dDsSwW'.includes(c)) {
      if (context === 'string') this.error('Escape de clase no permitido en cadena q', at);
      return set();
    }
    if ((c === 'p' || c === 'P') && this.unicode) {
      if (context === 'string') this.error('Escape de propiedad no permitido en cadena q', at);
      return this.propertyEscape(c === 'P', at);
    }
    if (c === 'k' && (this.unicode || this.captures.named)) {
      if (context !== 'outside') this.error('Referencia con nombre no permitida dentro de clase', at);
      this.expect('<', 'Referencia con nombre requiere <nombre>');
      this.references.push({ name: this.groupName(), offset: at });
      return set();
    }
    if (c === 'b' && context !== 'outside') return character(8);
    const control: Record<string, number> = { f: 12, n: 10, r: 13, t: 9, v: 11 };
    if (Object.hasOwn(control, c)) return character(control[c]);
    if (c === 'c') {
      const next = this.peek();
      if (alpha(next) || (!this.unicode && context === 'class' && (decimal(next) || next === '_'))) {
        this.i++;
        return character(next.charCodeAt(0) % 32);
      }
      if (this.unicode) this.error('Escape de control inválido', at);
      // Anexo B: una barra seguida de c inválida es una barra literal;
      // la c queda para el siguiente átomo.
      this.i--;
      return character(92);
    }
    if (c === 'x') {
      const value = this.readHex(2);
      if (value !== null) return character(value);
      if (this.unicode) this.error('Escape hexadecimal inválido', at);
      return character(120);
    }
    if (c === 'u') return character(this.unicodeEscape(this.unicode, this.unicode));
    const reservedSet = (context === 'set' || context === 'string') && setReservedPunctuators.includes(c);
    if (!this.unicode || syntaxChars.includes(c) || (context === 'class' && c === '-') || reservedSet) {
      // Un escape astral legado consume una unidad UTF-16. En modo
      // Unicode no es identidad válida salvo las puntuaciones permitidas.
      return character(c.charCodeAt(0));
    }
    this.error('Escape de identidad no permitido en modo Unicode', at);
  }

  private characterClass(): SetAtom {
    const at = this.i++;
    return this.nested(() => {
      const negative = this.eat('^');
      const atom = this.unicodeSets ? this.classSetContents() : this.classRanges();
      this.expect(']', 'Clase de caracteres sin cerrar');
      if (negative && atom.strings) this.error('Una clase negada no puede contener cadenas', at);
      return set(atom.strings);
    });
  }

  private traditionalClassAtom(): SetAtom {
    if (this.done() || this.peek() === ']') this.error('Carácter de clase esperado');
    return this.peek() === '\\' ? this.escape('class') : character(this.rawCodePoint());
  }

  private checkRange(first: SetAtom, last: SetAtom, at: number): void {
    if (first.codePoint === null || last.codePoint === null) {
      if (this.unicode) this.error('Un rango requiere dos caracteres, no conjuntos', at);
    } else if (first.codePoint > last.codePoint) this.error('Rango de caracteres en orden inverso', at);
  }

  private classRanges(): SetAtom {
    while (!this.done() && this.peek() !== ']') {
      const first = this.traditionalClassAtom();
      if (this.peek() === '-' && this.peek(1) && this.peek(1) !== ']') {
        const at = this.i++;
        const last = this.traditionalClassAtom();
        this.checkRange(first, last, at);
      }
    }
    return set();
  }

  /** Clase v: unión por yuxtaposición, intersección && o resta --.
   * No se mezclan niveles sin una clase anidada. Los rangos solo son
   * miembros de una unión y sus extremos son ClassSetCharacter. */
  private classSetContents(): SetAtom {
    if (this.peek() === ']') return set();
    const first = this.classSetOperandOrRange();
    const operator = this.starts('&&') ? '&&' : this.starts('--') ? '--' : null;
    let strings = first.atom.strings;
    if (operator) {
      if (first.range) this.error('Rango no permitido como operando directo de conjunto');
      do {
        this.i += 2;
        if (operator === '&&' && this.peek() === '&') this.error('Intersección requiere un operando después de &&');
        const operand = this.classSetOperandOrRange();
        if (operand.range) this.error('Rango no permitido como operando directo de conjunto');
        if (operator === '&&') strings = strings && operand.atom.strings;
      } while (this.starts(operator));
      if (this.peek() !== ']') this.error('Operaciones de conjunto mezcladas sin clase anidada');
    } else {
      while (!this.done() && this.peek() !== ']') {
        if (this.starts('&&') || this.starts('--')) this.error('No se puede mezclar unión y operación de conjunto');
        strings = this.classSetOperandOrRange().atom.strings || strings;
      }
    }
    return set(strings);
  }

  private classSetOperandOrRange(): { atom: SetAtom; range: boolean } {
    const atom = this.classSetOperand();
    if (this.peek() === '-' && !this.starts('--')) {
      const at = this.i++;
      const last = this.classSetOperand();
      this.checkRange(atom, last, at);
      return { atom: set(), range: true };
    }
    return { atom, range: false };
  }

  private classSetOperand(): SetAtom {
    if (this.peek() === '[') return this.characterClass();
    if (this.starts('\\q{')) return this.classStrings();
    return this.classSetCharacter('set');
  }

  private classSetCharacter(context: 'set' | 'string'): SetAtom {
    if (this.done()) this.error('Conjunto Unicode sin cerrar');
    const c = this.peek();
    if (c === '\\') return this.escape(context);
    if (setSyntaxChars.includes(c) || (c === this.peek(1) && setDoublePunctuators.includes(c))) {
      this.error('Puntuación reservada de conjunto Unicode sin escape');
    }
    return character(this.rawCodePoint(true));
  }

  private classStrings(): SetAtom {
    this.i += 3; // \q{
    let count = 0;
    let strings = false;
    while (!this.done() && this.peek() !== '}') {
      if (this.eat('|')) {
        strings ||= count !== 1;
        count = 0;
      } else {
        this.classSetCharacter('string');
        count++;
      }
    }
    this.expect('}', 'Cadena q sin cerrar');
    return set(strings || count !== 1);
  }
}

/** Valida un literal que el scanner ya delimitó y cuyos flags comprobó. */
export function validateRegExpPattern(lexeme: RegExpLexeme, fail: Fail): void {
  new RegExpPatternParser(lexeme.pattern, lexeme.flags, fail).validate();
}
