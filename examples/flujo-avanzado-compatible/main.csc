type Entrada = { clase: "numero"; valor: number } | { clase: "texto"; valor: string };

function calcular(entrada: Entrada): number {
  if (entrada.clase === "texto") return 0;
  const numero = entrada.valor;
  return numero;
}

function ajustar(valor: number | string | null): number {
  if (valor === null || typeof valor === "string") return 0;
  let actual: number | string = "pendiente";
  actual = 42;
  const listo = actual;
  return listo;
}

console.log(calcular({ clase: "numero", valor: 42 }));
console.log(ajustar(1));
