// Shared by the basemap, aircraft, weather and warning polygons. Distances are statute miles.
const DEG = Math.PI / 180, EARTH = 3958.8;

export function projection({latitude, longitude}) {
  const phi = latitude * DEG, cos = Math.cos(phi), sin = Math.sin(phi);
  return (lon, lat) => {
    const delta = (lon - longitude) * DEG, to = lat * DEG;
    const east = Math.cos(to) * Math.sin(delta);
    const north = cos * Math.sin(to) - sin * Math.cos(to) * Math.cos(delta);
    const dot = sin * Math.sin(to) + cos * Math.cos(to) * Math.cos(delta);
    const norm = Math.hypot(east, north);
    const k = norm ? EARTH * Math.atan2(norm, dot) / norm : 0;
    return [east * k, -north * k];
  };
}

// A fixed equirectangular grid keeps the local vectors and NOAA's EPSG:4326
// images aligned at any pan and zoom. Use great-circle distances for flights.
// The drawing origin is a projection constant. It never selects a feed or a home.
const X_MILES = EARTH*DEG*Math.cos(38*DEG), Y_MILES = EARTH*DEG;
export function world(lon,lat) {
  // Draw both sides of the Aleutian chain together.
  if (lon>=154) lon-=360;
  return [(lon+96)*X_MILES, (38-lat)*Y_MILES];
}
export function coordinates(x,y) {
  return [x/X_MILES-96, 38-y/Y_MILES];
}
// Use fixed EPSG:4326 boxes (latitude first). A request identifies a broad
// region, never an exact viewport, device or home location.
function grid(name,box,width,height) {
  const [south,west,north,east]=box;
  const [left,top]=world(west,north), [right,bottom]=world(east,south);
  return {name,box,width,height,left,top,dx:(right-left)/width,dy:(bottom-top)/height};
}
// IEM's EPSG:4326 world file gives the upper-left pixel CENTER at
// (-126,50), on a 0.02-degree grid. Raster drawing takes its outer edges.
export function forecastGrid(run) {
  return {...grid("hrrr:"+run+":",[23.21,-126.01,50.01,-65.01],3050,1340),run};
}
export const US=grid("conus",[20,-130,55,-60],2048,1024);
const [west,north]=world(-205,80), [east,south]=world(-50,10);
// The national overview is too coarse for a close-up. At 0.01 degrees
// per pixel the mosaic is already at its effective sampling resolution.
// Overlap fixed regions so one request covers the view across state lines.
const regions=[];
for (const span of [10,15]) {
  for (let lat=20; lat+span<=55; lat+=5) {
    for (let lon=-130; lon+span<=-60; lon+=5) {
      const box=[lat,lon,lat+span,lon+span];
      regions.push(grid("radar:"+box.join(",")+":",box,100*span,100*span));
    }
  }
}
const NM_TO_MI=1.15078;
const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));
export class Viewport {
  constructor() {
    this.width=this.height=0;
    this.home=[0,0];
    this.x=this.y=0;
    this.scale=0;
  }

  resize(width,height) {
    this.width=width;
    this.height=height;
    this.min=Math.max(width/(east-west),height/(south-north));
    this.flightMin=Math.hypot(width,height)/(2*250*NM_TO_MI);
    this.max=Math.max(80,this.flightMin*8);
    this.detailScale=Math.max(5,this.flightMin*2);
    if (this.scale) this.constrain();
    else this.reset();
  }

  reset() {
    [this.x,this.y]=this.home;
    if (!this.width) return;
    this.scale=Math.sqrt(Math.min(this.width,this.height)/7);
    this.constrain();
  }

  constrain() {
    this.scale=clamp(this.scale,this.min,this.max);
    const w=this.width/(2*this.scale), h=this.height/(2*this.scale);
    this.x=clamp(this.x,west+w,east-w);
    this.y=clamp(this.y,north+h,south-h);
  }

  coversFlights(settings) {
    if (!settings?.radius_nm || !this.scale) return false;
    const [latitude,longitude]=settings.region;
    const distance=projection({latitude,longitude});
    // Each corner must be inside the actual feed circle, which can be
    // off-center because the server only sends whole-degree coordinates.
    for (const x of [0,this.width]) for (const y of [0,this.height]) {
      const [lon,lat]=coordinates(...this.location(x,y));
      if (Math.hypot(...distance(lon,lat)) > settings.radius_nm*NM_TO_MI) return false;
    }
    return true;
  }

  inRadarArea() {
    const [lon,lat]=coordinates(this.x,this.y);
    return lon>=-130 && lon<=-60 && lat>=20 && lat<=55;
  }

  radarGrid(current) {
    const w=this.width/(2*this.scale), h=this.height/(2*this.scale);
    const x0=Math.max(US.left,this.x-w), x1=Math.min(US.left+US.dx*US.width,this.x+w);
    const y0=Math.max(US.top,this.y-h), y1=Math.min(US.top+US.dy*US.height,this.y+h);
    if (x0>=x1 || y0>=y1) return US;
    let best=US, distance=Infinity;
    for (const region of regions) {
      if (region.width>best.width) break;
      const right=region.left+region.width*region.dx, bottom=region.top+region.height*region.dy;
      if (x0<region.left || x1>right || y0<region.top || y1>bottom) continue;
      if (region===current) return current;
      const d=(region.left+right-x0-x1)**2+(region.top+bottom-y0-y1)**2;
      if (d<distance) {best=region; distance=d;}
    }
    return best;
  }

  pixel(x,y) {
    return [this.width/2 + (x-this.x)*this.scale, this.height/2 + (y-this.y)*this.scale];
  }

  location(px,py) {
    return [this.x+(px-this.width/2)/this.scale,this.y+(py-this.height/2)/this.scale];
  }

  contains(x,y) {
    return Math.abs(x-this.x)*this.scale<=this.width/2 && Math.abs(y-this.y)*this.scale<=this.height/2;
  }

  // Keep the point under the cursor or the midpoint of a pinch anchored.
  move(from,to,factor=1) {
    const [x,y]=this.location(...from);
    this.scale=clamp(this.scale*factor,this.min,this.max);
    this.x=x-(to[0]-this.width/2)/this.scale;
    this.y=y-(to[1]-this.height/2)/this.scale;
    this.constrain();
  }

  scaleBar() {
    // Longitude degrees represent fewer miles farther north.
    const latitude=coordinates(this.x,this.y)[1];
    const pxPerMile=this.scale*X_MILES/(Y_MILES*Math.cos(latitude*DEG));
    const unit=10**Math.floor(Math.log10(84/pxPerMile));
    const miles=[5,2,1].find(n=>n*unit*pxPerMile<=84)*unit;
    return {miles, width:miles*pxPerMile};
  }

  // Bound weather drawing to the viewport, even when a scan is magnified.
  crop(grid=this.radarGrid()) {
    const [l,t]=this.location(0,0);
    return [(l-grid.left)/grid.dx,(t-grid.top)/grid.dy,
      this.width/(this.scale*grid.dx),this.height/(this.scale*grid.dy)];
  }
}

export function flightsInView(snapshot, project, view, now) {
  if (!snapshot || now - snapshot.time > 90) return [];
  const inside=[];
  for (const f of snapshot.flights) {
    if (now-f.seen>=90) continue;
    const [x,y]=world(f.lon,f.lat);
    if (!view.contains(x,y)) continue;
    const [east,south]=project(f.lon,f.lat);
    const direction=["N","NE","E","SE","S","SW","W","NW"][(Math.round(Math.atan2(east,-south)/DEG/45)+8)%8];
    inside.push({...f,x,y,direction,miles:Math.hypot(east,south),name:f.flight || f.reg || f.id.toUpperCase()});
  }
  return inside.sort((a,b)=>a.miles-b.miles);
}

// Use the same world coordinates for every pan. Each plane joins the closest
// seed within a screen-space radius. Only the nine neighboring bins can match.
// The nearest-to-home sort makes the seeds deterministic between redraws.
export function clusterFlights(flights,view) {
  const {scale,flightMin,detailScale}=view;
  if (scale>=detailScale) return flights;
  const spacing=Math.max(73,Math.hypot(view.width,view.height)/16);
  const radius=(41+(spacing-41)*(detailScale-scale)/(detailScale-flightMin))/scale;
  const bins=new Map(), groups=[];
  for(const flight of flights) {
    const col=Math.floor(flight.x/radius), row=Math.floor(flight.y/radius);
    let match, best=radius*radius;
    for(let i=col-1;i<=col+1;i++) for(let j=row-1;j<=row+1;j++) {
      const cell=bins.get(i+","+j);
      if (!cell) continue;
      for(const group of cell) {
        const d=(group.seed.x-flight.x)**2+(group.seed.y-flight.y)**2;
        if (d<best) {best=d; match=group;}
      }
    }
    if (!match) {
      match={seed:flight,count:0,x:0,y:0};
      groups.push(match);
      const key=col+","+row;
      if (!bins.has(key)) bins.set(key,[]);
      bins.get(key).push(match);
    }
    match.x+=flight.x;
    match.y+=flight.y;
    match.count++;
  }
  const symbols=groups.map(({seed,count,x,y})=>{
    if (count===1) return seed;
    // Nudge the bubble towards the centroid without overlapping other groups.
    const dx=x/count-seed.x, dy=y/count-seed.y;
    const k=Math.min(1,(radius-31/scale)/2/(Math.hypot(dx,dy)||1));
    return {id:"group:"+seed.id, count, x:seed.x+dx*k, y:seed.y+dy*k};
  });
  // The first group is usually right over home. Leave room for the home
  // icon where possible. A single aircraft always retains its true position.
  const [hx,hy]=view.home;
  for (const symbol of symbols) {
    if (!symbol.count || Math.hypot(symbol.x-hx,symbol.y-hy)*scale>=29) continue;
    const angle=Math.atan2(symbol.y-hy,symbol.x-hx);
    const x=hx+30*Math.cos(angle)/scale, y=hy+30*Math.sin(angle)/scale;
    if (view.contains(x,y) && symbols.every(s=>s===symbol || Math.hypot(s.x-x,s.y-y)*scale>=31)) {
      symbol.x=x;
      symbol.y=y;
    }
  }
  return symbols;
}

// Never predict a future position. Smooth consecutive observations only,
// stopping at the most recent fix if the feed is delayed.
export function flightMotion(previous,current,start,duration) {
  if (!previous || previous.count || current.count || previous.id!==current.id) return;
  const elapsed=current.seen-previous.seen;
  const distance=Math.hypot(current.x-previous.x,current.y-previous.y);
  if (!(elapsed>0 && elapsed<=45 && distance>0 && distance<1+elapsed*.45)) return;
  return {x:previous.x,y:previous.y,start,end:start+duration};
}

export function flightPosition(f,time) {
  const m=f.motion;
  if (!m || time>=m.end) return [f.x,f.y];
  const t=Math.max(0,(time-m.start)/(m.end-m.start));
  return [m.x+t*(f.x-m.x),m.y+t*(f.y-m.y)];
}

export function flightLinks(f) {
  const links = [];
  const ident = [f.flight,f.reg].find(v => /^[A-Z0-9-]{3,12}$/i.test(v || ""));
  if (ident) links.push(["Flight details","https://www.flightaware.com/live/flight/" + encodeURIComponent(ident)]);
  if (/^[a-f0-9]{6}$/i.test(f.id)) links.push(["Track","https://globe.adsb.fi/?icao=" + f.id]);
  return links;
}

// Test segment intersections with the viewport and handle a warning enclosing it.
export function containsPoint(rings,x,y) {
  let inside=false;
  for (const ring of rings) for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const a=ring[i], b=ring[j];
    if ((a[1]>y)!==(b[1]>y) && a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1])>x) inside=!inside;
  }
  return inside;
}

function touches(polygon,view) {
  const w=view.width/(2*view.scale), h=view.height/(2*view.scale);
  if (!polygon.bounds) {
    let l=Infinity, t=Infinity, r=-Infinity, b=-Infinity;
    for (const ring of polygon.rings) for (const [x,y] of ring) {
      l=Math.min(x,l); t=Math.min(y,t); r=Math.max(x,r); b=Math.max(y,b);
    }
    polygon.bounds=[l,t,r,b];
  }
  const [l,t,r,b]=polygon.bounds;
  if (l>view.x+w || r<view.x-w || t>view.y+h || b<view.y-h) return false;
  for (const ring of polygon.rings) for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const x=ring[i][0]-view.x, y=ring[i][1]-view.y;
    if (Math.abs(x)<=w && Math.abs(y)<=h) return true;
    const dx=ring[j][0]-ring[i][0], dy=ring[j][1]-ring[i][1];
    if ((!dx && Math.abs(x)>w) || (!dy && Math.abs(y)>h)) continue;
    const x1=dx?(-w-x)/dx:0, x2=dx?(w-x)/dx:1;
    const y1=dy?(-h-y)/dy:0, y2=dy?(h-y)/dy:1;
    if (Math.max(0,Math.min(x1,x2),Math.min(y1,y2))<=Math.min(1,Math.max(x1,x2),Math.max(y1,y2))) return true;
  }
  return containsPoint(polygon.rings,view.x,view.y);
}

const projected=new WeakMap();
export function warningsWithin(data,view,now,zones) {
  const out=[];
  for (const {properties:p,geometry:g} of data?.features || []) {
    if (p?.status!=="Actual" || p.messageType==="Cancel" ||
        !/ (Watch|Warning)$/.test(p.event) || !(Date.parse(p.expires)>now) ||
        Date.parse(p.ends)<=now || Date.parse(p.effective)>now) continue;
    let polygons;
    if (g) {
      if (!projected.has(g)) {
        const shapes=g.type==="Polygon"?[g.coordinates]:g.type==="MultiPolygon"?g.coordinates:[];
        projected.set(g,shapes.map(poly=>({
          rings:poly.map(line=>line.map(pt=>world(...pt))).filter(line=>line.length>=3)
        })));
      }
      polygons=projected.get(g);
    } else polygons=zones?.lookup(p,view) || [];
    const rings=[], edges=new Set(), bounds=[Infinity,Infinity,-Infinity,-Infinity];
    let centered=false;
    for (const polygon of polygons) {
      if (!touches(polygon,view)) continue;
      rings.push(polygon.rings);
      const [l,t,r,b]=polygon.bounds;
      bounds[0]=Math.min(bounds[0],l); bounds[1]=Math.min(bounds[1],t);
      bounds[2]=Math.max(bounds[2],r); bounds[3]=Math.max(bounds[3],b);
      if (view.x>=l && view.x<=r && view.y>=t && view.y<=b &&
          containsPoint(polygon.rings,view.x,view.y)) centered=true;
      // Shared arcs use the same array object in adjacent zones.
      for (const edge of polygon.edges || polygon.rings) if (!edges.delete(edge)) edges.add(edge);
    }
    if (rings.length) out.push({event:p.event,severity:p.severity,bounds,centered,watch:p.event.endsWith(" Watch"),headline:p.headline || p.areaDesc,
      description:p.description,instruction:p.instruction,area:p.areaDesc,until:Date.parse(p.ends) || Date.parse(p.expires),
      expires:Math.min(Date.parse(p.ends) || Infinity,Date.parse(p.expires)),rings,edges});
  }
  return out;
}

export function replayTimes(times) {
  // Sample actual scans, roughly every six minutes, including both ends.
  if (times.length <= 21) return times;
  return Array.from({length:21}, (_, i) => times[Math.round(i*(times.length-1)/20)]);
}

export function atOrBefore(times, requested, maxAge) {
  for (let i=times.length-1; i>=0; --i) {
    if (times[i] <= requested) return requested-times[i] <= maxAge ? times[i] : null;
  }
  return null;
}

// Pair a scan with the most recent completed lightning interval.
export const lightningAt=(times,rain)=>atOrBefore(times,rain,16*60000);

export function upcoming(history,rain,lightningTimes) {
  const index=history.indexOf(rain);
  if (index<0) return [];
  const scans=history.slice(index+1,index+5).map(time=>["weather",time]);
  const current=lightningAt(lightningTimes,rain);
  for (const [,time] of scans) {
    const next=lightningAt(lightningTimes,time);
    if (next && next!==current) return [...scans,["lightning",next]];
  }
  return scans;
}

export function observationTime(clock,layer,time) {
  if (layer==="weather") return clock.format(time);
  const start=time-15*60000;
  return clock.formatRange?.(start,time) ?? clock.format(start)+" – "+clock.format(time);
}

// Render a short distance past the edges so the compositor can pan a
// finished frame. Padding is in CSS pixels and never changes the projection.
export function buffered(view) {
  const padX=Math.min(256,Math.round(view.width*.46));
  const padY=Math.min(350,Math.round(view.height*.44));
  return Object.assign(new Viewport(),view,{
    padX,padY,width:view.width+2*padX,height:view.height+2*padY
  });
}

// All layers use the same linear projection, so this transform also maps
// a previously rendered image to the new view while a pinch is in progress.
export function placement(frame,view) {
  const scale=view.scale/frame.scale;
  const x=(frame.x-view.x)*view.scale+(view.width-frame.width*scale)/2;
  const y=(frame.y-view.y)*view.scale+(view.height-frame.height*scale)/2;
  return {x,y,scale,transform:"translate3d("+x+"px,"+y+"px,0) scale("+scale+")"};
}
