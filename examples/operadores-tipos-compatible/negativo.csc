import type { Campo, Entrada, Registro } from "./modelo.csc";

type Ausente = Registro["ausente"];
type Fuera = Entrada[2];
type IndiceInvalido = Registro[boolean];
const clave: Campo = "inexistente";
const dato: Registro["id"] = "texto";
