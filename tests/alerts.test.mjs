import test from "node:test";
import assert from "node:assert/strict";
import {badges, iconFor, severityColors, styleWarnings} from "../custom_components/hazimuth/frontend/alerts.js";
import {Viewport, containsPoint, coordinates, warningsWithin} from "../custom_components/hazimuth/frontend/model.js";

const measure=text=>text.length*7;
const view=new Viewport();
view.resize(390,760);
const box=(l,t,r,b)=>[[l,t],[r,t],[r,b],[l,b],[l,t]];
function feature(event,severity,polygons) {
  const project=ring=>ring.map(([x,y])=>coordinates(...view.location(x,y)));
  return {
    properties:{event,severity,status:"Actual",expires:"2026-05-02T14:15:00Z"},
    geometry:{type:"MultiPolygon",coordinates:polygons.map(poly=>poly.map(project))}
  };
}
function alerts(...features) {
  return styleWarnings(warningsWithin({features},view,Date.parse("2026-05-02T14:00:00Z")));
}
function inside(pin) {
  assert.ok(pin.warning.rings.some(poly=>containsPoint(poly,...view.location(pin.x,pin.y))));
}

test("NWS severity and event type are independent, including unknown events",()=>{
  const area=[[box(50,80,310,240)]];
  const list=alerts(feature("Flood Watch","Severe",area),feature("New Hazard Warning","Undefined",area),
    feature("Flood Warning","Severe",area),feature("Tornado Warning","Extreme",area));
  assert.deepEqual(list.map(w=>w.event),["Tornado Warning","Flood Warning","New Hazard Warning","Flood Watch"]);
  const [tornado,flood,unknown,watch]=list;
  assert.equal(tornado.icon,"weather-tornado");
  assert.equal(flood.color,watch.color);
  assert.notEqual(flood.icon,watch.icon);
  assert.equal(unknown.severity,"Unknown");
  assert.equal(unknown.icon,"alert");
  assert.equal(new Set(severityColors.values()).size,5);
  assert.equal(iconFor("Severe Thunderstorm Watch"),"weather-lightning-rainy");
  assert.equal(iconFor("Red Flag Warning"),"fire");
  assert.equal(iconFor("Winter Storm Warning"),"weather-snowy-heavy");
});

test("islands have separate pins and a hole cannot attract the label",()=>{
  const list=alerts(feature("Flood Warning","Severe",[
    [box(15,28,370,362),box(70,140,300,245)],
    [box(60,440,128,523)],
    [box(240,470,254,482)],
    [box(170,530,193,650)]
  ]));
  const pins=badges(list,view,measure);
  assert.equal(pins.length,3);
  pins.forEach(inside);
  assert.ok(pins[0].full);
  assert.ok(!pins[1].full);
  assert.ok(pins[1].y>440);
  assert.ok(pins[2].small && pins[2].y>530);
});

test("the badge stays inside the visible part of a concave area and avoids controls",()=>{
  const hook=[[-560,70],[165,70],[165,550],[358,550],[358,680],[-560,680],[-560,70]];
  const list=alerts(feature("High Wind Watch","Moderate",[[hook]]));
  const pins=badges(list,view,measure,[[0,0,240,540]]);
  assert.equal(pins.length,1);
  inside(pins[0]);
  assert.ok(pins[0].y>550 && pins[0].full);
  assert.ok(pins[0].x>pins[0].half);
});

test("overlapping watches leave room for warnings, even when the map is inside both",()=>{
  const area=[[box(-400,-500,800,1200)]];
  const list=alerts(feature("Flood Watch","Severe",area),feature("Tornado Warning","Extreme",area));
  const pins=badges(list,view,measure,[[170,355,220,405]]);
  assert.equal(pins.length,2);
  pins.forEach(inside);
  const [a,b]=pins;
  assert.equal(a.warning.event,"Tornado Warning");
  assert.ok(a.full && b.full);
  assert.ok(Math.abs(a.x-b.x)>a.half+b.half || Math.abs(a.y-b.y)>26);
  assert.ok(pins.every(p=>Math.abs(p.y-380)>38 || Math.abs(p.x-195)>p.half+25));
  assert.deepEqual(badges([],view,measure),[]);
});

test("touching a badge opens it once even when the bulletin covers the tap point",async()=>{
  const {gestures}=await import("../custom_components/hazimuth/frontend/ui.js");
  const handlers={}, badge={}, point={pointerId:1,button:0,clientX:45,clientY:70,timeStamp:120};
  const scene={
    addEventListener(type,callback) {handlers[type]=callback;},
    setPointerCapture(){},
    getBoundingClientRect:()=>({left:0,top:0}),
    classList:{remove(){}}
  };
  let taps=0, blocked=0;
  gestures(scene,view,()=>{},(position,target)=>{
    assert.deepEqual(position,[45,70]);
    assert.equal(target,badge);
    taps++;
    return true;
  },()=>{});
  handlers.pointerdown({...point,target:badge});
  handlers.pointerup({...point,type:"pointerup",target:scene});
  const end={cancelable:true,preventDefault(){blocked++;}};
  handlers.touchend(end);
  handlers.touchend(end);
  assert.equal(taps,1);
  assert.equal(blocked,1);
});
