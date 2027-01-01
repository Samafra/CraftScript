# Historial de cambios

## 1.2.0 — candidata en develop

Esta versión reúne las ampliaciones de tipos del bloque G y la preparación
local de distribución del bloque H. No está publicada en npm ni Marketplace.

### Añadido

- I.6.E: bibliotecas originales parciales es-core, es-collections, es-async, host, dom y node; contratos de path/fs/os optativos sin cargar JS, imports # exactos/patrones, arrays de exports/imports, condiciones adicionales y typesVersions wildcard. Contraste Node/TypeScript de resolución; sin paridad completa de librerías o NodeNext.

- I.6.D: emisión propia conservadora de contratos .d.mts ESM, API emitCompatibleDeclarations y build --declaration; firmas, dependencias privadas, genéricos, sobrecargas, clases, enums constantes, reubicación de imports de tipo y validación de salidas. Consumo cruzado TypeScript/CraftScript/Node sin dependencia runtime de TypeScript.

- I.6.C: patrones de exports, candidatos declarativos implícitos, fallback @types, biblioteca original parcial es-core y declaraciones globales optativas con prioridad local, diagnósticos de ambigüedad y CLI --lib/--lib-declaration. Sin emisión de contratos ni ejecución externa.

- I.6.B: carga optativa de declaraciones externas .d.ts/.d.mts/.d.cts en el grafo semántico y checker, parser ambiental separado, sustitución JS→declaración, reexports e identidad, diagnósticos de contrato y CLI --external-declarations; sin cambios de emisión ni carga de JS. Contraste Node/TypeScript y paquete instalado.

- I.6.A: resolvedor opt-in de contratos de módulos, clasificación compartida, búsqueda ascendente de paquetes, autorreferencia, exports exactos y condicionales, rutas independientes runtime/declaraciones y resultados conservadores. API pública y contraste Node/TypeScript; sin activar la carga semántica externa.

- I.5.Q: auditoría de cierre del checker avanzado, matriz diferencial de 1936 relaciones, composición entre módulos, mapa de downlevel, fixtures de paquetes y registro explícito de límites pendientes.

- I.5.P: targets explícitos ES2020/ES2021/ES2022 en el perfil compatible, downlevel acotado y diagnósticos de frontera, integración CLI/Vite/LSP y resultados de expresiones primitivas; contraste TS 7.0.2.

- I.5.O: recursión directa guardada, clases y constructores genéricos, herencia especializada e inferencia desde instancias y retornos simples; contraste TS 7.0.2.

- I.5.N: condiciones estructurales, infer léxico y restringido, extracción de tipos de patrones acotados, plantillas de texto e intrínsecos finitos; contraste TS 7.0.2.
- I.5.M: remapeo as, filtrado never, plantillas finitas, selección condicional primitiva, colisiones homogéneas y pruebas diferenciales TS 7.0.2.
- I.5.L: tipos mapeados finitos con parámetros léxicos, modificadores readonly/optional, proyecciones genéricas de registros, especialización acotada y contraste TS 7.0.2.
- I.5.K: representación simbólica de keyof T y T[K], restricciones y defaults dependientes, sustitución y composición, proyecciones con cotas, inferencia directa acotada, pruebas de grafo y contraste TS 7.0.2.
- I.5.J: operadores keyof y acceso indexado acotados, identidad de claves numéricas, formas conocidas, tuplas/arrays, opcionales, diagnóstico de índice inválido y typeof de const literal local; contraste TS 7.0.2 y paquetes.
- I.5.I: inferencia contextual inicial por posición AST, parámetros de callbacks en contratos únicos, llamadas/construcciones, destinos estructurales, retornos y satisfies de funciones; contraste TS 7.0.2 y paquetes.
- I.5.H: familias de sobrecargas de funciones, objetos/interfaces, métodos y constructores; prioridad literal sintáctica, selección acotada, constructor heredado, diagnóstico de sobrecarga no aplicable, contraste TS 7.0.2 y paquetes.
- I.5.G: inferencia inicial de argumentos genéricos, candidatos directos y estructurales, ensanchamiento, cotas y defaults, continuación acotada del grafo de tareas, contraste TS 7.0.2 y paquetes.
- I.5.F: identidades de parámetros, plantillas de alias/interfaces/firmas, sustitución explícita, defaults y restricciones decidibles, diagnóstico de aridad de tipos, contraste TS 7.0.2 y paquetes.
- I.5.E: contratos de predicado explícitos y asserts, guardas directas con identidad léxica, instanceof de clases conocidas, in de registros, aristas excepcionales y diferimiento conservador. Contraste TS 7.0.2, API, CLI y paquetes.
- I.5.D: CFG de try/catch/finally, aristas excepcionales, catch unknown/any y guardas léxicas, completaciones normales y abruptas pendientes, sustitución por finally y combinación de hechos por AST. Presupuesto de expansión, contraste TS 7.0.2, API, CLI y paquetes.

- I.5.C: CFG cíclico para while/do/for, punto fijo acotado con informe de convergencia, break/continue y etiquetas; switch con dispatch literal, default, fallthrough y discriminantes. Contadores locales simples, for-in/of estructurales con protocolo diferido y salidas opacas. Contraste TS 7.0.2, API, CLI y paquetes.

- I.5.B: caminos disyuntivos acotados, cortocircuito lógico/coalescencia, negación/truthiness y ternario; actualización por asignación literal, discriminantes obligatorios de registros y unión de caminos. Contraste TS 7.0.2 y paquetes, diferimiento explícito de efectos y valores de expresiones no modelados.

- I.5.A: grafos de flujo estructurados optativos por módulo/función, guardas primitivas de igualdad estricta y typeof, joins y salidas anticipadas; refinamientos por identidad léxica y diferimiento de construcciones no modeladas. API, CLI, comparación TS 7.0.2 y paquetes.

- I.4.I: auditoría de cierre del checker opt-in, matriz de 4225 relaciones contra TS 7.0.2, correcciones de tipos débiles/intersecciones, visibilidad estática, refinamiento conservador y prototipos; invariantes, snapshots, paridad API/CLI, aislamiento Vite/LSP y paquetes. Nueva orden audit:types.
- I.4.H: tipos separados de instancia y constructor de clases no genéricas, propiedades/métodos/propiedades de parámetro, miembros estáticos y no públicos, herencia simple de ambos lados y origen nominal. Comprobaciones iniciales de construcción, implements, extends, override, miembros abstractos, acceso externo y readonly; checker opt-in, contraste TS 7.0.2 y paquetes.
- I.4.G: firmas no genéricas de llamada/construcción, parámetros anotados, opcionales, default y rest de array, métodos y firmas en objetos/interfaces, retorno explícito e inferencia sencilla, relaciones iniciales de varianza y diagnósticos opt-in de argumentos, aridad y retorno. Contraste TS 7.0.2 y paquetes; no activa el checker histórico.
- I.4.F: uniones e intersecciones canónicas y distribución acotada; arrays, tuplas fijas/opcionales readonly, registros e interfaces no genéricas con extends compatible. Relación estructural ternaria, inferencia y forma contextual de literales cerrados, as const, lecturas estáticas y evaluación de dependencias múltiples iterativa. Contraste TS 7.0.2, CLI/API y paquetes; checker opt-in, sin genéricos ni flujo.

- I.4.E: modelo de tipos compatible opt-in con identidad canónica, primitivos/especiales, literales exactos, ensanchamiento y diferimiento explícito. Hechos por nodo/símbolo, aliases y consultas sobre el grafo I.4.D, resolución iterativa, asignabilidad ternaria y diagnósticos iniciales; API checkTypesProject y CLI --types. Contraste TS 7.0.2 y paquetes instalados; sin activar checker histórico, tipos estructurales, genéricos ni flujo.

- I.4.D: grafo semántico opt-in de módulos locales .csc/.mjs, incluidas dependencias solo tipo y consultas import()/typeof de tipo; símbolos por unidad, contribuciones y restricciones type-only, import/export nominal/default/namespace, stars, diamantes, ambigüedades y ciclos nominales iterativos. API resolveProject, CLI --semantic-project, contraste TS 7.0.2 y paquetes instalados; sin checker ni cambios del grafo de ejecución.

- I.4.C: segunda pasada opt-in de miembros cualificados namespace/enum y alias internos; destino y segmentos inmutables, espacios finales, exportaciones/privados, DFS iterativo con ciclos, aliases externos/propiedades ordinarias diferidos y diagnóstico localizado opcional. API/CLI --references ampliadas, contraste TS 7.0.2 y paquetes instalados. Sin enlace semántico interarchivo ni checker.

- I.4.B: resolución local opt-in de referencias en los espacios valor/tipo/namespace; roles de uso, raíz cualificada, selección de contribuciones y diagnósticos de mundo cerrado opcionales. Alias, globales e implícitos pendientes sin símbolos inventados. API y CLI check --references [--strict-local], pruebas de identidad, comparación TS 7.0.2 y paquetes instalados; sin checker ni cambio en ejecución histórica.

- I.4.A: infraestructura opt-in del binder compatible: símbolos y contribuciones valor/tipo/namespace, ámbitos léxicos/var, genéricos y firmas, tablas compartidas de namespaces/enum, alias pendientes, diagnóstico acumulado y consultas por identidad sin mutación AST. API y check --symbols JSON unitario; compilación nativa/compatible, Vite/LSP históricos intactos. Sin resolución de usos, inferencia ni checker.

- I.3.M: import = interno local/exportado con valor demostrable, alias dentro de namespaces, import type = require y export = ambiental en módulo literal. AST, diagnósticos CommonJS explícitos, emisión y grafo ESM; comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes. Auditoría y cierre del alcance I.3, sin binder/checker ni backend CJS.

- I.3.L: namespaces locales, exportados, punteados, anidados y fusionados; propiedades vivas, ámbitos privados, AST, emisión ESM y separación valor/tipo. Módulos ambientales y declare global sin solicitudes de ejecución. Comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes; sin binder/checker, fusión con otros tipos de declaración ni patrones exportados.

- I.3.K: enum numérico, de cadena, mixto, fusionado y ambient; AST propio, plegado constante acotado y cálculos numéricos, asignación inversa y grafo ESM. Comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes. Sin checker ni resolución entre módulos; const enum se diagnostica hasta disponer de inlining.

- I.3.J: sobrecargas de funciones, métodos y constructores; propiedades de parámetro con modificadores, defaults y opcionalidad. AST propio y borrado de firmas, grafo ESM y campos/asignaciones ES2022; comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes. Super directo (incluido try); sin checker ni selección de sobrecargas.

- I.3.I: clases abstractas, modificadores y miembros opcionales, firmas abstractas, campos declare, declaraciones ambientales de variable/función/clase y anotaciones catch. AST propio, borrado, grafo ESM y pruebas diferenciales/paquetes; sin checker.
- I.3.H: import/export type, specifiers mixtos, export type * y namespaces de tipo. Flags AST, borrado verbatimModuleSyntax y grafo ESM de valores; comparación TS 7.0.2, API/CLI/Vite/LSP y paquetes. Sin binder/checker de tipos.
- I.3.G (entrega agrupada): as, as const, aserción angular, satisfies, no-null, asignación definida y predicados is/asserts (incluido this). AST propio, disambiguación genérica, borrado con precedencia y cortocircuito, API/CLI/Vite/LSP y paquetes; comparación TS 7.0.2. Sin checker/narrowing.
- I.3.F (entrega agrupada): condicionales e infer con restricciones, acceso indexado, operadores keyof/unique/typeof, tipos mapeados con remapeo y modificadores, plantillas de tipos, import() exclusivamente de tipo y claves computadas estáticas. AST propio, borrado y mapas; pruebas diferenciales TS 7.0.2, profundidad, API/CLI/Vite/LSP/paquetes. Sin binder/checker.
- I.3.E (entrega agrupada): genéricos con parámetros, restricciones, defaults, sintaxis const/in/out y argumentos anidados; alias/interfaces, funciones/flechas/métodos, clases/herencia, firmas, llamadas/new/plantillas y especializaciones. Scanner type-open/type-close, disambiguación de comparaciones, AST y borrado estructural, mapas y profundidad. API/CLI/Vite/LSP/paquetes, pruebas diferenciales TS 7.0.2. Sin inferencia, sustitución ni checker. Hoja de ruta agrupada I.3–I.10 y J.

- I.3.D: interfaces locales/exportadas/default, herencia múltiple, propiedades/firmas estructurales, `implements` de clases y expresiones de clase y tipo polimórfico `this`. AST, borrado sin bindings ESM, conservación de rangos/directivas y profundidad. API/CLI/Vite/LSP/paquetes y comparación con TS 7.0.2; sin fusión, genéricos ni checker compatible.

- I.3.C: tipos de función/callback y constructor (incluido abstract new), firmas de método, llamada y construcción en objetos; parámetros anotados, opcionales, rest, desestructuración sin expresiones y this de firma. AST propio, precedencia, borrado estructural y protección de profundidad; comparación con TS 7.0.2 y pruebas API/CLI/Vite/LSP/paquetes. Sin checker compatible.

- I.3.B: alias de tipo locales y exportados, objetos de tipo con propiedades opcionales/readonly y firmas de índice, tuplas etiquetadas/opcionales/rest y arrays/tuplas readonly. Nodos propios y rangos, borrado de declaraciones sin exports de ejecución, protección de directivas y profundidad. API/CLI/Vite/LSP y paquetes instalados verificados, comparación con TS 7.0.2. Sin resolución/checker de tipos.

- I.3.A: AST propio de tipos y anotaciones TypeScript básicas (variables, parámetros, retornos y campos; primitivas, referencias, literales, array, unión e intersección). APIs parseTypeScriptSource/emitTypeScriptSource, borrado estructural y mapas; CLI/Vite/LSP compatible para CSC, MJS/ECMAScript estricto y perfil nativo intactos. Comparación de ejecución con TypeScript 7.0.2 y ejemplo instalado. Sin checker compatible.

- I.2.N: auditoría ECMAScript (136 sondas sintácticas y 179 de ejecución), paridad entre adaptadores, comando audit:ecmascript y ejemplo instalado. El loader de run reutiliza módulos ESM compilados desde importadores delegados; el linker comparte la comprobación de identidades y bases físicas (incluidos perfiles de destino). Build avisa de posibles instancias duplicadas al cruzar la frontera de módulos delegados con MJS copiados. Corpus I.0 y perfil nativo sin cambios.

- I.2.M: diagnósticos ECMAScript compatibles en el LSP incluido en el VSIX; selección por config, buffers CSC/MJS sin guardar, revalidación selectiva de importadores y configuraciones, origen de errores transitivos y rangos UTF-16. Comprobación de perfil también en overrides, ejemplo ejecutable y pruebas de cliente/protocolo/VSIX. Formato y servicios semánticos compatibles pendientes; perfil nativo intacto.

- I.2.L: Vite selecciona el motor ECMAScript compatible por configuración, transformación en memoria con enlace local y mapas, resolución delegada a Vite, comprobación de aliases contradictorios, recarga completa de fuentes/configs observados y ejemplo HTML con callbacks. Pruebas de build, servidor HTTP y tarball instalado; JSX, React y LSP compatibles pendientes.

- I.2.K: CLI selecciona el perfil compatible mediante configuración/--project para check, run y build ESM .mjs. Enlaces locales reescritos durante la emisión, loader de origen para ejecución, mapas con rutas físicas, prevención de colisiones/sobrescrituras y ejemplo multiarchivo. Fmt, Vite, LSP y checker compatible pendientes; perfil nativo predeterminado intacto.

- I.2.J: pipeline experimental createCompatibleCompiler con contrato ECMAScript independiente, grafo local estático .csc/.mjs y overrides, ciclos, enlace de exports y stars, diagnósticos MODULE_LINK_ERROR y dependencias delegadas explícitas. Matriz de enlace contra Node, ejecución ESM y ejemplo CSC instalado. Sin activar adaptadores compatibles ni alterar el perfil nativo.

- I.2.I: emisión estructural ECMAScript a JavaScript ESM desde AST propio mediante emitEcmaSource y emitEcmaProgram, mapas V3 con contenido fuente, pruebas de ida/vuelta y ejecución, y ejemplo CSC instalado. API experimental separada; sin activar el perfil compatible.

- I.2.H: analizador propio de gramática interna de RegExp ECMAScript, con grupos, aserciones, cuantificadores, referencias, escapes, rangos, propiedades Unicode 17.0 y conjuntos v; diagnósticos dentro del patrón, matrices diferenciales y ejemplo CSC instalado. Datos Unicode estáticos con aviso MIT; no se incorpora un motor de RegExp ni se activa el compilador compatible.

- I.2.G: comprobación de errores tempranos de ámbitos y declaraciones ECMAScript, parámetros, catch, for/switch, imports y exportaciones duplicadas/locales inexistentes; auditoría diferencial reproducible de 8.985 combinaciones, diagnósticos y ejemplo CSC instalado. Se documentan excepciones y deuda de regexp; AST público y compilador nativo sin cambios.

- I.2.F: clases ECMAScript (declaraciones/expresiones, herencia, constructores, campos públicos/privados, métodos y bloques estáticos, accesores), métodos de objetos, new, super, new.target y private-in; validación sintáctica contextual y ámbitos privados. AST experimental, pruebas de referencia y ejemplo CSC instalado; compilador compatible aún reservado.

- I.2.E: desestructuración ECMAScript de array/objeto (binding y asignación, alias, claves calculadas, default/rest), patrones de parámetros e iteración/catch, for clásico/in/of/await-of, do/while, switch, try/catch/finally, etiquetas y debugger. AST experimental ampliado, contexto NoIn, validación de destinos y gramática de cobertura. Pruebas y ejemplo CSC instalado; compilador compatible aún reservado.

- I.2.D: imports/exports/reexports ECMAScript, atributos with, import() e import.meta; funciones async/generadoras, flechas async, await/yield, parámetros con default/rest y callbacks. Gramática de cobertura, rangos, diagnósticos y ejemplo CSC de módulos/funciones instalado. Evolución del AST experimental (parámetros discriminados y declaración export nullable), sin activar la compilación compatible.

- I.2.C: primer parser ECMAScript de módulo estricto con AST sintáctico y API `parseEcmaSource`; declaraciones, control de flujo, precedencia, funciones simples/flechas, colecciones, llamadas, opcionales, regexp/plantillas y ASI del subconjunto. Rangos y diagnósticos, tests de AST y ejemplo CSC instalado; todavía sin compilación del perfil compatible.

- I.2.B: scanner contextual incremental `createContextualScanner` para regexp/división, segmentos de plantilla, cierres genéricos, lookahead y restauración del cursor. Conserva los rangos y valores raw/cooked; no habilita todavía parser, ASI ni compilador compatible. Ejemplo CSC y verificación de la API instalada.

- I.2.A: scanner ECMAScript experimental con reglas léxicas por perfil, operadores, números/bigint, identificadores Unicode, cadenas estrictas y rangos originales; API `scanSource`, ejemplo CSC y pruebas contra referencia JS. No habilita todavía la compilación compatible.

- I.1.C: API `transformSource` con mapas y enlaces CSC; primera integración experimental `craftscript/vite` (Vite 7.3.8 como dependencia de desarrollo), servidor y build, módulos CSC/JS/npm ESM declarados, recarga completa y diagnósticos. Ejemplo HTML con cálculo y callback CraftScript; no incluye todavía compatibilidad React/TSX ni HMR granular.

- I.1.B: configuración JSON de proyecto, detección desde el archivo de entrada, selección mediante `--project` y API configurada; diagnóstico común con códigos y salida `check --diagnostics-json`. VS Code usa la misma selección también para formatear y revalida configuraciones guardadas. Se rechazan configuraciones inválidas y perfiles no implementados sin fallback.

- I.1.A: API ESM pública tipada, host de fuentes inyectable, parser de texto y compilación en memoria; selección de perfil explícita (compatible reservado y rechazado). CLI y LSP mantienen el motor nativo y la resolución anterior.
- Verificación de la API y de sus declaraciones desde el tarball instalado sin dependencias de ejecución.

- Auditoría I.0: referencia TypeScript 7.0.2, sondas diferenciales reproducibles y hoja de ruta hacia perfiles nativo/compatible, JSX, React y Vite; no cambia el compilador actual.

- Alias de tipos genéricos, exportables e importables.
- Tipos literales de cadenas, números y booleanos, con narrowing y match exhaustivo.
- Intersecciones de contratos y normalización de combinaciones de literales.
- Tuplas de longitud fija y tipos por posición, con acceso, desestructuración e iteración.
- Propiedades opcionales en structs, interfaces y declaraciones externas.
- Encadenamiento opcional de miembros, llamadas e índices con cortocircuito y resultado null (H.2.A).
- Parámetros opcionales anulables en funciones, métodos, flechas, firmas y declaraciones externas (H.2.B).
- Valores por defecto personalizados, inferencia en flechas y contratos omitibles no anulables (H.2.D).
- Inferencia y especialización contextual de callbacks genéricos, cierres devueltos y callbacks async (H.2.E).
- Ejemplo integrado de las cinco ampliaciones.
- Coalescencia nula `??` con evaluación perezosa, inferencia de uniones, interoperabilidad JS y soporte CLI/VSIX (H.3.A).
- Asignación por coalescencia nula `??=` en variables, propiedades e índices, con cortocircuito y refinamiento local (H.3.B).
- Operador condicional ternario `? :`: precedencia, evaluación exclusiva, unión de resultados, narrowing, contexto de callbacks y soporte CLI/VSIX (H.4.A).
- Preparación local de la pareja de paquetes CLI y VSIX, instalación aislada,
  verificación de contenido y sumas SHA-256.

### Corregido y consolidado

- Pruebas de enums, namespaces, alias y sobrecargas: salida de Node sin colores forzados del terminal; se conserva la comparación exacta.

- Preparación de release en macOS: se excluyen exclusivamente los archivos regulares .DS_Store de Finder del inventario de build local y del copiado al VSIX. La lista estricta del contenido de los paquetes y la comparación byte a byte se conservan.

- I.1.C: el servidor Vite normaliza la raíz física del proyecto y las rutas autorizadas si la raíz es un enlace simbólico (por ejemplo, `/var` en macOS). Regresiones HTTP de transformación y recarga tras editar dependencias, sin desactivar las restricciones del servidor.

- Auditoría I.0: detección de diagnósticos TypeScript independiente de los colores ANSI del terminal (macOS y demás plataformas).

- Auditoría H.3.C: aislamiento de hechos condicionales, contextualización de callbacks coalescidos, contratos refinados a null y efectos de accesores JS.

- Garantías de tipos mutables, refinamientos tras llamadas y condiciones compuestas.
- Inferencia genérica de void, recursión estructural creciente y reutilización del checker.
- Propiedades ausentes y undefined externos representados como null.
- Navegación semántica entre declaraciones homónimas de distintos módulos.
- Resaltado, diagnósticos, formateo, hover y completado de los tipos avanzados.
- Auditoría conjunta de opcionales y completado de cadenas, llamadas e índices (H.2.C).
- Compatibilidad de todas las firmas monomórficas y completado de callbacks de colecciones con sus tipos reales (H.2.E).
- Auditoría H.2.F: receptor de callbacks indexados, selección única y orden de métodos nativos, inferencia de callbacks devueltos y hover de métodos.
- Pruebas de integración H.2 en el CLI instalado y el servidor extraído del VSIX.

### Límites

- El CLI requiere Node 22 o superior; los módulos externos deben respetar sus declaraciones.
- No se añaden métodos opcionales, sobrecargas,
  posiciones opcionales en tuplas ni publicación automática.
- Las comparaciones recursivas no demostrables se rechazan conservadoramente.
- La preparación genera sumas de cada pareja concreta de artefactos; no son
  firmas digitales ni una garantía de igualdad binaria entre plataformas.
