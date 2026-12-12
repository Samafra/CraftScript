fn clasificar(codigo: number): string {
    return match (codigo) {
        200 | 201 => "Éxito",
        400 | 404 => "Error de cliente",
        500 => "Error del servidor",
        _ => "Código desconocido"
    };
}

let usuario: string | null = null;
match (usuario) {
    null => print("Sesión anónima");
    _ => print("Sesión: " + usuario.toUpperCase());
}

print(clasificar(201));
print(clasificar(404));
