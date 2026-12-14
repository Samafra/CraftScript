// Omisión y valores explícitos tienen efectos distintos.
fn saludar(nombre: string = "Francisco"): string {
  return "Hola " + nombre;
}
print(saludar());
print(saludar("CraftScript"));

fn total(base: number, extra: number = base * 2): number {
  return base + extra;
}
print(total(5));
print(total(5, 0));

fn etiqueta(valor: string | null = "Predeterminado"): string | null {
  return valor;
}
print(etiqueta());
print(etiqueta(null));

struct Contador {
  base: number;
  fn sumar(cantidad: number = this.base): number {
    return this.base + cantidad;
  }
}
let contador = Contador{base: 10};
print(contador.sumar());
print(contador.sumar(0));

// '=' en una firma indica omisión sin null implícito.
type Transformar = (number=) => number;
let doble: Transformar = (n = 21) => n * 2;
print(doble());
print(doble(7));

let llamadas = 0;
fn siguiente(): number {
  llamadas += 1;
  return llamadas;
}
fn obtener(valor: number = siguiente()): number {
  return valor;
}
print(obtener(0));
print(obtener());
print(obtener());

async fn consultar(valor: number = 99): Promise<number> {
  return valor;
}
async fn main(): Promise<void> {
  print(await consultar());
}
main();
