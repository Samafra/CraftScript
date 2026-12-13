import { Lexer } from '../lexer/lexer.js';
import { Parser } from '../parser/parser.js';

export function formatCraftScript(source: string): string {
  // 1. Verificación previa: comprobar que el código original no tenga errores de sintaxis
  try {
    const tokens = new Lexer(source).tokenize();
    new Parser(tokens).parse();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Sintaxis inválida en el archivo: ${msg}`);
  }

  const lines = source.split('\n');
  const formattedLines: string[] = [];
  let indentLevel = 0;
  let inMultiComment = false;
  let previousWasBlank = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      if (!previousWasBlank && formattedLines.length > 0) {
        formattedLines.push('');
        previousWasBlank = true;
      }
      continue;
    }
    previousWasBlank = false;

    // Manejo de comentarios multilínea /* ... */
    if (inMultiComment) {
      formattedLines.push('  '.repeat(indentLevel) + trimmed);
      if (trimmed.includes('*/')) inMultiComment = false;
      continue;
    }
    if (trimmed.startsWith('/*') && !trimmed.includes('*/')) {
      inMultiComment = true;
      formattedLines.push('  '.repeat(indentLevel) + trimmed);
      continue;
    }

    const startsWithClosing = /^(\}|\]|\))/.test(trimmed);
    const lineIndent = startsWithClosing ? Math.max(0, indentLevel - 1) : indentLevel;

    const formattedText = formatLineSpacing(trimmed);
    formattedLines.push('  '.repeat(lineIndent) + formattedText);

    const delta = countBraceDelta(trimmed);
    indentLevel = Math.max(0, indentLevel + delta);
  }

  const result = formattedLines.join('\n').trimEnd() + '\n';

  // 2. Verificación posterior: comprobar que el resultado formateado sea sintácticamente válido
  try {
    const tokens = new Lexer(result).tokenize();
    new Parser(tokens).parse();
    return result;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`El formateador produjo un error de sintaxis: ${msg}`);
  }
}

function countBraceDelta(line: string): number {
  let delta = 0;
  let inString: string | null = null;
  let inTemplate = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inString) {
      if (ch === '\\') { i++; continue; }
      if (ch === inString) inString = null;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '/' && line[i + 1] === '/') break;

    if (ch === '{') delta++;
    if (ch === '}') delta--;
  }

  return delta;
}

function formatLineSpacing(line: string): string {
  if (line.startsWith('//') || line.startsWith('/*')) {
    return line;
  }

  let result = '';
  let inString: string | null = null;
  let inTemplate = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inString) {
      result += ch;
      if (ch === '\\' && i + 1 < line.length) {
        result += line[++i];
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (inTemplate) {
      result += ch;
      if (ch === '\\' && i + 1 < line.length) {
        result += line[++i];
      } else if (ch === '`') {
        inTemplate = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
      result += ch;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      result += ch;
      continue;
    }

    // Comentario inline /* ... */: conservar tal cual
    if (ch === '/' && line[i + 1] === '*') {
      const endIdx = line.indexOf('*/', i + 2);
      if (endIdx !== -1) {
        result += line.slice(i, endIdx + 2);
        i = endIdx + 1;
        continue;
      }
    }

    // Comentario de una línea: conservar tal cual
    if (ch === '/' && line[i + 1] === '/') {
      result += line.slice(i);
      break;
    }

    // Comas y punto y coma: espacio después si no lo hay
    if (ch === ',' || ch === ';') {
      result += ch;
      if (i + 1 < line.length && line[i + 1] !== ' ' && line[i + 1] !== '\n') {
        result += ' ';
      }
      continue;
    }

    // Dos puntos en declaraciones (ej: 'nombre: string')
    if (ch === ':') {
      result += ': ';
      if (i + 1 < line.length && line[i + 1] === ' ') i++;
      continue;
    }

    result += ch;
  }

  return result
    // Estructuras de control y bloques
    .replace(/\b(if|while|for|match)\s*\(/g, '$1 (')
    .replace(/\)\s*\{/g, ') {')
    .replace(/\}\s*else\s*\{/g, '} else {')
    .replace(/\}\s*else\s+if\s*\(/g, '} else if (')
    .replace(/([a-zA-Z0-9_>\]])\s*\{/g, '$1 {')
    // Operadores compuestos de comparación y asignación
    .replace(/\s*=>\s*/g, ' => ')
    .replace(/\s*===\s*/g, ' === ')
    .replace(/\s*!==\s*/g, ' !== ')
    .replace(/(?<!=)\s*==\s*(?!=)/g, ' == ')
    .replace(/(?<![!])\s*!=\s*(?!=)/g, ' != ')
    .replace(/\s*<=\s*/g, ' <= ')
    .replace(/\s*>=\s*/g, ' >= ')
    .replace(/\s*&&=\s*/g, ' &&= ')
    .replace(/\s*\|\|=\s*/g, ' ||= ')
    .replace(/\s*\+=\s*/g, ' += ')
    .replace(/\s*-=\s*/g, ' -= ')
    .replace(/\s*\*=\s*/g, ' *= ')
    .replace(/\s*\/=\s*/g, ' /= ')
    // Asignación simple '=' (protegido para no tocar ==, !=, <=, >=, +=, -=, etc.)
    .replace(/(?<![=!<>+\-*/&|])\s*=\s*(?![=>])/g, ' = ')
    // Lógicos y unión de tipos
    .replace(/\s*&&\s*/g, ' && ')
    .replace(/\s*\|\|\s*/g, ' || ')
    .replace(/(?<![|])\s*\|\s*(?![|])/g, ' | ')
    // Aritméticos binarios (+, -, *, /)
    .replace(/(?<=[a-zA-Z0-9_)\]])\s*([+*])\s*(?=[a-zA-Z0-9_(\[])/g, ' $1 ')
    .replace(/(?<=[a-zA-Z0-9_)\]])\s*(-)\s*(?=[a-zA-Z0-9_(\[])/g, ' $1 ')
    .replace(/(?<=[a-zA-Z0-9_)\]])\s*(\/)\s*(?=[a-zA-Z0-9_(\[])/g, ' $1 ')
    // Comparaciones numéricas (<, >) sin romper genéricos <T>
    .replace(/(?<=[a-zA-Z0-9_)\]])\s*(>|<)\s*(?=[0-9])/g, ' $1 ')
    .replace(/(?<=[0-9])\s*(>|<)\s*(?=[a-zA-Z0-9_(\[])/g, ' $1 ');
}