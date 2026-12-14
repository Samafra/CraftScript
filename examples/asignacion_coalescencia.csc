// H.3.B: asignar solo cuando falta un valor.
struct Perfil {
  nombre?: string;
  activo?: boolean;
  puntos?: number;
  calcular?: (number) => number;
}

let llamadas = 0;
fn alternativa(): number {
  llamadas++;
  return 42;
}

let valor: number|null = null;
valor ??= alternativa();
print(valor + 1);
valor ??= alternativa();
print(llamadas);

const perfil = Perfil{activo:false, puntos:0};
print(perfil.nombre ??= "Anónimo");
print(perfil.activo ??= true);
print(perfil.puntos ??= alternativa());
print(llamadas);

let valores: (number|null)[] = [null, 0];
let indice = 0;
print(valores[indice++] ??= alternativa());
print(indice);
print(valores[1] ??= alternativa());
print(llamadas);

let pareja: [string|null, number|null] = [null, null];
print(pareja[0] ??= "CraftScript");
print(pareja[1] ??= 7);

let cb = perfil.calcular ??= (n)=>n*2;
print(cb(3));
let a: number|null = null;
let b: number|null = null;
print(a ??= b ??= perfil.puntos ?? 5);
