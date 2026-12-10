import ts from "typescript";
import type {SymbolNode} from "@codeflow/contracts";

type Candidate={target?:SymbolNode;recognized?:boolean};
type Context={
  checker:ts.TypeChecker;files:ts.SourceFile[];nodeMap:Map<ts.Node,SymbolNode>;
  mutated:Set<ts.Symbol>;usable:(file:string)=>boolean;
  target:(symbol:ts.Symbol|undefined)=>SymbolNode|undefined;
  commonjs:(expr:ts.Expression)=>Candidate;
};
type Shape={literal:ts.ObjectLiteralExpression;blocked:boolean};
const assignment=(n:ts.Node):n is ts.BinaryExpression=>ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment;
const concrete=(s:SymbolNode|undefined)=>s&&s.attributes.declarationOnly!==true&&["function","method","arrow","closure"].includes(s.kind)?s:undefined;

// Only literal object shapes and functions returning exactly one literal object
// are modeled. No general value-flow, prototype or runtime execution.
export function objectCandidates(ctx:Context){
  const {checker,mutated,nodeMap}=ctx;
  const origins=new Map<ts.Symbol,ts.Symbol>(),writes=new Set<ts.Symbol>(),nodes=new Map<string,ts.Node>();
  for(const [n,s] of nodeMap)nodes.set(s.id,n);
  const lexical=(symbol:ts.Symbol)=>symbol.declarations?.filter(ts.isVariableDeclaration)??[];
  function receiver(n:ts.Node):ts.Symbol|undefined{
    while(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n))n=n.expression;
    return ts.isIdentifier(n)?checker.getSymbolAtLocation(n):undefined;
  }
  for(const sf of ctx.files){
    function visit(n:ts.Node){
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isIdentifier(n.initializer)){
        const a=checker.getSymbolAtLocation(n.name),b=checker.getSymbolAtLocation(n.initializer);
        if(a&&b&&lexical(a).length===1)origins.set(a,b);
      }
      const lhs=assignment(n)?n.left:ts.isDeleteExpression(n)?n.expression:
        (ts.isForOfStatement(n)||ts.isForInStatement(n))&&!ts.isVariableDeclarationList(n.initializer)?n.initializer:
        (ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&
        (n.operator===ts.SyntaxKind.PlusPlusToken||n.operator===ts.SyntaxKind.MinusMinusToken)?n.operand:undefined;
      if(lhs&&(ts.isPropertyAccessExpression(lhs)||ts.isElementAccessExpression(lhs))){
        const s=receiver(lhs);if(s)writes.add(s);
      }
      // Unknown callees can mutate a directly passed receiver; do not use
      // its literal shape after an observed escape.
      if(ts.isCallExpression(n)||ts.isNewExpression(n))for(const arg of n.arguments??[]){
        if(ts.isIdentifier(arg)){const s=checker.getSymbolAtLocation(arg);if(s)writes.add(s);}
      }
      ts.forEachChild(n,visit);
    }
    visit(sf);
  }
  const queue=[...writes];for(let i=0;i<queue.length;i++){
    const parent=origins.get(queue[i]!);
    if(parent&&!writes.has(parent)){writes.add(parent);queue.push(parent);}
  }
  function shape(n:ts.Expression,seen=new Set<ts.Symbol>()):Shape|undefined{
    if(!ctx.usable(n.getSourceFile().fileName))return;
    if(ts.isParenthesizedExpression(n))return shape(n.expression,seen);
    if(ts.isObjectLiteralExpression(n))return {literal:n,blocked:false};
    if(ts.isIdentifier(n)){
      const s=checker.getSymbolAtLocation(n);
      if(!s||seen.has(s)||seen.size>=8)return;
      const declarations=lexical(s);if(declarations.length!==1)return;
      const d=declarations[0]!;if(!d.initializer||!ts.isIdentifier(d.name))return;
      seen.add(s);const source=shape(d.initializer,seen);
      if(source)return {...source,blocked:source.blocked||mutated.has(s)||writes.has(s)||s.declarations?.length!==1||!(d.parent.flags&ts.NodeFlags.Const)};
      return;
    }
    if(ts.isCallExpression(n)&&!n.questionDotToken){
      const cjs=ctx.commonjs(n.expression);
      const s=concrete(cjs.recognized?cjs.target:ctx.target(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(n.expression)?n.expression.name:n.expression)));
      const fn=s&&nodes.get(s.id);
      if(!fn||!ctx.usable(fn.getSourceFile().fileName)||!(ts.isFunctionDeclaration(fn)||ts.isFunctionExpression(fn)||ts.isArrowFunction(fn))||!fn.body||
        fn.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword)||("asteriskToken" in fn&&fn.asteriskToken))return;
      let value:ts.Expression|undefined;
      if(ts.isBlock(fn.body)){
        const statements=fn.body.statements;
        if(statements.length===1&&ts.isReturnStatement(statements[0]!))value=statements[0]!.expression;
      }else value=fn.body;
      while(value&&ts.isParenthesizedExpression(value))value=value.expression;
      if(value&&ts.isObjectLiteralExpression(value))return {literal:value,blocked:false};
    }
  }
  return (expr:ts.Expression):Candidate=>{
    if(!ts.isPropertyAccessExpression(expr)||expr.questionDotToken)return {};
    const object=shape(expr.expression);if(!object)return {};
    if(object.blocked)return {recognized:true};
    const members=new Map<string,ts.Node>();
    for(const p of object.literal.properties){
      if(!(ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p)||ts.isMethodDeclaration(p))||
        !(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name))||p.name.text==="__proto__"||members.has(p.name.text))return {recognized:true};
      members.set(p.name.text,p);
    }
    const member=members.get(expr.name.text);
    if(!member)return {recognized:true};
    let target:SymbolNode|undefined;
    if(ts.isMethodDeclaration(member))target=concrete(nodeMap.get(member));
    else if(ts.isShorthandPropertyAssignment(member))target=concrete(ctx.target(checker.getShorthandAssignmentValueSymbol(member)));
    else if(ts.isPropertyAssignment(member)){
      const value=member.initializer;
      target=concrete(nodeMap.get(value));
      if(!target&&ts.isIdentifier(value))target=concrete(ctx.target(checker.getSymbolAtLocation(value)));
    }
    return target?{recognized:true,target}:{recognized:true};
  };
}
