import { basename, extname, resolve } from 'node:path';
import type {
  EcmaArray, EcmaArrayPattern, EcmaBlock, EcmaClassElement, EcmaClassExpression,
  EcmaDefaultClassDeclaration, EcmaDefaultFunctionDeclaration, EcmaExpression,
  EcmaFunctionExpression, EcmaIdentifier, EcmaImportAttribute, EcmaImportDeclaration,
  EcmaModuleName, EcmaNode, EcmaObject, EcmaObjectPattern, EcmaParameter,
  EcmaPatternElement, EcmaProgram, EcmaRange, EcmaRestElement, EcmaSpread,
  EcmaStatement, EcmaStringLiteral, EcmaTemplate, EcmaVariableDeclaration,
} from '../parser/ecmascript-ast.js';
import { namespaceHasValue, namespaceStatements, planNamespaces, type NamespaceAnalysis } from '../parser/typescript-namespaces.js';
import type { TsNamespaceDeclaration, TsEnumDeclaration, TsImportEqualsDeclaration } from '../parser/typescript-ast.js';
import { validateEcmaEarlyErrors } from '../parser/ecmascript-early-errors.js';
import { enumMemberName, type EnumPlan } from '../parser/typescript-enums.js';
import { constructorInitialization } from '../parser/typescript-runtime.js';
import { parseEcmaSource, parseTypeScriptSource } from '../parser/ecmascript-parser.js';
import { CraftError } from '../utils/errors.js';
import { resolveCompatibleProgram } from '../binder/compatible-resolver.js';
import type { CompatibleResolution } from '../binder/reference-model.js';
import { validateEcmaTarget, type EcmaTarget } from './ecmascript-target.js';
import { SourceMapGenerator, type RawSourceMap } from './sourcemap.js';

/** La salida es ESM. outputFile solo determina el nombre del archivo
 * generado en el mapa (por defecto, el nombre de entrada + .mjs). */
export interface EcmaEmitOptions {
  outputFile?: string;
  /** Destino explícito; por defecto se conserva la emisión moderna histórica. */
  target?: EcmaTarget;
  /** Transformación explícita de specifiers literales, antes de generar
   * sus mapas. undefined conserva exactamente la grafía de entrada. */
  rewriteModuleSpecifier?: (source: EcmaStringLiteral, kind: 'static' | 'dynamic', hasOptions: boolean) => string | undefined;
}

export interface EcmaEmitResult {
  filePath: string;
  code: string;
  map: RawSourceMap;
}

export interface EcmaSourceEmission extends EcmaEmitResult {
  ast: EcmaProgram;
}

/**
 * Emisor estructural del AST ECMAScript. Por defecto no reescribe
 * operadores: las agrupaciones ParenthesizedExpression del parser son
 * parte del contrato de precedencia, incluidos los límites de las cadenas
 * opcionales. Se emite sintaxis ESM moderna, conservando specifiers salvo
 * transformación literal explícita.
 *
 * El consumidor directo proporciona un AST del parser y el texto de
 * origen correspondiente. La transformación de árboles arbitrarios,
 * resolución de módulos y checker no son parte de esta API. Los targets
 * explícitos transforman únicamente formas seguras y rechazan las demás
 * construcciones posteriores conocidas. No se lee/escribe el sistema de archivos.
 */
/** Declaraciones exclusivamente sintácticas: no crean valores ni
 * solicitudes ESM. Mantener la barrera de directivas al borrarlas. */
function erasedStatement(node: EcmaStatement): boolean {
  return node.kind === 'TsTypeAliasDeclaration' || node.kind === 'TsInterfaceDeclaration' ||
    (node.kind === 'TsEnumDeclaration' && node.ambient) ||
    node.kind === 'TsAmbientModuleDeclaration' || node.kind==='TsExportAssignment' ||
    (node.kind==='TsImportEqualsDeclaration' && (node.ambient||node.typeOnly)) || (node.kind === 'TsNamespaceDeclaration' && !namespaceHasValue(node)) ||
    node.kind === 'TsFunctionOverloadDeclaration' || node.kind === 'TsAmbientVariableDeclaration' || node.kind === 'TsAmbientFunctionDeclaration' || node.kind === 'TsAmbientClassDeclaration' ||
    ((node.kind === 'ImportDeclaration' || node.kind === 'ExportNamedDeclaration' || node.kind === 'ExportAllDeclaration') && !!node.typeOnly);
}

function erasedClassElement(node: EcmaClassElement): boolean {
  return node.kind === 'TsClassPropertySignature' || node.kind === 'TsClassMethodSignature' || node.kind === 'TsClassMethodOverload';
}

class EcmaEmitter {
  private readonly chunks: string[] = [];
  private readonly mapping = new SourceMapGenerator();
  private generatedLine = 0;
  private generatedColumn = 0;
  private indent = 0;
  private program!: EcmaProgram;
  private functionDepth = 0;
  private targetResolution?: CompatibleResolution;
  private namespaceAnalysis?: NamespaceAnalysis;
  private namespaceAlias?: string;
  private enumPlans?: ReadonlyMap<TsEnumDeclaration,EnumPlan>;
  private enumReferenceContext?: { name: string; references: ReadonlySet<EcmaIdentifier> };
  // La inserción pertenece a una lista concreta del AST; las clases y
  // funciones anidadas no heredan las asignaciones del constructor.
  private readonly constructorAssignments = new Map<readonly EcmaStatement[], { index: number; names: EcmaIdentifier[] }>();

  constructor(private readonly filePath: string, private readonly options: EcmaEmitOptions) {}

  emit(program: EcmaProgram, source: string, options: EcmaEmitOptions): EcmaEmitResult {
    if (program.kind !== 'Program' || program.sourceType !== 'module') {
      this.fail(program, 'Se esperaba un AST de módulo ECMAScript');
    }
    validateEcmaTarget(options.target);
    this.program = program;
    this.statements(program.body);
    const output = options.outputFile ?? basename(this.filePath, extname(this.filePath)) + '.mjs';
    return {
      filePath: this.filePath,
      code: this.chunks.join(''),
      map: this.mapping.toJSON(basename(output), this.filePath, source),
    };
  }

  private fail(at: EcmaRange, message: string): never {
    const error = new CraftError('Codegen', message, at.line, at.column);
    error.filePath = this.filePath;
    throw error;
  }

  /** No fingir un downlevel cuando no existe transformación fiel. */
  private requiresTarget(at: EcmaRange, minimum: 2021 | 2022 | 2024, feature: string): void {
    const target = this.options.target;
    if (target !== undefined && Number(target.slice(2)) < minimum) {
      this.fail(at, feature + ': requiere ES' + minimum + '; target ' + target + ' sin transformación disponible');
    }
  }

  private functionBody(emit: () => void): void {
    this.functionDepth++;
    try { emit(); } finally { this.functionDepth--; }
  }

  /** La referencia de una variable léxica de ESM permanece estable entre
   * la lectura y la eventual escritura. No duplicar receptores/índices,
   * accesores globales, alias ni propiedades vivas de namespaces. */
  private canLowerLogicalAssignment(node: EcmaExpression): boolean {
    if (node.kind !== 'Identifier' || this.namespaceAlias || this.namespaceAnalysis?.references.has(node)) return false;
    const resolution = this.targetResolution ??= resolveCompatibleProgram(this.program, this.filePath);
    const ref = resolution.referenceOf(node);
    if (!ref || ref.status !== 'resolved' || ref.symbolId === null || ref.matchedSpace !== 'value' ||
        ref.path.length !== 1 || ref.declarationIndices.length !== 1) return false;
    const declaration = resolution.symbols[ref.symbolId].declarations[ref.declarationIndices[0]];
    return !declaration.ambient && !declaration.alias &&
      ['let','const','var','parameter','catch-parameter'].includes(declaration.kind);
  }

  /** Exhaustividad estática y fallo localizado ante un nodo desconocido
   * pasado por un consumidor JavaScript de la API. */
  private unsupported(node: never): never {
    const unknownNode = node as EcmaNode;
    return this.fail(unknownNode, 'Nodo ECMAScript no admitido por el emisor: ' + unknownNode.kind);
  }

  private write(text: string): void {
    this.chunks.push(text);
    // El AST y los mapas usan unidades UTF-16. CRLF representa un solo
    // terminador, incluso en los literales/plantillas multilínea.
    const breaks = /\r\n|[\r\n\u2028\u2029]/g;
    let last = 0;
    for (const match of text.matchAll(breaks)) {
      this.generatedLine++;
      last = match.index! + match[0].length;
    }
    this.generatedColumn = last ? text.length - last : this.generatedColumn + text.length;
  }

  private mark(node: EcmaRange): void {
    this.mapping.addMapping(this.generatedLine, this.generatedColumn, node.line - 1, node.column - 1);
  }

  private lineIndent(): void { this.write('  '.repeat(this.indent)); }

  private separated<T>(items: readonly T[], emit: (item: T) => void, separator = ', '): void {
    items.forEach((item, index) => {
      if (index) this.write(separator);
      emit(item);
    });
  }

  private isErased(node: EcmaStatement): boolean {
    return erasedStatement(node) || (!!this.namespaceAlias && node.kind==='ExportNamedDeclaration' &&
      node.declaration?.kind==='VariableDeclaration' && node.declaration.declarations.every(d=>!d.init));
  }

  private statements(nodes: readonly EcmaStatement[]): void {
    // Borrar declaraciones exclusivamente de tipo, sin introducir líneas
    // ni mappings ficticios. Si una declaración de tipo rompía el prólogo de directivas,
    // borrarla no debe convertir el siguiente literal en directiva
    // ("use strict" con parámetros no simples produciría JS inválido).
    let prologue = true, erasedBarrier = false;
    const insertion = this.constructorAssignments.get(nodes);
    const emitAssignments = () => {
      for (const name of insertion!.names) {
        this.lineIndent();
        this.write('this.');
        this.name(name);
        this.write(' = ');
        this.name(name);
        this.write(';\n');
      }
      prologue = false;
    };
    for (let index = 0; index < nodes.length; index++) {
      if (insertion?.index === index) emitAssignments();
      const node = nodes[index];
      if (this.isErased(node)) {
        erasedBarrier ||= prologue;
        continue;
      }
      const stringStatement = node.kind === 'ExpressionStatement' &&
        node.expression.kind === 'Literal' && node.expression.literalKind === 'string';
      const preventDirective = prologue && erasedBarrier && stringStatement;
      this.lineIndent();
      this.statement(node, preventDirective);
      this.write('\n');
      if (!stringStatement || preventDirective) prologue = false;
    }
    if (insertion?.index === nodes.length) emitAssignments();
  }

  private body(nodes: readonly EcmaStatement[]): void {
    this.write('{');
    if (this.constructorAssignments.has(nodes) || nodes.some(node => !this.isErased(node))) {
      this.write('\n');
      this.indent++;
      this.statements(nodes);
      this.indent--;
      this.lineIndent();
    }
    this.write('}');
  }

  private block(node: EcmaBlock): void {
    this.mark(node);
    this.body(node.body);
  }

  private name(node: EcmaIdentifier): void {
    this.mark(node);
    this.write(node.raw);
  }

  private moduleName(node: EcmaModuleName): void {
    this.mark(node);
    if (node.kind === 'Literal') this.requiresTarget(node, 2022, 'El nombre de módulo entre comillas');
    this.write(node.raw);
  }

  private moduleSpecifier(node: EcmaStringLiteral, kind: 'static' | 'dynamic', hasOptions: boolean): void {
    this.mark(node);
    const rewritten = this.options.rewriteModuleSpecifier?.(node, kind, hasOptions);
    this.write(rewritten === undefined || rewritten === node.value ? node.raw : JSON.stringify(rewritten));
  }

  private attributes(nodes: EcmaImportAttribute[]): void {
    // Una lista vacía y la ausencia de atributos significan lo mismo.
    if (!nodes.length) return;
    this.requiresTarget(nodes[0], 2024, 'Los atributos de importación');
    this.write(' with { ');
    this.separated(nodes, node => {
      this.mark(node);
      this.moduleName(node.key);
      this.write(': ');
      this.moduleName(node.value);
    });
    this.write(' }');
  }

  private staticImport(node: EcmaImportDeclaration): void {
    this.write('import ');
    const specifiers = node.specifiers.filter(s => !s.typeOnly);
    const defaultBinding = specifiers.find(specifier => specifier.kind === 'ImportDefaultSpecifier');
    const namespace = specifiers.find(specifier => specifier.kind === 'ImportNamespaceSpecifier');
    const named = specifiers.filter(specifier => specifier.kind === 'ImportSpecifier');
    if (defaultBinding) this.name(defaultBinding.local);
    if (namespace) {
      if (defaultBinding) this.write(', ');
      this.write('* as ');
      this.name(namespace.local);
    } else if (named.length) {
      if (defaultBinding) this.write(', ');
      this.write('{ ');
      this.separated(named, specifier => {
        this.mark(specifier);
        this.moduleName(specifier.imported);
        if (specifier.imported.kind !== 'Identifier' || specifier.imported.raw !== specifier.local.raw) {
          this.write(' as ');
          this.name(specifier.local);
        }
      });
      this.write(' }');
    }
    // verbatimModuleSyntax: una lista inline que queda vacía conserva
    // la solicitud de módulo y sus efectos; import type no llega aquí.
    if (!specifiers.length && node.specifiers.length) this.write('{}');
    if (node.specifiers.length) this.write(' from ');
    this.moduleSpecifier(node.source, 'static', node.attributes.length > 0);
    this.attributes(node.attributes);
    this.write(';');
  }

  private variable(node: EcmaVariableDeclaration): void {
    this.mark(node);
    this.write(node.declarationKind + ' ');
    this.separated(node.declarations, declaration => {
      this.mark(declaration);
      this.pattern(declaration.id);
      if (declaration.init) {
        this.write(' = ');
        this.expression(declaration.init);
      }
    });
  }

  private params(params: EcmaParameter[]): void {
    this.write('(');
    this.separated(params, param => this.pattern(param));
    this.write(')');
  }

  private function(node: EcmaDefaultFunctionDeclaration | EcmaFunctionExpression): void {
    this.mark(node);
    if (node.async) this.write('async ');
    this.write(node.generator ? 'function*' : 'function');
    if (node.id) {
      this.write(' ');
      this.name(node.id);
    }
    this.params(node.params);
    this.write(' ');
    this.functionBody(() => this.block(node.body));
  }

  private propertyKey(key: EcmaExpression, computed: boolean): void {
    if (computed) this.write('[');
    if (!computed && key.kind==='Identifier') this.name(key);
    else this.expression(key);
    if (computed) this.write(']');
  }

  private method(key: EcmaExpression, computed: boolean, kind: 'constructor' | 'method' | 'get' | 'set',
    value: EcmaFunctionExpression): void {
    if (kind === 'get' || kind === 'set') this.write(kind + ' ');
    if (value.async) this.write('async ');
    if (value.generator) this.write('*');
    this.propertyKey(key, computed);
    this.params(value.params);
    this.write(' ');
    this.functionBody(() => this.block(value.body));
  }

  private propertyParameterNames(params: EcmaParameter[]): EcmaIdentifier[] {
    return params.flatMap(param => {
      if (!param.parameterProperty) return [];
      const id = param.kind === 'AssignmentPattern' ? param.left : param;
      if (id.kind !== 'Identifier') return this.fail(param, 'Una propiedad de parámetro requiere un identificador');
      return [id];
    });
  }

  private classElement(node: EcmaClassElement, derived: boolean): void {
    this.mark(node);
    switch (node.kind) {
      case 'TsClassPropertySignature':
      case 'TsClassMethodSignature':
      case 'TsClassMethodOverload': return;
      case 'StaticBlock':
        this.requiresTarget(node, 2022, 'El bloque estático de clase');
        this.write('static ');
        this.body(node.body);
        return;
      case 'MethodDefinition':
        if (node.static) this.write('static ');
        if (node.methodKind === 'constructor') {
          const names = this.propertyParameterNames(node.value.params);
          if (names.length) {
            const insertion = constructorInitialization(node.value.body, derived);
            if (!insertion) this.fail(node, 'No se encontró una llamada super() directa para las propiedades de parámetro');
            this.constructorAssignments.set(insertion.block.body, { index: insertion.index, names });
            try { this.method(node.key, node.computed, node.methodKind, node.value); }
            finally { this.constructorAssignments.delete(insertion.block.body); }
            return;
          }
        }
        this.method(node.key, node.computed, node.methodKind, node.value);
        return;
      case 'PropertyDefinition':
        this.requiresTarget(node, 2022, 'El campo de clase');
        if (node.static) this.write('static ');
        this.propertyKey(node.key, node.computed);
        if (node.value) {
          this.write(' = ');
          this.expression(node.value);
        }
        // El campo termina explícitamente, incluso si el scanner
        // detectó ASI. No confundir un campo con el siguiente método.
        this.write(';');
        return;
      default: return this.unsupported(node);
    }
  }

  private klass(node: EcmaDefaultClassDeclaration | EcmaClassExpression): void {
    this.mark(node);
    this.write('class');
    if (node.id) {
      this.write(' ');
      this.name(node.id);
    }
    if (node.superClass) {
      this.write(' extends ');
      this.expression(node.superClass);
    }
    this.write(' ');
    this.mark(node.body);
    this.write('{');
    if (node.body.body.some(member => !erasedClassElement(member))) {
      this.write('\n');
      this.indent++;
      // Con campos nativos (target ES2022), TypeScript define primero los
      // campos de parámetros, antes de los demás inicializadores de instancia.
      // No usar solo this.x = x: invocaría setters heredados.
      for (const member of node.body.body) {
        if (member.kind !== 'MethodDefinition' || member.methodKind !== 'constructor') continue;
        for (const name of this.propertyParameterNames(member.value.params)) {
          this.requiresTarget(name, 2022, 'La propiedad de parámetro con semántica de campo');
          this.lineIndent();
          this.name(name);
          this.write(';\n');
        }
      }
      for (const member of node.body.body) {
        if (erasedClassElement(member)) continue;
        this.lineIndent();
        this.classElement(member, node.superClass !== null);
        this.write('\n');
      }
      this.indent--;
      this.lineIndent();
    }
    this.write('}');
  }

  /** TypeScript usa un objeto ordinario y un IIFE por declaración.
   * Las fusiones reutilizan el binding sin repetirlo. La asignación
   * inversa se crea solo para números/valores calculados numéricos. */
  private enumDeclaration(node: TsEnumDeclaration): void {
    // Solo los programas con enum ordinarios necesitan recalcular el plan
    // al emitir. El AST es portable e inmutable; no hay caché oculta.
    this.enumPlans ??= validateEcmaEarlyErrors(this.program,(at,message)=>this.fail(at,message),true);
    const plan=this.enumPlans.get(node);
    if (!plan || node.ambient) this.fail(node,'No se encontró el plan de una enumeración con valor');
    if (plan.emitBinding) {
      if (node.exported && !this.namespaceAlias) this.write('export ');
      this.write(plan.topLevel?'var ':'let ');
      this.name(node.id);
      this.write(';\n');
      this.lineIndent();
    }
    const raw=node.id.raw;
    this.write('(function(');
    this.name(node.id);
    this.write(') {');
    if (plan.members.length) {
      this.write('\n');
      this.indent++;
      for (const {member,constant,references} of plan.members) {
        this.lineIndent();
        this.mark(member);
        const key=JSON.stringify(enumMemberName(member));
        const reverse=typeof constant!=='string';
        if (reverse) this.write(raw+'[');
        this.write(raw+'[');
        this.mark(member.key);
        this.write(key+'] = ');
        if (constant!==undefined) {
          this.mark(member.initializer??member.key);
          // Usar el mismo espaciado unario que el emisor ECMAScript
          // para que la salida pueda reemitirse sin cambios.
          const encoded=typeof constant==='number'?String(constant):JSON.stringify(constant);
          this.write(typeof constant==='number'&&encoded.startsWith('-')?'- '+encoded.slice(1):encoded);
        } else {
          if (!member.initializer) this.fail(member,'Falta inicializador enum calculado');
          const outer=this.enumReferenceContext;
          this.enumReferenceContext={name:raw,references};
          try { this.expression(member.initializer); }
          finally { this.enumReferenceContext=outer; }
        }
        if (reverse) this.write('] = '+key);
        this.write(';\n');
      }
      this.indent--;
      this.lineIndent();
    }
    const target=node.exported && this.namespaceAlias ? this.namespaceAlias+'['+JSON.stringify(node.id.name)+']' : raw;
    this.write('})('+(target===raw?'':raw+' = ')+target+' || ('+target+' = {}));');
  }

  /** Los miembros exportados son propiedades vivas, no instantáneas al
   * final del cuerpo. Cada declaración fusionada conserva su ámbito. */
  private namespaceDeclaration(node: TsNamespaceDeclaration): void {
    this.namespaceAnalysis ??= planNamespaces(this.program,(at,message)=>this.fail(at,message));
    const plan=this.namespaceAnalysis.plans.get(node);
    if(!plan) return this.fail(node,'Falta plan de namespace con valor');
    const raw=node.id.raw;
    if(plan.emitBinding) {
      if(plan.topLevel && node.exported) this.write('export ');
      this.write(plan.topLevel?'var ':'let ');
      this.name(node.id);
      this.write(';\n');
      this.lineIndent();
    }
    const outer=this.namespaceAlias;
    this.namespaceAlias=plan.alias;
    try {
      this.write('(function('+plan.alias+') ');
      this.body(namespaceStatements(node));
    } finally { this.namespaceAlias=outer; }
    const target=plan.parentAlias ? plan.parentAlias+'['+JSON.stringify(node.id.name)+']' : raw;
    this.write(')('+(target===raw?'':raw+' = ')+target+' || ('+target+' = {}));');
  }

  private namespaceExport(node: NonNullable<Extract<EcmaStatement,{kind:'ExportNamedDeclaration'}>['declaration']>): void {
    const target=(id:EcmaIdentifier)=>this.namespaceAlias+'['+JSON.stringify(id.name)+']';
    if(node.kind==='VariableDeclaration') {
      let first=true;
      for(const d of node.declarations) {
        if(d.id.kind!=='Identifier') return this.fail(d.id,'Desestructuración exportada de namespace aún no soportada');
        if(!d.init) continue;
        if(!first) {this.write('\n');this.lineIndent();}
        first=false;
        this.mark(d.id);
        this.write(target(d.id)+' = ');
        this.expression(d.init);
        this.write(';');
      }
    } else {
      this.statement(node);
      this.write('\n');this.lineIndent();
      this.write(target(node.id)+' = ');this.name(node.id);this.write(';');
    }
  }

  /** TS conserva la evaluación en ese punto: un import = interno
   * es un snapshot (var), no un import/export ESM vivo del objetivo. */
  private importEquals(node:TsImportEqualsDeclaration):void {
    if(node.target.kind!=='TsEntityNameReference' || node.ambient || node.typeOnly) this.fail(node,'Alias sin valor de ejecución ESM');
    if(node.exported && this.namespaceAlias) {
      this.mark(node.id);
      this.write(this.namespaceAlias+'['+JSON.stringify(node.id.name)+']');
    } else {
      if(node.exported) this.write('export ');
      this.write('var ');this.name(node.id);
    }
    this.write(' = ');
    this.expression(node.target.name[0]);
    for(const segment of node.target.name.slice(1)) {this.write('.');this.name(segment);}
    this.write(';');
  }

  private namespaceShorthand(node: EcmaPatternElement): boolean {
    const id=node.kind==='AssignmentPattern'?node.left:node;
    return id.kind==='Identifier' && !!this.namespaceAnalysis?.references.has(id);
  }

  private statement(node: EcmaStatement, preventDirective = false): void {
    this.mark(node);
    switch (node.kind) {
      case 'TsImportEqualsDeclaration': this.importEquals(node); return;
      case 'TsNamespaceDeclaration': this.namespaceDeclaration(node); return;
      case 'TsExportAssignment': return this.fail(node,'Exportación ambiental fuera de lista');
      case 'TsEnumDeclaration': this.enumDeclaration(node); return;
      case 'TsAmbientModuleDeclaration':
      case 'TsFunctionOverloadDeclaration':
      case 'TsAmbientVariableDeclaration':
      case 'TsAmbientFunctionDeclaration':
      case 'TsAmbientClassDeclaration':
      case 'TsInterfaceDeclaration':
      case 'TsTypeAliasDeclaration':
        return this.fail(node, 'Una declaración de tipo solo puede emitirse en una lista de sentencias');
      case 'EmptyStatement': this.write(';'); return;
      case 'DebuggerStatement': this.write('debugger;'); return;
      case 'BlockStatement': this.block(node); return;
      case 'VariableDeclaration':
        this.variable(node); this.write(';'); return;
      case 'FunctionDeclaration': this.function(node); return;
      case 'ClassDeclaration': this.klass(node); return;
      case 'ExpressionStatement':
        // Las agrupaciones originales distinguen ({...}) de un bloque,
        // y (function/class ...) de las declaraciones correspondientes.
        // Una especialización borrada tampoco debe crear una directiva
        // literal ni convertir una expresión en una declaración.
        const group = preventDirective || node.expression.kind === 'TsInstantiationExpression' || node.expression.kind === 'TsNonNullExpression';
        if (group) this.write('(');
        this.expression(node.expression);
        if (group) this.write(')');
        this.write(';'); return;
      case 'ImportDeclaration': this.staticImport(node); return;
      case 'ExportNamedDeclaration':
        if(this.namespaceAlias && node.declaration) {this.namespaceExport(node.declaration);return;}
        this.write('export ');
        if (node.declaration) this.statement(node.declaration);
        else {
          this.write('{');
          const specifiers = node.specifiers.filter(s => !s.typeOnly);
          if (specifiers.length) {
            this.write(' ');
            this.separated(specifiers, specifier => {
              this.mark(specifier);
              this.moduleName(specifier.local);
              if (specifier.local.kind !== specifier.exported.kind || specifier.local.raw !== specifier.exported.raw) {
                this.write(' as ');
                this.moduleName(specifier.exported);
              }
            });
            this.write(' ');
          }
          this.write('}');
          if (node.source) {
            this.write(' from ');
            this.moduleSpecifier(node.source, 'static', node.attributes.length > 0);
            this.attributes(node.attributes);
          }
          this.write(';');
        }
        return;
      case 'ExportDefaultDeclaration':
        this.write('export default ');
        if (node.declaration.kind === 'FunctionDeclaration') this.function(node.declaration);
        else if (node.declaration.kind === 'ClassDeclaration') this.klass(node.declaration);
        else {
          this.expression(node.declaration);
          this.write(';');
        }
        return;
      case 'ExportAllDeclaration':
        this.write('export *');
        if (node.exported) {
          this.write(' as ');
          this.moduleName(node.exported);
        }
        this.write(' from ');
        this.moduleSpecifier(node.source, 'static', node.attributes.length > 0);
        this.attributes(node.attributes);
        this.write(';');
        return;
      case 'IfStatement':
        this.write('if ('); this.expression(node.test); this.write(') ');
        this.statement(node.consequent);
        if (node.alternate) { this.write(' else '); this.statement(node.alternate); }
        return;
      case 'WhileStatement':
        this.write('while ('); this.expression(node.test); this.write(') ');
        this.statement(node.body);
        return;
      case 'DoWhileStatement':
        this.write('do '); this.statement(node.body);
        this.write(' while ('); this.expression(node.test); this.write(');');
        return;
      case 'ForStatement':
        this.write('for (');
        if (node.init?.kind === 'VariableDeclaration') this.variable(node.init);
        else if (node.init) this.expression(node.init);
        this.write('; ');
        if (node.test) this.expression(node.test);
        this.write('; ');
        if (node.update) this.expression(node.update);
        this.write(') ');
        this.statement(node.body);
        return;
      case 'ForInStatement':
      case 'ForOfStatement':
        if (node.kind === 'ForOfStatement' && node.await && this.functionDepth === 0) this.requiresTarget(node, 2022, 'for await en el nivel superior');
        this.write(node.kind === 'ForOfStatement' && node.await ? 'for await (' : 'for (');
        if (node.left.kind === 'VariableDeclaration') this.variable(node.left);
        else this.pattern(node.left);
        this.write(node.kind === 'ForOfStatement' ? ' of ' : ' in ');
        this.expression(node.right);
        this.write(') ');
        this.statement(node.body);
        return;
      case 'SwitchStatement':
        this.write('switch ('); this.expression(node.discriminant); this.write(') {');
        if (node.cases.length) {
          this.write('\n');
          this.indent++;
          for (const branch of node.cases) {
            this.lineIndent();
            this.mark(branch);
            if (branch.test) { this.write('case '); this.expression(branch.test); }
            else this.write('default');
            this.write(':\n');
            this.indent++;
            this.statements(branch.consequent);
            this.indent--;
          }
          this.indent--;
          this.lineIndent();
        }
        this.write('}');
        return;
      case 'TryStatement':
        this.write('try '); this.block(node.block);
        if (node.handler) {
          this.write(' ');
          this.mark(node.handler);
          this.write('catch');
          if (node.handler.param) {
            this.write(' ('); this.pattern(node.handler.param); this.write(')');
          }
          this.write(' '); this.block(node.handler.body);
        }
        if (node.finalizer) { this.write(' finally '); this.block(node.finalizer); }
        return;
      case 'LabeledStatement':
        this.name(node.label); this.write(': '); this.statement(node.body); return;
      case 'BreakStatement':
      case 'ContinueStatement':
        this.write(node.kind === 'BreakStatement' ? 'break' : 'continue');
        if (node.label) { this.write(' '); this.name(node.label); }
        this.write(';');
        return;
      case 'ReturnStatement':
        this.write('return');
        // Nunca introducir salto inmediatamente después de return/throw.
        if (node.argument) { this.write(' '); this.expression(node.argument); }
        this.write(';');
        return;
      case 'ThrowStatement':
        this.write('throw '); this.expression(node.argument); this.write(';');
        return;
      default: return this.unsupported(node);
    }
  }

  /** La coma final de un array no es un hueco. Si el último elemento
   * del AST es null, hace falta escribir una coma adicional. */
  private array<T>(elements: readonly (T | null)[], emit: (element: T) => void): void {
    this.write('[');
    this.separated(elements, element => { if (element !== null) emit(element); });
    if (elements.length && elements[elements.length - 1] === null) this.write(',');
    this.write(']');
  }

  private arrayExpression(node: EcmaArray): void {
    this.array(node.elements, element => this.expressionOrSpread(element));
  }

  private objectExpression(node: EcmaObject): void {
    this.write('{');
    if (node.properties.length) {
      this.write(' ');
      this.separated(node.properties, property => {
        this.mark(property);
        if (property.kind === 'SpreadElement') this.expressionOrSpread(property);
        else if (property.kind === 'ObjectMethod') this.method(property.key, property.computed, property.methodKind, property.value);
        else if (property.shorthand && !(property.value.kind==='Identifier' && this.namespaceAnalysis?.references.has(property.value))) this.expression(property.value);
        else {
          this.propertyKey(property.key, property.computed);
          this.write(': ');
          this.expression(property.value);
        }
      });
      this.write(' ');
    }
    this.write('}');
  }

  private pattern(node: EcmaPatternElement | EcmaRestElement): void {
    this.mark(node);
    switch (node.kind) {
      case 'ArrayPattern': this.arrayPattern(node); return;
      case 'ObjectPattern': this.objectPattern(node); return;
      case 'AssignmentPattern':
        this.pattern(node.left); this.write(' = '); this.expression(node.right); return;
      case 'RestElement':
        this.write('...'); this.pattern(node.argument); return;
      case 'Identifier':
      case 'MemberExpression':
      case 'ParenthesizedExpression':
      case 'TsNonNullExpression':
        this.expression(node); return;
      default: return this.unsupported(node);
    }
  }

  private arrayPattern(node: EcmaArrayPattern): void {
    this.array(node.elements, element => this.pattern(element));
  }

  private objectPattern(node: EcmaObjectPattern): void {
    this.write('{');
    if (node.properties.length) {
      this.write(' ');
      this.separated(node.properties, property => {
        this.mark(property);
        if (property.kind === 'RestElement') this.pattern(property);
        else if (property.shorthand && !this.namespaceShorthand(property.value)) this.pattern(property.value);
        else {
          this.propertyKey(property.key, property.computed);
          this.write(': ');
          this.pattern(property.value);
        }
      });
      this.write(' ');
    }
    this.write('}');
  }

  private expressionOrSpread(node: EcmaExpression | EcmaSpread): void {
    this.mark(node);
    if (node.kind === 'SpreadElement') {
      this.write('...');
      this.expression(node.argument);
    } else this.expression(node);
  }

  private arguments(args: (EcmaExpression | EcmaSpread)[]): void {
    this.write('(');
    this.separated(args, arg => this.expressionOrSpread(arg));
    this.write(')');
  }

  private template(node: EcmaTemplate): void {
    this.mark(node);
    this.write('\x60');
    for (let i = 0; i < node.quasis.length; i++) {
      const quasi = node.quasis[i];
      this.mark(quasi);
      // raw ya contiene los escapes del segmento, incluidos escapes
      // inválidos en plantillas etiquetadas. No usar cooked para emitir.
      this.write(quasi.raw);
      if (i < node.expressions.length) {
        this.write('$' + '{');
        this.expression(node.expressions[i]);
        this.write('}');
      }
    }
    this.write('\x60');
  }

  private expression(node: EcmaExpression): void {
    this.mark(node);
    switch (node.kind) {
      case 'Identifier':
        if (this.enumReferenceContext?.references.has(node)) {
          this.write(this.enumReferenceContext.name+'['+JSON.stringify(node.name)+']');
          return;
        }
        this.write(this.namespaceAnalysis?.references.get(node) ?? node.raw);
        return;
      case 'PrivateIdentifier':
        this.requiresTarget(node, 2022, 'El identificador privado');
        this.write(node.raw); return;
      case 'Literal':
        if (node.literalKind === 'regexp' && typeof node.value === 'object' && node.value !== null) {
          if (node.value.flags.includes('d')) this.requiresTarget(node, 2022, 'El flag regexp d');
          if (node.value.flags.includes('v')) this.requiresTarget(node, 2024, 'El flag regexp v');
        }
        // Preservar escapes, bases numéricas, bigint, regexp y
        // directivas literales (no escapar de nuevo ni evaluar).
        this.write(this.options.target === 'es2020' && (node.literalKind === 'number' || node.literalKind === 'bigint') ? node.raw.replaceAll('_','') : node.raw);
        return;
      case 'ThisExpression': this.write('this'); return;
      case 'Super': this.write('super'); return;
      case 'TsAsExpression':
      case 'TsSatisfiesExpression':
      case 'TsTypeAssertion':
        // La aserción puede haber cambiado la precedencia sintáctica
        // (y delimitado una cadena opcional). Agrupar el valor borrado
        // conserva referencias, receptores y el orden de evaluación.
        this.write('('); this.expression(node.expression); this.write(')'); return;
      case 'TsNonNullExpression':
        // ! dentro de una cadena opcional no la delimita. Evitar
        // paréntesis en los miembros/llamadas; una literal numérica
        // puede ser seguida de punto, y requiere separación.
        const groupNonNull = node.expression.kind === 'Literal' && node.expression.literalKind === 'number';
        if (groupNonNull) this.write('(');
        this.expression(node.expression);
        if (groupNonNull) this.write(')');
        return;
      case 'TsInstantiationExpression':
        // Borrar solo argumentos. Una especialización independiente
        // delimita su cadena opcional, igual que TypeScript; conservar
        // la agrupación sin perder la referencia/receptor de llamada.
        if (node.expression.kind === 'ChainExpression') this.write('(');
        this.expression(node.expression);
        if (node.expression.kind === 'ChainExpression') this.write(')');
        return;
      case 'ParenthesizedExpression':
        this.write('('); this.expression(node.expression); this.write(')'); return;
      case 'ArrayExpression': this.arrayExpression(node); return;
      case 'ObjectExpression': this.objectExpression(node); return;
      case 'FunctionExpression': this.function(node); return;
      case 'ClassExpression': this.klass(node); return;
      case 'ArrowFunctionExpression':
        if (node.async) this.write('async ');
        this.params(node.params);
        this.write(' => ');
        const body = node.body;
        this.functionBody(() => { if (body.kind === 'BlockStatement') this.block(body); else this.expression(body); });
        return;
      case 'TemplateLiteral': this.template(node); return;
      case 'TaggedTemplateExpression':
        // Una cadena opcional seguida de ! y usada como etiqueta
        // se delimita al borrar !, como en TypeScript.
        if (node.tag.kind === 'ChainExpression') this.write('(');
        this.expression(node.tag);
        if (node.tag.kind === 'ChainExpression') this.write(')');
        this.template(node.quasi); return;
      case 'MemberExpression':
        this.expression(node.object);
        if (node.optional) this.write('?.');
        if (node.computed) {
          this.write('['); this.expression(node.property); this.write(']');
        } else {
          if (!node.optional) {
            // 1 .x es distinto de 1.x (el punto sería decimal).
            if (node.object.kind === 'Literal' && node.object.literalKind === 'number') this.write(' ');
            this.write('.');
          }
          this.expression(node.property);
        }
        return;
      case 'CallExpression':
        this.expression(node.callee);
        if (node.optional) this.write('?.');
        this.arguments(node.arguments);
        return;
      case 'ChainExpression':
        // No envolver el interior: (a?.b).c y a?.b.c son distintos.
        this.expression(node.expression);
        return;
      case 'NewExpression':
        this.write('new ');
        this.expression(node.callee);
        if (node.hasArguments) this.arguments(node.arguments);
        return;
      case 'UnaryExpression':
        // El separador evita convertir + +x o - -x en ++x/--x.
        this.write(node.operator + ' '); this.expression(node.argument); return;
      case 'UpdateExpression':
        if (node.prefix) { this.write(node.operator); this.expression(node.argument); }
        else { this.expression(node.argument); this.write(node.operator); }
        return;
      case 'BinaryExpression':
      case 'LogicalExpression':
        this.expression(node.left); this.write(' ' + node.operator + ' '); this.expression(node.right); return;
      case 'ConditionalExpression':
        this.expression(node.test); this.write(' ? '); this.expression(node.consequent);
        this.write(' : '); this.expression(node.alternate); return;
      case 'AssignmentExpression':
        if (this.options.target === 'es2020' && ['&&=','||=','??='].includes(node.operator)) {
          if (node.left.kind !== 'Identifier' || !this.canLowerLogicalAssignment(node.left))
            this.requiresTarget(node, 2021, 'La asignación lógica a una referencia no léxica');
          this.write('('); this.expression(node.left as EcmaIdentifier);
          this.write(' ' + node.operator.slice(0,-1) + ' ('); this.expression(node.left as EcmaIdentifier);
          this.write(' = '); this.expression(node.right); this.write('))'); return;
        }
        if (node.left.kind === 'ArrayPattern' || node.left.kind === 'ObjectPattern') this.pattern(node.left);
        else this.expression(node.left);
        this.write(' ' + node.operator + ' '); this.expression(node.right); return;
      case 'SequenceExpression':
        this.separated(node.expressions, expression => this.expression(expression)); return;
      case 'AwaitExpression':
        if (this.functionDepth === 0) this.requiresTarget(node, 2022, 'await en el nivel superior');
        this.write('await '); this.expression(node.argument); return;
      case 'YieldExpression':
        this.write(node.delegate ? 'yield*' : 'yield');
        if (node.argument) { this.write(' '); this.expression(node.argument); }
        return;
      case 'ImportExpression':
        if (node.options) this.requiresTarget(node, 2024, 'Las opciones de import dinámico');
        this.write('import(');
        if (node.source.kind === 'Literal' && node.source.literalKind === 'string') {
          this.moduleSpecifier(node.source as EcmaStringLiteral, 'dynamic', node.options !== null);
        } else this.expression(node.source);
        if (node.options) { this.write(', '); this.expression(node.options); }
        this.write(')'); return;
      case 'MetaProperty':
        this.name(node.meta); this.write('.'); this.name(node.property); return;
      default: return this.unsupported(node);
    }
  }
}

/** Emitir un AST del parser, con el texto de origen usado en su análisis. */
export function emitEcmaProgram(program: EcmaProgram, source: string, filePath: string,
  options: EcmaEmitOptions = {}): EcmaEmitResult {
  return new EcmaEmitter(resolve(filePath), options).emit(program, source, options);
}

/** Analizar y emitir en memoria, sin ejecución ni resolución de módulos. */
export function emitEcmaSource(source: string, filePath: string,
  options: EcmaEmitOptions = {}): EcmaSourceEmission {
  const ast = parseEcmaSource(source, filePath);
  return { ...emitEcmaProgram(ast, source, filePath, options), ast };
}

/** Analizar el subconjunto de tipos I.3.A y borrar las anotaciones mediante
 * la emisión estructural, conservando el AST original y su source map. */
export function emitTypeScriptSource(source: string, filePath: string,
  options: EcmaEmitOptions = {}): EcmaSourceEmission {
  const ast = parseTypeScriptSource(source, filePath);
  return { ...emitEcmaProgram(ast, source, filePath, options), ast };
}
