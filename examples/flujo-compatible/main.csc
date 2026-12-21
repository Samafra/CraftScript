function calcular(valor: number | string | null): number {
  if (valor === null) return 0;
  if (typeof valor === "string") return 0;
  const numero = valor;
  return numero;
}
console.log(calcular(42));
