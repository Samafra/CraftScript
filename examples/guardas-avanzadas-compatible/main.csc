function esTexto(v: unknown): v is string {
  return typeof v === "string";
}

function afirmarNumero(v: unknown): asserts v is number {
  if (typeof v !== "number") throw "Se esperaba un número";
}

class Numero {
  valor: number = 42;
}

function calcular(v: string | number): number {
  if (esTexto(v)) return 0;
  const resultado = v;
  return resultado;
}

function ajustar(v: unknown): number {
  afirmarNumero(v);
  const afirmado = v;
  return afirmado;
}

function extraer(v: unknown): number {
  if (v instanceof Numero) {
    const campo = v.valor;
    return campo;
  }
  return 0;
}

function leer(v: {valor: number} | {mensaje: string}): number {
  if ("valor" in v) {
    const propiedad = v.valor;
    return propiedad;
  }
  return 0;
}

console.log(calcular(42));
console.log(ajustar(42));
console.log(extraer(new Numero()));
console.log(leer({valor: 42}));
