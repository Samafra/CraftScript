import { TypeNode } from '../parser/ast.js';

export type CraftType =
  | { kind: 'primitive'; name: 'number' | 'string' | 'boolean' | 'void' }
  | { kind: 'array'; elementType: CraftType }
  | { kind: 'emptyArray' }
  | { kind: 'function'; params: CraftType[]; returnType: CraftType };

export const NUMBER_TYPE: CraftType = { kind: 'primitive', name: 'number' };
export const STRING_TYPE: CraftType = { kind: 'primitive', name: 'string' };
export const BOOLEAN_TYPE: CraftType = { kind: 'primitive', name: 'boolean' };
export const VOID_TYPE: CraftType = { kind: 'primitive', name: 'void' };
export const EMPTY_ARRAY_TYPE: CraftType = { kind: 'emptyArray' };

export function resolveTypeNode(node: TypeNode): CraftType {
  if (node.kind === 'PrimitiveType') {
    return { kind: 'primitive', name: node.name };
  }
  return {
    kind: 'array',
    elementType: resolveTypeNode(node.elementType),
  };
}

export function typeToString(type: CraftType): string {
  switch (type.kind) {
    case 'primitive':
      return type.name;
    case 'array':
      return `${typeToString(type.elementType)}[]`;
    case 'emptyArray':
      return '[]';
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
    case 'array':
      return b.kind === 'array' && areTypesEqual(a.elementType, b.elementType);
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
  // Un literal '[]' vacío es compatible con cualquier tipo de arreglo T[]
  if (target.kind === 'array' && source.kind === 'emptyArray') {
    return true;
  }
  return areTypesEqual(target, source);
}