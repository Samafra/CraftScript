import type { EcmaBindingTarget, EcmaIdentifier, EcmaLiteral, EcmaNode } from './ecmascript-ast.js';

/** Sintaxis de tipos I.3.A–E. No representa tipos resueltos ni inferidos. */
export type TsKeyword = 'any' | 'unknown' | 'never' | 'void' | 'undefined'
  | 'null' | 'boolean' | 'number' | 'string' | 'bigint' | 'symbol' | 'object';

export interface TsThisType extends EcmaNode<'TsThisType'> {}
export interface TsKeywordType extends EcmaNode<'TsKeywordType'> { name: TsKeyword }
export interface TsTypeReference extends EcmaNode<'TsTypeReference'> {
  name: EcmaIdentifier[];
  typeArguments?: TsTypeArgumentList;
}

/** Los rangos de las listas incluyen ambos delimitadores, también
 * cuando el scanner separa un >> en dos cierres de tipo. */
export interface TsTypeArgumentList extends EcmaNode<'TsTypeArgumentList'> {
  types: TsType[];
}
export type TsTypeParameterModifier = 'const' | 'in' | 'out';
export interface TsTypeParameter extends EcmaNode<'TsTypeParameter'> {
  id: EcmaIdentifier;
  modifiers: TsTypeParameterModifier[];
  constraint: TsType | null;
  defaultType: TsType | null;
}
export interface TsTypeParameterList extends EcmaNode<'TsTypeParameterList'> {
  params: TsTypeParameter[];
}
export interface TsGenericDeclaration {
  typeParameters?: TsTypeParameterList;
}
export interface TsGenericUse {
  typeArguments?: TsTypeArgumentList;
}

/** Especialización de un valor sin invocarlo, p. ej. f<string>.
 * No crea una función nueva. El emisor borra solamente los tipos. */
export interface TsInstantiationExpression extends EcmaNode<'TsInstantiationExpression'> {
  expression: import('./ecmascript-ast.js').EcmaExpression;
  typeArguments: TsTypeArgumentList;
}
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
/** Parámetro exclusivamente de una firma de tipo. No crea bindings de
 * ejecución ni inicializadores. Una anotación ausente queda sin resolver;
 * no se inventa any. receiver distingue el parámetro especial this. */
export interface TsSignatureParameter extends EcmaNode<'TsSignatureParameter'> {
  binding: EcmaBindingTarget;
  typeAnnotation: TsTypeAnnotation | null;
  optional: boolean;
  rest: boolean;
  receiver: boolean;
}

/** En firmas de objeto el retorno puede omitirse (la inferencia/any
 * implícito es competencia del checker posterior). En tipos flecha se
 * exige el retorno después de =>. */
export interface TsSignature extends TsGenericDeclaration {
  params: TsSignatureParameter[];
  returnType: TsType | null;
}
export interface TsFunctionType extends EcmaNode<'TsFunctionType'>, TsSignature {
  returnType: TsType;
}
export interface TsConstructorType extends EcmaNode<'TsConstructorType'>, TsSignature {
  returnType: TsType;
  abstract: boolean;
}
export interface TsMethodSignature extends EcmaNode<'TsMethodSignature'>, TsSignature {
  key: EcmaIdentifier | EcmaLiteral;
  optional: boolean;
}
export interface TsCallSignature extends EcmaNode<'TsCallSignature'>, TsSignature {}
export interface TsConstructSignature extends EcmaNode<'TsConstructSignature'>, TsSignature {}

export type TsObjectMember = TsPropertySignature | TsIndexSignature
  | TsMethodSignature | TsCallSignature | TsConstructSignature;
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

export type TsType = TsThisType | TsKeywordType | TsTypeReference | TsArrayType | TsParenthesizedType
  | TsUnionType | TsIntersectionType | TsLiteralType
  | TsObjectType | TsTupleType | TsReadonlyType | TsFunctionType | TsConstructorType;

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
export interface TsTypeAliasDeclaration extends EcmaNode<'TsTypeAliasDeclaration'>, TsGenericDeclaration {
  id: EcmaIdentifier;
  type: TsType;
  exported: boolean;
}

/** Contrato de tipo, sin binding de valor. Las redeclaraciones se conservan
 * como nodos independientes hasta introducir el binder/checker. */
export interface TsInterfaceDeclaration extends EcmaNode<'TsInterfaceDeclaration'>, TsGenericDeclaration {
  id: EcmaIdentifier;
  extends: TsTypeReference[];
  body: TsObjectType;
  exported: boolean;
  defaultExport: boolean;
}
