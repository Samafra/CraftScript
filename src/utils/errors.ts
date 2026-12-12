export class CraftError extends Error {
  public filePath?: string;

  constructor(
    public readonly phase: 'Lexer' | 'Parser' | 'TypeChecker' | 'Codegen',
    message: string,
    public readonly line: number,
    public readonly column: number
  ) {
    super(`[${phase} Error] (Línea ${line}, Columna ${column}): ${message}`);
    this.name = 'CraftError';
  }
}