// NOAA Open Data, CONUS sub-hourly simulated reflectivity. Fetch only the
// selected field. The enclosing GRIB files can be hundreds of MB each.
const root="https://noaa-hrrr-bdp-pds.s3.amazonaws.com/";
const hour=3600000, maxField=3500000;
const stamp=run=>new Date(run).toISOString().slice(0,13).replace(/[-T]/g,"");
const prefix=run=>"hrrr."+stamp(run).slice(0,8)+"/conus/hrrr.t"+stamp(run).slice(8)+"z.wrfsubhf";
const file=(run,lead)=>prefix(run)+String(lead).padStart(2,"0")+".grib2";

async function request(path,signal,range) {
  const opts={signal:AbortSignal.any([signal,AbortSignal.timeout(range?8000:4000)]),
    credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",cache:"no-store"};
  if (range) opts.headers={Range:"bytes="+range.start+"-"+(range.end-1)};
  const response=await fetch(root+path,opts);
  const size=Number(response.headers.get("Content-Length"));
  if (range ? response.status!==206 || size!==range.end-range.start :
      response.status!==200 || size>128000) {
    await response.body?.cancel();
    throw Error("Unexpected NOAA response");
  }
  return range?response.blob():response.text();
}

// Both the file and its index must have been published for every needed hour.
// The bucket listing is small, and avoids probing unpublished URLs with 404s.
async function available(run,hours,signal) {
  const xml=await request("?list-type=2&prefix="+prefix(run)+"&max-keys=20",signal);
  const keys=new Set(Array.from(xml.matchAll(/<Key>([^<]+)<\/Key>/g),m=>m[1]));
  return hours.every(h=>keys.has(file(run,h)) && keys.has(file(run,h)+".idx"));
}

export function ranges(index,run,lead) {
  const lines=index.trim().split("\n").map(line=>line.split(":")), fields=new Map();
  for (let i=0;i+1<lines.length;i++) {
    const [,offset,date,name,level,step]=lines[i];
    if (name!=="REFD" || level!=="1000 m above ground" || date!=="d="+stamp(run)) continue;
    const match=/^(\d+) min fcst$/.exec(step);
    if (!match) continue;
    const minutes=Number(match[1]), time=run+minutes*60000;
    const start=Number(offset), end=Number(lines[i+1][1]);
    if (minutes%15 || Math.ceil(minutes/60)!==lead || fields.has(time) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 ||
        end-start<220 || end-start>maxField) throw Error("Invalid HRRR index");
    fields.set(time,{path:file(run,lead),start,end});
  }
  return fields;
}

export async function latestRun(now,times,signal,minimum=0) {
  const current=Math.floor(now/hour)*hour;
  const candidates=[current,current-hour,current-2*hour].filter(run=>run>=minimum);
  const listings=await Promise.allSettled(candidates.map(async run=>{
    const hours=[...new Set(times.map(t=>Math.ceil((t-run)/hour)))];
    if (await available(run,hours,signal)) return {run,hours};
  }));
  signal.throwIfAborted();
  for (const listing of listings) {
    if (!listing.value) continue;
    const {run,hours}=listing.value;
    try {
      const parts=await Promise.all(hours.map(async lead=>
        ranges(await request(file(run,lead)+".idx",signal),run,lead)));
      const fields=new Map(parts.flatMap(part=>[...part]));
      if (times.every(t=>fields.has(t))) return {run,times,fields};
    } catch {
      signal.throwIfAborted();
    }
  }
  return null;
}

export async function downloadField(range,signal) {
  const blob=await request(range.path,signal,range);
  if (blob.size!==range.end-range.start) throw Error("Incomplete HRRR field");
  return blob;
}

// Keep the decoder separate from the map painter. Reuse one idle worker while
// scrubbing, release it on leaving Forecast, and terminate cancelled jobs.
export class Renderer {
  stop() {
    this.idle?.terminate();
    this.idle=null;
  }

  async render(blob,{width,height,box,run},time,palette,signal) {
    const buffer=await blob.arrayBuffer();
    signal.throwIfAborted();
    const worker=this.idle ?? new Worker(new URL("hrrr.js"+new URL(import.meta.url).search,import.meta.url),{type:"module"});
    this.idle=null;
    return new Promise((resolve,reject)=>{
      const clear=()=>{
        clearTimeout(timer);
        signal.removeEventListener("abort",fail);
        worker.onmessage=worker.onerror=worker.onmessageerror=null;
      };
      const fail=()=>{
        clear();
        worker.terminate();
        reject(Error("HRRR rendering failed"));
      };
      const timer=setTimeout(fail,6000);
      signal.addEventListener("abort",fail,{once:true});
      worker.onerror=worker.onmessageerror=fail;
      worker.onmessage=({data})=>{
        if (!data) return fail();
        clear();
        this.stop();
        this.idle=worker;
        resolve(data);
      };
      try {worker.postMessage({buffer,grid:{width,height,box,run},time,palette},[buffer]);}
      catch {fail();}
    });
  }
}
