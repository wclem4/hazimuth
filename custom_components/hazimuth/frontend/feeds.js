const {zoneReferences}=await import(new URL("zones.js"+new URL(import.meta.url).search,import.meta.url));
// Fixed endpoints only. Never send HA tokens, dashboard URLs, or zone coordinates.
const feeds = {
  weather: ["https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows", "conus_bref_qcd"],
  lightning: ["https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows", "ldn_lightning_strike_density"]
};

async function read(url, signal, format, cache="default") {
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
  signal.addEventListener("abort", abort, {once:true});
  const timer = setTimeout(abort, 14000);
  try {
    const response = await fetch(url, {credentials:"omit", referrerPolicy:"no-referrer",
      signal:stop.signal, redirect:"error", cache});
    if (!response.ok) throw Error("Feed unavailable");
    return await response[format]();
  } finally {
    signal.removeEventListener("abort", abort);
    clearTimeout(timer);
  }
}

export async function warnings(signal) {
  const doc=await read("https://api.weather.gov/alerts/active?"+
    "status=actual&message_type=alert,update",signal,"json");
  if (!Array.isArray(doc.features)) throw Error("Invalid warnings");
  const features=doc.features.filter(f=>/ (Watch|Warning)$/.test(f.properties?.event));
  for (const f of features) if (!f.geometry) f.properties.zoneRefs=zoneReferences(f.properties);
  return {features};
}

function wms(layer, request, args = {}) {
  const url = new URL(feeds[layer][0]);
  url.search = new URLSearchParams({service:"WMS", version:"1.3.0", request, ...args});
  return url;
}

// Switching HA tabs can recreate the card. Reuse only public scan metadata
// and compressed, timestamped weather images, never a user's settings.
const recentTimes=new Map();
export async function scanTimes(layer, signal) {
  const previous=recentTimes.get(layer);
  if (previous && Date.now()-previous.checked<20000) return previous.times;
  const xml = await read(wms(layer,"GetCapabilities"), signal, "text");
  const doc = new DOMParser().parseFromString(xml,"application/xml");
  const dimension = [...doc.getElementsByTagNameNS("*","Dimension")]
    .find(node => node.getAttribute("name")==="time");
  const now = Date.now();
  const times = (dimension?.textContent || "").split(",").map(s=>Date.parse(s.trim()))
    .filter(t=>t >= now-3*3600000 && t <= now+60000).sort((a,b)=>a-b);
  if (!times.length) throw Error("No recent scans");
  recentTimes.set(layer,{times,checked:now});
  return times;
}

const quarter=15*60000;
export function forecastSteps(now) {
  const start=Math.floor(now/quarter)*quarter;
  return Array.from({length:12},(_,i)=>start+(i+1)*quarter);
}

let direct;
const noaa=()=>direct??=import(new URL("noaa.js"+new URL(import.meta.url).search,import.meta.url));
export async function directForecast(signal,now,minimum) {
  if (typeof Worker==="undefined") throw Error("No background renderer");
  return (await noaa()).latestRun(now,forecastSteps(now),signal,minimum);
}

export function forecastTimes(meta,now) {
  const run=Date.parse(meta.model_init_utc);
  if (!Number.isFinite(run) || run%3600000 || run>now || now-run>5*3600000 ||
      meta.forecast_minute!==1080 || Date.parse(meta.model_forecast_utc)!==run+1080*60000)
    throw Error("No recent HRRR run");
  return {run,times:forecastSteps(now)};
}

export async function forecast(signal,now=Date.now()) {
  const meta=await read("https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_1080.json",signal,"json","no-store");
  return forecastTimes(meta,now);
}

// The archive path pins every frame to one model run, including over midnight.
// A full U.S. raster keeps view and home coordinates private.
export function forecastURL(time,run) {
  const minutes=(time-run)/60000;
  if (!(minutes>=0 && minutes<=1080 && minutes%15===0)) throw Error("Invalid HRRR time");
  const iso=new Date(run).toISOString();
  const path=iso.slice(0,10).replaceAll("-","/")+"/GIS/hrrr/"+iso.slice(11,13);
  return "https://iem.weather.im/archive/data/"+path+"/refd_"+String(minutes).padStart(4,"0")+".png";
}

// NOAA RIDGE II CONUS BREF_QCD RGB stops every 5 dBZ from -35 through 75.
// Checked against co-timed MRMS MergedBaseReflectivityQC grids. Keep live
// and replay pixels untouched, and use this same scale for the HRRR indices.
const radarColors=[
  0x6a38c2,0x846e90,0x8d8180,0x969153,0xb2b283,0xd2d4b4,0xb0b6b4,
  0x949bb5,0x6376a8,0x435e9f,0x5eadcf,0x52d6a2,0x0ed614,0x0b880f,
  0x095e09,0xffe200,0xffb100,0xff0000,0xb10000,0xffffff,0xff75ff,
  0xac00fc,0x5800d2
];

// Show the common 0–70 dBZ range in the small Light to Heavy legend.
export const radarLegend="linear-gradient(to right,"+
  radarColors.slice(7,22).map(c=>"#"+c.toString(16).padStart(6,"0")).join(",")+")";

// PNG chunks store the CRC of the type and data, excluding the length.
function pngChunk(type,data) {
  const chunk=new Uint8Array(12+data.length);
  const view=new DataView(chunk.buffer);
  view.setUint32(0,data.length);
  chunk.set(new TextEncoder().encode(type),4);
  chunk.set(data,8);
  let crc=0xffffffff;
  for (const byte of chunk.subarray(4,-4)) {
    crc^=byte;
    for (let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  view.setUint32(chunk.length-4,~crc);
  return chunk;
}

function forecastPalette() {
  // IEM REFD uses the N0Q index scale. Zero is missing. Index 1 is
  // -32 dBZ, followed by half-dBZ steps. Saturate at the top of the key.
  // https://mesonet.agron.iastate.edu/GIS/rasters.php?rid=2
  const rgb=new Uint8Array(256*3);
  for (let i=1;i<256;i++) {
    const dbz=(i-65)/2;
    const step=(Math.min(dbz,75)+35)*2;
    const lo=Math.floor(step/10), hi=Math.ceil(step/10), weight=step%10;
    for (let c=0;c<3;c++) {
      const shift=16-8*c;
      const a=(radarColors[lo]>>>shift)&255, b=(radarColors[hi]>>>shift)&255;
      rgb[3*i+c]=Math.round((a*(10-weight)+b*weight)/10);
    }
  }
  // NOAA rounds the blue channel down at this half-step.
  rgb[3*(65+2*16.5)+2]=0xc1;
  return pngChunk("PLTE",rgb);
}

const livePalette=forecastPalette();
const noEcho=pngChunk("tRNS",Uint8Array.of(0));

// Replace only the two small palette chunks. All compressed image data,
// including spatial detail and the locations of weak returns, stay intact.
export async function transparentForecast(blob) {
  const header=new Uint8Array(await blob.slice(0,2048).arrayBuffer());
  const view=new DataView(header.buffer);
  if (header.length<64 || view.getUint32(0)!==0x89504e47 || view.getUint32(4)!==0x0d0a1a0a ||
      view.getUint32(8)!==13 || view.getUint32(12)!==0x49484452 || header[24]!==8 || header[25]!==3)
    throw Error("Unexpected HRRR image");
  let start=0, end=0, alpha=0, after=0;
  for (let i=33;i+8<=header.length;) {
    const length=view.getUint32(i), type=String.fromCharCode(...header.subarray(i+4,i+8));
    const next=i+12+length;
    if (next>blob.size) break;
    if (type==="PLTE") {
      if (start || length!==768 || header[i+8] || header[i+9] || header[i+10]) break;
      start=i; end=next;
    } else if (type==="tRNS") {
      if (!start || alpha || length<1 || length>256) break;
      alpha=i; after=next;
    } else if (type==="IDAT") {
      if (!start) break;
      const tail=alpha?[blob.slice(end,alpha),blob.slice(after)]:[blob.slice(end)];
      return new Blob([blob.slice(0,start),livePalette,noEcho,...tail],{type:"image/png"});
    }
    i=next;
  }
  throw Error("Unknown forecast palette");
}

const imageKey=(layer,time,grid)=>layer+grid.name+time;

const scans=new Map();
const maxBytes=24*1024*1024;
// The byte limit also bounds wide, exceptionally busy weather loops.
export class Images {
  constructor(cache=scans) {
    this.cache=cache;
    this.ahead=new Map();
  }

  async raster(layer,time,grid,signal) {
    const {width,height,box}=grid;
    const url=grid.run?forecastURL(time,grid.run):wms(layer,"GetMap",{crs:"EPSG:4326",layers:feeds[layer][1],
      width,height,bbox:box.join(","),format:"image/png",
      styles:"",transparent:"true",time:new Date(time).toISOString()});
    const blob=await read(url,signal,"blob");
    if (signal.aborted || blob.type!=="image/png" || blob.size>3500000) throw Error("Invalid scan");
    return grid.run?transparentForecast(blob):blob;
  }

  async download(layer,time,grid,signal) {
    const blob=grid.fields ? await (await noaa()).downloadField(grid.fields.get(time),signal) :
      await this.raster(layer,time,grid,signal);
    if (signal.aborted) throw new DOMException("Cancelled","AbortError");
    this.cache.set(imageKey(layer,time,grid),blob);
    let bytes=0;
    for (const item of this.cache.values()) bytes+=item.size;
    for (const [key,item] of this.cache) {
      if (this.cache.size<=40 && bytes<=maxBytes) break;
      this.cache.delete(key);
      bytes-=item.size;
    }
    return blob;
  }

  // Called on each advance and cleared on pause, seek, or leaving the card.
  preload(grid,scans=[]) {
    const wanted=new Map(scans.map(([layer,time])=>[imageKey(layer,time,grid),[layer,time]]));
    for (const [key,job] of this.ahead) {
      if (wanted.has(key)) continue;
      job.abort();
      this.ahead.delete(key);
    }
    for (const [key,[layer,time]] of wanted) {
      if (this.cache.has(key) || this.ahead.has(key)) continue;
      const job=new AbortController();
      this.ahead.set(key,job);
      // A speculative failure can be retried when the frame is requested.
      job.promise=this.download(layer,time,grid,job.signal).catch(()=>null).finally(()=>{
        if (this.ahead.get(key)===job) this.ahead.delete(key);
      });
    }
  }

  async get(layer,time,grid,signal,decode) {
    const key=imageKey(layer,time,grid);
    const job=this.ahead.get(key);
    if (job) {
      // Transfer a pending download to the visible frame before moving
      // the preload window, so a slow connection never fetches it twice.
      this.ahead.delete(key);
      const abort=()=>job.abort();
      signal.addEventListener("abort",abort,{once:true});
      try {await job.promise;} finally {signal.removeEventListener("abort",abort);}
    }
    if (signal.aborted) throw new DOMException("Cancelled","AbortError");
    const blob=this.cache.get(key) ?? await this.download(layer,time,grid,signal);
    this.cache.delete(key);
    this.cache.set(key,blob);
    let image,density;
    try {
      if (grid.fields) {
        const {Renderer}=await noaa();
        this.renderer??=new Renderer();
        image=await this.renderer.render(blob,grid,time,livePalette.subarray(8,-4),signal);
      } else {
        const prepared=await decode?.(blob,grid,signal);
        if (prepared) ({image,density}=prepared);
        else if (signal.aborted) throw new DOMException("Cancelled","AbortError");
        else image=await createImageBitmap(blob);
      }
      if (image.width!==grid.width || image.height!==grid.height) throw Error("Invalid scan size");
    } catch (err) {
      if (!signal.aborted) this.cache.delete(key);
      image?.close();
      throw err;
    }
    if (signal.aborted) {
      image.close();
      throw new DOMException("Cancelled","AbortError");
    }
    return {image,time,grid,density};
  }
}
