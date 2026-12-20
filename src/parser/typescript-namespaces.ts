import type { EcmaIdentifier, EcmaProgram, EcmaRange, EcmaStatement } from './ecmascript-ast.js';
import type { TsNamespaceDeclaration } from './typescript-ast.js';

type Fail = (at: EcmaRange, message: string) => never;

export function namespaceStatements(node: TsNamespaceDeclaration): EcmaStatement[] {
  return node.body.kind === 'BlockStatement' ? node.body.body : [node.body];
}

/** Un namespace de tipos no introduce un objeto de ejecución. */
export function namespaceHasValue(node: TsNamespaceDeclaration): boolean {
  return !node.ambient && namespaceStatements(node).some(s =>
    s.kind === 'TsNamespaceDeclaration' ? s.ambient || namespaceHasValue(s) :
      s.kind !== 'TsInterfaceDeclaration' && s.kind !== 'TsTypeAliasDeclaration' &&
      s.kind !== 'TsFunctionOverloadDeclaration' &&
      !(s.kind==='TsImportEqualsDeclaration' && (s.typeOnly || s.ambient)));
}

interface Group {
  exported: boolean;
  members: Map<string, { kind: string; owner: TsNamespaceDeclaration }>;
  children: Map<string, Group>;
}
interface Plan {
  alias: string;
  topLevel: boolean;
  emitBinding: boolean;
  parentAlias?: string;
  group: Group;
}
interface Scope {
  parent?: Scope;
  names: Map<string, string | null>;
}
export interface NamespaceAnalysis {
  plans: ReadonlyMap<TsNamespaceDeclaration, Plan>;
  references: ReadonlyMap<EcmaIdentifier, string>;
}

/** Plan localizado de reducción a IIFE. No enlaza tipos, imports ni
 * declaraciones ambientales. El grupo compartido contiene únicamente los
 * valores exportados entre cuerpos fusionados; cada cuerpo tiene ámbito
 * privado independiente. Los nombres sintéticos no colisionan con el AST. */
export function planNamespaces(program: EcmaProgram, fail: Fail): NamespaceAnalysis {
  const plans = new Map<TsNamespaceDeclaration, Plan>();
  const references = new Map<EcmaIdentifier, string>();
  // Recorrido estructural interno; la gramática ya ha validado el AST.
  type Node = Record<string, any>; // formas heterogéneas; no se mutan
  const used = new Set<string>();
  function visitAll(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(visitAll); return; }
    const n = value as Node;
    if (n.kind === 'Identifier') used.add(n.name);
    Object.values(n).forEach(visitAll);
  }
  visitAll(program);
  let sequence = 0;
  function fresh(): string {
    let name: string;
    do { name = '__craft_ns_' + sequence++; } while (used.has(name));
    used.add(name);
    return name;
  }
  function property(alias: string, name: string): string {
    return alias + '[' + JSON.stringify(name) + ']';
  }
  function bindings(n: Node | null | undefined, put: (name: string) => void): void {
    if (!n) return;
    switch (n.kind) {
      case 'Identifier': put(n.name); break;
      case 'AssignmentPattern': bindings(n.left, put); break;
      case 'RestElement': bindings(n.argument, put); break;
      case 'ArrayPattern': n.elements.forEach((v: Node) => bindings(v, put)); break;
      case 'ObjectPattern': n.properties.forEach((v: Node) => bindings(v.kind === 'Property' ? v.value : v, put)); break;
    }
  }
  function member(group: Group, id: EcmaIdentifier, kind: string, owner: TsNamespaceDeclaration): void {
    const old = group.members.get(id.name);
    if (old && !(kind === 'namespace' && old.kind === kind) &&
      !(kind === 'enum' && old.kind === kind && old.owner === owner)) {
      fail(id, 'Fusión de miembros namespace no soportada: ' + id.name);
    }
    group.members.set(id.name, {kind, owner});
  }
  function collect(list: EcmaStatement[], parent?: Plan): void {
    const local = new Map<string, Group>();
    const emitted = new Set<string>();
    for (const n of list) {
      if (n.kind !== 'TsNamespaceDeclaration' || n.ambient) continue;
      const name = n.id.name;
      let group = local.get(name);
      const shared = parent && n.exported ? parent.group.children : undefined;
      group ??= shared?.get(name);
      if (group && group.exported !== n.exported) fail(n, 'Los namespaces fusionados requieren el mismo carácter export');
      group ??= {exported:n.exported, members:new Map(), children:new Map()};
      local.set(name, group);
      shared?.set(name, group);
      if (!namespaceHasValue(n)) continue;
      const plan: Plan = {alias:fresh(), topLevel:!parent, emitBinding:!emitted.has(name),
        parentAlias:shared ? parent!.alias : undefined, group};
      plans.set(n, plan);
      emitted.add(name);
      const body = namespaceStatements(n);
      for (const s of body) {
        if (s.kind === 'ExportNamedDeclaration' && s.declaration && !s.typeOnly) {
          const d = s.declaration;
          if (d.kind === 'VariableDeclaration') for (const v of d.declarations) {
            if (v.id.kind !== 'Identifier') fail(v.id, 'Desestructuración exportada de namespace aún no soportada');
            member(group, v.id, 'variable', n);
          }
          else member(group, d.id, d.kind, n);
        } else if (s.kind==='TsImportEqualsDeclaration' && s.exported && !s.typeOnly && !s.ambient) member(group,s.id,'importAlias',n);
        else if (s.kind === 'TsEnumDeclaration' && s.exported && !s.ambient) member(group,s.id,'enum',n);
        else if (s.kind === 'TsNamespaceDeclaration' && s.exported && namespaceHasValue(s)) member(group,s.id,'namespace',n);
      }
      collect(body, plan);
    }
  }
  collect(program.body);

  function scope(parent?: Scope): Scope { return {parent,names:new Map()}; }
  function shadow(s: Scope, name: string): void { s.names.set(name,null); }
  function direct(list: Node[], s: Scope, ns = false): void {
    for (const st of list) {
      const d = st.kind === 'ExportNamedDeclaration' ? st.declaration : st;
      if (!d) continue;
      if (d.kind === 'VariableDeclaration') {
        if (ns && st.kind === 'ExportNamedDeclaration') continue;
        for (const v of d.declarations) bindings(v.id, name => shadow(s,name));
      } else if (d.kind === 'FunctionDeclaration' || d.kind === 'ClassDeclaration' ||
        (d.kind==='TsImportEqualsDeclaration' && !d.exported && !d.ambient && !d.typeOnly) ||
        (d.kind === 'TsEnumDeclaration' && !d.ambient) ||
        (d.kind === 'TsNamespaceDeclaration' && plans.has(d as TsNamespaceDeclaration))) {
        if (d.id) shadow(s,d.id.name);
      }
    }
  }
  function vars(n: unknown, s: Scope, ns = false): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(v => vars(v,s,ns)); return; }
    const d = n as Node;
    if (['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression','ClassDeclaration','ClassExpression','StaticBlock'].includes(d.kind) ||
      d.kind?.startsWith('Ts')) return;
    if (ns && d.kind === 'ExportNamedDeclaration') return;
    if (d.kind === 'VariableDeclaration' && d.declarationKind === 'var') {
      for (const v of d.declarations) bindings(v.id,name=>shadow(s,name));
    }
    Object.values(d).forEach(v=>vars(v,s,ns));
  }
  // En un binding, solo los valores por defecto y las claves calculadas
  // son referencias; en una asignación también los destinos lo son.
  function pattern(n: Node | null, s: Scope, assignment = false): void {
    if (!n) return;
    switch (n.kind) {
      case 'Identifier': if (assignment) walk(n,s); return;
      case 'AssignmentPattern': pattern(n.left,s,assignment); walk(n.right,s); return;
      case 'RestElement': pattern(n.argument,s,assignment); return;
      case 'ArrayPattern': n.elements.forEach((v: Node)=>pattern(v,s,assignment)); return;
      case 'ObjectPattern':
        for (const v of n.properties) {
          if (v.kind === 'RestElement') pattern(v.argument,s,assignment);
          else { if (v.computed) walk(v.key,s); pattern(v.value,s,assignment); }
        }
        return;
      default: if (assignment) walk(n,s);
    }
  }
  function namespace(n: TsNamespaceDeclaration, parent?: Scope): void {
    const p = plans.get(n);
    if (!p) return;
    const s = scope(parent);
    s.names.set(n.id.name,p.alias);
    for (const name of p.group.members.keys()) s.names.set(name,property(p.alias,name));
    const body = namespaceStatements(n);
    direct(body,s,true);
    vars(body,s,true);
    for (const st of body) walk(st,s);
  }
  function walk(value: unknown, s: Scope): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(v=>walk(v,s)); return; }
    const n = value as Node;
    if (!n.kind) return;
    switch (n.kind) {
      case 'Identifier':
        for (let here: Scope | undefined = s; here; here=here.parent) if (here.names.has(n.name)) {
          const ref=here.names.get(n.name);
          if (ref) references.set(n as EcmaIdentifier,ref);
          break;
        }
        return;
      case 'TsNamespaceDeclaration': namespace(n as TsNamespaceDeclaration,s); return;
      case 'TsImportEqualsDeclaration':
        // Solo la raíz del nombre cualificado es una referencia. Los
        // restantes segmentos son propiedades, no bindings léxicos.
        if(!n.ambient && !n.typeOnly && n.target.kind==='TsEntityNameReference') walk(n.target.name[0],s);
        return;
      case 'TsEnumDeclaration': {
        if (n.ambient) return;
        const inner=scope(s);
        shadow(inner,n.id.name);
        for (const m of n.members) walk(m.initializer,inner);
        return;
      }
      case 'TsAsExpression': case 'TsSatisfiesExpression': case 'TsTypeAssertion':
      case 'TsNonNullExpression': case 'TsInstantiationExpression': walk(n.expression,s); return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        const params=scope(s);
        if (n.id) shadow(params,n.id.name);
        for (const param of n.params) bindings(param,name=>shadow(params,name));
        for (const param of n.params) pattern(param,params);
        const body=scope(params);
        if (n.body.kind==='BlockStatement') { direct(n.body.body,body); vars(n.body.body,body); walk(n.body.body,body); }
        else walk(n.body,body);
        return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        const inner=scope(s);
        if (n.id) shadow(inner,n.id.name);
        walk(n.superClass,inner); walk(n.body,inner); return;
      }
      case 'BlockStatement': case 'StaticBlock': {
        const inner=scope(s);
        direct(n.body,inner);
        if(n.kind==='StaticBlock') vars(n.body,inner);
        walk(n.body,inner); return;
      }
      case 'VariableDeclaration':
        for (const d of n.declarations) { pattern(d.id,s); walk(d.init,s); }
        return;
      case 'Property': case 'ObjectMethod': case 'MethodDefinition': case 'PropertyDefinition':
        if (n.computed) walk(n.key,s);
        walk(n.value,s); return;
      case 'MemberExpression': walk(n.object,s); if(n.computed) walk(n.property,s); return;
      case 'AssignmentExpression': pattern(n.left,s,true); walk(n.right,s); return;
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const inner=scope(s);
        const d=n.init ?? n.left;
        if(d?.kind==='VariableDeclaration') direct([d],inner);
        if(n.kind==='ForStatement') {walk(n.init,inner);walk(n.test,inner);walk(n.update,inner);}
        else { if(d?.kind==='VariableDeclaration') walk(d,inner); else pattern(d,inner,true); walk(n.right,inner); }
        walk(n.body,inner); return;
      }
      case 'SwitchStatement': {
        walk(n.discriminant,s);
        const inner=scope(s);
        for(const c of n.cases) direct(c.consequent,inner);
        for(const c of n.cases) {walk(c.test,inner);walk(c.consequent,inner);}
        return;
      }
      case 'CatchClause': {
        const inner=scope(s);
        bindings(n.param,name=>shadow(inner,name));
        pattern(n.param,inner); walk(n.body,inner); return;
      }
      case 'ExportNamedDeclaration': walk(n.declaration,s); return;
      case 'LabeledStatement': walk(n.body,s); return;
      case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': return;
      default:
        if(!n.kind.startsWith('Ts')) Object.values(n).forEach(v=>walk(v,s));
    }
  }
  for(const n of program.body) if(n.kind==='TsNamespaceDeclaration') namespace(n);
  return {plans,references};
}
