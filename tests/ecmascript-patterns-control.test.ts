import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { createCompiler, formatCraftScript, parseEcmaSource, toCompilerDiagnostic } from '../src/index.js';

const path = resolve('virtual', 'i2e.mjs');
const parse = (source: string) => parseEcmaSource(source, path);

// Node se utiliza solo como oráculo de sintaxis para fixtures conocidos.
function reference(source: string, valid: boolean): void {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, valid ? 0 : 1, source + '\n' + result.stderr);
}
function reject(source: string): void {
  reference(source, false);
  assert.throws(() => parse(source), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.filePath === path && d.line! >= 1 && d.column! >= 1;
  }, source);
}

it('I.2.E: bindings anidados de array/objeto, alias, claves calculadas, huecos, default y rest', () => {
  const source = 'export const [first,, {x: alias=4, nested: [n,...ns]}, ...tail] = data; let {a=1, [key()]: v, ...other}=obj;';
  reference(source, true);
  const [exp, second] = parse(source).body;
  assert.ok(exp.kind === 'ExportNamedDeclaration' && exp.declaration?.kind === 'VariableDeclaration');
  const arr = exp.declaration.declarations[0].id;
  assert.ok(arr.kind === 'ArrayPattern');
  assert.equal(arr.elements[1], null);
  const obj = arr.elements[2];
  assert.ok(obj?.kind === 'ObjectPattern');
  const alias = obj.properties[0];
  assert.ok(alias.kind === 'Property' && alias.value.kind === 'AssignmentPattern' && alias.value.left.kind === 'Identifier');
  assert.equal(alias.value.left.name, 'alias');
  assert.equal(alias.shorthand, false);
  assert.equal(alias.value.right.kind, 'Literal');
  const nested = obj.properties[1];
  assert.ok(nested.kind === 'Property' && nested.value.kind === 'ArrayPattern');
  assert.equal(nested.value.elements[1]?.kind, 'RestElement');
  const rest = arr.elements[3];
  assert.ok(rest?.kind === 'RestElement' && rest.argument.kind === 'Identifier');
  assert.equal(rest.argument.name, 'tail');
  assert.equal(source.slice(rest.start, rest.end), '...tail');
  assert.ok(second.kind === 'VariableDeclaration');
  const pattern = second.declarations[0].id;
  assert.ok(pattern.kind === 'ObjectPattern');
  const short = pattern.properties[0];
  assert.ok(short.kind === 'Property' && short.shorthand && short.value.kind === 'AssignmentPattern');
  const computed = pattern.properties[1];
  assert.ok(computed.kind === 'Property' && computed.computed && computed.key.kind === 'CallExpression');
  assert.equal(pattern.properties[2].kind, 'RestElement');
});

it('I.2.E: asignación de desestructuración distingue destinos, patrones y literales', () => {
  const source = '([a, obj.x, {c = 2}, ...rest] = data); ({x: dest[0], y=3, ...obj.rest} = value); const literal = {x, ...other};';
  reference(source, true);
  const [a, b, literal] = parse(source).body;
  assert.ok(a.kind === 'ExpressionStatement' && a.expression.kind === 'ParenthesizedExpression');
  const ass = a.expression.expression;
  assert.ok(ass.kind === 'AssignmentExpression' && ass.left.kind === 'ArrayPattern');
  assert.equal(ass.left.elements[1]?.kind, 'MemberExpression');
  assert.equal(ass.left.elements[2]?.kind, 'ObjectPattern');
  assert.equal(ass.left.elements[3]?.kind, 'RestElement');
  assert.ok(b.kind === 'ExpressionStatement' && b.expression.kind === 'ParenthesizedExpression');
  const ass2 = b.expression.expression;
  assert.ok(ass2.kind === 'AssignmentExpression' && ass2.left.kind === 'ObjectPattern');
  assert.ok(ass2.left.properties[2].kind === 'RestElement' && ass2.left.properties[2].argument.kind === 'MemberExpression');
  assert.ok(literal.kind === 'VariableDeclaration' && literal.declarations[0].init?.kind === 'ObjectExpression');
  const valid = [
    'let a, b; ([a=1, ...[b]] = data);',
    'let a; ([ (a) ] = data);',
    'let a, b; ({__proto__:a, __proto__:b}=data);',
    'const {__proto__:a,__proto__:b}=data;',
    'var [a,a] = data;',
    'let a; ({x: a} = data);',
  ];
  for (const code of valid) { reference(code, true); parse(code); }
});

it('I.2.E: patrones en funciones, flechas y rest de parámetros conservan default y contexto', () => {
  const source = 'function f({x=1}, [a,,b]=[], ...[c,d]){return x+a+b+c+d;} const g=async ({x, y: [z=2]}, ...args)=>await h(z); const h=([x]=[], {a=1}={})=>x+a;';
  reference(source, true);
  const [f, g, h] = parse(source).body;
  assert.ok(f.kind === 'FunctionDeclaration');
  assert.deepEqual(f.params.map(p=>p.kind), ['ObjectPattern','AssignmentPattern','RestElement']);
  assert.ok(f.params[1].kind === 'AssignmentPattern' && f.params[1].left.kind === 'ArrayPattern');
  assert.ok(f.params[2].kind === 'RestElement' && f.params[2].argument.kind === 'ArrayPattern');
  assert.ok(g.kind === 'VariableDeclaration' && h.kind === 'VariableDeclaration');
  const async = g.declarations[0].init;
  assert.ok(async?.kind === 'ArrowFunctionExpression' && async.async && async.body.kind === 'AwaitExpression');
  assert.equal(async.params[0].kind, 'ObjectPattern');
  const normal = h.declarations[0].init;
  assert.ok(normal?.kind === 'ArrowFunctionExpression' && normal.params.every(p=>p.kind === 'AssignmentPattern'));
  for (const code of ['const f=({a=1})=>a;', 'const f=async ([x]=[],...{length})=>x;', 'function f(...{length}){}', 'const f=({a = async()=>await 1})=>a;']) {
    reference(code, true); parse(code);
  }
});

it('I.2.E: no convierte objetos ordinarios en patterns ni acepta rest/default o bindings inválidos', () => {
  for (const code of [
    'let {a};', 'var [a];', 'const [a];', 'let [a,a]=x;', 'const {x:a,y:a}=x;',
    'let [obj.x]=x;', 'let {x: obj.x}=x;', 'const [(a)]=x;', 'let {eval}=x;',
    'const {...obj.x}=x;', 'const {...{x}}=y;', 'const {a,...b,}=x;', 'const [a,...b,]=x;',
    'const [...a=1]=x;', 'const [a,...b,c]=x;', 'const {...a,b}=x;',
    'const n={a=1};', 'foo({a=1});', 'const n=[{a=1}];', 'const a={x:{b=1}};',
    '({__proto__:1,__proto__:2});', '([a])=data;', '[a]+=data;', '({a: b?.c}=x);',
    '({...{x}}=y);', '([a,...rest,]=data);', '([1]=data);', '({a:1}=value);',
    'function f({x},x){}', 'function f([x,...x]){}', 'const f=({a:x},x)=>x;',
    'function f([a]){"use strict";}', 'const f=([a])=>{"use strict";}', 'const f=({[await x]:a})=>a;',
    'const f=({a:obj.x})=>a;', 'const f=([...a,b])=>a;', 'const f=([a],...b,)=>a;',
  ]) reject(code);
});

it('I.2.E: for clásico, in/of y await of representan cabecera, destino y cuerpo', () => {
  const source = 'for(let i=0;i<3;i++){if(i)continue;break;} for(const {x=1} of list){x;} for(let key in obj) key; for([a,...rest] of rows){} for await(const [n] of stream){} for(;;)break;';
  reference(source, true);
  const [classic, of, inside, assign, async, empty] = parse(source).body;
  assert.ok(classic.kind === 'ForStatement' && classic.init?.kind === 'VariableDeclaration');
  assert.equal(classic.test?.kind, 'BinaryExpression');
  assert.equal(classic.update?.kind, 'UpdateExpression');
  assert.ok(of.kind === 'ForOfStatement' && of.left.kind === 'VariableDeclaration' && of.left.declarations[0].id.kind === 'ObjectPattern');
  assert.equal(of.await, false);
  assert.equal(of.left.declarations[0].init, null);
  assert.ok(inside.kind === 'ForInStatement' && inside.left.kind === 'VariableDeclaration');
  assert.ok(assign.kind === 'ForOfStatement' && assign.left.kind === 'ArrayPattern');
  assert.ok(async.kind === 'ForOfStatement' && async.await);
  assert.ok(empty.kind === 'ForStatement' && empty.init === null && empty.test === null && empty.update === null);
});

it('I.2.E: contexto NoIn en cabecera de for distingue in binario e iteración', () => {
  const cases: [string, string][] = [
    ['for (x in obj) {}', 'ForInStatement'],
    ['for (x of obj) {}', 'ForOfStatement'],
    ['for (let x=(a in b);x;) {}', 'ForStatement'],
    ['for (let x=f(a in b);x;) {}', 'ForStatement'],
    ['for (let x=[a in b];x;) {}', 'ForStatement'],
    ['for (let x={k:a in b};x;) {}', 'ForStatement'],
    ['for (a ? b in c : d; ; ) {}', 'ForStatement'],
    ['for (x[y in z] of rows) {}', 'ForOfStatement'],
    ['for (x of (a,b)) {}', 'ForOfStatement'],
    ['for (let {x = a in b} of rows) {}', 'ForOfStatement'],
    ['for (let x of of) {}', 'ForOfStatement'],
    ['for (let of of rows) {}', 'ForOfStatement'],
    ['for await (async of rows) {}', 'ForOfStatement'],
    ['for ((async) of rows) {}', 'ForOfStatement'],
    ['for (let x=function(){return a in b;};;) {}', 'ForStatement'],
  ];
  for (const [source, kind] of cases) { reference(source,true); assert.equal(parse(source).body[0].kind, kind, source); }
  for (const source of [
    'for (const x;;){}', 'for (let [x];;){}', 'for (let a,b of xs){}',
    'for (let a=1 of xs){}', 'for (var a=1 in xs){}', 'for (x of a,b){}',
    'for (x=1 of xs){}', 'for await (x in xs){}', 'for await (;;){}',
    'function f(){for await (x of xs){}}', 'for (async of xs){}',
    'for (let a of xs) const y=1;', 'for (([a]) of xs){}',
    'for (x?.y of xs){}', 'for (x = a in b;;){}',
  ]) reject(source);
});

it('I.2.E: do/while, switch/cases y try/catch/finally conservan nodos y límites de flujo', () => {
  const source = 'do { continue; } while (p) debugger; switch(x){case 0: case 1: y(); break; default: z(); case 2: /r/.test(s);} try{throw err;}catch({message:m,...rest}){m;}finally{cleanup();} try{}catch{} try{}finally{}';
  reference(source, true);
  const [loop, dbg, sw, tr, optional, only] = parse(source).body;
  assert.ok(loop.kind === 'DoWhileStatement' && dbg.kind === 'DebuggerStatement');
  assert.ok(sw.kind === 'SwitchStatement');
  assert.equal(sw.cases.length, 4);
  assert.equal(sw.cases[0].consequent.length, 0);
  assert.equal(sw.cases[1].consequent[1].kind, 'BreakStatement');
  assert.equal(sw.cases[2].test, null);
  assert.ok(tr.kind === 'TryStatement' && tr.handler?.param?.kind === 'ObjectPattern' && tr.finalizer);
  assert.ok(optional.kind === 'TryStatement' && optional.handler && optional.handler.param === null && optional.finalizer === null);
  assert.ok(only.kind === 'TryStatement' && only.handler === null && only.finalizer);
  const catchArray = parse('try{}catch([a,b]){}').body[0];
  assert.ok(catchArray.kind === 'TryStatement' && catchArray.handler?.param?.kind === 'ArrayPattern');
});

it('I.2.E: etiquetas consecutivas, break de switch y continue de iteración se validan por contexto', () => {
  const source = 'outer: inner: for (const x of xs) { switch(x){ case 1: continue outer; default: break; } break inner; } block: {break block;} label: do {continue label;}while(x); eval: {break eval;}';
  reference(source, true);
  const [outer, block, loop, evalLabel] = parse(source).body;
  assert.ok(outer.kind === 'LabeledStatement' && outer.body.kind === 'LabeledStatement');
  assert.equal(outer.label.name, 'outer');
  assert.ok(outer.body.body.kind === 'ForOfStatement' && outer.body.body.body.kind === 'BlockStatement');
  const body = outer.body.body.body.body;
  assert.ok(body[0].kind === 'SwitchStatement');
  const cont = body[0].cases[0].consequent[0];
  assert.ok(cont.kind === 'ContinueStatement' && cont.label?.name === 'outer');
  const swBreak = body[0].cases[1].consequent[0];
  assert.ok(swBreak.kind === 'BreakStatement' && swBreak.label === null);
  assert.ok(block.kind === 'LabeledStatement' && loop.kind === 'LabeledStatement' && evalLabel.kind === 'LabeledStatement');
  reference('a:{break a;} a:{break a;}', true);
  parse('a:{break a;} a:{break a;}');
  for (const source of [
    'switch(x){case 1: continue;}', 'switch(x){default:;default:;}',
    'try {}', 'try{}catch(){}', 'try{}catch({x,x}){}', 'try{}catch({x:obj.x}){}',
    'break missing;', 'continue missing;', 'a:a:while(x){}', 'a: {continue a;}',
    'a: while(x){function f(){break a;}}', 'switch(x){case 1: function f(){break;}}',
    'a: function f(){}', 'a: {while(x){continue a;}}', 'do {} while x;',
    'do {const x=1;} while(x) continue;', 'while(x){(() => {break;})();}',
  ]) reject(source);
});

it('I.2.E: nodos nuevos conservan rangos UTF-16 y no ejecutan el módulo analizado', () => {
  const source = '/* módulo */\r\nfor (const {x:𐐀x=1,...r} of xs) { try { switch(𐐀x){case 1: break;} } catch([err]) { throw err; } }';
  reference(source, true);
  const ast = parse(source);
  const visit = (value: unknown, parent?: { start: number; end: number }) => {
    if (Array.isArray(value)) { value.forEach(v=>visit(v,parent)); return; }
    if (!value || typeof value !== 'object') return;
    if ('kind' in value && 'start' in value && 'end' in value) {
      const n = value as { kind: string; start: number; end: number; raw?: string };
      assert.ok(n.start <= n.end && n.end <= source.length, n.kind);
      if (parent) assert.ok(n.start >= parent.start && n.end <= parent.end, n.kind);
      if (n.kind === 'Identifier' || n.kind === 'Literal') assert.equal(source.slice(n.start,n.end), n.raw);
      parent = n;
    }
    Object.values(value).forEach(v=>visit(v,parent));
  };
  visit(ast);
  const marker = '__craft_i2e_no_execute__';
  assert.equal(Object.hasOwn(globalThis,marker), false);
  parse('for(;;){ globalThis.' + marker + '=true; throw "no ejecutar"; }');
  assert.equal(Object.hasOwn(globalThis,marker), false);
});

it('I.2.E: ejemplo CSC nativo tipable y formateable consume el AST sin ejecución compatible', () => {
  const file = resolve('examples/parser-patrones-control/main.csc');
  const source = readFileSync(file, 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const text of [source, formatted]) {
    const mod = createCompiler().compileSource(text,file);
    assert.match(mod.jsCode,/from "craftscript"/);
    assert.match(mod.jsCode,/parseEcmaSource\(/);
  }
});
