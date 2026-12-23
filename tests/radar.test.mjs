import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {areaLabel, lightningAreas} from '../custom_components/hazimuth/frontend/draw.js';
import {Images} from '../custom_components/hazimuth/frontend/feeds.js';
import {Atlas, tileWindow} from '../custom_components/hazimuth/frontend/atlas.js';
import {badges} from "../custom_components/hazimuth/frontend/alerts.js";
import {ZoneAtlas,zoneReferences} from "../custom_components/hazimuth/frontend/zones.js";
import * as airports from "../custom_components/hazimuth/frontend/airports.js";
import test from "node:test";
import assert from "node:assert/strict";
import {US, Viewport, buffered, placement, projection, world, coordinates, flightLinks,
        flightsInView, flightMotion, flightPosition, clusterFlights, containsPoint,
        warningsWithin, atOrBefore, replayTimes,
        observationTime, lightningAt, upcoming} from "../custom_components/hazimuth/frontend/model.js";

const origin={latitude:38,longitude:-96};
const service={region:[38,-96],radius_nm:250};

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7, a+" != "+b);

test("pan, pinch and wheel keep the chosen landmark under the pointer", () => {
  const view=new Viewport();
  view.home=[3,-4];
  view.resize(390,737);
  const initial=view.scale, from=[130,237], to=[193,289];
  const point=view.location(...from);
  for (const factor of [1,1.37,0.81]) {
    view.move(from,to,factor);
    view.pixel(...point).forEach((value,i)=>close(value,to[i]));
    view.move(to,from,1/factor);
    close(view.scale,initial);
  }
  view.move(from,from,1.33);
  view.reset();
  assert.deepEqual(view.pixel(...view.home),[195,368.5]);
  close(view.scale,initial);
});

test("both weather resolutions align with the map, including clipped edges", () => {
  const view=new Viewport();
  for (const [width,height] of [[390,743],[1450,730],[860,340]]) {
    view.resize(width,height);
    view.reset();
    for (const factor of [1.728,0.695,1e4,1e-4]) {
      view.move([50,100],[53,186],factor);
      view.move([10,15],[2300,-730]);
      const grid=view.radarGrid(), [l,t,cw,ch]=view.crop(grid);
      const [s,w,n,e]=grid.box;
      if (grid!==US) assert.ok(l>=0 && t>=0 && l+cw<=grid.width && t+ch<=grid.height);
      const bar=view.scaleBar();
      const lat=coordinates(view.x,view.y)[1];
      close(bar.width/view.scale*Math.cos(lat*Math.PI/180)/Math.cos(38*Math.PI/180),bar.miles);
      assert.ok(bar.width<=84 && bar.width>0);
      for (const [i,j] of [[0,0],[0,1],[1,0],[1,1],[.91,.42]]) {
        const lat=n-(t+j*ch)/grid.height*(n-s), lon=w+(l+i*cw)/grid.width*(e-w);
        const point=world(lon,lat);
        assert.ok(lon>=-205.00001 && lon<=-49.99999 && lat>=9.99999 && lat<=80.00001);
        const [x,y]=view.pixel(...point);
        close(x,i*width);
        close(y,j*height);
      }
    }
  }
});

test("zoomed-in replay away from home uses a fixed 0.01 degree scan independent of aircraft",()=>{
  const view=new Viewport();
  view.resize(393,780);
  assert.notEqual(view.radarGrid(),US);
  view.scale=2.57;
  [view.x,view.y]=world(-84.05,31.51);
  assert.equal(view.coversFlights(service),false);
  const ga=view.radarGrid();
  assert.deepEqual(ga.box,[25,-90,35,-80]);
  assert.equal(ga.width,1000);
  const tile=view.crop(ga);
  assert.ok(tile[0]>=0 && tile[1]>=0 && tile[0]+tile[2]<=ga.width && tile[1]+tile[3]<=ga.height);
  assert.ok(tile[2]>3.4*view.crop(US)[2]);
  view.move([90,40],[124,94]);
  assert.equal(view.radarGrid(ga),ga);
  [view.x,view.y]=world(-104,40);
  assert.notEqual(view.radarGrid(ga),ga);
  view.move([180,380],[180,380],.01);
  assert.equal(view.radarGrid(),US);
});

test("regional images stay aligned with the overview at grid boundaries and coastlines",()=>{
  const view=new Viewport();
  view.resize(480,800);
  for (const scale of [1.4,3,12]) {
    view.scale=scale;
    for (const lon of [-125,-117.5,-105,-92.5,-86,-81.5,-68]) for (const lat of [25,31.5,37.5,48]) {
      [view.x,view.y]=world(lon,lat);
      const g=view.radarGrid();
      assert.notEqual(g,US);
      assert.ok(g.box.every(n=>n%5===0));
      const [left,top,width,height]=view.crop(g);
      assert.ok(left>=-1e-6 && top>=-1e-6 && left+width<=g.width+1e-6 && top+height<=g.height+1e-6);
      close(g.box[1]+(left+width/2)/100,lon);
      close(g.box[2]-(top+height/2)/100,lat);
    }
  }
});

test("US coverage spans both coasts in landscape and pans between them on mobile",()=>{
  const view=new Viewport();
  const la=world(-118.24,34.05), ny=world(-74.01,40.71), seattle=world(-122.33,47.61);
  view.resize(1400,860);
  assert.equal(view.coversFlights(service),true);
  view.move([700,430],[700,430],.001);
  assert.equal(view.coversFlights(service),false);
  for (const city of [la,ny,seattle]) assert.ok(view.contains(...city));
  view.resize(393,784);
  view.move([190,400],[190,400],.001);
  assert.ok(view.width/view.scale>1400);
  for (const city of [la,ny,seattle]) {
    view.move(view.pixel(...city),[190,400]);
    assert.ok(view.contains(...city));
    assert.equal(view.coversFlights(service),false);
  }
  view.reset();
  assert.equal(view.coversFlights(service),true);
  view.move([200,400],[200,400],1.02*view.flightMin/view.scale);
  assert.equal(view.coversFlights(service),true);
  view.move([200,400],[200,400],.8);
  assert.equal(view.coversFlights(service),false);
  view.reset();
  assert.equal(view.coversFlights(service),true);
});

test("locations far apart use distinct broad weather cells and regional aircraft coverage",()=>{
  const boxes=new Set();
  for (const [lat,lon] of [[39.7392,-104.9903],[47.6062,-122.3321],[25.76,-80.19],[44.98,-93.26]]) {
    const view=new Viewport(), settings={region:[Math.round(lat),Math.round(lon)],radius_nm:250};
    view.home=world(lon,lat);
    view.resize(390,820);
    const position=coordinates(...view.location(195,410));
    close(position[0],lon);
    close(position[1],lat);
    assert.equal(view.coversFlights(settings),true);
    assert.equal(view.coversFlights({...settings,radius_nm:0}),false);
    const grid=view.radarGrid();
    assert.ok(grid.box.every(v=>v%5===0));
    boxes.add(grid.name);
    view.x+=600;
    assert.equal(view.coversFlights(settings),false);
    view.reset();
    assert.equal(view.coversFlights(settings),true);
  }
  assert.equal(boxes.size,4);
});

test("zoomed out flight groups keep their counts, avoid collisions and leave singletons tappable",()=>{
  const flights=Array.from({length:800},(_,i)=>({id:String(i),x:i%40*4-80,y:Math.floor(i/40)*4-40}));
  const lone={id:"lone",x:185,y:-30};
  flights.push(lone);
  const view=new Viewport();
  view.resize(320,512);
  for (const scale of [1.1,2.5,3.8]) {
    view.scale=scale;
    const result=clusterFlights(flights,view);
    assert.ok(result.length<flights.length/2);
    assert.equal(result.reduce((n,f)=>n+(f.count || 1),0),flights.length);
    assert.equal(result.at(-1),lone);
    assert.equal(new Set(result.map(m=>m.id)).size,result.length);
    for (const a of result) for (const b of result) {
      if (a!==b) assert.ok(Math.hypot(a.x-b.x,a.y-b.y)*scale>=30.99);
    }
  }
  view.scale=7;
  assert.equal(clusterFlights(flights,view),flights);
  const pair=[{id:"a",x:-.01,y:0},{id:"b",x:.01,y:0}];
  view.scale=3;
  const [bubble]=clusterFlights(pair,view);
  assert.equal(bubble.count,2);
  assert.ok(Math.hypot(bubble.x,bubble.y)*view.scale>=29);
  view.resize(3840,2100);
  assert.ok(clusterFlights(flights,view).length<flights.length/2);
});

test("weather replay samples actual scans and aligns lightning to the preceding period", () => {
  const times = Array.from({length:60},(_,i)=>i*120000+1000);
  const sampled = replayTimes(times);
  assert.equal(sampled.length,21);
  assert.equal(sampled[0],times[0]);
  assert.equal(sampled.at(-1),times.at(-1));
  assert.ok(sampled.every(t=>times.includes(t)));
  assert.equal(atOrBefore([200,400,600],450,60),400);
  assert.equal(atOrBefore([200,400,600],450,30),null);
  assert.equal(atOrBefore([200,400,600],175,50),null);
});

test("one lightning area per connected region, with holes and no row wrapping",()=>{
  const image=rows=>{
    const data=new Uint8Array(rows.length*rows[0].length*4);
    for (const [i,c] of [...rows.join("")].entries()) if (c==="#") data[i*4+3]=255;
    return lightningAreas(data,rows[0].length,rows.length);
  };
  assert.deepEqual(image(["...."]),{areas:[],rings:[]});
  const {areas,rings}=image(["###..#","#.#...","###..."]);
  assert.deepEqual(areas.map(a=>a.points.length),[8,1]);
  assert.equal(rings.length,3);
  assert.ok(areas[0].x!==1.5 || areas[0].y!==1.5);
  assert.equal(image(["...#","#..."]).areas.length,2);
  assert.equal(image(["#.",".#"]).areas.length,2);
  const storm=image(Array(50).fill("#".repeat(80)));
  assert.equal(storm.areas.length,1);
  const view={width:360,height:740};
  const label=areaLabel(storm.areas[0],80,0,0,32,32,view);
  assert.ok(label && label[0]>0 && label[0]<360 && label[1]>0 && label[1]<740);
  assert.equal(areaLabel(storm.areas[0],80,90,0,32,32,view),null);
});

test("lightning labels describe the preceding interval and replay looks ahead only a few scans",()=>{
  const minute=60000, end=Date.UTC(2026,11,23,17,45);
  const clock=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"numeric",minute:"2-digit"});
  const rain=end+15*minute;
  assert.match(observationTime(clock,"weather",rain),/^1:00\s*PM$/);
  assert.match(observationTime(clock,"lightning",end),/^12:30.*12:45\s*PM$/);
  const times=[end,end+15*minute,end+30*minute];
  assert.equal(lightningAt(times,end-1),null);
  assert.equal(lightningAt(times,rain-1),end);
  assert.equal(lightningAt([end],rain+2*minute),null);
  const history=Array.from({length:8},(_,i)=>end+i*6*minute);
  const wanted=history.slice(1,5).map(t=>["weather",t]);
  assert.deepEqual(upcoming(history,end,[]),wanted);
  assert.deepEqual(upcoming(history,end,times),[...wanted,["lightning",rain]]);
  assert.deepEqual(upcoming(history,history.at(-1),times),[]);
});

test("replay takes over an in-flight scan once and cancels unused requests on pause",async t=>{
  const images=new Images(new Map()), requests=[];
  t.mock.method(globalThis,"fetch",async (_url,opts)=>{
    requests.push(opts.signal);
    return {ok:true,blob:async()=>new Blob(["fake"],{type:"image/png"})};
  });
  const original=globalThis.createImageBitmap;
  t.after(()=>{if (original) globalThis.createImageBitmap=original; else delete globalThis.createImageBitmap;});
  globalThis.createImageBitmap=async()=>({width:US.width,height:US.height,close(){}});
  const signal=new AbortController().signal;
  const scans=[["weather",1],["weather",2]];
  images.preload(US,scans);
  images.preload(US,scans);
  const first=images.get("weather",1,US,signal);
  images.preload();
  assert.equal(requests[0].aborted,false);
  assert.equal(requests[1].aborted,true);
  assert.equal((await first).time,1);
  assert.equal((await images.get("weather",1,US,signal)).time,1);
  assert.equal(requests.length,2);
  assert.equal(images.ahead.size,0);
  assert.equal(images.cache.size,1);
});

test("live flights are in range, fresh, and nearest first", () => {
  const flight={flight:"DAL101",id:"abc123",seen:100,lat:origin.latitude,lon:origin.longitude+.1};
  const snapshot={time:105,flights:[flight,{...flight,lat:40},{...flight,seen:0},{...flight,lon:origin.longitude-.03}]};
  const plot=projection(origin);
  const view=new Viewport();
  view.resize(420,510);
  const first=flightsInView(snapshot,plot,view,110);
  assert.deepEqual(first.map(f=>f.direction),["W","E"]);
  assert.equal(flightsInView(snapshot,plot,view,210).length,0);
  view.move([0,0],[219,0]);
  const left=flightsInView(snapshot,plot,view,110);
  assert.equal(left.length,1);
  close(left[0].miles,first[0].miles);
  assert.equal(flightLinks(flight).length,2);
  assert.equal(flightLinks({...flight,flight:"<untrusted>",id:"~abc123"}).length,0);
  assert.equal(flightLinks({...flight,flight:"",reg:"N234"}).length,2);
});

test("NWS polygon clips include edge crossings and enclosing warnings, and remove expired warnings", () => {
  const view=new Viewport();
  view.resize(360,560);
  const polygon=coordinates=>({type:"Polygon",coordinates:[coordinates.map(([x,y])=>
    [origin.longitude+x/10,origin.latitude+y/10])]});
  const features=[
    polygon([[-8,0],[8,0],[8,6],[-8,0]]),
    polygon([[-9,-9],[9,-9],[9,9],[-9,9],[-9,-9]]),
    polygon([[5,5],[5,8],[8,8],[5,5]]),
    null
  ].map(geometry=>({geometry,properties:{status:"Actual",event:"Tornado Warning",expires:"2026-05-02T14:15:00Z"}}));
  assert.equal(warningsWithin({features},view,Date.parse("2026-05-02T14:00:00Z")).length,2);
  assert.equal(warningsWithin({features},view,Date.parse("2026-05-02T14:20:00Z")).length,0);
});

test("HAzimuth and saved dashboards load the same versioned maps", async t => {
  const registry = new Map();
  const loaded = [];
  const browser = {
    HTMLElement: class {},
    customElements: {get: name => registry.get(name), define: (name, ctor) => registry.set(name, ctor)},
    window: {},
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    fetch: async url => {
      assert.equal(url.protocol, "file:");
      assert.equal(url.search, "?v=trial");
      loaded.push(url.pathname.split("/frontend/").at(-1));
      return new Response(await readFile(url));
    }
  };
  for (const [name, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
    globalThis[name] = value;
  }
  await import("../custom_components/hazimuth/frontend/loader.js?v=trial");
  assert.equal(registry.has("hazimuth-map"),false);
  const card = registry.get("hazimuth-card");
  const legacy = registry.get("outpost-radar");
  assert.ok(legacy.prototype instanceof card);
  // Home Assistant sets preview as a boolean on each dashboard card.
  assert.equal(new card().getCardSize(),13);
  await import("../custom_components/hazimuth/frontend/hazimuth-card.js?v=trial");
  const map=registry.get("hazimuth-map");
  assert.ok(map);
  const runtime=Object.assign(Object.create(map.prototype),{preview:false,active:false});
  runtime.paintGesture();
  assert.equal(runtime.frameRequest,null);
  assert.deepEqual(window.customCards.map(({type, name}) => [type, name]), [["hazimuth-card", "HAzimuth"]]);
  const {MapLayer}=await import("../custom_components/hazimuth/frontend/maps.js?v=trial");
  // In-page renderer with a stub canvas. Local views must not need either
  // national geometry file, and zooming out still loads the overview.
  const ctx=new Proxy({measureText:()=>({width:40})},{get:(o,k)=>o[k]||(()=>{})});
  globalThis.document={createElement:()=>({getContext:()=>ctx})};
  t.after(()=>delete globalThis.document);
  const view=new Viewport();
  view.home=world(-104.9903,39.7392);
  view.resize(390,764);
  let resolve;
  const layer=new MapLayer(result=>resolve(result));
  t.after(()=>layer.destroy());
  const draw=async()=>{
    const result=await new Promise(r=>{resolve=r;layer.update(view,[]);});
    assert.ok(result.box && result.labels);
    return result;
  };
  await draw();
  assert.ok(loaded.includes("atlas/index.json"));
  assert.ok(loaded.includes("atlas/26_48.bin"));
  assert.ok(!loaded.includes("national-map.json") && !loaded.includes("detail-map.json"));
  assert.ok(layer.local.last.tiles.length);
  view.scale=.30;
  const overview=await draw();
  assert.ok(overview.base);
  assert.ok(loaded.includes("national-map.json"));
  assert.ok(!loaded.includes("detail-map.json"));
});

test("buffered layers stay on the same landmark across pan, pinch and resize",()=>{
  const view=new Viewport();
  view.home=world(-104.9903,39.7392);
  view.resize(390,764);
  const box=buffered(view);
  assert.ok(box.width<=view.width+512 && box.height<=view.height+700);
  for (const factor of [1,.71,2.3,.38]) {
    view.move([143,280],[269,480],factor);
    for (const landmark of [view.home,world(-105.27,40.015),world(-104.83,39.73)]) {
      const [u,v]=box.pixel(...landmark), [x,y]=view.pixel(...landmark);
      const p=placement(box,view);
      close(p.x+u*p.scale,x);
      close(p.y+v*p.scale,y);
    }
    view.resize(764,390);
  }
});

test("startup waits for the worker, sends only the latest view, and drops hidden results",async t=>{
  const messages=[], received=[];
  let worker;
  const globals={
    Worker:class {
      constructor() {worker=this;}
      postMessage(msg){messages.push(msg);}
      terminate(){}
    },
    OffscreenCanvas:class {transferToImageBitmap(){}}
  };
  for(const [key,cls] of Object.entries(globals)){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
    globalThis[key]=cls;
  }
  const {MapLayer}=await import("../custom_components/hazimuth/frontend/maps.js?v=worker");
  const layer=new MapLayer(msg=>received.push(msg));
  t.after(()=>layer.destroy());
  const view=new Viewport();
  view.resize(390,764);
  layer.update(view,[]);
  view.move([160,240],[70,200]);
  layer.update(view,[]);
  assert.equal(messages.length,0);
  worker.onmessage({data:{ready:true}});
  assert.equal(messages.length,1);
  assert.equal(messages[0].view.x,view.x);
  layer.stop();
  layer.update(view,[]);
  let discarded=false;
  worker.onmessage({data:{seq:messages[0].seq,base:{close(){discarded=true;}}}});
  assert.ok(discarded);
  assert.equal(received.length,0);
  worker.onmessage({data:{seq:messages.at(-1).seq}});
  assert.equal(received.length,1);
});

test("the compact labels preserve every national and local place",async()=>{
  const root=new URL("../custom_components/hazimuth/frontend/",import.meta.url);
  const labels=async key=>JSON.parse(gunzipSync(await readFile(new URL("atlas/labels/"+key+".bin",root))));
  const {towns,regions}=await labels("cities");
  const detail=JSON.parse(await readFile(new URL("detail-map.json",root)));
  const overview=JSON.parse(await readFile(new URL("national-map.json",root)));
  assert.deepEqual(towns,overview.towns);
  const places={};
  for(const region of regions){
    const buckets=await labels(region);
    for(const [key,points] of Object.entries(buckets)){
      for(const [lon,lat] of points) {
        assert.equal(region,Math.floor(lon/10)+"_"+Math.floor(lat/10));
      }
      (places[key]??=[]).push(...points);
    }
  }
  assert.deepEqual(Object.keys(places).sort(),Object.keys(detail.places).sort());
  for (const [key,points] of Object.entries(places)) {
    assert.deepEqual(points.sort(),detail.places[key].sort());
  }
});

test("the weather image cache evicts the oldest scans when the byte budget is reached",async t=>{
  const images=new Images(new Map());
  const blob=new Blob([new Uint8Array(3*1024*1024)],{type:"image/png"});
  t.mock.method(globalThis,"fetch",async()=>({ok:true,blob:async()=>blob}));
  const signal=new AbortController().signal;
  for(let i=1;i<=10;i++)await images.download("weather",i,US,signal);
  assert.equal(images.cache.size,8);
  assert.ok([...images.cache.keys()].at(-1).endsWith("10"));
});

test("local water geometry and roads follow the view in all U.S. regions", async t => {
  const original=globalThis.Path2D;
  t.after(()=>{if (original) globalThis.Path2D=original; else delete globalThis.Path2D;});
  globalThis.Path2D=class {
    count=0;
    moveTo(x,y) {assert.ok(Number.isFinite(x+y));}
    lineTo(x,y) {this.moveTo(x,y);this.count++;}
    closePath() {}
  };
  const dir=new URL("../custom_components/hazimuth/frontend/atlas/",import.meta.url);
  const index=JSON.parse(await readFile(new URL("index.json",dir)));
  const geo={coordinates,world};
  const view=new Viewport();
  const atlas=new Atlas(index,geo,()=>assert.fail("Unexpected map request"),()=>{});
  t.after(()=>atlas.stop());
  for (const [lon,lat,label] of [[-120.1,39.12,"Lake Tahoe"],[-122.257,47.62,"Lake Washington"],
      [-93.22,44.94],[-74,40.73],[-157.86,21.31],[-149.9,61.22],[173.2,52.9]]) {
    view.home=world(lon,lat);
    view.resize(390,750);
    view.reset();
    assert.ok(view.contains(...view.home));
    assert.equal(view.inRadarArea(),lon>-130 && lon<0);
    for (const [scale,z] of [[view.scale,10],[1.65,7]]) {
      view.scale=scale;
      const {left,right,top,bottom,group,zoom}=tileWindow(view,geo);
      assert.equal(zoom,z);
      for (let i=Math.floor(left/group);i<=Math.floor(right/group);i++) {
        for (let j=Math.floor(top/group);j<=Math.floor(bottom/group);j++) {
          const key=(z===7?"wide_":"")+i+"_"+j;
          if (!index.includes(key)) continue;
          const file=await readFile(new URL(key+".bin",dir));
          atlas.cache.set(key,JSON.parse(gunzipSync(file)));
        }
      }
      const tiles=atlas.select(view);
      assert.ok(tiles.some(tile=>tile.left<=view.x && tile.right>=view.x &&
        tile.top<=view.y && tile.bottom>=view.y));
      assert.ok(tiles.some(tile=>tile.paths.lake?.count || tile.paths.sea?.count));
      if (label && z===10) {
        assert.ok(tiles.some(tile=>tile.waterNames.some(n=>n[2]===label)),label);
        assert.ok(tiles.some(tile=>tile.paths.highway?.count || tile.paths.road?.count));
      }
      assert.equal(atlas.select(view).length,tiles.length);
    }
  }
  view.scale=.4;
  assert.deepEqual(atlas.select(view),[]);
});

test("Flood Watch with eleven NWS forecast zones and no polygon draws a single boundary",async()=>{
  const atlas=new ZoneAtlas(()=>{});
  const directory=new URL("../custom_components/hazimuth/frontend/zones/",import.meta.url);
  atlas.files.set("index",JSON.parse(gunzipSync(await readFile(new URL("index.bin",directory)))));
  atlas.files.set("forecast-IA",JSON.parse(gunzipSync(await readFile(new URL("forecast-IA.bin",directory)))));
  const codes=["046","047","048","049","058","059","060","061","072","073","074"];
  const properties={status:"Actual",event:"Flood Watch",messageType:"Update",
    effective:"2026-05-02T08:00:00Z",expires:"2026-05-02T20:00:00Z",ends:"2026-05-03T18:00:00Z",
    affectedZones:codes.map(n=>"https://api.weather.gov/zones/forecast/IAZ"+n)};
  properties.zoneRefs=zoneReferences(properties);
  const data={features:[{geometry:null,properties}]},view=new Viewport();
  view.home=world(-93.75,41.7);
  view.resize(1000,720);
  view.scale=4;
  const at=Date.parse("2026-05-02T19:30:00Z");
  const [watch]=warningsWithin(data,view,at,atlas);
  assert.equal(watch.watch,true);
  assert.equal(watch.rings.length,11);
  const pins=badges([watch],view,text=>text.length*7);
  assert.equal(pins.length,1);
  assert.ok(pins[0].full);
  assert.ok(watch.rings.some(r=>containsPoint(r,...view.location(pins[0].x,pins[0].y))));
  assert.ok(watch.edges.size<atlas.lookup(properties,view).flatMap(z=>z.edges).length);
  assert.ok(watch.rings.some(r=>containsPoint(r,...world(-93.62,41.59))));
  assert.ok(!watch.rings.some(r=>containsPoint(r,...world(-91.666,41.978))));
  assert.equal(warningsWithin(data,view,Date.parse(properties.expires),atlas).length,0);
  assert.equal(warningsWithin(data,view,Date.parse(properties.effective)-100,atlas).length,0);
  for (const change of [{status:"Test"},{messageType:"Cancel"},{event:"Flood Advisory"}]) {
    const other={features:[{geometry:null,properties:{...properties,...change}}]};
    assert.equal(warningsWithin(other,view,at,atlas).length,0);
  }
  view.home=world(-91.666,41.978);view.reset();view.scale=30;
  assert.equal(warningsWithin(data,view,at,atlas).length,0);
});

test("NWS zone names select county, fire or forecast packs without following URLs",()=>{
  assert.deepEqual([...zoneReferences({affectedZones:["https://api.weather.gov/zones/county/IAC153",
    "https://api.weather.gov/zones/fire/IAZ060","https://example.org/bad.js"]})],
    [["IAC153","county-IA"],["IAZ060","fire-IA"]]);
  assert.deepEqual([...zoneReferences({geocode:{UGC:["IAZ061"]}})],[["IAZ061","forecast-IA"]]);
});

test("airport zoom thresholds, runway records and icon hit testing",async()=>{
  const index=new URL("../custom_components/hazimuth/frontend/airports/index.bin",import.meta.url);
  const data=JSON.parse(gunzipSync(await readFile(index)));
  const [a]=airports.prepare(data.airports.filter(a=>a.code==="KHKY"),world);
  assert.equal(a.elevation,1190);
  assert.equal(a.runways.length,1);
  assert.equal(a.runways[0].name,"06/24");
  assert.equal(a.runways[0].ends.length,2);
  const view=new Viewport();
  view.home=[a.x,a.y];view.resize(390,810);
  const packs=[[a]];
  assert.equal(airports.visible(packs,view).length,1);
  a.hit=[-1,5,0];
  assert.equal(airports.nearest([a],a.x+4,a.y,view.scale),a);
  assert.equal(airports.nearest([a],a.x-10,a.y,view.scale),undefined);
  view.scale=1;
  assert.equal(airports.visible(packs,view).length,0);
});

test("aircraft interpolate between confirmed positions and stop on stale or impossible updates",()=>{
  const first={id:"flight",x:14,y:20,seen:12};
  const next={...first,x:16,y:24,seen:32};
  next.motion=flightMotion(first,next,1000,19000);
  assert.deepEqual(flightPosition(next,0),[14,20]);
  assert.deepEqual(flightPosition(next,10500),[15,22]);
  assert.deepEqual(flightPosition(next,22000),[16,24]);
  for (const change of [{count:2},{seen:11},{seen:100},{x:400}]) {
    assert.equal(flightMotion(first,{...next,...change},0,1000),undefined);
  }
});
