import ts from "typescript";
import {createHash} from "node:crypto";
import type {Graph,Source,SymbolNode,Edge} from "@codeflow/contracts";

type Control=Graph["controls"][number];
type Kind=Control["kind"];
type K="control_next"|"control_true"|"control_false"|"control_exception";
type Dest={ret:string;err:string;brk?:string;cont?:string};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function buildCFG(sf:ts.SourceFile,owner:SymbolNode,body:ts.ConciseBody,source:Source) {
  const controls:Control[]=[],edges:Edge[]=[];
  let incomplete=false;
  function span(n:ts.Node) {
    const a=sf.getLineAndCharacterOfPosition(n.getStart(sf)),b=sf.getLineAndCharacterOfPosition(n.getEnd());
    return {start:{line:a.line+1,column:a.character+1},end:{line:b.line+1,column:b.character+1}};
  }
  function node(kind:Kind,label:string,n?:ts.Node):string {
    if(controls.length>=2000)throw new Error("CFG_LIMIT");
    const id="cfg:ts:"+hash(owner.id+":"+controls.length);
    controls.push({id,ownerSymbolId:owner.id,kind,span:n?span(n):null,label});return id;
  }
  function edge(fromId:string,toId:string,kind:K,n:ts.Node,inferred=false) {
    if(edges.length>=8000)throw new Error("CFG_LIMIT");
    edges.push({id:"cfg-edge:ts:"+hash(owner.id+":"+edges.length),fromId,toId,kind,resolution:inferred?"inferred":"resolved",
      attributes:{},evidence:[{fileId:source.fileId,sourceHash:source.contentHash,span:span(n),ruleId:"A-16",adapterVersion:"ts-cfg-0.1",rationale:inferred?"Conservative possible control transfer":"Syntactic control transfer"}]});
  }
  const entry=node("entry","Entry"),exit=node("exit","Normal exit"),error=node("exit","Exceptional exit");
  function atomic(n:ts.Node,next:string,d:Dest,kind:Kind="statement",label=ts.SyntaxKind[n.kind],mayThrow=true):string {
    const id=node(kind,label,n);edge(id,next,"control_next",n);
    if(mayThrow)edge(id,d.err,"control_exception",n,true);
    return id;
  }
  function unwrap(n:ts.Expression):ts.Expression {
    while(ts.isParenthesizedExpression(n))n=n.expression;
    return n;
  }
  function markNestedControl(n:ts.Expression) {
    // Nested value-level control is atomic in this version; signal the granularity explicitly.
    let nestedControl=false;
    function inspect(x:ts.Node){
      if(x!==n&&(ts.isFunctionLike(x)||ts.isClassLike(x)))return;
      if(x!==n&&(ts.isConditionalExpression(x)||ts.isBinaryExpression(x)&&
        [ts.SyntaxKind.AmpersandAmpersandToken,ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken].includes(x.operatorToken.kind)))nestedControl=true;
      if(ts.isOptionalChain(x)||ts.isYieldExpression(x))nestedControl=true;
      ts.forEachChild(x,inspect);
    }
    inspect(n);
    if(nestedControl)incomplete=true;
  }
  function condition(n:ts.Expression,yes:string,no:string,d:Dest):string {
    n=unwrap(n);
    if(ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken)return condition(n.operand,no,yes,d);
    if(ts.isBinaryExpression(n)){
      if(n.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken)return condition(n.left,condition(n.right,yes,no,d),no,d);
      if(n.operatorToken.kind===ts.SyntaxKind.BarBarToken)return condition(n.left,yes,condition(n.right,yes,no,d),d);
    }
    if(ts.isConditionalExpression(n))return condition(n.condition,condition(n.whenTrue,yes,no,d),condition(n.whenFalse,yes,no,d),d);
    if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken){
      const left=node("branch","Nullish left operand",n.left);
      // Evaluating the left value once: non-nullish truthiness is a separate test, not a re-evaluation.
      const truth=node("branch","Left value truthiness",n.left);
      edge(left,condition(n.right,yes,no,d),"control_true",n.left);edge(left,truth,"control_false",n.left);
      edge(left,d.err,"control_exception",n.left,true);
      edge(truth,yes,"control_true",n.left);edge(truth,no,"control_false",n.left);return left;
    }
    markNestedControl(n);
    const id=node("branch","Condition",n);edge(id,yes,"control_true",n);edge(id,no,"control_false",n);
    edge(id,d.err,"control_exception",n,true);return id;
  }
  function expr(n:ts.Expression,next:string,d:Dest):string {
    n=unwrap(n);
    if(ts.isConditionalExpression(n))return condition(n.condition,expr(n.whenTrue,next,d),expr(n.whenFalse,next,d),d);
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.kind;
      if(op===ts.SyntaxKind.AmpersandAmpersandToken)return condition(n.left,expr(n.right,next,d),next,d);
      if(op===ts.SyntaxKind.BarBarToken)return condition(n.left,next,expr(n.right,next,d),d);
      if(op===ts.SyntaxKind.QuestionQuestionToken){
        const id=node("branch","Nullish left operand",n.left);
        edge(id,expr(n.right,next,d),"control_true",n.left);edge(id,next,"control_false",n.left);
        edge(id,d.err,"control_exception",n.left,true);return id;
      }
    }
    markNestedControl(n);
    const call=ts.isCallExpression(n)||ts.isNewExpression(n)||ts.isAwaitExpression(n);
    return atomic(n,next,d,call?"call":"statement",call?"Evaluate call / await":"Evaluate expression");
  }
  function sequence(stmts:readonly ts.Statement[],next:string,d:Dest):string {
    for(let i=stmts.length-1;i>=0;i--)next=stmt(stmts[i]!,next,d);
    return next;
  }
  function unsupported(n:ts.Node,next:string,d:Dest):string {
    incomplete=true;const id=node("unsupported","Unsupported: "+ts.SyntaxKind[n.kind],n);
    for(const target of new Set([next,d.ret,d.err,d.brk,d.cont].filter((x):x is string=>x!==undefined)))
      edge(id,target,target===d.err?"control_exception":"control_next",n,true);
    return id;
  }
  function stmt(n:ts.Statement,next:string,d:Dest):string {
    if(ts.isBlock(n))return sequence(n.statements,next,d);
    if(ts.isEmptyStatement(n))return next;
    if(ts.isIfStatement(n))return condition(n.expression,stmt(n.thenStatement,next,d),n.elseStatement?stmt(n.elseStatement,next,d):next,d);
    if(ts.isReturnStatement(n)){
      const id=node("return","Return",n);edge(id,d.ret,"control_next",n);
      return n.expression?expr(n.expression,id,d):id;
    }
    if(ts.isThrowStatement(n)){
      const id=node("throw","Throw",n);edge(id,d.err,"control_exception",n);
      return expr(n.expression,id,d);
    }
    if(ts.isBreakStatement(n)||ts.isContinueStatement(n)){
      const dest=ts.isBreakStatement(n)?d.brk:d.cont;
      if(n.label||!dest)return unsupported(n,next,d);
      return atomic(n,dest,d,"statement",ts.isBreakStatement(n)?"Break":"Continue",false);
    }
    if(ts.isWhileStatement(n)||ts.isDoStatement(n)||ts.isForStatement(n)||ts.isForInStatement(n)||ts.isForOfStatement(n)){
      const loop=node("loop","Loop head",n);
      const inner={...d,brk:next,cont:loop};
      if(ts.isForInStatement(n)||ts.isForOfStatement(n)){
        if(ts.isForOfStatement(n))incomplete=true; // iterator close and await protocol are not expanded
        const bind=atomic(n.initializer,stmt(n.statement,loop,inner),d,"statement","Bind iteration target");
        edge(loop,bind,"control_true",n);edge(loop,next,"control_false",n);
        edge(loop,d.err,"control_exception",n,true);
        return expr(n.expression,loop,d);
      }
      const increment=ts.isForStatement(n)&&n.incrementor?expr(n.incrementor,loop,d):loop;
      inner.cont=increment;
      const bodyStart=stmt(n.statement,increment,inner);
      const test=ts.isForStatement(n)?n.condition:n.expression;
      const check=test?condition(test,bodyStart,next,d):bodyStart;
      edge(loop,check,"control_next",n);
      if(ts.isDoStatement(n))return bodyStart;
      if(ts.isForStatement(n)&&n.initializer){
        return ts.isVariableDeclarationList(n.initializer)?atomic(n.initializer,loop,d,"statement","Loop initialization"):expr(n.initializer,loop,d);
      }
      return loop;
    }
    if(ts.isTryStatement(n)){
      // Clone finally per continuation. A return/throw within finally overrides the pending transfer.
      const cache=new Map<string,string>(); const finallyBlock=n.finallyBlock;
      function fin(target:string):string {
        if(!finallyBlock)return target;
        const existing=cache.get(target);if(existing)return existing;
        const start=stmt(finallyBlock,target,d);cache.set(target,start);return start;
      }
      const after=fin(next);
      const inner:Dest={ret:fin(d.ret),err:fin(d.err),...(d.brk?{brk:fin(d.brk)}:{}),...(d.cont?{cont:fin(d.cont)}:{})};
      const handler=n.catchClause?stmt(n.catchClause.block,after,inner):inner.err;
      // Binding patterns in catch may throw; don't claim destructuring is always successful.
      const catchStart=n.catchClause?.variableDeclaration&&!ts.isIdentifier(n.catchClause.variableDeclaration.name)?
        atomic(n.catchClause.variableDeclaration,handler,inner,"statement","Catch binding"):handler;
      return stmt(n.tryBlock,after,{...inner,err:catchStart});
    }
    if(ts.isSwitchStatement(n)){
      const clauses=n.caseBlock.clauses;
      let fall=next;const starts:string[]=[];
      for(let i=clauses.length-1;i>=0;i--){fall=sequence(clauses[i]!.statements,fall,{...d,brk:next});starts[i]=fall;}
      let select=next;
      const defaultIndex=clauses.findIndex(ts.isDefaultClause);
      if(defaultIndex>=0)select=starts[defaultIndex]!;
      for(let i=clauses.length-1;i>=0;i--){
        const clause=clauses[i]!;
        if(ts.isCaseClause(clause)){
          const id=node("branch","Case comparison",clause.expression);
          edge(id,starts[i]!,"control_true",clause.expression);edge(id,select,"control_false",clause.expression);
          edge(id,d.err,"control_exception",clause.expression,true);select=id;
        }
      }
      return expr(n.expression,select,d);
    }
    if(ts.isExpressionStatement(n))return expr(n.expression,next,d);
    if(ts.isVariableStatement(n)){
      let dest=next;
      for(let i=n.declarationList.declarations.length-1;i>=0;i--){
        const declaration=n.declarationList.declarations[i]!;
        const binding=atomic(declaration,dest,d,"statement","Bind variable",!ts.isIdentifier(declaration.name));
        dest=declaration.initializer?expr(declaration.initializer,binding,d):binding;
      }
      return dest;
    }
    if(ts.isFunctionDeclaration(n)||ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n))return next;
    if(ts.isClassDeclaration(n))return atomic(n,next,d,"statement","Define class");
    return unsupported(n,next,d);
  }
  const dest={ret:exit,err:error};
  const start=ts.isBlock(body)?sequence(body.statements,exit,dest):expr(body,exit,dest);
  edge(entry,start,"control_next",body);
  return {controls,edges,incomplete};
}
