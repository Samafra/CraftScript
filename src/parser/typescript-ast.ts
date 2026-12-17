import type { EcmaIdentifier, EcmaLiteral, EcmaNode } from './ecmascript-ast.js';

/** Sintaxis de tipos I.3.A. No representa tipos resueltos ni inferidos. */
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
export type TsType = TsKeywordType | TsTypeReference | TsArrayType | TsParenthesizedType
  | TsUnionType | TsIntersectionType | TsLiteralType;

/** El rango incluye los dos puntos, pero no el binding ni el inicializador. */
export interface TsTypeAnnotation extends EcmaNode<'TsTypeAnnotation'> { type: TsType }

/** Solo se añaden estas propiedades a parámetros con sintaxis explícita.
 * El identificador mantiene su rango original para diagnósticos y mapas. */
export interface TsParameterSyntax {
  typeAnnotation?: TsTypeAnnotation;
  optional?: true;
}
