// Use the bulletin's CAP severity independently of the event name and
// watch/warning status. Never infer a severity from a missing field.
export const severityColors=new Map([
  ["Extreme","#ff627a"], ["Severe","#ffa451"], ["Moderate","#ffe16f"],
  ["Minor","#81d4ff"], ["Unknown","#c6cfdc"]
]);

// Material Design icons come from Home Assistant, including on mobile.
const symbols=[
  [/Tornado/,"weather-tornado"],
  [/Flood Watch/,"waves"],
  [/Flood Warning/,"home-flood"],
  [/Thunderstorm/,"weather-lightning-rainy"],
  [/Wind|Gale/,"weather-windy"],
  [/Hurricane|Typhoon|Tropical Storm/,"weather-hurricane"],
  [/Surge|Tsunami|Surf|Seas/,"waves"],
  [/Marine|^Storm /,"ferry"],
  [/Ice Storm|Freezing Spray/,"snowflake-melt"],
  [/Blizzard|Snow|Winter/,"weather-snowy-heavy"],
  [/Cold|Freeze/,"thermometer-low"],
  [/Heat/,"thermometer-high"],
  [/Red Flag|Fire/,"fire"],
  [/Dust/,"weather-dust"],
  [/Avalanche/,"image-filter-hdr"],
  [/Ashfall|Volcano/,"volcano"],
  [/Earthquake/,"pulse"],
  [/Nuclear|Radiological/,"radioactive"],
  [/Hazardous Materials/,"biohazard"],
  [/Law Enforcement/,"shield-star"],
  [/Shelter In Place/,"home-alert"],
  [/Civil Danger/,"alert-octagon"]
];

export function iconFor(event) {
  return symbols.find(([pattern])=>pattern.test(event))?.[1] ?? "alert";
}

// Warnings get space before watches. Within each group the strongest
// hazards get first pick and are painted last, above the other outlines.
export function styleWarnings(warnings) {
  const levels=[...severityColors.keys()];
  for (const w of warnings) {
    if (!severityColors.has(w.severity)) w.severity="Unknown";
    w.color=severityColors.get(w.severity);
    w.icon=iconFor(w.event);
  }
  return warnings.sort((a,b)=>Number(a.watch)-Number(b.watch) ||
    levels.indexOf(a.severity)-levels.indexOf(b.severity));
}

// Sample the visible outline at six CSS pixels per cell. Scan the same
// outside edges as the map, so joined counties share a label and holes stay
// empty. Work is bounded by the visible area even for statewide watches.
const step=6;
function coverage(edges,view,left,top,cols,rows) {
  const crossings=Array.from({length:rows},()=>[]);
  const [x0,y0]=view.location(left+step/2,top+step/2);
  const scale=view.scale/step;
  for (const line of edges) for (let i=1;i<line.length;i++) {
    const a=line[i-1], b=line[i];
    const ay=(a[1]-y0)*scale, by=(b[1]-y0)*scale;
    const start=Math.max(0,Math.ceil(Math.min(ay,by)));
    const end=Math.min(rows,Math.ceil(Math.max(ay,by)));
    if (start>=end) continue;
    const x=(a[0]-x0)*scale, slope=(b[0]-a[0])/(b[1]-a[1]);
    for (let j=start;j<end;j++) crossings[j].push(x+(j-ay)*slope);
  }
  const cells=new Uint8Array(cols*rows);
  for (let j=0;j<rows;j++) {
    const xs=crossings[j].sort((a,b)=>a-b);
    for (let i=1;i<xs.length;i+=2) {
      const start=Math.max(0,Math.ceil(xs[i-1])), end=Math.min(cols,Math.ceil(xs[i]));
      if (start<end) cells.fill(1,j*cols+start,j*cols+end);
    }
  }
  return cells;
}

// Keep blocked space in the connected area, but exclude it from label
// placement. This prevents a home pin or another badge from splitting it.
function clearance(cells,left,top,cols,rows,blocked) {
  const free=new Uint16Array(cells);
  for (const [l,t,r,b] of blocked) {
    const start=Math.max(0,Math.floor((l-left)/step)), end=Math.min(cols,Math.ceil((r-left)/step));
    if (start>=end) continue;
    for (let y=Math.max(0,Math.floor((t-top)/step));y<Math.min(rows,(b-top)/step);y++)
      free.fill(0,y*cols+start,y*cols+end);
  }
  // Horizontal clearance to the closer edge, in each direction.
  for (let row=0;row<free.length;row+=cols) {
    for (let i=row+1;i<row+cols;i++) if (free[i]) free[i]+=free[i-1];
    for (let i=row+cols-2;i>=row;i--) if (free[i]) free[i]=Math.min(free[i],1+free[i+1]);
  }
  return free;
}

function* islands(cells,cols) {
  const queue=[];
  function visit(i) {
    if (cells[i]===1) { cells[i]=2; queue.push(i); }
  }
  for (let start=0;start<cells.length;start++) {
    if (cells[start]!==1) continue;
    queue.length=0;
    visit(start);
    let sx=0,sy=0;
    for (let j=0;j<queue.length;j++) {
      const i=queue[j], col=i%cols;
      sx+=col; sy+=Math.floor(i/cols);
      if (col) visit(i-1);
      if (col+1<cols) visit(i+1);
      visit(i-cols); visit(i+cols);
    }
    if (queue.length>=9) yield {points:queue,cx:sx/queue.length,cy:sy/queue.length};
  }
}

export function badges(warnings,view,measure,obstacles=[]) {
  const blocked=obstacles.slice(), result=[];
  for (const w of warnings) {
    const [l,t,r,b]=w.bounds;
    const [x0,y0]=view.pixel(l,t), [x1,y1]=view.pixel(r,b);
    const left=Math.max(0,x0), top=Math.max(0,y0);
    const cols=Math.floor((Math.min(view.width,x1)-left)/step);
    const rows=Math.floor((Math.min(view.height,y1)-top)/step);
    if (cols<3 || rows<3) continue;
    const cells=coverage(w.edges,view,left,top,cols,rows);
    const free=clearance(cells,left,top,cols,rows,blocked);
    const width=Math.ceil(measure(w.event))+40;
    for (const {points,cx,cy} of islands(cells,cols)) {
      let best=null;
      for (const i of points) {
        // Prefer a full name, then a regular icon. A three-cell square
        // still fits a small symbol on narrow or partly visible shapes.
        if (i<cols || i>=cells.length-cols || free[i]<2) continue;
        const inner=Math.min(free[i-cols],free[i],free[i+cols]);
        if (inner<2) continue;
        const half=Math.min(inner,free[i-2*cols] || 0,free[i+2*cols] || 0);
        const size=half<3 ? 18 : (2*half-1)*step>=width ? width : 26;
        const x=i%cols,y=Math.floor(i/cols), d=(x-cx)**2+(y-cy)**2;
        if (!best || size>best.size || (size===best.size && d<best.d)) best={x,y,d,size};
      }
      if (!best) continue;
      const x=left+(best.x+.5)*step,y=top+(best.y+.5)*step;
      const half=best.size/2;
      result.push({warning:w,x,y,full:best.size===width,small:best.size===18,half});
      blocked.push([x-half-5,y-18,x+half+5,y+18]);
    }
  }
  return result;
}
