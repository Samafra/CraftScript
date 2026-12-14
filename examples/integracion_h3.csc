// H.3.C: composición de los tres operadores con callbacks y genéricos.
struct Perfil {
  nombre?: string;
  activo?: boolean;
  puntos?: number;
  calcular?: (number) => number;
}

fn aplicar<T,R>(n:T, cb:(T)=>R):R {
  return cb(n);
}

let perfil: Perfil|null = null;
print(perfil?.nombre ?? "Anónimo");

perfil ??= Perfil{activo:false,puntos:0};
const actual = perfil;
print(perfil?.activo ?? true);
print(perfil?.puntos ?? 99);

let lecturas = 0;
fn alternativa(): number {
  lecturas++;
  return 7;
}

print(actual.puntos ??= alternativa());
print(lecturas);
let calcular = actual.calcular ??= (n)=>n*2;
print(calcular(3));

let valores: number[]|null = null;
if (valores == null) {
  let copia = valores ?? [];
  copia.push(4);
  print(copia[0]);
}

print(aplicar(10,null ?? ((n)=>n+2)));
let dobles = [1,2].map(null ?? ((n)=>n*2));
print(dobles[1]);

let resultado: number|null = null;
match (0) {
  1 => resultado ??= 20,
  _ => resultado ??= 30
}
print(resultado ?? 0);

async fn cargar(n: number = 5): Promise<number> {
  return n;
}
async fn main(): Promise<void> {
  let datos: (number|null)[] = [null,0];
  print(datos[0] ??= await cargar());
  print(datos[1] ??= await cargar());
}
main();
