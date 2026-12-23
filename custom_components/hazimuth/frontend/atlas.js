// The detailed and multi-state maps are grouped into small same-origin files.
// Project only visible paths, keeping the overview in place until data arrives.
const extent=4096;
const signed=n=>(n>>>1)^-(n&1);

export function tileWindow(view,geo) {
  if (view.scale<.62) return null;
  const [w,n]=geo.coordinates(...view.location(0,0));
  const [e,s]=geo.coordinates(...view.location(view.width,view.height));
  for (const zoom of [10,7]) {
    if (zoom===10 && view.scale<2.75) continue;
    const side=2**zoom;
    const col=lon=>Math.floor((180+lon)*side/360);
    const row=lat=>Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*side/2);
    const left=col(w), top=row(n), right=col(e), bottom=row(s);
    // Limit CPU and memory use on large screens and at high latitudes.
    if ((right-left+1)*(bottom-top+1) <= (zoom===10 ? 160:70)) {
      return {left,top,right,bottom,zoom,group:zoom===10?8:4};
    }
  }
  return null;
}

export function prepareTile(x,y,data,geo,zoom) {
  const side=2**zoom;
  const lon=x=>x*360/side-180;
  const lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/side)))*180/Math.PI;
  // Longitude is linear. For latitude the same integer tile row is often
  // used by hundreds of vertices, so project each occupied row once.
  const [left,top]=geo.world(lon(x),lat(y));
  const [right,bottom]=geo.world(lon(x+1),lat(y+1));
  const step=(right-left)/extent;
  const rows=new Float64Array(extent+1);
  const projectY=v=>{
    if (v<0 || v>extent) return geo.world(0,lat(y+v/extent))[1];
    return rows[v] ||= geo.world(0,lat(y+v/extent))[1];
  };
  const paths={};
  const labels=items=>(items||[]).map(([u,v,name,zoom])=>[left+u*step,projectY(v),name,zoom]);
  for (const [layer,features] of Object.entries(data)) {
    if (layer==="waterNames" || layer==="towns") continue;
    const p=paths[layer]=new Path2D();
    for (const stream of features) {
      // Mapbox vector tile commands are delta-encoded per feature, including
      // the move to the first vertex of an island inside a lake.
      let u=0,v=0,i=0;
      while (i<stream.length) {
        const command=stream[i++], op=command&7, count=command>>>3;
        if (op===7) {p.closePath(); continue;}
        if ((op!==1 && op!==2) || i+2*count>stream.length) throw Error("Invalid map geometry");
        for (let j=0;j<count;j++) {
          u+=signed(stream[i++]);
          v+=signed(stream[i++]);
          const a=left+u*step, b=projectY(v);
          if (op===1) p.moveTo(a,b);
          else p.lineTo(a,b);
        }
      }
    }
  }
  return {left,top,right,bottom,paths,towns:labels(data.towns),waterNames:labels(data.waterNames)};
}

export class Atlas {
  constructor(index,geo,asset,redraw) {
    this.index=new Set(index);
    this.geo=geo;
    this.asset=asset;
    this.redraw=redraw;
    this.cache=new Map();
    this.pending=new Map();
    this.retry=new Map();
  }

  stop() {
    for (const job of this.pending.values()) job.abort();
    this.pending.clear();
  }

  select(view,bounds=tileWindow(view,this.geo),request=bounds) {
    if (!bounds) {this.stop(); return [];}
    const {left,top,right,bottom,zoom,group}=bounds;
    const want=new Set(), visible=[];
    for (let a=Math.floor(left/group);a<=Math.floor(right/group);a++) {
      for (let b=Math.floor(top/group);b<=Math.floor(bottom/group);b++) {
        const key=(zoom===7?"wide_":"")+a+"_"+b;
        if (!this.index.has(key)) continue;
        const block=this.cache.get(key);
        // Draw extra tiles already available in the block, but don't fetch
        // neighboring blocks only to fill the outer margin of the canvas.
        if (!block && (a*group>request.right || (a+1)*group<=request.left ||
                       b*group>request.bottom || (b+1)*group<=request.top)) continue;
        want.add(key);
        if (!block) continue;
        this.cache.delete(key);
        this.cache.set(key,block);
        for (const row of block) {
          const [x,y,data]=row;
          if (x<left || x>right || y<top || y>bottom) continue;
          row[3] ??= prepareTile(x,y,data,this.geo,zoom);
          row[2]=null;
          visible.push(row[3]);
        }
      }
    }
    for (const [key,job] of this.pending) {
      if (!want.has(key)) {job.abort();this.pending.delete(key);}
    }
    for (const key of this.cache.keys()) {
      if (this.cache.size<=5) break;
      if (!want.has(key)) this.cache.delete(key);
    }
    const missing=[...want].filter(k=>!this.cache.has(k) && !this.pending.has(k) && !(this.retry.get(k)>Date.now()));
    for (const key of missing.slice(0,Math.max(0,4-this.pending.size))) this.load(key);
    return visible;
  }

  async load(key) {
    const job=new AbortController();
    this.pending.set(key,job);
    const timeout=setTimeout(()=>job.abort(),20000);
    try {
      const r=await fetch(this.asset("atlas/"+key+".bin"), {mode:"same-origin",cache:"force-cache",signal:job.signal});
      if (!r.ok) throw Error("Map detail unavailable");
      const raw=r.body.pipeThrough(new DecompressionStream("gzip"));
      const rows=await new Response(raw).json();
      if (this.pending.get(key)===job) this.cache.set(key,rows);
    } catch {
      if (this.pending.get(key)===job) this.retry.set(key,Date.now()+60000);
    } finally {
      clearTimeout(timeout);
      if (this.pending.get(key)===job) {
        this.pending.delete(key);
        this.redraw();
      }
    }
  }
}
