import { stripVTControlCharacters } from 'node:util';

// El compilador de referencia puede colorear incluso con stdout en una
// tubería. Normalizar ambos canales sin alterar el diagnóstico original.
export function hasTypeScriptDiagnostic(stdout, stderr) {
  return [stdout, stderr].some(channel =>
    /error TS\d+:/.test(stripVTControlCharacters(channel)));
}
