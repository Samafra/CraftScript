struct Caja<T> {
    contenido: T;

    fn ver(): T {
        return this.contenido;
    }
}

fn tomarPrimero<T>(lista: T[]): T | null {
    if (lista.length == 0) {
        return null;
    }
    return lista[0];
}

const cajaNum = Caja<number> { contenido: 100 };
print(`Caja: ${cajaNum.ver()}`);

const nombres: string[] = ["Ada", "Alan", "Linus"];
const primerNombre = tomarPrimero(nombres);

if (primerNombre != null) {
    print(`Primer nombre: ${primerNombre}`);
}
