# CraftScript

Lenguaje de programación con tipado estático y extensión `.csc`. El compilador
`craftc` genera JavaScript ESM (ES2022), con diagnósticos, Source Maps y formateador.
El documento [ARQUITECTURA.md](ARQUITECTURA.md) describe la gramática y las fases
históricas del desarrollo.

## Nueva línea de desarrollo — compatibilidad con TypeScript

La fase I amplía el objetivo: mantener el compilador propio y las funciones
actuales mientras se desarrolla un perfil compatible con TypeScript, JSX,
React y Vite. La versión de referencia inicial es TypeScript 7.0.2.
Desde I.2.K la CLI, I.2.L Vite e I.2.M los diagnósticos del LSP admiten un perfil ECMAScript compatible experimental;
I.3.A añade las primeras anotaciones de tipos TypeScript al perfil compatible;
I.3.B añade alias, tipos de objeto y tuplas; I.3.C añade tipos de función,
constructores y firmas de llamada/método; I.3.D añade interfaces, herencia e
implementación de contratos en clases; I.3.E incorpora genéricos en
declaraciones, firmas y expresiones; I.3.F incorpora tipos avanzados y
operadores de tipo; I.3.G añade aserciones y predicados e I.3.H las cláusulas explícitas de tipos; I.3.I añade declaraciones ambientales y modificadores de clase; I.3.J añade sobrecargas y propiedades de constructor; I.3.K añade enumeraciones ordinarias y ambientales; I.3.L añade namespaces y módulos ambientales; I.3.M añade alias legacy internos y ambientales y cierra el alcance de I.3. I.4.A incorpora las primeras tablas de símbolos y ámbitos del binder compatible, de forma opt-in. La resolución de usos, el checker y la sintaxis completa siguen pendientes.

En el clon del repositorio, `npm run audit:ecmascript` ejecuta la auditoría
diferencial del motor y sus adaptadores (I.2.N). Consulta
[la auditoría de consolidación](compatibility/AUDIT-I2N.md).
`npm run audit:typescript` comprueba la línea
base de conformidad de I.0. Los programas y el plan de compatibilidad
viven en el directorio `compatibility/` del repositorio. La auditoría
distingue aceptación, rechazo y diferencias de ejecución; no certifica
compatibilidad total ni modifica la semántica actual.

## API programática (I.1.A)

Después de `npm run build` (o desde el paquete npm instalado localmente),
la API pública ESM se importa por el nombre del paquete. Incluye sus
declaraciones TypeScript y no requiere TypeScript para ejecutar el compilador:

```js
import { createCompiler } from 'craftscript';

const compiler = createCompiler({ profile: 'native' });
const mod = compiler.compileSource('export const result = 6 * 7;', 'virtual.csc');
const result = await import('data:text/javascript,' + encodeURIComponent(mod.jsCode));
console.log(result.result); // 42
```

- `createCompiler()` conserva el perfil nativo; solicitar `compatible`
  lanza `CompilerProfileError` con código `PROFILE_NOT_IMPLEMENTED`. Los
  valores desconocidos se rechazan con `INVALID_PROFILE`. El perfil se fija
  al crear la instancia; no se selecciona por extensión de archivo.
- `parseSource(source, filePath)` devuelve AST y posiciones de acceso sin
  consultar el sistema de archivos ni comprobar tipos.
- `compileSource(source, filePath)` compila en memoria, valida las dependencias
  y devuelve el módulo de entrada con JavaScript, Source Map y datos semánticos.
- `compileProject(entryFile, overrides?)` devuelve el grafo completo.
  Las fuentes virtuales de `overrides` se identifican mediante rutas absolutas
  normalizadas; prevalecen sobre el host, incluso si están vacías.
- El host opcional `{ fileExists(path), readFile(path) }` es síncrono y
  sustituye completamente el acceso a las fuentes del disco. Las rutas que
  recibe son absolutas según el sistema operativo; las lecturas fallidas
  deben lanzar un error.
- Los errores de código conservan `CraftError`, fase, ruta, línea y columna;
  los fallos de lectura se propagan. No se escriben archivos, no se ejecuta
  el JS emitido y no se conserva caché entre compilaciones.

También se exportan `compileProject` (firma anterior, descubre ahora la configuración del proyecto), `formatCraftScript`,
los tipos del contrato y `CraftError`. Esta API es ESM para Node; todavía no permite transformar módulos sin
comprobación de tipos. I.1.C añade la integración experimental nativa
con Vite, no compatibilidad TypeScript/React. El ejemplo usa un módulo sin imports; para varios módulos,
el consumidor debe gestionar las rutas de salida y la resolución del JS.

## Scanner ECMAScript experimental (I.2.A)

I.2 comienza con la infraestructura léxica, sin cambiar el significado de
los programas nativos. `scanSource(source, filePath, profile?)` es una
API de análisis **solo léxico**; no lee archivos ni descubre configuración.
El valor predeterminado es `native`. Seleccionar `compatible` aquí solo
activa las nuevas reglas léxicas, no el compilador compatible.

```js
import { scanSource, TokenType } from 'craftscript';

const tokens = scanSource('0x2A === 4_2; 9007199254740993n', 'virtual.ts', 'compatible');
console.log(tokens.filter(t => t.type !== TokenType.EOF).map(t => t.raw));
// ['0x2A', '===', '4_2', ';', '9007199254740993n']
```

- Distingue igualdad estricta y no estricta, potencia, resto, operadores
  de bits/desplazamientos y asignaciones lógicas. Se conserva el lexema
  más largo; el futuro parser contextual debe separar cierres genéricos.
- Reconoce números decimales (incluido exponente), binarios, octales,
  hexadecimales, separadores y bigint. Para un token `BIGINT`, `literal`
  es la cadena decimal exacta, no un number ni un bigint nativo del checker.
- Reconoce identificadores Unicode (incluidos escapes y privados),
  reservadas del modo módulo y palabras contextuales como identificadores.
  Usa las propiedades Unicode del motor Node, sin normalización de nombres.
- Cadenas con escapes de ECMAScript estricto, espacios Unicode, hashbang
  inicial y terminadores de línea incluso dentro de comentarios.
- `ScannedToken.raw` preserva el texto exacto; `start/end` son rangos
  UTF-16 de base 0 (fin exclusivo); `line/column/endLine/endColumn`
  son de base 1. `lineBreakBefore` registra saltos entre tokens, también
  a través de trivia, para la futura inserción automática de punto y coma.

La tokenización no certifica que un programa sea sintáctica o semánticamente
válido. `scanSource` conserva su contrato no contextual: `/` se trata como
puntuación (o comentario) y las plantillas compatibles requieren el
scanner incremental de I.2.B. `createCompiler({ profile: 'compatible' })`
continúa rechazando ese perfil en su API histórica. CLI, Vite y los
diagnósticos del LSP disponen de adaptadores explícitos desde I.2.K–I.2.M. No hay fallback a
TypeScript ni al parser nativo.

Ejemplo ejecutable con el compilador nativo que consume la nueva API. Se
agrupa en su propio directorio porque importa el paquete CraftScript (no
es un ejemplo JS autónomo):

```sh
npm run build
node build/cli.js run examples/scanner-ecmascript/main.csc
```

## Scanner contextual ECMAScript (I.2.B)

`createContextualScanner(source, filePath)` comparte el cursor y las reglas
de I.2.A, pero consume un token a la vez. El llamante (futuro parser)
selecciona el objetivo léxico, sin inferirlo mediante heurísticas del
token anterior:

| Objetivo de `next(goal)` | Tratamiento |
| --- | --- |
| `normal` (por defecto) | Puntuación de máxima longitud, división y segmento inicial de plantilla. |
| `regexp` | Si el siguiente lexema comienza con `/`, reconoce un literal regexp en vez de división. |
| `template-tail` | Consume el siguiente segmento de plantilla empezando por `}`, una vez cerrada la expresión interpolada. |
| `type-close` | Consume exactamente un `>`, incluso dentro de `>>=` o `>>>=`; el resto queda para la siguiente lectura. |
| `type-open` (I.3.E) | Consume exactamente un `<`, incluso si el scanner normal reconoce `<<`; permite argumentos que empiezan por una firma genérica. |

```js
import { createContextualScanner } from 'craftscript';

const lexical = createContextualScanner('/a[b/]c/gi / 2', 'virtual.ts');
console.log(lexical.peek().type);          // SLASH
console.log(lexical.next('regexp').regexp); // { pattern: 'a[b/]c', flags: 'gi' }
console.log(lexical.next().type);          // SLASH

const types = createContextualScanner('>>=x', 'virtual.ts');
const checkpoint = types.checkpoint();
console.log(types.peek().type);            // SHIFT_RIGHT_ASSIGN
console.log(types.next('type-close').raw); // >
console.log(types.next('type-close').raw); // >
console.log(types.next().raw);            // =
types.restore(checkpoint);
console.log(types.next().raw);            // >>=
```

- `peek(goal)` no consume el token. `checkpoint()` y `restore(mark)`
  permiten análisis especulativo; las marcas pertenecen a la instancia que
  las crea. Si una lectura falla se restaura también la trivia.
- `REGEXP.regexp` conserva el patrón y los flags tal como aparecen.
  Se verifican delimitadores, escapes, saltos y flags (incluyendo
  duplicados y la exclusión de `u` y `v`). No se compila, ejecuta ni
  valida todavía la gramática interna del patrón.
- `TEMPLATE_NO_SUBSTITUTION`, `TEMPLATE_HEAD`, `TEMPLATE_MIDDLE` y
  `TEMPLATE_TAIL` conservan límites y valores en `templateSegment`.
  El valor `raw` del segmento normaliza CR/CRLF a LF como ECMAScript;
  `ScannedToken.raw` preserva los caracteres originales. `cooked: null`
  representa un escape inválido, cuya aceptación en una plantilla
  etiquetada y rechazo sin etiqueta se comprueban en el parser de I.2.C.
- Se preservan posiciones UTF-16 y `lineBreakBefore` tras comentarios,
  restauración y lookahead. I.2.C usa estos datos para ASI en las
  sentencias de su subconjunto y selecciona los objetivos de regexp y
  plantilla. JSX, el checker y la emisión compatible siguen pendientes.

El ejemplo nativo consume la API, no ejecuta el texto que analiza:

```sh
npm run build
node build/cli.js run examples/scanner-contextual/main.csc
```

## Primer parser ECMAScript y AST compatible (I.2.C)

`parseEcmaSource(source, filePath)` analiza un primer subconjunto de sintaxis
ECMAScript de módulo estricto con el scanner contextual de I.2.B y devuelve
un `EcmaProgram` tipado. No lee archivos, no comprueba tipos, no genera JS
ni ejecuta la entrada. El AST es sintáctico y conserva las diferencias de
los dos perfiles: no convierte `==` en `===`, `undefined` en `null`, ni
los operadores lógicos en resultados exclusivamente booleanos.

```js
import { parseEcmaSource } from 'craftscript';

const ast = parseEcmaSource('export const result = 2 ** 3 ** 2;', 'virtual.ts');
console.log(ast.body[0].kind); // ExportNamedDeclaration
const exported = ast.body[0];
if (exported.kind === 'ExportNamedDeclaration' &&
    exported.declaration?.kind === 'VariableDeclaration') {
  const expr = exported.declaration.declarations[0].init;
  if (expr?.kind === 'BinaryExpression') {
    console.log(expr.operator);  // **
    console.log(expr.right.kind); // BinaryExpression (3 ** 2)
  }
}
```

**Subconjunto implementado en I.2.C:**

- Declaraciones simples `let`, `const` y `var` (varios identificadores),
  declaraciones `function` con parámetros identificadores y sus
  exportaciones nombradas directas.
- Bloques, sentencia vacía, expresión, `if/else`, `while`, `break`,
  `continue`, `return` y `throw`; ASI en límites de estas sentencias.
- Literales numéricos, bigint, booleanos, null, cadenas, regexp (patrón y
  flags sin interpretación interna), plantillas y plantillas etiquetadas.
- Precedencia y asociatividad de operadores, asignación, actualización,
  secuencia, ternario y coalescencia. Rechaza mezclas no parentetizadas
  de `??` con `&&`/ `||` y bases unarias de potencia sin paréntesis.
- Arrays con huecos y spread, objetos con claves simples/calculadas,
  shorthand y spread, acceso, llamadas, encadenamiento opcional,
  expresiones bien delimitadas por paréntesis.
- Funciones regulares (declaraciones y expresiones) y flechas con parámetros
  identificadores simples. La especulación de flechas conserva el cursor.
- Rangos UTF-16 y coordenadas originales para cada nodo; los paréntesis
  permanecen como nodos explícitos. Bigint mantiene la cadena decimal
  exacta y regexp conserva patrón/flags en el valor del literal.

El parser elige el objetivo de regexp al comenzar una expresión y el de
división para continuarla; consume las llaves de interpolación mediante
`template-tail`. No adivina esos contextos a partir del token anterior.
Emite `PARSER_ERROR` para fallos sintácticos de su subconjunto y conserva
los diagnósticos `LEXER_ERROR` del scanner.

**Límites de `parseEcmaSource`:** esta API sigue siendo ECMAScript estricta,
sin sintaxis TypeScript, JSX ni decoradores. I.3.A ofrece una API sintáctica
TypeScript separada. Se comprueban las colisiones de declaraciones y
exportaciones del módulo (I.2.G) y la gramática interna de regexp (I.2.H).
I.2.I expone emisión estructural ECMAScript por API e I.2.J enlaza
módulos ESM locales explícitos mediante un compilador experimental propio.
I.2.K integra este motor en run, build y check de la CLI; I.2.L en Vite
e I.2.M en los diagnósticos del LSP. Quedan
pendientes la resolución estática de símbolos ordinarios y módulos
externos, transformaciones de target y el checker. Por tanto no es
un validador completo de programas ECMAScript. `createCompiler({ profile:
'compatible' })` y fmt mantienen el rechazo explícito; las operaciones
semánticas de editor compatibles aún no se ofrecen.
El AST nativo y su checker siguen intactos.

El ejemplo nativo analiza y muestra la forma del nuevo AST:

```sh
npm run build
node build/cli.js run examples/parser-ecmascript/main.csc
```

## Módulos ECMAScript y funciones avanzadas (I.2.D)

La API experimental `parseEcmaSource` se amplía con:

- Importaciones de efecto lateral, default, namespace y nombradas, con
  alias y nombres de exportación en cadenas. Exportaciones locales,
  directas, default (expresión o función, incluso anónima), reexportaciones
  y `export * as nombre`. Atributos estáticos `with { type: "json" }`.
- `import(source, options)` e `import.meta` como expresiones distintas:
  no se resuelven ni cargan módulos.
- Funciones regulares, async, generadoras y async-generadoras; flechas
  regulares y async. Parámetros identificadores simples, con inicializador
  (incluidos callbacks) y rest. Await en el módulo o cuerpo async,
  yield/yield* en cuerpos generadores.
- Gramática de cobertura para distinguir listas de parámetros y expresiones
  agrupadas/argumentos de `async(...)`, sin reanalizar subexpresiones. Los
  saltos de línea, los contextos de suspensión y los errores tempranos de
  parámetros se comprueban; los nodos conservan rangos y grafías.

```js
import { parseEcmaSource } from 'craftscript';

const ast = parseEcmaSource(
  'import load from "pkg"; export default async (n=2, ...xs)=>await load(n);',
  'virtual.mjs'
);
const exported = ast.body[1];
if (exported.kind === 'ExportDefaultDeclaration' &&
    exported.declaration.kind === 'ArrowFunctionExpression') {
  console.log(exported.declaration.async); // true
  console.log(exported.declaration.params.map(p => p.kind));
  // ['AssignmentPattern', 'RestElement']
}
```

**Evolución del contrato experimental:** `EcmaParameter` es ahora una
unión discriminada de Identifier, AssignmentPattern y RestElement;
`ExportNamedDeclaration.declaration` puede ser null para cláusulas de
exportación. Las funciones incorporan `async` y `generator` (las flechas
no son generadoras). No cambia el AST ni el compilador nativo.

La resolución de módulos queda para el binder. I.2.G incorpora las
comprobaciones de exportaciones locales y colisiones entre declaraciones.
Los patrones de desestructuración y estructuras de control se amplían
en I.2.E. Los métodos, clases y new se amplían en I.2.F; tipos TS y JSX
siguen pendientes.
El parser no ejecuta ni emite JS.

```sh
npm run build
node build/cli.js run examples/parser-modulos-funciones/main.csc
```

## Desestructuración y estructuras de control ECMAScript (I.2.E)

`parseEcmaSource` analiza patrones anidados de array/objeto en
declaraciones, asignaciones, parámetros (funciones y flechas), cabeceras
de iteración y catch. Conserva alias, claves calculadas, huecos,
inicializadores y rest. Los destinos de asignación pueden ser miembros
cuando la gramática lo permite; los bindings no pueden ser miembros ni
paréntesis. Los literales de array/objeto permanecen expresiones salvo
cuando su contexto exige un patrón.

Se añaden `for` clásico, `for in`, `for of`, `for await of`, `do while`,
`switch/case/default`, `try/catch/finally` (catch opcional sin binding),
sentencias etiquetadas y debugger. El contexto distingue el operador
binario in de la cláusula de iteración, y establece destinos válidos
para break/continue, incluso con etiquetas consecutivas; las funciones
anidadas no heredan los destinos.

```js
import { parseEcmaSource } from 'craftscript';

const ast = parseEcmaSource(
  'const [primero, ...resto] = datos; for (const {x=1} of filas) { x; }',
  'virtual.mjs'
);
const first = ast.body[0];
if (first.kind === 'VariableDeclaration') {
  console.log(first.declarations[0].id.kind); // ArrayPattern
}
console.log(ast.body[1].kind); // ForOfStatement
```

**Evolución del AST experimental:** `EcmaVariableDeclarator.id` es un
`EcmaBindingTarget` (Identifier, ArrayPattern u ObjectPattern).
`EcmaParameter` incorpora esos patrones, y AssignmentPattern/RestElement
pueden contener destinos anidados. AssignmentExpression.left admite
patrones además de expresiones. BreakStatement/ContinueStatement
conservan label (null si no hay etiqueta). Los nodos de for-of conservan
el flag await. La forma del AST nativo no cambia.

El parser detecta duplicados dentro de parámetros, bindings léxicos de
una misma declaración o catch, rest fuera de lugar, patrones inválidos,
default duplicado en switch y transferencias de control fuera de su
contexto. Las colisiones entre declaraciones y errores tempranos de
ámbitos completos se amplían en I.2.G. No se resuelven ni
ejecutan programas en este perfil experimental.

```sh
npm run build
node build/cli.js run examples/parser-patrones-control/main.csc
```

## Clases, métodos y construcción ECMAScript (I.2.F)

`parseEcmaSource` analiza declaraciones y expresiones de clase,
incluida la exportación por defecto anónima, herencia con extends,
constructores, campos públicos y privados, miembros y bloques estáticos,
claves calculadas, métodos, accesores get/set y métodos async/generadores.
También reconoce métodos concisos y accesores de objetos, new (con o sin
argumentos), super y new.target.

```js
import { parseEcmaSource } from 'craftscript';
const ast = parseEcmaSource(
  'class Caja extends Base { #valor=1; constructor(){super();} get valor(){return this.#valor;} } const caja=new Caja();',
  'virtual.mjs'
);
console.log(ast.body[0].kind); // ClassDeclaration
console.log(ast.body[1].kind); // VariableDeclaration
```

El AST experimental expone ClassBody, MethodDefinition, PropertyDefinition,
StaticBlock, PrivateIdentifier, ObjectMethod, NewExpression, Super y
MetaProperty; los métodos concisos tienen su propio nodo ObjectMethod,
y el tipo EcmaImportMeta se conserva como alias de EcmaMetaProperty.
Los nombres privados se comprueban en sus ámbitos de clase, incluso antes
de la declaración; se detectan duplicados (salvo pares válidos get/set),
constructores y accesores inválidos y usos prohibidos de super/new.target.
Los contextos de funciones ordinarias y flechas se distinguen, y los
inicializadores de campos y bloques estáticos aíslan el control de flujo.

Esta entrega es sintáctica: no verifica tipos, existencia de la clase base,
accesos privados en ejecución ni semántica de construcción. No habilita
el compilador compatible ni cambia el compilador nativo. Decoradores,
modificadores TypeScript y JSX se reservan para entregas posteriores.

```sh
npm run build
node build/cli.js run examples/parser-clases/main.csc
```

## Auditoría y consolidación ECMAScript (I.2.G)

El mismo `parseEcmaSource` ejecuta una comprobación propia de
errores tempranos una vez finalizada la traducción de los patrones
de cobertura. Se consideran:

- Declaraciones léxicas, imports, clases y funciones, y la propagación
  de var a través de bloques hasta el módulo, función o bloque static.
- Colisiones de parámetros con declaraciones léxicas del cuerpo;
  bindings de catch, encabezados de iteración y el ámbito común de
  los case de un switch. El sombreado válido sigue permitido.
- Exportaciones locales adelantadas, nombres exportados únicos
  (incluidos default, alias, reexportaciones y nombres de cadena),
  exportaciones locales inexistentes y bindings Unicode decodificados.

La API conserva el AST, sus rangos y `PARSER_ERROR`. No incorpora
un resolver de imports, un binder de referencias de expresiones ni un
checker. Tampoco ejecuta código de entrada.

Ejecutar solo la auditoría sintáctica, integrada también en los tests
generales:

```sh
node --import tsx --test tests/ecmascript-conformance.test.ts
```

Las dos matrices originales contienen 5.324 combinaciones de ámbitos
y 3.661 combinaciones de expresiones y cobertura. Node se usa
exclusivamente en los tests para analizar módulos sin enlazarlos ni
evaluarlos. Se identifican 16 casos de destinos de llamada que
V8 acepta durante el análisis pero CraftScript rechaza deliberadamente.
Las dos muestras de deuda de regexp (`/(/` y `/\k<a>/u`) se convierten
en regresiones negativas en I.2.H; no son una certificación global. No se infiere un porcentaje de compatibilidad a
partir de las matrices. El corpus diferencial I.0 del perfil nativo
sigue sin cambios.

```sh
npm run build
node build/cli.js run examples/parser-auditoria/main.csc
```

## Gramática interna de expresiones regulares (I.2.H)

El scanner contextual conserva su contrato léxico: delimita el patrón y
los flags. Al consumir un literal, `parseEcmaSource` comprueba su gramática
con un analizador propio; el AST conserva exactamente `{ pattern, flags }`
sin construir ni ejecutar un RegExp del programa de entrada.

Se validan grupos, alternativas, cuantificadores y aserciones; capturas
con nombre y referencias adelantadas, escapes decimales/octales de modo
legado, escapes de caracteres, rangos, propiedades Unicode y conjuntos
v (intersección, resta, clases anidadas, cadenas q). Los errores internos
son `PARSER_ERROR` con coordenadas UTF-16 dentro del patrón. Las fronteras
léxicas y flags inválidos siguen siendo `LEXER_ERROR`.

Las tablas de alias Unicode 17.0 son datos estáticos con aviso MIT en
LICENSE; no se añade dependencia de ejecución. La gramática sigue las
reglas de [ECMA-262, patrones de RegExp](https://tc39.es/ecma262/multipage/text-processing.html#sec-patterns),
incluidos modificadores locales y capturas homónimas solamente en
alternativas mutuamente excluyentes. Node 22 no acepta esas dos
extensiones modernas que sí acepta Node 24; el parser no negocia todavía
el objetivo de emisión. V8 acepta algunos nombres duplicados que la
regla MightBothParticipate rechaza, y rechaza los alias Hrkt y
Katakana_Or_Hiragana del fichero Unicode PropertyValueAliases.
Los tests registran estas diferencias y las variaciones de versión
Unicode; no se interpretan como una certificación de runtime. Existe
un límite explícito de 512 niveles de grupos/clases para proteger la pila.

```sh
node --import tsx --test tests/ecmascript-regexp.test.ts
npm run build
node build/cli.js run examples/parser-regexp/main.csc
```

La auditoría contiene 40.533 combinaciones de patrones comunes y
61.259 combinaciones pseudoaleatorias deterministas, además de 1.902
consultas de alias y casos de regresión. Solo los tests construyen
expresiones regulares de referencia para clasificar su sintaxis, nunca
las ejecutan contra cadenas. No se modifica la compilación nativa ni
la línea base I.0.

## Emisión JavaScript desde el AST ECMAScript (I.2.I)

La API experimental `emitEcmaSource(source, filePath, options?)` analiza
la entrada con el parser propio y devuelve `{ ast, filePath, code, map }`.
`emitEcmaProgram(ast, source, filePath, options?)` ofrece el mismo emisor
sobre un árbol producido por ese parser, sin modificarlo ni copiar el
texto completo de entrada.

```js
import { emitEcmaSource } from 'craftscript';

const result = emitEcmaSource('export const doble=n=>n*2;', 'ejemplo.mjs');
console.log(result.code); // export const doble = (n) => n * 2;
console.log(result.map.file); // ejemplo.mjs
```

Emite ESM moderno, con operadores, agrupaciones, literales en grafía
original (también regexp y plantillas), patrones, clases, funciones,
control de flujo e imports/exports preservados. Las pruebas comparan
árboles antes y después, sintaxis emitida contra Node, ejecución,
enlaces ESM y un stack trace original mediante source maps V3.
`outputFile` permite elegir el nombre generado del mapa; `map` es un
objeto serializable, con posiciones UTF-16 y contenido fuente. No se
escriben archivos ni se ejecuta la entrada automáticamente.

No es todavía un formateador sin pérdida: comentarios, hashbang y
espaciado original no se conservan; los mapas son por nodo, no por
carácter. El árbol debe corresponder al texto y al subconjunto del
parser; no se garantiza la emisión de transformaciones arbitrarias.
En esta entrega inicial no hay selección de target, resolución de módulos, JSX, borrado de
tipos ni checker compatible. El emisor aislado conserva los specifiers
por defecto; I.2.K añade una opción explícita para reescribir literales
de módulo con mapas correctos. I.2.L integra Vite sin reescribir los
specifiers; I.2.M integra diagnósticos LSP sin emitir. Fmt sigue reservado.

```sh
npm run build
node build/cli.js run examples/emision-ecmascript/main.csc
```

El ejemplo ejecuta expresamente el ESM generado en Node y muestra 42.

## Canalización ECMAScript compatible y enlace de módulos (I.2.J)

`createCompatibleCompiler({ host? })` selecciona explícitamente el motor
experimental. Expone `profile: 'compatible'`, `parseSource`,
`checkProject(entryFile, overrides?)`, `compileProject(entryFile, overrides?)`
y `compileSource(source, filePath)`. No adapta los resultados al AST o
checker nativos. `checkProject` analiza y enlaza sin emitir;
`compileProject` añade JavaScript ESM y source maps a todo el grafo
tras comprobar sus peticiones; `compileSource` devuelve el módulo de entrada.

```js
import { createCompatibleCompiler } from 'craftscript';
import { resolve } from 'node:path';

const entry = resolve('main.mjs');
const dep = resolve('dep.mjs');
const compiler = createCompatibleCompiler();
const project = compiler.compileProject(entry, new Map([
  [entry, 'export {n as answer} from "./dep.mjs";'],
  [dep, 'export const n=42;'],
]));
console.log(project.resolveExport(entry, 'answer'));
// { kind: 'resolved', filePath: rutaDeDep, bindingName: 'n' }
console.log(project.modules.get(entry).code);
```

El grafo admite ciclos de módulos, bindings vivos y reexportaciones
nombradas, default, namespace y star. Los nombres se decodifican, un
export explícito prevalece sobre star, y los diamantes al mismo binding
no son ambiguos. Un star ambiguo puede existir, pero importar o reexportar
ese nombre provoca `MODULE_LINK_ERROR` con ruta y posición de la petición.
Las comprobaciones de nombres se exponen en `module.bindings`; las
peticiones estáticas en `module.requests`; los nombres conocidos
en `module.exports`. `resolveExport` devuelve resolved, missing,
ambiguous o deferred para un archivo del grafo. En el caso de las
reexportaciones de namespace se expone el módulo destino y la identidad
de la declaración en `namespaceExport`.

**Alcance y decisiones:** solo se recorren specifiers relativos explícitos
`./` o `../` con extensión `.csc` o `.mjs`, sin atributos, escapes URL,
query, fragmento, controles ASCII ni barras invertidas. La identidad es la ruta absoluta
normalizada por el host, no realpath. Paquetes, `.js`, URL, extensiones
omitidas y demás peticiones delegadas no se leen ni se certifican:
`target: null` y los enlaces nombrados afectados son deferred. Un star
delegado puede añadir nombres que no figuren en exports. Los imports
dinámicos no se recorren. Los overrides de ruta absoluta preceden al host
y no hay caché entre compilaciones. No se resuelven globals ni se
verifican tipos, TDZ o errores de ejecución; no se ejecuta la entrada.
No se reescriben specifiers ni se escriben archivos (un consumidor de
`.csc` debe proporcionar posteriormente su propio adaptador ESM).
Por compatibilidad de runtime Node 22/24 se distinguen declaraciones
`export * as x` independientes incluso si apuntan al mismo namespace,
a diferencia de la identidad de namespace de ResolveExport de
[ECMA-262 2025](https://tc39.es/ecma262/2025/multipage/ecmascript-language-scripts-and-modules.html#sec-source-text-module-records-resolveexport).
La matriz de referencia usa Node solo en tests.

El motor explícito no descubre configuración y no cambia el punto
de entrada histórico `createCompiler({ profile: 'compatible' })`,
que continúa rechazando ese perfil. CLI, Vite y LSP tienen adaptadores
propios desde I.2.K, I.2.L e I.2.M respectivamente.
Esto no es aún compatibilidad TypeScript o JSX.

```sh
npm run build
node build/cli.js run examples/enlace-ecmascript/main.csc
```

El ejemplo crea un grafo temporal, ejecuta el ESM generado (42),
detecta una exportación inexistente y elimina sus archivos temporales.

## Perfil compatible en la CLI (I.2.K)

Selecciona el motor con `craftscript.json`:

```json
{
  "profile": "compatible"
}
```

El perfil nativo permanece predeterminado si no hay configuración.
`--project <ruta>` permite seleccionar otro config para todo el grafo.
En búsqueda automática se rechaza un `.csc` de otro perfil con
PROFILE_MISMATCH; un `.mjs` declara directamente su lenguaje
ECMAScript. No hay fallback ni mezcla silenciosa de los motores.
Los comandos admiten entradas `.csc` y `.mjs`.

- `check`: sintaxis y enlace estático local, sin emisión ni ejecución.
  El array JSON de diagnósticos conserva su contrato. Las peticiones
  delegadas y dinámicas se advierten por stderr: `[]` no certifica
  tipos, paquetes externos o destinos dinámicos.
- `run`: genera ESM en un temporal y ejecuta Node con Source Maps.
  Un loader conecta las peticiones del grafo con el JS generado y deja
  que Node resuelva los demás specifiers desde el archivo de origen.
  Se conservan las condiciones ESM de paquetes y aliases; los ciclos
  del grafo y los imports dinámicos a un módulo ya compilado funcionan.
  Desde I.2.N un módulo ESM delegado que vuelve a importar una fuente
  ya compilada reutiliza también la misma instancia y sus bindings vivos.
  No incorpora nuevos módulos .csc dinámicos al grafo. El temporal se
  limpia tras el resultado del hijo; import.meta.url apunta al artefacto.
- `build`: conserva la estructura desde la raíz común y emite
  exclusivamente `.mjs`, sin exigir type:module. Un archivo de salida
  explícito `.mjs` solo se admite para un módulo. Reescribe los enlaces
  estáticos a módulos del grafo y los imports dinámicos **literales**
  a módulos ya incluidos, durante la emisión (no editando JS a posteriori).
  Un literal .csc relativo que no pertenezca al grafo da CODEGEN_ERROR.
  Las referencias relativas literales a JS o activos delegados se
  reubican respecto de su archivo original; esos archivos no se copian.
  Los paquetes, aliases, URL e imports dinámicos calculados se conservan:
  deben ser resolubles desde el artefacto al ejecutarlo. No es un bundler.
  Si un import delegado vuelve a importar un MJS original copiado en la
  salida, puede existir una segunda instancia; se advierte al combinar
  MJS copiados con peticiones delegadas/dinámicas no incluidas. Para
  conservar esa identidad usa run o Vite en ese caso.
  Se comprueban todas las rutas de salida antes de escribir para detectar
  colisiones, fuentes originales, archivos ajenos, enlaces simbólicos
  de archivo y hardlinks. Se rechazan colisiones de mayúsculas/Unicode
  de forma conservadora para los sistemas de archivos de macOS.
  `--no-map` omite los nuevos mapas (no borra artefactos anteriores).
- `--ast` muestra el AST original compatible (incluidas anotaciones y declaraciones de tipo I.3.A–I); `fmt` sigue reservado
  porque el emisor todavía no preserva comentarios y trivia.

```sh
npm run build
node build/cli.js check examples/cli-compatible/main.csc
node build/cli.js run examples/cli-compatible/main.csc
node build/cli.js build examples/cli-compatible/main.csc -o dist/ejemplo-compatible
node dist/ejemplo-compatible/main.mjs
```

Los comandos run y node imprimen `Perfil compatible: 42`. La API nativa
histórica sigue reservada; Vite se integra en I.2.L y los diagnósticos
del LSP en I.2.M. I.3.A–I añaden sintaxis de tipos (no checker); JSX, downlevel y resolución
estática de paquetes siguen pendientes.

### Consolidación ECMAScript (I.2.N)

```sh
npm run audit:ecmascript
node build/cli.js run examples/auditoria-ecmascript/main.csc
```

El ejemplo imprime `Auditoría ECMAScript: 42` y verifica que una
importación desde JS delegado y otra desde CSC comparten el mismo
objeto y binding vivo de un MJS. El ejemplo utiliza run (loader ESM),
no el build CLI independiente. Los casos autocontenidos se verifican
con ambos comandos y también con Vite y Node.

### Base sintáctica TypeScript (I.3.A)

Con `{"profile":"compatible"}` en `craftscript.json`, los archivos CSC
admiten anotaciones en variables, parámetros (incluidos opcionales,
default, rest y patrones), retornos de funciones/flechas/métodos y campos
de clases. Se reconocen tipos primitivos, referencias cualificadas,
literales, arrays, unión, intersección y paréntesis. El AST conserva
los tipos y sus rangos; el emisor estructural los borra, sin cambiar el
orden de evaluación ni los Source Maps.

```ts
import { parseTypeScriptSource, emitTypeScriptSource } from 'craftscript';
const source = 'const doble = (n: number): number => n * 2;';
const ast = parseTypeScriptSource(source, 'virtual.csc');
const { code, map } = emitTypeScriptSource(source, 'virtual.csc');
```

`parseEcmaSource` y `emitEcmaSource` permanecen estrictamente JS; los MJS
del grafo también se analizan como JS. La API compatible de proyecto, CLI,
Vite y LSP comparten el mismo parser CSC. El perfil nativo no cambia.

```sh
npm run build
node build/cli.js check examples/tipos-typescript-basicos/main.csc
node build/cli.js run examples/tipos-typescript-basicos/main.csc
```

Salida: `Sintaxis TypeScript: 42`.

**Límites:** no se comprueban tipos/asignaciones ni se resuelven nombres
de tipos; `const n: number = "texto";` pasa el análisis sintáctico aunque
TypeScript lo rechace semánticamente. Desde I.3.B se admiten alias, objetos
y tuplas de tipo; I.3.C añade tipos de función y firmas, I.3.D interfaces
e I.3.E genéricos; I.3.F añade operadores y tipos avanzados e I.3.G aserciones y predicados; I.3.H añade cláusulas explícitas de tipos e I.3.I modificadores de clase y anotaciones catch; I.3.J sobrecargas y propiedades de constructor; I.3.K enumeraciones ordinarias y ambientales; I.3.L namespaces y módulos ambientales; I.3.M alias legacy internos y ambientales. Aún no se admiten
JSX/TSX ni la compilación de archivos
TS/TSX como fuentes propias. En el brazo verdadero de un ternario, una
flecha con retorno anotado pero parámetros no anotados requiere rodearse
de paréntesis si la lista también es una expresión JS válida; evita
confundir los dos puntos del ternario. No hay formateador ni servicios
semánticos compatibles. El corpus I.0 permanece fijo.

### Tipos estructurales (I.3.B)

El perfil compatible CSC admite alias `type Nombre = Tipo` locales y
`export type Nombre = Tipo`, incluidos los recursivos, combinaciones
con unión/intersección (también con marcador inicial) y tipos anidados.
Los tipos de objeto admiten propiedades con anotación explícita,
opcionales, `readonly`, claves de identificador/cadena/número y firmas
de índice `[clave: tipo]: tipo`. Las tuplas admiten etiquetas, elementos
opcionales y rest, tuplas vacías y `readonly` en arrays/tuplas.

```ts
type Persona = { readonly nombre: string; edad?: number };
type Fila = readonly [nombre: string, puntuacion: number, bonus?: number];
type Registro = { [clave: string]: number };
const fila: Fila = ["CraftScript", 40, 2];
```

Las declaraciones de tipo se conservan en `--ast` y la API
`parseTypeScriptSource`, pero se borran al emitir JavaScript. Un
`export type` de alias no crea una exportación de valor ESM; pueden
coexistir un alias y un valor homónimo. Los módulos solo de tipos
pueden enlazarse por efectos, pero importar el alias como valor se
rechaza. La separación de espacios de nombres de tipos/valores para
la resolución de tipos está todavía por implementar.

```sh
npm run build
node build/cli.js run examples/tipos-estructurales-typescript/main.csc
```

Salida: `Tipos estructurales: 42`.

**Límites:** I.3.B sigue siendo sintaxis y borrado, no comprueba
asignaciones, nombres de tipos, restricciones de índices/tuplas ni
modificadores semánticos. No admite aún propiedades de tipo sin
anotación ni claves calculadas arbitrarias (I.3.F añade claves estáticas). I.3.H añade `import type` y `export type { … }`. I.3.C amplía las firmas de función/método/llamada;
I.3.D reutiliza estas firmas en interfaces e I.3.E admite alias y firmas genéricos.
El modo ECMAScript estricto, MJS y el perfil nativo no cambian.
Los tipos excesivamente profundos producen un diagnóstico controlado.

### Tipos de función y callbacks (I.3.C)

En CSC compatible, las firmas de tipo permiten declarar callbacks y
funciones que retornan otras funciones. El parser reconoce parámetros
simples, patrones de desestructuración de array/objeto sin expresiones
ni inicializadores, opcionales, rest y el parámetro especial `this`
en firmas no constructoras. Admite tipos de constructor `new (...) => T`
y `abstract new (...) => T`, así como firmas de método (incluidas las
opcionales), llamada y construcción en tipos de objeto. Las sobrecargas
de firmas de objeto se conservan en orden en el AST, no son declaraciones
de implementación.

```ts
type Transformador = (valor: number) => number;
type Operaciones = {
  ejecutar(valor: number, transformar?: Transformador): number;
};

function aplicar(valor: number, transformar: Transformador = n => n * 2): number {
  return transformar(valor);
}

const preparar = (base: number): (extra: number) => number => extra => base + extra;
```

El retorno de un tipo flecha abarca uniones e intersecciones. Una firma
que sea miembro de una unión/intersección necesita paréntesis
(por ejemplo `((n: number) => number) | null`); un array de funciones
también usa paréntesis. Las APIs y `--ast` distinguen las agrupaciones,
los tipos de función/constructor y las firmas de objeto; el emisor
continúa borrando los tipos. Los valores por defecto pertenecen a la
implementación de la función, no a una firma de tipo.

```sh
npm run build
node build/cli.js run examples/callbacks-typescript/main.csc
```

Salida: `Callbacks TypeScript: 42`.

**Límites:** todavía no hay checker, inferencia ni resolución de nombres
o sobrecargas de tipos. Una anotación omitida permanece ausente en el AST.
Las declaraciones de sobrecarga de implementación,
accesores de tipo, patrones de firma con claves calculadas o
defaults y parámetros `this` en funciones de ejecución quedan pendientes.
Se mantiene el límite de anidamiento I.3.B y la disambiguación limitada
de retornos de flechas en ternarios I.3.A. No hay cambios en MJS,
el modo ECMAScript estricto ni el perfil nativo.

### Interfaces TypeScript (I.3.D)

El perfil compatible CSC admite interfaces locales, `export interface`
y `export default interface Nombre`, con herencia múltiple mediante
`extends` y referencias simples o cualificadas. Reutiliza las firmas
estructurales de I.3.B–C, incluidas propiedades opcionales/readonly,
métodos, índices, firmas de llamada y construcción. Las clases
declaradas y expresiones de clase admiten `implements`, combinado con
`extends` de ejecución. El tipo polimórfico `this` puede aparecer en
anotaciones/firmas.

```ts
interface Identificado { nombre: string }
interface Calculable { calcular(): number }
interface Resultado extends Identificado, Calculable {
  sumar(extra: number): this;
}
class Contador implements Resultado {
  nombre = "CraftScript";
  valor = 21;
  sumar(extra: number): this { this.valor += extra; return this; }
  calcular(): number { return this.valor; }
}
const resultado: Resultado = new Contador().sumar(21);
```

Las interfaces y `implements` permanecen en el AST, pero se borran
en JavaScript. No se generan bindings ESM para interfaces, incluso
exportadas por defecto; un valor homónimo sí puede exportarse.
Los módulos exclusivamente de tipos conservan su mapa de origen.

```sh
npm run build
node build/cli.js run examples/interfaces-typescript/main.csc
```

Salida: `Interfaces TypeScript: 42`.

**Límites:** la fase es sintáctica. No verifica que una clase implemente
su contrato, que las bases existan o sean válidas, ni la asignabilidad
o la ubicación semántica de `this`. Las redeclaraciones se conservan
por separado, sin fusión semántica. I.3.E añade bases genéricas.
No se admiten accesores de tipo ni declaraciones JSX/TSX. I.3.H añade imports/exports explícitos de tipos. El modo JS estricto, MJS y el
perfil nativo no cambian.

### Genéricos TypeScript (I.3.E)

Entrega agrupada: parámetros y argumentos de tipo en alias, interfaces,
clases, funciones, flechas (incluidas async), firmas de función/constructor
y métodos. Los parámetros conservan restricciones `extends`, defaults
de tipo y grafías `const`, `in`, `out` (sin semántica todavía).
Las referencias cualificadas, bases de clase/interfaz y contratos
`implements` pueden llevar argumentos anidados.

```ts
interface Contenedor<T> { valor: T }
type Transformador<T, U = T> = (valor: T) => U;
class Caja<T> implements Contenedor<T> {
  valor: T;
  constructor(valor: T) { this.valor = valor; }
  transformar<U>(f: Transformador<T, U>): Caja<U> {
    return new Caja<U>(f(this.valor));
  }
}
function identidad<const T>(valor: T): T { return valor; }
const fn = identidad<number>;
const r = new Caja<number>(fn(21)).transformar<number>(n => n * 2);
```

Se admiten llamadas con argumentos explícitos (incluidas opcionales),
constructores, etiquetas de plantilla y especialización de valores
sin llamarlos. El AST conserva las listas con rangos completos y el
emisor las borra estructuralmente. El scanner contextual separa
aperturas/cierres anidados sin alterar `<<`, `>>` ni comparaciones
cuando no se confirma una producción de tipo.

```sh
npm run build
node build/cli.js run examples/genericos-typescript/main.csc
```

Salida: `Genéricos TypeScript: 42`.

**Límites:** no se resuelven ni sustituyen parámetros, no se infieren
tipos ni se verifica la aridad, restricciones, defaults o varianza.
I.3.F añade tipos condicionales, mapeados, indexados y operadores avanzados
de tipo. I.3.G añade aserciones y predicados. JSX/TSX, declaraciones de sobrecarga de
implementación siguen pendientes. I.3.H añade cláusulas explícitas de import/export de tipos. Las ambigüedades con expresiones se cubren con
un subconjunto probado frente a TS 7.0.2; no se certifica todavía
toda la gramática. ECMAScript estricto, MJS y perfil nativo no cambian.

### Tipos avanzados y operadores de tipo (I.3.F)

El parser propio reconoce tipos condicionales con `infer` (incluidas
restricciones), acceso indexado, `keyof`, `unique`, consultas `typeof`,
tipos mapeados con remapeo `as` y modificadores `readonly` y `?`
(con signos + y -), plantillas de tipos y referencias de tipo
`import("m").T` y `typeof import("m").valor`.

```ts
type Editable<T> = { -readonly [K in keyof T]-?: T[K] };
type Elemento<T> = T extends readonly (infer U)[] ? U : never;
type Getters<T> = { [K in keyof T as `leer${Capitalize<K & string>}`]: () => T[K] };
type Evento<T> = `${keyof T & string}Actualizado`;
type Modelo = import("./modelo.csc").Modelo;
type Valor = Modelo["valor"];
```

El AST conserva la estructura, precedencia, rangos y grafía de los
modificadores. Las referencias de tipo admiten atributos estáticos
`with` y no provocan importación dinámica, carga ni enlace ESM.
Los miembros de objetos e interfaces admiten claves calculadas
estáticas: nombres simples/cualificados y literales de cadena/número.
La emisión sigue borrando los tipos sin invocar TypeScript; los
mapas apuntan a la fuente CSC original.

```sh
npm run build
node build/cli.js run examples/tipos-avanzados-typescript/main.csc
```

Salida: `Tipos avanzados TypeScript: 42`.

**Límites:** I.3.F reconoce sintaxis, no evalúa condicionales,
inferencias, remapeos, operadores ni referencias de tipo. No resuelve
ni comprueba imports exclusivamente de tipo, atributos ni nombres.
Las claves calculadas arbitrarias y los miembros adicionales en
un tipo mapeado quedan fuera del subconjunto. I.3.G añade aserciones
y predicados; I.3.H añade cláusulas explícitas import/export de tipos.
Las declaraciones restantes y JSX/TSX siguen pendientes.
Se verifican los casos incorporados contra TS 7.0.2; no se certifica
todavía toda la gramática. ECMAScript estricto, perfil nativo y
corpus I.0 no cambian.

### Aserciones y predicados de tipo (I.3.G)

El perfil compatible CSC admite `as T`, `as const`, `<T>valor`,
`<const>valor`, `satisfies T` y la aserción no-null postfija `!`.
También conserva la asignación definida en variables simples y campos
anotados sin inicializador. Los retornos de funciones/flechas y firmas
de llamada/método pueden expresar `v is T`, `this is T`,
`asserts v`, `asserts v is T` y `asserts this is T`.

```ts
function esNumero(v: unknown): v is number {
  return typeof v === "number";
}
function comprobar(v: unknown): asserts v is number {
  if (!esNumero(v)) throw Error("Número no válido");
}
let dato!: unknown;
dato = 21;
comprobar(dato);
const n = dato as number;
const factor = [2] as const;
const resultado = (<number>(n * factor[0])) satisfies number;
```

El AST distingue todos los operadores y sus operandos/tipos; al emitir
se borra exclusivamente la sintaxis de tipo. Las agrupaciones preservan
precedencia, receptores, evaluación única, cadenas opcionales y directivas.
Los predicados son un retorno especial, no un tipo autónomo. Los tipos
públicos de retornos de función y firma admiten ahora `TsReturnType`.

```sh
npm run build
node build/cli.js run examples/aserciones-typescript/main.csc
```

Salida: `Aserciones TypeScript: 42`.

**Límites:** se admite la gramática comprobada sin checker. Ninguna
aserción convierte valores, comprueba nulidad, congela objetos o
valida contratos en runtime; las comprobaciones escritas en el cuerpo
de una función sí se ejecutan. Todavía no se aplica el narrowing ni
la semántica de asignación definida, const o satisfies. Las aserciones
angulares son sintaxis CSC sin JSX; su disambiguación con JSX/TSX
será posterior. I.3.H añade cláusulas import/export solo de tipo.
Las declaraciones restantes y modificadores de clase aún están pendientes. Los casos
diferenciales se contrastan con TS 7.0.2; el modo ECMAScript estricto,
perfil nativo y corpus I.0 no cambian.

### Importación y exportación de tipos (I.3.H)

El perfil compatible CSC conserva la marca `typeOnly: true` en la
declaración o specifier nombrado que usa explícitamente `type`.

```ts
import type Resultado from "./tipos.csc";
import type * as Tipos from "./tipos.csc";
import { inicial, type Factor } from "./modelo.csc";
export type { Factor } from "./modelo.csc";
export type * from "./tipos.csc";
export type * as Contratos from "./tipos.csc";
```

La política de borrado sigue `verbatimModuleSyntax` de TypeScript:
una cláusula completa `import type` o `export type` no genera
solicitudes ESM, ni siquiera si el archivo referenciado no existe.
Los specifiers inline se eliminan individualmente; una lista
`import { type T } from "m"` se convierte en `import {} from "m"`
y conserva los efectos secundarios de m. Un reexport inline vacío
también conserva el enlace. Los valores no marcados se conservan,
incluso si solo se usan en una anotación. Para evitar ejecutar un
módulo exclusivamente de tipos usa la cláusula completa.

```sh
npm run build
node build/cli.js run examples/modulos-typescript/main.csc
```

Salida: `Módulos TypeScript: 42`.

**Límites:** no se resuelven ni verifican símbolos del espacio de tipos,
conflictos de nombres de tipo, atributos o restricciones semánticas.
No se infiere que un import/export sin marca sea exclusivamente de
tipo. Los errores de bindings/exportaciones de valor se conservan.
Los alias legacy internos y ambientales se incorporan en I.3.M; los
require/export = de ejecución requieren interoperabilidad CommonJS. Las
declaraciones ambientales, de enum y namespace se incorporan en I.3.I–I.3.L. El modo ECMAScript estricto, perfil nativo y
corpus I.0 no cambian.

### Declaraciones y modificadores TypeScript (I.3.I)

El perfil compatible acepta clases abstractas, modificadores de miembros
`public`, `protected`, `private`, `readonly`, `override`, `abstract`
y `declare`, miembros opcionales y anotaciones en `catch`.

```ts
abstract class Base {
  protected readonly n = 21;
  declare ausente: string;
  abstract resultado(): number;
}
class Calculadora extends Base {
  override resultado(): number { return this.n * 2; }
}
declare function externa(): number;
```

Los modificadores se conservan en el AST. Las firmas abstractas y
los campos `declare` se eliminan por completo; un campo opcional
ordinario sí se emite. `declare var/let/const` con tipo explícito,
`declare function` y `declare class` admiten exportación nombrada
y no crean bindings ESM de ejecución. Las clases abstractas sí
se emiten como clases JS. Las referencias de tipo no se resuelven.

```sh
npm run build
node build/cli.js run examples/declaraciones-typescript/main.csc
```

Salida: `Declaraciones TypeScript: 42`.

**Límites:** sin checker ni verificación semántica de visibilidad,
override, readonly o implementaciones abstractas. Las sobrecargas y
propiedades de parámetros se incorporan en I.3.J y enum ordinario y
ambiental en I.3.K. I.3.L incorpora namespaces, módulos ambientales y
declaraciones globales del subconjunto documentado.
Se mantiene el perfil nativo y el modo ECMAScript estricto.

### Sobrecargas y propiedades de constructor (I.3.J)

El perfil compatible conserva las firmas de sobrecarga de funciones
(locales, exportadas y default con nombre), métodos de clase
(incluidos estáticos, privados y claves calculadas estáticas) y
constructores en el AST. Exige una implementación contigua y solo
esta aporta el binding o miembro de ejecución; un método opcional
sin cuerpo también se borra. Las firmas no evalúan sus claves ni
cargan módulos referenciados exclusivamente por tipos.

Los modificadores `public`, `protected`, `private`, `readonly` y
`override` en parámetros simples de constructores concretos crean
campos propios; admiten anotaciones, opcionalidad y valores por defecto.

```ts
function doble(x: number): number;
function doble(x: string): string;
function doble(x: number | string): number | string {
  return typeof x === "number" ? x * 2 : x + x;
}
class Base {
  constructor(protected readonly factor: number) {}
}
class Calculadora extends Base {
  constructor(public readonly valor: number) { super(2); }
  resultado(): number { return this.valor * this.factor; }
}
```

La emisión ESM usa campos nativos ES2022, antes de los demás campos
de instancia, y asignaciones después del prólogo de directivas en
una clase base o de la llamada directa a `super()` en una derivada.
Así se preservan defaults, setters heredados, orden de campos y
ámbitos; también se reconoce una llamada directa dentro de un bloque
`try`. Las llamadas a super condicionales o dentro de expresiones
no se transforman: se diagnostican si hay propiedades de parámetro.
No se admiten propiedades de parámetro rest, desestructuradas ni en
firmas sin implementación. No se resuelven ni seleccionan sobrecargas
según tipos, ni se verifica acceso/override/readonly: el checker
es posterior. Los perfiles nativo y ECMAScript estricto no cambian.

```sh
npm run build
node build/cli.js run examples/sobrecargas-typescript/main.csc
```

Salida: `Sobrecargas TypeScript: 42, okok`.

### Enumeraciones TypeScript (I.3.K)

El perfil compatible acepta enum numérico, de cadena y mixto, local
o exportado, con nombres de identificador o cadena (también literal
entre corchetes), inicializadores explícitos y autonumeración.
Los miembros se conservan en el AST propio, incluida su expresión
original y sus rangos. El mismo nombre puede fusionarse en un ámbito,
con miembros distintos y el mismo carácter export.

```ts
export enum Estado {
  Inicio = 21,
  Procesado = Inicio * 2,
}
export enum Estado { Terminado = 43 }
export enum Etiqueta { Correcto = "ok", Error = "error" }
console.log(Estado.Procesado, Estado[42], Etiqueta.Correcto);
```

La emisión ESM genera un binding por enumeración y un IIFE por
declaración, usando un objeto ordinario como TypeScript. Los números
tienen asignación inversa, las cadenas no; se preservan el orden y
los efectos de los cálculos numéricos. Se admiten referencias a miembros
anteriores, constantes sin anotación y otras enumeraciones anteriores
en el mismo ámbito sintáctico; las expresiones constantes numéricas,
de cadena, plantillas y operaciones bit a bit se pliegan sin ejecutar
código de usuario. Una referencia numérica calculada (p. ej. llamada,
operación numérica explícita, binding local numérico, Math.PI sin
sombreado) se emite en ejecución y no permite autonumerar el siguiente
miembro. Los enum ambientales se borran, sin crear exports de valor.

**Límites:** sin binder/checker no se resuelven constantes importadas
ni referencias de otros ámbitos, ni todos los tipos de inicializador.
Las referencias no resueltas que podrían ser constantes de cadena
requieren resolución posterior o una expresión explícitamente numérica;
las formas con ámbitos/efectos de control no soportadas (p. ej. await,
yield, this, funciones anidadas) se diagnostican. No se admite
`const enum`: requiere resolver e insertar referencias e impedir que
se materialice un objeto incorrecto. Tampoco se fusiona con namespaces
ni se comprueba asignabilidad o uso como tipo. Los perfiles nativo y
ECMAScript estricto no cambian.

```sh
npm run build
node build/cli.js run examples/enumeraciones-typescript/main.csc
```

Salida: `Enumeraciones TypeScript: 42, Procesado, ok`.

### Namespaces y módulos ambientales (I.3.L)

El perfil compatible conserva declaraciones `namespace` locales/exportadas,
punteadas y anidadas en su AST. Se admite también la grafía histórica
`module Nombre` (TypeScript 7 recomienda `namespace`). Dos declaraciones
del mismo namespace pueden fusionarse, conservando el ámbito privado de
cada cuerpo y compartiendo las propiedades exportadas del objeto.

```ts
export namespace Datos {
  export interface Registro { valor: number }
  export let valor = 40;
  export namespace Estado { export const etiqueta = "ok"; }
}
export namespace Datos {
  export function incrementar(paso: number) {
    valor += paso;
    return valor;
  }
}
declare module "servicio-externo" {
  export interface Respuesta { total: number }
}
```

La emisión ESM usa un IIFE por declaración con valor, un binding por
nombre en cada ámbito y un objeto compartido para los miembros fusionados.
Las variables exportadas son propiedades vivas; las funciones, clases,
enum y namespaces exportados conservan su binding local cuando corresponde.
Se respetan parámetros, ámbitos de bloque, funciones, claves calculadas,
abreviaturas de objeto y destinos de asignación. Los namespaces vacíos o
exclusivamente de tipo no introducen exports de valor. Se borran
`declare namespace`, `declare module "nombre"` (incluida la forma abreviada)
y `declare global` sin crear solicitudes ESM; se conservan sus declaraciones
y cláusulas ambientales admitidas en el AST.

**Límites:** no se resuelven símbolos ambientales ni miembros de tipo, no
se comprueban augmentations o declaraciones semánticamente. La fusión con
clase/función/enum, los enum fusionados entre cuerpos distintos de namespace,
desestructuración exportada, const enum y exportaciones
default ambientales anónimas quedan pendientes. El subconjunto runtime
solo admite exportaciones de declaraciones en namespaces de nivel de módulo
o anidados. No hay binder/checker, JSX ni cambio de perfil nativo/ECMAScript.

```sh
npm run build
node build/cli.js run examples/namespaces-typescript/main.csc
```

Salida: `Namespaces TypeScript: 42, ok`.

### Módulos legacy TypeScript (I.3.M)

El perfil compatible admite alias internos de entidades locales de valor,
incluidos alias exportados en el módulo o dentro de namespaces:

```ts
namespace Datos {
  export namespace Estado {
    export let valor = 40;
    export function incrementar(paso: number) {
      valor += paso;
      return valor;
    }
  }
}
export import Estado = Datos.Estado;
export import Instantanea = Datos.Estado.valor;
```

El alias evalúa su objetivo una vez al ejecutarse (var en el módulo o
cuerpo local, propiedad para un alias exportado dentro de namespace).
Un alias de objeto conserva su identidad; un alias a un número guarda
la instantánea. No es un import ESM vivo del objetivo ni genera un
specifier. Se admiten nombres de namespace/enum locales y miembros
exportados de valor conocidos de manera sintáctica, incluidas cadenas
de alias a objetos namespace/enum. No se resuelven módulos, alias de
tipo implícitos, propiedades ordinarias no demostrables ni ciclos.

También se conservan en el AST y se borran:

- `import type X = require("paquete")` (también exportado).
- Los alias internos en cuerpos ambientales y `import X = require("paquete")`
  dentro de un módulo ambiental literal.
- `export = Identificador` o nombre cualificado en un módulo ambiental
  literal, sin combinarlo con otras exportaciones explícitas.

**Límites ESM:** `import = require` de ejecución y `export =` de ejecución
se diagnostican, no se traducen a import/export default ni se introduce
un puente Node-only createRequire. La forma interna `import type X = N.T`
no es válida en TS 7; puede usarse un alias `type X = N.T`. La compatibilidad
CJS, .d.ts y resolución entre módulos es posterior. En un alias interno
no cualificado hacia un miembro exportado de un namespace fusionado se
conserva la propiedad del objeto; en el caso de regresión documentado,
TS 7.0.2 deja un identificador libre y su salida falla en ejecución.

```sh
npm run build
node build/cli.js run examples/modulos-legacy-typescript/main.csc
```

Salida: `Módulos legacy TypeScript: 42, 40`.

I.3 concluye el alcance sintáctico planificado, **no** la conformidad
completa con TypeScript. Las funcionalidades pendientes y su fase de
destino se mantienen en `compatibility/README.md`. El siguiente hito
es I.4 (binder y checker base).

### Infraestructura del binder compatible (I.4.A)

El binder registra las declaraciones de una fuente ya parseada y prepara
los ámbitos y símbolos que necesitará la resolución de nombres. No
modifica el AST ni infiere ni juzga tipos. Una misma grafía puede tener
contribuciones independientes de valor y tipo:

```ts
type Datos = number;
const Datos = 21;
interface Registro { valor: number }
interface Registro { etiqueta: string }
```

API experimental:

```ts
import { bindCompatibleSource, bindCompatibleProgram, createCompatibleCompiler } from "craftscript";

const binding = bindCompatibleSource("type N=number; const N=42;", "virtual.csc");
const value = binding.ownSymbol(binding.rootScopeId, "N", "value");
const type = binding.ownSymbol(binding.rootScopeId, "N", "type");
// value y type comparten el ID de símbolo, con declaraciones distintas.
console.log(binding.diagnostics);
```

`createCompatibleCompiler().bindSource` ofrece el mismo análisis unitario.
`bindCompatibleProgram` utiliza la identidad de nodos del AST original:
`scopeOf` consulta su ámbito y `symbolOfDeclaration` identifica solo
nodos de declaración (no referencias de uso). Las tablas y sus rangos
son instantáneas inmutables; IDs deterministas locales a una llamada,
no persistentes entre archivos/versiones. `ownSymbol` consulta únicamente
la tabla indicada, por nombre y espacio, no asciende padres ni resuelve aliases.

- Espacios valor/tipo/namespace y contribuciones por declaración; aliases
  conservan candidatos y su origen sin resolver el módulo.
- Ámbitos léxicos, fronteras var, parámetros con y sin expresiones,
  funciones/clases, firmas, genéricos, mapped/infer, catch, switch y for.
- Namespaces/enum fusionados conservan tablas de miembros compartidas;
  los cuerpos privados de namespaces siguen separados.
- Los módulos/global ambientales se registran en ámbitos aislados; no
  se aplican augmentations ni se inventan exports/resoluciones.
- Diagnósticos acumulados `BINDER_DUPLICATE_DECLARATION` con rangos de
  la declaración conflictiva y su precedente para conflictos inequívocos.

```sh
npm run build
node build/cli.js check examples/binder-compatible/main.csc --symbols
node examples/binder-compatible/inspect.mjs
```

El primer comando de check imprime JSON con scopes, symbols,
exportClauses y diagnostics del archivo de entrada; devuelve 1 si hay
conflictos de binder, sin exigir módulos externos. No se combina con
--ast ni --diagnostics-json. El ejemplo de inspección devuelve
`Binder I.4.A: 0 diagnósticos; valor/tipo y ámbitos correctos.`

**Límite:** el binder de I.4.A es opt-in. El check/run/build habitual,
Vite, LSP y checker nativo conservan el comportamiento previo. No se
resuelven referencias de uso, cadenas de namespace, nombres importados,
alias, miembros de clase/interfaz, augmentations, TDZ ni reglas completas
de fusión/asignabilidad. Los conflictos que dependen de alias, firmas
o tipos aún no se diagnostican; se conservan las contribuciones.

### Resolución local de referencias compatible (I.4.B)

`resolveCompatibleSource(source, filePath, options?)`, `resolveCompatibleProgram(ast, filePath, options?)`
y `createCompatibleCompiler().resolveSource(...)` amplían el binder de una
sola fuente con una tabla inmutable de usos. Cada referencia conserva
rango, ámbito, espacio solicitado, rol (lectura, escritura, tipo, consulta
de tipo, predicado, alias/export, etc.), ID del símbolo candidato y las
contribuciones seleccionadas. `referenceOf(node)` consulta por identidad
del identificador raíz del AST original.

```bash
node build/cli.js check examples/referencias-compatible/main.csc --references
node examples/referencias-compatible/inspect.mjs
node build/cli.js run examples/referencias-compatible/main.csc
```

Estados: `resolved` liga únicamente la raíz local; `deferred-alias`
conserva un alias sin comprobar el destino; `deferred-implicit` marca
casos como arguments/typeof this sin inventar símbolos; `unresolved`
indica ausencia de nombre local; `wrong-space` identifica un candidato
en otro espacio, no un enlace válido. Las rutas cualificadas de tipo se
conservan sin resolver su cola; las propiedades ordinarias no son usos
léxicos. El acceso calculado sí recorre sus expresiones.

Por defecto los nombres externos o en otro espacio no son errores
automáticos: podrían depender de librerías. Se diagnostican los usos
runtime inequívocos de alias import type y predicados sin parámetro
propio, además de las colisiones del binder. `--strict-local` (o
`{strictLocal:true}` en API) convierte nombres sin enlace local y
espacios incompatibles en errores, solo para modelos de mundo cerrado:
por ejemplo, console no está declarado en el ejemplo. No combina con
--symbols, --ast o --diagnostics-json (ambos modos de inspección son JSON).
La inspección no lee dependencias. El check/run/build ordinario, Vite y
LSP no activan esta fase. Miembros, objetivos de alias, librerías,
TDZ, legalidad de tipos y asignabilidad siguen pendientes.


### Miembros cualificados y alias locales compatibles (I.4.C)

La misma API de I.4.B y `check --references` añaden a cada referencia
`target`: destino final, espacio y contribuciones seleccionadas,
rol de acceso, segmentos con rangos, estado y primer segmento que falla.
`symbolId`, `matchedSpace`, `declarationIndices` y `status` en la raíz
siguen describiendo **el candidato léxico** de I.4.B, no el destino;
un alias con raíz `deferred-alias` puede tener `target.status === 'resolved'`.
`qualifiedTailDeferred` indica ahora si la cola no quedó completamente
ligada. Las rutas de puntos en expresiones de valor conservan el rol de
lectura de su raíz y el rol de lectura/escritura del miembro en target.

- Se buscan únicamente miembros en tablas compartidas de exports de
  namespaces y miembros de enums; nunca los privados ni los padres de
  la tabla. El espacio terminal de N.T como tipo es type, no namespace.
- `aliases` registra cada declaración de alias con su destino final;
  `aliasOf(symbolId, declarationIndex)` consulta por ID local.
  `segmentOf(node)` consulta el segmento visitado por identidad del AST;
  `referenceOf(node)` sigue siendo exclusivo de la raíz.
- Un destino no ligado conserva un estado explícito: externo, implícito,
  propiedad ordinaria pendiente, ambiguo, ausente, privado, incompatible
  o ciclo. Los ciclos de alias se diagnostican en sus participantes; los
  errores propagados se identifican con `failureViaAlias`.
- `--strict-local` añade diagnósticos de miembros no declarados,
  privados y espacios terminales incompatibles. Es una inspección de
  mundo cerrado: no afirma que no existan miembros por ampliaciones
  externas o propiedades de prototipo. Se conservan las restricciones
  inequívocas de alias type-only sin activar el checker.

```bash
node build/cli.js check examples/miembros-compatible/main.csc --references
node examples/miembros-compatible/inspect.mjs
node build/cli.js run examples/miembros-compatible/main.csc
```

Salida del inspector: `Resolución I.4.C: miembros y alias locales correctos.`
La ejecución imprime 42. Las propiedades de instancias/estáticos de
clases, claves calculadas de ECMAScript, imports externos y enlace
entre archivos siguen pendientes. No se resuelven tipos estructurales,
inferencia ni asignabilidad; tampoco se amplía la gramática legacy
de I.3.M. El check/run/build habituales, Vite y LSP mantienen el
comportamiento anterior.


### Enlace semántico de módulos locales (I.4.D)

`createCompatibleCompiler().resolveProject(entryFile, overrides?, options?)`
y `resolveCompatibleProject(entryFile, host?, overrides?, options?)`
construyen un grafo semántico **opt-in** independiente del grafo de
ejecución. Conservan tanto las solicitudes ESM como las de tipo
(`import type`, `export type`, `import("…").T` y `typeof import("…")`).
Los overrides absolutos preceden a las lecturas del host y se comprueba
el perfil y la identidad física de los módulos alcanzables.

- `modules` es un array serializable. Cada unidad tiene AST, binder,
  solicitudes, imports, exports, referencias semánticas e importTypes.
  `moduleOf(path)`, `resolveExport(path, name)`, `referenceOf(node)` e
  `importTypeOf(node)` permiten consultar el mismo modelo sin mutarlo.
- Un destino de símbolo se identifica por `filePath + symbolId`, con
  contribuciones y espacios reales; un namespace ESM conserva su módulo
  y origen. Las rutas type-only conservan la consulta estática de valor
  sin autorizar su lectura runtime (`valueAvailable`).
- Se siguen imports default/nominales/de namespace y reexports
  nominales, star y star de namespace. Los exports explícitos tienen
  prioridad; default no atraviesa star. Los diamantes hacia una misma
  identidad no son ambiguos; las colisiones conservan su estado.
- Los ciclos normales de módulos son válidos; los ciclos nominales sin
  destino se distinguen de un nombre ausente en stars cíclicos.
  Los símbolos heredados de I.4.C conservan sus rangos e identidad;
  los rangos de toda la ruta permiten localizar el miembro que falla.

```bash
node build/cli.js check examples/modulos-semanticos-compatible/main.csc --semantic-project
node examples/modulos-semanticos-compatible/inspect.mjs
node build/cli.js run examples/modulos-semanticos-compatible/main.csc
```

La primera orden emite JSON con el grafo y sale con código 1 si hay
diagnósticos. El inspector verifica cuatro módulos semánticos y solo
tres de ejecución; el programa imprime 42. `--strict-local` también
funciona en esta inspección. Se diagnostican solicitudes locales
ausentes, nombres importados/reexportados inexistentes o ambiguos,
ciclos nominales sin destino y usos incompatibles. Un star ambiguo
sin consumidor conserva su estado sin diagnosticarlo todavía como
regla general del checker.

**Límites:** la resolución local utiliza la misma política de relativos
explícitos .csc/.mjs sin atributos. Paquetes, .ts/.d.ts, CommonJS,
URLs, extensiones implícitas, import dinámico, ampliaciones globales
y propiedades ordinarias no se certifican. Se siguen alias internos
ya ligados y alias ambientales nominales o NS.Member sobre import de
namespace ESM; rutas legacy cualificadas más complejas fuera de su
unidad quedan explícitamente diferidas. No se resuelven tipos
estructurales, asignabilidad ni orden de inicialización. No se altera
check/run/build, --symbols, --references unitario, Vite ni LSP como
canales de ejecución/comprobación anteriores; --semantic-project es
incompatible con los otros modos de inspección JSON/AST.


### Modelo semántico de tipos y checker base (I.4.E)

`createCompatibleCompiler().checkTypesProject(entryFile, overrides?, options?)`
y `checkCompatibleTypesProject(entryFile, host?, overrides?, options?)`
analizan el grafo I.4.D sin emitir código. También se puede llamar
`analyzeCompatibleTypes(semanticProject)` sobre un grafo existente.
Los IDs de tipos son canónicos dentro del resultado, no persistentes.

- Tipos keyword: number, string, boolean, bigint, symbol, object, null,
  undefined, void, any, unknown y never. Literales numéricos, de cadena,
  booleanos y bigint decimal exacto, con identidad compartida.
- `modules[].nodes` y `symbols` contienen hechos tipados, rangos y
  espacios. `typeOf(node)` consulta por identidad del AST original;
  `symbolType(id, space)` consulta un símbolo de esa unidad.
  `types[fact.typeId]` obtiene el tipo; `widening` y `flowSensitive`
  distinguen un literal fresco y una lectura sin análisis de flujo.
- Anotaciones, alias simples, referencias nominales/cualificadas ligadas,
  imports/reexports y consultas typeof/import de valor estable; inferencia
  de literales, paréntesis, signos literales, void y aserciones simples.
  let/var ensanchan literales frescos; as const conserva el literal.
- `isAssignable(sourceId, targetId)` devuelve yes, no o deferred con
  reglas primitivas y null estricto. Los diagnósticos
  COMPATIBLE_TYPE_NOT_ASSIGNABLE comprueban inicializadores simples
  anotados, asignaciones simples a bindings locales mutables y satisfies
  cuando ambos tipos son conocidos y la fuente no depende del flujo.

```bash
node build/cli.js check examples/tipos-semanticos-compatible/main.csc --types
node examples/tipos-semanticos-compatible/inspect.mjs
node build/cli.js run examples/tipos-semanticos-compatible/main.csc
```

El inspector verifica los tipos y el diagnóstico del ejemplo negativo;
el programa imprime 42. `check --types` emite JSON con tipos, hechos y
diagnósticos y sale con código 1 ante errores; `--strict-local` es
opcional. Los modos JSON/AST anteriores son incompatibles con --types.
El check normal sigue siendo exclusivamente sintáctico/de enlace local.

**Alcance de I.4.E (ampliado por I.4.F más abajo):** tipos estructurales, uniones,
intersecciones, genéricos, operaciones compuestas, llamadas, propiedades,
contexto de satisfies, validación de aserciones, retornos y control de flujo
se dejan diferidos. No se diagnostican ciclos de tipos como tales todavía:
se representan como deferred/cycle. Los hechos dependientes del flujo,
incluido typeof de valores no estables, no se usan para fabricar errores.
`undefined` solo se reconoce como intrínseco cuando no hay binding léxico;
en mundo cerrado el binder conserva sus propios diagnósticos. Un tipo
diferido nunca equivale a any. No se habilita el checker habitual, Vite ni LSP.

### Uniones, intersecciones y tipos estructurales base (I.4.F)

La misma API `checkTypesProject` y la CLI `check --types` amplían la tabla de
tipos con `union`, `intersection`, `array`, `tuple` y `object`.
La tabla conserva IDs canónicos, elementos, propiedades y modificadores.
Las interfaces no genéricas de propiedades se resuelven por identidad
de declaración, también mediante import type, incluidos extends
compatibles sin conflictos entre propiedades.

- Uniones aplanadas, sin duplicados ni never; absorción por any/unknown
  y por primitivas de sus literales. Intersecciones primitivas
  incompatibles se reducen a never, unknown actúa como identidad y
  se distribuyen uniones con presupuesto (máximo 64 combinaciones y
  64 factores). Se conservan las marcas estructurales.
- Arrays `T[]`, tuplas fijas o con elementos opcionales finales y
  readonly; etiquetas de tupla no afectan a la identidad. Objetos con
  propiedades propias de nombre estático, opcionales y readonly.
- La relación ternaria contempla uniones, intersecciones, propiedades
  requeridas y opcionales, longitud de tupla, elementos y restricciones
  readonly de arrays/tuplas. Las intersecciones de registros sin
  conflictos se proyectan para comparar su forma. Como TS estricto
  por defecto, no se activa exactOptionalPropertyTypes.
- Literales de objeto/array cerrados: inferencia básica y ensanchamiento
  de sus componentes; forma contextual independiente para comprobar
  inicializaciones, asignaciones y satisfies; as const conserva tuplas
  y propiedades readonly fuera del contexto de un literal.
  Se consultan propiedades declaradas de registros, índices estáticos
  de arrays/tuplas y length. Los hechos de lectura sujetos a narrowing
  siguen marcados flowSensitive.

```bash
node build/cli.js check examples/tipos-estructurales-compatible/main.csc --types
node examples/tipos-estructurales-compatible/inspect.mjs
node build/cli.js run examples/tipos-estructurales-compatible/main.csc
```

El inspector verifica los nuevos tipos y dos incompatibilidades del
ejemplo negativo. El programa imprime 42. El check histórico sigue
sin activar este checker.

**Límites de I.4.F:** no se validan aún tipos recursivos, fusión de
interfaces, herencia con conflictos/sobrescrituras, index signatures,
métodos, firmas de llamada, tuplas rest, genéricos (incluido Array<T>),
spreads/agujeros de literales, claves dinámicas, acceso a miembros de
librerías ni escrituras/readonly de propiedades. No se diagnostican
excess properties ni falta de miembros en lecturas. La distribución
estructural de discriminantes y el flujo/contexto general quedan
diferidos; la inferencia solo usa hechos no sensibles al flujo.
Una relación que supere el presupuesto se devuelve como deferred,
nunca como un diagnóstico. No se modifica la compilación, ejecución,
Vite ni LSP históricos.

### Firmas de función y constructor (I.4.G)

El mismo checker optativo conoce firmas **no genéricas** de funciones,
constructores, métodos y objetos invocables. Los parámetros conservan
su tipo, opcionalidad, default o rest de array. El retorno se obtiene
de una anotación o de una inferencia acotada (cuerpo vacío o retorno
único conocido).

```typescript
type Operacion = (n: number, extra?: number) => number;
interface Calculadora {
  calcular(n: number, extra?: number): number;
}
type Constructor = new (id: number) => { id: number };
declare const crear: Constructor;
const objeto = new crear(42);
function identidad(n: number): number { return n; }
const resultado = identidad(42); // number
identidad("incorrecto");          // diagnóstico de argumento
identidad();                      // diagnóstico de aridad
```

Por API, `CompatibleSignatureType` contiene `parameters` y
`returnTypeId`; un registro puede tener `callSignatureId` y
`constructSignatureId`. `isAssignable` incorpora la contravarianza
de parámetros, covarianza de retornos y excepción de bivarianza para métodos. Los diagnósticos de tipo distinguen argumentos,
retornos y valores por defecto; se añaden códigos de aridad, tipo
de firma y construcción abstracta.

```bash
npm run build
node examples/firmas-compatibles/inspect.mjs
node build/cli.js run examples/firmas-compatibles/main.csc
node build/cli.js check examples/firmas-compatibles/negativo.csc --types
```

El último comando debe devolver código 1 con cuatro diagnósticos.
El checker continúa opt-in. No hay todavía resolución de sobrecargas,
genéricos, this, predicados, async/generadores, rest de tupla, spreads
de argumentos, llamadas opcionales, inferencia contextual general,
comprobación de todos los caminos de retorno ni modelo de clases.
Las lecturas dependientes de flujo se difieren; solo se diagnostican
incompatibilidades demostrables del subconjunto. Las relaciones de
parámetros con aridades opcionales/rest complejas son conservadoras.

### Modelo de tipos de clases (I.4.H)

El checker optativo separa el tipo de la instancia (`Clase`) del
constructor (`typeof Clase`), incluyendo campos, métodos, propiedades
de parámetro, miembros estáticos y herencia local no genérica.

```typescript
abstract class Base {
  constructor(public readonly id: number) {}
  abstract medida(): number;
}
class Fila extends Base {
  static readonly categoria = "fila";
  override medida(): number { return this.id; }
}
const fila = new Fila(42);
const resultado = fila.medida(); // number
fila.id = 7;                     // diagnóstico readonly
new Base(1);                    // diagnóstico de construcción abstracta
```

Por API, `CompatibleClassInstanceType` y `CompatibleClassConstructorType`
comparten `classId` y conservan sus propios miembros y base.
El constructor enlaza `instanceTypeId` y `constructSignatureId`.
Cada `CompatibleClassMember` conserva la visibilidad y el origen de
declaración. Las clases públicas se relacionan estructuralmente;
private, protected y #private preservan su origen nominal.
Se comprueban inicializadores, aridad/argumentos de new, implements,
herencia compatible, override conocido, miembros abstractos pendientes
y acceso/escritura simple externa (incluido readonly).

```bash
npm run build
node examples/clases-compatibles/inspect.mjs
node build/cli.js run examples/clases-compatibles/main.csc
node build/cli.js check examples/clases-compatibles/negativo.csc --types
```

El último comando debe devolver código 1 con cinco diagnósticos.
No es aún un checker completo de clases: se difieren genéricos,
accessors, claves dinámicas, sobrecargas, ciclos, inferencia dependiente
de this, super, acceso interno completo, inicialización definida,
fusión de declaraciones y análisis de flujo. Las comprobaciones siguen
siendo optativas; la emisión JS no cambia.

### Auditoría de cierre del checker optativo (I.4.I)

La auditoría contrasta 4225 relaciones estáticas seleccionadas con
TypeScript 7.0.2. Las 3362 relaciones decididas coinciden con el oráculo;
863 se conservan diferidas. Estas cifras no representan un porcentaje
de compatibilidad del lenguaje. Se corrigen tipos débiles, intersecciones
de registros, visibilidad estática y rechazos prematuros por refinamientos
o miembros de prototipo no modelados.

```bash
npm run audit:types
npm run build
node examples/auditoria-tipos-compatible/inspect.mjs
node build/cli.js run examples/auditoria-tipos-compatible/main.csc
```

El informe técnico y las limitaciones deliberadas se encuentran en
[`compatibility/AUDIT-I4I.md`](compatibility/AUDIT-I4I.md).
La API y `check --types` mantienen sus contratos; el pipeline normal,
Vite y LSP permanecen sin este checker.

### Control de flujo inicial del checker optativo (I.5.A)

Cada módulo de `checkTypesProject` y `check --types` incluye `flows`:
grafos inmutables con bloques, aristas, rangos, entrada y salida por programa
y función. Se modelan bloques secuenciales, if/else, unión de caminos y
salidas return/throw. Las comparaciones estrictas de identificadores locales
con literales, null, undefined no sombreado y typeof de primitivos refinan
el tipo de uso, no el tipo del símbolo declarado.

```bash
npm run build
node examples/flujo-compatible/inspect.mjs
node build/cli.js run examples/flujo-compatible/main.csc
```

Las llamadas, escrituras y construcciones no modeladas invalidan guardas
y suspenden nuevos refinamientos en ese camino. Las variables inicializadas
con anotaciones compuestas o aliases quedan fuera hasta modelar la
asignación efectiva.
Los grafos parciales marcan `complete: false`; no describen aún las aristas
internas de bucles, excepciones, expresiones complejas ni excepciones
implícitas. No hay análisis general de asignaciones, discriminantes,
predicados de usuario, capturas, truthiness ni inferencia contextual.
El checker continúa siendo optativo.

### Refinamiento de flujo compuesto (I.5.B)

El CFG representa ahora el cortocircuito de `&&`, `||`, `??` y los brazos
del ternario mediante bloques de expresión y aristas condicionales.
La negación y truthiness refinan literales, booleanos y alternativas
nulas; las ramas de `??` distinguen valor nulo/no nulo.
Las asignaciones simples de literales y los inicializadores literales
anotados seleccionan alternativas del tipo declarado, sin cambiarlo.
Se añaden discriminantes obligatorios de literal único para uniones
de registros y lecturas acotadas de la variante seleccionada.

```bash
npm run build
node examples/flujo-avanzado-compatible/inspect.mjs
node build/cli.js run examples/flujo-avanzado-compatible/main.csc
```

Los caminos se combinan con un presupuesto de 32 alternativas y 64
restricciones por camino. Si no puede demostrarse la relación, se
conserva el estado diferido. Las asignaciones de RHS arbitrario, escrituras
de propiedades, llamadas, alias/capturas, predicados personalizados,
discriminantes opcionales o abiertos y control de flujo de bucles/excepciones
siguen fuera del alcance. El valor de expresiones lógicas y el ensanchamiento
general de ternarios frescos se difieren; se comprueban ternarios con brazos
conocidos, y se infiere su unión cuando no requiere ensanchamiento.
La API y CLI continúan siendo optativas.

### Control de flujo estructurado ampliado (I.5.C)

El grafo optativo incorpora `while`, `do/while` y `for` clásico:
entrada, condición, cuerpo, actualización, arista `back` y salida.
Se combinan los caminos de `break`, `continue`, `return` y `throw`,
incluidos saltos etiquetados. El punto fijo de cada encabezado
se consulta en `flows[].loops` con `header`, `status`, `passes`
y, si procede, `reason`.

`switch` evalúa el discriminante una sola vez, comprueba los casos
en orden, preserva la caída al siguiente caso y resuelve default
después de las comparaciones. Se refinan identificadores, typeof
primitivo y discriminantes obligatorios de registros con casos literales.

```bash
npm run build
node examples/flujo-estructurado-compatible/inspect.mjs
node build/cli.js run examples/flujo-estructurado-compatible/main.csc
```

El análisis está acotado a ocho pasadas por bucle y 4096 pasos
especulativos por propietario, además del presupuesto de caminos I.5.B.
No simula valores de contadores ni el número de iteraciones de ejecución.
Las comparaciones relacionales y ++/-- de contadores locales con
contrato numérico simple conservan restricciones de otros símbolos.
For-in/of representan destinos y ciclo, pero el protocolo de iteración,
await y sus refinamientos permanecen diferidos. Try/catch/finally y
los efectos opacos no certifican saltos: sus posibles salidas se
representan con aristas opacas. No se activa el checker histórico.

### Flujo de excepciones y salidas pendientes (I.5.D)

El CFG optativo representa `try`, `catch` y `finally`, con aristas
`throw` para lanzamientos explícitos y `exception` para excepciones
potenciales dentro de regiones protegidas. La captura busca el
catch léxico activo; un catch o finally no se captura a sí mismo.
Los parámetros simples de catch tienen contrato unknown por defecto
(o any/unknown explícito) y permiten las guardas ya soportadas.

Return, throw y los saltos break/continue que salen de una región
atraviesan su finally. Una salida abrupta del propio finally sustituye
la pendiente. Los hechos por uso se combinan entre todas las entradas
al mismo AST, sin elegir arbitrariamente la última.

```bash
npm run build
node examples/flujo-excepciones-compatible/inspect.mjs
node build/cli.js run examples/flujo-excepciones-compatible/main.csc
```

El estado exterior de catch se conserva opaco; no se infiere su
parámetro a partir del valor lanzado. Las excepciones implícitas se
aproximan conservadoramente, no se analizan todos los efectos runtime,
la destructuración de catch ni su validación de anotaciones generales.
Se limitan las copias de finally a 64 por propietario, con diferimiento
cuando se agota el presupuesto. El modo habitual sigue intacto.

### Predicados de tipo y guardas avanzadas (I.5.E)

El checker optativo conserva los contratos explícitos `v is T`,
`asserts v is T` y `asserts v` en la firma. Comprueba que el tipo
del predicado sea compatible con el parámetro y los retornos conocidos
con boolean/void. Una llamada directa a una declaración inequívoca
refina el argumento simple en las ramas del predicado o en la
continuación normal de la afirmación. Las excepciones conservan su
arista opaca. No se demuestra la veracidad del cuerpo del predicado.

`instanceof` refina frente a clases conocidas no genéricas;
`in` separa variantes de registros por propiedades literales
declaradas, conservando las opcionales en ambos caminos. Los
solapamientos ambiguos, propiedades no listadas, contratos indirectos,
sobrecargas, genéricos, capturas mutables y efectos sin modelar
se difieren. El modo habitual de compilación sigue intacto.

```bash
npm run build
node examples/guardas-avanzadas-compatible/inspect.mjs
node build/cli.js run examples/guardas-avanzadas-compatible/main.csc
```

### Parámetros de tipo y sustitución genérica inicial (I.5.F)

El checker optativo representa parámetros de tipo ligados por
identidad léxica y plantillas genéricas de aliases, interfaces y
firmas de función explícitamente anotadas. Las referencias concretas
(`Caja<number>`), llamadas explícitas (`identidad<number>(42)`) y
especializaciones de funciones conocidas (`identidad<number>`)
sustituyen tipos en registros, arrays, tuplas, uniones, intersecciones
y firmas. Se validan restricciones extends decidibles, aridad de
argumentos de tipo y defaults simples (incluidas referencias a
parámetros anteriores). Los resultados se internan sin modificar
la plantilla original.

```bash
npm run build
node examples/genericos-compatible/inspect.mjs
node build/cli.js run examples/genericos-compatible/main.csc
```

No se infieren argumentos de tipo omitidos en llamadas ni se
certifica la asignabilidad polimórfica entre firmas distintas.
Clases y constructores genéricos, predicados genéricos, parámetros
const/in/out, retornos inferidos, restricciones indecidibles,
recursión, tipos condicionales/mapeados y especializaciones con
flujo desconocido se conservan diferidos. No se comprueba todavía
el cuerpo genérico completo. La emisión y checker histórico no
cambian.

### Inferencia genérica inicial (I.5.G)

Las llamadas a firmas genéricas conocidas ya pueden omitir los
argumentos de tipo. Por ejemplo, `identidad(42)` conserva el literal
en un const, pero lo ensancha en un let; `caja(42)` infiere
`{valor: number}`. Se recogen candidatos de parámetros directos,
arrays, tuplas, registros cerrados y rest de arrays. Las restricciones
primitivas conservan literales y las cotas incompatibles permiten
comprobar el argumento real. Se aplican defaults, restricciones o
unknown a parámetros sin evidencia cuando la llamada tiene aridad
suficiente, sin certificar una inferencia contextual.

```bash
npm run build
node examples/inferencia-generica-compatible/inspect.mjs
node build/cli.js run examples/inferencia-generica-compatible/main.csc
```

Se difieren las alternativas heterogéneas de candidatos, callbacks,
uniones e intersecciones de patrones, formas abiertas, argumentos
con flujo desconocido, spreads, tipos de retorno contextual y
llamadas sin la aridad mínima simbólica. La inferencia se acota a
256 argumentos, 128 niveles y 4096 pasos por recorrido.
Las clases y los predicados genéricos siguen sin especialización.
El modo explícito de I.5.F y el checker histórico no cambian.

### Selección inicial de sobrecargas (I.5.H)

El checker optativo agrupa las firmas públicas de funciones
implementadas y ambientales, interfaces/objetos invocables y
constructores estructurales, métodos y constructores de clases.
La firma del cuerpo de implementación no es candidata pública.
Las sobrecargas se conservan ordenadas; las anotaciones literales
directas (no aliases ni tipos parentizados) tienen prioridad.
La firma elegida determina el retorno y se heredan las firmas
constructoras con el tipo de la instancia derivada.

```bash
npm run build
node examples/sobrecargas-compatible/inspect.mjs
node build/cli.js run examples/sobrecargas-compatible/main.csc
```

Si todas las firmas decidibles rechazan los argumentos, el checker
emite COMPATIBLE_NO_MATCHING_OVERLOAD. La selección se difiere ante
contexto desconocido, any, callbacks, familias genéricas, spreads,
predicados y formas estructurales solapadas de retorno distinto.
No se certifican relaciones de asignabilidad entre familias,
la compatibilidad completa de implementación ni la combinación
de sobrecargas de interfaces fusionadas/heredadas distintas.
Se conservan los controles de acceso y abstract existentes y
se limitan las familias a 64 firmas y las llamadas a 256 argumentos.
El checker histórico y la emisión no cambian.

### Inferencia contextual inicial (I.5.I)

El checker optativo obtiene el tipo de parámetros sin anotación de
flechas y funciones de expresión a partir de un contrato de llamada
único. Se propaga desde variables y campos anotados, asignaciones
a bindings locales mutables, argumentos de llamadas y constructores
no ambiguos, genéricos con argumentos explícitos, propiedades de
objetos, elementos de arrays/tuplas, brazos de ternarios, retornos
de funciones, defaults anotados, aserciones y satisfies.
Las anotaciones propias prevalecen. Un parámetro opcional del
destino incorpora undefined; el rest de array del contrato aporta
su tipo de elemento a los parámetros simples.

```bash
npm run build
node examples/contexto-compatible/inspect.mjs
node build/cli.js run examples/contexto-compatible/main.csc
```

Por ejemplo, con `type Transformacion = (valor: number) => number`,
la expresión `const f: Transformacion = valor => valor` obtiene
number para valor sin necesidad de repetir la anotación. Los
retornos directos y las lecturas simples de miembros declarados
permiten comprobar incompatibilidades. Satisfies sobre una función
conserva su propia firma, no la sustituye por el destino; los
retornos literales contextuales conservan su precisión cuando
procede. No se resuelven aún las familias ambiguas, la inferencia
genérica dependiente de callbacks, patrones/defaults/rest propios
sin anotación, async/generadores ni el widening completo del
resultado de satisfies estructural. No se modifican la emisión,
el LSP, Vite ni el checker histórico.

### Operadores de tipos avanzados iniciales (I.5.J)

El checker optativo resuelve `keyof` en registros cerrados,
interfaces, clases conocidas y uniones/intersecciones compatibles.
Conserva las claves numéricas como literales numéricos y distingue
una clave declarada como string numérico. Las claves de una unión son
las comunes; las de una intersección compatible son las de sus componentes.
Se admiten `keyof any` y `keyof never` (string | number | symbol),
así como las formas sin claves conocidas de unknown, object y firmas.

El acceso de tipo `T[K]` admite propiedades conocidas, claves
literales/uniones de claves, accesos encadenados y miembros opcionales
(con undefined). En arrays/tuplas conocidos admite índices numéricos
y sus cadenas canónicas, number, length y readonly. La cara estática
de una clase incluye prototype. Las claves de clase excluyen los
miembros no públicos; el acceso por tipo a private/protected de TS
se distingue de los nombres privados ECMAScript.

```typescript
type Registro = { id: number; etiqueta?: string; 0: boolean };
type Campo = keyof Registro;          // "id" | "etiqueta" | 0
type Id = Registro["id"];              // number
type Valores = Registro[keyof Registro]; // number | string | undefined | boolean
```

```bash
npm run build
node examples/operadores-tipos-compatible/inspect.mjs
node build/cli.js run examples/operadores-tipos-compatible/main.csc
```

COMPATIBLE_INVALID_TYPE_INDEX localiza un índice decididamente inválido
sin sustituir el desconocimiento por any. Se admite typeof de un const
literal cerrado local posterior a su declaración, sin ramas, escrituras
ni assertions; otras consultas sensibles al flujo permanecen diferidas.
Los operadores sobre formas genéricas ya especializadas funcionan;
la representación de keyof T y T[K] dependientes se amplía en I.5.K.
Se difieren firmas de índice, símbolos únicos, keyof de arrays/tuplas
y primitivos dependientes de la biblioteca estándar, miembros de
prototipo y formas conflictivas. Se limita el cálculo a 256 miembros
por forma/unión y un presupuesto de trabajo de 4096. Se mantienen
el checker histórico, la emisión y las integraciones existentes.

### Operadores dependientes de genéricos (I.5.K)

El checker optativo conserva `keyof T` y `T[K]` como nodos
simbólicos del grafo de tipos mientras dependan de parámetros léxicos.
Al aplicar argumentos concretos vuelve a calcular las claves y los
accesos mediante los operadores de I.5.J; no reemplaza T por su cota.
Admite restricciones K extends keyof T, defaults dependientes,
composición de aliases/interfaces, proyecciones encadenadas sobre
cotas conocidas y argumentos de tipo explícitos.

```typescript
type Claves<T> = keyof T;
type Valor<T, K extends keyof T = keyof T> = T[K];

function leer<T, K extends keyof T>(objeto: T, clave: K): T[K] {
  return objeto[clave];
}

const id = leer({ id: 42 }, "id"); // number
const exacto = leer({ id: 42 } as const, "id"); // 42
```

```bash
npm run build
node examples/operadores-genericos-compatible/inspect.mjs
node build/cli.js run examples/operadores-genericos-compatible/main.csc
```

Las restricciones se sustituyen de izquierda a derecha y se reutilizan
los diagnósticos de argumento de tipo. La inferencia inicial utiliza
evidencia directa de parámetros independientes (incluido K extends
keyof T); una posición keyof T solo se comprueba después de obtener
evidencia para todos los parámetros. No se reconstruye T a partir de
sus claves ni se infiere al revés desde T[K]. La cota puede demostrar
que un acceso es válido, no cuál será su resultado concreto.
Se mantienen diferidos los accesos genéricos cuya validez no se
puede demostrar, las restricciones adelantadas no resueltas,
la inferencia contextual de retorno dependiente, las librerías
aún no modeladas y los tipos condicionales. I.5.L añade tipos mapeados finitos.
No se cambia el checker histórico ni la emisión.

### Tipos mapeados iniciales (I.5.L)

El checker optativo proyecta registros sobre claves literales de
texto o número (hasta 256), incluyendo la unión vacía `never`.
El parámetro local se sustituye por cada clave, incluso en mapas
anidados, sin capturar parámetros de otro ámbito.

```typescript
type Parcial<T> = { [K in keyof T]?: T[K] };
type Completo<T> = { [K in keyof T]-?: T[K] };
type Seleccion<T, K extends keyof T> = { [P in K]: T[P] };
type Diccionario<K extends string | number, V> = { [P in K]: V };
type SoloLectura<T> = { readonly [K in keyof T]: T[K] };
```

Los modificadores ausentes conservan los del registro de origen
cuando se proyecta mediante keyof o la cota dependiente de Pick.
Los signos + y - añaden o quitan readonly y ?. Con la semántica
actual sin exactOptionalPropertyTypes, -? quita undefined de la
propiedad opcional original, no de una obligatoria. Se conservan
los tipos simbólicos durante la composición de aliases genéricos.

```bash
npm run build
node examples/tipos-mapeados-compatible/inspect.mjs
node build/cli.js run examples/tipos-mapeados-compatible/main.csc
```

Quedan pendientes dominios abiertos, símbolos únicos,
colisiones de claves numéricas/textuales, transformaciones
homomórficas de arrays, tuplas, uniones, clases y otras formas
no cerradas, e inferencia inversa de parámetros desde un mapa.
I.5.M añade el remapeo finito as. Readonly describe el contrato estructural, no añade una nueva
comprobación de escritura. Sin cambios en emisión ni checker histórico.

### Remapeo y filtrado de claves (I.5.M)

El checker optativo permite cambiar, duplicar o excluir claves de un
mapa mediante `as`. El valor y los modificadores conservan su origen.
Los nombres pueden ser literales de texto/número, uniones finitas o
plantillas de literales; `never` elimina una clave. La selección
condicional inicial admite comparaciones decidibles entre dominios
primitivos, incluida la distribución de parámetros léxicos.

```typescript
type Publico<T> = {
  [K in keyof T as K extends "secreto" ? never : K]: T[K]
};
type Prefijo<T> = {
  [K in keyof T as `dato_${K & string}`]: T[K]
};
type Unificado<K extends string> = { [P in K as "valor"]: P };
```

Si varias claves del mismo dominio producen el mismo nombre con
modificadores compatibles, se unen sus tipos. Los conflictos entre
identidades numéricas/textuales o modificadores de origen se difieren.
Se mantienen los límites de 256 claves y del presupuesto de
especialización; las plantillas tienen hasta 256 combinaciones y
4096 caracteres por resultado. I.5.N amplía los condicionales, infer
y las plantillas. Los dominios abiertos de mapas, símbolos únicos
e inferencia inversa de mapas quedan pendientes. No se amplía
la comprobación de escritura readonly.

```bash
npm run build
node examples/remapeo-claves-compatible/inspect.mjs
node build/cli.js run examples/remapeo-claves-compatible/main.csc
```

### Condicionales, infer y plantillas avanzadas (I.5.N)

El checker optativo evalúa condicionales estructurales decidibles
y extrae tipos de patrones de arrays, tuplas fijas, propiedades
requeridas, firmas simples y plantillas de una captura. La identidad
léxica de infer se conserva en la rama verdadera; las restricciones
de infer se especializan junto con los otros parámetros.

```typescript
type Elemento<T> = T extends readonly (infer U)[] ? U : never;
type Retorno<T> = T extends (...args: any[]) => infer R ? R : never;
type Id<T> = T extends `id_${infer N extends number}` ? N : never;
type Accesores<T> = {
  [K in keyof T as `get${Capitalize<K & string>}`]: T[K]
};
```

La comparación de literales con una plantilla abierta de un único
segmento string y los intrínsecos Uppercase, Lowercase, Capitalize
y Uncapitalize sobre cadenas finitas son operativos. Las declaraciones
homónimas conservan prioridad. Se difieren las capturas múltiples
ambiguas, candidatos repetidos, patrones de unión o intersección
con infer, rest de origen no representable, sobrecargas, any como
selector, patrones abiertos complejos y transformaciones de texto
no finitas. No se afirma paridad completa con TypeScript.

```bash
npm run build
node examples/condicionales-infer-compatible/inspect.mjs
node build/cli.js run examples/condicionales-infer-compatible/main.csc
```

### Recursión guardada, clases genéricas e inferencia (I.5.O)

El checker optativo admite alias e interfaces directamente recursivos
a través de propiedades, arrays y tuplas, con argumentos genéricos
invariables en la referencia recurrente. También especializa instancias
y constructores de clases genéricas, propiedades de parámetro, miembros
anotados y bases explícitas.

```typescript
type Nodo<T> = { valor: T; siguiente?: Nodo<T> };
class Caja<T> {
  constructor(public valor: T) {}
  get(): T { return this.valor; }
}
const caja = new Caja(42); // Caja<number>
```

La inferencia usa argumentos de instancias de una misma clase y retornos
de callbacks simples con parámetros compatibles. Se difieren las
recursiones mutuas, no guardadas o con argumentos variables, los patrones
de inferencia ambiguos y los contextos de flujo o retorno no certificados.
No se afirma paridad completa con TypeScript.

```bash
npm run build
node examples/recursivos-clases-compatible/inspect.mjs
node build/cli.js run examples/recursivos-clases-compatible/main.csc
```

### Targets ECMAScript y expresiones primitivas (I.5.P)

El perfil compatible acepta un destino explícito de sintaxis en
`craftscript.json`:

```json
{"profile":"compatible","target":"es2020"}
```

Se admiten `es2020`, `es2021` y `es2022`. Sin target explícito se
conserva la emisión moderna anterior. El destino seleccionado gobierna
el grafo local en check, build, run, Vite y validación del editor;
un config explícito gobierna todos los módulos. La API ofrece
`createCompatibleCompiler({ target: "es2020" })` y el mismo parámetro
en las opciones de los emisores en memoria.

Para ES2020 se eliminan separadores numéricos sin perder precisión ni
bases, y se transforman asignaciones lógicas de identificadores
léxicos resueltos, conservando el cortocircuito. Las asignaciones
a miembros/alias/globales, los campos de clase, bloques estáticos,
privados, await superior y demás construcciones posteriores conocidas
se rechazan cuando su target no las admite y no existe transformación
segura. ES2022 conserva campos nativos; los atributos de importación
y opciones de import dinámico requieren un destino posterior.
La selección no instala polyfills, no añade librerías y no certifica
la totalidad del estándar ni los módulos delegados.

El checker optativo infiere resultados de operaciones aritméticas y
bit a bit homogéneas number/bigint, concatenación de primitivos,
comparaciones homogéneas y satisfies de literales numéricos, bigint
y de texto. Sigue difiriendo operadores mixtos/ambiguos, coerciones de
objetos y los contratos externos no modelados. No se diagnostican
todos los operandos inválidos: se comprueba la asignabilidad del
resultado cuando es conocido.

```bash
npm run build
node examples/targets-compatible/inspect.mjs
node build/cli.js run examples/targets-compatible/main.csc
```

### Auditoría de cierre del checker avanzado (I.5.Q)

El ejemplo integrado de I.5.Q combina aliases recursivos, clases y
firmas genéricas, sobrecargas, flujo, tipos mapeados/condicionales y
targets. La matriz amplía el contraste de asignabilidad con 1936
relaciones, sin extrapolar sus resultados a toda TypeScript. El
checker continúa siendo optativo.

```bash
npm run release:prepare
npm run release:verify
node examples/auditoria-i5-compatible/inspect.mjs
node build/cli.js run examples/auditoria-i5-compatible/main.csc
```

El informe de alcance y restricciones está en
[compatibility/AUDIT-I5Q.md](compatibility/AUDIT-I5Q.md). Los paquetes
1.2.0 son candidatos locales, no publicados. I.6 abordará la
resolución de dependencias y declaraciones.

### Resolución compatible de módulos (I.6.A)

La API optativa inspecciona el contrato de un módulo sin ejecutarlo:

```js
import { resolveCompatibleModule } from 'craftscript';
const runtime = resolveCompatibleModule('src/main.csc', 'mi-paquete', { mode: 'runtime' });
const types = resolveCompatibleModule('src/main.csc', 'mi-paquete', { mode: 'types' });
console.log(runtime.status, runtime.target, types.status, types.target);
```

La búsqueda usa el importador, el package.json más próximo y los
node_modules ascendentes; distingue autorreferencia, paquetes con ámbito,
subrutas exactas, condiciones import/node/default/types en orden y entradas
legacy main/types/typings explícitas. Devuelve rutas léxicas, manifiesto,
motivo, consultas de existencia y un estado inmutable: resolved, missing,
blocked, deferred o invalid-manifest. Resolved identifica un contrato
explícito existente, no garantiza que el módulo pueda ejecutarse ni que
sus declaraciones sean válidas. Las condiciones dependientes del runtime,
arrays, imports # y typesVersions sin exports se difieren inicialmente.
Los patrones y @types se amplían en I.6.C; I.6.E amplía arrays y aliases. El host es inyectable y no hay
caché persistente ni acceso a red. No se altera la emisión, el CLI, Vite,
LSP ni la delegación de dependencias externas del checker histórico.


### Declaraciones externas (I.6.B)

El opt-in permite consumir módulos explícitos de declaración sin ejecutar
ni incorporar código de dependencias al grafo de emisión:

```bash
craftc check src/main.csc --types --external-declarations
craftc check src/main.csc --semantic-project --external-declarations
```

Por API: `compiler.checkTypesProject(entry, overrides, {externalDeclarations:true})`.
El parser independiente `parseCompatibleDeclarationSource` produce rangos
originales, firmas ambientales, interfaces, aliases, clases y namespaces
ambientales admitidos; no interpreta cuerpos ejecutables. El checker
puede comprobar contratos tipados de imports nominales, reexports y
consultas import()/typeof. En el grafo semántico se identifica cada
declaración por archivo y su petición conserva `moduleResolution`.

Se aceptan .d.ts/.d.mts/.d.cts explícitos y la correspondencia
.js→.d.ts, .mjs→.d.mts, .cjs→.d.cts cuando existe el candidato.
Las fuentes locales .csc/.mjs existentes siguen teniendo prioridad; desde
una declaración solo se cargan otras declaraciones. Los contratos
explícitos ausentes, bloqueados o inválidos tienen diagnóstico localizado;
sin contrato conocido se conserva el diferimiento.
Los alias físicos duplicados conservan el rechazo del grafo anterior.

**Límites de I.6.B (ampliados en I.6.C):** referencias
triples, ampliaciones de módulos, export =, import =
de nivel de archivo, default ambiental anónimo o export default de una
expresión/identificador. No se certifica todo el checker de TypeScript,
la inferencia externa de JavaScript ni CommonJS. La opción no altera
run/build, check histórico, Vite o LSP, ni realiza descarga de paquetes.


### Resolución ampliada y bibliotecas de tipos (I.6.C)

El resolvedor admite patrones simples de exports (exactos antes de
patrones, y prefijo más específico primero), declaraciones implícitas
sin extensión y directorios index.d.ts, y fallback @types, incluido
@types/ámbito__paquete, sin abrir JavaScript. No se saltan exports
bloqueados, manifiestos inválidos ni declaraciones explícitas ausentes.

```bash
craftc check src/main.csc --types --external-declarations --lib es-core
craftc check src/main.csc --types --lib es-core --lib-declaration types/globals.d.ts
```

Por API: `{externalDeclarations:true, libraries:['es-core'], globalDeclarations:['types/globals.d.ts']}`.
Las rutas globales son relativas al directorio de trabajo o absolutas.
La biblioteca original y parcial es-core incluye Math, JSON y algunas
funciones/constantes numéricas. Los .d.* globales se seleccionan
explícitamente: sin imports/exports de nivel superior, con prioridad
de símbolos locales y diagnóstico de ambigüedad entre archivos.
No se emiten ni ejecutan los contratos. No hay descubrimiento
automático, fusión global entre archivos, librerías DOM/Node completas,
referencias triples, aliases de workspace ni backend CommonJS. Los
arrays de exports, imports # y typesVersions se amplían en I.6.E.

### Emisión de declaraciones e interoperabilidad ESM (I.6.D)

```bash
craftc build src/main.csc --declaration -o dist
```

La opción compatible genera junto a cada .mjs su contrato .d.mts
(variante ESM de .d.ts). Incluye dependencias locales de tipos aunque
no tengan salida JavaScript; reubica imports, reexports e import()
de tipo hacia los .mjs correspondientes. No copia paquetes externos.
Antes de escribir comprueba todas las rutas JS, mapas y declaraciones.
Sin la opción, build conserva su comportamiento anterior.

Para distribuir un módulo ESM, su package.json puede señalar ambos
artefactos:

```json
{"type":"module","exports":{"types":"./dist/main.d.mts","import":"./dist/main.mjs"}}
```

Consumo: TypeScript usa su resolución ESM; CraftScript puede comprobar
el paquete con `craftc check consumidor.csc --types --external-declarations`.
La API `emitCompatibleDeclarations(source, filePath, options?)` y el método
`compiler.emitDeclarations` generan el texto de un archivo en memoria,
sin consultar el host; la opción rewriteModuleSpecifier permite al
integrador reubicar specifiers. Conservan tipos y bindings privados
necesarios, firmas explícitas, interfaces, aliases, genéricos, clases
con miembros tipados, sobrecargas, enums de valores constantes y
exportaciones ESM. Las variables de inicializador primitivo tienen
inferencia limitada (literal para const, ampliada para let/var).

**Límites:** no se infieren cuerpos de funciones, objetos ni tipos
complejos; las firmas deben estar anotadas. No se inventa any.
Namespaces ejecutables, accesores, claves computadas/#privadas, enums
de valores dinámicos, destructuración exportada, default anónimo,
ampliaciones ambientales y CommonJS se difieren. No hay mapas de
declaraciones, declaración-only ni comprobación completa de tipos
durante build; usa el checker optativo. Generar un contrato no certifica
por sí solo que todas las anotaciones coincidan con el runtime.

### Bibliotecas estándar y resolución avanzada (I.6.E)

```bash
craftc check src/main.csc --types --lib es-core --lib es-collections --lib dom
craftc check src/server.csc --types --lib node
craftc check src/main.csc --types --external-declarations --condition browser
```

Bibliotecas originales **parciales y optativas**:
- es-core: Math, JSON, funciones numéricas, Date, Error y utilidades estáticas.
- es-collections: Map y Set (constructores vacíos, operaciones básicas).
- es-async: Promise y PromiseLike (contratos básicos; las relaciones
  genéricas recursivas pueden diferirse).
- host: console; dom y node la incorporan una sola vez automáticamente.
- dom: Document, Element, Event, Location y fetch/Response básicos;
  incorpora es-async. No implementa toda la Web API.
- node: process y módulos node:path, node:fs, node:os (también sus
  nombres sin prefijo); contratos ESM básicos de imports nombrados,
  default y namespace. No se carga JS, ni se consultan archivos de
  biblioteca en el host. La opción no instala dependencias.

En modo types se consultan contratos de imports # del package.json más
próximo, exactos o con un comodín, relativos seguros o paquetes bare.
Arrays de exports/imports diferencian Node runtime (no salta archivos
ausentes; null dentro de una lista permite la alternativa siguiente)
de types (puede probar la declaración local siguiente; null bloquea).
Las condiciones adicionales se seleccionan por el orden del manifiesto
con `conditions:['browser']` (API del resolver y proyecto semántico)
o `--condition browser` (CLI con --external-declarations).
typesVersions admite el mapa único "*" sin conflicto de versiones,
con coincidencias exactas/patrón y alternativas de declaraciones.
No se simulan rangos de versión TypeScript.

**Límites:** sin paridad completa ES/DOM/Node, selección automática de
librerías, módulos Node no declarados, fusión global entre archivos,
referencias triples, aliases de workspace/tsconfig paths, condiciones
versionadas o dependientes del runtime, cadenas #→# y backend CommonJS.
La selección de condiciones no modifica el runtime real de Node/Vite.
Las relaciones genéricas no resueltas y APIs no representadas se
registran como pendientes de conformidad, no como soporte completo.

## Configuración de proyectos y diagnósticos (I.1.B)

Crea un archivo `craftscript.json` en la raíz del proyecto:

```json
{
  "profile": "native"
}
```

CLI, servidor de lenguaje y formateador de VS Code buscan el config más
cercano desde la carpeta del archivo hasta la raíz del sistema. Sin
config (o con `{}`) se usa el perfil nativo; no se mezclan configuraciones
de carpetas ascendentes. Solo se acepta JSON estricto (se admite BOM de
UTF-8) y la propiedad `profile`. Los valores válidos son `native` y
`compatible`. Desde I.2.K la CLI selecciona el nuevo motor para
run, build y check; desde I.2.L Vite y desde I.2.M los diagnósticos del LSP
también lo seleccionan. Fmt, las funciones semánticas de editor compatibles
y el API histórico siguen reservados.
No se ofrecen resultados de tipos nativos en el perfil compatible. Los perfiles
desconocidos, opciones desconocidas y configuraciones ilegibles o inválidas
producen errores; no se aplica un fallback silencioso.

```bash
node build/cli.js run examples/configuracion-proyecto/main.csc
node build/cli.js check examples/configuracion-proyecto/main.csc --diagnostics-json
```

El primer comando imprime `42` y el segundo `[]`. La opción
`--project <ruta>` en run/build/check/fmt elige **explícitamente** otro
archivo JSON, relativo al cwd. En ese caso prevalece sobre la detección
automática para todo el grafo; el editor utiliza la búsqueda automática.
En modo automático, un módulo importado con una configuración incompatible
o inválida también se rechaza; no se compilan grafos con perfiles mezclados.

La API para integradores ofrece `loadProjectConfig(entryFile, options?)` y
`createProjectCompiler(entryFile, options?)`, con `configFile` y `host`
opcionales. La primera función valida forma y perfil y devuelve
`{profile, filePath?}`, la segunda sigue siendo el contrato nativo y rechaza compatible.
El compilador explícito de bajo nivel `createCompiler({profile, host})`
no consulta configs por diseño. Las instancias de detección automática
validan los archivos utilizados en cada operación; si se elige un config
explícito, recrea la instancia para releerlo. Los overrides son fuentes
del programa; las configuraciones se leen mediante el host.

`toCompilerDiagnostic(error)` expone un objeto serializable con
`code`, `phase`, `severity`, `message`, y cuando se conocen
`filePath`, `line` y `column` (base 1). El CLI muestra el código
en el error de texto y `check --diagnostics-json` escribe un array JSON
en stdout: vacío con éxito y con el primer diagnóstico en caso de fallo
(código de salida 1). No se combina con `--ast`. Los errores de uso
del CLI siguen en stderr y no se incluyen en el contrato de compilación.

El LSP usa el mismo código y diagnóstico original y lo adapta a rangos
base 0 de VS Code. Los códigos de lenguaje identifican su fase
(`LEXER_ERROR`, `PARSER_ERROR`, `TYPE_CHECKER_ERROR`, `CODEGEN_ERROR`);
los de configuración distinguen perfiles y errores de archivo.
Los errores de infraestructura tienen un código propio, no se confunden
con errores de tipos. La compilación sigue siendo fail-fast; aún no hay
diagnósticos múltiples ni posiciones precisas de las propiedades JSON.
Los cambios guardados de `craftscript.json` dentro del workspace disparan
una revalidación; fuera de él se relee el config en la siguiente operación.

### Diagnósticos compatibles en VS Code (I.2.M)

El LSP incorporado al VSIX descubre el perfil desde cada archivo CSC.
En el perfil compatible usa `checkProject` del compilador ECMAScript:
scanner, parser, errores tempranos y enlace estático local, sin emitir,
ejecutar código ni utilizar TypeScript como checker alternativo.

```sh
npm run release:prepare
npm run release:verify
node build/cli.js run examples/lsp-compatible/main.csc
```

El comando imprime `LSP compatible: 42`. Instala
`dist/craftscript-lang-1.2.0.vsix` desde **Extensiones → Instalar desde VSIX…**
y recarga VS Code. Abre `examples/lsp-compatible/main.csc`: no debe tener
diagnósticos. Con ese documento abierto, cambia temporalmente el nombre
`factor` en la declaración de `factor.mjs`: se detecta el enlace inválido
sin guardar y el problema muestra su origen en `calculos.csc`. Deshaz
el cambio; el diagnóstico desaparece.

- El texto actual de los CSC y MJS abiertos prevalece sobre el disco,
  incluidos archivos nuevos; la selección de perfil sigue leyendo
  exclusivamente el JSON guardado, también para módulos con overrides.
- Se observan las rutas del grafo compatible incluso al fallar, para
  revalidar importadores cuando cambian, se crean o se borran las
  dependencias del workspace. Al cerrar un buffer se usa el disco.
  Los archivos MJS conservan sus propios proveedores JavaScript; CraftScript
  solo los utiliza en su enlace local.
- El diagnóstico conserva código, fase, archivo y posición originales.
  Los rangos ECMAScript se traducen a posiciones UTF-16 de editor (incluidos
  CRLF, CR y separadores Unicode); los errores transitivos enlazan a su
  ubicación de origen. Se conserva un diagnóstico fail-fast por CSC.
- No se resuelven imports delegados ni se comprueban tipos TypeScript.
  Hover, completado, definición, renombrado y formato compatibles siguen
  pendientes; no se usan los del perfil nativo como fallback. Guardar un
  archivo compatible no aplica formato ni genera un aviso repetitivo.
- La revalidación observa rutas léxicas que el grafo ha alcanzado; no es
  un servicio incremental completo. Cambios en archivos cerrados fuera
  del workspace o por rutas alternativas a enlaces simbólicos pueden
  requerir otra validación o recargar el editor.

El perfil nativo conserva su checker, navegación, completado, formateo y
renombrado. La prueba automática verifica el protocolo LSP y el cliente
de la extensión, además del servidor extraído del VSIX; la prueba en la
instalación real de VS Code queda para el usuario.

## Integración experimental con Vite (I.1.C e I.2.L)

El subpath ESM `craftscript/vite` ofrece `craftscriptVite()`. Vite 7.3.8 se
fija como **dependencia de desarrollo** de la prueba de integración; el
paquete del compilador sigue sin dependencias de ejecución. Para desarrollar
con esta versión de Vite utiliza Node **22.12 o posterior** (preferentemente
Node 22 en Monterey). Véase [guía de migración de Vite 7](https://v7.vite.dev/guide/migration).

Prueba desde el clon del repositorio:

```bash
npm ci
npm run example:vite:dev
```

Abre la URL local que imprime Vite (normalmente
`http://127.0.0.1:5173`). El resultado del cálculo debe mostrar **42**,
y el botón vuelve a ejecutar el callback CraftScript. Para generar la
versión de producción:

```bash
npm run example:vite:build
```

Se generan HTML, JavaScript y mapas en `examples/vite-app/dist/`.
El ejemplo utiliza funciones y parámetros por defecto CSC; un módulo
JavaScript pequeño adapta los eventos y el texto del DOM mediante
`declare module`. No simula la futura biblioteca de tipos del DOM.

Para consumir el tarball local en otro proyecto, instala CraftScript y
Vite 7 como dependencias de desarrollo. Después configura `vite.config.mjs`:

```js
import { defineConfig } from 'vite';
import { craftscriptVite } from 'craftscript/vite';

export default defineConfig({
  plugins: [craftscriptVite()],
  build: { sourcemap: true },
});
```

El plugin transforma archivos `.csc` locales usando el compilador propio.
En perfil nativo los imports internos, con o sin extensión, enlazan a la fuente `.csc`;
Vite resuelve y empaqueta los JS externos y paquetes npm declarados. Los
archivos JS/TS y las importaciones especiales `?raw`/`?url` de Vite no
se transforman con CraftScript. Se descubre `craftscript.json`; también
se admite `craftscriptVite({configFile: 'otro.json'})` relativo a la raíz
de Vite, o una ruta absoluta. Desde I.2.L se admite el perfil compatible.
En desarrollo se utiliza la raíz física del proyecto si se accede mediante
un enlace simbólico (como `/var` en macOS), manteniendo las restricciones
de acceso del servidor y las rutas autorizadas explícitamente.

Para otros integradores, `compiler.transformSource(source, filePath, overrides?)`
devuelve `{filePath, code, map, dependencies}` y valida todo el grafo
nativo. Los enlaces CSC conservan la extensión de fuente y los mapas se
generan junto a la emisión, sin reescritura posterior. `compileProject`
y `compileSource` mantienen los enlaces JS para su ejecución independiente.
No se ejecuta un compilador TypeScript como fallback.

**Alcance experimental:** compilación de producción y servidor de desarrollo
con recarga completa de cambios CSC (no HMR granular ni Fast Refresh).
Los cambios de configuración añadida/eliminada o fuera del proyecto
pueden requerir reiniciar el servidor. No hay aún transformación aislada
sin checker, optimización de dependencias certificada en todos los casos,
SSR certificado, JSX, React ni semántica TypeScript compatible. En el perfil nativo no se admiten aliases CSC de Vite.
Las rutas CSC con caracteres reservados de URL (`?`, `#`, `%`) quedan
fuera de esta primera integración. El ejemplo no requiere paquetes React
ni tipos del DOM. Las pruebas automáticas verifican HTTP real, empaquetado,
mapas, ejecución del JS y recuperación de diagnósticos; la validación
visual queda para el navegador del usuario.

### Perfil ECMAScript compatible en Vite (I.2.L)

Para seleccionar el motor ECMAScript propio crea `craftscript.json` con
`{"profile":"compatible"}`. El plugin sigue siendo `craftscriptVite()`.
El ejemplo usa DOM, callbacks, `.map` y `.reduce` directamente desde
CSC compatible, sin declaraciones nativas ni TypeScript como fallback.

```sh
npm run example:vite:compatible:build
npm run example:vite:compatible:dev
```

El build produce `examples/vite-compatible/dist/` con mapas de origen;
en la URL local del servidor se muestra **42** y el botón repite el cálculo.

- `createCompatibleCompiler().transformSource(source, filePath, overrides?)`
  retorna `EcmaTransformedModule` con código, mapa, dependencias transitivas
  y el grafo comprobado. No escribe archivos ni emite las dependencias.
- Se comprueban los enlaces locales estáticos relativos explícitos
  `.csc` y `.mjs` sin atributos ni semántica URL, preservando specifiers.
  Los CSC deben compartir perfil en detección automática; la configuración
  explícita prevalece. Los MJS explícitos se analizan como ESM.
- Vite conserva la resolución de paquetes, JS/TS, CSS, aliases delegados,
  imports dinámicos y consultas `?raw`/`?url`. Estos no forman parte del
  enlace estático propio; Vite transforma por separado los CSC solicitados.
  No se infieren extensiones CSC en el perfil compatible.
- Se rechazan redirecciones de enlaces locales ya comprobados a otro
  archivo y grafos que nombren dos veces un mismo archivo físico mediante
  enlaces simbólicos. Desde I.2.N ese segundo rechazo y la comprobación
  de bases relativas físicas se aplican en el linker compartido; en
  detección automática el perfil CSC debe concordar también en el
  destino físico. Los hosts virtuales sin canonicalPath siguen
  utilizando identidad léxica. No se certifican combinaciones arbitrarias de plugins
  que alteren el contenido de las fuentes.
- Los cambios, altas y bajas en dependencias observadas y configuraciones
  dentro del proyecto invalidan el grafo de Vite y disparan recarga completa.
  Fuentes/configs ausentes fuera de la raíz pueden requerir reinicio.
  No hay HMR granular, Fast Refresh ni comprobación de tipos TypeScript.


## Requisitos

- Node.js **22 o superior** y npm **10 o superior** para el CLI. Para el desarrollo
  con Vite 7 (dependencia de pruebas) se requiere Node 22.12 o superior.
  Se usan las definiciones de Node 22. En macOS Monterey, probar con Node 22
  antes de adoptar una versión mayor; Node 24 exige macOS 13.5 en sus binarios
  oficiales ([guía de migración de Node](https://nodejs.org/en/blog/migrations/v22-to-v24)). Monterey está fuera del soporte del fabricante.
- El CLI compilado no requiere TypeScript, tsx ni paquetes de ejecución.
- La extensión VS Code utiliza el proceso Node integrado del editor y declara
  VS Code 1.80 o posterior; no necesita un CLI instalado en el workspace.

## Instalación desde el repositorio

```bash
git clone https://github.com/Samafra/craftscript.git
cd craftscript
git switch develop
npm ci
npm run build
node build/cli.js --version
node build/cli.js run examples/hola.csc
```

Para ejecutar `craftc` directamente, se puede instalar el paquete local como
se indica en Distribución. No se presupone que esté publicado en npm.

## Referencia CLI

| Comando | Función |
| --- | --- |
| `craftc run archivo.csc` | Compilar y ejecutar en Node, con Source Maps. |
| `craftc check archivo.csc` | Validar sintaxis y dependencias sin ejecutar (tipos solo en nativo). |
| `craftc build archivo.csc -o dist` | Generar archivos JS y mapas del grafo. |
| `craftc build archivo.csc -o salida.js` | Generar una salida para un único módulo nativo (compatible: salida.mjs). |
| `craftc fmt archivo.csc` | Formatear el archivo nativo, sin resolver dependencias. |
| `craftc fmt archivo.csc --check` | Verificar formato sin escribir; salida 1 si requiere cambios o hay error. |
| `craftc --help` / `--version` | Ayuda y versión. |

`--ast` muestra el AST del archivo de entrada; `--no-map` se admite únicamente
en build. Usar código de salida 0 para éxito y distinto de 0 para fallo.

```csc
fn doble(n: number): number {
  return n * 2;
}

print(doble(21));
```

El JavaScript generado es ESM. Para el perfil nativo (.js), el directorio
de despliegue necesita `"type": "module"` en su package.json (o el
contexto ESM equivalente); el perfil compatible genera .mjs. Ambos necesitan las
dependencias externas declaradas por el programa. En un navegador usar
`<script type="module">` y un servidor HTTP; las APIs exclusivas de Node no
están disponibles allí.

## Alias de tipos

```csc
type Identificador = number;
type Opcional<T> = T | null;
export type Lista<T> = T[];
let ids: Lista<Identificador> = [1, 2, 3];
```

Los alias son puramente estáticos, incluidos los genéricos; la sintaxis de
importación existente permite importar o renombrar un alias. Los alias se
declaran en el nivel superior y no pueden tener ciclos ni usarse como valores
o constructores. Ver `examples/alias_tipos.csc`.

### Tipos literales

```csc
type Estado = "pendiente" | "activo" | "finalizado";
type Codigo = 200 | 404 | -1;
let estado: Estado = "activo";
let disponible: true = true;
let codigo: Codigo = 404;
```

Un literal restringe el tipo a un valor exacto (cadena, número finito o
booleano). Los valores se pueden usar como su primitivo, pero no al revés.
Las uniones finitas son exhaustivas en `match` cuando todos sus valores
están cubiertos; las comparaciones `==` y `!=` permiten refinar el tipo
de un identificador. Los literales conservan el borrado de tipos al emitir
JavaScript. Los inicializadores literales sin anotación siguen infiriendo
su primitivo, también con `const`: anota el tipo si necesitas precisión.
No se evalúan expresiones aritméticas en posiciones de tipo.
Ver `examples/tipos_literales.csc`.

### Tipos de intersección

```csc
interface Identificable { id: number; }
interface Nombrable { nombre: string; }
type Registro = Identificable & Nombrable;
struct Usuario { id: number; nombre: string; }
let registro: Registro = Usuario { id: 1, nombre: "Ada" };
```

`&` exige satisfacer todos los contratos y tiene mayor precedencia que
`|` (el sufijo `[]` liga antes que ambos). Puede combinar alias genéricos,
interfaces y un struct nominal que implemente los contratos. Los miembros
compatibles se reúnen sin introducir un constructor nuevo. También reduce
intersecciones de primitivos, literales y uniones, por ejemplo
`(200 | 404 | "error") & number` equivale a `200 | 404`.
Los campos mutables con el mismo nombre deben tener el mismo tipo y las
firmas repetidas deben ser idénticas. Las combinaciones imposibles se
diagnostican; no se introduce `never` ni sobrecargas de funciones.
Ver `examples/intersecciones.csc`.

### Tuplas

```csc
type Registro = [number, string, boolean];
let registro: Registro = [1, "Ada", true];
registro[0] += 1;
let [id, ...datos] = registro; // id: number, datos: [string, boolean]
let cantidad: 3 = registro.length;
```

Las tuplas tienen longitud fija y tipos por posición. La inferencia de los
literales sin contexto sigue creando arrays ordinarios; usa una anotación,
un parámetro o un retorno de tipo tupla para construir una tupla. Los índices
literales fuera de rango se rechazan; los índices dinámicos verifican el rango
en ejecución y devuelven la unión de los tipos posibles. Las escrituras
dinámicas solo se permiten cuando todas las posiciones posibles tienen el
mismo tipo. Las tuplas y los arrays mutables no son intercambiables como
referencias; se puede crear una copia mediante spread, por ejemplo
`let copia: (number | string | boolean)[] = [...registro];`.

Las tuplas admiten desestructuración, alias genéricos, iteración y métodos
que no modifican la longitud. `map`, `filter` y `slice` producen arrays
nuevos (salvo `slice` de una tupla vacía, que produce otra vacía).
`push` y `pop` están prohibidos.
Ver `examples/tuplas.csc`.

### Propiedades opcionales

```csc
struct Usuario {
  id: number;
  correo?: string;
}
let usuario = Usuario { id: 1 };
usuario.correo = "ada@example.com";
const correo = usuario.correo;
if (correo != null) {
  print(correo.toUpperCase());
}
usuario.correo = null;
```

`campo?: T` se admite en structs, interfaces y declaraciones externas.
Puede omitirse al construir un struct y su tipo efectivo es `T | null`.
En cambio, `campo: T | null` sigue siendo obligatorio. Los campos propios
ausentes o con valor `undefined` en JavaScript externo se leen como `null`.
Los campos heredados no cuentan como opcionales presentes.

Como los registros son mutables, una interfaz opcional exige que el origen
declare el campo con un tipo efectivo compatible en ambos sentidos; un
campo opcional no satisface uno obligatorio. El spread copia únicamente
campos declarados y compatibles del origen; un opcional ausente no
sobrescribe valores anteriores y no puede completar un campo obligatorio.
Para operar sobre el valor no nulo, guarda una lectura en una variable y
compruébala; no se estrechan lecturas repetidas de campos mutables.
Se admiten alias, genéricos, intersecciones y desestructuración. Ver
`examples/propiedades_opcionales.csc`.

### Encadenamiento opcional (H.2.A)

```csc
fn buscar(existe: boolean): Usuario | null {
  if (existe) { return Usuario { id: 1, correo: "ada@example.com" }; }
  return null;
}
let encontrado = buscar(false);
print(encontrado?.correo?.toUpperCase());
let fila: [number, string] | null = [42, "ok"];
print(fila?.[0]);
let doble: ((number) => number) | null = (n: number) => n * 2;
print(doble?.(21));
```

`?.campo`, `?.[indice]` y `?.(argumentos)` protegen respectivamente el
receptor, el índice o la función. `obj?.metodo()` protege el objeto y
`obj.callback?.()` protege una función almacenada en un campo. Un receptor
nullable añade `null` al tipo del resultado; si no es nullable, el tipo
se conserva. Una llamada que devuelve `void` sigue siendo `void`.
La cadena se corta al encontrar ausencia, sin evaluar accesos, índices ni
argumentos posteriores. Los valores falsy se conservan; los paréntesis
terminan la cadena. Si un miembro puede ser nulo por sí mismo, necesita
su propio guard (`obj?.correo?.length`). `?.` no permite propiedades
inexistentes, argumentos incompatibles o índices fuera de rango y no puede
ser destino de una asignación o incremento. Un receptor de tipo únicamente
`null` no tiene miembros comprobables. Se admite `fnGenerica?.<T>(valor)`.
Ver `examples/encadenamiento_opcional.csc`.

### Parámetros opcionales (H.2.B)

```csc
fn saludar(nombre?: string): string {
  if (nombre == null) { return "Hola"; }
  return "Hola " + nombre;
}
print(saludar());
print(saludar("Francisco"));

type Transformar = (number?) => number | null;
let transformar: Transformar = (valor?) => valor;
print(transformar());
print(transformar(42));
```

Se admiten parámetros opcionales al final de las funciones, métodos,
funciones flecha (incluidas async), firmas de interfaces y declaraciones
externas. Dentro del cuerpo, `nombre?: T` tiene tipo efectivo `T | null`:
la omisión y un argumento explícito `null` son válidos, pero `nombre: T | null`
sigue siendo obligatorio. Los valores falsy se conservan. Se comprueba
la aridad mínima y máxima en todas las llamadas, también con `?.`.

En tipos función se admite `(number, string?) => R` o la forma con etiquetas
`(id: number, nombre?: string) => R`. Las etiquetas no son bindings. Los
callbacks compatibles deben admitir todas las aridades de su contrato;
los parámetros omitidos no aportan información para inferir genéricos.
Si no se deduce T de otros argumentos, escribe el argumento genérico
explícito, por ejemplo `buscar<number>()`. Los opcionales no se rellenan
en las llamadas a JS externo: el código externo recibe los argumentos
suministrados y conserva sus valores por defecto. Un null explícito
se transmite como null y debe ser admitido por el contrato declarado.

Los inicializadores personalizados se incorporan en H.2.D. No se añaden
métodos opcionales, posiciones opcionales en tuplas ni el operador `??`.
Ver `examples/parametros_opcionales.csc`.

### Integración de opcionales (H.2.C)

`examples/opcionales_integrados.csc` combina propiedades, parámetros y
llamadas opcionales con alias y structs genéricos, tuplas y promesas.
El autocompletado semántico reconoce también receptores que terminan en
llamadas e índices (`buscar()?.`, `lista?.[0]?.`) cuando el documento
puede analizarse; no sugiere miembros tras un punto normal sobre un
receptor nullable. Los paréntesis continúan delimitando el cortocircuito.

### Valores por defecto personalizados (H.2.D)

```csc
fn saludar(nombre: string = "Francisco"): string {
  return "Hola " + nombre;
}
fn total(base: number, extra: number = base * 2): number {
  return base + extra;
}
type Transformar = (number=) => number;
let doble: Transformar = (n = 21) => n * 2;
print(saludar());
print(total(5));
print(doble());
```

Disponibles en funciones, métodos y flechas (también async). Se evalúan
en cada llamada únicamente si falta el argumento (o si JS externo pasa
undefined), de izquierda a derecha. Un null explícito se conserva y solo
es válido si el tipo declarado lo admite. El cuerpo recibe el tipo
declarado, sin añadir null; `param?: T` sigue teniendo tipo `T | null`.

Los inicializadores pueden emplear parámetros anteriores, bindings del
ámbito exterior y `this` en métodos. No pueden acceder al propio parámetro
ni a posteriores, tampoco desde una flecha definida dentro de ellos.
No se permite `await` directamente en un inicializador. Una flecha sin
anotación ni contexto puede inferir el tipo desde su valor por defecto,
salvo valores sin tipo de parámetro útil como `[]` o `void`.

Para una firma sin cuerpo, `(number=) => number` o
`fn get(n: number=): number;` indica que se puede omitir el argumento,
pero no añade null. Este marcador no contiene un inicializador ni genera
código, y sirve en tipos función, interfaces y declaraciones externas.
La forma `number?` conserva la semántica distinta de H.2.B. Los parámetros
obligatorios deben ir antes de los omitibles; `?` y un valor por defecto
no se combinan en una misma posición. Los defaults genéricos deben ser
válidos para el tipo declarado; no infieren argumentos de tipo omitidos.

Ver `examples/valores_por_defecto.csc`.

### Callbacks (H.2.E)

```csc
type Transformar<T, R> = (T) => R;

fn aplicar<T, R>(valor: T, accion: Transformar<T, R>): R {
  return accion(valor);
}
fn identidad<T>(valor: T): T {
  return valor;
}
print(aplicar(21, (n) => n * 2));
print(aplicar("hola", identidad));

fn crearMultiplicador(factor: number): (number) => number {
  return (valor) => valor * factor;
}
let triple = crearMultiplicador(3);
print(triple(5));

async fn aplicarAsync<T, R>(valor: T, cb: (T) => Promise<R>): Promise<R> {
  return await cb(valor);
}
```

La inferencia contextual deduce entradas y resultados de las flechas en
funciones y structs genéricos, también si varios callbacks dependen de
los resultados de otros. Conserva el orden de evaluación de los
argumentos y el contrato de aridad (obligatorios, opcionales y defaults).
Los parámetros anotados y los defaults de las flechas pueden aportar
evidencia adicional. Si no se logra deducir un tipo sin ambigüedad, hay
que indicar una anotación o argumentos genéricos explícitos.

Una función genérica existente puede especializarse al utilizarla en
una firma concreta, como `let f: (number) => number = identidad;`.
También puede reutilizarse en `map`, `filter`, `find`, `some`, `every`
y `forEach` si cumple su contrato. No se crea un wrapper en esta
especialización: la comprobación es estática. Se admiten callbacks
devueltos por funciones, cierres léxicos, agrupaciones y aliases.

Se comprueban contravarianza de parámetros y covarianza de resultados
en todas las firmas monomórficas, con aridades compatibles; los campos
mutables y arreglos conservan la invariancia. La inferencia no convierte
un callback no genérico en uno polimórfico. Las flechas no declaran sus
propios parámetros genéricos ni se introduce sintaxis para firmas
polimórficas explícitas en esta fase.

Los callbacks de colecciones mantienen su único argumento de elemento
(no reciben índice ni colección). `map` con un callback async devuelve
un arreglo de promesas: sus resultados pueden esperarse con `await`.
Los predicados exigen booleanos síncronos y `forEach` no espera promesas;
para ejecución asíncrona secuencial se puede iterar con `for` y `await`.

Ver `examples/callbacks.csc`.

### Integración final de H.2 (H.2.F)

`examples/integracion_h2.csc` reúne propiedades y cadenas opcionales,
parámetros opcionales, valores por defecto, callbacks genéricos, cierres
devueltos y promesas en un único programa. El mismo código puede comprobarse,
formatearse y ejecutarse con el CLI o analizarse en VS Code.

La auditoría unifica la selección del callback y su receptor en llamadas
indexadas normales, agrupadas y opcionales. También conserva el orden de
evaluación de los métodos nativos de arrays: el método se selecciona una
sola vez antes del argumento. Una función leída y guardada en otra variable
no conserva el receptor original, como en JavaScript.

La inferencia aplaza también los callbacks devueltos que dependen de
otros argumentos, sin reevaluar expresiones ordinarias. El LSP muestra
las firmas concretas de los métodos nativos invocados. La preparación
y verificación de los paquetes 1.2.0 incluye los contratos de defaults y
callbacks, sus diagnósticos y el hover del servidor extraído del VSIX.

En H.2.F se mantenían los límites anteriores: no se incorporaba coalescencia nula,
sintaxis de flechas genéricas, sobrecargas ni argumentos adicionales de
callbacks de arrays. No se realiza publicación automática.

### Coalescencia nula (H.3.A)

El operador `??` selecciona el valor izquierdo salvo si es `null`
(o `undefined` en la interoperabilidad con JavaScript). Solo entonces
evalúa su alternativa. No considera ausentes `0`, `false` ni `""`.

```typescript
fn nombre(valor?: string): string {
  return valor ?? "Anónimo";
}
let puntos: number|null = null;
let total = puntos ?? 10 + 2;
print(total); // 12
```

Combina `?.` y `??` para recuperar propiedades, índices o callbacks
opcionales. El checker conserva las alternativas no nulas del operando
izquierdo y añade el tipo del derecho si la ausencia es posible. Una
alternativa no necesariamente tiene el mismo tipo; el resultado puede
ser una unión. Incluso el lado que no se ejecutaría se comprueba
estáticamente. El tipo `void` no es un valor alternativo válido.

Las cadenas de `??` se asocian de izquierda a derecha, con menor
precedencia que las operaciones aritméticas y de comparación. Al
mezclar `??` con `&&` o `||` se exigen paréntesis, como en JS.

Ejemplo: `craftc run examples/coalescencia_nula.csc`.

### Asignación por coalescencia nula (H.3.B)

El operador `??=` comprueba una variable mutable, propiedad o índice
y escribe el valor alternativo solo si el actual es nulo. Conserva
`0`, `false` y `""`; el valor de la expresión es el anterior cuando
no hay escritura o el nuevo cuando se asigna.

```typescript
let puntos: number|null = null;
puntos ??= 10;
print(puntos + 2); // 12

struct Perfil { nombre?: string; }
const perfil = Perfil{};
perfil.nombre ??= "Anónimo";
print(perfil.nombre); // Anónimo
```

El destino se evalúa una vez. Los campos opcionales ausentes se crean
como propios; arrays y tuplas conservan sus comprobaciones de rango
y de elemento presente (no se rellenan huecos ni elementos JS
`undefined`). Una variable `const` o importada no admite `??=`,
aunque su contenido mutable sí puede admitir una escritura.
No se permite asignar directamente sobre una cadena `?.`.
El valor alternativo debe ser compatible con el tipo declarado,
incluso si no llega a ejecutarse. Las asignaciones encadenadas
`a ??= b ??= c` se asocian a la derecha.

El resultado de la expresión puede excluir null. Un statement directo
sobre una variable permite usar ese tipo refinado en su ámbito hasta
que otro efecto invalide el hecho. No se propaga automáticamente ese
refinamiento desde inicializadores, argumentos, ramas condicionales,
propiedades ni índices. Los accesos con posibles getters/setters
invalidan conservadoramente refinamientos mutables.

Ejemplo: `craftc run examples/asignacion_coalescencia.csc`.

### Integración de coalescencia (H.3.C)

La auditoría verifica conjuntamente `?.`, `??` y `??=` con parámetros
omitibles, defaults, callbacks genéricos, `await`, tuplas y módulos JS.

- Los nuevos refinamientos de una rama de `match` o un `else if` no
  se instalan en ramas hermanas ni después de una ruta condicional.
- Una elección pura de flechas y literales `null` con `??` recibe el
  contexto del contrato genérico, aunque sus tipos se deduzcan desde
  argumentos posteriores. `map`, `forEach` y los predicados también
  contextualizan una flecha alternativa sin convertir su retorno
  concreto en `unknown`.
- El refinamiento exacto a `null` de una variable no pierde el tipo
  declarado para contextualizar una flecha alternativa o un array
  vacío.

Los getters/setters y lecturas de colecciones procedentes de JS pueden
mutar bindings. El análisis conserva menos refinamientos mutables en
accesos, selección de métodos, desestructuración, spreads e iteración
de contratos opacos. No garantiza distinguir una colección local de
una externa: si un callback o una lectura puede invalidar un guard,
utiliza una referencia estable (`const`), o comprueba de nuevo el valor.

```typescript
let nombres: string[] = [];
let nombre: string|null = "CraftScript";
if (nombre != null) {
  const seguro = nombre;
  nombres.push(seguro);
}
```

Ejemplo: `craftc run examples/integracion_h3.csc`.

### Operador condicional ternario (H.4.A)

La expresión `condición ? valorSiVerdadero : valorSiFalso` evalúa primero
una condición de tipo `boolean` y después únicamente la rama elegida.
Se puede utilizar en inicializadores, retornos, argumentos, plantillas
y valores por defecto, también con `await`, `?.`, `??` y `??=`.

```typescript
let edad = 21;
let mensaje = edad >= 18 ? "Adulto" : "Menor";

fn longitud(texto?: string): number {
  return texto != null ? texto.length : 0;
}

let valores = [1, 2, 3];
let resultado = valores.map(edad >= 18 ? (n) => n * 2 : (n) => n + 1);
```

- El ternario tiene menor precedencia que `??`, `||` y `&&`, y mayor
  que la asignación; los ternarios anidados asocian a la derecha.
- Ambas ramas se comprueban aunque una nunca se ejecute. El resultado
  es la unión normalizada de sus tipos; las ramas de tipo `void` no
  se admiten como valores.
- Los guards refinan cada rama localmente. Los nuevos hechos no se
  propagan fuera del ternario; las posibles mutaciones sí invalidan
  refinamientos.
- El contexto de destino alcanza ambas ramas (literales, tuplas y
  callbacks). En argumentos genéricos se pueden diferir selecciones
  puras con condición booleana literal; un selector dinámico se
  comprueba en orden, utilizando los tipos ya deducidos. Si aún
  faltan tipos de entrada, anota las flechas o los argumentos genéricos.

Ejemplo: `craftc run examples/condicional_ternario.csc`.

### Composición de tipos avanzados

`examples/tipos_avanzados.csc` combina alias genéricos, literales,
intersecciones, tuplas y propiedades opcionales en un único programa.
Los refinamientos de variables mutables se invalidan también en condiciones
anidadas con llamadas, asignaciones o suspensión. Un nuevo guard tras esos
efectos puede recuperar precisión. La inferencia genérica respeta la misma
prohibición de `void` que los argumentos de tipo explícitos (`Promise<void>`
y las firmas que retornan `void` sí son tipos válidos).

Las interfaces recursivas compatibles con ciclos de tipos exactos se
comparan sin expandirlos infinitamente. Las especializaciones crecientes
que no pueden demostrarse compatibles dentro de los límites del checker se
rechazan de forma conservadora; no son conversiones implícitas.
La navegación de miembros en documentos comprobados conserva el módulo
y la declaración de la plantilla original, aunque otros módulos exporten
tipos homónimos.

## Ejemplos y validación

- Los archivos de `examples/` son válidos, salvo los fallos intencionales.
- `examples/error_runtime.csc`: supera check, pero falla al acceder fuera de
  un arreglo. Se conserva su ruta histórica.
- `examples/negativos/push_tipo_incompatible.csc`: debe fallar en check.
- `examples/errores.csc`: es positivo; captura y gestiona una excepción.
- `examples/web.html`: generar primero `dist/hola.js` y servir la raíz por HTTP.

```bash
npm run typecheck
npm run build
npm test
npm audit
```

Matriz objetivo: Node 22 y Node 24 en Linux, macOS y Windows. En la fase F se
validaron Linux con Node 22.24.0 (instalación limpia) y 24.24.0.
El bloque G fue validado en el Mac del autor con la extensión instalada.
La instalación de la candidata H en macOS y la matriz Windows siguen
pendientes de validación local. No se usan GitHub Actions.

Las dependencias se fijan en el lockfile. Para empaquetar el VSIX se fija además
`minimatch` 11.0.13 dentro de VSCE por las alertas de seguridad de las versiones
anteriores; revisar esa restricción al actualizar VSCE. La auditoría de npm
realizada durante la fase F informó cero vulnerabilidades conocidas, sin
garantizar resultados futuros.

## Distribución local

### Preparar y verificar una candidata

Desde la rama `develop`, con las dependencias del lockfile instaladas:

```bash
npm ci
npm run release:prepare
npm run release:verify
```

La primera orden de release comprueba versión, tipos, compilación y tests,
empaqueta el CLI y el VSIX en una carpeta temporal, instala el tarball sin
red ni scripts en un prefijo aislado y prueba el binario, el grafo ESM y el
servidor/formateador extraídos del VSIX real. Compara los JS de los paquetes
con la compilación. Solo entonces mueve los paquetes y sus SHA-256 a
`dist/`. Para la candidata 1.2.0 se generan:

- `dist/craftscript-1.2.0.tgz`
- `dist/craftscript-lang-1.2.0.vsix`
- `dist/SHA256SUMS-1.2.0.txt`

La segunda orden verifica los SHA-256 y repite las pruebas de instalación
de los artefactos, sin reconstruirlos. Puede comprobar otro directorio de
paquetes propios mediante `npm run release:verify -- --dir ruta`.
Para probar el servidor con otro runtime Node se puede indicar su ruta en
`CRAFTSCRIPT_LSP_NODE`; el CLI sigue usando Node 22 o superior.
La verificación ejecuta los paquetes: úsala solo con artefactos propios o
de confianza. Los hashes no constituyen una firma digital y se calculan
para cada construcción, no prometen igualdad binaria entre plataformas.

No se publica, no se etiqueta, no se instala nada global, no se altera
ninguna rama y no se borran otros paquetes de dist. Una generación fallida
no presenta artefactos nuevos como una pareja validada.

### Empaquetar individualmente


CLI (tarball estándar npm, sin dependencias de ejecución):

```bash
npm pack
npm install -g ./craftscript-$(node -p "require('./package.json').version").tgz
craftc --version
```

El paquete incluye el JavaScript compilado, el manifiesto, README, LICENSE, CHANGELOG y ARQUITECTURA.
`npm pack` recompila y comprueba la versión antes de crear el tarball.

Extensión VS Code (VSIX):

```bash
npm run package:vscode
code --install-extension dist/craftscript-lang-$(node -p "require('./package.json').version").vsix
```

También se puede instalar desde la interfaz de Extensiones. El VSIX lleva
servidor, formateador y gramática propios. Solo se activa en workspaces de
confianza. No ejecuta el `build/lsp.js` del proyecto abierto.
No se publican automáticamente paquetes en npm, Marketplace ni GitHub Releases.

## Versionado y licencia

`package.json` es la fuente de verdad. Para cambiar versión:
`npm version <versión> --no-git-tag-version`, seguido de
`npm run sync:version` y `npm run check:release`.
Revisar el diff antes de confirmar. El CLI y el código generado leen la versión
del manifiesto; el lockfile y la extensión deben coincidir.

Consulta el [historial de cambios](CHANGELOG.md) para el alcance de la versión candidata.
La licencia declarada por el proyecto es [ISC](LICENSE).
El desarrollo se realiza en `develop`; no se modifica `main` durante las fases.
