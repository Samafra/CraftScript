import type { Publico, Prefijo, Unificado } from "./modelo.csc";

type Vista = Publico<{ id: number; secreto: boolean }>;
const ausente: Prefijo<Vista> = {};
const incorrecto: Prefijo<Vista> = { dato_id: "texto" };
const imposible: Unificado<"a" | "b"> = { valor: "c" };
type ClaveIncorrecta = Vista["secreto"];
