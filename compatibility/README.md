# I.0 — Compatibilidad con TypeScript: especificación inicial y auditoría

## Decisiones de diseño

- El repositorio, el compilador, el CLI, el LSP, el formateador y las pruebas actuales se conservan. Se suspenden las ampliaciones aisladas de H.4; sus operadores pendientes pasan al bloque de compatibilidad JavaScript.
- `main` y `craftscript_antes_de_typescript` parten de H.4.A, commit `b9f6477bf50a88fd4f7a1eac971e85fb62d9b651`. El desarrollo de I continúa en `develop`. No se altera la rama de reserva.
- El compilador propio sigue siendo el motor de CraftScript. TypeScript se usa como referencia de conformidad en desarrollo, no como dependencia de ejecución ni como comprobador alternativo oculto. El código de implementación sigue escrito en TypeScript por ahora; la independencia del producto no exige autoalojar su compilador.
- Se diseñarán dos perfiles explícitos, compartiendo infraestructura cuando sea seguro: **nativo** (comportamiento actual de `.csc`, incluido `fn`, `struct` y `match`) y **compatible** (semántica de JavaScript/TypeScript de la versión objetivo, fuentes `.ts`/`.tsx` y, si se configura, `.csc`). No se aplicará un perfil distinto silenciosamente al fallar el otro. La configuración, el AST, el checker, la emisión y el servidor de lenguaje deberán conocer el mismo perfil.
- El perfil nativo seguirá siendo el predeterminado para los proyectos existentes durante la transición. La interoperabilidad entre perfiles exigirá contratos concretos; no se presupone que una semántica distinta pueda cruzar la frontera sin adaptación.
- Las extensiones de CraftScript podrán ampliar el lenguaje sin modificar el motor de otros proyectos ni extender globalmente los prototipos de JavaScript por defecto. Se diseñará una biblioteca estándar con operaciones adicionales y métodos de extensión genéricos, explícitamente visibles y tipados. Las decisiones de gramática, prioridad de resolución, exportación y diagnósticos se implementarán y probarán en J; todavía no son sintaxis válida.

## Qué significa sustituir TypeScript

La referencia inicial congelada es **TypeScript 7.0.2**, que ya figura en el lockfile del proyecto. No se afirma paridad con versiones posteriores. El objetivo comprende:

1. **Lenguaje:** sintaxis ECMAScript y TypeScript/TSX, incluidos los casos de ambigüedad léxica, semántica JS y equivalencia observable del JavaScript emitido.
2. **Tipos:** aceptación y rechazo comparables bajo la misma configuración; inferencia, control de flujo, genéricos, tipos estructurales y avanzados, y declaraciones.
3. **Proyectos y módulos:** resolución y formatos de módulo, configuración de proyectos, emisiones JS y `.d.ts`, mapas, compilación incremental y vigilancia de cambios.
4. **Ecosistema:** lectura de declaraciones estándares (ES, DOM, Node) y de paquetes npm, interoperabilidad JS/TS y TypeScript consumidor de módulos emitidos por CraftScript.
5. **Herramientas y aplicaciones:** diagnósticos, navegación, completado y refactorización en VS Code; proyectos reales React y Vite con desarrollo, build, HMR/Fast Refresh y comprobación estática independiente.

La compatibilidad literal de todos los mensajes de diagnóstico o de la API interna del compilador TypeScript no se presupone; si se necesita sustituir también herramientas que importan la API del compilador, se definirá un contrato de compatibilidad de API y se verificará por separado. No se equipara la equivalencia del lenguaje con la igualdad byte por byte de la emisión.

El resultado de I.0 no es una certificación de compatibilidad total. Se medirá la cobertura por familias de características, configuraciones y pruebas de conformidad, no mediante un porcentaje extrapolado de una pequeña muestra. Las desviaciones nativas se documentarán y preservarán mediante regresiones; una divergencia del perfil compatible requerirá corrección o una exclusión explícita del objetivo, nunca un falso positivo.

## Auditoría reproducible

Desde el clon del repositorio, con dependencias instaladas mediante `npm ci`:

```bash
npm run audit:typescript
```

La orden compila el proyecto y **verifica** las sondas contra la línea base revisada en `compatibility/baseline-i0.json`. La auditoría no escribe en el código fuente, no descarga paquetes y no publica artefactos. Cada caso usa directorios temporales aislados y se elimina al finalizar.

Para obtener un informe JSON después de compilar:

```bash
node scripts/audit-typescript.mjs --json
```

`probes.mjs` contiene programas originales representativos, no código copiado de la suite oficial. Se comprueba cada muestra con el mismo texto en TypeScript y CraftScript, solo se modifica la extensión de las fuentes de implementación en la segunda ejecución. El TypeScript de referencia usa `strict`, ES2022, módulos ESNext y resolución Bundler, sin tipos globales de paquetes instalados; se mantienen desactivadas las opciones adicionales `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes`. Las sondas de JSX incluyen declaraciones mínimas explícitas y no simulan una instalación real de React. La evaluación fija explícitamente el compilador nativo (el perfil compatible aún no existe); a partir de I.1.B no descubre configuraciones de proyectos externas al corpus.

Resultados:

| Código | Significado |
| --- | --- |
| `same-runtime` | Ambos aceptan y exportan el mismo resultado observado. |
| `same-check` | Ambos aceptan; no certifica que los tipos inferidos sean idénticos. |
| `same-reject` | Ambos rechazan; no certifica idéntico motivo o texto. |
| `missing` | TypeScript acepta y CraftScript rechaza (posible limitación de lexer, parser, checker o emitter). |
| `different-runtime` | Ambos aceptan, pero difieren en el valor o uno falla al ejecutar. |
| `unexpected-accept` | TypeScript rechaza y CraftScript acepta. |

Los fallos de infraestructura (proceso abortado, timeout, error no diagnosticado del compilador o incorrecta precondición del oráculo) hacen fallar el auditor. La invocación usa `--pretty false` y la detección de los códigos TS normaliza caracteres de control ANSI en stdout y stderr, incluso en terminales con colores forzados. Esto no cambia las sondas ni la línea base. Un fallo observado durante la ejecución del JavaScript emitido sí es una discrepancia de comportamiento. El informe conserva la fase de rechazo de CraftScript y los resultados comparables, diferenciando null de undefined. Las posiciones y textos de errores no se congelan como resultados idénticos.

Una mejora puede cambiar deliberadamente una sonda; revisar el informe y actualizar conscientemente la línea base junto con una regresión específica. Nunca se cambia automáticamente la línea base para hacer pasar la auditoría. La suite existente de 182 pruebas sigue siendo obligatoria para el perfil nativo.

## Hallazgos iniciales (H.4.A, 69 sondas)

| Resultado | Sondas |
| --- | ---: |
| Mismo valor observado | 9 |
| Aceptación estática coincidente | 7 |
| Rechazo coincidente | 5 |
| Código TS válido rechazado por CraftScript | 42 |
| Resultado de ejecución diferente | 5 |
| Código rechazado por TS y aceptado por CraftScript | 1 |

La distribución solo corresponde al corpus elegido, que está orientado a
detectar fronteras y diferencias. No constituye una métrica porcentual de
la totalidad del lenguaje.

Diferencias verificadas que condicionan el diseño:

- `==` con operandos number/string: TypeScript emite la comparación JS con coerción (true en la sonda), CraftScript emite igualdad estricta (false).
- Omisión de un parámetro opcional y cortocircuito de `?.`: undefined en TS/JS, null en el perfil nativo.
- `for-in`: claves "01" en TS/JS frente a elementos "12" en CraftScript.
- Índice fuera de rango: undefined en TS/JS con la configuración de referencia frente a error runtime en CraftScript.
- Un argumento null para `n?:number` se rechaza con strictNullChecks en TS pero se admite por diseño en CraftScript.
- La forma compacta de `Box<T>=...` y un retorno `Promise<number>=>` choca con la tokenización de `>=`; las alternativas con separación sí se aceptan. No se clasifica la capacidad genérica o async completa como inexistente.
- El checker nativo rechaza la asignación de un array mutable a otro tipo de elemento más amplio, que TS admite en esta configuración. Esta protección no debe perderse en el perfil nativo.
- Las declaraciones npm y JSX básico, incluyendo un componente, no atraviesan todavía el analizador de CraftScript. Ninguna aplicación React/Vite real se certifica en esta fase.

## Arquitectura futura (propuesta)

```text
Fuentes JS / TS / TSX / CSC + configuración de perfil
        |
Scanner + parser contextual -> AST común y nodos de extensión
        |
Binder y grafo de módulos -> comprobador de tipos y declaraciones
        |
IR y transformaciones (por objetivo JS, JSX y extensiones)
        |
Emisión JS, .d.ts y mapas / API programática
        |
CLI       LSP       Adaptador de Vite       Otros integradores
```

No se duplica un compilador completo por perfil. Los contratos de resolución, diagnósticos y transformaciones deberán desacoplarse del sistema de archivos y del CLI. La comprobación de proyectos y la transformación de módulos se separarán para que Vite pueda operar bajo demanda sin comprobar todo el grafo en cada edición.

La estrategia propia se mantiene mientras los hitos de conformidad y rendimiento demuestren viabilidad. Si la implementación de la semántica avanzada deja de ser razonable, se evaluará la alternativa de reutilizar un compilador libre bajo su licencia mediante una decisión de arquitectura explícita; no se incorpora ahora un fork ni una dependencia de ejecución de TypeScript.

## Hoja de ruta agrupada I y J

Tras I.3.D se agrupan subfases relacionadas en entregas funcionales
más amplias, con regresión y pruebas diferenciales automáticas,
preparación de paquetes y un ejemplo representativo de validación.
Se mantiene el desarrollo en develop y la arquitectura propia.
La numeración histórica de I.0–I.3.D no cambia.

| Fase | Entrega y puerta de aceptación |
| --- | --- |
| I.0 | Inventario, referencia, corpus diferencial y protección del estado anterior. |
| I.1 | API pública modular, configuración explícita de perfiles, diagnósticos compartidos e integración Vite experimental. |
| I.2 | Lexer/parser ECMAScript, sintaxis y semántica JS, módulos base, operadores y valores. |
| I.3 | Sintaxis TypeScript, incluidos tipos avanzados y declaraciones; AST propio, borrado y diagnóstico sintáctico. |
| I.4 | Binder/resolución de nombres y checker base: espacios de tipos/valores, ámbitos, asignabilidad y diagnósticos. |
| I.5 | Checker avanzado: genéricos, inferencia contextual y control de flujo, sobrecargas, tipos avanzados y transformaciones/targets. |
| I.6 | Resolver compatible, `.d.ts` de entrada/salida, lib estándar, DOM/Node, dependencias npm, emisión y consumo cruzado. |
| I.7 | JSX/TSX, fragmentos, atributos, spread, children, inferencia y runtime; disambiguar genéricos. |
| I.8 | React y Vite reales: props, eventos, hooks, refs, contexto, componentes, declaraciones, dev/build, sourcemaps, HMR/Fast Refresh y proyectos mixtos. Fijar versiones y comprobar el equipo objetivo, incluido Monterey si las dependencias lo soportan. |
| I.9 | Servicios avanzados de VS Code, navegación, autocompletado, renombrado, formato, diagnósticos y rendimiento incremental. |
| I.10 | Conformidad amplia con corpus de referencia y proyectos representativos, regresión nativa, rendimiento y auditoría del alcance explícito. |
| J | Biblioteca estándar, métodos de extensión y capacidades originales, preservando compatibilidad por defecto. |

### Entregas de I.1

- **I.1.A — API y aislamiento del acceso a fuentes:** API ESM tipada,
  host inyectable, parser de texto, compilación de fuente en memoria,
  selección explícita de perfil y conservación de `compileProject`.
  El perfil compatible está reservado y se rechaza explícitamente.
  No cambia la semántica nativa, los mapas ni las sondas I.0.
  El tarball verifica la API consumida desde un prefijo aislado y sus
  definiciones públicas; el VSIX conserva el mismo motor compilado.
- **I.1.B — Configuración y diagnósticos compartidos:** descubrimiento de
  `craftscript.json`, selección explícita mediante `--project`/API, y
  diagnóstico serializable reutilizado en CLI, LSP y consumidores.
  Revalidación de buffers por cambios de configuración en el workspace,
  sin fallback nativo de operaciones semánticas para perfiles no
  implementados. El corpus mantiene explícitamente el perfil nativo;
  la línea base y el lenguaje no cambian. Los diagnósticos todavía son
  fail-fast y la configuración solo admite `profile`.
- **I.1.C — Primera integración Vite experimental:** contrato
  `transformSource` con JS, mapas y dependencias de fuente; adaptador
  `craftscript/vite` y aplicación HTML real con el perfil nativo.
  Vite 7.3.8 fijado como dependencia de desarrollo. Verificación de
  servidor HTTP, build y módulos mezclados CSC/JS/npm ESM, diagnóstico y
  recuperación ante cambios, consumo del tarball instalado. La prueba
  mantiene el checker del grafo nativo; la separación incremental
  completa, JSX, React, SSR y HMR/Fast Refresh se aplazan a los hitos
  de semántica, declaraciones y herramientas. No certifica TypeScript.

La prueba React tipada dependerá del checker, resolución y JSX de I.4–I.7. Las modificaciones grandes
se subdividen en entregas pequeñas y revisables.

### Entregas de I.2

- **I.2.A — Scanner ECMAScript y separación de reglas léxicas:** cursor,
  tokens, trivia y diagnóstico compartidos; puntuación de longitud máxima,
  literales con bases/separadores/exponente/bigint, nombres Unicode/privados,
  reservadas/contextuales, cadenas estrictas y rangos para ASI. API
  `scanSource` experimental, sin habilitar el perfil compatible del
  compilador. Pruebas de valores y rechazos mediante JavaScript de
  referencia, aislamiento nativo y consumo del tarball instalado.
  El corpus I.0 no cambia.
- **I.2.B — Scanner contextual ECMAScript:** API incremental
  `createContextualScanner`, objetivos explícitos normal/regexp,
  continuación de plantilla y cierre de tipo; patrón y flags de regexp
  (fronteras y flags, no su gramática interna), segmentos de plantilla con
  raw/cooked y escapes inválidos preservados, separación de cierres
  genéricos, lookahead y checkpoints propios. Rango UTF-16 e información
  de salto entre tokens conservados; pruebas contra JavaScript de
  referencia y consumo del tarball instalado. No modifica `scanSource`
  no contextual ni habilita el compilador compatible.
- **I.2.C — Primer parser ECMAScript y AST compatible:** descenso
  recursivo sobre el scanner contextual; declaraciones variables y
  function/export directas, bloques, if/while/control de flujo, expresiones
  con precedencia, funciones simples/flechas, arrays/objetos, llamadas,
  miembros, opcionales, regexp y plantillas. API `parseEcmaSource`,
  rangos UTF-16, ASI del subconjunto y diagnósticos localizados. Pruebas
  contra JavaScript de referencia y formas AST sin ejecución; el AST
  sintáctico se distingue del nativo para no imponer su semántica.
  El compilador compatible aún se rechaza; el corpus I.0 no cambia.
- **I.2.D — Módulos y funciones avanzadas ECMAScript:** formas estáticas
  import/export/reexport, atributos with, import dinámico e import.meta;
  funciones y flechas async, generadores, await/yield y parámetros simples,
  default/rest. Gramática de cobertura de flechas, contexto y diagnósticos
  de errores de sintaxis; nodos y tipos públicos experimentales con
  pruebas contra Node y tarball instalado. Sin resolución ni ejecución;
  compilador compatible aún reservado, corpus I.0 sin cambios.
- **I.2.E — Desestructuración y control de flujo ECMAScript:** patrones
  anidados de binding/asignación/default/rest en declaraciones, funciones,
  flechas, iteración y catch. For clásico/in/of/await-of, do/while, switch,
  try/catch/finally, etiquetas, debugger y destinos de break/continue.
  Gramática de cobertura y contexto NoIn, rangos y diagnósticos; pruebas
  sintácticas contra Node, integración tarball y AST propio. Sin binder,
  ni emisión compatible; corpus I.0 sin cambios.
- **I.2.F — Clases, métodos y construcción ECMAScript:** declaraciones y
  expresiones de clase, extends, constructores, campos públicos/privados,
  miembros y bloques estáticos, métodos y accesores de clase/objeto,
  new, super, new.target y private-in. Ámbitos privados y contextos
  léxicos, precedencia, rangos, diagnósticos y pruebas contra Node y el
  paquete instalado. Sin ejecución ni compilación compatible; el corpus
  I.0 permanece fijo.
- **I.2.G — Auditoría y consolidación de gramática ECMAScript:** validación
  de errores tempranos entre declaraciones, ámbitos, parámetros, catch,
  for/switch, imports, exportaciones duplicadas y locales inexistentes
  (sin resolver módulos). Matrices sintácticas reproducibles: 5.324
  combinaciones de ámbitos y 3.661 de expresiones/cobertura, con 16
  excepciones explícitas en destinos de llamada aceptados por V8.
  Dos casos de deuda de regexp pasan a regresiones negativas en I.2.H.
  Node es un oráculo solo de tests, la API y el compilador nativo no cambian.
- **I.2.H — Gramática interna de RegExp:** grupos, disyunciones,
  cuantificadores, aserciones, referencias, escapes, rangos, propiedades
  Unicode 17.0 y conjuntos v, con diagnóstico UTF-16 dentro del literal.
  Verificación de 40.533 combinaciones comunes, 61.259 deterministas y
  1.902 consultas de alias; diferencias de versión/implementación
  explícitas (modificadores, capturas, alias Hrkt). Límite de profundidad
  512. AST, scanner léxico y compilador nativo sin cambios semánticos.
- **I.2.I — Primera emisión estructural JavaScript:** API experimental
  sobre el AST ECMAScript propio, ESM moderno y mapas V3 por nodo,
  sin dependencias de ejecución nuevas. Ida/vuelta de AST en las
  matrices I.2.G, ejecución comparativa, módulos reales, mapa de error
  y smoke instalado. No preserva trivia ni transforma árboles arbitrarios.
  El perfil compatible sigue reservado; sin cambio en corpus I.0.
- **I.2.J — Canalización compatible experimental y enlace ESM local:**
  `createCompatibleCompiler` conserva AST y resultados propios. Host y
  overrides, carga del grafo antes de emitir, ciclos, imports nombrados,
  reexports, stars, default, namespace, diagnósticos MODULE_LINK_ERROR y
  resultados resolved/missing/ambiguous/deferred. Oráculo de 358 grafos
  sin evaluar; política namespace de Node 22/24. Solo .csc/.mjs relativos
  explícitos sin atributos ni semántica URL; los demás y el import
  dinámico no se resuelven. No se cambian specifiers ni la CLI/Vite/LSP.
  El corpus I.0 permanece fijo.
- **I.2.K — CLI compatible experimental:** selección por config/--project,
  check sin emisión, build ESM .mjs con reubicación de specifiers
  literales y mapas, run con loader de origen y limpieza, bloqueo de
  mezclas .csc y salidas peligrosas. Node resuelve paquetes/JS delegados;
  no se incorporan .csc dinámicos al grafo ni se reescriben imports
  calculados. Fmt, API nativa histórica, Vite y LSP siguen reservados.
  El corpus I.0 permanece fijo.
- **I.2.L — Integración Vite compatible:** selección explícita por config,
  transformación en memoria con grafo y mapas, specifiers conservados,
  contrastación de enlaces locales con el resolver Vite, recarga completa,
  dependencias MJS, imports delegados y chunks CSC dinámicos. Ejemplo
  HTML y pruebas de build, HTTP real, rutas simbólicas y paquete instalado.
  El corpus I.0 permanece fijo.
- **I.2.M — Integración del perfil compatible en el LSP:** diagnósticos
  ECMAScript sin emisión ni ejecución, buffers CSC/MJS, invalidación
  inversa selectiva de grafos observados, configuración guardada,
  errores relacionados y rangos UTF-16. Política de perfil incluso con
  overrides. Pruebas de protocolo, cliente y VSIX aislado; servicios
  semánticos y formato compatibles pendientes. Corpus I.0 fijo.
- **I.2.N — Consolidación ECMAScript:** auditoría diferencial de 136
  fuentes sintácticas y 179 de ejecución, paridad de diagnósticos y
  grafos reales API/CLI/Vite/LSP. Identidad ESM desde importadores
  delegados en run, política física compartida en el linker, advertencia
  de límites del build sin bundler y ejemplo instalado. Ver
  [AUDIT-I2N.md](AUDIT-I2N.md); corpus I.0 fijo.
- **I.3.A — Base sintáctica TypeScript:** infraestructura de AST de tipos
  y anotaciones básicas en el parser compatible (variables, parámetros,
  retornos y campos). AST y rangos propios, borrado estructural, integración
  de CLI/Vite/LSP, pruebas de ejecución contra TypeScript y API estricta JS
  conservada. No comprueba tipos. Ver README y arquitectura (2.18).
- **I.3.B — Sintaxis de tipos estructurales:** ampliar AST/parser con
  alias locales/exportados, tipos de objeto (propiedades/índices,
  opcional/readonly) y tuplas etiquetadas/opcionales/rest/readonly.
  Alias borrados sin exportaciones de valor, AST/rangos propios,
  protección de profundidad/directivas y verificación de API/CLI/Vite/LSP.
  El binder/checker queda pendiente.
- **I.3.C — Tipos de función y callbacks:** firmas de función, método y
  llamada dentro del AST de tipos compatible; constructores, opcional,
  rest, patrones sin expresiones y this de firma. Precedencia y
  profundidad controladas, borrado y pruebas con TS 7.0.2, CLI/Vite/LSP
  y paquetes instalados. Sin checker de tipos.
- **I.3.D — Interfaces TypeScript:** declaraciones de interfaces,
  extensión múltiple y miembros reutilizando tipos estructurales/firmas,
  exportación nombrada/default sin valor ESM, `implements` de clase
  y tipo `this`. AST propio y borrado verificados en API/CLI/Vite/LSP,
  paquetes instalados y comparación con TS 7.0.2. Sin fusión ni checker.
- **I.3.E — Genéricos (entrega agrupada):** parámetros con restricciones,
  defaults y modificadores, argumentos anidados en declaraciones, firmas,
  herencia, funciones/flechas, clases/métodos, llamadas, new, plantillas
  y especializaciones de valores. Scanner contextual, AST/rangos,
  disambiguación y borrado verificados en API/CLI/Vite/LSP y paquetes
  instalados; comparación diferencial TS 7.0.2. Sin checker.
- **I.3.F — Tipos avanzados y operadores de tipo (entrega agrupada):**
  condicionales e infer, índices, keyof/unique/typeof, tipos mapeados
  con remapeo y modificadores, plantillas de tipos, import() de tipos
  y claves calculadas estáticas. AST, borrado, profundidad y diagnósticos
  verificados mediante TypeScript 7.0.2, API, CLI, Vite, LSP y paquetes
  instalados. Sin resolución o comprobación de tipos.
- **I.3.G — Aserciones y predicados de tipo (entrega agrupada):**
  as/as const, aserciones angulares, satisfies, no-null y asignación
  definida, retornos is/asserts y this. AST propio, precedencia,
  agrupación, borrado y diagnósticos verificados con TS 7.0.2,
  API/CLI/Vite/LSP y paquetes. Sin checker ni narrowing.
- **I.3.H — Importaciones y exportaciones exclusivamente de tipo:**
  cláusulas explícitas, specifiers mixtos, estrellas y namespaces
  de tipo; flags AST, borrado verbatimModuleSyntax y separación
  del grafo ESM. Pruebas TS 7.0.2, API/CLI/Vite/LSP/paquetes.
  Sin resolver símbolos de tipo.
- **I.3.I — Declaraciones y modificadores TypeScript:** ampliar la
  gramática con clases abstractas, modificadores, miembros opcionales,
  firmas abstractas, campos declare, declaraciones ambientales de variables,
  funciones y clases y anotación catch. AST, borrado y grafo ESM; comparación
  TS 7.0.2, API/CLI/Vite/LSP y paquetes. Sin checker.
- **I.3.J — Sobrecargas y propiedades de constructor:** firmas de
  sobrecarga y parámetros que crean miembros; AST, implementaciones
  contiguas y grafo ESM; campos ES2022 y asignación tras directivas/super
  directo (también try). Comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes.
  Sin checker; se diagnostican formas de super no soportadas.
- **I.3.K — Enumeraciones:** enum ordinario (numérico, cadena, mixto,
  fusiones, ámbito local/exportado) y ambient; AST, cálculos, constantes
  del mismo ámbito, emisión ES2022, asignación inversa, mapas y grafo ESM.
  Comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes. Const enum se
  diagnostica hasta disponer de binder e inlining; sin checker.
- **I.3.L — Namespaces y módulos ambientales:** gramática y AST de
  namespaces de valor/tipo, locales, exportados, punteados, anidados y
  fusionados; propiedades vivas con resolución localizada, módulos
  ambientales literales y declare global, sin solicitudes ESM. Comparación
  TS 7.0.2, API/CLI/Vite/LSP y paquetes. Sin binder/checker ni fusión con
  clase/función/enum o patrones exportados.
- **I.3.M — Sintaxis de módulos legacy y cierre sintáctico:** alias interno
  local/exportado con valor demostrable, cadenas de alias y miembros de
  namespace; import type = require y alias/export = ambientales.
  AST, borrado, grafo ESM y diagnósticos CJS explícitos; comparación
  TS 7.0.2 con verbatimModuleSyntax, API/CLI/Vite/LSP y paquetes.
  No se convierte require a import ni export = a default. Se mantiene la
  propiedad viva del namespace en un caso en que TS 7.0.2 emite un
  identificador libre en el RHS de un alias entre cuerpos fusionados.

### Auditoría de cierre del alcance I.3

I.3 entrega el AST, parser y borrado/transformación localizada de las
familias anteriores. No certifica toda la gramática de TS 7.0.2 ni
asignabilidad; la línea base I.0 no cambia ni mide un porcentaje de
compatibilidad. Las pruebas nuevas de I.3.M comprueban las fronteras
de alias, JSX, const enum, decoradores, using y sobrecargas.

| Pendiente o frontera explícita | Dependencia / hito de destino |
| --- | --- |
| Resolución de espacios valor/tipo, ámbitos, referencias cruzadas, alias de tipo implícitos y módulos importados, validación de referencias ambientales | I.4 (binder y checker base); I.6 para resolución externa |
| Fusión namespace con clase/función/enum, enum entre cuerpos separados y const enum | I.4 para símbolos; I.5 para checker/transformaciones |
| Desestructuración exportada de namespace, formas de inicializador enum y super no soportadas, parámetro this runtime, decoradores y using | I.5, ampliar gramática y transformaciones con pruebas según target |
| require/export = de ejecución, export as namespace, declaración default ambiental anónima y sintaxis restante de .d.ts | I.6, resolver y contratos de interoperabilidad/declaraciones; backend CJS solo con decisión explícita |
| JSX/TSX, ambigüedad con genéricos, runtime JSX | I.7 |
| React/Vite con tipado y dependencias reales | I.8 |
| Cobertura de casos no inventariados, conformidad, rendimiento | I.10 |

### Entregas de I.4

- **I.4.A — Infraestructura del binder:** tablas unitarias inmutables de
  símbolos y contribuciones, espacios valor/tipo/namespace, scopes y
  fronteras var, parámetros, firmas, genéricos, mapped/infer,
  namespaces/enum compartidos (privados separados), alias candidatos,
  export clauses y diagnósticos acumulados de colisión inequívoca.
  API opt-in y CLI check --symbols; contraste TS 7.0.2, pruebas de identidad,
  rangos, aislamiento, CLI, Vite, LSP y paquetes. Sin resolver usos
  ni activar checker, no se modifica AST ni semántica histórica.
- **I.4.B — Resolución local de referencias:** usos de valor, tipo y
  namespace, búsqueda por ámbito/espacio, tablas laterales inmutables y
  contribuciones, distinción propiedad/predicado/declaración/referencia.
  API y CLI --references con --strict-local opcional; comparación TS
  7.0.2, pruebas de identidad y paquetes. Raíces cualificadas, alias e
  implícitos conservados; no se resuelven miembros ni globales externos.
- **I.4.C — Miembros cualificados y alias locales:** tablas compartidas
  namespace/enum, exportaciones privadas vs públicas y espacios finales;
  rutas estáticas de puntos, referencias y destinos inmutables por
  identidad; alias internos memoizados y ciclos con pila iterativa,
  externos/ambigüedades/propiedades ordinarias diferidos. API/CLI
  --references, pruebas TS 7.0.2 y paquetes; sin checker ni enlace interarchivo.
- **I.4.D — Enlace semántico de módulos locales:** grafo opt-in separado
  del runtime, dependencias exclusivamente de tipo (.csc/.mjs),
  import/export nominal/default/namespace y star, identidad por unidad,
  espacios/contribuciones y restricciones type-only; resolución
  de prefijos y consultas import() de tipo. Diamantes, ciclos nominales,
  stars externos diferidos, diagnósticos localizados; API/CLI
  --semantic-project, contraste TS 7.0.2 y paquetes. Sin checker,
  sin resolución de paquetes ni interoperabilidad legacy ampliada.
- **I.4.E — Modelo semántico de tipos y checker base:** tipos keyword,
  literales, ensanchamiento y estados diferidos explícitos; anotaciones,
  símbolos y alias ligados sobre el grafo de I.4.D, resolución iterativa,
  asignabilidad base null estricta y diagnósticos conservadores.
  API checkTypesProject, CLI --types, pruebas TS 7.0.2 y paquetes.
  No se activa el checker en compilación habitual.
- **I.4.F — Uniones, intersecciones y tipos estructurales base:**
  alternativas canónicas, distribución acotada, arrays/tuplas fijas
  y opcionales readonly, registros e interfaces no genéricas con
  extends compatible; relación estructural ternaria con presupuesto,
  formas de literales cerrados y lecturas estáticas. Tareas iterativas
  de múltiples dependencias, contraste TS 7.0.2 y paquetes.
  No se activa el checker habitual.
- **I.4.G — Firmas de función y constructor y comprobación básica de
  llamadas/retornos:** firmas no genéricas canónicas, parámetros
  anotados, opcionales/default/rest de array, métodos y contratos de
  llamada/construcción de objetos/interfaces, varianza inicial y
  diagnósticos opt-in de retorno, argumentos, aridad y construcción.
  Comparación TS 7.0.2, API, CLI y paquetes.
- **I.4.H — Tipos de clases compatibles:** caras de instancia y
  constructor no genéricas, herencia de miembros estáticos y de instancia,
  propiedades de parámetro, constructores explícitos/implícitos, visibilidad,
  readonly, abstract y override base. Relaciones estructurales públicas
  y origen nominal privado/protegido; comprobaciones iniciales y
  contraste TS 7.0.2.
- **I.4.I — Auditoría de cierre I.4:** [informe reproducible](AUDIT-I4I.md).
  Matriz de 4225 relaciones estáticas contra TS 7.0.2, correcciones de
  tipos débiles, intersecciones, visibilidad y diferimiento de prototipos
  y refinamientos estáticos. Invariantes de tipos/grafo, API/CLI, aislamiento
  del checker histórico, Vite/LSP y paquetes.
- **I.5.A — Infraestructura del análisis de flujo:**
  grafos estructurados por programa/función, guardas primitivas, joins y
  salidas anticipadas. Invalidación conservadora y estados diferidos.
- **I.5.B — Ampliación del análisis de flujo:** caminos disyuntivos
  acotados, cortocircuito, truthiness, ternarios, asignaciones literales
  y discriminantes obligatorios simples.
- **I.5.C — Flujo de control estructurado ampliado:** while, do/while,
  for, switch, saltos etiquetados y convergencia acotada; protocolo
  for-in/of, efectos y excepciones aún diferidos.
- **I.5.D — Flujo de excepciones y salidas abruptas:** try/catch/finally,
  manejo de completaciones y guardas sobre catch unknown/any; efectos
  y excepciones implícitas aproximados de forma conservadora.
- **I.5.E — Predicados de tipo y guardas avanzadas:**
  contratos explícitos is/ asserts, llamadas directas, instanceof de
  clases conocidas e in de registros; límites conservadores y
  contraste TS 7.0.2.
- **I.5.F — Genéricos:** parámetros léxicos, plantillas, sustitución
  explícita de aliases, interfaces y firmas, defaults y restricciones
  decidibles; inferencia y clases genéricas aún diferidas.
- **I.5.G — Inferencia genérica inicial:** candidatos directos y
  estructurales, literales, restricciones, defaults y diferimiento
  de contextos o alternativas ambiguas.
- **I.5.H — Sobrecargas:** familias de llamada y construcción,
  prioridad literal, selección acotada, constructores heredados y
  diagnóstico de sobrecarga no aplicable.
- **I.5.I — Inferencia contextual inicial:** parámetros de callbacks
  con contrato único, propagación por posición sintáctica a objetos,
  arrays/tuplas, llamadas y retornos; satisfies de funciones y
  diagnósticos acotados frente a TS 7.0.2.
- **I.5.J — Operadores de tipos avanzados iniciales:** keyof y acceso
  indexado de formas conocidas, claves numéricas, uniones/intersecciones,
  arrays/tuplas, diagnóstico de índice inválido y contraste TS 7.0.2.
- **I.5.K — Operadores dependientes de genéricos:** nodos canónicos
  keyof T y T[K], restricciones/defaults dependientes, especialización
  y composición de plantillas; inferencia directa acotada y contraste TS.
- **I.5.L — Tipos mapeados iniciales:** proyección sobre conjuntos
  finitos de claves, modificadores optional/readonly, especialización
  acotada de registros, grafo inmutable y contraste TS 7.0.2.
- **I.5.M — Tipos mapeados con remapeo de claves:** transformación finita
  de nombres, filtrado por never, plantillas y condiciones primitivas,
  unión de colisiones homogéneas y pruebas diferenciales.
- **I.5.N — Condicionales avanzados, infer y plantillas:** comparación
  estructural decidible, extracción léxica y restringida, patrones
  acotados, intrínsecos de texto finito y contraste TS 7.0.2.
- **I.5.O — Tipos recursivos, clases genéricas e inferencia avanzada:** recursión guardada directa, especialización de caras y bases, inferencia desde instancias y callbacks simples.
- **I.5.P — Transformaciones, targets y capacidades pendientes:** selección explícita ES2020/ES2021/ES2022, separadores y asignaciones lógicas léxicas, fronteras de sintaxis localizada, expresiones primitivas y satisfies escalar.
- **I.5.Q — Auditoría de cierre I.5:** matriz diferencial avanzada, invariantes integrados, mapas de downlevel, comprobación CLI/VSIX y [registro de límites](AUDIT-I5Q.md).

La selección de targets es incremental: la fusión de namespace con
clase/función/enum, const enum, desestructuración exportada de
namespace, this runtime, decoradores, using y downlevel general no
se declaran completados en I.5.P. Quedan inventariados en I.5.Q,
para I.6 cuando dependan del resolver, o conformidad I.10 (antes si
bloquean I.6–I.9).

Desde I.5.N se agrupan entregas funcionales. Cada una exige compilación,
regresiones completas y pruebas diferenciales específicas; el empaquetado
y auditoría general se consolidan en el cierre de bloque o cuando un
cambio los haga necesarios.


### I.6 — Resolución, declaraciones y dependencias

- **I.6.A — Contratos del resolvedor:** clasificación sin IO, consulta
  explícita de paquetes instalados, exports exactos, condiciones ordenadas
  y entradas de tipos separadas. El grafo histórico conserva delegación.
- **I.6.B — Declaraciones externas:** parser ambiental independiente,
  resolución relativa y sustitución JS→declaración acotada, grafo y
  checker optativos, diagnósticos y CLI. No se carga JS externo.
- **I.6.C — Resolución ampliada y bibliotecas de tipos:** patrones de
  exports, declaraciones implícitas, fallback @types, biblioteca parcial
  es-core y globales ambient optativos. Sin paridad completa DOM/Node.
- **I.6.D — Emisión de declaraciones y consumo cruzado:** emisión
  conservadora .d.mts ESM por API/CLI, dependencias de tipo locales y
  contraste TypeScript/CraftScript/Node, sin inferencia general.
- **I.6.E — Bibliotecas estándar y resolución avanzada:** bibliotecas
  ES/DOM/Node parciales, módulos Node seleccionados, imports #,
  arrays y condiciones, typesVersions wildcard; límites explícitos.
- Próximo **I.6.F — Auditoría de cierre e interoperabilidad:** verificar
  conjuntamente resolvedor, declaraciones, bibliotecas y consumo
  cruzado; inventariar las fronteras de conformidad antes de JSX/I.7.
