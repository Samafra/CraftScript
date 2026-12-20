import type { EcmaBindingTarget, EcmaIdentifier, EcmaLiteral, EcmaNode, EcmaStringLiteral, EcmaImportAttribute, EcmaTemplateElement } from './ecmascript-ast.js';

/** Sintaxis de tipos I.3.A–I. No representa tipos resueltos ni inferidos. */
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
/** Las aserciones conservan el operando de ejecución y su tipo por separado.
 * Ninguna introduce una conversión, validación o copia en runtime. */
export interface TsConstType extends EcmaNode<'TsConstType'> {}
export interface TsAsExpression extends EcmaNode<'TsAsExpression'> {
  expression: import('./ecmascript-ast.js').EcmaExpression;
  type: TsType | TsConstType;
}
export interface TsSatisfiesExpression extends EcmaNode<'TsSatisfiesExpression'> {
  expression: import('./ecmascript-ast.js').EcmaExpression;
  type: TsType;
}
export interface TsTypeAssertion extends EcmaNode<'TsTypeAssertion'> {
  expression: import('./ecmascript-ast.js').EcmaExpression;
  type: TsType | TsConstType;
}
export interface TsNonNullExpression extends EcmaNode<'TsNonNullExpression'> {
  expression: import('./ecmascript-ast.js').EcmaExpression;
}
export type TsAssertionExpression = TsAsExpression | TsSatisfiesExpression | TsTypeAssertion | TsNonNullExpression;

/** Exclusivo de retornos de firmas y funciones. asserts sin is no
 * contiene tipo; el checker determinará el alcance del predicado. */
export interface TsTypePredicate extends EcmaNode<'TsTypePredicate'> {
  parameter: EcmaIdentifier | TsThisType;
  asserts: boolean;
  type: TsType | null;
}
export type TsReturnType = TsType | TsTypePredicate;
export interface TsReturnTypeAnnotation extends EcmaNode<'TsTypeAnnotation'> {
  type: TsReturnType;
}
export interface TsArrayType extends EcmaNode<'TsArrayType'> { elementType: TsType }
/** Acceso a un tipo por su clave, no una lectura de propiedad runtime. */
export interface TsIndexedAccessType extends EcmaNode<'TsIndexedAccessType'> {
  objectType: TsType;
  indexType: TsType;
}
export interface TsTypeOperator extends EcmaNode<'TsTypeOperator'> {
  operator: 'keyof' | 'unique';
  type: TsType;
}
/** Consulta de tipo de un nombre de valor; no evalúa el nombre. */
export interface TsTypeQuery extends EcmaNode<'TsTypeQuery'>, TsGenericUse {
  name: EcmaIdentifier[];
}
export interface TsImportTypeAttributes extends EcmaNode<'TsImportTypeAttributes'> {
  attributes: EcmaImportAttribute[];
}
/** Referencia a un módulo desde el espacio de tipos. No crea una
 * solicitud ESM ni provoca un import dinámico. */
export interface TsImportType extends EcmaNode<'TsImportType'>, TsGenericUse {
  source: EcmaStringLiteral;
  qualifier: EcmaIdentifier[];
  isTypeOf: boolean;
  attributes?: TsImportTypeAttributes;
}
export interface TsConditionalType extends EcmaNode<'TsConditionalType'> {
  checkType: TsType;
  extendsType: TsType;
  trueType: TsType;
  falseType: TsType;
}
export interface TsInferType extends EcmaNode<'TsInferType'> {
  id: EcmaIdentifier;
  constraint: TsType | null;
}
export interface TsTemplateLiteralType extends EcmaNode<'TsTemplateLiteralType'> {
  quasis: EcmaTemplateElement[];
  types: TsType[];
}
/** Una ausencia conserva el modificador de origen al mapear; plain,
 * + y - preservan la grafía explícita sin aplicar todavía semántica. */
export type TsMappedModifier = 'plain' | '+' | '-' | null;
export interface TsMappedType extends EcmaNode<'TsMappedType'> {
  parameter: EcmaIdentifier;
  constraint: TsType;
  nameType: TsType | null;
  readonlyModifier: TsMappedModifier;
  optionalModifier: TsMappedModifier;
  type: TsType | null;
}
export interface TsParenthesizedType extends EcmaNode<'TsParenthesizedType'> { type: TsType }
export interface TsUnionType extends EcmaNode<'TsUnionType'> { types: TsType[] }
export interface TsIntersectionType extends EcmaNode<'TsIntersectionType'> { types: TsType[] }
export interface TsLiteralType extends EcmaNode<'TsLiteralType'> {
  literal: EcmaLiteral;
  negative: boolean;
}
/** Subconjunto de clave calculada exclusivamente de tipo: referencias
 * simples/cualificadas o literales de cadena/número. Nunca se ejecuta. */
export interface TsComputedTypeKey extends EcmaNode<'TsComputedTypeKey'> {
  value: EcmaIdentifier[] | EcmaLiteral;
}
export type TsPropertyKey = EcmaIdentifier | EcmaLiteral | TsComputedTypeKey;
/** Los índices expresan una firma, no un acceso. */
export interface TsPropertySignature extends EcmaNode<'TsPropertySignature'> {
  key: TsPropertyKey;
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
  returnType: TsReturnType | null;
}
export interface TsFunctionType extends EcmaNode<'TsFunctionType'>, TsSignature {
  returnType: TsReturnType;
}
export interface TsConstructorType extends EcmaNode<'TsConstructorType'>, TsSignature {
  returnType: TsType;
  abstract: boolean;
}
export interface TsMethodSignature extends EcmaNode<'TsMethodSignature'>, TsSignature {
  key: TsPropertyKey;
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
  | TsObjectType | TsTupleType | TsReadonlyType | TsFunctionType | TsConstructorType
  | TsIndexedAccessType | TsTypeOperator | TsTypeQuery | TsImportType | TsConditionalType
  | TsInferType | TsTemplateLiteralType | TsMappedType;

/** El rango incluye los dos puntos, pero no el binding ni el inicializador. */
export interface TsTypeAnnotation extends EcmaNode<'TsTypeAnnotation'> { type: TsType }

export type TsParameterPropertyModifier = 'public' | 'protected' | 'private' | 'readonly' | 'override';
/** Una propiedad de parámetro conserva el rango de modificadores separado
 * del binding. Se materializa como campo propio y asignación del constructor. */
export interface TsParameterProperty extends EcmaNode<'TsParameterProperty'> {
  modifiers: TsParameterPropertyModifier[];
}

/** Solo se añaden estas propiedades a parámetros con sintaxis explícita.
 * El identificador mantiene su rango original para diagnósticos y mapas. */
export interface TsParameterSyntax {
  parameterProperty?: TsParameterProperty;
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

/** Modificadores exclusivamente estáticos; static sigue siendo un
 * componente ECMAScript independiente. */
export type TsClassModifier = 'public' | 'protected' | 'private' | 'readonly' | 'override' | 'abstract' | 'declare';
export interface TsClassMemberSyntax {
  modifiers?: TsClassModifier[];
  optional?: true;
}
/** Los miembros abstractos/ambientales/declare no crean campos ni
 * métodos de ejecución, ni evalúan sus claves. */
export interface TsClassPropertySignature extends EcmaNode<'TsClassPropertySignature'>, TsClassMemberSyntax {
  key: import('./ecmascript-ast.js').EcmaExpression;
  computed: boolean;
  static: boolean;
  typeAnnotation: TsTypeAnnotation;
}
export interface TsClassMethodSignature extends EcmaNode<'TsClassMethodSignature'>, TsClassMemberSyntax, TsSignature {
  key: import('./ecmascript-ast.js').EcmaExpression;
  computed: boolean;
  static: boolean;
  methodKind: 'constructor' | import('./ecmascript-ast.js').EcmaMethodKind;
}
/** Firma de sobrecarga no ambiental: requiere una implementación a
 * continuación, pero no declara otro binding de valor. */
export interface TsFunctionOverloadDeclaration extends EcmaNode<'TsFunctionOverloadDeclaration'>, TsSignature {
  id: EcmaIdentifier;
  exported: boolean;
  defaultExport: boolean;
  async: boolean;
}
export interface TsClassMethodOverload extends EcmaNode<'TsClassMethodOverload'>, TsClassMemberSyntax, TsSignature {
  key: import('./ecmascript-ast.js').EcmaExpression;
  computed: boolean;
  static: boolean;
  methodKind: 'constructor' | 'method';
  async: boolean;
}

export interface TsAmbientVariable extends EcmaNode<'TsAmbientVariable'> {
  id: EcmaIdentifier;
  typeAnnotation: TsTypeAnnotation;
}
export interface TsAmbientVariableDeclaration extends EcmaNode<'TsAmbientVariableDeclaration'> {
  declarationKind: 'let' | 'const' | 'var';
  declarations: TsAmbientVariable[];
  exported: boolean;
}
export interface TsAmbientFunctionDeclaration extends EcmaNode<'TsAmbientFunctionDeclaration'>, TsSignature {
  defaultExport?: true;
  id: EcmaIdentifier;
  exported: boolean;
}
export interface TsAmbientClassDeclaration extends EcmaNode<'TsAmbientClassDeclaration'>, TsGenericDeclaration {
  defaultExport?: true;
  id: EcmaIdentifier;
  exported: boolean;
  abstract: boolean;
  extends: TsTypeReference | null;
  implements: TsTypeReference[];
  body: import('./ecmascript-ast.js').EcmaClassBody;
}
export type TsAmbientDeclaration = TsAmbientVariableDeclaration | TsAmbientFunctionDeclaration | TsAmbientClassDeclaration;

/** Enumeración con valor ESM (salvo declare). El AST conserva
 * inicializadores sin evaluarlos ni sustituir sus referencias. */
export interface TsEnumMember extends EcmaNode<'TsEnumMember'> {
  key: EcmaIdentifier | EcmaStringLiteral;
  computed: boolean;
  initializer: import('./ecmascript-ast.js').EcmaExpression | null;
}
export interface TsEnumDeclaration extends EcmaNode<'TsEnumDeclaration'> {
  id: EcmaIdentifier;
  members: TsEnumMember[];
  exported: boolean;
  ambient: boolean;
}

/** Un nombre punteado conserva sus segmentos mediante nodos anidados,
 * sin inventar llaves: el cuerpo interior tiene el rango original. */
export interface TsNamespaceDeclaration extends EcmaNode<'TsNamespaceDeclaration'> {
  id: EcmaIdentifier;
  keyword: 'namespace' | 'module';
  exported: boolean;
  ambient: boolean;
  body: import('./ecmascript-ast.js').EcmaBlock | TsNamespaceDeclaration;
}
/** Un módulo de nombre de cadena o una ampliación global describe
 * declaraciones; no es una solicitud ni un módulo ESM de ejecución. */
export interface TsAmbientModuleDeclaration extends EcmaNode<'TsAmbientModuleDeclaration'> {
  name: EcmaStringLiteral | null;
  global: boolean;
  body: import('./ecmascript-ast.js').EcmaBlock | null;
}

/** Alias legacy: el objetivo solo puede ser un nombre cualificado o
 * require con literal. No representa una llamada JS arbitraria. */
export interface TsEntityNameReference extends EcmaNode<'TsEntityNameReference'> {
  name: EcmaIdentifier[];
}
export interface TsExternalModuleReference extends EcmaNode<'TsExternalModuleReference'> {
  source: EcmaStringLiteral;
}
export interface TsImportEqualsDeclaration extends EcmaNode<'TsImportEqualsDeclaration'> {
  id: EcmaIdentifier;
  target: TsEntityNameReference | TsExternalModuleReference;
  typeOnly: boolean;
  exported: boolean;
  ambient: boolean;
}
/** Solo se admite como descripción dentro de declare module "…".
 * Un export = ejecutable requeriría un backend CommonJS. */
export interface TsExportAssignment extends EcmaNode<'TsExportAssignment'> {
  target: TsEntityNameReference;
  ambient: true;
}
