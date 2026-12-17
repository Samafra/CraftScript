import type { EcmaIdentifier, EcmaLiteral, EcmaNode } from './ecmascript-ast.js';

/** Sintaxis de tipos I.3.A–B. No representa tipos resueltos ni inferidos. */
export type TsKeyword = 'any' | 'unknown' | 'never' | 'void' | 'undefined'
  | 'null' | 'boolean' | 'number' | 'string' | 'bigint' | 'symbol' | 'object';

export interface TsKeywordType extends EcmaNode<'TsKeywordType'> { name: TsKeyword }
export interface TsTypeReference extends EcmaNode<'TsTypeReference'> { name: EcmaIdentifier[] }
export interface TsArrayType extends EcmaNode<'TsArrayType'> { elementType: TsType }
export interface TsParenthesizedType extends EcmaNode<'TsParenthesizedType'> { type: TsType }
export interface TsUnionType extends EcmaNode<'TsUnionType'> { types: TsType[] }
export interface TsIntersectionType extends EcmaNode<'TsIntersectionType'> { types: TsType[] }
export interface TsLiteralType extends EcmaNode<'TsLiteralType'> {
  literal: EcmaLiteral;
  negative: boolean;
}
/** Las claves de propiedades son nombres/literales, no expresiones
 * calculadas de ejecución. Los índices expresan una firma, no un acceso. */
export interface TsPropertySignature extends EcmaNode<'TsPropertySignature'> {
  key: EcmaIdentifier | EcmaLiteral;
  type: TsType;
  optional: boolean;
  readonly: boolean;
}
export interface TsIndexSignature extends EcmaNode<'TsIndexSignature'> {
  parameter: EcmaIdentifier;
  keyType: TsType;
  type: TsType;
  readonly: boolean;
}
export type TsObjectMember = TsPropertySignature | TsIndexSignature;
export interface TsObjectType extends EcmaNode<'TsObjectType'> { members: TsObjectMember[] }

/** Una etiqueta de tupla es metadato de tipo, nunca un binding. */
export interface TsTupleElement extends EcmaNode<'TsTupleElement'> {
  label: EcmaIdentifier | null;
  type: TsType;
  optional: boolean;
  rest: boolean;
}
export interface TsTupleType extends EcmaNode<'TsTupleType'> { elements: TsTupleElement[] }
export interface TsReadonlyType extends EcmaNode<'TsReadonlyType'> {
  type: TsTupleType | TsArrayType;
}

export type TsType = TsKeywordType | TsTypeReference | TsArrayType | TsParenthesizedType
  | TsUnionType | TsIntersectionType | TsLiteralType
  | TsObjectType | TsTupleType | TsReadonlyType;

/** El rango incluye los dos puntos, pero no el binding ni el inicializador. */
export interface TsTypeAnnotation extends EcmaNode<'TsTypeAnnotation'> { type: TsType }

/** Solo se añaden estas propiedades a parámetros con sintaxis explícita.
 * El identificador mantiene su rango original para diagnósticos y mapas. */
export interface TsParameterSyntax {
  typeAnnotation?: TsTypeAnnotation;
  optional?: true;
}

/** Declaración exclusivamente de tipo. Incluso exportada, no añade un
 * nombre al namespace ESM de ejecución; el binder de tipos será posterior. */
export interface TsTypeAliasDeclaration extends EcmaNode<'TsTypeAliasDeclaration'> {
  id: EcmaIdentifier;
  type: TsType;
  exported: boolean;
}
