declare function esTexto(v: unknown): v is string;
declare function afirmarNumero(v: unknown): asserts v is number;
class Numero { valor: number = 42; }

function predicado(v: unknown): void {
  if (esTexto(v)) {
    const incorrecto: number = v;
  }
}

function afirmacion(v: unknown): void {
  afirmarNumero(v);
  const incorrecto: string = v;
}

function instancia(v: unknown): void {
  if (v instanceof Numero) {
    const incorrecto: string = v.valor;
  }
}

function propiedad(v: {valor: number} | {mensaje: string}): void {
  if ("valor" in v) {
    const incorrecto: string = v.valor;
  }
}
