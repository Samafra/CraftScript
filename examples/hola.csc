// Programa de prueba v0.1
const lenguaje: string = "CraftScript";
let version: number = 0.1;
let numeros: number[] = [10, 20, 30];

fn sumar(a: number, b: number): number {
    return a + b;
}

fn saludar(nombre: string): void {
    print("Hola desde " + nombre);
}

if (version >= 0.1) {
    saludar(lenguaje);
    print(sumar(numeros[0], numeros[2]));
} else {
    print("Versión antigua");
}