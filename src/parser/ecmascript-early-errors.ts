import type {
  EcmaArrow, EcmaBlock, EcmaCatchClause, EcmaDefaultClassDeclaration, EcmaDefaultFunctionDeclaration,
  EcmaExportAllDeclaration, EcmaExportDeclaration, EcmaExportDefaultDeclaration, EcmaFor, EcmaForIn,
  EcmaForOf, EcmaFunctionExpression, EcmaIdentifier, EcmaImportDeclaration, EcmaModuleName,
  EcmaPatternElement, EcmaProgram, EcmaRange, EcmaRestElement, EcmaStatement, EcmaStaticBlock,
  EcmaSwitch, EcmaVariableDeclaration,
} from './ecmascript-ast.js';

import { namespaceHasValue, namespaceStatements } from './typescript-namespaces.js';
import type { TsAmbientModuleDeclaration, TsNamespaceDeclaration, TsEnumDeclaration, TsImportEqualsDeclaration } from './typescript-ast.js';
import { constantForEnum, numericBinding, planEnum, type EnumConstant, type EnumPlan, type EnumState } from './typescript-enums.js';

type Fail = (at: EcmaRange, message: string) => never;

/** BoundNames: solo los destinos del binding; nunca las claves, expresiones
 * por defecto ni identificadores que aparecen en sus subexpresiones. */
export function* bindingNames(target: EcmaPatternElement | EcmaRestElement, fail: Fail): Iterable<EcmaIdentifier> {
  switch (target.kind) {
    case 'Identifier': yield target; break;
    case 'AssignmentPattern': yield* bindingNames(target.left, fail); break;
    case 'RestElement': yield* bindingNames(target.argument, fail); break;
    case 'ArrayPattern':
      for (const el of target.elements) if (el) yield* bindingNames(el, fail);
      break;
    case 'ObjectPattern':
      for (const prop of target.properties) yield* bindingNames(prop.kind === 'Property' ? prop.value : prop, fail);
      break;
    default: fail(target, 'Un binding no admite miembros ni paréntesis');
  }
}

type ScopeKind = 'module' | 'function' | 'static' | 'block' | 'namespace';

interface Scope {
  kind: ScopeKind;
  parent: Scope | null;
  lexical: Set<string>;
  vars: Set<string>;
  // Constantes/enum anteriores en la misma lista léxica, sin resolver
  // referencias externas ni asumir ausencia de shadowing en otros ámbitos.
  constants: Map<string, EnumConstant>;
  enums: Map<string, EnumState>;
  namespaces: Set<string>;
  numericNames: Set<string>;
  declaredNames: Set<string>;
  isGlobalName(name: string): boolean;
  // Los parámetros no son declaraciones léxicas de la lista de
  // sentencias, pero pueden impedir determinadas declaraciones allí.
  forbidLexical: Set<string>;
  forbidVar: Set<string>;
}

function scope(kind: ScopeKind, parent: Scope | null): Scope {
  const result: Scope = { kind, parent, lexical: new Set(), vars: new Set(), constants: new Map(),
    enums: new Map(), namespaces: new Set(), numericNames: new Set(), declaredNames: new Set(), forbidLexical: new Set(), forbidVar: new Set(),
    isGlobalName(name) {
      // Un import posterior también se alza; no reconocer constantes
      // estándar si el nombre está declarado en un ámbito visible.
      for (let here: Scope | null = result; here; here=here.parent) {
        if (here.lexical.has(name)||here.vars.has(name)||here.forbidLexical.has(name)||here.declaredNames.has(name)) return false;
      }
      return true;
    },
  };
  return result;
}

function moduleName(node: EcmaModuleName): string {
  return node.kind === 'Identifier' ? node.name : node.value;
}

/**
 * Errores tempranos que requieren considerar listas completas de sentencias.
 * Se ejecuta después de concretar los patrones de cobertura. No es el
 * binder: no resuelve referencias ordinarias, módulos, tipos ni evalúa AST.
 */
export function validateEcmaEarlyErrors(program: EcmaProgram, fail: Fail, planTypeScriptEnums = false, declarationFile = false): ReadonlyMap<TsEnumDeclaration, EnumPlan> {
  const root = scope('module', null);
  const enumPlans = new Map<TsEnumDeclaration, EnumPlan>();
  const exports = new Set<string>();
  const localExports: EcmaIdentifier[] = [];

  function lexical(id: EcmaIdentifier, here: Scope): void {
    if (here.lexical.has(id.name) || here.vars.has(id.name) || here.forbidLexical.has(id.name)) {
      fail(id, 'Declaración léxica duplicada o incompatible: ' + id.name);
    }
    here.lexical.add(id.name);
  }

  function variable(id: EcmaIdentifier, here: Scope): void {
    // VarDeclaredNames se propaga por los bloques/for/switch/catch
    // contenedores hasta la frontera var (módulo, función, bloque static).
    // No asciende a los scopes que contienen esa frontera.
    let current: Scope | null = here;
    while (current) {
      if (current.lexical.has(id.name) || current.forbidVar.has(id.name)) {
        fail(id, 'Declaración var incompatible con binding léxico: ' + id.name);
      }
      current.vars.add(id.name);
      if (current.kind !== 'block') break;
      current = current.parent;
    }
  }

  function declaredExport(name: string, at: EcmaRange): void {
    if (exports.has(name)) fail(at, 'Nombre de exportación duplicado: ' + name);
    exports.add(name);
  }

  function declarationNames(decl: EcmaVariableDeclaration | EcmaDefaultFunctionDeclaration | EcmaDefaultClassDeclaration): EcmaIdentifier[] {
    if (decl.kind === 'VariableDeclaration') return decl.declarations.flatMap(d => [...bindingNames(d.id, fail)]);
    return decl.id ? [decl.id] : [];
  }

  function functionBody(node: EcmaDefaultFunctionDeclaration | EcmaFunctionExpression | EcmaArrow, parent: Scope): void {
    const here = scope('function', parent);
    for (const param of node.params) {
      for (const id of bindingNames(param, fail)) here.forbidLexical.add(id.name);
      visit(param, here);
    }
    if (node.body.kind === 'BlockStatement') visitStatements(node.body.body, here);
    else visit(node.body, here);
  }

  function visitStatements(statements: EcmaStatement[], here: Scope): void {
    if (planTypeScriptEnums) for (const statement of statements) {
      const decl=statement.kind==='ExportNamedDeclaration'||statement.kind==='ExportDefaultDeclaration'
        ? statement.declaration : statement;
      if (!decl) continue;
      if (decl.kind==='ImportDeclaration') {
        if (!decl.typeOnly) for (const specifier of decl.specifiers) {
          if (!specifier.typeOnly) here.declaredNames.add(specifier.local.name);
        }
      } else if (decl.kind==='VariableDeclaration'||decl.kind==='FunctionDeclaration'||decl.kind==='ClassDeclaration') {
        for (const id of declarationNames(decl)) here.declaredNames.add(id.name);
      } else if ((decl.kind==='TsEnumDeclaration'&&!decl.ambient)||(decl.kind==='TsNamespaceDeclaration'&&namespaceHasValue(decl))||(decl.kind==='TsImportEqualsDeclaration'&&!decl.ambient&&!decl.typeOnly)) here.declaredNames.add(decl.id.name);
    }
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i];
      if (statement.kind === 'TsFunctionOverloadDeclaration') {
        // Una firma no introduce un binding/export adicional. Exigir la
        // implementación contigua evita borrar accidentalmente declaraciones
        // sin cuerpo no ambientales; la compatibilidad de tipos es posterior.
        const next = statements[i + 1];
        const sameExport = next?.kind === 'TsFunctionOverloadDeclaration'
          ? next.exported === statement.exported && next.defaultExport === statement.defaultExport && next.id.name === statement.id.name
          : statement.defaultExport
            ? next?.kind === 'ExportDefaultDeclaration' && next.declaration.kind === 'FunctionDeclaration' && next.declaration.id?.name === statement.id.name
            : statement.exported
              ? next?.kind === 'ExportNamedDeclaration' && next.declaration?.kind === 'FunctionDeclaration' && next.declaration.id.name === statement.id.name
              : next?.kind === 'FunctionDeclaration' && next.id.name === statement.id.name;
        if (!sameExport) fail(statement, 'La implementación de la sobrecarga debe seguir inmediatamente a sus firmas');
      }
      visit(statement, here);
    }
  }

  /** Las firmas y cláusulas ambientales no crean bindings ESM, pero un
   * enum ambiental conserva las mismas restricciones de inicializadores
   * dentro o fuera de un módulo ambiental. */
  function visitAmbient(statements: EcmaStatement[], parent: Scope): void {
    const here=scope('namespace',parent);
    for(const node of statements) {
      if(node.kind==='TsEnumDeclaration'||node.kind==='TsNamespaceDeclaration') visit(node,here);
    }
  }

  function visitChildren(node: object, here: Scope): void {
    // Solo se recorren los hijos del AST, nunca se ejecutan expresiones.
    for (const child of Object.values(node)) visit(child, here);
  }

  function visit(value: unknown, here: Scope): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const child of value) visit(child, here); return; }
    if (!('kind' in value)) return;

    switch (value.kind) {
      // La comprobación de ámbitos de valores no resuelve tipos ni los
      // registra como bindings/exportaciones de ejecución.
      case 'TsFunctionOverloadDeclaration':
      case 'TsClassMethodOverload':
      case 'TsAmbientVariableDeclaration':
      case 'TsAmbientFunctionDeclaration':
      case 'TsAmbientClassDeclaration':
      case 'TsClassPropertySignature':
      case 'TsClassMethodSignature':
      case 'TsInterfaceDeclaration':
      case 'TsTypeAliasDeclaration':
      case 'TsTypeParameterList':
      case 'TsTypeArgumentList':
      case 'TsTypeAnnotation': return;
      case 'TsAsExpression':
      case 'TsSatisfiesExpression':
      case 'TsTypeAssertion':
        visit((value as import('./typescript-ast.js').TsAssertionExpression).expression, here);
        return;
      case 'TsExportAssignment': return;
      case 'TsImportEqualsDeclaration': {
        const node=value as TsImportEqualsDeclaration;
        if(!node.ambient && !node.typeOnly) {
          lexical(node.id,here);
          if(node.exported && here.kind==='module') declaredExport(node.id.name,node.id);
        }
        return;
      }
      case 'TsAmbientModuleDeclaration': {
        const node=value as TsAmbientModuleDeclaration;
        if(node.body) visitAmbient(node.body.body,here);
        return;
      }
      case 'TsNamespaceDeclaration': {
        const node=value as TsNamespaceDeclaration;
        if (node.ambient) {visitAmbient(namespaceStatements(node),here);return;}
        if (namespaceHasValue(node) && !here.namespaces.has(node.id.name)) {
          lexical(node.id,here);
          here.namespaces.add(node.id.name);
          if(node.exported && here.kind==='module') declaredExport(node.id.name,node.id);
        }
        visitStatements(namespaceStatements(node),scope('namespace',here));
        return;
      }
      case 'TsEnumDeclaration': {
        const node = value as TsEnumDeclaration;
        let state = here.enums.get(node.id.name);
        const first = !state;
        if (state) {
          if (state.exported !== node.exported || state.ambient !== node.ambient) {
            fail(node, 'Las declaraciones enum fusionadas requieren el mismo carácter export/declare');
          }
        } else {
          state = {ambient:node.ambient,exported:node.exported,implicitFirst:false,members:new Map()};
          here.enums.set(node.id.name,state);
          if (!node.ambient) {
            lexical(node.id,here);
            if (node.exported && here.kind==='module') declaredExport(node.id.name,node.id);
          }
        }
        enumPlans.set(node,planEnum(node,here,state,first&&!node.ambient,here.kind==='module',fail));
        // Los inicializadores reales conservan las comprobaciones ECMAScript.
        if (!node.ambient) for (const member of node.members) visit(member.initializer,here);
        return;
      }
      case 'VariableDeclaration': {
        const node = value as EcmaVariableDeclaration;
        for (const id of declarationNames(node)) {
          if (node.declarationKind === 'var') variable(id, here);
          else lexical(id, here);
        }
        visitChildren(node, here);
        if (planTypeScriptEnums) for (const decl of node.declarations) {
          if (decl.id.kind !== 'Identifier') continue;
          const type=decl.typeAnnotation?.type;
          // TS 7 no pliega const con una anotación de tipo, incluso
          // literal; sus referencias se conservan como cálculos.
          if (node.declarationKind==='const'&&!type&&decl.init) {
            const value=constantForEnum(decl.init,here);
            if (value!==undefined) here.constants.set(decl.id.name,value);
          }
          if (type ? (type.kind==='TsKeywordType'&&type.name==='number') ||
              (type.kind==='TsLiteralType'&&type.literal.literalKind==='number') :
              decl.init&&numericBinding(decl.init,here)) here.numericNames.add(decl.id.name);
        }
        return;
      }
      case 'FunctionDeclaration': {
        const node = value as EcmaDefaultFunctionDeclaration;
        // TopLevelLexicallyDeclaredNames en módulos; las funciones
        // directamente en cuerpos de función o static son VarScopedDeclarations.
        if (node.id) {
          if (here.kind === 'function' || here.kind === 'static' || here.kind === 'namespace') variable(node.id, here);
          else lexical(node.id, here);
        }
        functionBody(node, here);
        return;
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        functionBody(value as EcmaFunctionExpression | EcmaArrow, here);
        return;
      case 'ClassDeclaration': {
        const node = value as EcmaDefaultClassDeclaration;
        if (node.id) lexical(node.id, here);
        visitChildren(node, here);
        return;
      }
      case 'BlockStatement':
        visitStatements((value as EcmaBlock).body, scope('block', here));
        return;
      case 'StaticBlock':
        visitStatements((value as EcmaStaticBlock).body, scope('static', here));
        return;
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        // La declaración léxica del encabezado comparte la comprobación
        // de var con el cuerpo, pero un bloque del cuerpo puede sombrearla.
        const node = value as EcmaFor | EcmaForIn | EcmaForOf;
        visitChildren(node, scope('block', here));
        return;
      }
      case 'SwitchStatement': {
        const node = value as EcmaSwitch;
        visit(node.discriminant, here);
        // Todos los case/default pertenecen a la misma lista léxica.
        const inner = scope('block', here);
        for (const branch of node.cases) {
          visit(branch.test, inner);
          visitStatements(branch.consequent, inner);
        }
        return;
      }
      case 'CatchClause': {
        const node = value as EcmaCatchClause;
        const inner = scope('block', here);
        if (node.param) {
          for (const id of bindingNames(node.param, fail)) {
            inner.forbidLexical.add(id.name);
            // catch(e) permite var e; un patrón catch({e}) no.
            if (node.param.kind !== 'Identifier') inner.forbidVar.add(id.name);
          }
          visit(node.param, inner);
        }
        visitStatements(node.body.body, inner);
        return;
      }
      case 'ImportDeclaration': {
        const node = value as EcmaImportDeclaration;
        if (!node.typeOnly) for (const specifier of node.specifiers) {
          if (!specifier.typeOnly) lexical(specifier.local, here);
        }
        return;
      }
      case 'ExportNamedDeclaration': {
        const node = value as EcmaExportDeclaration;
        if (node.typeOnly) return;
        if (node.declaration) {
          if (here.kind==='module') for (const id of declarationNames(node.declaration)) declaredExport(id.name, id);
          visit(node.declaration, here);
        }
        for (const specifier of node.specifiers) {
          if (specifier.typeOnly) continue;
          declaredExport(moduleName(specifier.exported), specifier.exported);
          if (!node.source && specifier.local.kind === 'Identifier') localExports.push(specifier.local);
        }
        return;
      }
      case 'ExportDefaultDeclaration': {
        const node = value as EcmaExportDefaultDeclaration;
        declaredExport('default', node);
        visit(node.declaration, here);
        return;
      }
      case 'ExportAllDeclaration': {
        const node = value as EcmaExportAllDeclaration;
        if (!node.typeOnly && node.exported) declaredExport(moduleName(node.exported), node.exported);
        return;
      }
      default:
        visitChildren(value, here);
    }
  }

  visitStatements(program.body, root);
  // Las referencias a exportaciones locales pueden ser adelantadas. No se
  // busca fuera del módulo ni se resuelve el contenido de un reexport.
  for (const id of declarationFile ? [] : localExports) {
    if (!root.lexical.has(id.name) && !root.vars.has(id.name)) {
      fail(id, 'Exportación local sin declaración: ' + id.name);
    }
  }
  return enumPlans;
}
