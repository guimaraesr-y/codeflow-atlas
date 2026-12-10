import ELK from "elkjs/lib/elk.bundled.js";
export type Point={x:number;y:number};
export type LayoutRequest={direction:"RIGHT"|"DOWN";nodes:string[];edges:{id:string;source:string;target:string}[]};
export type LayoutResponse={positions:Record<string,Point>}|{error:string};
const elk=new ELK();
self.onmessage=async(e:MessageEvent<LayoutRequest>)=>{
  try{
    const {nodes,edges,direction}=e.data,ids=new Set(nodes);
    if((direction!=="RIGHT"&&direction!=="DOWN")||nodes.length>200||edges.length>500||ids.size!==nodes.length||edges.some(e=>!ids.has(e.source)||!ids.has(e.target)))throw new Error("Layout budget");
    const graph=await elk.layout({id:"root",layoutOptions:{"elk.algorithm":"layered","elk.direction":direction,"elk.layered.spacing.nodeNodeBetweenLayers":"120","elk.spacing.nodeNode":"45","elk.edgeRouting":"ORTHOGONAL"},
      children:nodes.map(id=>({id,width:230,height:86})),edges:edges.map(e=>({id:e.id,sources:[e.source],targets:[e.target]}))});
    const positions=Object.fromEntries((graph.children??[]).map(n=>[n.id,{x:n.x??0,y:n.y??0}]));
    self.postMessage({positions} satisfies LayoutResponse);
  }catch{self.postMessage({error:"Automatic layout unavailable"} satisfies LayoutResponse);}
};
