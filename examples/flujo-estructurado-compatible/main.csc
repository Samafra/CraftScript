type Entrada = { clase: "numero"; valor: number } | { clase: "texto"; valor: string };

function ajustar(valor: number | string): number {
  while (typeof valor === "string") {
    valor = 42;
    continue;
  }
  const numero = valor;
  return numero;
}

function extraer(entrada: Entrada): number {
  switch (entrada.clase) {
    case "numero":
      const resultado = entrada.valor;
      return resultado;
    default:
      return 0;
  }
}

console.log(ajustar("pendiente"));
console.log(extraer({ clase: "numero", valor: 42 }));
