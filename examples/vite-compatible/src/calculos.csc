import { factor } from "./factor.mjs";

export function calcular(valores, multiplicador = factor) {
    return valores.map(valor => valor * multiplicador).reduce((total, valor) => total + valor, 0);
}
