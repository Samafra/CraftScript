import { identidad, limitar } from "./modelo.csc";
import type { Caja, Par } from "./modelo.csc";

const caja: Caja<number> = { valor: "texto" };
type Restriccion = Par<string>;
type Aridad = Caja<number, string>;
const argumento = identidad<number>("texto");
const restriccion = limitar<string>("texto");
