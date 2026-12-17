# I.2.N — Auditoría de consolidación ECMAScript

## Objeto y reproducibilidad

Esta auditoría complementa I.2.G–M; no sustituye ni modifica la línea
base de TypeScript I.0. Ejecutar desde el clon:

```sh
npm run audit:ecmascript
npm run audit:typescript
npm run release:prepare
npm run release:verify
node build/cli.js run examples/auditoria-ecmascript/main.csc
```

El nuevo corpus de `tests/ecmascript-audit.test.ts` usa Node como
oráculo independiente exclusivamente en desarrollo. Incluye:

- 136 fuentes sintácticas (aceptación y rechazo) cruzando contextos
  de clases, private names, ASI, arrow functions, NoIn, módulos,
  desestructuración, escapes, control y regexp. Para fuentes aceptadas
  conserva el AST normalizado, comprueba la estabilidad de la emisión
  y vuelve a analizar el JS emitido con Node.
- 179 comparaciones de ejecución: coerción, igualdad, null/undefined,
  NaN, -0, Infinity, bigint, cortocircuito y getters, patrones, evaluación
  de clases/plantillas, llamadas, async/generadores y clases de errores.
  El oráculo evalúa fuentes controladas en contextos VM aislados.
- Paridad de diagnósticos de API, CLI (JSON), Vite (pluginCode, loc)
  y LSP (data) para errores de lexer, parser, export/import, archivo
  ausente, perfil y configuración.
- Grafos reales: identidad física, enlaces simbólicos con base relativa
  distinta, config físico que no puede ocultarse por un alias, ciclo
  ESM y carga dinámica literal dentro del grafo. Comparación de Node,
  run, build cuando es autocontenido, y bundle Vite.
- Ejecución del ejemplo de identidad ESM desde el paquete npm instalado
  de forma aislada y verificación previa de LSP/VSIX.

Las matrices anteriores permanecen activas, con sus diferencias de
referencia documentadas. El corpus nuevo no se extrapola a un porcentaje
de conformidad del lenguaje.

## Hallazgos corregidos

| Caso reproducible | Antes | I.2.N |
| --- | --- | --- |
| Un CSC importa un MJS y un JS delegado vuelve a importar ese MJS | run creaba dos instancias: objetos diferentes y bindings vivos divergentes | El loader remapea las URL originales del grafo aunque el importador sea delegado ESM. |
| Dos rutas a la misma fuente física | check/LSP podían aceptar un grafo que run/build/Vite rechazaban | El linker compartido devuelve MODULE_LINK_ERROR en todos los adaptadores. |
| Alias de un archivo en otra carpeta con diferentes destinos relativos | Se podía comprobar un grafo léxico distinto del físico | Se rechazan enlaces locales cuyo destino difiere desde el origen físico. |
| CSC alias con config compatible en el enlace, nativo en el destino | La selección léxica podía ocultar la configuración física | En detección automática se comprueban ambos perfiles; un config explícito gobierna el grafo. |

La identidad se obtiene mediante el hook opcional `canonicalPath` del
host. El host Node canonicaliza la ruta incluso para buffers que aún no
existen, mediante su ancestro existente. Los hosts virtuales que no
implementan ese hook mantienen el comportamiento léxico. Las claves y
posiciones de origen del grafo no se sustituyen. No se resuelven enlaces
delegados en el checker, ni se impone el perfil CSC a los MJS.

## Límites deliberados y trabajo posterior

- El build CLI emite módulos, no es un bundler y no instala el loader de
  run. Si un paquete o JS delegado importa de nuevo un MJS original
  que ha sido copiado a la salida, puede haber dos instancias. Ahora
  se advierte ante la combinación de MJS copiados e imports delegados
  estáticos/dinámicos; run redirige el mismo módulo ESM, Vite lo empaqueta.
  Los módulos CJS (require), variantes URL con query/hash o atributos
  distintos no se certifican como una misma identidad.
- Dos fuentes físicas distintas con nombres que colisionarían al emitir
  .mjs, o por normalización/case del volumen, siguen siendo rechazadas
  por el plan de salida del CLI. El check del lenguaje no predice todas
  las restricciones del destino de build.
- Los aliases de Vite delegados, paquetes, imports dinámicos no
  pertenecientes al grafo, resolución TS, rutas URL especiales e
  import.meta.url no se certifican como equivalentes entre entornos.
  El emisor estructural no retiene trivia ni pretende preservar
  Function.prototype.toString, ni realiza downlevel.
- El editor es fail-fast; los overrides siguen usando rutas léxicas.
  Cambios de archivos cerrados fuera de las carpetas vigiladas pueden
  requerir otra validación. Vite/Rollup conserva el ID de transformación
  (importador) y expone el origen del error en loc.file y el mensaje.
- No hay checker TypeScript-compatible, sintaxis TS/TSX, JSX, DOM tipado,
  React, bibliotecas .d.ts, completado/hover compatibles, ni formato
  compatible. Tampoco se ha realizado una certificación exhaustiva de
  todas las versiones de ECMAScript o de todos los plugins Vite.

Próxima entrega: I.3.A, infraestructura de AST de tipos y anotaciones
TypeScript básicas sobre el parser compatible, sin alterar el perfil
nativo.
