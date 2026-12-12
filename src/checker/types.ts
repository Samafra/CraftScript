export type CraftType =
  | { kind: 'primitive'; name: 'number' | 'string' | 'boolean' | 'void' | 'null' }
  | { kind: 'array'; elementType: CraftType }
  | { kind: 'emptyArray' }
  | { kind: 'struct'; name: string; fields: Map<string, CraftType>; methods: Map<string, Extract<CraftType, { kind: 'function' }>>; }
  | { kind: 'union'; types: CraftType[] }
  | { kind: 'function'; params: CraftType[]; returnType: CraftType };

export const NUMBER_TYPE: CraftType = { kind: 'primitive', name: 'number' };
export const STRING_TYPE: CraftType = { kind: 'primitive', name: 'string' };
export const BOOLEAN_TYPE: CraftType = { kind: 'primitive', name: 'boolean' };
export const VOID_TYPE: CraftType = { kind: 'primitive', name: 'void' };
export const NULL_TYPE: CraftType = { kind: 'primitive', name: 'null' };
export const EMPTY_ARRAY_TYPE: CraftType = { kind: 'emptyArray' };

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

  if (unique.length === 1) {
    return unique[0];
  }
  return { kind: 'union', types: unique };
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
    case 'array':
      return type.elementType.kind === 'union'
        ? `(${typeToString(type.elementType)})[]`
        : `${typeToString(type.elementType)}[]`;
    case 'emptyArray':
      return '[]';
    case 'struct':
      return type.name;
    case 'union':
      return type.types.map(typeToString).join(' | ');
    case 'function': {
      const params = type.params.map(typeToString).join(', ');
      return `(${params}) => ${typeToString(type.returnType)}`;
    }
  }
}

export function areTypesEqual(a: CraftType, b: CraftType): boolean {
  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case 'primitive':
      return b.kind === 'primitive' && a.name === b.name;
    case 'emptyArray':
      return b.kind === 'emptyArray';
    case 'struct':
      return b.kind === 'struct' && a === b;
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
        a.params.length === b.params.length &&
        areTypesEqual(a.returnType, b.returnType) &&
        a.params.every((p, i) => areTypesEqual(p, b.params[i]))
      );
  }
}

export function isAssignable(target: CraftType, source: CraftType): boolean {
  if (areTypesEqual(target, source)) return true;

  if (source.kind === 'union') {
    return source.types.every((member) => isAssignable(target, member));
  }

  if (target.kind === 'union') {
    return target.types.some((member) => isAssignable(member, source));
  }

  if (target.kind === 'array' && source.kind === 'emptyArray') {
    return true;
  }

  return false;
}