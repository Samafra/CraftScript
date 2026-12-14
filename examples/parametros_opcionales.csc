fn saludar(nombre?: string): string {
  if (nombre == null) {
    return "Hola";
  }
  return "Hola " + nombre;
}

struct Contador {
  base: number;
  fn sumar(incremento?: number): number {
    if (incremento == null) {
      return this.base;
    }
    return this.base + incremento;
  }
}

print(saludar());
print(saludar("Francisco"));

let contador: Contador | null = Contador { base: 10 };
print(contador?.sumar());
print(contador?.sumar(5));

type Transformar = (number?) => number | null;
let transformar: Transformar = (valor?) => valor;
print(transformar());
print(transformar(42));
