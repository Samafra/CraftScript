# Arquitectura de CraftScript (`.csc`)

> Documento maestro de diseño, gramática, estructura del compilador y seguimiento de progreso.

---

## 1. Visión General
**CraftScript** es un lenguaje de programación con tipado estático fuerte que transpila a JavaScript (ES2022+ / ESM), diseñado para ejecutarse de manera uniforme tanto en entornos de servidor (Node.js) como en cliente (navegadores).

- **Extensión:** `.csc`
- **Implementación del transpilador:** TypeScript + Node.js v20 LTS (`tsx`)
- **Salida generada:** JavaScript estándar (`.js`)

---

## 2. Pipeline del Transpilador

El flujo de transformación de código fuente `.csc` a `.js` sigue 4 fases bien diferenciadas:

1. **Lexer (`src/lexer/`):** Lee el código fuente carácter por carácter y genera un flujo de `Tokens` (palabras clave, identificadores, literales, operadores, puntuación) con información de línea y columna.
2. **Parser (`src/parser/`):** Consume los `Tokens` mediante análisis descendente recursivo (Recursive Descent) y construye un **AST** (Abstract Syntax Tree).
3. **TypeChecker (`src/checker/`):** Recorre el AST para validar reglas semánticas (tipos compatibles, variables declaradas antes de usarse, inmutabilidad de `const`, tipos de retorno en funciones).
4. **Emitter / Codegen (`src/codegen/`):** Recorre el AST ya validado y genera código JavaScript limpio y legible, eliminando las anotaciones de tipos y traduciendo construcciones propias de CraftScript (ej. `fn` -> `function`, `print` -> `console.log`).

---

## 3. Estructura del Repositorio

```text
craftscript/
├── ARQUITECTURA.md        # Documentación viva del proyecto
├── package.json
├── tsconfig.json
├── examples/              # Scripts de prueba en .csc
│   └── hola.csc
├── dist/                  # Salida generada (JS transpilado)
└── src/
    ├── cli.ts             # Punto de entrada CLI (craftc archivo.csc)
    ├── lexer/
    │   ├── token.ts       # Definición de TokenType y Token
    │   └── lexer.ts       # Tokenizador
    ├── parser/
    │   ├── ast.ts         # Nodos del AST (Expressions, Statements)
    │   └── parser.ts      # Generador del AST
    ├── checker/
    │   ├── types.ts       # Sistema de tipos internos
    │   └── checker.ts     # Validador semántico y de tipos
    ├── codegen/
    │   └── emitter.ts     # Generador de código JavaScript
    └── utils/
        └── errors.ts      # Formateo de errores con línea/columna