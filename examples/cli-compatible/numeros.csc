// ECMAScript compatible: callback, parámetros por defecto y destructuración.
export const sumar = (valores, multiplicador = 2) =>
  valores.map(n => n * multiplicador).reduce((a, b) => a + b, 0);
