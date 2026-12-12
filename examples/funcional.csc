struct Tarea {
    titulo: string;
    completada: boolean;
}

const tareas: Tarea[] = [
    Tarea { titulo: "Lexer y Parser", completada: true },
    Tarea { titulo: "TypeChecker", completada: true },
    Tarea { titulo: "LSP en VS Code", completada: false }
];

const pendientes: string[] = tareas
    .filter((t) => !t.completada)
    .map((t) => t.titulo.toUpperCase());

print("Pendientes: " + pendientes.join(", "));

const buscada = tareas.find((t) => t.titulo.includes("Type"));
if (buscada != null) {
    print("Encontrada: " + buscada.titulo);
}
