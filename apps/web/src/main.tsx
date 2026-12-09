import {useEffect,useMemo,useState,useRef,useLayoutEffect,type FormEvent} from "react";
import {createRoot} from "react-dom/client";
import {ReactFlow,Background,Controls,MiniMap,MarkerType,Position,type Viewport,type Node,type Edge} from "@xyflow/react";
import type {Graph,SymbolNode} from "@codeflow/contracts";
import type {GraphQuery,QueryMode,Direction} from "@codeflow/query";
import "@xyflow/react/dist/style.css";
import "./style.css";

type Workspace={name:string;snapshot:Graph["snapshot"];counts:{symbols:number;edges:number;entries:number}};
type Hit={symbol:SymbolNode;source:Graph["sources"][number];handlerCount?:number;unresolvedHandlers?:number};
type Results={items:Hit[];total:number;cursor:string|null};
type Flow=ReturnType<GraphQuery["neighbors"]>;
async function api<T>(path:string,signal?:AbortSignal,body?:unknown):Promise<T>{
  const response=await fetch(path,{credentials:"same-origin",...(signal?{signal}:{}),...(body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json","X-Atlas-CSRF":"1"},body:JSON.stringify(body)})});
  if(!response.ok){const data=await response.json().catch(()=>null) as {error?:{message?:string}}|null;throw new Error(data?.error?.message??"Request failed");}
  return response.json() as Promise<T>;
}
const fail=(e:unknown)=>e instanceof Error?e.message:"Unexpected error";
const isAbort=(e:unknown)=>e instanceof Error&&e.name==="AbortError";
function name(n:Flow["nodes"][number]){return "name" in n.node?n.node.name:"label" in n.node?n.node.label:"relativePath" in n.node?n.node.relativePath:n.id;}
function layout(flow:Flow,selected:string|null){
  const rows=new Map<number,number>();
  const nodes:Node[]=flow.nodes.map(n=>{
    const column=n.distance,row=rows.get(column)??0;rows.set(column,row+1);
    const kind="kind" in n.node?n.node.kind:"file";
    return {id:n.id,position:{x:column*285,y:row*105},className:"atlas-node "+(flow.roots.includes(n.id)?"root-node":"")+(selected===n.id?" selected-node":""),
      data:{label:<div className="node-content"><span className="node-kind">{kind}</span><strong>{name(n)}</strong><small>{n.source?.relativePath??"Boundary"}{"span" in n.node&&n.node.span?":"+n.node.span.start.line:""}</small></div>},sourcePosition:Position.Right,targetPosition:Position.Left,draggable:false};
  });
  const edges:Edge[]=flow.edges.map(e=>({id:e.id,source:e.fromId,target:e.toId,label:e.kind+" · "+e.resolution,
    markerEnd:{type:MarkerType.ArrowClosed},style:{stroke:e.resolution==="resolved"?"#8999b3":"#c09b55",strokeWidth:1.5,...(e.resolution==="resolved"?{}:{strokeDasharray:"5 5"})}}));
  return {nodes,edges};
}
function App(){
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[error,setError]=useState(""),[listError,setListError]=useState(""),[flowError,setFlowError]=useState("");
  const [theme,setTheme]=useState<"dark"|"light">("dark");
  const [query,setQuery]=useState(""),[submitted,setSubmitted]=useState(""),[tab,setTab]=useState<"entries"|"search">("entries");
  const [results,setResults]=useState<Results|null>(null),[root,setRoot]=useState<string|null>(null),[selected,setSelected]=useState<string|null>(null);
  const [mode,setMode]=useState<QueryMode>("calls"),[direction,setDirection]=useState<Direction>("out"),[depth,setDepth]=useState(2);
  const [flow,setFlow]=useState<Flow|null>(null),[busy,setBusy]=useState(false),[listBusy,setListBusy]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    async function boot(){
      try{
        const bootstrap=new URLSearchParams(location.hash.slice(1)).get("bootstrap");
        if(bootstrap){history.replaceState(null,"",location.pathname);await api("/v1/session",controller.signal,{token:bootstrap});}
        const current=await api<Workspace>("/v1/workspaces/current",controller.signal);
        setWorkspace(current);
      }catch(e){if(!isAbort(e))setError(fail(e));}
    }
    void boot();return ()=>controller.abort();
  },[]);
  useEffect(()=>{document.documentElement.dataset.theme=theme;},[theme]);
  useEffect(()=>{
    if(!workspace)return;
    const controller=new AbortController();
    setListBusy(true);setListError("");
    const params=new URLSearchParams({snapshotId:workspace.snapshot.id,limit:"50"});
    if(tab==="search")params.set("q",submitted);
    void api<Results>((tab==="entries"?"/v1/entries":"/v1/search")+"?"+params,controller.signal).then(data=>{
      if(controller.signal.aborted)return;
      setResults(data);
      if(tab==="entries"&&data.items[0])setRoot(current=>current??data.items[0]!.symbol.id);
    }).catch(e=>{if(!isAbort(e))setListError(fail(e));}).finally(()=>{if(!controller.signal.aborted)setListBusy(false);});
    return ()=>controller.abort();
  },[workspace,tab,submitted]);
  useEffect(()=>{
    if(!workspace||!root)return;
    const controller=new AbortController();setBusy(true);setFlowError("");
    void api<Flow>("/v1/graph/query",controller.signal,{operation:"neighbors",snapshotId:workspace.snapshot.id,roots:[root],mode,direction,depth}).then(data=>{
      if(!controller.signal.aborted){setFlow(data);setSelected(root);}
    }).catch(e=>{if(!isAbort(e))setFlowError(fail(e));}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[workspace,root,mode,direction,depth]);
  const display=useMemo(()=>flow?layout(flow,selected):null,[flow,selected]);
  const canvasRef=useRef<HTMLDivElement>(null);
  const [viewport,setViewport]=useState<Viewport>({x:0,y:0,zoom:1});
  const bounds=useMemo(()=>{
    if(!flow)return null;
    const data=layout(flow,null).nodes;
    return {minX:Math.min(...data.map(n=>n.position.x)),minY:Math.min(...data.map(n=>n.position.y)),
      maxX:Math.max(...data.map(n=>n.position.x+230)),maxY:Math.max(...data.map(n=>n.position.y+86))};
  },[flow]);
  useLayoutEffect(()=>{
    const canvas=canvasRef.current;if(!canvas||!bounds)return;
    const fit=()=>{
      const w=canvas.clientWidth,h=canvas.clientHeight,width=bounds.maxX-bounds.minX,height=bounds.maxY-bounds.minY;
      if(!w||!h||!width||!height)return;
      const zoom=Math.max(0.05,Math.min(1,(w-44)/width,(h-44)/height));
      setViewport({zoom,x:(w-width*zoom)/2-bounds.minX*zoom,y:(h-height*zoom)/2-bounds.minY*zoom});
    };
    const observer=new ResizeObserver(fit);observer.observe(canvas);fit();return ()=>observer.disconnect();
  },[bounds,workspace]);
  const detail=flow?.nodes.find(n=>n.id===selected);
  const related=flow?.edges.filter(e=>e.fromId===selected||e.toId===selected)??[];
  const open=(id:string)=>{setRoot(id);setSelected(id);};
  function submit(e:FormEvent){e.preventDefault();if(query.trim()){setSubmitted(query.trim());setTab("search");}}
  if(error)return <main className="welcome"><div className="logo">A</div><h1>Local session unavailable</h1><p>{error}</p><p>Run <code>codeflow open &lt;path&gt;</code> again and open its new session URL.</p></main>;
  if(!workspace)return <main className="welcome" aria-busy="true"><div className="logo">A</div><h1>Opening workspace</h1><p>Connecting to the local graph engine…</p></main>;
  return <div className="shell">
    <header className="topbar"><div className="brand"><span className="logo">A</span><span><strong>CodeFlow Atlas</strong><small>LOCAL WORKSPACE</small></span></div>
      <div className="workspace-title"><span>{workspace.name}</span><small>Snapshot {workspace.snapshot.id.slice(-8)}</small></div>
      <div className="top-right"><span className={"status "+workspace.snapshot.status}><i/>{workspace.snapshot.status}</span><button onClick={()=>setTheme(theme==="dark"?"light":"dark")} aria-label="Toggle color theme">{theme==="dark"?"Light mode":"Dark mode"}</button></div>
    </header>
    <div className="columns">
      <aside className="sidebar" aria-label="Workspace navigator">
        <div className="section-label">EXPLORE</div>
        <form className="search" onSubmit={submit}><label htmlFor="search">Search symbols</label><div><input id="search" placeholder="Route, function, file…" value={query} onChange={e=>setQuery(e.target.value)} maxLength={256}/><button type="submit">Go</button></div></form>
        <div className="tabs"><button className={tab==="entries"?"active":""} onClick={()=>setTab("entries")}>Entries</button><button className={tab==="search"?"active":""} disabled={!submitted} onClick={()=>setTab("search")}>Search</button></div>
        <div className="result-count">{listBusy?"Loading…":(results?.total??0)+" results"} {results?.cursor?" · first 50":""}</div>
        {listError&&<p role="alert" className="notice">{listError}</p>}
        <div className="result-list">{results?.items.map(item=><button key={item.symbol.id} className={"result "+(root===item.symbol.id?"active":"")} onClick={()=>open(item.symbol.id)}><span className="kind">{String(item.symbol.attributes.framework??item.symbol.kind)}</span><strong>{item.symbol.name}</strong><small>{item.source.relativePath}:{item.symbol.span.start.line}</small></button>)}
          {!listBusy&&!results?.items.length&&<p className="muted empty-list">No entries found. Search for a function or file.</p>}</div>
      </aside>
      <main className="main">
        <div className="toolbar"><div><div className="section-label">GRAPH EXPLORER</div><h1>{flow?name(flow.nodes.find(n=>n.id===flow.roots[0])??flow.nodes[0]!):"Select a starting point"}</h1></div><div className="filters">
          <label>Mode<select value={mode} onChange={e=>setMode(e.target.value as QueryMode)}><option value="calls">Calls</option><option value="dependencies">Dependencies</option><option value="integrations">Integrations</option></select></label>
          <label>Direction<select value={direction} onChange={e=>setDirection(e.target.value as Direction)}><option value="out">Outgoing</option><option value="in">Incoming</option><option value="both">Both</option></select></label>
          <label>Depth<select value={depth} onChange={e=>setDepth(Number(e.target.value))}>{[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n}</option>)}</select></label></div></div>
        <div className="canvas" ref={canvasRef} aria-busy={busy}>
          {busy&&<span className="canvas-notice">Updating graph…</span>}{flowError&&<span className="canvas-notice error" role="alert">{flowError}</span>}
          {display&&flow?<ReactFlow key={flow.roots.join(",")+flow.mode+flow.direction+flow.depth} nodes={display.nodes} edges={display.edges} onNodeClick={(_,n)=>setSelected(n.id)} viewport={viewport} onViewportChange={setViewport} minZoom={0.05} maxZoom={2.5} nodesDraggable={false} nodesConnectable={false} elementsSelectable className={theme}><Background gap={22}/><Controls showInteractive={false}/><MiniMap pannable zoomable style={{width:140,height:88}}/></ReactFlow>:<div className="empty-canvas"><span>⌘</span><h2>Explore your code</h2><p>Choose an entry or search for a symbol to build a bounded flow.</p></div>}
        </div>
        <div className="graph-footer"><span>{flow?flow.nodes.length+" nodes · "+flow.edges.length+" edges":"No graph selected"}</span><span>{flow?.truncated?"Truncated: "+flow.truncationReason:"Static analysis · not a runtime trace"}</span></div>
        <details className="node-list"><summary>Text alternative — graph nodes</summary>{flow?.nodes.map(n=><button key={n.id} onClick={()=>setSelected(n.id)}>{name(n)} · {n.source?.relativePath??"Boundary"}</button>)}</details>
      </main>
      <aside className="inspector" aria-label="Inspector"><div className="section-label">INSPECTOR</div>{detail?<><span className="kind">{"kind" in detail.node?detail.node.kind:"file"}</span><h2>{name(detail)}</h2><p className="path-text">{detail.source?.relativePath??"External or unresolved boundary"}{"span" in detail.node&&detail.node.span?":"+detail.node.span.start.line:""}</p>
        {"name" in detail.node&&<button className="primary" onClick={()=>open(detail.id)}>Explore from here</button>}
        {"reason" in detail.node&&<p className="notice">{detail.node.reason}</p>}
        <div className="section-label separated">RELATIONS · {related.length}</div><div className="relation-list">{related.map(e=><div key={e.id} className="relation"><strong>{e.kind}</strong><span className="kind">{e.resolution}</span><small>{name(flow!.nodes.find(n=>n.id===(e.fromId===detail.id?e.toId:e.fromId))!)}</small></div>)}</div>
        </>:<p className="muted">Select a node to inspect its context.</p>}</aside>
    </div>
    <footer className="bottom"><span><i className="local-dot"/> Local only · no telemetry</span><span>{workspace.snapshot.coverage.parsed}/{workspace.snapshot.coverage.eligible} files parsed · {workspace.counts.symbols} symbols · {workspace.counts.entries} entries</span></footer>
  </div>;
}
createRoot(document.getElementById("root")!).render(<App/>);
