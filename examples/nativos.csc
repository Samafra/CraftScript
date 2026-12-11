// 1. Métodos de arreglos
let tareas: string[] = ["Lexer", "Parser"];
tareas.push("TypeChecker");
tareas.push("Emitter");
tareas.push(123);

print("Total tareas: " + tareas.length);
print("¿Incluye Parser?: " + tareas.includes("Parser"));
print("Resumen: " + tareas.join(" -> "));

let primeras: string[] = tareas.slice(0, 2);
print("Primeras dos: " + primeras.join(", "));

// 2. Métodos de cadenas y encadenamiento
const entrada: string = "  CraftScript,TypeScript,JavaScript  ";
const partes: string[] = entrada.trim().toUpperCase().split(",");

for (const p in partes) {
    print("- " + p);
}

// 3. Conversión explícita de número a texto
const anio: number = 2026;
print("Año: " + anio.toString());
