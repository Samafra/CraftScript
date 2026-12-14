# CraftScript para VS Code

Resaltado de sintaxis para archivos `.csc`, diagnósticos, Hover, Ir a definición,
autocompletado, formateo y renombrado seguro (F2).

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
