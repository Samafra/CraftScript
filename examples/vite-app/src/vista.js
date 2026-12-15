// Adaptación del navegador: el cálculo permanece en CraftScript.
export function mostrar(n) {
  document.getElementById('resultado').textContent = String(n);
}

export function alPulsar(callback) {
  document.getElementById('calcular').addEventListener('click', callback);
}
