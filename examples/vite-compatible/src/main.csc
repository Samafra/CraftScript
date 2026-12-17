import { calcular } from "./calculos.csc";

const resultado = document.getElementById("resultado");
const boton = document.getElementById("calcular");
const actualizar = () => {
    resultado.textContent = String(calcular([3, 7, 11]));
};

actualizar();
boton.addEventListener("click", actualizar);
