import ts from "typescript";
import type {SymbolNode} from "@codeflow/contracts";

type Ref={file:string;name:string;member?:string;blocked?:boolean};
type Shape={value?:ts.Expression;members:Map<string,ts.Expression>;invalid:boolean};
type Candidate={target?:SymbolNode;external?:string;recognized?:boolean};
type Context={
  checker:ts.TypeChecker;files:ts.SourceFile[];nodeMap:Map<ts.Node,SymbolNode>;
  mutated:Set<ts.Symbol>;dynamicFiles:Set<string>;
  commonJS:(file:string)=>boolean;resolve:(name:string,file:string)=>string|undefined;
  internal:(name:string,file:string)=>boolean;target:(symbol:ts.Symbol|undefined)=>SymbolNode|undefined;
};
const assignment=(n:ts.Node):n is ts.BinaryExpression=>ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment;
const callable=(s:SymbolNode|undefined)=>s&&["function","closure","arrow","method","class","constructor"].includes(s.kind)&&s.attributes.declarationOnly!==true?s:undefined;

// CommonJS is mutable at runtime. These are only inferred candidates, not
// proof of execution, and we never load or execute a module.
export function commonJSCandidates(ctx:Context){
  const {checker,mutated}=ctx;
  const shapes=new Map<string,Shape>(),propertyWrites=new Set<ts.Symbol>(),unsafeRequire=new Set<string>();
  const implicit=(n:ts.Node,name:string):boolean=>{
    if(!ts.isIdentifier(n)||n.text!==name)return false;
    const symbol=checker.getSymbolAtLocation(n);
    // TS creates synthetic CommonJS symbols from assignments. Explicit lexical
    // declarations, including parameters/imports, are never Node wrapper bindings.
    return !(symbol?.declarations??[]).some(d=>!(ts.isSourceFile(d)||ts.isBinaryExpression(d)||ts.isPropertyAccessExpression(d)||
      (ts.isIdentifier(d)&&ts.isPropertyAccessExpression(d.parent)&&d.parent.expression===d&&d.parent.name.text==="exports"&&name==="module")));
  };
  const moduleExports=(n:ts.Node):boolean=>ts.isPropertyAccessExpression(n)&&n.name.text==="exports"&&implicit(n.expression,"module");
  const exportBase=(n:ts.Node):boolean=>moduleExports(n)||implicit(n,"exports");
  const requireRef=(n:ts.Node):Ref|undefined=>{
    const access=ts.isPropertyAccessExpression(n)?n:undefined;
    const call=access?access.expression:n;
    if(!ts.isCallExpression(call)||!ts.isIdentifier(call.expression)||call.expression.text!=="require")return;
    const arg=call.arguments[0];
    const file=call.getSourceFile().fileName;
    return {file,name:arg&&ts.isStringLiteral(arg)?arg.text:"",blocked:!arg||!ts.isStringLiteral(arg)||!arg.text||call.arguments.length!==1||!!call.questionDotToken||!ctx.commonJS(file)||!implicit(call.expression,"require")||unsafeRequire.has(file)||ctx.dynamicFiles.has(file),...(access?{member:access.name.text}:{})};
  };
  function writesWrapper(n:ts.Node,name:string):boolean{
    if(implicit(n,name))return true;
    if(ts.isParenthesizedExpression(n))return writesWrapper(n.expression,name);
    if(ts.isArrayLiteralExpression(n))return n.elements.some(e=>writesWrapper(e,name));
    if(ts.isObjectLiteralExpression(n))return n.properties.some(p=>ts.isPropertyAssignment(p)?writesWrapper(p.initializer,name):
      ts.isShorthandPropertyAssignment(p)?writesWrapper(p.name,name):ts.isSpreadAssignment(p)?writesWrapper(p.expression,name):false);
    if(ts.isSpreadElement(n))return writesWrapper(n.expression,name);
    if(assignment(n))return writesWrapper(n.left,name);
    return false;
  }
  // Record property mutations through known local receivers. An explicitly
  // overwritten namespace must not generate candidates for its old exports.
  for(const sf of ctx.files){
    function visit(n:ts.Node){
      const lhs=assignment(n)?n.left:ts.isDeleteExpression(n)?n.expression:
        (ts.isForOfStatement(n)||ts.isForInStatement(n))&&!ts.isVariableDeclarationList(n.initializer)?n.initializer:
        (ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&
        (n.operator===ts.SyntaxKind.PlusPlusToken||n.operator===ts.SyntaxKind.MinusMinusToken)?n.operand:undefined;
      if(lhs){
        if(writesWrapper(lhs,"require"))unsafeRequire.add(sf.fileName);
        if(ts.isPropertyAccessExpression(lhs)||ts.isElementAccessExpression(lhs)){
          let base=lhs.expression;
          while(ts.isPropertyAccessExpression(base)||ts.isElementAccessExpression(base))base=base.expression;
          if(ts.isIdentifier(base)){
            const symbol=checker.getSymbolAtLocation(base);if(symbol)propertyWrites.add(symbol);
          }
        }
      }
      ts.forEachChild(n,visit);
    }
    visit(sf);
  }
  // TS can add synthetic declarations to a namespace that receives a write.
  // Recover its lexical initializer for provenance, but block the candidate
  // if the binding has any additional declaration.
  const lexical=(symbol:ts.Symbol)=>symbol.declarations?.filter(d=>ts.isVariableDeclaration(d)||ts.isBindingElement(d))??[];
  const aliasParents=new Map<ts.Symbol,ts.Symbol>();
  for(const sf of ctx.files){
    function visit(n:ts.Node){
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isIdentifier(n.initializer)){
        const local=checker.getSymbolAtLocation(n.name),origin=checker.getSymbolAtLocation(n.initializer);
        if(local&&origin&&lexical(local).length===1)aliasParents.set(local,origin);
      }
      ts.forEachChild(n,visit);
    }
    visit(sf);
  }
  // A write through an alias may change the original namespace. Propagate to
  // its ancestors, regardless of const/let, before considering candidates.
  const queue=[...propertyWrites];
  for(let i=0;i<queue.length;i++){
    const parent=aliasParents.get(queue[i]!);
    if(parent&&!propertyWrites.has(parent)){propertyWrites.add(parent);queue.push(parent);}
  }
  for(const sf of ctx.files){
    if(!ctx.commonJS(sf.fileName)||sf.isDeclarationFile||ctx.dynamicFiles.has(sf.fileName)||unsafeRequire.has(sf.fileName))continue;
    const shape:Shape={members:new Map(),invalid:false};
    const accepted=new Set<ts.Node>();
    let replaced=false,alias=true;
    function add(name:string,value:ts.Expression){
      if(shape.members.has(name))shape.invalid=true;
      else shape.members.set(name,value);
    }
    function replace(value:ts.Expression,linked:boolean){
      if(replaced||shape.members.size)shape.invalid=true;
      replaced=true;alias=linked;shape.value=value;
      if(ts.isObjectLiteralExpression(value)){
        for(const property of value.properties){
          if(ts.isPropertyAssignment(property)&&(ts.isIdentifier(property.name)||ts.isStringLiteral(property.name)))add(property.name.text,property.initializer);
          else if(ts.isShorthandPropertyAssignment(property)&&!property.objectAssignmentInitializer)add(property.name.text,property.name);
          else shape.invalid=true;
        }
      }
    }
    for(const statement of sf.statements){
      if(!ts.isExpressionStatement(statement)||!assignment(statement.expression))continue;
      const n=statement.expression;
      if(n.operatorToken.kind!==ts.SyntaxKind.EqualsToken)continue;
      if(moduleExports(n.left)){
        accepted.add(n);replace(n.right,false);
      }else if(implicit(n.left,"exports")&&assignment(n.right)&&n.right.operatorToken.kind===ts.SyntaxKind.EqualsToken&&moduleExports(n.right.left)){
        accepted.add(n);accepted.add(n.right);replace(n.right.right,true);
      }else if(ts.isPropertyAccessExpression(n.left)&&exportBase(n.left.expression)){
        accepted.add(n);
        if(implicit(n.left.expression,"exports")&&!alias)shape.invalid=true;
        else add(n.left.name.text,n.right);
      }
    }
    // Unmodeled assignments (conditional/nested/computed/compound), replacement,
    // deletes and passing the export object to unknown code invalidate the shape.
    function validate(n:ts.Node){
      const lhs=assignment(n)?n.left:ts.isDeleteExpression(n)?n.expression:
        (ts.isForOfStatement(n)||ts.isForInStatement(n))&&!ts.isVariableDeclarationList(n.initializer)?n.initializer:
        (ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&
        (n.operator===ts.SyntaxKind.PlusPlusToken||n.operator===ts.SyntaxKind.MinusMinusToken)?n.operand:undefined;
      if(lhs&&!accepted.has(n)){
        if(exportBase(lhs)||writesWrapper(lhs,"exports")||writesWrapper(lhs,"module")||
          ((ts.isPropertyAccessExpression(lhs)||ts.isElementAccessExpression(lhs))&&exportBase(lhs.expression)))shape.invalid=true;
      }
      if(ts.isCallExpression(n)&&n.arguments.some(a=>exportBase(a)||implicit(a,"module")))shape.invalid=true;
      if(ts.isVariableDeclaration(n)&&n.initializer&&exportBase(n.initializer))shape.invalid=true;
      if(assignment(n)&&!accepted.has(n)&&exportBase(n.right))shape.invalid=true;
      ts.forEachChild(n,validate);
    }
    validate(sf);
    if(!shape.invalid&&(shape.value||shape.members.size))shapes.set(sf.fileName,shape);
  }
  function binding(n:ts.Expression,seen=new Set<ts.Symbol>()):Ref|undefined{
    const direct=requireRef(n);if(direct)return direct;
    const prop=ts.isPropertyAccessExpression(n)?n:undefined;
    const base=prop?prop.expression:n;
    if(!ts.isIdentifier(base))return;
    const symbol=checker.getSymbolAtLocation(base);
    if(!symbol||seen.has(symbol)||seen.size>=8)return;
    const declarations=lexical(symbol);
    if(declarations.length!==1)return;
    seen.add(symbol);
    const blocked=mutated.has(symbol)||propertyWrites.has(symbol)||symbol.declarations?.length!==1;
    const d=declarations[0]!;
    if(ts.isVariableDeclaration(d)&&d.initializer&&ts.isIdentifier(d.name)){
      const direct=requireRef(d.initializer);
      const indirect=!direct&&(ts.isIdentifier(d.initializer)||ts.isPropertyAccessExpression(d.initializer))?
        binding(d.initializer,seen):undefined;
      const ref=direct??indirect;
      if(ref&&(!prop||ref.member===undefined))return {...ref,
        blocked:blocked||ref.blocked===true||(!direct&&!(d.parent.flags&ts.NodeFlags.Const)),
        ...(prop?{member:prop.name.text}:{})};
    }
    if(!prop&&ts.isBindingElement(d)&&!d.dotDotDotToken&&!d.initializer&&ts.isObjectBindingPattern(d.parent)&&ts.isVariableDeclaration(d.parent.parent)){
      const declaration=d.parent.parent;
      const name=d.propertyName??d.name;
      if(declaration.initializer&&(ts.isIdentifier(name)||ts.isStringLiteral(name))){
        const ref=requireRef(declaration.initializer);
        if(ref&&ref.member===undefined)return {...ref,blocked:blocked||ref.blocked===true,member:name.text};
      }
    }
  }
  function value(n:ts.Expression,seen:Set<string>):SymbolNode|undefined{
    const ref=binding(n);if(ref)return lookup(ref,seen).target;
    if(ts.isIdentifier(n)){
      const shorthand=ts.isShorthandPropertyAssignment(n.parent)?checker.getShorthandAssignmentValueSymbol(n.parent):undefined;
      const t=callable(ctx.target(shorthand??checker.getSymbolAtLocation(n)));
      if(t)return t;
    }
    const mapped=callable(ctx.nodeMap.get(n));if(mapped)return mapped;
    return undefined;
  }
  function lookup(ref:Ref,seen:Set<string>):Candidate{
    if(ref.blocked)return {};
    const resolved=ctx.resolve(ref.name,ref.file);
    if(!resolved)return ctx.internal(ref.name,ref.file)?{}:{external:ref.name};
    const key=resolved+"\0"+(ref.member??"");
    if(seen.has(key)||seen.size>=8)return {};
    seen.add(key);
    const shape=shapes.get(resolved);if(!shape)return {};
    const exported=ref.member===undefined?shape.value:shape.members.get(ref.member);
    if(exported){const target=value(exported,seen);return target?{target}:{};}
    // A literal module.exports=require(...) may forward named members.
    const forwarded=shape.value&&requireRef(shape.value);
    return forwarded&&!forwarded.blocked&&forwarded.member===undefined&&ref.member!==undefined?
      lookup({...forwarded,member:ref.member},seen):{};
  }
  return (expr:ts.Expression):Candidate=>{
    const ref=binding(expr);return ref?{...lookup(ref,new Set()),recognized:true}:{};
  };
}
