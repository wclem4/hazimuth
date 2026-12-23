// This module runs in a dedicated worker where possible. On older WebViews
// the same painter runs on the page with ordinary, detached canvases.
const asset=name=>new URL(name+new URL(import.meta.url).search,import.meta.url);
const [geo,draw,{Atlas,tileWindow},airfields]=await Promise.all(
  ["model.js","draw.js","atlas.js","airports.js"].map(n=>import(asset(n).href))
);
const background=typeof WorkerGlobalScope!=="undefined" && globalThis instanceof WorkerGlobalScope;
const offscreen=globalThis.OffscreenCanvas && OffscreenCanvas.prototype.transferToImageBitmap;
const canvas=()=>offscreen?new OffscreenCanvas(1,1):document.createElement("canvas");
const deliver=layer=>offscreen?layer.transferToImageBitmap():layer;
const sameView=(a,b)=>a && ["width","height","scale","x","y","ratio"].every(k=>a[k]===b[k]);

class Painter {
  constructor(send) {
    this.send=send;
    this.data=new Map();
    this.airRevision=0;
    this.loading=new Map();
    this.retry=new Map();
    this.base=canvas();
    this.labels=canvas();
    this.changed=()=>this.schedule();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer=null;
    this.target=this.last=null;
    this.atlas?.stop();
    for (const job of this.loading.values()) job.abort();
    this.loading.clear();
  }

  schedule(target) {
    if (target) this.target=target;
    if (!this.target || this.timer!=null) return;
    this.timer=setTimeout(()=>{
      this.timer=null;
      try { this.paint(this.target); }
      catch { this.send({error:true}); }
    },0);
  }

  read(name) {
    if (this.data.has(name)) return this.data.get(name);
    if (!this.loading.has(name) && !(this.retry.get(name)>Date.now())) this.load(name);
  }

  async load(name) {
    const job=new AbortController();
    const timeout=setTimeout(()=>job.abort(),15000);
    this.loading.set(name,job);
    try {
      const response=await fetch(asset(name),{mode:"same-origin",cache:"force-cache",signal:job.signal});
      if (!response.ok) throw Error("Missing map file");
      const data=name.endsWith(".bin") ?
        await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json() :
        await response.json();
      if (this.loading.get(name)!==job) return;
      let value=data;
      if (name==="atlas/index.json") this.atlas=new Atlas(data,geo,asset,this.changed);
      else if (name.startsWith("airports/")) {
        value=name==="airports/index.bin" ?
          {major:airfields.prepare(data.airports,geo.world),regions:new Set(data.regions)} :
          airfields.prepare(data,geo.world);
        this.airRevision++;
      } else if (name==="atlas/labels/cities.bin")
        value={towns:data.towns.map(([x,y,label])=>[...geo.world(x,y),label]),regions:new Set(data.regions)};
      else if (name.endsWith(".bin")) value=draw.preparePlaces(data,geo.world);
      this.data.set(name,value);
      this.retry.delete(name);
    } catch {
      if (this.loading.get(name)===job) this.retry.set(name,Date.now()+60000);
    } finally {
      clearTimeout(timeout);
      if (this.loading.get(name)===job) {
        this.loading.delete(name);
        this.schedule();
      }
    }
  }

  // The detailed atlas already contains roads and coastlines. Load the
  // overview only when the view extends beyond its coverage.
  overview(detail) {
    if (this.full || (!detail && this.national)) return this.full || this.national;
    const us=this.read("national-map.json");
    const local=detail && this.read("detail-map.json");
    if (us && local) {
      this.full=draw.prepare([us,local],geo.world);
      this.national=null;
      this.data.delete("detail-map.json");
      this.data.delete("national-map.json");
    } else if (us && !this.national) {
      this.national=draw.prepare([us,{places:{}}],geo.world);
    }
    return this.full || this.national;
  }

  localLabels(view) {
    const cities=this.read("atlas/labels/cities.bin"), places=[];
    if (cities && view.scale>=2.75) {
      const [w,n]=geo.coordinates(...view.location(0,0));
      const [e,s]=geo.coordinates(...view.location(view.width,view.height));
      for (let i=Math.floor(w/10);i<=Math.floor(e/10);i++) {
        for (let j=Math.floor(s/10);j<=Math.floor(n/10);j++) {
          const key=i+"_"+j;
          if (cities.regions.has(key)) places.push(...(this.read("atlas/labels/"+key+".bin") || []));
        }
      }
    }
    return {towns:cities?.towns || [],places};
  }

  airportPacks(view) {
    const index=this.read("airports/index.bin");
    if (!index) return [];
    const packs=[index.major];
    if (view.scale>=5) {
      const [w,n]=geo.coordinates(...view.location(0,0));
      const [e,s]=geo.coordinates(...view.location(view.width,view.height));
      for (let i=Math.floor(w/10);i<=Math.floor(e/10);i++) {
        for (let j=Math.floor(s/10);j<=Math.floor(n/10);j++) {
          const key=i+"_"+j;
          if (!index.regions.has(key)) continue;
          const pack=this.read("airports/"+key+".bin");
          if (pack) packs.push(pack);
        }
      }
    }
    return packs;
  }

  paint({view:params,symbols,seq,airports}) {
    const view=Object.assign(new geo.Viewport(),params);
    let box=geo.buffered(view), bounds=tileWindow(box,geo);
    const visibleBounds=tileWindow(view,geo);
    if (visibleBounds && bounds?.zoom!==visibleBounds.zoom) {
      box=view;
      bounds=visibleBounds;
    }
    if (!visibleBounds || typeof DecompressionStream==="undefined") bounds=null;
    const local=bounds ? this.localLabels(box) : null;
    if (bounds && !this.atlas) {
      this.read("atlas/index.json");
      if (this.loading.has("atlas/index.json")) return;
    }
    const margin=Object.assign(new geo.Viewport(),view,{width:view.width*1.16,height:view.height*1.16});
    const nearby=tileWindow(margin,geo);
    const request=bounds && nearby?.zoom===bounds.zoom ? nearby : visibleBounds;
    const tiles=this.atlas?.select(box,bounds,request) || [];
    const pending=this.atlas?.pending.size;
    if (bounds && pending && !tiles.length) return;
    const count=visibleBounds?(visibleBounds.right-visibleBounds.left+1)*
      (visibleBounds.bottom-visibleBounds.top+1):0;
    const visible=tiles.filter(tile=>Math.abs((tile.left+tile.right)/2-view.x)*2 <
      view.width/view.scale+tile.right-tile.left && Math.abs((tile.top+tile.bottom)/2-view.y)*2 <
      view.height/view.scale+tile.bottom-tile.top);
    if (pending && visible.length<count && this.last) return;
    const incomplete=!bounds || (!pending && visible.length<count);
    const overview=incomplete ? this.overview(view.scale>=2.75) : null;
    if (!tiles.length && !overview) {
      if (!this.loading.size) this.send({unavailable:true,seq});
      return;
    }
    const map=overview || local;
    const packs=airports && typeof DecompressionStream!=="undefined"?this.airportPacks(box):[];
    box.ratio=Math.min(view.ratio,Math.max(1,Math.sqrt(2400000/(box.width*box.height))));
    const last=this.last;
    const baseChanged=!sameView(last?.box,box) || last.overview!==overview ||
      last.tiles.length!==tiles.length || tiles.some((tile,i)=>last.tiles[i]!==tile);
    if (!baseChanged && seq===last.seq && this.airRevision===last.airRevision && map.towns===last.towns && map.places.length===last.count) return;
    // Limit memory even on high density and large displays.
    if (baseChanged) draw.base(this.base,map,box,tiles);
    const markers=draw.labels(this.labels,map,box,symbols,tiles,(ctx,used,fits)=>airfields.paint(ctx,packs,box,used,fits));
    const base=baseChanged?deliver(this.base):null, labels=deliver(this.labels);
    this.last={box,tiles,overview,towns:map.towns,count:map.places.length,seq,airRevision:this.airRevision};
    this.send({seq,box,base,labels,markers},base?[base,labels]:[labels]);
  }
}

if (background) {
  const painter=new Painter((msg,transfer)=>postMessage(msg,transfer));
  globalThis.onmessage=async ({data,ports})=>{
    if (!ports.length) {
      if (data) painter.schedule(data);
      else painter.stop();
      return;
    }
    // Decode the density raster and trace its connected regions off the
    // input thread. Transfer the bitmap back for the original NOAA layer.
    let image;
    try {
      image=await createImageBitmap(data.blob);
      if (image.width!==data.width || image.height!==data.height) throw Error("Invalid scan dimensions");
      const density=draw.readDensity(image);
      ports[0].postMessage({image,density},[image,...density.areas.map(a=>a.points.buffer)]);
    } catch {
      image?.close();
      ports[0].postMessage(null);
    } finally { ports[0].close(); }
  };
  postMessage({ready:true});
}

export class MapLayer {
  constructor(receive) {
    this.receive=receive;
    this.seq=this.minimum=0;
    if (globalThis.Worker && offscreen) {
      try {
        const worker=this.worker=new Worker(import.meta.url,{type:"module",name:"HAzimuth map"});
        // A module worker can receive messages while its imports are still
        // resolving. Send only the latest view once its handler is installed.
        this.watchdog=setTimeout(()=>this.fallback(),5000);
        worker.onmessage=({data})=>{
          if (data.ready) {
            clearTimeout(this.watchdog);
            this.ready=true;
            if (this.target) worker.postMessage(this.target);
          } else if (data.error) this.fallback();
          else this.result(data);
        };
        worker.onerror=e=>{e.preventDefault();this.fallback();};
      } catch {this.fallback();}
    } else this.fallback();
  }

  density(blob,{width,height},signal) {
    if (!this.worker || !this.ready || signal.aborted) return null;
    const {port1,port2}=new MessageChannel();
    return new Promise(resolve=>{
      const done=result=>{
        clearTimeout(timeout);
        signal.removeEventListener("abort",cancel);
        port1.close();
        resolve(result);
      };
      const cancel=()=>done(null);
      const timeout=setTimeout(cancel,1200);
      port1.onmessage=e=>done(e.data);
      signal.addEventListener("abort",cancel,{once:true});
      try { this.worker.postMessage({blob,width,height},[port2]); }
      catch { cancel(); }
    });
  }

  fallback() {
    this.ready=false;
    clearTimeout(this.watchdog);
    this.worker?.terminate();
    this.worker=null;
    this.local=new Painter(data=>this.result(data));
    if (this.target) this.local.schedule(this.target);
  }

  result(data) {
    if (!this.target || (data.seq<this.minimum && !data.error)) {
      data.base?.close?.();
      data.labels?.close?.();
      return;
    }
    this.receive(data);
  }

  update(view,symbols,airports=false) {
    const target=this.target={seq:++this.seq,airports,view:{...view,ratio:Math.min(2,globalThis.devicePixelRatio||1)},
      symbols:symbols.map(({x,y,count})=>({x,y,count}))};
    if (this.local) this.local.schedule(target);
    else if (this.ready) this.worker.postMessage(target);
  }

  stop() {
    this.target=null;
    this.minimum=this.seq+1;
    if (this.ready) this.worker?.postMessage(null);
    this.local?.stop();
  }

  destroy() {
    clearTimeout(this.watchdog);
    this.stop();
    this.worker?.terminate();
  }
}
