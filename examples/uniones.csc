struct Perfil {
    alias: string;
}

fn mostrarPerfil(p: Perfil | null): void {
    if (p == null) {
        print("Sin perfil activo");
        return;
    }
    print("Perfil: " + p.alias.toUpperCase());
}

let actual: Perfil | null = null;
mostrarPerfil(actual);

actual = Perfil { alias: "samafra" };
mostrarPerfil(actual);