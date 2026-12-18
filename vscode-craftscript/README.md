# CraftScript para VS Code

Resaltado de sintaxis y diagnósticos para archivos `.csc`. En el perfil
nativo incluye Hover, Ir a definición, autocompletado, formateo y
renombrado seguro (F2).

Con `{"profile":"compatible"}` en `craftscript.json`, el servidor
comprueba sintaxis ECMAScript y anotaciones, alias, objetos, tuplas y firmas
de función, interfaces y cláusulas de herencia/implementación TypeScript
de CSC (I.3.A–D), errores tempranos y enlace local CSC/MJS
mediante el compilador propio. Revalida dependencias editadas (también
sin guardar) y muestra el origen de errores transitivos. No comprueba
tipos TypeScript ni ofrece todavía navegación, autocompletado, renombrado
o formato compatibles; no modifica el texto al guardar.

Instala el archivo VSIX desde **Extensiones → Instalar desde VSIX…**.
No se necesita instalar el CLI: el servidor de lenguaje y el formateador están
incluidos en la extensión. Se activan únicamente en un espacio de trabajo de
confianza. El renombrado rechaza casos ambiguos para evitar cambios parciales.

Código fuente, instrucciones de compilación y licencia:
[Samafra/CraftScript](https://github.com/Samafra/craftscript).

La compatibilidad declarada es VS Code 1.80 o posterior. Comprueba en tu
instalación real que el editor puede ejecutar el servidor incluido.

La versión candidata 1.2.0 incluye los tipos avanzados (alias, literales,
intersecciones, tuplas y propiedades opcionales). Para regenerar los dos
paquetes locales y sus sumas de comprobación, ejecuta
`npm run release:prepare` desde el repositorio.
