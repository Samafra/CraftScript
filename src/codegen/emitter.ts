import {
  BlockStmt,
  DestructureDeclStmt,
  VarDeclStmt,
  ForInStmt,
  Expression,
  IfStmt,
  ImportStmt,
  MatchExpr,
  OptionalChainExpr,
  MatchPattern,
  MatchStmt,
  Position,
  Param,
  ArrowParam,
  Program,
  Statement,
  StructDeclStmt,
} from '../parser/ast.js';
import { RawSourceMap, SourceMapGenerator } from './sourcemap.js';
import { CraftError } from '../utils/errors.js';
import { pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { type CraftType, tupleAlternatives, isRecordType, isOptionalField, removeNull } from '../checker/types.js';
import { VERSION } from '../version.js';

/** Destino del enlace a otro módulo CraftScript, no de los imports externos. */
export type ModuleImportTarget = 'javascript' | 'source';

export interface EmitOptions {
  file: string;
  sourceFile: string;
  sourceContent: string;
  /** En transformaciones para bundlers se conserva el enlace a .csc. */
  moduleImports?: ModuleImportTarget;
}

export interface EmitResult {
  code: string;
  map: RawSourceMap;
}

export class Emitter {
  private indentLevel = 0;
  private output = '';
  private genLine = 0;
  private genCol = 0;
  private tempCounter = 0;
  private matchTemps = new WeakMap<MatchExpr, string>();
  private chainTemps = new WeakMap<OptionalChainExpr, [string, string]>();
  private mapGen: SourceMapGenerator | null = null;
  private moduleImports: ModuleImportTarget = 'javascript';

  constructor(
    private readonly nodeTypes: ReadonlyMap<Expression, CraftType> = new Map(),
    private readonly declarationTypes: ReadonlyMap<VarDeclStmt | DestructureDeclStmt | ForInStmt, CraftType> = new Map(),
  ) {}

  public emit(program: Program): string {
    return this.emitWithSourceMap(program, {
      file: 'out.js',
      sourceFile: 'source.csc',
      sourceContent: '',
    }).code;
  }

  public emitWithSourceMap(program: Program, options: EmitOptions): EmitResult {
    this.indentLevel = 0;
    this.output = '';
    this.genLine = 0;
    this.genCol = 0;
    this.tempCounter = 0;
    this.matchTemps = new WeakMap<MatchExpr, string>();
    this.chainTemps = new WeakMap<OptionalChainExpr, [string, string]>();
    this.mapGen = new SourceMapGenerator();
    this.moduleImports = options.moduleImports ?? 'javascript';

    // Un import externo y uno CraftScript no pueden terminar con el mismo
    // specifier ESM: de otro modo run no podría distinguir sus destinos.
    const imports = new Map<string, boolean>();
    const sourceURL = pathToFileURL(options.sourceFile);
    for (const stmt of program.body) {
      if (stmt.kind !== 'Import') continue;
      const specifier = this.importSource(stmt);
      const key = specifier.startsWith('./') || specifier.startsWith('../')
        ? this.moduleImports === 'source'
          ? pathToFileURL(resolve(dirname(options.sourceFile), specifier)).href
          : new URL(specifier, sourceURL).href
        : specifier;
      const external = Boolean(stmt.isExternal);
      if (imports.has(key) && imports.get(key) !== external) {
        throw new CraftError('Codegen',
          `El import '${stmt.source}' colisiona con otro módulo JavaScript generado. Usa un nombre de módulo distinto.`,
          stmt.line, stmt.column);
      }
      imports.set(key, external);
    }

    this.write(`// Generado automáticamente por CraftScript v${VERSION}\n\n`);
    if (this.needsArrayRuntime(program)) this.emitArrayRuntime();
    if (this.needsOptionalRuntime(program)) this.emitOptionalRuntime();

    // Los structs son declaraciones de módulo, conocidas por el checker desde
    // el inicio. Sus clases no tienen inicializadores estáticos con efectos.
    // Inicializarlas antes de las sentencias permite referencias adelantadas.
    this.emitTempDeclarations(this.collectExpressionTemps(program));
    const isStruct = (stmt: Statement): boolean => stmt.kind === 'StructDecl' ||
      (stmt.kind === 'Export' && stmt.declaration.kind === 'StructDecl');
    for (const stmt of [...program.body.filter(isStruct), ...program.body.filter(stmt => !isStruct(stmt))]) {
      if (this.isElidedStatement(stmt)) continue;
      this.emitStatement(stmt);
      this.write('\n');
    }

    const map = this.mapGen.toJSON(options.file, options.sourceFile, options.sourceContent);
    this.mapGen = null;

    return {
      code: this.output,
      map,
    };
  }

  private isElidedStatement(stmt: Statement): boolean {
    if (
      stmt.kind === 'DeclareVar' ||
      stmt.kind === 'DeclareFn' ||
      stmt.kind === 'DeclareStruct' ||
      stmt.kind === 'DeclareModule' ||
      stmt.kind === 'InterfaceDecl' || stmt.kind === 'TypeAlias'
    ) {
      return true;
    }
    if (stmt.kind === 'Export' && (stmt.declaration.kind === 'InterfaceDecl' || stmt.declaration.kind === 'TypeAlias')) {
      return true;
    }
    return false;
  }

  private importSource(stmt: ImportStmt): string {
    if (stmt.isExternal || !(stmt.source.startsWith('./') || stmt.source.startsWith('../'))) {
      return stmt.source;
    }
    // Coincide con la resolución del compilador: solo los módulos
    // CraftScript se convierten de .csc (o sin extensión) a .js.
    const sourcePath = stmt.source.endsWith('.csc') ? stmt.source : stmt.source + '.csc';
    if (this.moduleImports === 'source') {
      // Los bundlers resuelven rutas de archivo, no URLs del JS de salida.
      // El mapa se genera junto a este texto, sin reemplazos posteriores.
      return sourcePath;
    }
    const jsSource = sourcePath.slice(0, -4) + '.js';
    // Los nombres físicos pueden contener espacios, #, ? o %. Los
    // specifiers ESM son URLs; codificar cada segmento.
    return jsSource.split('/').map(segment => encodeURIComponent(segment)).join('/');
  }

  private indent(): string {
    return '  '.repeat(this.indentLevel);
  }

  private write(text: string, pos?: Position): void {
    if (pos && this.mapGen && pos.line >= 1 && pos.column >= 1) {
      this.mapGen.addMapping(this.genLine, this.genCol, pos.line - 1, pos.column - 1);
    }

    this.output += text;

    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') {
        this.genLine++;
        this.genCol = 0;
      } else {
        this.genCol++;
      }
    }
  }

  private emitStatement(stmt: Statement): void {
    switch (stmt.kind) {
      case 'DeclareVar':
      case 'DeclareFn':
      case 'DeclareStruct':
      case 'DeclareModule':
      case 'InterfaceDecl':
      case 'TypeAlias':
        break;

      case 'Import': {
        const runtimeSpecs = stmt.specifiers.filter((s) => !s.isTypeOnly);

        const jsSource = this.importSource(stmt);

        this.write(this.indent());
        // Un import de tipos borra los bindings pero conserva la evaluación
        // del módulo importado en el orden de dependencias de ESM.
        if (runtimeSpecs.length === 0) {
          this.write(`import ${JSON.stringify(jsSource)};`, stmt);
          break;
        }
        this.write('import { ', stmt);
        runtimeSpecs.forEach((s, idx) => {
          if (idx > 0) this.write(', ');
          if (s.imported === s.local) {
            this.write(s.imported, s);
          } else {
            this.write(`${s.imported} as ${s.local}`, s);
          }
        });
        this.write(` } from ${JSON.stringify(jsSource)};`);
        break;
      }

      case 'StructDecl':
        this.emitStructDecl(stmt);
        break;

      case 'Export':
        if (stmt.declaration.kind === 'InterfaceDecl' || stmt.declaration.kind === 'TypeAlias') break;
        this.write(this.indent());
        this.write('export ', stmt);
        if (stmt.declaration.kind === 'StructDecl') {
          this.emitStructDecl(stmt.declaration, false);
        } else {
          this.emitStatementBodyWithoutIndent(stmt.declaration);
        }
        break;

      case 'VarDecl':
      case 'FnDecl':
        this.write(this.indent());
        this.emitStatementBodyWithoutIndent(stmt);
        break;

      case 'DestructureDecl': {
        const kw = stmt.isConst ? 'const' : 'let';
        const optionalKeys = this.objectFields(stmt);
        this.write(`${this.indent()}${kw} `, stmt);
        if (optionalKeys?.some(([, optional]) => optional)) {
          this.write('[');
          stmt.objectProps!.forEach((p, idx) => {
            if (idx > 0) this.write(', ');
            this.write(p.alias, p);
          });
          this.write(']');
        } else if (stmt.patternKind === 'object' && stmt.objectProps) {
          this.write('{ ');
          stmt.objectProps.forEach((p, idx) => {
            if (idx > 0) this.write(', ');
            if (p.property === p.alias) {
              this.write(p.property, p);
            } else {
              this.write(`${p.property}: ${p.alias}`, p);
            }
          });
          this.write(' }');
        } else if (stmt.patternKind === 'array' && stmt.arrayElems) {
          this.write('[');
          stmt.arrayElems.forEach((el, idx) => {
            if (idx > 0) this.write(', ');
            this.write(el.isRest ? `...${el.name}` : el.name, el);
          });
          this.write(']');
        }
        this.write(' = ');
        if (optionalKeys?.some(([, optional]) => optional)) {
          this.write('$craft$objectFields(');
          this.emitExpression(stmt.initializer);
          this.write(`, ${JSON.stringify(optionalKeys)})`);
        } else if (stmt.patternKind === 'array' && stmt.arrayElems) {
          const fixed = stmt.arrayElems.filter(el => !el.isRest).length;
          const rest = stmt.arrayElems.some(el => el.isRest);
          this.write('$craft$destructure(');
          this.emitExpression(stmt.initializer);
          this.write(`, ${fixed}, ${rest})`);
        } else {
          this.emitExpression(stmt.initializer);
        }
        this.write(';');
        break;
      }

      case 'Block':
        this.write(this.indent());
        this.emitBlock(stmt);
        break;

      case 'If':
        this.write(this.indent());
        this.emitIf(stmt);
        break;

      case 'While':
        this.write(this.indent());
        this.write('while (', stmt);
        this.emitExpression(stmt.condition);
        this.write(') ');
        this.emitBlock(stmt.body);
        break;

      case 'For':
        this.write(this.indent());
        this.write('for (', stmt);
        if (stmt.initializer) {
          if (stmt.initializer.kind === 'VarDecl') {
            const kw = stmt.initializer.isConst ? 'const' : 'let';
            this.write(`${kw} ${stmt.initializer.name} = `, stmt.initializer);
            this.emitExpression(stmt.initializer.initializer);
          } else {
            this.emitExpression(stmt.initializer.expression);
          }
        }
        this.write('; ');
        if (stmt.condition) {
          this.emitExpression(stmt.condition);
        }
        this.write('; ');
        if (stmt.increment) {
          this.emitExpression(stmt.increment);
        }
        this.write(') ');
        this.emitBlock(stmt.body);
        break;

      case 'ForIn': {
        const kw = stmt.isConst ? 'const' : 'let';
        this.write(this.indent());
        this.write(`for (${kw} ${stmt.variable} of `, stmt);
        this.write('$craft$iterate(');
        this.emitExpression(stmt.iterable);
        this.write(')) ');
        this.emitBlock(stmt.body);
        break;
      }

      case 'Break':
        this.write(this.indent());
        this.write('break;', stmt);
        break;

      case 'Continue':
        this.write(this.indent());
        this.write('continue;', stmt);
        break;

      case 'Return':
        this.write(this.indent());
        if (!stmt.value) {
          this.write('return;', stmt);
        } else {
          this.write('return ', stmt);
          this.emitExpression(stmt.value);
          this.write(';');
        }
        break;

      case 'Print':
        this.write(this.indent());
        this.write('console.log(', stmt);
        this.emitExpression(stmt.expression);
        this.write(');');
        break;

      case 'ExprStmt':
        this.write(this.indent());
        if (stmt.expression.kind === 'StructLiteral') {
          this.write('(');
          this.emitExpression(stmt.expression);
          this.write(');');
        } else {
          this.emitExpression(stmt.expression);
          this.write(';');
        }
        break;

      case 'MatchStmt':
        this.emitMatchStmt(stmt);
        break;
      
      case 'Throw':
        this.write(this.indent());
        this.write('throw ', stmt);
        this.emitExpression(stmt.expression);
        this.write(';');
        break;

      case 'Try':
        this.write(`${this.indent()}try `, stmt);
        this.emitBlock(stmt.tryBlock);
        if (stmt.catchClause) {
          if (stmt.catchClause.paramName) {
            this.write(` catch (${stmt.catchClause.paramName}) `, stmt.catchClause);
          } else {
            this.write(' catch ', stmt.catchClause);
          }
          this.emitBlock(stmt.catchClause.body);
        }
        if (stmt.finallyBlock) {
          this.write(' finally ');
          this.emitBlock(stmt.finallyBlock);
        }
        break;
    }
  }

  private emitStatementBodyWithoutIndent(stmt: Extract<Statement, { kind: 'VarDecl' | 'FnDecl' }>): void {
    if (stmt.kind === 'VarDecl') {
      const keyword = stmt.isConst ? 'const' : 'let';
      this.write(`${keyword} ${stmt.name} = `, stmt);
      this.emitExpression(stmt.initializer);
      this.write(';');
      return;
    }

    const asyncPrefix = stmt.isAsync ? 'async ' : '';
    this.write(`${asyncPrefix}function ${stmt.name}(`, stmt);
    stmt.params.forEach((p, idx) => {
      if (idx > 0) this.write(', ');
      this.emitParameter(p);
    });
    this.write(') ');
    this.emitBlock(stmt.body, true);
  }

  private emitParameter(param: Param | ArrowParam): void {
    this.write(param.name, param);
    if (param.defaultValue) {
      this.write(' = ');
      const temps = this.collectExpressionTemps(param.defaultValue);
      if (temps.length) {
        // El entorno de parámetros JS se ejecuta ANTES del cuerpo: los
        // temporales de match y ?. deben ser locales a este inicializador.
        // La flecha conserva this y los parámetros anteriores.
        this.write('(() => {\n');
        this.indentLevel++;
        this.emitTempDeclarations(temps);
        this.write(`${this.indent()}return (`);
        this.emitExpression(param.defaultValue);
        this.write(');\n');
        this.indentLevel--;
        this.write(`${this.indent()}})()`);
      } else {
        this.write('(');
        this.emitExpression(param.defaultValue);
        this.write(')');
      }
    } else if (param.optional) {
      this.write(' = null');
    }
  }

  private emitStructDecl(stmt: StructDeclStmt, withIndent = true): void {
    if (withIndent) {
      this.write(this.indent());
    }
    this.write(`class ${stmt.name} {\n`, stmt);
    this.indentLevel++;

    // __proto__ es un nombre de campo ordinario en CraftScript, no un setter
    // de Object.prototype. Una propiedad propia evita invocar ese setter.
    if (stmt.fields.some(field => field.name === '__proto__')) {
      this.write(`${this.indent()}["__proto__"];\n`);
    }
    if (stmt.fields.length > 0) {
      this.write(`${this.indent()}constructor(data) {\n`);
      this.indentLevel++;
      for (const field of stmt.fields) {
        const value = field.optional
          ? `$craft$optionalGet(data, ${JSON.stringify(field.name)})`
          : `data.${field.name}`;
        this.write(`${this.indent()}this.${field.name} = ${value};\n`, field);
      }
      this.indentLevel--;
      this.write(`${this.indent()}}\n`);
    }

    for (const method of stmt.methods) {
      const asyncPrefix = method.isAsync ? 'async ' : '';
      this.write(`${this.indent()}${asyncPrefix}${method.name}(`, method);
      method.params.forEach((p, idx) => {
        if (idx > 0) this.write(', ');
        this.emitParameter(p);
      });
      this.write(') ');
      this.emitBlock(method.body, true);
      this.write('\n');
    }

    this.indentLevel--;
    this.write(`${this.indent()}}`);
  }

  private emitIf(stmt: IfStmt): void {
    this.write('if (', stmt);
    this.emitExpression(stmt.condition);
    this.write(') ');
    this.emitBlock(stmt.thenBranch);

    if (stmt.elseBranch) {
      this.write(' else ');
      if (stmt.elseBranch.kind === 'If') {
        this.emitIf(stmt.elseBranch);
      } else {
        this.emitBlock(stmt.elseBranch);
      }
    }
  }

  private emitBlock(block: BlockStmt, functionScope = false): void {
    const active = block.statements.filter((s) => !this.isElidedStatement(s));
    const temps = functionScope ? this.collectExpressionTemps(block) : [];
    if (active.length === 0 && temps.length === 0) {
      this.write('{}');
      return;
    }

    this.write('{\n');
    this.indentLevel++;
    this.emitTempDeclarations(temps);
    for (const s of active) {
      this.emitStatement(s);
      this.write('\n');
    }
    this.indentLevel--;
    this.write(`${this.indent()}}`);
  }

  private emitExpression(expr: Expression): void {
    switch (expr.kind) {
      case 'Literal':
        if (expr.valueType === 'string') {
          this.write(JSON.stringify(expr.value), expr);
        } else {
          this.write(String(expr.value), expr);
        }
        break;

      case 'Identifier':
        this.write(expr.name, expr);
        break;

      case 'Grouping':
        this.write('(', expr);
        this.emitExpression(expr.expression);
        this.write(')');
        break;

      case 'This':
        this.write('this', expr);
        break;

      case 'StructLiteral':
        this.write(`new ${expr.structName}({ `, expr);
        expr.entries.forEach((entry, idx) => {
          if (idx > 0) this.write(', ');
          if (entry.kind === 'spread') {
            this.write('...', entry);
            const fields = this.spreadFields(expr, entry.expression);
            if (fields) {
              this.write('$craft$recordSpread(');
              this.emitExpression(entry.expression);
              this.write(`, ${JSON.stringify(fields)})`);
            } else {
              this.emitExpression(entry.expression);
            }
          } else {
            this.write(entry.name === "__proto__" ? '["__proto__"]: ' : `${entry.name}: `, entry);
            this.emitExpression(entry.value);
          }
        });
        this.write(' })');
        break;

      case 'ArrayLiteral':
        this.write('[', expr);
        expr.elements.forEach((e, idx) => {
          if (idx > 0) this.write(', ');
          if (e.kind === 'Spread') {
            this.write('...', e);
            this.emitExpression(e.expression);
          } else {
            this.emitExpression(e);
          }
        });
        this.write(']');
        break;

      case 'ArrowFn': {
        const asyncPrefix = expr.isAsync ? 'async ' : '';
        this.write(`${asyncPrefix}(`, expr);
        expr.params.forEach((p, idx) => {
          if (idx > 0) this.write(', ');
          this.emitParameter(p);
        });
        this.write(') => ');
        if (expr.body.kind === 'Block') {
          this.emitBlock(expr.body, true);
        } else {
          const temps = this.collectExpressionTemps(expr.body);
          if (temps.length > 0) {
            // Una flecha de expresión necesita sus propias variables por
            // invocación, incluso si se llama de forma concurrente.
            this.write('{\n');
            this.indentLevel++;
            this.emitTempDeclarations(temps);
            this.write(`${this.indent()}return `);
            this.emitExpression(expr.body);
            this.write(';\n');
            this.indentLevel--;
            this.write(`${this.indent()}}`);
          } else {
            this.write('(');
            this.emitExpression(expr.body);
            this.write(')');
          }
        }
        break;
      }

      case 'OptionalChain':
        this.emitOptionalChain(expr);
        break;

      case 'Index':
        this.emitIndex(expr, false);
        break;

      case 'Member':
        if (this.isOptionalMember(expr)) {
          this.emitOptionalMember(expr, false);
        } else if (expr.object.kind === 'Literal' && expr.object.valueType === 'number') {
          this.write('(');
          this.emitExpression(expr.object);
          this.write(').');
          this.write(expr.property, expr);
        } else {
          this.emitExpression(expr.object);
          this.write('.');
          this.write(expr.property, expr);
        }
        break;

      case 'Assign':
        // La referencia JS se conserva durante el cortocircuito. En slots
        // comprobados solo se ejecuta el setter si el getter devuelve null
        // o undefined; el RHS mantiene su contexto (incluido await).
        this.emitLValue(expr.target);
        this.write(` ${expr.operator} `, expr);
        this.emitExpression(expr.value);
        break;

      case 'Await':
        this.write('await ', expr);
        this.emitExpression(expr.expression);
        break;
        
      case 'Unary':
        if (
          expr.operator === '-' &&
          ((expr.operand.kind === 'Unary' && expr.operand.operator === '-') ||
            (expr.operand.kind === 'Update' && expr.operand.prefix && expr.operand.operator === '--'))
        ) {
          this.write('-(', expr);
          this.emitExpression(expr.operand);
          this.write(')');
        } else {
          this.write(expr.operator, expr);
          this.emitExpression(expr.operand);
        }
        break;

      case 'Conditional':
        // El ternario nativo evalúa la condición una vez y solo una rama.
        // No introducir una IIFE: await, asignaciones y flechas conservan
        // su propio contexto. Agrupar también protege las precedencias JS.
        this.write('(');
        this.emitExpression(expr.condition);
        this.write(' ? (', expr);
        this.emitExpression(expr.whenTrue);
        this.write(') : (', expr.colonPosition);
        this.emitExpression(expr.whenFalse);
        this.write('))');
        break;

      case 'Binary': {
        let op: string = expr.operator;
        if (op === '==') op = '===';
        if (op === '!=') op = '!==';
        // JS implementa directamente el cortocircuito null/undefined,
        // incluida la evaluación única de getters, llamadas y await.
        if (op === '??') this.write('(');
        // Una flecha puede aparecer como operando directo en el AST de
        // CraftScript; JS exige agrupar la flecha completa en ese caso.
        const emitOperand = (operand: Expression) => {
          const grouped = op === '??' && operand.kind === 'ArrowFn';
          if (grouped) this.write('(');
          this.emitExpression(operand);
          if (grouped) this.write(')');
        };
        emitOperand(expr.left);
        this.write(` ${op} `, expr);
        emitOperand(expr.right);
        if (op === '??') this.write(')');
        break;
      }

      case 'Call': {
        const groupedReceiver = this.groupedChainReceiver(expr.callee);
        if (groupedReceiver) {
          this.write('globalThis.Reflect.apply(', expr);
          this.emitExpression(expr.callee);
          this.write(`, ${groupedReceiver}, [`);
          expr.args.forEach((arg, index) => {
            if (index) this.write(', ');
            this.emitExpression(arg);
          });
          this.write('])');
          break;
        }
        // $craft$get devuelve un valor, no una referencia JS. Una llamada
        // directa por índice debe retener el objeto que contenía el callback,
        // igual que la variante opcional; una referencia guardada en una
        // variable, en cambio, continúa siendo una llamada sin receptor.
        let indexed = expr.callee;
        while (indexed.kind === 'Grouping') indexed = indexed.expression;
        if (indexed.kind === 'Index') {
          this.write('$craft$indexCall(', expr);
          this.emitExpression(indexed.object);
          this.write(', ');
          this.emitExpression(indexed.index);
          this.write(')(');
          expr.args.forEach((arg, index) => {
            if (index) this.write(', ');
            this.emitExpression(arg);
          });
          this.write(')');
          break;
        }
        if (expr.callee.kind === 'Member' && this.isArrayMethod(expr)) {
          const method = expr.callee.property;
          if (method === 'pop') {
            this.write('$craft$pop(', expr);
            this.emitExpression(expr.callee.object);
            this.write(')');
            break;
          }
          if (this.isArrayCallback(method)) {
            // Seleccionar el método antes de evaluar el argumento, incluso
            // si un array de JS externo tiene un getter para ese método.
            this.write('$craft$arrayMethod(', expr);
            this.emitExpression(expr.callee.object);
            this.write(`, ${JSON.stringify(method)})(`);
            this.emitExpression(expr.args[0]);
            this.write(')');
            break;
          }
        }
        this.emitExpression(expr.callee);
        this.write('(', expr);
        expr.args.forEach((a, idx) => {
          if (idx > 0) this.write(', ');
          this.emitExpression(a);
        });
        this.write(')');
        break;
      }

      case 'MatchExpr':
        this.emitMatchExpr(expr);
        break;

      case 'TemplateLiteral': {
        this.write('`', expr);
        for (const part of expr.parts) {
          if (part.kind === 'text') {
            const escaped = part.value
              .replace(/\\/g, '\\\\')
              .replace(/`/g, '\\`')
              .replace(/\$\{/g, '\\${')
              .replace(/\r/g, '\\r')
              .replace(/\n/g, '\\n')
              .replace(/\t/g, '\\t');
            this.write(escaped);
          } else {
            this.write('${', part.expression);
            this.emitExpression(part.expression);
            this.write('}');
          }
        }
        this.write('`');
        break;
      }

      case 'Update':
        if (expr.prefix) {
          this.write(expr.operator, expr);
          this.emitLValue(expr.target);
        } else {
          this.emitLValue(expr.target);
          this.write(expr.operator, expr);
        }
        break;
    }
  }


  // Una cadena agrupada puede producir una referencia a un campo función.
  // El paréntesis termina el cortocircuito, pero conserva el receptor.
  private groupedChainReceiver(expr: Expression): string | undefined {
    if (expr.kind !== 'Grouping') return undefined;
    let inner = expr.expression;
    while (inner.kind === 'Grouping') inner = inner.expression;
    if (inner.kind === 'OptionalChain' &&
        (inner.expression.kind === 'Member' || inner.expression.kind === 'Index')) {
      return this.chainTemps.get(inner)![1];
    }
    return undefined;
  }

  // Un temporal por valor y otro por receptor preservan el orden, la
  // identidad de this y la evaluación única sin envolver await en una IIFE.
  private emitOptionalChain(expr: OptionalChainExpr): void {
    type Segment = Extract<Expression, { kind: 'Member' | 'Index' | 'Call' }>;
    const [value, receiver] = this.chainTemps.get(expr)!;
    const steps: Segment[] = [];
    let base = expr.expression;
    while (base.kind === 'Member' || base.kind === 'Index' || base.kind === 'Call') {
      steps.unshift(base);
      base = base.kind === 'Call' ? base.callee : base.object;
    }
    // Los paréntesis detienen el cortocircuito. Una referencia a miembro
    // entre paréntesis conserva su receptor cuando se invoca.
    let groupedReceiver: string | undefined;
    if (steps[0]?.kind === 'Call' && base.kind === 'Grouping') {
      let inner: Expression = base.expression;
      while (inner.kind === 'Grouping') inner = inner.expression;
      if (inner.kind === 'Member' || inner.kind === 'Index') {
        steps.unshift(inner);
        base = inner.object;
      } else {
        groupedReceiver = this.groupedChainReceiver(base);
      }
    }
    this.write(`(${value} = (`, expr);
    this.emitExpression(base);
    this.write('), ');
    if (groupedReceiver) this.write(`${receiver} = ${groupedReceiver}, `);
    const emitStep = (i: number): void => {
      const step = steps[i];
      if (!step) {
        this.write(value);
        return;
      }
      this.write('(');
      if (step.optional) this.write(`${value} == null ? null : (`, step);
      if (step.kind === 'Member') {
        this.write(`${receiver} = ${value}, ${value} = `);
        if (this.isOptionalMember(step)) {
          this.write(`$craft$optionalGet(${receiver}, ${JSON.stringify(step.property)})`, step);
        } else {
          this.write(`${receiver}[${JSON.stringify(step.property)}]`, step);
        }
      } else if (step.kind === 'Index') {
        this.write(`${receiver} = ${value}, ${value} = $craft$get(${receiver}, `, step);
        this.emitExpression(step.index);
        this.write(')');
      } else {
        const previous = steps[i - 1];
        const bound = previous?.kind === 'Member' || previous?.kind === 'Index' || (i === 0 && !!groupedReceiver);
        this.write(`${value} = `, step);
        if (step.callee.kind === 'Member' && this.isArrayMethod(step) && step.callee.property === 'pop') {
          this.write(`$craft$pop(${receiver}, ${value})`);
        } else if (step.callee.kind === 'Member' && this.isArrayMethod(step) && this.isArrayCallback(step.callee.property)) {
          this.write(`$craft$arrayCall(${receiver}, ${JSON.stringify(step.callee.property)}, `);
          this.emitExpression(step.args[0]);
          this.write(`, ${value})`);
        } else {
          this.write(`globalThis.Reflect.apply(${value}, ${bound ? receiver : 'void 0'}, [`);
          step.args.forEach((arg, index) => {
            if (index) this.write(', ');
            this.emitExpression(arg);
          });
          this.write('])');
        }
      }
      this.write(', ');
      emitStep(i + 1);
      if (step.optional) this.write(')');
      this.write(')');
    };
    emitStep(0);
    this.write(')');
  }

  private isArrayMethod(expr: Extract<Expression, { kind: 'Call' }>): boolean {
    if (expr.callee.kind !== 'Member') return false;
    const raw = this.nodeTypes.get(expr.callee.object);
    const type = raw && expr.callee.optional ? removeNull(raw) : raw;
    return !!type && (type.kind === 'array' || !!tupleAlternatives(type));
  }

  private isArrayCallback(method: string): boolean {
    return ['forEach', 'map', 'filter', 'find', 'some', 'every'].includes(method);
  }

  private needsArrayRuntime(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const obj = node as Record<string, unknown>;
    if (obj.kind === 'Index' || obj.kind === 'ForIn' ||
        (obj.kind === 'DestructureDecl' && obj.patternKind === 'array')) return true;
    if (obj.kind === 'Call') {
      const call = node as Extract<Expression, { kind: 'Call' }>;
      if (call.callee.kind === 'Member' && this.isArrayMethod(call) &&
          (call.callee.property === 'pop' || this.isArrayCallback(call.callee.property))) return true;
    }
    return Object.values(obj).some(child => this.needsArrayRuntime(child));
  }

  private emitIndex(expr: Extract<Expression, { kind: 'Index' }>, lvalue: boolean): void {
    this.write(lvalue ? '$craft$slot(' : '$craft$get(', expr);
    this.emitExpression(expr.object);
    this.write(', ');
    this.emitExpression(expr.index);
    this.write(lvalue ? ').value' : ')');
  }

  private emitLValue(expr: Expression): void {
    if (expr.kind === 'Index') this.emitIndex(expr, true);
    else if (expr.kind === 'Member' && this.isOptionalMember(expr)) this.emitOptionalMember(expr, true);
    else this.emitExpression(expr);
  }

  private isOptionalMember(expr: Extract<Expression, { kind: 'Member' }>): boolean {
    const raw = this.nodeTypes.get(expr.object);
    const type = raw && expr.optional ? removeNull(raw) : raw;
    return !!type && isRecordType(type) && isOptionalField(type, expr.property);
  }

  private objectFields(stmt: DestructureDeclStmt): Array<[string, boolean]> | undefined {
    if (stmt.patternKind !== 'object') return undefined;
    const type = this.declarationTypes.get(stmt) ?? this.nodeTypes.get(stmt.initializer);
    if (!type || !isRecordType(type)) return undefined;
    return stmt.objectProps?.map(p => [p.property, isOptionalField(type, p.property)]);
  }

  private spreadFields(expr: Extract<Expression, { kind: 'StructLiteral' }>, source: Expression): Array<[string, boolean]> | undefined {
    const target = this.nodeTypes.get(expr);
    const origin = this.nodeTypes.get(source);
    if (!target || !origin || !isRecordType(target) || !isRecordType(origin)) return undefined;
    // Un interface puede ocultar otros campos del objeto real. No se pueden
    // introducir por spread propiedades que el checker no ha comprobado.
    return [...origin.fields.keys()].filter(k => target.fields.has(k))
      .map(k => [k, isOptionalField(origin, k)]);
  }

  private needsOptionalRuntime(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const obj = node as Record<string, unknown>;
    if (obj.kind === 'StructDecl' && (node as StructDeclStmt).fields.some(f => f.optional)) return true;
    if (obj.kind === 'Member' && this.isOptionalMember(node as Extract<Expression, { kind: 'Member' }>)) return true;
    if (obj.kind === 'DestructureDecl' && this.objectFields(node as DestructureDeclStmt)?.some(([, optional]) => optional)) return true;
    if (obj.kind === 'StructLiteral') {
      const expr = node as Extract<Expression, { kind: 'StructLiteral' }>;
      if (expr.entries.some(entry => entry.kind === 'spread' && this.spreadFields(expr, entry.expression))) return true;
    }
    return Object.values(obj).some(child => this.needsOptionalRuntime(child));
  }

  private emitOptionalMember(expr: Extract<Expression, { kind: 'Member' }>, lvalue: boolean): void {
    this.write(lvalue ? '$craft$optionalSlot(' : '$craft$optionalGet(', expr);
    this.emitExpression(expr.object);
    this.write(`, ${JSON.stringify(expr.property)}`);
    this.write(lvalue ? ').value' : ')');
  }

  private emitOptionalRuntime(): void {
    // Solo los campos propios cuentan como presentes; undefined de JavaScript
    // se convierte a null. No se invocan setters de prototipos al crear campos.
    this.write(`function $craft$optionalGet(o, k) {
  return globalThis.Object.hasOwn(o, k) ? o[k] ?? null : null;
}
function $craft$optionalSlot(o, k) {
  return {
    get value() { return $craft$optionalGet(o, k); },
    set value(v) {
      if (globalThis.Object.hasOwn(o, k)) o[k] = v;
      else globalThis.Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
    }
  };
}
function $craft$objectFields(o, fields) {
  return fields.map(([k, optional]) => optional ? $craft$optionalGet(o, k) : o[k]);
}
function $craft$recordSpread(o, fields) {
  const result = globalThis.Object.create(null);
  for (const [k, optional] of fields) {
    // Una ausencia real no sobrescribe un valor anterior; undefined propio
    // representa null. Los campos obligatorios pueden ser no enumerables.
    if (!optional || globalThis.Object.hasOwn(o, k)) result[k] = optional ? $craft$optionalGet(o, k) : o[k];
  }
  return result;
}

`);
  }

  private emitArrayRuntime(): void {
    // Solo se emite en módulos que utilizan estas operaciones. Los nombres
    // con '$' no pueden colisionar con los identificadores de CraftScript.
    this.write(`function $craft$assertIndex(a, i) {
  if (!globalThis.Array.isArray(a) || !globalThis.Number.isInteger(i) ||
      i < 0 || i >= a.length || !globalThis.Object.hasOwn(a, i)) {
    throw new globalThis.RangeError('CraftScript: índice de arreglo fuera de rango o sin elemento: ' + i);
  }
}
function $craft$value(value) {
  if (value === void 0) {
    throw new globalThis.RangeError('CraftScript: elemento de arreglo ausente');
  }
  return value;
}
function $craft$get(a, i) {
  $craft$assertIndex(a, i);
  return $craft$value(a[i]);
}
function $craft$indexCall(a, i) {
  const selected = $craft$get(a, i);
  // Selección e índice se comprueban antes de los argumentos, que siguen
  // evaluándose en su contexto original (también await).
  return (...args) => globalThis.Reflect.apply(selected, a, args);
}
function $craft$slot(a, i) {
  $craft$assertIndex(a, i);
  // Mantiene objeto e índice evaluados una vez, el orden del RHS y el valor
  // devuelto por asignaciones compuestas y ++/--. El RHS puede vaciar el array.
  return {
    get value() { return $craft$get(a, i); },
    set value(v) { $craft$assertIndex(a, i); a[i] = $craft$value(v); }
  };
}
function $craft$pop(a, selected) {
  // Distinguir selección omitida de undefined explícito en una cadena.
  if (arguments.length === 1) selected = a.pop;
  const value = $craft$get(a, a.length - 1);
  globalThis.Reflect.apply(selected, a, []);
  return value;
}
function $craft$destructure(a, count, rest) {
  const values = [];
  const end = rest && a.length > count ? a.length : count;
  for (let i = 0; i < end; i++) values.push($craft$get(a, i));
  return values;
}
function* $craft$iterate(a) {
  for (let i = 0; i < a.length; i++) yield $craft$get(a, i);
}
function $craft$arrayMethod(a, method) {
  const selected = a[method];
  return callback => $craft$arrayCall(a, method, callback, selected);
}
function $craft$arrayCall(a, method, callback, selected) {
  const result = globalThis.Reflect.apply(selected, a, [value => callback($craft$value(value))]);
  // map puede crear huecos si un callback elimina elementos pendientes.
  // Nunca se devuelve un T[] disperso creado por esa operación.
  if (method === 'map') {
    for (let i = 0; i < result.length; i++) $craft$get(result, i);
  }
  return method === 'find' ? result ?? null : result;
}

`);
  }

  private emitMatchCondition(tempVar: string, patterns: MatchPattern[]): void {
    patterns.forEach((p, idx) => {
      if (idx > 0) this.write(' || ');
      if (p.kind === 'LiteralPattern') {
        const valStr = p.valueType === 'string' ? JSON.stringify(p.value) : String(p.value);
        this.write(`${tempVar} === ${valStr}`, p);
      }
    });
  }

  private emitMatchStmt(stmt: MatchStmt): void {
    const tempVar = this.nextTemp();
    this.write(`${this.indent()}{\n`, stmt);
    this.indentLevel++;

    this.write(`${this.indent()}const ${tempVar} = `, stmt);
    this.emitExpression(stmt.subject);
    this.write(';\n');

    stmt.arms.forEach((arm, idx) => {
      const isWildcard = arm.patterns[0]?.kind === 'WildcardPattern';

      if (idx === 0 && isWildcard) {
        this.write(this.indent());
      } else if (idx === 0) {
        this.write(`${this.indent()}if (`, arm);
        this.emitMatchCondition(tempVar, arm.patterns);
        this.write(') ');
      } else if (isWildcard) {
        this.write(' else ');
      } else {
        this.write(' else if (', arm);
        this.emitMatchCondition(tempVar, arm.patterns);
        this.write(') ');
      }

      if (arm.body.kind === 'Block') {
        this.emitBlock(arm.body);
      } else if (idx === 0 && isWildcard) {
        // Caso único '_', bloque limpio
        this.write('{\n');
        this.indentLevel++;
        this.emitStatement(arm.body);
        this.write('\n');
        this.indentLevel--;
        this.write(`${this.indent()}}`);
      } else {
        this.write('{\n');
        this.indentLevel++;
        this.emitStatement(arm.body);
        this.write('\n');
        this.indentLevel--;
        this.write(`${this.indent()}}`);
      }
    });

    this.write('\n');
    this.indentLevel--;
    this.write(`${this.indent()}}`);
  }

  // '$' no pertenece al alfabeto de identificadores CraftScript. Ningún
  // nombre del usuario (incluidas importaciones) puede capturar estos nombres.
  private nextTemp(): string {
    return `$craft$match${this.tempCounter++}`;
  }

  private collectExpressionTemps(root: unknown): string[] {
    const names: string[] = [];
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      // Las funciones anidadas y métodos tienen un ámbito independiente.
      if (obj.kind === 'FnDecl' || obj.kind === 'ArrowFn' || obj.kind === 'StructDecl') return;
      if (obj.kind === 'OptionalChain') {
        const pair: [string, string] = [this.nextTemp(), this.nextTemp()];
        this.chainTemps.set(node as OptionalChainExpr, pair);
        names.push(...pair);
      }
      if (obj.kind === 'MatchExpr') {
        const name = this.nextTemp();
        this.matchTemps.set(node as MatchExpr, name);
        names.push(name);
      }
      for (const child of Object.values(obj)) visit(child);
    };
    visit(root);
    return names;
  }

  private emitTempDeclarations(names: string[]): void {
    if (names.length > 0) this.write(`${this.indent()}let ${names.join(', ')};\n`);
  }

  private emitMatchExpr(expr: MatchExpr): void {
    const tempVar = this.matchTemps.get(expr)!;
    // Evaluar el sujeto una sola vez; los condicionales solo evalúan la rama
    // elegida. No usamos una IIFE: await conserva su contexto y un resultado
    // Promise no se desenvuelve accidentalmente por una función async auxiliar.
    this.write(`(${tempVar} = (`, expr);
    this.emitExpression(expr.subject);
    this.write('), ');
    let hasWildcard = false;
    for (const arm of expr.arms) {
      if (arm.patterns[0]?.kind === 'WildcardPattern') {
        hasWildcard = true;
      } else {
        this.write('(');
        this.emitMatchCondition(tempVar, arm.patterns);
        this.write(') ? ');
      }
      this.write('(');
      this.emitExpression(arm.value);
      this.write(')');
      if (!hasWildcard) this.write(' : ');
    }
    // El checker exige exhaustividad. El fallback solo puede alcanzarse si
    // JS externo incumple los tipos, igual que el retorno implícito anterior.
    if (!hasWildcard) this.write('void 0');
    this.write(')');
  }
}
