const OPTIONS = {
  weather:["weather-pouring","Precipitation"], lightning:["lightning-bolt","Lightning"],
  warnings:["alert-outline","Watches &amp; warnings"], aircraft:["airplane","Aircraft"],
  trails:["chart-timeline-variant","Flight trails"], airports:["airport","Airports"], sweep:["radar","Sweep"]
};

const icon = name => '<ha-icon aria-hidden="true" icon="mdi:'+name+'"></ha-icon>';
const link = (url, name) => '<a target="_blank" rel="noopener noreferrer" href="'+url+'">'+name+'</a>';

export function template() {
  return `<div class="radar">
  <div id="setup" class="glass" role="status">Connecting to HAzimuth…</div>
  <div id="scene" tabindex="0" aria-label="Radar map. Drag or use arrow keys to pan. Pinch or use plus and minus to zoom.">
    <div id="motion"><canvas id="base"></canvas><canvas id="weather" hidden></canvas>
    <canvas id="lightning" hidden></canvas><canvas id="activity"></canvas>
    <canvas id="warnings"></canvas><div id="sweep" hidden></div>
    <canvas id="labels"></canvas><canvas id="trails"></canvas>
    <div id="warningPins" role="group" aria-label="Watches and warnings on map"></div>
    <span id="center">${icon("home")}</span>
    <div id="airspace" role="group" aria-label="Aircraft on map"></div></div>
  </div>
  <header>
    <div class="glass">
      <span id="mode">Loading</span><span id="national" hidden>U.S.</span>
      <button id="trafficToggle" aria-label="Aircraft in view" aria-controls="traffic" aria-expanded="false">
        ${icon("airplane")}<span id="count"></span>
      </button>
    </div>
    <div class="glass">
      <button id="preset" title="Weather only" aria-label="Weather only">${icon("weather-pouring")}</button>
      <button id="layers" aria-controls="options" aria-expanded="false">${icon("layers-outline")} Layers</button>
    </div>
  </header>
  <div id="alerts" class="glass" hidden></div>
  <section id="options" class="glass panel" hidden aria-label="Map layers">
    <div id="coverage" class="notes" hidden>Zoom in near the map center for aircraft and trails.</div>
    <div class="toggles">
      ${Object.entries(OPTIONS).map(([id,[symbol,name]])=>`
        <button data-layer="${id}" aria-pressed="false">${icon(symbol)}${name}<i></i></button>`).join("")}
    </div>
    <label class="opacity">Radar opacity<input type="range" id="opacity" min="15" max="100" step="5"><output for="opacity"></output></label>
    <div id="conditions">
      <div id="legend"><span>Light</span><b></b><span>Heavy</span></div>
      <div id="stamps"><span id="rainTime"></span><span id="boltTime"></span></div>
    </div>
    <div id="forecastNote" class="notes" hidden></div>
    <div id="replaying" hidden>Live aircraft and alerts are hidden outside live mode.</div>
    <div id="issues" hidden role="status"></div>
    <div class="notes">Each bolt marks an area outlined in gold. NOAA groups lightning into 5-mile cells over 15 minutes. Exact strikes are unavailable.</div>
    <section id="hazardKey" class="notes" aria-label="NWS alert legend">
      <div class="lineKey"><span>Watch</span><span>Warning</span></div>
      <div>NWS severity</div>
      <div id="severityKey"></div>
      Tap a badge or area for the NWS bulletin. Boundaries are approximate. Use official alerts for safety.
    </section>
    <div class="notes">Airports · ${link("https://ourairports.com/data/","OurAirports")} · For reference only</div>
    <div class="notes">Maps · ${link("https://protomaps.com/","Protomaps")} · ${link("https://www.naturalearthdata.com/","Natural Earth")} · ${link("https://www.census.gov/geographies/","Census")}</div>
    <div class="notes">${link("https://nowcoast.noaa.gov/","NOAA nowCOAST")} · Vaisala NLDN / GLD360</div>
  </section>
  <aside id="traffic" class="glass panel" hidden>
    <div class="pair"><h3>Aircraft in view</h3><span id="seen"></span></div>
    <div id="list"></div>
  </aside>
  <section id="detail" class="glass panel" aria-label="Flight details" hidden>
    <button id="close" aria-label="Close flight details">${icon("close")}</button>
    <h3 id="callsign"></h3>
    <div id="type"></div>
    <div class="facts">
      <div><span>Distance</span><b id="distance"></b></div>
      <div><span>Altitude</span><b id="alt"></b></div>
      <div><span>Speed</span><b id="speed"></b></div>
      <div><span>Course</span><b id="heading"></b></div>
    </div>
    <div id="links"></div>
  </section>
  <section id="airport" class="glass panel" aria-label="Airport details" hidden>
    <button id="closeAirport" aria-label="Close airport details">${icon("close")}</button>
    <h3 id="airportCode"></h3>
    <div id="airportName"></div>
    <div id="airportData"></div>
    <div id="runways"></div>
  </section>
  <nav class="glass" aria-label="Map controls">
    <button id="zoomIn" aria-label="Zoom in" title="Zoom in">${icon("plus")}</button>
    <button id="zoomOut" aria-label="Zoom out" title="Zoom out">${icon("minus")}</button>
    <button id="locate" aria-label="Recenter map" title="Recenter map">${icon("crosshairs-gps")}</button>
  </nav>
  <div id="forecastError" class="glass" role="status" hidden>Forecast unavailable</div>
  <div id="timeline" class="glass" hidden>
    <button id="play" aria-label="Play radar history">${icon("play")}</button>
    <input type="range" id="scrub" min="0" max="1" step="1" value="1" aria-label="Weather history">
    <button id="now" title="Return to latest weather" aria-label="Return to latest weather">Live</button>
    <button id="forecast" aria-pressed="false">Forecast</button>
  </div>
  <div id="scale"></div>
  <div id="credit"><span id="forecastCredit" hidden>${link("https://mesonet.agron.iastate.edu/GIS/model.phtml","HRRR · IEM")} · </span><span id="flightCredit">${link("https://adsb.fi/","adsb.fi")} · </span>${link("https://www.openstreetmap.org/copyright","© OpenStreetMap")} · ${link("https://radar.weather.gov/","NOAA")}</div>
</div>`;
}

// Measure in CSS pixels, just like the canvas viewport. Keep pointer capture
// on the map even if a marker moves out from under a finger during a drag.
export function gestures(scene, view, redraw, tap, finish) {
  const pointers=new Map();
  let dragged=false, previousTap=null, anchor, target, handled=false;
  const point=e=>{
    const rect=anchor || scene.getBoundingClientRect();
    return [e.clientX-rect.left,e.clientY-rect.top];
  };
  const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  const measure=()=>{
    const [a,b]=pointers.values();
    if (!b) return [a,1];
    return [[(a[0]+b[0])/2,(a[1]+b[1])/2],Math.max(5,distance(a,b))];
  };
  const move=(from,to,factor)=>{
    view.move(from,to,factor);
    redraw();
  };
  // Pointer events already handle map movement. Avoid a native fling that
  // swallows the next tap on a layer or zoom control in mobile Chromium.
  scene.addEventListener("touchmove",e=>{
    if (e.cancelable) e.preventDefault();
  },{passive:false});
  // A touch can synthesize a click after pointerup. When a tap opens a
  // bulletin under the same finger, that second click would close it.
  scene.addEventListener("touchend",e=>{
    if (handled && e.cancelable) e.preventDefault();
    handled=false;
  },{passive:false});
  scene.addEventListener("pointerdown",e=>{
    handled=false;
    if (e.button!==0 || !view.width || pointers.size>=2) return;
    if (!pointers.size) {
      anchor=scene.getBoundingClientRect();
      target=e.target;
    }
    scene.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,point(e));
    dragged=pointers.size>1;
    if (dragged) previousTap=null;
  });
  scene.addEventListener("pointermove",e=>{
    if (!pointers.has(e.pointerId)) return;
    const next=point(e);
    const [from,before]=measure();
    if (!dragged && distance(from,next)<4) return;
    dragged=true;
    previousTap=null;
    if (!scene.classList.contains("dragging")) scene.classList.add("dragging");
    pointers.set(e.pointerId,next);
    const [to,after]=measure();
    move(from,to,after/before);
  });
  function end(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (!pointers.size) {
      anchor=null;
      scene.classList.remove("dragging");
      if (dragged) finish();
    }
    if (dragged || e.type!=="pointerup") return;
    const p=point(e);
    if (previousTap && e.timeStamp-previousTap.time<320 && distance(p,previousTap.p)<24) {
      previousTap=null;
      move(p,p,2);
    } else {
      handled=tap(p,target);
      previousTap=handled?null:{p,time:e.timeStamp};
    }
  }
  for (const event of ["pointerup","pointercancel","lostpointercapture"]) scene.addEventListener(event,end);
  scene.addEventListener("wheel",e=>{
    if (!view.width) return;
    e.preventDefault();
    const p=point(e);
    const unit=e.deltaMode===1?16:e.deltaMode===2?view.height:1;
    move(p,p,Math.exp(-e.deltaY*unit*(e.ctrlKey?0.008:0.002)));
  },{passive:false});
  scene.addEventListener("keydown",e=>{
    const delta={ArrowUp:[0,64],ArrowDown:[0,-64],ArrowLeft:[64,0],ArrowRight:[-64,0],
      "+":[0,0,1.4],"=":[0,0,1.4],"-":[0,0,1/1.4]}[e.key];
    if (!delta || e.ctrlKey || e.metaKey || !view.width) return;
    e.preventDefault();
    const [x,y,factor]=delta, cx=view.width/2, cy=view.height/2;
    move([cx,cy],[cx+x,cy+y],factor);
  });
}
