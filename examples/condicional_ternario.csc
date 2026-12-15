// H.4.A: expresiones condicionales, tipos y evaluación perezosa.
let edad = 21;
print(edad >= 18 ? "Adulto" : "Menor");
print(edad < 12 ? "Niño" : edad < 18 ? "Joven" : "Adulto");

fn longitud(texto?: string): number {
  return texto != null ? texto.length : 0;
}
print(longitud("Craft"));
print(longitud());

struct Perfil { nombre?: string; }
let perfil: Perfil|null = null;
print(perfil?.nombre ?? "Anónimo");

let llamadas = 0;
fn calcular(n: number): number {
  llamadas++;
  return n;
}
print(edad >= 18 ? calcular(42) : calcular(99));
print(llamadas);

let xs = [1, 2, 3];
let resultado = xs.map(edad >= 18 ? (n) => n * 2 : (n) => n + 1);
print(resultado[2]);

fn aplicar<T, R>(cb: (T) => R, valor: T): R {
  return cb(valor);
}
print(aplicar(true ? (n) => n + 1 : (n) => n * 2, 10));

let par: [number, string] = edad >= 18 ? [1, "sí"] : [0, "no"];
print(par[1]);

async fn obtener(n: number): Promise<number> { return n; }
async fn main(): Promise<void> {
  print(edad >= 18 ? await obtener(7) : await obtener(8));
}
main();
