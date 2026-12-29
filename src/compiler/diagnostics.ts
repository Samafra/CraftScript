import { CraftError, CompilerProfileError, ProjectConfigError } from '../utils/errors.js';

const phaseCodes = {
  Lexer: 'LEXER_ERROR',
  Parser: 'PARSER_ERROR',
  TypeChecker: 'TYPE_CHECKER_ERROR',
  ModuleLinker: 'MODULE_LINK_ERROR',
  Codegen: 'CODEGEN_ERROR',
} as const;

export type DiagnosticCode =
  typeof phaseCodes[keyof typeof phaseCodes] | CompilerProfileError['code'] |
  ProjectConfigError['code'] | 'BINDER_DUPLICATE_DECLARATION' | 'BINDER_UNRESOLVED_REFERENCE' |
  'BINDER_REFERENCE_WRONG_SPACE' | 'BINDER_INVALID_PREDICATE_PARAMETER' |
  'BINDER_MISSING_MEMBER' | 'BINDER_PRIVATE_MEMBER' | 'BINDER_TARGET_WRONG_SPACE' |
  'BINDER_ALIAS_CYCLE' |
  'SEMANTIC_MODULE_NOT_FOUND' | 'SEMANTIC_EXPORT_MISSING' | 'SEMANTIC_EXPORT_AMBIGUOUS' |
  'SEMANTIC_EXPORT_CYCLE' | 'SEMANTIC_VALUE_REQUIRED' | 'SEMANTIC_REFERENCE_WRONG_SPACE' |
  'SEMANTIC_MEMBER_MISSING' | 'SEMANTIC_MEMBER_PRIVATE' | 'SEMANTIC_DECLARATION_RESOLUTION' | 'SEMANTIC_GLOBAL_AMBIGUOUS' | 'COMPATIBLE_TYPE_NOT_ASSIGNABLE' | 'COMPATIBLE_TYPE_ARGUMENT_ARITY' | 'COMPATIBLE_INVALID_TYPE_INDEX' | 'COMPATIBLE_NO_MATCHING_OVERLOAD' | 'COMPATIBLE_CALL_ARITY' | 'COMPATIBLE_CALL_KIND' | 'COMPATIBLE_ABSTRACT_CONSTRUCT' | 'COMPATIBLE_CONSTRUCTOR_ACCESS' | 'COMPATIBLE_CLASS_MEMBER_ACCESS' | 'COMPATIBLE_CLASS_READONLY' | 'COMPATIBLE_CLASS_ABSTRACT_MEMBER' | 'COMPATIBLE_CLASS_INVALID_OVERRIDE' | 'INFRASTRUCTURE_ERROR';

/** Contrato serializable compartido; posiciones de origen en base 1. */
export interface CompilerDiagnostic {
  readonly code: DiagnosticCode;
  readonly phase: CraftError['phase'] | 'Binder' | 'Configuration' | 'Infrastructure';
  readonly severity: 'error';
  readonly message: string;
  readonly filePath?: string;
  readonly line?: number;
  readonly column?: number;
}

/**
 * Convierte una excepción a diagnóstico sin modificarla ni confundir fallos
 * del entorno con errores semánticos. Los códigos de lenguaje identifican
 * la fase, todavía no cada regla sintáctica o de tipos.
 */
export function toCompilerDiagnostic(error: unknown, filePath?: string): CompilerDiagnostic {
  // El formateador antiguo conserva su mensaje y encadena el CraftError.
  const source = error instanceof Error && error.cause instanceof CraftError ? error.cause : error;
  if (source instanceof CraftError) {
    return {
      code: phaseCodes[source.phase], phase: source.phase, severity: 'error',
      message: source.message, filePath: source.filePath ?? filePath,
      line: source.line, column: source.column,
    };
  }
  if (error instanceof CompilerProfileError || error instanceof ProjectConfigError) {
    return {
      code: error.code, phase: 'Configuration', severity: 'error',
      message: error.message, filePath: error.filePath,
    };
  }
  return {
    code: 'INFRASTRUCTURE_ERROR', phase: 'Infrastructure', severity: 'error',
    message: error instanceof Error ? error.message : String(error),
  };
}
