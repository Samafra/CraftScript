import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';
import { compileProject } from '../src/compiler.js';
import { CraftError } from '../src/utils/errors.js';

function runCraftFiles(files: Record<string, string>, entryName: string) {
  const tempDir = mkdtempSync(join(tmpdir(), 'craft-test-'));
  try {
    writeFileSync(join(tempDir, 'package.json'), '{"type":"module"}', 'utf-8');
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(tempDir, name), content, 'utf-8');
    }

    const entryPath = join(tempDir, entryName);
    const project = compileProject(entryPath);

    for (const mod of project.modules.values()) {
      const rel = relative(project.commonRoot, mod.filePath).replace(/\.csc$/, '.js');
      const outJs = join(tempDir, rel);
      const mapName = `${basename(outJs)}.map`;
      const mapPayload = {
        ...mod.sourceMap,
        file: basename(outJs),
        sources: [relative(dirname(outJs), mod.filePath).split(sep).join('/')],
      };

      writeFileSync(outJs, `${mod.jsCode}\n//# sourceMappingURL=${mapName}\n`, 'utf-8');
      writeFileSync(`${outJs}.map`, JSON.stringify(mapPayload), 'utf-8');
    }

    const entryJs = join(
      tempDir,
      relative(project.commonRoot, project.entryPath).replace(/\.csc$/, '.js')
    );

    const env: NodeJS.ProcessEnv = {
          ...process.env,
          NO_COLOR: '1',
          NODE_DISABLE_COLORS: '1',
        };
        delete env.FORCE_COLOR;

        return spawnSync(process.execPath, ['--enable-source-maps', entryJs], {
          encoding: 'utf-8',
          env,
        });
    } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('End-to-End (Compilación, Módulos, Ejecución y Source Maps)', () => {
  it('compila y ejecuta módulos con export struct, alias, bucles y métodos nativos', () => {
    const res = runCraftFiles(
      {
        'modelos.csc': `
          export struct Item { nombre: string; precio: number; }
          export fn formatear(it: Item): string {
            return it.nombre.trim().toUpperCase() + ":" + it.precio.toString();
          }
        `,
        'app.csc': `
          import { Item, formatear as fmt } from "./modelos.csc";
          let lista: Item[] = [];
          lista.push(Item { nombre: "  libro ", precio: 20 });
          for (const it in lista) {
            print(fmt(it));
          }
        `,
      },
      'app.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'LIBRO:20');
  });

  it('detecta dependencias circulares entre módulos', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'craft-cycle-'));
    try {
      writeFileSync(join(tempDir, 'a.csc'), 'import { b } from "./b.csc"; export const a = 1;');
      writeFileSync(join(tempDir, 'b.csc'), 'import { a } from "./a.csc"; export const b = 2;');

      assert.throws(
        () => compileProject(join(tempDir, 'a.csc')),
        (err: unknown) => err instanceof CraftError && /circular/i.test(err.message)
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('mapea errores de ejecución a la línea original del archivo .csc', () => {
    const res = runCraftFiles(
      {
        'fallo.csc': [
          'fn explotar(): void {',
          '  let arr: string[] = [];',
          '  print(arr[0].toUpperCase());',
          '}',
          'explotar();',
        ].join('\n'),
      },
      'fallo.csc'
    );

    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /fallo\.csc:3/);
  });

  it('ejecuta correctamente uniones, struct anulables y narrowing', () => {
    const res = runCraftFiles(
      {
        'uniones.csc': `
          struct Usuario { nombre: string; }

          fn obtenerNombre(u: Usuario | null): string {
            if (u == null) {
              return "Invitado";
            }
            return u.nombre.toUpperCase();
          }

          let u1: Usuario | null = null;
          let u2: Usuario | null = Usuario { nombre: "Francisco" };
          print(obtenerNombre(u1));
          print(obtenerNombre(u2));
        `,
      },
      'uniones.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Invitado\nFRANCISCO');
  });

  it('ejecuta lambdas, map/filter/find con null-safety y retorno de struct', () => {
    const res = runCraftFiles(
      {
        'funcional.csc': `
          struct Producto { nombre: string; precio: number; }
          const items: Producto[] = [
            Producto { nombre: "teclado", precio: 50 },
            Producto { nombre: "ratón", precio: 25 },
            Producto { nombre: "monitor", precio: 200 }
          ];

          const caros: string[] = items
            .filter((p) => p.precio >= 50)
            .map((p) => Producto { nombre: p.nombre.toUpperCase(), precio: p.precio })
            .map((p) => p.nombre);

          const barato: Producto | null = items.find((p) => p.precio < 10);
          print(caros.join(", "));
          print(barato == null);
        `,
      },
      'funcional.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'TECLADO, MONITOR\ntrue');
  });

  it('ejecuta match como expresión y sentencia con narrowing y múltiples patrones', () => {
    const res = runCraftFiles(
      {
        'match.csc': `
          fn estadoHttp(codigo: number): string {
            return match (codigo) {
              200 | 201 => "OK",
              404 => "NOT_FOUND",
              _ => "ERROR"
            };
          }

          fn saludar(nombre: string | null): void {
            match (nombre) {
              null => print("Invitado");
              _ => print(nombre.toUpperCase());
            }
          }

          print(estadoHttp(201));
          print(estadoHttp(500));
          saludar(null);
          saludar("samafra");
        `,
      },
      'match.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'OK\nERROR\nInvitado\nSAMAFRA');
  });

  it('ejecuta template strings (incluidos anidados) y operadores compuestos', () => {
    const res = runCraftFiles(
      {
        'ergonomia.csc': `
          struct Jugador { nombre: string; puntos: number; }
          let j = Jugador { nombre: "Ada", puntos: 10 };
          j.puntos += 5;
          j.puntos++;

          let suma: number = 0;
          for (let i: number = 1; i <= 3; i++) {
            suma += i;
          }

          const etiqueta: string = \`Jugador: \${\`\${j.nombre.toUpperCase()}\`} | Puntos: \${j.puntos} | Suma: \${suma}\`;
          print(etiqueta);
        `,
      },
      'ergonomia.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Jugador: ADA | Puntos: 16 | Suma: 6');
  });

  it('ejecuta métodos de struct entre módulos y lambdas usando this', () => {
    const res = runCraftFiles(
      {
        'geometria.csc': `
          export struct Rectangulo {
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
        `,
        'main.csc': `
          import { Rectangulo } from "./geometria.csc";

          struct Etiquetador {
            prefijo: string;
            valores: number[];

            fn etiquetas(): string[] {
              return this.valores.map((v) => \`\${this.prefijo}\${v}\`);
            }
          }

          const r = Rectangulo { ancho: 3, alto: 5 };
          r.escalar(2);
          const e = Etiquetador { prefijo: "A=", valores: [r.area()] };
          print(e.etiquetas().join(","));
        `,
      },
      'main.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'A=60');
  });

  it('ejecuta funciones y structs genéricos con métodos entre módulos', () => {
    const res = runCraftFiles(
      {
        'coleccion.csc': `
          export struct Contenedor<T> {
            elementos: T[];

            fn agregar(item: T): void {
              this.elementos.push(item);
            }

            fn primero(): T | null {
              if (this.elementos.length == 0) {
                return null;
              }
              return this.elementos[0];
            }
          }

          export fn duplicar<T>(val: T): T[] {
            return [val, val];
          }
        `,
        'app.csc': `
          import { Contenedor, duplicar } from "./coleccion.csc";

          const c = Contenedor<string> { elementos: [] };
          c.agregar("CraftScript");
          c.agregar("v0.4");

          const p = c.primero();
          if (p != null) {
            const arr = duplicar(p);
            print(arr.join(" | "));
          }
        `,
      },
      'app.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'CraftScript | CraftScript');
  });

  it('ejecuta funciones y métodos asíncronos con await', () => {
    const res = runCraftFiles(
      {
        'async_app.csc': `
          async fn saludar(nombre: string): Promise<string> {
            return \`Hola, \${nombre}\`;
          }

          struct Calculadora {
            async fn sumarAsync(a: number, b: number): Promise<number> {
              return a + b;
            }
          }

          async fn main(): Promise<void> {
            const saludo = await saludar("CraftScript");
            const calc = Calculadora {};
            const res = await calc.sumarAsync(20, 22);
            print(\`\${saludo} | Total: \${res}\`);
          }

          main();
        `,
      },
      'async_app.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Hola, CraftScript | Total: 42');
  });

  it('ejecuta try/catch/finally con throw, narrowing y funciones async', () => {
    const res = runCraftFiles(
      {
        'errores.csc': `
          fn dividir(a: number, b: number): number {
            if (b == 0) {
              throw "División por cero";
            }
            return a / b;
          }

          async fn procesar(nombre: string | null): Promise<void> {
            try {
              if (nombre == null) {
                throw "Nombre vacío";
              }
              print(\`Hola \${nombre.toUpperCase()}\`);
              print(\`Resultado: \${dividir(10, 0)}\`);
            } catch (err) {
              print(\`Capturado: \${err}\`);
            } finally {
              print("Fin");
            }
          }

          procesar("ada");
        `,
      },
      'errores.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Hola ADA\nCapturado: División por cero\nFin');
  });

  it('ejecuta código interoperable con APIs globales de JS y módulos de Node.js', () => {
    const res = runCraftFiles(
      {
        'interop.csc': `
          declare struct MathObj {
            fn sqrt(x: number): number;
          }
          declare const Math: MathObj;

          declare module "node:os" {
            fn tmpdir(): string;
          }
          declare module "node:path" {
            fn join(a: string, b: string): string;
          }
          declare module "node:fs/promises" {
            fn mkdtemp(prefix: string): Promise<string>;
            fn writeFile(path: string, data: string): Promise<void>;
            fn readFile(path: string, encoding: string): Promise<string>;
            fn unlink(path: string): Promise<void>;
            fn rmdir(path: string): Promise<void>;
          }

          import { tmpdir } from "node:os";
          import { join } from "node:path";
          import { mkdtemp, writeFile, readFile, unlink, rmdir } from "node:fs/promises";

          async fn main(): Promise<void> {
            const dir = await mkdtemp(join(tmpdir(), "craft-interop-"));
            const file = join(dir, "dato.txt");
            await writeFile(file, \`sqrt=\${Math.sqrt(81)}\`);
            const leido = await readFile(file, "utf-8");
            await unlink(file);
            await rmdir(dir);
            print(leido);
          }

          main();
        `,
      },
      'interop.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'sqrt=9');
  });

  it('ejecuta polimorfismo estructural con interfaces exportadas entre módulos', () => {
    const res = runCraftFiles(
      {
        'contratos.csc': `
          export interface Imprimible {
            fn aTexto(): string;
          }
        `,
        'main.csc': `
          import { Imprimible } from "./contratos.csc";

          struct Persona {
            nombre: string;
            fn aTexto(): string { return \`Persona:\${this.nombre}\`; }
          }

          struct Articulo {
            titulo: string;
            precio: number;
            fn aTexto(): string { return \`Articulo:\${this.titulo}(\${this.precio})\`; }
          }

          fn imprimirTodos(items: Imprimible[]): void {
            for (const item in items) {
              print(item.aTexto());
            }
          }

          const lista: Imprimible[] = [
            Persona { nombre: "Ada" },
            Articulo { titulo: "Libro", precio: 25 }
          ];
          imprimirTodos(lista);
        `,
      },
      'main.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Persona:Ada\nArticulo:Libro(25)');
  });

  it('ejecuta desestructuración de structs/arreglos y operador spread (...)', () => {
    const res = runCraftFiles(
      {
        'spread.csc': `
          struct Perfil {
            nombre: string;
            edad: number;
          }

          const p1 = Perfil { nombre: "Ada", edad: 28 };
          const p2 = Perfil { ...p1, edad: 29 };
          const { nombre: n, edad } = p2;

          const nums: number[] = [10, 20, 30];
          const [primero, ...resto] = nums;
          const combinados: number[] = [0, ...resto, 99];

          print(\`\${n}:\${edad}|\${primero}|\${combinados.join(",")}\`);
        `,
      },
      'spread.csc'
    );

    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), 'Ada:29|10|0,20,30,99');
  });
});

describe('Auditoría B: generación segura de JavaScript', () => {
  it('rechaza bindings reservados de ESM sin prohibir nombres de miembros o tipos', () => {
    for (const source of [
      'let class: number = 1;',
      'fn eval(): void {}',
      'fn f(arguments: number): void {}',
      'struct yield { x: number; }',
      'let [public] = [1];',
      'let f = (static: number) => static;',
      'for (let private in [1]) {}',
      'try { throw "x"; } catch (package: string) {}',
      'declare let enum: number;',
    ]) {
      assert.throws(() => runCraftFiles({ 'main.csc': source }, 'main.csc'),
        (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker' && /reservado/.test(err.message), source);
    }
    assert.throws(() => runCraftFiles({
      'dep.csc': 'export const value = 2;',
      'main.csc': 'import { value as class } from "./dep.csc";',
    }, 'main.csc'), /reservado/);
    const res = runCraftFiles({
      'main.csc': 'interface class { class: number; } struct S { class: number; fn static(): number { return this.class; } } const s = S { class: 7 }; const i: class = s; print(i.class); print(s.static());',
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '7\n7');
  });

  it('match evalúa una vez, selecciona una sola rama y no captura nombres del usuario', () => {
    const res = runCraftFiles({
      'main.csc': `
        let __match_0: number = 7;
        let __match_1: number = 8;
        let calls: number = 0;
        fn subject(): number { calls += 1; return 1; }
        fn forbidden(): number { calls += 100; return 0; }
        let n = match (subject()) { 1 => __match_0, _ => forbidden() };
        match (subject()) { 1 => { print(__match_1); }, _ => { print(forbidden()); } }
        let f = (x: number) => match (x) { 1 => match (2) { 2 => n, _ => 0 }, _ => 9 };
        fn recursive(x: number): number {
          return match (x) { 0 => 0, _ => recursive(x - 1) + 1 };
        }
        print(n);
        print(f(1));
        print(f(2));
        print(recursive(4));
        print(calls);
      `,
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '8\n7\n7\n9\n4\n2');
  });

  it('match con await funciona en funciones, métodos y flechas sin convertir promesas de las ramas', () => {
    const res = runCraftFiles({
      'main.csc': `
        async fn get(x: number): Promise<number> { return x; }
        async fn forbidden(): Promise<number> { throw "rama no seleccionada"; }
        struct S {
          x: number;
          async fn read(): Promise<number> {
            return match (this.x) { 1 => await get(8), _ => await forbidden() };
          }
        }
        async fn main(): Promise<void> {
          let n = match (await get(1)) { 1 => await get(7), _ => await forbidden() };
          let original = get(9);
          let p: Promise<number> = match (true) { true => original, false => get(await forbidden()) };
          let f = async (x: number): Promise<number> => match (x) { 1 => await get(10), _ => await get(11) };
          let g = async (x: number) => { return match (x) { 1 => await get(12), _ => 0 }; };
          let s = S { x: 1 };
          print(n);
          print(p == original);
          print(await p);
          print(await s.read());
          print(await f(1));
          print(await f(2));
          print(await g(1));
        }
        main();
      `,
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '7\ntrue\n9\n8\n10\n11\n12');
    assert.throws(() => runCraftFiles({
      'main.csc': 'async fn get(): Promise<number> { return 1; } async fn main(): Promise<void> { let f = () => match (1) { 1 => await get(), _ => 0 }; print(f()); }',
    }, 'main.csc'), /await.*async/);
  });

  it('inicializa los structs locales y exportados antes de las sentencias de módulo', () => {
    const res = runCraftFiles({
      'dep.csc': `
        print("dep");
        export const first = Box { value: 3 };
        export struct Box { value: number; }
      `,
      'main.csc': `
        import { first, Box } from "./dep.csc";
        let p = P { x: first };
        print(p.x.value);
        struct P { x: Box; }
        let q = Q { value: 4 };
        export struct Q { value: number; }
        print(q.value);
      `,
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'dep\n3\n4');
    const error = runCraftFiles({
      'main.csc': [
        'declare module "node:assert/strict" { fn equal(a: number, b: number): void; }',
        'import { equal } from "node:assert/strict";',
        'const s = S {};',
        's.fail();',
        'struct S {',
        '  fn fail(): void { equal(1, 2); }',
        '}',
      ].join('\n'),
    }, 'main.csc');
    assert.notEqual(error.status, 0);
    // El método se emitió antes de las sentencias, pero el mapa sigue
    // señalando su línea original y no la posición del JS generado.
    assert.match(error.stderr, /main\.csc:6/);

  });

  it('reserva el constructor generado y conserva los campos de nombre especial', () => {
    for (const source of [
      'struct S { x: number; fn constructor(): void {} }',
      'struct S { fn constructor(): void {} }',
      'struct S { async fn constructor(): Promise<void> {} }',
    ]) {
      assert.throws(() => runCraftFiles({ 'main.csc': source }, 'main.csc'), /constructor.*reservado/);
    }
    const res = runCraftFiles({
      'main.csc': `
        struct S { __proto__: number; constructor: string; fn read(): number { return this.__proto__; } }
        const s = S { __proto__: 12, constructor: "campo" };
        const t = S { ...s };
        print(t.read());
        print(t.constructor);
      `,
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '12\ncampo');
  });

  it('los imports exclusivamente de tipo conservan los efectos de módulo una sola vez', () => {
    const res = runCraftFiles({
      'contracts.csc': 'export interface I { x: number; } export const value = 5; print("contratos");',
      'other.csc': 'import { I } from "./contracts.csc"; export const other = 6; print("otro");',
      'main.csc': `
        import { I } from "./contracts.csc";
        import { other } from "./other.csc";
        import { I as Alias, value } from "./contracts.csc";
        struct S { x: number; }
        const s: Alias = S { x: value + other };
        print(s.x);
      `,
    }, 'main.csc');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'contratos\notro\n11');
  });
});

describe('Auditoría C: arrays y refinamientos seguros', () => {
  it('las lecturas, pop y desestructuraciones sin elemento fallan con RangeError y no undefined', () => {
    for (const source of [
      'const a: string[] = []; print(a[0].toUpperCase());',
      'const a: string[] = []; const v: string = a.pop(); print(v);',
      'const a: string[] = []; const [x] = a; print(x);',
      'const a: number[] = [1]; print(a[-1]);',
      'const a: number[] = [1]; print(a[0.5]);',
      'const a: number[] = [1]; print(a[0 / 0]);',
      'const a: number[] = [1]; const [x, y, ...rest] = a; print(y);',
      'const a: number[] = [1]; a[1] = 2;',
      'const a: number[] = [1]; a[4]++;',
    ]) {
      const result = runCraftFiles({ 'main.csc': source }, 'main.csc');
      assert.notEqual(result.status, 0, source);
      assert.match(result.stderr, /RangeError: CraftScript:/, source);
      assert.match(result.stderr, /main\.csc:1/, source);
    }
  });

  it('mantiene lecturas, escrituras, actualizaciones, rest y pop válidos con evaluación única', () => {
    const result = runCraftFiles({
      'main.csc': `
        let a: number[] = [10, 20];
        let calls: number = 0;
        fn get(): number[] { calls += 1; return a; }
        fn index(): number { calls += 1; return 0; }
        get()[index()] += 5;
        print(get()[index()]++);
        print(++a[0]);
        print(calls);
        const [first, ...rest] = a;
        print(first);
        print(rest[0]);
        print(a.pop());
        print(a.length);
        const empty: number[] = [];
        const [...all] = empty;
        print(all.length);
        const nullable: (number | null)[] = [null];
        print(nullable[0] == null);
        print(nullable.pop() == null);
        struct S { fn pop(): number { return 7; } fn find(): string { return "real"; } }
        const s = S {};
        print(s.pop());
        print(s.find());
      `,
    }, 'main.csc');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '15\n17\n4\n17\n20\n20\n1\n0\ntrue\ntrue\n7\nreal');
  });

  it('revalida escrituras después del RHS y evita huecos causados por callbacks', () => {
    const result = runCraftFiles({
      'main.csc': `
        const a: number[] = [1];
        fn shrink(): number { return a.pop(); }
        try { a[0] = shrink(); } catch { print(a.length); }
        a.push(2);
        for (const x in a) { print(x); }
        print(a[0]);
      `,
    }, 'main.csc');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '0\n2\n2');
    for (const operation of [
      'const b = a.map((n) => { a.pop(); return n; });',
      'const b = a.find((n) => { a.pop(); return false; });',
    ]) {
      const res = runCraftFiles({ 'main.csc': 'const a = [1, 2]; ' + operation }, 'main.csc');
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /RangeError: CraftScript:/);
    }
  });

  it('invalida imports vivos y permite copiar el binding a una constante estable', () => {
    const dep = 'export let value: string | null = "hi"; export fn clear(): void { value = null; }';
    assert.throws(() => runCraftFiles({
      'dep.csc': dep,
      'main.csc': 'import { value, clear } from "./dep.csc"; if (value != null) { clear(); print(value.length); }',
    }, 'main.csc'), /null/);
    const result = runCraftFiles({
      'dep.csc': dep,
      'main.csc': 'import { value, clear } from "./dep.csc"; const snapshot: string | null = value; if (snapshot != null) { clear(); print(snapshot.toUpperCase()); } print(value == null);',
    }, 'main.csc');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'HI\ntrue');
  });
});
