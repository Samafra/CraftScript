// 1. Bucle for clásico
print("=== Contando del 0 al 4 ===");
for (let i: number = 0; i < 5; i = i + 1) {
    if (i == 2) {
        continue; // Salta el 2
    }
    if (i == 4) {
        break; // Se detiene al llegar a 4
    }
    print("i = " + i);
}

// 2. Bucle for ... in sobre arreglos
print("=== Lenguajes ===");
const lenguajes: string[] = ["CraftScript", "TypeScript", "JavaScript"];
for (const lang in lenguajes) {
    print("Hola, " + lang);
}
