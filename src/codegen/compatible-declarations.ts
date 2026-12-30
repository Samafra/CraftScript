import { resolve } from 'node:path';
import { resolveCompatibleProgram } from '../binder/compatible-resolver.js';
import { parseCompatibleSource, parseCompatibleDeclarationSource } from '../parser/ecmascript-parser.js';
import type { EcmaNode, EcmaStatement, EcmaExpression, EcmaParameter, EcmaDefaultClassDeclaration, EcmaDefaultFunctionDeclaration, EcmaStringLiteral } from '../parser/ecmascript-ast.js';
import type { TsSignature, TsTypeAnnotation } from '../parser/typescript-ast.js';
import { validateEcmaEarlyErrors } from '../parser/ecmascript-early-errors.js';
import type { EnumPlan } from '../parser/typescript-enums.js';
import type { TsEnumDeclaration } from '../parser/typescript-ast.js';
import { CraftError } from '../utils/errors.js';

export interface CompatibleDeclarationOptions {
  /** Reubicar únicamente literales de specifiers de imports/reexports/import(). */
  rewriteModuleSpecifier?(source:EcmaStringLiteral):string|undefined;
}
export interface CompatibleDeclarationEmission {
  readonly filePath:string;
  readonly code:string;
}

/** Emisión conservadora de contratos ESM. No ejecuta inicializadores,
 * no delega a TypeScript ni inventa any cuando falta una anotación. */
export function emitCompatibleDeclarations(source:string,filePath:string,options:CompatibleDeclarationOptions={}):CompatibleDeclarationEmission {
  const path=resolve(filePath), ast=parseCompatibleSource(source,path), binding=resolveCompatibleProgram(ast,path);
  function fail(node:Pick<EcmaNode,'line'|'column'>,message:string):never {
    const error=new CraftError('Codegen','Declaraciones: '+message,node.line,node.column);error.filePath=path;throw error;
  }
  if(binding.diagnostics.length) fail(binding.diagnostics[0],binding.diagnostics[0].message);
  type Piece={node:EcmaStatement; symbols:number[]; public:boolean; render:()=>string};
  const pieces:Piece[]=[], chosen=new Set<Piece>(), pending:Piece[]=[];
  const bySymbol=new Map<number,Piece[]>();
  function choose(piece:Piece) {if(!chosen.has(piece)){chosen.add(piece);pending.push(piece);}}
  function dependencies(node:EcmaNode) {
    for(const ref of binding.references) if(ref.symbolId!==null&&ref.range.start>=node.start&&ref.range.end<=node.end)
      for(const piece of bySymbol.get(ref.symbolId)??[]) choose(piece);
  }
  function text(node:EcmaNode):string {
    dependencies(node);
    const replacements:EcmaStringLiteral[]=[];
    const visit=(value:unknown):void=>{
      if(!value||typeof value!=='object')return;
      if(Array.isArray(value)){for(const child of value)visit(child);return;}
      const n=value as Record<string,unknown>;
      if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration','TsImportType'].includes(String(n.kind))&&n.source)
        replacements.push(n.source as EcmaStringLiteral);
      for(const v of Object.values(n))visit(v);
    };
    visit(node);
    let cursor=node.start, result='';
    for(const literal of replacements.sort((a,b)=>a.start-b.start)) {
      const replacement=options.rewriteModuleSpecifier?.(literal);
      if(replacement===undefined)continue;
      result+=source.slice(cursor,literal.start)+JSON.stringify(replacement);cursor=literal.end;
    }
    return result+source.slice(cursor,node.end);
  }
  function add(node:EcmaStatement,publicPiece:boolean,render:()=>string,ids:EcmaNode[]=[]){
    const symbols=[...new Set(ids.map(id=>binding.symbolOfDeclaration(id)).filter((id):id is number=>id!==undefined))];
    const piece={node,symbols,public:publicPiece,render};pieces.push(piece);
    for(const symbol of symbols) {const list=bySymbol.get(symbol)??[];list.push(piece);bySymbol.set(symbol,list);}
  }
  function primitive(expr:EcmaExpression|null,literal:boolean):string|undefined {
    if(!expr)return;
    if(expr.kind==='ParenthesizedExpression')return primitive(expr.expression,literal);
    if(expr.kind==='Literal'&&expr.literalKind!=='regexp') {
      if(expr.literalKind==='null')return 'null';
      if(!literal)return expr.literalKind;
      if(expr.literalKind==='string')return JSON.stringify(expr.value);
      if(expr.literalKind==='number')return Number.isFinite(expr.value)?String(expr.value):'number';
      if(expr.literalKind==='bigint')return String(expr.value)+'n';
      return String(expr.value);
    }
    if(expr.kind==='UnaryExpression'&&['+','-'].includes(expr.operator)&&expr.argument.kind==='Literal'&&expr.argument.literalKind==='number')
      return literal&&Number.isFinite(expr.argument.value)?String(Number(expr.argument.value)*(expr.operator==='-'?-1:1)):'number';
  }
  function annotation(node:EcmaNode,type:TsTypeAnnotation|undefined,init:EcmaExpression|null,literal=false):string {
    return type?text(type.type):primitive(init,literal)??fail(node,'se requiere una anotación explícita de tipo en la superficie pública');
  }
  function parameter(p:EcmaParameter,index:number,all:EcmaParameter[]):string {
    const id=p.kind==='AssignmentPattern'?p.left:p.kind==='RestElement'?p.argument:p;
    if(id.kind!=='Identifier')fail(p,'los parámetros desestructurados requieren una firma explícita de sobrecarga');
    const init=p.kind==='AssignmentPattern'?p.right:null;
    const type=annotation(p,p.typeAnnotation,init);
    const optional=!!p.optional||p.kind==='AssignmentPattern';
    // Un default antes de un parámetro requerido no se puede escribir como ?.
    const trailing=all.slice(index+1).every(q=>q.optional||q.kind==='AssignmentPattern'||q.kind==='RestElement');
    return (p.kind==='RestElement'?'...':'')+id.raw+(optional&&trailing?'?':'')+': '+(optional&&!trailing?'('+type+') | undefined':type);
  }
  function params(ps:EcmaParameter[]):string {return '('+ps.map((p,i)=>parameter(p,i,ps)).join(', ')+')';}
  function generic(n:{typeParameters?:EcmaNode}):string {return n.typeParameters?text(n.typeParameters):'';}
  function sig(n:EcmaNode&TsSignature,constructor=false):string {
    if(n.params.some(p=>!p.typeAnnotation))fail(n,'los parámetros de una firma deben estar anotados');
    return generic(n)+'('+n.params.map(p=>text(p)).join(', ')+')'+(constructor?'':': '+(n.returnType?text(n.returnType):fail(n,'se requiere un tipo de retorno explícito')));
  }
  function fn(n:EcmaDefaultFunctionDeclaration,prefix:string):string {
    if(!n.id)fail(n,'default anónimo requiere un nombre explícito');
    return prefix+'function '+n.id.raw+generic(n)+params(n.params)+': '+(n.returnType?text(n.returnType.type):fail(n,'se requiere un tipo de retorno explícito'))+';';
  }
  function classDecl(n:EcmaDefaultClassDeclaration,prefix:string):string {
    if(!n.id)fail(n,'default anónimo requiere un nombre explícito');
    const members:string[]=[];
    const key=(m:Exclude<typeof n.body.body[number],{kind:'StaticBlock'}>)=>{
      if(m.computed||m.key.kind==='PrivateIdentifier')fail(m,'claves computadas/privadas # de clases no admitidas en emisión declarativa inicial');
      return text(m.key);
    };
    const overloads=n.body.body.filter(m=>m.kind==='TsClassMethodOverload');
    for(const m of n.body.body){
      if(m.kind==='StaticBlock')continue;
      const name=key(m);
      const mods=(m.modifiers??[]).filter(v=>v!=='declare'&&v!=='override').join(' ');
      const pre=(mods?mods+' ':'')+(m.static?'static ':'');
      if(m.kind==='PropertyDefinition'||m.kind==='TsClassPropertySignature'){
        members.push(pre+name+(m.optional?'?':'')+': '+annotation(m,m.typeAnnotation,m.kind==='PropertyDefinition'?m.value:null,!!m.modifiers?.includes('readonly'))+';');
      }else if(m.kind==='MethodDefinition'){
        const v=m.value,ctor=m.methodKind==='constructor';
        if(ctor) for(const p of v.params) if(p.parameterProperty){
          const id=p.kind==='AssignmentPattern'?p.left:p;
          if(id.kind!=='Identifier')fail(p,'propiedad de parámetro no simple');
          const type=annotation(p,p.typeAnnotation,p.kind==='AssignmentPattern'?p.right:null);
          const propertyMods=p.parameterProperty.modifiers.filter(x=>x!=='override').join(' ');
          members.push(propertyMods+' '+id.raw+(p.optional?'?':'')+': '+type+';');
        }
        if(overloads.some(o=>o.static===m.static&&o.methodKind===m.methodKind&&key(o)===name))continue;
        if(m.methodKind==='get'||m.methodKind==='set')fail(m,'los accesores requieren una declaración ambiental explícita');
        members.push(pre+name+generic(v)+params(v.params)+(ctor?'':': '+(v.returnType?text(v.returnType.type):fail(m,'se requiere un tipo de retorno explícito')))+';');
      }else {
        if(m.methodKind==='get'||m.methodKind==='set')fail(m,'los accesores no se admiten en esta emisión');
        members.push(pre+name+(m.optional?'?':'')+sig(m,m.methodKind==='constructor')+';');
      }
    }
    const base=n.superClass;
    if(base&&base.kind!=='Identifier'&&base.kind!=='MemberExpression'&&base.kind!=='TsInstantiationExpression')fail(base,'herencia calculada no admitida');
    return prefix+(n.abstract?'abstract ':'')+'class '+n.id.raw+generic(n)+(base?' extends '+text(base):'')+
      (n.implements?.length?' implements '+n.implements.map(text).join(', '):'')+' {\n'+members.map(s=>'  '+s).join('\n')+'\n}';
  }
  let enumPlans:ReadonlyMap<TsEnumDeclaration,EnumPlan>|undefined;
  function enumDecl(n:TsEnumDeclaration):string {
    enumPlans??=validateEcmaEarlyErrors(ast,fail,true);
    const plan=enumPlans.get(n);
    if(!plan)fail(n,'enum sin plan de valores');
    const members=plan.members.map(({member,constant})=>{
      if(constant===undefined||typeof constant==='number'&&!Number.isFinite(constant))fail(member,'enum con valor calculado sin constante representable');
      return text(member.key)+' = '+JSON.stringify(constant);
    });
    return (n.exported?'export ':'')+'declare enum '+n.id.raw+' { '+members.join(', ')+' }';
  }
  const overloaded=new Set(ast.body.filter(n=>n.kind==='TsFunctionOverloadDeclaration').map(n=>n.id.name));
  for(const statement of ast.body){
    let n:EcmaStatement|EcmaDefaultFunctionDeclaration|EcmaDefaultClassDeclaration=statement;
    let prefix='',pub=false;
    if(n.kind==='ExportNamedDeclaration'&&n.declaration){n=n.declaration;prefix='export ';pub=true;}
    else if(n.kind==='ExportDefaultDeclaration'){
      const d=n.declaration;
      if(d.kind==='FunctionDeclaration'||d.kind==='ClassDeclaration'){n=d;prefix='export default ';pub=true;}
      else {add(statement,true,()=>{
        if(d.kind==='Identifier') {dependencies(d);return 'export { '+d.raw+' as default };';}
        const type=primitive(d,true)??fail(d,'default de expresión requiere un binding con tipo explícito');
        let name='__craft_default';while(binding.scopes[binding.rootScopeId].bindings.some(b=>b.name===name))name+='_';
        return 'declare const '+name+': '+type+';\nexport { '+name+' as default };';
      });continue;}
    }
    switch(n.kind){
      case 'ImportDeclaration': {const item=n;add(statement,!item.specifiers.length,()=>{if(item.attributes.length)fail(item,'atributos de import no admitidos');return text(item);},item.specifiers.map(s=>s.local));break;}
      case 'ExportNamedDeclaration':case 'ExportAllDeclaration': {const item=n;add(statement,true,()=>{if(item.attributes.length)fail(item,'atributos de export no admitidos');return text(item);});break;}
      case 'TsTypeAliasDeclaration':case 'TsInterfaceDeclaration': {const item=n;add(statement,item.exported,()=>text(item),[item.id]);break;}
      case 'TsAmbientVariableDeclaration': {const item=n;add(statement,item.exported,()=>text(item),item.declarations.map(d=>d.id));break;}
      case 'TsAmbientFunctionDeclaration':case 'TsAmbientClassDeclaration': {const item=n;add(statement,item.exported,()=>text(item),[item.id]);break;}
      case 'TsFunctionOverloadDeclaration': {const item=n;add(statement,item.exported,()=> (item.defaultExport?'export default ':item.exported?'export declare ':'declare ')+'function '+item.id.raw+sig(item)+';',[item.id]);break;}
      case 'VariableDeclaration': {const item=n;for(const d of item.declarations){
        if(d.id.kind!=='Identifier'){if(pub)fail(d,'desestructuración exportada no admitida');continue;}
        const id=d.id;add(statement,pub,()=>prefix+'declare '+item.declarationKind+' '+id.raw+': '+annotation(d,d.typeAnnotation,d.init,item.declarationKind==='const')+';',[id]);
      }break;}
      case 'FunctionDeclaration': {const item=n;if(!item.id||!overloaded.has(item.id.name))add(statement,pub,()=>fn(item,prefix+(prefix==='export default '?'':'declare ')),item.id?[item.id]:[]);break;}
      case 'ClassDeclaration': {const item=n;add(statement,pub,()=>classDecl(item,prefix+(prefix==='export default '?'':'declare ')),item.id?[item.id]:[]);break;}
      case 'TsEnumDeclaration': {const item=n;add(statement,item.exported,()=>item.ambient?text(item):enumDecl(item),[item.id]);break;}
      case 'TsNamespaceDeclaration': {const item=n;add(statement,item.exported,()=>item.ambient?text(item):fail(item,'namespace ejecutable requiere emisión declarativa avanzada'),[item.id]);break;}
      case 'TsImportEqualsDeclaration': {const item=n;add(statement,item.exported,()=>fail(item,'import = no admitido'),[item.id]);break;}
      case 'TsAmbientModuleDeclaration':case 'TsExportAssignment': {const item=n;add(statement,true,()=>fail(item,'ampliación ambiental/export = no admitido'));break;}
      default:break;
    }
  }
  for(const piece of pieces)if(piece.public)choose(piece);
  const rendered=new Map<Piece,string>();
  for(let i=0;i<pending.length;i++){const p=pending[i];rendered.set(p,p.render());}
  // export {} mantiene los contratos sin exports en ámbito de módulo.
  const code=pieces.filter(p=>chosen.has(p)).map(p=>rendered.get(p)).join('\n')+'\nexport {};\n';
  let parsed;
  try {parsed=parseCompatibleDeclarationSource(code,path+'.d.mts');}
  catch(error) {fail(ast,'contrato generado inválido: '+(error instanceof Error?error.message:String(error)));}
  const emitted=resolveCompatibleProgram(parsed,path+'.d.mts');
  if(emitted.diagnostics.length)fail(ast,'contrato generado inválido: '+emitted.diagnostics[0].message);
  for(const ref of emitted.references) if(ref.status==='unresolved'&&binding.scopes[binding.rootScopeId].bindings.some(b=>b.name===ref.name))
    fail(ast,'el contrato depende de un binding local no emitible: '+ref.name);
  return Object.freeze({filePath:path,code});
}
