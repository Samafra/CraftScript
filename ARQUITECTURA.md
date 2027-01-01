# Arquitectura de CraftScript (`.csc`)

> Documento maestro de diseño, gramática, estructura del compilador y seguimiento de progreso.

---

## 1. Visión General
**CraftScript** es un lenguaje de programación con tipado estático fuerte que transpila a JavaScript (ES2022+ / ESM), diseñado para ejecutarse de manera uniforme tanto en entornos de servidor (Node.js) como en cliente (navegadores).

- **Extensión:** `.csc`
- **Implementación del transpilador:** TypeScript + Node.js 22 o superior (`tsx` para desarrollo)
- **Salida generada:** JavaScript estándar (`.js`)
- **Flujo de trabajo Git:** Desarrollo continuo en `develop`, entregas estables en `main`.

---

## 2. Pipeline del Transpilador

El flujo de transformación de código fuente `.csc` a `.js` sigue 4 fases bien diferenciadas:

1. **Lexer (`src/lexer/`):** Lee el código fuente carácter por carácter y genera un flujo de `Tokens` (palabras clave, identificadores, literales, operadores, puntuación) con información de línea y columna.
2. **Parser (`src/parser/`):** Consume los `Tokens` mediante análisis descendente recursivo (Recursive Descent) y construye un **AST** (Abstract Syntax Tree).
3. **TypeChecker (`src/checker/`):** Recorre el AST para validar reglas semánticas (tipos compatibles, variables declaradas antes de usarse, inmutabilidad de `const`, tipos de retorno en funciones).
4. **Emitter / Codegen (`src/codegen/`):** Recorre el AST ya validado y genera código JavaScript limpio y legible, eliminando las anotaciones de tipos y traduciendo construcciones propias de CraftScript (ej. `fn` -> `function`, `print` -> `console.log`).

---

### 2.1 API y perfiles (I.1.A)

`src/index.ts` es la superficie pública ESM. `createCompiler(options)` fija
el perfil y el host de fuentes para una instancia. La opción `native` es
el valor predeterminado; `compatible` está reservada y se rechaza con un
código de configuración propio, sin delegar en TypeScript ni en el motor nativo.
La CLI y el LSP comparten el orquestador y conservan la semántica y las
opciones anteriores del perfil nativo. A partir de I.1.B seleccionan la
configuración descrita en la sección 2.2.

`compiler/native.ts` recibe texto y un resolvedor de imports; no lee
archivos ni conoce el grafo global. El orquestador mantiene la resolución
relativa de .csc, la detección de ciclos y la caché por llamada. El host
inyectable opera con rutas absolutas normalizadas; cada overlay tiene
prioridad sobre él. Las declaraciones emitidas por tsc describen la API
del compilador, no son declaraciones de los programas CraftScript
compilados (esa capacidad corresponde a I.6 en la hoja de ruta agrupada).

La separación permite probar el parser de forma independiente y compilar
módulos a partir de texto sin emitir al disco. La fase no añade todavía
un transformador de módulos independiente del checker, cambios en sintaxis,
opciones de perfil del CLI/LSP ni integración Vite.

---

### 2.2 Configuración y diagnósticos compartidos (I.1.B)

`compiler/config.ts` descubre el `craftscript.json` más cercano al archivo
de entrada, diferenciado de la carpeta de ejecución del CLI. Valida JSON
estricto y la opción `profile`; sin archivo ni selección se usa nativo.
Una selección explícita mediante `--project` o `configFile` gobierna
todo el grafo. En descubrimiento automático cada fuente también valida
su configuración; una dependencia de perfil compatible o configuración
inválida impide emitir el grafo. `createCompiler` conserva su contrato
explícito independiente del entorno. `createProjectCompiler` y el wrapper
`compileProject` son conscientes de configuración.

`compiler/diagnostics.ts` proyecta las excepciones existentes a una
estructura JSON común: código por fase o por clase de configuración,
severidad, fase, mensaje y localización cuando está disponible.
Las excepciones originales y las coordenadas del checker se conservan.
El CLI ofrece `check --diagnostics-json`; el LSP adapta coordenadas a
base 0 y conserva el diagnóstico original en `data`, y la extensión
propaga el código a VS Code. No usa el parser nativo como fallback para
configuraciones inválidas o perfiles todavía no implementados.
El formateo directo de VS Code usa la misma API configurada; vigila las
creaciones, modificaciones y eliminaciones de `craftscript.json` en
el workspace y revalida los buffers abiertos.

El perfil compatible aún no ejecuta sintaxis ni semántica TypeScript.
La compilación falla en el primer error. El formato de diagnóstico
no especifica códigos individuales por regla ni rangos JSON exactos.

---

### 2.3 Transformación para bundlers y primer adaptador Vite (I.1.C)

La instancia `Compiler` incorpora `transformSource`: recibe texto,
ruta y overlays opcionales (el texto de la entrada prevalece) y devuelve
JS, mapa y dependencias CSC transitivas. Mantiene el chequeo del grafo
porque el emitter nativo necesita los tipos para preservar su semántica.
El destino de los imports del emitter se parametriza entre `javascript`
(anterior, predeterminado) y `source` (para Vite/bundlers). Con el segundo,
los imports CSC relativos enlazan explícitamente a las fuentes
`.csc`; los externos conservan su specifier. Los mapas se generan durante
la emisión, no se reescriben cadenas JS después. El resultado histórico
de `compileProject` y la auditoría I.0 permanece igual.

`src/vite.ts` exporta el plugin experimental desde `craftscript/vite`.
Solo procesa módulos CSC locales, antes del análisis JS de Vite.
La petición directa de una fuente CSC desde un script HTML se entrega
como import ESM en desarrollo. Vite se encarga de servir, resolver
y empaquetar el resultado, y las dependencias se registran para vigilancia.
El plugin conserva los diagnósticos de configuración/tipos y aplica
invalidación y recarga completa al editar fuentes CSC, ya que el JS de
los importadores puede depender de tipos inferidos en otros módulos.
No se modifica el tratamiento de JS, TS, `?raw` y `?url` de Vite.

Vite 7.3.8 es dependencia exclusiva de desarrollo; su tipo Plugin solo
aparece en las declaraciones del subpath. No se convierte en dependencia
del CLI, API raíz ni VSIX. Las pruebas incluyen dev HTTP, build real de
módulos mixtos, mapas, cambios y restauración de dependencias y el
consumo del adaptador desde el tarball instalado. La fase no certifica
React, JSX, SSR, HMR granular, compilación sin checker ni el optimizador
de dependencias de Vite en todos los casos.

---

### 2.4 Scanner ECMAScript común (I.2.A)

El `Lexer` comparte cursor, tokens, trivia, rangos de origen y errores
entre dos conjuntos de reglas. El reconocimiento histórico se mantiene
en el camino predeterminado `native`. El nuevo `lexer/ecmascript.ts`
reconoce lexemas con reglas de módulo estricto: puntuación de longitud
máxima, números (bases, separadores, exponente y bigint conservado como
cadena decimal exacta), nombres Unicode/privados, palabras reservadas
sin reservar extensiones nativas, y cadenas con escapes. Los saltos LF,
CRLF/CR y Unicode mantienen rangos UTF-16; los comentarios y el hashbang
inicial se descartan como trivia.

`compiler/scan.ts` expone `scanSource` y `ScannedToken` en la API ESM.
El texto bruto, los rangos y `lineBreakBefore` se conservan para futuras
reglas dependientes del contexto de parser (ASI, cierre de genéricos,
escapes de reservadas). Los valores de Unicode se validan con el motor
Node. Esta API solo selecciona reglas léxicas: aún no se activa un
compilador compatible y no se cambia el compilador nativo, el CLI, Vite,
el formateador ni los análisis semánticos LSP. Los rescaneos de regexp,
plantillas y cierres genéricos se desarrollan en I.2.B; JSX queda pendiente.

Los tests comparan valores de literales fijos con JavaScript de referencia
y rechazos léxicos en modo estricto; no se ejecuta la entrada del scanner.
Se verifica también el consumo de la API tipada y de un ejemplo CSC nativo
desde el tarball instalado. La auditoría I.0 permanece congelada.

---

### 2.5 Objetivos léxicos contextuales (I.2.B)

`compiler/contextual-scanner.ts` expone `createContextualScanner` con
`next`, `peek`, `checkpoint` y `restore`. El analizador escoge el objetivo
léxico antes del token, no una heurística basada en la puntuación previa.
Reutiliza el cursor, trivia y reconocimiento de `Lexer` y
`lexer/ecmascript.ts`; no acumula tokens por defecto. Un intento fallido
restaura posición, coordenadas y salto anterior; las marcas opacas se
vinculan a la instancia que las creó. `scanSource` sigue siendo el
scanner no contextual de I.2.A.

- **normal/regexp:** el primero consume puntuación de máxima longitud
  (incluida división); el segundo permite literal regexp. El token
  contiene patrón y flags, con validación léxica de fronteras y flags,
  pero no interpreta la gramática interna ni lo ejecuta.
- **plantilla:** la apertura, medio, final y caso sin sustituciones se
  tokenizan por segmentos. El futuro parser decide qué llave cierra
  una interpolación y pide `template-tail`. El valor raw del segmento
  normaliza CR/CRLF, mientras el texto de archivo se preserva exacto.
  Se comparte la decodificación de escapes con cadenas; un escape
  inválido conserva raw y cooked nulo para la decisión de etiqueta.
- **type-close:** se consume un solo `>` desde el origen, sin perder el
  sufijo de un operador compuesto. El parser puede restaurar una marca
  y reconocer la expresión alternativa.

Los rangos y saltos de línea permanecen disponibles para inserción de
punto y coma y errores de contexto posteriores. I.2.B no crea el parser
compatible (se inicia en I.2.C), no implementa JSX, no altera el perfil
nativo y no llama a TypeScript como respaldo. Pruebas contra JavaScript de
referencia, recorrido contextual explícito, errores, rollback de
cursor y rangos, e instalación aislada del ejemplo CSC.

---

### 2.6 Primer parser ECMAScript y AST compatible (I.2.C)

`parser/ecmascript-parser.ts` consume el scanner incremental de I.2.B y
exporta `parseEcmaSource` como API de análisis sintáctico experimental.
El descenso recursivo delimita sentencias, declaraciones, expresiones y
llamadas; una tabla de precedencia con asociación derecha para potencia
construye operadores binarios/lógicos. El objetivo regexp se selecciona
al comenzar una expresión; normal para continuarla; y template-tail al
cerrar una expresión interpolada. El lookahead por objetivo se invalida
tras consumo o restauración. Se prueba la lista simple de parámetros
de una flecha con una marca del scanner sin recorrer dos veces las
expresiones completas.

El contrato `parser/ecmascript-ast.ts` usa nodos discriminados por `kind`
y rangos UTF-16 comunes a los diagnósticos. Conserva literales exactos,
operadores ECMAScript, paréntesis, huecos de arrays, segmentos de plantilla
y un límite explícito de cadena opcional. Se mantiene una representación
sintáctica compatible diferenciada del AST histórico de CraftScript para
no aplicar accidentalmente sus reglas semánticas (igualdad, ausencia,
operadores lógicos). Se reutilizan las fases comunes y la futura
normalización/IR podrá compartir estructuras semánticas donde sean
equivalentes; no se duplica un compilador completo. El parser nativo,
checker, emitter, CLI, Vite y LSP no se conectan todavía a este AST.

El subconjunto cubre declaraciones simples let/const/var, function y
exportaciones directas de esas declaraciones, bloques, if, while,
return/throw/break/continue y expresiones/sentencia vacía, funciones
simples y flechas, arrays/objetos, llamadas/accesos, opcionales,
plantillas y operadores. ASI usa el salto del scanner al terminar una
sentencia: no interrumpe una expresión que todavía puede continuar;
respeta las restricciones de return/throw, postfix y flecha. Se
comprueban objetivos de asignación, algunos errores estrictos
(parámetros duplicados, eval/arguments, delete de identificador,
reservadas escapadas) y mezclas incompatibles de operadores sin agrupar.

En I.2.C aún no se admitían parámetros por defecto/rest, patrones de binding,
for/try/switch, etiquetas, clases, new, import/export general,
async/generadores ni tipos TS/JSX; no se validan aún colisiones de
bindings/exportaciones ni gramática interna de regexp. Es un AST
sintáctico parcial, no un chequeo de conformidad ni ejecución. El error
de perfil no implementado sigue siendo necesario hasta conectar el
pipeline compatible. Pruebas contra JavaScript estricto, formas del AST,
rangos, errores, ausencia de ejecución y ejemplo CSC contra el tarball.

---

### 2.7 Módulos y funciones avanzadas ECMAScript (I.2.D)

Las producciones estáticas de módulo solo se aceptan al nivel superior.
El parser distingue importaciones laterales/default/namespaces/nombradas,
exportaciones directas, locales, default y reexportaciones (también
estrella con alias). Preserva specifiers, cadenas de módulo y atributos
`with` sin resolver rutas, evaluar atributos ni cargar archivos.
`import()` e `import.meta` son expresiones con nodos propios.

El AST experimental crece: `EcmaParameter` permite identificadores,
`AssignmentPattern` y `RestElement`; `ExportNamedDeclaration` admite
`declaration: null` además de las cláusulas de specifiers/source. Las
funciones conservan flags async/generator y la declaración default puede
carecer de identificador. Se conservan rangos de cada nodo. Las funciones
regulares y generadoras se analizan con contexto propio para parámetros,
cuerpo, return, bucles y suspensión, restaurándolo al salir. Await se
admite en el módulo y funciones async; yield/yield* en generadoras;
ninguno se permite directamente en inicializadores de parámetros.
Se validan duplicados, rest final sin coma, directiva strict en listas
no simples y restricciones de salto de línea.

Se reemplaza la especulación de lista simple de I.2.C por una gramática
de cobertura: las listas parentetizadas y llamadas potencialmente async
se leen una vez; solo si hay => sin salto de línea se convierten los
nodos a bindings. En otro caso permanecen agrupaciones o argumentos.
El parser limita la producción de flecha a la posición de asignación
(la precedencia de binarios/unarios no puede absorber una flecha).
Para la forma sin paréntesis queda un lookahead corto con checkpoint.

La API no se conecta aún al compilador compatible. Se aplaza la
resolución de módulos al binder; las colisiones de declaraciones y
exportaciones duplicadas/inexistentes se amplían en I.2.G. En I.2.D
quedaban desestructuración, métodos, clases, new, otras sentencias y la
gramática TS/JSX; no se valida la gramática interna de regexp. Pruebas de estructura,
rangos, no ejecución, sintaxis positiva/negativa contra Node y consumo
del ejemplo CSC desde el paquete instalado.

---

### 2.8 Patrones y control de flujo ECMAScript (I.2.E)

Se amplía el contrato experimental con ArrayPattern/ObjectPattern, los
destinos de binding y asignación, y AssignmentPattern/RestElement
recursivos. Las producciones de cobertura de arrays y objetos se
convierten a patrones solo en una declaración, un destino de = o for
in/of, una lista de parámetros o catch. Para las abreviaturas con
inicializador y la duplicación del inicializador __proto__, que son
ilegales en literales pero válidas en ciertos patrones, se conservan
diagnósticos diferidos en WeakMap: una comprobación final descarta
los objetos de cobertura que permanecen como expresiones inválidas.
WeakSet conserva las comas finales para rechazar rest no final, sin
alterar el AST público. La conversión verifica destinos simples,
diferencia bindings de miembros de asignación, mantiene huecos y
rangos y detecta nombres repetidos en parámetros, una misma declaración
léxica o catch. Las colisiones entre ámbitos completos se amplían en I.2.G.

ForStatement, ForInStatement, ForOfStatement (flag await) retienen sus
campos específicos y delimitadores. El objetivo gramatical In se
deshabilita al leer la cabecera inicial de for y se restaura en
expresiones anidadas que admiten in (p. ej. argumentos, arrays,
paréntesis, claves calculadas y rama consecuente de ternario);
el separador in/of determina la conversión y validación de destino.
Las cláusulas de iteración no permiten múltiples bindings o
inicializador de declaración; el for clásico requiere inicializador
para const o patrón. El for-await-of exige contexto async/módulo.

DoWhileStatement aplica su ASI específica. SwitchStatement conserva
casos, posición de default y fallthrough sintáctico. TryStatement
distingue bloque, CatchClause con patrón opcional y finalizer.
LabeledStatement mantiene nombres y un mapa de etiquetas activas
(con marca de iteración para cadenas de etiquetas consecutivas).
Break/continue consideran sus destinos explícitos o profundidades
de bucle/switch; una función reinicia ambos contadores y etiquetas.
Se añade debugger. Los rangos UTF-16 mantienen el origen de estos
nodos y se conservan los objetivos léxicos del scanner.

Se prueban AST, sintaxis de referencia contra Node, contextos,
NoIn, errores de cobertura, ausencia de ejecución y el consumo de
la API desde el tarball. El binder, checker y emisión compatible
siguen pendientes. Métodos, clases y new se amplían en I.2.F; quedan
pendientes tipos TS/JSX y la gramática interna de regexp.
No se modifica el compilador nativo.

---

### 2.9 Clases, objetos y expresiones de construcción (I.2.F)

El parser incorpora ClassDeclaration/ClassExpression con superClass,
ClassBody y elementos discriminados: MethodDefinition, PropertyDefinition
y StaticBlock. Los métodos conservan su FunctionExpression y el tipo
constructor/method/get/set; ObjectMethod diferencia los métodos de objetos
de las propiedades ordinarias. NewExpression conserva callee, arguments y
hasArguments, incluso cuando se omiten los paréntesis. MetaProperty
representa import.meta y new.target. PrivateIdentifier conserva el
nombre sin almohadilla y el raw original.

Los nombres privados tienen ámbitos de clase anidados: se registran
declaraciones y usos durante el análisis y se validan al terminar, para
permitir referencias adelantadas y respetar el ámbito externo durante
extends. Se verifican constructores, accesores, duplicados privados y
restricciones de campos, super y new.target. Las flechas heredan el
contexto léxico de super/new.target, las funciones ordinarias lo
reinician y los inicializadores/bloques estáticos aíslan el flujo.
La precedencia de new distingue la construcción de las llamadas,
miembros y cadenas opcionales que la rodean.

Las pruebas contrastan sintaxis de módulo estricto con Node, verifican
rangos y nodos, y comprueban el ejemplo CSC y los tipos públicos desde
el paquete instalado. No se resuelven ni ejecutan las clases del AST
experimental: binder, checker, semántica y emisión compatible quedan
pendientes. El compilador nativo permanece sin cambios.

---

### 2.10 Errores tempranos de ámbitos y auditoría (I.2.G)

`ecmascript-early-errors.ts` aplica las comprobaciones sintácticas
estáticas que necesitan listas completas de sentencias, después de
validar cobertura y usos privados. Comparte con el parser el recorrido
de BoundNames para no confundir claves o inicializadores con bindings.
Las declaraciones léxicas pertenecen al ámbito inmediato; las var se
registran en los bloques contenedores hasta una frontera de módulo,
función o static. Las funciones directamente contenidas en cuerpos de
función o static son var-scoped; las funciones de módulos y bloques
léxicos se registran como léxicas. Se distinguen las restricciones de
parámetros y catch simple/desestructurado, y los ámbitos de for/switch.

Los nombres exportados explícitos se comparan por valor decodificado.
Tras recorrer el módulo se comprueba que las exportaciones locales
tengan declaración, incluidas las var de sentencias anidadas; los
reexports no implican resolución de dependencias. Se conservan el AST
público y los diagnósticos localizados. El análisis no es el binder,
no resuelve referencias de expresiones ni realiza inferencia de tipos.

La auditoría contiene matrices reproducibles (5.324 casos de ámbitos
y 3.661 de expresiones/cobertura), fixtures de regresión y pruebas de
la API desde el tarball. Node es solo referencia de sintaxis en tests;
las excepciones a su aceptación de destinos invalidables en ejecución
se registran explícitamente (16 casos de llamada). I.2.H incorpora la
gramática interna de regexp; semántica y emisión compatible quedan pendientes.
No se modifica el compilador nativo ni el corpus I.0.

---

### 2.11 Gramática interna de RegExp (I.2.H)

`ecmascript-regexp.ts` valida Pattern al consumir el literal REGEXP del
scanner contextual, sin delegar la sintaxis en RegExp del host. Conserva
los valores raw, pattern y flags del AST de I.2.C. Un recorrido previo
cuenta capturas fuera de clases/escapes para distinguir referencias
decimales adelantadas y escapes legado; el descenso comprueba grupos,
disyunciones, aserciones, cuantificadores y escapes. El contexto
Unicode distingue u/v del anexo B. Se comparan cuantificadores enteros
por longitud/grafía normalizada para evitar pérdida de precisión.
Los nombres de captura se decodifican y se verifica su exclusividad
por identidad y rama de disyunción (MightBothParticipate de ECMA-262).

Las clases tradicionales distinguen caracteres de conjuntos para
validar rangos. Las clases v distinguen unión, intersección y resta,
operandos/rangos, puntuación reservada y MayContainStrings de clases
anidadas, cadenas q y propiedades Unicode de cadenas. Se conserva el
valor de carácter para comparar los extremos de rango. Las tablas de
alias Unicode 17.0 de `ecmascript-regexp-unicode.ts` son datos estáticos
con aviso MIT en LICENSE (sin dependencias adicionales de ejecución).
La posición de un fallo interno se traduce del offset UTF-16 del patrón
a la columna del literal en el diagnóstico PARSER_ERROR. El scanner
sigue rechazando delimitación/flags con LEXER_ERROR. Se limita la
profundidad a 512 grupos/clases para evitar RangeError de la pila.

Pruebas diferenciales: 40.533 combinaciones comunes, 61.259 generadas
determinísticamente y 1.902 consultas de alias, además de fixtures y
smoke desde tarball. Las dos deudas regexp de I.2.G son regresiones
negativas. Las diferencias de versiones de Node (modificadores y
capturas homónimas exclusivas, versión de Unicode y alias Hrkt) se
hacen explícitas. Se conserva la regla de exclusividad incluso cuando
V8 permite algunas capturas simultáneas. No se ejecutan los patrones
ni se activa el compilador compatible; falta emisión/semántica.

---

### 2.12 Emisión estructural ECMAScript (I.2.I)

`codegen/ecmascript-emitter.ts` recorre las uniones discriminadas
del AST y emite ESM moderno mediante un escritor secuencial. Los
operadores, los nodos ParenthesizedExpression, los límites de cadenas
opcionales y la grafía raw de identificadores/literales/plantillas se
conservan; las sentencias se delimitan explícitamente. Los casos
exhaustivos permiten detectar nodos nuevos en el chequeo TypeScript.
Se reutiliza SourceMapGenerator con posiciones UTF-16, incluyendo
terminadores multilinea y contenido de fuente, con granularidad de
nodo. No hay lectura, escritura, ejecución ni resolución en el emisor.

La API pública `emitEcmaSource` analiza y emite; `emitEcmaProgram` emite
un árbol correspondiente al parser y texto de origen. El emisor no
modifica el AST; no garantiza árboles arbitrarios transformados,
conservación de comentarios/hashbang ni transpilación a targets
anteriores. La ruta experimental no cambia CLI, LSP, Vite ni el checker
nativo y no activa compatible. Las matrices I.2.G validan también
estructura de AST y aceptación del JS emitido; pruebas independientes
ejecutan ESM y verifican mapas de origen, incluido el tarball instalado.


### 2.13 Canalización compatible y enlace ESM local (I.2.J)

`compiler/compatible.ts` expone createCompatibleCompiler con un contrato
independiente del modelo nativo. Las operaciones parseSource,
checkProject, compileSource y compileProject consumen el AST ECMAScript.
El enlazador `compiler/ecmascript-linker.ts` construye registros de
módulos y peticiones estáticas, importa y exporta nombres decodificados
y conserva identidad de bindings. Carga iterativa del grafo y overrides
antes del host; ninguna caché sobrevive a una llamada. La ruta absoluta
normalizada es la identidad (sin realpath). Se analiza todo el grafo
antes de enlazar y solo después se emite mediante I.2.I. Los ciclos
estáticos son legales; no se evalúa ningún módulo ni se resuelve TDZ.

ResolveExport distingue explícitos, alias a bindings importados,
default y star; un conjunto visitado por consulta evita los ciclos de
alias y star. Se comparan identidades, no nombres de valores. Un star
no aporta default; los nombres ambiguos se enumeran pero solo un enlace
que los solicite produce error. La declaración namespace conserva
identidad propia para replicar Node 22/24, que rechaza ciertas colisiones
independientes aunque el destino del namespace coincida (diferencia
respecto de ResolveExport de ECMA-262). CheckProject registra los enlaces
nombrados y estados; MODULE_LINK_ERROR diferencia origen y fase de
parseo y fallos de infraestructura.

Únicamente se resuelven rutas relativas .csc/.mjs explícitas sin
atributos ni semántica URL; el resto se delega (target null). Los stars
delegados impiden certificar nombres desconocidos; un resultado
deferred no equivale a válido. Import dinámico queda intacto sin cargar
el destino. No se resuelven símbolos ordinarios, paquetes, JS externo,
tipos ni targets. Se preservan specifiers y no se escribe salida.
CreateCompatibleCompiler es una entrada explícita; createCompiler,
createProjectCompiler, CLI, Vite y LSP mantienen el contrato nativo y
rechazo del perfil compatible. La matriz de 358 grafos usa
SourceTextModule solo para enlazar en tests, además de ejecución de un
ciclo real y verificación de paquete instalado.


### 2.14 Adaptador CLI compatible (I.2.K)

`cli.ts` descubre config antes de seleccionar el adaptador. El contrato
histórico del compilador sigue siendo nativo para LSP y fmt. I.2.L añade un adaptador explícito para Vite.
`cli-compatible.ts` consume el AST y grafo propios sin convertirlos a
CompiledModule nativo. El host verifica el perfil efectivo de .csc
automáticos, no el de .mjs; --project explícito es autoritativo.
CheckProject no emite; JSON mantiene stdout reservado a diagnósticos y
advierte peticiones delegadas/dinámicas en stderr.

Build planifica un .mjs por módulo desde su raíz común, verifica las
rutas originales y de salida (incluidos alias físicos, hardlinks y
colisiones de mayúsculas/Unicode) antes de escribir. Export/import
estáticos se asocian a peticiones por posición UTF-16. La opción
rewriteModuleSpecifier del emisor reescribe solo el literal al
escribirlo, antes de contabilizar columnas del mapa; no muta el AST.
Los imports dinámicos literales a .csc ya incluidos se reescriben,
los .csc relativos fuera del grafo se rechazan al generar build.
Las peticiones relativas literales delegadas se reubican hacia el
origen sin copiar activos. Los paquetes, URL e imports calculados
permanecen delegados. Los .mjs de salida no requieren package.json.
La API aislada conserva specifiers por defecto.

Run mantiene los specifiers originales y genera archivos temporales
y un loader ESM: un mapa de URL generadas/canónicas a URL de origen y
enlaces estáticos permite a Node resolver imports delegados desde
el padre original y redirigir destinos ya compilados. No se evalúa
durante la resolución; no se incorporan módulos dinámicos al grafo.
Import.meta.url describe JS generado, no el .csc. Se conserva el
código de salida del proceso y se eliminan temporales en finally.

`cli-output.ts` comparte el escritor y preflight de archivos con
el modo nativo sin cambiar su política. La marca de archivo generado
añade una línea no mapeada; los mapas compatibles usan origen real y
rutas relativas a salida física (absolutas en run) para soportar
alias /var de macOS. El motor y AST nativos, formato y el corpus I.0
quedan intactos.



### 2.15 Adaptador Vite compatible (I.2.L)

El plugin descubre configuración desde la fuente y elige explícitamente
el compilador nativo o el ECMAScript compatible. CLI y Vite comparten
`createCompatibleProjectHost` para rechazar mezclas de perfil en los
CSC enlazados automáticamente. Un config explícito controla el grafo;
los MJS se analizan como módulos ECMAScript.

`transformSource` de la API compatible aplica el texto actual como
override prioritario, enlaza el grafo estático completo y emite solo
la entrada con mapa V3, sin reubicar specifiers ni escribir salidas.
Vite conserva la resolución y el empaquetado. Para cada enlace local
comprobado se contrasta el destino físico con su resolver: un alias
contradictorio o una identidad física duplicada producen un diagnóstico
MODULE_LINK_ERROR. Los enlaces delegados son responsabilidad de Vite.

El host observado registra fuentes y configs incluso cuando falla el
enlace; hotUpdate de Vite 7 invalida los módulos por entorno en cambios,
altas y bajas, con recarga completa en cliente. Se mantienen los límites
de acceso configurados y la normalización de raíces simbólicas de I.1.C.
El adaptador no convierte JS/TS/MJS ni peticiones raw/url. Importaciones
dinámicas literales pueden crear chunks CSC mediante Vite, pero no
forman parte del grafo estático propio. Se comprueban build, HTTP real,
recuperación del watcher, mapas y paquete instalado; JSX, React, LSP y
checker TypeScript compatible siguen pendientes. No cambia la versión
candidata ni el corpus I.0.


### 2.16 Diagnósticos compatibles en el LSP (I.2.M)

El servidor selecciona el perfil por archivo CSC, sin fallback. El
perfil compatible ejecuta exclusivamente `checkProject`; no emite,
ejecuta ni presenta tipos nativos como si fueran ECMAScript/TypeScript.
El resto de las operaciones semánticas y formato compatibles siguen
reservados. El perfil nativo conserva la canalización previa.

El host de proyecto expone `checkModule` antes de leer cada fuente,
incluso si existe un override. CLI, Vite y LSP conservan así la misma
política de perfiles; la configuración explícita de CLI/Vite prevalece
y el editor usa la detección automática desde la ruta. Los MJS explícitos
son ECMAScript sin selección de perfil propia.

El cliente sincroniza CSC y MJS abiertos, incluyendo texto del guardado
antes del debounce. Los MJS no adquieren proveedores ni diagnósticos
propios de CraftScript. `lsp-compatible.ts` registra accesos al host y
módulos alcanzados, incluidos ausentes y overlays. El LSP conserva solo
las rutas observadas por entrada (también en fallo); al abrir, editar,
guardar, cerrar o recibir eventos de archivos del workspace revalida
los grafos compatibles afectados. Cambios de configuración guardada
revalidan todos los CSC abiertos. No se escanea el workspace para
diagnosticar proyectos ni se persiste un AST entre llamadas.

El diagnóstico compartido se conserva como data. Los rangos de origen
ECMAScript se convierten a posiciones LSP UTF-16; las posiciones
transitivas se presentan como información relacionada, sin aplicar
coordenadas de otro archivo al importador. El cliente adapta esa
información a VS Code. Se valida el protocolo, las notificaciones del
cliente, el VSIX extraído en Node 16 y la ejecución del ejemplo aislado.
No se modifica el corpus I.0 ni la versión candidata 1.2.0.


### 2.17 Consolidación ECMAScript (I.2.N)

El linker comprueba identidad física por operación con el hook opcional
`canonicalPath` del host. Los hosts Node, Vite y LSP lo implementan;
los virtuales conservan rutas léxicas. Se rechazan dos rutas distintas
al mismo archivo físico y enlaces locales cuyo destino cambia al
canonicalizar la base del importador. La selección automática CSC
comprueba la configuración de origen y destino físico; un config
explícito sigue siendo autoritativo. Las rutas de AST, grafo y
diagnósticos originales no se reescriben.

El loader de run remapea resultados de resolución ESM que pertenecen al
grafo compilado también desde importadores delegados, conservando
identidad y bindings vivos. Build CLI conserva sus límites de emisión
sin bundler; avisa sobre el riesgo de segunda instancia al cruzar el
límite de módulos delegados con MJS copiados. Vite sigue contrastando
su resolver para enlaces comprobados; LSP y Vite observan las rutas
físicas alternativas alcanzadas durante el enlace.

Se conserva el corpus TypeScript I.0. La auditoría diferencial nueva
incluye 136 casos sintácticos y 179 de ejecución, además de paridad de
diagnósticos y grafos reales entre adaptadores. El comando
`npm run audit:ecmascript` reúne estas y las matrices anteriores.
`compatibility/AUDIT-I2N.md` describe hallazgos, límites y puerta a
I.3.A (AST de tipos y anotaciones TypeScript básicas). No cambia
la versión candidata ni el comportamiento nativo.

### 2.18 Base sintáctica TypeScript (I.3.A)

`typescript-ast.ts` define nodos de tipos exclusivamente sintácticos
(con rango UTF-16): keyword, referencia cualificada, literal, array,
paréntesis, unión/intersección y anotación. Son independientes del
checker nativo. El parser ECMAScript tiene un modo explícito TS; utiliza
el mismo scanner contextual y reglas de ejecución. El parser de tipos
tiene precedencia propia (array > intersección > unión) y límite de
anidamiento de paréntesis. La gramática de cobertura de flechas conserva
las anotaciones hasta confirmar => y no admite tipos en llamadas ni
agrupaciones ordinarias. Una flecha con retorno explícito y parámetros
sin anotación en el consecuente ambiguo de un ternario debe parentetizarse.
Los parámetros conservan sus rangos de binding y el de tipo por separado.

`parseTypeScriptSource` y `emitTypeScriptSource` son API públicas de
texto. `parseCompatibleSource` selecciona TS básico únicamente para
CSC del perfil compatible, tanto en el parser de API como en el linker:
MJS no admite anotaciones y el resto de dependencias sigue delegado.
La emisión no copia texto ni invoca TS: ignora los metadatos de tipos
y usa los rangos de ejecución del mismo AST. CLI, Vite y LSP consumen
el grafo resultante; no adquieren servicios de tipos. La referencia
TypeScript 7.0.2 se usa solo para pruebas diferenciales. La auditoría
JS I.2.N comprueba además identidad de AST y emisión para los casos JS
aceptados en ambos modos. La fase I.3.B amplía esta base con tipos
estructurales, I.3.D interfaces, I.3.E genéricos e I.3.F tipos avanzados e I.3.G aserciones/predicados. Resolución/binder/checker,
JSX y transformaciones se reservan para fases posteriores. I.0 y el perfil
nativo permanecen intactos.

### 2.19 Tipos estructurales (I.3.B)

`TsTypeAliasDeclaration` es una sentencia exclusivamente de tipo con
`id`, `type`, `exported` y rango original. No se convierte en un
`ExportNamedDeclaration` de valores. El parser reconoce `type`
contextualmente (identificador de alias en la misma línea) dentro de
listas de sentencias y `export type` en el nivel superior. La API JS
estricta y el análisis MJS no reconocen esta gramática. El validador de
errores tempranos y el linker no registran aliases como bindings ni
exports de ejecución, por lo que un valor homónimo es independiente y
los stars no propagan tipos. La resolución específica de tipos se
reserva al binder/checker posterior.

`TsObjectType` conserva la lista ordenada de `TsPropertySignature` y
`TsIndexSignature` con claves, `readonly`, opcionalidad y tipos propios.
La separación de miembros usa ;, coma o terminador de línea. La
gramática `TsTupleType` conserva `TsTupleElement` con etiqueta nullable,
opcionalidad y rest; solo confirma una etiqueta al reconocer los dos
puntos. `TsReadonlyType` envuelve un array o una tupla. No se evalúan
claves ni se resuelven referencias. La protección de profundidad limita
tanto la recursión sintáctica como la altura del AST completo de tipos,
incluidas cadenas de arrays y combinaciones anidadas.

El emisor omite las declaraciones en listas de sentencias y conserva
los mappings de los nodos de ejecución. Si borrar un alias convertiría
un literal en una directiva inicial nueva, parentetiza ese literal:
así no activa accidentalmente una directiva ni genera JS inválido con
parámetros no simples. Un módulo solo de tipos emite un cuerpo vacío
con mapa y fuente original. I.3.A mantiene su comportamiento restante,
incluida la disambiguación limitada de retornos de flechas en ternarios.
CLI/Vite/LSP usan el mismo parser y linker; las pruebas cubren
declaraciones privadas/exportadas, exportación de valor homónima,
módulos solo de tipos y referencia TypeScript 7.0.2. Todavía no se
comprueban semánticamente tipos. I.3.C amplía las firmas de función;
I.3.D añade interfaces e I.3.E genéricos. I.3.H añade import/export explícito de tipos.

### 2.20 Tipos de función y callbacks (I.3.C)

`TsSignatureParameter` conserva el binding (identificador o patrón
simple de desestructuración), anotación nullable, opcionalidad, rest y
el indicador de receptor `this`. `TsFunctionType` y `TsConstructorType`
tienen retorno obligatorio; `TsMethodSignature`, `TsCallSignature` y
`TsConstructSignature` comparten la representación de firma con
retorno nullable. Las firmas de objeto mantienen su orden y sus claves
de nombre/literal, y no crean métodos ni propiedades runtime. Los
constructores abstractos de tipo conservan su bandera. La ausencia de
anotación no se interpreta como any resuelto.

El parser detecta contextualmente el inicio de una firma mediante
checkpoint léxico (nombre seguido de delimitadores de parámetro o
patrón balanceado, o lista vacía/rest). No especula con el parser de
expresiones. La producción de tipo flecha tiene retorno de precedencia
completa; los miembros función/constructor de uniones e intersecciones
deben agruparse. La gramática propia de patrones de firma utiliza
nodos de binding ECMAScript sin permitir inicializadores ni expresiones
calculadas; de este modo no contamina contextos de ejecución ni ámbitos
privados. Las restricciones estructurales de rest, this, parámetros
duplicados y parámetros requeridos después de opcionales emiten
diagnósticos del parser; las reglas de asignabilidad, inferencia y
resolución de tipos siguen pendientes. El límite de profundidad
recorre también parámetros anotados y retornos de firmas.

No cambia el emisor ni el linker de valores: los nuevos nodos quedan
dentro de anotaciones o declaraciones de tipo que ya se eliminan de
forma estructural. Se verifican tipos anidados y retornos de flecha,
callbacks por defecto en funciones reales, tipos de constructor y
firmas de objeto mediante TS 7.0.2, API, CLI, Vite, LSP y paquetes
instalados. I.3.E añade genéricos. Declaraciones de sobrecarga de implementación,
accesores, patrones de firma con expresiones y parámetros
this de funciones de ejecución quedan pendientes. El corpus I.0,
modo JS estricto y perfil nativo permanecen intactos.

### 2.21 Interfaces TypeScript (I.3.D)

`TsInterfaceDeclaration` conserva identificador, bases ordenadas
(`TsTypeReference[]`), cuerpo `TsObjectType` y banderas export/default.
Es una sentencia de tipo local o exportada, no una declaración de
valor. El cuerpo usa el mismo parser y validación de altura que los
tipos de objeto, reutilizando miembros y firmas. La lista de herencia
acepta referencias simples/cualificadas (con argumentos genéricos desde I.3.E);
`TsThisType` distingue el tipo polimórfico del receptor de firma y
la expresión runtime. Las clases y expresiones de clase conservan
`implements?: TsTypeReference[]` de forma independiente de
`superClass`; la primera se borra y la segunda conserva la evaluación.

El emisor omite las interfaces de todas las listas de sentencias y
mantiene la barrera de directivas I.3.B. Los early errors y el linker
no registran sus nombres en el espacio de valor, ni siquiera en
`export default interface`; los nombres homónimos de valor se
mantienen. No se fusionan redeclaraciones ni se comprueban
implementaciones, bases, tipos o ámbito semántico de this. El binder,
checker quedan pendientes; I.3.H añade las cláusulas explícitas de tipos. API, CLI, Vite, LSP y paquetes instalados usan el mismo
motor; se compara la ejecución con TypeScript 7.0.2. El perfil nativo,
MJS, modo ECMAScript estricto y corpus I.0 permanecen intactos.

### 2.22 Genéricos TypeScript (I.3.E)

`TsTypeParameterList` contiene nodos `TsTypeParameter` con nombre,
modificadores en orden, restricción y default nullable.
`TsTypeArgumentList` contiene tipos y su rango incluye ambos
delimitadores; ambos campos son opcionales en los nodos de
declaración/uso existentes. Se reutilizan en alias, interfaces,
clases, funciones, flechas, firmas, métodos, referencias y llamadas
(incluidas opcionales), new y etiquetas. La especialización aislada
`TsInstantiationExpression` representa el valor original con
argumentos, no un nuevo binding ni una invocación.

El scanner añade el objetivo `type-open` y reutiliza `type-close`.
Los cierres interiores pueden descomponer `>>`, `>>>` o `>=`; el
cierre exterior especulativo de una expresión debe ser un `>` no
fusionado con otro operador. Las alternativas de tipo únicamente
especulan con la gramática de tipos y checkpoint/last/lookahead:
no crean ámbitos de valor ni consumen dos veces las expresiones
de una llamada. La lista de cobertura de `async<T>(...)` distingue
llamada y flecha al confirmar `=>`. Los criterios de continuación
protegen comparaciones/desplazamientos y los casos probados de ASI.
Las restricciones/defaults son tipos, sujetos a la misma guarda de
profundidad; la altura del AST recorre listas de tipo y firmas.

El emisor ignora metadatos de parámetros/argumentos y borra la
especialización conservando el receptor y la precedencia; si
delimitaba una cadena opcional, mantiene su agrupación. Los early
errors/validación de cobertura omiten listas exclusivamente de
tipo. No se resuelven todavía aridad, restricciones, sustitución,
inferencia, defaults, varianza ni nombres. El corpus diferencial
TypeScript 7.0.2 y las pruebas de API/CLI/Vite/LSP/paquetes validan
los casos incorporados; I.0, modo JS y perfil nativo no cambian.

### 2.23 Tipos avanzados y operadores de tipo (I.3.F)

La entrada de tipos analiza condicionales con asociatividad derecha,
por encima de la gramática de unión/intersección. Los operadores
`keyof` y `unique` envuelven su operando con acceso indexado/array
postfijo; `TsIndexedAccessType` conserva objeto e índice separados.
`TsConditionalType` contiene prueba, restricción y ambas ramas.
`TsInferType` conserva el nombre y la restricción opcional; el
checkpoint de sintaxis de tipo distingue una restricción de un
condicional sobre `infer`. La restricción de un condicional no
admite directamente otro condicional sin agrupación, mientras
los tipos anidados tienen su propio contexto.

`TsMappedType` conserva parámetro, restricción, remapeo nullable,
tipo de valor nullable y modificadores (ausente, plain, +, -).
El parser distingue el inicio [K in ...] de una firma de índice
[k: ...] y reconoce claves computadas estáticas en objetos e interfaces.
`TsTemplateLiteralType` reutiliza el scanner contextual de plantillas
pero analiza las sustituciones como tipos, no como expresiones.
`TsTypeQuery` conserva un nombre de valor y sus argumentos de tipo;
`TsImportType` distingue typeof, cualificación, argumentos y
atributos estáticos. Estas referencias no crean solicitudes ESM,
bindings ni dependencias runtime; su resolución se reserva al binder.

La guarda de recursión y el recorrido de altura incluyen los nuevos
nodos. El emisor y linker existentes omiten la información exclusivamente
de tipo; no requieren una transformación nueva. API/CLI/Vite/LSP y los
paquetes instalados prueban AST, mapas, borrado y diagnósticos; casos
válidos se contrastan con TS 7.0.2 y Node. No se verifica inferencia,
asignabilidad, remapeo ni resolución semántica. Las claves computadas
arbitrarias y los miembros adicionales de mapeados quedan pendientes.
Modo JS estricto, perfil nativo y corpus I.0 permanecen intactos.

### 2.24 Aserciones y predicados de tipo (I.3.G)

`TsAsExpression`, `TsSatisfiesExpression`, `TsTypeAssertion` y
`TsNonNullExpression` conservan la expresión de valor. Los tipos
asociados son metadatos separados; `TsConstType` es exclusivo de
aserciones. `as` y `satisfies` tienen precedencia relacional,
asociatividad izquierda y no cruzan una ruptura de línea. La
aserción angular pertenece al nivel unario; si una lista simple
puede ser una flecha genérica, se prueba solo la lista de parámetros
de tipo y se comparte la lista de cobertura de valores. La presencia
de => confirma la flecha; una lista sin restricciones ni coma final
puede convertirse en agrupación bajo la aserción sin reanalizar valores.

El no-null postfijo no delimita una cadena opcional. Se mantiene
dentro de `ChainExpression` hasta que termina la cadena, o hasta
una especialización aislada/etiqueta que requiera delimitarla.
El emisor agrupa aserciones angulares/binarias y elimina ! sin
interrumpir cortocircuito ni perder receptores de llamadas.
Los destinos de asignación y delete se comprueban sobre la referencia
subyacente; no se ocultan destinos inválidos ni propiedades privadas.
Las agrupaciones evitan activar directivas al borrar aserciones.
`definite?: true` conserva la marca en declaradores/campos; no
genera una operación nueva en runtime.

`TsTypePredicate` almacena parámetro o this, indicador asserts y tipo
nullable. `TsReturnType` amplía el contrato de retornos con predicados;
`TsReturnTypeAnnotation` conserva el mismo discriminante
TsTypeAnnotation pero admite ese retorno ampliado. En anotaciones
ordinarias `TsTypeAnnotation` sigue admitiendo solo TsType. El
recorrido de profundidad incluye los tipos de predicados; validación
de cobertura y ámbitos visita los operandos ejecutables, no los
tipos de aserciones. No se resuelven ni comprueban predicados,
narrowing, asignación definida o contratos; se conservan los
diagnósticos sintácticos. El linker de valores no resuelve
referencias import() exclusivamente de tipo. Se verifican API,
CLI, Vite, LSP y paquetes instalados frente a TS 7.0.2 y Node.

### 2.25 Cláusulas de tipo (I.3.H)

Los nodos ESM existentes incorporan `typeOnly?: true` en cláusulas
import, export nombrado/star y specifiers. La ausencia conserva
exactamente el AST ECMAScript. El lookahead contextual distingue
`import type from "m"` (default de valor llamado type),
`{type as T}` (alias de valor), `{type as}` (tipo llamado as)
y `{type as as T}` (alias de tipo); export type seguido de
{ o * se distingue de un alias de tipo. Los rangos incluyen la
marca original y se conservan atributos.

El linker ignora cláusulas enteras marcadas, y en listas mixtas
omite únicamente los bindings y checks marcados. La validación
de ámbitos/exportaciones de valor aplica la misma política.
No crea una tabla de símbolos de tipo ni resuelve sus módulos.
El emisor omite cláusulas completas sin mappings ficticios y
conserva la barrera de directivas. Las listas inline vacías
mantienen la solicitud de módulo, conforme a verbatimModuleSyntax.
El mismo grafo ESM alimenta CLI/Vite/LSP; el build no emite
dependencias alcanzadas solo por cláusulas de tipo. MJS y perfil
nativo no cambian. Las restricciones semánticas (incluidos
conflictos de nombres de tipo) se posponen al binder/checker.

### 2.26 Declaraciones y modificadores (I.3.I)

El AST añade metadatos de modificadores y opcionalidad de miembros,
nodos separados para firmas de propiedad/método y declaraciones
ambientales de variable, función y clase. El parser emplea lookahead
contextual para preservar nombres de miembro ECMAScript y comprueba
restricciones sintácticas de modificadores; las firmas no contienen
inicializadores ni cuerpos de ejecución. Una anotación catch mantiene
su rango en el AST.

El emisor borra las declaraciones ambientales y firmas de clase antes
de emitir o registrar mappings; preserva la barrera de directivas.
El linker no añade bindings/exportaciones de declaraciones ambientales.
Los miembros concretos mantienen su semántica JS; la validación de
visibilidad, abstract, readonly, override y referencias de tipos es
responsabilidad futura del binder/checker. API, CLI, Vite y LSP
comparten este modelo. Las transformaciones con efecto de ejecución
(enum, namespaces, propiedades de parámetros) se difieren a entregas posteriores.

### 2.27 Sobrecargas y propiedades de constructor (I.3.J)

El AST distingue `TsFunctionOverloadDeclaration` y
`TsClassMethodOverload` de la implementación ECMAScript; contiene
los rangos originales, firmas de tipo y metadatos de exportación.
El parser especula únicamente sobre gramática de firmas (restaura
el scanner si hay cuerpo), verifica contigüidad de implementaciones
y preserva los nombres de miembros contextuales. La validación de
ámbitos de valores y el linker omiten las firmas; el emisor mantiene
la barrera de directivas al borrarlas y no registra privados ni
evalúa claves borradas.

Las propiedades de parámetros son metadatos `TsParameterProperty`,
con rango de modificadores separado del binding. En emisión ES2022
se generan campos propios sin inicializador antes de los campos
ordinarios y asignaciones mapeadas al binding. La posición se
determina por `constructorInitialization`: tras directivas en clase
base, tras super directo (también parentetizado o en try) en clase
derivada. El emisor no modifica el AST ni reevalúa defaults, claves
o super; conserva el ámbito de inserción mediante la lista concreta
de sentencias. Se rechazan formas de super cuya inserción no está
soportada; el chequeo de tipos, selección de sobrecargas, visibilidad
y compatibilidad de firmas se difiere. API/CLI/Vite/LSP y paquetes
instalados comparten parser y emisor. Referencia diferencial TS 7.0.2.

### 2.28 Enumeraciones (I.3.K)

El AST añade `TsEnumDeclaration` (nombre, miembros, export y ambient)
y `TsEnumMember` (clave, indicador calculado e inicializador original).
No hay mutación ni anotaciones de resolución en el AST. El parser
activa la planificación localizada desde la comprobación de ámbitos de
valores; `typescript-enums.ts` evalúa un subconjunto puro de constantes y
registra miembros anteriores, autonumeración, fusiones y referencias
sintácticas. Las referencias a nombres de miembros en cálculos se
identifican por nodo, no por sustitución de texto. Se distinguen const
sin anotación de bindings numéricos calculados, según TS 7.0.2.

El emisor vuelve a calcular el plan solo si debe emitir un enum, sin
caché ni dependencias de ejecución de TypeScript. Emite var en módulo,
let en ámbitos interiores, IIFE por declaración y asignación inversa
numérica; la primera declaración crea el binding/export y las fusiones
lo reutilizan. Cada miembro tiene mappings de origen y los cálculos se
evalúan una vez. Los enum ambient quedan fuera del grafo de valores y
del prólogo de directivas. API/CLI/Vite/LSP y paquetes comparten AST,
planificador y emisor. Referencia diferencial TS 7.0.2.

No es resolución de nombres general: la evaluación constante queda
limitada a la declaración y los bindings anteriores del mismo ámbito;
se diagnostican referencias ambiguas y cálculos con cambios de ámbito
no soportados. No se emite const enum sin resolución e inlining; su
tratamiento se aplaza al binder/checker. La fusión enum/namespace y la
asignabilidad semántica se difieren. ECMAScript estricto y perfil nativo
permanecen intactos.

### 2.29 Namespaces y módulos ambientales (I.3.L)

`TsNamespaceDeclaration` conserva la palabra contextual, nombre, indicadores
export/ambient y cuerpo (bloque o tramo punteado). `TsAmbientModuleDeclaration`
distingue nombre literal, global y declaración abreviada; los miembros
ambientales reutilizan los nodos de firmas y declaraciones existentes.
El parser aplica una gramática ambiental sin sentencias ejecutables y el
límite de profundidad existente; los cuerpos normales solo admiten namespace
en listas de nivel de módulo o namespace.

`typescript-namespaces.ts` planifica la reducción local en dos pasadas:
agrupa las declaraciones fusionadas y miembros de valor (incluidos
namespaces hijos compartidos); luego identifica por identidad de nodo
las referencias a propiedades vivas, respetando los bindings léxicos,
var, parámetros, claves y patrones. Los alias de IIFE evitan colisiones
con identificadores de origen. El AST es inmutable; el emisor puede
recalcular el plan en una copia estructural. No es un binder general:
no busca módulos, tipos ni símbolos ambientales. El validador de errores
tempranos mantiene la frontera de ámbito namespace y separa sus
exportaciones internas de los exports ESM del módulo.

El emisor crea var/export var a nivel de módulo, let en cuerpos de namespace,
un IIFE por declaración instanciada y propiedades del objeto compartido.
Los módulos ambientales y namespaces exclusivamente de tipo se eliminan
también del grafo de valores; no resuelven ni cargan módulos externos.
Se conserva el mapa de origen y se verifica la salida por reemisión,
comparación de ejecución con TS 7.0.2, API, CLI, Vite, LSP y paquetes.
Quedan pendientes la fusión con otros tipos de declaración, exportaciones
de patrones, enum entre cuerpos separados y la resolución semántica.
ECMAScript estricto y perfil nativo permanecen intactos.

### 2.30 Alias legacy y frontera ESM (I.3.M)

`TsImportEqualsDeclaration` conserva identificador, objetivo,
indicadores export/typeOnly/ambient y rangos. El objetivo es
`TsEntityNameReference` (segmentos de identificador) o
`TsExternalModuleReference` (literal require). `TsExportAssignment`
solo representa una asignación de exportación ambiental literal
a nombre simple o cualificado. No son llamadas ni exports ESM genéricos.

La comprobación localizada en `typescript-legacy-modules.ts` reutiliza
los grupos de namespace de I.3.L; indexa declaraciones directas,
miembros de valor, enum, aliases, fronteras y sombreado de var.
Solo comprueba que la forma de valor del objetivo es demostrable en
este AST, sin buscar módulos/ambientales ni hacer inferencia, comprobar
inicialización temporal o resolver tipos. Las cadenas de alias tienen
detección de ciclos y límite; los objetivos indeterminados fallan sin
inventar una emisión. Los aliases exportados dentro de namespace son
propiedades compartidas y se reconocen por identidad del nodo raíz;
los otros segmentos son propiedades, no referencias léxicas.

El emisor evalúa la entidad en posición original mediante var/export var
o asignación a propiedad del namespace. Los alias de tipo/ambientales y
export = ambiental no crean solicitudes ni bindings runtime; el linker
registra export import de valor como binding local. No se convierte
require a import ESM ni export = a export default: el contrato sigue
siendo JS ES2022 ESM portable. La comprobación de sintaxis restante y
las dependencias de binder/checker/targets/resolver/JSX se registran en
la hoja de ruta. Referencia diferencial TS 7.0.2 con verbatimModuleSyntax,
además de API, CLI, Vite, LSP y paquetes. El caso de referencia no
cualificada a un export de namespace fusionado preserva la propiedad
viva de CraftScript incluso donde TS 7.0.2 emite un identificador libre.

### 2.31 Infraestructura del binder compatible (I.4.A)

`src/binder/model.ts` define el contrato de `CompatibleBinding`:
tablas indexadas por ID de scope/símbolo, contribuciones de declaración
con rangos UTF-16 y espacios, cláusulas de export sin resolución y
diagnósticos. El ID se asigna en orden de recorrido y es local a la
unidad; no identifica símbolos entre módulos. Un símbolo agrupa
grafías iguales en la misma tabla, pero conserva los espacios de cada
declaración (p. ej., const + type). Clase/enum aportan valor y tipo, enum
también namespace; namespace de solo tipos aporta espacio namespace.
Los aliases importados anotan origen/objetivo y espacios candidatos.

`compatible-binder.ts` recorre el AST sin mutarlo ni ejecutar entradas.
Los mapas de identidad de nodo a ámbito/declaración son WeakMap privados;
el resultado serializable es una instantánea congelada con consultas
por identidad y tabla propia. Las declaraciones de uso no se resuelven.
Las propiedades, etiquetas y claves no son bindings léxicos; se conservan
los parámetros de firmas y las variables de mapped/infer. El binder
no construye todavía tablas de miembros de clase/interfaz.

El registro de ámbitos distingue padres léxicos, frontera var y tabla
compartida de miembros. Los parámetros tienen scope propio: var del
cuerpo comparte esa tabla si no hay expresiones de parámetro; con defaults
o claves calculadas hay frontera de var separada. Rest/patrones sin
expresiones no separan esa frontera. Los bloques static, catch,
for y switch tienen sus ámbitos correspondientes. Para declaraciones
namespace/enum fusionadas hay una tabla compartida por símbolo y un
cuerpo por declaración; sharedScopeId no es parentId. El padre de cada
cuerpo corresponde a su lugar de declaración, sin filtrar privados de
otro cuerpo. Los namespaces ambientales describen valores si se reconocen
declaraciones de valor; las declaraciones normales internas se exportan
implícitamente salvo imports sin export. Los módulos ambientales literales
y declare global tienen ámbitos aislados, sin aplicar ampliaciones ni
resolver miembros ambientales.

Una matriz conservadora registra conflictos inequívocos de contribuciones
con espacio solapado, permitiendo fusiones estructurales (interfaces,
sobrecargas, namespace/enum, etc.) en el AST ya permitido. Se omiten
conflictos que dependan de aliases o semántica de tipos; la comparación
de representantes por categoría evita coste cuadrático por repeticiones.
`BINDER_DUPLICATE_DECLARATION` amplía el contrato de diagnósticos con fase
Binder y previos; no lanza ni impide la emisión histórica. La API
`bindCompatibleSource`, `bindCompatibleProgram` y `bindSource` en el
compilador compatible, y CLI `check --symbols`, son opt-in y unitarias.
No enlazan módulos, no buscan referencias, ni alteran check/run/build,
Vite/LSP o el checker nativo. Próximo: resolución local de referencias
por espacios y ámbito usando estas tablas, con diagnóstico gradual.

### 2.32 Resolución local de referencias compatible (I.4.B)

`src/binder/reference-model.ts` define `CompatibleResolution`, una
extensión de las tablas I.4.A con referencias de usos y diagnósticos.
`compatible-resolver.ts` liga primero el programa, recorre los nodos
de uso mediante roles explícitos y registra los resultados en una tabla
lateral por identidad. Las declaraciones, nombres ordinarios de
propiedad, etiquetas y nombres remotos no generan referencias léxicas.
Los destinos desestructurados distinguen escritura de lecturas de claves,
receptores e inicializadores. Los usos de tipo cualificados registran
solo su raíz y conservan la ruta para un futuro resolver de miembros.

El lookup busca la tabla propia, después la tabla compartida de
namespace/enum, y continúa por padres léxicos. Un nombre en otro espacio
no oculta un nombre válido exterior; los índices de contribuciones
conservan la separación valor/tipo/namespace. Los predicados seleccionan
parámetros de su firma. El patrón extends de un condicional no expone
las declaraciones infer de su rama verdadera. Los alias se conservan
como candidatos, incluso consultas exclusivamente estáticas de aliases
type-only; no se confunde una consulta con ejecución.

El resultado y sus colecciones son inmutables, y los IDs son unitarios y
deterministas. `strictLocal` es un modo de mundo cerrado; sin él se
registran nombres no ligados (incluidos posibles globales) sin declarar
que el programa es inválido. El resolver no busca módulos ni interpreta
tipos; no comprueba inicialización, restricciones, accesibilidad,
asignabilidad o legalidad completa de predicados. No modifica el AST,
emisor, linker ni checker nativo. API y CLI --references son opt-in;
check --symbols sigue devolviendo solamente declaraciones.


### 2.33 Miembros cualificados y alias locales compatibles (I.4.C)

`compatible-qualified.ts` ejecuta la segunda pasada después de ordenar
las referencias léxicas por origen. Conserva los IDs de raíz y añade
`ReferenceTarget`, `ReferenceSegment` y `AliasResolution`, inmutables
y consultables por identidad. Las rutas estáticas de puntos (incluidas
lecturas/escrituras y claves estáticas de firmas) no convierten sus
nombres de propiedad en usos léxicos separados. Las claves calculadas,
receptores no nominales y propiedades privadas JS mantienen el recorrido
ordinario.

La búsqueda de miembros utiliza un índice por símbolo propietario de
las tablas namespace-exports/enum-members y de los nombres privados
de cuerpos namespace. No asciende por padres, no selecciona
arbitrariamente entre tablas/contribuciones ambiguas y verifica el
espacio de cada segmento. El destino terminal conserva únicamente
las contribuciones compatibles. Los namespaces ambientales con import =
exportado no type-only presentan un lado de valor; se verifica por
separado el espacio real de ese miembro alias. Las clases/funciones
fusionadas no ofrecen información completa de propiedades ordinarias.

Los alias internos reutilizan sus referencias léxicas registradas en
la primera pasada. Un DFS iterativo con pila explícita, memoización
por declaración y detección de dependencias activas resuelve cadenas
sin recursión proporcional a su longitud. Solo los participantes de
un ciclo reciben diagnóstico de ciclo; los dependientes conservan el
estado sin inventar destinos. Se distinguen alias de tipo, miembros
privados, ausentes, ambiguos, ordinarios y módulos externos diferidos.
Los diagnósticos de mundo cerrado apuntan al rango del segmento que
falla, sin duplicar errores que se originan en otro alias.

La API no consulta el host ni el linker, no modifica AST, emisión,
Vite, LSP ni la comprobación histórica. El modelo no representa
propiedades de tipos/instancias, evaluación de índices, ampliaciones
globales/externas ni destinos interarchivo; I.4.D preparará el enlace
semántico ESM local utilizando IDs por unidad, no IDs globales
inventados.


### 2.34 Enlace semántico del grafo local (I.4.D)

`semantic-graph.ts` carga módulos con una cola iterativa, una sola
lectura/parseo por unidad, overrides y las mismas fronteras de
identidad/perfil de I.2. Añade solicitudes exclusivamente de tipo sin
modificar el linker de ejecución; registra diagnósticos de archivos
locales ausentes y no consulta paquetes delegados. Los exports de
declaraciones se obtienen de contribuciones del binder de ámbito
módulo; las cláusulas explícitas y star se registran por separado.

`semantic-exports.ts` resuelve nombres de exportación siguiendo aristas
nominales y star. Los estados de búsqueda incluyen la selección de
contribuciones, la unidad y la restricción type-only. Reúne destinos
antes de elegir, fusiona caminos a una misma identidad (incluidas las
contribuciones de valor no restringidas), deja en suspenso stars
externos y distingue namespace exports por origen. La búsqueda y
detección de componentes fuertemente conexos son iterativas; una
arista nominal dentro de un componente sin destino concreto
distingue ciclos de bindings de stars cíclicos inocuos.

`compatible-project.ts` integra las referencias locales I.4.C con
destinos de importaciones y módulos namespace, resolviendo cada
prefijo antes del siguiente miembro para no desambiguar un prefijo
incorrectamente. `pathRanges` conserva la posición hasta los segmentos
no visitados por el resolver unitario. El resultado distingue
espacios reales, contribuciones de valor accesibles y la restricción
type-only consultable por typeof. `semantic-model.ts` proporciona
contratos serializables y consultas inmutables de tablas por unidad;
el AST público sigue siendo el del parser.

Los diagnósticos nominales de import/reexport se acumulan sin emitir
ni evaluar. Las propiedades ordinarias, las rutas legacy cualificadas
dependientes de otros módulos aún no soportadas, el resolver externo,
las ampliaciones y el checker permanecen pendientes. No se confunde
identidad semántica con identidad de binding/runtime de un alias
legacy ni se certifica su disponibilidad de ejecución.


### 2.35 Modelo semántico de tipos (I.4.E)

`checker/compatible-type-model.ts` define un contrato independiente del
checker nativo. `compatible-types.ts` interna keywords, literales y
razones de diferimiento, normaliza -0 y serializa bigint como decimal
sin pérdida de precisión. La asignabilidad base es ternaria y estricta
respecto de null/undefined; un diferido no es any. Los IDs solo son
válidos dentro de la tabla del análisis.

`compatible-type-checker.ts` consume el grafo I.4.D y registra todas las
declaraciones por identidad de símbolo y contribución antes de evaluar.
Cada dependencia de tipo/inicializador simple se memoiza, con pila
explícita de tareas para ciclos y cadenas largas sin recursión de
resolución. Los hechos de nodos se guardan por identidad, y los de
símbolos por unidad/espacio. Una referencia de miembro solo utiliza el
destino de la ruta completa, nunca atribuye el tipo del miembro a su raíz
o prefijo. Los alias genéricos, múltiples contribuciones no conciliadas,
operaciones/estructuras no implementadas y ciclos conservan razón
deferred. No se modifican los AST ni se ejecutan expresiones.

Los literales frescos tienen un flag de ensanchamiento; los tipos de
anotaciones y aserciones literales son no frescos. Las lecturas de
bindings cuyo tipo puede cambiar por narrowing conservan flowSensitive;
la inferencia que depende de esos hechos y las consultas typeof no
estables se difieren. Solo se diagnostican relaciones demostrables por
la tabla en inicializadores anotados simples, asignaciones locales
simples y satisfies; no se validan aún retorno, aserción, contexto,
estructura, operadores ni flujo. Se conservan diagnósticos previos del
grafo y rangos UTF-16. La API y CLI --types son opt-in; no se cambia
el checker nativo ni el pipeline compatible de ejecución, Vite o LSP.


### 2.36 Tipos compuestos/estructurales base (I.4.F)

La tabla semántica incorpora alternativas canónicas, arrays, tuplas y
registros inmutables. Las uniones se aplanan y simplifican; las
intersecciones reducen incompatibilidades primitivas y distribuyen
productos pequeños (hasta 64 combinaciones/factores), conservando formas
no reducibles. Las relaciones son ternarias con caché local, presupuesto
de 20000 pares y profundidad 128, sin mutar el interner cerrado.
La representación de diagnósticos limita profundidad y expansión.

El evaluador de I.4.E pasa de dependencias unarias a tareas de aridad
arbitraria con pila explícita. El registro previo de declaraciones
permite referencias adelantadas, entre módulos y ciclos sin recursión
de resolución; un hijo desconocido propaga su razón de diferimiento.
No se inventan tipos recursivos ni se confunden con any. Interfaces
no genéricas con herencia simple de propiedades se proyectan al
registro canónico; contribuciones múltiples o conflictos no conciliados
quedan pendientes. Las intersecciones de registros se comparan por
la unión de sus propiedades cuando los tipos solapados coinciden.

Se distinguen hechos de expresiones inferidos de las formas de comprobación
de literales cerrados. Un array sin contexto se infiere con el elemento
ensanchado; para un destino conocido su forma literal se compara como
tupla de longitud fija. as const aplica literalidad y readonly a la
forma no contextual; las comprobaciones directas de literales respetan
la contextualización mutable de TS 7. Las lecturas estáticas de
propiedad/índice/length no atribuyen el tipo del destino a la raíz
léxica; mantienen la sensibilidad al flujo del receptor.
La asignabilidad estructural es inicial, no un checker de programas
completo: se difieren miembros de librerías, genéricos, firmas,
recursive/merged types, destructuring/spreads, distribución de
discriminantes no demostrable, control de flujo y excess properties.
Continúa opt-in mediante checkTypesProject y --types.


### 2.37 Firmas no genéricas y llamadas/retornos base (I.4.G)

El interner añade `function` y `constructor`: lista inmutable de
parámetros (tipo, opcionalidad y rest), resultado e indicadores
method/abstract. Los nombres de parámetros no afectan a la identidad.
Los registros pueden incluir una firma de llamada y otra de construcción;
los métodos se representan por propiedades de tipo función con la
excepción de bivarianza de los métodos. Las extensiones de interfaces
conservan ambas firmas; conflictos de firmas se difieren.

Las tareas del grafo resuelven funciones ordinarias, flechas, expresiones
y declaraciones ambiente, con anotaciones o inferencia acotada del
retorno (cuerpo vacío o retorno único conocido, incluido parámetro propio
directo sin defaults). Los literales conservan su forma contextual
durante la comparación. Contravarianza inicial de parámetros y
covarianza del resultado; los métodos admiten bivarianza, las firmas new son estrictas,
y un destino de función void puede ignorar el resultado. La relación
no muta la tabla y los cruces complejos de opcionalidad/rest se difieren.

Las llamadas/new sin spread ni tipo genérico reciben el retorno de su única
firma conocida y comprueban aridad y argumentos, incluyendo rest de array.
Los diagnósticos de tipo distinguen argument, return y parameter-default;
los de llamada distinguen aridad, tipo de firma y construcción abstracta.
Cada retorno se asocia a su función léxica, no a una función externa.
No se comprueba que todos los caminos retornen; los usos dependientes de
flujo, firmas múltiples/genéricas, this, predicados, async/generadores,
rest de tupla, cadenas opcionales y constructores de clases se difieren.
La aridad y el destino requieren tipos conocidos. No se diagnostican
miembros ausentes ni firmas externas no resueltas. Check, build, run,
Vite y LSP mantienen el comportamiento histórico; acceso opt-in
mediante checkTypesProject y check --types.


### 2.38 Instancia y constructor de clases (I.4.H)

Cada declaración de clase tiene dos caras inmutables: class-instance
para el espacio de tipo y class-constructor para el valor. La identidad
classId incluye archivo y posición de declaración, independiente del
nombre o de la forma; constructSignatureId enlaza con la firma no
genérica de I.4.G y su retorno con la instancia. El grafo de tareas
registra dependencias separadas por declaración y espacio. Se conservan
los campos, métodos, propiedades de parámetro, miembros estáticos,
modificadores de visibilidad, readonly, abstract y override. El tipo
de un miembro no conocido continúa diferido, sin inventar any.
La identidad nominal de private/protected/#private se conserva en las
herencias; los #privados homónimos de clases distintas son independientes.

La herencia de clases locales o ambiente no genéricas con base resuelta
proyecta ambas caras y hereda el constructor cuando no hay uno explícito.
Una clase pública sigue siendo estructural; para miembros no públicos
se comprueba el origen de declaración o la descendencia protegida.
Una firma new explícita mantiene contravarianza; la relación contra
una declaración de constructor permite la excepción bivariante de TS.
La forma pública del constructor incluye prototype, que no se exige
a una firma constructora estructural si ya se conoce su retorno.

Se comprueban inicializadores anotados, argumentos de new, construcción
abstracta y de constructores no públicos fuera de clase, implements,
compatibilidad base de la instancia y sobrescrituras estáticas públicas,
override sin miembro base conocido y miembros abstractos pendientes.
Las lecturas this en métodos/campos y flechas léxicas usan la cara
correspondiente; el acceso y la escritura externos simples a miembros
de clase comprueban visibilidad, readonly y asignabilidad. El acceso
por corchetes de clave literal conserva la excepción de TS para
private/protected. No se diagnostican miembros ausentes de prototipos.

Límites: genéricos, accessors, claves calculadas dinámicas, sobrecargas,
firmas o miembros recursivos, inferencia de retornos dependiente de this,
this polimórfico, super, comprobación completa de acceso interno,
inicialización definida, conflictos privados de herencia, reglas
contextuales/flujo y fusión de declaraciones se difieren. El análisis
no activa el checker histórico de check, build, run, Vite ni LSP.


### 2.39 Auditoría de integración I.4 (I.4.I)

El contrato público sigue siendo un grafo semántico más una tabla cerrada
de tipos e información por módulo/identidad de AST. La consulta de
asignabilidad rechaza identidades inválidas sin mutar el análisis.
Se verifica la paridad de la proyección JSON de check --types con la API,
incluido el orden de diagnósticos y strict-local, la separación de
dependencias de tipo, los snapshots y las caras de clase.

La comprobación de tipos débiles usa la forma completa de intersecciones
de registros compatibles, considera firmas del origen y miembros
nominales, y no confunde miembros privados con opcionales públicos
ausentes. No se fabrican tipos para Object/Function: una propiedad
implícita de prototipo o un override de ese miembro queda diferido
en vez de concluir ausencia. Las lecturas de miembros estáticos
potencialmente refinados conservan la sensibilidad al flujo ante
escrituras, ramas o predicados de aserción. El CFG no se adelanta.

El corpus se conserva en tests/ecmascript-compatible-type-audit.test.ts,
con 4225 relaciones contra TS 7.0.2 y pruebas de invariantes/diagnósticos.
Los resultados y límites están en compatibility/AUDIT-I4I.md.
npm run audit:types ejecuta el bloque I.4. No se altera la línea base I.0
ni se activa el checker en check, build, run, Vite o LSP.


### 2.40 Infraestructura de flujo (I.5.A)

compatible-flow.ts construye grafos estructurados por propietario léxico
antes de evaluar tareas de tipos. Las restricciones se ligan por ID de
símbolo y se asocian a cada uso por identidad AST. Los joins retienen
solo las restricciones comunes a caminos continuantes; return/throw
conectan a la salida. Los límites de profundidad y construcciones opacas
evitan inventar flujo. Una barrera en un camino impide reactivar guardas
a partir del tipo declarado después de una escritura o evaluación opaca;
las inicializaciones anotadas compuestas se difieren. La tabla canónica
refina alternativas primitivas
en la evaluación de lecturas, conservando el tipo declarado del símbolo
y el contrato ternario de asignabilidad. Los casos no resueltos mantienen
los hechos sensibles al flujo. No se integra en el pipeline histórico.

### 2.41 Caminos compuestos y discriminantes (I.5.B)

El estado de cada arista es una disyunción de conjunciones ordenadas
de restricciones léxicas, acotada a 32 caminos y 64 guardas por camino.
Los joins deduplican caminos y se proyectan por símbolo sobre los usos
del AST. Los operadores de cortocircuito y ternarios crean aristas hacia
el operando evaluado, y las pruebas de coalescencia tienen arista true
para null/undefined y false para el resto. Una escritura literal
reemplaza las restricciones del binding por la selección de alternativas
del contrato; una escritura desconocida mantiene la barrera.

Las guardas de discriminante solo se proyectan cuando todas las
alternativas son registros con una etiqueta obligatoria de literal
único. La comprobación de propiedades arbitrarias, efectos de getters,
alias y correlación general no se certifica. La evaluación de tipos
internados no crea never para una colección de caminos contradictorios
ni reactiva estados opacos. Los ternarios con brazos conocidos se
comprueban contextualizadamente y se infieren cuando el ensanchamiento
es representable. Las demás expresiones conservan su diferimiento.

### 2.42 Bucles y selección múltiple (I.5.C)

El constructor estructurado mantiene una pila de destinos de control
para break/continue y etiquetas, independiente del propietario léxico.
Cada loop combina la entrada y las aristas de vuelta hasta estabilizar
las restricciones. Las pasadas especulativas restauran los bloques,
aristas, saltos externos y el estado de completitud, y no publican
hechos por AST. Tras converger, se construye el grafo y los usos una
sola vez con el estado del encabezado; si vence el presupuesto, se
usa estado opaco. Los límites son ocho pasadas, 4096 pasos de
simulación por propietario y los límites disyuntivos de I.5.B.
El informe inmutable loops distingue converged/deferred y la causa.

El switch separa dispatch secuencial de ejecución de los cuerpos:
default recibe los caminos no seleccionados; cada caso combina su
arista directa y el fallthrough anterior. Break termina en la salida
del switch; continue busca el loop léxico correspondiente. Los casos
dinámicos o discriminantes no representables no generan refinamientos.
For-in/of se representa estructuralmente con protocolo opaco.
Un bloque opaco puede saltar fuera de su constructo, por lo que su
arista incierta invalida los destinos de control activos. Las
excepciones y finally todavía no se modelan. Las decisiones siguen
restringidas al checker compatible optativo.

### 2.43 Regiones excepcionales y completaciones pendientes (I.5.D)

El constructor mantiene una pila independiente de regiones try,
capturas y finalizadores. La profundidad de la pila de destinos de
control determina si un salto cruza una región o permanece en un bucle
interno. Throw busca el catch activo antes de finalizar la región;
return o un salto exterior se conserva como completación pendiente.
Las operaciones con efectos en regiones protegidas añaden una arista
exception de estado opaco. La captura introduce un binding fresco
unknown/any sin recuperar hipótesis sobre bindings exteriores.

Finally se evalúa por grupos de completación (normal, return, throw,
break/continue y destino). La salida normal de cada copia reanuda
su completación pendiente; una salida abrupta nueva la reemplaza.
El mismo uso AST combina estados de todas las copias. Se limita la
expansión a 64 copias por propietario; las posteriores se representan
como opacas y anulan hechos que no son comunes. Las pasadas de bucles
revocan también las capturas y completaciones especulativas.
No se certifican efectos runtime generales, tipos del valor lanzado,
destructuración de catch ni la totalidad de excepciones implícitas.

### 2.44 Contratos de predicado y guardas avanzadas (I.5.E)

El nodo de firma contiene metadatos inmutables e internados del
predicado (clase, índice de parámetro y tipo refinado si existe).
Las dependencias del tipo y la relación de asignabilidad se
resuelven antes de habilitar una prueba. La compatibilidad entre
firmas con predicado como destino permanece diferida salvo identidad.

El CFG obtiene contratos mediante referencias léxicas enlazadas,
incluidos alias ESM, para funciones declaradas inequívocas y clases
no genéricas. Una prueba con efecto evalúa operandos y registra
la posible excepción; limita el estado posterior al binding objetivo
sin reactivar hipótesis de otros bindings tras la barrera. Las
afirmaciones se aplican solo en sentencias de llamada directa y
continuación normal. Las capturas mutables, firmas indirectas y
contratos no resolubles no certifican tipos. La prueba instanceof
usa la jerarquía conocida; las relaciones estructurales ambiguas
se difieren. In reconoce registros con claves literales y conserva
propiedades opcionales en ambas ramas; no sintetiza intersecciones
con propiedades desconocidas ni determina efectos de prototipos.

### 2.45 Parámetros de tipo y plantillas genéricas (I.5.F)

El DAG incorpora los nodos inmutables type-parameter (identidad
filePath/rango, restricción y default) y generic (categoría
type/signature, parámetros y cuerpo). Todas las aristas apuntan a
tipos anteriores. Las referencias enlazadas del binder resuelven
los parámetros por declaración, incluidos shadowing y alias ESM.
El cuerpo se evalúa simbólicamente en el grafo de tareas existente.

Una aplicación liga argumentos explícitos o defaults de izquierda a
derecha, sustituye restricciones previas y comprueba su relación
ternaria. Si es no, registra el argumento incompatible; si es
indecidible, difiere. La aridad de una plantilla conocida tiene
diagnóstico COMPATIBLE_TYPE_ARGUMENT_ARITY. La sustitución de DAG
es memoizada, acotada a 128 niveles y 4096 nodos por recorrido;
las plantillas admiten hasta 64 parámetros. Se reutilizan los
interners de estructuras y firmas, sin mutar el grafo original.

No se expanden plantillas anidadas en la sustitución ni caras de
clase, no se infieren argumentos de llamadas ni se certifican la
varianza polimórfica, restricciones complejas, cuerpos genéricos
completos, genéricos recursivos, constructores o const/in/out.
Los casos no decidibles retienen el contrato diferido.

### 2.46 Inferencia genérica inicial por evidencia (I.5.G)

El grafo de tareas admite una continuación dependiente del resultado:
primero se resuelve el callee; solo si es una plantilla de firma
conocida se añaden tareas para los argumentos. La pila conserva el
conjunto de tareas activas para detectar ciclos también en esta
segunda etapa. Las llamadas ordinarias no evalúan nuevos argumentos
para calcular su tipo de retorno.

La inferencia covariante acotada reúne evidencia por ID de parámetro.
Usa tipos ordinarios, posiciones de tuplas literales y evidencia
literal contextual para restricciones primitivas. Candidatos
homogéneos se canonizan; los literales frescos se ensanchan según
su posición de retorno y restricción. Los no frescos permanecen
exactos. Se sustituye la cota usando los parámetros anteriores,
con fallback a la cota cuando una incompatibilidad es decidible.
La firma especializada se comprueba por la ruta de argumentos y
aridad existente. La tabla permanece inmutable al publicarse.

Las inferencias independientes cuyo resultado pueda cambiar por
contexto no se usan para rechazar una asignación contextual.
No se resuelve inferencia contextual general, selección entre
candidatos heterogéneos, contravarianza, callbacks, uniones de
patrones, clases, predicados genéricos o spreads. Los presupuestos
de colección son 256 argumentos, 128 niveles y 4096 pasos.

### 2.47 Familias de sobrecargas y selección inicial (I.5.H)

El DAG incorpora overload, con categoría function/constructor,
IDs de firmas ordenados y prioridad literal sintáctica paralela.
Se agrupan contribuciones de la misma identidad léxica, firmas
estructurales o métodos/constructores inequívocos. Se excluye la
implementación; los nodos de firmas no se mutan. Los slots de
llamada/construcción de objetos y clases pueden señalar una familia.
Al heredar constructores se vuelven a internar sus firmas con
el ID de instancia derivado y se preserva el orden/prioridad.

El continuador de llamada reúne hechos contextuales de argumentos
y prueba aridad y asignabilidad ternaria por firma. Primero evalúa
literales directos, incluido null, después el orden declarado.
No anticipa una firma posterior ante evidencia indecidible;
formas estructurales con varios retornos posibles se difieren.
Solo si todas las firmas son incompatibles se emite
COMPATIBLE_NO_MATCHING_OVERLOAD en el rango de la llamada.
La selección respeta barreras de flujo y los controles de
construcción abstracta/accesibilidad. La asignabilidad polimórfica,
comprobación de implementación, fusión de familias independientes
e inferencia contextual general no se certifican todavía.

### 2.48 Inferencia contextual inicial (I.5.I)

Se incorpora una tarea de destino esperado por nodo de expresión,
memoizada por identidad AST en el grafo existente. Su origen se
obtiene del padre y su posición, no de un nombre ni de una firma
elegida por los propios argumentos. Las anotaciones, asignaciones
léxicas locales, contratos de argumentos y retornos, slots de
propiedades y posiciones de arrays/tuplas propagan un único tipo.
Paréntesis y brazos condicionales heredan el destino. Las llamadas
genéricas con tipos explícitos reutilizan la especialización; los
candidatos de inferencia y overload permanecen sin contextualizar.

Los parámetros simples de funciones de expresión obtienen el
contrato posicional, con undefined para opcionales y el elemento
de rest de array del destino. La tarea de declaración y la firma
usan el mismo plan de parámetros; la identidad léxica y la
sensibilidad al flujo se conservan. Se infieren retornos directos
y lecturas de miembros declarados de un parámetro propio en un
cuerpo de retorno único. El resultado de satisfies de una función
se obtiene de su expresión real; los literales de retorno respetan
el destino contextual, y los retornos de literales estructurales
cuyo widening no se modela se difieren. El modo de comprobación
conserva su forma estructural contextual anterior.

Las tareas pasan por el evaluador iterativo y su detección de
ciclos; no se mutan AST, binder, firmas ni candidatos. No se
fusionan destinos de uniones de firmas o sobrecargas, ni se
infiere async/generadores, patrones complejos o especialización
genérica dependiente de callbacks. Las relaciones ternarias y
los diagnósticos de I.4 mantienen el aislamiento optativo.

### 2.49 Operadores keyof y acceso indexado inicial (I.5.J)

El modelo de propiedades conserva numericKey únicamente cuando la
clave sintáctica es numérica (también en claves literales calculadas
de tipo). El nombre runtime sigue siendo string para la asignabilidad
estructural y el acceso por índice. El interner distingue propiedades
numéricas y strings homónimos; sustitución, herencia e interfaces
conservan la información o difieren las colisiones ambiguas.

El evaluador de tipos de AST conecta TsTypeOperator/keyof y
TsIndexedAccessType con operaciones acotadas del DAG. Keyof reúne
literales de claves propias/públicas, intersecta conjuntos de uniones
por identidad y reúne claves de intersecciones compatibles. No
proyecta keyof de arrays/primitivos sin la biblioteca. T[K] distribuye
sobre claves y objetos de unión, consulta formas cerradas y agrega
undefined a lecturas opcionales; arrays, tuplas y length usan contratos
específicos, incluso readonly. Las clases conservan la distinción
entre visibilidad de keyof y acceso estático por tipo, incluido
prototype en la cara del constructor.

Un acceso devolviendo invalid genera COMPATIBLE_INVALID_TYPE_INDEX
sobre el rango del índice, con los IDs del objeto y la clave.
Formas no modeladas, presupuestos agotados y operadores dependientes
de parámetros genéricos se difieren. El cálculo usa memoización
local, profundidad 128, 256 miembros por forma y presupuesto 4096;
no modifica las relaciones ternarias ni el grafo después de cerrarlo.
La consulta de tipo de const literal se amplía solo para el mismo
cuerpo, declaración anterior y ausencia de ramas, escrituras/asserts.
La emisión y los diagnósticos históricos no cambian.

### 2.50 Operadores dependientes de genéricos (I.5.K)

El DAG añade keyof (operandTypeId) y indexed-access
(objectTypeId/indexTypeId), inmutables e internados por IDs.
Si un operador puede resolverse como en I.5.J, devuelve el tipo
concreto habitual. Si depende de parámetros léxicos, conserva su
identidad simbólica. El acceso indexado solo crea ese nodo cuando
el contrato prueba validez por keyof, identidad de una restricción
o un acceso disponible en una cota. Las cotas de proyecciones simples
pueden probar accesos encadenados; nunca sustituyen la instancia.

La sustitución recorre las aristas de los operadores con las
identidades de parámetros ya existentes y vuelve a evaluarlos.
Las restricciones y defaults dependientes pasan por la misma
especialización de izquierda a derecha, incluida la composición
en plantillas exteriores. Keyof simbólico es compatible con el
dominio completo string | number | symbol, pero no se presume
un subconjunto concreto ni se decide una relación entre operadores
distintos. La igualdad canónica, las aristas previas, el flujo y
la clausura inmutable del grafo se comprueban automáticamente.

El recolector de argumentos reconoce la dependencia del retorno:
K extends keyof T se especializa con evidencia directa; una posición
keyof T se comprueba solo tras disponer de candidatos independientes
para todos los parámetros. No se infieren candidatos en sentido
inverso desde T[K], ni se supone seguridad contextual de un retorno
dependiente. La validez genérica no demostrada sigue diferida sin
falsos diagnósticos; las incompatibilidades concretas de restricciones
conservan COMPATIBLE_TYPE_NOT_ASSIGNABLE. Se conservan los presupuestos
de sustitución y operadores, con búsqueda de cotas acotada a 64 niveles
y 256 pasos. Sin cambios en emisión ni en el checker histórico.

### 2.51 Tipos mapeados iniciales (I.5.L)

El binder registra el parámetro local del mapa; el checker conserva
un nodo mapped con aristas a la identidad del parámetro, dominio,
valor y origen opcional de modificadores. El dominio se resuelve
antes de ligar la variable local. Un origen keyof o cota dependiente
de un parámetro (Pick) permite preservar readonly y optional.
La especialización reevalúa el dominio, proyecta las claves
literales y sustituye el valor por clave con un presupuesto
compartido de 4096 pasos y 128 niveles, hasta 256 propiedades.
Las identidades numéricas se conservan; una colisión se difiere.
El reenvío de plantillas liga el parámetro local a la nueva cota,
sin mutar el DAG ni capturar nombres. Si eliminar undefined depende
de otra variable, el mapa espera su especialización.

Los mapas cerrados son objetos canónicos; las relaciones de mapas
no resueltos siguen siendo ternarias y el flujo no presume su forma.
Se diferencian modificadores preserve/add/remove, con semántica
strict sin exactOptionalPropertyTypes. No se resuelven dominios
abiertos, remapeos as o formas homomórficas especiales ni inferencia
inversa. El contrato readonly no introduce diagnósticos de escritura
nuevos. El oráculo TS 7.0.2, la clausura del grafo y las comprobaciones
del CLI instalado cubren los casos iniciales. Sin cambio en emisión.

### 2.52 Remapeo y filtrado de claves (I.5.M)

El nodo mapped incorpora una arista opcional nameTypeId. La
especialización sustituye primero la clave original en esta
expresión: never filtra, un literal renombra y una unión finita
duplica. El valor se calcula con la clave original, no con el
nombre de destino. Las colisiones homogéneas unen valores;
las diferencias de identidad numérica/textual y modificadores
se difieren para no resolver prioridades ambiguas.

Los nodos template-literal y key-conditional conservan las
expresiones dependientes con aristas previas e inmutables. Las
plantillas expanden productos cartesianos finitos; los condicionales
iniciales comparan dominios primitivos decidibles y distribuyen
parámetros léxicos por miembro, ligando también sus ramas y cotas.
Se reutiliza el presupuesto de sustitución (4096 pasos, 128 niveles)
y se acotan claves y combinaciones a 256, con longitud máxima de
4096 caracteres por plantilla expandida. Los patrones abiertos,
condiciones estructurales, infer y los casos ambiguos siguen
diferidos. El flujo y la inferencia no presuponen una forma
concreta para nodos pendientes. Se contrasta con TS 7.0.2 y no
se cambia el emitter ni el checker histórico.

### 2.53 Condicionales, infer y plantillas avanzadas (I.5.N)

Se conserva el nodo key-conditional y se añade una lista inmutable
de ligaduras infer con identidad y cota. El binder ya limita la
visibilidad a la rama verdadera; el checker registra las declaraciones
y especializa las cotas sin capturar parámetros de otros ámbitos.
El comparador ternario decide los condicionales no dependientes y
el matcher acotado extrae candidatos de patrones de arrays, tuplas
fijas, registros requeridos, firmas simples y una captura de texto.
Solo se selecciona una rama con evidencia; el resultado verdadero se
sustituye con los candidatos capturados. Los patrones ambiguos,
sobrecargas y rest no representables no se aproximan.

Template-literal admite patrones abiertos de un segmento string;
la relación con literales comprueba prefijo, sufijo y longitud sin
mutar la tabla cerrada. Se añade string-intrinsic para transformaciones
dependientes finitas de mayúsculas/minúsculas y capitalización;
la resolución local prevalece sobre el intrínseco. Se mantiene la
especialización acotada (4096 pasos y 128 niveles, hasta 64 capturas
y 256 alternativas). No se introduce un sistema general de patrones
abiertos ni se modifican la emisión ni el checker histórico.

### 2.54 Recursión guardada, clases genéricas e inferencia (I.5.O)

Los nodos inmutables recursive y recursive-ref comparten identidad de
declaración léxica y argumentos. La referencia simbólica evita aristas
hacia el futuro en el DAG; el registro interno permite desplegar una
capa en consultas de asignabilidad, formas y accesos indexados. Los
pares activos se interpretan coinductivamente tras la guarda, con
presupuesto y sin reutilizar resultados que dependan de una hipótesis
cíclica. Se excluye la recursión mutua, no guardada y no regular.

Las caras de clase conservan identidad nominal y argumentos; la
sustitución especializa miembros, firmas constructoras y bases con
identidades internadas. Las plantillas se ligan léxicamente y el
constructor permite inferir parámetros a partir de argumentos.
La inferencia incorpora argumentos de instancias de la misma clase
y retornos de firmas simples cuando los parámetros son compatibles
sin inferencia contravariante. El flujo opaco y destinos contextuales
no certificados siguen difiriéndose. La emisión no cambia.

### 2.55 Targets y resultados de expresiones primitivas (I.5.P)

El destino opcional EcmaTarget se valida en configuración y API.
Los adaptadores CLI, Vite y editor comparten la selección; el config
automático exige coherencia del target entre módulos CSC, y el
explícito gobierna el grafo. Con destino explícito el check histórico
comprueba en memoria la disponibilidad de transformaciones sin
activar el checker optativo. Build aplica nuevamente el mismo destino
al reubicar specifiers; los mapas se generan sobre el código final.
Sin destino explícito se mantiene el contrato histórico.

El emisor ES2020 elimina separadores numéricos en tokens y transforma
asignaciones lógicas de identificadores léxicos inequívocos usando
el resolver local (no receptores repetidos ni sustitución textual).
Un contador de profundidad de función distingue await superior de
await local. Las construcciones posteriores conocidas sin downlevel
seguro producen Codegen con ubicación original; campos, parámetros
de propiedad y privados conservan semántica ES2022. No se modifica
el AST ni se introducen helpers, polyfills o resolución externa.

El checker añade familias primitivas homogéneas para calcular el
tipo de resultado de operaciones aritméticas/bit a bit (sin evaluar
el valor), concatenación, comparación y unary numérico ampliado;
satisfies escalar conserva el hecho del literal y comprueba su
contrato. Las formas ambiguas continúan diferidas. La inferencia
no pretende validar todos los operandos de JS o TS.

### 2.56 Auditoría de cierre del bloque I.5 (I.5.Q)

La matriz de I.4.I se conserva; se añade un corpus de 44 tipos
especializados y 1936 relaciones ordenadas, contrastadas con
TypeScript 7.0.2. El contrato de cierre exige un modelo inmutable
con IDs/aristas cerrados, ligaduras infer y recursivas coherentes,
especializaciones canónicas, referencias y diagnósticos de origen
y repetibilidad entre API, CLI y grafo semántico.

El ejemplo integrado separa módulos de tipo y ejecución: tres
semánticos y dos emitidos. Se comprueba que el checker optativo
no bloquea el pipeline histórico, mientras los límites explícitos
de target producen diagnóstico Codegen. Los mapas V3 se validan
con errores reales de Node tras downlevel. El verificador local
prueba el tarball instalado y el LSP extraído del VSIX, sin
dependencias de ejecución de TypeScript ni publicación automática.
Las fronteras pendientes se registran en compatibility/AUDIT-I5Q.md.

## 3. Estructura del Repositorio

```text
craftscript/
├── ARQUITECTURA.md        # Documentación viva del proyecto
├── package.json
├── tsconfig.json
├── examples/              # Scripts de prueba en .csc
├── tests/                 # Tests automatizados (node:test)
├── vscode-craftscript/    # Extensión de resaltado de sintaxis para VS Code
├── dist/                  # Salida generada (JS transpilado + .js.map)
├── build/                 # Compilador craftc compilado
└── src/
    ├── cli.ts             # Punto de entrada CLI (craftc run archivo.csc)
    ├── index.ts           # Punto de entrada público ESM y tipos
    ├── vite.ts            # Adaptador experimental craftscript/vite
    ├── compiler.ts        # API, selección de perfil y grafo por compilación
    ├── compiler/
    │   ├── scan.ts        # API de análisis léxico por perfil
    │   ├── contextual-scanner.ts # Objetivos léxicos y checkpoints
    │   ├── host.ts        # Contrato de lectura de fuentes y host Node
    │   ├── config.ts      # Descubrimiento y validación de configuración
    │   ├── diagnostics.ts # Diagnóstico común serializable
    │   ├── model.ts       # Resultados de parser, módulo y proyecto
    │   └── native.ts      # Pipeline nativo sin acceso al sistema de archivos
    ├── lsp.ts             # Servidor de lenguaje LSP (diagnósticos en tiempo real)
    ├── lexer/
    │   ├── token.ts       # Definición de TokenType y Token
    │   ├── lexer.ts       # Cursor y tokenizador compartidos
    │   └── ecmascript.ts  # Reglas léxicas ECMAScript
    ├── parser/
    │   ├── ast.ts         # Nodos del AST (Expressions, Statements)
    │   ├── parser.ts      # Parser nativo histórico
    │   ├── ecmascript-ast.ts # AST sintáctico compatible y rangos
    │   └── ecmascript-parser.ts # Descenso recursivo compatible
    ├── checker/
    │   ├── types.ts       # Sistema de tipos internos
    │   └── checker.ts     # Validador semántico y de tipos
    │   └── analyzer.ts    # Motor semántico para LSP (Hover, Definición y Completado)
    ├── codegen/
    │   ├── emitter.ts     # Generador de código JavaScript
    │   └── sourcemap.ts   # Generador de Source Maps v3 (Base64-VLQ)  
    ├── formatter/
    │   └── formatter.ts   # Formateador oficial y pretty-printer  
    └── utils/
        └── errors.ts      # Formateo de errores con línea/columna
```

---

## 4. Especificación del Lenguaje

### 4.1 Tipos Primitivos y Compuestos
- `number`: Números enteros y flotantes (mapea a `number` en JS).
- `string`: Cadenas de texto entre comillas dobles `""` o simples `''`.
- `boolean`: `true` | `false`.
- `null`: Ausencia intencional de valor.
- `void`: Ausencia de valor de retorno en funciones.
- `T[]`: Arreglos homogéneos de tipo `T`.
- `struct`: Tipos de objeto personalizados con campos tipados.
- `T1 | T2`: Tipos Unión (ej. `string | null`) con *Type Narrowing* automático.
- `(T1, T2) => R`: Tipos de función para callbacks, variables y campos de struct.
- `Genéricos`: Funciones y structs parametrizados con `<T, U...>` e inferencia automática.
- `Promise<T>`: Tipo para operaciones asíncronas devueltas por funciones async.
- `interface`: Contratos estructurales para polimorfismo (sin código en JS).

### 4.2 Palabras Reservadas
`let`, `const`, `fn`, `struct`, `return`, `if`, `else`, `while`, `for`, `in`, `break`, `continue`, `true`, `false`, `null`, `void`, `number`, `string`, `boolean`, `print`, `import`, `export`, `from`, `as`, `match`, `this`, `async`, `await`, `try`, `catch`, `finally`, `throw`, `declare`, `interface`.

### 4.3 Gramática Formal (EBNF simplificada)

```ebnf
Program        := (ImportStmt | ExportStmt | StructDecl | Statement | DeclareStmt | InterfaceDecl)* EOF ;

ImportStmt     := "import" "{" ImportSpec ("," ImportSpec)* ","? "}" "from" STRING ";" ;
ImportSpec     := IDENTIFIER ("as" IDENTIFIER)? ;
ExportStmt     := "export" (VarDecl | FnDecl | StructDecl | InterfaceDecl) ;
StructField    := IDENTIFIER "?"? ":" Type ";" ;
StructDecl     := "struct" IDENTIFIER ("<" TypeParams ">")? "{" (StructField | FnDecl)* "}" ;

Statement      := VarDecl
                | FnDecl
                | IfStmt
                | WhileStmt
                | ForStmt
                | ForInStmt
                | BreakStmt
                | MatchStmt
                | ContinueStmt
                | ReturnStmt
                | PrintStmt
                | ExprStmt
                | Block
                | TryStmt
                | ThrowStmt
                | DestructureDecl ;

VarDecl        := ("let" | "const") IDENTIFIER (":" Type)? "=" Expression ";" ;
FnDecl         := "async"? "fn" IDENTIFIER ("<" TypeParams ">")? "(" ParamList? ")" (":" Type)? Block ;
TypeParams     := IDENTIFIER ("," IDENTIFIER)* ;
TypeArgs       := Type ("," Type)* ;
ParamList      := Param ("," Param)* ;
Param          := IDENTIFIER "?"? ":" Type ;
InterfaceDecl  := "interface" IDENTIFIER ("<" TypeParams ">")? "{" (StructField | DeclareFn)* "}" ;

IfStmt         := "if" "(" Expression ")" Block ("else" (Block | IfStmt))? ;
WhileStmt      := "while" "(" Expression ")" Block ;
ForStmt        := "for" "(" (VarDecl | ExprStmt | ";") Expression? ";" Expression? ")" Block ;
ForInStmt      := "for" "(" ("let" | "const") IDENTIFIER (":" Type)? "in" Expression ")" Block ;
BreakStmt      := "break" ";" ;
ContinueStmt   := "continue" ";" ;
ReturnStmt     := "return" Expression? ";" ;
PrintStmt      := "print" "(" Expression ")" ";" ;
ExprStmt       := Expression ";" ;
Block          := "{" Statement* "}" ;
MatchStmt      := "match" "(" Expression ")" "{" (MatchPattern "=>" (Block | Statement | Expression) ","?)* "}" ";"? ;
MatchExpr      := "match" "(" Expression ")" "{" (MatchPattern "=>" Expression ("," | (?="}")))* "}" ;
MatchPattern   := ("_" | "-"? NUMBER | STRING | "true" | "false" | "null") ("|" ("_" | "-"? NUMBER | STRING | "true" | "false" | "null"))* ;
TryStmt        := "try" Block ("catch" ("(" IDENTIFIER (":" Type)? ")")? Block)? ("finally" Block)? ;
ThrowStmt      := "throw" Expression ";" ;
DeclareStmt    := "declare" (DeclareVar | DeclareFn | DeclareStruct | DeclareModule) ;
DeclareVar     := ("let" | "const") IDENTIFIER ":" Type ";" ;
DeclareFn      := "fn" IDENTIFIER ("<" TypeParams ">")? "(" ParamList? ")" ":" Type ";" ;
DeclareStruct  := "struct" IDENTIFIER ("<" TypeParams ">")? "{" (IDENTIFIER ":" Type ";" | DeclareFn)* "}" ;
DeclareModule  := "module" STRING "{" ("export"? (DeclareVar | DeclareFn | DeclareStruct))* "}" ;

Type           := IntersectionType ("|" IntersectionType)* ;
IntersectionType := SingleType ("&" SingleType)* ;
SingleType     := ("number" | "string" | "boolean" | "void" | "null" | "-"? NUMBER | STRING | "true" | "false" | IDENTIFIER ("<" TypeArgs ">")? | TupleType | FunctionType | "(" Type ")") ("[" "]")* ;
TupleType      := "[" (Type ("," Type)* ","?)? "]" ;
FunctionType   := "(" (FunctionParam ("," FunctionParam)*)? ")" "=>" Type ;
FunctionParam  := Type "?"? | IDENTIFIER "?"? ":" Type ;

Expression     := Assignment ;
Assignment     := (IDENTIFIER | Call "[" Expression "]" | Call "." IDENTIFIER) ("=" | "+=" | "-=" | "*=" | "/=") Assignment | LogicOr ;
LogicOr        := LogicAnd ("||" LogicAnd)* ;
LogicAnd       := Equality ("&&" Equality)* ;
Equality       := Comparison (("==" | "!=") Comparison)* ;
Comparison     := Term (("<" | "<=" | ">" | ">=") Term)* ;
Term           := Factor (("+" | "-") Factor)* ;
Factor         := Unary (("*" | "/") Unary)* ;
Unary          := ("!" | "-" | "++" | "--" | "await") Unary | Call ;
Call           := Primary ("<" TypeArgs ">")? ("(" ArgList? ")" | "[" Expression "]" | "." IDENTIFIER)* ("++" | "--")? ;
Primary        := NUMBER | STRING | TEMPLATE | "true" | "false" | "null" | "this" | IDENTIFIER | StructLiteral | ArrowFn | MatchExpr | ArrayLiteral | "(" Expression ")" ;
ArrowFn        := "(" (ArrowParam ("," ArrowParam)*)? ")" (":" Type)? "=>" (Block | Expression) ;
ArrowParam     := IDENTIFIER "?"? (":" Type)? ;
StructLiteral   := IDENTIFIER ("<" TypeArgs ">")? "{" (("..." Expression | IDENTIFIER ":" Expression) ("," ("..." Expression | IDENTIFIER ":" Expression))* ","?)? "}" ;
ArrayLiteral    := "[" (("..."? Expression) ("," ("..."? Expression))*)? ","? "]" ;
DestructureDecl := ("let" | "const") ("{" DestructProp ("," DestructProp)* ","? "}" | "[" DestructElem ("," DestructElem)* ","? "]") (":" Type)? "=" Expression ";" ;
DestructProp    := IDENTIFIER (":" IDENTIFIER)? ;
DestructElem    := "..."? IDENTIFIER ;
```

### 4.4 Propiedades y Métodos Nativos
- **Arreglos (`T[]`):**
  - Propiedades: `.length` (`number`)
  - Métodos: `.push(item: T)`, `.pop()`, `.includes(item: T)`, `.indexOf(item: T)`, `.join(sep: string)`, `.slice(inicio: number, fin?: number)`, `.forEach(cb)`, `.map(cb)`, `.filter(cb)`, `.find(cb) (retorna T | null)`, `.some(cb)`, `.every(cb)`
- **Cadenas (`string`):**
  - Propiedades: `.length` (`number`)
  - Métodos: `.toUpperCase()`, `.toLowerCase()`, `.trim()`, `.includes(sub)`, `.startsWith(sub)`, `.endsWith(sub)`, `.indexOf(sub)`, `.split(sep)`, `.replace(a, b)`, `.replaceAll(a, b)`, `.slice(inicio, fin?)`
- **Números y booleanos (`number` / `boolean`):**
  - Métodos: `.toString()`

---

## 5. Hoja de Ruta y Progreso

- [x] Definición de arquitectura y sintaxis v0.1 (`ARQUITECTURA.md`)
- [x] Fase 0: Configuración inicial del proyecto (`package.json`, `tsconfig.json`, `tsx`)
- [x] Fase 1: Lexer (Tokenización completa + pruebas)
- [x] Fase 2: Parser y AST (Expresiones, variables, funciones, control de flujo)
- [x] Fase 3: TypeChecker (Tabla de símbolos, ámbitos/scopes y verificación de tipos)
- [x] Fase 4: Codegen / Emitter (Transpilación a JS + ejecución en Node/Navegador)
- [x] Fase 5: CLI básico (`craftc run` / `craftc build` / `craftc check`)
- [x] v0.2: Módulos (`import` / `export` con alias y validación multiarchivo)
- [x] v0.2: Bucles `for`, `for ... in`, `break` y `continue`
- [x] v0.2: Propiedades y métodos nativos (`.length`, `.push()`, `.split()`, etc.)
- [x] v0.2: `struct` / objetos tipados (declaración, instanciación, mutación y exportación)
- [x] v0.2: Source Maps v3 (`.js.map` y `--enable-source-maps` en `craftc run`)
- [x] v0.2: Tests automatizados (`node:test` en Lexer, Parser, TypeChecker, E2E y Source Maps)
- [x] v0.2: Extensión de resaltado de sintaxis para VS Code (`.csc`)
- [x] v0.3: `null`, Tipos Unión (`T1 | T2`) y Type Narrowing
- [x] v0.3: Funciones flecha (lambdas), tipos función y `.map()` / `.filter()` / `.find()`
- [x] v0.3: Estructura de control `match`
- [x] v0.3: Servidor de lenguaje (LSP) para errores en tiempo real en VS Code
- [x] v0.4: Template Strings (`` `Hola ${x}` ``) y operadores compuestos (`+=`, `-=`, `*=`, `/=`, `++`, `--`)
- [x] v0.4: Métodos dentro de `struct` (`this`)
- [x] v0.4: Genéricos (`<T>`) en funciones y `struct`
- [x] v0.4: Asincronía (`async` / `await` y `Promise<T>`)
- [x] v0.4: LSP Avanzado en VS Code (Hover, Ir a Definición y Autocompletado)
- [x] v0.5: Manejo de errores (`try` / `catch` / `finally` y `throw`)
- [x] v0.5: Interoperabilidad con JS / Node (`declare` e imports externos)
- [x] v0.5: Interfaces (`interface`) y polimorfismo estructural
- [x] v0.5: Desestructuración y operador Spread (`...`)
- [x] v0.5: Rename Symbol (`F2`) en VS Code y formateador `craftc fmt`


## 6. Estabilización posterior a v0.5 — Auditoría A

- `craftc fmt archivo.csc`: solo requiere sintaxis válida del archivo, sin resolver módulos ni comprobar tipos. Aplica dos espacios de sangría en bloques y normaliza el espaciado sin reescribir los tokens.
- `craftc fmt archivo.csc --check`: nunca escribe el archivo; código de salida 0 si ya cumple el formato, 1 si necesita cambios o existe un error.
- Las cadenas, plantillas (incluidas las interpolaciones) y comentarios se conservan literalmente. El lexer proporciona rangos de texto original; el formateador verifica nuevamente la sintaxis y la identidad de todos los tokens y comentarios antes de devolver una edición.
- CLI, LSP y el formateador de VS Code comparten el mismo motor. El LSP devuelve una lista vacía de ediciones ante un documento sintácticamente inválido.
- El formateo es conservador: no reorganiza sentencias ni reformatea internamente plantillas o comentarios.

## 7. Estabilización posterior a v0.5 — Auditoría B

- Los identificadores que el backend JavaScript ESM estricto prohíbe como bindings (por ejemplo `class`, `yield`, `eval` y `arguments`) se rechazan con un diagnóstico del checker. Esta restricción no se aplica a nombres de miembros ni a tipos sin binding de ejecución. Los nombres exportados no se renombran.
- Los símbolos temporales del compilador contienen `$`, que no es válido en los identificadores de CraftScript. Se mantienen independientes de los nombres aportados por el usuario.
- Una expresión `match` evalúa su sujeto una vez y solo ejecuta la rama elegida. Los temporales son locales a cada invocación o al módulo; no se crea una función asíncrona artificial ni se desenvuelven las promesas resultantes de las ramas. Las flechas no heredan el contexto `async` de la función envolvente. Una flecha `async` retorna `Promise<T>` (inferida o anotada).
- Los structs de módulo (incluidos los exportados) se inicializan antes de las demás sentencias ejecutables, manteniendo el orden de estas últimas y los Source Maps. Un método propio denominado `constructor` está reservado; el compilador genera la inicialización de campos. Los campos `constructor` y `__proto__` siguen siendo campos ordinarios.
- Los imports de interfaces u otros tipos sin binding de ejecución se traducen en imports de efectos si no hay valores que importar. Se conserva la evaluación de ESM, una vez por módulo, también si se mezcla la importación de tipos y valores. No se introduce aún una sintaxis de importación sin efectos.

## 8. Estabilización posterior a v0.5 — Auditoría C

- **Arreglos densos y acceso comprobado:** `a[i]` conserva el tipo `T` de `T[]`. El índice debe ser un entero no negativo que identifique un elemento existente; una lectura, escritura, operación compuesta o actualización inválida lanza `RangeError` con un diagnóstico de CraftScript. Para añadir un elemento se usa `push`, no una escritura fuera del rango. El receptor y el índice se evalúan una sola vez; una escritura comprueba nuevamente el índice después de evaluar el lado derecho.
- `pop()` retorna `T` si hay un elemento y lanza `RangeError` en un arreglo vacío; la desestructuración exige los elementos fijos indicados y permite un resto vacío. El valor explícito `null` de un elemento anulable es válido; no se confunde con un valor ausente. `find()` conserva su contrato `T | null`. La iteración comprueba los elementos y los callbacks no reciben `undefined` como `T`; si un callback de `map` elimina elementos pendientes y deja huecos en el resultado, se lanza un error controlado.
- **Interfaces:** los campos mutables requieren compatibilidad de tipos en ambas direcciones; una vista estructural no puede introducir valores que el campo original no admite. La varianza de firmas de métodos se mantiene.
- **Type narrowing:** las llamadas potencialmente mutantes, los callbacks y `await` invalidan conservadoramente los refinamientos de bindings mutables, incluidos imports vivos de variables exportadas con `let`. Se consideran los caminos condicionales y las iteraciones. Una comprobación posterior o una copia local `const` permite recuperar un refinamiento seguro. Los métodos nativos sin callbacks no reasignan bindings; sus argumentos se comprueban por separado.
- El runtime de arrays es autocontenido en los módulos que lo necesitan y conserva los Source Maps. Reserva el identificador de binding `globalThis` para acceder a las primitivas globales sin colisiones; es posible describir el global real mediante `declare`. Las declaraciones de interoperabilidad con JavaScript siguen siendo contratos aportados por el programador, no una validación general de los valores externos.

## 9. Estabilización posterior a v0.5 — Auditoría D

- `craftc run archivo.csc` emite los módulos a un directorio temporal único, con Source Maps y ámbito ESM propio. Para los imports declarados como externos, el resolvedor de Node usa el archivo `.csc` original como origen. Se respetan los paquetes ESM locales, `exports`, subrutas, `imports` y la resolución por módulo, sin copiar ni modificar dependencias. Los módulos CraftScript se resuelven dentro del temporal.
- La ejecución mantiene el directorio de trabajo del usuario, propaga el código de salida del proceso hijo (128 + señal si termina por señal) y elimina su directorio temporal al finalizar, incluso con errores. Una terminación forzada del proceso padre (p. ej. SIGKILL) queda fuera de esta garantía.
- Los módulos CraftScript relativos se convierten a `.js` respetando su estructura; los nombres de archivos se codifican como URLs ESM. Los imports externos declarados conservan su specifier original, incluida la extensión. Se rechazan colisiones entre imports externos y generados.
- `craftc build archivo.csc -o carpeta` conserva la estructura desde la raíz común de los módulos. `-o archivo.js` permite renombrar únicamente una compilación de un módulo; en un grafo multiarchivo se exige una carpeta y se rechaza la ruta `.js` antes de escribir.
- Build produce JavaScript ESM portable: no incorpora rutas absolutas a los paquetes del equipo ni cambia `package.json`; el entorno de despliegue debe disponer de sus dependencias, de los módulos JS relativos y de un ámbito ESM (`"type": "module"` en Node). Así, los imports bare se resuelven desde la salida en build y desde el origen en run.
- Se comprueban las rutas de salida antes de escribir; no se sobrescriben archivos JavaScript sin la marca de generación de CraftScript ni enlaces simbólicos en los destinos. `--no-map` no genera ni modifica mapas y no elimina los anteriores. `-o` y `--no-map` son opciones exclusivamente de build. La escritura de varios archivos no constituye una transacción de disco.

### Extensión VS Code: servidor propio y renombrado seguro

- Desde la raíz del repositorio, `npm ci` y `npm run prepare:vscode` generan
  `vscode-craftscript/build/`. Para empaquetar un VSIX, ejecutar `npm run package:vscode` desde la raíz con VSCE fijado en el lockfile. Su prepublish repite el ensamblado. El VSIX se escribe en `dist/`.
- La extensión incluye el servidor y formateador compilados, no carga los del
  workspace. En modo restringido no se inicia.
- F2 trabaja sobre archivos CraftScript válidos de las carpetas del workspace
  y documentos abiertos, incluyendo importadores inversos y alias explícitos.
  En ausencia de workspace se limita a la carpeta del documento y sus dependencias.
  Se rechazan conservadoramente colisiones y casos sin identidad comprobable
  (p. ej. tipos, miembros, ámbitos homónimos, determinadas desestructuraciones
  o sintaxis incompleta). Se omiten directorios ocultos, dependencias instaladas,
  salidas de compilación y enlaces simbólicos en la búsqueda; se limita el
  tamaño del workspace para evitar renombrados parciales.
  Antes de devolver las ediciones se recompila el conjunto en memoria.

## 10. Estabilización — Auditoría F

- La versión de distribución se toma de `package.json`; los hitos v0.x de la
  hoja de ruta son históricos. El CLI, la cabecera del JS, el lockfile y el
  manifiesto de VS Code corresponden a la misma versión. `npm run check:release`
  verifica los manifiestos y `npm run sync:version` actualiza la extensión.
- Node 22 es el mínimo declarado, con npm 10 o superior y tipos de Node 22.
  La matriz objetivo incluye Node 22/24 en Linux, macOS y Windows; las plataformas
  no ejecutadas deben comprobarse por separado.
- Las dependencias de desarrollo y la herramienta de VSIX se fijan en el
  lockfile. `npm ci` reproduce la instalación, `npm pack` crea el CLI
  instalable y `npm run package:vscode` crea el VSIX. No se publica ninguno
  automáticamente. El CLI no depende de paquetes de terceros en ejecución.
- Los ejemplos válidos y los fallos intencionales están identificados en el
  [README](README.md). El proyecto conserva la licencia ISC ya declarada.

## 11. Ampliación del sistema de tipos — G.1: alias

Los alias son transparentes: se expanden al tipo subyacente y no introducen
identidad nominal, constructores ni valores JavaScript.

```csc
type Id = number;
type Optional<T> = T | null;
export type List<T> = T[];
type Result = Optional<List<Id>>;
```

Gramática: `type IDENTIFIER [<parametros>] = tipo ;`, con `export` opcional.
Solo se admiten declaraciones de nivel superior. `type` es contextual para
mantener compatibles campos, variables y funciones con ese nombre. Se resuelven
alias adelantados y cadenas de alias, incluyendo parámetros genéricos;
se comprueban todos, aunque no se usen. Se rechazan ciclos de expansión,
nombres no declarados, aridad incorrecta y declaraciones duplicadas. El
argumento genérico `void` sigue prohibido; un alias directo de `void` es válido
como tipo de retorno. El tipo incorporado Promise no puede redefinirse con un alias.

Los alias pueden representar primitivos, uniones, arreglos, funciones,
promesas, structs e interfaces, incluidos los genéricos. Se importan con la
sintaxis existente (`import { List as Items } from "./types";`). El emisor
elimina las declaraciones y bindings de tipo, conservando el efecto lateral de
evaluar el módulo importado. Un alias de struct no sustituye al constructor
original. No se admiten alias recursivos, locales ni declaraciones de alias
dentro de `declare module` en esta fase.

El LSP ofrece diagnósticos, Hover, Ir a definición y completado de alias;
F2 para alias permanece deshabilitado hasta verificar el renombrado de todos
los casos de referencias de tipo entre módulos. El ejemplo ejecutable está
en `examples/alias_tipos.csc`.

## 12. Ampliación del sistema de tipos — G.2: literales

`LiteralTypeNode` almacena el valor escalar decodificado por el lexer;
`LiteralType` conserva su identidad semántica. Se admiten cadenas,
números finitos (incluidos negativos y decimales) y booleanos. `null`
conserva su tipo primitivo. La unión elimina duplicados y literales cubiertos
por un primitivo; `true | false` equivale a `boolean`.

La asignabilidad es unidireccional del literal a su primitivo y a las uniones
que lo admiten. La comprobación contextual de inicializadores, argumentos,
retornos, campos y elementos permite materializar el valor exacto. Los
inicializadores que son expresiones literales sin contexto conservan la
inferencia amplia anterior, incluso en `const`. Los valores de tipos
literales ya declarados conservan su precisión. No se implementa evaluación
constante de expresiones arbitrarias; en inferencia genérica sin contexto
suficiente se pueden especificar los argumentos de tipo explícitamente.

Los operadores de lectura y métodos de primitivos aceptan sus subtipos
literales. Los operadores de actualización y asignación compuesta no pueden
alterar una variable o campo restringido a literales; los arrays y campos
mutables conservan la invariancia. Las comparaciones estrictas de identificadores
con literales refinan sus tipos; las reasignaciones y llamadas potencialmente
mutadoras invalidan los hechos de flujo como antes.

`match` comprueba cada patrón exacto y resta valores ya cubiertos del tipo del
sujeto: las uniones finitas pueden ser exhaustivas sin comodín; las cadenas y
números abiertos requieren uno. No hay un tipo bottom para representar una
rama imposible. El compilador borra las anotaciones, sin dependencias de
ejecución nuevas. El analizador semántico usa el tipo declarado de una
variable, no el tipo más estrecho de su inicializador, para el Hover y
completado. El formateador conserva literales y patrones.

## 13. Ampliación del sistema de tipos — G.3: intersecciones

El lexer distingue `&` (solo en tipos) de `&&` (lógico). El parser da mayor
precedencia a los sufijos de arreglo, después a la intersección y finalmente
a la unión. El nodo `IntersectionTypeNode` preserva los componentes y su
posición. El formateador y el resaltado de VS Code reconocen el operador.

`makeIntersection` aplana y elimina duplicados; conserva la parte común
de tipos escalares y distribuye las uniones concretas, descartando brazos
inmediatamente disjuntos. Una unión dependiente de parámetros se mantiene
hasta la sustitución. Si todas las alternativas son incompatibles se emite
un diagnóstico (no hay `never`); el límite de distribución es 256 alternativas.
Los conflictos de miembros en cualquier alternativa de registros restante se
diagnostican en vez de eliminar silenciosamente esa alternativa.

Un destino intersección exige asignabilidad a cada componente; un origen
intersección garantiza los contratos de sus componentes y, estructuralmente,
la suma de los campos y métodos de registros. Se conserva la identidad nominal
de los structs: admite como máximo uno y solo si satisface los demás contratos.
Los miembros repetidos deben tener tipos idénticos (incluidos los parámetros
genéricos en una plantilla); un campo no puede confundirse con un método ni
existir dos firmas distintas para un método. Los arreglos siguen siendo
invariantes; combinar funciones, promesas o arreglos distintos no está
soportado, aunque la intersección de dos tipos idénticos se reduce a ese tipo.
Las uniones de registros conservan las reglas de acceso de G.2: para usar
miembros comunes puede asignarse a la interfaz que los describe.

Los alias pueden adelantarse a las declaraciones de sus interfaces; sus
miembros se fusionan cuando se han resuelto los shells. Se validan también
alias no usados, argumentos genéricos, campos y firmas; una guarda por
plantilla evita la expansión infinita de estructuras genéricas recursivas.
Al especializar `type Both<A, B> = A & B` se normalizan y comprueban de nuevo
sus argumentos. La inferencia aprovecha componentes genéricos conocidos; para
contratos puramente estructurales ambiguos se pueden indicar los argumentos
de tipo explícitos, como en G.1/G.2. No se añaden constructores, conversiones
implícitas ni código JavaScript asociado a una intersección.

El analizador semántico muestra el tipo declarado y ofrece completado de los
miembros combinados; para miembros compartidos usa el primer contrato
declarado que los define. Las pruebas verifican también que el servidor
empaquetado acepta el ejemplo y diagnostica una intersección vacía.

## 14. Ampliación del sistema de tipos — G.4: tuplas

`TupleTypeNode` contiene una lista ordenada de tipos; `TupleType` conserva
el tipo de cada posición y su longitud. Se admite la tupla vacía, un solo
elemento, tuplas anidadas, literales, alias y genéricos. `void` no es admisible
como elemento, tampoco por sustitución genérica. La gramática permite una
coma final. `[number, string][]` es un array de tuplas, no una tupla.

Las asignaciones entre referencias a tuplas son invariantes (longitud,
orden y tipos idénticos) igual que en los arrays mutables. No se convierte un
array mutable en tupla ni una tupla en array sin copiar. Un literal de array
contextualizado por una tupla construye esa forma, comprobando cada elemento.
La inferencia ordinaria sin contexto no cambia; una lista heterogénea requiere
un tipo esperado. La inferencia genérica compara posiciones y admite literales
contextualizados por parámetros de tupla. En patrones genéricos complejos se
pueden dar argumentos de tipo explícitos.

Un índice numérico literal, o una unión finita de índices literales, debe
estar dentro del rango de todas las formas posibles; uno numérico abierto
lee una unión de tipos y reutiliza las comprobaciones de rango y huecos del
runtime. Las escrituras y actualizaciones no pueden atravesar un índice que
permita tipos posicionales distintos. La longitud tiene tipo literal numérico
(o unión de longitudes) y es de solo lectura. Tanto `const` como `let`
permiten modificar sus elementos válidos; solo el binding const es inmutable.

Se admiten spreads de longitud conocida en tuplas, y copias a arrays nuevos
mediante spreads. La desestructuración comprueba la cantidad de posiciones y
produce una tupla sufijo para el resto. Si un tipo es una unión exclusivamente
de tuplas, las lecturas, la iteración, la desestructuración y los métodos
seguros usan las uniones de posiciones; los índices estáticos deben existir
en todas las alternativas. Los literales sin spread pueden seleccionar una
alternativa concreta compatible incluso cuando varias comparten longitud;
no se infiere correlación de discriminantes mediante el análisis de flujo.
Las uniones ambiguas de arrays y tuplas, spreads ambiguos o patrones genéricos
complejos requieren una anotación intermedia o tipos explícitos.

La iteración y los callbacks reciben la unión de tipos de los elementos;
una tupla vacía requiere anotación para iterar y no admite métodos de callback.
`length`, `join`, `includes`, `indexOf`, `slice`, `forEach`, `map`,
`filter`, `find`, `some` y `every` no cambian la forma del receptor.
Los resultados de `map`, `filter` y `slice` son arrays independientes
de longitud variable, salvo el corte de una tupla vacía. `push` y `pop`
se rechazan. No se admiten posiciones opcionales, variádicas ni etiquetadas.

La emisión usa arrays JavaScript y los helpers de índice, desestructuración,
iteración y callbacks existentes, sin añadir constructores ni wrappers de
tupla. Las declaraciones de JavaScript externo deben respetar sus contratos
de tipos, incluida la longitud; no se añade una frontera de validación
automática para código externo. El LSP usa el tipo declarado de variables,
posiciones desestructuradas e iteración, muestra la longitud literal y no
sugiere métodos que cambian el tamaño. Para completar un miembro incompleto
tras el punto, puede analizar una copia temporal que elimina ese punto; nunca
modifica el documento. El servidor empaquetado se prueba con el ejemplo
positivo, uno negativo y una solicitud de completado incompleta.


## 15. Ampliación del sistema de tipos — G.5: propiedades opcionales

El token `QUESTION` solo se consume tras un nombre de campo de un
`struct`, `interface` o `declare struct` (incluido un módulo externo).
El AST conserva `StructField.optional`. El checker mantiene el conjunto de
nombres opcionales separado de `fields`, cuyo tipo efectivo es la unión
del tipo declarado con `null`. Un campo obligatorio de tipo `T | null`
sigue exigiendo inicializador. Los shells genéricos proyectan los tipos y
conservan el conjunto de opcionales, incluso con referencias adelantadas.
Inferir exclusivamente desde un valor ausente o `null` requiere indicar
los argumentos de tipo. Las intersecciones exigen igualdad de tipos
efectivos de campos homónimos; solo son opcionales si todos los contratos
que declaran el campo lo son.

El subtipado estructural exige slots declarados aun para campos opcionales:
crear un alias mutable con un slot desconocido permitiría escribir sobre
un campo oculto de otro tipo. Un campo obligatorio cuyo tipo admite
`null` puede satisfacer uno opcional del mismo tipo efectivo, pero no
al revés. Se conserva la compatibilidad bidireccional de campos mutables;
un campo obligatorio no anulable tampoco satisface uno que admite
escrituras de `null`. Los spreads no permiten que un opcional alimente
un campo obligatorio, incluso si hay otro inicializador del campo.

El emisor inicializa los opcionales ausentes a `null`, normaliza las
lecturas de campos externos propios ausentes o `undefined`, y desestructura
con el tipo declarado. Una escritura crea un campo propio sin invocar
setters heredados; la evaluación del receptor ocurre una vez. Los spreads
proyectan los nombres comunes declarados y comprobados, sin transferir
propiedades ocultas hacia el destino; los opcionales ausentes no
sobrescriben y los presentes con `undefined` se convierten en `null`.
Los valores falsy se conservan. Los contratos de tipos externos siguen
siendo responsabilidad de sus declaraciones; no se añade una frontera
general de validación de JavaScript.

El narrowing existente se aplica a una variable que contiene una lectura,
no a accesos repetidos de miembros mutables. El LSP muestra el tipo efectivo
en hover y marca los campos opcionales en completado sin alterar el nombre
insertado. Se valida sintaxis, formatos, ejecución, checker, módulos ESM,
genéricos, intersecciones y el servidor empaquetado. No se añaden
encadenamiento opcional, el operador ternario, parámetros ni métodos opcionales.


## 16. Auditoría integral — bloque G

Se consolida la combinación de las cinco ampliaciones de tipos sin cambiar
la sintaxis anterior ni la versión del compilador. El ejemplo
`examples/tipos_avanzados.csc` y la suite de auditoría cubren la composición
en check, ejecución ESM, formateo, import/export, LSP y el LSP empaquetado.
La interoperabilidad prueba una propiedad opcional de tipo tupla genérica
con un valor externo `undefined`, luego escritura desde CraftScript.

Correcciones verificadas mediante casos mínimos:

- **Refinamiento de condiciones compuestas.** Al deducir hechos del lado
  derecho de `&&` o `||` después de comprobar la condición, solo se instalan
  los hechos de la izquierda que permanecen válidos. Llamadas, callbacks,
  asignaciones y `await` pueden invalidar bindings mutables. Esto impide
  recuperar un tipo literal o no nulo obsoleto; los snapshots constantes
  y los guards nuevos conservan los refinamientos válidos.
- **Inferencia genérica coherente.** Los parámetros inferidos de funciones
  y structs se validan frente a la misma prohibición de `void` que las
  especializaciones explícitas. Se siguen admitiendo tipos como
  `() => void` y `Promise<void>`.
- **Comparación de registros recursivos.** Se conserva la prueba
  coinductiva de parejas exactas. Si las especializaciones crecen sin
  repetir una pareja, el checker no afirma su compatibilidad: se limita
  a cuatro expansiones por pareja de familias y 64 parejas activas.
  La validación recursiva de intersecciones limita familias repetidas
  y profundidad (32). Una comparación no demostrada se rechaza; no se
  agota la pila ni se introduce un tipo de escape.
- **Identidad LSP.** Los shells conservan posiciones de miembros y fichero
  de declaración, independientes del nombre exportado. Las instancias
  genéricas remiten a la plantilla original; la definición no selecciona
  un registro homónimo de otro módulo. Los métodos conservan además la
  posición exacta del identificador, no la del token `fn`.
- **Reutilización del checker.** Cada llamada pública a `check` inicia
  ámbitos y mapas semánticos independientes. El análisis previo, incluso
  fallido, no deja bindings, tipos de nodos, alias ni refinamientos.

Los contratos externos continúan siendo una frontera de confianza y la
navegación sin información semántica completa conserva su comportamiento
de recuperación. Esta auditoría no constituye una prueba formal de
corrección del sistema completo ni amplía la gramática a nuevas
características.


## 17. Fase H — candidata de distribución 1.2.0

El bloque G queda validado por el autor en macOS. El incremento de versión es
menor por las ampliaciones compatibles de lenguaje; 1.2.0 es una candidata
en develop, sin etiquetas, merge a main ni publicación de paquetes. Se
sincronizan manifiestos y lockfile y se incluye el historial de cambios tanto
en el tarball como en el VSIX.

`release:prepare` ejecuta chequeos completos con el npm del entorno, crea
los paquetes en un directorio temporal de dist y valida la instalación npm
offline sin scripts ni dependencias de ejecución. Comprueba los comandos
version, check, run, build, fmt y la ejecución del grafo ESM generado desde
un directorio ajeno a la instalación. Lee el VSIX real con yauzl (3.4.0,
ya presente como dependencia de VSCE, ahora dependencia directa de
desarrollo fijada en el lockfile); comprueba el manifiesto, los archivos,
la igualdad byte a byte del JS entre CLI, VSIX y compilación, y ejecuta el
LSP y el formateador extraídos. No necesita instalar VS Code para este smoke
test, que no sustituye la validación del editor real.
En macOS, el inventario de build local y su copia al VSIX omiten únicamente
archivos regulares `.DS_Store` de Finder, también en subdirectorios.
La inspección de los paquetes permanece estricta y no ignora esos archivos
ni otros contenidos inesperados.

Los artefactos se mueven a dist solo después de la validación y se escribe
la lista de SHA-256 al final de la pareja. `release:verify` exige la pareja
de esta versión y verifica los hashes antes de ejecutar los smoke tests.
La instalación y verificación usan prefijos temporales, que se limpian,
y no ejecutan scripts de instalación del tarball. Los archivos previos y
las versiones anteriores permanecen en dist. Los checksums detectan
alteraciones de los bytes, no autentican a su autor. La comprobación de
vulnerabilidades mediante npm audit es un paso separado que requiere red.


Validación de H en Linux: preparación y verificación con Node 24.24.0
y Node 22.24.0, esta última desde una instalación limpia del lockfile.
Pruebas del servidor y formateador extraídos con Node 16.20.2 como runtime
aislado (no como versión soportada del CLI). Se verificaron 107 tests y
`npm audit` informó cero vulnerabilidades conocidas el 14 de diciembre
de 2026. La instalación de la candidata en el editor real y la
validación en Windows siguen pendientes.


## 18. Fase H.2.A — encadenamiento opcional

El lexer reconoce `?.` como un token independiente de `?`. El AST mantiene
un nodo OptionalChain que delimita una secuencia postfix continua y marca
cada operación protegida. Los paréntesis cierran ese ámbito. El checker
reutiliza las comprobaciones normales de miembros, llamadas, genéricos e
índices: comprueba el camino activo sin el null eliminado por un guard,
y añade null una sola vez al resultado completo cuando puede cortarse.
No confunde una ausencia causada por el guard con un campo que declara
su propia nulabilidad. Void permanece void; await distribuye el
desenvolvimiento de promesas sobre las alternativas de una unión.
Los efectos de llamadas condicionales invalidan refinamientos mutables.

El emisor usa temporales higiénicos locales a cada función y expresiones
condicionales, no una IIFE: el receptor y la función se leen una vez,
los argumentos e índices solo se evalúan en el camino activo, se conserva
this y await no cambia de contexto. Se mantienen los helpers de arrays y
campos opcionales, incluyendo las comprobaciones de rango y normalización
de campos propios. El cortocircuito produce null, no undefined. El LSP
atraviesa la envoltura y permite completar un receptor nullable al escribir
`?.`; el resaltado trata ambos caracteres como un operador.
No se añaden parámetros opcionales ni coalescencia nula en H.2.A.


## 19. Fase H.2.B — parámetros opcionales

El parser comprueba que las posiciones opcionales forman un sufijo de la
lista, tanto en declaraciones como en tipos función y flechas. El AST
mantiene el flag opcional de cada parámetro (en los tipos función, el
número requerido). FunctionType conserva los tipos declarados y la
aridad mínima: parameterType calcula la unión con null en cada posición
opcional. Así se distingue una posición obligatoria de tipo T | null de
una que admite omisión. La igualdad y sustitución genérica conservan ese
dato. La asignación de firmas opcionales y de métodos exige cobertura de
todo el intervalo de aridades del destino, contravarianza de parámetros
efectivos y covarianza de retorno; las firmas de función sin opcionales
mantienen la igualdad anterior. Los campos mutables siguen exigiendo
compatibilidad en ambos sentidos y no hay sobrecargas en intersecciones.

Todas las llamadas a firmas comprobadas, también OptionalChain, usan el
intervalo de aridad; los callbacks de arrays deben admitir una llamada de
un argumento. La inferencia genérica examina únicamente argumentos
presentes y no deduce T de un null que corresponde al marcador de ausencia.
El emisor usa inicializadores JS de parámetro `= null` solo en funciones
propias, no rellena argumentos omitidos ni modifica las llamadas a JS
externo. Esto conserva la distinción de arguments.length y los defaults
externos, así como las garantías de cortocircuito de H.2.A.

El checker proporciona mapas semánticos de parámetros efectivos y firmas
declaradas al analizador de VS Code, incluyendo flechas, métodos y
declaraciones externas. Se validan formato, hover, completado, controles
de aridad, módulos, genéricos, interoperabilidad y ejecución empaquetada.
No se añaden inicializadores personalizados ni métodos o posiciones de
tupla opcionales. La candidata conserva la versión 1.2.0.


## 20. Fase H.2.C — auditoría de integración de opcionales

La regresión conjunta comprueba propiedades opcionales G.5, cadenas H.2.A
y parámetros H.2.B: tipo efectivo, aridad incluso en caminos cortados,
orden de evaluación, valores falsy, límites de arrays/tuplas, efectos
sobre refinamientos mutables, firmas de callbacks, import/export genérico,
promesas y declaraciones externas con omisión real, getters y this.

Se corrige el completado de miembros en cadenas con llamadas e índices.
El lexer registra la posición final exclusiva de cada token (independiente
del lexeme decodificado), el parser mantiene un mapa semántico de finales
postfix y el compilador lo entrega al analizador. Al retirar un operador
incompleto en una copia temporal, el LSP localiza el receptor completo
por esa posición. En una cadena continua consulta el tipo alcanzable;
una agrupación mantiene la nulabilidad del resultado. Un punto ordinario
sobre un nullable no ofrece métodos inexistentes. La recuperación sigue
siendo conservadora si otros errores impiden analizar el documento.

El ejemplo integrado y los smoke tests de la pareja CLI/VSIX cubren
el uso conjunto de opcionales. Se mantiene la candidata 1.2.0; no se
amplía la gramática a inicializadores personalizados ni se cambian
las reglas de aridad o de nulabilidad.


## 21. Fase H.2.D — valores por defecto personalizados

Los parámetros implementados admiten `nombre: T = expresión` en funciones,
métodos y flechas. Param/ArrowParam distinguen hasDefault de optional, y
defaultValue guarda el AST del inicializador. En firmas sin cuerpo, el
marcador `T=` o `nombre: T=` expresa un parámetro omitible sin añadir null,
no una expresión ejecutable. El parser exige que las posiciones omitibles
formen un sufijo y rechaza combinar ambos marcadores.

FunctionType añade defaultParams (índices omitibles sin null implícito).
requiredParams sigue describiendo la aridad mínima y parameterType
distingue el contrato nullable de H.2.B del nuevo parámetro con default.
La igualdad y asignabilidad comprueban aridad y tipos efectivos, la
sustitución genérica conserva el marcador y typeToString lo representa
con '='. No se deducen argumentos genéricos de los valores omitidos.

El checker reserva los nombres de todos los parámetros para impedir
referencias a sí mismos o a los posteriores (incluso si hay un homónimo
exterior). Comprueba e inicializa cada binding de izquierda a derecha
antes del cuerpo, con el tipo esperado, y no permite await directo.
La restricción sobre nombres posteriores también rige para callbacks
creados en inicializadores, aunque su futura ejecución podría ser segura.
Las flechas pueden inferir el tipo del default cuando no hay anotación ni
contexto, siempre que sea un tipo de parámetro válido.

El emisor conserva el entorno nativo de inicialización de JavaScript:
la omisión o undefined activa el default, no null ni los valores falsy.
Cuando se necesitan temporales para match o cadenas opcionales se
introduce una flecha síncrona interna, independiente del cuerpo y con
this léxico. Así se conservan la evaluación única, el scope, los efectos
por invocación y la no evaluación en llamadas cortocircuitadas. No se
rellenan argumentos en el punto de llamada ni se cambia la semántica
de los parámetros opcionales de H.2.B.

El analizador semántico visita la expresión inicializadora antes de
registrar el parámetro. Las pruebas cubren firma, hover, navegación,
formato, orden y efectos de evaluación, métodos, genéricos, callbacks,
ESM y async. La candidata permanece en 1.2.0.


## 22. Fase H.2.E — ampliación de callbacks

La comprobación de funciones y structs genéricos distingue los
parámetros de tipo del ámbito léxico de las incógnitas frescas creadas
para cada instanciación. Se deducen primero los argumentos ordinarios
en orden de fuente y después los callbacks cuya entrada es conocida,
aunque su resultado siga abierto. Las anotaciones y defaults de
flechas también pueden proporcionar evidencia. El solver aplaza los
callbacks dependientes hasta que existan sus entradas y termina con
un diagnóstico si ninguna deducción progresa. No se evalúa ni se
recomprueba una expresión ordinaria al especializarla. La comprobación
final de cada argumento/campo usa los tipos sustituidos.

Las flechas reciben los tipos contextuales conocidos, no variables
de inferencia sin resolver. Si el retorno está abierto, se infiere
desde el cuerpo; las formas de función y tupla siguen proporcionando
contexto a los retornos anidados. Se preservan las reglas de retorno
total, el tipo efectivo de cada parámetro, el scope de cierres y las
reglas de await/Promise. Una llamada recursiva y una construcción del
mismo struct desde uno de sus métodos conservan correctamente los
genéricos del ámbito exterior.

Al usar una función genérica en un contrato monomórfico, el checker
deduce su especialización a partir de las entradas esperadas y, si
es necesario, del resultado. No hay conversión global en isAssignable,
ni escapado de variables ligadas de un callback al llamador. Se exige
que todos sus argumentos genéricos sean deducibles y válidos; el
resultado especializado se comprueba contra el contrato real. Si
los tipos son incompatibles o no se pueden deducir, se rechaza.
Las firmas monomórficas, incluso sin parámetros omitibles, aplican
contravarianza y covarianza con la cobertura completa de aridades
de H.2.B/H.2.D. Los campos mutables y colecciones siguen invariantes.

Los métodos nativos de colecciones mantienen la infraestructura de
una llamada con un solo argumento: la especialización genérica no
requiere cambiar el JavaScript. Los callbacks en map pueden retornar
Promise y los predicados requieren booleanos. forEach no espera
promesas, como antes. No se añade sintaxis de flechas genéricas,
firmas explícitamente polimórficas ni referencias de métodos como
valores en este bloque. Las deducciones ambiguas exigen anotación.

Se registran los tipos inferidos de flechas agrupadas también cuando
actúan como callbacks de arrays; el LSP muestra el tipo concreto de
elemento en las firmas de los métodos y completa forEach, some y
every. Las pruebas verifican inferencia, varianza, aridad, orden de
efectos, cierres, genéricos, async, ESM y análisis semántico. La
candidata permanece en 1.2.0.


## 23. Fase H.2.F — auditoría e integración final

La auditoría de las ampliaciones H.2.A–E confirma la composición de
contratos anulables y omitibles, la comprobación de aridad incluso en
cadenas cortocircuitadas, la evaluación perezosa de defaults y los tipos
de callbacks/Promise. Se mantiene la semántica de H.2.D para null explícito
y de H.2.E para callbacks de colecciones con un argumento.

Se reprodujeron tres divergencias de ejecución e inferencia y un defecto
de presentación semántica:

- Una lectura indexada se traduce a una operación comprobada que
  devuelve un valor, no una referencia de JS. En la llamada inmediata
  se conserva ahora la referencia a su receptor con un helper que
  selecciona el valor antes de los argumentos, y usa Reflect.apply.
  Esto también vale para agrupaciones y no enlaza los valores que se
  guardan en variables. El índice y el receptor se evalúan una vez.
- Las llamadas normales de arrays seleccionan el método antes de
  evaluar su callback, igual que las cadenas opcionales. El helper
  recibe la función seleccionada explícitamente y no relee un getter
  que haya producido undefined; pop selecciona su método antes de
  comprobar el último elemento. Los helpers preservan el contexto de
  await de los argumentos y los límites de índices.
- El solver de H.2.E inspeccionaba únicamente los parámetros de las
  flechas exteriores. Ahora comprueba también la disponibilidad de
  entradas en flechas devueltas por ellas (expresiones, retornos de
  bloque y match), sin comprobar dos veces cuerpos ni ejecutar
  expresiones para decidir su orden. Se mantiene el rechazo de ciclos
  de inferencia sin evidencia de tipos.
- El checker registra la firma efectiva del método nativo invocado,
  incluidas las firmas de callback de map/filter/find. El analizador
  distingue un método de un campo; la firma de find conserva agrupación
  cuando el elemento es una función y slice refleja omisión sin null.

Las regresiones incluyen ESM con getters y callbacks que usan this,
selección antes de argumentos con await, ausencia frente a null,
inferencias anidadas en genéricos, fallos de índice durante un default,
mapas de origen y hover/completado de VS Code. El ejemplo integrado
se formatea y ejecuta con el mismo resultado. La verificación aislada
del paquete CLI y VSIX añade defaults, callbacks genéricos, retornos
de flechas, promesas y rechazos de contratos incompatibles mediante
el protocolo JSON-RPC del servidor distribuido.

El objetivo es cerrar la integración del bloque H.2, no certificar
toda la gramática ni ampliar las plataformas soportadas. La candidata
sigue en 1.2.0, sin publicar en npm/Marketplace. La validación local
en macOS corresponde al usuario; Windows y Linux de escritorio no
se certifican mediante esta comprobación del servidor en contenedor.

## 24. Fase H.3.A — coalescencia nula

El lexer reconoce el token NULLISH antes del signo opcional y el
parser lo representa como un Binary con operador ??. El nivel de
coalescencia precede a la asignación; sus operandos incluyen igualdad,
comparación, aritmética y expresiones postfix. Se rechazan combinaciones
sin agrupación con operadores booleanos && y ||, evitando divergencias
con la sintaxis JS. Las cadenas son asociativas a la izquierda.

El checker comprueba cada operando una vez. Si el tipo izquierdo es
exactamente null, el resultado es el derecho; si no puede ser nulo,
conserva el izquierdo. En los otros casos construye la unión de las
alternativas alcanzables, excluyendo null explícito de la izquierda.
Los genéricos sin restricción conservan de manera conservadora su
variable de tipo, pues una instanciación puede admitir null. Se mantiene
la contextualización de literales, tuplas y flechas, incluido un
callback alternativo con contrato inferible desde el operando izquierdo.
Una alternativa [] puede adoptar el array conocido del otro operando.
El lado derecho se comprueba incluso si no habrá ejecución; los
posibles efectos invalidan refinamientos mutables conservadoramente.
Void se rechaza como operando.

El emitter usa ?? nativo entre paréntesis, sin introducir funciones
artificiales ni repetir la lectura de receptores y getters. El backend
JS maneja null y undefined; no modifica los valores falsy. Los errores
del operando evaluado se propagan, y await conserva el contexto async.
El formateador y TextMate reconocen el operador completo sin confundirlo
con ? ni ?.; el LSP utiliza directamente el tipo de la expresión.

Se amplía el smoke test de distribución: run, build, fmt, diagnóstico
por alternativa incompatible y hover del tipo no nulo desde el VSIX
extraído. No se implementa todavía ??=, nuevas reglas de narrowing de
bindings ni restricciones genéricas no nulas. Las expresiones complejas
con callbacks que dependan de tipos genéricos aún sin resolver pueden
requerir anotaciones. La versión candidata continúa en 1.2.0.

## 25. Fase H.3.B — asignación por coalescencia nula

El lexer reconoce NULLISH_ASSIGN (??=) antes de NULLISH (??). El
parser lo integra en AssignOp y aplica la asociatividad derecha de
las asignaciones. Los destinos válidos son los mismos que para =
y los operadores compuestos; se excluye OptionalChain como lvalue.

El checker separa el contrato de escritura (tipo declarado del
binding/campo/slot) del tipo de lectura, eventualmente refinado para
un identificador. Comprueba el RHS con el contexto declarado y exige
compatibilidad incluso en caminos que se omiten en runtime. El
resultado elimina null explícito de la lectura y añade el tipo de la
alternativa solo si la ausencia es posible. Los parámetros genéricos
sin restricción se conservan; una alternativa vacía adopta el tipo
de array conocido del contrato. No se altera la regla de escritura
de tuplas heterogéneas a través de un índice dinámico.

Un ExprStmt directo sobre un identificador puede instalar el hecho
del resultado dentro de su ámbito de control. Los demás usos de la
expresión no instalan nuevos hechos de bindings. Las asignaciones,
llamadas y suspensiones eliminan refinamientos mutables como antes.
En destinos de propiedad o índice se invalidan conservadoramente
también antes del RHS y tras la escritura, porque getters/setters
externos pueden ejecutar código arbitrario.

El emitter usa ??= nativo sobre las referencias lvalue existentes:
variable, miembro ordinario, optionalSlot y slot de array/tupla.
La lectura, escritura y RHS mantienen su orden; la referencia
captura receptor e índice una vez. Los campos opcionales ausentes
se definen como propios sin invocar setters heredados. Los slots
conservan las garantías de rango, elemento propio presente y valor
distinto de undefined, y revalidan el destino tras el RHS. No se
convierte una lectura inválida de array en una inicialización.

El formateador y TextMate reconocen ??= como un solo operador. Las
regresiones cubren tipos, efectos condicionales, const/imports,
cadenas de asignación, arrays/tuplas, getters, setters, await,
diagnósticos y hover del VSIX instalado de forma aislada.
La candidata permanece en 1.2.0.

## 26. Fase H.3.C — auditoría de coalescencia

La auditoría reprodujo hechos de un statement ??= que sobrevivían a
una rama de match sin guard (por ejemplo, con sujeto literal) y a
determinados else-if. withNarrowing crea ahora un ámbito de control
incluso sin hechos iniciales; las invalidaciones pueden afectar al
padre, pero un refinamiento nuevo de una rama nunca se instala allí.
No se añade unión completa de hechos de todas las ramas.

Se extendió la deducción diferida a expresiones construidas únicamente
con flechas, null, agrupaciones y ??. No se difieren llamadas, lecturas
ni asignaciones: las inferencias no alteran su orden. Los métodos
de colecciones suministran un contrato contextual con retorno interno
unknown cuando este aún no se conoce, sin imponerlo a la flecha
ni deducir argumentos genéricos solo a partir de ese placeholder.
Si el operando izquierdo de ?? está refinado exclusivamente a null,
su contrato declarado puede contextualizar un array vacío o una
flecha alternativa.

Una lectura de un campo en un struct externo, interfaz o colección
puede ejecutar un getter; la selección de métodos también ocurre
antes de los argumentos. El checker invalida conservadoramente
refinamientos mutables en esos accesos, escrituras, actualizaciones,
desestructuración, spreads y la iteración de colecciones. El análisis
de condiciones reconoce esos efectos y no reinstala hechos obsoletos.
Los structs nominales locales conservan su modelo de campos de datos;
no hay seguimiento de procedencia individual de arrays/tuplas.
Los contratos externos deben respetar sus tipos y las garantías de
índices. Los bindings estables siguen conservando refinamientos;
alias_tipos usa const para el nombre que nunca modifica y conserva
su salida anterior. Una unión exhaustiva de hechos y el análisis de
escape/procedencia quedan fuera de este bloque.

Se añaden regresiones de integración CLI/ESM: callbacks alternativos,
propagación de tipos precisa, evaluación diferida sin efectos,
diagnósticos por ramas no ejecutadas, accesores JS, await/defaults,
mapas de origen y hover del VSIX. La candidata permanece en 1.2.0.


## 27. Fase H.4.A — operador condicional ternario

El lexer reutiliza QUESTION y COLON; no altera OPTIONAL_DOT, NULLISH
ni NULLISH_ASSIGN. El parser añade conditional entre coalescence y
assignment. Cada rama consume una asignación completa, por lo que
la asociación es a la derecha. El AST Conditional conserva los
tres operandos y las posiciones del signo de interrogación y dos
puntos. La detección de una flecha con anotación de retorno comprueba
que el tipo posterior a COLON termine en ARROW, sin consumir tokens
durante la prueba; un paréntesis seguido del separador ternario no
se interpreta automáticamente como flecha.

El checker exige un selector boolean, calcula los guards antes de
comprobar ambas ramas en ámbitos independientes y contextualiza
cada resultado con el contrato exterior. Normaliza la unión de
resultados, incluso si el selector es literal, y rechaza void en
cualquiera de las ramas. Un array vacío puede tomar el tipo de la
otra rama si esta proporciona un array concreto. No se combinan
hechos al salir ni se deducen guards adicionales a partir del
resultado booleano de un ternario. La pérdida de hechos mutables
sigue siendo conservadora.

Los callbacks de cada rama reciben el contrato contextual. Una
elección pura de flechas con selector booleano literal puede
diferirse en la deducción genérica. Un selector dinámico permanece
en orden de evaluación; si ya se resolvieron las entradas de sus
callbacks, recibe el contrato parcial y el retorno puede seguir
siendo una incógnita. No se reorganizan argumentos para deducir
los tipos de un selector con efectos. Si faltan entradas se
requieren anotaciones o argumentos de tipo explícitos.

El emitter usa el ternario JavaScript agrupando la expresión y sus
ramas: no crea una función auxiliar ni duplica el selector; await,
asignaciones, getters y llamadas conservan el orden y cortocircuito.
Los mapas de origen incluyen los signos del operador, el analizador
semántico visita selector y ramas, y el formateador distingue el
COLON ternario de anotaciones y campos. La gramática TextMate ya
resalta QUESTION junto a los operadores opcionales. Se verifica
CLI/ESM, formateador y diagnósticos/hover del VSIX aislado.
La candidata se mantiene en 1.2.0.


## 28. Fase I.0 — objetivo de compatibilidad con TypeScript

Se conserva la versión previa a la ampliación en main y
craftscript_antes_de_typescript (H.4.A). El desarrollo sigue en develop.
La referencia inicial es TypeScript 7.0.2, fijada ya como herramienta
de desarrollo. TypeScript actúa como oráculo de conformidad, no como
compilador de ejecución de CraftScript.

Se definen dos perfiles futuros: el nativo preserva la semántica de
.csc y las construcciones propias; el compatible deberá expresar la
semántica de la referencia y aceptar .ts/.tsx. La elección será
explícita, no un fallback. La infraestructura del compilador, CLI y
LSP se reutilizará y modularizará; la comprobación de proyectos se
separará de la transformación de módulos para Vite.

La auditoría inicial ejecuta los mismos programas en ambos compiladores
y compara aceptación, rechazo y valores de ejecución cuando proceda.
Distingue null de undefined y no confunde el rechazo de una construcción
válida con el rechazo de una inválida. El corpus, resultados congelados,
limitaciones y hoja de ruta residen en compatibility/ en el repositorio.
La orden npm run audit:typescript verifica la línea base. El perfil
compatible, .d.ts, JSX, React/Vite y los métodos de extensión todavía no
se implementan en I.0; no se declara un porcentaje de paridad.

La fase I.1 modularizará la API y establecerá la selección de perfil
sin cambiar el comportamiento nativo. H.4.B pasa al bloque de
compatibilidad JS (I.2). No se altera la candidata 1.2.0.

## I.6.A — Contrato de resolución de módulos compatible

El módulo `compiler/compatible-module-resolution.ts` separa la clasificación
pura de specifiers de la inspección explícita de package.json. El linker
y el grafo semántico reutilizan la clasificación para conservar la
política local .csc/.mjs; los paquetes externos permanecen delegados.
La consulta de contratos no carga AST ni ejecuta código de dependencias.

El resolvedor recibe importador, modo runtime/types y CompilerHost.
Inspecciona scope y node_modules ascendentes, sin saltar al paquete padre
cuando existe un manifiesto más próximo. Los exports exactos prevalecen
sobre main/types; las condiciones se recorren en orden de declaración.
El resultado inmutable conserva specifier, ruta léxica, manifiesto,
motivo y traza de consultas de existencia. El host opcional isFile
distingue directorios; los fallos de lectura se propagan. No se oculta
una alternativa no soportada tomando otra posterior. Rutas exportadas
que navegan fuera del paquete o por node_modules quedan rechazadas;
las rutas físicas de symlinks no se certifican en esta etapa.

Las condiciones fijas son import/node/default y, solo en tipos, types.
No se afirma paridad NodeNext/Bundler ni se carga .d.ts todavía. Las
rutas .js/.cjs son contratos, no selección de backend CJS; la resolución
real de ejecución sigue en Node/Vite. I.6.B conectará el resolvedor
de declaraciones con el grafo semántico.

## I.6.B — Declaraciones en el grafo semántico

`externalDeclarations` amplía exclusivamente SemanticProjectOptions y,
por composición, CompatibleTypeOptions. La CLI requiere --types o
--semantic-project junto a --external-declarations. Los hosts virtuales
y overrides participan también en la resolución de manifiestos; la
caché de peticiones pertenece a una carga del grafo. El resolvedor
declarativo prueba la correspondencia de tres extensiones JS sin abrir
implementaciones; no modifica el linker de ejecución. Se conserva la
política de identidad física y comparación del destino desde el origen
físico, aun para resoluciones de paquetes.

La entrada parseCompatibleDeclarationSource reutiliza las sentencias
ambientales del parser sin envolverlas ni cambiar offsets. No aplica
la comprobación de existencia de bindings ESM de emisión a cláusulas
locales de un .d.*; binder y grafo comprueban su destino en valor/tipo/
namespace, incluido el caso de export {T} dentro de una declaración.
Las firmas sin cuerpo representan contratos, no sobrecargas runtime.
Los valores ambientales conservan su tipo anotado; el análisis lineal
de una referencia a un contrato conocido usa ese tipo y en flujo
complejo mantiene el diferimiento conservador.

El snapshot marca declarationFile y conserva moduleResolution por
petición externa consultada. Un contrato explícito bloqueado, inválido
o ausente produce SEMANTIC_DECLARATION_RESOLUTION en la petición.
Paquetes no encontrados y candidatos implícitos ausentes se difieren
porque pueden depender de @types y reglas posteriores. Errores
de lectura y sintaxis no se silencian. Las librerías globales y
referencias triples se rechazan explícitamente en esta etapa; no hay
emisión .d.ts ni backend CommonJS. I.6.C ampliará contratos y librerías.

## I.6.C — Resolución ampliada y bibliotecas de tipos

La selección de exports reconoce un comodín por clave y aplica la
precedencia de clave exacta y especificidad de prefijo/sufijo. Los
candidatos implícitos .d.ts/index.d.ts solo intervienen en modo types.
El fallback @types conserva la petición original y ambas trazas, sin
alterar decisiones de bloqueo ni contratos de declaración explícitos.

SemanticProjectOptions incorpora libraries y globalDeclarations.
Los contratos originales de es-core tienen identidad sintética estable
y no se consultan mediante el host. Los archivos globales externos
conservan identidad física y rangos, y no son módulos importables.
El binder resuelve por espacio local antes de consultar globales;
una coincidencia múltiple produce SEMANTIC_GLOBAL_AMBIGUOUS.
La referencia global conserva el símbolo raíz para el análisis de
miembros estructurales. No hay fusión entre archivos globales.
El linker, la emisión y la ejecución permanecen independientes.
es-core es parcial; DOM/Node, descubrimiento automático de librerías,
referencias triples, typesVersions, imports # y demás reglas avanzadas
siguen pendientes. I.6.D abordará la emisión de declaraciones.

## I.6.D — Emisión de declaraciones y consumo cruzado

El emisor codegen/compatible-declarations.ts usa AST, rangos y símbolos
del binder para construir una clausura de declaraciones públicas y
dependencias léxicas privadas. Solo copia fragmentos de sintaxis de
tipos y cláusulas; construye firmas sin cuerpos ni inicializadores.
Los enums de valores constantes reutilizan el plan de evaluación del
parser; una operación no representable se rechaza, no se ejecuta.
No se inventan tipos any. La salida ESM se vuelve a analizar como
.d.mts y resolveCompatibleProgram detecta contratos locales rotos.

build --declaration reúne grafo runtime y grafo semántico local en
una única distribución de rutas; los nodos exclusivos de tipos tienen
solo .d.mts. La reescritura se limita a literales AST de solicitudes,
incluido import() de tipos. Valida colisiones y archivos existentes
para .mjs, mapas y .d.mts antes de escribir. Las dependencias externas
no se empaquetan ni se cargan como implementación. La emisión es
optativa; build y run históricos no activan esta canalización.

La API no usa TypeScript para generar código; el oráculo TypeScript
solo interviene en las pruebas diferenciales. Quedan pendientes
inferencia declarativa avanzada, namespaces ejecutables, accesores,
claves computadas/privadas #, valores enum dinámicos y otros límites
registrados en README. La comprobación de anotaciones sigue separada.

## I.6.E — Bibliotecas estándar y resolución avanzada

La selección de bibliotecas es explícita. expandCompatibleLibraries
deduplica las dependencias host y es-async, sin añadir declaraciones
globales ajenas automáticamente. Los contratos de módulos Node cubiertos
se incorporan bajo identidad sintética .d.mts solo al solicitarlos con
la biblioteca node; las variantes node: y bare comparten identidad.
No se lee el código de implementación ni se altera el grafo runtime.

El resolvedor mantiene clasificación pura (imports # todavía se
delegan en runtime linker), consulta scope para imports, patrones
exactos y comodines, condiciones por orden de manifiesto y targets
relativos seguros o paquetes bare. Arrays separan contrato runtime
de búsqueda types: runtime no prueba rutas por existencia; types puede
probar declaraciones locales alternativas y trata null como bloqueo.
El mapa typesVersions único "*" es independiente de una versión de TS;
rangos versionados siguen diferidos. Condiciones adicionales se
transmiten por SemanticProjectOptions y CLI check opt-in. No hay
paridad general NodeNext/Bundler, ni resolución tsconfig paths o CJS.
Las declaraciones de librerías originales son parciales, y el checker
conserva su diferimiento para relaciones genéricas no representables.
