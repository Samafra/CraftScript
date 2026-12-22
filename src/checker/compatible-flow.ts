import type { SemanticModule } from '../binder/semantic-model.js';
import type { EcmaNode, EcmaExpression, EcmaStatement, EcmaRange, EcmaVariableDeclarator, EcmaWhile, EcmaDoWhile, EcmaFor, EcmaForIn, EcmaForOf, EcmaSwitch, EcmaParameter, EcmaTry, EcmaCatchClause } from '../parser/ecmascript-ast.js';
import type { CompatibleFlowGraph, CompatibleFlowBlock, CompatibleFlowEdge, CompatibleFlowLoop, CompatibleTypeFact } from './compatible-type-model.js';
import type { createCompatibleTypeTable } from './compatible-types.js';

type Table=ReturnType<typeof createCompatibleTypeTable>;
type Primitive='number'|'string'|'boolean'|'bigint'|'symbol'|'undefined';
type LiteralValue={name:Primitive|'null';value?:string|number|boolean};
type GuardValue={kind:'typeof';name:Primitive}|({kind:'literal'|'assignment'}&LiteralValue)|
  ({kind:'discriminant';property:string}&LiteralValue)|{kind:'truthy'}|{kind:'barrier'}|{kind:'fresh'};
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
interface ControlTarget {kind:'loop'|'switch'|'label';labels:readonly string[];breaks:Ingress[];continues:Ingress[]}
type CompletionKind='return'|'throw'|'break'|'continue';
interface Completion {kind:CompletionKind;path:Ingress;target?:ControlTarget}
interface ExceptionRegion {controlDepth:number;catching:boolean;finalizing:boolean;caught:Ingress[];pending:Completion[]}
type Loop=EcmaWhile|EcmaDoWhile|EcmaFor|EcmaForIn|EcmaForOf;
const maxLoopPasses=8,maxSpeculativeSteps=4096,maxFinallyCopies=64;
const exhausted=Symbol('flow-budget');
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
    // Catch starts a fresh lexical binding, not a fresh state for
    // mutable outer values whose effective types are unknown.
    if(row.some(g=>g.value.kind==='barrier')&&!row.some(g=>g.symbol===guard.symbol&&g.value.kind==='fresh'))return row;
    const prior=replace?row.filter(g=>g.symbol!==guard.symbol||g.value.kind==='fresh'):row;
    return prior.some(g=>g.symbol===guard.symbol&&g.positive===guard.positive&&JSON.stringify(g.value)===JSON.stringify(guard.value))?prior:[...prior,guard];
  });
  return rows.some(row=>row.length>maxGuards)?undefined:rows;
}

/** CFG estructurado con evaluación por caminos, identidades léxicas y
 * barreras conservadoras para efectos y construcciones aún no modelados. */
export function buildCompatibleFlow(module:SemanticModule,visits:readonly {node:EcmaNode;owner:EcmaNode;parent?:EcmaNode}[]) {
  const localOwners=new Map<number,EcmaNode>(),mutable=new Set<number>(),numeric=new Set<number>();
  for(const {node,owner,parent} of visits) {
    if(node.kind!=='Identifier')continue;
    const id=module.binding.symbolOfDeclaration(node);if(id===undefined)continue;
    const s=module.binding.symbols[id],d=s.declarations.filter(d=>d.spaces.includes('value'));
    if(d.length!==1||d[0].ambient||!['parameter','let','const','var','catch-parameter'].includes(d[0].kind))continue;
    if(d[0].kind==='catch-parameter'&&(parent?.kind!=='CatchClause'||(parent as EcmaCatchClause).param!==node))continue;
    // Solo las inicializaciones anotadas simples se modelan por contrato;
    // una asignación de literal explícita puede establecer el estado después.
    if(parent?.kind==='VariableDeclarator') {
      const declaration=parent as EcmaVariableDeclarator;
      if(declaration.init&&declaration.typeAnnotation&&declaration.typeAnnotation.type.kind!=='TsKeywordType'&&
        declaration.init.kind!=='Literal')continue;
    }
    const variable=parent?.kind==='VariableDeclarator'?parent as EcmaVariableDeclarator:undefined;
    const annotation=variable?.typeAnnotation??(d[0].kind==='parameter'?(node as EcmaParameter).typeAnnotation:undefined);
    if(annotation?.type.kind==='TsKeywordType'&&['number','bigint'].includes(annotation.type.name)||
      variable&&!annotation&&variable.init?.kind==='Literal'&&['number','bigint'].includes(variable.init.literalKind))numeric.add(id);
    localOwners.set(id,owner);
    if(d[0].kind!=='const')mutable.add(id);
  }
  const uses=new WeakMap<EcmaNode,State>(),graphs:CompatibleFlowGraph[]=[];
  for(const {node} of visits) {
    if(node.kind!=='Program'&&!functions.has(node.kind))continue;
    const owner=node as RuntimeOwner;
    const blocks:CompatibleFlowBlock[]=[],edges:CompatibleFlowEdge[]=[],loops:CompatibleFlowLoop[]=[];
    let complete=true;
    const controls:ControlTarget[]=[],regions:ExceptionRegion[]=[];
    let finallyCopies=0,finalizerDepth=0;
    const clearedFinalizers=new WeakSet<EcmaNode>();
    let dryDepth=0,dryBudget=maxSpeculativeSteps;
    function tick():void {if(dryDepth&&--dryBudget<0)throw exhausted;}
    // La simulación no publica nodos, aristas ni hechos de usos. También
    // revierte las salidas etiquetadas hacia controles que la contienen.
    function speculate<T>(run:()=>T):T {
      const blockCount=blocks.length,edgeCount=edges.length,priorComplete=complete;
      const targets=controls.map(c=>({c,b:c.breaks.length,k:c.continues.length}));
      const protectedRegions=regions.map(r=>({r,c:r.caught.length,p:r.pending.length}));
      const copies=finallyCopies;
      dryDepth++;
      try{return run();}
      finally{
        dryDepth--;blocks.length=blockCount;edges.length=edgeCount;complete=priorComplete;
        for(const {c,b,k} of targets){c.breaks.length=b;c.continues.length=k;}
        for(const {r,c,p} of protectedRegions){r.caught.length=c;r.pending.length=p;}
        finallyCopies=copies;
      }
    }
    function stableHeader(entry:State,back:(state:State)=>readonly Ingress[]):{state:State;passes:number;reason?:CompatibleFlowLoop['reason']} {
      if(!entry)return {state:undefined,passes:0,reason:'opaque-or-path-budget'};
      let state=entry,passes=0;
      try{
        for(let pass=0;pass<maxLoopPasses;pass++){
          passes++;const edges=speculate(()=>back(state));
          const joined=merge([entry,...edges.map(p=>p.state)]);
          if(!joined)return {state:undefined,passes,reason:'opaque-or-path-budget'};
          if(JSON.stringify(joined)===JSON.stringify(state))return {state:joined,passes};
          state=joined;
        }
      }catch(e){if(e!==exhausted||dryDepth)throw e;}
      // No convergencia o presupuesto agotado no prueban inalcanzabilidad.
      return {state:undefined,passes,reason:'iteration-budget'};
    }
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
        (write?['write','read-write'].includes(ref.target.role)&&mutable.has(ref.symbolId):ref.target.role==='read')&&localOwners.get(ref.symbolId)===owner?ref.symbolId:undefined;
    };
    function literal(n:EcmaExpression):LiteralValue|undefined {
      n=unwrap(n);
      if(n.kind==='Literal'&&n.literalKind!=='regexp'&&(n.literalKind!=='number'||Number.isFinite(n.value)))return {name:n.literalKind,value:n.literalKind==='null'?undefined:n.value as string|number|boolean};
      if(n.kind==='Identifier'&&n.name==='undefined'&&module.binding.referenceOf(n)?.status==='unresolved')return {name:'undefined'};
    }
    function numericOperand(n:EcmaExpression):boolean {
      n=unwrap(n);
      if(n.kind==='Literal')return n.literalKind==='number'||n.literalKind==='bigint';
      const id=n.kind==='Identifier'?symbol(n):undefined;
      return id!==undefined&&numeric.has(id);
    }
    function numericTest(n:EcmaExpression):boolean {
      return n.kind==='BinaryExpression'&&['<','<=','>','>='].includes(n.operator)&&numericOperand(n.left)&&numericOperand(n.right);
    }
    function comparison(left:EcmaExpression,right:EcmaExpression,positive:boolean):Guard|undefined {
      left=unwrap(left);right=unwrap(right);
      let target=left,value:GuardValue|undefined;
      if(left.kind==='UnaryExpression'&&left.operator==='typeof'&&right.kind==='Literal'&&right.literalKind==='string'&&primitiveNames.has(String(right.value))) {
        target=unwrap(left.argument);value={kind:'typeof',name:right.value as Primitive};
      }else if(left.kind==='Identifier') {
        const v=literal(right);if(v)value={kind:'literal',...v};
      }else if(left.kind==='MemberExpression'&&!left.optional&&!left.computed&&left.object.kind==='Identifier'&&left.property.kind==='Identifier') {
        const v=literal(right);if(v){target=left.object;value={kind:'discriminant',property:left.property.name,...v};}
      }
      if(target.kind!=='Identifier'||!value)return;
      const id=symbol(target);
      if(id!==undefined)return {symbol:id,value,positive};
    }
    function guard(n:EcmaExpression):Guard|undefined {
      n=unwrap(n);
      if(n.kind==='Identifier'){
        const id=symbol(n);return id===undefined?undefined:{symbol:id,value:{kind:'truthy'},positive:true};
      }
      if(n.kind!=='BinaryExpression'||!['===','!=='].includes(n.operator))return;
      return comparison(n.left,n.right,n.operator==='===')??comparison(n.right,n.left,n.operator==='===');
    }
    function record(n:EcmaNode,state:State):void {
      const id=symbol(n);if(dryDepth||id===undefined)return;
      const rows=state?.map(row=>row.filter(g=>g.symbol===id&&g.value.kind!=='barrier'));
      // Finally may be visited with several pending completions. A use
      // must be valid in all copies, including those with an opaque state.
      uses.set(n,uses.has(n)?merge([uses.get(n),rows]):rows);
    }
    function join(paths:Ingress[],n:EcmaNode):Path|undefined {
      if(!paths.length)return;
      const block=add('join',n);for(const p of paths)connect(p.block,block,p.kind);
      return {block,state:merge(paths.map(p=>p.state))};
    }
    function dispatch(completion:Completion):void {
      const {kind,path,target}=completion;
      for(let i=regions.length-1;i>=0;i--){
        const r=regions[i];
        if(kind==='throw'&&r.catching){r.caught.push(path);return;}
        // A break/continue of a loop contained entirely inside try
        // does not yet cross its finally.
        if(r.finalizing&&(!target||controls.indexOf(target)<r.controlDepth)){
          r.pending.push(completion);return;
        }
      }
      if(target)(kind==='break'?target.breaks:target.continues).push(path);
      else if(kind==='return'||kind==='throw')connect(path.block,exit,path.kind);
    }
    function potential(n:EcmaNode,p:Path):Path {
      // Only model implicit throws where protected regions exist. The
      // operation may fail after effects; no assumed effective type.
      if(!regions.length&&!finalizerDepth)return p;
      const source=step(next(p),'expression',n);
      dispatch({kind:'throw',path:{...source,state:undefined,kind:'exception'}});
      return source;
    }
    // La condición conserva las aristas de cortocircuito. Un resultado
    // opaco invalida futuros refinamientos en ese camino, no el otro.
    function condition(test:EcmaExpression,p:Ingress,depth:number):Branches {
      tick();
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
      const evaluated=proof?.value.kind==='discriminant'?potential(n,step(p,'expression',n)):expression(n,p,depth+1);
      const testBlock=step(next(evaluated),'condition',n);
      // Una lectura de propiedad no prueba nada sobre otros bindings
      // (puede ser un getter); conservar solo las restricciones del receptor.
      const state=proof?.value.kind==='discriminant'&&testBlock.state?.some(row=>row.some(g=>g.symbol!==proof.symbol))?undefined:testBlock.state;
      const branch=(positive:boolean):Ingress=>({block:testBlock.block,kind:positive?'true':'false',
        state:proof?constrain(state,{...proof,positive:positive===proof.positive}):numericTest(n)?state:undefined});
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
      tick();
      const current=p.kind==='next'?{block:p.block,state:p.state}:step(p,'expression',n);
      const done=(state:State):Path=>({...current,state});
      if(depth>128){complete=false;return {...potential(n,current),state:undefined};}
      switch(n.kind) {
        case 'Identifier': {
          record(n,current.state);
          const ref=module.binding.referenceOf(n);
          return ref?.status==='unresolved'&&n.name!=='undefined'?potential(n,current):current;
        }
        case 'Literal':case 'ThisExpression':case 'FunctionExpression':case 'ArrowFunctionExpression':return current;
        case 'ParenthesizedExpression':case 'TsAsExpression':case 'TsTypeAssertion':case 'TsNonNullExpression':case 'TsSatisfiesExpression':
          return expression(n.expression,next(current),depth+1);
        case 'UnaryExpression': {
          if(n.operator==='delete')return {...potential(n,current),state:undefined};
          const rest=expression(n.argument,next(current),depth+1);
          return ['typeof','void','!'].includes(n.operator)?rest:{...potential(n,rest),state:undefined};
        }
        case 'BinaryExpression':{
          const left=expression(n.left,next(current),depth+1),right=expression(n.right,next(left),depth+1);
          return ['===','!=='].includes(n.operator)||numericTest(n)?right:{...potential(n,right),state:undefined};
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
          if(n.operator!=='='||n.left.kind!=='Identifier'){complete=false;return {...potential(n,current),state:undefined};}
          const id=symbol(n.left,true),right=expression(n.right,next(current),depth+1),v=literal(n.right);
          // La derecha literal selecciona alternativas del contrato;
          // un RHS arbitrario, una escritura externa o un destino complejo
          // mantienen la barrera hasta incorporar sus efectos.
          return {...(id===undefined||!v?potential(n,right):right),state:id===undefined||!v?undefined:constrain(right.state,{symbol:id,value:{kind:'assignment',...v},positive:true},true)};
        }
        case 'UpdateExpression': {
          const id=n.argument.kind==='Identifier'?symbol(n.argument,true):undefined;
          // Un contador de contrato number/bigint no estrecha otros
          // bindings. No calcular su valor ni simular cada iteración.
          if(id===undefined||!numeric.has(id)){complete=false;return {...potential(n,current),state:undefined};}
          return done(current.state?.map(row=>row.filter(g=>g.symbol!==id)));
        }
        case 'MemberExpression': {
          if(n.optional||n.computed||n.object.kind!=='Identifier'){complete=false;return {...potential(n,current),state:undefined};}
          record(n.object,current.state);return {...potential(n,current),state:undefined};
        }
        case 'CallExpression':case 'NewExpression': {
          if(n.kind==='CallExpression'&&n.optional){complete=false;return {...potential(n,current),state:undefined};}
          let rest=expression(n.callee,next(current),depth+1);
          for(const arg of n.arguments) {
            if(arg.kind==='SpreadElement'){rest={...rest,state:undefined};complete=false;}else rest=expression(arg,next(rest),depth+1);
          }
          return {...potential(n,rest),state:undefined};
        }
        default:complete=false;return {...potential(n,current),state:undefined};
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
    function control(kind:ControlTarget['kind'],labels:readonly string[]):ControlTarget {
      return {kind,labels,breaks:[],continues:[]};
    }
    function withTarget<T>(target:ControlTarget,run:()=>T):T {
      controls.push(target);try{return run();}finally{controls.pop();}
    }
    function abrupt(n:Extract<EcmaStatement,{kind:'BreakStatement'|'ContinueStatement'}>,p:Ingress):undefined {
      const kind=n.kind==='BreakStatement'?'break':'continue';
      const target=[...controls].reverse().find(c=>n.label?c.labels.includes(n.label.name)&&(kind==='break'||c.kind==='loop'):
        kind==='continue'?c.kind==='loop':c.kind!=='label');
      const path=step(p,kind,n);
      if(!target){complete=false;return;}
      dispatch({kind,target,path:{...path,kind}});
    }
    function opaque(n:EcmaStatement,p:Ingress):Path {
      complete=false;
      const path={...step(p,'opaque',n),state:undefined};
      // Un try/finally opaco puede saltar fuera del constructo, incluso
      // cuando no alcanza su arista secuencial. No certificar la salida.
      for(const c of controls){
        dispatch({kind:'break',target:c,path:{...path,kind:'opaque'}});
        if(c.kind==='loop')dispatch({kind:'continue',target:c,path:{...path,kind:'opaque'}});
      }
      if(regions.length||finalizerDepth){
        dispatch({kind:'throw',path:{...path,kind:'opaque'}});
        dispatch({kind:'return',path:{...path,kind:'opaque'}});
      }
      return path;
    }
    function loop(n:Loop,p:Ingress,depth:number,labels:readonly string[]):Path|undefined {
      let pre:Path=p;
      if(p.kind!=='next')pre=step(p,'expression',n);
      if(n.kind==='ForStatement'&&n.init)pre=n.init.kind==='VariableDeclaration'?statement(n.init,next(pre),depth+1)!:expression(n.init,next(pre));
      // El protocolo de iteración, destructuración y await siguen siendo
      // opacos, pero los destinos de salto y la arista de retorno existen.
      if(n.kind==='ForInStatement'||n.kind==='ForOfStatement'){
        pre=expression(n.right,next(pre));const head=step(next(pre),'loop',n),test=potential(n,step(next(head),'condition',n.right));
        complete=false;
        if(!dryDepth)loops.push(Object.freeze({header:head.block,status:'deferred',passes:0,reason:'iteration-protocol'}));
        const target=control('loop',labels),body=withTarget(target,()=>statement(n.body,{...test,kind:'true',state:undefined},depth+1));
        const repeat=join([...(body?[next(body)]:[]),...target.continues],n);
        if(repeat)connect(repeat.block,head.block,'back');
        return join([{...test,kind:'false',state:undefined},...target.breaks],n);
      }
      const ordinary=n,header=step(next(pre),'loop',n);
      const test=(expressionNode:EcmaExpression|null,p:Path):{yes?:Ingress;no?:Ingress}=>{
        if(!expressionNode)return {yes:{...p,kind:'next'}};
        const e=unwrap(expressionNode);
        if(e.kind==='Literal'&&e.literalKind==='boolean'){
          const b=step(next(p),'condition',expressionNode);
          return e.value?{yes:{...b,kind:'true'}}:{no:{...b,kind:'false'}};
        }
        return condition(expressionNode,next(p),depth+1);
      };
      function transfer(state:State):{back:Ingress[];exits:Ingress[]} {
        const start={block:header.block,state},target=control('loop',labels);
        return withTarget(target,()=>{
          if(n.kind==='DoWhileStatement'){
            const body=statement(n.body,next(start),depth+1);
            const testInput=join([...(body?[next(body)]:[]),...target.continues],n.test);
            const b=testInput?test(n.test,testInput):{};
            const repeat=b.yes?join([b.yes],n):undefined;
            return {back:repeat?[next(repeat)]:[],exits:[...(b.no?[b.no]:[]),...target.breaks]};
          }
          const b=test(ordinary.test,start);
          const body=b.yes?statement(n.body,b.yes,depth+1):undefined;
          const repeat=join([...(body?[next(body)]:[]),...target.continues],n);
          const update=repeat&&n.kind==='ForStatement'&&n.update?expression(n.update,next(repeat)):repeat;
          return {back:update?[next(update)]:[],exits:[...(b.no?[b.no]:[]),...target.breaks]};
        });
      }
      const head=stableHeader(pre.state,state=>transfer(state).back);
      if(!dryDepth)loops.push(Object.freeze({header:header.block,status:head.reason?'deferred':'converged',passes:head.passes,...(head.reason?{reason:head.reason}:{})}));
      const result=transfer(head.state);
      for(const back of result.back)connect(back.block,header.block,'back');
      return join(result.exits,n);
    }
    function selection(n:EcmaSwitch,p:Ingress,depth:number,labels:readonly string[]):Path|undefined {
      const d=unwrap(n.discriminant);
      const proofs=n.cases.map(c=>c.test?comparison(d,c.test,true):undefined);
      // Se evalúa el discriminante una sola vez. Si una etiqueta no es
      // literal/representable, no se afirma ningún refinamiento del switch.
      const supported=n.cases.every((c,i)=>!c.test||!!proofs[i]);
      const property=supported&&proofs.some(g=>g?.value.kind==='discriminant');
      let evaluated=property?potential(d,step(p,'expression',d)):expression(d,p);
      if(!supported||property&&evaluated.state?.some(row=>row.some(g=>g.symbol!==proofs.find(Boolean)!.symbol)))evaluated={...evaluated,state:undefined};
      if(!supported)complete=false;
      const dispatch=step(next(evaluated),'switch',n);
      let unmatched:Ingress=next(dispatch);
      const selected=new Map<number,Ingress>();
      let fallback=-1;
      for(let i=0;i<n.cases.length;i++){
        tick();
        const c=n.cases[i];if(!c.test){fallback=i;continue;}
        const value=expression(c.test,unmatched,depth+1),test=step(next(value),'condition',c.test),proof=proofs[i];
        selected.set(i,{...test,kind:'true',state:proof?constrain(test.state,proof):undefined});
        unmatched={...test,kind:'false',state:proof?constrain(test.state,{...proof,positive:false}):undefined};
      }
      if(fallback!==-1)selected.set(fallback,unmatched);
      const target=control('switch',labels);
      let fallen:Path|undefined;
      withTarget(target,()=>{
        for(let i=0;i<n.cases.length;i++){
          tick();
          const c=n.cases[i],direct=selected.get(i);
          const joined=join([...(direct?[direct]:[]),...(fallen?[next(fallen)]:[])],c);
          fallen=joined?sequence(c.consequent,next(step(next(joined),'case',c)),depth+1,c):undefined;
        }
      });
      return join([...(fallen?[next(fallen)]:[]),...target.breaks,...(fallback===-1?[unmatched]:[])],n);
    }
    function exceptionFlow(n:EcmaTry,p:Ingress,depth:number):Path|undefined {
      const begin=step(p,'try',n);
      const region:ExceptionRegion={controlDepth:controls.length,catching:!!n.handler,finalizing:!!n.finalizer,caught:[],pending:[]};
      const normals:Ingress[]=[];
      regions.push(region);
      try{
        const body=statement(n.block,next(begin),depth+1);
        if(body)normals.push(next(body));
        region.catching=false;
        if(n.handler){
          // A catch is independently checked even when our subset
          // has no explicit exceptional predecessor (TDZ etc.).
          const incoming=region.caught.length?region.caught:[{...begin,state:undefined,kind:'exception' as const}];
          const joined=join(incoming,n.handler)!;
          const id=n.handler.param?.kind==='Identifier'?module.binding.symbolOfDeclaration(n.handler.param):undefined;
          const fresh:Guard[]=[{symbol:-1,value:{kind:'barrier'},positive:true}];
          if(id!==undefined)fresh.push({symbol:id,value:{kind:'fresh'},positive:true});
          const start={...step(next(joined),'catch',n.handler),state:[fresh]};
          if(n.handler.param&&n.handler.param.kind!=='Identifier'){
            complete=false;
            dispatch({kind:'throw',path:{...start,state:undefined,kind:'exception'}});
          }
          const caught=statement(n.handler.body,next(start),depth+1);
          if(caught)normals.push(next(caught));
        }
      }finally{regions.pop();}
      if(!n.finalizer)return join(normals,n);
      const groups:{completion?:Completion;paths:Ingress[]}[]=[];
      if(normals.length)groups.push({paths:normals});
      for(const c of region.pending){
        const group=groups.find(g=>g.completion?.kind===c.kind&&g.completion.target===c.target);
        if(group)group.paths.push(c.path);else groups.push({completion:c,paths:[c.path]});
      }
      const outputs:Ingress[]=[];
      for(const group of groups){
        const entry=join(group.paths,n.finalizer)!;
        const start=step(next(entry),'finally',n.finalizer);
        let result:Path|undefined;
        finalizerDepth++;
        try{if(++finallyCopies>maxFinallyCopies){
          // Prevent exponential copies in deeply nested finally. A
          // skipped copy cannot establish facts for a shared AST use.
          if(!dryDepth&&!clearedFinalizers.has(n.finalizer)){
            clearedFinalizers.add(n.finalizer);
            for(const v of visits)if(v.owner===owner&&v.node.start>=n.finalizer.start&&v.node.end<=n.finalizer.end)uses.set(v.node,undefined);
          }
          result=opaque(n.finalizer,next(start));
        }else result=statement(n.finalizer,next(start),depth+1);
        }finally{finalizerDepth--;}
        // Any abrupt completion produced inside finally has already
        // been routed to the enclosing scope and replaces the pending one.
        if(!result)continue;
        if(group.completion)dispatch({...group.completion,path:{...result,kind:group.completion.kind}});
        else outputs.push(next(result));
      }
      return join(outputs,n);
    }
    function statement(n:EcmaStatement,p:Ingress,depth:number,labels:readonly string[]=[]):Path|undefined {
      tick();
      if(depth>128)return opaque(n,p);
      if(n.kind==='BreakStatement'||n.kind==='ContinueStatement')return abrupt(n,p);
      if(n.kind==='LabeledStatement'){
        const names=[...labels,n.label.name];
        if(['LabeledStatement','WhileStatement','DoWhileStatement','ForStatement','ForInStatement','ForOfStatement','SwitchStatement'].includes(n.body.kind))
          return statement(n.body,p,depth+1,names);
        const target=control('label',names),body=withTarget(target,()=>statement(n.body,p,depth+1));
        return join([...(body?[next(body)]:[]),...target.breaks],n);
      }
      if(n.kind==='WhileStatement'||n.kind==='DoWhileStatement'||n.kind==='ForStatement'||n.kind==='ForInStatement'||n.kind==='ForOfStatement')return loop(n,p,depth,labels);
      if(n.kind==='SwitchStatement')return selection(n,p,depth,labels);
      if(n.kind==='TryStatement')return exceptionFlow(n,p,depth);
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
        return opaque(n,next(current));
      }
      const block=step(next(current),kind,n);
      if(kind==='return'||kind==='throw'){dispatch({kind,path:{...block,kind}});return;}
      return block;
    }
    const start:Ingress={block:entry,kind:'next',state:initial};
    const body=owner.body;
    let end:Path|undefined;
    if(Array.isArray(body))end=sequence(body as readonly EcmaStatement[],start,0,node);
    else if((body as EcmaNode).kind==='BlockStatement')end=statement(body as EcmaStatement,start,0);
    else {const p=expression(body as EcmaExpression,start),block=step(next(p),'return',body as EcmaNode);connect(block.block,exit,'return');}
    if(end)connect(end.block,exit,'next');
    graphs.push(Object.freeze({id:graphs.length,ownerKind:node.kind,range:range(node),entry,exit,complete,blocks:Object.freeze(blocks),edges:Object.freeze(edges),loops:Object.freeze(loops)}));
  }
  return {graphs:Object.freeze(graphs),uses};
}

/** El refinamiento no altera la declaración. Si una alternativa o camino
 * no puede calcularse, conservar el hecho anterior. Descartar caminos
 * contradictorios solo si queda otro representable; nunca emitir never aquí. */
export function refineCompatibleFlow(table:Table,fact:CompatibleTypeFact,state:State):CompatibleTypeFact {
  if(!state?.some(row=>row.length))return fact;
  // A fresh unknown catch variable with no intervening opaque path or
  // predicate really is unknown, not an unspecified effective type.
  const declared=table.types[fact.typeId];
  if(declared.kind==='keyword'&&declared.name==='unknown'&&state.every(row=>row.length===1&&row[0].value.kind==='fresh'))
    return table.fact(fact.typeId);
  const literalId=(v:LiteralValue)=>v.name==='null'||v.name==='undefined'?table.keyword(v.name):table.literal(v.name as 'number'|'string'|'boolean'|'bigint',v.value!);
  function apply(id:number,g:Guard):number|null|undefined {
    const v=g.value;if(v.kind==='barrier'||v.kind==='fresh')return id;
    const t=table.types[id],members=t.kind==='union'?t.members:[id],out:number[]=[];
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
