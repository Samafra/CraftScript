import type { SemanticModule } from '../binder/semantic-model.js';
import type { EcmaNode, EcmaExpression, EcmaStatement, EcmaRange, EcmaVariableDeclarator } from '../parser/ecmascript-ast.js';
import type { CompatibleFlowGraph, CompatibleFlowBlock, CompatibleFlowEdge, CompatibleTypeFact } from './compatible-type-model.js';
import type { createCompatibleTypeTable } from './compatible-types.js';

type Table=ReturnType<typeof createCompatibleTypeTable>;
type Primitive='number'|'string'|'boolean'|'bigint'|'symbol'|'undefined';
type LiteralValue={name:Primitive|'null';value?:string|number|boolean};
type GuardValue={kind:'typeof';name:Primitive}|({kind:'literal'|'assignment'}&LiteralValue)|
  ({kind:'discriminant';property:string}&LiteralValue)|{kind:'truthy'};
interface Guard {symbol:number;value:GuardValue;positive:boolean}
type Guards=readonly Guard[];
/** Disyunción acotada de caminos: undefined es el estado opaco, no un
 * camino imposible. Cada fila es una conjunción ordenada de restricciones. */
type State=readonly Guards[]|undefined;
const initial:State=[[]];
const maxPaths=32,maxGuards=64;
interface Path {block:number;state:State}
interface Ingress extends Path {kind:CompatibleFlowEdge['kind']}
interface Branches {yes:Ingress;no:Ingress}
type RuntimeOwner=EcmaNode & {body:EcmaNode|readonly EcmaStatement[]};
const primitiveNames=new Set<string>(['number','string','boolean','bigint','symbol','undefined']);
const functions=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
const range=(n:EcmaRange)=>Object.freeze({start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn});
const unwrap=(n:EcmaExpression):EcmaExpression=>{while(n.kind==='ParenthesizedExpression')n=n.expression;return n;};
const next=(p:Path):Ingress=>({...p,kind:'next'});
function merge(states:readonly State[]):State {
  if(states.some(s=>s===undefined))return;
  const rows:Guards[]=[],seen=new Set<string>();
  for(const state of states)for(const row of state!) {
    // Mismo camino semántico, aunque proceda de una arista diferente.
    const key=JSON.stringify(row);
    if(!seen.has(key)){seen.add(key);rows.push(row);}
    if(rows.length>maxPaths)return;
  }
  return rows;
}
function constrain(state:State,guard:Guard,replace=false):State {
  if(!state)return;
  const rows=state.map(row=>{
    const prior=replace?row.filter(g=>g.symbol!==guard.symbol):row;
    return prior.some(g=>g.symbol===guard.symbol&&g.positive===guard.positive&&JSON.stringify(g.value)===JSON.stringify(guard.value))?prior:[...prior,guard];
  });
  return rows.some(row=>row.length>maxGuards)?undefined:rows;
}

/** CFG estructurado con evaluación por caminos, identidades léxicas y
 * barreras conservadoras para efectos y construcciones aún no modelados. */
export function buildCompatibleFlow(module:SemanticModule,visits:readonly {node:EcmaNode;owner:EcmaNode;parent?:EcmaNode}[]) {
  const localOwners=new Map<number,EcmaNode>(),mutable=new Set<number>();
  for(const {node,owner,parent} of visits) {
    if(node.kind!=='Identifier')continue;
    const id=module.binding.symbolOfDeclaration(node);if(id===undefined)continue;
    const s=module.binding.symbols[id],d=s.declarations.filter(d=>d.spaces.includes('value'));
    if(d.length!==1||d[0].ambient||!['parameter','let','const','var'].includes(d[0].kind))continue;
    // Solo las inicializaciones anotadas simples se modelan por contrato;
    // una asignación de literal explícita puede establecer el estado después.
    if(parent?.kind==='VariableDeclarator') {
      const declaration=parent as EcmaVariableDeclarator;
      if(declaration.init&&declaration.typeAnnotation&&declaration.typeAnnotation.type.kind!=='TsKeywordType'&&
        declaration.init.kind!=='Literal')continue;
    }
    localOwners.set(id,owner);
    if(d[0].kind!=='const')mutable.add(id);
  }
  const uses=new WeakMap<EcmaNode,State>(),graphs:CompatibleFlowGraph[]=[];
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
    const step=(p:Ingress,kind:CompatibleFlowBlock['kind'],n:EcmaNode,state=p.state):Path=>{
      const block=add(kind,n);connect(p.block,block,p.kind);return {block,state};
    };
    const symbol=(n:EcmaNode,write=false):number|undefined=>{
      const ref=module.binding.referenceOf(n);
      return ref?.status==='resolved'&&ref.matchedSpace==='value'&&ref.symbolId!==null&&
        (write?ref.target.role==='write'&&mutable.has(ref.symbolId):ref.target.role==='read')&&localOwners.get(ref.symbolId)===owner?ref.symbolId:undefined;
    };
    function literal(n:EcmaExpression):LiteralValue|undefined {
      n=unwrap(n);
      if(n.kind==='Literal'&&n.literalKind!=='regexp'&&(n.literalKind!=='number'||Number.isFinite(n.value)))return {name:n.literalKind,value:n.literalKind==='null'?undefined:n.value as string|number|boolean};
      if(n.kind==='Identifier'&&n.name==='undefined'&&module.binding.referenceOf(n)?.status==='unresolved')return {name:'undefined'};
    }
    function guard(n:EcmaExpression):Guard|undefined {
      n=unwrap(n);
      if(n.kind==='Identifier'){
        const id=symbol(n);return id===undefined?undefined:{symbol:id,value:{kind:'truthy'},positive:true};
      }
      if(n.kind!=='BinaryExpression'||!['===','!=='].includes(n.operator))return;
      for(const [left,right] of [[unwrap(n.left),unwrap(n.right)],[unwrap(n.right),unwrap(n.left)]] as const) {
        let target=left,value:GuardValue|undefined;
        if(left.kind==='UnaryExpression'&&left.operator==='typeof'&&right.kind==='Literal'&&right.literalKind==='string'&&primitiveNames.has(String(right.value))) {
          target=unwrap(left.argument);value={kind:'typeof',name:right.value as Primitive};
        }else if(left.kind==='Identifier') {
          const v=literal(right);if(v)value={kind:'literal',...v};
        }else if(left.kind==='MemberExpression'&&!left.optional&&!left.computed&&left.object.kind==='Identifier'&&left.property.kind==='Identifier') {
          const v=literal(right);if(v){target=left.object;value={kind:'discriminant',property:left.property.name,...v};}
        }
        if(target.kind!=='Identifier'||!value)continue;
        const id=symbol(target);
        if(id!==undefined)return {symbol:id,value,positive:n.operator==='==='};
      }
    }
    function record(n:EcmaNode,state:State):void {
      const id=symbol(n);if(id===undefined||!state)return;
      const rows=state.map(row=>row.filter(g=>g.symbol===id));
      if(rows.some(row=>row.length))uses.set(n,rows);
    }
    function join(paths:Ingress[],n:EcmaNode):Path|undefined {
      if(!paths.length)return;
      const block=add('join',n);for(const p of paths)connect(p.block,block,p.kind);
      return {block,state:merge(paths.map(p=>p.state))};
    }
    // La condición conserva las aristas de cortocircuito. Un resultado
    // opaco invalida futuros refinamientos en ese camino, no el otro.
    function condition(test:EcmaExpression,p:Ingress,depth:number):Branches {
      const n=unwrap(test);
      if(depth<128&&n.kind==='UnaryExpression'&&n.operator==='!'){
        const b=condition(n.argument,p,depth+1);return {yes:b.no,no:b.yes};
      }
      if(depth<128&&n.kind==='LogicalExpression'&&n.operator!=='??'){
        const left=condition(n.left,p,depth+1);
        const right=condition(n.right,n.operator==='&&'?left.yes:left.no,depth+1);
        return n.operator==='&&'?{yes:right.yes,no:next(join([left.no,right.no],n)!)}:
          {yes:next(join([left.yes,right.yes],n)!),no:right.no};
      }
      if(depth<128&&n.kind==='ConditionalExpression'){
        const test=condition(n.test,p,depth+1),a=condition(n.consequent,test.yes,depth+1),b=condition(n.alternate,test.no,depth+1);
        return {yes:next(join([a.yes,b.yes],n)!),no:next(join([a.no,b.no],n)!)};
      }
      const proof=depth<128?guard(n):undefined;
      // Una comparación directa de discriminante no requiere tipar toda
      // la propiedad como expresión; la prueba se verifica sobre la unión.
      const evaluated=proof?.value.kind==='discriminant'?step(p,'expression',n):expression(n,p,depth+1);
      const testBlock=step(next(evaluated),'condition',n);
      // Una lectura de propiedad no prueba nada sobre otros bindings
      // (puede ser un getter); conservar solo las restricciones del receptor.
      const state=proof?.value.kind==='discriminant'&&testBlock.state?.some(row=>row.some(g=>g.symbol!==proof.symbol))?undefined:testBlock.state;
      const branch=(positive:boolean):Ingress=>({block:testBlock.block,kind:positive?'true':'false',
        state:proof?constrain(state,{...proof,positive:positive===proof.positive}):undefined});
      return {yes:branch(true),no:branch(false)};
    }
    function nullish(n:EcmaExpression,p:Ingress,depth:number):Branches {
      const evaluated=expression(n,p,depth+1),test=step(next(evaluated),'condition',n);
      const x=unwrap(n),id=x.kind==='Identifier'?symbol(x):undefined;
      const g=(name:'null'|'undefined',positive:boolean):Guard=>({symbol:id!,value:{kind:'literal',name},positive});
      return {yes:{block:test.block,kind:'true',state:id===undefined?undefined:merge([constrain(test.state,g('null',true)),constrain(test.state,g('undefined',true))])},
        no:{block:test.block,kind:'false',state:id===undefined?undefined:constrain(constrain(test.state,g('null',false)),g('undefined',false))}};
    }
    // Un bloque de expresión solo es necesario para materializar una
    // arista no secuencial. Los operadores condicionales crean sus propios
    // bloques, de modo que no se representa el RHS como incondicional.
    function expression(n:EcmaExpression,p:Ingress,depth=0):Path {
      const current=p.kind==='next'?{block:p.block,state:p.state}:step(p,'expression',n);
      const done=(state:State):Path=>({...current,state});
      if(depth>128){complete=false;return done(undefined);}
      switch(n.kind) {
        case 'Identifier':record(n,current.state);return current;
        case 'Literal':case 'ThisExpression':case 'FunctionExpression':case 'ArrowFunctionExpression':return current;
        case 'ParenthesizedExpression':case 'TsAsExpression':case 'TsTypeAssertion':case 'TsNonNullExpression':case 'TsSatisfiesExpression':
          return expression(n.expression,next(current),depth+1);
        case 'UnaryExpression': {
          if(n.operator==='delete')return done(undefined);
          const rest=expression(n.argument,next(current),depth+1);
          return ['typeof','void','!'].includes(n.operator)?rest:{...rest,state:undefined};
        }
        case 'BinaryExpression':{
          const left=expression(n.left,next(current),depth+1),right=expression(n.right,next(left),depth+1);
          return ['===','!=='].includes(n.operator)?right:{...right,state:undefined};
        }
        case 'LogicalExpression': {
          const b=n.operator==='??'?nullish(n.left,next(current),depth):condition(n.left,next(current),depth+1);
          const take=n.operator==='||'?b.no:b.yes,skip=n.operator==='||'?b.yes:b.no;
          return join([skip,next(expression(n.right,take,depth+1))],n)!;
        }
        case 'ConditionalExpression': {
          const b=condition(n.test,next(current),depth+1);
          return join([next(expression(n.consequent,b.yes,depth+1)),next(expression(n.alternate,b.no,depth+1))],n)!;
        }
        case 'AssignmentExpression': {
          if(n.operator!=='='||n.left.kind!=='Identifier'){complete=false;return done(undefined);}
          const id=symbol(n.left,true),right=expression(n.right,next(current),depth+1),v=literal(n.right);
          // La derecha literal selecciona alternativas del contrato;
          // un RHS arbitrario, una escritura externa o un destino complejo
          // mantienen la barrera hasta incorporar sus efectos.
          return {...right,state:id===undefined||!v?undefined:constrain(right.state,{symbol:id,value:{kind:'assignment',...v},positive:true},true)};
        }
        case 'MemberExpression': {
          if(n.optional||n.computed||n.object.kind!=='Identifier'){complete=false;return done(undefined);}
          record(n.object,current.state);return done(undefined);
        }
        case 'CallExpression':case 'NewExpression': {
          if(n.kind==='CallExpression'&&n.optional){complete=false;return done(undefined);}
          let rest=expression(n.callee,next(current),depth+1);
          for(const arg of n.arguments) {
            if(arg.kind==='SpreadElement'){rest={...rest,state:undefined};complete=false;}else rest=expression(arg,next(rest),depth+1);
          }
          return {...rest,state:undefined};
        }
        default:complete=false;return done(undefined);
      }
    }
    function sequence(body:readonly EcmaStatement[],p:Ingress,depth:number,anchor:EcmaNode):Path|undefined {
      let incoming:Ingress|undefined=p;
      for(const n of body) {
        if(!incoming)break;
        const result:Path|undefined=statement(n,incoming,depth+1);
        incoming=result&&next(result);
      }
      if(!incoming)return;
      return incoming.kind==='next'?incoming:step(incoming,'statement',anchor);
    }
    function statement(n:EcmaStatement,p:Ingress,depth:number):Path|undefined {
      if(depth>128){complete=false;return {...step(p,'opaque',n),state:undefined}; }
      if(n.kind==='BlockStatement')return sequence(n.body,p,depth,n);
      if(n.kind==='IfStatement') {
        const b=condition(n.test,p,depth+1);
        const a=statement(n.consequent,b.yes,depth+1),other=n.alternate?statement(n.alternate,b.no,depth+1):undefined;
        return join([...(a?[next(a)]:[]),...(n.alternate?(other?[next(other)]:[]):[b.no])],n);
      }
      if(n.kind==='ExportNamedDeclaration'&&n.declaration)return statement(n.declaration,p,depth+1);
      const kind=n.kind==='ReturnStatement'?'return':n.kind==='ThrowStatement'?'throw':'statement';
      let current:Path=p;
      // Materializar la rama antes de evaluar sus expresiones.
      if(p.kind!=='next')current=step(p,'expression',n);
      if(n.kind==='VariableDeclaration') {
        for(const d of n.declarations) {
          if(d.init)current=expression(d.init,next(current));
          if(d.id.kind!=='Identifier'){current={...current,state:undefined};continue;}
          const id=module.binding.symbolOfDeclaration(d.id);
          if(d.init&&id!==undefined){
            const v=literal(d.init);
            // Solo inicializadores anotados: la inferencia fresca ya tiene
            // su propio contrato; no cambiar el tipo inferido del símbolo.
            if(d.typeAnnotation&&v)current={...current,state:constrain(current.state,{symbol:id,value:{kind:'assignment',...v},positive:true},true)};
            else current={...current,state:current.state?.map(row=>row.filter(g=>g.symbol!==id))};
          }
        }
      } else if(n.kind==='ExpressionStatement')current=expression(n.expression,next(current));
      else if(n.kind==='ReturnStatement'||n.kind==='ThrowStatement') {if(n.argument)current=expression(n.argument,next(current));}
      else if(!['EmptyStatement','FunctionDeclaration','TsTypeAliasDeclaration','TsInterfaceDeclaration','ImportDeclaration','ExportAllDeclaration','ExportNamedDeclaration','TsFunctionOverloadDeclaration'].includes(n.kind)) {
        complete=false;return {...step(next(current),'opaque',n),state:undefined};
      }
      const block=step(next(current),kind,n);
      if(kind==='return'||kind==='throw'){connect(block.block,exit,kind);return;}
      return block;
    }
    const start:Ingress={block:entry,kind:'next',state:initial};
    const body=owner.body;
    let end:Path|undefined;
    if(Array.isArray(body))end=sequence(body as readonly EcmaStatement[],start,0,node);
    else if((body as EcmaNode).kind==='BlockStatement')end=statement(body as EcmaStatement,start,0);
    else {const p=expression(body as EcmaExpression,start),block=step(next(p),'return',body as EcmaNode);connect(block.block,exit,'return');}
    if(end)connect(end.block,exit,'next');
    graphs.push(Object.freeze({id:graphs.length,ownerKind:node.kind,range:range(node),entry,exit,complete,blocks:Object.freeze(blocks),edges:Object.freeze(edges)}));
  }
  return {graphs:Object.freeze(graphs),uses};
}

/** El refinamiento no altera la declaración. Si una alternativa o camino
 * no puede calcularse, conservar el hecho anterior. Descartar caminos
 * contradictorios solo si queda otro representable; nunca emitir never aquí. */
export function refineCompatibleFlow(table:Table,fact:CompatibleTypeFact,state:State):CompatibleTypeFact {
  if(!state?.some(row=>row.length))return fact;
  const literalId=(v:LiteralValue)=>v.name==='null'||v.name==='undefined'?table.keyword(v.name):table.literal(v.name as 'number'|'string'|'boolean'|'bigint',v.value!);
  function apply(id:number,g:Guard):number|null|undefined {
    const v=g.value,t=table.types[id],members=t.kind==='union'?t.members:[id],out:number[]=[];
    for(const m of members) {
      const type=table.types[m];
      if(type.kind==='deferred'||type.kind==='intersection'||type.kind==='keyword'&&['any','void'].includes(type.name))return;
      if(v.kind==='truthy') {
        // Sin representar "number distinto de cero" o "string no vacío":
        // conservar los primitivos amplios en ambas ramas.
        if(type.kind==='literal'){
          const truth=type.literalKind==='bigint'?type.value!=='0':!!type.value;
          if(truth===g.positive)out.push(m);
        }else if(type.kind==='keyword'){
          if(type.name==='null'||type.name==='undefined'){if(!g.positive)out.push(m);}
          else if(type.name==='boolean')out.push(table.literal('boolean',g.positive));
          else if(['number','string','bigint','symbol'].includes(type.name))out.push(m);
          else return;
        }else return;
        continue;
      }
      const target=v.kind==='typeof'?table.keyword(v.name):literalId(v);
      if(v.kind==='discriminant'){
        // Solo registros cerrados con discriminante obligatorio de literal
        // único; clases, opcionales, getters y uniones de etiquetas se difieren.
        if(type.kind!=='object')return;
        const prop=type.properties.find(p=>p.name===v.property);
        if(!prop||prop.optional)return;
        const tag=table.types[prop.typeId];
        if(tag.kind!=='literal'&&!(tag.kind==='keyword'&&['null','undefined'].includes(tag.name)))return;
        if((prop.typeId===target)===g.positive)out.push(m);
        continue;
      }
      if(v.kind==='assignment'){
        if(type.kind==='keyword'&&type.name==='unknown'){out.push(m);continue;}
        if(type.kind!=='literal'&&type.kind!=='keyword')return;
        if(table.assignable(target,m)==='yes')out.push(type.kind==='keyword'&&type.name==='boolean'?target:m);
        continue;
      }
      if(type.kind==='keyword'&&type.name==='unknown'){out.push(g.positive?target:m);continue;}
      const name=type.kind==='literal'?type.literalKind:type.kind==='keyword'?type.name:undefined;
      if((!name||name==='object')&&v.name!=='null'&&v.name!=='undefined')return;
      if(name!==v.name){if(!g.positive)out.push(m);continue;}
      if(v.kind==='typeof'||v.name==='null'||v.name==='undefined'||m===target) {
        if(g.positive)out.push(m);
      }else if(type.kind==='keyword') {
        if(g.positive)out.push(target);
        else if(v.name==='boolean')out.push(table.literal('boolean',!v.value));
        else out.push(m);
      }else if(!g.positive)out.push(m);
    }
    return out.length?table.union(out):v.kind==='assignment'?undefined:null;
  }
  const alternatives:number[]=[];
  paths:for(const row of state){
    let id=fact.typeId;
    for(const g of row){
      const refined=apply(id,g);
      if(refined===undefined)return fact;
      if(refined===null)continue paths;
      id=refined;
    }
    alternatives.push(id);
  }
  if(!alternatives.length)return fact;
  const id=table.union(alternatives);
  return id===fact.typeId?fact:table.fact(id);
}
