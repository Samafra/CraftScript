import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TypeChecker } from '../src/checker/checker.js';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { CraftError } from '../src/utils/errors.js';

function check(code: string) {
  const tokens = new Lexer(code).tokenize();
  const ast = new Parser(tokens).parse();
  return new TypeChecker().check(ast);
}

describe('TypeChecker', () => {
  it('valida inferencia de tipos, ámbitos, funciones y structs', () => {
    assert.doesNotThrow(() =>
      check(`
        struct User { nombre: string; edad: number; }
        fn doble(n: number): number { return n * 2; }
        const u = User { nombre: "Ada", edad: doble(14) };
        u.edad = 29;
        let lista: number[] = [];
        lista.push(u.edad);
      `)
    );
  });

  it('bloquea errores de tipo, constantes reasignadas y retornos faltantes', () => {
    assert.throws(
      () => check('let x: number = "texto";'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const c = 1; c = 2;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('fn f(a: boolean): number { if (a) { return 1; } }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('valida break/continue fuera de bucles y campos obligatorios de struct', () => {
    assert.throws(
      () => check('for (let i = 0; i < 2; i = i + 1) { fn f(): void { break; } }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct P { x: number; y: number; } const p = P { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('let arr: number[] = [1]; arr.push("mal");'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta null, uniones y type narrowing automático', () => {
    assert.doesNotThrow(() =>
      check(`
        let nombre: string | null = null;
        nombre = "Ada";

        if (nombre != null) {
          print(nombre.toUpperCase());
        } else {
          print("vacío");
        }

        fn procesar(x: string | null): number {
          if (x == null) {
            return 0;
          }
          return x.length;
        }

        let lista: (string | null)[] = ["a", null, "b"];
        let ok: boolean = nombre != null && nombre.length > 0;
      `)
    );
  });

  it('bloquea accesos inseguros a null y limpia narrowing tras reasignar', () => {
    assert.throws(
      () => check('let x: string | null = "hola"; print(x.length);'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('let x: string | null = "hola"; if (x != null) { x = null; print(x.length); }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('let bad: string | void = "a";'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta funciones flecha, tipos función y map/filter/find', () => {
    assert.doesNotThrow(() =>
      check(`
        const doble: (number) => number = (n) => n * 2;
        const nums: number[] = [1, 2, 3, 4];
        const textos: string[] = nums.map((n) => doble(n).toString());
        const pares: number[] = nums.filter((n) => n == 2 || n == 4);
        const encontrado: number | null = nums.find((n) => n > 3);
        const hayMayor: boolean = nums.some((n) => n > 3);
        const todosPos: boolean = nums.every((n) => n > 0);

        struct Boton { label: string; onClick: (string) => void; }
        const btn = Boton {
          label: "Guardar",
          onClick: (msg) => { print(msg); }
        };
        btn.onClick(btn.label);
      `)
    );
  });

  it('detecta errores de inferencia o retorno en lambdas y callbacks', () => {
    assert.throws(
      () => check('const f = (n) => n * 2;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const a: number[] = [1, 2]; a.filter((n) => n + 1);'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const a: number[] = [1, 2]; a.map((n) => { print(n); });'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta match como expresión y sentencia con exhaustividad y narrowing', () => {
    assert.doesNotThrow(() =>
      check(`
        fn codigoTexto(c: number): string {
          return match (c) {
            200 | 201 => "OK",
            404 => "No encontrado",
            _ => "Otro"
          };
        }

        fn longitudSegura(s: string | null): number {
          return match (s) {
            null => 0,
            _ => s.length
          };
        }

        fn siNo(b: boolean): string {
          match (b) {
            true => { return "sí"; }
            false => { return "no"; }
          }
        }
      `)
    );
  });

  it('detecta errores de exhaustividad, tipos y duplicados en match', () => {
    assert.throws(
      () => check('const x: string = match (1) { 1 => "uno" };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const x: string = match (1) { "mal" => "a", _ => "b" };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const x: string = match (1) { 1 => "a", 1 => "b", _ => "c" };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const x: string = match (1) { _ => "a", 1 => "b" };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta template strings y operadores compuestos (++, --, +=, -=, *=, /=)', () => {
    assert.doesNotThrow(() =>
      check(`
        struct Contador { valor: number; }
        let c = Contador { valor: 10 };
        c.valor++;
        c.valor += 5;
        c.valor -= 2;
        c.valor *= 2;
        c.valor /= 2;

        let idx: number = 0;
        ++idx;
        let msg: string = "Hola";
        msg += " mundo";

        const nombre: string | null = "Ada";
        if (nombre != null) {
          const saludo: string = \`\${msg}, \${nombre}: valor=\${c.valor}, ok=\${true}\`;
          print(saludo);
        }
      `)
    );
  });

  it('bloquea interpolación de null/void y operadores compuestos inválidos', () => {
    assert.throws(
      () => check('const x: string | null = null; const s = `Hola ${x}`;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const c: number = 1; c++;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('let s: string = "a"; s++;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('let s: string = "a"; s -= "b";'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta métodos dentro de struct, this y lambdas que capturan this', () => {
    assert.doesNotThrow(() =>
      check(`
        struct Rectangulo {
          ancho: number;
          alto: number;

          fn area(): number {
            return this.ancho * this.alto;
          }

          fn escalar(factor: number): void {
            this.ancho *= factor;
            this.alto *= factor;
          }
        }

        struct ListaPrefijada {
          prefijo: string;
          items: string[];

          fn formatear(): string[] {
            return this.items.map((x) => \`\${this.prefijo}\${x}\`);
          }
        }

        const r = Rectangulo { ancho: 3, alto: 4 };
        r.escalar(2);
        const a: number = r.area();
        const l = ListaPrefijada { prefijo: "#", items: ["a", "b"] };
        const res: string[] = l.formatear();
      `)
    );
  });

  it('bloquea usos inválidos de this y métodos de struct', () => {
    assert.throws(
      () => check('fn f(): void { print(this); }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct S { x: number; fn x(): number { return 1; } }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct S { x: number; fn m(): number { return this.x; } } const s = S { x: 1 }; const f = s.m;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct S { x: number; fn m(): number { if (this.x > 0) { return 1; } } }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta funciones y structs genéricos con inferencia y argumentos explícitos', () => {
    assert.doesNotThrow(() =>
      check(`
        fn envolver<T>(valor: T): T[] {
          return [valor];
        }

        fn primero<T>(lista: T[]): T | null {
          if (lista.length == 0) {
            return null;
          }
          return lista[0];
        }

        const nums: number[] = envolver(42);
        const priNum: number | null = primero<number>(nums);
        const priTxt: string | null = primero(["a", "b"]);

        struct Par<K, V> {
          clave: K;
          valor: V;

          fn obtenerClave(): K {
            return this.clave;
          }
        }

        const p1 = Par<string, number> { clave: "edad", valor: 30 };
        const k1: string = p1.obtenerClave();

        const p2 = Par { clave: 1, valor: true };
        const k2: number = p2.clave;
      `)
    );
  });

  it('bloquea errores de cantidad de argumentos genéricos, tipos incompatibles y void', () => {
    assert.throws(
      () => check('struct S { x: number; } const s = S<number> { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct Caja<T> { v: T; } const c = Caja<number, string> { v: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('fn f<T>(x: T): T { return x; } f<void>();'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct Caja<T> { v: T; } const c = Caja<number> { v: "texto" };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta async, await y Promise<T> en funciones y métodos', () => {
    assert.doesNotThrow(() =>
      check(`
        async fn obtenerTexto(): Promise<string> {
          return "ok";
        }

        async fn vacio(): Promise<void> {
          print("nada");
        }

        struct Servicio {
          async fn consultar(id: number): Promise<string> {
            return "resultado";
          }
        }

        async fn test(): Promise<number> {
          const s: string = await obtenerTexto();
          await vacio();
          const serv = Servicio {};
          const res: string = await serv.consultar(1);
          return 42;
        }
      `)
    );
  });

  it('bloquea await fuera de contexto async y retornos incompatibles con Promise', () => {
    assert.throws(
      () => check('fn f(): void { await 1; }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('async fn f(): string { return "mal"; }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('async fn f(): Promise<number> { return "no numero"; }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta try/catch/finally, throw como retorno y narrowing tras throw', () => {
    assert.doesNotThrow(() =>
      check(`
        fn dividir(a: number, b: number): number {
          if (b == 0) {
            throw "División por cero";
          }
          return a / b;
        }

        fn requerirTexto(s: string | null): string {
          if (s == null) {
            throw "Texto requerido";
          }
          return s.toUpperCase();
        }

        try {
          print(dividir(10, 2));
        } catch (err) {
          print(\`Error: \${err}\`);
        } finally {
          print("limpieza");
        }

        try {
          throw "Fallo controlado";
        } catch (msg: string) {
          print(msg.toUpperCase());
        }

        try {
          print("sin parámetro en catch");
        } catch {
          print("capturado");
        }
      `)
    );
  });

  it('bloquea usos inseguros de unknown en catch, throw void y try incompleto', () => {
    assert.throws(
      () => check('fn v(): void {} throw v();'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('try { throw "x"; } catch (err) { print(err.length); }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('try { print("solo try"); }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'Parser'
    );
  });

  it('soporta declare global y declare module para interoperabilidad JS/Node', () => {
    assert.doesNotThrow(() =>
      check(`
        declare struct MathAPI {
          PI: number;
          fn sqrt(x: number): number;
        }
        declare const Math: MathAPI;
        declare fn parseInt(s: string): number;

        declare module "node:path" {
          fn join(a: string, b: string): string;
        }
        import { join } from "node:path";

        const raiz: number = Math.sqrt(81);
        const num: number = parseInt("42");
        const ruta: string = join("src", "cli.ts");
      `)
    );
  });

  it('bloquea instanciar declare struct o importar módulos externos sin declarar', () => {
    assert.throws(
      () => check('declare struct Ext { x: number; } const e = Ext { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('declare module "node:os" { fn homedir(): string; } import { nope } from "node:os";'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta interfaces con tipado estructural y genéricos', () => {
    assert.doesNotThrow(() =>
      check(`
        interface Imprimible {
          fn aTexto(): string;
        }

        interface ConEtiqueta<T> {
          valor: T;
          fn etiqueta(): string;
        }

        struct Usuario {
          nombre: string;
          fn aTexto(): string { return this.nombre; }
        }

        struct NumeroCaja {
          valor: number;
          fn etiqueta(): string { return this.valor.toString(); }
        }

        fn mostrar(item: Imprimible): void {
          print(item.aTexto());
        }

        const u = Usuario { nombre: "Ada" };
        mostrar(u);

        const lista: Imprimible[] = [u];
        const caja: ConEtiqueta<number> = NumeroCaja { valor: 7 };
        print(caja.etiqueta());
      `)
    );
  });

  it('bloquea instanciar interfaces y detecta structs incompatibles', () => {
    assert.throws(
      () => check('interface I { x: number; } const i = I { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('interface I { fn m(): string; } struct S { x: number; } const i: I = S { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('interface I { fn m(): string; } struct S { fn m(): number { return 1; } } const i: I = S {};'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });

  it('soporta desestructuración de struct/array y operador spread (...)', () => {
    assert.doesNotThrow(() =>
      check(`
        struct Usuario { nombre: string; edad: number; }
        const u1 = Usuario { nombre: "Ada", edad: 28 };
        const u2 = Usuario { ...u1, edad: 29 };

        const { nombre, edad: anios } = u2;
        const msg: string = \`\${nombre} (\${anios})\`;

        const base: number[] = [10, 20, 30];
        const [primero, ...resto] = base;
        const nuevo: number[] = [0, ...resto, 40];
        const suma: number = primero + nuevo[0];
      `)
    );
  });

  it('bloquea desestructuraciones y spreads inválidos', () => {
    assert.throws(
      () => check('struct S { x: number; } const { noExiste } = S { x: 1 };'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('const [a, ...b, c] = [1, 2, 3];'),
      (err: unknown) => err instanceof CraftError && err.phase === 'Parser'
    );
    assert.throws(
      () => check('const mal = [1, ...42];'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
    assert.throws(
      () => check('struct S { x: number; } const { x } = S { x: 1 }; x = 2;'),
      (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker'
    );
  });
});

describe('Auditoría C: garantías de tipos', () => {
  it('impide alias incompatibles de campos mutables y conserva interfaces equivalentes', () => {
    const bad = [
      'interface I { value: string | null; } struct S { value: string; } let s = S { value: "hi" }; let i: I = s;',
      'interface I { value: string; } interface J { value: string | null; } struct S { value: string | null; } const j: J = S { value: null }; const i: I = j;',
      'interface I<T> { value: T; } struct S { value: string; } const i: I<string | null> = S { value: "hi" };',
      'interface Inner { x: number; } interface Outer { field: Inner; } struct S { x: number; } struct Box { field: S; } const b: Outer = Box { field: S { x: 1 } };',
    ];
    for (const source of bad) assert.throws(() => check(source), (err: unknown) =>
      err instanceof CraftError && err.phase === 'TypeChecker', source);
    assert.doesNotThrow(() => check(`
      interface I<T> { value: T; }
      struct S<T> { value: T; }
      const s = S<string | null> { value: "hi" };
      const i: I<string | null> = s;
      i.value = null;
      print(s.value == null);
      interface A { next: A | null; }
      interface B { next: B | null; }
      fn compatible(b: B): A { return b; }
    `));
  });

  it('invalida refinamientos mutables ante llamadas, callbacks, suspensión y caminos de control', () => {
    const prefix = 'let x: string | null = "hi"; fn clear(): boolean { x = null; return true; } ';
    for (const code of [
      'if (x != null) { clear(); print(x.length); }',
      'if (x != null && clear()) { print(x.length); }',
      'if (x != null && clear() && x.length > 0) {}',
      'if (x == null || !clear()) {} else { print(x.length); }',
      'fn run(): void { if (x == null) { return; } else { clear(); } print(x.length); }',
      'if (x != null) { while (true) { print(x.length); clear(); } }',
      'if (x != null) { for (const n in [1, 2]) { print(x.length); clear(); } }',
      'if (x != null) { const a = [1]; a.forEach((n) => { clear(); }); print(x.length); }',
      'async fn run(): Promise<void> { if (x != null) { await 1; print(x.length); } }',
      'fn run(): void { if (x == null) { return; } let x: string | null = null; print(x.length); }',
    ]) {
      assert.throws(() => check(prefix + code), (err: unknown) =>
        err instanceof CraftError && err.phase === 'TypeChecker' && /null/.test(err.message), code);
    }
    assert.doesNotThrow(() => check(prefix + `
      const copy: string | null = x;
      if (copy != null) { clear(); print(copy.length); }
      if (clear() && x != null) { print(x.length); }
      if (x != null && x.toUpperCase() == "HI") { print(x.length); print(x.trim()); }
      while (x != null) { print(x.length); clear(); }
    `));
  });
});
