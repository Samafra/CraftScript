export interface TypeVarType {
  kind: 'typeVar';
  name: string;
}

export interface FunctionType {
  kind: 'function';
  isAsync?: boolean;
  typeParams?: TypeVarType[];
  params: CraftType[];
  returnType: CraftType;
}

export interface PromiseType {
  kind: 'promise';
  valueType: CraftType;
}

export interface StructType {
  kind: 'struct';
  name: string;
  isAmbient?: boolean;
  typeParams?: TypeVarType[];
  genericBase?: StructType;
  typeArgs?: CraftType[];
  instances?: Array<{ args: CraftType[]; instance: StructType }>;
  fields: Map<string, CraftType>;
  methods: Map<string, FunctionType>;
}

export interface InterfaceType {
  kind: 'interface';
  name: string;
  typeParams?: TypeVarType[];
  genericBase?: InterfaceType;
  typeArgs?: CraftType[];
  instances?: Array<{ args: CraftType[]; instance: InterfaceType }>;
  fields: Map<string, CraftType>;
  methods: Map<string, FunctionType>;
}

export interface LiteralType {
  kind: 'literal';
  value: string | number | boolean;
}

export type CraftType =
  | { kind: 'primitive'; name: 'number' | 'string' | 'boolean' | 'void' | 'null' | 'unknown' }
  | LiteralType
  | { kind: 'array'; elementType: CraftType }
  | { kind: 'emptyArray' }
  | PromiseType
  | TypeVarType
  | StructType
  | InterfaceType
  | { kind: 'union'; types: CraftType[] }
  | FunctionType;

export const NUMBER_TYPE: CraftType = { kind: 'primitive', name: 'number' };
export const STRING_TYPE: CraftType = { kind: 'primitive', name: 'string' };
export const BOOLEAN_TYPE: CraftType = { kind: 'primitive', name: 'boolean' };
export const VOID_TYPE: CraftType = { kind: 'primitive', name: 'void' };
export const NULL_TYPE: CraftType = { kind: 'primitive', name: 'null' };
export const UNKNOWN_TYPE: CraftType = { kind: 'primitive', name: 'unknown' };
export const EMPTY_ARRAY_TYPE: CraftType = { kind: 'emptyArray' };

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
  if (type.kind === 'union') {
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

export function typeToString(type: CraftType): string {
  switch (type.kind) {
    case 'primitive':
      return type.name;
    case 'literal':
      return typeof type.value === 'string' ? JSON.stringify(type.value) : String(type.value);
    case 'typeVar':
      return type.name;
    case 'array':
      return type.elementType.kind === 'union'
        ? `(${typeToString(type.elementType)})[]`
        : `${typeToString(type.elementType)}[]`;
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
    case 'union':
      return type.types.map(typeToString).join(' | ');
    case 'function': {
      const tp =
        type.typeParams && type.typeParams.length > 0
          ? `<${type.typeParams.map((t) => t.name).join(', ')}>`
          : '';
      const params = type.params.map(typeToString).join(', ');
      return `${tp}(${params}) => ${typeToString(type.returnType)}`;
    }
  }
}

export function areTypesEqual(a: CraftType, b: CraftType): boolean {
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
    case 'union':
      return (
        b.kind === 'union' &&
        a.types.length === b.types.length &&
        a.types.every((t) => b.types.some((u) => areTypesEqual(t, u)))
      );
    case 'function':
      return (
        b.kind === 'function' &&
        (a.typeParams?.length ?? 0) === (b.typeParams?.length ?? 0) &&
        a.params.length === b.params.length &&
        areTypesEqual(a.returnType, b.returnType) &&
        a.params.every((p, i) => areTypesEqual(p, b.params[i]))
      );
  }
}

export function isAssignable(
  target: CraftType,
  source: CraftType,
  activePairs: Array<[CraftType, CraftType]> = []
): boolean {
  if (areTypesEqual(target, source)) return true;
  if (areTypesEqual(source, VOID_TYPE)) return false;
  if (areTypesEqual(target, UNKNOWN_TYPE)) return true;

  if (target.kind === 'promise' && source.kind === 'promise') {
    return isAssignable(target.valueType, source.valueType, activePairs);
  }

  if (source.kind === 'union') {
    return source.types.every((member) => isAssignable(target, member, activePairs));
  }

  if (target.kind === 'union') {
    return target.types.some((member) => isAssignable(member, source, activePairs));
  }

  if (source.kind === 'literal' && areTypesEqual(target, literalBase(source))) {
    return true;
  }

  if (target.kind === 'array' && source.kind === 'emptyArray') {
    return true;
  }

  // Subtipado estructural para interfaces (acepta structs o interfaces compatibles)
  if (target.kind === 'interface' && (source.kind === 'struct' || source.kind === 'interface')) {
    if (activePairs.some(([t, s]) => t === target && s === source)) {
      return true;
    }
    const nextPairs: Array<[CraftType, CraftType]> = [...activePairs, [target, source]];

    for (const [fieldName, targetFieldType] of target.fields) {
      const sourceFieldType = source.fields.get(fieldName);
      // Los campos pueden leerse Y escribirse por cualquiera de los alias.
      // La compatibilidad debe ser bidireccional; las firmas de métodos
      // conservan la contravarianza de parámetros y covarianza de resultados.
      if (!sourceFieldType ||
          !isAssignable(targetFieldType, sourceFieldType, nextPairs) ||
          !isAssignable(sourceFieldType, targetFieldType, nextPairs)) {
        return false;
      }
    }

    for (const [methodName, targetMethod] of target.methods) {
      const sourceMethod = source.methods.get(methodName);
      if (!sourceMethod || sourceMethod.params.length !== targetMethod.params.length) {
        return false;
      }
      for (let i = 0; i < targetMethod.params.length; i++) {
        if (!isAssignable(sourceMethod.params[i], targetMethod.params[i], nextPairs)) {
          return false;
        }
      }
      if (!isAssignable(targetMethod.returnType, sourceMethod.returnType, nextPairs)) {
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
    get methods() { return methods(); },
  };
  template.instances.push({ args: typeArgs, instance });
  return instance;
}

export function substituteType(type: CraftType, subst: Map<TypeVarType, CraftType>): CraftType {
  switch (type.kind) {
    case 'typeVar':
      return subst.get(type) ?? type;
    case 'primitive':
    case 'literal':
    case 'emptyArray':
      return type;
    case 'promise':
      return { kind: 'promise', valueType: substituteType(type.valueType, subst) };
    case 'array':
      return { kind: 'array', elementType: substituteType(type.elementType, subst) };
    case 'union':
      return makeUnion(type.types.map((t) => substituteType(t, subst)));
    case 'function':
      return {
        kind: 'function',
        isAsync: type.isAsync,
        typeParams: type.typeParams,
        params: type.params.map((p) => substituteType(p, subst)),
        returnType: substituteType(type.returnType, subst),
      };
    case 'struct':
      if (type.genericBase && type.typeArgs) {
        const newArgs = type.typeArgs.map((a) => substituteType(a, subst));
        return instantiateStruct(type.genericBase, newArgs);
      }
      return type;
    case 'interface':
      if (type.genericBase && type.typeArgs) {
        const newArgs = type.typeArgs.map((a) => substituteType(a, subst));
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
    case 'union':
      return type.types.some(hasTypeVar);
    case 'function':
      return type.params.some(hasTypeVar) || hasTypeVar(type.returnType);
    case 'struct':
    case 'interface':
      return type.typeArgs ? type.typeArgs.some(hasTypeVar) : false;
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
    if (pattern.params.length === actual.params.length) {
      pattern.params.forEach((pp, idx) => unifyTypes(pp, actual.params[idx], inferred));
      unifyTypes(pattern.returnType, actual.returnType, inferred);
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