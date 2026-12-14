// H.3.A: solo null activa el valor alternativo.
struct Perfil {
  nombre?: string;
  activo?: boolean;
  puntos?: number;
  calcular?: (number) => number;
}

fn buscar(existe: boolean): Perfil|null {
  if (existe) {
    return Perfil{nombre:"", activo:false, puntos:0, calcular:(n)=>n*2};
  }
  return null;
}

let llamadas = 0;
fn alternativa(): number {
  llamadas++;
  return 42;
}

let ausente = buscar(false);
let presente = buscar(true);
print(ausente?.nombre ?? "Anónimo");
print((presente?.nombre ?? "Anónimo") == "");
print(presente?.activo ?? true);
print(presente?.puntos ?? alternativa());
print(llamadas);
print(ausente?.puntos ?? alternativa());
print(llamadas);

fn saludo(nombre?: string): string {
  return nombre ?? "Invitado";
}
fn cantidad(n: number = 5): number {
  return n;
}
print(saludo());
print(saludo("CraftScript"));
print(ausente?.calcular?.(2) ?? cantidad());
print(presente?.calcular?.(3) ?? cantidad());

let valor: number|null = null;
print(valor ?? null ?? 10 + 2);
print((ausente?.activo ?? false) || true);
