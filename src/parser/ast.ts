export interface Position {
  line: number;
  column: number;
}

// --- Tipos ---
export type TypeNode =
  | LiteralTypeNode
  | PrimitiveTypeNode
  | ArrayTypeNode
  | TupleTypeNode
  | StructTypeNode
  | UnionTypeNode
  | IntersectionTypeNode
  | FunctionTypeNode;

export interface FunctionTypeNode extends Position {
  kind: 'FunctionType';
  params: TypeNode[];
  // El sufijo opcional no forma parte del tipo del argumento.
  requiredParams?: number;
  // Posiciones omitibles sin añadir null al tipo declarado.
  defaultParams?: number[];
  returnType: TypeNode;
}

export interface TypeParam extends Position {
  name: string;
}

export interface StructTypeNode extends Position {
  kind: 'StructType';
  name: string;
  typeArgs?: TypeNode[];
}

// Un valor escalar exacto, sin representación adicional en el JavaScript.
export interface LiteralTypeNode extends Position {
  kind: 'LiteralType';
  value: string | number | boolean;
}

export interface PrimitiveTypeNode extends Position {
  kind: 'PrimitiveType';
  name: 'number' | 'string' | 'boolean' | 'void' | 'null';
}

export interface UnionTypeNode extends Position {
  kind: 'UnionType';
  types: TypeNode[];
}

export interface IntersectionTypeNode extends Position {
  kind: 'IntersectionType';
  types: TypeNode[];
}

// Las posiciones de una tupla tienen tipos independientes y longitud fija.
export interface TupleTypeNode extends Position {
  kind: 'TupleType';
  elements: TypeNode[];
}

export interface ArrayTypeNode extends Position {
  kind: 'ArrayType';
  elementType: TypeNode;
}

// --- Programa raíz ---
export interface Program {
  kind: 'Program';
  body: Statement[];
}

// --- Sentencias (Statements) ---
export type Statement =
  | ImportStmt
  | ExportStmt
  | DeclareVarStmt
  | DeclareFnStmt
  | DeclareStructStmt
  | DeclareModuleStmt
  | InterfaceDeclStmt
  | TypeAliasStmt
  | StructDeclStmt
  | VarDeclStmt
  | DestructureDeclStmt
  | FnDeclStmt
  | BlockStmt
  | IfStmt
  | WhileStmt
  | ForStmt
  | ForInStmt
  | BreakStmt
  | ContinueStmt
  | ReturnStmt
  | PrintStmt
  | TryStmt
  | ThrowStmt
  | MatchStmt
  | ExprStmt;

  export interface ForStmt extends Position {
    kind: 'For';
    initializer?: VarDeclStmt | ExprStmt;
    condition?: Expression;
    increment?: Expression;
    body: BlockStmt;
  }

  export interface ForInStmt extends Position {
    kind: 'ForIn';
    isConst: boolean;
    variable: string;
    typeAnnotation?: TypeNode;
    iterable: Expression;
    body: BlockStmt;
  }

  export interface BreakStmt extends Position {
    kind: 'Break';
  }

  export interface ContinueStmt extends Position {
    kind: 'Continue';
  }

  export interface ImportSpecifier extends Position {
  imported: string;
  local: string;
  // Posición exacta del alias explícito, incluso si coincide con el nombre importado.
  aliasPosition?: Position;
  isTypeOnly?: boolean;
}

export interface ImportStmt extends Position {
  kind: 'Import';
  specifiers: ImportSpecifier[];
  source: string;
  // El checker distingue los módulos CraftScript de los declarados como JS.
  isExternal?: boolean;
}

export interface ExportStmt extends Position {
  kind: 'Export';
  declaration: VarDeclStmt | FnDeclStmt | StructDeclStmt | InterfaceDeclStmt | TypeAliasStmt;
}

// Declaración puramente estática; no crea un binding JavaScript.
export interface TypeAliasStmt extends Position {
  kind: 'TypeAlias';
  name: string;
  namePosition: Position;
  typeParams?: TypeParam[];
  target: TypeNode;
}

export interface InterfaceDeclStmt extends Position {
  kind: 'InterfaceDecl';
  name: string;
  typeParams?: TypeParam[];
  fields: StructField[];
  methods: DeclareFnStmt[];
}

export interface DeclareVarStmt extends Position {
  kind: 'DeclareVar';
  isConst: boolean;
  name: string;
  typeAnnotation: TypeNode;
}

export interface DeclareFnStmt extends Position {
  kind: 'DeclareFn';
  name: string;
  namePosition?: Position;
  typeParams?: TypeParam[];
  params: Param[];
  returnType: TypeNode;
}

export interface DeclareStructStmt extends Position {
  kind: 'DeclareStruct';
  name: string;
  typeParams?: TypeParam[];
  fields: StructField[];
  methods: DeclareFnStmt[];
}

export interface DeclareModuleStmt extends Position {
  kind: 'DeclareModule';
  moduleName: string;
  declarations: Array<DeclareVarStmt | DeclareFnStmt | DeclareStructStmt>;
}

export interface StructField extends Position {
  name: string;
  optional?: boolean;
  typeAnnotation: TypeNode;
}

export interface StructDeclStmt extends Position {
  kind: 'StructDecl';
  name: string;
  typeParams?: TypeParam[];
  fields: StructField[];
  methods: FnDeclStmt[];
}

export interface VarDeclStmt extends Position {
  kind: 'VarDecl';
  isConst: boolean;
  name: string;
  typeAnnotation?: TypeNode;
  initializer: Expression;
}

export interface ObjectDestructureProp extends Position {
  property: string;
  alias: string;
}

export interface ArrayDestructureElem extends Position {
  name: string;
  isRest: boolean;
}

export interface DestructureDeclStmt extends Position {
  kind: 'DestructureDecl';
  isConst: boolean;
  patternKind: 'object' | 'array';
  objectProps?: ObjectDestructureProp[];
  arrayElems?: ArrayDestructureElem[];
  typeAnnotation?: TypeNode;
  initializer: Expression;
}

export interface Param extends Position {
  name: string;
  optional?: boolean;
  typeAnnotation: TypeNode;
  // Una firma sin cuerpo solo contiene el marcador; no ejecuta un valor.
  hasDefault?: boolean;
  defaultValue?: Expression;
}

export interface FnDeclStmt extends Position {
  kind: 'FnDecl';
  name: string;
  namePosition?: Position;
  isAsync?: boolean;
  typeParams?: TypeParam[];
  params: Param[];
  returnType?: TypeNode;
  body: BlockStmt;
}

export interface BlockStmt extends Position {
  kind: 'Block';
  statements: Statement[];
}

export interface IfStmt extends Position {
  kind: 'If';
  condition: Expression;
  thenBranch: BlockStmt;
  elseBranch?: BlockStmt | IfStmt;
}

export interface WhileStmt extends Position {
  kind: 'While';
  condition: Expression;
  body: BlockStmt;
}

export interface ReturnStmt extends Position {
  kind: 'Return';
  value?: Expression;
}

export interface PrintStmt extends Position {
  kind: 'Print';
  expression: Expression;
}

export interface CatchClause extends Position {
  paramName?: string;
  paramType?: TypeNode;
  body: BlockStmt;
}

export interface TryStmt extends Position {
  kind: 'Try';
  tryBlock: BlockStmt;
  catchClause?: CatchClause;
  finallyBlock?: BlockStmt;
}

export interface ThrowStmt extends Position {
  kind: 'Throw';
  expression: Expression;
}

export interface ExprStmt extends Position {
  kind: 'ExprStmt';
  expression: Expression;
}

// --- Expresiones (Expressions) ---
export type Expression =
  | AssignExpr
  | UpdateExpr
  | BinaryExpr
  | ConditionalExpr
  | UnaryExpr
  | AwaitExpr
  | OptionalChainExpr
  | CallExpr
  | IndexExpr
  | MemberExpr
  | StructLiteralExpr
  | ArrowFnExpr
  | MatchExpr
  | TemplateLiteralExpr
  | ArrayLiteralExpr
  | GroupingExpr
  | IdentifierExpr
  | ThisExpr
  | LiteralExpr;

  export interface AwaitExpr extends Position {
    kind: 'Await';
    expression: Expression;
  }

  export interface ThisExpr extends Position {
    kind: 'This';
  }

  export type MatchPattern =
    | (Position & { kind: 'WildcardPattern' })
    | (Position & {
      kind: 'LiteralPattern';
      valueType: 'number' | 'string' | 'boolean' | 'null';
      value: number | string | boolean | null;
    });

export interface MatchStmtArm extends Position {
  patterns: MatchPattern[];
  body: Statement;
}

export interface MatchStmt extends Position {
  kind: 'MatchStmt';
  subject: Expression;
  arms: MatchStmtArm[];
}

export interface MatchExprArm extends Position {
  patterns: MatchPattern[];
  value: Expression;
}

export interface MatchExpr extends Position {
  kind: 'MatchExpr';
  subject: Expression;
  arms: MatchExprArm[];
}

export interface ArrowParam extends Position {
  name: string;
  optional?: boolean;
  typeAnnotation?: TypeNode;
  // Una firma sin cuerpo solo contiene el marcador; no ejecuta un valor.
  hasDefault?: boolean;
  defaultValue?: Expression;
}

export interface ArrowFnExpr extends Position {
  kind: 'ArrowFn';
  isAsync?: boolean;
  params: ArrowParam[];
  returnType?: TypeNode;
  body: BlockStmt | Expression;
}

export type AssignOp = '=' | '+=' | '-=' | '*=' | '/=' | '??=';

export interface AssignExpr extends Position {
  kind: 'Assign';
  operator: AssignOp;
  target: IdentifierExpr | IndexExpr | MemberExpr;
  value: Expression;
}

export interface UpdateExpr extends Position {
  kind: 'Update';
  operator: '++' | '--';
  prefix: boolean;
  target: IdentifierExpr | IndexExpr | MemberExpr;
}

export type TemplatePartNode =
  | { kind: 'text'; value: string }
  | { kind: 'expr'; expression: Expression };

export interface TemplateLiteralExpr extends Position {
  kind: 'TemplateLiteral';
  parts: TemplatePartNode[];
}

export type StructLiteralEntry =
  | (Position & { kind: 'field'; name: string; value: Expression })
  | (Position & { kind: 'spread'; expression: Expression });

export interface StructLiteralExpr extends Position {
  kind: 'StructLiteral';
  structName: string;
  typeArgs?: TypeNode[];
  entries: StructLiteralEntry[];
}

export interface SpreadElement extends Position {
  kind: 'Spread';
  expression: Expression;
}

export interface ArrayLiteralExpr extends Position {
  kind: 'ArrayLiteral';
  elements: Array<Expression | SpreadElement>;
}

export type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||'
  | '??';

export interface BinaryExpr extends Position {
  kind: 'Binary';
  operator: BinaryOp;
  left: Expression;
  right: Expression;
}

// El separador ':' tiene posición propia para no confundirlo con tipos.
export interface ConditionalExpr extends Position {
  kind: 'Conditional';
  condition: Expression;
  whenTrue: Expression;
  whenFalse: Expression;
  colonPosition: Position;
}

export type UnaryOp = '!' | '-';

export interface UnaryExpr extends Position {
  kind: 'Unary';
  operator: UnaryOp;
  operand: Expression;
}

// La envoltura delimita el cortocircuito hasta el próximo paréntesis.
export interface OptionalChainExpr extends Position {
  kind: 'OptionalChain';
  expression: Expression;
}

export interface CallExpr extends Position {
  kind: 'Call';
  optional?: boolean;
  callee: Expression;
  typeArgs?: TypeNode[];
  args: Expression[];
}

export interface IndexExpr extends Position {
  kind: 'Index';
  optional?: boolean;
  object: Expression;
  index: Expression;
}

export interface MemberExpr extends Position {
  kind: 'Member';
  optional?: boolean;
  object: Expression;
  property: string;
}

export interface GroupingExpr extends Position {
  kind: 'Grouping';
  expression: Expression;
}

export interface IdentifierExpr extends Position {
  kind: 'Identifier';
  name: string;
}

export type LiteralExpr =
  | (Position & { kind: 'Literal'; valueType: 'number'; value: number })
  | (Position & { kind: 'Literal'; valueType: 'string'; value: string })
  | (Position & { kind: 'Literal'; valueType: 'boolean'; value: boolean })
  | (Position & { kind: 'Literal'; valueType: 'null'; value: null });  