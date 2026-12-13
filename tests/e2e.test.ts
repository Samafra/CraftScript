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
