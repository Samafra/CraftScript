import type { Position } from '../parser/ast.js';
import { CraftError } from '../utils/errors.js';

export interface TypeVarType {
  kind: 'typeVar';
  name: string;
}

export interface FunctionType {
  kind: 'function';
  isAsync?: boolean;
  typeParams?: TypeVarType[];
  params: CraftType[];
  // Los tipos son los declarados; solo las posiciones del sufijo admiten omisión.
  requiredParams?: number;
  // Parámetros omitibles con el tipo declarado, sin null implícito.
  defaultParams?: number[];
  returnType: CraftType;
}

export interface PromiseType {
  kind: 'promise';
  valueType: CraftType;
}

export interface StructType {
  kind: 'struct';
  name: string;
  membersResolved?: boolean;
  isAmbient?: boolean;
  typeParams?: TypeVarType[];
  genericBase?: StructType;
  typeArgs?: CraftType[];
  instances?: Array<{ args: CraftType[]; instance: StructType }>;
  fields: Map<string, CraftType>;
  optionalFields?: Set<string>;
  memberOrigins?: ReadonlyMap<string, Position & { filePath: string }>;
  methods: Map<string, FunctionType>;
}

export interface InterfaceType {
  kind: 'interface';
  name: string;
  membersResolved?: boolean;
  typeParams?: TypeVarType[];
  genericBase?: InterfaceType;
  typeArgs?: CraftType[];
  instances?: Array<{ args: CraftType[]; instance: InterfaceType }>;
  fields: Map<string, CraftType>;
  optionalFields?: Set<string>;
  memberOrigins?: ReadonlyMap<string, Position & { filePath: string }>;
  methods: Map<string, FunctionType>;
}

export interface LiteralType {
  kind: 'literal';
  value: string | number | boolean;
}

// Una intersección conserva los contratos originales; no es un constructor.
// Los mapas se proyectan al consultarlos, cuando los shells adelantados ya
// tienen sus campos y métodos. También puede contener parámetros genéricos.
export interface IntersectionType {
  kind: 'intersection';
  types: CraftType[];
  position: Position & { filePath?: string };
  readonly name: string;
  readonly fields: Map<string, CraftType>;
  readonly optionalFields?: Set<string>;
  readonly methods: Map<string, FunctionType>;
}

export type RecordType = StructType | InterfaceType | IntersectionType;

export function isRecordType(type: CraftType): type is RecordType {
  return type.kind === 'struct' || type.kind === 'interface' ||
    (type.kind === 'intersection' && type.types.some(isRecordType));
}

// La ausencia es distinta de un campo obligatorio cuyo valor admite null.
export function isOptionalField(type: RecordType, name: string): boolean {
  return type.optionalFields?.has(name) ?? false;
}

export interface TupleType {
  kind: 'tuple';
  elements: CraftType[];
  position?: Position & { filePath?: string };
}

export type CraftType =
  | { kind: 'primitive'; name: 'number' | 'string' | 'boolean' | 'void' | 'null' | 'unknown' }
  | LiteralType
  | { kind: 'array'; elementType: CraftType }
  | TupleType
  | { kind: 'emptyArray' }
  | PromiseType
  | TypeVarType
  | StructType
  | InterfaceType
  | IntersectionType
  | { kind: 'union'; types: CraftType[] }
  | FunctionType;

export const NUMBER_TYPE: CraftType = { kind: 'primitive', name: 'number' };
export const STRING_TYPE: CraftType = { kind: 'primitive', name: 'string' };
export const BOOLEAN_TYPE: CraftType = { kind: 'primitive', name: 'boolean' };
export const VOID_TYPE: CraftType = { kind: 'primitive', name: 'void' };
export const NULL_TYPE: CraftType = { kind: 'primitive', name: 'null' };
export const UNKNOWN_TYPE: CraftType = { kind: 'primitive', name: 'unknown' };
export const EMPTY_ARRAY_TYPE: CraftType = { kind: 'emptyArray' };

// Las uniones formadas exclusivamente por tuplas garantizan una colección
// en todas sus alternativas, aunque difieran en longitud o tipos posicionales.
export function tupleAlternatives(type: CraftType): TupleType[] | undefined {
  if (type.kind === 'tuple') return [type];
  if (type.kind === 'union' && type.types.length &&
      type.types.every((t): t is TupleType => t.kind === 'tuple')) return type.types;
  return undefined;
}

export function tupleBindingType(shapes: TupleType[], index: number, rest: boolean): CraftType | undefined {
  if (rest) return makeUnion(shapes.map(t => ({ kind: 'tuple', elements: t.elements.slice(index) })));
  if (shapes.some(t => index >= t.elements.length)) return undefined;
  return makeUnion(shapes.map(t => t.elements[index]));
}

export function literalBase(type: LiteralType): CraftType {
  if (typeof type.value === 'number') return NUMBER_TYPE;
  if (typeof type.value === 'boolean') return BOOLEAN_TYPE;
  return STRING_TYPE;
}

// Las uniones finitas son conjuntos de valores, no tipos nominales.
export function makeUnion(types: CraftType[]): CraftType {
  const unique: CraftType[] = [];

  const add = (t: CraftType) => {
    if (t.kind === 'union') {
      t.types.forEach(add);
      return;
    }
    if (!unique.some((existing) => areTypesEqual(existing, t))) {
      unique.push(t);
    }
  };

  types.forEach(add);

  if (unique.some(t => t.kind === 'literal' && t.value === true) &&
      unique.some(t => t.kind === 'literal' && t.value === false)) {
    add(BOOLEAN_TYPE);
  }
  const normalized = unique.filter(t =>
    t.kind !== 'literal' || !unique.some(u => areTypesEqual(u, literalBase(t)))
  );
  if (normalized.length === 1) return normalized[0];
  return { kind: 'union', types: normalized };
}

function intersectionError(position: IntersectionType['position'], message: string): CraftError {
  const error = new CraftError('TypeChecker', message, position.line, position.column);
  if (position.filePath) error.filePath = position.filePath;
  return error;
}

// Combina una alternativa de cada unión. Una combinación disjunta se
// descarta; si no queda ninguna, se diagnostica en lugar de fabricar never.
export function makeIntersection(types: CraftType[], position: IntersectionType['position']): CraftType {
  function flatten(parts: CraftType[]): CraftType[] {
    const result: CraftType[] = [];
    const add = (part: CraftType): void => {
      if (part.kind === 'intersection') part.types.forEach(add);
      else if (!result.some(t => areTypesEqual(t, part))) result.push(part);
    };
    parts.forEach(add);
    return result;
  }

  function build(parts: CraftType[]): CraftType {
    const remaining = flatten(parts);
    if (remaining.length === 1) return remaining[0];
    const result: IntersectionType = {
      kind: 'intersection', types: remaining, position,
      get name() { return typeToString(this); },
      get fields() { return mergeIntersectionMembers(this).fields; },
      get optionalFields() { return mergeIntersectionMembers(this).optionalFields; },
      get methods() { return mergeIntersectionMembers(this).methods; },
    };
    return result;
  }

  types = flatten(types);
  if (types.some(t => areTypesEqual(t, VOID_TYPE))) {
    throw intersectionError(position, "El tipo 'void' no puede formar parte de una intersección");
  }

  // Una unión que depende de parámetros debe conservarse hasta instanciarla.
  // Distribuir T & (number | string) ahora fabricaría dos ramas; sustituir T
  // por number haría fallar la segunda aunque la primera sea válida.
  if (types.some(t => t.kind === 'union') && types.some(hasTypeVar)) {
    const deferred = types.filter(hasTypeVar);
    const known = types.filter(t => !hasTypeVar(t));
    const reduced = known.length > 1 ? makeIntersection(known, position) : known[0];
    return build(reduced ? [reduced, ...deferred] : deferred);
  }

  function combine(parts: CraftType[]): CraftType | undefined {
    const unique = flatten(parts);
    const variables = unique.filter(t => t.kind === 'typeVar');
    let concrete = unique.filter(t => t.kind !== 'typeVar');
    if (concrete.some(t => areTypesEqual(t, VOID_TYPE))) return undefined;

    if (concrete.length > 1) {
      if (concrete.every(t => t.kind === 'struct' || t.kind === 'interface')) {
        // Los structs tienen identidad nominal. Una intersección no puede
        // convertir una instancia de un constructor en la de otro.
        if (concrete.filter(t => t.kind === 'struct').length > 1) return undefined;
      } else if (concrete.every(t => t.kind === 'literal' || t.kind === 'primitive')) {
        const literals = concrete.filter(t => t.kind === 'literal');
        if (literals.length > 1) return undefined;
        if (literals.length === 1 && concrete.every(t =>
          t === literals[0] || areTypesEqual(t, literalBase(literals[0])))) {
          concrete = literals;
        } else {
          return undefined;
        }
      } else {
        // Los arreglos son invariantes y no hay sobrecarga de funciones ni
        // combinación de formas heterogéneas que no sean registros.
        return undefined;
      }
    }

    return build([...concrete, ...variables]);
  }

  let alternatives: CraftType[] = [];
  for (const type of types) {
    const members = type.kind === 'union' ? type.types : [type];
    if (!alternatives.length) {
      alternatives = members;
      continue;
    }
    const next: CraftType[] = [];
    for (const left of alternatives) {
      for (const right of members) {
        const merged = combine([left, right]);
        if (merged && !next.some(t => areTypesEqual(t, merged))) next.push(merged);
        if (next.length > 256) {
          throw intersectionError(position, 'Intersección demasiado compleja: más de 256 alternativas');
        }
      }
    }
    if (!next.length) {
      throw intersectionError(position,
        `Intersección incompatible: '${types.map(typeToString).join(' & ')}' no tiene una combinación admitida`);
    }
    alternatives = next;
  }
  return makeUnion(alternatives);
}

// Campos mutables: se exige identidad, y no se permite que el mismo nombre
// sea a la vez campo y método. Las sobrecargas requieren una fase propia.
function mergeIntersectionMembers(type: IntersectionType): {
  fields: Map<string, CraftType>;
  optionalFields: Set<string>;
  methods: Map<string, FunctionType>;
} {
  const fields = new Map<string, CraftType>();
  const optionalFields = new Set<string>();
  const methods = new Map<string, FunctionType>();
  for (const part of type.types) {
    if (!isRecordType(part)) continue;
    for (const [name, field] of part.fields) {
      const previous = fields.get(name);
      if (methods.has(name) || (previous && !areTypesEqual(previous, field))) {
        throw intersectionError(type.position, `Intersección incompatible: conflicto en el campo '${name}'`);
      }
      // Solo es opcional cuando todos los contratos de ese campo lo son.
      if (!previous && isOptionalField(part, name)) optionalFields.add(name);
      if (!isOptionalField(part, name)) optionalFields.delete(name);
      fields.set(name, field);
    }
    for (const [name, method] of part.methods) {
      const previous = methods.get(name);
      if (fields.has(name) || (previous && !areTypesEqual(previous, method))) {
        throw intersectionError(type.position, `Intersección incompatible: conflicto en el método '${name}' (sin sobrecargas)`);
      }
      methods.set(name, method);
    }
  }
  return { fields, methods, optionalFields };
}

const validatedIntersections = new WeakSet<IntersectionType>();
const validatingIntersections = new WeakSet<IntersectionType>();
// Las intersecciones nominales pueden validar otras especializaciones que
// no son el mismo objeto. Limitar esa expansión, no únicamente los ciclos
// exactos, evita RangeError al enfrentarse a contratos recursivos crecientes.
const intersectionValidationStack: IntersectionType[] = [];
const MAX_INTERSECTION_VALIDATION_DEPTH = 32;
const MAX_STRUCTURAL_DEPTH = 64;
const MAX_EXPANDING_PAIRS = 4;

export function validateIntersection(type: IntersectionType): void {
  if (validatedIntersections.has(type) || validatingIntersections.has(type)) return;
  const records = type.types.filter((t): t is StructType | InterfaceType =>
    t.kind === 'struct' || t.kind === 'interface');
  // Alias definidos antes de sus componentes: no sellar un mapa incompleto.
  if (records.some(t => (t.genericBase ?? t).membersResolved === false)) return;
  if (intersectionValidationStack.length >= MAX_INTERSECTION_VALIDATION_DEPTH ||
      intersectionValidationStack.filter(t => sameRecordFamily(t, type)).length >= MAX_EXPANDING_PAIRS) {
    throw intersectionError(type.position, 'Intersección demasiado compleja: validación recursiva de contratos');
  }
  validatingIntersections.add(type);
  intersectionValidationStack.push(type);
  try {
    mergeIntersectionMembers(type);
    const nominal = records.find(t => t.kind === 'struct');
    if (nominal && records.some(t => !isAssignable(t, nominal))) {
      throw intersectionError(type.position,
        `Intersección incompatible: el struct '${nominal.name}' no satisface todos los contratos`);
    }
    validatedIntersections.add(type);
  } finally {
    intersectionValidationStack.pop();
    validatingIntersections.delete(type);
  }
}

// Resta los valores ya cubiertos. Una cadena o un número abiertos no
// pueden representar 'todos salvo X'; se conservan sin estrechar.
export function subtractLiterals(type: CraftType, excluded: CraftType[]): CraftType | undefined {
  if (type.kind === 'union') {
    const remaining = type.types.map(t => subtractLiterals(t, excluded))
      .filter((t): t is CraftType => t !== undefined);
    return remaining.length ? makeUnion(remaining) : undefined;
  }
  if (excluded.some(t => areTypesEqual(t, type))) return undefined;
  if (areTypesEqual(type, BOOLEAN_TYPE)) {
    const remaining = [true, false].filter(value =>
      !excluded.some(t => t.kind === 'literal' && t.value === value));
    return remaining.length ? makeUnion(remaining.map(value => ({ kind: 'literal', value }))) : undefined;
  }
  return type;
}

export function containsNull(type: CraftType): boolean {
  if (areTypesEqual(type, NULL_TYPE)) return true;
  if (type.kind === 'union' || type.kind === 'intersection') {
    return type.types.some((t) => containsNull(t));
  }
  return false;
}

export function removeNull(type: CraftType): CraftType {
  if (type.kind !== 'union') return type;
  const remaining = type.types.filter((t) => !areTypesEqual(t, NULL_TYPE));
  if (remaining.length === 0) return type;
  return makeUnion(remaining);
}

export function requiredArgumentCount(type: FunctionType): number {
  return type.requiredParams ?? type.params.length;
}

export function acceptsArgumentCount(type: FunctionType, count: number): boolean {
  return count >= requiredArgumentCount(type) && count <= type.params.length;
}

// Tanto el binding local como un argumento explícito aceptan null si el
// parámetro es opcional; T | null obligatorio NO permite omitirlo.
export function parameterType(type: FunctionType, index: number): CraftType {
  const declared = type.params[index];
  return index < requiredArgumentCount(type) || type.defaultParams?.includes(index)
    ? declared : makeUnion([declared, NULL_TYPE]);
}

export function typeToString(type: CraftType): string {
  switch (type.kind) {
    case 'primitive':
      return type.name;
    case 'literal':
      return typeof type.value === 'string' ? JSON.stringify(type.value) : String(type.value);
    case 'typeVar':
      return type.name;
    case 'array':
      return type.elementType.kind === 'union' || type.elementType.kind === 'intersection' || type.elementType.kind === 'function'
        ? `(${typeToString(type.elementType)})[]`
        : `${typeToString(type.elementType)}[]`;
    case 'tuple':
      return `[${type.elements.map(typeToString).join(', ')}]`;
    case 'emptyArray':
      return '[]';
    case 'promise':
      return `Promise<${typeToString(type.valueType)}>`;
    case 'struct':
    case 'interface':
      if (type.typeArgs && type.typeArgs.length > 0) {
        return `${type.name}<${type.typeArgs.map(typeToString).join(', ')}>`;
      }
      return type.name;
    case 'intersection':
      return type.types.map(t => t.kind === 'function' || t.kind === 'union' ? `(${typeToString(t)})` : typeToString(t)).join(' & ');
    case 'union':
      return type.types.map(t => t.kind === 'function' ? `(${typeToString(t)})` : typeToString(t)).join(' | ');
    case 'function': {
      const tp =
        type.typeParams && type.typeParams.length > 0
          ? `<${type.typeParams.map((t) => t.name).join(', ')}>`
          : '';
      const params = type.params.map((p, i) => {
        const rendered = typeToString(p);
        if (i < requiredArgumentCount(type)) return rendered;
        const marker = type.defaultParams?.includes(i) ? '=' : '?';
        return ['union', 'intersection', 'function'].includes(p.kind) ? `(${rendered})${marker}` : `${rendered}${marker}`;
      }).join(', ');
      return `${tp}(${params}) => ${typeToString(type.returnType)}`;
    }
  }
}

export function areTypesEqual(a: CraftType, b: CraftType): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case 'primitive':
      return b.kind === 'primitive' && a.name === b.name;
    case 'literal':
      return b.kind === 'literal' && a.value === b.value;
    case 'emptyArray':
      return b.kind === 'emptyArray';
    case 'promise':
      return b.kind === 'promise' && areTypesEqual(a.valueType, b.valueType);
    case 'typeVar':
      return b.kind === 'typeVar' && a === b;
    case 'struct':
    case 'interface':
      return b.kind === a.kind && a === b;
    case 'array':
      return b.kind === 'array' && areTypesEqual(a.elementType, b.elementType);
    case 'tuple':
      return b.kind === 'tuple' && a.elements.length === b.elements.length &&
        a.elements.every((t, i) => areTypesEqual(t, b.elements[i]));
    case 'intersection':
    case 'union':
      return (
        b.kind === a.kind &&
        a.types.length === b.types.length &&
        a.types.every((t) => b.types.some((u) => areTypesEqual(t, u)))
      );
    case 'function':
      return (
        b.kind === 'function' &&
        (a.typeParams?.length ?? 0) === (b.typeParams?.length ?? 0) &&
        a.params.length === b.params.length &&
        requiredArgumentCount(a) === requiredArgumentCount(b) &&
        areTypesEqual(a.returnType, b.returnType) &&
        a.params.every((_, i) => areTypesEqual(parameterType(a, i), parameterType(b, i)))
      );
  }
}

// Comparar familias de registros permite detectar una recursión que crea
// A<T[]>, A<T[][]>, ... sin repetir jamás la misma instancia. Ante una
// expansión no demostrable, rechazar la asignación en vez de asumirla.
function sameRecordFamily(a: CraftType, b: CraftType): boolean {
  if (a === b) return true;
  if ((a.kind === 'struct' || a.kind === 'interface') && b.kind === a.kind) {
    return (a.genericBase ?? a) === (b.genericBase ?? b);
  }
  if (a.kind === 'intersection' && b.kind === 'intersection') {
    return a.types.length === b.types.length &&
      a.types.every(part => b.types.some(other => sameRecordFamily(part, other)));
  }
  return false;
}

// Toda llamada permitida por el destino debe ser admitida por el origen.
function acceptsSignature(target: FunctionType, source: FunctionType, activePairs: Array<[CraftType, CraftType]>): boolean {
  return requiredArgumentCount(source) <= requiredArgumentCount(target) &&
    source.params.length >= target.params.length &&
    target.params.every((_, i) => isAssignable(parameterType(source, i), parameterType(target, i), activePairs)) &&
    isAssignable(target.returnType, source.returnType, activePairs);
}

export function isAssignable(
  target: CraftType,
  source: CraftType,
  activePairs: Array<[CraftType, CraftType]> = []
): boolean {
  if (target.kind === 'intersection') validateIntersection(target);
  if (source.kind === 'intersection') validateIntersection(source);
  if (areTypesEqual(target, source)) return true;
  if (areTypesEqual(source, VOID_TYPE)) return false;
  if (areTypesEqual(target, UNKNOWN_TYPE)) return true;

  if (target.kind === 'promise' && source.kind === 'promise') {
    return isAssignable(target.valueType, source.valueType, activePairs);
  }

  if (source.kind === 'union') {
    return source.types.every((member) => isAssignable(target, member, activePairs));
  }

  if (target.kind === 'intersection') {
    return target.types.every(member => isAssignable(member, source, activePairs));
  }

  if (source.kind === 'intersection' &&
      source.types.some(member => isAssignable(target, member, activePairs))) {
    return true;
  }

  if (target.kind === 'union') {
    return target.types.some((member) => isAssignable(member, source, activePairs));
  }

  if (source.kind === 'literal' && areTypesEqual(target, literalBase(source))) {
    return true;
  }

  // Como los arrays son mutables, no pueden ser alias de una tupla,
  // ni una tupla puede ser covariante en sus posiciones.
  if ((target.kind === 'array' || (target.kind === 'tuple' && !target.elements.length)) && source.kind === 'emptyArray') {
    return true;
  }

  // Contravarianza de parámetros y covarianza del resultado también en
  // firmas obligatorias. No se pierde el contrato de aridad ni se convierte
  // un valor polimórfico en monomórfico aquí: eso requiere contextualización
  // de una expresión concreta, no una conversión de campos mutables.
  if (target.kind === 'function' && source.kind === 'function' &&
      !target.typeParams?.length && !source.typeParams?.length) {
    return acceptsSignature(target, source, activePairs);
  }

  // Subtipado estructural para interfaces (acepta structs o interfaces compatibles)
  if (target.kind === 'interface' && isRecordType(source)) {
    if (activePairs.some(([t, s]) => t === target && s === source)) {
      return true;
    }
    if (activePairs.length >= MAX_STRUCTURAL_DEPTH ||
        activePairs.filter(([t, s]) => sameRecordFamily(t, target) && sameRecordFamily(s, source)).length >= MAX_EXPANDING_PAIRS) {
      return false;
    }
    const nextPairs: Array<[CraftType, CraftType]> = [...activePairs, [target, source]];

    for (const [fieldName, targetFieldType] of target.fields) {
      const sourceFieldType = source.fields.get(fieldName);
      // Los campos pueden leerse Y escribirse por cualquiera de los alias.
      // La compatibilidad debe ser bidireccional; las firmas de métodos
      // conservan la contravarianza de parámetros y covarianza de resultados.
      // Incluso los campos opcionales exigen un slot declarado: un alias
      // mutable no puede inventar campos ocultos de un tipo desconocido.
      if (!sourceFieldType ||
          (isOptionalField(source, fieldName) && !isOptionalField(target, fieldName)) ||
          !isAssignable(targetFieldType, sourceFieldType, nextPairs) ||
          !isAssignable(sourceFieldType, targetFieldType, nextPairs)) {
        return false;
      }
    }

    for (const [methodName, targetMethod] of target.methods) {
      const sourceMethod = source.methods.get(methodName);
      if (!sourceMethod || !acceptsSignature(targetMethod, sourceMethod, nextPairs)) {
        return false;
      }
    }

    return true;
  }

  return false;
}

// Una instancia puede aparecer durante el registro de los campos, cuando
// su plantilla todavía está vacía (por ejemplo, un alias adelantado).
// La proyección perezosa conserva la identidad de la instancia y nunca
// congela una copia incompleta. Solo se recalcula si la plantilla crece.
function projectedMembers<T extends CraftType>(source: Map<string, T>, subst: Map<TypeVarType, CraftType>): () => Map<string, T> {
  let cached = new Map<string, T>();
  let size = -1;
  return () => {
    if (size !== source.size) {
      cached = new Map([...source].map(([name, value]) => [name, substituteType(value, subst) as T]));
      size = source.size;
    }
    return cached;
  };
}

export function instantiateStruct(template: StructType, typeArgs: CraftType[]): StructType {
  template.instances ??= [];
  const existing = template.instances.find(entry =>
    entry.args.length === typeArgs.length && entry.args.every((arg, i) => areTypesEqual(arg, typeArgs[i])));
  if (existing) return existing.instance;

  const subst = new Map<TypeVarType, CraftType>();
  (template.typeParams ?? []).forEach((tp, idx) => subst.set(tp, typeArgs[idx]));
  const fields = projectedMembers(template.fields, subst);
  const methods = projectedMembers(template.methods, subst);
  const instance: StructType = {
    kind: 'struct', name: template.name, isAmbient: template.isAmbient,
    genericBase: template, typeArgs,
    get fields() { return fields(); },
    get optionalFields() { return template.optionalFields; },
    get methods() { return methods(); },
  };
  template.instances.push({ args: typeArgs, instance });
  return instance;
}

export function instantiateInterface(template: InterfaceType, typeArgs: CraftType[]): InterfaceType {
  template.instances ??= [];
  const existing = template.instances.find(entry =>
    entry.args.length === typeArgs.length && entry.args.every((arg, i) => areTypesEqual(arg, typeArgs[i])));
  if (existing) return existing.instance;

  const subst = new Map<TypeVarType, CraftType>();
  (template.typeParams ?? []).forEach((tp, idx) => subst.set(tp, typeArgs[idx]));
  const fields = projectedMembers(template.fields, subst);
  const methods = projectedMembers(template.methods, subst);
  const instance: InterfaceType = {
    kind: 'interface', name: template.name, genericBase: template, typeArgs,
    get fields() { return fields(); },
    get optionalFields() { return template.optionalFields; },
    get methods() { return methods(); },
  };
  template.instances.push({ args: typeArgs, instance });
  return instance;
}

export function substituteType(type: CraftType, subst: Map<TypeVarType, CraftType>, position?: IntersectionType['position']): CraftType {
  switch (type.kind) {
    case 'typeVar':
      return subst.get(type) ?? type;
    case 'primitive':
    case 'literal':
    case 'emptyArray':
      return type;
    case 'promise':
      return { kind: 'promise', valueType: substituteType(type.valueType, subst, position) };
    case 'array':
      return { kind: 'array', elementType: substituteType(type.elementType, subst, position) };
    case 'tuple': {
      const elements = type.elements.map(t => substituteType(t, subst, position));
      if (elements.some(t => areTypesEqual(t, VOID_TYPE))) {
        const origin = position ?? type.position ?? { line: 1, column: 1 };
        const error = new CraftError('TypeChecker', "Una tupla no puede contener elementos de tipo 'void'", origin.line, origin.column);
        if ('filePath' in origin && origin.filePath) error.filePath = origin.filePath;
        throw error;
      }
      return { kind: 'tuple', elements, position: position ?? type.position };
    }
    case 'union':
      return makeUnion(type.types.map((t) => substituteType(t, subst, position)));
    case 'intersection':
      return makeIntersection(type.types.map(t => substituteType(t, subst, position)), position ?? type.position);
    case 'function':
      return {
        kind: 'function',
        isAsync: type.isAsync,
        typeParams: type.typeParams,
        params: type.params.map((p) => substituteType(p, subst, position)),
        ...(type.requiredParams === undefined ? {} : { requiredParams: type.requiredParams }),
        ...(type.defaultParams ? { defaultParams: type.defaultParams } : {}),
        returnType: substituteType(type.returnType, subst, position),
      };
    case 'struct':
      if (type.genericBase && type.typeArgs) {
        const newArgs = type.typeArgs.map((a) => substituteType(a, subst, position));
        return instantiateStruct(type.genericBase, newArgs);
      }
      return type;
    case 'interface':
      if (type.genericBase && type.typeArgs) {
        const newArgs = type.typeArgs.map((a) => substituteType(a, subst, position));
        return instantiateInterface(type.genericBase, newArgs);
      }
      return type;
  }
}

export function hasTypeVar(type: CraftType): boolean {
  switch (type.kind) {
    case 'typeVar':
      return true;
    case 'primitive':
    case 'literal':
    case 'emptyArray':
      return false;
    case 'promise':
      return hasTypeVar(type.valueType);
    case 'array':
      return hasTypeVar(type.elementType);
    case 'tuple':
      return type.elements.some(hasTypeVar);
    case 'intersection':
    case 'union':
      return type.types.some(hasTypeVar);
    case 'function':
      return type.params.some(hasTypeVar) || hasTypeVar(type.returnType);
    case 'struct':
    case 'interface':
      return type.typeArgs ? type.typeArgs.some(hasTypeVar) : false;
  }
}

// A diferencia de hasTypeVar, distingue las variables que estamos
// deduciendo en una llamada de los parámetros ya válidos del ámbito léxico.
export function mentionsTypeVariables(type: CraftType, variables: ReadonlySet<TypeVarType>): boolean {
  if (!variables.size) return false;
  switch (type.kind) {
    case 'typeVar': return variables.has(type);
    case 'promise': return mentionsTypeVariables(type.valueType, variables);
    case 'array': return mentionsTypeVariables(type.elementType, variables);
    case 'tuple': return type.elements.some(t => mentionsTypeVariables(t, variables));
    case 'union':
    case 'intersection': return type.types.some(t => mentionsTypeVariables(t, variables));
    case 'function':
      return type.params.some(t => mentionsTypeVariables(t, variables)) ||
        mentionsTypeVariables(type.returnType, variables);
    case 'struct':
    case 'interface': return !!type.typeArgs?.some(t => mentionsTypeVariables(t, variables));
    default: return false;
  }
}

export function unifyTypes(
  pattern: CraftType,
  actual: CraftType,
  inferred: Map<TypeVarType, CraftType>
): void {
  if (actual.kind === 'emptyArray') return;

  if (pattern.kind === 'typeVar') {
    const existing = inferred.get(pattern);
    if (!existing) {
      inferred.set(pattern, actual);
    } else if (!isAssignable(existing, actual) && isAssignable(actual, existing)) {
      inferred.set(pattern, actual);
    }
    return;
  }

  if (pattern.kind === 'promise' && actual.kind === 'promise') {
    unifyTypes(pattern.valueType, actual.valueType, inferred);
    return;
  }

  if (pattern.kind === 'tuple' && actual.kind === 'tuple') {
    if (pattern.elements.length === actual.elements.length) {
      pattern.elements.forEach((element, i) => unifyTypes(element, actual.elements[i], inferred));
    }
    return;
  }

  if (pattern.kind === 'array' && actual.kind === 'array') {
    unifyTypes(pattern.elementType, actual.elementType, inferred);
    return;
  }

  if (
    (pattern.kind === 'struct' && actual.kind === 'struct') ||
    (pattern.kind === 'interface' && actual.kind === 'interface')
  ) {
    if (
      pattern.genericBase &&
      pattern.genericBase === actual.genericBase &&
      pattern.typeArgs &&
      actual.typeArgs
    ) {
      pattern.typeArgs.forEach((pa, idx) => {
        unifyTypes(pa, actual.typeArgs![idx], inferred);
      });
    }
    return;
  }

  if (pattern.kind === 'function' && actual.kind === 'function') {
    // No introducir los parámetros ligados de otra función en la
    // sustitución del llamador. El checker especializa primero callbacks.
    if (actual.typeParams?.length || pattern.typeParams?.length) return;
    if (requiredArgumentCount(actual) <= requiredArgumentCount(pattern) && actual.params.length >= pattern.params.length) {
      pattern.params.forEach((pp, idx) => unifyTypes(pp, actual.params[idx], inferred));
      unifyTypes(pattern.returnType, actual.returnType, inferred);
    }
    return;
  }

  if (pattern.kind === 'intersection') {
    const actualParts = actual.kind === 'intersection' ? actual.types : [actual];
    for (const member of pattern.types) {
      if (member.kind === 'typeVar') {
        unifyTypes(member, actual, inferred);
      } else {
        const matching = actualParts.find(part => areTypesEqual(member, part) ||
          ((member.kind === 'struct' || member.kind === 'interface') &&
           (part.kind === 'struct' || part.kind === 'interface') &&
           member.genericBase && member.genericBase === part.genericBase));
        if (matching) unifyTypes(member, matching, inferred);
      }
    }
    return;
  }

  if (pattern.kind === 'union') {
    const genericMembers = pattern.types.filter(hasTypeVar);
    const concreteMembers = pattern.types.filter((m) => !hasTypeVar(m));

    if (actual.kind === 'union') {
      const remainingActual = actual.types.filter(
        (am) => !concreteMembers.some((cm) => areTypesEqual(cm, am) ||
          (am.kind === 'literal' && isAssignable(cm, am)))
      );
      if (genericMembers.length === 1 && remainingActual.length > 0) {
        unifyTypes(genericMembers[0], makeUnion(remainingActual), inferred);
      }
    } else {
      if (concreteMembers.some((cm) => areTypesEqual(cm, actual) ||
        (actual.kind === 'literal' && isAssignable(cm, actual)))) {
        return;
      }
      if (genericMembers.length === 1) {
        unifyTypes(genericMembers[0], actual, inferred);
      }
    }
  }
}