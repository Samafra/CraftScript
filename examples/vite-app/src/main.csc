// El DOM aún no tiene declaraciones estándar en el perfil nativo.
// El módulo externo JS se describe mediante su contrato.
declare module "./vista.js" {
  fn mostrar(n: number): void;
  fn alPulsar(callback: () => void): void;
}

import { calcular } from "./calculos";
import { mostrar, alPulsar } from "./vista.js";

fn actualizar(): void {
  mostrar(calcular(6));
}

actualizar();
alPulsar(actualizar);
