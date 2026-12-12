import ts from "typescript";
import {projectResolution} from "./projects.js";
import type {AnalyzerInput} from "./index.js";

// Initial closed-world slice: plain TS modules, default options, only
// statically resolved relative imports/reexports. No global or ambient scope.
export function reusableTypeScriptFiles(inputs:readonly AnalyzerInput[],configs:ReadonlyMap<string,string>,requested:readonly string[]):{eligible:boolean;reusedFiles:string[]}{
  const refused={eligible:false,reusedFiles:[]};
  if(configs.size||inputs.length>50000)return refused;
  const fs=new Map<string,string>(),ids=new Map<string,string>();
  const path=(f:AnalyzerInput)=>"/workspace/"+f.source.relativePath;
  for(const f of inputs){
    const p=path(f);
    if(f.source.language!=="typescript"||!p.endsWith(".ts")||p.endsWith(".d.ts")||
      f.text===undefined||f.text.includes("///")||f.text.includes("/**"))return refused;
    fs.set(p,f.text);ids.set(p,f.source.fileId);
  }
  let uncertain=false;
  const projects=projectResolution(fs,[...fs.keys()],()=>{uncertain=true;});
  if(uncertain)return refused;
  const parents=new Map<string,string>();
  function root(key:string):string{
    if(!parents.has(key))parents.set(key,key);
    while(parents.get(key)!==key){
      const p=parents.get(key)!;
      parents.set(key,parents.get(p)!);key=parents.get(key)!;
    }
    return key;
  }
  let total=0;
  for(const f of inputs){
    const p=path(f),sf=ts.createSourceFile(p,f.text!,ts.ScriptTarget.ES2022,true);
    if(!ts.isExternalModule(sf)||sf.referencedFiles.length||sf.typeReferenceDirectives.length||
      sf.libReferenceDirectives.length||sf.hasNoDefaultLib)return refused;
    root(p);
    const stack:ts.Node[]=[sf];
    while(stack.length){
      const n=stack.pop()!;
      if(++total>2000000)return refused;
      if(ts.isModuleDeclaration(n)||ts.isNamespaceExportDeclaration(n)||ts.isImportEqualsDeclaration(n)||
        ts.isImportTypeNode(n)||(ts.isExportAssignment(n)&&n.isExportEquals)||
        (ts.isIdentifier(n)&&["require","module","exports"].includes(n.text))||
        (ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword))return refused;
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)){
        const spec=n.moduleSpecifier;
        if(spec){
          if(!ts.isStringLiteral(spec)||!/^\.\.?(?:\/|$)/.test(spec.text))return refused;
          const target=projects.resolve(spec.text,p).resolvedModule?.resolvedFileName;
          if(!target||!ids.has(target))return refused;
          parents.set(root(target),root(p));
        }
      }
      ts.forEachChild(n,c=>{stack.push(c);});
    }
  }
  const candidates=new Set(requested),dirty=new Set<string>();
  for(const [p,id] of ids)if(!candidates.has(id))dirty.add(root(p));
  return {eligible:true,reusedFiles:[...ids].filter(([p])=>!dirty.has(root(p))).map(([,id])=>id)};
}
