function comprobar(valor: number | string): void {
  while (typeof valor === "number") {
    const error: string = valor;
    valor = "texto";
  }
  const otro: number = valor;
}

function etiquetas(valor: "a" | "b"): void {
  switch (valor) {
    case "a":
      break;
    default:
      const error: "a" = valor;
  }
}
