import { convertir, Caja, CajaEspecial } from "./modelo.csc";

convertir(true);
new Caja(true);
new CajaEspecial(true);
const caja = new Caja(42);
caja.obtener(false);
const incorrecto: string = convertir(42);
