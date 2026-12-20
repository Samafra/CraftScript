import type { EcmaExpression, EcmaIdentifier, EcmaRange } from './ecmascript-ast.js';
import type { TsEnumDeclaration, TsEnumMember } from './typescript-ast.js';

type Fail = (at: EcmaRange, message: string) => never;
export type EnumConstant = number | string;
type MemberValues = Map<string, EnumConstant | undefined>;
export interface EnumState {
  ambient: boolean;
  exported: boolean;
  implicitFirst: boolean;
  members: MemberValues;
}
export interface EnumEnvironment {
  constants: ReadonlyMap<string, EnumConstant>;
  enums: ReadonlyMap<string, EnumState>;
  numericNames: ReadonlySet<string>;
  isGlobalName(name: string): boolean;
}
export interface EnumMemberPlan {
  member: TsEnumMember;
  /** undefined indica cálculo numérico en ejecución, no cero implícito. */
  constant: EnumConstant | undefined;
  references: ReadonlySet<EcmaIdentifier>;
}
export interface EnumPlan {
  emitBinding: boolean;
  topLevel: boolean;
  members: EnumMemberPlan[];
}

export function enumMemberName(member: TsEnumMember): string {
  return member.key.kind === 'Identifier' ? member.key.name : member.key.value;
}

function staticMember(node: EcmaExpression): { object: string; key: string } | undefined {
  if (node.kind !== 'MemberExpression' || node.optional || node.object.kind !== 'Identifier') return undefined;
  if (!node.computed && node.property.kind === 'Identifier') return {object:node.object.name, key:node.property.name};
  if (node.computed && node.property.kind === 'Literal' && node.property.literalKind === 'string') {
    return {object:node.object.name, key:node.property.value as string};
  }
  return undefined;
}

interface ConstantLookup {
  name(id: string): EnumConstant | undefined;
  member(object: string, key: string): EnumConstant | undefined;
}

/** Evaluador acotado: únicamente operaciones constantes de enum y
 * const simples. Nunca ejecuta código de usuario, getters ni llamadas. */
function constant(expression: EcmaExpression, lookup: ConstantLookup): EnumConstant | undefined {
  switch (expression.kind) {
    case 'Literal':
      return expression.literalKind === 'number' || expression.literalKind === 'string'
        ? expression.value as EnumConstant : undefined;
    case 'Identifier': return lookup.name(expression.name);
    case 'MemberExpression': {
      const ref = staticMember(expression);
      return ref && lookup.member(ref.object, ref.key);
    }
    case 'ParenthesizedExpression': return constant(expression.expression,lookup);
    case 'TemplateLiteral': {
      let result = '';
      for (let i=0;i<expression.quasis.length;i++) {
        const quasi=expression.quasis[i].cooked;
        if (quasi===null) return undefined;
        result+=quasi;
        if (i<expression.expressions.length) {
          const value=constant(expression.expressions[i],lookup);
          if (value===undefined) return undefined;
          result+=String(value);
        }
      }
      return result;
    }
    case 'UnaryExpression': {
      const value=constant(expression.argument,lookup);
      if (typeof value !== 'number') return undefined;
      switch (expression.operator) {
        case '+': return +value;
        case '-': return -value;
        case '~': return ~value;
        default: return undefined;
      }
    }
    case 'BinaryExpression': {
      const left=constant(expression.left,lookup), right=constant(expression.right,lookup);
      if (left===undefined || right===undefined) return undefined;
      if (expression.operator==='+' && (typeof left==='string' || typeof right==='string')) return String(left)+String(right);
      if (typeof left!=='number' || typeof right!=='number') return undefined;
      switch (expression.operator) {
        case '+': return left+right;
        case '-': return left-right;
        case '*': return left*right;
        case '/': return left/right;
        case '%': return left%right;
        case '**': return left**right;
        case '&': return left&right;
        case '|': return left|right;
        case '^': return left^right;
        case '<<': return left<<right;
        case '>>': return left>>right;
        case '>>>': return left>>>right;
        default: return undefined;
      }
    }
    default: return undefined;
  }
}

export function constantForEnum(expression: EcmaExpression, env: EnumEnvironment): EnumConstant | undefined {
  return constant(expression,{name:id=>env.constants.get(id),member:(id,key)=>env.enums.get(id)?.members.get(key)});
}

/** Inferencia exclusivamente sintáctica para bindings locales no
 * constantes, no es asignabilidad ni un checker general. */
export function numericBinding(expression: EcmaExpression, env: EnumEnvironment): boolean {
  const value=constantForEnum(expression,env);
  if (value!==undefined) return typeof value==='number';
  switch (expression.kind) {
    case 'Identifier': return env.numericNames.has(expression.name);
    case 'ParenthesizedExpression': return numericBinding(expression.expression,env);
    case 'ConditionalExpression': return numericBinding(expression.consequent,env)&&numericBinding(expression.alternate,env);
    case 'UnaryExpression': return ['+','-','~'].includes(expression.operator);
    case 'BinaryExpression':
      return expression.operator==='+' ? numericBinding(expression.left,env)&&numericBinding(expression.right,env)
        : ['-','*','/','%','**','&','|','^','<<','>>','>>>'].includes(expression.operator);
    default: return false;
  }
}


/** Solo los cálculos para los que puede conservarse el ámbito al
 * introducir el IIFE. Las referencias de miembros se identifican por
 * identidad de nodo, no por sustitución textual de nombres. */
function runtimeReferences(expression: EcmaExpression, local: ReadonlySet<string>, previous: MemberValues,
  enumName: string, refs: Set<EcmaIdentifier>, fail: Fail): void {
  const walk=(node:EcmaExpression)=>runtimeReferences(node,local,previous,enumName,refs,fail);
  switch (expression.kind) {
    case 'Identifier':
      if (local.has(expression.name)) {
        if (!previous.has(expression.name)) fail(expression,'Un inicializador enum no puede referenciar un miembro posterior o a sí mismo');
        refs.add(expression);
      } else if (expression.name==='arguments') fail(expression,'arguments no se admite en un inicializador enum');
      return;
    case 'Literal': return;
    case 'MemberExpression': {
      const ref=staticMember(expression);
      if (ref?.object===enumName && local.has(ref.key)) {
        if (!previous.has(ref.key)) fail(expression,'Un inicializador enum no puede referenciar un miembro posterior o a sí mismo');
        // El identificador de la base representa el objeto enum y no el
        // miembro homónimo. Los nombres de propiedad no son referencias.
        return;
      }
      walk(expression.object);
      if (expression.computed) walk(expression.property);
      return;
    }
    case 'CallExpression':
      walk(expression.callee);
      for (const arg of expression.arguments) walk(arg.kind==='SpreadElement'?arg.argument:arg);
      return;
    case 'ParenthesizedExpression':
    case 'TsAsExpression':
    case 'TsSatisfiesExpression':
    case 'TsTypeAssertion':
    case 'TsNonNullExpression':
    case 'TsInstantiationExpression':
    case 'ChainExpression': walk(expression.expression); return;
    case 'UnaryExpression': walk(expression.argument); return;
    case 'BinaryExpression':
    case 'LogicalExpression': walk(expression.left); walk(expression.right); return;
    case 'ConditionalExpression': walk(expression.test); walk(expression.consequent); walk(expression.alternate); return;
    case 'TemplateLiteral': expression.expressions.forEach(walk); return;
    // Un ámbito nuevo, await/yield, this/super o escrituras necesitan
    // resolución/transformación adicional. No se emite JS incorrecto.
    default: fail(expression,'Forma de inicializador enum calculado aún no soportada: '+expression.kind);
  }
}

/** Una referencia externa puede designar un valor de cadena constante
 * que TypeScript resolvería por su binder, también entre módulos.
 * No inventar una asignación inversa para una referencia no resuelta.
 * Las llamadas y las operaciones numéricas explícitas son las formas
 * numéricas calculadas; la asignabilidad real se comprobará más tarde. */
function numericRuntime(expression: EcmaExpression, lookup: ConstantLookup, local: ReadonlySet<string>,
  state: EnumState, enumName: string, env: EnumEnvironment): boolean {
  const value=constant(expression,lookup);
  if (value!==undefined) return typeof value==='number';
  const recurse=(expr:EcmaExpression)=>numericRuntime(expr,lookup,local,state,enumName,env);
  switch (expression.kind) {
    case 'Identifier': return local.has(expression.name) ? state.members.has(expression.name) : env.numericNames.has(expression.name);
    case 'MemberExpression': {
      const ref=staticMember(expression);
      if (!ref) return false;
      const owner=ref.object===enumName?state:env.enums.get(ref.object);
      if (owner) return !owner.ambient && owner.members.has(ref.key);
      // Las constantes numéricas de la biblioteca estándar son cálculos
      // en runtime en TS; no se presupone que Math/Number no estén sombreados.
      if (!env.isGlobalName(ref.object)) return false;
      return (ref.object==='Math' && ['E','LN10','LN2','LOG10E','LOG2E','PI','SQRT1_2','SQRT2'].includes(ref.key)) ||
        (ref.object==='Number' && ['EPSILON','MAX_SAFE_INTEGER','MIN_SAFE_INTEGER','MAX_VALUE','MIN_VALUE','NaN','POSITIVE_INFINITY','NEGATIVE_INFINITY'].includes(ref.key));
    }
    case 'CallExpression': return true;
    case 'ParenthesizedExpression':
    case 'TsNonNullExpression':
    case 'TsSatisfiesExpression':
    case 'ChainExpression': return recurse(expression.expression);
    case 'TsAsExpression':
    case 'TsTypeAssertion': return true;
    case 'UnaryExpression': return ['+','-','~'].includes(expression.operator);
    case 'BinaryExpression':
      if (expression.operator==='+') return recurse(expression.left)&&recurse(expression.right);
      return ['-','*','/','%','**','&','|','^','<<','>>','>>>'].includes(expression.operator);
    case 'ConditionalExpression': return recurse(expression.consequent)&&recurse(expression.alternate);
    case 'LogicalExpression': return recurse(expression.left)&&recurse(expression.right);
    default: return false;
  }
}

export function planEnum(node: TsEnumDeclaration, env: EnumEnvironment, state: EnumState, emitBinding: boolean,
  topLevel: boolean, fail: Fail): EnumPlan {
  const local=new Set([...state.members.keys(),...node.members.map(enumMemberName)]);
  const lookup: ConstantLookup={
    name:id=>local.has(id)?state.members.get(id):env.constants.get(id),
    member:(id,key)=>id===node.id.name?state.members.get(key):env.enums.get(id)?.members.get(key),
  };
  const members: EnumMemberPlan[]=[];
  let previous: EnumConstant | undefined;
  for (const [index,member] of node.members.entries()) {
    const name=enumMemberName(member);
    if (state.members.has(name)) fail(member.key,'Miembro enum duplicado: '+name);
    let value: EnumConstant | undefined;
    const references=new Set<EcmaIdentifier>();
    if (member.initializer) {
      value=constant(member.initializer,lookup);
      if (value===undefined) {
        runtimeReferences(member.initializer,local,state.members,node.id.name,references,fail);
        if (node.ambient) fail(member.initializer,'Una enumeración ambient solo admite inicializadores constantes');
        if (!numericRuntime(member.initializer,lookup,local,state,node.id.name,env)) {
          fail(member.initializer,'Valor enum no resuelto: se requiere una constante local o un cálculo numérico explícito');
        }
      }
    } else if (!node.ambient) {
      if (index===0) {
        if (state.implicitFirst) fail(member,'Solo una declaración de una enumeración fusionada puede comenzar sin inicializador');
        state.implicitFirst=true;
        value=0;
      } else if (typeof previous==='number') value=previous+1;
      else fail(member,'El miembro enum necesita inicializador después de un valor de cadena o calculado');
    }
    state.members.set(name,value);
    previous=value;
    members.push({member,constant:value,references});
  }
  return {emitBinding,topLevel,members};
}
