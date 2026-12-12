import ts from "typescript";
export {reusableTypeScriptFiles} from "./selective.js";
import {objectCandidates} from "./object-candidates.js";
import {commonJSCandidates} from "./commonjs.js";
import {buildCFG} from "./cfg.js";
import {analyzeFrameworks} from "./frameworks.js";
import { projectResolution } from "./projects.js";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { Graph, Source, SymbolNode, Edge, Diagnostic } from "@codeflow/contracts";

export interface AnalyzerInput { source: Source; text?: string }
export interface Facts { sources: Source[]; symbols: SymbolNode[]; boundaries: Graph["boundaries"]; controls:Graph["controls"]; edges: Edge[]; diagnostics: Diagnostic[] }
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const virtual=(p:string)=>"/workspace/"+p;
const version="ts-0.8";
type Executable=ts.FunctionDeclaration|ts.FunctionExpression|ts.ArrowFunction|ts.MethodDeclaration|ts.ConstructorDeclaration|ts.GetAccessorDeclaration|ts.SetAccessorDeclaration;
function executable(n:ts.Node):n is Executable {
  return ts.isFunctionDeclaration(n)||ts.isFunctionExpression(n)||ts.isArrowFunction(n)||ts.isMethodDeclaration(n)||ts.isConstructorDeclaration(n)||ts.isGetAccessorDeclaration(n)||ts.isSetAccessorDeclaration(n);
}
function span(sf:ts.SourceFile,n:ts.Node) {
  const a=sf.getLineAndCharacterOfPosition(n.getStart(sf)),b=sf.getLineAndCharacterOfPosition(n.getEnd());
  return {start:{line:a.line+1,column:a.character+1},end:{line:b.line+1,column:b.character+1}};
}
function literal(n:ts.Node|undefined):string|undefined {
  return n && ts.isStringLiteralLike(n)?n.text:undefined;
}
function label(n:ts.Node,sf:ts.SourceFile):string {
  if(ts.isConstructorDeclaration(n)) return "constructor";
  if(executable(n)||ts.isClassLike(n)||ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n)) {
    if(n.name) return n.name.getText(sf);
    if(ts.isVariableDeclaration(n.parent)||ts.isPropertyAssignment(n.parent)) return n.parent.name.getText(sf);
  }
  return "<anonymous>";
}
export function analyzeTypeScript(inputs:readonly AnalyzerInput[],configs:ReadonlyMap<string,string>=new Map()):Facts {
  const files=inputs.filter(f=>f.source.language!=="python");
  const result:Facts={sources:files.map(f=>({...f.source})),symbols:[],boundaries:[],controls:[],edges:[],diagnostics:[]};
  const usable=files.filter(f=>f.text!==undefined);
  const sourceMap=new Map(result.sources.map(f=>[virtual(f.relativePath),f]));
  const fs=new Map<string,string>();
  for(const f of usable) fs.set(virtual(f.source.relativePath),f.text!);
  for(const [p,text] of configs) fs.set(virtual(p),text);
  const dirs=new Set<string>(["/","/workspace"]);
  const childDirs=new Map<string,Set<string>>();
  for(const file of fs.keys()) {
    let d=posix.dirname(file);
    while(d!=="/") {
      dirs.add(d);
      const parent=posix.dirname(d);
      if(!childDirs.has(parent)) childDirs.set(parent,new Set());
      childDirs.get(parent)!.add(posix.basename(d));
      d=parent;
    }
  }
  const diagnostic=(code:string,message:string,source?:Source):void=>{
    result.diagnostics.push({code,message,severity:"warning",recoverable:true,...(source?{fileId:source.fileId}:{})});
  };
  const projects=projectResolution(fs,usable.map(f=>virtual(f.source.relativePath)),diagnostic);
  // No target filesystem or plugins; resolve modules using each source's project options.
  const options=projects.options;
  const normalize=(p:string)=>posix.normalize(p.replaceAll("\\","/"));
  const host:ts.CompilerHost={
    getSourceFile:(p,lang)=>{const text=fs.get(normalize(p));return text===undefined?undefined:ts.createSourceFile(p,text,lang,true);},
    getDefaultLibFileName:()=>"/__unavailable__/lib.d.ts",writeFile:()=>{throw new Error("read-only compiler");},
    getCurrentDirectory:()=>"/workspace",getDirectories:p=>[...(childDirs.get(normalize(p))??[])],
    fileExists:p=>fs.has(normalize(p)),readFile:p=>fs.get(normalize(p)),directoryExists:p=>dirs.has(normalize(p)),
    realpath:normalize,getCanonicalFileName:normalize,useCaseSensitiveFileNames:()=>true,getNewLine:()=>"\n",
    resolveModuleNameLiterals:(literals,file)=>literals.map(l=>projects.resolve(l.text,file,
      ts.isExternalModuleReference(l.parent)?"require":ts.isCallExpression(l.parent)&&l.parent.expression.kind===ts.SyntaxKind.ImportKeyword?"import":undefined)),
  };
  const program=ts.createProgram({rootNames:usable.map(f=>virtual(f.source.relativePath)),options,host});
  const checker=program.getTypeChecker();
  const nodeMap=new Map<ts.Node,SymbolNode>();
  const moduleMap=new Map<string,SymbolNode>();
  const ordinal=new Map<string,number>();
  const constructors=new Map<string,SymbolNode[]>();
  const boundaryIds=new Set<string>();
  const seenEdges=new Set<string>();
  function addSymbol(sf:ts.SourceFile,n:ts.Node,kind:SymbolNode["kind"],name:string,parent:SymbolNode|null):SymbolNode {
    const source=sourceMap.get(sf.fileName)!;
    const qualifiedName=parent?parent.qualifiedName+"."+name:name;
    const key=[source.fileId,qualifiedName,kind].join("\0");
    const i=ordinal.get(key)??0; ordinal.set(key,i+1);
    const node:SymbolNode={id:"sym:"+digest(key+"\0"+i),fileId:source.fileId,kind,name,qualifiedName,parentId:parent?.id??null,
      span:span(sf,n),attributes:{declarationOnly:sf.isDeclarationFile||(executable(n)&&!n.body)}};
    nodeMap.set(n,node); result.symbols.push(node);
    if(kind==="constructor"&&parent&&node.attributes.declarationOnly!==true) {
      const list=constructors.get(parent.id)??[];list.push(node);constructors.set(parent.id,list);
    }
    if(parent) addEdge(sf,n,parent,node,"contains","resolved","A-04","Lexical declaration containment");
    return node;
  }
  function boundary(kind:Graph["boundaries"][number]["kind"],name:string,reason:string):{id:string} {
    const id="boundary:"+digest(kind+"\0"+name+"\0"+reason);
    if(!boundaryIds.has(id)) {boundaryIds.add(id);result.boundaries.push({id,kind,label:name,expression:name,reason});}
    return {id};
  }
  function addEdge(sf:ts.SourceFile,n:ts.Node,from:{id:string},to:{id:string},kind:Edge["kind"],resolution:Edge["resolution"],ruleId:string,rationale:string,candidateGroupId?:string) {
    const source=sourceMap.get(sf.fileName)!;
    const id="edge:"+digest([from.id,to.id,kind,source.fileId,n.getStart(sf),n.getEnd()].join("\0"));
    if(seenEdges.has(id)) return;
    seenEdges.add(id);
    result.edges.push({id,fromId:from.id,toId:to.id,kind,resolution,...(candidateGroupId?{candidateGroupId}:{}),attributes:{},evidence:[
      {fileId:source.fileId,sourceHash:source.contentHash,span:span(sf,n),ruleId,adapterVersion:version,rationale}
    ]});
  }
  const parsed=program.getSourceFiles().filter(sf=>sourceMap.has(sf.fileName));
  const sourceById=new Map(result.sources.map(s=>[s.fileId,s]));
  for(const sf of parsed) {
    const source=sourceMap.get(sf.fileName)!;
    const errors=program.getSyntacticDiagnostics(sf);
    source.parseStatus=errors.length?"partial":"parsed";
    if(errors.length) diagnostic("SYNTAX_PARTIAL",`${errors.length} syntactic diagnostics; recovered declarations only`,source);
    const root=addSymbol(sf,sf,"module",source.relativePath,null);
    moduleMap.set(sf.fileName,root);
    function scan(n:ts.Node,parent:SymbolNode) {
      let current=parent;
      let kind:SymbolNode["kind"]|undefined;
      if(ts.isClassLike(n)) kind="class";
      else if(ts.isInterfaceDeclaration(n)) kind="interface";
      else if(ts.isTypeAliasDeclaration(n)) kind="type";
      else if(ts.isConstructorDeclaration(n)) kind="constructor";
      else if(ts.isMethodDeclaration(n)||ts.isGetAccessorDeclaration(n)||ts.isSetAccessorDeclaration(n)) kind="method";
      else if(ts.isArrowFunction(n)) kind="arrow";
      else if(ts.isFunctionExpression(n)) kind="closure";
      else if(ts.isFunctionDeclaration(n)) kind="function";
      if(kind) {
        current=addSymbol(sf,n,kind,label(n,sf),parent);
        if((ts.isArrowFunction(n)||ts.isFunctionExpression(n))&&
          (ts.isVariableDeclaration(n.parent)||ts.isPropertyAssignment(n.parent))) nodeMap.set(n.parent,current);
      }
      ts.forEachChild(n,c=>scan(c,current));
    }
    ts.forEachChild(sf,n=>scan(n,root));
  }
  const mutated=new Set<ts.Symbol>();
  const dynamicFiles=new Set<string>();
  function markWrite(n:ts.Node) {
    if(ts.isIdentifier(n)) {
      const s=checker.getSymbolAtLocation(n);if(s) mutated.add(s);
    } else if(ts.isArrayLiteralExpression(n)||ts.isObjectLiteralExpression(n)||ts.isParenthesizedExpression(n)||
      ts.isSpreadElement(n)||ts.isSpreadAssignment(n)||ts.isPropertyAssignment(n)||ts.isShorthandPropertyAssignment(n)) {
      if(ts.isPropertyAssignment(n)) markWrite(n.initializer);
      else if(ts.isShorthandPropertyAssignment(n)) {
        const s=checker.getShorthandAssignmentValueSymbol(n);if(s) mutated.add(s);
      } else ts.forEachChild(n,markWrite);
    } else if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken) markWrite(n.left);
  }
  for(const sf of parsed) {
    function visit(n:ts.Node) {
      if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment) markWrite(n.left);
      if((ts.isForOfStatement(n)||ts.isForInStatement(n))&&!ts.isVariableDeclarationList(n.initializer)) markWrite(n.initializer);
      if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==="eval") dynamicFiles.add(sf.fileName);
      if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&
        (n.operator===ts.SyntaxKind.PlusPlusToken||n.operator===ts.SyntaxKind.MinusMinusToken)&&ts.isIdentifier(n.operand)) {
        const s=checker.getSymbolAtLocation(n.operand);if(s) mutated.add(s);
      }
      ts.forEachChild(n,visit);
    }
    visit(sf);
  }
  function alias(s:ts.Symbol|undefined):ts.Symbol|undefined {
    if(s&&(s.flags&ts.SymbolFlags.Alias)) return checker.getAliasedSymbol(s);
    return s;
  }
  function target(s:ts.Symbol|undefined,visited=new Set<ts.Symbol>()):SymbolNode|undefined {
    if(!s||mutated.has(s)||visited.has(s)||visited.size>=8) return;
    visited.add(s);
    const actual=alias(s);
    if(actual!==s) return target(actual,visited);
    const matches:SymbolNode[]=[];
    for(const d of s.declarations??[]) {
      if(ts.isVariableDeclaration(d)) {
        if(!(d.parent.flags&ts.NodeFlags.Const)) continue;
        if(d.initializer&&ts.isIdentifier(d.initializer)) {
          const t=target(checker.getSymbolAtLocation(d.initializer),visited); if(t) matches.push(t);
        }
      }
      const mapped=nodeMap.get(d);
      if(mapped) matches.push(mapped);
    }
    const concrete=matches.filter(m=>m.attributes.declarationOnly!==true);
    const unique=[...new Map((concrete.length?concrete:matches).map(m=>[m.id,m])).values()];
    return unique.length===1?unique[0]:undefined;
  }
  function typeOnly(s:ts.Symbol|undefined):boolean {
    for(const d of s?.declarations??[]) {
      if(ts.isImportSpecifier(d)&&d.isTypeOnly)return true;
      let p:ts.Node|undefined=d;
      while(p&&!ts.isSourceFile(p)){if(ts.isImportClause(p)&&p.isTypeOnly)return true;p=p.parent;}
    }
    return false;
  }
  function importedModule(s:ts.Symbol|undefined):string|undefined {
    for(const d of s?.declarations??[]) {
      let p:ts.Node|undefined=d;
      while(p&&!ts.isSourceFile(p)) {
        if(ts.isImportDeclaration(p)) return literal(p.moduleSpecifier);
        p=p.parent;
      }
    }
  }
  function moduleTarget(sf:ts.SourceFile,name:string,usage?:"import"|"require") {
    const lookup=projects.resolve(name,sf.fileName,usage),resolved=lookup.resolvedModule;
    const module=resolved&&moduleMap.get(resolved.resolvedFileName);
    if(module) return {to:module,resolution:lookup.atlasDirectoryFallback||projects.uncertain.has(sf.fileName)?"inferred" as const:"resolved" as const};
    const internal=projects.isInternal(name,sf.fileName);
    return {to:boundary(internal?"unresolved":"external",name,internal?"Module not resolved inside workspace":"Module outside indexed workspace"),resolution:internal?"unresolved" as const:"external" as const};
  }
  const commonjs=commonJSCandidates({checker,files:parsed,nodeMap,mutated,dynamicFiles,target,
    commonJS:file=>projects.commonJS(file)&&!projects.uncertain.has(file)&&sourceMap.get(file)?.parseStatus==="parsed",resolve:(name,file)=>projects.resolve(name,file,"require").resolvedModule?.resolvedFileName,
    internal:(name,file)=>projects.isInternal(name,file)});
  const objects=objectCandidates({checker,files:parsed,nodeMap,mutated,target,commonjs,
    usable:file=>sourceMap.get(file)?.parseStatus==="parsed"&&!projects.uncertain.has(file)&&!dynamicFiles.has(file)});
  for(const sf of parsed) {
    const source=sourceMap.get(sf.fileName)!;
    const module=moduleMap.get(sf.fileName)!;
    function calls(n:ts.Node,parent:SymbolNode) {
      const current=nodeMap.get(n)??parent;
      if(ts.isHeritageClause(n)) {
        for(const type of n.types) {
          const expr=type.expression;
          const t=target(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(expr)?expr.name:expr));
          const to=t??boundary("unresolved",expr.getText(sf),"Heritage target not statically established");
          addEdge(sf,type,current,to,n.token===ts.SyntaxKind.ImplementsKeyword?"implements":"extends",
            t?(source.parseStatus==="parsed"&&!projects.uncertain.has(sf.fileName)?"resolved":"inferred"):"unresolved","A-06","Explicit heritage declaration");
        }
      }
      if(ts.isIdentifier(n)&&!(("name" in n.parent)&&n.parent.name===n)&&!ts.isImportSpecifier(n.parent)&&!ts.isExportSpecifier(n.parent)&&
        !ts.isImportClause(n.parent)&&!ts.isNamespaceImport(n.parent)&&!ts.isPropertyAccessExpression(n.parent)&&
        !(ts.isCallExpression(n.parent)&&n.parent.expression===n)&&!(ts.isNewExpression(n.parent)&&n.parent.expression===n)) {
        const t=target(checker.getSymbolAtLocation(n));
        if(t&&t.id!==current.id) addEdge(sf,n,current,t,"references",
          source.parseStatus==="parsed"&&!projects.uncertain.has(sf.fileName)?"resolved":"inferred","A-05","Lexical symbol reference (not execution)");
      }
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)) {
        const name=literal(n.moduleSpecifier);
        if(name) {
          const m=moduleTarget(sf,name);
          if(ts.isImportDeclaration(n)) {
            const clause=n.importClause;
            const named=clause?.namedBindings&&ts.isNamedImports(clause.namedBindings)?clause.namedBindings.elements:undefined;
            const typeOnly=clause?.isTypeOnly||(!clause?.name&&named&&named.length>0&&named.every(x=>x.isTypeOnly));
            addEdge(sf,n,module,m.to,typeOnly?"type_imports":"imports",m.resolution,"A-15","Literal module specifier");
            if(!typeOnly&&named?.some(x=>x.isTypeOnly)) addEdge(sf,n,module,m.to,"type_imports",m.resolution,"A-15","Mixed type and value import");
          } else addEdge(sf,n,module,m.to,n.isTypeOnly?"type_imports":"exports",m.resolution,"A-05","Literal re-export specifier");
        }
      }
      if(ts.isCallExpression(n)||ts.isNewExpression(n)) {
        const expr=n.expression;
        const isImport=expr.kind===ts.SyntaxKind.ImportKeyword;
        const isRequire=ts.isIdentifier(expr)&&expr.text==="require"&&!checker.getSymbolAtLocation(expr)?.declarations?.length;
        if(isImport||isRequire) {
          const name=literal(n.arguments?.[0]);
          if(name) {
            const m=moduleTarget(sf,name,isRequire?"require":"import");
            addEdge(sf,n,current,m.to,"imports",isImport&&m.resolution==="resolved"?"inferred":m.resolution,"A-15",isImport?"Dynamic import with literal specifier":"CommonJS literal require");
          } else addEdge(sf,n,current,boundary("unresolved",expr.getText(sf),"Non-literal module specifier"),"imports","unresolved","A-07","Computed module specifier");
        } else if(!sf.isDeclarationFile) {
          const property=ts.isPropertyAccessExpression(expr);
          const symbol=checker.getSymbolAtLocation(property?expr.name:expr);
          let t=typeOnly(symbol)?undefined:target(symbol);
          if(t&&t.kind==="class"&&!ts.isNewExpression(n))t=undefined;
          const cjs=!typeOnly(symbol)?commonjs(expr):{};
          if(cjs.recognized){
            t=undefined;
            if(cjs.target&&source.parseStatus==="parsed"&&sourceById.get(cjs.target.fileId)?.parseStatus==="parsed"&&
              !projects.uncertain.has(sf.fileName)&&!projects.uncertain.has(virtual(sourceById.get(cjs.target.fileId)!.relativePath)))t=cjs.target;
          }
          const object=!cjs.recognized&&!typeOnly(symbol)&&!ts.isNewExpression(n)?objects(expr):{};
          if(object.recognized)t=object.target;
          if(t&&t.kind==="class"&&!ts.isNewExpression(n))t=undefined;
          let resolution:Edge["resolution"]=cjs.target||object.target?"inferred":"resolved";
          if(t&&(property||t.attributes.declarationOnly===true||source.parseStatus!=="parsed"||sourceById.get(t.fileId)?.parseStatus!=="parsed"||dynamicFiles.has(sf.fileName)||projects.uncertain.has(sf.fileName))) resolution="inferred";
          if(t&&ts.isNewExpression(n)&&t.kind==="class") {
            const cls=t;
            const ctor=constructors.get(cls.id)??[];
            if(ctor.length===1) t=ctor[0];
            else resolution="inferred";
          }
          // A type-checker signature alone is not proof of a runtime target.
          if(!t&&!cjs.recognized&&!object.recognized&&!typeOnly(symbol)&&!mutated.has(symbol as ts.Symbol)&&(property||ts.isIdentifier(expr))) {
            const sig=checker.getResolvedSignature(n);
            const mapped=sig?.declaration&&nodeMap.get(sig.declaration);
            if(mapped&&property) {t=mapped;resolution="inferred";}
          }
          for(const arg of n.arguments??[]) {
            const cb=nodeMap.get(arg)??(ts.isIdentifier(arg)?target(checker.getSymbolAtLocation(arg)):undefined);
            if(cb&&["function","method","arrow","closure"].includes(cb.kind)) addEdge(sf,arg,current,cb,"callback_candidate","inferred","A-07","Callable passed as argument; invocation is not proven");
          }
          if(property&&!cjs.recognized&&!object.recognized&&!ts.isNewExpression(n)) {
            const receiver=checker.getTypeAtLocation(expr.expression);
            if(receiver.isUnion()) {
              const candidates=new Map<string,SymbolNode>();
              let unknown=false;
              for(const branch of receiver.types) {
                const method=target(checker.getPropertyOfType(branch,expr.name.text));
                if(method&&["function","method","arrow","closure"].includes(method.kind))candidates.set(method.id,method);
                else unknown=true;
              }
              if(candidates.size>1||(candidates.size&&unknown)) {
                const group="candidate:"+digest([source.fileId,n.getStart(sf),n.getEnd()].join("\0"));
                const choices:{id:string}[]=[...candidates.values()];
                if(unknown)choices.push(boundary("unresolved",expr.getText(sf),"A union branch has no indexed implementation"));
                for(const choice of choices){
                  addEdge(sf,n,current,choice,"calls","ambiguous","A-06","Union receiver: possible member target",group);
                  if(ts.isAwaitExpression(n.parent))addEdge(sf,n.parent,current,choice,"awaits","ambiguous","A-08","Await of ambiguous call",group);
                }
                ts.forEachChild(n,c=>calls(c,current));return;
              }
            }
          }
          const mod=importedModule(symbol);
          const ext=!t&&(cjs.external||(!typeOnly(symbol)&&mod&&moduleTarget(sf,mod).resolution==="external"));
          const to=t??boundary(ext?"external":"unresolved",expr.getText(sf),ext?"Imported outside workspace":"No unique static target");
          if(!t) resolution=ext?"external":"unresolved";
          const kind=ts.isNewExpression(n)?"constructs":"calls";
          addEdge(sf,n,current,to,kind,resolution,t?(cjs.target?"A-18":object.target?"A-19":"A-05"):cjs.external?"A-18":"A-13",t?(cjs.target?"Literal CommonJS export candidate; runtime mutation not ruled out":object.target?"Literal object or single-return factory candidate; runtime dispatch not proven":resolution==="resolved"?"Lexical binding with unique implementation":"Static candidate; runtime dispatch not proven"):cjs.external?"Literal require of module outside indexed workspace":"Target not statically established");
          if(ts.isAwaitExpression(n.parent)) addEdge(sf,n.parent,current,to,"awaits",resolution,"A-08","Await expression at this call site");
        }
      }
      ts.forEachChild(n,c=>calls(c,current));
    }
    ts.forEachChild(sf,n=>calls(n,module));
    if(source.parseStatus==="parsed"&&!sf.isDeclarationFile&&!dynamicFiles.has(sf.fileName)&&!projects.uncertain.has(sf.fileName)){
      analyzeFrameworks({sf,module,checker,nodeMap,mutated,target,configs,
        external:name=>!projects.isInternal(name,sf.fileName)&&!projects.resolve(name,sf.fileName).resolvedModule,
        entry:(site,parent,name,attributes)=>{
          const key=[source.fileId,parent.id,name,"framework-entry",attributes.framework,attributes.entryType].join("\0");
          const i=ordinal.get(key)??0;ordinal.set(key,i+1);
          const symbol:SymbolNode={id:"entry:ts:"+digest(key+"\0"+i),fileId:source.fileId,kind:"entry",name,qualifiedName:parent.qualifiedName+"."+name,parentId:parent.id,span:span(sf,site),attributes};
          result.symbols.push(symbol);
          addEdge(sf,site,parent,symbol,"contains","resolved","A-04","Framework entry declared in source");
          return symbol;
        },
        relation:(site,from,to,kind,reason)=>addEdge(sf,site,from,to,kind,"inferred","A-07",reason),
        unknown:(site,from,label,reason)=>addEdge(sf,site,from,boundary("unresolved",label,reason),"handles","unresolved","A-13",reason),
        limit:()=>diagnostic("FRAMEWORK_LIMIT","Framework adapter budget exceeded; remaining candidates omitted",source),
        http:(site,from,origin,method,path)=>{
          const id="http:ts:"+digest([origin,method,path].join("\0"));
          if(!boundaryIds.has(id)){boundaryIds.add(id);result.boundaries.push({id,kind:"http",label:method+" "+path,contract:{origin,method,path},reason:"Literal fetch URL; external destination not verified"});}
          addEdge(sf,site,from,{id},"http_candidate","external","A-17","Unshadowed fetch with literal HTTP contract");
        },
      });
    }
  }
  for(const [ast,owner] of nodeMap){
    if(!executable(ast)||!ast.body||owner.attributes.declarationOnly===true)continue;
    const sf=ast.getSourceFile(),source=sourceMap.get(sf.fileName)!;
    if(source.parseStatus!=="parsed"){owner.attributes.cfgStatus="unavailable";continue;}
    try{
      const cfg=buildCFG(sf,owner,ast.body,source);
      if(result.controls.length+cfg.controls.length>100000)throw new Error("CFG_LIMIT");
      result.controls.push(...cfg.controls);result.edges.push(...cfg.edges);
      owner.attributes.cfgStatus=cfg.incomplete?"partial":"complete";
    }catch{
      owner.attributes.cfgStatus="unavailable";
      if(!result.diagnostics.some(d=>d.code==="CFG_LIMIT"&&d.fileId===source.fileId))
        diagnostic("CFG_LIMIT","Control graph unavailable for one or more functions: complexity budget or unsupported AST",source);
    }
  }
  return result;
}
