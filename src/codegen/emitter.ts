import {
  BlockStmt,
  Expression,
  IfStmt,
  Program,
  Statement,
} from '../parser/ast.js';

export class Emitter {
  private indentLevel = 0;

  public emit(program: Program): string {
    const lines: string[] = ['// Generado automáticamente por CraftScript v0.2', ''];

    for (const stmt of program.body) {
      const emitted = this.emitStatement(stmt);
      if (emitted !== '') {
        lines.push(emitted);
      }
    }

    return lines.join('\n') + '\n';
  }

  private indent(): string {
    return '  '.repeat(this.indentLevel);
  }

  private emitStatement(stmt: Statement): string {
    switch (stmt.kind) {
      case 'Import': {
        const runtimeSpecs = stmt.specifiers.filter((s) => !s.isTypeOnly);
        if (runtimeSpecs.length === 0) {
          return '';
        }

        const specs = runtimeSpecs
          .map((s) => (s.imported === s.local ? s.imported : `${s.imported} as ${s.local}`))
          .join(', ');

        let jsSource = stmt.source;
        if (jsSource.endsWith('.csc')) {
          jsSource = jsSource.slice(0, -4) + '.js';
        } else if (!jsSource.endsWith('.js')) {
          jsSource += '.js';
        }

        return `${this.indent()}import { ${specs} } from ${JSON.stringify(jsSource)};`;
      }

      case 'StructDecl':
        return '';

      case 'Export': {
        if (stmt.declaration.kind === 'StructDecl') {
          return '';
        }
        const emittedDecl = this.emitStatement(stmt.declaration).trimStart();
        return `${this.indent()}export ${emittedDecl}`;
      }

      case 'VarDecl': {
        const keyword = stmt.isConst ? 'const' : 'let';
        const value = this.emitExpression(stmt.initializer);
        return `${this.indent()}${keyword} ${stmt.name} = ${value};`;
      }

      case 'FnDecl': {
        const params = stmt.params.map((p) => p.name).join(', ');
        const body = this.emitBlock(stmt.body);
        return `${this.indent()}function ${stmt.name}(${params}) ${body}`;
      }

      case 'Block':
        return `${this.indent()}${this.emitBlock(stmt)}`;

      case 'If':
        return `${this.indent()}${this.emitIf(stmt)}`;

      case 'While': {
        const cond = this.emitExpression(stmt.condition);
        const body = this.emitBlock(stmt.body);
        return `${this.indent()}while (${cond}) ${body}`;
      }

      case 'For': {
        let init = '';
        if (stmt.initializer) {
          if (stmt.initializer.kind === 'VarDecl') {
            const kw = stmt.initializer.isConst ? 'const' : 'let';
            init = `${kw} ${stmt.initializer.name} = ${this.emitExpression(stmt.initializer.initializer)}`;
          } else {
            init = this.emitExpression(stmt.initializer.expression);
          }
        }
        const cond = stmt.condition ? this.emitExpression(stmt.condition) : '';
        const inc = stmt.increment ? this.emitExpression(stmt.increment) : '';
        const body = this.emitBlock(stmt.body);
        return `${this.indent()}for (${init}; ${cond}; ${inc}) ${body}`;
      }

      case 'ForIn': {
        const kw = stmt.isConst ? 'const' : 'let';
        const iterable = this.emitExpression(stmt.iterable);
        const body = this.emitBlock(stmt.body);
        return `${this.indent()}for (${kw} ${stmt.variable} of ${iterable}) ${body}`;
      }

      case 'Break':
        return `${this.indent()}break;`;

      case 'Continue':
        return `${this.indent()}continue;`;

      case 'Return': {
        if (!stmt.value) {
          return `${this.indent()}return;`;
        }
        return `${this.indent()}return ${this.emitExpression(stmt.value)};`;
      }

      case 'Print':
        return `${this.indent()}console.log(${this.emitExpression(stmt.expression)});`;

      case 'ExprStmt':
        if (stmt.expression.kind === 'StructLiteral') {
          return `${this.indent()}(${this.emitExpression(stmt.expression)});`;
        }
        return `${this.indent()}${this.emitExpression(stmt.expression)};`;
    }
  }

  private emitIf(stmt: IfStmt): string {
    const cond = this.emitExpression(stmt.condition);
    let result = `if (${cond}) ${this.emitBlock(stmt.thenBranch)}`;

    if (stmt.elseBranch) {
      if (stmt.elseBranch.kind === 'If') {
        result += ` else ${this.emitIf(stmt.elseBranch)}`;
      } else {
        result += ` else ${this.emitBlock(stmt.elseBranch)}`;
      }
    }

    return result;
  }

  private emitBlock(block: BlockStmt): string {
    if (block.statements.length === 0) {
      return '{}';
    }

    this.indentLevel++;
    const bodyLines = block.statements
      .map((s) => this.emitStatement(s))
      .filter((line) => line !== '');
    this.indentLevel--;

    return `{\n${bodyLines.join('\n')}\n${this.indent()}}`;
  }

  private emitExpression(expr: Expression): string {
    switch (expr.kind) {
      case 'Literal':
        if (expr.valueType === 'string') {
          return JSON.stringify(expr.value);
        }
        return String(expr.value);

      case 'Identifier':
        return expr.name;

      case 'Grouping':
        return `(${this.emitExpression(expr.expression)})`;

      case 'StructLiteral': {
        const fields = expr.fields
          .map((f) => `${f.name}: ${this.emitExpression(f.value)}`)
          .join(', ');
        return `{ ${fields} }`;
      }

      case 'ArrayLiteral': {
        const elems = expr.elements.map((e) => this.emitExpression(e)).join(', ');
        return `[${elems}]`;
      }

      case 'Index':
        return `${this.emitExpression(expr.object)}[${this.emitExpression(expr.index)}]`;

      case 'Member': {
        const obj = this.emitExpression(expr.object);
        if (expr.object.kind === 'Literal' && expr.object.valueType === 'number') {
          return `(${obj}).${expr.property}`;
        }
        return `${obj}.${expr.property}`;
      }

      case 'Assign':
        return `${this.emitExpression(expr.target)} = ${this.emitExpression(expr.value)}`;

      case 'Unary': {
        if (expr.operator === '-' && expr.operand.kind === 'Unary' && expr.operand.operator === '-') {
          return `-(${this.emitExpression(expr.operand)})`;
        }
        return `${expr.operator}${this.emitExpression(expr.operand)}`;
      }

      case 'Binary': {
        let op: string = expr.operator;
        if (op === '==') op = '===';
        if (op === '!=') op = '!==';
        return `${this.emitExpression(expr.left)} ${op} ${this.emitExpression(expr.right)}`;
      }

      case 'Call': {
        const args = expr.args.map((a) => this.emitExpression(a)).join(', ');
        return `${this.emitExpression(expr.callee)}(${args})`;
      }
    }
  }
}