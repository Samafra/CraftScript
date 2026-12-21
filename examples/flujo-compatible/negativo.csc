function comprobar(valor: number | string): void {
  if (typeof valor === "number") {
    const error: string = valor;
  } else {
    const otro: number = valor;
  }
}
