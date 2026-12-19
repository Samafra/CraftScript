import type { EcmaBlock, EcmaExpression, EcmaStatement } from './ecmascript-ast.js';

/** Identidad sintáctica de claves de sobrecarga, sin evaluar nombres de
 * símbolos ni expresiones. Una clave dinámica no es comparable sin checker. */
export function overloadKey(key: EcmaExpression, computed: boolean): string | null {
  if (key.kind === 'PrivateIdentifier') return computed ? null : '#' + key.name;
  if (key.kind === 'Literal' && ['string','number'].includes(key.literalKind)) return 'name:' + String(key.value);
  if (key.kind === 'Identifier') return (computed ? 'ref:' : 'name:') + key.name;
  if (computed && key.kind === 'MemberExpression' && !key.computed && !key.optional && key.property.kind === 'Identifier') {
    const base = overloadKey(key.object, true);
    return base?.startsWith('ref:') ? base + '.' + key.property.name : null;
  }
  return null;
}

function isDirectSuper(statement: EcmaStatement): boolean {
  if (statement.kind !== 'ExpressionStatement') return false;
  let expression = statement.expression;
  while (expression.kind === 'ParenthesizedExpression') expression = expression.expression;
  return expression.kind === 'CallExpression' && expression.callee.kind === 'Super';
}

export interface ConstructorInitialization {
  block: EcmaBlock;
  /** Posición de inserción (antes de la sentencia con este índice). */
  index: number;
}

/** ES2022: los campos se crean al inicializar la instancia; las asignaciones
 * se insertan tras el prólogo de directivas o tras super(). Como TypeScript
 * reconoce también un super directo en try, se conserva ese ámbito.
 * No se presupone una ruta segura para llamadas condicionales/expresiones. */
export function constructorInitialization(body: EcmaBlock, derived: boolean): ConstructorInitialization | undefined {
  if (!derived) {
    let index = 0;
    while (index < body.body.length) {
      const statement = body.body[index];
      if (statement.kind !== 'ExpressionStatement' || statement.expression.kind !== 'Literal' ||
          statement.expression.literalKind !== 'string') break;
      index++;
    }
    return { block: body, index };
  }
  for (let i = 0; i < body.body.length; i++) {
    const statement = body.body[i];
    if (isDirectSuper(statement)) return { block: body, index: i + 1 };
    if (statement.kind === 'TryStatement') {
      const inner = constructorInitialization(statement.block, true);
      if (inner) return inner;
    }
  }
  return undefined;
}
