export class CraftError extends Error {
  public filePath?: string;

  constructor(
    public readonly phase: 'Lexer' | 'Parser' | 'TypeChecker' | 'ModuleLinker' | 'Codegen',
    message: string,
    public readonly line: number,
    public readonly column: number
  ) {
    super(`[${phase} Error] (Línea ${line}, Columna ${column}): ${message}`);
    this.name = 'CraftError';
  }
}

/** Errores de selección de perfil; no representan defectos del código fuente. */
export class CompilerProfileError extends Error {
  constructor(
    public readonly code: 'PROFILE_NOT_IMPLEMENTED' | 'INVALID_PROFILE' | 'PROFILE_MISMATCH',
    message: string,
    public readonly filePath?: string
  ) {
    super(message);
    this.name = 'CompilerProfileError';
  }
}

export class ProjectConfigError extends Error {
  constructor(
    public readonly code: 'CONFIG_NOT_FOUND' | 'CONFIG_READ_ERROR' | 'INVALID_CONFIG',
    message: string,
    public readonly filePath: string,
    cause?: unknown
  ) {
    super(message, { cause });
    this.name = 'ProjectConfigError';
  }
}
