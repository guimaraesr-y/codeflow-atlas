import {GraphStore} from "@codeflow/graph-store";
import type {PortableView} from "@codeflow/contracts";
export function persistentViews(root:string,cache:string){
  function withStore<T>(fn:(store:GraphStore)=>T):T{
    const store=new GraphStore(root,cache);try{return fn(store);}finally{store.close();}
  }
  return {list:()=>withStore(s=>s.listViews()),save:(view:PortableView)=>withStore(s=>s.saveView(view)),delete:(id:string)=>withStore(s=>s.deleteView(id))};
}
