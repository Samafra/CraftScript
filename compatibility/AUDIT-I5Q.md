# I.5.Q — Auditoría de cierre del bloque I.5

## Reproducción

```sh
npm run audit:typescript
npm run release:prepare
npm run release:verify
node examples/auditoria-i5-compatible/inspect.mjs
node build/cli.js run examples/auditoria-i5-compatible/main.csc
```

La preparación ejecuta versión, typecheck, build y toda la suite;
empaqueta CLI/VSIX, instala el tarball offline en un prefijo temporal,
comprueba inventario y bytes de build, ejecuta las sondas del producto
instalado y calcula SHA-256. No publica versiones ni modifica ramas
desde los scripts. Las sondas de I.5.Q incluyen la CLI instalada y el
LSP del VSIX para los destinos y el checker optativo. La verificación
independiente comprueba las sumas y vuelve a probar los paquetes.

## Contraste diferencial

El oráculo continúa siendo TypeScript 7.0.2 fijado como dependencia
de desarrollo. Se usa `strict`, ES2022, NodeNext, sin emit para
la matriz y el ejemplo tipado; ES2020 para el contraste de emisión
de I.5.P. No se importa TypeScript desde el producto.

La matriz I.4.I se mantiene sin alterar. I.5.Q añade 44 tipos
concretos (1936 pares ordenados) de alias e interfaces recursivos,
clases genéricas con miembros públicos/privados y herencia, caras
constructoras, mapeados/remapeados, condicionales, keyof, acceso
indexado, plantillas, arrays y tipos básicos. Cada declaración
de origen es válida y cada asignación ocupa su propia línea.
Solo se clasifica la relación decidida; deferred no equivale a yes.

| Resultado | I.4.I | I.5.Q | Total |
| --- | ---: | ---: | ---: |
| Aceptaciones coincidentes | 555 | 364 | 919 |
| Rechazos coincidentes | 2807 | 961 | 3768 |
| Diferidas | 863 | 611 | 1474 |
| Decisiones contradictorias | 0 | 0 | 0 |
| Pares | 4225 | 1936 | 6161 |

El corpus de I.5.Q exige ausencia de contradicciones y un mínimo de
1300 relaciones decididas, no congela todas las decisiones futuras.
No se extrapola ninguna cifra a toda la gramática de TypeScript.
La línea base I.0 del perfil nativo permanece intacta.

## Composición, invariantes y emisión

- Ejemplo integrado con contrato exclusivamente de tipo, clase genérica,
  construcción e inferencia, sobrecarga, predicado/flujo, tipos mapeados
  y condicionales, autorreferencia guardada, acceso indexado y operadores.
  Tres módulos semánticos, dos módulos de ejecución; seis diagnósticos
  negativos contrastados por línea contra TS.
- Tabla inmutable y cerrada: IDs contiguos, aristas anteriores, ligaduras
  infer congeladas, caras de clase y firmas coherentes, referencias
  recursivas ligadas en el corpus válido. El grafo semántico y snapshots
  no se mutan; mismas consultas mediante API y análisis del grafo.
- El checker avanzado continúa optativo. check/build/run y el LSP
  histórico no bloquean por sus diagnósticos de tipo; el target explícito
  sí puede rechazar sintaxis sin transformación disponible.
- La bajada ES2020 conserva sombra léxica, evaluación condicional,
  nombre inferido y línea de error original a través de un mapa V3
  realmente consumido por Node. Los targets no seleccionan polyfills.
- La comprobación de los paquetes incluye fixtures I.5.M–P e I.5.Q,
  API, CLI, Vite, LSP y formateador, aislamiento de dependencias de
  desarrollo y contenido íntegro. El corpus automático no sustituye
  una certificación de todas las plataformas o una instalación visual
  del VSIX en macOS Monterey.

## Inventario pendiente y decisión de alcance

Se cierra I.5 como bloque incremental, no como checker completo.
Los siguientes casos permanecen diferidos o explícitamente rechazados:

| Familia | Frontera actual / dependencia |
| --- | --- |
| Resolución y librerías | Paquetes, exports/imports complejos, `.d.ts`, lib ES/DOM/Node y globales externos: objetivo I.6. Sin backend CommonJS implícito. |
| Inferencia y tipos | Index signatures generales, recursión mutua/no regular/no guardada, parámetros const/varianza, firmas genéricas polimórficas, inferencia contextual y callbacks complejos, mapeados y condicionales abiertos: ampliar con evidencia, no inventar any. |
| Clases y namespaces | Miembros genéricos, acceso protegido complejo, inicialización definida, fusiones class/function/enum/namespace, enums separados y const enum; este último necesita resolución e inlining correctos, incluida interoperabilidad I.6. |
| Flujo y expresiones | Iteración for-in/of, efectos y excepciones implícitas, alias/capturas, estrechamiento complejo, operadores con coerción, spreads y contratos de librería: se mantienen límites conservadores. |
| Emisión y sintaxis | Desestructuración exportada de namespace, receptor this runtime, decoradores, using, downlevel general, destinos anteriores a ES2020: fuera del subconjunto certificado. |
| Herramientas/ecosistema | JSX/TSX, React/Vite real, servicios de editor e incrementalidad: I.7–I.9. |

Los casos que no dependan del resolver se llevarán al inventario de
conformidad I.10 o se adelantarán si bloquean I.6–I.9. No se elimina
ninguna capacidad del objetivo final. La próxima entrega propuesta,
I.6.A, comienza el resolver de módulos compatible y los contratos
de resolución de dependencias; se mantiene el motor propio y
`main` protegida.
