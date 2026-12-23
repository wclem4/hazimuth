// The map worker projects each local pack once. Keep the smaller facilities
// out of the national index and the main thread out of airport searches.
export function prepare(airports,world) {
  for (const a of airports) {
    [a.x,a.y]=world(a.lon,a.lat);
    a.minScale=a.kind==="major"?0:a.kind==="regional"?1.8:
      a.kind==="heliport"?19:a.runways[0]?.length>=4000?5:9;
    for (const r of a.runways) if (r.ends) r.ends=r.ends.map(p=>world(...p));
  }
  return airports;
}

export function visible(packs,view) {
  const list=[];
  for (const pack of packs) for (const a of pack) {
    if (view.scale>=a.minScale && view.contains(a.x,a.y)) list.push(a);
  }
  return list.sort((a,b)=>a.minScale-b.minScale || (b.runways[0]?.length||0)-(a.runways[0]?.length||0));
}

function runways(ctx,a,view) {
  let drawn=false;
  if (view.scale<17) return false;
  for (const r of a.runways) {
    if (!r.ends) continue;
    const [u,v]=r.ends.map(p=>view.pixel(...p));
    const length=Math.hypot(u[0]-v[0],u[1]-v[1]);
    if (length<10) continue;
    const width=Math.max(2.2,Math.min(8,(r.width||0)*view.scale/5280));
    ctx.save();
    ctx.translate(...u);
    ctx.rotate(Math.atan2(v[1]-u[1],v[0]-u[0]));
    ctx.fillStyle="#201c36";
    ctx.strokeStyle="#d1c3ff";
    ctx.lineWidth=1;
    ctx.fillRect(0,-width/2,length,width);
    ctx.strokeRect(0,-width/2,length,width);
    ctx.restore();
    drawn=true;
  }
  return drawn;
}

export function paint(ctx,packs,view,used,fits) {
  if (!packs.length) return [];
  const shown=[];
  const {scale}=view;
  ctx.save();
  ctx.font="600 11px system-ui,sans-serif";
  for (const a of visible(packs,view)) {
    const [x,y]=view.pixel(a.x,a.y);
    const strip=runways(ctx,a,view);
    const cy=strip?y-17:y;
    const radius=scale<1.4?4:a.minScale<2?8:7;
    if (!fits(x-radius-4,x+radius+4,cy,radius+4)) continue;
    ctx.beginPath();
    ctx.arc(x,cy,radius,0,2*Math.PI);
    ctx.strokeStyle="#d9c7ff";
    ctx.fillStyle="#30274c";
    ctx.lineWidth=1.4;
    ctx.fill();
    ctx.stroke();
    if (radius>=7) {
      ctx.beginPath();
      if (a.kind==="heliport") {
        for (const dx of [-2.5,2.5]) {ctx.moveTo(x+dx,cy-3.5);ctx.lineTo(x+dx,cy+3.5);}
        ctx.moveTo(x-2.5,cy);ctx.lineTo(x+2.5,cy);
      } else {
        ctx.moveTo(x,cy-4.5);ctx.lineTo(x,cy+3.5);
        ctx.moveTo(x-4,cy+1);ctx.lineTo(x,cy-1);ctx.lineTo(x+4,cy+1);
        ctx.moveTo(x-1.6,cy+4);ctx.lineTo(x,cy+3.3);ctx.lineTo(x+1.6,cy+4);
      }
      ctx.stroke();
    }
    let left=x-radius-4,right=x+radius+4;
    if (scale>=1.4) {
      const label=a.code, width=ctx.measureText(label).width;
      for (const tx of [right,left-width]) {
        const l=Math.min(tx-3,left), r=Math.max(tx+width+3,right);
        if (!fits(l,r,cy,10)) continue;
        ctx.fillStyle="#e1d3ff";
        ctx.strokeStyle="#10172c";
        ctx.lineWidth=3;
        ctx.strokeText(label,tx,cy);
        ctx.fillText(label,tx,cy);
        left=l;right=r;
        break;
      }
    }
    used.push([left,cy-11,right,cy+11]);
    shown.push({...a,hit:[(left-x)/scale,(right-x)/scale,(cy-y)/scale]});
  }
  ctx.restore();
  return shown;
}

// Include the text next to each marker, with extra space for a fingertip.
export function nearest(airports,x,y,scale) {
  let match,best=16;
  for (const a of airports) {
    const [l,r,dy]=a.hit, dx=x-a.x;
    const d=Math.hypot(Math.max(l-dx,0,dx-r),y-a.y-dy)*scale;
    if (d<best) {match=a;best=d;}
  }
  return match;
}
