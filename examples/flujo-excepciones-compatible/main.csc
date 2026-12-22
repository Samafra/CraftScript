function capturar(): number {
  try {
    throw 42;
  } catch (error: unknown) {
    if (typeof error === "number") {
      const numero = error;
      return numero;
    }
    return 0;
  }
}

function ajustar(valor: number | string): number {
  while (typeof valor === "string") {
    try {
      continue;
    } finally {
      valor = 42;
    }
  }
  const resultado = valor;
  return resultado;
}

console.log(capturar());
console.log(ajustar("pendiente"));
