// NWS sends explicit polygons for storm-based alerts, but often only zone
// references for watches. Those URLs are identifiers, never fetch targets.
const asset = path => new URL(path + new URL(import.meta.url).search, import.meta.url);
const geo = await import(asset("model.js").href);

export function zoneReferences(properties) {
  const refs=new Map();
  const add=(type,code)=>{
    if (!/^[A-Z]{2}[CZ]\d{3}$/.test(code)) return;
    const prefix=code.slice(0,2);
    // NWS uses forecast URLs for some marine zones.
    const kind=type==="fire"?"fire":code[2]==="C"?"county":
      type==="offshore"?"offshore":"forecast";
    refs.set(code,kind+"-"+prefix);
  };
  for (const url of properties.affectedZones || []) {
    const match=/\/zones\/([a-z]+)\/([A-Z]{2}[CZ]\d{3})\/?$/.exec(url);
    if (match) add(match[1],match[2]);
  }
  if (!refs.size) {
    const type=/Red Flag|Fire Weather/.test(properties.event)?"fire":"forecast";
    for (const code of properties.geocode?.UGC || []) add(type,code);
  }
  return refs;
}

export function unpackZone(file,code) {
  if (!file.zones[code]) return null;
  file.decoded ??= new Map();
  if (file.decoded.has(code)) return file.decoded.get(code);
  file.lines ??= [];
  const edges=[];
  const rings=file.zones[code].map(refs=>{
    const ring=[];
    for (const id of refs) {
      const index=Math.abs(id)-1;
      if (!file.lines[index]) {
        const xy=file.arcs[index], line=[];
        for (let i=0;i<xy.length;i+=2) line.push(geo.world(xy[i]/10000,xy[i+1]/10000));
        file.lines[index]=line;
      }
      const line=file.lines[index];
      edges.push(line);
      if (id>0) for (let i=0;i<line.length-1;i++) ring.push(line[i]);
      else for (let i=line.length-1;i>0;i--) ring.push(line[i]);
    }
    ring.push(ring[0]);
    return ring;
  });
  const polygon={rings,edges};
  file.decoded.set(code,polygon);
  return polygon;
}

// Load only relevant local boundary packs. Never issue hundreds of zone
// requests to api.weather.gov, even at national zoom.
export class ZoneAtlas {
  constructor(redraw) {
    this.redraw=redraw;
    this.files=new Map();
    this.pending=new Map();
    this.retry=new Map();
  }

  stop() {
    for (const job of this.pending.values()) job.abort();
    this.pending.clear();
    clearTimeout(this.timer);
  }

  async load(name) {
    const job=new AbortController();
    this.pending.set(name,job);
    const timer=setTimeout(()=>job.abort(),14000);
    try {
      const path=name+".bin";
      const response=await fetch(asset("zones/"+path),{mode:"same-origin",cache:"force-cache",signal:job.signal});
      if (!response.ok) throw Error("Missing boundary file");
      const file=await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
      if (this.pending.get(name)!==job) return;
      this.files.set(name,file);
      this.retry.delete(name);
    } catch {
      if (this.pending.get(name)===job) this.retry.set(name,Date.now()+60000);
    } finally {
      clearTimeout(timer);
      if (this.pending.get(name)===job) {
        this.pending.delete(name);
        clearTimeout(this.timer);
        this.timer=setTimeout(this.redraw,35);
      }
    }
  }

  read(name) {
    if (this.files.has(name)) return this.files.get(name);
    if (this.retry.get(name)>Date.now()) this.incomplete=true;
    else if (!this.pending.has(name) && this.pending.size<5) this.load(name);
  }

  lookup(properties,view) {
    const index=this.read("index");
    if (!index) return [];
    const result=[];
    for (const [code,group] of properties.zoneRefs) {
      const prefix=code.slice(0,2);
      const name=[group,"marine-"+prefix,"offshore-"+prefix].find(k=>index[k]?.[code]);
      if (!name) { this.incomplete=true; continue; }
      const [w,s,e,n]=index[name][code];
      const [l,t]=geo.world(w/10,n/10), [r,b]=geo.world(e/10,s/10);
      if (Math.abs(l+r-2*view.x)>r-l+view.width/view.scale ||
          Math.abs(t+b-2*view.y)>b-t+view.height/view.scale) continue;
      const file=this.read(name);
      if (!file) continue;
      const zone=unpackZone(file,code);
      if (zone) result.push(zone);
      else this.incomplete=true;
    }
    return result;
  }
}
