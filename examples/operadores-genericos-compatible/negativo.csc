import { leer } from "./modelo.csc";
import type { Identificador, Valor } from "./modelo.csc";

type ClaveIncorrecta = Valor<{ id: number }, "otro">;
type SinId = Identificador<{ etiqueta: string }>;
leer<{ id: number }, "otro">({ id: 42 }, "otro");
leer({ id: 42 }, "otro");
const dato: Valor<{ id: 42 }, "id"> = "texto";
