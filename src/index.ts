// API ESM pública: importar el paquete no ejecuta el CLI ni el LSP.
export { createCompiler, createProjectCompiler, compileProject, CompilerProfileError } from './compiler.js';
export type {
  Compiler, CompilerOptions, CompilerProfile, CompilerHost,
  ParsedSource, CompiledModule, CompiledProject, TransformedModule,
} from './compiler.js';
export { CraftError, ProjectConfigError } from './utils/errors.js';
export { loadProjectConfig, PROJECT_CONFIG_NAME } from './compiler/config.js';
export type { ProjectConfig, ProjectConfigOptions } from './compiler/config.js';
export { toCompilerDiagnostic } from './compiler/diagnostics.js';
export type { CompilerDiagnostic, DiagnosticCode } from './compiler/diagnostics.js';
export { formatCraftScript } from './formatter/formatter.js';
export type { RawSourceMap } from './codegen/sourcemap.js';
export type { Program, Position, Expression } from './parser/ast.js';
export type { CraftType } from './checker/types.js';
// El scanner compatible es experimental e independiente del compilador.
export { scanSource } from './compiler/scan.js';
export type { ScannedToken } from './compiler/scan.js';
export { TokenType } from './lexer/token.js';
export type { Token, TemplateTokenPart } from './lexer/token.js';
export { createContextualScanner } from './compiler/contextual-scanner.js';
export type { ContextualScanner, ScannerCheckpoint, EcmaLexicalGoal } from './compiler/contextual-scanner.js';
export type { RegExpLexeme, EcmaTemplateSegment } from './lexer/token.js';
export { parseEcmaSource, parseTypeScriptSource } from './parser/ecmascript-parser.js';
export type * from './parser/ecmascript-ast.js';
export type * from './parser/typescript-ast.js';
// I.2.I: emisor ECMAScript experimental; el perfil compatible del
// compilador permanece reservado hasta integrar semántica y checker.
export { emitEcmaProgram, emitEcmaSource, emitTypeScriptSource } from './codegen/ecmascript-emitter.js';
export type { EcmaTarget } from './codegen/ecmascript-target.js';
export type { EcmaEmitOptions, EcmaEmitResult, EcmaSourceEmission } from './codegen/ecmascript-emitter.js';
// I.2.J: pipeline experimental de módulo ESM con contrato propio.
export { createCompatibleCompiler } from './compiler/compatible.js';
export type { CompatibleCompilerHost } from './compiler/compatible-host.js';
export type { CompatibleCompiler, CompatibleCompilerOptions, EcmaCompiledModule, EcmaCompiledProject, EcmaTransformedModule } from './compiler/compatible.js';
export type { EcmaLinkedModule, EcmaLinkedProject, EcmaModuleRequest, EcmaBindingCheck, EcmaExportResolution } from './compiler/ecmascript-linker.js';

// I.4.A: tablas de declaraciones opt-in, independientes del checker nativo.
export { bindCompatibleProgram, bindCompatibleSource } from './binder/compatible-binder.js';
export type * from './binder/model.js';

// I.4.B: resolución local de referencias, también opt-in.
export { resolveCompatibleProgram, resolveCompatibleSource } from './binder/compatible-resolver.js';
export type * from './binder/reference-model.js';

// I.4.D: grafo semántico opt-in, separado del linker de ejecución.
export { resolveCompatibleProject } from './binder/compatible-project.js';
export type * from './binder/semantic-model.js';

// I.4.E: tipos del perfil compatible, no activa el checker histórico.
export { analyzeCompatibleTypes, checkCompatibleTypesProject } from './checker/compatible-type-checker.js';
export type * from './checker/compatible-type-model.js';

// I.6.A: inspección opt-in de contratos de resolución de módulos.
export { classifyCompatibleModule, resolveCompatibleModule } from './compiler/compatible-module-resolution.js';
export type * from './compiler/compatible-module-resolution.js';

// I.6.B: gramática de declaraciones separada de la emisión.
export { parseCompatibleDeclarationSource } from './parser/ecmascript-parser.js';

export { isCompatibleLibrary } from './compiler/compatible-libraries.js';
export type { CompatibleLibrary } from './compiler/compatible-libraries.js';

// I.6.D: emisión declarativa ESM independiente del runtime.
export { emitCompatibleDeclarations } from './codegen/compatible-declarations.js';
export type { CompatibleDeclarationEmission, CompatibleDeclarationOptions } from './codegen/compatible-declarations.js';
