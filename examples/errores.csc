fn buscar(lista: string[], objetivo: string): number {
    for (let i = 0; i < lista.length; i++) {
        if (lista[i] == objetivo) {
            return i;
        }
    }
    throw `No se encontró '${objetivo}'`;
}

try {
    const pos = buscar(["a", "b"], "z");
    print(`Encontrado en ${pos}`);
} catch (err) {
    print(`Aviso: ${err}`);
} finally {
    print("Búsqueda completada");
}
