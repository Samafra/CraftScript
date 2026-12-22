function comprobar(): void {
  try {
    throw "texto";
  } catch (error) {
    const desconocido: number = error;
    if (typeof error === "string") {
      const incorrecto: number = error;
    }
  }
}

function ajustar(valor: string | number): void {
  try {
    valor = 1;
  } finally {
    valor = "texto";
  }
  const incorrecto: number = valor;
}
