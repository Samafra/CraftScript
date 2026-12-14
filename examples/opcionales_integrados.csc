type Transformar<T> = (T?) => T | null;

struct Entrada<T> {
  datos?: [string, T];
  transformar?: Transformar<T>;

  fn leer(etiqueta?: string): T | null {
    if (etiqueta != null) {
      print(etiqueta);
    }
    return this.datos?.[1];
  }
}

fn buscar(valor?: number): Entrada<number> | null {
  if (valor == null) {
    return null;
  }
  return Entrada<number> {
    datos: ["entrada", valor],
    transformar: (n?) => n
  };
}

fn aplicar(entrada?: Entrada<number>, cambio?: number): number | null {
  return entrada?.transformar?.(cambio);
}

let presente = buscar(42);
let ausente = buscar();
print(presente?.datos?.[1]);
print(presente?.leer());
print(ausente?.leer("No se debe imprimir"));
print(aplicar(presente));
print(aplicar(presente, 0));
print(aplicar());

async fn consultar(valor?: number): Promise<number | null> {
  return valor;
}

async fn probar(callback?: ((number?) => Promise<number | null>)): Promise<void> {
  print(await callback?.());
  print(await callback?.(7));
}

async fn main(): Promise<void> {
  await probar();
  await probar(consultar);
}
main();
