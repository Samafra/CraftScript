type Entrada = { clase: "numero"; valor: number } | { clase: "texto"; valor: string };
function comprobar(entrada: Entrada, valor: string | number): void {
  if (entrada.clase === "numero") {
    const error: string = entrada.valor;
  }
}
function comprobarAsignacion(valor: string | number): void {
  valor = "texto";
  const error: number = valor;
}
function comprobarTernario(valor: string | number): void {
  const error: boolean = typeof valor === "string" ? valor : 0;
}
