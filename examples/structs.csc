struct Direccion {
    ciudad: string;
    pais: string;
}

struct Usuario {
    nombre: string;
    edad: number;
    direccion: Direccion;
}

fn presentar(u: Usuario): void {
    print(u.nombre + " (" + u.edad.toString() + " años) - " + u.direccion.ciudad);
}

let usuarios: Usuario[] = [];

const u1 = Usuario {
    nombre: "Francisco",
    edad: 30,
    direccion: Direccion { ciudad: "Madrid", pais: "España" }
};

const u2: Usuario = Usuario {
    nombre: "Ada",
    edad: 28,
    direccion: Direccion { ciudad: "Londres", pais: "Reino Unido" }
};

usuarios.push(u1);
usuarios.push(u2);

u1.edad = 31;

for (const user in usuarios) {
    presentar(user);
}