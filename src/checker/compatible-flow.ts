import type { SemanticModule } from '../binder/semantic-model.js';
import type { EcmaNode, EcmaExpression, EcmaStatement, EcmaRange, EcmaVariableDeclarator } from '../parser/ecmascript-ast.js';
import type { CompatibleFlowGraph, CompatibleFlowBlock, CompatibleFlowEdge, CompatibleTypeFact } from './compatible-type-model.js';
import type { createCompatibleTypeTable } from './compatible-types.js';

type Table=ReturnType<typeof createCompatibleTypeTable>;
type Primitive='number'|'string'|'boolean'|'bigint'|'symbol'|'undefined';
type GuardValue={kind:'typeof';name:Primitive}|{kind:'literal';name:Primitive|'null';value?:string|number|boolean};
interface Guard {symbol:number;value:GuardValue;positive:boolean}
type Guards=readonly Guard[];
// Tras una operación no modelada, el tipo efectivo podría ser más
// estrecho que el declarado (incluso never). No volver a emitir una
// conclusión a partir de ese contrato hasta modelar la operación.
const barrier:Guard=Object.freeze({symbol:-1,value:{kind:'typeof' as const,name:'number' as const},positive:true});
const blocked:Guards=Object.freeze([barrier]);
interface Path {block:number;guards:Guards}
interface Ingress {block:number;guards:Guards;kind:CompatibleFlowEdge['kind']}
type RuntimeOwner=EcmaNode & {body:EcmaNode|readonly EcmaStatement[]};
const primitiveNames=new Set<string>(['number','string','boolean','bigint','symbol','undefined']);
const functions=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
const range=(n:EcmaRange)=>Object.freeze({start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn});
const unwrap=(n:EcmaExpression):EcmaExpression=>{while(n.kind==='ParenthesizedExpression')n=n.expression;return n;};

/** CFG estructurado inicial. Los bloques opacos no propagan restricciones:
 * no representan todavía las aristas internas de bucles, excepciones, etc.
 * Las guardas se asocian al uso exacto del AST, nunca al nombre textual. */
export function buildCompatibleFlow(module:SemanticModule,visits:readonly {node:EcmaNode;owner:EcmaNode;parent?:EcmaNode}[]) {
  const localOwners=new Map<number,EcmaNode>();
  for(const {node,owner,parent} of visits) {
    if(node.kind!=='Identifier')continue;
    const id=module.binding.symbolOfDeclaration(node);if(id===undefined)continue;
    const s=module.binding.symbols[id],d=s.declarations.filter(d=>d.spaces.includes('value'));
    if(d.length!==1||d[0].ambient||!['parameter','let','const','var'].includes(d[0].kind))continue;
    if(parent?.kind==='VariableDeclarator') {
      const declaration=parent as EcmaVariableDeclarator;
      // Una inicialización anotada con una unión (también mediante alias)
      // puede dejar una rama imposible en TS. Todavía no modelamos ese
      // estado; solo aceptar anotaciones keyword explícitas o inferencia.
      if(declaration.init&&declaration.typeAnnotation&&declaration.typeAnnotation.type.kind!=='TsKeywordType')continue;
    }
    localOwners.set(id,owner);
  }
  const uses=new WeakMap<EcmaNode,Guards>(),graphs:CompatibleFlowGraph[]=[];
  for(const {node} of visits) {
    if(node.kind!=='Program'&&!functions.has(node.kind))continue;
    const owner=node as RuntimeOwner;
    const blocks:CompatibleFlowBlock[]=[],edges:CompatibleFlowEdge[]=[];
    let complete=true;
    const add=(kind:CompatibleFlowBlock['kind'],n:EcmaNode):number=>{
      const id=blocks.length;blocks.push(Object.freeze({id,kind,range:range(n)}));return id;
    };
    const connect=(from:number,to:number,kind:CompatibleFlowEdge['kind'])=>edges.push(Object.freeze({from,to,kind}));
    const entry=add('entry',node),exit=add('exit',node);
    const symbol=(n:EcmaNode):number|undefined=>{
      const ref=module.binding.referenceOf(n);
      return ref?.status==='resolved'&&ref.matchedSpace==='value'&&ref.symbolId!==null&&
        ref.target.role==='read'&&localOwners.get(ref.symbolId)===owner?ref.symbolId:undefined;
    };
    function guard(n:EcmaExpression):Guard|undefined {
      n=unwrap(n);
      if(n.kind!=='BinaryExpression'||!['===','!=='].includes(n.operator))return;
      for(const [left,right] of [[unwrap(n.left),unwrap(n.right)],[unwrap(n.right),unwrap(n.left)]] as const) {
        let target=left,value:GuardValue|undefined;
        if(left.kind==='UnaryExpression'&&left.operator==='typeof'&&right.kind==='Literal'&&right.literalKind==='string'&&primitiveNames.has(String(right.value))) {
          target=unwrap(left.argument);value={kind:'typeof',name:right.value as Primitive};
        }else if(left.kind==='Identifier') {
          if(right.kind==='Literal'&&right.literalKind!=='regexp')value={kind:'literal',name:right.literalKind,value:right.literalKind==='null'?undefined:right.value as string|number|boolean};
          else if(right.kind==='Identifier'&&right.name==='undefined'&&module.binding.referenceOf(right)?.status==='unresolved')value={kind:'literal',name:'undefined'};
        }
        if(target.kind!=='Identifier'||!value)continue;
        const id=symbol(target);
        if(id!==undefined)return {symbol:id,value,positive:n.operator==='==='};
      }
    }
    // Solo expresiones con orden de evaluación modelado. Una llamada puede
    // alterar capturas; las guardas no sobreviven a llamadas ni escrituras.
    function expression(n:EcmaExpression,g:Guards,depth=0):Guards {
      if(depth>128){complete=false;return blocked;}
      switch(n.kind) {
        case 'Identifier':{
          const id=symbol(n);if(id!==undefined){const applicable=g.filter(x=>x.symbol===id);if(applicable.length)uses.set(n,applicable);}
          return g;
        }
        case 'Literal':case 'ThisExpression':case 'FunctionExpression':case 'ArrowFunctionExpression':return g;
        case 'ParenthesizedExpression':case 'TsAsExpression':case 'TsTypeAssertion':case 'TsNonNullExpression':case 'TsSatisfiesExpression':
          return expression(n.expression,g,depth+1);
        case 'UnaryExpression': {
          if(n.operator==='delete')return blocked;
          const rest=expression(n.argument,g,depth+1);
          return ['typeof','void','!'].includes(n.operator)?rest:blocked;
        }
        case 'BinaryExpression':{
          const left=expression(n.left,g,depth+1),right=expression(n.right,left,depth+1);
          // La coerción de operandos no primitivos puede ejecutar código.
          return ['===','!=='].includes(n.operator)?right:blocked;
        }
        case 'CallExpression':case 'NewExpression': {
          if(n.kind==='CallExpression'&&n.optional){complete=false;return blocked;}
          let rest=expression(n.callee,g,depth+1);
          for(const arg of n.arguments) {
            if(arg.kind==='SpreadElement'){rest=blocked;complete=false;}else rest=expression(arg,rest,depth+1);
          }
          return blocked;
        }
        // No analizar subexpresiones con ruta/evaluación aún desconocida.
        default:complete=false;return blocked;
      }
    }
    function join(paths:Ingress[],n:EcmaNode):Path|undefined {
      if(!paths.length)return;
      const block=add('join',n);for(const p of paths)connect(p.block,block,p.kind);
      return {block,guards:paths.some(p=>p.guards.includes(barrier))?blocked:paths[0].guards.filter(g=>paths.every(p=>p.guards.includes(g)))};
    }
    function sequence(body:readonly EcmaStatement[],p:Ingress,depth:number,anchor:EcmaNode):Path|undefined {
      let next:Path|undefined=p;
      let kind=p.kind;
      for(const n of body) {
        if(!next)break;
        next=statement(n,{...next,kind},depth+1);kind='next';
      }
      if(next&&kind!=='next'){const block=add('statement',anchor);connect(next.block,block,kind);return {block,guards:next.guards};}
      return next;
    }
    function statement(n:EcmaStatement,p:Ingress,depth:number):Path|undefined {
      if(depth>128){complete=false;const block=add('opaque',n);connect(p.block,block,p.kind);return {block,guards:blocked};}
      if(n.kind==='BlockStatement')return sequence(n.body,p,depth,n);
      if(n.kind==='IfStatement') {
        const block=add('condition',n.test);connect(p.block,block,p.kind);
        const g=expression(n.test,p.guards),proof=guard(n.test);
        const branch=(positive:boolean):Ingress=>({block,kind:positive?'true':'false',guards:!proof||g.includes(barrier)?blocked:g.length<64?[...g,positive?proof:{...proof,positive:!proof.positive}]:blocked});
        const a=statement(n.consequent,branch(true),depth+1);
        const b=n.alternate?statement(n.alternate,branch(false),depth+1):undefined;
        return join([...(a?[{...a,kind:'next' as const}]:[]),...(n.alternate?(b?[{...b,kind:'next' as const}]:[]):[branch(false)])],n);
      }
      if(n.kind==='ExportNamedDeclaration'&&n.declaration)return statement(n.declaration,p,depth+1);
      const kind=n.kind==='ReturnStatement'?'return':n.kind==='ThrowStatement'?'throw':'statement';
      let g=p.guards;
      if(n.kind==='VariableDeclaration') {
        for(const d of n.declarations) {
          if(d.init)g=expression(d.init,g);
          if(d.id.kind!=='Identifier')g=blocked;
          else if(d.init){const id=module.binding.symbolOfDeclaration(d.id);g=g.filter(x=>x.symbol!==id);}
        }
      } else if(n.kind==='ExpressionStatement')g=expression(n.expression,g);
      else if(n.kind==='ReturnStatement'||n.kind==='ThrowStatement') {if(n.argument)expression(n.argument,g);}
      else if(!['EmptyStatement','FunctionDeclaration','TsTypeAliasDeclaration','TsInterfaceDeclaration','ImportDeclaration','ExportAllDeclaration','ExportNamedDeclaration','TsFunctionOverloadDeclaration'].includes(n.kind)) {
        complete=false;const block=add('opaque',n);connect(p.block,block,p.kind);return {block,guards:blocked};
      }
      const block=add(kind,n);connect(p.block,block,p.kind);
      if(kind==='return'||kind==='throw'){connect(block,exit,kind);return;}
      return {block,guards:g};
    }
    const start:Ingress={block:entry,kind:'next',guards:[]};
    const body=owner.body;
    let end:Path|undefined;
    if(Array.isArray(body))end=sequence(body as readonly EcmaStatement[],start,0,node);
    else if((body as EcmaNode).kind==='BlockStatement')end=statement(body as EcmaStatement,start,0);
    else {expression(body as EcmaExpression,[]);const block=add('return',body as EcmaNode);connect(entry,block,'next');connect(block,exit,'return');}
    if(end)connect(end.block,exit,'next');
    graphs.push(Object.freeze({id:graphs.length,ownerKind:node.kind,range:range(node),entry,exit,complete,blocks:Object.freeze(blocks),edges:Object.freeze(edges)}));
  }
  return {graphs:Object.freeze(graphs),uses};
}

/** Refinar solo cuando todas las alternativas son representables. Un
 * resultado vacío se conserva diferido: no certificamos inalcanzabilidad
 * semántica ni eliminamos diagnósticos de ramas contradictorias. */
export function refineCompatibleFlow(table:Table,fact:CompatibleTypeFact,guards:Guards|undefined):CompatibleTypeFact {
  if(!guards?.length)return fact;
  let id=fact.typeId;
  for(const g of guards) {
    const v=g.value;
    const target=v.kind==='typeof'||v.name==='null'||v.name==='undefined'?table.keyword(v.name):table.literal(v.name as 'number'|'string'|'boolean'|'bigint',v.value!);
    const t=table.types[id],members=t.kind==='union'?t.members:[id],out:number[]=[];
    for(const m of members) {
      const type=table.types[m];
      if(type.kind==='deferred'||type.kind==='intersection'||type.kind==='keyword'&&['any','void'].includes(type.name))return fact;
      if(type.kind==='keyword'&&type.name==='unknown'){out.push(g.positive?target:m);continue;}
      const name=type.kind==='literal'?type.literalKind:type.kind==='keyword'?type.name:undefined;
      // Las formas estructurales pueden admitir primitivos; no resolver
      // typeof ni igualdad primitiva sobre ellas, salvo null/undefined.
      if((!name||name==='object')&&v.name!=='null'&&v.name!=='undefined')return fact;
      if(name!==v.name){if(!g.positive)out.push(m);continue;}
      if(v.kind==='typeof'||v.name==='null'||v.name==='undefined'||m===target) {
        if(g.positive)out.push(m);
      }else if(type.kind==='keyword') {
        if(g.positive)out.push(target);
        else if(v.name==='boolean')out.push(table.literal('boolean',!v.value));
        else out.push(m);
      }else if(!g.positive)out.push(m);
    }
    if(!out.length)return fact;
    id=table.union(out);
  }
  return id===fact.typeId?fact:table.fact(id);
}
