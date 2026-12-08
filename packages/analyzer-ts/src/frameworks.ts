import ts from "typescript";
import {posix} from "node:path";
import type {SymbolNode,Edge} from "@codeflow/contracts";
type Relation=(site:ts.Node,from:SymbolNode,to:SymbolNode,kind:Edge["kind"],reason:string)=>void;
type Entry=(site:ts.Node,parent:SymbolNode,name:string,attributes:SymbolNode["attributes"])=>SymbolNode;
type Context={
  sf:ts.SourceFile;module:SymbolNode;checker:ts.TypeChecker;nodeMap:ReadonlyMap<ts.Node,SymbolNode>;
  mutated:ReadonlySet<ts.Symbol>;target:(s:ts.Symbol|undefined)=>SymbolNode|undefined;
  external:(name:string)=>boolean;configs:ReadonlyMap<string,string>;entry:Entry;relation:Relation;
  unknown:(site:ts.Node,from:SymbolNode,label:string,reason:string)=>void;
  limit:()=>void;
  http:(site:ts.Node,from:SymbolNode,origin:string,method:string,path:string)=>void;
};
const verbs=new Set(["get","post","put","patch","delete","head","options","all"]);
const nestVerbs=new Set(["Get","Post","Put","Patch","Delete","Head","Options","All"]);
const callable=(s:SymbolNode|undefined):s is SymbolNode=>!!s&&["function","arrow","method","closure"].includes(s.kind)&&s.attributes.declarationOnly!==true;
const text=(n:ts.Node|undefined)=>n&&ts.isStringLiteralLike(n)?n.text:undefined;
const safePath=(p:string)=>p.length<=512&&!/[\u0000-\u001f?#]/.test(p);
const joinPath=(a:string,b:string)=>"/"+[a,b].map(x=>x.replace(/^\/+|\/+$/g,"")).filter(Boolean).join("/");
function manifest(c:Context,pkg:string):string|undefined{
  let dir=posix.dirname(c.module.name);
  while(true){
    const path=dir==="."?"package.json":dir+"/package.json",raw=c.configs.get(path);
    if(raw!==undefined){
      try{
        const value=JSON.parse(raw);
        if([value.dependencies,value.devDependencies,value.peerDependencies].some(x=>x&&typeof x[pkg]==="string"&&!x[pkg].startsWith("workspace:")))return dir;
      }catch{/* no convention without valid manifest */}
      return;
    }
    if(dir===".")return;dir=posix.dirname(dir);
  }
}
export function analyzeFrameworks(c:Context){
  const {sf,checker,nodeMap,mutated}=c;
  const externals=new Map<string,boolean>();
  function external(name:string){
    if(!externals.has(name))externals.set(name,c.external(name));
    return externals.get(name)!;
  }
  let count=0,limited=false;
  function reserve(){
    if(count<1000){count++;return true;}
    if(!limited){limited=true;c.limit();}
    return false;
  }
  function imported(n:ts.Expression,pkg:string):string|undefined{
    const root=ts.isPropertyAccessExpression(n)?n.expression:n;
    if(!ts.isIdentifier(root)||!external(pkg))return;
    const symbol=checker.getSymbolAtLocation(root);
    if(!symbol||mutated.has(symbol)||symbol.declarations?.length!==1)return;
    const d=symbol.declarations[0]!;
    if(ts.isImportSpecifier(d)&&!d.isTypeOnly&&!d.parent.parent.isTypeOnly&&!ts.isPropertyAccessExpression(n)&&text(d.parent.parent.parent.moduleSpecifier)===pkg)
      return (d.propertyName??d.name).text;
    if(ts.isNamespaceImport(d)&&!d.parent.isTypeOnly&&ts.isPropertyAccessExpression(n)&&text(d.parent.parent.moduleSpecifier)===pkg)return n.name.text;
    if(ts.isImportClause(d)&&!d.isTypeOnly&&d.name?.text===root.text&&text(d.parent.moduleSpecifier)===pkg)return ts.isPropertyAccessExpression(n)?n.name.text:"default";
  }
  function handler(n:ts.Expression):SymbolNode|undefined{
    const symbol=checker.getSymbolAtLocation(ts.isPropertyAccessExpression(n)?n.name:n);
    for(const d of symbol?.declarations??[]){
      if(ts.isImportSpecifier(d)&&(d.isTypeOnly||d.parent.parent.isTypeOnly))return;
      if(ts.isImportClause(d)&&d.isTypeOnly)return;
    }
    const s=nodeMap.get(n)??c.target(symbol);
    return callable(s)?s:undefined;
  }
  function receiver(n:ts.Expression):{kind:"app"|"router";name:string}|undefined{
    if(!ts.isIdentifier(n))return;
    const s=checker.getSymbolAtLocation(n);
    if(!s||mutated.has(s)||s.declarations?.length!==1)return;
    const d=s.declarations[0]!;
    if(!ts.isVariableDeclaration(d)||!(d.parent.flags&ts.NodeFlags.Const)||!d.initializer||!ts.isCallExpression(d.initializer))return;
    const kind=imported(d.initializer.expression,"express");
    if(kind==="default"||kind==="Router")return {kind:kind==="default"?"app":"router",name:n.text};
  }
  const registrations:{call:ts.CallExpression;owner:SymbolNode;receiver:ReturnType<typeof receiver>;method:string;path:string;handlers:readonly ts.Expression[]}[]=[];
  // Receiver identity must be lexical, not just a matching variable name.
  const receiverId=(e:ts.Expression)=>ts.isIdentifier(e)?checker.getSymbolAtLocation(e)?.declarations?.[0]:undefined;
  const mountDecls=new Map<ts.Declaration,{prefix:string;site:ts.CallExpression}[]>();
  function decorators(n:ts.Node){return ts.canHaveDecorators(n)?ts.getDecorators(n)??[]:[];}
  function decorator(n:ts.Node,pkg:string,names:Set<string>){
    return decorators(n).flatMap(d=>{
      if(!ts.isCallExpression(d.expression))return [];
      const name=imported(d.expression.expression,pkg);
      return name&&names.has(name)?[{name,call:d.expression,site:d}]:[];
    });
  }
  function endpoint(site:ts.Node,owner:SymbolNode,name:string,attrs:SymbolNode["attributes"],targets:readonly ts.Expression[]){
    const e=c.entry(site,owner,name,attrs);
    for(const arg of targets){
      const h=handler(arg);
      if(h)c.relation(arg,e,h,"handles","Framework handler binding; runtime registration not guaranteed");
      else c.unknown(arg,e,"Unknown handler","Framework handler not statically established");
    }
    return e;
  }
  const reactProject=(external("react")?manifest(c,"react"):undefined)??(external("next")?manifest(c,"next"):undefined);
  function visit(n:ts.Node,owner:SymbolNode){
    const current=nodeMap.get(n)??owner;
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==="fetch"&&!checker.getSymbolAtLocation(n.expression)?.declarations?.length&&n.arguments.length>=1&&n.arguments.length<=2){
      const raw=text(n.arguments[0]);
      let method:string|undefined="GET";
      const init=n.arguments[1];
      if(init){
        if(!ts.isObjectLiteralExpression(init))method=undefined;
        else for(const prop of init.properties){
          if(!ts.isPropertyAssignment(prop)||(!ts.isIdentifier(prop.name)&&!ts.isStringLiteral(prop.name))){method=undefined;break;}
          if(prop.name.text==="method"){const val=text(prop.initializer);method=val?.toUpperCase();if(!method)break;}
        }
      }
      if(raw&&method&&verbs.has(method.toLowerCase())&&method!=="ALL"&&raw.length<=1024&&!/[?#\\\u0000-\u0020\u007f]/.test(raw)&&/^https?:\/\//i.test(raw)&&!raw.split("/").some(s=>s==="."||s==="..")){
        try{
          const url=new URL(raw);
          if(["http:","https:"].includes(url.protocol)&&!url.username&&!url.password&&/^\/[A-Za-z0-9_./~-]*$/.test(url.pathname)&&!url.pathname.includes("//")&&!raw.includes("%")&&reserve())
            c.http(n,current,url.origin,method,url.pathname);
        }catch{/* dynamic or invalid URL: generic call remains */}
      }
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
      const obj=n.expression.expression,r=receiver(obj),method=n.expression.name.text;
      const path=text(n.arguments[0]);
      if(r&&path!==undefined&&safePath(path)&&path.startsWith("/")){
        if(verbs.has(method)&&n.arguments.length>=2&&reserve())registrations.push({call:n,owner:current,receiver:r,method,path,handlers:n.arguments.slice(1)});
        if(r.kind==="app"&&method==="use"&&n.arguments.length===2&&reserve()){
          const arg=n.arguments[1]!,router=receiver(arg),decl=receiverId(arg);
          if(router?.kind==="router"&&decl){const list=mountDecls.get(decl)??[];list.push({prefix:path,site:n});mountDecls.set(decl,list);}
        }
      }
    }
    if(ts.isClassDeclaration(n)){
      const controller=decorator(n,"@nestjs/common",new Set(["Controller"]));
      if(controller.length===1){
        const prefix=controller[0]!.call.arguments.length?text(controller[0]!.call.arguments[0]):"";
        if(prefix!==undefined&&safePath(prefix)){
          for(const member of n.members){
            const h=nodeMap.get(member);if(!ts.isMethodDeclaration(member)||!callable(h))continue;
            for(const d of decorator(member,"@nestjs/common",nestVerbs)){
              const p=d.call.arguments.length?text(d.call.arguments[0]):"";
              if(p===undefined||!safePath(p)||!reserve())continue;
              const method=d.name.toUpperCase(),path=joinPath(prefix,p);
              const e=c.entry(d.site,current,method+" "+path,{framework:"nestjs",entryType:"http",method,path,pathScope:"controller-local",globalPrefixUnknown:true});
              c.relation(d.site,e,h,"handles","Imported Nest HTTP decorator on controller method");
              c.relation(controller[0]!.site,current,e,"registers","Imported Nest controller decorator; application wiring not proven");
            }
          }
        }
      }
    }
    if(ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n)){
      if(reactProject!==undefined){
        const tag=n.tagName;
        if(ts.isIdentifier(tag)&&/^[A-Z]/.test(tag.text)){
          const h=handler(tag);if(h&&reserve())c.relation(tag,current,h,"callback_candidate","JSX component reference; render is not a direct call");
        }
        for(const attr of n.attributes.properties){
          if(ts.isJsxAttribute(attr)&&ts.isIdentifier(attr.name)&&/^on[A-Z]/.test(attr.name.text)&&attr.initializer&&ts.isJsxExpression(attr.initializer)&&attr.initializer.expression){
            const h=handler(attr.initializer.expression);
            if(h&&reserve())c.relation(attr,current,h,"callback_candidate","Explicit JSX event handler; invocation not proven");
          }
        }
      }
    }
    ts.forEachChild(n,x=>visit(x,current));
  }
  visit(sf,c.module);
  for(const r of registrations){
    const obj=(r.call.expression as ts.PropertyAccessExpression).expression,decl=receiverId(obj);
    const prefixes=decl?mountDecls.get(decl)??[]:[];
    // A mount is a candidate, not proof of externally reachable full path. Preserve each mount site.
    const candidates=prefixes.length?prefixes.map(m=>({path:joinPath(m.prefix,r.path),scope:"mounted-candidate",mount:m.site})):
      [{path:r.path,scope:r.receiver?.kind==="router"?"router-local":"app-local",mount:undefined}];
    for(const candidate of candidates){
      if(!reserve())break;
      const method=r.method.toUpperCase();
      const e=endpoint(r.call,r.owner,method+" "+candidate.path,{framework:"express",entryType:"http",method,path:candidate.path,pathScope:candidate.scope},r.handlers);
      c.relation(r.call,r.owner,e,"registers","Imported Express factory and literal route");
      if(candidate.mount)c.relation(candidate.mount,c.module,e,"registers","Static app.use mount prefix candidate");
    }
  }
  // Next route conventions require a dependency in the nearest project package.
  const project=external("next")?manifest(c,"next"):undefined;
  if(project!==undefined){
    const rel=project==="."?c.module.name:c.module.name.slice(project.length+1);
    const m=/^(?:src\/)?app\/(.*\/)?route\.(?:[jt]sx?)$/.exec(rel);
    const segments=m?(m[1]??"").split("/").filter(Boolean):[];
    const appPage=/^(?:src\/)?app\/(.*\/)?page\.(?:[jt]sx?)$/.exec(rel);
    const pages=/^(?:src\/)?pages\/(.+)\.(?:[jt]sx?)$/.exec(rel);
    const pageParts=(appPage?(appPage[1]??"").split("/"):pages?pages[1]!.split("/"):[]).filter(Boolean);
    const api=!!pages&&pageParts[0]==="api";
    if(pages&&pageParts.at(-1)==="index")pageParts.pop();
    if((appPage||pages)&&pageParts.every(s=>/^[A-Za-z0-9_.-]+$/.test(s)&&!s.startsWith("_"))){
      const path="/"+pageParts.join("/");
      for(const statement of sf.statements){
        let h:SymbolNode|undefined;
        if(ts.isFunctionDeclaration(statement)&&ts.getModifiers(statement)?.some(x=>x.kind===ts.SyntaxKind.DefaultKeyword))h=nodeMap.get(statement);
        if(ts.isExportAssignment(statement)&&!statement.isExportEquals)h=handler(statement.expression);
        if(!callable(h)||!reserve())continue;
        const e=c.entry(statement,c.module,(api?"ANY ":"PAGE ")+path,{framework:"next",entryType:api?"http":"page",...(api?{method:"ANY"}:{}),path,pathScope:appPage?"app-page-convention":"pages-router-convention",basePathUnknown:true});
        c.relation(statement,e,h,"handles","Next default export convention; runtime routing not guaranteed");
      }
    }
    // Ignore interception, parallel slots and dynamic segments until explicitly modeled.
    if(m&&segments.every(s=>/^[A-Za-z0-9_.-]+$/.test(s))){
      const path="/"+segments.join("/");
      for(const statement of sf.statements){
        const exported=ts.canHaveModifiers(statement)&&ts.getModifiers(statement)?.some(x=>x.kind===ts.SyntaxKind.ExportKeyword);
        if(!exported)continue;
        const declarations=ts.isVariableStatement(statement)?statement.declarationList.declarations:[statement];
        for(const decl of declarations){
          const h=nodeMap.get(decl);
          if(!callable(h)||!verbs.has(h.name.toLowerCase())||h.name!==h.name.toUpperCase()||h.name==="ALL")continue;
          if(!reserve())continue;
          const e=c.entry(decl,c.module,h.name+" "+path,{framework:"next",entryType:"http",method:h.name,path,pathScope:"app-router-convention",basePathUnknown:true});
          c.relation(decl,e,h,"handles","Next App Router exported method convention in declared project");
        }
      }
    }
  }
}
