// All canvas layers share a CSS-pixel viewport. Allocate backing stores only
// on resize, and build the road and lake paths once from the local map.
function surface(canvas, view) {
  const ratio=view.ratio ?? Math.min(2,globalThis.devicePixelRatio||1);
  const w=Math.round(view.width*ratio), h=Math.round(view.height*ratio);
  if (canvas.width!==w || canvas.height!==h) {
    canvas.width=w;
    canvas.height=h;
  }
  const ctx=canvas.getContext("2d");
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,view.width,view.height);
  ctx.lineJoin=ctx.lineCap="round";
  return ctx;
}

export function prepare([national,detail], world) {
  const paths={};
  for (const key of ["rivers","lakes","roads","highways","state","land","border"]) {
    const p=new Path2D();
    for (const line of (key==="roads"?detail:national)[key] || []) {
      p.moveTo(...world(...line[0]));
      for (let i=1;i<line.length;i++) p.lineTo(...world(...line[i]));
      if(key==="lakes" || key==="land") p.closePath();
    }
    paths[key]=p;
  }
  const project=([lon,lat,name])=>[...world(lon,lat),name];
  return {paths,towns:national.towns.map(project),places:preparePlaces(detail.places,world)};
}

export function preparePlaces(buckets,world) {
  const project=([lon,lat,name])=>[...world(lon,lat),name];
  return Object.entries(buckets).map(([bucket,points])=>{
    const [lon,lat]=bucket.split(",").map(Number);
    const [left,top]=world(lon-1,lat+1), [right,bottom]=world(lon,lat);
    return {left,top,right,bottom,towns:points.map(project)};
  });
}

function* visibleTowns(map,view,tiles) {
  yield* tiles.flatMap(tile=>tile.towns).sort((a,b)=>a[3]-b[3]);
  if (view.scale<2.75) return;
  const [l,t]=view.location(0,0), [r,b]=view.location(view.width,view.height);
  for(const area of map.places) {
    if (area.left<=r && area.right>=l && area.top<=b && area.bottom>=t) yield* area.towns;
  }
}

// Buffered paths extend beyond their tiles. A one-pixel overlap keeps
// fractional device pixels from leaving seams along adjacent edges.
function clipTile(ctx,{left,top,right,bottom},k) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(left-.5/k,top-.5/k,right-left+1/k,bottom-top+1/k);
  ctx.clip();
}

export function base(canvas, map, view, tiles=[]) {
  const ctx=surface(canvas,view);
  if (!map) return;
  const k=view.scale;
  ctx.fillStyle="#123e56";
  ctx.fillRect(0,0,view.width,view.height);
  ctx.save();
  ctx.translate(...view.pixel(0,0));
  ctx.scale(k,k);
  function stroke(key, color, width, paths=map.paths) {
    if (!paths[key]) return;
    ctx.lineWidth=width/k;
    ctx.strokeStyle=color;
    ctx.stroke(paths[key]);
  }
  if (map.paths?.land) {
    ctx.fillStyle="#142a36";
    ctx.fill(map.paths.land,"evenodd");
    stroke("land","#437c94",.9);
    stroke("border","#a3bbcc",1.3);
    if (k>.45) stroke("rivers","#32799a",Math.min(3,0.7+k*.06));
    ctx.fillStyle="#1a5b7b";
    ctx.fill(map.paths.lakes,"evenodd");
    stroke("lakes","#367f9e",0.8);
    if (k>=2.75) stroke("roads","#9d9177",Math.min(2.6,1+k*.045));
    else if (k>.66) stroke("highways","#657277",1);
    if (k>.65) ctx.setLineDash([5/k,5/k]);
    stroke("state","#90a7af",1);
    ctx.setLineDash([]);
  }
  for (const tile of tiles) {
    const {paths}=tile;
    clipTile(ctx,tile,k);
    ctx.fillStyle="#142a36";
    ctx.fill();
    if (paths.park) {
      ctx.fillStyle="#193d40";
      ctx.fill(paths.park);
    }
    if (paths.sea) {
      ctx.fillStyle="#123e56";
      ctx.fill(paths.sea);
      stroke("sea","#437c94",.9,paths);
    }
    stroke("river","#317798",Math.min(2,.6+k*.04),paths);
    if (paths.lake) {
      ctx.fillStyle="#19658b";
      ctx.fill(paths.lake);
    }
    if (k>=9) stroke("county","#3b525c",.65,paths);
    if (k>=5) stroke("minor","#475f6d",Math.min(1.4,.5+k*.025),paths);
    if (k>=1.1) stroke("road",k<2.75?"#475d68":"#637983",Math.min(1.8,.72+k*.032),paths);
    stroke("highway",k<1.1?"#485f6b":k<2.75?"#778383":"#a99a79",Math.min(2.7,.85+k*.06),paths);
    stroke("border","#a3bbcc",1.3,paths);
    ctx.setLineDash(k>.65?[5/k,5/k]:[]);
    stroke("state","#90a7af",1,paths);
    ctx.restore();
  }
  ctx.restore();
}

export function labels(canvas,map,view,flights,tiles=[],airports) {
  const ctx=surface(canvas,view);
  if (!map) return;
  // A thin shoreline above precipitation keeps lakes visible in heavy rain.
  const k=view.scale;
  ctx.save();
  ctx.translate(...view.pixel(0,0));
  ctx.scale(k,k);
  ctx.strokeStyle="#59add7ce";
  ctx.lineWidth=Math.min(1.15,.4+k*.065)/k;
  for (const tile of tiles) {
    if (!tile.paths.lake) continue;
    clipTile(ctx,tile,k);
    ctx.stroke(tile.paths.lake);
    ctx.restore();
  }
  ctx.restore();
  const [hx,hy]=view.pixel(...view.home);
  const used=[[hx-18,hy-18,hx+18,hy+18]];
  // Keep labels out from under the status, controls and scale.
  const {padX:l=0,padY:t=0}=view, r=view.width-l, b=view.height-t;
  used.push([l,t,l+162,t+54],[r-170,t,r,t+54],
    [r-59,view.height/2-70,r,view.height/2+70],[l,b-25,r,b]);
  // At a distance, reserve label space around the count bubbles.
  const compact=view.scale<view.detailScale;
  for (const f of compact?flights:flights.slice(0,24)) {
    const [x,y]=view.pixel(f.x,f.y);
    const pad=f.count?14:compact?4:11;
    used.push([x-pad,y-pad,x+pad,y+pad]);
  }
  ctx.textBaseline="middle";
  ctx.lineWidth=3;
  ctx.strokeStyle="#0e1d29dd";
  const gap=view.scale<.55 ? 21:compact?17:14;
  // Reserve the visible edges as well, so the settled map does not cut
  // names in half just because the backing canvas extends past the screen.
  const fits=(x0,x1,y,pad=gap)=>x0>=0 && x1<=view.width && y>=12 && y<=view.height-12 &&
    (x1<=l || x0>=r || (x0>=l && x1<=r)) &&
    Math.abs(y-t)>=12 && Math.abs(y-b)>=12 &&
    !used.some(([l,t,r,u])=>x0<r && x1>l && y-pad<u && y+pad>t);
  const markers=airports?.(ctx,used,fits) || [];
  const seen=new Map();
  function towns(points) {
    ctx.fillStyle="#c8d8e0";
    ctx.font="500 "+(r-l<450?11.5:12.5)+"px system-ui,sans-serif";
    for (const [mx,my,name] of points) {
      const prior=seen.get(name);
      if (prior && Math.hypot(mx-prior[0],my-prior[1])<10) continue;
      const [x,y]=view.pixel(mx,my);
      if (x<5 || x>view.width-5 || y<12 || y>view.height-12) continue;
      const width=ctx.measureText(name).width;
      for (const left of [x+6,x-6-width]) {
        const a=Math.min(left,x)-7,b=Math.max(x,left+width)+7;
        if (!fits(a,b,y)) continue;
        used.push([a,y-gap,b,y+gap]);
        ctx.beginPath();
        seen.set(name,[mx,my]);
        ctx.arc(x,y,2,0,Math.PI*2);
        ctx.stroke();
        ctx.fill();
        ctx.strokeText(name,left,y);
        ctx.fillText(name,left,y);
        break;
      }
    }
  }
  // Major cities, then named water bodies, then smaller towns.
  towns(map.towns.slice(0,150));
  if (tiles.length) {
    ctx.font="italic 600 "+(r-l<450?11.5:12.5)+"px system-ui,sans-serif";
    ctx.fillStyle="#9cdef9";
    const water=tiles.flatMap(tile=>tile.waterNames).sort((a,b)=>a[3]-b[3]);
    for (const [mx,my,name,zoom] of water) {
      if (view.scale<5*2**(zoom-11) || !view.contains(mx,my)) continue;
      const [x,y]=view.pixel(mx,my);
      const half=ctx.measureText(name).width/2;
      // Try nearby positions around icons before dropping the name.
      const offsets=[[0,0],[0,-18],[0,18],[0,-30],[0,30],
        [-half,0],[half,0],[-half,-20],[half,-20],[-half,20],[half,20],
        [-half,-34],[half,-34],[-half,34],[half,34]];
      for (const [dx,dy] of offsets) {
        const row=y+dy, left=Math.min(view.width-8-2*half,Math.max(8,x-half+dx));
        const a=left-4,b=left+2*half+4;
        if (!fits(a,b,row,8)) continue;
        used.push([a,row-gap,b,row+gap]);
        ctx.strokeText(name,left,row);
        ctx.fillText(name,left,row);
        break;
      }
    }
  }
  towns(map.towns.slice(150));
  towns(visibleTowns(map,view,tiles));
  return markers;
}

export function aircraftIcon(flight) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", flight.rotor
    ? "M12 2q3 0 3 6v1h7v2h-7q0 3-2 4v5h3v2H8v-2h3v-5q-2-1-2-4H2V9h7V8q0-6 3-6Z"
    : "M12 1c1 0 1.6 1.6 1.6 3.4v4.3l9.2 5v2l-9.2-2.6-.5 6 3 2.2V23L12 22l-4.1 1v-1.7l3-2.2-.5-6-9.2 2.6v-2l9.2-5V4.4C10.4 2.6 11 1 12 1Z");
  svg.append(path);
  svg.style.transform = `rotate(${flight.track ?? 0}deg)`;
  return svg;
}

export function tracks(canvas, view, world, flights, selected) {
  const ctx=surface(canvas,view);
  for (const f of flights) {
    if (!f.trail?.length) continue;
    const last=f.motion || f;
    const start=view.pixel(...world(...f.trail[0])), end=view.pixel(last.x,last.y);
    const focus=selected===f.id;
    const grad=ctx.createLinearGradient(...start,...end);
    grad.addColorStop(0,"transparent");
    grad.addColorStop(1,focus?"#ffd181":flights.length>60?"#92e2fd73":"#92e2fdca");
    ctx.lineWidth=focus?2:1.3;
    ctx.strokeStyle=grad;
    ctx.beginPath();
    ctx.moveTo(...start);
    for (let i=1;i<f.trail.length;i++) ctx.lineTo(...view.pixel(...world(...f.trail[i])));
    ctx.lineTo(...end);
    ctx.stroke();
  }
}

// Reuse world-space paths across pans. Keep just the most recent level
// of detail for each line. Retire it with the NWS polygon or local zone.
const alertPaths=new WeakMap();
function alertPath(points,level) {
  const saved=alertPaths.get(points);
  if (saved?.level===level) return saved.path;
  const path=new Path2D();
  let last=points[0];
  path.moveTo(...last);
  for (let i=1;i<points.length;i++) {
    const p=points[i];
    if (i<points.length-1 && (Math.abs(p[0]-last[0])+Math.abs(p[1]-last[1]))*level<.8) continue;
    path.lineTo(...p);
    last=p;
  }
  alertPaths.set(points,{level,path});
  return path;
}

export function warnings(canvas,view,warnings) {
  const ctx=surface(canvas,view), k=view.scale;
  const level=2**Math.ceil(Math.log2(k));
  ctx.save();
  ctx.translate(...view.pixel(0,0));
  ctx.scale(k,k);
  // Draw solid warning borders above dashed watches.
  for (let i=warnings.length-1;i>=0;i--) {
    const w=warnings[i];
    const color=w.color;
    ctx.strokeStyle=color;
    ctx.fillStyle=color+(w.watch?"14":"21");
    ctx.lineWidth=(w.watch?1.8:2.4)*Math.min(1,.48+k*.28)/k;
    ctx.setLineDash(w.watch?[7/k,4/k]:[]);
    const fill=new Path2D(), edges=new Path2D();
    for (const polygon of w.rings) for (const ring of polygon) fill.addPath(alertPath(ring,level));
    for (const line of w.edges) edges.addPath(alertPath(line,level));
    ctx.fill(fill,"evenodd");
    // A dark keyline keeps the severity color visible over bright radar.
    if (k>=1) {
      ctx.save();
      ctx.strokeStyle="#06121dad";
      ctx.lineWidth+=2.4/k;
      ctx.stroke(edges);
      ctx.restore();
    }
    ctx.stroke(edges);
  }
  ctx.restore();
}

// drawImage clips source coordinates that extend beyond the NOAA coverage
// and preserves their destination coordinates at the edges of the map.
export function raster(canvas,frame,view) {
  const ctx=surface(canvas,view);
  ctx.drawImage(frame.image,...view.crop(frame.grid),0,0,view.width,view.height);
}

// The source is a 15-minute density raster. Find whole areas in the source
// image once, so a pan or zoom cannot split one area into a grid of bolts.
export function lightningAreas(data,width,height) {
  const mask=new Uint8Array(width*height);
  for (let i=0;i<mask.length;i++) mask[i]=data[4*i+3]>0;
  const stride=width+1, edges=new Map(), areas=[];
  const edge=(from,to)=>{
    if (!edges.has(from)) edges.set(from,[]);
    edges.get(from).push(to);
  };
  const queue=[];
  function visit(i) {
    if (mask[i]===1) {mask[i]=2;queue.push(i);}
  }
  for (let start=0;start<mask.length;start++) {
    if (mask[start]!==1) continue;
    queue.length=0;
    visit(start);
    let sx=0,sy=0,left=width,right=0,top=height,bottom=0;
    for (let j=0;j<queue.length;j++) {
      const i=queue[j], x=i%width, y=Math.floor(i/width), a=y*stride+x;
      sx+=x;
      sy+=y;
      left=Math.min(left,x); right=Math.max(right,x+1);
      top=Math.min(top,y); bottom=Math.max(bottom,y+1);
      if (y && mask[i-width]) visit(i-width); else edge(a,a+1);
      if (x+1<width && mask[i+1]) visit(i+1); else edge(a+1,a+1+stride);
      if (y+1<height && mask[i+width]) visit(i+width); else edge(a+1+stride,a+stride);
      if (x && mask[i-1]) visit(i-1); else edge(a+stride,a);
    }
    // A centroid can fall in a hole or outside a curved band. Anchor the
    // area label at the nearest occupied pixel, never over an empty gap.
    let best=Infinity, anchor=start;
    for (const i of queue) {
      const d=(i%width-sx/queue.length)**2+(Math.floor(i/width)-sy/queue.length)**2;
      if (d<best) {best=d;anchor=i;}
    }
    areas.push({x:anchor%width+.5,y:Math.floor(anchor/width)+.5,left,right,top,bottom,points:Uint32Array.from(queue)});
  }
  const rings=[];
  for (const [start,ends] of edges) {
    while (ends.length) {
      const ring=[];
      let a=start;
      do {
        ring.push([a%stride,Math.floor(a/stride)]);
        a=edges.get(a).pop();
      } while (a!==start);
      rings.push(ring);
    }
  }
  return {areas:areas.sort((a,b)=>b.points.length-a.points.length),rings};
}

export function readDensity(image) {
  const canvas=typeof document==="undefined" ? new OffscreenCanvas(image.width,image.height) :
    document.createElement("canvas");
  canvas.width=image.width;
  canvas.height=image.height;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
  return lightningAreas(pixels.data,canvas.width,canvas.height);
}

function outlines({areas,rings}) {
  const path=new Path2D();
  for (const vertices of rings) {
    // Smooth the pixel stair steps of the outline only. Keep the original
    // occupied pixels for label placement and the original density layer.
    const ring=vertices.length<16 ? vertices : vertices.map((_,i)=>{
      let x=0,y=0;
      for (let j=-3;j<=3;j++) {
        const [u,v]=vertices[(i+j+vertices.length)%vertices.length];
        x+=u; y+=v;
      }
      return [x/7,y/7];
    });
    const [a,b]=ring.at(-1), [c,d]=ring[0];
    path.moveTo((a+c)/2,(b+d)/2);
    for (let i=0;i<ring.length;i++) {
      const [x,y]=ring[i], [u,v]=ring[(i+1)%ring.length];
      path.quadraticCurveTo(x,y,(x+u)/2,(y+v)/2);
    }
    path.closePath();
  }
  return {areas,path};
}

// A storm can be much larger than the screen. If its center is out of
// view, label the visible portion, still using an occupied source pixel.
export function areaLabel(area,width,l,t,dx,dy,view) {
  const x=(area.x-l)*dx, y=(area.y-t)*dy;
  const mx=view.padX||0,my=view.padY||0;
  const visible=(u,v)=>u>=mx+12 && u<=view.width-mx-12 && v>=my+12 && v<=view.height-my-12;
  if (visible(x,y)) return [x,y];
  if (area.points.length*dx*dy<44*44) return null;
  if ((area.right-l)*dx<mx || (area.left-l)*dx>view.width-mx ||
      (area.bottom-t)*dy<my || (area.top-t)*dy>view.height-my) return null;
  const ax=Math.min(.75*view.width-mx/2,Math.max(.25*view.width+mx/2,x));
  const ay=Math.min(.75*view.height-my/2,Math.max(.25*view.height+my/2,y));
  let best=Infinity, point=null;
  for (const i of area.points) {
    const u=(i%width+.5-l)*dx, v=(Math.floor(i/width)+.5-t)*dy;
    if (!visible(u,v)) continue;
    const d=(u-ax)**2+(v-ay)**2;
    if (d<best) { best=d; point=[u,v]; }
  }
  return point;
}

export function activity(canvas,frame,view) {
  const ctx=surface(canvas,view);
  const [l,t,w,h]=view.crop(frame.grid);
  const dx=view.width/w, dy=view.height/h;
  const {areas,path}=frame.activity ??= outlines(frame.density || readDensity(frame.image));
  frame.density=null;
  if (!areas.length) return [];
  ctx.save();
  ctx.scale(dx,dy);
  ctx.translate(-l,-t);
  const unit=Math.sqrt(dx*dy);
  ctx.fillStyle="#ffda5314";
  ctx.fill(path,"evenodd");
  ctx.lineWidth=3/unit;
  ctx.strokeStyle="#192337a8";
  ctx.stroke(path);
  ctx.lineWidth=1.3/unit;
  ctx.strokeStyle="#ffe58c";
  ctx.stroke(path);
  ctx.restore();

  // These are area badges. Omit overlapping labels without moving the data.
  const marks=[];
  const bolt=new Path2D("M2 -7 L-5 1 L-1 1 L-2 7 L5 -2 L1 -2 Z");
  for (const area of areas) {
    const point=areaLabel(area,frame.image.width,l,t,dx,dy,view);
    if (!point) continue;
    const [x,y]=point;
    if (marks.some(([a,b])=>(x-a)**2+(y-b)**2<44**2)) continue;
    marks.push([x,y]);
    ctx.save();
    ctx.translate(x,y);
    ctx.beginPath();
    ctx.arc(0,0,10,0,Math.PI*2);
    ctx.fillStyle="#0b1829eb";
    ctx.fill();
    ctx.strokeStyle="#ffe58c";
    ctx.lineWidth=1.2;
    ctx.stroke();
    ctx.fillStyle="#ffe78e";
    ctx.fill(bolt);
    ctx.restore();
  }
  return marks;
}
