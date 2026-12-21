# I.4.I — Auditoría de cierre del análisis compatible

## Reproducción

```sh
npm run audit:types
npm run release:prepare
npm run audit:typescript
node examples/auditoria-tipos-compatible/inspect.mjs
node build/cli.js run examples/auditoria-tipos-compatible/main.csc
```

El corpus automático está en `tests/ecmascript-compatible-type-audit.test.ts`
y las pruebas de aislamiento de Vite/LSP en sus suites respectivas.
El oráculo usa TypeScript 7.0.2 fijado como dependencia de desarrollo,
estricto, sin emit, verbatimModuleSyntax, objetivo ES2022 y módulo NodeNext.
No se importa TypeScript desde el producto ni se cambia la línea base I.0.

## Contraste de relaciones

Matriz de 65 tipos (4225 pares ordenados) de keywords, literales,
uniones/intersecciones, arrays/tuplas readonly, registros, firmas,
métodos y clases/constructores. Se construye una fuente con alias
y declaraciones de origen válidas; cada asignación ocupa una línea
independiente para comparar su diagnóstico TS con isAssignable de
CraftScript. Se distinguen las decisiones de los estados deferred.

| Resultado | Antes | Después |
| --- | ---: | ---: |
| Aceptaciones coincidentes | 555 | 555 |
| Rechazos coincidentes | 2793 | 2807 |
| Aceptaciones incorrectas | 14 | 0 |
| Rechazos incorrectos | 0 | 0 |
| Diferidas | 863 | 863 |
| Total | 4225 | 4225 |

Las 3362 decisiones coinciden en este corpus, no en todo TypeScript;
las 863 relaciones deferidas no son certificaciones de compatibilidad.
La prueba no congela todas las decisiones futuras: exige ausencia
de contradicciones entre las decisivas y el oráculo.

## Hallazgos corregidos adicionales

| Caso | Corrección |
| --- | --- |
| Destinos débiles con miembros privados opcionales y orígenes sin coincidencias (incluidas firmas sin propiedades) | Contar miembros nominales y firmas; exigir coincidencia cuando corresponde. |
| Propiedad estática privada frente a pública opcional | No confundir la proyección pública ausente con una propiedad privada existente. |
| Intersecciones de registros compatibles con opcionales disjuntos | Comprobar la forma conjunta, no la debilidad de cada componente aislado; conservar requisitos de firmas. |
| Refinamiento de miembros estáticos tras rama, escritura o assertion, incluido prototype | Conservar sensibilidad al flujo; no anticipar el CFG ni producir rechazos incorrectos. |
| Miembros implícitos de Object/Function y override de un miembro de prototipo no modelado | Diferir estos casos en vez de concluir ausencia; mantener el rechazo de override sin miembro base conocido. |
| Identidades inválidas en isAssignable | RangeError para índices fuera de tabla, fraccionarios, no finitos o valores de otro tipo. |

Los casos de flujo, intersecciones y prototipos se contrastan con
fuentes TS independientes además de la matriz. Los tipos de bibliotecas
y los efectos de flujo siguen sin resolverse de forma general.

## Invariantes e integración

- IDs contiguos, aristas válidas y anteriores, tabla cerrada e inmutable;
  caras de clase/firma coherentes y origen de miembros conservado.
- Rangos, símbolos, diagnósticos y resolución de alias/reexportaciones
  consistentes; AST y grafo semántico no se mutan; snapshots de overrides
  separados y análisis repetible.
- API directa, método del compilador, análisis de grafo y JSON CLI
  equivalentes en sus contratos (el JSON de --types omite el grafo
  semántico que se consulta con --semantic-project). Diagnósticos y su
  orden se mantienen con strict-local, módulos ausentes y tipos diferidos.
- Check/build/run históricos no incorporan el checker; las dependencias
  solo tipo no se emiten. Pruebas Vite y LSP verifican explícitamente
  que un error del checker optativo no bloquea la emisión ni se publica
  como diagnóstico histórico del editor.
- Smoke tests de la API instalada, CLI, Vite y VSIX; ejemplo autocontenido
  con tres incompatibilidades esperadas y ejecución válida que imprime 42.

## Límites deliberados y siguiente fase

No se completa la resolución de paquetes/declaraciones .d.ts, bibliotecas
y miembros implícitos, genéricos, sobrecargas, tipos condicionales/mapeados,
fusión, tipos recursivos, inferencia contextual completa, acceso de clase
interno/super, inicialización definida ni análisis de flujo. No se activa
el checker por defecto ni se certifica una conformidad global con TS.
La siguiente propuesta es I.5.A, infraestructura del flujo de control y
refinamientos iniciales. La línea I.0 se conserva sin alterar el corpus.
